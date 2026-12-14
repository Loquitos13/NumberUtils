'use strict';
// Ponte síncrona para o Postgres. A aplicação é síncrona (herança do node:sqlite); os drivers de Postgres são assíncronos.
// Um worker thread faz as queries e a thread principal espera por cada resposta com Atomics.wait.
// Este ficheiro é as duas metades: na thread principal exporta abrir(dir); no worker é o ciclo que fala com a base de dados.
// Só aqui se sabe qual é o backend: PGlite (Postgres embutido, grava em <dir>/pg) ou, com DATABASE_URL, um Postgres real (driver pg).
const { Worker, MessageChannel, receiveMessageOnPort, isMainThread, workerData } = require('node:worker_threads');
const path = require('node:path');

if (isMainThread) {
  // uma ligação por pasta de dados e por processo (o PGlite não aguenta duas sobre a mesma pasta): quem abre a mesma pasta outra vez
  // recebe a mesma ponte, que só fecha de facto quando todos a fecharam
  const abertas = new Map();
  const ESPERA_MS = 10 * 60 * 1000;

  // → { q(sql, params, opcoes) → { rows, n }, fechar(), tx: profundidade da transação em curso }
  module.exports.abrir = function abrir(dir) {
    dir = path.resolve(dir);
    if (abertas.has(dir)) { abertas.get(dir).refs++; return abertas.get(dir); }
    const sab = new SharedArrayBuffer(4), flag = new Int32Array(sab);
    const { port1, port2 } = new MessageChannel();
    const w = new Worker(__filename, { workerData: { sab, port: port2, dir }, transferList: [port2] });
    w.unref(); // o worker não segura o processo: os dados de cada COMMIT já estão no disco (WAL)
    let fechada = false;
    const pedir = m => {
      if (fechada) throw new Error('base de dados fechada');
      Atomics.store(flag, 0, 0);
      port1.postMessage(m);
      // em ciclo: o notify da resposta anterior pode chegar já depois de este wait ter começado (acordava sem resposta)
      while (Atomics.load(flag, 0) === 0) if (Atomics.wait(flag, 0, 0, ESPERA_MS) === 'timed-out') throw new Error('a base de dados não respondeu');
      const r = receiveMessageOnPort(port1).message;
      if (r.erro) throw Object.assign(new Error(r.erro), { code: r.code, detail: r.detail, constraint: r.constraint });
      return r;
    };
    const ponte = {
      tx: 0, refs: 1,
      // opcoes.multi: várias instruções separadas por ';' (sem parâmetros). Dentro de uma transação cada instrução vai num
      // SAVEPOINT: um erro desfaz só essa instrução (como no SQLite) em vez de deixar a transação inteira abortada.
      q: (sql, params = [], { multi = false, sp = ponte.tx > 0 } = {}) => pedir({ sql, params, multi, sp }),
      fechar() { if (fechada || --ponte.refs > 0) return; try { pedir({ fechar: true }); } finally { fechada = true; abertas.delete(dir); port1.close(); } },
    };
    abertas.set(dir, ponte);
    return ponte;
  };
} else {
  const { sab, port, dir } = workerData;
  const flag = new Int32Array(sab);
  const num = v => Number(v), bool = v => (v === 't' || v === true ? 1 : 0);
  // int8 (COUNT, SUM de inteiros) e numeric chegam como Number; boolean como 0/1 (o código compara com 1, como no SQLite)
  const OIDS = { 20: num, 1700: num, 16: bool };

  // → { query(sql, params), exec(sql), close() }; as duas primeiras devolvem { rows, n }
  async function ligar() {
    if (process.env.DATABASE_URL) { // Postgres real (Neon, …): ponto de extensão da faixa "driver pg"; ainda não exercitado pelos testes
      const pg = require('pg');
      for (const [oid, f] of Object.entries(OIDS)) pg.types.setTypeParser(Number(oid), f);
      const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await c.connect();
      const res = r => { r = Array.isArray(r) ? r.at(-1) : r; return { rows: r.rows || [], n: r.rowCount || 0 }; };
      return { query: (t, p) => c.query(t, p).then(res), exec: t => c.query(t).then(res), close: () => c.end() };
    }
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(path.join(dir, 'pg'), { parsers: OIDS });
    await db.waitReady;
    const res = r => ({ rows: r.rows, n: r.affectedRows || 0 });
    return { query: (t, p) => db.query(t, p).then(res), exec: t => db.exec(t).then(r => res(r.at(-1) || { rows: [] })), close: () => db.close() };
  }

  let ligacao;
  port.on('message', async m => {
    let r;
    try {
      const db = await (ligacao ||= ligar());
      if (m.fechar) { await db.close(); r = { rows: [], n: 0 }; }
      else {
        const correr = () => (m.multi ? db.exec(m.sql) : db.query(m.sql, m.params));
        if (!m.sp) r = await correr();
        else {
          await db.exec('SAVEPOINT instr');
          try { r = await correr(); await db.exec('RELEASE instr'); }
          catch (e) { await db.exec('ROLLBACK TO instr; RELEASE instr'); throw e; }
        }
      }
    } catch (e) { r = { erro: e.message || String(e), code: e.code, detail: e.detail, constraint: e.constraint }; }
    port.postMessage(r);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
}
