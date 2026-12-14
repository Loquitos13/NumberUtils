'use strict';
// Núcleo fiscal (docs/spec-faturacao-certificada.md §1–3): assinatura, cadeia, ATCUD, string QR, séries, imutabilidade,
// integridade, reposição de cópias, formação, legado. Superfície HTTP numa base temporária + funções puras de fiscal.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-fiscal-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
// base "antiga": um documento emitido pela versão anterior (sem assinatura) tem de ficar como legado
{
  const velha = new DatabaseSync(path.join(dir, 'clinica.db'));
  velha.exec(`CREATE TABLE documentos (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, numero TEXT, paciente_id INTEGER, entidade_id INTEGER, medico_id INTEGER,
      data TEXT, total_base REAL DEFAULT 0, total_iva REAL DEFAULT 0, total REAL DEFAULT 0, estado TEXT DEFAULT 'emitido', ref_documento_id INTEGER, notas TEXT,
      user_id INTEGER, criado_em TEXT DEFAULT (datetime('now','localtime')));
    INSERT INTO documentos (tipo, numero, data, total_base, total) VALUES ('FR', 'FR 2025/7', '2025-03-01', 40, 40);`);
  velha.close();
}
const { server } = require('../server');
const D = require('../db');
const F = require('../fiscal');

