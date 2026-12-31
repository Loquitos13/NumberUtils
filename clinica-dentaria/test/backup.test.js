'use strict';
// Cópia de segurança em ZIP: base de dados + anexos (node --test, base de dados temporária).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-teste-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server, copiaAutomatica } = require('../server');
const D = require('../db');

let base, cookie = '';
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'segredo-de-teste' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// leitor mínimo: diretório central -> { nome: bytes } (só método 0; verifica o CRC)
function lerZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'sem EOCD');
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const metodo = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), tam = buf.readUInt32LE(p + 20);
    const ln = buf.readUInt16LE(p + 28), le = buf.readUInt16LE(p + 30), lc = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + ln);
    assert.equal(buf.readUInt32LE(off), 0x04034b50);
    assert.equal(metodo, 0);
    const ini = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const dados = buf.subarray(ini, ini + tam);
    assert.equal(zlib.crc32(dados), crc, `CRC de ${nome}`);
    out[nome] = dados;
    p += 46 + ln + le + lc;
  }
  return out;
}

test('a cópia de segurança é um ZIP com clinica.sql e os anexos', async () => {
  const pid = (await (await fetch(base + '/api/t/pacientes', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ nome: 'Paciente Backup', data_nasc: '1980-05-20' }) })).json()).id;
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('bytes-do-rx')]);
  const a = await (await fetch(`${base}/api/pacientes/${pid}/anexos?categoria=RX&nome=rx.png`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie }, body: PNG })).json();

  const r = await fetch(base + '/api/backup', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  assert.match(r.headers.get('content-disposition'), /clinica-backup-.*\.zip/);
  const zip = Buffer.from(await r.arrayBuffer());
  const e = lerZip(zip);

  const { eCifrado, CABECA } = require('../cifra');
  assert.ok(eCifrado(e[`anexos/${a.ficheiro}`]) && e[`anexos/${a.ficheiro}`].length === PNG.length + CABECA, 'os anexos vão cifrados na cópia');
  assert.ok(e['segredo-app.key'], 'com a chave no computador, a cópia leva-a');
  assert.deepEqual(D.lerFicheiro(`anexos/${a.ficheiro}`).conteudo, PNG);
  assert.ok(e['clinica.sql'], 'falta clinica.sql');
  // repor: o clinica.sql numa pasta de dados nova é carregado no arranque, em vez dos dados iniciais
  const reposto = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-reposto-'));
  try {
    fs.writeFileSync(path.join(reposto, 'clinica.sql'), e['clinica.sql']);
    const out = execFileSync(process.execPath, ['-e', `const D = require('./db'); console.log(JSON.stringify([D.get('SELECT nome FROM pacientes WHERE id=?', ${pid}).nome,
      D.get('SELECT COUNT(*) n FROM users').n, D.run("INSERT INTO pacientes (nome) VALUES ('seguinte')").lastInsertRowid]))`], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: reposto } }).toString();
    assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), ['Paciente Backup', 1, pid + 1], 'dados repostos, sem duplicar os iniciais, e a numeração continua');
    assert.ok(!fs.existsSync(path.join(reposto, 'clinica.sql')), 'o ficheiro reposto não fica para ser carregado outra vez');
  } finally { fs.rmSync(reposto, { recursive: true, force: true }); }
  // a cópia temporária da base de dados não fica para trás
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.includes('backup')), []);

  // verificação independente com o unzip do sistema, se existir
  let unzip = true; try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { unzip = false; }
  if (unzip) {
    const z = path.join(dir, 'copia.zip'); fs.writeFileSync(z, zip);
    assert.match(execFileSync('unzip', ['-t', z]).toString(), /No errors detected/);
  }
});

