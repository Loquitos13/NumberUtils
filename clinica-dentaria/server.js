'use strict';
// Servidor HTTP da aplicação (sem dependências externas)
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const D = require('./db');
const COM = require('./comunicacao');
const ANAMNESE = require('./anamnese');
const ANX = require('./anexos');
const PERIO = require('./perio');
const IMPORTAR = require('./importar');
const SEG = require('./seguranca'); // rede da clínica/VPN, dois passos, registo de acessos às fichas
const RECECAO = require('./rececao').ligar({ soMeus, exigirPaciente, restrito: u => restrito(u), cobrancas }); // percurso do paciente, lista de saída, tarefas da equipa
const ZIP = require('./zip');
const FISCAL = require('./fiscal');
const SAFT = require('./saft');
const IMP = require('./impressao');
const CHEQUE = require('./cheque').ligar({ linhaFiscal, docComLinhas, soMeus, exigirPaciente }); // cheque-dentista (docs/cheque-dentista.md)
const COBRANCA = require('./cobranca').ligar({ linhaFiscal, docComLinhas, feriadosAno, soMeus }); // cobrança da consulta (spec §7)
const CONV = require('./convencoes'), QUALIDADE = require('./qualidade'), ENCOMENDAS = require('./encomendas'); // frente ENTIDADES: convenções e autorizações, registos de qualidade, encomendas
const DEMOFAT = require('./demo-faturacao'); // faturação de demonstração aos lotes (só com DEMO=1)
const CLINICO = require('./clinico').ligar({ exigirPaciente, restrito: u => restrito(u), calcLinha: l => calcLinha(l) }); // registo clínico: modelos de nota, dados por especialidade, plano com fases e alternativas, imagens
const COMERCIAL = require('./comercial').ligar({ enviarMensagens: (b, u, base) => COM.enviarA({ modelo_id: b.modelo_id, canais: b.canais, paciente_ids: b.paciente_ids, contactos: b.contactos, enviar: b.enviar, origem: b.origem || 'manual', user: u, base }) }); // módulo Comercial (CRM): funil, seguimento, campanhas
const { all, get, run, tx, validarNif } = D;

const PORT = Number(process.env.PORT) || 3000;
// atrás de um proxy todos os postos têm o IP do proxy: o bloqueio de login passa a usar o endereço que o proxy acrescenta ao X-Forwarded-For
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || !!process.env.VERCEL; // na Vercel há sempre o proxy dela à frente
const PUBLIC = path.join(__dirname, 'public');
// HTTPS opcional: HTTPS_CERT/HTTPS_KEY (caminhos) ou data/certificado.pem + data/chave.pem (só no modo local: no remoto não se toca em DATA_DIR
// e o TLS é do alojamento); sem eles, HTTP como sempre
const CERT = process.env.HTTPS_CERT || path.join(D.DATA_DIR, 'certificado.pem');
const KEY = process.env.HTTPS_KEY || path.join(D.DATA_DIR, 'chave.pem');
const HTTPS = !!(process.env.HTTPS_CERT && process.env.HTTPS_KEY) || (!D.remoto && fs.existsSync(CERT) && fs.existsSync(KEY));

// ---------- utilitários ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
// arredonda ao cêntimo, meio cêntimo para longe do zero (também em NC/saldos negativos);
// toPrecision(15) limpa o erro binário (0.575*100 = 57.4999… → 57.5) sem depender da magnitude
const r2 = FISCAL.r2;
const hhmm = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; // minutos → 'hh:mm'
const minutos = h => { const [a, b] = String(h).split(':').map(Number); return a * 60 + (b || 0); }; // 'hh:mm' → minutos
// data e hora locais (não UTC): 'aaaa-mm-dd' e 'hh:mm'
const dataLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const horaLocal = d => hhmm(d.getHours() * 60 + d.getMinutes());
const today = () => dataLocal();
const agora = () => { const d = new Date(); return `${dataLocal(d)} ${horaLocal(d)}`; };

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(data);
}

// raw: devolve o Buffer (uploads) em vez de JSON
function readBody(req, res, limite = 5e6, raw = false) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size <= limite) return chunks.push(c);
      // responde 413 e fecha a ligação; o resto do corpo é descartado (destruir já dava ECONNRESET ao cliente)
      if (size - c.length <= limite) { chunks.length = 0; res.setHeader('Connection', 'close'); reject(new HttpError(413, 'Pedido demasiado grande')); }
      if (size > 4 * limite) req.destroy();
    });
    req.on('end', () => {
      if (raw) return resolve(Buffer.concat(chunks));
      if (!chunks.length) return resolve({});
      // só JSON: um formulário ou text/plain de outro site não passa (defesa contra CSRF além do SameSite)
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'O corpo do pedido tem de ser JSON'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'JSON inválido')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const o = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}

// ---------- autenticação ----------
function currentUser(req) {
  if (req.utilizador !== undefined) return req.utilizador; // já se leu neste pedido (cada leitura é uma ida à base de dados)
  return (req.utilizador = lerUtilizador(req));
}
// na tabela sessions fica só o resumo SHA-256 do token do cookie: quem ler a base de dados (ou uma cópia) não fica com sessões utilizáveis
const sidDe = req => { const t = parseCookies(req).sid; return t ? crypto.createHash('sha256').update(String(t)).digest('hex') : ''; };
function lerUtilizador(req) {
  const t = sidDe(req);
  if (!t) return null;
  // formacao: modo de formação desta sessão (só o admin liga); vive na linha da sessão, igual para todas as instâncias, e acaba com ela
  const u = get(`SELECT u.id, u.nome, u.login, u.perfil, u.medico_id, u.trocar_pw, u.aparencia, COALESCE(u.totp_ativo, 0) dois_passos, COALESCE(s.formacao, 0) formacao FROM sessions s JOIN users u ON u.id = s.user_id
              WHERE s.token = ? AND u.ativo = 1 AND s.criado_em > agora('-12 hours')`, t);
  return u || null;
}
const isAdmin = u => u && u.perfil === 'admin';
function requireAdmin(u) { if (!isAdmin(u)) throw new HttpError(403, 'Apenas administradores podem efetuar esta operação'); }

// ---------- atribuição de pacientes a médicos ----------
// só o perfil "medico" é restrito: acede aos pacientes que lhe estão atribuídos; admin, receção e assistente veem todos
const restrito = u => u?.perfil === 'medico';
// filtro SQL das listas: acrescenta a condição ao where (o médico sem medico_id não vê nenhum paciente)
function soMeus(u, col, where, params) {
  if (restrito(u)) { where.push(`${col} IN (SELECT paciente_id FROM pacientes_medicos WHERE medico_id=?)`); params.push(u.medico_id ?? -1); }
  return where;
}
const temPaciente = (mid, pid) => !!get('SELECT 1 FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', pid, mid ?? -1);
function exigirPaciente(u, pid) {
  if (!D.semRestricao(() => get('SELECT 1 FROM pacientes WHERE id=?', pid))) return; // paciente inexistente: a rota responde 404
  if (!temPaciente(u.medico_id, pid))
    throw Object.assign(new HttpError(403, 'Este paciente não lhe está atribuído. Peça à receção para o atribuir.'), { codigo: 'nao_atribuido' });
}
// rota/:id → tabela de onde se tira o paciente
const DONO = { autorizacoes: 'autorizacoes', consentimentos: 'consent_docs', cheques: 'cheques_dentista', marcacoes: 'marcacoes', consultas: 'marcacoes', orcamentos: 'orcamentos', documentos: 'documentos', perio: 'perio_exames', notas: 'notas_clinicas', anexos: 'anexos' };
const pacDe = (tabela, rid) => rid == null ? null : get(`SELECT paciente_id FROM ${tabela} WHERE id=?`, rid)?.paciente_id;
// o único leitor de listas de ids do corpo: quem verifica e quem usa leem o mesmo (um texto "12" não passa a ser os ids 1 e 2)
const lista = v => Array.isArray(v) ? v : [];
// todos os pacientes a que um pedido chega: o do caminho, o do registo (antes da alteração) e os do corpo/query (depois),
// incluindo os registos referidos no corpo (agregado familiar, orçamento, marcação)
function pacientesDoPedido([r0, r1, r2_], id, q, body) {
  const rid = /^\d+$/.test(r2_ || '') ? Number(r2_) : null;
  const ids = [body.paciente_id, q.get('paciente_id'), ...lista(body.paciente_ids), body.agregado_id,
    pacDe('orcamentos', body.orcamento_id), pacDe('marcacoes', body.marcacao_id)];
  if (r0 === 'pacientes' || r0 === 'anamnese') ids.push(id);
  if (DONO[r0]) ids.push(pacDe(DONO[r0], id));
  if (r0 === 't' && r1 === 'pacientes') ids.push(rid);
  else if (r0 === 't' && Object.hasOwn(TABLES, r1) && [...TABLES[r1].cols, ...(TABLES[r1].filtros || [])].includes('paciente_id')) ids.push(pacDe(r1, rid));
  for (const mid of lista(body.marcacao_ids)) ids.push(pacDe('marcacoes', mid));
  if (r0 === 'sms') for (const hid of lista(body.ids)) ids.push(pacDe('sms_historico', hid));
  for (const l of lista(body.linhas)) if (l && l.tratamento_id) ids.push(pacDe('tratamentos', l.tratamento_id));
  return ids.filter(v => v != null && v !== '').map(Number).filter(Number.isFinite);
}
// Só a receção/admin atribuem médicos (decisão do dono). Regista no log só se for nova.
const atribuiMedicos = u => ['admin', 'rececao'].includes(u.perfil);
function atribuir(pid, mid, motivo, user) {
  if (run('INSERT INTO pacientes_medicos (paciente_id, medico_id, motivo, atribuido_por) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', pid, mid, motivo || null, user.id).changes)
    D.log(user.id, 'atribuir médico', `paciente=${pid} medico=${mid}${motivo ? ' motivo=' + motivo : ''}`);
}
// gravar um médico num paciente (marcação, médico assistente): a receção/admin atribuem-no;
// médico e assistente só gravam um médico que já tenha o paciente (409, não atribuem sozinhos)
function medicoNoPaciente(pid, mid, motivo, user, pedido) {
  if (!pid || !mid) return;
  if (atribuiMedicos(user)) return atribuir(pid, mid, motivo, user);
  if (temPaciente(mid, pid)) return;
  const n = get('SELECT nome FROM medicos WHERE id=?', mid)?.nome || 'médico';
  throw Object.assign(new HttpError(409, `${/^Dra\b/.test(n) ? 'A' : 'O'} ${n} não tem este paciente atribuído. Peça à receção para ${pedido}.`), { codigo: 'medico_nao_atribuido' });
}
const medicosDoPaciente = pid => all(`SELECT pm.medico_id, md.nome, pm.motivo, pm.atribuido_em FROM pacientes_medicos pm JOIN medicos md ON md.id=pm.medico_id
  WHERE pm.paciente_id=? ORDER BY pm.ordem`, pid);

// ---------- CRUD genérico ----------
// writable: colunas editáveis; admin: escrita apenas para administradores
const TABLES = {
  especialidades: { cols: ['nome', 'abreviatura', 'cor', 'ativo'], admin: true, order: 'nome' },
  medicos: { cols: ['nome', 'abreviatura', 'especialidade_id', 'cedula', 'nif', 'email', 'telefone', 'cor', 'comissao_pct', 'ativo'], admin: true, order: 'nome' },
  gabinetes: { cols: ['nome', 'ativo'], admin: true, order: 'nome' },
  estados: { cols: ['nome', 'cor', 'categoria', 'ordem', 'ativo'], admin: true, order: 'ordem, id' },
  razoes_visita: { cols: ['abreviatura', 'descricao', 'ativo'], admin: true, order: 'abreviatura' },
  feriados: { cols: ['nome', 'data', 'fixo', 'ativo'], admin: true, order: 'data' },
  entidades: { cols: ['nome', 'nif', 'desconto_pct', 'comparticipacao_pct', 'morada', 'cod_postal', 'localidade', 'ativo', 'tipo', 'telefone', 'email', 'observacoes'], admin: true, order: 'nome' },
  servicos: { cols: ['codigo', 'nome', 'especialidade_id', 'preco', 'iva', 'iva_id', 'simbolo', 'atalho', 'duracao_min', 'por_dente', 'cor', 'ativo'], admin: true, order: 'codigo, nome' },
  laboratorios: { cols: ['nome', 'contacto', 'telefone', 'email', 'ativo'], admin: false, order: 'nome' },
  armazens: { cols: ['nome', 'ativo'], admin: true, order: 'id' },
  produtos: { cols: ['codigo', 'nome', 'familia', 'unidade', 'stock_min', 'stock_ideal', 'preco_custo', 'fornecedor', 'ativo'], admin: false, order: 'nome' },
  sms_modelos: { cols: ['nome', 'assunto', 'texto', 'ativo'], admin: true, order: 'nome' },
  pacientes: { cols: ['numero', 'nome', 'data_nasc', 'genero', 'nif', 'sns', 'cc', 'telefone', 'telemovel', 'email', 'morada', 'cod_postal', 'localidade', 'profissao', 'razao_visita_id', 'medico_id', 'entidade_id', 'num_beneficiario', 'seguro_validade', 'notas', 'rgpd_consent', 'rgpd_data', 'sms_ok', 'email_ok', 'ativo', 'origem',
    'titulo', 'id_externo', 'nacionalidade', 'idioma', 'contacto_emergencia', 'telefone_emergencia', 'foto', 'agregado_id', 'responsavel_id'], order: 'nome' },
  tratamentos: { cols: ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'faces', 'estado', 'data', 'preco', 'desconto_pct', 'iva', 'iva_id', 'notas', 'orcamento_id', 'marcacao_id'], order: 'data DESC, id DESC' },
  dentes_condicoes: { cols: ['paciente_id', 'dente', 'condicao', 'faces', 'notas', 'data'], order: 'dente' },
  notas_clinicas: { cols: ['paciente_id', 'medico_id', 'data', 'texto'], order: 'data DESC, id DESC' },
  proteses: { cols: ['paciente_id', 'medico_id', 'laboratorio_id', 'tipo', 'descricao', 'dentes', 'cor', 'referencia', 'data_emissao', 'data_prevista', 'data_envio', 'data_rececao', 'data_entrega', 'fase', 'custo', 'notas'], order: 'data_emissao DESC, id DESC' },
  ivas: { cols: ['taxa', 'descricao', 'regiao', 'codigo', 'isencao_cod', 'isencao_motivo', 'ativo'], admin: true, order: 'regiao, taxa' },
  bloqueios: { cols: ['medico_id', 'inicio', 'fim', 'tipo', 'motivo'], order: 'inicio DESC' },
  lista_espera: { cols: ['paciente_id', 'medico_id', 'servico_id', 'preferencia', 'notas', 'estado'], order: 'criado_em' },
  anamnese_perguntas: { cols: ['texto', 'tipo', 'opcoes', 'alerta', 'ordem', 'ativo'], admin: true, order: 'ordem, id' },
  anexos: { cols: ['categoria', 'descricao', 'dente', 'data'], filtros: ['paciente_id'], order: 'data DESC, id DESC' },
  movimentos_stock: { cols: ['produto_id', 'armazem_id', 'tipo', 'qtd', 'lote', 'validade', 'data', 'motivo'], order: 'data DESC, id DESC' },
};

// pacientes.foto: a imagem reduzida que a ficha grava (data:…) ou o valor que já lá está (o endereço interno da fotografia carregada pelo
// paciente). Um endereço qualquer punha o browser de quem abre a ficha a pedir a imagem a um servidor de fora.
function validarFoto(o, id) {
  if (o.foto == null) return;
  if (id && o.foto === get('SELECT foto FROM pacientes WHERE id=?', id)?.foto) return;
  if (typeof o.foto !== 'string' || o.foto.length > 500e3 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(o.foto)) throw new HttpError(400, 'Fotografia inválida: escolha uma imagem (JPEG, PNG ou WebP)');
}

// colunas que só o administrador lê: a comissão e o NIF de cada médico (os ecrãs dos outros perfis só precisam do nome, cor e especialidade)
const RESERVADAS = { medicos: ['comissao_pct', 'nif'] };
function semReservados(table, row, user) {
  if (row && RESERVADAS[table] && !isAdmin(user)) for (const c of RESERVADAS[table]) delete row[c];
  return row;
}

function pick(body, cols) {
  const o = {};
  for (const c of cols) if (Object.prototype.hasOwnProperty.call(body, c)) {
    let v = body[c];
    if (v === '' || v === undefined) v = null;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    o[c] = v;
  }
  return o;
}

