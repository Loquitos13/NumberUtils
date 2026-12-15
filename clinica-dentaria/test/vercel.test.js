'use strict';
// Entrada na Vercel: api/index.js entrega o handler (req, res) sem a aplicação fazer listen, e com VERCEL definido a aplicação
// comporta-se como atrás de um proxy de confiança sem precisar de TRUST_PROXY. (A simulação completa é scripts/simular-vercel.js.)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-vercel-'));
Object.assign(process.env, { DATA_DIR: dir, ADMIN_PASSWORD: 'segredo-de-teste', VERCEL: '1' });
delete process.env.TRUST_PROXY;
const handler = require('../api/index.js');
const { server } = require('../server');
const D = require('../db');
const RAIZ = path.join(__dirname, '..');
let s, porta;
before(async () => { s = http.createServer(handler); await new Promise(r => s.listen(0, '127.0.0.1', r)); porta = s.address().port; });
after(() => { s.close(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const login = (extra, quem = 'admin') => fetch(`http://127.0.0.1:${porta}/api/login`, { method: 'POST',
  headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify({ login: quem, password: 'segredo-de-teste' }) });

test('api/index.js exporta o handler e a aplicação não faz listen ao ser importada', () => {
  assert.equal(typeof handler, 'function');
  assert.equal(handler.length, 2);
  assert.equal(server.listening, false);
});

test('com VERCEL: cookie Secure por x-forwarded-proto, Origin conferida com x-forwarded-host, bloqueio pelo IP de x-forwarded-for', async () => {
  const r = await login({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'clinica.exemplo', origin: 'https://clinica.exemplo' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /; Secure/);
  assert.equal((await login({ 'x-forwarded-host': 'clinica.exemplo', origin: 'https://outro.exemplo' })).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await login({ 'x-forwarded-for': '198.51.100.9' }, 'ninguem' + i)).status, 401);
  assert.equal((await login({ 'x-forwarded-for': '198.51.100.9' })).status, 429, 'esse posto fica bloqueado');
  assert.equal((await login({ 'x-forwarded-for': '198.51.100.10' })).status, 200, 'os outros não');
});

test('vercel.json: tudo vai para a função, que leva public/ e não leva o Postgres embutido; crons diários; Node 22', () => {
  const v = JSON.parse(fs.readFileSync(path.join(RAIZ, 'vercel.json'), 'utf8')), f = v.functions['api/index.js'];
  assert.deepEqual(v.rewrites, [{ source: '/(.*)', destination: '/api/index' }]);
  assert.match(f.includeFiles, /public\/\*\*/);
  assert.match(f.excludeFiles, /@electric-sql/);
  assert.ok(f.maxDuration <= 60);
  assert.deepEqual(v.crons.map(c => c.path).sort(), ['/api/cron/diario', '/api/cron/lembretes']);
  for (const c of v.crons) assert.match(c.schedule, /^\d+ \d+ \* \* \*$/, 'no plano Hobby só há crons diários');
  assert.equal(JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).engines.node, '22.x');
  // o worker não carrega o PGlite ao nível do módulo: só no ramo local, por import dinâmico
  const w = fs.readFileSync(path.join(RAIZ, 'db-worker.js'), 'utf8');
  assert.doesNotMatch(w, /require\(['"]@electric-sql/);
  assert.match(w, /await import\('@electric-sql\/pglite'\)/);
});
