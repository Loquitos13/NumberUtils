'use strict';
// Base de dados Postgres atrás de uma API síncrona (all/get/run/tx), a mesma do tempo do node:sqlite.
// A ligação é a ponte de db-worker.js: PGlite (Postgres embutido, em DATA_DIR/pg) ou um Postgres real; aqui não se sabe qual.
process.env.TZ = 'Europe/Lisbon'; // as datas gravam-se como texto em hora de Lisboa, no JS e no SQL (agora()), mesmo num servidor em UTC
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
// Modo remoto (alojamento serverless: disco só de leitura, várias instâncias, sem processo permanente): a base de dados é um Postgres real
// (DATABASE_URL) e NADA se lê nem escreve em DATA_DIR — o que era ficheiro vive na tabela `ficheiros`. MODO_REMOTO=1 força o modo sem
// Postgres real (testes): o Postgres embutido vai para uma pasta temporária, que se perde com o processo.
const remoto = !!process.env.DATABASE_URL || process.env.MODO_REMOTO === '1';
if (!remoto) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // a pasta de dados (a base de dados, com a chave fiscal lá dentro) só para o dono; em Windows as permissões são as da pasta
  try { fs.chmodSync(DATA_DIR, 0o700); } catch { /* Windows */ }
}
const DIR_PG = remoto && !process.env.DATABASE_URL ? fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clinica-pg-')) : DATA_DIR;
const DB_FILE = process.env.DATABASE_URL ? '(Postgres remoto: DATABASE_URL)' : path.join(DIR_PG, 'pg'); // pasta do Postgres embutido
const P = require('./db-worker').abrir(DIR_PG);
const CIFRA = require('./cifra'), cif = CIFRA.criar({ DATA_DIR, remoto }), RLS = require('./rls');

// Do SQL que o código escreve para o que o Postgres quer:
// - parâmetros: ? (posicional) passa a $1, $2… (um ? dentro de um literal '…' fica como está);
// - ORDER BY: os NULL ordenam como no SQLite (o mais pequeno dos valores: primeiro em ASC, último em DESC); no Postgres é ao contrário.
//   Os termos "id" ficam como estão: nunca são NULL e assim a ordenação continua a poder usar o índice da chave.
const FIM_ORDEM = /\s+(LIMIT|OFFSET|ON\s+CONFLICT|RETURNING|UNION)\b/iy;
const nulos = t => /\bNULLS\b/i.test(t) || /^\s*(\w+\.)?id(\s+(ASC|DESC))?\s*$/i.test(t) || !/\S/.test(t) ? t
  : t.replace(/\s*$/, fim => (/\bDESC\s*$/i.test(t) ? ' NULLS LAST' : ' NULLS FIRST') + fim);
function pg(sql) {
  let n = 0, aspas = false, s = '', ordem = -1, prof = 0; // ordem: onde começa o termo do ORDER BY em curso (-1: fora de um ORDER BY)
  const fecha = () => { s = s.slice(0, ordem) + nulos(s.slice(ordem)); };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") aspas = !aspas;
    if (!aspas) {
      if (c === '?') { s += '$' + ++n; continue; }
      if (ordem >= 0) {
        if (c === '(') prof++;
        else if (c === ')' && prof-- === 0) { fecha(); ordem = -1; }
        else if (c === ',' && prof === 0) { fecha(); s += c; ordem = s.length; continue; }
        else if (prof === 0 && (FIM_ORDEM.lastIndex = i, FIM_ORDEM.test(sql))) { fecha(); ordem = -1; }
      } else if ((c === 'O' || c === 'o') && /^ORDER\s+BY\s/i.test(sql.slice(i, i + 12)) && !/\w/.test(sql[i - 1] || ' ')) {
        const m = /^ORDER\s+BY\s/i.exec(sql.slice(i, i + 12))[0];
        s += m; i += m.length - 1; ordem = s.length; prof = 0; continue;
      }
    }
    s += c;
  }
  if (ordem >= 0) fecha();
  return s;
}
// auto-verificação da conversão (corre uma vez, ao carregar)
{
  const eq = (a, b) => { if (pg(a) !== b) throw new Error(`conversão de SQL: ${a} → ${pg(a)}`); };
  eq("SELECT a FROM logs WHERE x=? AND y='?' ORDER BY a, b DESC, f(c, d) LIMIT ?", "SELECT a FROM logs WHERE x=$1 AND y='?' ORDER BY a NULLS FIRST, b DESC NULLS LAST, f(c, d) NULLS FIRST LIMIT $2");
  eq('SELECT (SELECT x FROM users ORDER BY y DESC), z FROM logs l ORDER BY l.id DESC, id, n', 'SELECT (SELECT x FROM users ORDER BY y DESC NULLS LAST), z FROM logs l ORDER BY l.id DESC, id, n NULLS FIRST');
}
// parâmetros como no node:sqlite: só texto, números, null e Buffer (bytea); um NaN grava-se como NULL. O resto (undefined, boolean, Date,
// arrays, objetos) é erro de quem chama, igual em qualquer backend: cada driver convertia-os à sua maneira
function prm(p) {
  return p.map(v => {
    if (v === null || typeof v === 'string' || v instanceof Uint8Array) return v;
    if (typeof v === 'number') return Number.isNaN(v) ? null : v;
    throw new TypeError(`Valor de tipo ${typeof v} não pode ser parâmetro de SQL`);
  });
}
// Leitura com as regras por linha da base de dados (rls.js). Cada pedido HTTP tem o seu contexto (pedido); restringir() fecha-o ao que um médico
// ou uma conta da Área do paciente pode ver: a partir daí os SELECT fora de transação correm com o papel restrito.
const contexto = new (require('node:async_hooks').AsyncLocalStorage)();
let rlsAtivo = false;
const pedido = fn => contexto.run({}, fn);
const semRestricao = pedido; // trabalho de fundo lançado durante um pedido (envios, lembretes): vê tudo
function restringir({ medico = null, pacientes = [] }) {
  const c = contexto.getStore(); if (!c || !rlsAtivo) return;
  const n = v => { if (!Number.isInteger(Number(v))) throw new TypeError('restringir: id inválido'); return Number(v); };
  c.pre = `SELECT set_config('role','${RLS.PAPEL}',true), set_config('clinica.medico','${medico == null ? '' : n(medico)}',true), set_config('clinica.pacientes','${pacientes.map(n).join(',')}',true)`;
}
const papelDe = sql => { const pre = P.tx === 0 && contexto.getStore()?.pre; return pre && /^\s*(SELECT|WITH)\b/i.test(sql) && !/\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(sql) ? { papel: pre } : undefined; };
// cru: como está na base de dados, sem decifrar (cópia de segurança e varrimento da cifra)
const cru = (sql, ...p) => P.q(pg(sql), prm(p)).rows;
function all(sql, ...p) { return cif.linhas(P.q(pg(sql), prm(cif.parametros(sql, p)), papelDe(sql)).rows); }
function get(sql, ...p) { return cif.linhas(P.q(pg(sql), prm(cif.parametros(sql, p)), papelDe(sql)).rows)[0]; }
// { lastInsertRowid, changes } como no SQLite: um INSERT numa tabela com id devolve-o (RETURNING id)
const SEM_ID = ['config', 'sessions', 'anamnese', 'pacientes_medicos', 'anamnese_respostas', 'ficheiros', 'tentativas_login', 'pedidos_recentes', 'portal_sessoes', 'portal_pacientes', 'portal_contas', 'acessos_fichas'];
function run(sql, ...p) {
  const t = /^\s*INSERT\s+INTO\s+(\w+)/i.exec(sql)?.[1];
  const comId = t && !SEM_ID.includes(t) && !/\bRETURNING\b/i.test(sql);
  if (/\bconfig\b/.test(sql)) cfgMemo = null;
  const r = P.q(pg(comId ? sql + ' RETURNING id' : sql), prm(cif.parametros(sql, p)));
  return { changes: r.n, lastInsertRowid: comId && r.rows.length ? r.rows.at(-1).id : 0 };
}
// o que resta do "handle" do SQLite que módulos, testes e scripts usam diretamente
const db = {
  exec(sql) { cfgMemo = null; P.q(sql, [], { multi: true }); },
  prepare: sql => ({ all: (...p) => all(sql, ...p), get: (...p) => get(sql, ...p), run: (...p) => run(sql, ...p) }),
  close() { P.fechar(); },
  get isTransaction() { return P.tx > 0; },
  get instrucoes() { return P.n; }, // idas à base de dados até agora (DB_CONTAR=1 mostra as de cada pedido)
};

let cfgMemo = null; // ver getConfig()
// aposCommit: funções a correr só depois de a transação ficar gravada (ex.: o estado fiscal fora da BD); um ROLLBACK esquece-as
const aposCommit = [];
// As transações de escrita ficam em fila entre instâncias (pg_advisory_xact_lock), como no SQLite: é o que protege a numeração
// e a cadeia de hashes dos documentos. Uma transação dentro de outra é um SAVEPOINT.
function tx(fn) {
  const ctl = sql => P.q(sql, [], { multi: true, sp: false });
  if (P.tx > 0) {
    const sp = 'tx' + P.tx;
    ctl('SAVEPOINT ' + sp); P.tx++;
    try { const r = fn(); P.tx--; ctl('RELEASE ' + sp); return r; }
    catch (e) { P.tx--; cfgMemo = null; ctl(`ROLLBACK TO ${sp}; RELEASE ${sp}`); throw e; }
  }
  P.perdida = false;
  P.inicio = 'BEGIN; SELECT pg_advisory_xact_lock(363)'; // segue com a primeira instrução (db-worker.js); sem instruções, não chega a abrir
  P.tx = 1;
  let r;
  const fim = sql => { if (P.inicio) P.inicio = null; else ctl(sql); };
  try { r = fn(); fim('COMMIT'); P.tx = 0; } // com a ligação perdida a meio, o COMMIT recusa-se (não há nada gravado)
  catch (e) { aposCommit.length = 0; cfgMemo = null; try { if (!P.perdida) fim('ROLLBACK'); } catch { /* a ligação caiu: não há o que desfazer */ } P.inicio = null; P.tx = 0; throw e; }
  for (const f of aposCommit.splice(0)) f();
  return r;
}

// funções de apoio: agora() é a data-hora de Lisboa em texto (as datas são TEXT, como sempre foram); round(double, casas) não existe no Postgres
// e tem de dar os mesmos cêntimos que o ROUND do SQLite: arredonda o valor binário exato do double (1.005 é 1.00499999…, dá 1.00), e não a sua
// escrita decimal curta, como faria round(x::numeric, 2). x = m·2^(e-1075) = m·5^k/10^k com k = 1075-e: contas exatas em numeric.
const SCHEMA = `
CREATE OR REPLACE FUNCTION agora(desvio interval DEFAULT '0') RETURNS text LANGUAGE sql AS
  $f$ SELECT to_char((clock_timestamp() AT TIME ZONE 'Europe/Lisbon') + desvio, 'YYYY-MM-DD HH24:MI:SS') $f$;
CREATE OR REPLACE FUNCTION round(x double precision, n integer) RETURNS double precision LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN x IS NULL OR n IS NULL THEN NULL WHEN e = 0 THEN 0 WHEN e = 2047 OR k <= n THEN x
    ELSE sign(x) * (div(m * power(5::numeric, k) * 2 + power(10::numeric, k - n), power(10::numeric, k - n) * 2) / power(10::numeric, n))::double precision END
  FROM (SELECT (b >> 52) & 2047 AS e, 1075 - ((b >> 52) & 2047) AS k, ((b & 4503599627370495) + 4503599627370496)::numeric AS m
        FROM (SELECT ('x' || encode(float8send(x), 'hex'))::bit(64)::bigint AS b) bits) partes $f$;

CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT);

CREATE TABLE IF NOT EXISTS especialidades (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS medicos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, abreviatura TEXT, especialidade_id INTEGER REFERENCES especialidades(id),
  cedula TEXT, nif TEXT, email TEXT, telefone TEXT, cor TEXT DEFAULT '#2563eb', comissao_pct DOUBLE PRECISION DEFAULT 0,
  ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS gabinetes (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, login TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL,
  perfil TEXT NOT NULL DEFAULT 'rececao', medico_id INTEGER REFERENCES medicos(id), ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, criado_em TEXT);

CREATE TABLE IF NOT EXISTS estados (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, cor TEXT, categoria TEXT, ordem INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS razoes_visita (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, abreviatura TEXT, descricao TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS feriados (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, data TEXT NOT NULL, fixo INTEGER DEFAULT 1, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS entidades (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, nif TEXT, desconto_pct DOUBLE PRECISION DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS servicos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, codigo TEXT, nome TEXT NOT NULL, especialidade_id INTEGER REFERENCES especialidades(id),
  preco DOUBLE PRECISION DEFAULT 0, iva DOUBLE PRECISION DEFAULT 0, duracao_min INTEGER DEFAULT 30, por_dente INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS pacientes (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, numero INTEGER, nome TEXT NOT NULL, data_nasc TEXT, genero TEXT, nif TEXT, sns TEXT, cc TEXT,
  telefone TEXT, telemovel TEXT, email TEXT, morada TEXT, cod_postal TEXT, localidade TEXT, profissao TEXT,
  razao_visita_id INTEGER REFERENCES razoes_visita(id), medico_id INTEGER REFERENCES medicos(id),
  entidade_id INTEGER REFERENCES entidades(id), num_beneficiario TEXT, notas TEXT,
  rgpd_consent INTEGER DEFAULT 0, rgpd_data TEXT, sms_ok INTEGER DEFAULT 1, email_ok INTEGER DEFAULT 1,
  ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT (agora()));

CREATE TABLE IF NOT EXISTS anamnese (
  paciente_id INTEGER PRIMARY KEY REFERENCES pacientes(id) ON DELETE CASCADE,
  alergias TEXT, doencas TEXT, medicacao TEXT, fumador TEXT, gravidez INTEGER DEFAULT 0, hipertensao INTEGER DEFAULT 0,
  diabetes INTEGER DEFAULT 0, cardiaco INTEGER DEFAULT 0, anticoagulantes INTEGER DEFAULT 0, hepatite INTEGER DEFAULT 0,
  observacoes TEXT, atualizado_em TEXT);

CREATE TABLE IF NOT EXISTS marcacoes (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), gabinete_id INTEGER REFERENCES gabinetes(id),
  servico_id INTEGER REFERENCES servicos(id), inicio TEXT NOT NULL, fim TEXT NOT NULL,
  estado_id INTEGER REFERENCES estados(id), notas TEXT, primeira INTEGER DEFAULT 0,
  criado_por INTEGER, criado_em TEXT DEFAULT (agora()));
CREATE INDEX IF NOT EXISTS idx_marc_inicio ON marcacoes(inicio);

CREATE TABLE IF NOT EXISTS orcamentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, numero TEXT, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), data TEXT, validade TEXT, estado TEXT DEFAULT 'aberto', notas TEXT, total DOUBLE PRECISION DEFAULT 0);

CREATE TABLE IF NOT EXISTS orcamento_linhas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, orcamento_id INTEGER REFERENCES orcamentos(id) ON DELETE CASCADE,
  servico_id INTEGER, tratamento_id INTEGER, descricao TEXT, dente TEXT, qtd DOUBLE PRECISION DEFAULT 1, preco DOUBLE PRECISION DEFAULT 0, desconto_pct DOUBLE PRECISION DEFAULT 0, iva DOUBLE PRECISION DEFAULT 0);

CREATE TABLE IF NOT EXISTS tratamentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), servico_id INTEGER REFERENCES servicos(id), descricao TEXT,
  dente TEXT, faces TEXT, estado TEXT DEFAULT 'planeado', data TEXT, preco DOUBLE PRECISION DEFAULT 0, desconto_pct DOUBLE PRECISION DEFAULT 0,
  iva DOUBLE PRECISION DEFAULT 0, notas TEXT, orcamento_id INTEGER, documento_id INTEGER, marcacao_id INTEGER,
  criado_em TEXT DEFAULT (agora()));

CREATE TABLE IF NOT EXISTS dentes_condicoes (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  dente TEXT NOT NULL, condicao TEXT NOT NULL, faces TEXT, notas TEXT, data TEXT);

CREATE TABLE IF NOT EXISTS notas_clinicas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER, user_id INTEGER, data TEXT, texto TEXT);

CREATE TABLE IF NOT EXISTS series (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tipo TEXT NOT NULL, ano INTEGER NOT NULL, prefixo TEXT, ultimo INTEGER DEFAULT 0, UNIQUE(tipo, ano));

CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tipo TEXT NOT NULL, numero TEXT, paciente_id INTEGER REFERENCES pacientes(id),
  entidade_id INTEGER, medico_id INTEGER, data TEXT, total_base DOUBLE PRECISION DEFAULT 0, total_iva DOUBLE PRECISION DEFAULT 0, total DOUBLE PRECISION DEFAULT 0,
  estado TEXT DEFAULT 'emitido', ref_documento_id INTEGER, notas TEXT, user_id INTEGER,
  criado_em TEXT DEFAULT (agora()));

CREATE TABLE IF NOT EXISTS documento_linhas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, documento_id INTEGER REFERENCES documentos(id) ON DELETE CASCADE,
  servico_id INTEGER, tratamento_id INTEGER, descricao TEXT, dente TEXT, qtd DOUBLE PRECISION DEFAULT 1, preco DOUBLE PRECISION DEFAULT 0,
  desconto_pct DOUBLE PRECISION DEFAULT 0, iva DOUBLE PRECISION DEFAULT 0, total DOUBLE PRECISION DEFAULT 0);

CREATE TABLE IF NOT EXISTS pagamentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id), documento_id INTEGER, recibo_id INTEGER,
  data TEXT, valor DOUBLE PRECISION NOT NULL, metodo TEXT, notas TEXT, estado TEXT DEFAULT 'ativo');

CREATE TABLE IF NOT EXISTS laboratorios (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, contacto TEXT, telefone TEXT, email TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS proteses (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER,
  laboratorio_id INTEGER REFERENCES laboratorios(id), tipo TEXT, descricao TEXT, dentes TEXT, cor TEXT, referencia TEXT,
  data_emissao TEXT, data_prevista TEXT, data_envio TEXT, data_rececao TEXT, data_entrega TEXT,
  fase TEXT DEFAULT 'pedido', custo DOUBLE PRECISION DEFAULT 0, notas TEXT);

CREATE TABLE IF NOT EXISTS armazens (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS produtos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, codigo TEXT, nome TEXT NOT NULL, familia TEXT, unidade TEXT DEFAULT 'un',
  stock_min DOUBLE PRECISION DEFAULT 0, stock_ideal DOUBLE PRECISION DEFAULT 0, preco_custo DOUBLE PRECISION DEFAULT 0, fornecedor TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS movimentos_stock (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, produto_id INTEGER REFERENCES produtos(id) ON DELETE CASCADE,
  armazem_id INTEGER REFERENCES armazens(id), tipo TEXT NOT NULL, qtd DOUBLE PRECISION NOT NULL, lote TEXT, validade TEXT,
  data TEXT, motivo TEXT, user_id INTEGER);

CREATE TABLE IF NOT EXISTS sms_modelos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, texto TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS sms_historico (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER, telefone TEXT, texto TEXT, data TEXT, estado TEXT, user_id INTEGER);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, user_id INTEGER, acao TEXT, detalhe TEXT, data TEXT DEFAULT (agora()));
`;