function insert(table, obj) {
  const keys = Object.keys(obj);
  if (!keys.length) throw new HttpError(400, 'Sem dados');
  const r = run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => obj[k]));
  return Number(r.lastInsertRowid);
}
function update(table, id, obj) {
  const keys = Object.keys(obj);
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`, ...keys.map(k => obj[k]), id);
}

function crud(method, table, id, query, body, user) {
  const def = Object.hasOwn(TABLES, table) ? TABLES[table] : null; // /api/t/constructor não é uma tabela
  if (!def) throw new HttpError(404, 'Recurso desconhecido');
  if (method === 'GET') {
    if (id) {
      const row = get(`SELECT * FROM ${table} WHERE id=?`, id);
      if (!row || (table === 'bloqueios' && restrito(user) && row.medico_id != null && row.medico_id !== user.medico_id)) throw new HttpError(404, 'Não encontrado');
      return semReservados(table, row, user);
    }
    const where = []; const params = [];
    for (const c of [...def.cols, ...(def.filtros || []), 'id']) if (query.has(c)) { where.push(`${c} = ?`); params.push(query.get(c)); }
    if (table === 'bloqueios' && restrito(user)) { where.push('(medico_id IS NULL OR medico_id = ?)'); params.push(user.medico_id ?? -1); } // como em /api/bloqueios: não as ausências dos colegas
    const colPac = table === 'pacientes' ? 'id' : [...def.cols, ...(def.filtros || [])].includes('paciente_id') ? 'paciente_id' : null;
    if (colPac) soMeus(user, colPac, where, params);
    // pacientes: as fotos (base64) de milhares de fichas davam dezenas de MB; a lista vem sem elas e limitada
    const pac = table === 'pacientes';
    return all(`SELECT ${pac ? ['id', 'criado_em', 'alterado_por', 'alterado_em', ...def.cols.filter(c => c !== 'foto')].join(',') : '*'} FROM ${table}
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${def.order}${pac ? ' LIMIT 1000' : ''}`, ...params).map(r => semReservados(table, r, user));
  }
  if (def.admin) requireAdmin(user);
  // as notas clínicas só se escrevem por /api/notas (quem criou fica registado; apagar só o admin)
  if (table === 'notas_clinicas') throw new HttpError(405, 'Use as notas clínicas da ficha');
  if (table === 'pacientes' && method === 'DELETE') throw new HttpError(409, 'Os pacientes não se apagam (o histórico clínico é obrigatório). Desative a ficha.');
  // o dente vai para as linhas dos documentos, que só aceitam 20 caracteres: recusa-se ao gravar, senão a leitura (Início, Agenda, cobrança) passa a dar erro
  if (table === 'tratamentos' && (method === 'POST' || method === 'PUT') && String(body?.dente ?? '').length > 20) throw new HttpError(400, 'Dente(s): no máximo 20 caracteres. Registe o ato em grupos de dentes mais pequenos.');
  if (table === 'tratamentos' && id && (method === 'DELETE' || method === 'PUT')) {
    const t = get("SELECT d.numero FROM tratamentos t JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' WHERE t.id=?", id);
    const soNotas = method === 'PUT' && Object.keys(pick(body, TABLES.tratamentos.cols)).every(k => k === 'notas'); // num ato faturado nem a marcação se troca (tirava a consulta da cobrança)
    if (t && !soNotas) throw new HttpError(409, `Tratamento já faturado (${t.numero}). Para corrigir, emita uma nota de crédito.`);
    const ch = get("SELECT c.numero, d.numero doc FROM tratamentos t JOIN cheques_dentista c ON c.id=t.cheque_id AND c.estado IN ('faturado','pago') LEFT JOIN documentos d ON d.id=c.documento_id WHERE t.id=?", id);
    if (ch && !soNotas) throw new HttpError(409, `Ato faturado pelo cheque-dentista n.º ${ch.numero} (${ch.doc}). Para o corrigir, anule primeiro esse documento.`);
  }
  // apagar: tratamentos realizados e próteses só o admin; o plano de tratamentos e o odontograma corrigem-se no dia a dia (fica no log)
  // voltar a planear um realizado abriria caminho a apagá-lo: também só o admin
  // exceção: desfazer um engano no próprio dia. Um ato dado como feito HOJE pelo próprio utilizador (feito_em e feito_por, que só o servidor escreve),
  // ainda sem documento (acima) nem oferta, pode ser apagado ou voltar a «por fazer» por quem o registou; fica no registo de atividade
  const feitoHoje = table === 'tratamentos' && id && !!get("SELECT 1 FROM tratamentos WHERE id=? AND estado='realizado' AND substr(feito_em,1,10)=? AND feito_por=? AND oferta_motivo IS NULL", id, today(), user.id);
  const desfaz = feitoHoje && (method === 'DELETE' || (method === 'PUT' && 'estado' in body && body.estado !== 'realizado'));
  if (method === 'PUT' && table === 'tratamentos' && 'estado' in body && body.estado !== 'realizado' && !feitoHoje && get("SELECT 1 FROM tratamentos WHERE id=? AND estado='realizado'", id)) requireAdmin(user);
  if (method === 'DELETE' && (table === 'proteses' || (table === 'tratamentos' && !feitoHoje && get("SELECT 1 FROM tratamentos WHERE id=? AND estado='realizado'", id)))) requireAdmin(user);
  if (desfaz && !isAdmin(user)) { const t = get('SELECT descricao, dente FROM tratamentos WHERE id=?', id); D.log(user.id, 'desfazer ato feito', `id=${id} "${t.descricao || ''}"${t.dente ? ' dente ' + t.dente : ''} → ${method === 'DELETE' ? 'apagado' : 'por fazer'}`.slice(0, 300)); }
  // o médico só cria, altera e apaga as SUAS ausências (as dos colegas e as da clínica são da receção e do administrador)
  if (table === 'bloqueios' && method === 'POST' && (!body.inicio || !body.fim)) throw new HttpError(400, 'Indique o início e o fim');
  if (table === 'bloqueios' && restrito(user)) {
    const meu = v => v != null && v !== '' && Number(v) === user.medico_id;
    const atual = id && get('SELECT medico_id FROM bloqueios WHERE id=?', id);
    if (method === 'POST' && !('medico_id' in body)) body.medico_id = user.medico_id; // sem médico indicado, a ausência é a dele
    if ((atual && !meu(atual.medico_id)) || (method !== 'DELETE' && 'medico_id' in body && !meu(body.medico_id)))
      throw new HttpError(403, 'O perfil de médico só gere as suas próprias ausências: peça à receção ou a um administrador.');
  }
  if ((table === 'servicos' || table === 'especialidades') && body?.cor && !/^#[0-9a-f]{6}$/i.test(body.cor)) throw new HttpError(400, 'Cor inválida: use o formato #rrggbb');
  if (table === 'anexos') { const r = ANX.antesCrud(method, id, body, user); if (r) return r; } // normaliza o body antes do pick
  // comparticipação de 100 % daria ao paciente uma fatura de total 0, que o núcleo fiscal só aceita em ofertas e abates de adiantamento
  if (table === 'entidades' && body.comparticipacao_pct != null && body.comparticipacao_pct !== '' && !(Number(body.comparticipacao_pct) >= 0 && Number(body.comparticipacao_pct) < 100)) {
    throw new HttpError(400, 'Comparticipação inválida: uma percentagem de 0 a 99,99 (0 = a entidade não paga parte do preço)');
  }
  if (method === 'POST') {
    const o = pick(body, def.cols);
    if (table === 'pacientes') {
      if (!o.nome) throw new HttpError(400, 'O nome é obrigatório');
      // obrigatória ao criar (a idade decide o cheque-dentista e quem é encarregado de quem); as fichas antigas e importadas podem não a ter
      o.data_nasc = D.validarDataNasc(o.data_nasc, true); PORTAL.validarResponsavel(null, o, user); validarFoto(o);
      if (!o.numero) o.numero = (get('SELECT MAX(numero) m FROM pacientes').m || 0) + 1;
      o.alterado_por = user.id; o.alterado_em = agora();
      validarNif(o.nif);
    }
    if (table === 'movimentos_stock') {
      if (!o.produto_id || !(Number(o.qtd) > 0)) throw new HttpError(400, 'Indique o produto e uma quantidade positiva');
      if (!o.data) o.data = today();
      o.user_id = user.id;
    }
    if (table === 'anamnese_perguntas') ANAMNESE.validarPergunta(o);
    if (table === 'tratamentos' && o.estado === 'realizado') { o.feito_em = agora(); o.feito_por = user.id; } // quando e por quem foi dado como feito: é o que permite desfazer no próprio dia
    const conv = table === 'tratamentos' ? CONV.aoCriarAto(o) : null; // convenção do paciente: preço convencionado e o que cabe a cada parte
    const newId = tx(() => {
      if (table === 'pacientes') PORTAL.conferirCadeia(null, o.responsavel_id);
      const nid = insert(table, o);
      if (conv) conv(nid, user);
      if (table === 'pacientes') {
        if (restrito(user) && user.medico_id) atribuir(nid, user.medico_id, 'Criado pelo médico', user); // senão ficava sem acesso ao paciente que criou
        medicoNoPaciente(nid, o.medico_id, 'Médico assistente', user, 'o atribuir');
      }
      return nid;
    });
    D.log(user.id, `criar ${table}`, `id=${newId}`);
    return get(`SELECT * FROM ${table} WHERE id=?`, newId);
  }
  if (!id) throw new HttpError(400, 'Falta o id');
  if (method === 'PUT') {
    if (!get(`SELECT 1 FROM ${table} WHERE id=?`, id)) throw new HttpError(404, 'Não encontrado');
    const o = pick(body, def.cols); let emailMudou = false;
    if (table === 'pacientes') {
      if ('nif' in o) validarNif(o.nif);
      if (o.agregado_id && Number(o.agregado_id) === Number(id)) o.agregado_id = null;
      if ('data_nasc' in o) o.data_nasc = D.validarDataNasc(o.data_nasc);
      PORTAL.validarResponsavel(id, o, user); validarFoto(o, id);
      emailMudou = PORTAL.validarEmailDaConta(id, o, user);
      o.alterado_por = user.id; o.alterado_em = agora();
      // só quando o médico assistente muda: gravar a ficha não desfaz uma atribuição retirada
      if (o.medico_id && Number(o.medico_id) !== get('SELECT medico_id FROM pacientes WHERE id=?', id).medico_id) medicoNoPaciente(id, o.medico_id, 'Médico assistente', user, 'o atribuir');
    }
    if (table === 'anamnese_perguntas') ANAMNESE.validarPergunta(o, get('SELECT * FROM anamnese_perguntas WHERE id=?', id));
    if (table === 'tratamentos' && 'estado' in o) { // feito_em acompanha o estado: marca-se ao dar como feito, limpa-se ao voltar atrás
      const era = get('SELECT estado FROM tratamentos WHERE id=?', id).estado;
      if (o.estado === 'realizado' && era !== 'realizado') { o.feito_em = agora(); o.feito_por = user.id; } else if (o.estado !== 'realizado') { o.feito_em = null; o.feito_por = null; }
    }
    FISCAL.dadosMestres(table, id, o);
    tx(() => { if (table === 'pacientes' && 'responsavel_id' in o) PORTAL.conferirCadeia(id, o.responsavel_id); update(table, id, o); if (emailMudou) PORTAL.emailMudadoPelaClinica(id, user); if (table === 'tratamentos') CONV.aoAlterarAto(id); });
    D.log(user.id, `editar ${table}`, `id=${id}`);
    return get(`SELECT * FROM ${table} WHERE id=?`, id);
  }
  if (method === 'DELETE') {
    FISCAL.dadosMestres(table, id, null);
    try { run(`DELETE FROM ${table} WHERE id=?`, id); }
    catch (e) { throw new HttpError(409, 'Não é possível eliminar: o registo está a ser utilizado. Pode desativá-lo.'); }
    D.log(user.id, `eliminar ${table}`, `id=${id}`);
    return { ok: true };
  }
  throw new HttpError(405, 'Método não suportado');
}

// ---------- feriados ----------
function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(ano, mes - 1, dia));
}
function feriadosAno(ano) {
  const cfg = D.getConfig(); const out = [];
  for (const f of all('SELECT * FROM feriados WHERE ativo=1')) {
    if (f.fixo) out.push({ data: `${ano}-${f.data}`, nome: f.nome });
    else if (f.data.startsWith(String(ano))) out.push({ data: f.data, nome: f.nome });
  }
  const p = pascoa(ano);
  const off = (n) => { const d = new Date(p); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  if (cfg.feriado_pascoa === '1') out.push({ data: off(0), nome: 'Páscoa' });
  if (cfg.feriado_sexta_santa === '1') out.push({ data: off(-2), nome: 'Sexta-feira Santa' });
  if (cfg.feriado_carnaval === '1') out.push({ data: off(-47), nome: 'Carnaval' });
  if (cfg.feriado_corpo_deus === '1') out.push({ data: off(60), nome: 'Corpo de Deus' });
  return out.sort((a, b) => a.data.localeCompare(b.data));
}

// ---------- agenda ----------
const AGENDA_SQL = `SELECT m.*, p.nome paciente_nome, p.telemovel paciente_telemovel, p.numero paciente_numero,
  md.nome medico_nome, md.cor medico_cor, g.nome gabinete_nome, s.nome servico_nome, e.nome estado_nome, e.cor estado_cor, e.categoria estado_categoria
  FROM marcacoes m LEFT JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id
  LEFT JOIN gabinetes g ON g.id=m.gabinete_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id`;

// agenda do médico: só as SUAS consultas (as dos outros médicos não lhe chegam, nem o nome do paciente). Uma consulta sua com um paciente
// que não lhe está atribuído aparece, mas sem notas nem telemóvel, e não abre a ficha.
function agendaPara(user, rows) {
  if (restrito(user)) rows = rows.filter(r => r.medico_id === (user.medico_id ?? -1));
  COBRANCA.estados(rows); // estado da cobrança de cada marcação: por cobrar / cobrada / oferta
  RECECAO.anotar(rows); // fase do percurso (chegou, em gabinete, a sair) e nota clínica em falta
  if (!restrito(user)) return rows;
  const meus = new Set(all('SELECT paciente_id FROM pacientes_medicos WHERE medico_id=?', user.medico_id ?? -1).map(r => r.paciente_id));
  for (const r of rows) if (!meus.has(r.paciente_id)) Object.assign(r, { nao_atribuido: 1, notas: null, paciente_telemovel: null, cobranca: null });
  return rows;
}

// estado da cobrança de várias marcações de uma vez (rececao.js): Map id → cobranca
function cobrancas(ids) { ids = ids.map(Number).filter(Number.isFinite); return new Map(ids.length ? COBRANCA.estados(all(`${AGENDA_SQL} WHERE m.id IN (${ids.join(',')})`)).map(r => [r.id, r.cobranca]) : []); }

// base: endereço do pedido (para as ligações da confirmação automática, quando não há url_publica)
function guardarMarcacao(id, body, user, base) {
  const o = pick(body, ['paciente_id', 'medico_id', 'gabinete_id', 'servico_id', 'inicio', 'fim', 'estado_id', 'notas', 'primeira']);
  const atual = id ? get('SELECT * FROM marcacoes WHERE id=?', id) : {};
  if (id && !atual) throw new HttpError(404, 'Marcação não encontrada');
  const m = { ...atual, ...o };
  if (!m.paciente_id) throw new HttpError(400, 'Escolha o paciente');
  if (!m.medico_id) throw new HttpError(400, 'Escolha o médico');
  if (!m.inicio || !m.fim || m.fim <= m.inicio) throw new HttpError(400, 'Horário inválido');
  if (!m.estado_id) o.estado_id = m.estado_id = get("SELECT id FROM estados WHERE ativo=1 ORDER BY ordem LIMIT 1").id;
  const inativas = "(SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS'))";
  // só estado/notas mudam, ou passa a desmarcada/falta: não há horário novo a validar (anular uma de duas sobrepostas tem de passar)
  const mesmoHorario = id && ['inicio', 'fim', 'medico_id', 'gabinete_id'].every(k => String(m[k] ?? '') === String(atual[k] ?? ''));
  const libertaHorario = get(`SELECT 1 FROM estados WHERE id=? AND id IN ${inativas}`, m.estado_id);
  if (!body.forcar && !mesmoHorario && !libertaHorario) {
    // inicio >= dia anterior: a pesquisa usa o índice em vez de percorrer anos de agenda (uma consulta não dura mais de 24 h)
    const c1 = get(`SELECT m.id, p.nome FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id WHERE m.medico_id=? AND m.inicio < ? AND m.inicio >= to_char(?::text::timestamp - interval '1 day', 'YYYY-MM-DD') AND m.fim > ? AND m.id != ? AND m.estado_id NOT IN ${inativas}`,
      m.medico_id, m.fim, m.inicio, m.inicio, id || 0);
    if (c1) throw new HttpError(409, `O médico já tem uma marcação nesse horário (${c1.nome}).`);
    if (m.gabinete_id) {
      const c2 = get(`SELECT m.id FROM marcacoes m WHERE m.gabinete_id=? AND m.inicio < ? AND m.inicio >= to_char(?::text::timestamp - interval '1 day', 'YYYY-MM-DD') AND m.fim > ? AND m.id != ? AND m.estado_id NOT IN ${inativas}`,
        m.gabinete_id, m.fim, m.inicio, m.inicio, id || 0);
      if (c2) throw new HttpError(409, 'O gabinete já está ocupado nesse horário.');
    }
    const fer = feriadosAno(Number(m.inicio.slice(0, 4))).find(f => f.data === m.inicio.slice(0, 10));
    if (fer) throw new HttpError(409, `O dia escolhido é feriado (${fer.nome}).`);
    const bl = get('SELECT * FROM bloqueios WHERE (medico_id=? OR medico_id IS NULL) AND inicio < ? AND fim > ?', m.medico_id, m.fim, m.inicio);
    if (bl) throw new HttpError(409, `Agenda bloqueada nesse horário (${TIPOS_BLOQ[bl.tipo] || bl.tipo}${bl.motivo ? ': ' + bl.motivo : ''}).`);
  }
  // só numa marcação nova ou quando muda o paciente/médico: editar notas ou hora não desfaz uma atribuição retirada
  if (!id || ['paciente_id', 'medico_id'].some(k => String(m[k]) !== String(atual[k])))
    medicoNoPaciente(m.paciente_id, m.medico_id, m.servico_id ? get('SELECT nome FROM servicos WHERE id=?', m.servico_id)?.nome : null, user, 'marcar');
  // "Concluída" com a cobrança por fazer: grava-se o resto (edição ou marcação nova, que fica no estado inicial) e só depois sai o 409 por_cobrar
  let porCobrar = null;
  const pedido = o.estado_id;
  const pendente = () => get("SELECT id FROM estados WHERE ativo=1 AND categoria='OUTRAS' ORDER BY ordem, id LIMIT 1")?.id;
  if (id && pedido && pedido !== atual.estado_id) {
    try { COBRANCA.aoMudarEstado(atual, pedido); } catch (e) { if (e.codigo !== 'por_cobrar') throw e; porCobrar = e; delete o.estado_id; }
  } else if (!id && get("SELECT 1 FROM estados WHERE id=? AND categoria='REALIZADAS'", pedido) && pendente()) o.estado_id = pendente();
  const cfg = D.getConfig();
  if (id && o.inicio && o.inicio !== atual.inicio) {
    o.remarcacoes = (atual.remarcacoes || 0) + 1;
    // data nova: a resposta do paciente era para a data antiga, e o lembrete volta a contar (regra do lembrete, em comunicacao.js)
    Object.assign(o, { confirmada_em: null, desmarcar_em: null, desmarcar_motivo: null, lembrete_em: COM.lembreteAoMarcar(cfg, o.inicio) ? agora() : null });
  }
  if (!id && COM.lembreteAoMarcar(cfg, o.inicio)) o.lembrete_em = agora(); // marcada já dentro da antecedência: não leva lembrete
  o.alterado_por = user.id; o.alterado_em = agora();
  RECECAO.carimbar(atual, o); // horas de chegada, entrada em gabinete e conclusão
  if (id) { update('marcacoes', id, o); D.log(user.id, 'editar marcação', `id=${id}`); }
  else {
    o.criado_por = user.id; id = insert('marcacoes', o); D.log(user.id, 'criar marcação', `id=${id}`);
    if (o.estado_id !== pedido) { // criada já "Concluída": passa pela mesma regra de quem muda o estado
      try { COBRANCA.aoMudarEstado(get('SELECT * FROM marcacoes WHERE id=?', id), pedido); update('marcacoes', id, { estado_id: pedido }); }
      catch (e) { if (e.codigo !== 'por_cobrar') throw e; porCobrar = e; }
    }
    if (cfg.confirmacao_auto === '1' && cfg.confirmacao_modelo_id && !body.sem_aviso) {
      const mid = id;
      setImmediate(() => COM.enviarA({ modelo_id: Number(cfg.confirmacao_modelo_id), canais: (cfg.confirmacao_canais || 'sms').split(','), marcacao_ids: [mid], origem: 'confirmacao', user, base })
        .catch(e => console.error('confirmação automática:', e.message)));
    }
  }
  if (porCobrar) throw Object.assign(porCobrar, { extra: { marcacao_id: id } });
  return get(`${AGENDA_SQL} WHERE m.id=?`, id);
}

const TIPOS_BLOQ = { ferias: 'Férias', congresso: 'Congresso/formação', ausencia: 'Ausência', fecho: 'Clínica fechada', outro: 'Bloqueio' };

// intervalos ocupados (marcações ativas + bloqueios) de um médico num dia
function ocupacaoDia(medicoId, dia) {
  const marc = all(`SELECT inicio, fim FROM marcacoes WHERE medico_id=? AND inicio >= ? AND inicio < ? AND estado_id NOT IN (SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS')) ORDER BY inicio, id`, medicoId, dia, dia + 'U');
  const bl = all('SELECT inicio, fim FROM bloqueios WHERE (medico_id=? OR medico_id IS NULL) AND inicio <= ? AND fim >= ? ORDER BY inicio, id', medicoId, dia + 'T23:59', dia + 'T00:00');
  return [...marc, ...bl];
}

// ---------- documentos (faturação) ----------
// tipos de documento (SAF-T PT): a emissão, a numeração e a anulação são do núcleo fiscal (fiscal.js); RC = recibos anteriores (legado)
const TIPOS_DOC = { ...FISCAL.TIPOS, RC: 'Recibo' };
const DEBITO = ['FT', 'FS', 'FR', 'ND'];
const SQL_DEB = "('FT','FS','FR','ND')", SQL_FAT = "('FT','FS','FR','ND','NC')";
// Base das comissões (listagem e estatísticas; decisão a validar pela clínica, guia §11): a comissão é do médico que FEZ o ato e conta sobre o
// valor do ato (preço menos descontos comerciais) na data da fatura do ato, seja quem for que o pague. Por isso soma-se à linha o que nela foi
// abatido de adiantamentos e a parte da entidade (terceiro pagador); e ficam de fora a fatura-recibo de adiantamento (senão contava a dobrar),
// a nota de crédito que a devolve e a fatura à entidade. Caso antigo: ato coberto por inteiro por um adiantamento, sem fatura final — conta
// na data do ato, pelo valor abatido. As notas de crédito descontam.
const SQL_ADIANT = `EXISTS (SELECT 1 FROM documento_linhas x WHERE x.documento_id=ID AND x.produto_codigo='${FISCAL.ADIANT}')`;
const SQL_COMISSAO = `SELECT d.data, d.numero, d.paciente_id, l.descricao, COALESCE(t.medico_id, d.medico_id) medico_id, l.id ordem,
    CASE WHEN d.tipo='NC' THEN -l.total ELSE l.total
      + COALESCE((SELECT SUM(a.valor) FROM adiantamento_abates a WHERE a.documento_id=d.id AND a.tratamento_id=l.tratamento_id),0)
      + COALESCE((SELECT SUM(r.valor) FROM entidade_atos r WHERE r.documento_id=d.id AND r.tratamento_id=l.tratamento_id AND r.fatura_id IS NULL),0) END valor
  FROM documento_linhas l JOIN documentos d ON d.id=l.documento_id LEFT JOIN tratamentos t ON t.id=l.tratamento_id
  WHERE d.estado='emitido' AND d.formacao=0 AND d.tipo IN ${SQL_FAT} AND COALESCE(l.produto_codigo,'')<>'${FISCAL.ADIANT}'
    AND NOT (d.tipo='NC' AND ${SQL_ADIANT.replace('ID', 'd.ref_documento_id')}) AND NOT EXISTS (SELECT 1 FROM entidade_atos r WHERE r.fatura_id=d.id)
    AND NOT (d.tipo='NC' AND EXISTS (SELECT 1 FROM entidade_atos r WHERE r.fatura_id=d.ref_documento_id))
  UNION ALL
  SELECT t.data, d.numero, t.paciente_id, t.descricao, t.medico_id, a.id, a.valor FROM adiantamento_abates a JOIN tratamentos t ON t.id=a.tratamento_id
    JOIN documentos d ON d.id=a.adiantamento_id AND d.estado='emitido' AND d.formacao=0
  WHERE a.documento_id IS NULL AND ${SQL_ADIANT.replace('ID', 't.documento_id')}
    AND EXISTS (SELECT 1 FROM adiantamento_abates x WHERE x.tratamento_id=a.tratamento_id AND x.documento_id IS NULL AND x.adiantamento_id=t.documento_id)`;

// Taxa de IVA de uma linha: tem de existir ativa na tabela de IVA (a taxa não é do cliente). Com serviço manda o IVA do serviço
// (doServico=false nas notas de crédito/débito, que repetem a taxa do documento de origem).
function resolveIva(l, doServico = true) {
  // o serviço e a sua taxa de IVA numa só leitura (s_*: colunas do serviço; o resto é a linha de ivas, se existir ativa)
  const { s_id, s_nome, s_iva, s_iva_id, ...doSv } = (doServico && l.servico_id && get(`SELECT s.id s_id, s.nome s_nome, s.iva s_iva, s.iva_id s_iva_id, v.*
    FROM servicos s LEFT JOIN ivas v ON v.id=s.iva_id AND v.ativo=1 WHERE s.id=?`, Number(l.servico_id) || 0)) || {};
  const s = s_id ? { nome: s_nome, iva: s_iva, iva_id: s_iva_id } : null;
  const ivaId = s ? s.iva_id : l.iva_id && (Number(l.iva_id) || -1), taxa = Number(s ? s.iva : l.iva) || 0;
  const v = s && ivaId ? (doSv.id != null ? doSv : undefined) : ivaId ? get('SELECT * FROM ivas WHERE id=? AND ativo=1', ivaId)
    : get("SELECT * FROM ivas WHERE ativo=1 AND taxa=? ORDER BY CASE regiao WHEN 'PT' THEN 0 ELSE 1 END, id LIMIT 1", taxa);
  if (!v) throw new HttpError(400, `Taxa de IVA de "${String(s?.nome || l.descricao || '').slice(0, 60)}" não existe (ou está inativa) na tabela de IVA: escolha uma taxa em Configuração › Tabelas › IVA`);
  return v;
}
function calcLinha(l, doServico) {
  const qtd = l.qtd == null || l.qtd === '' ? 1 : Number(l.qtd);
  if (!(qtd > 0 && qtd <= 1000)) throw new HttpError(400, `Quantidade inválida em "${String(l.descricao || '').slice(0, 60)}" (1 a 1000)`);
  const fora = FISCAL.foraDosLimites({ linhas: [l] }); // preço finito até 1 000 000 € e descrição até 200 caracteres
  if (fora) throw new HttpError(400, fora);
  const preco = Number(l.preco) || 0, desc = Number(l.desconto_pct) || 0;
  if (!(desc >= 0 && desc <= 100)) throw new HttpError(400, `Desconto inválido em "${String(l.descricao || '').slice(0, 60)}" (0 a 100 %)`);
  const v = resolveIva(l, doServico); const iva = Number(v.taxa) || 0;
  const base = r2(qtd * preco * (1 - desc / 100));
  return { base, iva: r2(base * iva / 100), qtd, preco, desc, ivaPct: iva, ivaId: v.id, regiao: v.regiao,
    ivaCod: iva === 0 ? 'ISE' : ['RED', 'INT', 'NOR'].includes(v.codigo) ? v.codigo : 'NOR',
    isCod: iva === 0 ? v.isencao_cod : null, isMot: iva === 0 ? v.isencao_motivo : null };
}
// linha do pedido (ou de um orçamento) → linha para FISCAL.emitir, com o IVA resolvido pela tabela
function linhaFiscal(l, doServico) {
  const c = calcLinha(l, doServico);
  return { descricao: l.descricao, dente: l.dente, servico_id: l.servico_id, tratamento_id: l.tratamento_id, qtd: c.qtd, preco: c.preco, desconto_pct: c.desc,
    iva: c.ivaPct, iva_id: c.ivaId, iva_codigo: c.ivaCod, regiao: c.regiao, isencao_cod: c.isCod, isencao_motivo: c.isMot, total: r2(c.base + c.iva) };
}

// médico: fatura e recebe, mas não desfaz documentos (auditoria M2)
function naoMedico(user, acao) { if (restrito(user)) throw new HttpError(403, `O perfil de médico não pode ${acao}: peça à receção ou a um administrador.`); }
function limites(o) { const fora = FISCAL.foraDosLimites(o); if (fora) throw new HttpError(400, fora); }
// Pedido repetido (duplo clique, reenvio por falha de rede): o mesmo utilizador a emitir o mesmo (paciente, tipo, linhas e valores) em menos de 10 s
// recebe 409 "pedido_repetido", salvo confirmar: true. Devolve a função que regista a emissão quando esta fica gravada.
// O registo dos documentos acabados de emitir está na base de dados (pedidos_recentes): vale para todas as instâncias. A função devolvida corre a
// emissão numa transação e, lá dentro (já na fila do pg_advisory_xact_lock), volta a ver se outra instância emitiu o mesmo entretanto — dois cliques
// que caiam em duas instâncias passam ambos na primeira verificação; o segundo é desfeito aqui. O registo grava-se com a emissão (um ROLLBACK leva-o).
// Liga-se no servidor a sério (10 s); nos testes que carregam o servidor em processo fica desligado, salvo REPETIDO_MS (emitem documentos iguais de seguida, de propósito).
const REPETIDO_MS = process.env.REPETIDO_MS != null ? Number(process.env.REPETIDO_MS) || 0 : require.main === module ? 10e3 : 0;
function pedidoRepetido(user, body, partes) {
  if (!REPETIDO_MS) return fn => tx(fn);
  const chave = crypto.createHash('sha1').update(JSON.stringify([user.id, user.formacao, ...partes])).digest('hex');
  const verificar = () => {
    const r = body.confirmar === true ? null : get('SELECT numero FROM pedidos_recentes WHERE chave=? AND t > ?', chave, Date.now() - REPETIDO_MS);
    if (r) throw Object.assign(new HttpError(409, `Acabou de emitir um documento igual para este paciente (${r.numero}). Se é mesmo outro, confirme; senão, não repita.`), { codigo: 'pedido_repetido' });
  };
  verificar();
  return fn => tx(() => {
    verificar();
    const d = fn(), t = Date.now();
    // os registos fora da janela saem na mesma instrução (a tabela nunca passa de umas linhas)
    run(`WITH limpa AS (DELETE FROM pedidos_recentes WHERE t <= ? AND chave <> ?)
      INSERT INTO pedidos_recentes (chave, t, numero) VALUES (?,?,?) ON CONFLICT (chave) DO UPDATE SET t=excluded.t, numero=excluded.numero`, t - REPETIDO_MS, chave, chave, t, d.numero);
    return d;
  });
}
const n0 = v => Number(v) || 0;
function criarDocumento(body, user) {
  const tipo = body.tipo;
  if (!['FT', 'FS', 'FR', 'ND', 'NC', 'PF'].includes(tipo)) throw new HttpError(400, 'Tipo de documento inválido');
  const linhas = Array.isArray(body.linhas) ? body.linhas.filter(l => l && l.descricao) : [];
  const corrige = tipo === 'NC' || tipo === 'ND';
  if (corrige) naoMedico(user, 'emitir notas de crédito ou de débito');
  limites({ linhas, notas: body.notas, origem: body.origem });
  const emitido = pedidoRepetido(user, body, ['doc', tipo, n0(body.paciente_id), n0(body.entidade_id), n0(body.ref_documento_id),
    linhas.map(l => [String(l.descricao), l.qtd == null || l.qtd === '' ? 1 : n0(l.qtd), n0(l.preco), n0(l.desconto_pct), n0(l.iva_id), n0(l.iva), n0(l.servico_id), n0(l.tratamento_id), String(l.dente ?? '')])]);
  const ligar = DEBITO.includes(tipo) && !user.formacao; // os documentos de formação não mexem nos tratamentos
  if (ligar) for (const l of linhas) if (l.tratamento_id) {
    const t = get(`SELECT t.paciente_id, d.numero, (SELECT numero FROM cheques_dentista WHERE id=t.cheque_id) cheque FROM tratamentos t LEFT JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' WHERE t.id=?`, l.tratamento_id);
    if (!t || Number(t.paciente_id) !== Number(body.paciente_id)) throw new HttpError(400, 'Tratamento não pertence a este paciente');
    if (t.numero) throw new HttpError(409, `"${l.descricao}" já está faturado (${t.numero}). Atualize a página.`);
    if (t.cheque) throw new HttpError(409, `"${l.descricao}" vai pelo cheque-dentista n.º ${t.cheque} (pago pelo SNS). Para o faturar ao paciente, retire-o primeiro do cheque.`);
  }
  return emitido(() => {
    const ls = linhas.map(l => linhaFiscal(l, !corrige));
    // FR (e FS paga no ato) sem pagamentos discriminados: um só, pelo total, no meio indicado
    const noAto = tipo === 'FR' || (tipo === 'FS' && body.pago_ato !== false && body.pago_ato !== 0);
    const pagamentos = Array.isArray(body.pagamentos) ? body.pagamentos
      : noAto ? [{ metodo: body.metodo, mecanismo: body.mecanismo, valor: r2(ls.reduce((a, l) => a + l.total, 0)) }].filter(p => p.valor > 0) : [];
    const docId = FISCAL.emitir({ tipo, paciente_id: body.paciente_id, entidade_id: body.entidade_id, faturar_entidade: body.faturar_entidade, nif: body.nif, medico_id: body.medico_id,
      data: body.data, data_prestacao: body.data_prestacao, notas: body.notas, origem: body.origem, ref_documento_id: body.ref_documento_id, ref_motivo: body.ref_motivo,
      linhas: ls, pagamentos, formacao: user.formacao, confirmar_relogio: body.confirmar_relogio }, user);
    const data = body.data || today();
    if (ligar) for (const l of linhas) if (l.tratamento_id) run("UPDATE tratamentos SET documento_id=?, estado=CASE WHEN estado='planeado' THEN 'realizado' ELSE estado END, data=COALESCE(data, ?) WHERE id=?", docId, data, l.tratamento_id);
    return docComLinhas(docId);
  });
}

function emAberto(pid) {
  return all(`SELECT d.id, d.tipo, d.numero, d.data, d.total, d.legado, COALESCE((SELECT SUM(valor) FROM pagamentos WHERE documento_id=d.id AND estado='ativo'),0) pago,
    COALESCE((SELECT SUM(total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) creditado
    FROM documentos d WHERE d.paciente_id=? AND d.estado='emitido' AND d.formacao=0 AND d.tipo IN ${SQL_DEB} ORDER BY d.data, d.id`, pid)
    .map(d => ({ ...d, em_divida: r2(d.total - d.pago - d.creditado) })).filter(d => d.em_divida > 0.004);
}

function criarRecibo(body, user) {
  const valor = r2(body.valor);
  if (!body.paciente_id) throw new HttpError(400, 'Escolha o paciente');
  if (!(valor > 0 && Number.isFinite(valor))) throw new HttpError(400, 'Valor inválido');
  limites({ notas: body.notas });
  const ids = (Array.isArray(body.documento_ids) ? body.documento_ids : body.documento_id ? [body.documento_id] : []).map(Number);
  const emitido = pedidoRepetido(user, body, ['recibo', n0(body.paciente_id), valor, [...ids].sort((a, b) => a - b), String(body.metodo ?? '')]);
  const abertos = emAberto(body.paciente_id).filter(d => ids.includes(d.id));
  const legados = abertos.filter(d => d.legado === 1);
  if (legados.length && legados.length < abertos.length) throw new HttpError(400, 'Os documentos anteriores à faturação certificada recebem-se num recibo à parte: escolha só esses, ou só os outros.');
  return emitido(() => {
    const linhas = [], pagamentos = [], meio = { metodo: body.metodo, mecanismo: body.mecanismo, notas: body.notas };
    let resto = valor;
    for (const d of abertos) {
      if (resto <= 0) break;
      const v = r2(Math.min(resto, d.em_divida)); resto = r2(resto - v);
      linhas.push({ descricao: `Liquidação ${d.numero} de ${d.data.split('-').reverse().join('/')}`, preco: v, ref_documento: d.numero });
      pagamentos.push({ ...meio, valor: v, documento_id: d.id });
    }
    // o recibo "por conta" acabou: dinheiro sem fatura é um adiantamento (fatura-recibo), que o SAF-T aceita
    if (resto > 0) throw new HttpError(400, abertos.length
      ? `O valor passa em ${resto.toFixed(2).replace('.', ',')} € o que está em dívida nos documentos escolhidos. Receba só o valor em dívida; o resto regista-se em "Receber adiantamento".`
      : 'Escolha o documento que está a ser pago. Dinheiro recebido sem fatura regista-se em "Receber adiantamento".');
    if (legados.length) return docComLinhas(reciboLegado(body, linhas, pagamentos, user));
    return docComLinhas(FISCAL.emitir({ tipo: 'RG', paciente_id: body.paciente_id, data: body.data, notas: body.notas, ref_documento_id: abertos.length === 1 ? abertos[0].id : null,
      linhas, pagamentos, formacao: user.formacao, confirmar_relogio: body.confirmar_relogio }, user));
  });
}
// Pagamento de documentos anteriores à certificação: recibo interno marcado como legado (sem série, assinatura nem ATCUD; fora do SAF-T).
// Um RG certificado não pode referir uma fatura que o SAF-T não leva.
function reciboLegado(body, linhas, pagamentos, user) {
  if (user.formacao) throw new HttpError(400, 'Em modo de formação não se registam pagamentos de documentos antigos');
  const data = today(), total = r2(linhas.reduce((a, l) => a + l.preco, 0));
  const id = insert('documentos', { tipo: 'RC', paciente_id: body.paciente_id, data, total_base: total, total_iva: 0, total, estado: 'emitido', notas: body.notas || null,
    user_id: user.id, legado: 1, system_entry_date: `${data}T${new Date().toTimeString().slice(0, 8)}`, ref_documento_id: pagamentos.length === 1 ? pagamentos[0].documento_id : null });
  const numero = `RC L${data.slice(0, 4)}/${id}`; // numeração interna (o id): não é uma série fiscal
  run('UPDATE documentos SET numero=? WHERE id=?', numero, id);
  for (const l of linhas) insert('documento_linhas', { documento_id: id, descricao: l.descricao, qtd: 1, preco: l.preco, total: l.preco, ref_documento: l.ref_documento });
  for (const p of pagamentos) insert('pagamentos', { paciente_id: body.paciente_id, documento_id: p.documento_id, recibo_id: id, data, valor: p.valor, metodo: String(p.metodo || 'Numerário').slice(0, 40), notas: p.notas || null });
  D.log(user.id, 'recibo de documento antigo', numero);
  return id;
}

function anularDocumento(id, user, motivo) {
  naoMedico(user, 'anular documentos');
  if (!['admin', 'rececao'].includes(user.perfil)) throw new HttpError(403, 'Só a receção e os administradores podem anular documentos.');
  tx(() => {
    FISCAL.anular(id, motivo, user);
    run("UPDATE tratamentos SET documento_id=NULL WHERE documento_id=? AND (SELECT tipo FROM documentos WHERE id=?) <> 'NC'", id, id);
    run("UPDATE orcamentos SET estado='anulado' WHERE documento_id=?", id);
  });
  return docComLinhas(id);
}

const escHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function docComLinhas(id) {
  const d = get(`SELECT d.*, p.nome paciente_nome, p.nif paciente_nif, p.morada paciente_morada, p.cod_postal paciente_cp, p.localidade paciente_localidade,
    p.numero paciente_numero, md.nome medico_nome, e.nome entidade_nome, u.nome user_nome,
    (SELECT COALESCE(SUM(valor),0) FROM pagamentos WHERE documento_id=d.id AND estado='ativo') x_pago,
    (SELECT COALESCE(SUM(total),0) FROM documentos WHERE ref_documento_id=d.id AND tipo='NC' AND estado='emitido') x_creditado,
    (SELECT numero FROM documentos WHERE id=d.ref_documento_id) x_ref_numero
    FROM documentos d LEFT JOIN pacientes p ON p.id=d.paciente_id LEFT JOIN medicos md ON md.id=d.medico_id LEFT JOIN entidades e ON e.id=d.entidade_id
    LEFT JOIN users u ON u.id=d.user_id WHERE d.id=?`, id);
  if (!d) throw new HttpError(404, 'Documento não encontrado');
  const { x_pago, x_creditado, x_ref_numero } = d; delete d.x_pago; delete d.x_creditado; delete d.x_ref_numero;
  d.linhas = all('SELECT * FROM documento_linhas WHERE documento_id=? ORDER BY id', id);
  d.pagamentos = all("SELECT * FROM pagamentos WHERE recibo_id=? OR documento_id=? ORDER BY id", id, id);
  d.tipo_nome = TIPOS_DOC[d.tipo] || d.tipo;
  d.pago = r2(x_pago);
  d.creditado = r2(x_creditado);
  d.em_divida = DEBITO.includes(d.tipo) && d.estado === 'emitido' ? r2(d.total - d.pago - d.creditado) : 0;
  d.ref_numero = d.ref_documento_id ? x_ref_numero ?? undefined : null;
  return d;
}

function saldoPaciente(pid) {
  const deb = get(`SELECT COALESCE(SUM(total),0) s FROM documentos WHERE paciente_id=? AND estado='emitido' AND formacao=0 AND tipo IN ${SQL_DEB}`, pid).s;
  const nc = get("SELECT COALESCE(SUM(total),0) s FROM documentos WHERE paciente_id=? AND estado='emitido' AND formacao=0 AND tipo='NC'", pid).s;
  const pag = get("SELECT COALESCE(SUM(valor),0) s FROM pagamentos WHERE paciente_id=? AND estado='ativo'", pid).s;
  return { faturado: r2(deb), creditos: r2(nc), pago: r2(pag), saldo: r2(deb - nc - pag) };
}

// saldo de todos os pacientes numa só consulta (mesmas contas que saldoPaciente)
function saldosPacientes(user) {
  const params = [], where = soMeus(user, 'p.id', [], params);
  return all(`SELECT p.id, p.numero, p.nome, p.telemovel, COALESCE(d.deb,0) deb, COALESCE(d.nc,0) nc, COALESCE(g.pag,0) pag FROM pacientes p
    LEFT JOIN (SELECT paciente_id, SUM(CASE WHEN tipo IN ${SQL_DEB} THEN total ELSE 0 END) deb, SUM(CASE WHEN tipo='NC' THEN total ELSE 0 END) nc
      FROM documentos WHERE estado='emitido' AND formacao=0 GROUP BY paciente_id) d ON d.paciente_id=p.id
    LEFT JOIN (SELECT paciente_id, SUM(valor) pag FROM pagamentos WHERE estado='ativo' GROUP BY paciente_id) g ON g.paciente_id=p.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.nome`, ...params).map(({ deb, nc, pag, ...p }) => ({ ...p, faturado: r2(deb), creditos: r2(nc), pago: r2(pag), saldo: r2(deb - nc - pag) }));
}

function contaCorrente(pid) {
  const mov = [];
  for (const d of all("SELECT * FROM documentos WHERE paciente_id=? AND formacao=0 ORDER BY data, id", pid)) {
    const ativo = d.estado === 'emitido';
    if (DEBITO.includes(d.tipo)) mov.push({ data: d.data, documento_id: d.id, numero: d.numero, tipo: d.tipo, descricao: TIPOS_DOC[d.tipo], debito: d.total, credito: 0, anulado: !ativo });
    if (d.tipo === 'NC') mov.push({ data: d.data, documento_id: d.id, numero: d.numero, tipo: d.tipo, descricao: 'Nota de Crédito', debito: 0, credito: d.total, anulado: !ativo });
    if (['FR', 'RC', 'RG', 'FS'].includes(d.tipo)) {
      const p = get('SELECT COALESCE(SUM(valor),0) v, MAX(metodo) metodo FROM pagamentos WHERE recibo_id=?', d.id);
      if (p.v > 0) mov.push({ data: d.data, documento_id: d.id, numero: d.numero, tipo: d.tipo, descricao: `Pagamento (${p.metodo || '-'})`, debito: 0, credito: p.v, anulado: !ativo });
    }
  }
  let saldo = 0;
  for (const m of mov) { if (!m.anulado) saldo = r2(saldo + m.debito - m.credito); m.saldo = saldo; }
  return { movimentos: mov, ...saldoPaciente(pid) };
}

// ---------- orçamentos ----------
function guardarOrcamento(id, body, user) {
  const linhas = Array.isArray(body.linhas) ? body.linhas.filter(l => l.descricao) : [];
  if (!body.paciente_id) throw new HttpError(400, 'Escolha o paciente');
  limites({ linhas, notas: body.notas });
  if (body.validade != null && body.validade !== '' && !FISCAL.dataValida(body.validade)) throw new HttpError(400, 'Validade inválida: escreva uma data (AAAA-MM-DD)');
  if (id) orcamentoRascunho(id);
  return tx(() => {
    let total = 0;
    for (const l of linhas) { const c = calcLinha(l); total += c.base + c.iva; }
    const o = pick(body, ['paciente_id', 'medico_id', 'data', 'validade', 'notas']); // o estado só muda por aceitar/recusar
    o.total = r2(total);
    if (!o.data) o.data = today();
    if (!FISCAL.dataValida(o.data)) throw new HttpError(400, 'Data inválida');
    if (!o.validade) o.validade = D.addDays(o.data, Number(D.getConfig().validade_orcamento_dias) || 90);
    if (id) { update('orcamentos', id, o); run('DELETE FROM orcamento_linhas WHERE orcamento_id=?', id); }
    else { id = insert('orcamentos', o); run('UPDATE orcamentos SET numero=? WHERE id=?', `Rascunho ${id}`, id); } // o número fiscal (OR …) só existe depois de emitido
    for (const l of linhas) {
      const c = calcLinha(l);
      insert('orcamento_linhas', { orcamento_id: id, servico_id: l.servico_id || null, tratamento_id: l.tratamento_id || null, descricao: l.descricao, dente: l.dente || null,
        qtd: c.qtd, preco: c.preco, desconto_pct: c.desc, iva: c.ivaPct, iva_id: c.ivaId });
      if (l.tratamento_id) run('UPDATE tratamentos SET orcamento_id=? WHERE id=? AND paciente_id=? AND documento_id IS NULL', id, l.tratamento_id, o.paciente_id); // só tratamentos deste paciente
    }
    D.log(user.id, 'guardar orçamento', `id=${id}`);
    return orcamentoCompleto(id);
  });
}
function orcamentoCompleto(id) {
  const o = get(`SELECT o.*, p.nome paciente_nome, p.nif paciente_nif, p.numero paciente_numero, p.morada paciente_morada, p.cod_postal paciente_cp,
    p.localidade paciente_localidade, md.nome medico_nome FROM orcamentos o LEFT JOIN pacientes p ON p.id=o.paciente_id
    LEFT JOIN medicos md ON md.id=o.medico_id WHERE o.id=?`, id);
  if (!o) throw new HttpError(404, 'Orçamento não encontrado');
  o.linhas = all('SELECT * FROM orcamento_linhas WHERE orcamento_id=? ORDER BY id', id);
  return o;
}
// aceite ou recusado é final: voltar a aceitar duplicaria os tratamentos
function orcamentoAberto(id) {
  const o = orcamentoCompleto(id);
  if (o.estado !== 'aberto') throw new HttpError(409, `O orçamento já está ${o.estado}`);
  return o;
}
// emitido (assinado como OR) é imutável: alterar = anular e criar outro
function orcamentoRascunho(id) {
  const o = orcamentoAberto(id);
  if (o.documento_id) throw new HttpError(409, `O orçamento ${o.numero} já foi emitido e não se altera. Anule-o e crie outro.`);
  return o;
}
function emitirOrcamento(id, body, user) {
  const o = orcamentoRascunho(id);
  return tx(() => {
    const docId = FISCAL.emitir({ tipo: 'OR', paciente_id: o.paciente_id, medico_id: o.medico_id, notas: o.notas, linhas: o.linhas.map(linhaFiscal),
      formacao: user.formacao, confirmar_relogio: body.confirmar_relogio }, user);
    const d = get('SELECT numero, data FROM documentos WHERE id=?', docId);
    run('UPDATE orcamentos SET documento_id=?, numero=?, data=? WHERE id=?', docId, d.numero, d.data, id); // a data do documento é a da emissão
    return orcamentoCompleto(id);
  });
}
function aceitarOrcamento(id, user) {
  const o = orcamentoAberto(id);
  // cada unidade vira um tratamento planeado: no máximo um por dente
  if (o.linhas.some(l => Math.round(l.qtd) > 32)) throw new HttpError(400, 'Quantidade acima de 32 numa linha: divida-a antes de aceitar o orçamento');
  tx(() => {
    run("UPDATE orcamentos SET estado='aceite' WHERE id=?", id);
    for (const l of o.linhas) {
      // linha criada a partir de um tratamento já planeado: liga-o ao orçamento em vez de duplicar
      const t = l.tratamento_id && get('SELECT id, documento_id FROM tratamentos WHERE id=? AND paciente_id=?', l.tratamento_id, o.paciente_id);
      if (t && t.documento_id) continue; // já faturado: não volta a planear
      if (t) { run('UPDATE tratamentos SET orcamento_id=?, preco=?, desconto_pct=?, iva=? WHERE id=?', id, l.preco, l.desconto_pct, l.iva, t.id); continue; }
      const n = Math.max(1, Math.round(l.qtd));
      for (let i = 0; i < n; i++) insert('tratamentos', { paciente_id: o.paciente_id, medico_id: o.medico_id, servico_id: l.servico_id, descricao: l.descricao,
        dente: l.dente, estado: 'planeado', preco: l.preco, desconto_pct: l.desconto_pct, iva: l.iva, orcamento_id: id });
    }
    CLINICO.orcamentoAceite(id, o.paciente_id, user); // orçamento feito a partir de uma alternativa do plano: aceitá-lo aceita-a
  });
  D.log(user.id, 'aceitar orçamento', o.numero);
  return orcamentoCompleto(id);
}

// ---------- stocks ----------
const SINAL = "CASE WHEN tipo IN ('entrada','ajuste+','transf_entrada') THEN qtd WHEN tipo IN ('saida','ajuste-','transf_saida') THEN -qtd ELSE qtd END";
function existencias(q) {
  const arm = q.get('armazem_id') ? Number(q.get('armazem_id')) : null;
  if (arm !== null && !Number.isInteger(arm)) throw new HttpError(400, 'armazem_id inválido');
  const armFilter = arm !== null ? 'AND m.armazem_id = ?' : '';
  const rows = all(`SELECT p.*, COALESCE((SELECT SUM(${SINAL}) FROM movimentos_stock m WHERE m.produto_id=p.id ${armFilter}),0) qtd,
    (SELECT MIN(validade) FROM (SELECT lote, validade, SUM(${SINAL}) s FROM movimentos_stock m WHERE m.produto_id=p.id AND validade IS NOT NULL ${armFilter} GROUP BY lote, validade HAVING SUM(${SINAL}) > 0) x) prox_validade
    FROM produtos p WHERE p.ativo=1 ORDER BY p.nome`, ...(arm !== null ? [arm, arm] : []));
  const lim = D.addDays(today(), 60);
  for (const r of rows) {
    r.qtd = r2(r.qtd);
    r.alertas = [];
    if (r.qtd < 0) r.alertas.push('negativo');
    else if (r.qtd < r.stock_min) r.alertas.push('minimo');
    else if (r.qtd < r.stock_ideal) r.alertas.push('ideal');
    if (r.prox_validade && r.prox_validade <= lim) r.alertas.push('validade');
  }
  return rows;
}
function lotes(pid) {
  return all(`SELECT m.lote, m.validade, a.nome armazem, m.armazem_id, SUM(${SINAL}) qtd FROM movimentos_stock m LEFT JOIN armazens a ON a.id=m.armazem_id
    WHERE m.produto_id=? GROUP BY m.lote, m.validade, m.armazem_id, a.nome HAVING SUM(${SINAL}) != 0 ORDER BY m.validade`, pid);
}

// ---------- estatísticas ----------
// Quem vê o quê: admin e receção veem a clínica toda ('clinica'); o médico só os seus números — as suas consultas e os seus atos — e nenhum
// total da clínica ('medico'); os outros perfis (assistente) veem a atividade sem valores em euros ('atividade').
const ambitoDe = u => ['admin', 'rececao'].includes(u.perfil) ? 'clinica' : restrito(u) ? 'medico' : 'atividade';
// faturação por ato: o médico do tratamento faturado; sem tratamento, o do documento
const SQL_ATOS = `FROM documento_linhas l JOIN documentos d ON d.id=l.documento_id LEFT JOIN tratamentos t ON t.id=l.tratamento_id
  LEFT JOIN medicos md ON md.id=COALESCE(t.medico_id, d.medico_id)
  WHERE d.estado='emitido' AND d.formacao=0 AND d.tipo IN ${SQL_FAT}`, SQL_ATO = "CASE WHEN d.tipo='NC' THEN -l.total ELSE l.total END", SQL_MED_ATO = 'COALESCE(t.medico_id, d.medico_id)';
function estatisticas(q, user) {
  const de = q.get('de') || today().slice(0, 8) + '01';
  const ate = q.get('ate') || today();
  const ateFim = ate + 'T23:59';
  const ambito = ambitoDe(user), medico = ambito === 'medico', clinica = ambito === 'clinica';
  const pm = medico ? [user.medico_id ?? -1] : [], so = col => medico ? ` AND ${col}=?` : ''; // o médico sem medico_id não vê nada
  const porEstado = all(`SELECT e.nome, e.cor, COUNT(*) n FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.inicio BETWEEN ? AND ?${so('m.medico_id')} GROUP BY e.id ORDER BY e.ordem`, de, ateFim, ...pm);
  const porMedico = all(`SELECT md.nome, COUNT(*) n,
    SUM(CASE WHEN e.categoria='REALIZADAS' THEN 1 ELSE 0 END) realizadas, SUM(CASE WHEN e.categoria='FALTAS' THEN 1 ELSE 0 END) faltas
    FROM marcacoes m JOIN medicos md ON md.id=m.medico_id LEFT JOIN estados e ON e.id=m.estado_id WHERE m.inicio BETWEEN ? AND ?${so('m.medico_id')} GROUP BY md.id ORDER BY n DESC`, de, ateFim, ...pm);
  const fatMedico = ambito === 'atividade' ? [] : all(`SELECT COALESCE(md.nome,'(sem médico)') nome, md.cor, md.comissao_pct, ROUND(SUM(c.valor),2) total
    FROM (${SQL_COMISSAO}) c LEFT JOIN medicos md ON md.id=c.medico_id WHERE c.data BETWEEN ? AND ?${so('c.medico_id')} GROUP BY md.id ORDER BY total DESC`, de, ate, ...pm);
  for (const f of fatMedico) f.comissao = r2(f.total * (f.comissao_pct || 0) / 100);
  const fatMes = clinica ? all(`SELECT substr(data,1,7) mes, ROUND(SUM(CASE WHEN tipo='NC' THEN -total ELSE total END),2) total FROM documentos
    WHERE estado='emitido' AND formacao=0 AND tipo IN ${SQL_FAT} AND data BETWEEN ? AND ? GROUP BY mes ORDER BY mes`, de, ate)
    : medico ? all(`SELECT substr(d.data,1,7) mes, ROUND(SUM(${SQL_ATO}),2) total ${SQL_ATOS} AND d.data BETWEEN ? AND ? AND ${SQL_MED_ATO}=? GROUP BY mes ORDER BY mes`, de, ate, ...pm) : [];
  const recebMetodo = clinica ? all(`SELECT COALESCE(metodo,'-') metodo, ROUND(SUM(valor),2) total FROM pagamentos WHERE estado='ativo' AND data BETWEEN ? AND ? GROUP BY metodo ORDER BY total DESC`, de, ate) : [];
  const topServicos = all(`SELECT COALESCE(s.nome, t.descricao) nome, COUNT(*) n, ROUND(SUM(t.preco*(1-COALESCE(t.desconto_pct,0)/100.0)),2) valor FROM tratamentos t LEFT JOIN servicos s ON s.id=t.servico_id
    WHERE t.estado='realizado' AND t.data BETWEEN ? AND ?${so('t.medico_id')} GROUP BY COALESCE(s.nome, t.descricao) ORDER BY n DESC LIMIT 10`, de, ate, ...pm);
  if (ambito === 'atividade') for (const t of topServicos) delete t.valor;
  const pn = [de, ate], meus = soMeus(user, 'p.id', [], pn).map(w => ' AND ' + w).join(''); // novos pacientes: para o médico, só os que lhe estão atribuídos
  const novos = get(`SELECT COUNT(*) n FROM pacientes p WHERE substr(p.criado_em,1,10) BETWEEN ? AND ?${meus}`, ...pn).n;
  const razoes = all(`SELECT r.descricao nome, COUNT(*) n FROM pacientes p JOIN razoes_visita r ON r.id=p.razao_visita_id WHERE substr(p.criado_em,1,10) BETWEEN ? AND ?${meus} GROUP BY r.id ORDER BY n DESC`, ...pn);
  const totalMarc = porEstado.reduce((a, b) => a + b.n, 0);
  const faltas = all(`SELECT COUNT(*) n FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE e.categoria='FALTAS' AND m.inicio BETWEEN ? AND ?${so('m.medico_id')}`, de, ateFim, ...pm)[0].n;
  // em euros: a clínica toda só para admin/receção; o médico leva o total dos seus atos; os outros perfis nenhum valor
  const faturado = ambito === 'atividade' ? undefined : r2(fatMes.reduce((a, b) => a + b.total, 0));
  const recebido = clinica ? r2(recebMetodo.reduce((a, b) => a + b.total, 0)) : undefined;
  const emDivida = !clinica || q.get('sem_divida') === '1' ? undefined : r2(saldosPacientes().reduce((a, p) => a + (p.saldo > 0 ? p.saldo : 0), 0));
  return { de, ate, ambito, porEstado, porMedico, fatMedico, fatMes, recebMetodo, topServicos, razoes,
    kpi: { marcacoes: totalMarc, faltas, taxaFaltas: totalMarc ? r2(faltas * 100 / totalMarc) : 0, novos, faturado, recebido, emDivida } };
}

// ---------- SMS ----------
const SEGREDOS = D.SEGREDOS_CFG; // smtp_password, sms_token: cifrados em repouso (db.js) e nunca devolvidos por nenhuma rota (só a máscara)
const MASCARA = '••••••••';
// quem não é administrador não recebe a configuração dos fornecedores de e-mail e SMS (utilizador, conta, URL da API — que pode trazer uma
// chave); ficam o servidor e o remetente do e-mail, com que os ecrãs sabem se há envio por e-mail
function cfgPublica(user) {
  const c = D.getConfig();
  for (const k of SEGREDOS) if (c[k]) c[k] = MASCARA;
  delete c.links_segredo;
  for (const k of Object.keys(c)) if (/^(rede_|dados_|rls_)/.test(k)) delete c[k]; // só em Configuração › Segurança
  c.sessao_inativa_min = String(SEG.minutosInativo(c));
  if (!isAdmin(user)) for (const k of Object.keys(c)) if (/^(smtp_|sms_)/.test(k) && k !== 'smtp_host' && k !== 'smtp_de') delete c[k];
  return c;
}
const { emailConfigurado, smsConfigurado } = COM;

// endereço com que o pedido chegou (https://host): serve as ligações das mensagens quando a config url_publica está vazia
function baseDe(req) {
  const host = String((TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '').split(',')[0].trim();
  const https_ = HTTPS || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  return /^[\w.-]+(:\d+)?$/.test(host) ? `${https_ ? 'https' : 'http'}://${host}` : '';
}
// o endereço de quem pede (atrás de um proxy de confiança, o que o proxy acrescentou): chave dos limites das páginas públicas
// Em IPv6 conta a rede /64 (um só assinante tem 2^64 endereços: com o endereço inteiro, cada pedido vinha de um "posto" novo e os limites
// não limitavam nada); um IPv4 mapeado (::ffff:a.b.c.d) é o IPv4.
function redeDe(ip) {
  const s = String(ip || '').trim().replace(/%.*$/, ''), v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (v4) return v4[1];
  if (!net.isIPv6(s)) return s.slice(0, 100);
  const [a, b = ''] = s.toLowerCase().split('::'), ini = a ? a.split(':') : [], fim = b ? b.split(':') : [];
  const grupos = s.includes('::') ? [...ini, ...Array(Math.max(0, 8 - ini.length - fim.length)).fill('0'), ...fim] : ini;
  return grupos.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
const ipCru = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress;
const ipDe = req => redeDe(ipCru(req));
const eHttps = req => HTTPS || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
// pedidos que alteram dados vindos de outra origem são recusados (defesa contra CSRF além do SameSite do cookie)
function origemOk(req) {
  if (!req.headers.origin) return true;
  let host; try { host = new URL(req.headers.origin).host; } catch { host = null; }
  return host === String((TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '').split(',')[0].trim(); // atrás de um proxy, o Host original
}
// Área do paciente (/portal): sessão e rotas próprias, fora de /api (portal.js)
const PORTAL = require('./portal').ligar({ guardarMarcacao, feriadosAno, baseDe, ipDe, origemOk, readBody, TABLES,
  seguro: req => HTTPS || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') });

const CONSENT = require('./consentimentos').ligar({ orcamentoCompleto, aceitarOrcamento, TABLES });

// envio manual (ecrãs Agenda e Comunicação). canais: ['sms','email']; enviar=false apenas prepara (para copiar/abrir no telemóvel)
const enviarMensagens = (body, user, base) => COM.enviarA({ modelo_id: body.modelo_id ?? 0, canais: body.canais, marcacao_ids: body.marcacao_ids, paciente_ids: body.paciente_ids, enviar: body.enviar, origem: 'manual', user, base });

// mensagens automáticas (lembretes, faltas, aniversários, revisões, pós-consulta): a cada 5 minutos no processo permanente (setInterval) ou
// pelo cron do alojamento (GET /api/cron/lembretes). As regras estão em comunicacao.js. → número de lembretes enviados nesta execução
const AUTO = require('./automacoes').ligar({ guardarMarcacao, baseDe, feriadosAno }); // chamadas de retorno, vaga → lista de espera, pedido de avaliação
const lembretesAutomaticos = async opcoes => (await AUTO.automaticos(opcoes)).lembretes;

// ---------- tarefas agendadas pelo alojamento (modo remoto: não há processo permanente para os setInterval) ----------
// GET /api/cron/lembretes e GET /api/cron/diario, com Authorization: Bearer <CRON_SECRET> (é o que o cron da Vercel envia). Sem sessão: a rota
// é pública na rede, por isso sem CRON_SECRET (ou com um segredo curto) fica desligada, e a comparação é em tempo constante.
function exigirCron(req) {
  const segredo = process.env.CRON_SECRET || '';
  if (segredo.length < 16) throw new HttpError(503, 'Tarefas agendadas desligadas: defina CRON_SECRET (pelo menos 16 caracteres) nas variáveis de ambiente');
  const h = v => crypto.createHash('sha256').update(String(v)).digest(); // resumos do mesmo tamanho: o timingSafeEqual não revela o comprimento
  if (!crypto.timingSafeEqual(h(req.headers.authorization || ''), h('Bearer ' + segredo))) throw new HttpError(401, 'Não autorizado');
}
async function cron(req, tarefa) {
  if (req.method !== 'GET') throw new HttpError(405, 'Método não suportado');
  exigirCron(req);
  DEMOFAT.continuar(12000);
  // diario: o cron pode correr uma só vez por dia (janela do lembrete até ao fim do dia); 22 s de envios, que o pedido tem 30
  if (tarefa === 'lembretes') return { ok: true, ...await AUTO.automaticos({ diario: true, prazo: Date.now() + 22e3 }) };
  if (tarefa === 'diario') { // repetir não faz mal: verificar é idempotente e as limpezas só apagam o que já expirou
    const v = FISCAL.verificar({ completo: false }), t = Date.now();
    const cifrados = D.cifrarPendentes({ ms: 6000 });
    run("DELETE FROM acessos_fichas WHERE dia < substr(agora('-730 days'),1,10)"); // dois anos
    return { ok: true, cifrados, integridade: { ok: v.ok, verificados: v.verificados, problemas: v.problemas.length, bloqueada: v.bloqueada }, cheques: CHEQUE.atualizar(),
      sessoes_expiradas: run("DELETE FROM sessions WHERE criado_em <= agora('-12 hours')").changes,
      tentativas_expiradas: run('DELETE FROM tentativas_login WHERE t < ?', t - JANELA_CONTA).changes + run('DELETE FROM pedidos_recentes WHERE t < ?', t - 60e3).changes };
  }
  throw new HttpError(404, 'Rota não encontrada');
}

// ---------- backup ----------
const setCfg = (k, v) => run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', k, String(v));
// ZIP com clinica.sql (os dados das tabelas, D.exportar) e os ficheiros da tabela `ficheiros` com o caminho que têm: anexos/…, fiscal/chave-privada.pem
// (a chave de assinatura: sem ela a cópia não serve) e logo.png. A testemunha das séries (fiscal/estado.json, só no modo local) nunca vai:
// é por ficar no disco que denuncia a reposição de uma cópia antiga. Repor: descompactar na pasta de dados de uma instalação local nova.
// parte: null (tudo), 'dados' (clinica.sql, chave e logótipo) ou 'anexos' (os anexos da página `pagina`); antes(): corre com a cópia pronta,
// imediatamente antes de escrever (os cabeçalhos da resposta só saem quando já não há erro por dar)
const PREFIXO_ANEXOS = 'anexos/';
// No modo remoto a resposta de uma função não passa de ~4,5 MB (Vercel): acima de RESPOSTA_MAX a cópia descarrega-se em partes,
// cada uma com PAGINA_COPIA bytes de anexos no máximo (um anexo maior do que isso vai sozinho na sua parte).
const RESPOSTA_MAX = 4e6, PAGINA_COPIA = 3.5e6;
function paginasDeAnexos() {
  const paginas = [];
  let soma = 0;
  for (const f of D.listarFicheiros(PREFIXO_ANEXOS)) {
    if (!paginas.length || soma + f.tamanho_cru > PAGINA_COPIA) { paginas.push([]); soma = 0; }
    paginas.at(-1).push(f); soma += f.tamanho_cru;
  }
  return paginas;
}
const partesDaCopia = () => [{ nome: 'Dados, chave de assinatura e logótipo', url: '/api/backup?parte=dados' },
  ...paginasDeAnexos().map((p, i, t) => ({ nome: `Anexos (parte ${i + 1} de ${t.length})`, url: `/api/backup?parte=anexos&pagina=${i + 1}` }))];
async function escreverCopia(out, antes, { parte = null, pagina = 1, limite = Infinity } = {}) {
  // clinica.sql passa por um ficheiro temporário do sistema (só legível pelo dono, nome aleatório: dois backups em simultâneo não colidem), apagado no fim;
  // os ficheiros da base de dados leem-se um de cada vez, à medida que o ZIP é escrito
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-backup-'));
  try {
    const entradas = [], daBD = f => ({ nome: f.caminho, tamanho: f.tamanho_cru, ler: () => D.lerFicheiroCru(f.caminho) });
    if (parte !== 'anexos') {
      const sql = path.join(tmp, 'clinica.sql');
      D.exportar(sql);
      let dados = { nome: 'clinica.sql', ficheiro: sql };
      if (D.remoto) { // o texto do SQL encolhe várias vezes: vai comprimido dentro do ZIP para caber no limite de resposta do alojamento
        const txt = fs.readFileSync(sql), comp = zlib.deflateRawSync(txt);
        dados = { nome: 'clinica.sql', tamanho: comp.length, ler: () => comp, deflate: { crc: zlib.crc32(txt), tamanho: txt.length } };
      }
      // a chave dos dados cifrados desta instalação: sem ela a cópia não se lia noutro computador. Com SEGREDO_APP não vai: quem repõe tem de a ter
      if (D.FICHEIRO_CHAVE) { const k = fs.readFileSync(D.FICHEIRO_CHAVE); entradas.push({ nome: 'segredo-app.key', tamanho: k.length, ler: () => k }); }
      entradas.push(dados, ...D.listarFicheiros().filter(f => !f.caminho.startsWith(PREFIXO_ANEXOS)).map(daBD));
    }
    if (parte === 'anexos') {
      const p = paginasDeAnexos()[pagina - 1];
      if (!p) throw new HttpError(404, 'Essa parte da cópia não existe: abra outra vez a página das cópias de segurança');
      entradas.push(...p.map(daBD));
    } else if (parte == null) entradas.push(...D.listarFicheiros(PREFIXO_ANEXOS).map(daBD));
    ZIP.verificar(entradas);
    if (ZIP.tamanho(entradas) > limite) {
      const mb = (ZIP.tamanho(entradas) / 1e6).toFixed(1).replace('.', ',');
      throw Object.assign(new HttpError(413, parte ? `Esta parte da cópia tem ${mb} MB e este alojamento só deixa descarregar cerca de 4 MB de cada vez. Use a exportação do fornecedor da base de dados.`
        : `A cópia completa tem ${mb} MB e este alojamento só deixa descarregar cerca de 4 MB de cada vez: descarregue-a em partes (os dados e, à parte, os anexos).`),
      { codigo: 'copia_em_partes', extra: parte ? undefined : { partes: partesDaCopia() } });
    }
    antes?.();
    return await ZIP.escrever(out, entradas);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
// cópia pedida pelo administrador: é a única que sai do computador, por isso é a data dela que conta para o aviso dos 7 dias
async function backup(res, q) {
  const parte = q.get('parte'), pagina = Number(q.get('pagina') || 1);
  if (parte != null && !['dados', 'anexos'].includes(parte)) throw new HttpError(400, 'Parte da cópia inválida (dados ou anexos)');
  try {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + (parte ? `-${parte}${parte === 'anexos' ? '-' + pagina : ''}` : '');
    await escreverCopia(res, () => res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="clinica-backup-${stamp}.zip"` }), { parte, pagina, limite: D.remoto ? RESPOSTA_MAX : Infinity });
    if (parte !== 'anexos') setCfg('backup_descarregado_em', agora()); // em partes: conta a dos dados
    return true;
  } catch (e) {
    if (!res.headersSent) throw e; // ainda dá para responder com o erro normal
    console.error('backup:', e.message); res.destroy(); return false;
  }
}
// Cópia automática: uma por dia em data/copias/ (o mesmo ZIP da cópia manual), ficam as últimas 14. Fica no mesmo disco:
// protege de um engano ou de uma base de dados estragada, não de uma avaria do disco (para isso é a cópia descarregada).
// Só no modo local: no remoto não há disco, e as cópias automáticas são as do fornecedor da base de dados.
const DIR_COPIAS = path.join(D.DATA_DIR, 'copias'), MAX_COPIAS = 14, RE_COPIA = /^clinica-copia-(\d{4}-\d\d-\d\d)\.zip$/;
const copiasLocais = () => { if (D.remoto) return []; try { return fs.readdirSync(DIR_COPIAS).filter(f => RE_COPIA.test(f)).sort(); } catch { return []; } };
let copiaEmCurso = false;
// → caminho da cópia feita, ou null se a de hoje já existe (ou não foi possível: fica no log do servidor e tenta-se na hora seguinte)
async function copiaAutomatica(dia = today()) {
  const destino = path.join(DIR_COPIAS, `clinica-copia-${dia}.zip`);
  if (D.remoto || copiaEmCurso || fs.existsSync(destino)) return null;
  copiaEmCurso = true;
  try {
    fs.mkdirSync(DIR_COPIAS, { recursive: true, mode: 0o700 });
    await escreverCopia(fs.createWriteStream(destino + '.tmp', { mode: 0o600 }));
    fs.renameSync(destino + '.tmp', destino); // só fica com o nome final depois de completa
    for (const f of copiasLocais().slice(0, -MAX_COPIAS)) fs.rmSync(path.join(DIR_COPIAS, f), { force: true });
    D.log(null, 'cópia automática', path.basename(destino));
    return destino;
  } catch (e) { console.error('cópia automática:', e.message); fs.rmSync(destino + '.tmp', { force: true }); return null; }
  finally { copiaEmCurso = false; }
}
function estadoCopias() {
  const c = D.getConfig(), locais = copiasLocais();
  const e = { descarregada_em: c.backup_descarregado_em || null, automatica_em: locais.length ? RE_COPIA.exec(locais.at(-1))[1] : null, automaticas: locais.length, max: MAX_COPIAS, pasta: DIR_COPIAS };
  if (!D.remoto) return e;
  // a cópia completa cabe numa resposta? (os dados contam-se por alto: o clinica.sql só se sabe quanto pesa depois de exportado)
  const anexos = D.listarFicheiros(PREFIXO_ANEXOS).reduce((s, f) => s + f.tamanho, 0);
  return { ...e, pasta: null, remoto: true, partes: anexos > PAGINA_COPIA ? partesDaCopia() : null,
    nota: 'Neste alojamento a aplicação não guarda cópias automáticas: as cópias contínuas são as do fornecedor da base de dados. Descarregue aqui, com regularidade, uma cópia para guardar fora dele.' };
}

// ---------- logótipo dos documentos ----------
const LOGO_MAX = 300e3, PNG_ASSINATURA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// PNG a sério: assinatura, primeiro bloco IHDR com dimensões plausíveis e último bloco IEND (ficheiro inteiro). O conteúdo nunca é interpretado no servidor.
function validarPng(buf) {
  const msg = 'O logótipo tem de ser uma imagem PNG (até 300 KB). Exporte-o como PNG e tente outra vez.';
  if (!Buffer.isBuffer(buf) || buf.length < 57 || !buf.subarray(0, 8).equals(PNG_ASSINATURA) || buf.toString('latin1', 12, 16) !== 'IHDR' || buf.toString('latin1', buf.length - 8, buf.length - 4) !== 'IEND') throw new HttpError(400, msg);
  const larg = buf.readUInt32BE(16), alt = buf.readUInt32BE(20);
  if (!(larg >= 1 && larg <= 4000 && alt >= 1 && alt <= 4000)) throw new HttpError(400, 'O logótipo tem dimensões inválidas: use uma imagem até 4000 × 4000 píxeis.');
}
async function logotipo(m, req, res, user) {
  if (m === 'GET') { // o que os documentos levam: o da clínica ou, sem ele, o que vem com a aplicação
    const l = IMP.logotipo();
    if (!l) throw new HttpError(404, 'Sem logótipo');
    send(res, 200, l.dados, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Logotipo': l.proprio ? 'proprio' : 'fabrica' });
    return undefined;
  }
  requireAdmin(user);
  if (m === 'PUT') {
    let buf; try { buf = await readBody(req, res, LOGO_MAX, true); } catch (e) { if (e.status === 413) e.message = 'O logótipo tem de ter no máximo 300 KB. Reduza a imagem e tente outra vez.'; throw e; }
    validarPng(buf);
    D.gravarFicheiro(IMP.C_LOGO, buf, 'image/png');
    D.log(user.id, 'logótipo dos documentos', `carregado (${buf.length} bytes)`);
    return { ok: true, proprio: true };
  }
  if (m === 'DELETE') { D.apagarFicheiro(IMP.C_LOGO); D.log(user.id, 'logótipo dos documentos', 'removido'); return { ok: true, proprio: false }; }
  throw new HttpError(405, 'Método não suportado');
}

// ---------- listagens ----------
function listagem(tipo, q, user) {
  // o médico só vê as suas linhas (filtro de médico sempre o dele) e só de pacientes que lhe estão atribuídos (soMeus em cada listagem)
  if (restrito(user)) q.set('medico_id', user.medico_id ?? -1);
  const de = q.get('de') || today().slice(0, 8) + '01', ate = q.get('ate') || today(), ateF = ate + 'T23:59';
  const f = k => q.get(k) || null;
  // listagens que percorrem todos os dias/marcações: a base de dados é síncrona e um intervalo enorme prende todos os postos
  const ateUmAno = () => { if (!((Date.parse(ate) - Date.parse(de)) / 864e5 <= 366)) throw new HttpError(400, 'Escolha um intervalo de datas válido, até 1 ano'); };
  const M = 'money', D_ = 'date', DT = 'dt', N = 'num';
  // ids vêm da query como texto: passa-os a número (uma expressão como COALESCE não tem afinidade e '3' ≠ 3)
  const filtro = (where, params, col, key) => { if (f(key)) { where.push(`${col} = ?`); params.push(key.endsWith('_id') ? Number(f(key)) : f(key)); } };
  const AG = `SELECT m.*, p.nome paciente_nome, p.numero paciente_numero, p.telemovel, md.nome medico_nome, s.nome servico_nome, e.nome estado_nome,
    e.categoria, en.nome entidade_nome, u.nome criado_por_nome, g.nome gabinete_nome FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id
    LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id
    LEFT JOIN entidades en ON en.id=p.entidade_id LEFT JOIN users u ON u.id=m.criado_por LEFT JOIN gabinetes g ON g.id=m.gabinete_id`;
  const agCols = [{ k: 'inicio', h: 'Data/hora', t: DT }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'telemovel', h: 'Telemóvel' },
    { k: 'medico_nome', h: 'Médico' }, { k: 'servico_nome', h: 'Serviço' }, { k: 'gabinete_nome', h: 'Gabinete' }, { k: 'estado_nome', h: 'Estado' }];
  switch (tipo) {
    case 'ofertas': case 'por-cobrar': case 'faturar-entidade': return COBRANCA.listagem(tipo, q, user); // relatório mensal de ofertas; atos feitos sem fatura; comparticipações por faturar
    case 'agenda': {
      ateUmAno();
      const por = f('por') || 'medico';
      const where = ['m.inicio BETWEEN ? AND ?']; const params = [de, ateF];
      filtro(where, params, 'm.medico_id', 'medico_id'); filtro(where, params, 'p.entidade_id', 'entidade_id');
      filtro(where, params, 'm.criado_por', 'user_id'); filtro(where, params, 'm.paciente_id', 'paciente_id'); soMeus(user, 'm.paciente_id', where, params);
      const grupo = { medico: 'medico_nome', entidade: 'entidade_nome', utilizador: 'criado_por_nome', paciente: 'paciente_nome' }[por] || 'medico_nome';
      const rows = all(`${AG} WHERE ${where.join(' AND ')} ORDER BY ${grupo === 'paciente_nome' ? 'p.nome' : grupo}, m.inicio`, ...params);
      for (const r of rows) { r.entidade_nome ||= 'Particular'; r.criado_por_nome ||= '-'; }
      return { titulo: 'Marcações por ' + { medico: 'médico', entidade: 'entidade', utilizador: 'utilizador', paciente: 'paciente' }[por], grupo,
        cols: [...agCols, { k: 'entidade_nome', h: 'Entidade' }, { k: 'criado_por_nome', h: 'Marcado por' }], rows };
    }
    case 'confirmar': {
      ateUmAno();
      const where = ['m.inicio BETWEEN ? AND ?', "e.nome IN ('Marcada','A Confirmar')"], params = [de, ateF]; filtro(where, params, 'm.medico_id', 'medico_id'); soMeus(user, 'm.paciente_id', where, params);
      const rows = all(`${AG} WHERE ${where.join(' AND ')} ORDER BY m.inicio`, ...params);
      return { titulo: 'Consultas por confirmar', cols: agCols, rows };
    }
    case 'pedidos-desmarcacao': { // o paciente respondeu "não posso ir" pela ligação da mensagem: a receção liga e remarca (ou desmarca)
      const where = ['m.desmarcar_em IS NOT NULL', 'm.inicio > ?', "COALESCE(e.categoria,'OUTRAS') = 'OUTRAS'"], params = [agora().replace(' ', 'T')]; filtro(where, params, 'm.medico_id', 'medico_id'); soMeus(user, 'm.paciente_id', where, params);
      const rows = all(`${AG} WHERE ${where.join(' AND ')} ORDER BY m.inicio`, ...params);
      return { titulo: 'Pedidos de desmarcação', cols: [...agCols.slice(0, 4), { k: 'desmarcar_motivo', h: 'Motivo' }, { k: 'desmarcar_em', h: 'Pedido em' }], rows };
    }
    case 'remarcacoes': {
      const where = ['m.inicio BETWEEN ? AND ?', "(m.remarcacoes > 0 OR e.categoria='INATIVAS')"], params = [de, ateF]; filtro(where, params, 'm.medico_id', 'medico_id'); soMeus(user, 'm.paciente_id', where, params);
      const rows = all(`${AG} WHERE ${where.join(' AND ')} ORDER BY m.inicio`, ...params);
      return { titulo: 'Remarcações e desmarcações', cols: [...agCols, { k: 'remarcacoes', h: 'N.º remarcações', t: N }, { k: 'notas', h: 'Notas' }], rows };
    }
    case 'faltas': {
      const where = ['m.inicio BETWEEN ? AND ?', "e.categoria='FALTAS'"], params = [de, ateF]; filtro(where, params, 'm.medico_id', 'medico_id'); soMeus(user, 'm.paciente_id', where, params);
      const rows = all(`${AG} WHERE ${where.join(' AND ')} ORDER BY m.inicio`, ...params);
      return { titulo: 'Faltas', cols: agCols, rows };
    }
    case 'ocupacao': {
      const cfg = D.getConfig();
      const aberto = minutos(cfg.agenda_fim || '20:00') - minutos(cfg.agenda_inicio || '08:00');
      const dias = (cfg.agenda_dias || '1,2,3,4,5').split(',').map(Number);
      ateUmAno();
      const meds = all('SELECT id, nome FROM medicos WHERE ativo=1 ORDER BY nome').filter(m => !f('medico_id') || String(m.id) === f('medico_id'));
      // uma consulta para todo o intervalo (antes: duas por dia e por médico)
      const blAll = all('SELECT medico_id, inicio, fim FROM bloqueios WHERE inicio <= ? AND fim >= ?', ateF, de + 'T00:00');
      const mmPor = new Map();
      for (const m of all(`SELECT medico_id, inicio, fim FROM marcacoes WHERE inicio >= ? AND inicio < to_char(?::text::timestamp + interval '1 day', 'YYYY-MM-DD')
          AND estado_id NOT IN (SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS'))`, de, ate)) {
        const k = m.medico_id + '|' + m.inicio.slice(0, 10); if (!mmPor.has(k)) mmPor.set(k, []); mmPor.get(k).push(m);
      }
      const fer = {}; const feriado = (ano, dia) => (fer[ano] ||= new Set(feriadosAno(ano).map(x => x.data))).has(dia);
      const rows = [];
      for (const md of meds) {
        let minDisp = 0, minOcup = 0, n = 0;
        for (let d = new Date(de + 'T12:00:00'); d <= new Date(ate + 'T12:00:00'); d.setDate(d.getDate() + 1)) {
          const dia = d.toISOString().slice(0, 10);
          if (!dias.includes(d.getDay()) || feriado(d.getFullYear(), dia)) continue;
          const bl = blAll.filter(b => (b.medico_id === md.id || b.medico_id == null) && b.inicio <= dia + 'T23:59' && b.fim >= dia + 'T00:00');
          const abre = `${dia}T${cfg.agenda_inicio || '08:00'}`, fecha = `${dia}T${cfg.agenda_fim || '20:00'}`;
          const blMin = bl.reduce((a, b) => { const s0 = b.inicio > abre ? b.inicio : abre, e0 = b.fim < fecha ? b.fim : fecha; return a + Math.max(0, (new Date(e0) - new Date(s0)) / 60000); }, 0);
          minDisp += Math.max(0, aberto - blMin);
          const mm = mmPor.get(md.id + '|' + dia) || [];
          n += mm.length; minOcup += mm.reduce((a, m) => a + (new Date(m.fim) - new Date(m.inicio)) / 60000, 0);
        }
        rows.push({ medico_nome: md.nome, marcacoes: n, horas_disp: r2(minDisp / 60), horas_ocup: r2(minOcup / 60), taxa: minDisp ? r2(minOcup * 100 / minDisp) : 0 });
      }
      return { titulo: 'Taxa de ocupação da agenda', cols: [{ k: 'medico_nome', h: 'Médico' }, { k: 'marcacoes', h: 'Marcações', t: N },
        { k: 'horas_disp', h: 'Horas disponíveis', t: N }, { k: 'horas_ocup', h: 'Horas marcadas', t: N }, { k: 'taxa', h: 'Ocupação %', t: N }], rows };
    }
    case 'ausencias': {
      const rows = all(`SELECT b.*, COALESCE(md.nome,'Todos (clínica)') medico_nome FROM bloqueios b LEFT JOIN medicos md ON md.id=b.medico_id
        WHERE b.inicio <= ? AND b.fim >= ? ORDER BY b.inicio`, ateF, de + 'T00:00').filter(b => !restrito(user) || !b.medico_id || b.medico_id === user.medico_id).map(b => ({ ...b, tipo_nome: TIPOS_BLOQ[b.tipo] || b.tipo }));
      return { titulo: 'Férias e ausências dos médicos', cols: [{ k: 'medico_nome', h: 'Médico' }, { k: 'tipo_nome', h: 'Tipo' }, { k: 'inicio', h: 'Início', t: DT }, { k: 'fim', h: 'Fim', t: DT }, { k: 'motivo', h: 'Motivo' }], rows };
    }
    case 'espera': {
      const where = ["le.estado='aguarda'"], params = []; filtro(where, params, 'le.medico_id', 'medico_id'); soMeus(user, 'le.paciente_id', where, params);
      const rows = all(`SELECT le.*, p.nome paciente_nome, p.telemovel, md.nome medico_nome, s.nome servico_nome FROM lista_espera le
        JOIN pacientes p ON p.id=le.paciente_id LEFT JOIN medicos md ON md.id=le.medico_id LEFT JOIN servicos s ON s.id=le.servico_id WHERE ${where.join(' AND ')} ORDER BY le.criado_em`, ...params);
      return { titulo: 'Lista de espera', cols: [{ k: 'criado_em', h: 'Desde', t: D_ }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'telemovel', h: 'Telemóvel' },
        { k: 'medico_nome', h: 'Médico' }, { k: 'servico_nome', h: 'Serviço' }, { k: 'preferencia', h: 'Preferência' }, { k: 'notas', h: 'Notas' }], rows };
    }
    case 'caixa': {
      const where = ["pg.estado='ativo'", 'pg.data BETWEEN ? AND ?']; const params = [de, ate];
      filtro(where, params, 'd.user_id', 'user_id'); filtro(where, params, 'd.medico_id', 'medico_id'); soMeus(user, 'pg.paciente_id', where, params);
      const rows = all(`SELECT pg.data, pg.valor, pg.metodo, d.numero, p.nome paciente_nome, u.nome user_nome, md.nome medico_nome FROM pagamentos pg
        LEFT JOIN documentos d ON d.id=pg.recibo_id LEFT JOIN pacientes p ON p.id=pg.paciente_id LEFT JOIN users u ON u.id=d.user_id
        LEFT JOIN medicos md ON md.id=d.medico_id WHERE ${where.join(' AND ')} ORDER BY pg.metodo, pg.data, pg.id`, ...params);
      return { titulo: 'Mapa de caixa', grupo: 'metodo', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'numero', h: 'Documento' }, { k: 'paciente_nome', h: 'Paciente' },
        { k: 'medico_nome', h: 'Médico' }, { k: 'user_nome', h: 'Utilizador' }, { k: 'metodo', h: 'Meio de pagamento' }, { k: 'valor', h: 'Valor', t: M }], rows };
    }
    case 'comissoes': {
      const where = ['c.data BETWEEN ? AND ?']; const params = [de, ate];
      if (f('medico_id')) { where.push('c.medico_id = ?'); params.push(Number(f('medico_id'))); }
      soMeus(user, 'c.paciente_id', where, params);
      const rows = all(`SELECT c.data, c.numero, p.nome paciente_nome, c.descricao, COALESCE(md.nome,'(sem médico)') medico_nome, COALESCE(md.comissao_pct,0) pct, ROUND(c.valor, 2) valor
        FROM (${SQL_COMISSAO}) c LEFT JOIN pacientes p ON p.id=c.paciente_id LEFT JOIN medicos md ON md.id=c.medico_id
        WHERE ${where.join(' AND ')} ORDER BY medico_nome, c.data, c.ordem`, ...params).map(r => ({ ...r, comissao: r2(r.valor * r.pct / 100) }));
      return { titulo: 'Comissões dos médicos', grupo: 'medico_nome', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'numero', h: 'Documento' }, { k: 'paciente_nome', h: 'Paciente' },
        { k: 'descricao', h: 'Descrição' }, { k: 'valor', h: 'Valor do ato', t: M }, { k: 'pct', h: '%', t: N }, { k: 'comissao', h: 'Comissão', t: M }], rows };
    }
    case 'pendentes': {
      const rows = saldosPacientes(user).filter(p => p.saldo > 0.004); // sem médico nas linhas: o médico vê só os seus pacientes
      return { titulo: 'Pacientes com valores pendentes', cols: [{ k: 'numero', h: 'N.º' }, { k: 'nome', h: 'Paciente' }, { k: 'telemovel', h: 'Telemóvel' },
        { k: 'faturado', h: 'Faturado', t: M }, { k: 'pago', h: 'Pago', t: M }, { k: 'saldo', h: 'Em dívida', t: M }], rows };
    }
    case 'producao': {
      const where = ["t.estado='realizado'", 't.data BETWEEN ? AND ?']; const params = [de, ate];
      filtro(where, params, 't.medico_id', 'medico_id'); soMeus(user, 't.paciente_id', where, params);
      const rows = all(`SELECT t.data, p.nome paciente_nome, t.descricao, t.dente, COALESCE(md.nome,'(sem médico)') medico_nome,
        COALESCE(lc.total, ROUND(t.preco*(1-COALESCE(t.desconto_pct,0)/100.0)*(1+COALESCE(t.iva,0)/100.0),2)) valor, COALESCE(d.numero, dc.numero) documento, ch.numero cheque FROM tratamentos t
        JOIN pacientes p ON p.id=t.paciente_id LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN documentos d ON d.id=t.documento_id
        LEFT JOIN cheques_dentista ch ON ch.id=t.cheque_id LEFT JOIN documentos dc ON dc.id=ch.documento_id AND dc.estado='emitido'
        LEFT JOIN documento_linhas lc ON lc.documento_id=dc.id AND lc.tratamento_id=t.id
        WHERE ${where.join(' AND ')} ORDER BY medico_nome, t.data`, ...params) // ato pelo cheque-dentista: vale a parte dele na fatura do cheque
        .map(({ cheque, ...r }) => ({ ...r, documento: r.documento || (cheque ? `cheque-dentista ${cheque}` : 'por faturar') }));
      return { titulo: 'Produção (tratamentos realizados)', grupo: 'medico_nome', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'paciente_nome', h: 'Paciente' },
        { k: 'descricao', h: 'Tratamento' }, { k: 'dente', h: 'Dente' }, { k: 'documento', h: 'Faturado em' }, { k: 'valor', h: 'Valor', t: M }], rows };
    }
    case 'orcamentos': {
      const where = ['o.data BETWEEN ? AND ?']; const params = [de, ate];
      if (f('estado') === 'expirado') where.push(`o.estado='aberto' AND o.validade < '${today()}'`);
      else filtro(where, params, 'o.estado', 'estado');
      filtro(where, params, 'o.medico_id', 'medico_id'); soMeus(user, 'o.paciente_id', where, params);
      const rows = all(`SELECT o.numero, o.data, o.validade, o.estado, o.total, p.nome paciente_nome, md.nome medico_nome FROM orcamentos o
        JOIN pacientes p ON p.id=o.paciente_id LEFT JOIN medicos md ON md.id=o.medico_id WHERE ${where.join(' AND ')} ORDER BY o.data`, ...params);
      return { titulo: 'Orçamentos', cols: [{ k: 'numero', h: 'Número' }, { k: 'data', h: 'Data', t: D_ }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'medico_nome', h: 'Médico' },
        { k: 'validade', h: 'Validade', t: D_ }, { k: 'estado', h: 'Estado' }, { k: 'total', h: 'Total', t: M }], rows };
    }
    case 'movimentos': {
      const where = ['d.data BETWEEN ? AND ?', 'd.formacao=0']; const params = [de, ate];
      filtro(where, params, 'd.medico_id', 'medico_id'); filtro(where, params, 'd.user_id', 'user_id'); filtro(where, params, 'd.paciente_id', 'paciente_id'); soMeus(user, 'd.paciente_id', where, params);
      const docs = all(`SELECT d.*, p.nome paciente_nome, md.nome medico_nome, u.nome user_nome FROM documentos d LEFT JOIN pacientes p ON p.id=d.paciente_id
        LEFT JOIN medicos md ON md.id=d.medico_id LEFT JOIN users u ON u.id=d.user_id WHERE ${where.join(' AND ')} ORDER BY d.data DESC, d.id DESC`, ...params);
      const rows = [];
      for (const d of docs) {
        const base = { data: d.data, numero: d.numero, paciente_nome: d.paciente_nome, medico_nome: d.medico_nome, user_nome: d.user_nome, estado: d.estado };
        if (['FR', 'RC', 'RG', 'FS'].includes(d.tipo)) {
          const pg = get('SELECT COALESCE(SUM(valor),0) v, MAX(metodo) mp FROM pagamentos WHERE recibo_id=?', d.id);
          if (pg.v > 0) rows.push({ ...base, dc: 'C', descricao: 'Pagamento', mp: pg.mp, credito: pg.v, debito: 0 });
        }
        if (DEBITO.includes(d.tipo)) rows.push({ ...base, dc: 'D', descricao: TIPOS_DOC[d.tipo], mp: '', debito: d.total, credito: 0 });
        if (d.tipo === 'NC') rows.push({ ...base, dc: 'C', descricao: 'Nota de crédito', mp: '', debito: 0, credito: d.total });
      }
      return { titulo: 'Movimentos de conta corrente (global)', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'numero', h: 'Documento' }, { k: 'dc', h: 'D/C' },
        { k: 'descricao', h: 'Descrição' }, { k: 'mp', h: 'MP' }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'medico_nome', h: 'Médico' },
        { k: 'user_nome', h: 'Utilizador' }, { k: 'estado', h: 'Estado' }, { k: 'debito', h: 'Débito', t: M }, { k: 'credito', h: 'Crédito', t: M }], rows };
    }
  }
  throw new HttpError(404, 'Listagem desconhecida');
}

