'use strict';
// Modo remoto (alojamento serverless): a aplicação não lê nem escreve nada em DATA_DIR — o que era ficheiro vive na base de dados e os temporários
// vão para os.tmpdir(). O servidor corre num processo filho com MODO_REMOTO=1 (modo remoto sem Postgres real: o embutido, numa pasta temporária)
// e uma DATA_DIR impossível de criar (fica "dentro" de um ficheiro: qualquer mkdir ou escrita lá rebenta, mesmo como root).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const RAIZ = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-remoto-'));
const TMP = path.join(dir, 'tmp'), DATA_DIR = path.join(dir, 'isto-e-um-ficheiro', 'data');
fs.mkdirSync(TMP); fs.writeFileSync(path.join(dir, 'isto-e-um-ficheiro'), '');
const SEGREDO = 'segredo-do-cron-com-32-caracteres';
// tudo o que existe na pasta da aplicação (menos node_modules): no fim tem de ser exatamente o mesmo
const pastaDaApp = () => fs.readdirSync(RAIZ, { recursive: true }).filter(f => !f.startsWith('node_modules')).sort();
const antes = pastaDaApp();

const portaLivre = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function arrancar(env) {
  const porta = await portaLivre();
  const filho = spawn(process.execPath, ['server.js'], { cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, MODO_REMOTO: '1', DATA_DIR, TMPDIR: TMP, TMP, TEMP: TMP, PORT: String(porta), ...env } });
  let saida = ''; filho.stdout.on('data', d => { saida += d; }); filho.stderr.on('data', d => { saida += d; });
  const url = `http://127.0.0.1:${porta}`;
  for (let i = 0; ; i++) {
    if (filho.exitCode != null) throw new Error('o servidor não arrancou:\n' + saida);
    try { await fetch(url + '/api/me'); break; } catch { if (i > 600) throw new Error('o servidor não respondeu:\n' + saida); await new Promise(r => setTimeout(r, 100)); }
  }
  return { url, saida: () => saida, parar: () => new Promise(r => { filho.once('exit', r); filho.kill('SIGTERM'); }) };
}