// tabelas acrescentadas depois da primeira versão
const SCHEMA2 = `
CREATE TABLE IF NOT EXISTS pacientes_medicos (
  paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER NOT NULL REFERENCES medicos(id),
  motivo TEXT, atribuido_por INTEGER, atribuido_em TEXT DEFAULT (agora()), ordem INTEGER GENERATED BY DEFAULT AS IDENTITY, PRIMARY KEY (paciente_id, medico_id));
CREATE INDEX IF NOT EXISTS idx_pm_med ON pacientes_medicos(medico_id);
CREATE TABLE IF NOT EXISTS ivas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, taxa DOUBLE PRECISION NOT NULL, descricao TEXT, regiao TEXT DEFAULT 'PT', codigo TEXT DEFAULT 'NOR',
  isencao_cod TEXT, isencao_motivo TEXT, ativo INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS bloqueios (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, medico_id INTEGER REFERENCES medicos(id), inicio TEXT NOT NULL, fim TEXT NOT NULL,
  tipo TEXT DEFAULT 'ausencia', motivo TEXT, criado_por INTEGER);
CREATE TABLE IF NOT EXISTS lista_espera (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER,
  servico_id INTEGER, preferencia TEXT, notas TEXT, estado TEXT DEFAULT 'aguarda', criado_em TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS anamnese_perguntas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, texto TEXT NOT NULL, tipo TEXT NOT NULL DEFAULT 'sn', opcoes TEXT,
  alerta INTEGER DEFAULT 0, ordem INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS anamnese_respostas (
  paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, pergunta_id INTEGER REFERENCES anamnese_perguntas(id),
  valor TEXT, PRIMARY KEY (paciente_id, pergunta_id));
CREATE TABLE IF NOT EXISTS anexos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id), nome_original TEXT, ficheiro TEXT NOT NULL, mime TEXT,
  tamanho INTEGER, categoria TEXT, descricao TEXT, dente TEXT, data TEXT, criado_por INTEGER, criado_em TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS perio_exames (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, data TEXT NOT NULL,
  medico_id INTEGER, dados TEXT NOT NULL, notas TEXT, criado_em TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS series_fiscais (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tipo_doc TEXT NOT NULL, identificador TEXT NOT NULL, ambiente TEXT NOT NULL DEFAULT 'preparacao',
  tipo_serie TEXT NOT NULL DEFAULT 'N', classe TEXT NOT NULL, codigo_validacao TEXT, num_inicial INTEGER DEFAULT 1, data_prevista TEXT,
  estado TEXT NOT NULL DEFAULT 'A', ultimo INTEGER DEFAULT 0, ultimo_hash TEXT, ultimo_system_entry TEXT,
  criado_em TEXT DEFAULT (agora()), criado_por INTEGER);
-- os identificadores das séries não distinguem maiúsculas de minúsculas
CREATE UNIQUE INDEX IF NOT EXISTS idx_serie_ident ON series_fiscais(tipo_doc, lower(identificador));
CREATE TABLE IF NOT EXISTS fiscal_eventos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, quando TEXT DEFAULT (agora()), user_id INTEGER, tipo TEXT NOT NULL, detalhe TEXT);
-- cobrança: quanto de cada fatura-recibo de adiantamento foi abatido, e em que ato (documento_id NULL: o adiantamento cobriu o ato inteiro)
CREATE TABLE IF NOT EXISTS adiantamento_abates (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, adiantamento_id INTEGER NOT NULL, documento_id INTEGER, tratamento_id INTEGER NOT NULL, valor DOUBLE PRECISION NOT NULL);
-- terceiros pagadores: a parte de cada ato que cabe à entidade. fatura_id NULL: "a faturar à entidade" (nasce com a fatura do paciente, documento_id);
-- fatura_id preenchido: o ato saiu nessa fatura à entidade. Só leva inserções (cobranca.js).
CREATE TABLE IF NOT EXISTS entidade_atos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, entidade_id INTEGER NOT NULL, tratamento_id INTEGER NOT NULL, documento_id INTEGER, fatura_id INTEGER, valor DOUBLE PRECISION NOT NULL,
  criado_em TEXT DEFAULT (agora()));
-- cheque-dentista (PNPSO): um registo por cheque; os atos ligam-se por tratamentos.cheque_id; a fatura é uma FT à entidade pagadora (cheque.js)
CREATE TABLE IF NOT EXISTS cheques_dentista (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, numero TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL DEFAULT 'crianca_jovem', ordem INTEGER, data_emissao TEXT, validade TEXT NOT NULL, valor DOUBLE PRECISION NOT NULL, medico_id INTEGER REFERENCES medicos(id),
  estado TEXT NOT NULL DEFAULT 'por_utilizar', documento_id INTEGER, pago_em TEXT, pago_metodo TEXT, notas TEXT,
  criado_por INTEGER, criado_em TEXT DEFAULT (agora()), alterado_por INTEGER, alterado_em TEXT);
-- o que noutros tempos eram ficheiros em DATA_DIR: a chave de assinatura (fiscal/chave-privada.pem), os anexos dos pacientes (anexos/<paciente>/…)
-- e o logótipo (logo.png). O caminho é o que o ficheiro tinha na pasta de dados e é o nome com que vai na cópia de segurança (ZIP).
CREATE TABLE IF NOT EXISTS ficheiros (caminho TEXT PRIMARY KEY, conteudo BYTEA NOT NULL, mime TEXT, tamanho INTEGER, criado_em TEXT);
-- estado que era memória do processo e tem de valer para todas as instâncias: falhas de login (t em ms desde 1970)
-- e documentos acabados de emitir (pedidos repetidos por duplo clique)
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, n INTEGER NOT NULL, t BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS pedidos_recentes (chave TEXT PRIMARY KEY, t BIGINT NOT NULL, numero TEXT);

-- mensagens automáticas: uma linha por envio decidido (grava-se ANTES de enviar; a chave única é o que impede o envio a dobrar entre
-- duas execuções ou duas instâncias). marcacao_id 0 e ref '' quando não se aplicam (um NULL não entrava na chave única)
CREATE TABLE IF NOT EXISTS envios_automaticos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tipo TEXT NOT NULL, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  marcacao_id INTEGER NOT NULL DEFAULT 0, ref TEXT NOT NULL DEFAULT '', enviado_em TEXT DEFAULT (agora()), UNIQUE (tipo, paciente_id, marcacao_id, ref));
-- quem carregou em "não quero receber" numa mensagem de marketing (paciente ou contacto comercial)
CREATE TABLE IF NOT EXISTS cancelamentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER, contacto_id INTEGER, quando TEXT DEFAULT (agora()));
`;
// módulo Comercial (comercial.js): funil de contactos, histórico de interações, seguimento diário e campanhas
const SCHEMA_CRM = `
-- pessoas que contactaram a clínica e ainda não são pacientes; paciente_id fica preenchido quando se marca a 1.ª consulta
CREATE TABLE IF NOT EXISTS contactos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, telemovel TEXT, email TEXT, origem TEXT, recomendado_por INTEGER,
  interesse TEXT, notas TEXT, responsavel_id INTEGER, proxima_data TEXT, proxima_acao TEXT, consent_data TEXT, consent_texto TEXT,
  estado TEXT NOT NULL DEFAULT 'novo', perdido_motivo TEXT, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE SET NULL, marcacao_id INTEGER,
  criado_por INTEGER, criado_em TEXT DEFAULT (agora()), alterado_em TEXT);
CREATE TABLE IF NOT EXISTS interacoes (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, contacto_id INTEGER REFERENCES contactos(id) ON DELETE CASCADE,
  paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, tipo TEXT NOT NULL, direcao TEXT, texto TEXT, resultado TEXT,
  user_id INTEGER, data TEXT DEFAULT (agora()));
CREATE INDEX IF NOT EXISTS idx_inter_contacto ON interacoes(contacto_id);
CREATE INDEX IF NOT EXISTS idx_inter_pac ON interacoes(paciente_id);
-- o que a receção já tratou (ou adiou) na lista "Hoje": a chave identifica a linha (c:contacto, f:falta, o:orçamento, m:marcação, e:espera, r:revisão)
CREATE TABLE IF NOT EXISTS seguimentos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, chave TEXT NOT NULL UNIQUE, estado TEXT NOT NULL, ate TEXT, nota TEXT, titulo TEXT,
  user_id INTEGER, data TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS campanhas (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, segmento TEXT, modelo_id INTEGER, canais TEXT,
  excluidos INTEGER DEFAULT 0, user_id INTEGER, criado_em TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS campanha_destinatarios (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, campanha_id INTEGER NOT NULL REFERENCES campanhas(id) ON DELETE CASCADE,
  paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, contacto_id INTEGER REFERENCES contactos(id) ON DELETE CASCADE,
  canal TEXT, destino TEXT, estado TEXT);
CREATE INDEX IF NOT EXISTS idx_campdest_camp ON campanha_destinatarios(campanha_id);
`;
// Área do paciente (portal.js): códigos de entrada (só o HMAC), sessões próprias (só o SHA-256 do token) e o que o paciente indicou e a receção
// ainda não validou; portal_alteracoes conta as desmarcações e mudanças de data feitas pelo paciente (limite de abusos). Nada disto dá acesso a /api/*.
const SCHEMA_PORTAL = `
CREATE TABLE IF NOT EXISTS portal_codigos (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, destino TEXT NOT NULL, canal TEXT NOT NULL, finalidade TEXT NOT NULL DEFAULT 'entrar',
  codigo_hash TEXT NOT NULL, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, sessao TEXT, tentativas INTEGER NOT NULL DEFAULT 0,
  usado INTEGER NOT NULL DEFAULT 0, t BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_portal_cod_destino ON portal_codigos(destino);
CREATE TABLE IF NOT EXISTS portal_sessoes (
  token_hash TEXT PRIMARY KEY, destino TEXT NOT NULL, canal TEXT NOT NULL, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  criado BIGINT NOT NULL, visto BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS portal_contas (
  paciente_id INTEGER PRIMARY KEY REFERENCES pacientes(id) ON DELETE CASCADE, pass_hash TEXT, pw_em TEXT, criado_em TEXT DEFAULT (agora()));
CREATE TABLE IF NOT EXISTS portal_pacientes (
  paciente_id INTEGER PRIMARY KEY REFERENCES pacientes(id) ON DELETE CASCADE, acesso_em TEXT, entidade_id INTEGER, beneficiario TEXT, seguro_em TEXT);
CREATE TABLE IF NOT EXISTS portal_alteracoes (
  id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, marcacao_id INTEGER,
  tipo TEXT NOT NULL, t BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_portal_alt_pac ON portal_alteracoes(paciente_id);
`;
// tabelas que não vão no clinica.sql da cópia de segurança: os ficheiros vão no ZIP como ficheiros; o resto é estado de minutos
const FORA_DA_COPIA = ['ficheiros', 'tentativas_login', 'pedidos_recentes', 'portal_codigos', 'portal_sessoes', 'sessions']; // sessões: nada que sirva para entrar sai na cópia