// tentativas de login falhadas: 'ip:<endereço>' (5 em 10 min → 10 min de bloqueio), '<conta>|<ip>' (10 → 15 min de bloqueio nesse posto)
// e 'conta:<login>' (de qualquer endereço): um teto contra a adivinhação repartida por muitos endereços — TETO_CONTA falhas em 15 min e a
// entrada por palavra-passe nessa conta fica reservada aos endereços onde ela já entrou com sucesso nos últimos 30 dias (os computadores
// da clínica), até a janela passar. Já não há atraso por conta: bastava a um estranho falhar de 5 em 5 s, de endereços diferentes, para
// o dono da conta (o `admin`, por exemplo) estar sempre «à espera». O endereço conhecido fica em 'ok:<conta>|<ip>' com t = fim da validade.
// Vivem na base de dados (tentativas_login: chave, n, t em ms), não na memória do processo: valem para todas as instâncias e sobrevivem a um reinício.
const JANELA_IP = 10 * 60e3, JANELA_CONTA = 15 * 60e3, TETO_CONTA = 30, CONHECIDO = 30 * 864e5;
const HASH_FALSO = D.hashPassword(crypto.randomBytes(16).toString('hex')); // o scrypt corre também para logins inexistentes (sem enumeração por tempo)
function bloqueioLogin(ip, conta) {
  const agoraMs = Date.now(), f = new Map(all('SELECT chave, n, t FROM tentativas_login WHERE chave IN (?,?,?,?)', ip, conta, conta + '|' + ip, `ok:${conta}|${ip}`).map(r => [r.chave, r]));
  const fi = f.get(ip), fp = f.get(conta + '|' + ip), fc = f.get(conta);
  if (fi && fi.n >= 5 && agoraMs - fi.t < JANELA_IP) return 'Demasiadas tentativas falhadas. Aguarde 10 minutos.';
  if (fp && fp.n >= 10 && agoraMs - fp.t < JANELA_CONTA) return 'Conta bloqueada temporariamente neste posto por tentativas falhadas. Aguarde 15 minutos.';
  if (fc && fc.n >= TETO_CONTA && agoraMs - fc.t < JANELA_CONTA && !(f.get(`ok:${conta}|${ip}`)?.t > agoraMs))
    return 'Demasiadas tentativas falhadas nesta conta. Entre a partir de um computador onde já a usou, ou aguarde 15 minutos.';
  return null;
}
// Uma instrução para as três chaves: soma 1 (ou recomeça em 1 se a última falha já saiu da janela — 10 min por IP, 15 min nas outras) e,
// de caminho, apaga as entradas que já expiraram (a tabela não cresce com endereços que nunca mais voltam).
function registarFalhas(ip, conta) {
  const t = Date.now(), chaves = [ip, conta, conta + '|' + ip];
  run(`WITH limpa AS (DELETE FROM tentativas_login WHERE t < ? AND chave NOT IN (?,?,?))
    INSERT INTO tentativas_login AS f (chave, n, t) VALUES (?,1,?),(?,1,?),(?,1,?)
    ON CONFLICT (chave) DO UPDATE SET n = CASE WHEN excluded.t - f.t < (CASE WHEN f.chave LIKE 'ip:%' THEN ${JANELA_IP} ELSE ${JANELA_CONTA} END) THEN f.n ELSE 0 END + 1, t = excluded.t`,
  t - JANELA_CONTA, ...chaves, ...chaves.flatMap(c => [c, t]));
}

