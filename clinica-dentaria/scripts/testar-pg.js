'use strict';
// npm run test:pg — os mesmos testes de "npm test", mas contra um servidor Postgres a sério (driver pg) em vez do embutido.
//   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm run test:pg [-- test/fiscal.test.js]
//   TEST_DATABASE_LOCALE=en_US.UTF-8 (opcional): collation das bases de teste, para provar que o código não depende dela.
// Cada pasta de dados de teste tem a sua base de dados (t_…, criada por db-worker.js); aqui apagam-se no fim as que esta corrida criou.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const pg = require('pg');

const url = process.env.TEST_DATABASE_URL;
if (!url) { console.error('Defina TEST_DATABASE_URL (ligação de um utilizador que possa criar bases de dados).'); process.exit(2); }
const bases = async c => (await c.query("SELECT datname FROM pg_database WHERE datname LIKE 't\\_%'")).rows.map(r => r.datname);

(async () => {
  let c = new pg.Client({ connectionString: url });
  await c.connect();
  const antes = new Set(await bases(c));
  await c.end();
  const env = { ...process.env }; delete env.DATABASE_URL; // com DATABASE_URL os testes iam todos para a mesma base
  const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { cwd: path.join(__dirname, '..'), stdio: 'inherit', env });
  c = new pg.Client({ connectionString: url });
  await c.connect();
  for (const b of await bases(c)) if (!antes.has(b)) await c.query(`DROP DATABASE IF EXISTS ${b} WITH (FORCE)`);
  await c.end();
  process.exit(r.status ?? 1);
})().catch(e => { console.error(e.message); process.exit(1); });