let base, cookie = '';
async function api(metodo, url, corpo, ck = cookie) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const recusa = async (status, ...a) => { const r = await api(...a); assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ANO = hoje().slice(0, 4);
const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
const doc = (tipo, paciente_id, linhas, extra = {}) => ok('POST', 'documentos', { tipo, paciente_id, linhas, ...extra });
const saldo = async p => (await ok('GET', `pacientes/${p}/contacorrente`)).saldo;
const eventos = async tipo => (await ok('GET', 'fiscal/eventos')).filter(e => e.tipo === tipo);
const paciente = async (nome, extra = {}) => (await ok('POST', 't/pacientes', { nome, ...extra })).id;
const pem = () => api('GET', 'fiscal/chave-publica').then(r => r.body);
const mensagem = (d, anterior) => `${d.data};${d.system_entry_date};${d.numero};${d.total.toFixed(2)};${anterior || ''}`;
const assinaturaValida = async (d, anterior) => crypto.verify('RSA-SHA1', Buffer.from(mensagem(d, anterior)), await pem(), Buffer.from(d.hash, 'base64'));

let pid, ckRec;
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  pid = await paciente('Paciente Fiscal');
  await ok('POST', 'users', { nome: 'Receção', login: 'rec', password: 'provisoria1', perfil: 'rececao' });
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'rec', password: 'provisoria1' }) });
  ckRec = r.headers.get('set-cookie').split(';')[0];
  await api('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ckRec);
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- funções puras ----------
test('mensagem a assinar: exemplos literais do Despacho 8632/2014 (o 1.º documento termina em ";")', () => {
  assert.equal(F.mensagemAssinar({ data: '2010-05-18', system_entry_date: '2010-05-18T11:22:19', numero: 'FAC 001/14', total: 3.12 }),
    '2010-05-18;2010-05-18T11:22:19;FAC 001/14;3.12;');
  assert.equal(F.mensagemAssinar({ data: '2010-05-18', system_entry_date: '2010-05-18T15:43:25', numero: 'FAC 001/15', total: 25.62, hash_anterior: 'abc+/=' }),
    '2010-05-18;2010-05-18T15:43:25;FAC 001/15;25.62;abc+/=');
  assert.equal(F.mensagemAssinar({ data: '2026-01-02', system_entry_date: '2026-01-02T08:00:00', numero: 'FT 2026/1', total: 50 }), '2026-01-02;2026-01-02T08:00:00;FT 2026/1;50.00;');
});

test('ATCUD = código de validação + "-" + sequência; sem código fica "0"', () => {
  assert.equal(F.atcud('CDF7T5HD', 12345), 'CDF7T5HD-12345');
  assert.equal(F.atcud('TES123TE', 4561), 'TES123TE-4561');
  assert.equal(F.atcud(null, 9), '0');
});

test('string QR byte a byte igual aos exemplos oficiais (Especificações Técnicas v1.1) e aos da clínica', () => {
  const h = (a, b, c, d) => a + 'x'.repeat(9) + b + 'x'.repeat(9) + c + 'x'.repeat(9) + d + 'x'.repeat(141); // Q = caracteres 1, 11, 21 e 31
  assert.equal(F.stringQR({ emitente_nif: '123456789', cliente_nif: '999999990', cliente_pais: 'PT', tipo: 'FS', data: '2019-08-12', numero: 'FS CDVF/12345',
    atcud: 'CDF7T5HD-12345', linhas: [{ iva_codigo: 'NOR', base: 0.65, imposto: 0.15 }], total_iva: 0.15, total: 0.80, hash: h('Y', 'h', 'G', 'V'), cert: 9999, info: 'NU;0.80' }),
  'A:123456789*B:999999990*C:PT*D:FS*E:N*F:20190812*G:FS CDVF/12345*H:CDF7T5HD-12345*I1:PT*I7:0.65*I8:0.15*N:0.15*O:0.80*Q:YhGV*R:9999*S:NU;0.80');
  assert.equal(F.stringQR({ emitente_nif: '123456789', cliente_nif: '999999990', cliente_pais: 'PT', tipo: 'GT', data: '2019-07-20', numero: 'GT G234CB/50987',
    atcud: 'GTVX4Y8B-50987', linhas: [], total_iva: 0, total: 0, hash: h('5', 'u', 'I', 'g'), cert: 9999 }),
  'A:123456789*B:999999990*C:PT*D:GT*E:N*F:20190720*G:GT G234CB/50987*H:GTVX4Y8B-50987*I1:0*N:0.00*O:0.00*Q:5uIg*R:9999');
  const clinica = { emitente_nif: '501234567', cliente_pais: 'PT', data: '2026-12-14', hash: h('a', 'B', '3', 'x'), cert: 9999 };
  assert.equal(F.stringQR({ ...clinica, tipo: 'FR', numero: 'FR A2026/15', atcud: 'JFX7K2MN-15', linhas: [{ iva_codigo: 'ISE', base: 50, imposto: 0 }], total_iva: 0, total: 50 }),
    'A:501234567*B:999999990*C:PT*D:FR*E:N*F:20261214*G:FR A2026/15*H:JFX7K2MN-15*I1:PT*I2:50.00*N:0.00*O:50.00*Q:aB3x*R:9999');
  assert.equal(F.stringQR({ ...clinica, cliente_nif: '123456789', tipo: 'FT', numero: 'FT A2026/16', atcud: 'JFX7K2MN-16',
    linhas: [{ iva_codigo: 'NOR', base: 100, imposto: 23 }, { iva_codigo: 'ISE', base: 30, imposto: 0 }, { iva_codigo: 'ISE', base: 20, imposto: 0 }], total_iva: 23, total: 173 }),
  'A:501234567*B:123456789*C:PT*D:FT*E:N*F:20261214*G:FT A2026/16*H:JFX7K2MN-16*I1:PT*I2:50.00*I7:100.00*I8:23.00*N:23.00*O:173.00*Q:aB3x*R:9999');
});

test('identificador de série e código de validação: regras da AT', () => {
  for (const bom of ['2027', 'P2026', 'A.2026', 'cl-1_b', 'x'.repeat(35)]) assert.doesNotThrow(() => F.validarIdentificador(bom), bom);
  for (const mau of ['', 'AT2026', 'at1', 'A 2026', 'A/2026', '.A', 'A..B', 'A-', 'ç1', 'x'.repeat(36)]) assert.throws(() => F.validarIdentificador(mau), { status: 400 }, mau);
  for (const bom of ['CDF7T5HD', 'JFX7K2MN', 'BCDFGHJKLMNP']) assert.equal(F.validarCodigo(bom), null, bom);
  for (const mau of ['', 'CDF7T5H', 'CDF7T5H0', 'CDF7T5H1', 'CDE7T5HD', 'cdf7t5hd', 'CDF7-5HD']) assert.throws(() => F.validarCodigo(mau), { status: 400 }, mau);
  assert.match(F.validarCodigo('AAJFJ2K6J4'), /teste/i); // códigos de teste da AT: aceites com aviso
});

// ---------- preparação ----------
let fr1, fr2;
test('emissão assinada: 172 caracteres, verificável com a chave pública (e com o openssl), cadeia por série e tipo', async () => {
  fr1 = await doc('FR', pid, [L(50)]);
  assert.equal(fr1.numero, `FR P${ANO}/1`);
  assert.match(fr1.numero, /^[^ ]+ [^/^ ]+\/[0-9]+$/);
  assert.equal(fr1.hash.length, 172);
  assert.equal(fr1.hash_control, '1');
  assert.match(fr1.system_entry_date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
  assert.equal(await assinaturaValida(fr1, ''), true, 'o 1.º documento da série assina uma mensagem terminada em ";"');
  fr2 = await doc('FR', pid, [L(25.62)]);
  assert.equal(fr2.numero, `FR P${ANO}/2`);
  assert.equal(await assinaturaValida(fr2, fr1.hash), true, 'encadeado com o hash do anterior');
  assert.equal(await assinaturaValida(fr2, ''), false);
  const ft1 = await doc('FT', pid, [L(10)]);
  assert.equal(ft1.numero, `FT P${ANO}/1`);
  assert.equal(await assinaturaValida(ft1, ''), true, 'cada tipo tem a sua cadeia');
  const fr3 = await doc('FR', pid, [L(5)]);
  assert.equal(await assinaturaValida(fr3, fr2.hash), true);

  const chave = await pem();
  assert.match(chave, /^-----BEGIN PUBLIC KEY-----/);
  assert.equal(crypto.createPublicKey(chave).asymmetricKeyDetails.modulusLength, 1024);
  if (spawnSync('openssl', ['version']).status === 0) {
    const f = n => path.join(dir, n);
    fs.writeFileSync(f('pub.pem'), chave); fs.writeFileSync(f('msg.txt'), mensagem(fr2, fr1.hash)); fs.writeFileSync(f('sig.bin'), Buffer.from(fr2.hash, 'base64'));
    assert.match(execFileSync('openssl', ['dgst', '-sha1', '-verify', f('pub.pem'), '-signature', f('sig.bin'), f('msg.txt')]).toString(), /Verified OK/);
  }
});

test('em preparação o ATCUD é "0"; a string QR fica congelada no documento com os campos pela ordem oficial', async () => {
  assert.equal(fr1.atcud, '0');
  assert.equal(fr1.ambiente, 'preparacao');
  const q = fr1.hash[0] + fr1.hash[10] + fr1.hash[20] + fr1.hash[30];
  assert.equal(fr1.qr, `A:500000000*B:999999990*C:PT*D:FR*E:N*F:${hoje().replace(/-/g, '')}*G:FR P${ANO}/1*H:0*I1:PT*I2:50.00*N:0.00*O:50.00*Q:${q}*R:0`);
  assert.equal((await ok('GET', `documentos/${fr1.id}`)).qr, fr1.qr);
  const nor = (await ok('GET', 't/ivas')).find(i => i.codigo === 'NOR' && i.regiao === 'PT');
  const p = await paciente('Com NIF', { nif: '123456789' });
  const misto = await doc('FT', p, [L(30), { descricao: 'Escova', preco: 100, iva_id: nor.id }]);
  assert.match(misto.qr, /^A:500000000\*B:123456789\*C:PT\*D:FT\*E:N\*F:\d{8}\*G:FT P\d{4}\/2\*H:0\*I1:PT\*I2:30\.00\*I7:100\.00\*I8:23\.00\*N:23\.00\*O:153\.00\*Q:.{4}\*R:0$/);
  assert.deepEqual([misto.cliente_nome, misto.cliente_nif, misto.cliente_pais], ['Com NIF', '123456789', 'PT']);
  assert.deepEqual(misto.linhas.map(l => [l.iva_codigo, l.isencao_cod, l.unidade]), [['ISE', 'M07', 'UN'], ['NOR', null, 'UN']]);
});

test('recibo passa a RG: numerado e com ATCUD/QR, mas sem assinatura; vários meios com código SAF-T', async () => {
  const p = await paciente('Recibos');
  const ft = await doc('FT', p, [L(80)]);
  const rg = await ok('POST', 'recibos', { paciente_id: p, valor: 30, documento_ids: [ft.id], metodo: 'Multibanco' });
  assert.deepEqual([rg.tipo, rg.numero, rg.hash, rg.atcud, rg.total], ['RG', `RG P${ANO}/1`, null, '0', 30]);
  assert.match(rg.qr, /\*D:RG\*E:N\*.*\*I1:0\*N:0\.00\*O:30\.00\*Q:0\*R:0$/);
  assert.deepEqual(rg.pagamentos.map(x => [x.metodo, x.mecanismo, x.valor]), [['Multibanco', 'CD', 30]]);
  assert.equal(await saldo(p), 50);
  const fr = await doc('FR', p, [L(60)], { pagamentos: [{ mecanismo: 'NU', valor: 20 }, { metodo: 'MB Way', valor: 40 }] });
  assert.deepEqual(fr.pagamentos.map(x => [x.mecanismo, x.valor]), [['NU', 20], ['OU', 40]]);
  assert.equal(await saldo(p), 50);
  await recusa(400, 'POST', 'documentos', { tipo: 'FR', paciente_id: p, linhas: [L(60)], pagamentos: [{ mecanismo: 'NU', valor: 59 }] }); // FR só se recebido = total
  await recusa(400, 'POST', 'documentos', { tipo: 'FR', paciente_id: p, linhas: [L(60)], pagamentos: [{ mecanismo: 'ZZ', valor: 60 }] });
  assert.equal(F.MECANISMOS['Numerário'], 'NU');
});

test('documento emitido é imutável mesmo por SQL direto (triggers); só a anulação e o contador de impressões passam', () => {
  const sql = s => () => D.db.exec(s);
  for (const s of [`UPDATE documentos SET total=1 WHERE id=${fr1.id}`, `UPDATE documentos SET numero='FR X/9' WHERE id=${fr1.id}`, `UPDATE documentos SET hash='x' WHERE id=${fr1.id}`,
    `UPDATE documentos SET data='2020-01-01' WHERE id=${fr1.id}`, `UPDATE documentos SET cliente_nif='123456789' WHERE id=${fr1.id}`, `UPDATE documentos SET qr='x', atcud='y' WHERE id=${fr1.id}`,
    `UPDATE documentos SET legado=1 WHERE id=${fr1.id}`, `UPDATE documentos SET notas='x' WHERE id=${fr1.id}`, `UPDATE documentos SET estado='emissao' WHERE id=${fr1.id}`,
    `UPDATE documentos SET estado_motivo='x' WHERE id=${fr1.id}`, `UPDATE documentos SET impressoes=-1 WHERE id=${fr1.id}`, `DELETE FROM documentos WHERE id=${fr1.id}`,
    `UPDATE documento_linhas SET preco=1 WHERE documento_id=${fr1.id}`, `UPDATE documento_linhas SET descricao='x' WHERE documento_id=${fr1.id}`,
    `DELETE FROM documento_linhas WHERE documento_id=${fr1.id}`, `INSERT INTO documento_linhas (documento_id, descricao, total) VALUES (${fr1.id}, 'extra', 5)`,
    `UPDATE documento_linhas SET documento_id=${fr2.id} WHERE documento_id=${fr1.id}`]) assert.throws(sql(s), /emitido/, s);
  assert.doesNotThrow(sql(`UPDATE documentos SET impressoes=impressoes+1 WHERE id=${fr1.id}`));
  const d = D.get('SELECT * FROM documentos WHERE id=?', fr1.id);
  assert.deepEqual([d.total, d.numero, d.hash, d.impressoes], [50, fr1.numero, fr1.hash, 1]);
  assert.equal(D.get('SELECT COUNT(*) c FROM documento_linhas WHERE documento_id=?', fr1.id).c, 1);
});

test('anulação: mantém número, hash e linhas; regista motivo, utilizador e data; bloqueada com NC ou recibo ativos', async () => {
  const p = await paciente('Anulações');
  const ft = await doc('FT', p, [L(100)]);
  await recusa(400, 'POST', `documentos/${ft.id}/anular`, {}); // sem motivo
  const nc = await doc('NC', p, [L(40)], { ref_documento_id: ft.id, ref_motivo: 'desconto' });
  assert.match(nc.numero, /^NC P\d{4}\/\d+$/);
  assert.deepEqual(nc.linhas.map(l => [l.ref_documento, l.ref_motivo]), [[ft.numero, 'desconto']]);
  assert.equal(await saldo(p), 60);
  await recusa(409, 'POST', `documentos/${ft.id}/anular`, { motivo: 'engano' }); // tem NC ativa
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, linhas: [L(60.01)] }); // acima do saldo creditável
  const outro = await paciente('Outro');
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: outro, ref_documento_id: ft.id, linhas: [L(5)] }); // outro cliente
  const erro = await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, ref_motivo: 'erro', linhas: [L(5)] });
  assert.match(erro.erro, /anul/i); // erro nos dados: anular e emitir novo (Ofício-Circulado 25120/2026)
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, ref_motivo: 'porque sim', linhas: [L(5)] });
  const an = await ok('POST', `documentos/${nc.id}/anular`, { motivo: 'NC por engano' });
  assert.deepEqual([an.estado, an.numero, an.hash, an.estado_motivo, an.estado_por, an.linhas.length], ['anulado', nc.numero, nc.hash, 'NC por engano', 1, 1]);
  assert.match(an.estado_em, /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/);
  assert.equal(await saldo(p), 100);
  const rg = await ok('POST', 'recibos', { paciente_id: p, valor: 10, documento_ids: [ft.id] });
  await recusa(409, 'POST', `documentos/${ft.id}/anular`, { motivo: 'engano' }); // tem recibo ativo
  await ok('POST', `documentos/${rg.id}/anular`, { motivo: 'cheque devolvido' });
  const ftAn = await ok('POST', `documentos/${ft.id}/anular`, { motivo: 'engano' });
  assert.deepEqual([ftAn.estado, ftAn.numero, ftAn.hash, ftAn.total], ['anulado', ft.numero, ft.hash, 100]);
  assert.equal(await saldo(p), 0);
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, linhas: [L(5)] }); // NC sobre anulado
  await recusa(400, 'POST', `documentos/${ft.id}/anular`, { motivo: 'outra vez' });
});