// ---------- router da API ----------
const SO_LEITURA = ['me', 'servicos-frequentes', 'lookups', 'agenda', 'bloqueios', 'espera', 'listagens', 'feriados', 'devedores', 'proteses', 'estatisticas', 'aniversarios', 'dashboard', 'logs', 'backup', 'revisoes'];
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // remove 'api'
  const q = url.searchParams;
  const m = req.method;
  // pedidos que alteram dados vindos de outra origem são recusados (defesa contra CSRF além do SameSite=Strict)
  if (!['GET', 'HEAD'].includes(m) && !origemOk(req)) throw new HttpError(403, 'Origem do pedido não permitida');
  if (parts[0] === 'cron') return cron(req, parts[1]); // tarefas agendadas: autenticam-se com CRON_SECRET, não com sessão
  SEG.exigirRede(ipCru(req), !TRUST_PROXY); // só da rede da clínica ou da VPN, se estiver ligado; antes do login, para nem se poder tentar a palavra-passe
  // sem sessão, recusa antes de ler/analisar o corpo (não gasta CPU nem memória com pedidos anónimos)
  if (parts[0] !== 'login' && !currentUser(req)) { res.setHeader('Connection', 'close'); throw new HttpError(401, 'Sessão expirada. Inicie sessão novamente.'); }
  const binario = (m === 'POST' && parts[0] === 'pacientes' && parts[2] === 'anexos') || (parts[0] === 'config' && parts[1] === 'logo'); // upload: corpo binário, lido em anexos.js / logotipo()
  const body = ['POST', 'PUT'].includes(m) && !binario ? await readBody(req, res, parts[0] === 'login' ? 64e3 : 5e6) : {};

  if (parts[0] === 'login') {
    if (m !== 'POST') throw new HttpError(405, 'Método não suportado');
    const login = String(body.login || '').trim();
    const ip = 'ip:' + ipDe(req), conta = 'conta:' + login.normalize('NFKC').toLowerCase().slice(0, 100);
    const bloq = bloqueioLogin(ip, conta);
    if (bloq) throw new HttpError(429, bloq);
    const u = get('SELECT * FROM users WHERE login=? AND ativo=1', login);
    const okPw = D.checkPassword(String(body.password || ''), u ? u.pass_hash : HASH_FALSO);
    if (!u || !okPw) {
      registarFalhas(ip, conta);
      // só o nome de um utilizador que existe: o que se escreve por engano neste campo (uma palavra-passe, por exemplo) não fica no registo
      D.log(null, 'login falhado', u || get('SELECT 1 FROM users WHERE login=?', login) ? login.slice(0, 100) : 'desconhecido'); throw new HttpError(401, 'Utilizador ou palavra-passe incorretos');
    }
    if (u.totp_ativo) { // palavra-passe certa: falta o código da aplicação de autenticação (um código errado conta como tentativa falhada)
      if (!body.codigo) throw Object.assign(new HttpError(401, 'Escreva o código da aplicação de autenticação'), { codigo: 'dois_passos' });
      if (!SEG.conferir(u.id, body.codigo)) { registarFalhas(ip, conta); D.log(null, 'login falhado', u.login + ' (código)'); throw Object.assign(new HttpError(401, 'Código incorreto ou já usado'), { codigo: 'dois_passos' }); }
    }
    // entrou: limpam-se as falhas deste endereço e deste posto (não as da conta vindas de outros: o teto continua a valer para quem a ataca)
    run('DELETE FROM tentativas_login WHERE chave IN (?,?)', ip, conta + '|' + ip);
    run('INSERT INTO tentativas_login (chave, n, t) VALUES (?,0,?) ON CONFLICT (chave) DO UPDATE SET t=excluded.t', `ok:${conta}|${ip}`, Date.now() + CONHECIDO);
    run("DELETE FROM sessions WHERE criado_em <= agora('-12 hours')");
    const token = crypto.randomBytes(24).toString('hex');
    run("INSERT INTO sessions (token, user_id, criado_em) VALUES (?,?,agora())", crypto.createHash('sha256').update(token).digest('hex'), u.id);
    D.log(u.id, 'login', '');
    return send(res, 200, { id: u.id, nome: u.nome, perfil: u.perfil, medico_id: u.medico_id, trocar_pw: u.trocar_pw, aparencia: u.aparencia, dois_passos: u.totp_ativo || 0 },
      { 'Set-Cookie': `sid=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${60 * 60 * 12}${HTTPS || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : ''}` });
  }

  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'Sessão expirada. Inicie sessão novamente.');
  D.semRestricao(() => AUTO.aproveitar()); // pedidos de avaliação vencidos (o atraso conta-se em horas)
  D.semRestricao(() => COM.aproveitar()); // mensagens por reenviar: aproveita a atividade (no alojamento o cron é diário); no máximo uma leitura de 5 em 5 minutos

  const [r0, r1, r2_] = parts;
  if (user.trocar_pw && !['me', 'password', 'logout'].includes(r0)) throw new HttpError(403, 'Tem de mudar a palavra-passe antes de continuar.');
  const id = r1 && /^\d+$/.test(r1) ? Number(r1) : null;
  if (r0 === 'logout' && m !== 'POST') throw new HttpError(405, 'Método não suportado');
  if (SO_LEITURA.includes(r0) && m !== 'GET') throw new HttpError(405, 'Método não suportado');
  // ponto único da regra "o médico só acede aos seus pacientes" (as listas filtram com soMeus)
  if (restrito(user)) for (const pid of pacientesDoPedido(parts, id, q, body)) exigirPaciente(user, pid);
  if (restrito(user) && m === 'GET') D.restringir({ medico: user.medico_id ?? -1 }); // a mesma regra outra vez, na base de dados (rls.js)

  switch (r0) {
    case 'logout': run('DELETE FROM sessions WHERE token=?', sidDe(req)); return { ok: true };
    case 'me': return user;
    // opções de acessibilidade de quem está a usar (tamanho do texto, cores…): só os valores conhecidos (public/js/aparencia.js)
    case 'aparencia': {
      if (m !== 'PUT') throw new HttpError(405, 'Método não suportado');
      const a = { texto: [100, 115, 130, 150].includes(body.texto) ? body.texto : 100, fundo: ['branco', 'creme', 'azul', 'cinza', 'escuro'].includes(body.fundo) ? body.fundo : 'branco' };
      for (const k of ['negrito', 'espaco', 'contraste', 'parado']) a[k] = body[k] ? 1 : 0;
      const aparencia = JSON.stringify(a);
      run('UPDATE users SET aparencia=? WHERE id=?', aparencia, user.id);
      return { aparencia };
    }
    case 'dois-passos': return SEG.doisPassos(m, r1, body, user);
    case 'seguranca': requireAdmin(user);
      return SEG.rota(m, r1, q, body, user, { ip: ipCru(req), semProxy: !TRUST_PROXY, https: !!eHttps(req) });
    case 'password': {
      const u = get('SELECT * FROM users WHERE id=?', user.id);
      if (!D.checkPassword(String(body.atual || ''), u.pass_hash)) throw new HttpError(400, 'Palavra-passe atual incorreta');
      const nova = String(body.nova || '');
      if (nova.length < 8) throw new HttpError(400, 'A nova palavra-passe deve ter pelo menos 8 caracteres');
      if (nova === u.login || D.checkPassword(nova, u.pass_hash)) throw new HttpError(400, 'Escolha uma palavra-passe diferente da atual e do nome de utilizador');
      run('UPDATE users SET pass_hash=?, trocar_pw=0 WHERE id=?', D.hashPassword(nova), user.id);
      run('DELETE FROM sessions WHERE user_id=? AND token<>?', user.id, sidDe(req));
      if (u.login === 'admin' && !D.remoto) fs.rm(path.join(D.DATA_DIR, 'PRIMEIRO-ACESSO.txt'), { force: true }, () => {});
      return { ok: true };
    }
    case 'config':
      if (r1 === 'logo') return logotipo(m, req, res, user); // GET/PUT/DELETE /api/config/logo
      if (m === 'GET') return cfgPublica(user);
      requireAdmin(user);
      if (Object.keys(body).some(k => /^(fiscal_|oferta_)/.test(k))) throw new HttpError(400, 'A configuração fiscal altera-se em Configuração › Faturação certificada');
      if (Object.keys(body).some(k => /^(backup_|saft_|instalado_|links_|rede_|dados_|rls_|sessao_)/.test(k))) throw new HttpError(400, 'Estes registos são mantidos pela aplicação e não se alteram aqui');
      if (Object.keys(body).some(k => /^cheque_/.test(k))) throw new HttpError(400, 'A configuração do cheque-dentista altera-se em Configuração › Cheque-dentista');
      // o NIF do emitente está assinado em cada documento (QR e SAF-T): com documentos certificados já não muda
      if ('clinica_nif' in body && String(body.clinica_nif ?? '').replace(/\s/g, '') !== String(D.getConfig().clinica_nif ?? '').replace(/\s/g, '') && get('SELECT 1 FROM documentos WHERE legado IS DISTINCT FROM 1 LIMIT 1')) {
        throw new HttpError(409, 'O NIF da clínica não se altera depois de haver documentos emitidos com ele. Outra entidade (outro NIF) precisa de uma instalação nova.');
      }
      for (const [k, v] of Object.entries(body)) if (!(SEGREDOS.includes(k) && v === MASCARA)) D.gravarConfig(k, v); // smtp_password e sms_token vão cifrados (db.js)
      D.log(user.id, 'alterar configuração', Object.keys(body).join(','));
      return cfgPublica(user);
    case 'servicos-frequentes': {
      const mid = q.get('medico_id') ? Number(q.get('medico_id')) : null;
      if (mid !== null && !Number.isInteger(mid)) throw new HttpError(400, 'medico_id inválido');
      return all(`SELECT servico_id, COUNT(*) n FROM tratamentos WHERE servico_id IS NOT NULL AND criado_em >= substr(agora('-365 days'),1,10)
        ${mid !== null ? 'AND medico_id=?' : ''} GROUP BY servico_id ORDER BY n DESC LIMIT 12`, ...(mid !== null ? [mid] : []));
    }
    case 'lookups': // dados de referência para a interface
      return {
        medicos: all('SELECT * FROM medicos ORDER BY nome').map(md => semReservados('medicos', md, user)), gabinetes: all('SELECT * FROM gabinetes ORDER BY nome'),
        estados: all('SELECT * FROM estados ORDER BY ordem, id'), servicos: all('SELECT * FROM servicos ORDER BY codigo, nome'),
        especialidades: all('SELECT * FROM especialidades ORDER BY nome'), razoes: all('SELECT * FROM razoes_visita ORDER BY abreviatura'),
        entidades: all('SELECT * FROM entidades ORDER BY nome'), laboratorios: all('SELECT * FROM laboratorios ORDER BY nome'),
        armazens: all('SELECT * FROM armazens ORDER BY id'), sms_modelos: all('SELECT * FROM sms_modelos ORDER BY nome'),
        ivas: all('SELECT * FROM ivas ORDER BY regiao, taxa'), isencoes: D.ISENCOES,
        meios_pagamento: Object.keys(FISCAL.MECANISMOS), motivos_nc: Object.entries(FISCAL.MOTIVOS_NC), // listas únicas do núcleo fiscal

        tipos_bloqueio: TIPOS_BLOQ, utilizadores: all('SELECT id, nome FROM users ORDER BY nome'), anexo_categorias: ANX.CATEGORIAS,
        config: cfgPublica(user),
      };
    case 'users': {
      requireAdmin(user);
      if (m === 'GET') return all('SELECT id, nome, login, perfil, medico_id, ativo, COALESCE(totp_ativo, 0) dois_passos FROM users ORDER BY nome');
      const o = pick(body, ['nome', 'login', 'perfil', 'medico_id', 'ativo']);
      if (body.password) {
        if (String(body.password).length < 8) throw new HttpError(400, 'A palavra-passe deve ter pelo menos 8 caracteres');
        o.pass_hash = D.hashPassword(String(body.password)); o.trocar_pw = 1;
      }
      if (m === 'POST') {
        if (!o.nome || !o.login || !o.pass_hash) throw new HttpError(400, 'Nome, login e palavra-passe são obrigatórios');
        try { return { id: insert('users', o) }; } catch { throw new HttpError(409, 'Esse login já existe'); }
      }
      if (m === 'PUT' && id) {
        if (id === user.id && o.ativo === 0) throw new HttpError(400, 'Não pode desativar o seu próprio utilizador');
        tx(() => {
          try { update('users', id, o); } catch { throw new HttpError(409, 'Esse login já existe'); }
          // sem nenhum administrador ativo ninguém volta a configurar a clínica
          if (!get("SELECT 1 FROM users WHERE perfil='admin' AND ativo=1")) throw new HttpError(409, 'Tem de ficar pelo menos um administrador ativo');
        });
        if (body.tirar_dois_passos && id !== user.id) SEG.desligar(id, user); // perdeu o telemóvel e os códigos
        if (o.ativo === 0 || o.pass_hash) run('DELETE FROM sessions WHERE user_id=?', id);
        return { ok: true };
      }
      if (m === 'DELETE' && id) {
        if (id === user.id) throw new HttpError(400, 'Não pode eliminar o seu próprio utilizador');
        run('UPDATE users SET ativo=0 WHERE id=?', id); run('DELETE FROM sessions WHERE user_id=?', id); return { ok: true };
      }
      break;
    }
    case 'importar':
      requireAdmin(user);
      return IMPORTAR.rota(m, r1, r2_, body, user, (texto, cab) => { send(res, 200, texto, cab); });
    case 'rececao': return RECECAO.rota(m, parts, body, user, q); // sala de espera, lista de saída, ontem ficou por fazer, tarefas
    case 'consentimentos': return CONSENT.rota(m, parts, body, user, q, html => send(res, 200, html, IMP.CABECALHOS)); // documentos para assinar (consentimentos, RGPD, anamnese, orçamento)
    case 't': return crud(m, r1, r2_ && /^\d+$/.test(r2_) ? Number(r2_) : null, q, body, user);

    case 'pacientes': {
      if (id && (r2_ === 'foto' || r2_ === 'portal')) return PORTAL.daFicha(m, r2_, id, body, user, res); // fotografia carregada pelo paciente; estado da Área do paciente na ficha
      if (id && r2_ === 'medicos') {
        if (!atribuiMedicos(user)) throw new HttpError(403, 'Só a receção ou o administrador atribuem médicos aos pacientes');
        if (!get('SELECT 1 FROM pacientes WHERE id=?', id)) throw new HttpError(404, 'Paciente não encontrado');
        if (m === 'POST') {
          if (!get('SELECT 1 FROM medicos WHERE id=?', Number(body.medico_id) || 0)) throw new HttpError(400, 'Escolha o médico');
          const motivo = String(body.motivo ?? '').trim().slice(0, 100) || null;
          run(`INSERT INTO pacientes_medicos (paciente_id, medico_id, motivo, atribuido_por) VALUES (?,?,?,?)
            ON CONFLICT(paciente_id, medico_id) DO UPDATE SET motivo=excluded.motivo`, id, Number(body.medico_id), motivo, user.id);
          D.log(user.id, 'atribuir médico', `paciente=${id} medico=${Number(body.medico_id)}${motivo ? ' motivo=' + motivo : ''}`);
          return medicosDoPaciente(id);
        }
        if (m === 'DELETE' && /^\d+$/.test(parts[3] || '')) {
          if (run('DELETE FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', id, Number(parts[3])).changes) D.log(user.id, 'retirar médico', `paciente=${id} medico=${parts[3]}`);
          return medicosDoPaciente(id);
        }
        break;
      }
      if (id && CLINICO.SUB.includes(r2_)) return CLINICO.doPaciente(m, id, parts, q, body, user); // plano (fases e alternativas), implantes e imagens da ficha
      if (id && r2_ === 'perio') { if (!get('SELECT 1 FROM pacientes WHERE id=?', id)) throw new HttpError(404, 'Paciente não encontrado'); return PERIO.doPaciente(m, id, body, user); }
      if (m === 'GET' && !id) {
        const s = (q.get('q') || '').trim();
        const where = []; const params = [];
        if (s) {
          const like = `%${s.slice(0, 100)}%`; // um termo enorme punha o LIKE a percorrer a tabela durante segundos
          where.push(`(${['nome', 'nif', 'telemovel', 'telefone', 'email'].map(c => `minusc(p.${c}) LIKE minusc(?)`).join(' OR ')} OR CAST(p.numero AS TEXT) = ?)`); // minusc: sem distinguir maiúsculas, com acentos, em qualquer base
          params.push(like, like, like, like, like, s);
        }
        if (q.get('ativos') !== '0') where.push('p.ativo=1');
        soMeus(user, 'p.id', where, params);
        return all(`SELECT p.id, p.numero, p.nome, p.nif, p.telemovel, p.telefone, p.email, p.data_nasc, p.localidade, p.ativo, md.nome medico_nome, e.nome entidade_nome
          FROM pacientes p LEFT JOIN medicos md ON md.id=p.medico_id LEFT JOIN entidades e ON e.id=p.entidade_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.nome LIMIT ${Math.min(1000, Math.max(1, Math.trunc(Number(q.get('limit'))) || 200))}`, ...params);
      }
      if (m === 'GET' && id && r2_ === 'resumo') {
        const p = get(`SELECT p.*, md.nome medico_nome, e.nome entidade_nome, r.descricao razao_nome FROM pacientes p LEFT JOIN medicos md ON md.id=p.medico_id
          LEFT JOIN entidades e ON e.id=p.entidade_id LEFT JOIN razoes_visita r ON r.id=p.razao_visita_id WHERE p.id=?`, id);
        if (!p) throw new HttpError(404, 'Paciente não encontrado');
        SEG.registarAcesso(user, id);
        p.anamnese = get('SELECT * FROM anamnese WHERE paciente_id=?', id) || {};
        p.alertas_extra = ANAMNESE.alertas(id);
        p.saldo = saldoPaciente(id);
        p.stats = get(`SELECT COUNT(*) total, SUM(CASE WHEN e.categoria='REALIZADAS' THEN 1 ELSE 0 END) realizadas,
          SUM(CASE WHEN e.categoria='FALTAS' THEN 1 ELSE 0 END) faltas, SUM(CASE WHEN e.categoria='INATIVAS' THEN 1 ELSE 0 END) inativas,
          SUM(CASE WHEN m.inicio >= ? AND e.categoria NOT IN ('INATIVAS','FALTAS') THEN 1 ELSE 0 END) futuras
          FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=?`, today(), id);
        // linha a linha com as contas da fatura (calcLinha), para o valor bater ao cêntimo com o documento emitido
        p.por_realizar = r2(all("SELECT preco, desconto_pct, iva, iva_id FROM tratamentos WHERE paciente_id=? AND estado='planeado'", id)
          .reduce((a, t) => { const c = calcLinha(t); return a + c.base + c.iva; }, 0));
        p.alterado_por_nome = p.alterado_por ? get('SELECT nome FROM users WHERE id=?', p.alterado_por)?.nome : null;
        p.cheques = CHEQUE.resumoDe(p); // cheque-dentista: quantos tem, os ativos e se tem idade para os ter
        const tit = p.agregado_id || id;
        const pa = [tit, tit, id], wa = soMeus(user, 'id', ['(id=? OR agregado_id=?)', 'id != ?'], pa); // o médico só vê os familiares que também são seus
        p.agregado = all(`SELECT id, nome, numero, data_nasc, agregado_id FROM pacientes WHERE ${wa.join(' AND ')} ORDER BY nome`, ...pa);
        p.titular_nome = p.agregado_id && (!restrito(user) || temPaciente(user.medico_id, p.agregado_id)) ? get('SELECT nome FROM pacientes WHERE id=?', p.agregado_id)?.nome : null;
        p.proxima = get(`${AGENDA_SQL} WHERE m.paciente_id=? AND m.inicio >= ? ORDER BY m.inicio LIMIT 1`, id, today());
        p.ultima = get(`${AGENDA_SQL} WHERE m.paciente_id=? AND m.inicio < ? ORDER BY m.inicio DESC LIMIT 1`, id, today());
        p.medicos = medicosDoPaciente(id);
        return p;
      }
      if (id && binario) return ANX.carregar(id, q, user, () => readBody(req, res, ANX.LIMITE, true));
      if (id && r2_ === 'marcacoes') return all(`${AGENDA_SQL} WHERE m.paciente_id=? ORDER BY m.inicio DESC`, id);
      if (id && r2_ === 'em-aberto') return emAberto(id);
      if (id && r2_ === 'tratamentos') return all(`SELECT t.*, ch.numero cheque_numero, ch.estado cheque_estado, md.nome medico_nome, s.codigo servico_codigo, d.numero documento_numero, d.tipo documento_tipo, d.total documento_total,
        COALESCE((SELECT SUM(valor) FROM pagamentos pg WHERE pg.documento_id=d.id AND pg.estado='ativo'),0) + COALESCE((SELECT SUM(total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) documento_pago,
        o.numero orcamento_numero, o.estado orcamento_estado, mk.inicio marcacao_inicio FROM tratamentos t
        LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN servicos s ON s.id=t.servico_id LEFT JOIN documentos d ON d.id=t.documento_id LEFT JOIN orcamentos o ON o.id=t.orcamento_id LEFT JOIN marcacoes mk ON mk.id=t.marcacao_id
        LEFT JOIN cheques_dentista ch ON ch.id=t.cheque_id
        WHERE t.paciente_id=? AND t.estado IN ('planeado','realizado') ORDER BY CASE t.estado WHEN 'planeado' THEN 0 ELSE 1 END, t.data DESC, t.id DESC`, id); // propostas e arquivados de alternativas: pacientes/:id/plano
      if (id && r2_ === 'notas') return all(`SELECT n.*, md.nome medico_nome, u.nome user_nome FROM notas_clinicas n LEFT JOIN medicos md ON md.id=n.medico_id
        LEFT JOIN users u ON u.id=n.user_id WHERE n.paciente_id=? ORDER BY n.data DESC, n.id DESC`, id);
      if (id && r2_ === 'anamnese-extra') {
        if (!get('SELECT id FROM pacientes WHERE id=?', id)) throw new HttpError(404, 'Paciente não encontrado');
        if (m === 'GET') return ANAMNESE.respostas(id);
        if (m === 'PUT') return ANAMNESE.guardar(id, body, user);
      }
      if (id && r2_ === 'contacorrente') return contaCorrente(id);
      if (id && r2_ === 'adiantamento' && m === 'POST') return COBRANCA.adiantamento(id, body, user);
      if (id && (r2_ === 'cobranca' || r2_ === 'cobrar')) return COBRANCA.api(m, parts, body, user, q); // atos feitos fora de uma marcação, por dia
      break;
    }
    case 'anamnese': {
      if (m !== 'PUT') break; // lê-se no resumo da ficha
      if (!id) throw new HttpError(400, 'Indique o paciente');
      if (!get('SELECT 1 FROM pacientes WHERE id=?', id)) throw new HttpError(404, 'Paciente não encontrado');
      const o = pick(body, ['alergias', 'doencas', 'medicacao', 'fumador', 'gravidez', 'hipertensao', 'diabetes', 'cardiaco', 'anticoagulantes', 'hepatite', 'observacoes']);
      o.atualizado_em = agora();
      const keys = Object.keys(o);
      run(`INSERT INTO anamnese (paciente_id, ${keys.join(',')}) VALUES (?, ${keys.map(() => '?').join(',')})
        ON CONFLICT(paciente_id) DO UPDATE SET ${keys.map(k => `${k}=excluded.${k}`).join(',')}`, id, ...keys.map(k => o[k]));
      D.log(user.id, 'editar anamnese', `paciente=${id}`);
      return get('SELECT * FROM anamnese WHERE paciente_id=?', id);
    }
    case 'perio': if (id) return PERIO.doExame(m, id, body, user); break;
    case 'clinico': return CLINICO.api(m, parts, q, body, user, res);
    case 'notas': {
      if (m === 'POST') {
        if (!body.texto) throw new HttpError(400, 'Escreva a nota');
        const nid = insert('notas_clinicas', { paciente_id: body.paciente_id, marcacao_id: body.marcacao_id || null, medico_id: body.medico_id || user.medico_id || null, user_id: user.id,
          data: body.data || agora(), texto: body.texto });
        D.log(user.id, 'criar nota clínica', `paciente=${body.paciente_id} nota=${nid}`);
        return { id: nid };
      }
      if (m === 'DELETE' && id) {
        requireAdmin(user);
        const n = get('SELECT paciente_id FROM notas_clinicas WHERE id=?', id);
        run('DELETE FROM notas_clinicas WHERE id=?', id);
        D.log(user.id, 'apagar nota clínica', `paciente=${n?.paciente_id} nota=${id}`);
        return { ok: true };
      }
      break;
    }
    case 'agenda': {
      const de = q.get('de') || today(); const ate = q.get('ate') || de;
      if (!((Date.parse(ate) - Date.parse(de)) / 864e5 <= 366)) throw new HttpError(400, 'Escolha um intervalo de datas válido, até 1 ano');
      const where = ['m.inicio >= ?', 'm.inicio <= ?']; const params = [de, ate + 'T23:59'];
      if (q.get('medico_id')) { where.push('m.medico_id = ?'); params.push(q.get('medico_id')); }
      if (q.get('gabinete_id')) { where.push('m.gabinete_id = ?'); params.push(q.get('gabinete_id')); }
      return agendaPara(user, all(`${AGENDA_SQL} WHERE ${where.join(' AND ')} ORDER BY m.inicio`, ...params));
    }
    case 'marcacoes': {
      if (m === 'GET' && id) { const r = get(`${AGENDA_SQL} WHERE m.id=?`, id); if (!r) throw new HttpError(404, 'Não encontrada'); return RECECAO.anotar(COBRANCA.estados([r]))[0]; }
      if (m === 'POST') return guardarMarcacao(null, body, user, baseDe(req));
      if (m === 'PUT' && id) return guardarMarcacao(id, body, user, baseDe(req));
      if (m === 'DELETE' && id) {
        // consulta com fecho clínico, "sem cobrança" ou atos feitos: apagá-la fazia desaparecer o que está por cobrar
        if (!isAdmin(user) && get("SELECT 1 FROM marcacoes m WHERE m.id=? AND (m.fecho_clinico IS NOT NULL OR m.sem_cobranca IS NOT NULL OR EXISTS (SELECT 1 FROM tratamentos t WHERE t.marcacao_id=m.id AND t.estado='realizado'))", id)) {
          throw new HttpError(409, 'Esta consulta já tem atos feitos ou foi fechada: não se apaga. Mude-lhe o estado (Desmarcada/Faltou) ou peça a um administrador.');
        }
        run('DELETE FROM marcacoes WHERE id=?', id); D.log(user.id, 'eliminar marcação', `id=${id}`); return { ok: true }; }
      break;
    }
    case 'pesquisa-vagas': { // procura horários livres para um ou dois médicos em simultâneo
      const medicos = [q.get('medico_id'), q.get('medico2_id')].filter(Boolean).map(Number);
      if (!medicos.length) throw new HttpError(400, 'Escolha o médico');
      const inteiro = (k, def, min, max) => { const v = q.get(k) ? Number(q.get(k)) : def; if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `Parâmetro inválido: ${k}`); return v; };
      const dur = inteiro('duracao', 30, 5, 600);
      const cfg = D.getConfig();
      const dias = (q.get('dias') || cfg.agenda_dias || '1,2,3,4,5').split(',').filter(Boolean).map(Number);
      if (!dias.every(x => Number.isInteger(x) && x >= 0 && x <= 6)) throw new HttpError(400, 'Parâmetro inválido: dias');
      const hMin = Math.max(minutos(cfg.agenda_inicio || '08:00'), minutos(q.get('hora_min') || '00:00'));
      const hMax = Math.min(minutos(cfg.agenda_fim || '20:00'), minutos(q.get('hora_max') || '23:59'));
      const periodos = { manha: q.get('manha') !== '0', tarde: q.get('tarde') !== '0', noite: q.get('noite') === '1' };
      const okPeriodo = t => (t < 780 && periodos.manha) || (t >= 780 && t < 1200 && periodos.tarde) || (t >= 1200 && periodos.noite);
      const incluirFeriados = q.get('feriados') === '1';
      const limite = inteiro('limite', 20, 1, 100);
      const step = Math.max(5, Number(cfg.agenda_intervalo) || 15);
      const out = []; const d = new Date((q.get('de') || today()) + 'T12:00:00'); const now = new Date();
      const fer = {}; const feriado = dia => (fer[dia.slice(0, 4)] ||= new Set(feriadosAno(Number(dia.slice(0, 4))).map(x => x.data))).has(dia);
      for (let i = 0; i < 120 && out.length < limite; i++, d.setDate(d.getDate() + 1)) {
        const dia = dataLocal(d);
        if (!dias.includes(d.getDay())) continue;
        if (!incluirFeriados && feriado(dia)) continue;
        const ocup = medicos.flatMap(mid => ocupacaoDia(mid, dia));
        let porDia = 0;
        for (let t = hMin; t + dur <= hMax && out.length < limite && porDia < 4; t += step) {
          if (!okPeriodo(t) || !okPeriodo(t + dur - 1)) continue;
          const ini = `${dia}T${hhmm(t)}`, fim = `${dia}T${hhmm(t + dur)}`;
          if (new Date(ini) < now) continue;
          if (!ocup.some(o => o.inicio < fim && o.fim > ini)) { out.push({ inicio: ini, fim, medicos }); porDia++; t += Math.max(0, 60 - step); }
        }
      }
      return out;
    }
    case 'bloqueios': {
      const de = q.get('de') || today(); const ate = q.get('ate') || de;
      return all(`SELECT b.*, md.nome medico_nome FROM bloqueios b LEFT JOIN medicos md ON md.id=b.medico_id
        WHERE b.inicio <= ? AND b.fim >= ? ORDER BY b.inicio`, ate + 'T23:59', de + 'T00:00')
        .filter(b => !restrito(user) || !b.medico_id || b.medico_id === user.medico_id) // o médico vê as suas ausências e as da clínica, não as dos colegas
        .map(b => ({ ...b, tipo_nome: TIPOS_BLOQ[b.tipo] || b.tipo }));
    }
    case 'espera': {
      const params = [q.get('estado') || 'aguarda'], where = soMeus(user, 'le.paciente_id', ['le.estado = ?'], params);
      return all(`SELECT le.*, p.nome paciente_nome, p.telemovel, md.nome medico_nome, s.nome servico_nome FROM lista_espera le
        JOIN pacientes p ON p.id=le.paciente_id LEFT JOIN medicos md ON md.id=le.medico_id LEFT JOIN servicos s ON s.id=le.servico_id
        WHERE ${where.join(' AND ')} ORDER BY le.criado_em`, ...params);
    }
    case 'listagens': return listagem(r1, q, user);
    case 'cheques': return CHEQUE.api(m, parts, body, user, q); // cheque-dentista: receção e admin gerem; o médico vê os dos seus pacientes e liga atos
    case 'consultas': case 'cobranca': case 'entidades': return COBRANCA.api(m, parts, body, user); // entidades/:id/faturar
    case 'convencoes': case 'autorizacoes': return CONV.rota(m, parts, q, body, user, { soMeus }); // convenções: tabelas de preços, autorizações, valores a receber
    case 'qualidade': return QUALIDADE.rota(m, parts, q, body, user); // ciclos de esterilização e equipamentos
    case 'encomendas': return ENCOMENDAS.rota(m, parts, body, user); // encomendas a fornecedores e validades
    case 'feriados': return feriadosAno(Number(q.get('ano')) || new Date().getFullYear());

    case 'orcamentos': {
      if (m === 'GET' && !id) {
        const where = []; const params = [];
        if (q.get('paciente_id')) { where.push('o.paciente_id=?'); params.push(q.get('paciente_id')); }
        if (q.get('estado')) { where.push('o.estado=?'); params.push(q.get('estado')); }
        soMeus(user, 'o.paciente_id', where, params);
        return all(`SELECT o.*, p.nome paciente_nome, md.nome medico_nome FROM orcamentos o LEFT JOIN pacientes p ON p.id=o.paciente_id
          LEFT JOIN medicos md ON md.id=o.medico_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.data DESC, o.id DESC LIMIT 500`, ...params);
      }
      if (m === 'GET' && id && r2_ === 'html') { send(res, 200, IMP.pedido(IMP.documentoDoOrcamento(id), q), IMP.CABECALHOS); return; }
      if (m === 'POST' && id && r2_ === 'impressao') { send(res, 200, IMP.imprimir(IMP.documentoDoOrcamento(id), { via: body.via }), IMP.CABECALHOS); return; }
      if (m === 'GET' && id) return orcamentoCompleto(id);
      if (m === 'POST' && id && r2_ === 'aceitar') return CONV.orcamento(aceitarOrcamento(id, user), user);
      if (m === 'POST' && id && r2_ === 'emitir') return emitirOrcamento(id, body, user);
      if (m === 'POST' && id && r2_ === 'anular') {
        const o = orcamentoCompleto(id);
        if (!o.documento_id) throw new HttpError(409, 'Este orçamento ainda é um rascunho: pode editá-lo ou eliminá-lo');
        anularDocumento(o.documento_id, user, body.motivo);
        return orcamentoCompleto(id);
      }
      if (m === 'POST' && id && r2_ === 'recusar') { orcamentoAberto(id); run("UPDATE orcamentos SET estado='recusado' WHERE id=?", id); return orcamentoCompleto(id); }
      if (m === 'POST') return CONV.orcamento(guardarOrcamento(null, body, user), user);
      if (m === 'PUT' && id) return CONV.orcamento(guardarOrcamento(id, body, user), user);
      if (m === 'DELETE' && id) {
        if (get('SELECT documento_id FROM orcamentos WHERE id=?', id)?.documento_id) throw new HttpError(409, 'Um orçamento emitido não se elimina: anule-o');
        run('UPDATE tratamentos SET orcamento_id=NULL WHERE orcamento_id=?', id); run('DELETE FROM orcamentos WHERE id=?', id); return { ok: true }; }
      break;
    }
    case 'documentos': {
      if (m === 'GET' && !id) {
        const where = []; const params = [];
        if (q.get('paciente_id')) { where.push('d.paciente_id=?'); params.push(q.get('paciente_id')); }
        if (q.get('tipo')) { where.push('d.tipo=?'); params.push(q.get('tipo')); } else where.push("d.tipo<>'OR'"); // os orçamentos têm o seu ecrã
        if (q.get('de')) { where.push('d.data>=?'); params.push(q.get('de')); }
        if (q.get('ate')) { where.push('d.data<=?'); params.push(q.get('ate')); }
        soMeus(user, 'd.paciente_id', where, params);
        return all(`SELECT d.*, p.nome paciente_nome, p.nif paciente_nif, COALESCE((SELECT SUM(valor) FROM pagamentos pg WHERE pg.documento_id=d.id AND pg.estado='ativo'),0)
          + COALESCE((SELECT SUM(total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) pago FROM documentos d LEFT JOIN pacientes p ON p.id=d.paciente_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.data DESC, d.id DESC LIMIT 1000`, ...params);
      }
      // HTML do documento feito no servidor (impressao.js). O GET é só para ver no ecrã; imprimir é um POST, que conta a impressão (a seguinte sai "2.ª via").
      if (m === 'GET' && id && r2_ === 'html') { send(res, 200, IMP.pedido(id, q), IMP.CABECALHOS); return; }
      if (m === 'POST' && id && r2_ === 'impressao') { send(res, 200, IMP.imprimir(id, { via: body.via }), IMP.CABECALHOS); return; }
      if (m === 'GET' && id) return docComLinhas(id);
      if (m === 'POST' && id && r2_ === 'anular') return anularDocumento(id, user, body.motivo);
      if (m === 'POST' && id && r2_ === 'email') {
        const d = docComLinhas(id); const cfg = D.getConfig();
        if (body.para) requireAdmin(user); // outros perfis só enviam para o e-mail da ficha
        const para = body.para || get('SELECT email FROM pacientes WHERE id=?', d.paciente_id)?.email;
        if (!para) throw new HttpError(400, 'O paciente não tem e-mail');
        // o mesmo HTML da impressão (feito no servidor a partir da BD, nunca HTML vindo do browser); conta como uma via entregue
        // e vai em anexo .html: no corpo, os programas de e-mail estragam os estilos e o QR (SVG)
        const prep = d.ambiente === 'preparacao' ? '[PREPARAÇÃO, sem validade fiscal] ' : '';
        await COM.enviarEmail(cfg, { para, assunto: `${prep}${d.tipo_nome} ${d.numero}: ${cfg.clinica_nome || ''}`,
          html: `<div style="font-family:Arial,sans-serif;font-size:13px">${escHtml(body.mensagem).replace(/\n/g, '<br>')}<p>O documento ${escHtml(d.numero)} segue em anexo: abra o ficheiro para o ver ou imprimir.</p></div>`,
          anexos: [{ nome: `${String(d.numero).replace(/[^A-Za-z0-9._-]+/g, '_')}.html`, tipo: 'text/html; charset=utf-8', conteudo: IMP.documentoHtml(id) }] });
        IMP.contar(id);
        run("INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado, user_id, canal) VALUES (?,?,?,agora(),'enviado',?,'email')", d.paciente_id, para, `${d.tipo_nome} ${d.numero} enviado por e-mail`, user.id);
        D.log(user.id, 'enviar documento por e-mail', d.numero);
        return { ok: true, para };
      }
      if (m === 'POST') return criarDocumento(body, user);
      break;
    }
    case 'recibos': if (m === 'POST') return criarRecibo(body, user); break;
    case 'devedores':
      return saldosPacientes(user).filter(p => Math.abs(p.saldo) > 0.004);

    case 'stocks': {
      if (r1 === 'existencias') return existencias(q);
      if (r1 === 'lotes') return lotes(Number(q.get('produto_id')));
      if (r1 === 'movimentos') return all(`SELECT m.*, p.nome produto_nome, p.unidade, a.nome armazem_nome FROM movimentos_stock m
        JOIN produtos p ON p.id=m.produto_id LEFT JOIN armazens a ON a.id=m.armazem_id ORDER BY m.data DESC, m.id DESC LIMIT 500`);
      if (r1 === 'transferir' && m === 'POST') {
        const qtd = Number(body.qtd);
        if (!(qtd > 0) || !body.produto_id || !body.de || !body.para || body.de === body.para) throw new HttpError(400, 'Dados de transferência inválidos');
        tx(() => {
          const base = { produto_id: body.produto_id, qtd, lote: body.lote || null, validade: body.validade || null, data: today(), motivo: 'Transferência', user_id: user.id };
          insert('movimentos_stock', { ...base, armazem_id: body.de, tipo: 'transf_saida' });
          insert('movimentos_stock', { ...base, armazem_id: body.para, tipo: 'transf_entrada' });
        });
        return { ok: true };
      }
      break;
    }
    case 'proteses': {
      const where = []; const params = [];
      const f = q.get('filtro');
      if (f === 'atraso') { where.push("pr.fase IN ('pedido','enviado','em_prova') AND pr.data_prevista < ?"); params.push(today()); }
      if (f === 'pendentes') where.push("pr.fase IN ('pedido','enviado','em_prova')");
      if (f === 'para_enviar') where.push("pr.fase='pedido'");
      if (f === 'na_clinica') where.push("pr.fase='recebido'");
      if (f === 'entregues') where.push("pr.fase='entregue'");
      if (f === 'canceladas') where.push("pr.fase='cancelado'");
      for (const c of ['laboratorio_id', 'medico_id', 'paciente_id']) if (q.get(c)) { where.push(`pr.${c}=?`); params.push(q.get(c)); }
      soMeus(user, 'pr.paciente_id', where, params);
      return all(`SELECT pr.*, p.nome paciente_nome, md.nome medico_nome, l.nome laboratorio_nome FROM proteses pr LEFT JOIN pacientes p ON p.id=pr.paciente_id
        LEFT JOIN medicos md ON md.id=pr.medico_id LEFT JOIN laboratorios l ON l.id=pr.laboratorio_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY pr.data_prevista, pr.id DESC`, ...params);
    }
    case 'estatisticas': return estatisticas(q, user);
    case 'revisoes': { // última consulta realizada há mais de um ano e nenhuma marcação futura
      const params = [], meus = soMeus(user, 'p.id', [], params).map(w => 'AND ' + w).join('');
      return all(`SELECT p.id, p.numero, p.nome, p.telemovel, p.email, p.sms_ok, u.ultima FROM pacientes p
        JOIN (SELECT m.paciente_id, MAX(m.inicio) ultima FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE e.categoria='REALIZADAS' GROUP BY m.paciente_id) u ON u.paciente_id=p.id
        WHERE p.ativo=1 AND u.ultima < substr(agora('-1 year'),1,10)
          AND NOT EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=p.id AND f.inicio > agora() AND COALESCE(fe.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS'))
          ${meus} ORDER BY u.ultima`, ...params);
    }
    case 'aniversarios': {
      const de = q.get('de') || today(); const ate = q.get('ate') || de;
      const md = s => s.slice(5);
      const params = [], where = soMeus(user, 'id', ['ativo=1', 'data_nasc IS NOT NULL'], params);
      const rows = all(`SELECT id, numero, nome, data_nasc, telemovel, email, sms_ok FROM pacientes WHERE ${where.join(' AND ')} ORDER BY substr(data_nasc,6)`, ...params);
      return rows.filter(r => md(de) <= md(ate) ? (md(r.data_nasc) >= md(de) && md(r.data_nasc) <= md(ate)) : (md(r.data_nasc) >= md(de) || md(r.data_nasc) <= md(ate)));
    }
    case 'sms': {
      if ((r1 === 'preparar' || r1 === 'enviar') && m === 'POST') return enviarMensagens({ ...body, enviar: r1 === 'enviar' }, user, baseDe(req));
      if (r1 === 'historico') {
        const params = [], where = soMeus(user, 'h.paciente_id', [], params);
        // campanhas e mensagens a contactos comerciais são do Comercial (admin e receção): os outros perfis não as veem
        if (!['admin', 'rececao'].includes(user.perfil)) where.push("COALESCE(h.origem,'manual') <> 'campanha' AND h.contacto_id IS NULL");
        // filtros: origem (manual, confirmacao, lembrete, falta, aniversario, revisao, posconsulta, campanha…) e resultado
        const RES = { enviado: ['enviado'], falhou: ['erro'], 'sem-consentimento': ['sem consentimento'], 'sem-contacto': ['sem número', 'sem e-mail'], preparado: ['preparado'] }[q.get('resultado')];
        if (q.get('origem')) { where.push("COALESCE(h.origem,'manual') = ?"); params.push(q.get('origem')); }
        if (RES) { where.push(`h.estado IN (${RES.map(() => '?').join(',')})`); params.push(...RES); }
        await COM.reenviarFila({ prazo: Date.now() + 8e3 }); // quem abre o histórico vê já o resultado das tentativas que venceram
        // a carga do reenvio (o e-mail tal como ia sair) não vai para o ecrã; um contacto sem ficha aparece pelo nome
        return all(`SELECT h.*, COALESCE(p.nome, c.nome) paciente_nome FROM sms_historico h LEFT JOIN pacientes p ON p.id=h.paciente_id LEFT JOIN contactos c ON c.id=h.contacto_id AND h.paciente_id IS NULL
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.id DESC LIMIT 500`, ...params).map(({ carga, ...h }) => ({ ...h, max_reenvios: COM.MAX_REENVIOS }));
      }
      if (r1 === 'reenviar' && m === 'POST') { // voltar a tentar uma mensagem falhada: receção e administrador, com as salvaguardas do reenvio automático
        if (!['admin', 'rececao'].includes(user.perfil)) throw new HttpError(403, 'Só a receção e os administradores podem reenviar mensagens.');
        return COM.reenviarManual(body.id, user);
      }
      if (r1 === 'teste' && m === 'POST') {
        requireAdmin(user);
        const cfg = D.getConfig();
        if (!(body.canal === 'email' ? emailConfigurado(cfg) : smsConfigurado(cfg))) throw new HttpError(400, `Configure primeiro o envio de ${body.canal === 'email' ? 'e-mail (SMTP)' : 'SMS'}`);
        try {
          if (body.canal === 'email') await COM.emailDeTeste(cfg, body.para); // com o aspeto das mensagens a sério (logótipo, botões)
          else await COM.enviarSMS(cfg, { para: body.para, texto: 'Teste de SMS: ' + (cfg.clinica_nome || 'Clínica') });
        } catch (e) { throw new HttpError(502, 'O envio falhou: ' + e.message); } // o admin precisa do motivo para corrigir a configuração
        return { ok: true };
      }
      if (r1 === 'estado') { const c = D.getConfig(); return { email: emailConfigurado(c), sms: smsConfigurado(c) }; }
      if (r1 === 'marcar-enviado' && m === 'POST') { for (const hid of lista(body.ids)) run("UPDATE sms_historico SET estado='enviado' WHERE id=?", hid); return { ok: true }; }
      break;
    }
    case 'dashboard': {
      const d = today(), pAniv = [d.slice(5)], wAniv = soMeus(user, 'id', ['ativo=1', 'substr(data_nasc,6)=?'], pAniv);
      const marc = all(`${AGENDA_SQL} WHERE m.inicio >= ? AND m.inicio < ? ORDER BY m.inicio`, d, d + 'U'); // intervalo (não LIKE): usa o índice
      const conta = (t, where, ...params) => get(`SELECT COUNT(*) n FROM ${t} WHERE ${soMeus(user, 'paciente_id', where, params).join(' AND ')}`, ...params).n;
      const ambito = ambitoDe(user); // totais em euros: a clínica só para admin/receção; o médico vê os seus atos de hoje; os outros perfis nada
      return {
        ambito,
        hoje: agendaPara(user, marc),
        pedidos_desmarcacao: listagem('pedidos-desmarcacao', new URLSearchParams(), user).rows.map(r => ({ id: r.id, paciente_nome: r.paciente_nome, telemovel: r.telemovel, inicio: r.inicio, motivo: r.desmarcar_motivo })),
        vagas_por_validar: ['admin', 'rececao'].includes(user.perfil) ? AUTO.vagaPedidos() : [], // pedidos de vaga da lista de espera (automacoes.js)
        vagas_decididas: ['admin', 'rececao'].includes(user.perfil) ? AUTO.vagaDecididas() : [], // decididas há pouco: ainda se pode voltar atrás
        proteses_atraso: conta('proteses', ["fase IN ('pedido','enviado','em_prova')", 'data_prevista < ?'], d),
        proteses_clinica: conta('proteses', ["fase='recebido'"]),
        stock_alertas: existencias(new URLSearchParams()).filter(p => p.alertas.some(a => a !== 'ideal')).length,
        aniversarios: all(`SELECT id, nome, data_nasc FROM pacientes WHERE ${wAniv.join(' AND ')} ORDER BY id`, ...pAniv),
        faturado_hoje: ambito === 'clinica' ? r2(get(`SELECT COALESCE(SUM(CASE WHEN tipo='NC' THEN -total ELSE total END),0) s FROM documentos WHERE estado='emitido' AND formacao=0 AND tipo IN ${SQL_FAT} AND data=?`, d).s)
          : ambito === 'medico' ? r2(get(`SELECT COALESCE(SUM(${SQL_ATO}),0) s ${SQL_ATOS} AND d.data=? AND ${SQL_MED_ATO}=?`, d, user.medico_id ?? -1).s) : undefined,
        recebido_hoje: ambito === 'clinica' ? r2(get("SELECT COALESCE(SUM(valor),0) s FROM pagamentos WHERE estado='ativo' AND data=?", d).s) : undefined,
        orcamentos_abertos: conta('orcamentos', ["estado='aberto'"]),
        feriado: feriadosAno(new Date().getFullYear()).find(f => f.data === d) || null,
      };
    }
    case 'anexos': if (m === 'GET' && id && r2_ === 'ficheiro') { ANX.servir(res, id); return undefined; } break;
    case 'admin': { // painel do administrador: o estado do sistema numa só leitura (só GET, só administradores)
      requireAdmin(user);
      // DEMO=1 num alojamento: a faturação de demonstração faz-se aos lotes; o painel do administrador pede o lote seguinte enquanto houver (demo-faturacao.js)
      if (r1 === 'demo' && m === 'POST') { DEMOFAT.continuar(5000); return { pendente: DEMOFAT.estado() }; }
      // Repor os dados de demonstração (só DEMO=1 num alojamento, com a palavra-passe do administrador): esvazia a base de dados inteira e termina
      // este processo; o arranque seguinte encontra a base vazia e volta a criar tudo (esquema, administrador de ADMIN_PASSWORD, demonstração).
      if (r1 === 'demo-repor' && m === 'POST') {
        if (process.env.DEMO !== '1' || !D.remoto) throw new HttpError(400, 'Só é possível repor os dados numa instalação de demonstração alojada (DEMO=1)');
        if (!D.checkPassword(String(body.password || ''), get('SELECT pass_hash FROM users WHERE id=?', user.id).pass_hash)) throw new HttpError(400, 'Palavra-passe incorreta');
        D.db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
        setTimeout(() => process.exit(0), 500).unref();
        return { ok: true };
      }
      if (m !== 'GET') throw new HttpError(405, 'Método não suportado');
      const c = D.getConfig(), d = today(), mes = d.slice(0, 7), f = FISCAL.api('GET', 'estado', null, {}, user, res), cp = estadoCopias();
      const ant = D.addDays(mes + '-01', -1).slice(0, 7); // mês anterior: o SAF-T entrega-se até ao dia 5 do mês seguinte
      const n = (sql, ...p) => Number(get(sql, ...p).n);
      const ultimaCopia = cp.descarregada_em || null, desde = (ultimaCopia || c.instalado_em || d).slice(0, 10);
      return {
        alojamento: D.remoto ? 'remoto' : 'local', versao: JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version,
        fiscal: { ambiente: f.ambiente, pronto: f.pronto, bloqueada: f.bloqueada, integridade_ok: f.integridade?.ok !== false, chave: f.chave_presente,
          falta: f.checklist.filter(x => !x.ok).map(x => x.item), series: n("SELECT COUNT(*) n FROM series_fiscais WHERE estado='A' AND ambiente=?", f.ambiente) },
        copia: { ultima: ultimaCopia, dias: Math.round((new Date(d) - new Date(desde)) / 864e5), automaticas: cp.automaticas, remoto: !!cp.remoto },
        cheques: CHEQUE.painel(), qualidade: QUALIDADE.painel(), convencoes: CONV.painel(),
        segredos: D.estadoSegredos(), // palavra-passe do SMTP e token de SMS: cifrados? (nunca os valores)
        saft: { mes: ant, documentos: n("SELECT COUNT(*) n FROM documentos WHERE legado IS DISTINCT FROM 1 AND formacao=0 AND substr(data,1,7)=?", ant), enviado: !!SAFT.enviados()[ant] },
        mensagens: { email: emailConfigurado(c), sms: smsConfigurado(c), lembretes: c.lembrete_auto === '1' && !!c.lembrete_modelo_id, automaticos: COM.AUTOMATISMOS.filter(k => c[k + '_auto'] === '1').length, url_publica: !!COM.baseUrl(baseDe(req)), cron: !D.remoto || (process.env.CRON_SECRET || '').length >= 16 },
        utilizadores: { ativos: n('SELECT COUNT(*) n FROM users WHERE ativo=1'), por_mudar_pw: n('SELECT COUNT(*) n FROM users WHERE ativo=1 AND trocar_pw=1'),
          sem_medico: n("SELECT COUNT(*) n FROM users WHERE ativo=1 AND perfil='medico' AND medico_id IS NULL"),
          falhados_24h: n("SELECT COUNT(*) n FROM logs WHERE acao='login falhado' AND data > agora('-24 hours')"),
          sessoes: all(`SELECT u.nome, u.perfil, MAX(s.criado_em) desde, COUNT(*) n FROM sessions s JOIN users u ON u.id=s.user_id
            WHERE s.criado_em > agora('-12 hours') GROUP BY u.id, u.nome, u.perfil ORDER BY 3 DESC`) },
        numeros: { pacientes: n('SELECT COUNT(*) n FROM pacientes WHERE ativo=1'), pacientes_mes: n('SELECT COUNT(*) n FROM pacientes WHERE substr(criado_em,1,7)=?', mes),
          marcacoes_mes: n('SELECT COUNT(*) n FROM marcacoes WHERE inicio >= ? AND inicio < ?', mes, mes + 'U'),
          documentos_mes: n("SELECT COUNT(*) n FROM documentos WHERE estado='emitido' AND formacao=0 AND substr(data,1,7)=?", mes),
          faturado_mes: r2(get(`SELECT COALESCE(SUM(CASE WHEN tipo='NC' THEN -total ELSE total END),0) s FROM documentos WHERE estado='emitido' AND formacao=0 AND tipo IN ${SQL_FAT} AND substr(data,1,7)=?`, mes).s),
          recebido_mes: r2(get("SELECT COALESCE(SUM(valor),0) s FROM pagamentos WHERE estado='ativo' AND substr(data,1,7)=?", mes).s) },
        dados: { demo_repor: process.env.DEMO === '1' && D.remoto, demo_faturacao: DEMOFAT.estado(), base_bytes: n('SELECT pg_database_size(current_database()) n'), ...get("SELECT COUNT(*)::int ficheiros, COALESCE(SUM(tamanho),0)::float ficheiros_bytes FROM ficheiros WHERE starts_with(caminho, 'anexos/')") },
        atividade: all('SELECT l.data, l.acao, l.detalhe, u.nome user_nome FROM logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 12'),
      };
    }
    case 'logs': requireAdmin(user);
      return all('SELECT l.*, u.nome user_nome FROM logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 1000');
    case 'fiscal': // faturação certificada: só administradores
      requireAdmin(user);
      if (m === 'POST' && r1 === 'formacao') { // modo de formação: só nesta sessão
        run('UPDATE sessions SET formacao=? WHERE token=?', body.ativo ? 1 : 0, sidDe(req));
        D.log(user.id, 'modo de formação', body.ativo ? 'ligado' : 'desligado');
        return { formacao: !!body.ativo };
      }
      return FISCAL.api(m, r1, /^\d+$/.test(r2_ || '') ? Number(r2_) : null, body, user, res);
    case 'automacoes': return AUTO.rota(m, r1, r2_, body, user, q, baseDe(req)); // só admin e receção (o módulo recusa os outros perfis)
    case 'comercial': return COMERCIAL.api(m, parts, body, user, q); // só admin e receção (o módulo recusa os outros perfis)
    case 'saft': requireAdmin(user); return SAFT.api(m, r1, q, user, res, body); // SAF-T (PT): só administradores
    case 'backup': requireAdmin(user);
      if (r1 === 'estado') return estadoCopias();
      D.log(user.id, await backup(res, q) ? 'backup' : 'backup falhou', q.get('parte') ? `parte=${q.get('parte')}${q.get('pagina') ? ' ' + Number(q.get('pagina')) : ''}` : ''); return undefined;
  }
  throw new HttpError(404, 'Rota não encontrada');
}