test('um anexo apagado durante a cópia é ignorado e o ZIP continua válido', async () => {
  const ZIP = require('../zip');
  const { PassThrough } = require('node:stream');
  const a = path.join(dir, 'fica.txt'), b = path.join(dir, 'some.txt');
  fs.writeFileSync(a, 'conteúdo'); fs.writeFileSync(b, 'vai desaparecer');
  const entradas = [{ nome: 'some.txt', ficheiro: b }, { nome: 'fica.txt', ficheiro: a }];
  ZIP.verificar(entradas);
  fs.rmSync(b); // apagado entre a listagem e a escrita
  const out = new PassThrough(), partes = []; out.on('data', c => partes.push(c));
  const ouvintes = () => out.listenerCount('error') + out.listenerCount('close');
  const antes = ouvintes();
  const r = await ZIP.escrever(out, entradas);
  assert.equal(r, 1);
  const e = lerZip(Buffer.concat(partes));
  assert.deepEqual(Object.keys(e), ['fica.txt']);
  assert.equal(e['fica.txt'].toString(), 'conteúdo');
  assert.ok(ouvintes() - antes <= 1, 'sem listeners acumulados por ficheiro');
});

// A chave de assinatura tem de ir na cópia (sem ela os documentos ficam inverificáveis); o estado das séries não pode ir:
// é por ficar no disco que denuncia uma cópia antiga reposta por cima (senão os números repetiam-se sem ninguém dar por isso).
test('a cópia leva fiscal/ (a chave) mas não o estado.json; repor a cópia inteira por cima é detetado no arranque', async () => {
  const api = (metodo, url, corpo) => fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: corpo && JSON.stringify(corpo) }).then(r => r.json());
  const pid = (await api('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Reposição' })).id;
  const fr = () => api('POST', 'documentos', { tipo: 'FR', paciente_id: pid, linhas: [{ descricao: 'Consulta', preco: 10, iva: 0 }] });
  assert.match((await fr()).numero, /\/1$/);
  const e = lerZip(Buffer.from(await (await fetch(base + '/api/backup', { headers: { Cookie: cookie } })).arrayBuffer()));
  assert.ok(e['fiscal/chave-privada.pem'], 'falta a chave de assinatura');
  assert.deepEqual(e['fiscal/chave-privada.pem'], D.lerFicheiro('fiscal/chave-privada.pem').conteudo); // a chave vive na base de dados
  assert.ok(!fs.existsSync(path.join(dir, 'fiscal', 'chave-privada.pem')), 'a chave já não se escreve em disco');
  assert.equal(e['fiscal/estado.json'], undefined, 'o estado.json não vai na cópia');
  assert.match((await fr()).numero, /\/2$/); // emitido depois da cópia
  // "repor a pasta inteira": os dados de hoje noutra pasta, com tudo o que vem no ZIP posto por cima
  const reposto = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-reposto-'));
  try {
    fs.cpSync(path.join(dir, 'fiscal'), path.join(reposto, 'fiscal'), { recursive: true });
    for (const [nome, dados] of Object.entries(e)) { fs.mkdirSync(path.dirname(path.join(reposto, nome)), { recursive: true }); fs.writeFileSync(path.join(reposto, nome), dados); }
    fs.writeFileSync(path.join(reposto, 'logo.png'), 'logótipo-reposto');
    const out = execFileSync(process.execPath, ['-e', `const F = require('./fiscal'), D = require('./db'); F.arranque(); require('./anexos'); require('./impressao');
      console.log(JSON.stringify({ n: D.getConfig().fiscal_reposicoes, series: D.all("SELECT identificador, estado, ultimo FROM series_fiscais WHERE tipo_doc='FR' ORDER BY id"),
        chave: D.lerFicheiro('fiscal/chave-privada.pem').conteudo.toString(), assinaturas: F.verificar({}).problemas, logo: D.lerFicheiro('logo.png').conteudo.toString(),
        anexos: D.all("SELECT a.ficheiro, f.tamanho FROM anexos a LEFT JOIN ficheiros f ON f.caminho='anexos/' || a.ficheiro ORDER BY a.id") }))`],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: reposto } }).toString();
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.equal(r.n, '1', 'reposição detetada');
    assert.deepEqual(r.series.map(s => [s.estado, s.ultimo]), [['F', 1], ['A', 0]]); // a série afetada fecha e abre-se outra: o n.º 2 não se repete
    assert.match(r.series[1].identificador, /\.R1$/);
    // o que veio em ficheiros (chave, anexos, logótipo) passou para a base de dados; anexos e logótipo saem do disco, a chave fica onde estava
    assert.equal(r.chave, e['fiscal/chave-privada.pem'].toString(), 'a chave da cópia foi importada');
    assert.deepEqual(r.assinaturas, [], 'os documentos repostos verificam-se com a chave importada');
    assert.equal(r.logo, 'logótipo-reposto');
    assert.ok(r.anexos.length && r.anexos.every(a => a.tamanho === e['anexos/' + a.ficheiro].length - require('../cifra').CABECA), JSON.stringify(r.anexos));
    assert.ok(r.anexos.every(a => !fs.existsSync(path.join(reposto, 'anexos', a.ficheiro))) && !fs.existsSync(path.join(reposto, 'logo.png')));
    assert.ok(fs.existsSync(path.join(reposto, 'fiscal', 'chave-privada.pem')));
  } finally { fs.rmSync(reposto, { recursive: true, force: true }); }
});

