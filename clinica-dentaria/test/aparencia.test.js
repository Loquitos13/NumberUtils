'use strict';
// Opções de acessibilidade: cada pessoa guarda as suas, só entram valores conhecidos, e os textos da interface não têm travessões.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-aparencia-'));
process.env.DATA_DIR = dir; process.env.ADMIN_PASSWORD = 'x-teste-aparencia';
const { server } = require('../server');
const D = require('../db');
let base;
const pede = async (m, url, corpo, cookie) => { const r = await fetch(base + '/api/' + url, { method: m, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined }); return { status: r.status, corpo: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
before(async () => { await new Promise(r => server.listen(0, r)); base = 'http://127.0.0.1:' + server.address().port; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('aparência: guarda na conta de quem está a usar, sem tocar nas outras, e recusa valores desconhecidos', async () => {
  const a = await pede('POST', 'login', { login: 'admin', password: 'x-teste-aparencia' });
  assert.equal(a.corpo.aparencia, null);
  await pede('POST', 'users', { nome: 'Outra', login: 'outra', password: 'provisoria1', perfil: 'rececao' }, a.cookie);
  assert.equal((await pede('PUT', 'aparencia', { texto: 130, fundo: 'escuro', negrito: 1 }, a.cookie)).status, 200);
  assert.deepEqual(JSON.parse((await pede('GET', 'me', null, a.cookie)).corpo.aparencia), { texto: 130, fundo: 'escuro', negrito: 1, espaco: 0, contraste: 0, parado: 0 });
  assert.equal(D.get("SELECT aparencia FROM users WHERE login='outra'").aparencia, null);
  await pede('PUT', 'aparencia', { texto: 9000, fundo: '"><script>', extra: 'x' }, a.cookie);
  assert.deepEqual(JSON.parse(D.get("SELECT aparencia FROM users WHERE login='admin'").aparencia), { texto: 100, fundo: 'branco', negrito: 0, espaco: 0, contraste: 0, parado: 0 });
  assert.equal((await pede('PUT', 'aparencia', { texto: 130 })).status, 401);
});

test('textos da interface: sem travessões', () => {
  const pub = path.join(__dirname, '..', 'public'), maus = [];
  for (const f of [...fs.readdirSync(path.join(pub, 'js')).map(x => 'js/' + x), 'index.html', 'portal/portal.js', 'portal/docs.js', 'portal/pagina.html']) {
    const s = fs.readFileSync(path.join(pub, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
    s.split('\n').forEach((l, i) => { if (/[\u2013\u2014]/.test(l.replace(/(^|\s)\/\/.*$/, ''))) maus.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(maus, []);
});
