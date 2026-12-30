'use strict';
// Simula a aplicação na Vercel sem fazer deploy: carrega api/index.js como a plataforma faz (um http.createServer(handler), sem o listen da
// aplicação), com VERCEL=1, DATABASE_URL para um Postgres a sério, DATA_DIR que não existe nem se pode criar, e noutra pasta de trabalho.
//   DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres node scripts/simular-vercel.js
// (o utilizador tem de poder criar bases de dados: a simulação cria uma, sim_…, e apaga-a no fim; SIM_LOCALE escolhe a collation;
//  SIM_DATA_DIR troca a pasta de dados impossível por uma a sério, para isolar falhas de quem ainda escreve em disco)
// Faz: arranque a frio (tempo do require até à primeira resposta), fumo (login, lookups, agenda, criar paciente, estático, proxy) e
// DUAS instâncias em simultâneo sobre a mesma base a emitir 40 documentos em paralelo: numeração sem falhas nem repetidos e cadeia verificada.
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const DATA_DIR = process.env.SIM_DATA_DIR || '/dev/null/clinica-sem-disco'; // dentro de um ficheiro: nem mkdir -p a consegue criar

if (process.argv[2] === '--instancia') { // ----- uma "função" da Vercel -----
  const t0 = performance.now();
  const handler = require('../api/index.js');
  const tCarregar = performance.now() - t0;
  assert.equal(typeof handler, 'function');
  assert.equal(require('../server').server.listening, false, 'a aplicação não pode fazer listen quando é importada');
  const s = http.createServer(handler).listen(0, '127.0.0.1', () => {
    http.get({ port: s.address().port, path: '/api/me' }, r => r.resume().on('end', () => // primeira resposta (401: sem sessão)
      process.stdout.write(JSON.stringify({ porta: s.address().port, carregar: Math.round(tCarregar), frio: Math.round(performance.now() - t0), rss: Math.round(process.memoryUsage.rss() / 1e6) }) + '\n')));
  });
  return;
}

const pg = require('pg');
const ADMIN = process.env.DATABASE_URL;
if (!ADMIN) { console.error('Defina DATABASE_URL (um Postgres onde se possam criar bases de dados).'); process.exit(2); }
const base = 'sim_' + Date.now().toString(36);
const url = (() => { const u = new URL(ADMIN); u.pathname = '/' + base; return u.href; })();
const sql = async (ligacao, ...qs) => { const c = new pg.Client({ connectionString: ligacao }); await c.connect(); try { let r; for (const q of qs) r = await c.query(q); return r.rows; } finally { await c.end(); } };
const filhos = [];
const HOST = 'clinica.exemplo.vercel.app';

function instancia() {
  return new Promise((res, rej) => {
    const f = spawn(process.execPath, [__filename, '--instancia'], { cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, VERCEL: '1', DATABASE_URL: url, DATA_DIR, DEMO: '1', ADMIN_PASSWORD: 'simulacao-vercel', CRON_SECRET: 'segredo-do-cron-da-simulacao', DB_CONTAR: '1', TRUST_PROXY: '', PORT: '' } });
    filhos.push(f);
    f.stdout.once('data', d => res({ ...JSON.parse(String(d)), parar: () => f.kill() }));
    f.on('exit', c => rej(new Error('a instância saiu com o código ' + c)));
  });
}
// pedido como o proxy da Vercel o entrega: Host interno, o endereço público em x-forwarded-host, https em x-forwarded-proto
function pedir(inst, metodo, caminho, corpo, extra = {}) {
  return new Promise((res, rej) => {
    const dados = corpo === undefined ? null : JSON.stringify(corpo);
    const r = http.request({ port: inst.porta, method: metodo, path: caminho, headers: { host: 'localhost', 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7',
      ...(inst.cookie && { cookie: inst.cookie }), ...(dados && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(dados) }), ...extra } }, resp => {
      const partes = []; resp.on('data', c => partes.push(c)); resp.on('end', () => {
        const txt = Buffer.concat(partes).toString(); let json; try { json = JSON.parse(txt); } catch { /* não é JSON */ }
        res({ status: resp.statusCode, headers: resp.headers, txt, json });
      });
    });
    r.on('error', rej); r.end(dados);
  });
}
const falhas = [];
async function passo(nome, f) {
  try { const r = await f(); console.log(`  ok    ${nome}${r ? ' — ' + r : ''}`); }
  catch (e) { falhas.push(nome); console.log(`  FALHA ${nome}: ${String(e.message).split('\n').slice(0, 3).join(' | ')}`); }
}

