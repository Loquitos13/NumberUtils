'use strict';
// O dicionário de dados da certificação (docs/certificacao/dicionario-dados.md) tem de corresponder ao esquema atual e estar todo descrito.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-dicionario-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { gerar, DESTINO } = require('../scripts/dicionario-dados');
after(() => { require('../db').db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('dicionário de dados: todas as tabelas e colunas fiscais descritas e ficheiro commitado atualizado', () => {
  const { md, porDescrever } = gerar();
  assert.deepEqual(porDescrever, [], 'descreva estas colunas em scripts/dicionario-dados.js');
  assert.equal(fs.readFileSync(DESTINO, 'utf8'), md, 'esquema alterado: corra `node scripts/dicionario-dados.js` e faça commit do resultado');
});
