'use strict';
// Pedidos repetidos: POST /api/documentos e /api/recibos iguais (mesmo utilizador, paciente, tipo, valores e linhas) em menos de 10 s → 409,
// salvo confirmar: true. No servidor a sério a janela são 10 s; aqui liga-se por REPETIDO_MS (os outros testes emitem documentos iguais de propósito).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-repetidos-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.REPETIDO_MS = '700';
const { server } = require('../server');
const D = require('../db');

let base, cookie = '', ckRec = '', pid, pid2;
async function api(metodo, url, corpo, ck = cookie) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, body: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
const nDocs = () => D.get('SELECT COUNT(*) n FROM documentos').n;
const espera = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  cookie = (await api('POST', 'login', { login: 'admin', password: 'segredo-de-teste' })).cookie;
  await ok('POST', 'users', { nome: 'Receção', login: 'rec', password: 'provisoria1', perfil: 'rececao' });
  ckRec = (await api('POST', 'login', { login: 'rec', password: 'provisoria1' })).cookie;
  await ok('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ckRec);
  pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Um' })).id;
  pid2 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Dois' })).id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('documento igual logo a seguir: 409 com código e mensagem que diz o que fazer; com confirmar: true emite', async () => {
  const corpo = { tipo: 'FR', paciente_id: pid, linhas: [L(40), L(15, { descricao: 'Radiografia' })] };
  const d1 = await ok('POST', 'documentos', corpo), n = nDocs();
  const r = await api('POST', 'documentos', corpo);
  assert.equal(r.status, 409);
  assert.equal(r.body.codigo, 'pedido_repetido');
  assert.ok(r.body.erro.includes(d1.numero) && /confirme/.test(r.body.erro), r.body.erro);
  assert.equal(nDocs(), n, 'o pedido repetido não emite nada (nem gasta número)');
  // o registo está na base de dados (vale para todas as instâncias e sobrevive a um reinício), não na memória do processo
  assert.ok(D.get('SELECT 1 FROM pedidos_recentes WHERE numero=?', d1.numero));
  // uma emissão que falha não fica registada: corrigido o pedido, o mesmo corpo não é "repetido"
  const mau = { tipo: 'FR', paciente_id: pid, linhas: [L(33)], data: '2999-01-01' }, antes = D.get('SELECT COUNT(*) n FROM pedidos_recentes').n;
  assert.equal((await api('POST', 'documentos', mau)).status, 400);
  assert.equal(D.get('SELECT COUNT(*) n FROM pedidos_recentes').n, antes);
  // a ordem das chaves e os tipos (texto/número) não disfarçam o mesmo pedido
  assert.equal((await api('POST', 'documentos', { linhas: [{ iva: 0, preco: '40', descricao: 'Consulta' }, { preco: 15.0, descricao: 'Radiografia', iva: 0 }], paciente_id: String(pid), tipo: 'FR' })).status, 409);
  // confirmar tem de ser mesmo true
  assert.equal((await api('POST', 'documentos', { ...corpo, confirmar: 'sim' })).status, 409);
  const d2 = await ok('POST', 'documentos', { ...corpo, confirmar: true });
  assert.notEqual(d2.numero, d1.numero);
  assert.equal(nDocs(), n + 1);
});

test('não é repetido: outro paciente, outro tipo, outro valor, outra linha, outro utilizador — e o mesmo passada a janela', async () => {
  const corpo = { tipo: 'FR', paciente_id: pid, linhas: [L(22)] };
  await ok('POST', 'documentos', corpo);
  await ok('POST', 'documentos', { ...corpo, paciente_id: pid2 });
  await ok('POST', 'documentos', { ...corpo, tipo: 'FT' });
  await ok('POST', 'documentos', { ...corpo, linhas: [L(22.01)] });
  await ok('POST', 'documentos', { ...corpo, linhas: [L(22, { descricao: 'Consulta de urgência' })] });
  await ok('POST', 'documentos', { ...corpo, linhas: [L(22, { qtd: 2 })] });
  await ok('POST', 'documentos', corpo, ckRec);
  assert.equal((await api('POST', 'documentos', corpo)).status, 409, 'o igual continua a ser recusado');
  await espera(800);
  await ok('POST', 'documentos', corpo);
});

test('um pedido que falha não conta como emitido: corrigido o erro, o reenvio passa', async () => {
  const corpo = { tipo: 'FS', paciente_id: pid, linhas: [L(150)] }; // FS acima do limite: recusada
  assert.equal((await api('POST', 'documentos', corpo)).status, 400);
  assert.equal((await api('POST', 'documentos', corpo)).status, 400, 'continua a dar o erro de validação, não o de repetição');
});

test('recibo igual logo a seguir (pagamento parcial reenviado): 409; com confirmar: true emite', async () => {
  const ft = await ok('POST', 'documentos', { tipo: 'FT', paciente_id: pid2, linhas: [L(90)] });
  const corpo = { paciente_id: pid2, documento_ids: [ft.id], valor: 30, metodo: 'Numerário' };
  const r1 = await ok('POST', 'recibos', corpo);
  const r = await api('POST', 'recibos', corpo);
  assert.deepEqual([r.status, r.body.codigo], [409, 'pedido_repetido']); assert.ok(r.body.erro.includes(r1.numero));
  assert.equal((await ok('GET', `documentos/${ft.id}`)).em_divida, 60, 'o repetido não recebeu nada');
  await ok('POST', 'recibos', { ...corpo, valor: 20 }); // outro valor é outro pagamento
  await ok('POST', 'recibos', { ...corpo, confirmar: true });
  assert.equal((await ok('GET', `documentos/${ft.id}`)).em_divida, 10);
});