// migrações simples (colunas novas) para bases de dados criadas por versões anteriores
const MIGRACOES = [
  // sessões internas: guarda-se só o resumo SHA-256 do token do cookie (quem ler a tabela não fica com sessões utilizáveis); as que estavam abertas continuam
  "UPDATE sessions SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE length(token) <> 64",
  'ALTER TABLE orcamento_linhas ADD COLUMN tratamento_id INTEGER',
  'ALTER TABLE especialidades ADD COLUMN abreviatura TEXT',
  'ALTER TABLE servicos ADD COLUMN iva_id INTEGER',
  'ALTER TABLE tratamentos ADD COLUMN iva_id INTEGER',
  'ALTER TABLE orcamento_linhas ADD COLUMN iva_id INTEGER',
  'ALTER TABLE documento_linhas ADD COLUMN iva_id INTEGER',
  'ALTER TABLE documento_linhas ADD COLUMN isencao_cod TEXT',
  'ALTER TABLE documento_linhas ADD COLUMN isencao_motivo TEXT',
  'ALTER TABLE marcacoes ADD COLUMN remarcacoes INTEGER DEFAULT 0',
  'ALTER TABLE marcacoes ADD COLUMN alterado_por INTEGER',
  'ALTER TABLE marcacoes ADD COLUMN alterado_em TEXT',
  'ALTER TABLE pacientes ADD COLUMN titulo TEXT',
  'ALTER TABLE pacientes ADD COLUMN id_externo TEXT',
  'ALTER TABLE pacientes ADD COLUMN nacionalidade TEXT',
  'ALTER TABLE pacientes ADD COLUMN idioma TEXT',
  'ALTER TABLE pacientes ADD COLUMN contacto_emergencia TEXT',
  'ALTER TABLE pacientes ADD COLUMN telefone_emergencia TEXT',
  'ALTER TABLE pacientes ADD COLUMN foto TEXT',
  'ALTER TABLE pacientes ADD COLUMN agregado_id INTEGER',
  'ALTER TABLE pacientes ADD COLUMN alterado_por INTEGER',
  'ALTER TABLE pacientes ADD COLUMN alterado_em TEXT',
  'ALTER TABLE pacientes ADD COLUMN origem TEXT', // como chegou à clínica (módulo Comercial)
  'ALTER TABLE notas_clinicas ADD COLUMN marcacao_id INTEGER',
  'ALTER TABLE servicos ADD COLUMN simbolo TEXT',
  'ALTER TABLE servicos ADD COLUMN atalho INTEGER DEFAULT 0',
  'ALTER TABLE sms_modelos ADD COLUMN assunto TEXT',
  'ALTER TABLE sms_historico ADD COLUMN canal TEXT DEFAULT \'sms\'',
  'ALTER TABLE sms_historico ADD COLUMN erro TEXT',
  'ALTER TABLE sms_historico ADD COLUMN marcacao_id INTEGER',
  'ALTER TABLE marcacoes ADD COLUMN lembrete_em TEXT',
  // resposta do paciente pela ligação da mensagem (/c/<token>) e quando saiu a última mensagem sobre a marcação
  ...['aviso_em TEXT', 'confirmada_em TEXT', 'desmarcar_em TEXT', 'desmarcar_motivo TEXT'].map(c => 'ALTER TABLE marcacoes ADD COLUMN ' + c),
  ...['origem TEXT', 'contacto_id INTEGER'].map(c => 'ALTER TABLE sms_historico ADD COLUMN ' + c),
  'ALTER TABLE users ADD COLUMN trocar_pw INTEGER DEFAULT 0',
  'ALTER TABLE users ADD COLUMN totp TEXT', // verificação em dois passos (JSON: chave, último passo usado, resumos dos códigos de recuperação); cifrada (cifra.js)
  'ALTER TABLE users ADD COLUMN totp_ativo INTEGER DEFAULT 0',
  // quem abriu a ficha de quem, por dia (seguranca.js)
  `CREATE TABLE IF NOT EXISTS acessos_fichas (paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, dia TEXT NOT NULL,
    vezes INTEGER NOT NULL DEFAULT 1, primeira TEXT DEFAULT (agora()), ultima TEXT DEFAULT (agora()), PRIMARY KEY (paciente_id, user_id, dia))`,
  'CREATE INDEX IF NOT EXISTS idx_acessos_dia ON acessos_fichas(dia)',
  'ALTER TABLE users ADD COLUMN aparencia TEXT', // opções de acessibilidade desta pessoa (JSON: texto, fundo, negrito, espaco, contraste, parado)
  // faturação certificada (docs/spec-faturacao-certificada.md §2)
  ...["serie_id INTEGER", "seq INTEGER", "hash TEXT", "hash_control TEXT", "system_entry_date TEXT", "atcud TEXT", "qr TEXT", "ambiente TEXT", "legado INTEGER DEFAULT 0", "cliente_nome TEXT", "cliente_nif TEXT", "cliente_morada TEXT", "cliente_cp TEXT", "cliente_localidade TEXT", "cliente_pais TEXT", "data_prestacao TEXT", "origem TEXT", "estado_em TEXT", "estado_por INTEGER", "estado_motivo TEXT", "impressoes INTEGER DEFAULT 0", "formacao INTEGER DEFAULT 0"].map(c => 'ALTER TABLE documentos ADD COLUMN ' + c),
  ...["produto_codigo TEXT", "unidade TEXT DEFAULT 'UN'", "iva_codigo TEXT", "desconto_valor DOUBLE PRECISION DEFAULT 0", "oferta_motivo TEXT", "ref_documento TEXT", "ref_motivo TEXT"].map(c => 'ALTER TABLE documento_linhas ADD COLUMN ' + c),
  ...["mecanismo TEXT"].map(c => 'ALTER TABLE pagamentos ADD COLUMN ' + c),
  ...["oferta_motivo TEXT", "oferta_por INTEGER", "oferta_em TEXT"].map(c => 'ALTER TABLE tratamentos ADD COLUMN ' + c),
  ...["documento_id INTEGER"].map(c => 'ALTER TABLE orcamentos ADD COLUMN ' + c),
  // cobrança da consulta: motivo de "sem cobrança" e quando o médico fechou a parte clínica com a cobrança por fazer
  'ALTER TABLE marcacoes ADD COLUMN sem_cobranca TEXT',
  'ALTER TABLE marcacoes ADD COLUMN fecho_clinico TEXT',
  // snapshots da emissão: emitente (JSON com os dados da clínica e o nome do médico) e região do IVA de cada linha
  'ALTER TABLE documentos ADD COLUMN emitente TEXT',
  'ALTER TABLE documento_linhas ADD COLUMN regiao TEXT',
  // terceiros pagadores: parte do preço paga pela entidade (0 = só o desconto comercial de sempre) e a morada para a fatura à entidade
  ...["comparticipacao_pct DOUBLE PRECISION DEFAULT 0", "morada TEXT", "cod_postal TEXT", "localidade TEXT"].map(c => 'ALTER TABLE entidades ADD COLUMN ' + c),
  // modo de formação da sessão (era memória do processo)
  'ALTER TABLE sessions ADD COLUMN formacao INTEGER DEFAULT 0',
  'ALTER TABLE tratamentos ADD COLUMN cheque_id INTEGER', // ato pago por um cheque-dentista (cheques_dentista.id)
  // Área do paciente: tratamentos que o paciente pode marcar, entidades que pode escolher como seguro, e marcações feitas por ele
  'ALTER TABLE servicos ADD COLUMN portal INTEGER DEFAULT 0',
  'ALTER TABLE entidades ADD COLUMN portal INTEGER DEFAULT 0',
  'ALTER TABLE marcacoes ADD COLUMN portal INTEGER DEFAULT 0',
  'ALTER TABLE pacientes ADD COLUMN responsavel_id INTEGER', // encarregado (pacientes.id): a conta dele na Área do paciente vê esta ficha
  'ALTER TABLE portal_sessoes ADD COLUMN conta_id INTEGER', // a ficha dona da conta; paciente_id passa a ser a pessoa escolhida (ela ou um dependente)
  // reenvio de mensagens falhadas: tentativas já feitas, quando é a próxima (NULL = fora da fila) e o que é preciso para repetir o envio (JSON)
  ...['reenvios INTEGER DEFAULT 0', 'proxima_em TEXT', 'carga TEXT'].map(c => 'ALTER TABLE sms_historico ADD COLUMN ' + c),
  'ALTER TABLE pacientes ADD COLUMN conta_propria INTEGER DEFAULT 0', // dependente com conta própria na Área do paciente (entra com o seu e-mail e vê só a sua ficha)
  // importação de dados de outro programa (importar.js): o resultado de cada uma e as fichas que criou ou completou (para se poder desfazer)
  `CREATE TABLE IF NOT EXISTS importacoes (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tipo TEXT NOT NULL, user_id INTEGER, criado_em TEXT DEFAULT (agora()),
    ficheiro TEXT, mapa TEXT, criados INTEGER DEFAULT 0, atualizados INTEGER DEFAULT 0, duplicados INTEGER DEFAULT 0, avisos INTEGER DEFAULT 0, rejeitadas INTEGER DEFAULT 0,
    relatorio TEXT, desfeita_em TEXT, desfeita_por INTEGER)`,
  `CREATE TABLE IF NOT EXISTS importacao_fichas (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, importacao_id INTEGER NOT NULL REFERENCES importacoes(id) ON DELETE CASCADE,
    paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, campos TEXT)`,
  'CREATE INDEX IF NOT EXISTS idx_impf_imp ON importacao_fichas(importacao_id)',
  // receção (rececao.js): horas do percurso do paciente no dia (chegou, entrou em gabinete, a sair, concluída) e linhas da lista de saída dispensadas
  ...['chegou_em TEXT', 'gabinete_em TEXT', 'saida_em TEXT', 'concluida_em TEXT', 'saida_dispensas TEXT'].map(c => 'ALTER TABLE marcacoes ADD COLUMN ' + c),
  // tarefas da equipa: para uma pessoa, para um perfil ou (os dois vazios) para todos
  `CREATE TABLE IF NOT EXISTS tarefas (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, texto TEXT NOT NULL, para_user_id INTEGER, para_perfil TEXT, limite TEXT,
    paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, marcacao_id INTEGER, criado_por INTEGER, criado_em TEXT DEFAULT (agora()), feita_em TEXT, feita_por INTEGER)`,
  'CREATE INDEX IF NOT EXISTS idx_tarefas_abertas ON tarefas(limite) WHERE feita_em IS NULL',
  // documentos para assinar (consentimentos.js): modelos geridos na Configuração e os documentos de cada paciente. Um documento assinado
  // guarda o texto final, as assinaturas e um resumo SHA-256, e não se altera (trigger consent_docs_imutavel, criado em consentimentos.js)
  `CREATE TABLE IF NOT EXISTS consent_modelos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, titulo TEXT NOT NULL, tipo TEXT NOT NULL DEFAULT 'consentimento',
    texto TEXT NOT NULL DEFAULT '', assina_profissional INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1, base TEXT, criado_em TEXT DEFAULT (agora()))`,
  `CREATE TABLE IF NOT EXISTS consent_docs (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id), modelo_id INTEGER,
    tipo TEXT NOT NULL, titulo TEXT NOT NULL, texto TEXT NOT NULL, dados TEXT, via TEXT NOT NULL DEFAULT 'clinica', estado TEXT NOT NULL DEFAULT 'pendente', orcamento_id INTEGER,
    medico_id INTEGER, tratamento TEXT, pede_profissional INTEGER DEFAULT 0, assinante_nome TEXT, encarregado_nome TEXT, assinatura TEXT, prof_nome TEXT, assinatura_prof TEXT,
    assinado_em TEXT, assinado_por INTEGER, ip TEXT, hash TEXT, validacao TEXT, validado_por INTEGER, validado_em TEXT, recusa_motivo TEXT,
    anulado_por INTEGER, anulado_em TEXT, anulado_motivo TEXT, criado_por INTEGER, criado_em TEXT DEFAULT (agora()))`,
  'CREATE INDEX IF NOT EXISTS idx_consent_pac ON consent_docs(paciente_id)',
  'ALTER TABLE servicos ADD COLUMN consent_modelo_id INTEGER', // consentimento informado associado ao tipo de tratamento (consent_modelos.id)
  // ---------- frente ENTIDADES (ronda 4): convenções, autorizações, registos de qualidade e encomendas ----------
  // entidade: seguradora, subsistema ou plano, com contactos; o seguro do paciente passa a ter validade
  ...["tipo TEXT DEFAULT 'seguradora'", 'telefone TEXT', 'email TEXT', 'observacoes TEXT'].map(c => 'ALTER TABLE entidades ADD COLUMN ' + c),
  'ALTER TABLE pacientes ADD COLUMN seguro_validade TEXT',
  // tabela de preços por entidade: preço convencionado e a parte da entidade (modo 'valor' = euros; 'pct' = percentagem do preço); o resto é do paciente
  `CREATE TABLE IF NOT EXISTS convencao_precos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, entidade_id INTEGER NOT NULL REFERENCES entidades(id) ON DELETE CASCADE,
    servico_id INTEGER NOT NULL REFERENCES servicos(id) ON DELETE CASCADE, preco DOUBLE PRECISION NOT NULL, modo TEXT NOT NULL DEFAULT 'valor', parte_entidade DOUBLE PRECISION NOT NULL DEFAULT 0,
    codigo TEXT, autorizacao INTEGER DEFAULT 0, UNIQUE (entidade_id, servico_id))`,
  // o que cabe a cada parte num ato feito ao abrigo de uma convenção (preco e desconto_pct continuam a ser o preço do ato); conv_estado: por_faturar, faturado, recebido (marcado à mão)
  ...['conv_entidade_id INTEGER', 'conv_codigo TEXT', 'parte_entidade DOUBLE PRECISION', 'parte_paciente DOUBLE PRECISION', 'conv_estado TEXT', 'conv_estado_em TEXT', 'conv_ref TEXT'].map(c => 'ALTER TABLE tratamentos ADD COLUMN ' + c),
  ...['conv_entidade_id INTEGER', 'parte_entidade DOUBLE PRECISION', 'parte_paciente DOUBLE PRECISION'].map(c => 'ALTER TABLE orcamento_linhas ADD COLUMN ' + c),
  // pedidos de autorização à entidade, por ato ou por orçamento: por_pedir, pedida, aprovada (com n.º), recusada. Não se apagam: anulam-se com motivo
  `CREATE TABLE IF NOT EXISTS autorizacoes (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, entidade_id INTEGER,
    tratamento_id INTEGER, orcamento_id INTEGER, descricao TEXT, valor DOUBLE PRECISION, estado TEXT NOT NULL DEFAULT 'por_pedir', numero TEXT, pedida_em TEXT, respondida_em TEXT, validade TEXT, notas TEXT,
    anulada_em TEXT, anulada_por INTEGER, anulada_motivo TEXT, criado_por INTEGER, criado_em TEXT DEFAULT (agora()))`,
  'CREATE INDEX IF NOT EXISTS idx_autoriz_pac ON autorizacoes(paciente_id)',
  // registos de qualidade (Portaria n.º 99/2024/1): equipamentos, o que se lhes faz (manutenção, calibração, teste) e ciclos de esterilização. Não se apagam: anulam-se com motivo
  `CREATE TABLE IF NOT EXISTS equipamentos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, tipo TEXT NOT NULL DEFAULT 'outro', marca TEXT, modelo TEXT, n_serie TEXT, local TEXT,
    rx_registo_data TEXT, rx_registo_validade TEXT, observacoes TEXT, ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT (agora()))`,
  `CREATE TABLE IF NOT EXISTS equipamento_registos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, equipamento_id INTEGER NOT NULL REFERENCES equipamentos(id), tipo TEXT NOT NULL, data TEXT NOT NULL,
    descricao TEXT, resultado TEXT, executante TEXT, proxima TEXT, user_id INTEGER, criado_em TEXT DEFAULT (agora()), anulado_em TEXT, anulado_por INTEGER, anulado_motivo TEXT)`,
  `CREATE TABLE IF NOT EXISTS esterilizacao_ciclos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, data TEXT NOT NULL, equipamento_id INTEGER REFERENCES equipamentos(id), numero_ciclo TEXT, tipo TEXT,
    ind_fisico TEXT, ind_quimico TEXT, ind_biologico TEXT, resultado TEXT NOT NULL DEFAULT 'conforme', operador TEXT, observacoes TEXT, user_id INTEGER, criado_em TEXT DEFAULT (agora()),
    anulado_em TEXT, anulado_por INTEGER, anulado_motivo TEXT)`,
  // encomendas a fornecedores: rascunho, enviada, recebida (a receção dá entrada no stock, com lote e validade por linha), anulada
  `CREATE TABLE IF NOT EXISTS encomendas (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, fornecedor TEXT, data TEXT, estado TEXT NOT NULL DEFAULT 'rascunho', notas TEXT, enviada_em TEXT, recebida_em TEXT,
    armazem_id INTEGER, anulada_motivo TEXT, user_id INTEGER, criado_em TEXT DEFAULT (agora()))`,
  `CREATE TABLE IF NOT EXISTS encomenda_linhas (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, encomenda_id INTEGER NOT NULL REFERENCES encomendas(id) ON DELETE CASCADE,
    produto_id INTEGER NOT NULL REFERENCES produtos(id), qtd DOUBLE PRECISION NOT NULL, qtd_recebida DOUBLE PRECISION, lote TEXT, validade TEXT)`,
  // mensagens que trabalham sozinhas (automacoes.js). Chamadas de retorno: uma linha por pessoa e por ciclo (ref = dia da última consulta), com a data de cada passo
  `CREATE TABLE IF NOT EXISTS retornos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, ref TEXT NOT NULL,
    iniciado_em TEXT NOT NULL, email_em TEXT, sms_em TEXT, telefone_em TEXT, fechado_em TEXT, fecho TEXT, UNIQUE (paciente_id, ref))`,
  // vaga livre avisada à lista de espera: paciente_id é quem ficou com ela (o primeiro a aceitar); cada convite tem o resumo SHA-256 do token da ligação
  `CREATE TABLE IF NOT EXISTS vaga_avisos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, medico_id INTEGER NOT NULL, inicio TEXT NOT NULL, fim TEXT NOT NULL, criado_por INTEGER,
    criado_em TEXT NOT NULL, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE SET NULL, marcacao_id INTEGER, ocupada_em TEXT)`,
  `CREATE TABLE IF NOT EXISTS vaga_convites (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, aviso_id INTEGER NOT NULL REFERENCES vaga_avisos(id) ON DELETE CASCADE, espera_id INTEGER,
    paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE, enviado_em TEXT NOT NULL)`,
  // pedido de avaliação depois da consulta: nota de 1 a 5 e comentário (só para a clínica); um por marcação
  `CREATE TABLE IF NOT EXISTS avaliacoes (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, marcacao_id INTEGER NOT NULL UNIQUE,
    medico_id INTEGER, token TEXT NOT NULL UNIQUE, pedido_em TEXT NOT NULL, nota INTEGER, comentario TEXT, respondeu_em TEXT)`,
  'CREATE INDEX IF NOT EXISTS idx_vaga_avisos_ini ON vaga_avisos(inicio)',
  'CREATE INDEX IF NOT EXISTS idx_vaga_conv_pac ON vaga_convites(paciente_id)',
  'CREATE INDEX IF NOT EXISTS idx_aval_pac ON avaliacoes(paciente_id)',
  // registo clínico (clinico.js): modelos de nota com campos de escolha; categoria de dados e modelo de nota de cada tipo de tratamento;
  // no ato, os dados da especialidade (JSON validado), a fase do plano e a alternativa (A, B…); o autor de cada exame periodontal
  'CREATE TABLE IF NOT EXISTS notas_modelos (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, nome TEXT NOT NULL, texto TEXT NOT NULL, ordem INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1)',
  ...['categoria_clinica TEXT', 'modelo_nota_id INTEGER'].map(c => 'ALTER TABLE servicos ADD COLUMN ' + c),
  ...['dados_clinicos TEXT', 'fase INTEGER', 'alternativa TEXT'].map(c => 'ALTER TABLE tratamentos ADD COLUMN ' + c),
  'ALTER TABLE perio_exames ADD COLUMN criado_por INTEGER',
  // cores da agenda: a do tratamento; vazia = a da especialidade
  'ALTER TABLE servicos ADD COLUMN cor TEXT', 'ALTER TABLE especialidades ADD COLUMN cor TEXT',
  // valor personalizado ao cobrar (cobranca.js): o motivo, opcional, fica no ato; o valor entra pelo desconto do ato
  'ALTER TABLE tratamentos ADD COLUMN ajuste_motivo TEXT',
  // avaliações revistas pelo administrador (estado: NULL = por rever, 'aceite', 'arquivada') e avaliações registadas à mão (origem + quem registou; sem consulta)
  ...['estado TEXT', 'revisto_por INTEGER', 'revisto_em TEXT', 'origem TEXT', 'registado_por INTEGER'].map(c => 'ALTER TABLE avaliacoes ADD COLUMN ' + c),
  'ALTER TABLE avaliacoes ALTER COLUMN marcacao_id DROP NOT NULL',
  // «Quero esta vaga» passa a ser um pedido que a receção valida: pedido_estado NULL (só convidado), 'pendente', 'aceite', 'recusado', 'fechado' (a vaga foi para outra pessoa)
  ...['pedido_estado TEXT', 'pedido_em TEXT', 'pedido_ordem INTEGER', 'decidido_por INTEGER', 'decidido_em TEXT', 'recusa_motivo TEXT'].map(c => 'ALTER TABLE vaga_convites ADD COLUMN ' + c),
  // odontograma: quando e por quem o ato foi dado como feito (escritos só pelo servidor); quem o registou pode desfazer o engano no próprio dia
  ...['feito_em TEXT', 'feito_por INTEGER'].map(c => 'ALTER TABLE tratamentos ADD COLUMN ' + c),
  // vaga: «voltar para pendente» (quem e quando) e vaga atribuída pela receção a alguém da lista de espera sem pedido (direto; sem aviso enviado, enviado_em fica NULL);
  // decisao_avisada: a mensagem da decisão chegou a sair (só então se avisa de que a decisão foi desfeita)
  ...['direto INTEGER DEFAULT 0', 'decisao_avisada INTEGER', 'reaberto_por INTEGER', 'reaberto_em TEXT'].map(c => 'ALTER TABLE vaga_convites ADD COLUMN ' + c),
  'ALTER TABLE vaga_convites ALTER COLUMN enviado_em DROP NOT NULL',
  // cobrar acima do preço do ato (cobranca.js): o preço do ato sobe nesse momento e o que tinha fica aqui, para a auditoria
  'ALTER TABLE tratamentos ADD COLUMN preco_original DOUBLE PRECISION',
];
const ESTADOS_BASE = [
  ['Marcada', '#6b7280', 'OUTRAS'], ['Confirmada', '#475569', 'OUTRAS'], ['A Confirmar', '#94a3b8', 'OUTRAS'],
  ['Presente', '#0e7490', 'OUTRAS'], ['Em consulta', '#2563eb', 'OUTRAS'], ['Urgente', '#b91c1c', 'OUTRAS'],
  ['Faltou', '#dc2626', 'FALTAS'], ['Desmarcada', '#9ca3af', 'INATIVAS'], ['Cancelada', '#9ca3af', 'INATIVAS'],
  ['Atrasada', '#ea580c', 'OUTRAS'], ['Concluída', '#1d4ed8', 'REALIZADAS'], ['Faturada', '#1e3a8a', 'REALIZADAS'],
];
// Modelos de mensagem de fábrica: [nome, assunto, texto, texto(s) de fábrica de versões anteriores]. Um modelo que ainda tenha o texto antigo
// passa para o novo (com a ligação para o paciente responder); um que a clínica já alterou fica como está.
const LINHA_LINK = 'Para confirmar ou avisar que não pode vir: {link}';
const MODELOS_BASE = [
  ['Confirmação de marcação', 'Marcação confirmada: {clinica}',
    `Olá {primeiro_nome}, a sua consulta na {clinica} ficou marcada para {dia_semana}, {data} às {hora}, com {medico}.\n${LINHA_LINK}\nQualquer dúvida: {telefone_clinica}.`,
    ['Olá {primeiro_nome}, a sua consulta na {clinica} ficou marcada para {dia_semana}, {data} às {hora}, com {medico}. Se precisar de alterar, contacte {telefone_clinica}.']],
  ['Lembrete de consulta', 'Lembrete: consulta {data} às {hora}',
    `Olá {primeiro_nome}, lembramos a sua consulta na {clinica} no dia {data} às {hora} com {medico}.\n${LINHA_LINK}`,
    ['Olá {primeiro_nome}, lembramos a sua consulta na {clinica} no dia {data} às {hora} com {medico}. Responda SIM para confirmar. Obrigado!']],
  ['Aniversário', 'Feliz aniversário!', 'Parabéns {primeiro_nome}! A equipa da {clinica} deseja-lhe um feliz aniversário.'],
  ['Falta à consulta', 'Faltou à sua consulta', 'Olá {primeiro_nome}, verificámos que não compareceu à consulta de {data}. Contacte-nos para remarcar: {telefone_clinica}.'],
  ['Prótese pronta', 'O seu trabalho de prótese está pronto', 'Olá {primeiro_nome}, o seu trabalho de prótese já se encontra na clínica. Contacte-nos para agendar: {telefone_clinica}.'],
  ['Revisão anual', 'Está na altura da sua revisão', 'Olá {primeiro_nome}, já passou um ano desde a sua última consulta. Marque a sua revisão na {clinica}: {telefone_clinica}.'],
  ['Pós-consulta', 'Obrigado pela sua visita', 'Olá {primeiro_nome}, obrigado pela sua visita à {clinica}. Se tiver alguma dúvida ou desconforto depois da consulta, ligue-nos: {telefone_clinica}.'],
];
// automatismos de mensagens: chave de config (<chave>_auto, <chave>_canais, <chave>_modelo_id) → modelo de fábrica
const AUTOMATISMOS = { confirmacao: 'Confirmação de marcação', lembrete: 'Lembrete de consulta', falta: 'Falta à consulta', aniversario: 'Aniversário', revisao: 'Revisão anual', posconsulta: 'Pós-consulta' };