test('NC não pode creditar numa linha mais do que essa linha vale', async () => {
  const p = await paciente('NC por linha');
  const trat = async preco => (await ok('POST', 't/tratamentos', { paciente_id: p, descricao: 'T' + preco, preco, iva: 0, estado: 'realizado', data: hoje() })).id;
  const a = await trat(30), b = await trat(70);
  const ft = await doc('FT', p, [{ tratamento_id: a, descricao: 'T30', preco: 30 }, { tratamento_id: b, descricao: 'T70', preco: 70 }]);
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, linhas: [{ tratamento_id: a, descricao: 'T30', preco: 40 }] });
  await doc('NC', p, [{ tratamento_id: a, descricao: 'T30', preco: 20 }], { ref_documento_id: ft.id });
  await recusa(400, 'POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, linhas: [{ tratamento_id: a, descricao: 'T30', preco: 10.01 }] });
  await doc('NC', p, [{ tratamento_id: a, descricao: 'T30', preco: 10 }], { ref_documento_id: ft.id });
  assert.equal(await saldo(p), 70);
});

test('datas e sequência: nem futuras nem anteriores ao último da série; relógio atrasado pede confirmação', async () => {
  const dia = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  await recusa(400, 'POST', 'documentos', { tipo: 'FR', paciente_id: pid, data: dia(1), linhas: [L(10)] });
  await recusa(400, 'POST', 'documentos', { tipo: 'FR', paciente_id: pid, data: '2026-02-30', linhas: [L(10)] });
  if (dia(-1).slice(0, 4) === ANO) await recusa(400, 'POST', 'documentos', { tipo: 'FR', paciente_id: pid, data: dia(-1), linhas: [L(10)] });
  const antes = (await ok('GET', 'fiscal/series')).find(s => s.tipo_doc === 'FR' && s.estado === 'A');
  D.run("UPDATE series_fiscais SET ultimo_system_entry='2999-01-01T00:00:00' WHERE id=?", antes.id);
  const r = await recusa(409, 'POST', 'documentos', { tipo: 'FR', paciente_id: pid, linhas: [L(10)] });
  assert.equal(r.codigo, 'relogio');
  assert.equal((await ok('GET', 'fiscal/series')).find(s => s.id === antes.id).ultimo, antes.ultimo, 'a recusa não gasta número');
  const d = await doc('FR', pid, [L(10)], { confirmar_relogio: true });
  assert.equal(d.numero, `FR P${ANO}/${antes.ultimo + 1}`);
});

