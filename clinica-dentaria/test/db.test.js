'use strict';
// A ponte para o Postgres (db.js + db-worker.js) mantém o contrato do tempo do SQLite: API síncrona, run() com lastInsertRowid/changes,
// transações que desfazem tudo, instruções que falham sem estragar a transação, tipos (inteiros e 0/1, nunca texto ou boolean) e ordenação dos NULL.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-db-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const D = require('../db');
after(() => { D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const n = () => D.get('SELECT COUNT(*) n FROM gabinetes').n;

test('run devolve lastInsertRowid e changes; get sem linhas é undefined; all devolve linhas simples', () => {
  const antes = n();
  const r = D.run('INSERT INTO gabinetes (nome) VALUES (?)', 'G teste');
  assert.equal(typeof r.lastInsertRowid, 'number');
  assert.equal(r.changes, 1);
  assert.equal(D.get('SELECT nome FROM gabinetes WHERE id=?', r.lastInsertRowid).nome, 'G teste');
  assert.equal(D.run('UPDATE gabinetes SET ativo=0 WHERE id=?', r.lastInsertRowid).changes, 1);
  assert.equal(D.run('DELETE FROM gabinetes WHERE id=?', -1).changes, 0);
  assert.equal(D.get('SELECT 1 FROM gabinetes WHERE id=?', -1), undefined);
  assert.equal(n(), antes + 1);
  // tabela sem coluna id e INSERT que não insere nada
  assert.deepEqual(D.run("INSERT INTO config VALUES ('db_teste', ?)", 'a'), { changes: 1, lastInsertRowid: 0 });
  assert.equal(D.run("INSERT INTO config VALUES ('db_teste', ?) ON CONFLICT DO NOTHING", 'b').changes, 0);
  assert.equal(D.db.prepare('SELECT valor FROM config WHERE chave=?').get('db_teste').valor, 'a');
});

test('tipos: COUNT e SUM são números, comparações dão 0/1, um ? dentro de um literal não é parâmetro, NaN grava NULL', () => {
  const r = D.get("SELECT COUNT(*) c, SUM(ordem) s, SUM(preco) p, ROUND(SUM(preco)/3, 2) r, (1=1) v, (1=2) f, 'a?b' lit, ?::text x FROM servicos, estados WHERE estados.id=1", 'x');
  assert.deepEqual([typeof r.c, typeof r.s, typeof r.p, typeof r.r, r.v, r.f, r.lit, r.x], ['number', 'number', 'number', 'number', 1, 0, 'a?b', 'x']);
  const id = D.run('INSERT INTO produtos (nome, preco_custo) VALUES (?,?)', 'NaN', NaN).lastInsertRowid;
  assert.equal(D.get('SELECT preco_custo FROM produtos WHERE id=?', id).preco_custo, null);
  assert.throws(() => D.get('SELECT ?::text', true), TypeError);
  // número num parâmetro de texto e texto num parâmetro inteiro, como o SQLite aceitava
  assert.equal(D.get('SELECT COUNT(*) c FROM config WHERE valor=?', 15).c, 1);
  assert.equal(D.get('SELECT id FROM estados WHERE id=?', '1').id, 1);
});

test('ORDER BY: os NULL vêm primeiro em ASC e por último em DESC', () => {
  const a = D.run('INSERT INTO servicos (nome, codigo) VALUES (?, NULL)', 'sem código').lastInsertRowid;
  assert.equal(D.all('SELECT id FROM servicos ORDER BY codigo, nome')[0].id, a);
  assert.equal(D.all('SELECT id FROM servicos ORDER BY codigo DESC, nome').at(-1).id, a);
  D.run('DELETE FROM servicos WHERE id=?', a);
});

test('tx: um erro desfaz tudo e deixa a ligação limpa; uma instrução falhada e apanhada não estraga a transação; tx dentro de tx', () => {
  const antes = n();
  assert.throws(() => D.tx(() => { D.run("INSERT INTO gabinetes (nome) VALUES ('a')"); assert.equal(D.db.isTransaction, true); throw new Error('desfaz'); }), /desfaz/);
  assert.equal(D.db.isTransaction, false);
  assert.equal(n(), antes);
  assert.throws(() => D.tx(() => { D.run("INSERT INTO gabinetes (nome) VALUES ('a')"); D.run('INSERT INTO tabela_que_nao_existe VALUES (1)'); }), /tabela_que_nao_existe/);
  assert.equal(n(), antes);
  const feitas = [];
  D.tx(() => {
    D.run("INSERT INTO gabinetes (nome) VALUES ('b')");
    try { D.run('INSERT INTO gabinetes (nome) VALUES (NULL)'); } catch { feitas.push('erro apanhado'); }
    D.run("INSERT INTO gabinetes (nome) VALUES ('c')");
    assert.throws(() => D.tx(() => { D.run("INSERT INTO gabinetes (nome) VALUES ('d')"); throw new Error('só a de dentro'); }), /só a de dentro/);
    D.aposCommit.push(() => feitas.push('depois do commit'));
  });
  assert.deepEqual(feitas, ['erro apanhado', 'depois do commit']);
  assert.equal(n(), antes + 2);
  // fora de transação, um erro de SQL não deixa nada aberto
  assert.throws(() => D.run('UPDATE tabela_que_nao_existe SET a=1'));
  assert.equal(D.db.isTransaction, false);
  D.run("INSERT INTO gabinetes (nome) VALUES ('e')");
  assert.equal(n(), antes + 3);
});

test('triggersFiscais repete-se sem erro; db.exec aceita várias instruções', () => {
  D.triggersFiscais(); D.triggersFiscais();
  assert.equal(D.get("SELECT COUNT(*) c FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'fiscal_%'").c, 14);
  D.db.exec("INSERT INTO gabinetes (nome) VALUES ('f'); INSERT INTO gabinetes (nome) VALUES ('g')");
  assert.equal(D.get("SELECT COUNT(*) c FROM gabinetes WHERE nome IN ('f','g')").c, 2);
});

test('ficheiros na base de dados: 3 MB de bytes quaisquer vão e voltam iguais, como Buffer; gravar por cima substitui; listar não traz o conteúdo', () => {
  const crypto = require('node:crypto');
  const dados = crypto.randomBytes(3 * 1024 * 1024);
  assert.equal(D.lerFicheiro('teste/grande.bin'), undefined);
  D.gravarFicheiro('teste/grande.bin', dados, 'application/octet-stream');
  const f = D.lerFicheiro('teste/grande.bin');
  assert.ok(Buffer.isBuffer(f.conteudo));
  assert.equal(Buffer.compare(f.conteudo, dados), 0);
  assert.deepEqual([f.mime, f.tamanho], ['application/octet-stream', dados.length]);
  assert.match(f.criado_em, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}$/);
  // todos os valores de byte, incluindo 0x00 e sequências que não são UTF-8
  const todos = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  D.gravarFicheiro('teste/bytes.bin', todos);
  assert.deepEqual(D.lerFicheiro('teste/bytes.bin').conteudo, todos);
  D.gravarFicheiro('teste/grande.bin', Buffer.from('curto'), 'text/plain');
  const g = D.lerFicheiro('teste/grande.bin');
  assert.deepEqual([g.conteudo.toString(), g.mime, g.tamanho], ['curto', 'text/plain', 5]);
  assert.notEqual(g.criado_em, f.criado_em, 'a data muda quando o conteúdo muda (é a chave das caches)');
  D.gravarFicheiro('outra/x', Buffer.from('x'));
  assert.deepEqual(D.listarFicheiros('teste/').map(x => [x.caminho, x.tamanho, x.conteudo]), [['teste/bytes.bin', 256, undefined], ['teste/grande.bin', 5, undefined]]);
  assert.throws(() => D.gravarFicheiro('teste/texto', 'não é um Buffer'), TypeError);
  assert.equal(D.apagarFicheiro('teste/grande.bin'), true);
  assert.equal(D.apagarFicheiro('teste/grande.bin'), false);
  assert.equal(D.lerFicheiro('teste/grande.bin'), undefined);
  // uma gravação desfeita com a transação não deixa nada
  assert.throws(() => D.tx(() => { D.gravarFicheiro('teste/desfeito', Buffer.from('a')); throw new Error('desfaz'); }), /desfaz/);
  assert.equal(D.lerFicheiro('teste/desfeito'), undefined);
});

// (só com o Postgres embutido: um servidor a sério aceita várias ligações)
test('a mesma pasta de dados não se abre em dois processos ao mesmo tempo (o segundo recebe um erro claro)', { skip: !!process.env.TEST_DATABASE_URL }, () => {
  assert.throws(() => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, stdio: 'pipe', timeout: 60000 }),
    e => /já está aberta por outro processo/.test(String(e.stderr)));
  assert.equal(D.get('SELECT 1 a').a, 1);
});

test('um processo que termina sem fechar a base de dados não fica pendurado e os dados ficam gravados', () => {
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-db2-'));
  const corre = js => execFileSync(process.execPath, ['-e', `const D = require('./db'); ${js}`], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: d2 }, encoding: 'utf8', timeout: 60000 }).trim();
  try {
    corre("D.run(\"INSERT INTO gabinetes (nome) VALUES ('fica')\")");
    corre("D.run(\"INSERT INTO gabinetes (nome) VALUES ('também')\"); process.exit(0)");
    assert.equal(corre("console.log(D.get(\"SELECT COUNT(*) c FROM gabinetes WHERE nome IN ('fica','também')\").c)"), '2');
  } finally { fs.rmSync(d2, { recursive: true, force: true }); }
});