// cores antigas (arco-íris) → novas, só onde o administrador não as mudou
const CORES_ANTIGAS = { Marcada: '#38bdf8', Confirmada: '#7c3aed', 'A Confirmar': '#c084fc', Presente: '#16a34a', 'Em consulta': '#0d9488',
  Urgente: '#22d3ee', Desmarcada: '#92400e', Cancelada: '#f97316', Atrasada: '#eab308', Faturada: '#111827' };

// Imutabilidade (Portaria 363/2010, art. 3.º): um documento emitido não se altera nem se apaga, nem por SQL direto.
// Passa só a anulação (emitido → anulado, com os campos de estado) e o contador de impressões. 'emissao' é o estado
// transitório dentro da transação de fiscal.emitir (cabeçalho, linhas, fecho). Os legados não têm triggers.
// As colunas protegidas são "todas menos as permitidas" (compara-se a linha inteira em jsonb): uma coluna nova fica protegida sem mexer aqui.
function triggersFiscais() {
  const livres = "ARRAY['estado','estado_em','estado_por','estado_motivo','impressoes']";
  const DOC = 'Documento emitido: não pode ser alterado nem apagado';
  const aberto = id => `(SELECT legado IS DISTINCT FROM 1 AND estado<>'emissao' FROM documentos WHERE id=${id})`;
  const fiscal = id => `(SELECT legado IS DISTINCT FROM 1 FROM documentos WHERE id=${id})`;
  // [nome, tabela, evento, condição (plpgsql; vazia = sempre), mensagem]
  const T = [
    ['fiscal_doc_upd', 'documentos', 'UPDATE', `OLD.legado IS DISTINCT FROM 1 AND OLD.estado<>'emissao' AND NOT ((to_jsonb(NEW) - ${livres}) = (to_jsonb(OLD) - ${livres})
      AND COALESCE(NEW.impressoes,0) >= COALESCE(OLD.impressoes,0)
      AND ((NEW.estado IS NOT DISTINCT FROM OLD.estado AND NEW.estado_em IS NOT DISTINCT FROM OLD.estado_em AND NEW.estado_por IS NOT DISTINCT FROM OLD.estado_por
          AND NEW.estado_motivo IS NOT DISTINCT FROM OLD.estado_motivo) OR (OLD.estado='emitido' AND NEW.estado='anulado')))`, DOC],
    ['fiscal_doc_del', 'documentos', 'DELETE', 'OLD.legado IS DISTINCT FROM 1', DOC],
    ['fiscal_lin_ins', 'documento_linhas', 'INSERT', aberto('NEW.documento_id'), DOC],
    ['fiscal_lin_upd', 'documento_linhas', 'UPDATE', `${aberto('OLD.documento_id')} OR ${aberto('NEW.documento_id')}`, DOC],
    ['fiscal_lin_del', 'documento_linhas', 'DELETE', fiscal('OLD.documento_id'), DOC],
    // Tabelas de apoio: pagamentos de documentos certificados (só passam de ativo a anulado), contador e código das séries, registo fiscal.
    // adiantamento_abates só leva inserções: desfazer um abate é inserir o simétrico (valor negativo), ver cobranca.js.
    ['fiscal_pag_upd', 'pagamentos', 'UPDATE', `${fiscal('OLD.recibo_id')} AND NOT ((to_jsonb(NEW) - 'estado') = (to_jsonb(OLD) - 'estado')
      AND (NEW.estado IS NOT DISTINCT FROM OLD.estado OR (OLD.estado='ativo' AND NEW.estado='anulado')))`, 'Pagamento registado: só pode ser anulado com o documento'],
    ['fiscal_pag_del', 'pagamentos', 'DELETE', fiscal('OLD.recibo_id'), 'Pagamento registado: não pode ser apagado'],
    ['fiscal_serie_upd', 'series_fiscais', 'UPDATE', `NEW.ultimo < OLD.ultimo
      OR (NEW.codigo_validacao IS DISTINCT FROM OLD.codigo_validacao AND EXISTS (SELECT 1 FROM documentos WHERE serie_id=OLD.id))`,
    'Série fiscal: o último número não recua e o código de validação não muda depois do primeiro documento'],
    ['fiscal_ev_upd', 'fiscal_eventos', 'UPDATE', '', 'O registo fiscal não se altera'],
    ['fiscal_ev_del', 'fiscal_eventos', 'DELETE', '', 'O registo fiscal não se apaga'],
    ['fiscal_abate_upd', 'adiantamento_abates', 'UPDATE', '', 'Abate de adiantamento: não se altera (insere-se o simétrico)'],
    ['fiscal_abate_del', 'adiantamento_abates', 'DELETE', '', 'Abate de adiantamento: não se apaga (insere-se o simétrico)'],
    ['fiscal_entato_upd', 'entidade_atos', 'UPDATE', '', 'Comparticipação da entidade: o registo não se altera'],
    ['fiscal_entato_del', 'entidade_atos', 'DELETE', '', 'Comparticipação da entidade: o registo não se apaga'],
  ];
  const corpo = ([, , evento, cond, msg]) => ` BEGIN
      IF ${cond || 'TRUE'} THEN RAISE EXCEPTION '${msg}'; END IF;
      RETURN ${evento === 'DELETE' ? 'OLD' : 'NEW'}; END `;
  // Chama-se em cada arranque (repõe o que alguém tenha tirado ou trocado), mas só mexe quando é preciso: uma leitura compara o que lá está
  // (tabela, evento, ativo, corpo da função) com o que devia estar. Criá-los sempre eram dezenas de instruções de DDL por arranque a frio, e
  // duas instâncias a fazê-lo ao mesmo tempo num Postgres a sério dão "tuple concurrently updated".
  const BITS = { INSERT: 7, DELETE: 11, UPDATE: 19 }; // pg_trigger.tgtype de BEFORE … FOR EACH ROW
  const emDia = () => {
    const ha = new Map(all("SELECT t.tgname, c.relname, t.tgtype, t.tgenabled, p.prosrc FROM pg_class c, pg_trigger t, pg_proc p WHERE t.tgrelid=c.oid AND p.oid=t.tgfoid AND NOT t.tgisinternal AND t.tgname LIKE 'fiscal%'").map(r => [r.tgname, r]));
    return ha.size === T.length && T.every(t => { const h = ha.get(t[0]); return h && h.relname === t[1] && h.tgtype === BITS[t[2]] && h.tgenabled === 'O' && h.prosrc === corpo(t); });
  };
  if (emDia()) return;
  tx(() => {
    if (!emDia()) db.exec(T.map(t => `
    CREATE OR REPLACE FUNCTION ${t[0]}() RETURNS trigger LANGUAGE plpgsql AS $f$${corpo(t)}$f$;
    DROP TRIGGER IF EXISTS ${t[0]} ON ${t[1]};
    CREATE TRIGGER ${t[0]} BEFORE ${t[2]} ON ${t[1]} FOR EACH ROW EXECUTE FUNCTION ${t[0]}();`).join(''));
  });
}
// índices: sem eles cada pesquisa por paciente percorre a tabela toda
const INDICES = `
CREATE INDEX IF NOT EXISTS idx_smshist_fila ON sms_historico(proxima_em) WHERE proxima_em IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_doc_serie_seq ON documentos(serie_id, seq) WHERE serie_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_doc_pac ON documentos(paciente_id);
CREATE INDEX IF NOT EXISTS idx_doc_ref ON documentos(ref_documento_id);
CREATE INDEX IF NOT EXISTS idx_pag_pac ON pagamentos(paciente_id);
CREATE INDEX IF NOT EXISTS idx_pag_doc ON pagamentos(documento_id);
CREATE INDEX IF NOT EXISTS idx_pag_rec ON pagamentos(recibo_id);
CREATE INDEX IF NOT EXISTS idx_trat_pac ON tratamentos(paciente_id);
CREATE INDEX IF NOT EXISTS idx_trat_doc ON tratamentos(documento_id);
CREATE INDEX IF NOT EXISTS idx_trat_marc ON tratamentos(marcacao_id);
CREATE INDEX IF NOT EXISTS idx_doc_origem ON documentos(origem);
CREATE INDEX IF NOT EXISTS idx_abate_adiant ON adiantamento_abates(adiantamento_id);
CREATE INDEX IF NOT EXISTS idx_abate_trat ON adiantamento_abates(tratamento_id);
CREATE INDEX IF NOT EXISTS idx_entato_trat ON entidade_atos(tratamento_id);
CREATE INDEX IF NOT EXISTS idx_entato_ent ON entidade_atos(entidade_id);
CREATE INDEX IF NOT EXISTS idx_cheque_pac ON cheques_dentista(paciente_id);
CREATE INDEX IF NOT EXISTS idx_pac_responsavel ON pacientes(responsavel_id);
CREATE INDEX IF NOT EXISTS idx_trat_cheque ON tratamentos(cheque_id);
CREATE INDEX IF NOT EXISTS idx_marc_pac ON marcacoes(paciente_id);
CREATE INDEX IF NOT EXISTS idx_notas_pac ON notas_clinicas(paciente_id);
CREATE INDEX IF NOT EXISTS idx_cond_pac ON dentes_condicoes(paciente_id);
CREATE INDEX IF NOT EXISTS idx_docl_doc ON documento_linhas(documento_id);
CREATE INDEX IF NOT EXISTS idx_pac_num ON pacientes(numero);
CREATE INDEX IF NOT EXISTS idx_pac_nif ON pacientes(nif);
CREATE INDEX IF NOT EXISTS idx_anx_pac ON anexos(paciente_id);
CREATE INDEX IF NOT EXISTS idx_perio_pac ON perio_exames(paciente_id);
`;

// tabela de IVA (Portugal continental e regiões autónomas) com motivos de isenção
const ISENCOES = [
  ['M01', 'Artigo 16.º, n.º 6 do CIVA'], ['M02', 'Artigo 6.º do Decreto-Lei n.º 198/90, de 19 de junho'], ['M04', 'Isento artigo 13.º do CIVA'],
  ['M05', 'Isento artigo 14.º do CIVA'], ['M06', 'Isento artigo 15.º do CIVA'], ['M07', 'Isento artigo 9.º do CIVA'],
  ['M09', 'IVA - não confere direito a dedução'], ['M10', 'IVA - regime de isenção'], ['M11', 'Regime particular do tabaco'],
  ['M12', 'Regime da margem de lucro - Agências de viagens'], ['M13', 'Regime da margem de lucro - Bens em segunda mão'],
  ['M14', 'Regime da margem de lucro - Objetos de arte'], ['M15', 'Regime da margem de lucro - Objetos de coleção e antiguidades'],
  ['M16', 'Isento artigo 14.º do RITI'], ['M19', 'Outras isenções'], ['M20', 'IVA - regime forfetário'],
  ['M21', 'IVA - não confere direito à dedução (ou expressão similar)'], ['M25', 'Mercadorias à consignação'],
  ['M30', 'IVA - autoliquidação (artigo 2.º, n.º 1, alínea i) do CIVA)'], ['M31', 'IVA - autoliquidação (artigo 2.º, n.º 1, alínea j) do CIVA)'],
  ['M32', 'IVA - autoliquidação (artigo 2.º, n.º 1, alínea l) do CIVA)'], ['M33', 'IVA - autoliquidação (artigo 2.º, n.º 1, alínea m) do CIVA)'],
  ['M40', 'IVA - autoliquidação (artigo 6.º, n.º 6, alínea a) do CIVA, a contrário)'], ['M41', 'IVA - autoliquidação (artigo 8.º, n.º 3 do RITI)'],
  ['M42', 'IVA - autoliquidação (Decreto-Lei n.º 21/2007, de 29 de janeiro)'], ['M43', 'IVA - autoliquidação (Decreto-Lei n.º 362/99, de 16 de setembro)'],
  ['M99', 'Não sujeito ou não tributado'],
];
function seedIvas() {
  if (get('SELECT COUNT(*) c FROM ivas').c > 0) return;
  const ins = db.prepare('INSERT INTO ivas (taxa, descricao, regiao, codigo, isencao_cod, isencao_motivo) VALUES (?,?,?,?,?,?)');
  ins.run(0, 'Isento (art. 9.º CIVA)', 'PT', 'ISE', 'M07', 'Isento artigo 9.º do CIVA');
  ins.run(6, 'Taxa reduzida', 'PT', 'RED', null, null);
  ins.run(13, 'Taxa intermédia', 'PT', 'INT', null, null);
  ins.run(23, 'Taxa normal', 'PT', 'NOR', null, null);
  ins.run(4, 'Taxa reduzida Açores', 'PT-AC', 'RED', null, null);
  ins.run(9, 'Taxa intermédia Açores', 'PT-AC', 'INT', null, null);
  ins.run(16, 'Taxa normal Açores', 'PT-AC', 'NOR', null, null);
  ins.run(4, 'Taxa reduzida Madeira', 'PT-MA', 'RED', null, null);
  ins.run(12, 'Taxa intermédia Madeira', 'PT-MA', 'INT', null, null);
  ins.run(22, 'Taxa normal Madeira', 'PT-MA', 'NOR', null, null);
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 32).toString('hex');
  return `${salt}:${h}`;
}
function checkPassword(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const c = crypto.scryptSync(pw, salt, 32);
  return crypto.timingSafeEqual(c, Buffer.from(h, 'hex'));
}