test('fatura simplificada: limite legal de 100 € e limite configurável abaixo disso', async () => {
  await recusa(400, 'POST', 'documentos', { tipo: 'FS', paciente_id: pid, linhas: [L(100.01)] });
  await doc('FS', pid, [L(100)]);
  await recusa(400, 'PUT', 'fiscal/config', { fiscal_fs_limite: 150 });
  await ok('PUT', 'fiscal/config', { fiscal_fs_limite: 50 });
  await recusa(400, 'POST', 'documentos', { tipo: 'FS', paciente_id: pid, linhas: [L(60)] });
  await ok('PUT', 'fiscal/config', { fiscal_fs_limite: 100 });
});

test('isenção ↔ taxa: 0 % exige código e motivo (6–60); taxa > 0 não os pode ter; quantidades, preços e descontos válidos', async () => {
  const semMotivo = await ok('POST', 't/ivas', { taxa: 0, descricao: 'Zero sem motivo', regiao: 'PT', codigo: 'ISE' });
  await recusa(400, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [{ descricao: 'Ato', preco: 10, iva_id: semMotivo.id }] });
  const u = { id: 1 }, e = linha => () => F.emitir({ tipo: 'FT', paciente_id: pid, linhas: [{ descricao: 'Ato', preco: 10, qtd: 1, iva: 0, isencao_cod: 'M07', isencao_motivo: 'Isento artigo 9.º do CIVA', ...linha }] }, u);
  assert.throws(e({ iva: 23 }), { status: 400 }); // taxa > 0 com motivo de isenção
  assert.throws(e({ isencao_motivo: 'curto' }), { status: 400 });
  assert.throws(e({ isencao_motivo: 'x'.repeat(61) }), { status: 400 });
  assert.throws(e({ isencao_cod: null }), { status: 400 });
  assert.throws(e({ qtd: 0 }), { status: 400 });
  assert.throws(e({ preco: -1 }), { status: 400 });
  assert.throws(e({ desconto_pct: 101 }), { status: 400 });
  assert.throws(e({ desconto_pct: -1 }), { status: 400 });
  assert.throws(e({ desconto_pct: 100 }), { status: 400 }); // total zero sem ser oferta
  const antes = D.get("SELECT COUNT(*) c FROM documentos WHERE tipo='FT'").c;
  const id = F.emitir({ tipo: 'FT', paciente_id: pid, linhas: [{ descricao: 'Ato', preco: 10, qtd: 2, iva: 23, desconto_pct: 50 }] }, u);
  const d = await ok('GET', `documentos/${id}`);
  assert.deepEqual([d.total_base, d.total_iva, d.total, d.linhas[0].desconto_valor, d.linhas[0].iva_codigo], [10, 2.3, 12.3, 10, 'NOR']);
  assert.equal(D.get("SELECT COUNT(*) c FROM documentos WHERE tipo='FT'").c, antes + 1, 'as recusas não deixam documentos');
});