(async () => {
  await sql(ADMIN, `CREATE DATABASE ${base} TEMPLATE template0 ENCODING 'UTF8'` + (process.env.SIM_LOCALE ? ` LOCALE '${process.env.SIM_LOCALE}'` : ''));
  console.log(`\nSimulação da Vercel — base ${base} (${(await sql(url, 'SELECT datcollate c FROM pg_database WHERE datname=current_database()'))[0].c}), DATA_DIR=${DATA_DIR}\n`);
  let A, B;
  await passo('duas instâncias arrancam ao mesmo tempo sobre a base vazia (esquema e dados iniciais criados uma só vez)', async () => {
    [A, B] = await Promise.all([instancia(), instancia()]);
    const [{ u, v }] = await sql(url, "SELECT (SELECT COUNT(*)::int FROM users WHERE login='admin') u, (SELECT COUNT(*)::int FROM config WHERE chave='esquema_versao') v");
    assert.deepEqual([u, v], [1, 1]);
    return `${A.frio} ms e ${B.frio} ms (com a criação do esquema)`;
  });
  if (!A || !B) throw new Error('sem instâncias não há mais nada a simular');
  await passo('arranque a frio com o esquema já criado (require de api/index.js → primeira resposta)', async () => {
    const t = [];
    for (let i = 0; i < 5; i++) { const x = await instancia(); t.push(x); x.parar(); }
    const ms = t.map(x => x.frio).sort((a, b) => a - b);
    assert.ok(ms[2] < 800, `mediana ${ms[2]} ms`);
    return `mediana ${ms[2]} ms (${ms.join(', ')}), memória ${t[0].rss} MB`;
  });
  await passo('login atrás do proxy: cookie Secure, sessão válida nas duas instâncias', async () => {
    const r = await pedir(A, 'POST', '/api/login', { login: 'admin', password: 'simulacao-vercel' }, { origin: 'https://' + HOST });
    assert.equal(r.status, 200, r.txt);
    assert.match(String(r.headers['set-cookie']), /; Secure/);
    A.cookie = B.cookie = String(r.headers['set-cookie']).split(';')[0];
    // no alojamento a palavra-passe inicial vem de ADMIN_PASSWORD e tem de ser mudada antes de mais nada
    assert.equal((await pedir(A, 'GET', '/api/lookups')).status, 403);
    assert.equal((await pedir(A, 'POST', '/api/password', { atual: 'simulacao-vercel', nova: 'outra-palavra-passe' }, { origin: 'https://' + HOST })).status, 200);
    for (const i of [A, B]) assert.equal((await pedir(i, 'GET', '/api/me')).json.login, 'admin');
  });
  await passo('Origin: aceita o endereço público (x-forwarded-host) e recusa outro', async () => {
    assert.equal((await pedir(A, 'POST', '/api/logout', {}, { origin: 'https://outro.exemplo', cookie: 'sid=x' })).status, 403);
    assert.notEqual((await pedir(A, 'POST', '/api/pesquisa', {}, { origin: 'https://' + HOST })).status, 403);
  });
  await passo('bloqueio de login pelo IP real (x-forwarded-for), não pelo do proxy', async () => {
    let r; for (let i = 0; i < 6; i++) r = await pedir(A, 'POST', '/api/login', { login: 'ninguem' + i, password: 'x' }, { 'x-forwarded-for': '198.51.100.9' });
    assert.equal(r.status, 429);
    assert.equal((await pedir(A, 'POST', '/api/login', { login: 'ninguem', password: 'x' }, { 'x-forwarded-for': '198.51.100.10' })).status, 401);
  });
  await passo('estático servido pela função', async () => {
    const r = await pedir(A, 'GET', '/');
    assert.equal(r.status, 200); assert.match(r.txt, /<html/i);
    assert.equal((await pedir(A, 'GET', '/js/main.js')).status, 200);
  });
  const hoje = new Date().toLocaleDateString('sv', { timeZone: 'Europe/Lisbon' });
  await passo('lookups, dashboard e agenda', async () => {
    const l = await pedir(A, 'GET', '/api/lookups'); assert.equal(l.status, 200, l.txt); assert.ok(l.json.medicos.length >= 5);
    assert.equal((await pedir(B, 'GET', '/api/dashboard')).status, 200);
    const a = await pedir(B, 'GET', `/api/agenda?de=${hoje}&ate=${hoje}`); assert.equal(a.status, 200, a.txt);
    return `lookups ${l.headers['x-db-queries']} queries, agenda ${a.headers['x-db-queries']}`;
  });
  await passo('criar paciente numa instância, ler e pesquisar (com acentos) na outra', async () => {
    const r = await pedir(A, 'POST', '/api/t/pacientes', { nome: 'Zélia Ângelo da Simulação', telemovel: '912345678', data_nasc: '1980-05-17' }, { origin: 'https://' + HOST });
    assert.equal(r.status, 200, r.txt);
    assert.match((await pedir(B, 'GET', `/api/pacientes/${r.json.id}/resumo`)).txt, /Zélia Ângelo da Simulação/);
    assert.equal((await pedir(B, 'GET', '/api/pacientes?q=' + encodeURIComponent('zélia ÂNGELO'))).json.length, 1);
  });
  await passo('40 documentos em paralelo por duas instâncias: numeração sem falhas nem repetidos e cadeia verificada', async () => {
    const antes = (await sql(url, 'SELECT COUNT(*)::int n FROM documentos'))[0].n;
    const rs = await Promise.all(Array.from({ length: 40 }, (_, i) => pedir(i % 2 ? A : B, 'POST', '/api/documentos',
      { tipo: 'FR', paciente_id: 1 + i % 12, linhas: [{ descricao: 'Consulta ' + i, preco: 40 + i, iva: 0 }], pagamentos: [{ metodo: 'Numerário', valor: 40 + i }] }, { origin: 'https://' + HOST })));
    const maus = rs.filter(r => r.status !== 200);
    assert.equal(maus.length, 0, `${maus.length} emissões falharam: ${maus[0]?.txt}`);
    const docs = await sql(url, 'SELECT serie_id, seq, numero, hash FROM documentos WHERE serie_id IS NOT NULL ORDER BY serie_id, seq');
    assert.equal(docs.length - antes, 40);
    const porSerie = Map.groupBy(docs, d => d.serie_id);
    for (const [, ds] of porSerie) assert.deepEqual(ds.map(d => d.seq), ds.map((_, i) => ds[0].seq + i), 'sequência com falhas ou repetidos');
    assert.equal(new Set(docs.map(d => d.numero)).size, docs.length, 'números repetidos');
    const assinados = docs.filter(d => d.hash); // os recibos (RG) não são assinados: a demonstração já traz dois
    assert.equal(new Set(assinados.map(d => d.hash)).size, assinados.length, 'hashes repetidos');
    for (const i of [A, B]) {
      const v = await pedir(i, 'POST', '/api/fiscal/verificar', {}, { origin: 'https://' + HOST });
      assert.equal(v.status, 200, v.txt); assert.equal(v.json.ok, true, JSON.stringify(v.json.problemas).slice(0, 300));
    }
    return `${docs.length} documentos em ${porSerie.size} série(s)`;
  });
  await passo('crons protegidos por CRON_SECRET (Authorization: Bearer …)', async () => {
    for (const c of ['lembretes', 'diario']) {
      assert.ok([401, 403].includes((await pedir(A, 'GET', '/api/cron/' + c, undefined, { cookie: '' })).status), c + ' sem segredo');
      const r = await pedir(A, 'GET', '/api/cron/' + c, undefined, { cookie: '', authorization: 'Bearer segredo-do-cron-da-simulacao' });
      assert.equal(r.status, 200, `${c}: ${r.status} ${r.txt}`);
    }
  });
  await passo('nada foi escrito em disco (DATA_DIR continua sem existir)', async () => { assert.equal(fs.existsSync(DATA_DIR), !!process.env.SIM_DATA_DIR); });
})().catch(e => { falhas.push('simulação'); console.error(e); }).finally(async () => {
  for (const f of filhos) f.kill();
  await new Promise(r => setTimeout(r, 300));
  await sql(ADMIN, `DROP DATABASE IF EXISTS ${base} WITH (FORCE)`).catch(e => console.error(e.message));
  console.log(falhas.length ? `\n${falhas.length} passo(s) falharam: ${falhas.join('; ')}\n` : '\nTudo certo.\n');
  process.exit(falhas.length ? 1 : 0);
});
