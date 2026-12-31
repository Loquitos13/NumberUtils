'use strict';
// Ponte síncrona para o Postgres. A aplicação é síncrona (herança do node:sqlite); os drivers de Postgres são assíncronos.
// Um worker thread faz as queries e a thread principal espera por cada resposta com Atomics.wait.
// Este ficheiro é as duas metades: na thread principal exporta abrir(dir); no worker é o ciclo que fala com a base de dados.
// Só aqui se sabe qual é o backend: PGlite (Postgres embutido, grava em <dir>/pg) ou, com DATABASE_URL, um Postgres real (driver pg).
// O que é igual nos dois, e os testes verificam nos dois (npm test e npm run test:pg): tipos devolvidos (int8/numeric → Number, boolean → 0/1,
// bytea → Buffer), parâmetros (texto, números, null, Buffer), códigos SQLSTATE e mensagens de erro, várias instruções num só pedido.
// O PGlite só se carrega (import dinâmico) quando não há DATABASE_URL: na Vercel não pesa no arranque a frio.
const { Worker, MessageChannel, receiveMessageOnPort, isMainThread, workerData } = require('node:worker_threads');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

if (isMainThread) {
  // uma ligação por pasta de dados e por processo (o PGlite não aguenta duas sobre a mesma pasta): quem abre a mesma pasta outra vez
  // recebe a mesma ponte, que só fecha de facto quando todos a fecharam
  const abertas = new Map();
  const ESPERA_MS = 10 * 60 * 1000;

  // → { q(sql, params, opcoes) → { rows, n }, fechar(), tx: profundidade da transação em curso, n, perdida }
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
      if (r.erro) throw Object.assign(new Error(r.erro), { code: r.code, detail: r.detail, constraint: r.constraint, ...(r.status && { status: r.status }) });
      for (const col of r.bin || []) for (const l of r.rows) if (l[col]) l[col] = Buffer.from(l[col].buffer, l[col].byteOffset, l[col].byteLength);
      return r;
    };
    const ponte = {
      tx: 0, refs: 1, n: 0, perdida: false, inicio: null, // n: instruções pedidas até agora (para contar as de cada pedido HTTP)
      // opcoes.multi: várias instruções separadas por ';' (sem parâmetros). Dentro de uma transação cada instrução vai num
      // SAVEPOINT: um erro desfaz só essa instrução (como no SQLite) em vez de deixar a transação inteira abortada.
      q(sql, params = [], { multi = false, sp = ponte.tx > 0, papel = null } = {}) {
        // a ligação caiu a meio da transação em curso: o servidor já a desfez, nada do que vier a seguir pode ficar gravado como se fosse dela
        if (ponte.perdida && ponte.tx > 0) throw Object.assign(new Error('Base de dados indisponível: a ligação caiu a meio da operação'), { code: 'INDISPONIVEL', status: 503 });
        ponte.n++;
        // inicio: o BEGIN de uma transação que ainda não fez nada vai à boleia da primeira instrução (menos uma ida ao servidor por transação)
        const pre = ponte.inicio; ponte.inicio = null;
        try { return pedir({ sql, params, multi, sp, pre, papel }); }
        catch (e) { if (e.code === 'INDISPONIVEL' && ponte.tx > 0) ponte.perdida = true; throw e; }
      },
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
  const URL_PG = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;

  // Um parâmetro escrito como literal SQL de tipo "unknown" (entre plicas, também os números): o Postgres infere-lhe o tipo pelo contexto,
  // tal como a um parâmetro $n. A forma E'…' com as barras dobradas lê-se da mesma maneira com standard_conforming_strings ligado ou desligado.
  const literal = v => v == null ? 'NULL' : v instanceof Uint8Array ? `E'\\\\x${Buffer.from(v).toString('hex')}'`
    : (/\\/.test(v = String(v)) ? 'E' : '') + "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
  // troca cada $n fora de literais '…' pelo literal do parâmetro
  function comLiterais(sql, params) {
    let s = '', aspas = false;
    for (let i = 0; i < sql.length; i++) {
      const c = sql[i];
      if (c === "'") aspas = !aspas;
      if (c === '$' && !aspas) { const n = /^\d+/.exec(sql.slice(i + 1, i + 7)); if (n) { s += literal(params[n[0] - 1]); i += n[0].length; continue; } }
      s += c;
    }
    return s;
  }
  if (literal("a'\\b") !== "E'a''\\\\b'" || comLiterais("SELECT $1, '$2', $2::int, $3", ['x', 5, null]) !== "SELECT 'x', '$2', '5'::int, NULL") throw new Error('db-worker: literais');

  // → { query(sql, params), exec(sql), close() }; as duas primeiras devolvem { rows, n, bin } (bin: colunas bytea, que a thread principal converte em Buffer)
  const ligar = URL_PG ? ligarPg : ligarPglite;

  // ----- Postgres real (Neon, …): uma ligação por processo, que se refaz quando cai -----
  // Serve a ligação "pooled" do Neon (pgbouncer em modo transação): não há prepared statements com nome nem SET de sessão.
  async function ligarPg() {
    const pg = require('pg');
    for (const [oid, f] of Object.entries(OIDS)) pg.types.setTypeParser(Number(oid), f);
    const T_LIGAR = 10000, T_QUERY = 20000;
    const indisponivel = e => Object.assign(new Error('Base de dados indisponível: ' + (e.message || e)), { code: 'INDISPONIVEL', status: 503 });
    // erros da ligação (não da instrução): sem código SQLSTATE, classe 08 (ligação) ou 57P (o servidor está a fechar/arrancar)
    const caiu = e => !/^[0-9A-Z]{5}$/.test(e.code || '') || /^(08|57P)/.test(e.code);
    let url = URL_PG;
    if (!process.env.DATABASE_URL) url = await baseDeTeste(pg, url); // testes: uma base de dados por pasta de dados
    // o pg trata sslmode=require como verify-full (certificado verificado) mas avisa a cada arranque; dito assim não avisa
    url = url.replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, '$1verify-full');
    let c = null, emTx = false; // ligação viva; emTx: há uma transação aberta nela (ReadyForQuery 'T' ou 'E')
    let aLigar = null; // uma ligação a abrir de cada vez (a que se abre logo ao arrancar e a do primeiro pedido são a mesma)
    const cliente = () => c || (aLigar ||= (async () => {
      const n = new pg.Client({ connectionString: url, connectionTimeoutMillis: T_LIGAR, query_timeout: T_QUERY, keepAlive: true });
      n.on('error', () => { if (c === n) c = null; }); // caiu enquanto estava parada (o Neon suspende a base ao fim de minutos sem uso)
      n.on('end', () => { if (c === n) c = null; });
      await n.connect();
      n.connection.on('readyForQuery', m => { emTx = m.status !== 'I'; });
      emTx = false;
      return (c = n);
    })().finally(() => { aLigar = null; }));
    const largar = () => { const v = c; c = null; emTx = false; try { v?.connection.stream.destroy(); } catch { /* já fechada */ } };
    // Fora de transação, uma ligação caída refaz-se e a instrução repete-se uma vez. Dentro de transação não: o que já lá ia perdeu-se
    // (o servidor desfez), e quem chamou tem de saber. Um tempo limite também não se repete: a instrução pode ter chegado a correr.
    async function pedir(f) {
      for (let vez = 0; ; vez++) {
        const dentro = emTx;
        try {
          if (dentro && !c) throw new Error('a ligação caiu a meio da transação');
          return await f(await cliente());
        } catch (e) {
          if (!caiu(e)) throw e;
          largar();
          if (dentro || vez || /timeout/i.test(e.message)) throw indisponivel(e);
        }
      }
    }
    const res = r => { r = Array.isArray(r) ? r.at(-1) : r; return { rows: r.rows || [], n: r.rowCount || 0, bin: (r.fields || []).filter(f => f.dataTypeID === 17).map(f => f.name) }; };
    cliente().catch(() => {}); // abre já a ligação, enquanto a thread principal carrega o resto da aplicação
    return {
      query: (t, p) => pedir(cl => cl.query(t, p.map(v => (v instanceof Uint8Array ? Buffer.from(v) : v)))).then(res),
      exec: (t, i = -1) => pedir(cl => cl.query(t)).then(r => res(Array.isArray(r) ? r.at(i) : r)),
      close: async () => { const v = c; c = null; await v?.end(); },
    };
  }
  // TEST_DATABASE_URL (só nos testes): cada pasta de dados tem a sua base de dados no servidor, criada à primeira abertura;
  // quem as apaga no fim é scripts/testar.js. TEST_DATABASE_LOCALE escolhe a collation (por omissão, a do servidor).
  async function baseDeTeste(pg, url) {
    const nome = 't_' + require('node:crypto').createHash('sha1').update(dir).digest('hex').slice(0, 20);
    const adm = new pg.Client({ connectionString: url });
    await adm.connect();
    const loc = process.env.TEST_DATABASE_LOCALE;
    try { await adm.query(`CREATE DATABASE ${nome} TEMPLATE template0 ENCODING 'UTF8'` + (loc ? ` LOCALE '${loc}'` : '')); }
    catch (e) { if (!['42P04', '23505'].includes(e.code)) throw e; /* já existe (outro processo sobre a mesma pasta) */ }
    finally { await adm.end(); }
    const u = new URL(url); u.pathname = '/' + nome;
    return u.href;
  }

  // ----- PGlite: Postgres embutido, grava em <dir>/pg -----
  async function ligarPglite() {
    trancar();
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(path.join(dir, 'pg'), { parsers: OIDS });
    await db.waitReady;
    const res = r => ({ rows: r.rows, n: r.affectedRows || 0, bin: (r.fields || []).filter(f => f.dataTypeID === 17).map(f => f.name) });
    return { query: (t, p) => db.query(t, p).then(res), exec: (t, i = -1) => db.exec(t).then(r => res(r.at(i) || { rows: [] })), close: async () => { await db.close(); fs.rmSync(TRANCA, { force: true }); } };
  }

  // O PGlite não impede dois processos de abrirem a mesma pasta (e estragavam-na: cada um com o seu estado). A tranca é um ficheiro com o pid
  // de quem a abriu e a hora de arranque do computador: de um processo que já morreu, ou de antes de um reinício, é ignorada.
  const TRANCA = path.join(dir, 'pg.lock');
  function trancar() {
    const eu = { pid: process.pid, arranque: Math.round(Date.now() / 1000 - os.uptime()) };
    try {
      const outro = JSON.parse(fs.readFileSync(TRANCA, 'utf8'));
      let vivo = outro.pid !== eu.pid && Math.abs(outro.arranque - eu.arranque) < 120;
      if (vivo) try { process.kill(outro.pid, 0); } catch (e) { vivo = e.code === 'EPERM'; }
      if (vivo) throw Object.assign(new Error(`A base de dados em ${dir} já está aberta por outro processo (pid ${outro.pid}): feche-o primeiro`), { code: 'ABERTA' });
    } catch (e) { if (e.code === 'ABERTA') throw e; /* sem tranca, ou ilegível */ }
    fs.writeFileSync(TRANCA, JSON.stringify(eu));
  }

  let ligacao = URL_PG ? ligar() : null; // o Postgres real liga-se já; o embutido só quando é preciso (a tranca dá erro a quem pede)
  ligacao?.catch(() => {});
  port.on('message', async m => {
    let r;
    try {
      const db = await (ligacao ||= ligar());
      if (m.fechar) { await db.close(); r = { rows: [], n: 0 }; }
      // papel (rls.js): muda de papel e corre a consulta no mesmo pedido, que é uma transação implícita: a mudança acaba com ela, também se der erro
      else if (m.papel) r = await db.exec(`${m.papel}; ${comLiterais(m.sql, m.params)}`);
      else if (!m.sp) r = await (m.pre ? db.exec(`${m.pre}; ${m.sql}`) : m.multi ? db.exec(m.sql) : db.query(m.sql, m.params));
      else {
        // Dentro de uma transação cada instrução vai num SAVEPOINT (um erro desfaz só essa instrução, como no SQLite), e vai numa só ida
        // ao servidor: com os parâmetros escritos como literais, "SAVEPOINT; instrução; RELEASE" é um único pedido. Só um erro custa outra ida.
        try { r = await db.exec(`${m.pre ? m.pre + '; ' : ''}SAVEPOINT instr; ${m.multi ? m.sql : comLiterais(m.sql, m.params)}
; RELEASE instr`, -2); }
        catch (e) { if (e.code !== 'INDISPONIVEL') await db.exec('ROLLBACK TO instr; RELEASE instr'); throw e; }
      }
    } catch (e) { r = { erro: e.message || String(e), code: e.code, detail: e.detail, constraint: e.constraint, status: e.status }; }
    port.postMessage(r);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
}