// ---------- ficheiros estáticos ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
// aplicação interna: só código, estilos, tipos de letra e imagens servidos daqui; nada de código em linha (os style="" ficam: 'unsafe-inline' só nos estilos).
// img: data: (ícone, logótipo nos documentos) e blob: (pré-visualizações de ficheiros escolhidos); os documentos em srcdoc herdam esta política
const CSP_APP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
function serveStatic(req, res, url) {
  let p; try { p = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Endereço inválido'); }
  if (p === '/') p = '/index.html';
  if (p.includes('\0')) throw new HttpError(404, 'Não encontrado');
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': ['.woff2', '.webp'].includes(path.extname(file)) ? 'max-age=604800' : 'no-cache', 'Content-Security-Policy': CSP_APP });
    res.end(data);
  });
}

// modo remoto, base de dados vazia e sem ADMIN_PASSWORD (db.js: faltaAdmin): não há utilizadores nem forma de dar a primeira palavra-passe
const MSG_FALTA_ADMIN = 'A aplicação ainda não foi configurada: defina ADMIN_PASSWORD nas variáveis de ambiente do alojamento e volte a abrir.';
// DB_CONTAR=1 (diagnóstico): cada resposta leva em X-DB-Queries quantas idas à base de dados o pedido fez (com o Neon, cada uma é uma ida à rede)
const MSG_CHAVE = 'Os dados dos pacientes estão cifrados e a chave desta instalação não é a que os cifrou. Reponha o valor de SEGREDO_APP (ou o ficheiro segredo-app.key) e volte a abrir. Nada foi alterado.';
const MSG_PARADA = D.chaveErrada ? MSG_CHAVE : MSG_FALTA_ADMIN;
const CONTAR = process.env.DB_CONTAR === '1';
// cada pedido tem o seu contexto de leitura (db.js: restringir)
const tratar = (req, res) => D.pedido(() => tratarPedido(req, res));
async function tratarPedido(req, res) {
  if (CONTAR) { const n0 = D.db.instrucoes, wh = res.writeHead; res.writeHead = function (...a) { res.setHeader('X-DB-Queries', D.db.instrucoes - n0); return wh.apply(res, a); }; }
  if (HTTPS) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  // base de todas as respostas (as páginas públicas põem os seus, mais apertados, por cima): o tipo é o declarado, a aplicação não se
  // mostra dentro de páginas de outros sítios e as ligações para fora não levam o endereço de onde se veio
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'same-origin');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (D.faltaAdmin) {
      if (url.pathname.startsWith('/api/')) return send(res, 503, { erro: MSG_PARADA, codigo: D.chaveErrada ? 'chave' : 'falta_admin' });
      return send(res, 503, `<!doctype html><html lang="pt"><meta charset="utf-8"><title>Configuração em falta</title><body style="font-family:sans-serif;max-width:40em;margin:15vh auto;padding:0 1em"><h1>Configuração em falta</h1><p>${MSG_PARADA}</p></body></html>`,
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    if (url.pathname.startsWith('/c/')) return await COM.paginaPublica(req, res, url, ipDe(req)); // respostas do paciente às mensagens: sem sessão, com token
    if (url.pathname.startsWith('/r/')) return await AUTO.paginaPublica(req, res, url, ipDe(req)); // aceitar uma vaga, avaliar a consulta: sem sessão, com token
    if (url.pathname === '/portal' || url.pathname.startsWith('/portal/')) return await PORTAL.tratar(req, res, url); // Área do paciente: sessão própria, nunca a das contas internas
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url);
    const out = await api(req, res, url);
    if (out !== undefined && !res.headersSent) send(res, 200, out);
  } catch (e) {
    // 22xxx (Postgres): um valor que não cabe no tipo da coluna, por exemplo texto num campo numérico — é um pedido errado, não um erro do servidor
    const valor = !e.status && /^22\w{3}$/.test(e.code);
    const status = e.status || (e.code === 'ERR_INVALID_URL' || valor ? 400 : 500);
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { erro: status === 500 ? 'Erro interno' : valor ? 'Valor inválido' : e.message, ...(e.codigo && { codigo: e.codigo }), ...(status !== 500 && e.extra) });
  }
}
// um caminho que falte em HTTPS_CERT/HTTPS_KEY faz o arranque falhar (melhor do que cair em HTTP sem aviso)
// chave, triggers, reposição de cópias e verificação rápida de integridade
if (D.faltaAdmin) console.error(`\n  ${MSG_PARADA}\n`);
else run('INSERT INTO config VALUES (?,?) ON CONFLICT DO NOTHING', 'instalado_em', today()); // de quando conta o aviso da cópia de segurança enquanto nunca se descarregou nenhuma
if (!D.faltaAdmin && FISCAL.arranque().bloqueada) console.error('\n  ATENÇÃO: a verificação de integridade da faturação falhou. A emissão está bloqueada (Configuração › Faturação certificada).\n');
// o que foi gravado antes de haver chave fica cifrado agora; no alojamento, o que não couber neste arranque continua no cron e no botão do ecrã Segurança
try { D.cifrarPendentes(D.remoto ? { ms: 5000, se: true } : {}); } catch (e) { console.error('cifrar dados:', e.message); }
const server = HTTPS ? https.createServer({ cert: fs.readFileSync(CERT), key: fs.readFileSync(KEY) }, tratar) : http.createServer(tratar);