test('adquirente: sem NIF fica consumidor final (999999990); faturar a uma entidade exige o NIF dela', async () => {
  assert.equal(fr1.cliente_nif, '999999990');
  await recusa(400, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, nif: '123456780', linhas: [L(10)] }); // NIF inválido
  const comNif = await doc('FT', pid, [L(10)], { nif: '123456789' });
  assert.equal(comNif.cliente_nif, '123456789');
  const ent = await ok('POST', 't/entidades', { nome: 'Seguradora X' });
  await recusa(400, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, entidade_id: ent.id, faturar_entidade: true, linhas: [L(10)] });
  await ok('PUT', `t/entidades/${ent.id}`, { nif: '500000000' });
  const d = await doc('FT', pid, [L(10)], { entidade_id: ent.id, faturar_entidade: true });
  assert.deepEqual([d.cliente_nome, d.cliente_nif], ['Seguradora X', '500000000']);
});

test('dados mestres bloqueados depois de haver documentos: NIF do paciente e designação do serviço', async () => {
  const p = await paciente('Mestre');
  const s = await ok('POST', 't/servicos', { codigo: 'ZZ1', nome: 'Serviço faturado', preco: 10 });
  await doc('FT', p, [{ descricao: 'Serviço faturado', preco: 10, servico_id: s.id }]);
  await ok('PUT', `t/pacientes/${p}`, { nif: '123456789' }); // estava vazio: pode preencher
  await recusa(409, 'PUT', `t/pacientes/${p}`, { nif: '500000000' });
  await ok('PUT', `t/pacientes/${p}`, { nif: '123456789', telemovel: '910000000' });
  await recusa(409, 'PUT', `t/servicos/${s.id}`, { nome: 'Outro nome' });
  await ok('PUT', `t/servicos/${s.id}`, { nome: 'Serviço faturado', preco: 12, ativo: 0 });
  await recusa(409, 'DELETE', `t/servicos/${s.id}`);
});

test('orçamento: rascunho editável; "emitir" assina-o como OR e fica imutável; pró-forma sai assinada como PF', async () => {
  const p = await paciente('Orçamentos');
  const o = await ok('POST', 'orcamentos', { paciente_id: p, linhas: [L(300)] });
  assert.equal(o.documento_id, null);
  assert.equal((await ok('PUT', `orcamentos/${o.id}`, { paciente_id: p, linhas: [L(350)] })).total, 350);
  const em = await ok('POST', `orcamentos/${o.id}/emitir`);
  assert.deepEqual([em.numero, em.total, em.estado], [`OR P${ANO}/1`, 350, 'aberto']);
  const d = await ok('GET', `documentos/${em.documento_id}`);
  assert.deepEqual([d.tipo, d.numero, d.hash.length, d.total], ['OR', em.numero, 172, 350]);
  assert.equal(await assinaturaValida(d, ''), true);
  assert.match(d.qr, /\*D:OR\*E:N\*/);
  await recusa(409, 'PUT', `orcamentos/${o.id}`, { paciente_id: p, linhas: [L(1)] });
  await recusa(409, 'DELETE', `orcamentos/${o.id}`);
  await recusa(409, 'POST', `orcamentos/${o.id}/emitir`);
  assert.equal(await saldo(p), 0); // um orçamento não mexe na conta
  assert.equal((await ok('GET', `documentos?paciente_id=${p}`)).length, 0, 'os orçamentos não aparecem na lista de faturação');
  const an = await ok('POST', `orcamentos/${o.id}/anular`, { motivo: 'valores errados' });
  assert.equal(an.estado, 'anulado');
  assert.equal((await ok('GET', `documentos/${em.documento_id}`)).estado, 'anulado');
  const pf = await doc('PF', p, [L(80)]);
  assert.deepEqual([pf.numero, pf.hash.length], [`PF P${ANO}/1`, 172]);
  assert.equal(await saldo(p), 0);
});