// Cópia automática diária em data/copias: o mesmo ZIP da cópia manual, uma por dia, ficam as últimas 14.
test('cópia automática: uma por dia em data/copias, com o conteúdo da cópia manual, e rotação às 14', async () => {
  const jget = url => fetch(base + '/api/' + url, { headers: { Cookie: cookie } }).then(r => r.json());
  const copias = path.join(dir, 'copias'), lista = () => fs.readdirSync(copias).sort();
  D.gravarFicheiro('logo.png', Buffer.from('logótipo-da-clínica'), 'image/png'); // o logótipo carregado em Configuração › Empresa / clínica (vive na base de dados)
  const f = await copiaAutomatica('2026-01-01');
  assert.equal(f, path.join(copias, 'clinica-copia-2026-01-01.zip'));
  assert.equal(await copiaAutomatica('2026-01-01'), null, 'a do dia já existe: não se repete');
  const e = lerZip(fs.readFileSync(f));
  assert.ok(e['clinica.sql'] && e['fiscal/chave-privada.pem'], 'base de dados e chave de assinatura');
  assert.ok(Object.keys(e).some(n => n.startsWith('anexos/')), 'anexos');
  assert.equal(e['logo.png'].toString(), 'logótipo-da-clínica', 'o logótipo da clínica vai na cópia');
  assert.equal(e['fiscal/estado.json'], undefined);
  assert.ok(!Object.keys(e).some(n => n.startsWith('copias/')), 'as cópias não vão dentro das cópias');
  assert.equal(e['clinica.sql'].toString().split("'Paciente Backup'").length - 1, 1, 'os dados vão na cópia');
  if (process.platform !== 'win32') { assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.equal(fs.statSync(copias).mode & 0o777, 0o700); }
  // 16 dias seguidos: ficam os 14 mais recentes e nenhum ficheiro temporário
  for (let d = 2; d <= 16; d++) await copiaAutomatica(`2026-01-${String(d).padStart(2, '0')}`);
  assert.deepEqual(lista(), Array.from({ length: 14 }, (_, k) => `clinica-copia-2026-01-${String(k + 3).padStart(2, '0')}.zip`));
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.includes('backup')), []);
  // ficheiros de outra origem na pasta não são apagados pela rotação
  fs.writeFileSync(path.join(copias, 'notas.txt'), 'x');
  await copiaAutomatica('2026-01-17');
  assert.ok(lista().includes('notas.txt') && !lista().includes('clinica-copia-2026-01-03.zip') && lista().includes('clinica-copia-2026-01-17.zip'));
  const est = await jget('backup/estado');
  assert.deepEqual([est.automatica_em, est.automaticas, est.max, est.pasta], ['2026-01-17', 14, 14, copias]);
});