// rede local: cabeçalhos em 20 s (slowloris); 120 s para o pedido inteiro (anexos de 20 MB em Wi-Fi lento)
Object.assign(server, { headersTimeout: 20000, requestTimeout: 120000, keepAliveTimeout: 5000 });

// fecho limpo (Ctrl+C, fecho da janela, paragem do serviço): verifica a integridade fiscal como no arranque, para um problema ficar registado já e não só na manhã seguinte
function verificarAoFechar() {
  try {
    const v = FISCAL.verificar({ completo: false });
    console.log(`\n  Verificação de integridade ao fechar: ${v.ok ? `${v.verificados} documentos, sem problemas` : `${v.problemas.length} problema(s)${v.bloqueada ? ', a emissão fica bloqueada' : ''}`}`);
    return v;
  } catch (e) { console.error('verificação ao fechar:', e.message); return null; }
}

if (require.main === module) {
  let aFechar = false;
  for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => {
    if (aFechar) return; aFechar = true;
    verificarAoFechar();
    const sair = () => { try { D.db.close(); } catch { /* já fechada */ } process.exit(0); }; // fecho limpo do Postgres embutido (sem ele, o arranque seguinte recupera pelo WAL)
    server.close(sair); server.closeAllConnections();
    setTimeout(sair, 2000).unref();
  });
  setInterval(lembretesAutomaticos, 5 * 60 * 1000);
  setTimeout(lembretesAutomaticos, 15 * 1000);
  // (no modo remoto com processo permanente os lembretes continuam aqui — a marca na base de dados evita envios a dobrar com o cron — e a cópia automática não faz nada)
  // cópia de segurança automática do dia: 5 minutos depois de arrancar e depois de hora a hora (só faz alguma coisa se a de hoje ainda não existir)
  setTimeout(() => copiaAutomatica(), 5 * 60 * 1000).unref();
  setInterval(() => copiaAutomatica(), 60 * 60 * 1000).unref();
  server.listen(PORT, '0.0.0.0', () => {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`\n  Clínica Dentária: servidor ativo`);
    const esq = HTTPS ? 'https' : 'http';
    console.log(`  Neste computador:   ${esq}://localhost:${PORT}`);
    for (const ip of ips) console.log(`  Noutros postos:     ${esq}://${ip}:${PORT}`);
    console.log(`  Base de dados:      ${D.DB_FILE}\n`);
  });
  // opcional: quem escreve http://servidor:HTTP_REDIRECT_PORT é mandado para o endereço https
  const RED = Number(process.env.HTTP_REDIRECT_PORT);
  if (HTTPS && RED) http.createServer((req, res) => {
    let host; try { host = new URL('http://' + req.headers.host).hostname; } catch { host = 'localhost'; }
    res.writeHead(301, { Location: `https://${host}${PORT === 443 ? '' : ':' + PORT}${req.url}` }).end();
  }).listen(RED, '0.0.0.0', () => console.log(`  Redireciona http://…:${RED} para https\n`));
}

// handler: a função (req, res) sem servidor nem listen — é o que api/index.js entrega à Vercel
module.exports = { tratar, handler: tratar, lembretesAutomaticos, server, pascoa, r2, copiaAutomatica, verificarAoFechar };