test('modo de formação: série F, documentos marcados e fora dos saldos e das estatísticas; só o admin liga', async () => {
  const p = await paciente('Formação');
  const antes = (await ok('GET', 'dashboard')).faturado_hoje;
  await recusa(403, 'POST', 'fiscal/formacao', { ativo: true }, ckRec);
  assert.equal((await ok('POST', 'fiscal/formacao', { ativo: true })).formacao, true);
  const f = await doc('FR', p, [L(500)]);
  assert.deepEqual([f.numero, f.formacao, f.hash.length], [`FR F${ANO}/1`, 1, 172]);
  assert.equal((await ok('GET', 'fiscal/series')).find(s => s.id === f.serie_id).tipo_serie, 'F');
  assert.equal((await ok('POST', 'fiscal/formacao', { ativo: false })).formacao, false);
  assert.deepEqual(await ok('GET', `pacientes/${p}/contacorrente`).then(c => [c.saldo, c.faturado, c.pago, c.movimentos.length]), [0, 0, 0, 0]);
  assert.equal((await ok('GET', 'dashboard')).faturado_hoje, antes);
  assert.equal((await ok('GET', `estatisticas?de=${hoje()}&ate=${hoje()}`)).recebMetodo.reduce((a, r) => a + r.total, 0),
    D.get("SELECT COALESCE(SUM(p.valor),0) v FROM pagamentos p JOIN documentos d ON d.id=p.recibo_id WHERE p.estado='ativo' AND d.formacao=0").v);
  const real = await doc('FR', p, [L(20)]);
  assert.match(real.numero, /^FR P/);
  assert.equal(real.formacao, 0);
});

test('documentos anteriores a esta versão: legado, intactos e só de leitura', async () => {
  const leg = D.get("SELECT * FROM documentos WHERE numero='FR 2025/7'");
  assert.deepEqual([leg.legado, leg.hash, leg.serie_id, leg.total, leg.estado], [1, null, null, 40, 'emitido']);
  assert.equal((await ok('GET', `documentos/${leg.id}`)).numero, 'FR 2025/7');
  await recusa(409, 'POST', `documentos/${leg.id}/anular`, { motivo: 'não pode' });
  assert.equal(D.get('SELECT estado FROM documentos WHERE id=?', leg.id).estado, 'emitido');
  assert.equal((await ok('POST', 'fiscal/verificar')).ok, true, 'os legados não entram na verificação');
});

test('séries: criação validada, identificador único sem distinguir maiúsculas, código imutável depois do 1.º documento, fecho sem apagar', async () => {
  for (const identificador of ['AT2027', 'A 2027', 'x'.repeat(36)]) await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'ND', identificador });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'XX', identificador: 'S1' });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'ND', identificador: 'S1', codigo_validacao: 'CDE7T5H0' });
  const s = await ok('POST', 'fiscal/series', { tipo_doc: 'ND', identificador: 'Nd1' });
  assert.deepEqual([s.tipo_doc, s.classe, s.tipo_serie, s.ambiente, s.estado, s.ultimo, s.codigo_validacao], ['ND', 'SI', 'N', 'preparacao', 'A', 0, null]);
  await recusa(409, 'POST', 'fiscal/series', { tipo_doc: 'ND', identificador: 'ND1' });
  assert.match((await ok('PUT', `fiscal/series/${s.id}`, { codigo_validacao: 'AAJFJ2K6J4' })).aviso, /teste/i);
  assert.equal((await ok('PUT', `fiscal/series/${s.id}`, { codigo_validacao: 'JFX7K2MN' })).codigo_validacao, 'JFX7K2MN');
  const p = await paciente('Séries'); const ft = await doc('FT', p, [L(10)]);
  const nd = await doc('ND', p, [L(5)], { ref_documento_id: ft.id });
  assert.deepEqual([nd.numero, nd.atcud], ['ND Nd1/1', 'JFX7K2MN-1']);
  assert.match(nd.qr, /\*H:JFX7K2MN-1\*/);
  await recusa(409, 'PUT', `fiscal/series/${s.id}`, { codigo_validacao: 'CDF7T5HD' });
  assert.equal((await ok('PUT', `fiscal/series/${s.id}`, { estado: 'F' })).estado, 'F');
  await recusa(409, 'PUT', `fiscal/series/${s.id}`, { estado: 'A' }); // não se reabre
  assert.equal((await api('DELETE', `fiscal/series/${s.id}`)).status >= 400, true);
  assert.equal((await ok('GET', 'fiscal/series')).some(x => x.id === s.id), true);
  const s9 = await ok('POST', 'fiscal/series', { tipo_doc: 'ND', identificador: 'Nd9', num_inicial: 9 });
  assert.equal((await doc('ND', p, [L(5)], { ref_documento_id: ft.id })).numero, 'ND Nd9/9');
  assert.equal((await ok('GET', 'fiscal/series')).find(x => x.id === s9.id).ultimo, 9);
  assert.equal(F.seriesAtivas('ND').map(x => x.identificador).join(), 'Nd9');
});