test('estado das cópias: a data da descarregada só muda com a cópia manual; só o administrador o vê; não se altera pela configuração', async () => {
  const jget = url => fetch(base + '/api/' + url, { headers: { Cookie: cookie } }).then(r => r.json());
  const cfg = await jget('config');
  assert.match(cfg.instalado_em, /^\d{4}-\d\d-\d\d$/, 'a instalação fica datada: é dela que conta o aviso enquanto não houver cópia descarregada');
  const antes = (await jget('backup/estado')).descarregada_em;
  await copiaAutomatica('2026-02-01');
  assert.equal((await jget('backup/estado')).descarregada_em, antes, 'a cópia automática fica no mesmo disco: não conta como guardada fora');
  await (await fetch(base + '/api/backup', { headers: { Cookie: cookie } })).arrayBuffer();
  assert.match((await jget('backup/estado')).descarregada_em, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.equal((await jget('config')).backup_descarregado_em, (await jget('backup/estado')).descarregada_em, 'vai nos lookups para a faixa do topo');
  const put = await fetch(base + '/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ backup_descarregado_em: '2099-01-01 00:00' }) });
  assert.equal(put.status, 400);
  assert.equal((await fetch(base + '/api/backup/estado')).status, 401);
});

test('diasSemCopia (faixa do topo): conta desde a última cópia descarregada ou, sem nenhuma, desde a instalação', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'core.js'), 'utf8');
  const diasSemCopia = new Function(src.slice(src.indexOf('function diasSemCopia'), src.indexOf('// ---------- faixa global')) + '; return diasSemCopia;')();
  const hoje = new Date(2026, 11, 14, 15);
  assert.equal(diasSemCopia({ backup_descarregado_em: '2026-12-14 09:00' }, hoje), 0);
  assert.equal(diasSemCopia({ backup_descarregado_em: '2026-12-06 23:59', instalado_em: '2020-01-01' }, hoje), 8);
  assert.equal(diasSemCopia({ instalado_em: '2026-12-07' }, hoje), 7);
  assert.equal(diasSemCopia({}, hoje), 0);
});

// Fecho limpo: o servidor verifica a integridade fiscal também ao fechar (SIGINT/SIGTERM), como no arranque.
test('ao fechar o servidor (SIGTERM) corre a verificação de integridade fiscal e sai com código 0', { skip: process.platform === 'win32' }, async () => {
  const { spawn } = require('node:child_process');
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-fecho-'));
  try {
    const porta = await new Promise(res => { const x = require('node:net').createServer().listen(0, '127.0.0.1', () => { const n = x.address().port; x.close(() => res(n)); }); });
    const filho = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, DATA_DIR: d2, PORT: String(porta), ADMIN_PASSWORD: 'segredo-de-teste' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; filho.stdout.on('data', c => { out += c; }); filho.stderr.on('data', c => { out += c; });
    await new Promise((res, rej) => { filho.stdout.on('data', () => /servidor ativo/.test(out) && res()); filho.on('exit', c => rej(new Error('o servidor saiu ' + c + ': ' + out))); });
    // a base de dados só se abre daqui depois de o servidor sair (uma pasta do Postgres embutido não se abre em dois processos)
    const p2 = n => String(n).padStart(2, '0'), agora = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    const arranque = agora();
    await new Promise(r => setTimeout(r, 1100)); // a data da verificação tem resolução de 1 s
    filho.removeAllListeners('exit');
    const codigo = new Promise(r => filho.on('exit', (c, sinal) => r(c ?? sinal)));
    filho.kill('SIGTERM');
    assert.equal(await codigo, 0, out);
    assert.match(out, /Verificação de integridade ao fechar: \d+ documentos, sem problemas/);
    const db = require('../db-worker').abrir(d2);
    const quando = JSON.parse(db.q("SELECT valor FROM config WHERE chave='fiscal_integridade'").rows[0].valor).quando;
    db.fechar();
    assert.ok(quando > arranque, 'a verificação do fecho ficou registada');
  } finally { fs.rmSync(d2, { recursive: true, force: true }); }
});

test('a base de dados e a pasta de dados ficam só para o dono (700)', { skip: process.platform === 'win32' }, () => {
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700); // a base de dados é a pasta pg, lá dentro
});