function seed() {
  if (get('SELECT COUNT(*) c FROM users').c > 0) return;
  tx(() => {
    const cfg = {
      clinica_nome: 'OralSaúde, Clínica de Saúde Oral',
      clinica_morada: 'Rua Exemplo, 100',
      clinica_cp: '4400-000 Vila Nova de Gaia',
      clinica_nif: '500000000',
      clinica_telefone: '220 000 000',
      clinica_email: 'geral@clinica.pt',
      clinica_ers: '',
      agenda_inicio: '08:30',
      agenda_fim: '20:00',
      agenda_intervalo: '15',
      agenda_dias: '1,2,3,4,5,6',
      feriado_pascoa: '1', feriado_carnaval: '0', feriado_sexta_santa: '1', feriado_corpo_deus: '1',
      iva_default: '0',
      moeda: '€',
      doc_rodape: 'Isento de IVA nos termos do art.º 9.º do CIVA.',
      validade_orcamento_dias: '90',
      clinica_telemovel: '', clinica_website: '', clinica_capital: '', clinica_crc: '', clinica_iban: '',
      clinica_regiao_iva: 'PT', representante_nome: '', representante_nif: '',
      agenda_mensagem: '',
    };
    for (const [k, v] of Object.entries(cfg)) run('INSERT INTO config VALUES (?,?)', k, v);

    const esp = ['Medicina Dentária Geral', 'Ortodontia', 'Implantologia', 'Endodontia', 'Periodontologia',
      'Odontopediatria', 'Prostodontia', 'Cirurgia Oral', 'Higiene Oral', 'Estética Dentária'];
    esp.forEach(n => run('INSERT INTO especialidades (nome) VALUES (?)', n));


    ['Gabinete 1', 'Gabinete 2', 'Gabinete 3', 'Sala de Higiene'].forEach(n => run('INSERT INTO gabinetes (nome) VALUES (?)', n));

    // primeiro acesso: palavra-passe aleatória (ou ADMIN_PASSWORD), mostrada uma vez; tem de ser mudada no 1.º login
    // No modo remoto não há onde escrever o ficheiro: a palavra-passe vem sempre de ADMIN_PASSWORD (sem ela não se chega aqui, ver faltaAdmin)
    // e, como fica nas variáveis de ambiente do alojamento, tem de ser mudada no 1.º login.
    const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
    run('INSERT INTO users (nome, login, pass_hash, perfil, trocar_pw) VALUES (?,?,?,?,?)', 'Administrador', 'admin', hashPassword(pw), 'admin', process.env.ADMIN_PASSWORD && !remoto ? 0 : 1);
    if (!process.env.ADMIN_PASSWORD) {
      const txt = `Primeiro acesso à aplicação\n\nUtilizador: admin\nPalavra-passe: ${pw}\n\nVai ser pedida uma nova palavra-passe no primeiro login. Depois disso, apague este ficheiro.\n`;
      if (!remoto) fs.writeFileSync(path.join(DATA_DIR, 'PRIMEIRO-ACESSO.txt'), txt);
      console.log(`\n  PRIMEIRO ACESSO: utilizador: admin   palavra-passe: ${pw}\n${remoto ? '' : `  (também guardada em ${path.join(DATA_DIR, 'PRIMEIRO-ACESSO.txt')})\n`}`);
    }

    // cores pela regra da clínica: cinzento = por acontecer, azul = em curso/feito, vermelho = alerta
    const estados = ESTADOS_BASE;
    estados.forEach(([n, c, cat], i) => run('INSERT INTO estados (nome, cor, categoria, ordem) VALUES (?,?,?,?)', n, c, cat, i));

    const razoes = [['Branqueamento', 'Branqueamento'], ['Cirurgia', 'Intervenção Cirúrgica'], ['Siso', 'Siso incluso'],
      ['Generalista', 'Consulta Generalista'], ['H. Oral', 'Higiene Oral'], ['Implantologia', 'Colocação de Implantes'],
      ['Ortodontia', 'Colocação de Aparelho'], ['Prótese', 'Consulta de Prótese'], ['Urgência', 'Dor / Urgência'], ['Outro', 'Não definida']];
    razoes.forEach(([a, d]) => run('INSERT INTO razoes_visita (abreviatura, descricao) VALUES (?,?)', a, d));

    const feriados = [['Ano Novo', '01-01'], ['Dia da Liberdade', '04-25'], ['Dia do Trabalhador', '05-01'],
      ['Dia de Portugal', '06-10'], ['São João (feriado municipal)', '06-24'], ['Assunção de Nossa Senhora', '08-15'],
      ['Implantação da República', '10-05'], ['Dia de Todos os Santos', '11-01'], ['Restauração da Independência', '12-01'],
      ['Imaculada Conceição', '12-08'], ['Natal', '12-25']];
    feriados.forEach(([n, d]) => run('INSERT INTO feriados (nome, data, fixo) VALUES (?,?,1)', n, d));

    ['Particular', 'Médis', 'Multicare', 'AdvanceCare', 'SAMS', 'ADSE', 'Cheque-Dentista (SNS)']
      .forEach((n, i) => run('INSERT INTO entidades (nome, desconto_pct) VALUES (?,?)', n, i === 0 ? 0 : 10));

    const servicos = [
      ['C001', 'Consulta de avaliação', 1, 30, 30, 0], ['C002', 'Consulta de urgência', 1, 45, 30, 0],
      ['C003', 'Consulta de controlo', 1, 25, 20, 0],
      ['H001', 'Destartarização e polimento', 9, 50, 45, 0], ['H002', 'Aplicação de flúor', 9, 20, 15, 0],
      ['H003', 'Selante de fissuras', 9, 25, 20, 1],
      ['R001', 'Restauração compósito 1 face', 1, 50, 30, 1], ['R002', 'Restauração compósito 2 faces', 1, 65, 40, 1],
      ['R003', 'Restauração compósito 3+ faces', 1, 80, 45, 1],
      ['E001', 'Endodontia monorradicular', 4, 150, 60, 1], ['E002', 'Endodontia birradicular', 4, 200, 75, 1],
      ['E003', 'Endodontia multirradicular', 4, 250, 90, 1],
      ['X001', 'Extração simples', 8, 50, 30, 1], ['X002', 'Extração de siso incluso', 8, 150, 60, 1],
      ['I001', 'Implante dentário (cirurgia)', 3, 900, 90, 1], ['I002', 'Coroa sobre implante', 3, 600, 45, 1],
      ['P001', 'Coroa cerâmica', 7, 450, 60, 1], ['P002', 'Prótese removível acrílica', 7, 500, 45, 0],
      ['P003', 'Prótese esquelética', 7, 750, 45, 0], ['P004', 'Faceta cerâmica', 10, 400, 60, 1],
      ['O001', 'Estudo ortodôntico', 2, 120, 45, 0], ['O002', 'Aparelho fixo (colocação)', 2, 1200, 90, 0],
      ['O003', 'Manutenção ortodôntica mensal', 2, 50, 20, 0], ['O004', 'Alinhadores invisíveis', 2, 3000, 60, 0],
      ['B001', 'Branqueamento em consultório', 10, 300, 90, 0],
      ['D001', 'Ortopantomografia (RX panorâmico)', 1, 35, 15, 0], ['D002', 'RX periapical', 1, 10, 10, 1],
      ['PE01', 'Raspagem e alisamento radicular (quadrante)', 5, 80, 45, 0],
      ['OP01', 'Consulta de odontopediatria', 6, 35, 30, 0],
    ];
    servicos.forEach(([c, n, e, p, d, pd]) => run(
      'INSERT INTO servicos (codigo, nome, especialidade_id, preco, iva, duracao_min, por_dente) VALUES (?,?,?,?,0,?,?)', c, n, e, p, d, pd));

    ['Armazém principal', 'Gabinete 1', 'Gabinete 2'].forEach(n => run('INSERT INTO armazens (nome) VALUES (?)', n));

    for (const [n, a, t] of MODELOS_BASE) run('INSERT INTO sms_modelos (nome, assunto, texto) VALUES (?,?,?)', n, a, t);

    if (process.env.DEMO === '1') seedDemo();
  });
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// NIF a partir dos 8 primeiros dígitos (acrescenta o dígito de controlo)
function nifValido(oito) {
  let soma = 0;
  for (let i = 0; i < 8; i++) soma += Number(oito[i]) * (9 - i);
  let c = 11 - (soma % 11); if (c >= 10) c = 0;
  return oito + c;
}

// data de nascimento → 'AAAA-MM-DD' ou null (vazia); lança erro 400 se não existir, for futura ou tiver mais de 120 anos, ou se faltar e for obrigatória
function validarDataNasc(v, obrigatoria = false) {
  const erro = msg => Object.assign(new Error(msg), { status: 400 });
  const s = String(v ?? '').trim();
  if (!s) { if (obrigatoria) throw erro('A data de nascimento é obrigatória'); return null; }
  const d = new Date(s + 'T12:00:00Z'), n = new Date(), hoje = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw erro('A data de nascimento não é uma data válida');
  if (s > hoje) throw erro('A data de nascimento não pode ser no futuro');
  if (Number(s.slice(0, 4)) < n.getFullYear() - 120) throw erro('A data de nascimento não pode ter mais de 120 anos');
  return s;
}
// lança erro 400 se o NIF (opcional) não for válido
function validarNif(nif) {
  if (!nif) return;
  const s = String(nif).replace(/\s/g, '');
  const erro = msg => Object.assign(new Error(msg), { status: 400 });
  if (!/^\d{9}$/.test(s)) throw erro('NIF inválido: deve ter 9 dígitos');
  // prefixos atribuídos pela AT (Portal das Finanças / Wikipédia pt "Número de identificação fiscal"): 1-3 singular,
  // 45 singular não residente, 5 coletiva, 6 adm. pública, 70/74/75 herança indivisa, 71 coletiva não residente, 72 fundos,
  // 77 atribuição oficiosa, 78 não residente (VAT Refund), 79 regime excecional (Expo 98), 8 empresário individual (extinto),
  // 90/91 condomínios e sociedades irregulares, 98 não residente sem estabelecimento estável, 99 sociedade civil sem personalidade jurídica
  if (!/^(?:[123568]|45|7[0-2457-9]|9[0189])/.test(s)) throw erro('NIF inválido: começa por dígitos não atribuídos');
  if (nifValido(s.slice(0, 8)) !== s) throw erro('NIF inválido: dígito de controlo incorreto');
}

// Dados fictícios para demonstração
function seedDemo() {
    const medicos = [
      // nomes inventados e pouco comuns, de propósito: ninguém os confunde com pessoas reais
      ['Dra. Anacleta Vilarinho', 'AV', 1, '#2563eb'], ['Dr. Belarmino Taveira', 'BT', 3, '#16a34a'],
      ['Dra. Crisálida Montesinho', 'CM', 2, '#db2777'], ['Dr. Deodato Quintanilha', 'DQ', 4, '#ea580c'],
      ['Hig. Eufrásia Barbalho', 'EB', 9, '#0891b2'],
    ];
    medicos.forEach(([n, a, e, c], i) => run(
      'INSERT INTO medicos (nome, abreviatura, especialidade_id, cor, cedula, comissao_pct) VALUES (?,?,?,?,?,?)',
      n, a, e, c, i < 4 ? String(10000 + i * 137) : '', i < 4 ? 40 : 30));
  // os dados de demonstração contam com os números 1 a 5 para os médicos: numa base que já teve médicos não servem
  if (get('SELECT MAX(id) m FROM medicos').m !== 5) throw new Error('Dados de demonstração: esta base de dados já foi usada. Crie uma base nova.');
      // no computador da clínica a palavra-passe é o próprio login (só serve para experimentar); num alojamento, à vista da Internet, é a ADMIN_PASSWORD
      const pwDemo = l => hashPassword(remoto ? process.env.ADMIN_PASSWORD : l);
      run('INSERT INTO users (nome, login, pass_hash, perfil) VALUES (?,?,?,?) ON CONFLICT (login) DO NOTHING', 'Receção', 'rececao', pwDemo('rececao'), 'rececao');
      run('INSERT INTO users (nome, login, pass_hash, perfil, medico_id) VALUES (?,?,?,?,?) ON CONFLICT (login) DO NOTHING', 'Dra. Anacleta Vilarinho', 'ana', pwDemo('ana'), 'medico', 1);
      // (mais dois para a demonstração: uma assistente e um segundo médico com acesso — entram depois dos de sempre)
      run('INSERT INTO users (nome, login, pass_hash, perfil) VALUES (?,?,?,?) ON CONFLICT (login) DO NOTHING', 'Assistente Dentária', 'assistente', pwDemo('assistente'), 'assistente');
      run('INSERT INTO users (nome, login, pass_hash, perfil, medico_id) VALUES (?,?,?,?,?) ON CONFLICT (login) DO NOTHING', 'Dr. Belarmino Taveira', 'belarmino', pwDemo('belarmino'), 'medico', 2);
    run("INSERT INTO laboratorios (nome, telefone, email) VALUES ('Laboratório Dental Norte', '900 000 201', 'lab@example.com')");
    run("INSERT INTO laboratorios (nome, telefone, email) VALUES ('ProtLab Gaia', '900 000 202', 'protlab@example.com')");
    const produtos = [
      ['LUV-M', 'Luvas nitrilo M (caixa 100)', 'Descartáveis', 'cx', 5, 15, 6.5],
      ['MASC', 'Máscaras cirúrgicas (caixa 50)', 'Descartáveis', 'cx', 4, 10, 4],
      ['ANE-ART', 'Articaína 4% 1:100.000 (cx 50)', 'Anestésicos', 'cx', 2, 5, 38],
      ['COMP-A2', 'Compósito A2 seringa 4g', 'Restauração', 'un', 3, 8, 22],
      ['ADES', 'Adesivo universal 5ml', 'Restauração', 'un', 1, 3, 65],
      ['LIMA-K', 'Limas K 25mm sortidas', 'Endodontia', 'cx', 2, 6, 9.5],
      ['GUTA', 'Cones de guta-percha', 'Endodontia', 'cx', 2, 5, 12],
      ['ALG', 'Alginato 500g', 'Impressão', 'un', 2, 4, 11],
      ['SUT', 'Sutura 4/0', 'Cirurgia', 'cx', 1, 3, 45],
    ];
    produtos.forEach(([c, n, f, u, mi, id, pc]) => run(
      'INSERT INTO produtos (codigo, nome, familia, unidade, stock_min, stock_ideal, preco_custo) VALUES (?,?,?,?,?,?,?)', c, n, f, u, mi, id, pc));
    const hojeIso = new Date().toISOString().slice(0, 10);
    const qtds = [10, 6, 3, 2, 2, 4, 1, 3, 2];
    qtds.forEach((q, i) => run(
      "INSERT INTO movimentos_stock (produto_id, armazem_id, tipo, qtd, data, motivo, lote, validade) VALUES (?,1,'entrada',?,?,'Stock inicial',?,?)",
      i + 1, q, hojeIso, 'L' + (2400 + i), i === 2 ? addDays(hojeIso, 40) : addDays(hojeIso, 500)));
  // Pessoas que não existem: nomes inventados e pouco comuns, sem NIF (qualquer NIF válido pode ser o de alguém), telemóveis num prefixo
  // que não está atribuído (900) e e-mails em example.com (domínio reservado) — um lembrete enviado por engano não chega a ninguém.
  const nomes = ['Aldegundes Vilarelho', 'Belchior Taboada', 'Clotilde Sarmento-Vaz', 'Deolindo Abrunhosa', 'Eduína Corte-Real', 'Fulgêncio Pestana',
    'Gracinda Montalvão', 'Hermenegildo Calheiros', 'Idalina Bragança', 'Juvenal Portocarrero', 'Leocádia Travassos', 'Macário Figueirôa',
    'Natércia Valadares', 'Olegário Cantanhede', 'Perpétua Mascarenhas', 'Quirino Albergaria', 'Rosalina Negrão', 'Serafim Bettencourt',
    'Teodora Lencastre', 'Urbano Vasconcelos-Maia', 'Valentina Sottomayor', 'Zeferino Castelo-Branco', 'Benvinda Azeredo', 'Casimiro Noronha'];
  const semAcentos = t => t.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase();
  const hoje = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  const MENORES = { 18: 13, 21: 10, 22: 7, 24: 16 }; // n.º do paciente → idade: os que têm cheque-dentista (seedDemoCheques)
  nomes.forEach((n, i) => {
    const ano = 1960 + ((i * 7) % 50);
    const mes = String((i % 12) + 1).padStart(2, '0');
    const dia = String(((i * 3) % 27) + 1).padStart(2, '0');
    const r = run(`INSERT INTO pacientes (numero, nome, data_nasc, genero, nif, telemovel, email, morada, cod_postal, localidade,
      razao_visita_id, medico_id, entidade_id, rgpd_consent, rgpd_data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
      i + 1, n, MENORES[i + 1] ? iso(new Date(Date.UTC(hoje.getFullYear() - MENORES[i + 1], hoje.getMonth() - 4, 12))) : `${ano}-${mes}-${dia}`, i % 2 ? 'M' : 'F', null,
      '9000001' + String(i + 1).padStart(2, '0'), semAcentos(n.split(' ')[0]) + '@example.com',
      `Rua Fictícia, ${10 + i}`, '4400-' + String(100 + i).padStart(3, '0'), 'Vila Nova de Gaia',
      (i % 9) + 1, (i % 5) + 1, i % 4 === 0 ? 2 : 1, iso(hoje));
    run('INSERT INTO anamnese (paciente_id, alergias, doencas, medicacao, fumador, hipertensao) VALUES (?,?,?,?,?,?)',
      r.lastInsertRowid, i % 3 === 0 ? 'Penicilina' : '', i % 4 === 0 && !MENORES[i + 1] ? 'Hipertensão arterial' : '', '', i % 5 === 0 && !MENORES[i + 1] ? 'Sim' : 'Não', i % 4 === 0 && !MENORES[i + 1] ? 1 : 0);
  });
  // Marcações na semana atual
  const base = new Date(hoje); base.setHours(0, 0, 0, 0);
  const slots = ['09:00', '09:30', '10:30', '11:15', '14:00', '15:00', '16:30', '17:30'];
  let k = 0;
  // duração dos serviços e marcações já feitas de cada médico em memória: cada ida à base de dados é uma ida à rede num Postgres remoto
  const duracoes = Object.fromEntries(all('SELECT id, duracao_min FROM servicos WHERE id IN (1, 4, 7, 10, 3, 13)').map(s => [s.id, s.duracao_min]));
  const ocupado = { 1: [], 2: [], 3: [], 4: [] };
  const feriadosFixos = new Set(all('SELECT data FROM feriados WHERE fixo=1 AND ativo=1').map(f => f.data)); // 'MM-DD': não se marca em feriados
  for (let d = -2; d <= 5; d++) {
    const day = new Date(base); day.setDate(day.getDate() + d);
    if (day.getDay() === 0 || feriadosFixos.has(iso(day).slice(5))) continue;
    for (let m = 1; m <= 4; m++) {
      for (let s = 0; s < 3; s++) {
        const slot = slots[(m + s * 3 + d + 10) % slots.length];
        const p = (k % nomes.length) + 1; const serv = [1, 4, 7, 10, 3, 13][k % 6];
        const dur = duracoes[serv];
        const ini = `${iso(day)}T${slot}`;
        const [h, mi] = slot.split(':').map(Number);
        const f = new Date(day); f.setHours(h, mi + dur);
        const fim = `${iso(day)}T${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`;
        const estado = d < 0 ? [11, 11, 7, 12][k % 4] : d === 0 ? [4, 2, 1, 3][k % 4] : [1, 2, 3][k % 3];
        // evita sobreposições do mesmo médico
        // o paciente 22 tem um cheque-dentista a caducar e nenhuma consulta marcada: é o caso que aparece em Comercial › Hoje
        const clash = (d > 0 && p === 22) || ocupado[m].some(([i0, f0]) => i0 < fim && f0 > ini);
        if (!clash) ocupado[m].push([ini, fim]);
        if (!clash) run('INSERT INTO marcacoes (paciente_id, medico_id, gabinete_id, servico_id, inicio, fim, estado_id) VALUES (?,?,?,?,?,?,?)',
          p, m, m, serv, ini, fim, estado);
        k++;
      }
    }
  }
  // Mensagens: nas marcações dos próximos dias, a confirmação já saiu; um paciente confirmou pela ligação e outro pediu para desmarcar
  const futuras = all("SELECT m.id, m.paciente_id, p.telemovel FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id WHERE m.inicio > ? AND m.estado_id IN (1,3) ORDER BY m.inicio, m.id LIMIT 6", iso(hoje) + 'T23:59');
  futuras.forEach((m, i) => {
    run("UPDATE marcacoes SET aviso_em=agora('-1 day') WHERE id=?", m.id);
    run("INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado, canal, marcacao_id, origem) VALUES (?,?,?,agora('-1 day'),'enviado','sms',?,'confirmacao')",
      m.paciente_id, m.telemovel, 'A sua consulta ficou marcada. Para confirmar ou avisar que não pode vir: https://clinica.example/c/…', m.id);
    if (i === 1 || i === 3) run("UPDATE marcacoes SET confirmada_em=agora('-3 hours'), estado_id=2 WHERE id=?", m.id);
    if (i === 2) run("UPDATE marcacoes SET desmarcar_em=agora('-1 hour'), desmarcar_motivo='Tenho uma reunião a essa hora, pode ser na semana seguinte?', estado_id=3 WHERE id=?", m.id);
  });
  // Tratamentos e condições de exemplo
  run("INSERT INTO dentes_condicoes (paciente_id, dente, condicao, data) VALUES (1,'36','ausente',?)", iso(hoje));
  run("INSERT INTO dentes_condicoes (paciente_id, dente, condicao, faces, data) VALUES (1,'16','carie','O',?)", iso(hoje));
  run("INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, faces, estado, data, preco) VALUES (1,1,8,'Restauração compósito 2 faces','16','OM','planeado',?,65)", iso(hoje));
  run("INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco) VALUES (1,2,15,'Implante dentário (cirurgia)','36','planeado',?,900)", iso(hoje));
  run("INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco) VALUES (1,1,4,'Destartarização e polimento',NULL,'realizado',?,50)", iso(hoje));
  run("INSERT INTO bloqueios (medico_id, inicio, fim, tipo, motivo) VALUES (3, ?, ?, 'congresso', 'Congresso de Ortodontia')", addDays(iso(hoje), 9) + 'T00:00', addDays(iso(hoje), 10) + 'T23:59');
  run("INSERT INTO lista_espera (paciente_id, medico_id, servico_id, preferencia, notas) VALUES (5, 1, 1, 'Manhãs', 'Avisar se houver desistência')");
  run("INSERT INTO proteses (paciente_id, medico_id, laboratorio_id, tipo, descricao, dentes, data_emissao, data_prevista, fase, custo) VALUES (2,2,1,'Coroa','Coroa zircónia','21',?,?,'enviado',180)",
    iso(hoje), addDays(iso(hoje), 7));
  seedDemoCheques();
  seedDemoComercial();
  // Área do paciente: ligada, marcação por pedido, dois tratamentos marcáveis e três seguros à escolha (só funciona com e-mail ou SMS configurado)
  for (const [k, v] of [['portal_ativo', '1'], ['portal_modo', 'pedido']]) run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', k, v);
  run("UPDATE servicos SET portal=1 WHERE codigo IN ('C001','H001')");
  run("UPDATE entidades SET portal=1 WHERE nome IN ('Médis','Multicare','AdvanceCare')");
  // uma encarregada (n.º 3) com dois filhos menores (n.º 21 e 22, os dois com cheque-dentista): a conta dela vê as três fichas
  run('UPDATE pacientes SET responsavel_id=(SELECT id FROM pacientes WHERE numero=3) WHERE numero IN (21,22)');
  // o resto da demonstração (mais pacientes, três meses de agenda e de atos, stocks, funil, mensagens): demo-dados.js, na mesma transação
  require('./demo-dados')({ run, all });
}

// Cheques-dentista de demonstração, um por estado que a receção encontra: por utilizar e quase a caducar, em tratamento, concluído por faturar e caducado.
// Números inventados (o formato real é o que vem no cheque). Nenhum faturado: a entidade pagadora nasce sem NIF e não se inventa um.
function seedDemoCheques() {
  const hoje = new Date().toISOString().slice(0, 10), sv = c => get('SELECT id, nome, preco FROM servicos WHERE codigo=?', c);
  const cheque = (pid, n, estado, validade, atos = []) => {
    const med = get('SELECT medico_id FROM pacientes WHERE id=?', pid).medico_id;
    const id = Number(run("INSERT INTO cheques_dentista (paciente_id, numero, ordem, data_emissao, validade, valor, medico_id, estado) VALUES (?,?,1,?,?,45,?,?)",
      pid, 'DEMO-' + n, addDays(validade, -330), validade, med, estado).lastInsertRowid);
    for (const [cod, dente, est, dias] of atos) { const s = sv(cod); run('INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco, cheque_id) VALUES (?,?,?,?,?,?,?,?,?)',
      pid, med, s.id, s.nome, dente, est, addDays(hoje, dias), s.preco, id); }
  };
  cheque(22, '0001', 'por_utilizar', addDays(hoje, 18));
  cheque(21, '0002', 'em_tratamento', addDays(hoje, 150), [['H003', '16', 'realizado', -6], ['H003', '26', 'planeado', 0]]);
  cheque(18, '0003', 'utilizado', addDays(hoje, 90), [['R001', '36', 'realizado', -3], ['H003', '46', 'realizado', -3]]);
  cheque(24, '0004', 'caducado', addDays(hoje, -40));
}

// Dados de demonstração do módulo Comercial: contactos do funil em vários estados, interações, orçamentos por seguir, pacientes em revisão,
// uma falta sem remarcação, uma vaga para a lista de espera e uma campanha com resultados. Mesmas regras: nomes inventados, 9000001xx, example.com.
function seedDemoComercial() {
  const p2 = n => String(n).padStart(2, '0');
  const feriadosFixos = new Set(all('SELECT data FROM feriados WHERE fixo=1 AND ativo=1').map(f => f.data)); // 'MM-DD'
  // o dia a n dias de hoje; se calhar a um domingo ou a um feriado, o dia de trabalho seguinte (ou o anterior, no passado)
  const dia = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); while (n && (d.getDay() === 0 || feriadosFixos.has(`${p2(d.getMonth() + 1)}-${p2(d.getDate())}`))) d.setDate(d.getDate() + (n > 0 ? 1 : -1)); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const em = (n, hora = '10:20:00') => `${dia(n)} ${hora}`;
  const est = n => get('SELECT id FROM estados WHERE nome=?', n).id;
  const rececao = get("SELECT id FROM users WHERE login='rececao'")?.id || get('SELECT MIN(id) id FROM users').id;
  let tel = 24; // os pacientes de demonstração usam 900000101 a 900000124
  const proxTel = () => '9000001' + p2(++tel);
  const mail = n => n.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase().slice(0, 12) + '@example.com';
  const paciente = (nome, o = {}) => Number(run('INSERT INTO pacientes (numero, nome, telemovel, email, medico_id, sms_ok, email_ok, origem, criado_em) VALUES (?,?,?,?,?,?,?,?,?)',
    (get('SELECT MAX(numero) m FROM pacientes').m || 0) + 1, nome, o.semContacto ? null : proxTel(), o.semContacto ? null : mail(nome), o.medico || 1, o.sms_ok ?? 1, o.email_ok ?? 1, o.origem || null, o.criado || em(-400)).lastInsertRowid);
  const marcacao = (pid, n, hora, estado, o = {}) => {
    const [h, m] = hora.split(':').map(Number), fim = `${p2(h + Math.floor((m + 30) / 60))}:${p2((m + 30) % 60)}`;
    return Number(run('INSERT INTO marcacoes (paciente_id, medico_id, gabinete_id, servico_id, inicio, fim, estado_id, primeira, criado_em) VALUES (?,?,?,?,?,?,?,?,?)',
      pid, o.medico || 1, o.medico || 1, o.servico || 1, `${dia(n)}T${hora}`, `${dia(n)}T${fim}`, est(estado), o.primeira ? 1 : 0, o.criado || em(n < 0 ? n - 7 : -2)).lastInsertRowid);
  };
  // as marcações da semana de demonstração foram feitas há mais tempo (menos as de dois pacientes, que marcaram depois da campanha)
  run('UPDATE marcacoes SET criado_em=? WHERE paciente_id NOT IN (2, 5)', em(-40));
  run('UPDATE marcacoes SET criado_em=? WHERE paciente_id IN (2, 5)', em(-12));
  // e as fichas dos pacientes não nasceram todas hoje: espalham-se pelos últimos meses
  for (let i = 1; i <= 24; i++) run('UPDATE pacientes SET criado_em=? WHERE id=?', em(-(i * 9 + 3)), i);

  // pacientes em revisão: última consulta há mais de um ano e nada marcado
  ['Anselmo Barrigana', 'Felisbela Quaresma', 'Gervásio Lampreia', 'Hortênsia Vilaverde', 'Liberato Serrano-Pais', 'Onofre Tavarede', 'Quitéria Malhadas'].forEach((n, i) => {
    const pid = paciente(n, { sms_ok: i === 2 ? 0 : 1, email_ok: i === 2 ? 0 : 1, semContacto: i === 5, medico: (i % 4) + 1 });
    marcacao(pid, -(380 + i * 37), '10:00', 'Concluída', { medico: (i % 4) + 1, servico: 4 });
  });
  // falta recente sem nova marcação
  marcacao(paciente('Sebastiana Courela', { medico: 2 }), -4, '15:30', 'Faltou', { medico: 2, servico: 4 });
  // vaga para a lista de espera (paciente 5, com a Dra. do id 1): uma desmarcação daqui a dois dias
  if (!get("SELECT 1 FROM marcacoes WHERE medico_id=1 AND inicio < ? AND fim > ?", `${dia(2)}T13:00`, `${dia(2)}T12:30`)) marcacao(10, 2, '12:30', 'Desmarcada');

  // orçamentos: dois em aberto sem resposta, um recente, um aceite e um recusado
  [[3, -12, 1250, 'aberto', 'Coroa em zircónia + implante'], [11, -9, 480, 'aberto', 'Branqueamento em consultório'], [14, -3, 320, 'aberto', 'Goteira de relaxamento'],
    [7, -20, 890, 'aceite', 'Aparelho fixo (entrada)'], [9, -25, 2100, 'recusado', 'Reabilitação com 2 implantes']].forEach(([pid, n, total, estado, desc]) => {
    const oid = Number(run('INSERT INTO orcamentos (paciente_id, medico_id, data, validade, estado, total) VALUES (?,?,?,?,?,?)', pid, 1, dia(n), dia(n + 90), estado, total).lastInsertRowid);
    run('UPDATE orcamentos SET numero=? WHERE id=?', `Rascunho ${oid}`, oid);
    run('INSERT INTO orcamento_linhas (orcamento_id, descricao, qtd, preco) VALUES (?,?,1,?)', oid, desc, total);
  });

  // contactos do funil
  const CONSENT = 'Autorizou ser contactado pela clínica por telefone, SMS e e-mail (marcações, lembretes e informações).';
  const contacto = (nome, o) => Number(run(`INSERT INTO contactos (nome, telemovel, email, origem, recomendado_por, interesse, notas, responsavel_id, proxima_data, proxima_acao, consent_data, consent_texto,
      estado, perdido_motivo, paciente_id, marcacao_id, criado_por, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  nome, o.semTel ? null : proxTel(), mail(nome), o.origem, o.recomendado || null, o.interesse, o.notas || null, rececao, o.prox != null ? dia(o.prox) : null, o.acao || null,
  o.consent ? dia(o.criado) : null, o.consent ? CONSENT : null, o.estado, o.motivo || null, o.paciente || null, o.marcacao || null, rececao, em(o.criado, o.hora || '10:20:00')).lastInsertRowid);
  const inter = (cid, n, tipo, texto, resultado, o = {}) => run('INSERT INTO interacoes (contacto_id, paciente_id, tipo, direcao, texto, resultado, user_id, data) VALUES (?,?,?,?,?,?,?,?)',
    cid, o.paciente || null, tipo, o.entrada ? 'entrada' : 'saida', texto, resultado, rececao, em(n, o.hora || '11:05:00'));
  const d = new Date(), agora = `${p2(Math.max(8, d.getHours() - 1))}:15:00`;
  contacto('Marcolina Teixeira-Pinto', { origem: 'Instagram', interesse: 'Implante (falta-lhe o 36)', estado: 'novo', criado: 0, hora: agora, notas: 'Mandou mensagem pelo Instagram a pedir preços.' });
  contacto('Abílio Roncon', { origem: 'Site', interesse: 'Alinhadores invisíveis', estado: 'novo', criado: -2, semTel: true, consent: true });
  let c = contacto('Felismina Carrapatoso', { origem: 'Recomendação de paciente', recomendado: 2, interesse: 'Branqueamento', estado: 'contactado', criado: -5, prox: -1, acao: 'Ligar com o preço do branqueamento', consent: true });
  inter(c, -5, 'chamada', 'Ligou a perguntar pelo branqueamento. Quer saber o preço antes de marcar.', 'Atendeu', { entrada: true });
  c = contacto('Diamantino Girão', { origem: 'Telefone', interesse: 'Higiene oral (há 3 anos sem ir ao dentista)', estado: 'contactado', criado: -3, prox: 0, acao: 'Confirmar se pode à quinta de manhã' });
  inter(c, -3, 'chamada', 'Pediu para ligar esta semana para marcar.', 'Atendeu', { entrada: true });
  c = contacto('Eufémia Lobato-Reis', { origem: 'Google', interesse: 'Prótese removível', estado: 'contactado', criado: -6, prox: 3, acao: 'Volta de férias, ligar para marcar avaliação', consent: true });
  inter(c, -6, 'email', 'Pedido de informação pelo formulário do site.', null, { entrada: true });
  inter(c, -5, 'chamada', 'Explicado o processo. Está fora até ao fim da semana.', 'Atendeu');
  c = contacto('Zulmira Façanha', { origem: 'Telefone', interesse: 'Aparelho para a filha (12 anos)', estado: 'contactado', criado: -16 });
  inter(c, -15, 'chamada', 'Ficou de falar com o marido.', 'Atendeu');
  // agendado (consulta daqui a dois dias), agendado que faltou e um que já compareceu: têm ficha de paciente
  let pid = paciente('Plácido Arrobas', { origem: 'Facebook', criado: em(-2), medico: 2 });
  let mid = marcacao(pid, 2, '16:00', 'Marcada', { medico: 2, primeira: true, criado: em(-2) });
  c = contacto('Plácido Arrobas', { origem: 'Facebook', interesse: 'Dor num dente de trás', estado: 'agendado', criado: -4, paciente: pid, marcacao: mid, consent: true });
  inter(c, -2, 'chamada', 'Marcada 1.ª consulta.', 'Atendeu', { paciente: pid });
  pid = paciente('Briolanja Meireles', { origem: 'Instagram', criado: em(-9), medico: 3 });
  mid = marcacao(pid, -3, '09:30', 'Faltou', { medico: 3, primeira: true, criado: em(-9) });
  c = contacto('Briolanja Meireles', { origem: 'Instagram', interesse: 'Facetas', estado: 'agendado', criado: -11, paciente: pid, marcacao: mid, consent: true });
  inter(c, -9, 'chamada', 'Marcada avaliação para facetas.', 'Atendeu', { paciente: pid });
  pid = paciente('Leopoldina Casqueiro', { origem: 'Recomendação de paciente', criado: em(-14), medico: 1 });
  mid = marcacao(pid, -6, '11:00', 'Concluída', { primeira: true, criado: em(-14) });
  c = contacto('Leopoldina Casqueiro', { origem: 'Recomendação de paciente', recomendado: 6, interesse: 'Consulta de avaliação', estado: 'compareceu', criado: -15, paciente: pid, marcacao: mid, consent: true });
  inter(c, -14, 'presencial', 'Veio ao balcão com a vizinha; marcou avaliação.', null, { paciente: pid, entrada: true });
  c = contacto('Venceslau Pimentel', { origem: 'Site', interesse: 'Implantes (arcada superior)', estado: 'perdido', motivo: 'Preço', criado: -24 });
  inter(c, -23, 'chamada', 'Achou caro; vai pensar.', 'Atendeu');
  inter(c, -17, 'chamada', null, 'Sem interesse');
  c = contacto('Rosalinda Tremoço', { origem: 'Instagram', interesse: 'Branqueamento', estado: 'perdido', motivo: 'Foi a outra clínica', criado: -20 });
  inter(c, -19, 'chamada', null, 'Não atendeu');
  inter(c, -18, 'chamada', 'Já marcou noutro sítio.', 'Atendeu');

  // campanha de há 20 dias aos pacientes 1 a 8: dois deles (2 e 5) marcaram consulta depois
  const modelo = get("SELECT id, texto FROM sms_modelos WHERE nome='Revisão anual'") || get('SELECT id, texto FROM sms_modelos ORDER BY id LIMIT 1');
  const k = Number(run('INSERT INTO campanhas (nome, segmento, modelo_id, canais, excluidos, user_id, criado_em) VALUES (?,?,?,?,?,?,?)',
    'Revisões de outono', JSON.stringify({ publico: 'pacientes', sem_consulta_meses: 12 }), modelo?.id || null, 'sms', 2, rececao, em(-20, '09:40:00')).lastInsertRowid);
  for (let i = 1; i <= 8; i++) {
    const p = get('SELECT telemovel FROM pacientes WHERE id=?', i), estado = i === 4 ? 'erro' : 'enviado';
    run('INSERT INTO campanha_destinatarios (campanha_id, paciente_id, canal, destino, estado) VALUES (?,?,?,?,?)', k, i, 'sms', p.telemovel, estado);
    run("INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado, user_id, canal, erro) VALUES (?,?,?,?,?,?,'sms',?)", i, p.telemovel,
      'Olá! Já passou um ano desde a sua última consulta. Ligue-nos para marcar a revisão.', em(-20, '09:40:00'), estado, rececao, estado === 'erro' ? 'Número inválido' : null);
  }
}

// ---------- cópia de segurança lógica ----------
// exportar: um ficheiro SQL com os dados de todas as tabelas (pela ordem em que foram criadas: respeita as chaves estrangeiras).
// Repor: pôr o ficheiro como DATA_DIR/clinica.sql numa instalação ainda sem dados; o arranque carrega-o em vez dos dados iniciais.
const F_REPOR = path.join(DATA_DIR, 'clinica.sql');
const tabelas = () => all("SELECT c.relname t FROM pg_class c WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace ORDER BY c.oid").map(r => r.t);
// tabelas, com a ordem de criação, cujos dados vão no clinica.sql
const tabelasDaCopia = () => tabelas().filter(t => !FORA_DA_COPIA.includes(t));
// colunas de uma tabela, com a forma do antigo PRAGMA table_info: { name, type, notnull, dflt_value, pk, identidade }
const colunas = t => all(`SELECT c.column_name "name", c.data_type "type", (c.is_nullable='NO')::int notnull, c.column_default dflt_value, (c.is_identity='YES')::int identidade,
    COALESCE((SELECT 1 FROM information_schema.key_column_usage k JOIN information_schema.table_constraints tc ON tc.constraint_name=k.constraint_name AND tc.table_name=k.table_name
      WHERE tc.constraint_type='PRIMARY KEY' AND k.table_schema='public' AND k.table_name=c.table_name AND k.column_name=c.column_name), 0) pk
  FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=? ORDER BY c.ordinal_position`, t);
const literal = v => v == null ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'";
function exportar(ficheiro) {
  const fd = fs.openSync(ficheiro, 'w', 0o600);
  try {
    tx(() => { // dentro de uma transação: o que se lê é coerente entre tabelas
      for (const t of tabelasDaCopia()) {
        const cc = colunas(t), cols = cc.map(c => c.name), LOTE = 500, porId = cols.includes('id');
        // tabelas com id: lê-se aos lotes, a seguir ao último id lido (as outras são pequenas: de uma vez)
        for (let ultimo = -1; ;) {
          const linhas = porId ? cru(`SELECT ${cols.join(',')} FROM ${t} WHERE id > ? ORDER BY id LIMIT ${LOTE}`, ultimo) : cru(`SELECT ${cols.join(',')} FROM ${t} ORDER BY 1${cols.length > 1 ? ', 2' : ''}`);
          // uma instrução por linha do ficheiro (as mudanças de linha dos dados vão como chr(10)): repor é correr linha a linha
          if (linhas.length) fs.writeSync(fd, `INSERT INTO ${t} (${cols.join(',')}) VALUES ${linhas.map(l => '(' + cols.map(c => literal(l[c])).join(',') + ')').join(',')};`.replace(/\r/g, "'||chr(13)||'").replace(/\n/g, "'||chr(10)||'") + '\n');
          if (!porId || linhas.length < LOTE) break;
          ultimo = linhas.at(-1).id;
        }
        for (const { name: c } of cc.filter(c => c.identidade)) fs.writeSync(fd, `SELECT setval(pg_get_serial_sequence('${t}','${c}'), COALESCE((SELECT MAX(${c}) FROM ${t}), 0) + 1, false);\n`);
      }
    });
  } finally { fs.closeSync(fd); }
}
function repor() {
  tx(() => {
    for (const linha of fs.readFileSync(F_REPOR, 'utf8').split('\n')) if (linha) db.exec(linha);
  });
  fs.renameSync(F_REPOR, F_REPOR + '.reposto');
}

// ---------- esquema, migrações e dados iniciais ----------
// Só correm quando o esquema gravado não é o deste código (base nova, versão anterior): um arranque normal não paga dezenas de CREATE/ALTER.
// A versão é o resumo do próprio código do esquema: mudar uma tabela, uma migração ou um trigger muda-a sem ninguém ter de se lembrar.
// O texto ordena-se e compara-se byte a byte (COLLATE "C") em todas as colunas, seja qual for a collation com que a base de dados foi criada
// (no Neon tanto pode ser C.UTF-8 como en_US.UTF-8, e nesta 'medico' < 'Zé' e a pontuação não conta): é a ordem do Postgres embutido.
const DDL = () => [SCHEMA, SCHEMA2, SCHEMA_CRM, SCHEMA_PORTAL, ...MIGRACOES.map(m => m.replace('ADD COLUMN', 'ADD COLUMN IF NOT EXISTS')), INDICES].join(';\n').replace(/\bTEXT\b/g, 'TEXT COLLATE "C"');
const CORES_ESPECIALIDADES = { 'Medicina Dentária Geral': '#2563eb', Ortodontia: '#db2777', Implantologia: '#059669', Endodontia: '#ea580c', Periodontologia: '#65a30d',
  Odontopediatria: '#ca8a04', Prostodontia: '#7c3aed', 'Cirurgia Oral': '#92400e', 'Higiene Oral': '#0891b2', 'Estética Dentária': '#c026d3' };
const VERSAO = crypto.createHash('sha1').update([DDL(), triggersFiscais, seed, 'minusc', JSON.stringify(MODELOS_BASE), fs.readFileSync(path.join(__dirname, 'rls.js'), 'utf8')].join('\n')).digest('hex').slice(0, 12);
let faltaAdmin = false, chaveErrada = false; // modo remoto, base vazia e sem ADMIN_PASSWORD: não há como dar a primeira palavra-passe a ninguém (o server.js responde 503 a tudo)
const versaoBD = () => { try { return get("SELECT valor FROM config WHERE chave='esquema_versao'")?.valor; } catch (e) { if (e.code === 'INDISPONIVEL') throw e; return null; } }; // sem tabela config: base vazia
// Numa transação: ou fica tudo ou nada, e duas instâncias que arranquem ao mesmo tempo sobre uma base por criar (Vercel) não se atropelam —
// a segunda espera na fila das transações e, quando entra, já encontra a versão certa.
// dados já cifrados e a chave não é (nenhuma d)as que os cifraram: não se abre nem se migra nada (o server.js responde 503 a tudo). Comparam-se os
// identificadores das chaves, que não dizem nada sobre elas.
const chaveDosDados = () => { try { return get("SELECT valor FROM config WHERE chave='dados_chave'")?.valor || ''; } catch (e) { if (e.code === 'INDISPONIVEL') throw e; return ''; } };
const conferirChave = () => { const c = chaveDosDados(); if (c && !(cif.atual && c.split(',').every(i => cif.todas.some(k => k.id === i)))) chaveErrada = faltaAdmin = true; };
conferirChave();
if (!chaveErrada && versaoBD() !== VERSAO) tx(() => {
  if (versaoBD() === VERSAO) return;
  const existe = (t, c) => !!get("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=? AND column_name=?", t, c);
  // as perguntas iniciais só entram quando a tabela é criada (se o administrador as apagar, não voltam)
  const anamneseNova = !existe('anamnese_perguntas', 'id');
  // documentos que já existiam antes da faturação certificada ficam marcados como legado (uma só vez: quando a coluna é criada)
  const fiscalNovo = !existe('documentos', 'legado');
  db.exec(DDL());
  // minusc(): minúsculas com acentos (Á → á) seja qual for a base — as colunas são "C", onde lower() só conhece ASCII
  const cc = get(`SELECT CASE WHEN to_regcollation('pg_c_utf8') IS NOT NULL THEN 'pg_c_utf8' WHEN to_regcollation('"und-x-icu"') IS NOT NULL THEN 'und-x-icu' ELSE 'default' END c`).c;
  db.exec(`CREATE OR REPLACE FUNCTION minusc(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT lower(t COLLATE "${cc}") $f$`);
  if (remoto && !process.env.ADMIN_PASSWORD && !get('SELECT 1 FROM users')) { faltaAdmin = true; return; } // fica por semear: o arranque seguinte, já com a variável, continua daqui
  if (!remoto && !get('SELECT 1 FROM users') && fs.existsSync(F_REPOR)) repor();
  if (fiscalNovo) db.exec('UPDATE documentos SET legado=1');
  if (anamneseNova && !get('SELECT 1 FROM anamnese_perguntas')) {
    ['Bifosfonatos', 'Problemas de coagulação', 'Próteses articulares', 'Epilepsia'].forEach((t, i) => run("INSERT INTO anamnese_perguntas (texto, tipo, alerta, ordem) VALUES (?, 'sn', 1, ?)", t, (i + 1) * 10));
  }
  triggersFiscais();
  for (const [n, c] of ESTADOS_BASE) if (CORES_ANTIGAS[n]) run('UPDATE estados SET cor=? WHERE nome=? AND lower(cor)=?', c, n, CORES_ANTIGAS[n]);
  seedIvas();
  const baseNova = !get('SELECT 1 FROM users'); // dados de demonstração acabados de criar: não são uma migração
  seed();
  // atribuições médico↔paciente: semeiam-se os pares que já existem em todos os registos com médico, uma só vez (marca em config,
  // gravada na mesma transação: uma falha a meio volta a tentar no arranque seguinte). Uma base semeada pela 1.ª versão (sem a marca,
  // só fichas/marcações/tratamentos) recebe aqui as outras fontes sem repor o que a receção retirou entretanto: cada remoção fica no log.
  if (!get("SELECT 1 FROM config WHERE chave='atrib_seed_v2'")) tx(() => {
    run(`INSERT INTO pacientes_medicos (paciente_id, medico_id, motivo)
      SELECT DISTINCT paciente_id, medico_id, ?::text FROM (SELECT id paciente_id, medico_id FROM pacientes UNION SELECT paciente_id, medico_id FROM marcacoes
        UNION SELECT paciente_id, medico_id FROM tratamentos UNION SELECT paciente_id, medico_id FROM lista_espera UNION SELECT paciente_id, medico_id FROM orcamentos
        UNION SELECT paciente_id, medico_id FROM proteses UNION SELECT paciente_id, medico_id FROM notas_clinicas UNION SELECT paciente_id, medico_id FROM documentos) s
      WHERE paciente_id IN (SELECT id FROM pacientes) AND medico_id IN (SELECT id FROM medicos)
        AND 'paciente=' || paciente_id || ' medico=' || medico_id NOT IN (SELECT detalhe FROM logs WHERE acao='retirar médico')
      ORDER BY 1, 2 ON CONFLICT DO NOTHING`, baseNova ? null : 'migração');
    run("INSERT INTO config VALUES ('atrib_seed_v2', '1')");
  });
  // modelos de mensagem base (também em bases de dados antigas)
  {
    const novos = ['Confirmação de marcação', 'Pós-consulta']; // os que as bases antigas não tinham: os outros, se a clínica os apagou, não voltam
    for (const [nome, assunto, texto, antigos = []] of MODELOS_BASE) {
      const ex = get('SELECT id, assunto, texto FROM sms_modelos WHERE nome=?', nome);
      if (!ex) { if (novos.includes(nome)) run('INSERT INTO sms_modelos (nome, assunto, texto) VALUES (?,?,?)', nome, assunto, texto); continue; }
      if (!ex.assunto) run('UPDATE sms_modelos SET assunto=? WHERE id=?', assunto, ex.id);
      if (antigos.includes(ex.texto)) run('UPDATE sms_modelos SET texto=? WHERE id=?', texto, ex.id);
    }
    const defaults = { lembrete_auto: '0', lembrete_horas: '24', lembrete_canais: 'sms', confirmacao_auto: '0', confirmacao_canais: 'sms', smtp_seguranca: 'starttls', smtp_porta: '587', sms_indicativo: '351', sms_metodo: 'POST',
      falta_auto: '0', falta_canais: 'sms', aniversario_auto: '0', aniversario_canais: 'sms', revisao_auto: '0', revisao_canais: 'email', revisao_meses: '12', posconsulta_auto: '0', posconsulta_canais: 'email',
      envio_de: '08:00', envio_ate: '21:00' };
    for (const [k, v] of Object.entries(defaults)) run('INSERT INTO config VALUES (?,?) ON CONFLICT DO NOTHING', k, v);
    for (const [k, nome] of Object.entries(AUTOMATISMOS)) {
      const mod = get('SELECT id FROM sms_modelos WHERE nome=?', nome);
      if (mod) run('INSERT INTO config VALUES (?, ?) ON CONFLICT DO NOTHING', k + '_modelo_id', String(mod.id));
    }
  }
  // atalhos iniciais no odontograma (só quando ainda não há nenhum definido)
  if (!get("SELECT valor FROM config WHERE chave='atalhos_iniciais'")) {
    run("UPDATE servicos SET atalho=1 WHERE codigo IN ('C001','H001','R001','R002','E001','X001','D002','P001')");
    run("INSERT INTO config VALUES ('atalhos_iniciais','1')");
  }

  // cor de cada especialidade na agenda, uma só vez (o vermelho fica de fora: é o dos alertas). As que a clínica criou começam sem cor
  if (!get("SELECT 1 FROM config WHERE chave='cores_tratamentos'")) {
    for (const [n, c] of Object.entries(CORES_ESPECIALIDADES)) run('UPDATE especialidades SET cor=? WHERE nome=? AND cor IS NULL', c, n);
    run("INSERT INTO config VALUES ('cores_tratamentos','1')");
  }

  // textos de origem que tinham travessão: só mudam os que ninguém alterou (nada em documentos emitidos nem assinados, que guardam a sua cópia)
  run("UPDATE config SET valor='OralSaúde, Clínica de Saúde Oral' WHERE chave='clinica_nome' AND valor='OralSaúde \u2014 Clínica de Saúde Oral'");
  run("UPDATE entidades SET nome='SNS: cheque-dentista' WHERE nome='SNS \u2014 cheque-dentista'");
  run("UPDATE sms_modelos SET assunto='Marcação confirmada: {clinica}' WHERE assunto='Marcação confirmada \u2014 {clinica}'");
  run("UPDATE consent_modelos SET titulo=replace(titulo, ' \u2014 ', ': ') WHERE base IS NOT NULL AND titulo LIKE 'Consentimento informado \u2014 %'");

  // contas cuja palavra-passe é o próprio login (dados antigos, cópias repostas, importações) têm de a mudar. Só aqui, e não em cada arranque:
  // é um scrypt por utilizador (dezenas de ms cada), e a aplicação já não deixa criar nem escolher uma palavra-passe assim.
  for (const u of all('SELECT id, login, pass_hash FROM users WHERE trocar_pw=0 AND ativo=1')) {
    if (checkPassword(u.login, u.pass_hash) && process.env.DEMO !== '1') run('UPDATE users SET trocar_pw=1 WHERE id=?', u.id);
  }
  const guardar = (k, v) => run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', k, v);
  guardar('rls_motivo', RLS.instalar({ all, get, db }) || ''); // '' = ativo
  if (cif.atual) guardar('dados_chave', [...new Set([cif.atual.id, ...chaveDosDados().split(',').filter(Boolean)])].join(',')); // com que chave se cifra, na mesma transação dos primeiros valores
  run("INSERT INTO config VALUES ('esquema_versao', ?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", VERSAO);
});
if (!chaveErrada) conferirChave(); // uma cópia reposta agora mesmo pode ter sido cifrada com outra chave
rlsAtivo = !faltaAdmin && get("SELECT valor FROM config WHERE chave='rls_motivo'")?.valor === '';

// DEMO=1 acrescentada depois de a base de dados já ter sido criada (o caso de um alojamento): os dados de demonstração entram na mesma,
// desde que ainda não haja médicos, pacientes nem documentos. Uma vez só: fica a marca em config.
if (process.env.DEMO === '1' && !faltaAdmin && !get("SELECT 1 FROM config WHERE chave='demo'")) tx(() => {
  if (get("SELECT 1 FROM config WHERE chave='demo'")) return;
  const vazia = !get('SELECT 1 FROM pacientes') && !get('SELECT 1 FROM medicos') && !get('SELECT 1 FROM documentos') && !get('SELECT 1 FROM laboratorios') && !get('SELECT 1 FROM produtos');
  if (vazia) try { tx(seedDemo); log(null, 'dados de demonstração', 'criados'); } catch (e) { console.error(e.message); }
  run("INSERT INTO config VALUES ('demo', ?) ON CONFLICT DO NOTHING", vazia ? '1' : '0');
});

// tratamentos sem taxa de IVA definida ficam com a taxa isenta (art. 9.º CIVA)
run("UPDATE servicos SET iva_id=(SELECT id FROM ivas WHERE codigo='ISE' AND ativo=1 ORDER BY id LIMIT 1) WHERE iva_id IS NULL AND COALESCE(iva,0)=0");

// ---------- ficheiros na base de dados (tabela `ficheiros`) ----------
// O conteúdo é BYTEA e atravessa a ponte como bytes nos dois sentidos; aqui sai sempre como Buffer.
const bytes = v => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
// criado_em com microssegundos: é por ele que as caches (logótipo) sabem que o ficheiro mudou, mesmo noutra instância
const AGORA_US = "to_char(clock_timestamp() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD HH24:MI:SS.US')";
// → { conteudo: Buffer, mime, tamanho, criado_em } ou undefined
function lerFicheiro(caminho) {
  const f = get('SELECT conteudo, mime, tamanho, criado_em FROM ficheiros WHERE caminho=?', caminho);
  return f && { ...f, conteudo: cif.decifrarBytes(bytes(f.conteudo)) };
}
// os ficheiros dos pacientes (RX, documentos, fotografias) ficam cifrados; o logótipo e a chave fiscal ficam como estavam
const eDePaciente = c => /^(anexos|fotos)\//.test(c);
const lerFicheiroCru = caminho => { const f = get('SELECT conteudo FROM ficheiros WHERE caminho=?', caminho); return f && bytes(f.conteudo); };
function gravarFicheiro(caminho, conteudo, mime = null) {
  if (!Buffer.isBuffer(conteudo)) throw new TypeError('gravarFicheiro: o conteúdo tem de ser um Buffer');
  run(`INSERT INTO ficheiros (caminho, conteudo, mime, tamanho, criado_em) VALUES (?,?,?,?,${AGORA_US})
    ON CONFLICT (caminho) DO UPDATE SET conteudo=excluded.conteudo, mime=excluded.mime, tamanho=excluded.tamanho, criado_em=excluded.criado_em`, caminho, eDePaciente(caminho) ? cif.cifrarBytes(conteudo) : conteudo, mime, CIFRA.eCifrado(conteudo) ? conteudo.length - CIFRA.CABECA : conteudo.length);
}
const apagarFicheiro = caminho => run('DELETE FROM ficheiros WHERE caminho=?', caminho).changes > 0;
// sem o conteúdo: [{ caminho, mime, tamanho, criado_em }] dos caminhos que começam por `prefixo`, por ordem
const listarFicheiros = (prefixo = '') => all('SELECT caminho, mime, tamanho, octet_length(conteudo) tamanho_cru, criado_em FROM ficheiros WHERE starts_with(caminho, ?) ORDER BY caminho', prefixo);

// Lê-se várias vezes no mesmo pedido (seis numa cobrança, cada uma uma ida à base de dados): a leitura vale até ao fim do turno síncrono
// em curso (um pedido não cede a vez a outro a meio) ou até alguém escrever na tabela (run/exec) ou desfazer uma transação.
// ---------- segredos da configuração, cifrados em repouso ----------
// A palavra-passe do SMTP e o token/chave do fornecedor de SMS (config smtp_password, sms_token) ficam na base de dados cifrados com
// AES-256-GCM ("cif1:" + iv, etiqueta e texto cifrado em base64url; o nome da chave de config vai como dado autenticado). A chave vem de
// SEGREDO_APP (variável de ambiente, 32 caracteres ou mais) ou, numa instalação local sem ela, de DATA_DIR/segredo-app.key (criado no
// arranque, só legível pelo dono). No modo remoto sem SEGREDO_APP não há onde guardar uma chave: os valores ficam em claro e o painel
// do administrador avisa. A cópia de segurança leva-os como estão na base de dados (cifrados): repor noutra máquina sem a mesma chave
// não parte nada — esses dois valores leem-se vazios e o painel pede para os voltar a escrever.
const SEGREDOS_CFG = ['smtp_password', 'sms_token'], CIF = 'cif1:';
const chaveSegredos = cif.atual && { k: cif.atual.config, origem: cif.atual.origem };
function cifrarSegredo(chave, v) {
  if (!chaveSegredos || v == null || v === '' || String(v).startsWith(CIF)) return v;
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveSegredos.k, iv);
  c.setAAD(Buffer.from(chave));
  const ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
  return CIF + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
// → o valor em claro; null se está cifrado e não se consegue ler (falta a chave ou é outra)
function decifrarSegredo(chave, v) {
  if (typeof v !== 'string' || !v.startsWith(CIF)) return v;
  if (!chaveSegredos) return null;
  for (const { config: k } of cif.todas) try {
    const b = Buffer.from(v.slice(CIF.length), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12));
    d.setAAD(Buffer.from(chave)); d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { /* outra chave */ }
  return null;
}
// grava um valor de config; os segredos vão cifrados (havendo chave)
const gravarConfig = (chave, valor) => run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', chave,
  SEGREDOS_CFG.includes(chave) ? cifrarSegredo(chave, valor == null ? '' : String(valor)) : valor == null ? '' : String(valor));
// estado para o painel do administrador: { cifrados, origem, em_claro: [chaves], ilegiveis: [chaves] } — nunca os valores
function estadoSegredos() {
  const linhas = all(`SELECT chave, valor FROM config WHERE chave IN (${SEGREDOS_CFG.map(() => '?').join(',')}) AND valor <> ''`, ...SEGREDOS_CFG);
  return { cifrados: !!chaveSegredos, origem: chaveSegredos?.origem || null, em_claro: linhas.filter(l => !l.valor.startsWith(CIF)).map(l => l.chave),
    ilegiveis: linhas.filter(l => decifrarSegredo(l.chave, l.valor) === null).map(l => l.chave) };
}
// valores gravados antes de haver cifra (ou antes de haver chave): cifram-se no arranque
if (chaveSegredos && !faltaAdmin) for (const l of all(`SELECT chave, valor FROM config WHERE chave IN (${SEGREDOS_CFG.map(() => '?').join(',')}) AND valor <> '' AND NOT starts_with(valor, ?)`, ...SEGREDOS_CFG, CIF)) gravarConfig(l.chave, l.valor);

// ---------- cifra do que está por cifrar ----------
// O que foi gravado antes de haver chave, com a chave anterior, ou por expressões SQL (dados de demonstração). Aos lotes, cada um na sua
// transação; repetir não faz mal. Cada linha identifica-se pela versão que se leu (ctid): se alguém a mudar entretanto, fica para a vez seguinte.
const ESTADO_CIFRA = cif.atual && cif.atual.id + '-' + crypto.createHash('sha1').update(JSON.stringify(CIFRA.COLUNAS)).digest('hex').slice(0, 6);
if (cif.atual && !faltaAdmin) { // antes de se gravar o primeiro valor cifrado, fica escrito com que chave (é o que impede abrir com outra)
  const antes = chaveDosDados(), ids = [...new Set([cif.atual.id, ...antes.split(',').filter(Boolean)])].join(',');
  if (ids !== antes) gravarConfig('dados_chave', ids); // já havia dados em claro, ou a chave mudou
}
const PREF_ATUAL = cif.atual && `${CIFRA.PREF}${cif.atual.id}:`;
const falta = c => `(${c} <> '' AND NOT starts_with(${c}, '${PREF_ATUAL}'))`;
const FICH_FALTA = cif.atual && `(caminho LIKE 'anexos/%' OR caminho LIKE 'fotos/%') AND substring(conteudo FROM 1 FOR ${CIFRA.MAGIA.length + 3}) <> '\\x${CIFRA.MAGIA.toString('hex')}${cif.atual.id}'::bytea`;
function porCifrar() {
  if (!cif.atual || faltaAdmin) return null;
  return Number(get(`SELECT ${Object.entries(CIFRA.COLUNAS).map(([t, cs]) => `(SELECT COUNT(*) FROM ${t} WHERE ${cs.map(falta).join(' OR ')})`).join('+')}+(SELECT COUNT(*) FROM ficheiros WHERE ${FICH_FALTA}) n`).n);
}
// → quantas linhas e ficheiros cifrou; ms: tempo que pode gastar; se: só quando ainda não se acabou uma vez com esta chave
function cifrarPendentes({ ms = Infinity, se = false } = {}) {
  if (!cif.atual || faltaAdmin || (se && getConfig().dados_cifrados === ESTADO_CIFRA)) return 0;
  const fim = Date.now() + ms; let feitas = 0;
  for (const [t, cs] of Object.entries(CIFRA.COLUNAS)) for (let n = 1; n;) {
    if (Date.now() > fim) return feitas;
    n = tx(() => {
      const l = cru(`SELECT ctid::text ct, ${cs.join(',')} FROM ${t} WHERE ${cs.map(falta).join(' OR ')} LIMIT 200`);
      if (!l.length) return 0;
      // os consentimentos assinados não se alteram (trigger): aqui muda só a forma como estão guardados, e o resumo SHA-256 de cada um continua a conferir
      const trig = t === 'consent_docs' && cru("SELECT 1 FROM pg_trigger WHERE tgname='consent_docs_imutavel' AND NOT tgisinternal").length;
      if (trig) db.exec('ALTER TABLE consent_docs DISABLE TRIGGER consent_docs_imutavel');
      const feito = P.q(pg(`UPDATE ${t} x SET ${cs.map((c, i) => `${c}=v.c${i}`).join(',')} FROM (VALUES ${l.map(() => `(?::text${',?::text'.repeat(cs.length)})`).join(',')}) v(ct,${cs.map((c, i) => 'c' + i).join(',')}) WHERE x.ctid=v.ct::tid`),
        l.flatMap(r => [r.ct, ...cs.map(c => (r[c] == null ? null : cif.cifrar(cif.decifrar(r[c]))))])).n;
      if (trig) db.exec('ALTER TABLE consent_docs ENABLE TRIGGER consent_docs_imutavel');
      return feito;
    });
    feitas += n;
  }
  for (;;) {
    if (Date.now() > fim) return feitas;
    const f = cru(`SELECT caminho, conteudo FROM ficheiros WHERE ${FICH_FALTA} LIMIT 1`)[0];
    if (!f) break;
    run('UPDATE ficheiros SET conteudo=? WHERE caminho=?', cif.cifrarBytes(cif.decifrarBytes(bytes(f.conteudo))), f.caminho); feitas++;
  }
  gravarConfig('dados_cifrados', ESTADO_CIFRA); gravarConfig('dados_chave', cif.atual.id); // tudo com a chave atual: a anterior já não faz falta
  return feitas;
}
const estadoCifra = () => ({ ativa: !!cif.atual, origem: cif.atual?.origem || null, por_cifrar: porCifrar(), anterior: cif.todas.length > 1 });

function getConfig() {
  if (!cfgMemo) {
    const o = {};
    for (const r of all('SELECT chave, valor FROM config')) o[r.chave] = SEGREDOS_CFG.includes(r.chave) ? decifrarSegredo(r.chave, r.valor) ?? '' : r.valor;
    cfgMemo = o; queueMicrotask(() => { cfgMemo = null; });
  }
  return { ...cfgMemo };
}

function log(userId, acao, detalhe) {
  try { run('INSERT INTO logs (user_id, acao, detalhe) VALUES (?,?,?)', userId || null, acao, detalhe || ''); } catch { /* ignore */ }
}

module.exports = { ISENCOES, AUTOMATISMOS, db, DB_FILE, DATA_DIR, remoto, faltaAdmin, all, get, run, tx, aposCommit, triggersFiscais, exportar, tabelas, colunas,
  lerFicheiro, lerFicheiroCru, gravarFicheiro, apagarFicheiro, listarFicheiros, hashPassword, checkPassword, getConfig, gravarConfig, estadoSegredos, SEGREDOS_CFG, cifrarPendentes, estadoCifra, FICHEIRO_CHAVE: cif.atual?.origem === 'ficheiro' ? cif.ficheiro : null, chaveErrada, cru, pedido, semRestricao, restringir, estadoRls: () => ({ ativo: rlsAtivo, motivo: getConfig().rls_motivo || null }), log, addDays, validarNif, validarDataNasc };

// Faturação de demonstração (DEMO=1, base acabada de semear por esta versão): só aqui, com o módulo completo, porque emite pelo núcleo fiscal,
// que precisa de db.js inteiro. Aos lotes, cada um na sua transação; um erro fica registado e não impede o arranque (demo-faturacao.js).
// Instalação local: todos os lotes de seguida, no arranque. Alojamento (30 s por pedido): um lote com o tempo que sobrar deste arranque;
// os outros vêm nos pedidos seguintes (server.js) e no cron.
module.exports.instrucoesArranque = db.instrucoes; // idas à base até aqui (esquema, dados iniciais e, com DEMO=1, o passo 1 da demonstração): test/demo.test.js
if (process.env.DEMO === '1' && !faltaAdmin) {
  const sobra = 16000 - process.uptime() * 1000;
  if (!remoto) require('./demo-faturacao').correr({ tudo: true }); else if (sobra > 3000) require('./demo-faturacao').correr({ ms: sobra });
}