test('chave privada: ficheiro 0600, nunca devolvida por nenhum endpoint; endpoints fiscais só para administradores', async () => {
  const f = path.join(dir, 'fiscal', 'chave-privada.pem');
  assert.match(fs.readFileSync(f, 'utf8'), /BEGIN PRIVATE KEY/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  for (const url of ['fiscal/estado', 'fiscal/config', 'fiscal/chave-publica', 'fiscal/series', 'fiscal/eventos', 'config', 'lookups', 'logs']) {
    const r = await api('GET', url);
    assert.equal(r.status, 200, url);
    assert.doesNotMatch(JSON.stringify(r.body), /PRIVATE KEY|chave-privada/, url);
  }
  for (const [m, url] of [['GET', 'fiscal/estado'], ['GET', 'fiscal/config'], ['PUT', 'fiscal/config'], ['GET', 'fiscal/chave-publica'], ['GET', 'fiscal/series'], ['POST', 'fiscal/series'],
    ['PUT', 'fiscal/series/1'], ['POST', 'fiscal/producao'], ['POST', 'fiscal/verificar'], ['GET', 'fiscal/eventos'], ['POST', 'fiscal/formacao']]) {
    assert.equal((await api(m, url, m === 'GET' ? undefined : {}, ckRec)).status, 403, `${m} ${url}`);
  }
  assert.equal((await eventos('chave gerada')).length, 1);
  const est = await ok('GET', 'fiscal/estado');
  assert.deepEqual([est.ambiente, est.chave_versao, est.chave_presente, est.integridade.ok, est.bloqueada], ['preparacao', 1, true, true, false]);
  const zip = Buffer.from(await (await fetch(base + '/api/backup', { headers: { Cookie: cookie } })).arrayBuffer());
  assert.equal(zip.includes('fiscal/chave-privada.pem'), true, 'a cópia de segurança leva a pasta fiscal/');
  assert.equal(zip.includes('fiscal/estado.json'), false, 'o estado das séries fica no disco: é ele que denuncia a reposição');
});

test('reposição de uma cópia antiga: detetada pelo estado.json, conta, fecha as séries afetadas e abre outras', async () => {
  const f = path.join(dir, 'fiscal', 'estado.json');
  const est = JSON.parse(fs.readFileSync(f, 'utf8'));
  const fr = (await ok('GET', 'fiscal/series')).find(s => s.tipo_doc === 'FR' && s.estado === 'A' && s.tipo_serie === 'N');
  assert.equal(est.series[fr.id], fr.ultimo, 'o estado.json acompanha a base de dados');
  est.series[fr.id] = fr.ultimo + 3; // a base de dados ficou "atrás": foi reposta uma cópia
  fs.writeFileSync(f, JSON.stringify(est));
  F.arranque();
  assert.equal((await eventos('reposição detetada')).length, 1);
  assert.equal((await ok('GET', 'fiscal/estado')).reposicoes, 1);
  const series = await ok('GET', 'fiscal/series');
  assert.equal(series.find(s => s.id === fr.id).estado, 'F');
  const d = await doc('FR', pid, [L(10)]);
  assert.equal(d.numero, `FR P${ANO}.R1/1`);
  assert.equal(await assinaturaValida(d, ''), true);
  F.arranque();
  assert.equal((await eventos('reposição detetada')).length, 1, 'não volta a disparar');
});

// ---------- produção ----------
const COD = { FT: 'CDF7T5HD', FR: 'JFX7K2MN', NC: 'GTVX4Y8B', RG: 'RGX7K2MN', OR: 'BCDFGHJK' };
test('produção: só entra com tudo o que a certificação exige; sem caminho de volta', async () => {
  const falta = await recusa(409, 'POST', 'fiscal/producao');
  assert.equal(falta.erro.includes('certificado'), true);
  assert.equal((await ok('GET', 'fiscal/estado')).checklist.filter(c => !c.ok).length >= 3, true);
  await recusa(400, 'PUT', 'fiscal/config', { fiscal_cert_numero: 10000 });
  await recusa(400, 'PUT', 'fiscal/config', { fiscal_produtor_nif: '123456780' });
  await recusa(400, 'PUT', 'fiscal/config', { oferta_modo: 'talvez' });
  const c = await ok('PUT', 'fiscal/config', { fiscal_cert_numero: 9999, fiscal_produtor_nif: '123456789', fiscal_produtor_nome: 'Produtor, Lda', fiscal_mbway: 'TB', oferta_modo: 'fatura', oferta_isencao: 'M07', fiscal_ambiente: 'producao' });
  assert.deepEqual([c.fiscal_cert_numero, c.fiscal_ambiente, c.fiscal_mbway, c.oferta_modo, c.oferta_isencao], ['9999', 'preparacao', 'TB', 'fatura', 'M07']);
  await recusa(400, 'PUT', 'config', { fiscal_ambiente: 'producao' }); // a configuração genérica não mexe nas chaves fiscais
  await recusa(400, 'PUT', 'config', { fiscal_cert_numero: '1' });
  await recusa(409, 'POST', 'fiscal/producao'); // faltam as séries
  for (const t of ['FT', 'FR', 'NC', 'RG']) await ok('POST', 'fiscal/series', { tipo_doc: t, identificador: ANO, ambiente: 'producao', codigo_validacao: COD[t] });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'OR', identificador: ANO, ambiente: 'producao', codigo_validacao: 'AAJFJ2K6J4' }); // código de teste não vale em produção
  const or = await ok('POST', 'fiscal/series', { tipo_doc: 'OR', identificador: ANO, ambiente: 'producao' });
  await recusa(409, 'POST', 'fiscal/producao'); // OR ainda sem código
  await ok('PUT', `fiscal/series/${or.id}`, { codigo_validacao: COD.OR });
  assert.equal((await doc('FR', pid, [L(10)])).atcud, '0', 'até entrar em produção continua a usar as séries de preparação');
  const est = await ok('POST', 'fiscal/producao');
  assert.deepEqual([est.ambiente, est.checklist.every(x => x.ok)], ['producao', true]);
  assert.equal((await eventos('entrada em produção')).length, 1);
  assert.equal((await ok('GET', 'fiscal/series')).filter(s => s.ambiente === 'preparacao' && s.estado === 'A').length, 0, 'séries de preparação fechadas');
  assert.equal((await ok('PUT', 'fiscal/config', { fiscal_ambiente: 'preparacao' })).fiscal_ambiente, 'producao');
  await recusa(400, 'PUT', 'config', { fiscal_ambiente: 'preparacao' });
  await recusa(400, 'PUT', 'fiscal/config', { fiscal_cert_numero: 0 });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'FS', identificador: 'P9', ambiente: 'preparacao' });
});