let S, cookie = '';
async function api(metodo, caminho, corpo, { ck = cookie, headers = {} } = {}) {
  const bin = Buffer.isBuffer(corpo);
  const r = await fetch(S.url + '/api/' + caminho, { method: metodo, headers: { ...(corpo ? { 'Content-Type': bin ? 'application/octet-stream' : 'application/json' } : {}), Cookie: ck, ...headers },
    body: corpo ? (bin ? corpo : JSON.stringify(corpo)) : undefined });
  const buf = Buffer.from(await r.arrayBuffer());
  let json; try { json = JSON.parse(buf.toString('utf8')); } catch { /* binário ou HTML */ }
  return { status: r.status, headers: r.headers, buf, body: json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${r.buf.toString('utf8').slice(0, 300)}`); return r.body ?? r.buf; };
const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(n - 8)]);
function nomesZip(buf) { // { nome: conteúdo } pelo diretório central (método 0, ou 8 no clinica.sql)
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); assert.ok(eocd >= 0, 'não é um ZIP');
  const out = {};
  for (let i = 0, p = buf.readUInt32LE(eocd + 16); i < buf.readUInt16LE(eocd + 10); i++) {
    const tam = buf.readUInt32LE(p + 20), ln = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42), nome = buf.toString('utf8', p + 46, p + 46 + ln);
    const ini = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    out[nome] = buf.readUInt16LE(p + 10) === 8 ? zlib.inflateRawSync(buf.subarray(ini, ini + tam)) : buf.subarray(ini, ini + tam);
    assert.equal(zlib.crc32(out[nome]), buf.readUInt32LE(p + 16), `CRC de ${nome}`);
    p += 46 + ln + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

before(async () => { S = await arrancar({ ADMIN_PASSWORD: 'palavra-do-alojamento', CRON_SECRET: SEGREDO }); });
after(async () => { await S?.parar(); fs.rmSync(dir, { recursive: true, force: true }); });

test('sem ADMIN_PASSWORD e sem utilizadores: tudo responde 503 a explicar o que falta, em vez de rebentar', async () => {
  const s = await arrancar({});
  try {
    const a = await fetch(s.url + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"login":"admin","password":"x"}' });
    assert.equal(a.status, 503);
    assert.match((await a.json()).erro, /defina ADMIN_PASSWORD nas variáveis de ambiente/);
    const p = await fetch(s.url + '/');
    assert.equal(p.status, 503);
    assert.match(await p.text(), /defina ADMIN_PASSWORD nas variáveis de ambiente.*volte a abrir/);
    assert.equal((await fetch(s.url + '/api/cron/diario')).status, 503);
  } finally { await s.parar(); }
});

// unzip -t do sistema, se existir (senão conta como aberto)
async function abreComUnzip(buf) {
  const f = path.join(dir, 'copia.zip'); fs.writeFileSync(f, buf);
  try { require('node:child_process').execFileSync('unzip', ['-t', f], { stdio: 'pipe' }); return true; } catch (e) { return e.code === 'ENOENT'; }
}
let pid, fr;
test('primeiro acesso: entra com ADMIN_PASSWORD e é obrigado a mudar a palavra-passe', async () => {
  const l = await api('POST', 'login', { login: 'admin', password: 'palavra-do-alojamento' }, { ck: '' });
  assert.equal(l.status, 200); assert.equal(l.body.trocar_pw, 1);
  cookie = l.cookie;
  assert.equal((await api('GET', 'lookups')).status, 403);
  await ok('POST', 'password', { atual: 'palavra-do-alojamento', nova: 'uma-palavra-nova-1' });
  pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Remoto' })).id;
  assert.ok(pid);
});

test('anexos: 1 MB vai para a base de dados e descarrega-se igual; acima de 4 MB é recusado com a explicação do alojamento', async () => {
  const dados = png(1024 * 1024);
  const a = await ok('POST', `pacientes/${pid}/anexos?categoria=RX&nome=rx.png`, dados);
  const f = await api('GET', `anexos/${a.id}/ficheiro`);
  assert.deepEqual([f.status, f.headers.get('content-type'), f.buf.length], [200, 'image/png', dados.length]);
  assert.equal(Buffer.compare(f.buf, dados), 0);
  const g = await api('POST', `pacientes/${pid}/anexos?categoria=RX`, png(4 * 1024 * 1024 + 1));
  assert.equal(g.status, 413);
  assert.match(g.body.erro, /neste alojamento o limite é 4 MB por ficheiro/);
  await ok('DELETE', `t/anexos/${a.id}`);
  assert.equal((await api('GET', `anexos/${a.id}/ficheiro`)).status, 404);
});

test('faturação: a fatura-recibo gera a chave na base de dados; imprime; SAF-T; a reposição de cópias declara-se não detetável', async () => {
  fr = await ok('POST', 'documentos', { tipo: 'FR', paciente_id: pid, linhas: [{ descricao: 'Consulta', preco: 30, iva: 0 }] });
  assert.equal(fr.hash.length, 172);
  const est = await ok('GET', 'fiscal/estado');
  assert.deepEqual([est.chave_presente, est.chave_versao, est.reposicao_detetavel, est.integridade.ok], [true, 1, false, true]);
  assert.match((await ok('GET', 'fiscal/chave-publica')).toString(), /BEGIN PUBLIC KEY/);
  const html = (await ok('POST', `documentos/${fr.id}/impressao`, {})).toString('utf8');
  assert.ok(html.includes(fr.numero) && html.includes('data:image/png;base64,'), 'o documento sai com o logótipo de fábrica (ficheiro do pacote)');
  await ok('PUT', 'fiscal/config', { fiscal_produtor_nif: '500000000', fiscal_produtor_nome: 'Produtor de Teste' });
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
  const saft = await api('GET', `saft?ano=${hoje.slice(0, 4)}&mes=${hoje.slice(5, 7)}`);
  assert.equal(saft.status, 200, saft.buf.toString('latin1').slice(0, 300));
  assert.ok(saft.buf.toString('latin1').includes(`<InvoiceNo>${fr.numero}</InvoiceNo>`));
  // o mesmo pedido outra vez, logo a seguir: recusado pelo registo na base de dados (vale para qualquer instância)
  const rep = await api('POST', 'documentos', { tipo: 'FR', paciente_id: pid, linhas: [{ descricao: 'Consulta', preco: 30, iva: 0 }] });
  assert.deepEqual([rep.status, rep.body.codigo], [409, 'pedido_repetido']);
  assert.ok(rep.body.erro.includes(fr.numero));
});

test('logótipo: carrega-se, os documentos saem com ele, remove-se', async () => {
  const bloco = (tipo, d) => { const c = Buffer.concat([Buffer.from(tipo), d]), b = Buffer.alloc(8 + d.length + 4); b.writeUInt32BE(d.length, 0); c.copy(b, 4); b.writeUInt32BE(zlib.crc32(c), 8 + d.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8;
  const meu = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(Buffer.from([0, 7]))), bloco('IEND', Buffer.alloc(0))]);
  assert.equal((await api('GET', 'config/logo')).headers.get('x-logotipo'), 'fabrica');
  assert.equal((await api('PUT', 'config/logo', meu, { headers: { 'Content-Type': 'image/png' } })).status, 200);
  const g = await api('GET', 'config/logo');
  assert.equal(g.headers.get('x-logotipo'), 'proprio'); assert.deepEqual(g.buf, meu);
  assert.ok((await ok('GET', `documentos/${fr.id}/html`)).toString('utf8').includes(meu.toString('base64')));
  await ok('DELETE', 'config/logo');
  assert.equal((await api('GET', 'config/logo')).headers.get('x-logotipo'), 'fabrica');
});

test('modo de formação: fica na sessão (base de dados), não na memória do processo', async () => {
  assert.equal((await ok('GET', 'me')).formacao, 0);
  await ok('POST', 'fiscal/formacao', { ativo: true });
  assert.equal((await ok('GET', 'me')).formacao, 1);
  const outra = (await api('POST', 'login', { login: 'admin', password: 'uma-palavra-nova-1' }, { ck: '' })).cookie;
  assert.equal((await ok('GET', 'me', null, { ck: outra })).formacao, 0, 'é desta sessão, não do utilizador');
  const f = await ok('POST', 'documentos', { tipo: 'FR', paciente_id: pid, linhas: [{ descricao: 'Treino', preco: 5, iva: 0 }] });
  assert.equal(f.formacao, 1);
  await ok('POST', 'fiscal/formacao', { ativo: false });
  assert.equal((await ok('GET', 'me')).formacao, 0);
});

test('cópia de segurança: o ZIP leva dados, chave e anexos; não há cópias automáticas; acima de ~4 MB descarrega-se em partes', async () => {
  const a1 = await ok('POST', `pacientes/${pid}/anexos?categoria=RX`, png(200e3));
  const z = nomesZip(await ok('GET', 'backup'));
  assert.ok(z['clinica.sql'].toString().includes('Paciente Remoto'));
  assert.ok(await abreComUnzip(await ok('GET', 'backup?parte=dados')), 'o ZIP com o clinica.sql comprimido abre com as ferramentas normais');
  assert.ok(!z['clinica.sql'].toString().includes('PRIVATE KEY'), 'a chave vai como ficheiro, não dentro do SQL');
  assert.match(z['fiscal/chave-privada.pem'].toString(), /BEGIN PRIVATE KEY/);
  assert.equal(z[`anexos/${a1.ficheiro}`].length, 200e3);
  assert.equal(z['fiscal/estado.json'], undefined);
  let est = await ok('GET', 'backup/estado');
  assert.deepEqual([est.remoto, est.pasta, est.automaticas, est.partes], [true, null, 0, null]);
  assert.match(est.nota, /fornecedor da base de dados/);
  assert.ok(est.descarregada_em, 'a cópia manual continua a contar para o aviso dos 7 dias');
  // mais anexos do que cabe numa resposta
  const mais = [];
  for (let i = 0; i < 5; i++) mais.push(await ok('POST', `pacientes/${pid}/anexos?categoria=RX`, png(1.5e6)));
  const tudo = await api('GET', 'backup');
  assert.deepEqual([tudo.status, tudo.body.codigo], [413, 'copia_em_partes']);
  assert.match(tudo.body.erro, /descarregue-a em partes/);
  est = await ok('GET', 'backup/estado');
  assert.deepEqual(est.partes, tudo.body.partes);
  assert.equal(est.partes[0].url, '/api/backup?parte=dados');
  const juntos = {};
  for (const p of est.partes) {
    const r = await api('GET', p.url.replace('/api/', ''));
    assert.equal(r.status, 200, p.url);
    assert.ok(r.buf.length < 4.5e6, `${p.url}: ${r.buf.length} bytes`);
    Object.assign(juntos, nomesZip(r.buf));
  }
  assert.deepEqual(Object.keys(juntos).sort(), ['clinica.sql', 'fiscal/chave-privada.pem', ...[a1, ...mais].map(a => `anexos/${a.ficheiro}`)].sort());
  assert.equal((await api('GET', 'backup?parte=anexos&pagina=99')).status, 404);
  assert.equal((await api('GET', 'backup?parte=outra')).status, 400);
});

test('tarefas agendadas: só com o CRON_SECRET; lembretes e tarefa diária respondem e podem repetir-se', async () => {
  for (const t of ['lembretes', 'diario']) {
    assert.equal((await api('GET', `cron/${t}`, null, { ck: '' })).status, 401, 'sem cabeçalho');
    assert.equal((await api('GET', `cron/${t}`)).status, 401, 'a sessão de administrador não serve');
    assert.equal((await api('GET', `cron/${t}`, null, { headers: { Authorization: 'Bearer ' + SEGREDO.slice(0, -1) + 'x' } })).status, 401);
    assert.equal((await api('POST', `cron/${t}`, {}, { headers: { Authorization: 'Bearer ' + SEGREDO } })).status, 405);
  }
  const auth = { ck: '', headers: { Authorization: 'Bearer ' + SEGREDO } };
  assert.deepEqual((await api('GET', 'cron/lembretes', null, auth)).body, { ok: true, lembretes: 0 });
  for (let i = 0; i < 2; i++) {
    const d = (await api('GET', 'cron/diario', null, auth)).body;
    assert.deepEqual([d.ok, d.integridade.ok, d.integridade.bloqueada], [true, true, false]);
  }
  assert.equal((await api('GET', 'cron/outra', null, auth)).status, 404);
});

test('bloqueio de login: as falhas contam-se na base de dados (5 no mesmo endereço → 429, mesmo com a palavra-passe certa)', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', 'login', { login: 'ninguem' + i, password: 'errada' }, { ck: '' })).status, 401);
  const r = await api('POST', 'login', { login: 'admin', password: 'uma-palavra-nova-1' }, { ck: '' });
  assert.equal(r.status, 429);
  assert.equal(r.body.erro, 'Demasiadas tentativas falhadas. Aguarde 10 minutos.');
});

test('no fim: nada foi criado fora de os.tmpdir() e os temporários das cópias foram apagados', async () => {
  await S.parar(); S = null;
  assert.ok(!fs.existsSync(DATA_DIR), 'DATA_DIR não foi criada');
  assert.equal(fs.readFileSync(path.join(dir, 'isto-e-um-ficheiro'), 'utf8'), '');
  assert.deepEqual(pastaDaApp(), antes, 'a pasta da aplicação ficou como estava');
  const tmp = fs.readdirSync(TMP);
  assert.ok(tmp.length && tmp.every(n => /^clinica-pg-/.test(n)), `em os.tmpdir() só a base de dados temporária: ${tmp}`);
});
