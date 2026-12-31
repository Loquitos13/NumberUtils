'use strict';
// Cores da agenda: por tratamento, herdadas da especialidade; só o administrador as muda.
const test = require('node:test'), { before, after } = test, assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-cores-'));
process.env.DATA_DIR = dir; process.env.ADMIN_PASSWORD = 'x-teste-cores';
const { server } = require('../server'), D = require('../db');
let base, adm, rec;
const pede = async (m, u, corpo, cookie) => {
  const r = await fetch(base + '/api/' + u, { method: m, headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) }, body: corpo && JSON.stringify(corpo) });
  return { status: r.status, corpo: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
before(async () => {
  await new Promise(r => server.listen(0, r)); base = 'http://127.0.0.1:' + server.address().port;
  adm = (await pede('POST', 'login', { login: 'admin', password: 'x-teste-cores' })).cookie;
  D.run("INSERT INTO users (nome, login, pass_hash, perfil) VALUES ('Receção','rec',?,'rececao')", D.hashPassword('x-teste-cores'));
  rec = (await pede('POST', 'login', { login: 'rec', password: 'x-teste-cores' })).cookie;
});
after(() => { server.close(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('as especialidades de origem têm cor, todas diferentes; os tratamentos começam sem cor própria', async () => {
  const l = (await pede('GET', 'lookups', null, rec)).corpo, cores = l.especialidades.map(e => e.cor);
  assert.ok(cores.length >= 10 && cores.every(c => /^#[0-9a-f]{6}$/.test(c))); assert.equal(new Set(cores).size, cores.length);
  assert.ok(l.servicos.length && l.servicos.every(s => s.cor === null));
});
test('cor própria: grava-se, tira-se, valida-se e só o administrador a muda', async () => {
  const s = D.get("SELECT id FROM servicos WHERE codigo='C002'").id, e = D.get('SELECT id FROM especialidades ORDER BY id LIMIT 1').id;
  assert.equal((await pede('PUT', 't/servicos/' + s, { cor: '#123abc' }, adm)).status, 200); assert.equal(D.get('SELECT cor FROM servicos WHERE id=?', s).cor, '#123abc');
  assert.equal((await pede('PUT', 't/servicos/' + s, { cor: null }, adm)).status, 200); assert.equal(D.get('SELECT cor FROM servicos WHERE id=?', s).cor, null);
  for (const t of ['servicos/' + s, 'especialidades/' + e]) {
    assert.equal((await pede('PUT', 't/' + t, { cor: 'red;display:none' }, adm)).status, 400);
    assert.equal((await pede('PUT', 't/' + t, { cor: '#123abc' }, rec)).status, 403);
  }
});
test('atualizar uma base anterior dá as cores de origem uma só vez e não mexe nas escolhidas', () => {
  const cor = n => D.get('SELECT cor FROM especialidades WHERE nome=?', n).cor;
  const atualiza = () => { D.run("DELETE FROM config WHERE chave='esquema_versao'"); delete require.cache[require.resolve('../db')]; require('../db').db.close(); };
  D.run("UPDATE especialidades SET cor='#111111' WHERE nome='Ortodontia'"); D.run("UPDATE especialidades SET cor=NULL WHERE nome='Endodontia'");
  D.run("DELETE FROM config WHERE chave='cores_tratamentos'"); atualiza();
  assert.equal(cor('Ortodontia'), '#111111'); assert.equal(cor('Endodontia'), '#ea580c');
  D.run("UPDATE especialidades SET cor=NULL WHERE nome='Endodontia'"); atualiza();
  assert.equal(cor('Endodontia'), null);
});