test('em produção: ATCUD real, nunca "0"; sem código de validação não se emite', async () => {
  const d = await doc('FR', pid, [L(50)]);
  assert.deepEqual([d.numero, d.atcud, d.ambiente], [`FR ${ANO}/1`, `${COD.FR}-1`, 'producao']);
  const q = d.hash[0] + d.hash[10] + d.hash[20] + d.hash[30];
  assert.equal(d.qr, `A:500000000*B:999999990*C:PT*D:FR*E:N*F:${hoje().replace(/-/g, '')}*G:FR ${ANO}/1*H:${COD.FR}-1*I1:PT*I2:50.00*N:0.00*O:50.00*Q:${q}*R:9999`);
  assert.equal(await assinaturaValida(d, ''), true);
  const semSerie = await recusa(409, 'POST', 'documentos', { tipo: 'FS', paciente_id: pid, linhas: [L(10)] });
  assert.match(semSerie.erro, /série/i);
  const fs_ = await ok('POST', 'fiscal/series', { tipo_doc: 'FS', identificador: ANO });
  assert.equal(fs_.ambiente, 'producao');
  const semCodigo = await recusa(409, 'POST', 'documentos', { tipo: 'FS', paciente_id: pid, linhas: [L(10)] });
  assert.match(semCodigo.erro, /código de validação/i);
  assert.equal((await ok('GET', 'fiscal/series')).find(s => s.id === fs_.id).ultimo, 0);
  await recusa(409, 'POST', 'documentos', { tipo: 'PF', paciente_id: pid, linhas: [L(10)] });
  const ft = await doc('FT', pid, [L(30)]);
  const rg = await ok('POST', 'recibos', { paciente_id: pid, valor: 30, documento_ids: [ft.id] });
  assert.deepEqual([rg.numero, rg.atcud, rg.hash], [`RG ${ANO}/1`, `${COD.RG}-1`, null]);
  assert.equal(D.get("SELECT COUNT(*) c FROM documentos WHERE ambiente='producao' AND (atcud IS NULL OR atcud='0' OR atcud NOT LIKE '%-%')").c, 0);
  assert.equal(D.get("SELECT COUNT(*) c FROM documentos WHERE ambiente='producao'").c, 3);
});

// ---------- integridade (adultera a base de dados: fica para o fim) ----------
test('integridade: total adulterado e linha apagada são detetados e bloqueiam a emissão até haver relato', async () => {
  assert.equal((await ok('POST', 'fiscal/verificar')).ok, true);
  const a = await doc('FT', pid, [L(11)]), b = await doc('FT', pid, [L(12)]), c = await doc('FT', pid, [L(13)]);
  D.db.exec('DROP TRIGGER fiscal_doc_upd; DROP TRIGGER fiscal_doc_del; DROP TRIGGER fiscal_lin_del');
  D.run('UPDATE documentos SET total=1, total_base=1 WHERE id=?', a.id);
  const v = await ok('POST', 'fiscal/verificar');
  assert.equal(v.ok, false);
  assert.equal(v.problemas.some(p => p.numero === a.numero && /assinatura/i.test(p.problema)), true, JSON.stringify(v.problemas));
  assert.equal((await eventos('falha de integridade')).length, 1);
  const est = await ok('GET', 'fiscal/estado');
  assert.deepEqual([est.integridade.ok, est.bloqueada], [false, true]);
  const r = await recusa(409, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(5)] });
  assert.equal(r.codigo, 'integridade');
  await recusa(409, 'POST', 'recibos', { paciente_id: pid, valor: 5, documento_ids: [b.id] });
  await recusa(400, 'POST', 'fiscal/verificar', { relato: 'curto' });
  const rel = await ok('POST', 'fiscal/verificar', { relato: 'Total da FT alterado por fora da aplicação; comunicado à AT.' });
  assert.deepEqual([rel.ok, rel.bloqueada], [false, false]);
  assert.equal((await eventos('relato de integridade')).length, 1);
  const d = await doc('FT', pid, [L(14)]);
  assert.equal(await assinaturaValida(d, c.hash), true);

  D.run('DELETE FROM documento_linhas WHERE documento_id=?', b.id);
  D.run('DELETE FROM documentos WHERE id=?', b.id);
  const v2 = await ok('POST', 'fiscal/verificar');
  assert.equal(v2.problemas.some(p => /falta|sequência/i.test(p.problema) && p.serie === `FT ${ANO}`), true, JSON.stringify(v2.problemas));
  assert.equal(v2.bloqueada, true, 'um problema novo volta a bloquear');
  await recusa(409, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(5)] });
  F.arranque(); // a verificação rápida do arranque também o vê, e repõe os triggers
  assert.equal((await ok('GET', 'fiscal/estado')).bloqueada, true);
  assert.throws(() => D.run('UPDATE documentos SET total=2 WHERE id=?', c.id), /emitido/);
});
