'use strict';
// Base de dados SQLite (módulo node:sqlite embutido no Node.js >= 22.13)
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

process.removeAllListeners('warning'); // silencia o aviso "experimental" do sqlite
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'clinica.db');

const db = new DatabaseSync(DB_FILE);
// a base de dados (e a chave fiscal, lá dentro) só para o dono; em Windows as permissões são as da pasta
try { fs.chmodSync(DATA_DIR, 0o700); fs.chmodSync(DB_FILE, 0o600); } catch { /* Windows */ }
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT);

CREATE TABLE IF NOT EXISTS especialidades (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS medicos (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, abreviatura TEXT, especialidade_id INTEGER REFERENCES especialidades(id),
  cedula TEXT, nif TEXT, email TEXT, telefone TEXT, cor TEXT DEFAULT '#2563eb', comissao_pct REAL DEFAULT 0,
  ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS gabinetes (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, login TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL,
  perfil TEXT NOT NULL DEFAULT 'rececao', medico_id INTEGER REFERENCES medicos(id), ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, criado_em TEXT);

CREATE TABLE IF NOT EXISTS estados (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, cor TEXT, categoria TEXT, ordem INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS razoes_visita (id INTEGER PRIMARY KEY, abreviatura TEXT, descricao TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS feriados (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, data TEXT NOT NULL, fixo INTEGER DEFAULT 1, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS entidades (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, nif TEXT, desconto_pct REAL DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS servicos (
  id INTEGER PRIMARY KEY, codigo TEXT, nome TEXT NOT NULL, especialidade_id INTEGER REFERENCES especialidades(id),
  preco REAL DEFAULT 0, iva REAL DEFAULT 0, duracao_min INTEGER DEFAULT 30, por_dente INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS pacientes (
  id INTEGER PRIMARY KEY, numero INTEGER, nome TEXT NOT NULL, data_nasc TEXT, genero TEXT, nif TEXT, sns TEXT, cc TEXT,
  telefone TEXT, telemovel TEXT, email TEXT, morada TEXT, cod_postal TEXT, localidade TEXT, profissao TEXT,
  razao_visita_id INTEGER REFERENCES razoes_visita(id), medico_id INTEGER REFERENCES medicos(id),
  entidade_id INTEGER REFERENCES entidades(id), num_beneficiario TEXT, notas TEXT,
  rgpd_consent INTEGER DEFAULT 0, rgpd_data TEXT, sms_ok INTEGER DEFAULT 1, email_ok INTEGER DEFAULT 1,
  ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT (datetime('now','localtime')));

CREATE TABLE IF NOT EXISTS anamnese (
  paciente_id INTEGER PRIMARY KEY REFERENCES pacientes(id) ON DELETE CASCADE,
  alergias TEXT, doencas TEXT, medicacao TEXT, fumador TEXT, gravidez INTEGER DEFAULT 0, hipertensao INTEGER DEFAULT 0,
  diabetes INTEGER DEFAULT 0, cardiaco INTEGER DEFAULT 0, anticoagulantes INTEGER DEFAULT 0, hepatite INTEGER DEFAULT 0,
  observacoes TEXT, atualizado_em TEXT);

CREATE TABLE IF NOT EXISTS marcacoes (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), gabinete_id INTEGER REFERENCES gabinetes(id),
  servico_id INTEGER REFERENCES servicos(id), inicio TEXT NOT NULL, fim TEXT NOT NULL,
  estado_id INTEGER REFERENCES estados(id), notas TEXT, primeira INTEGER DEFAULT 0,
  criado_por INTEGER, criado_em TEXT DEFAULT (datetime('now','localtime')));
CREATE INDEX IF NOT EXISTS idx_marc_inicio ON marcacoes(inicio);

CREATE TABLE IF NOT EXISTS orcamentos (
  id INTEGER PRIMARY KEY, numero TEXT, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), data TEXT, validade TEXT, estado TEXT DEFAULT 'aberto', notas TEXT, total REAL DEFAULT 0);

CREATE TABLE IF NOT EXISTS orcamento_linhas (
  id INTEGER PRIMARY KEY, orcamento_id INTEGER REFERENCES orcamentos(id) ON DELETE CASCADE,
  servico_id INTEGER, tratamento_id INTEGER, descricao TEXT, dente TEXT, qtd REAL DEFAULT 1, preco REAL DEFAULT 0, desconto_pct REAL DEFAULT 0, iva REAL DEFAULT 0);

CREATE TABLE IF NOT EXISTS tratamentos (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER REFERENCES medicos(id), servico_id INTEGER REFERENCES servicos(id), descricao TEXT,
  dente TEXT, faces TEXT, estado TEXT DEFAULT 'planeado', data TEXT, preco REAL DEFAULT 0, desconto_pct REAL DEFAULT 0,
  iva REAL DEFAULT 0, notas TEXT, orcamento_id INTEGER, documento_id INTEGER, marcacao_id INTEGER,
  criado_em TEXT DEFAULT (datetime('now','localtime')));

CREATE TABLE IF NOT EXISTS dentes_condicoes (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  dente TEXT NOT NULL, condicao TEXT NOT NULL, faces TEXT, notas TEXT, data TEXT);

CREATE TABLE IF NOT EXISTS notas_clinicas (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE,
  medico_id INTEGER, user_id INTEGER, data TEXT, texto TEXT);

CREATE TABLE IF NOT EXISTS series (
  id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, ano INTEGER NOT NULL, prefixo TEXT, ultimo INTEGER DEFAULT 0, UNIQUE(tipo, ano));

CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, numero TEXT, paciente_id INTEGER REFERENCES pacientes(id),
  entidade_id INTEGER, medico_id INTEGER, data TEXT, total_base REAL DEFAULT 0, total_iva REAL DEFAULT 0, total REAL DEFAULT 0,
  estado TEXT DEFAULT 'emitido', ref_documento_id INTEGER, notas TEXT, user_id INTEGER,
  criado_em TEXT DEFAULT (datetime('now','localtime')));

CREATE TABLE IF NOT EXISTS documento_linhas (
  id INTEGER PRIMARY KEY, documento_id INTEGER REFERENCES documentos(id) ON DELETE CASCADE,
  servico_id INTEGER, tratamento_id INTEGER, descricao TEXT, dente TEXT, qtd REAL DEFAULT 1, preco REAL DEFAULT 0,
  desconto_pct REAL DEFAULT 0, iva REAL DEFAULT 0, total REAL DEFAULT 0);

CREATE TABLE IF NOT EXISTS pagamentos (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id), documento_id INTEGER, recibo_id INTEGER,
  data TEXT, valor REAL NOT NULL, metodo TEXT, notas TEXT, estado TEXT DEFAULT 'ativo');

CREATE TABLE IF NOT EXISTS laboratorios (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, contacto TEXT, telefone TEXT, email TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS proteses (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER,
  laboratorio_id INTEGER REFERENCES laboratorios(id), tipo TEXT, descricao TEXT, dentes TEXT, cor TEXT, referencia TEXT,
  data_emissao TEXT, data_prevista TEXT, data_envio TEXT, data_rececao TEXT, data_entrega TEXT,
  fase TEXT DEFAULT 'pedido', custo REAL DEFAULT 0, notas TEXT);

CREATE TABLE IF NOT EXISTS armazens (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS produtos (
  id INTEGER PRIMARY KEY, codigo TEXT, nome TEXT NOT NULL, familia TEXT, unidade TEXT DEFAULT 'un',
  stock_min REAL DEFAULT 0, stock_ideal REAL DEFAULT 0, preco_custo REAL DEFAULT 0, fornecedor TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS movimentos_stock (
  id INTEGER PRIMARY KEY, produto_id INTEGER REFERENCES produtos(id) ON DELETE CASCADE,
  armazem_id INTEGER REFERENCES armazens(id), tipo TEXT NOT NULL, qtd REAL NOT NULL, lote TEXT, validade TEXT,
  data TEXT, motivo TEXT, user_id INTEGER);

CREATE TABLE IF NOT EXISTS sms_modelos (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, texto TEXT, ativo INTEGER DEFAULT 1);

CREATE TABLE IF NOT EXISTS sms_historico (
  id INTEGER PRIMARY KEY, paciente_id INTEGER, telefone TEXT, texto TEXT, data TEXT, estado TEXT, user_id INTEGER);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY, user_id INTEGER, acao TEXT, detalhe TEXT, data TEXT DEFAULT (datetime('now','localtime')));
`;

db.exec(SCHEMA);

// as perguntas iniciais só entram quando a tabela é criada (se o administrador as apagar, não voltam)
const anamneseNova = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='anamnese_perguntas'").get();
// migrações simples para bases de dados criadas por versões anteriores
db.exec(`
CREATE TABLE IF NOT EXISTS pacientes_medicos (
  paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER NOT NULL REFERENCES medicos(id),
  motivo TEXT, atribuido_por INTEGER, atribuido_em TEXT DEFAULT (datetime('now','localtime')), PRIMARY KEY (paciente_id, medico_id));
CREATE INDEX IF NOT EXISTS idx_pm_med ON pacientes_medicos(medico_id);
CREATE TABLE IF NOT EXISTS ivas (
  id INTEGER PRIMARY KEY, taxa REAL NOT NULL, descricao TEXT, regiao TEXT DEFAULT 'PT', codigo TEXT DEFAULT 'NOR',
  isencao_cod TEXT, isencao_motivo TEXT, ativo INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS bloqueios (
  id INTEGER PRIMARY KEY, medico_id INTEGER REFERENCES medicos(id), inicio TEXT NOT NULL, fim TEXT NOT NULL,
  tipo TEXT DEFAULT 'ausencia', motivo TEXT, criado_por INTEGER);
CREATE TABLE IF NOT EXISTS lista_espera (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, medico_id INTEGER,
  servico_id INTEGER, preferencia TEXT, notas TEXT, estado TEXT DEFAULT 'aguarda', criado_em TEXT DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS anamnese_perguntas (
  id INTEGER PRIMARY KEY, texto TEXT NOT NULL, tipo TEXT NOT NULL DEFAULT 'sn', opcoes TEXT,
  alerta INTEGER DEFAULT 0, ordem INTEGER DEFAULT 0, ativo INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS anamnese_respostas (
  paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, pergunta_id INTEGER REFERENCES anamnese_perguntas(id),
  valor TEXT, PRIMARY KEY (paciente_id, pergunta_id));
CREATE TABLE IF NOT EXISTS anexos (
  id INTEGER PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id), nome_original TEXT, ficheiro TEXT NOT NULL, mime TEXT,
  tamanho INTEGER, categoria TEXT, descricao TEXT, dente TEXT, data TEXT, criado_por INTEGER, criado_em TEXT DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS perio_exames (
  id INTEGER PRIMARY KEY, paciente_id INTEGER REFERENCES pacientes(id) ON DELETE CASCADE, data TEXT NOT NULL,
  medico_id INTEGER, dados TEXT NOT NULL, notas TEXT, criado_em TEXT DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS series_fiscais (
  id INTEGER PRIMARY KEY, tipo_doc TEXT NOT NULL, identificador TEXT NOT NULL COLLATE NOCASE, ambiente TEXT NOT NULL DEFAULT 'preparacao',
  tipo_serie TEXT NOT NULL DEFAULT 'N', classe TEXT NOT NULL, codigo_validacao TEXT, num_inicial INTEGER DEFAULT 1, data_prevista TEXT,
  estado TEXT NOT NULL DEFAULT 'A', ultimo INTEGER DEFAULT 0, ultimo_hash TEXT, ultimo_system_entry TEXT,
  criado_em TEXT DEFAULT (datetime('now','localtime')), criado_por INTEGER, UNIQUE(tipo_doc, identificador));
CREATE TABLE IF NOT EXISTS fiscal_eventos (
  id INTEGER PRIMARY KEY, quando TEXT DEFAULT (datetime('now','localtime')), user_id INTEGER, tipo TEXT NOT NULL, detalhe TEXT);
-- cobrança: quanto de cada fatura-recibo de adiantamento foi abatido, e em que ato (documento_id NULL: o adiantamento cobriu o ato inteiro)
CREATE TABLE IF NOT EXISTS adiantamento_abates (
  id INTEGER PRIMARY KEY, adiantamento_id INTEGER NOT NULL, documento_id INTEGER, tratamento_id INTEGER NOT NULL, valor REAL NOT NULL);
-- terceiros pagadores: a parte de cada ato que cabe à entidade. fatura_id NULL: "a faturar à entidade" (nasce com a fatura do paciente, documento_id);
-- fatura_id preenchido: o ato saiu nessa fatura à entidade. Só leva inserções (cobranca.js).
CREATE TABLE IF NOT EXISTS entidade_atos (
  id INTEGER PRIMARY KEY, entidade_id INTEGER NOT NULL, tratamento_id INTEGER NOT NULL, documento_id INTEGER, fatura_id INTEGER, valor REAL NOT NULL,
  criado_em TEXT DEFAULT (datetime('now','localtime')));
`);
// documentos que já existiam antes da faturação certificada ficam marcados como legado (uma só vez: quando a coluna é criada)
const colunasDoc = () => db.prepare('PRAGMA table_info(documentos)').all().map(c => c.name);
const fiscalNovo = !colunasDoc().includes('legado');
if (anamneseNova) {
  const ins = db.prepare("INSERT INTO anamnese_perguntas (texto, tipo, alerta, ordem) VALUES (?, 'sn', 1, ?)");
  ['Bifosfonatos', 'Problemas de coagulação', 'Próteses articulares', 'Epilepsia'].forEach((t, i) => ins.run(t, (i + 1) * 10));
}

// migrações simples (colunas novas) para bases de dados criadas por versões anteriores
const MIGRACOES = [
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
  'ALTER TABLE notas_clinicas ADD COLUMN marcacao_id INTEGER',
  'ALTER TABLE servicos ADD COLUMN simbolo TEXT',
  'ALTER TABLE servicos ADD COLUMN atalho INTEGER DEFAULT 0',
  'ALTER TABLE sms_modelos ADD COLUMN assunto TEXT',
  'ALTER TABLE sms_historico ADD COLUMN canal TEXT DEFAULT \'sms\'',
  'ALTER TABLE sms_historico ADD COLUMN erro TEXT',
  'ALTER TABLE sms_historico ADD COLUMN marcacao_id INTEGER',
  'ALTER TABLE marcacoes ADD COLUMN lembrete_em TEXT',
  'ALTER TABLE users ADD COLUMN trocar_pw INTEGER DEFAULT 0',
  // faturação certificada (docs/spec-faturacao-certificada.md §2)
  ...["serie_id INTEGER", "seq INTEGER", "hash TEXT", "hash_control TEXT", "system_entry_date TEXT", "atcud TEXT", "qr TEXT", "ambiente TEXT", "legado INTEGER DEFAULT 0", "cliente_nome TEXT", "cliente_nif TEXT", "cliente_morada TEXT", "cliente_cp TEXT", "cliente_localidade TEXT", "cliente_pais TEXT", "data_prestacao TEXT", "origem TEXT", "estado_em TEXT", "estado_por INTEGER", "estado_motivo TEXT", "impressoes INTEGER DEFAULT 0", "formacao INTEGER DEFAULT 0"].map(c => 'ALTER TABLE documentos ADD COLUMN ' + c),
  ...["produto_codigo TEXT", "unidade TEXT DEFAULT 'UN'", "iva_codigo TEXT", "desconto_valor REAL DEFAULT 0", "oferta_motivo TEXT", "ref_documento TEXT", "ref_motivo TEXT"].map(c => 'ALTER TABLE documento_linhas ADD COLUMN ' + c),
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
  ...["comparticipacao_pct REAL DEFAULT 0", "morada TEXT", "cod_postal TEXT", "localidade TEXT"].map(c => 'ALTER TABLE entidades ADD COLUMN ' + c),
];
const ESTADOS_BASE = [
  ['Marcada', '#6b7280', 'OUTRAS'], ['Confirmada', '#475569', 'OUTRAS'], ['A Confirmar', '#94a3b8', 'OUTRAS'],
  ['Presente', '#0e7490', 'OUTRAS'], ['Em consulta', '#2563eb', 'OUTRAS'], ['Urgente', '#b91c1c', 'OUTRAS'],
  ['Faltou', '#dc2626', 'FALTAS'], ['Desmarcada', '#9ca3af', 'INATIVAS'], ['Cancelada', '#9ca3af', 'INATIVAS'],
  ['Atrasada', '#ea580c', 'OUTRAS'], ['Concluída', '#1d4ed8', 'REALIZADAS'], ['Faturada', '#1e3a8a', 'REALIZADAS'],
];
// cores antigas (arco-íris) → novas, só onde o administrador não as mudou
const CORES_ANTIGAS = { Marcada: '#38bdf8', Confirmada: '#7c3aed', 'A Confirmar': '#c084fc', Presente: '#16a34a', 'Em consulta': '#0d9488',
  Urgente: '#22d3ee', Desmarcada: '#92400e', Cancelada: '#f97316', Atrasada: '#eab308', Faturada: '#111827' };
for (const sql of MIGRACOES) {
  try { db.exec(sql); } catch { /* coluna já existe */ }
}
if (fiscalNovo) db.exec('UPDATE documentos SET legado=1');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_doc_serie_seq ON documentos(serie_id, seq) WHERE serie_id IS NOT NULL');

// Imutabilidade (Portaria 363/2010, art. 3.º): um documento emitido não se altera nem se apaga, nem por SQL direto.
// Passa só a anulação (emitido → anulado, com os campos de estado) e o contador de impressões. 'emissao' é o estado
// transitório dentro da transação de fiscal.emitir (cabeçalho, linhas, fecho). Os legados não têm triggers.
// Recriados em cada arranque: a lista de colunas protegidas é "todas menos as permitidas".
function triggersFiscais() {
  const livres = ['estado', 'estado_em', 'estado_por', 'estado_motivo', 'impressoes'];
  const iguais = colunasDoc().filter(c => !livres.includes(c)).map(c => `NEW.${c} IS OLD.${c}`).join(' AND ');
  const aberto = id => `(SELECT legado IS NOT 1 AND estado<>'emissao' FROM documentos WHERE id=${id})`;
  const aborta = "BEGIN SELECT RAISE(ABORT, 'Documento emitido: não pode ser alterado nem apagado'); END";
  db.exec(`
    DROP TRIGGER IF EXISTS fiscal_doc_upd; DROP TRIGGER IF EXISTS fiscal_doc_del;
    DROP TRIGGER IF EXISTS fiscal_lin_ins; DROP TRIGGER IF EXISTS fiscal_lin_upd; DROP TRIGGER IF EXISTS fiscal_lin_del;
    CREATE TRIGGER fiscal_doc_upd BEFORE UPDATE ON documentos WHEN OLD.legado IS NOT 1 AND OLD.estado<>'emissao' AND NOT (${iguais}
      AND COALESCE(NEW.impressoes,0) >= COALESCE(OLD.impressoes,0)
      AND ((NEW.estado IS OLD.estado AND NEW.estado_em IS OLD.estado_em AND NEW.estado_por IS OLD.estado_por AND NEW.estado_motivo IS OLD.estado_motivo)
        OR (OLD.estado='emitido' AND NEW.estado='anulado'))) ${aborta};
    CREATE TRIGGER fiscal_doc_del BEFORE DELETE ON documentos WHEN OLD.legado IS NOT 1 ${aborta};
    CREATE TRIGGER fiscal_lin_ins BEFORE INSERT ON documento_linhas WHEN ${aberto('NEW.documento_id')} ${aborta};
    CREATE TRIGGER fiscal_lin_upd BEFORE UPDATE ON documento_linhas WHEN ${aberto('OLD.documento_id')} OR ${aberto('NEW.documento_id')} ${aborta};
    CREATE TRIGGER fiscal_lin_del BEFORE DELETE ON documento_linhas WHEN (SELECT legado IS NOT 1 FROM documentos WHERE id=OLD.documento_id) ${aborta};`);
  // Tabelas de apoio: pagamentos de documentos certificados (só passam de ativo a anulado), contador e código das séries, registo fiscal.
  // adiantamento_abates só leva inserções: desfazer um abate é inserir o simétrico (valor negativo), ver cobranca.js.
  const pagFiscal = id => `(SELECT legado IS NOT 1 FROM documentos WHERE id=${id})`;
  const msg = t => `BEGIN SELECT RAISE(ABORT, '${t}'); END`;
  const colsPag = db.prepare('PRAGMA table_info(pagamentos)').all().map(c => c.name).filter(c => c !== 'estado').map(c => `NEW.${c} IS OLD.${c}`).join(' AND ');
  db.exec(`
    DROP TRIGGER IF EXISTS fiscal_pag_upd; DROP TRIGGER IF EXISTS fiscal_pag_del; DROP TRIGGER IF EXISTS fiscal_serie_upd;
    DROP TRIGGER IF EXISTS fiscal_ev_upd; DROP TRIGGER IF EXISTS fiscal_ev_del;
    DROP TRIGGER IF EXISTS fiscal_abate_upd; DROP TRIGGER IF EXISTS fiscal_abate_del;
    DROP TRIGGER IF EXISTS fiscal_entato_upd; DROP TRIGGER IF EXISTS fiscal_entato_del;
    CREATE TRIGGER fiscal_pag_upd BEFORE UPDATE ON pagamentos WHEN ${pagFiscal('OLD.recibo_id')}
      AND NOT (${colsPag} AND (NEW.estado IS OLD.estado OR (OLD.estado='ativo' AND NEW.estado='anulado'))) ${msg('Pagamento registado: só pode ser anulado com o documento')};
    CREATE TRIGGER fiscal_pag_del BEFORE DELETE ON pagamentos WHEN ${pagFiscal('OLD.recibo_id')} ${msg('Pagamento registado: não pode ser apagado')};
    CREATE TRIGGER fiscal_serie_upd BEFORE UPDATE ON series_fiscais WHEN NEW.ultimo < OLD.ultimo
      OR (NEW.codigo_validacao IS NOT OLD.codigo_validacao AND EXISTS (SELECT 1 FROM documentos WHERE serie_id=OLD.id))
      ${msg('Série fiscal: o último número não recua e o código de validação não muda depois do primeiro documento')};
    CREATE TRIGGER fiscal_ev_upd BEFORE UPDATE ON fiscal_eventos ${msg('O registo fiscal não se altera')};
    CREATE TRIGGER fiscal_ev_del BEFORE DELETE ON fiscal_eventos ${msg('O registo fiscal não se apaga')};
    CREATE TRIGGER fiscal_abate_upd BEFORE UPDATE ON adiantamento_abates ${msg('Abate de adiantamento: não se altera (insere-se o simétrico)')};
    CREATE TRIGGER fiscal_abate_del BEFORE DELETE ON adiantamento_abates ${msg('Abate de adiantamento: não se apaga (insere-se o simétrico)')};
    CREATE TRIGGER fiscal_entato_upd BEFORE UPDATE ON entidade_atos ${msg('Comparticipação da entidade: o registo não se altera')};
    CREATE TRIGGER fiscal_entato_del BEFORE DELETE ON entidade_atos ${msg('Comparticipação da entidade: o registo não se apaga')};`);
}
triggersFiscais();
for (const [n, c] of ESTADOS_BASE) if (CORES_ANTIGAS[n]) db.prepare('UPDATE estados SET cor=? WHERE nome=? AND lower(cor)=?').run(c, n, CORES_ANTIGAS[n]);
// índices: sem eles cada pesquisa por paciente percorre a tabela toda
db.exec(`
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
CREATE INDEX IF NOT EXISTS idx_marc_pac ON marcacoes(paciente_id);
CREATE INDEX IF NOT EXISTS idx_notas_pac ON notas_clinicas(paciente_id);
CREATE INDEX IF NOT EXISTS idx_cond_pac ON dentes_condicoes(paciente_id);
CREATE INDEX IF NOT EXISTS idx_docl_doc ON documento_linhas(documento_id);
CREATE INDEX IF NOT EXISTS idx_pac_num ON pacientes(numero);
CREATE INDEX IF NOT EXISTS idx_pac_nif ON pacientes(nif);
CREATE INDEX IF NOT EXISTS idx_anx_pac ON anexos(paciente_id);
CREATE INDEX IF NOT EXISTS idx_perio_pac ON perio_exames(paciente_id);
`);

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
if (db.prepare('SELECT COUNT(*) c FROM ivas').get().c === 0) {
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

function all(sql, ...p) { return db.prepare(sql).all(...p); }
function get(sql, ...p) { return db.prepare(sql).get(...p); }
function run(sql, ...p) { return db.prepare(sql).run(...p); }

// aposCommit: funções a correr só depois de a transação ficar gravada (ex.: o estado fiscal fora da BD); um ROLLBACK esquece-as
const aposCommit = [];
function tx(fn) {
  db.exec('BEGIN');
  let r;
  try { r = fn(); db.exec('COMMIT'); }
  catch (e) { aposCommit.length = 0; db.exec('ROLLBACK'); throw e; }
  for (const f of aposCommit.splice(0)) f();
  return r;
}

function seed() {
  if (get('SELECT COUNT(*) c FROM users').c > 0) return;
  tx(() => {
    const cfg = {
      clinica_nome: 'OralSaúde — Clínica de Saúde Oral',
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

    const medicos = [
      ['Dra. Ana Ribeiro', 'AR', 1, '#2563eb'], ['Dr. Bruno Costa', 'BC', 3, '#16a34a'],
      ['Dra. Carla Mendes', 'CM', 2, '#db2777'], ['Dr. Duarte Silva', 'DS', 4, '#ea580c'],
      ['Hig. Eva Lopes', 'EL', 9, '#0891b2'],
    ];
    const demo = process.env.DEMO === '1';
    if (demo) medicos.forEach(([n, a, e, c], i) => run(
      'INSERT INTO medicos (nome, abreviatura, especialidade_id, cor, cedula, comissao_pct) VALUES (?,?,?,?,?,?)',
      n, a, e, c, i < 4 ? String(10000 + i * 137) : '', i < 4 ? 40 : 30));

    ['Gabinete 1', 'Gabinete 2', 'Gabinete 3', 'Sala de Higiene'].forEach(n => run('INSERT INTO gabinetes (nome) VALUES (?)', n));

    // primeiro acesso: palavra-passe aleatória (ou ADMIN_PASSWORD), mostrada uma vez; tem de ser mudada no 1.º login
    const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
    run('INSERT INTO users (nome, login, pass_hash, perfil, trocar_pw) VALUES (?,?,?,?,?)', 'Administrador', 'admin', hashPassword(pw), 'admin', process.env.ADMIN_PASSWORD ? 0 : 1);
    if (!process.env.ADMIN_PASSWORD) {
      const txt = `Primeiro acesso à aplicação\n\nUtilizador: admin\nPalavra-passe: ${pw}\n\nVai ser pedida uma nova palavra-passe no primeiro login. Depois disso, apague este ficheiro.\n`;
      fs.writeFileSync(path.join(DATA_DIR, 'PRIMEIRO-ACESSO.txt'), txt);
      console.log(`\n  PRIMEIRO ACESSO — utilizador: admin   palavra-passe: ${pw}\n  (também guardada em ${path.join(DATA_DIR, 'PRIMEIRO-ACESSO.txt')})\n`);
    }
    if (demo) {
      run('INSERT INTO users (nome, login, pass_hash, perfil) VALUES (?,?,?,?)', 'Receção', 'rececao', hashPassword('rececao'), 'rececao');
      run('INSERT INTO users (nome, login, pass_hash, perfil, medico_id) VALUES (?,?,?,?,?)', 'Dra. Ana Ribeiro', 'ana', hashPassword('ana'), 'medico', 1);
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
    if (demo) {
    run("INSERT INTO laboratorios (nome, telefone, email) VALUES ('Laboratório Dental Norte', '220 111 222', 'lab@exemplo.pt')");
    run("INSERT INTO laboratorios (nome, telefone, email) VALUES ('ProtLab Gaia', '220 333 444', 'geral@protlab.exemplo')");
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
    const hoje = new Date().toISOString().slice(0, 10);
    const qtds = [10, 6, 3, 2, 2, 4, 1, 3, 2];
    qtds.forEach((q, i) => run(
      "INSERT INTO movimentos_stock (produto_id, armazem_id, tipo, qtd, data, motivo, lote, validade) VALUES (?,1,'entrada',?,?,'Stock inicial',?,?)",
      i + 1, q, hoje, 'L' + (2400 + i), i === 2 ? addDays(hoje, 40) : addDays(hoje, 500)));
    }

    const sms = [
      ['Lembrete de consulta', 'Olá {primeiro_nome}, lembramos a sua consulta na {clinica} no dia {data} às {hora} com {medico}. Responda SIM para confirmar. Obrigado!'],
      ['Aniversário', 'Parabéns {primeiro_nome}! A equipa da {clinica} deseja-lhe um feliz aniversário.'],
      ['Falta à consulta', 'Olá {primeiro_nome}, verificámos que não compareceu à consulta de {data}. Contacte-nos para remarcar: {telefone_clinica}.'],
      ['Prótese pronta', 'Olá {primeiro_nome}, o seu trabalho de prótese já se encontra na clínica. Contacte-nos para agendar: {telefone_clinica}.'],
      ['Revisão anual', 'Olá {primeiro_nome}, já passou um ano desde a sua última consulta. Marque a sua revisão na {clinica}: {telefone_clinica}.'],
    ];
    sms.forEach(([n, t]) => run('INSERT INTO sms_modelos (nome, texto) VALUES (?,?)', n, t));

    if (demo) seedDemo();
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
  const nomes = ['Maria Fernandes', 'João Pereira', 'Rita Sousa', 'Pedro Almeida', 'Inês Carvalho', 'Tiago Rodrigues',
    'Sofia Martins', 'Miguel Gomes', 'Beatriz Oliveira', 'Rui Teixeira', 'Catarina Lopes', 'André Moreira'];
  const hoje = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  nomes.forEach((n, i) => {
    const ano = 1960 + ((i * 7) % 50);
    const mes = String((i % 12) + 1).padStart(2, '0');
    const dia = String(((i * 3) % 27) + 1).padStart(2, '0');
    const r = run(`INSERT INTO pacientes (numero, nome, data_nasc, genero, nif, telemovel, email, morada, cod_postal, localidade,
      razao_visita_id, medico_id, entidade_id, rgpd_consent, rgpd_data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
      i + 1, n, `${ano}-${mes}-${dia}`, i % 2 ? 'M' : 'F', nifValido(String(20000000 + i * 1234567).slice(0, 8)),
      '91' + String(1000000 + i * 54321).slice(0, 7), n.toLowerCase().split(' ')[0] + '@exemplo.pt',
      `Rua Fictícia, ${10 + i}`, '4400-' + String(100 + i).padStart(3, '0'), 'Vila Nova de Gaia',
      (i % 9) + 1, (i % 5) + 1, i % 4 === 0 ? 2 : 1, iso(hoje));
    run('INSERT INTO anamnese (paciente_id, alergias, doencas, medicacao, fumador, hipertensao) VALUES (?,?,?,?,?,?)',
      r.lastInsertRowid, i % 3 === 0 ? 'Penicilina' : '', i % 4 === 0 ? 'Hipertensão arterial' : '', '', i % 5 === 0 ? 'Sim' : 'Não', i % 4 === 0 ? 1 : 0);
  });
  // Marcações na semana atual
  const base = new Date(hoje); base.setHours(0, 0, 0, 0);
  const slots = ['09:00', '09:30', '10:30', '11:15', '14:00', '15:00', '16:30', '17:30'];
  let k = 0;
  for (let d = -2; d <= 5; d++) {
    const day = new Date(base); day.setDate(day.getDate() + d);
    if (day.getDay() === 0) continue;
    for (let m = 1; m <= 4; m++) {
      for (let s = 0; s < 3; s++) {
        const slot = slots[(m + s * 3 + d + 10) % slots.length];
        const p = (k % 12) + 1; const serv = [1, 4, 7, 10, 3, 13][k % 6];
        const dur = get('SELECT duracao_min FROM servicos WHERE id=?', serv).duracao_min;
        const ini = `${iso(day)}T${slot}`;
        const [h, mi] = slot.split(':').map(Number);
        const f = new Date(day); f.setHours(h, mi + dur);
        const fim = `${iso(day)}T${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`;
        const estado = d < 0 ? [11, 11, 7, 12][k % 4] : d === 0 ? [4, 2, 1, 3][k % 4] : [1, 2, 3][k % 3];
        // evita sobreposições do mesmo médico
        const clash = get('SELECT id FROM marcacoes WHERE medico_id=? AND inicio < ? AND fim > ?', m, fim, ini);
        if (!clash) run('INSERT INTO marcacoes (paciente_id, medico_id, gabinete_id, servico_id, inicio, fim, estado_id) VALUES (?,?,?,?,?,?,?)',
          p, m, m, serv, ini, fim, estado);
        k++;
      }
    }
  }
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
}

const baseNova = !get('SELECT 1 FROM users'); // dados de demonstração acabados de criar: não são uma migração
seed();
// atribuições médico↔paciente: semeiam-se os pares que já existem em todos os registos com médico, uma só vez (marca em config,
// gravada na mesma transação: uma falha a meio volta a tentar no arranque seguinte). Uma base semeada pela 1.ª versão (sem a marca,
// só fichas/marcações/tratamentos) recebe aqui as outras fontes sem repor o que a receção retirou entretanto: cada remoção fica no log.
if (!get("SELECT 1 FROM config WHERE chave='atrib_seed_v2'")) tx(() => {
  run(`INSERT OR IGNORE INTO pacientes_medicos (paciente_id, medico_id, motivo)
    SELECT DISTINCT paciente_id, medico_id, ? FROM (SELECT id paciente_id, medico_id FROM pacientes UNION SELECT paciente_id, medico_id FROM marcacoes
      UNION SELECT paciente_id, medico_id FROM tratamentos UNION SELECT paciente_id, medico_id FROM lista_espera UNION SELECT paciente_id, medico_id FROM orcamentos
      UNION SELECT paciente_id, medico_id FROM proteses UNION SELECT paciente_id, medico_id FROM notas_clinicas UNION SELECT paciente_id, medico_id FROM documentos) s
    WHERE paciente_id IN (SELECT id FROM pacientes) AND medico_id IN (SELECT id FROM medicos)
      AND 'paciente=' || paciente_id || ' medico=' || medico_id NOT IN (SELECT detalhe FROM logs WHERE acao='retirar médico')`, baseNova ? null : 'migração');
  run("INSERT INTO config VALUES ('atrib_seed_v2', '1')");
});
// modelos de mensagem base (também em bases de dados antigas)
{
  const base = [
    ['Confirmação de marcação', 'Marcação confirmada — {clinica}', 'Olá {primeiro_nome}, a sua consulta na {clinica} ficou marcada para {dia_semana}, {data} às {hora}, com {medico}. Se precisar de alterar, contacte {telefone_clinica}.'],
    ['Lembrete de consulta', 'Lembrete: consulta {data} às {hora}', null],
    ['Aniversário', 'Feliz aniversário!', null], ['Falta à consulta', 'Faltou à sua consulta', null],
    ['Prótese pronta', 'O seu trabalho de prótese está pronto', null], ['Revisão anual', 'Está na altura da sua revisão', null],
  ];
  for (const [nome, assunto, texto] of base) {
    const ex = get('SELECT id, assunto FROM sms_modelos WHERE nome=?', nome);
    if (!ex && texto) run('INSERT INTO sms_modelos (nome, assunto, texto) VALUES (?,?,?)', nome, assunto, texto);
    else if (ex && !ex.assunto) run('UPDATE sms_modelos SET assunto=? WHERE id=?', assunto, ex.id);
  }
  const defaults = { lembrete_auto: '0', lembrete_horas: '24', lembrete_canais: 'sms', confirmacao_auto: '0', confirmacao_canais: 'sms', smtp_seguranca: 'starttls', smtp_porta: '587', sms_indicativo: '351', sms_metodo: 'POST' };
  for (const [k, v] of Object.entries(defaults)) run('INSERT OR IGNORE INTO config VALUES (?,?)', k, v);
  const lem = get("SELECT id FROM sms_modelos WHERE nome='Lembrete de consulta'"), conf = get("SELECT id FROM sms_modelos WHERE nome='Confirmação de marcação'");
  if (lem) run("INSERT OR IGNORE INTO config VALUES ('lembrete_modelo_id', ?)", String(lem.id));
  if (conf) run("INSERT OR IGNORE INTO config VALUES ('confirmacao_modelo_id', ?)", String(conf.id));
}
// atalhos iniciais no odontograma (só quando ainda não há nenhum definido)
if (!get("SELECT valor FROM config WHERE chave='atalhos_iniciais'")) {
  run("UPDATE servicos SET atalho=1 WHERE codigo IN ('C001','H001','R001','R002','E001','X001','D002','P001')");
  run("INSERT INTO config VALUES ('atalhos_iniciais','1')");
}

for (const u of all('SELECT id, login, pass_hash FROM users WHERE trocar_pw=0 AND ativo=1')) {
  if (checkPassword(u.login, u.pass_hash) && process.env.DEMO !== '1') run('UPDATE users SET trocar_pw=1 WHERE id=?', u.id);
}

// tratamentos sem taxa de IVA definida ficam com a taxa isenta (art. 9.º CIVA)
run("UPDATE servicos SET iva_id=(SELECT id FROM ivas WHERE codigo='ISE' AND ativo=1 ORDER BY id LIMIT 1) WHERE iva_id IS NULL AND COALESCE(iva,0)=0");

function getConfig() {
  const o = {};
  for (const r of all('SELECT chave, valor FROM config')) o[r.chave] = r.valor;
  return o;
}

function log(userId, acao, detalhe) {
  try { run('INSERT INTO logs (user_id, acao, detalhe) VALUES (?,?,?)', userId || null, acao, detalhe || ''); } catch { /* ignore */ }
}

module.exports = { ISENCOES, db, DB_FILE, DATA_DIR, all, get, run, tx, aposCommit, triggersFiscais, hashPassword, checkPassword, getConfig, log, addDays, validarNif };
