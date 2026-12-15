'use strict';
// =====================================================================================================================================
// Área do paciente (/portal): o paciente vê as suas consultas e faturas, marca (ou pede) consultas e mantém os seus dados.
// São dados de saúde à vista da Internet, por isso as regras são poucas e estão todas aqui:
// - Entra-se sem palavra-passe: o e-mail ou telemóvel da ficha recebe um código de 6 dígitos (10 min, uso único, 5 tentativas). A resposta ao
//   pedido do código é sempre igual, exista ou não a ficha, e demora o mesmo (atraso mínimo comum). Limites por endereço e por contacto, na
//   tabela tentativas_login (valem para todas as instâncias). Na base de dados ficam só o HMAC do código e o SHA-256 do token da sessão.
// - Sessão própria (cookie `psid`, só em /portal, HttpOnly, SameSite=Lax; 30 min parada, 12 h no máximo; tabela portal_sessoes). Não é uma
//   sessão das contas internas: /api/* nunca a lê, e o cookie interno (`sid`) não vale aqui.
// - A sessão é de um CONTACTO confirmado; as fichas a que chega são as ativas com esse contacto exato, lidas em cada pedido (pais e filhos
//   com o mesmo telemóvel: escolhe-se a pessoa). Cada leitura e escrita leva o paciente da sessão no WHERE: um id alheio dá 404.
// - Só sai o que é do paciente: consultas (sem notas), documentos emitidos em que ele é o adquirente, e a sua ficha administrativa.
//   Nada de notas clínicas, odontograma, anamnese, saldos ou documentos faturados a entidades.
// - Desligada (config portal_ativo ≠ 1) ou sem e-mail nem SMS configurado: todas as rotas respondem 404.
// - Tudo o que o paciente altera fica no log com "portal:".
// =====================================================================================================================================
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./db');
const COM = require('./comunicacao');
const IMP = require('./impressao');
const FISCAL = require('./fiscal');
const { TIPOS } = FISCAL;
const { all, get, run, tx } = D;

let S; // costuras do server.js: guardarMarcacao, feriadosAno, baseDe, ipDe, seguro, origemOk, readBody, TABLES
const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status }, codigo && { codigo });
const p2 = n => String(n).padStart(2, '0');
const dataLocal = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dataHora = (d = new Date()) => `${dataLocal(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; // como marcacoes.inicio
const minutos = h => { const [a, b] = String(h || '').split(':').map(Number); return a * 60 + (b || 0); };
const hhmm = t => `${p2(Math.floor(t / 60))}:${p2(t % 60)}`;
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const igual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// texto escrito pelo paciente: sem caracteres de controlo nem mudanças de linha, e sem começar por = + - @ (as listas exportam-se para folha de cálculo)
const texto = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[=+\-@\s]+/, '').trim().slice(0, max) || null;

const PUB = path.join(__dirname, 'public', 'portal');
const MIN = 60e3, JANELA = 15 * MIN; // janela dos limites (a limpeza da tabela tentativas_login apaga o que tem mais de 15 min)
const VALIDADE_CODIGO = 10 * MIN, MAX_TENTATIVAS = 5;
const SESSAO_PARADA = 30 * MIN, SESSAO_MAX = 12 * 60 * MIN;
const MAX_CODIGOS_DESTINO = 3, MAX_CODIGOS_IP = 10, MAX_ENTRADAS_IP = 20, MAX_NOVOS_IP = 3;
// por dia e por contacto: 12 códigos × 5 tentativas = 60 palpites em 1 000 000, venham de quantos endereços vierem
const MAX_CODIGOS_DIA = 12;
const FOTO_MAX = 2 * 1024 * 1024, FOTO_LADO = [16, 6000];
const ORIGEM = 'Área do paciente', ORIGEM_NOVO = 'Site/portal';
const PEDIDO = 'Pedido de marcação', SEGURO = 'Validar seguro';
const CONSENTIMENTO = 'Autorizou, no formulário «Quero ser paciente» da Área do paciente, ser contactado pela clínica por telefone, SMS e e-mail.';
// quem grava as marcações feitas pelo paciente: sem conta (id nulo no registo e no log); o perfil só serve a regra de atribuição do médico,
// que é a da receção (marcar com um médico dá-lhe acesso à ficha desse paciente)
const AUTOR = Object.freeze({ id: null, perfil: 'rececao', nome: ORIGEM });

const cfg = () => D.getConfig();
const ligado = c => COM.portalLigado(c);
const inteiro = (v, def, min, max) => { const n = Math.trunc(Number(v)); return v !== '' && v != null && Number.isFinite(n) && n >= min && n <= max ? n : def; };
const regras = c => ({ modo: c.portal_modo === 'direta' ? 'direta' : 'pedido', min_horas: inteiro(c.portal_antecedencia_h, 24, 0, 720),
  max_dias: inteiro(c.portal_max_dias, 60, 1, 365), max_futuras: inteiro(c.portal_max_futuras, 2, 1, 10) });

// ---------- segredo, contactos e limites ----------
function hmac(t) {
  let s = cfg().links_segredo;
  if (!s) { COM.token('p', 1); s = cfg().links_segredo; } // o segredo da instalação nasce no primeiro uso (comunicacao.js)
  return crypto.createHmac('sha256', s).update('portal|' + t).digest('hex');
}
const EMAIL_RE = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/;
// o que o paciente escreve → { canal, destino } normalizado, ou null. Telemóvel: só números portugueses (9 dígitos começados por 9)
function destinoDe(v) {
  const s = String(v ?? '').trim();
  if (!s || s.length > 200) return null;
  if (s.includes('@')) return EMAIL_RE.test(s) ? { canal: 'email', destino: s.toLowerCase() } : null;
  const m = /^(?:\+351|00351)?(9\d{8})$/.exec(s.replace(/[\s().-]/g, ''));
  return m ? { canal: 'sms', destino: m[1] } : null;
}
// fichas ativas com esse contacto EXATO (no telemóvel aceita-se o indicativo de Portugal escrito na ficha)
const SQL_DIGITOS = "regexp_replace(COALESCE(p.telemovel,''), '[^0-9]', '', 'g')";
function pessoasDe({ canal, destino }) {
  return canal === 'email'
    ? all('SELECT p.id, p.nome FROM pacientes p WHERE p.ativo=1 AND minusc(p.email)=minusc(?) ORDER BY p.nome, p.id LIMIT 20', destino)
    : all(`SELECT p.id, p.nome FROM pacientes p WHERE p.ativo=1 AND ${SQL_DIGITOS} IN (?,?,?) ORDER BY p.nome, p.id LIMIT 20`, destino, '351' + destino, '00351' + destino);
}
// soma 1 à chave e devolve quantas vão na janela em curso (janela fixa: começa no primeiro pedido)
function contar(chave) {
  return Number(get(`INSERT INTO tentativas_login AS f (chave, n, t) VALUES (?,1,?) ON CONFLICT (chave) DO UPDATE
    SET n = CASE WHEN excluded.t - f.t < ${JANELA} THEN f.n ELSE 0 END + 1, t = CASE WHEN excluded.t - f.t < ${JANELA} THEN f.t ELSE excluded.t END RETURNING n`, chave, Date.now()).n);
}
const contados = chave => { const f = get('SELECT n, t FROM tentativas_login WHERE chave=?', chave); return f && Date.now() - Number(f.t) < JANELA ? Number(f.n) : 0; };
const DEMASIADOS = () => erro(429, 'Demasiados pedidos. Aguarde 15 minutos e volte a tentar.');
const mascara = d => d.includes('@') ? d.replace(/^(.).*(@.*)$/, '$1…$2') : '…' + d.slice(-3);

// ---------- códigos ----------
const hashCodigo = (destino, finalidade, codigo) => hmac(`codigo|${finalidade}|${destino}|${codigo}`);
function novoCodigo({ canal, destino }, finalidade, extra = {}) {
  const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  tx(() => {
    const t = Date.now();
    run('DELETE FROM portal_codigos WHERE t < ?', t - 24 * 60 * MIN);
    run('DELETE FROM portal_sessoes WHERE criado < ?', t - SESSAO_MAX);
    run('UPDATE portal_codigos SET usado=1 WHERE destino=? AND finalidade=? AND usado=0', destino, finalidade); // só vale o último código pedido
    run('INSERT INTO portal_codigos (destino, canal, finalidade, codigo_hash, paciente_id, sessao, t) VALUES (?,?,?,?,?,?,?)',
      destino, canal, finalidade, hashCodigo(destino, finalidade, codigo), extra.paciente_id ?? null, extra.sessao ?? null, t);
  });
  return codigo;
}
// uso único e 5 tentativas por código: a tentativa conta-se ANTES de comparar (dois pedidos ao mesmo tempo não ganham tentativas)
function conferirCodigo(destino, finalidade, codigo, extra = {}) {
  const w = ['destino=?', 'finalidade=?', 'usado=0', 't > ?'], p = [destino, finalidade, Date.now() - VALIDADE_CODIGO];
  if (extra.paciente_id) { w.push('paciente_id=?', 'sessao=?'); p.push(extra.paciente_id, extra.sessao); }
  const c = get(`SELECT id, codigo_hash FROM portal_codigos WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT 1`, ...p);
  const certo = igual(c ? c.codigo_hash : hmac('nenhum'), hashCodigo(destino, finalidade, codigo));
  if (!c || !run('UPDATE portal_codigos SET tentativas=tentativas+1 WHERE id=? AND usado=0 AND tentativas < ?', c.id, MAX_TENTATIVAS).changes) return false;
  return certo && run('UPDATE portal_codigos SET usado=1 WHERE id=? AND usado=0', c.id).changes === 1;
}
async function enviarCodigo(c, { canal, destino }, codigo, para = 'entrar na Área do paciente') {
  const clinica = c.clinica_nome || 'Clínica';
  const frase = `${codigo} é o seu código para ${para} (${clinica}). Vale 10 minutos. Não o partilhe com ninguém.`;
  if (canal === 'sms') return COM.enviarSMS(c, { para: destino, texto: frase });
  return COM.enviarEmail(c, { para: destino, assunto: `Código de acesso — ${clinica}`, auto: true,
    texto: `${frase}\n\nSe não pediu este código, ignore esta mensagem: ninguém entra sem ele.` });
}
// atraso mínimo comum: com ou sem ficha, a resposta demora o mesmo (o envio da mensagem cabe quase sempre dentro dele)
const atraso = () => { const f = process.env.PORTAL_ATRASO_MS; return f != null && f !== '' ? Number(f) || 0 : 1200 + crypto.randomInt(0, 800); };
const esperar = ate => new Promise(r => setTimeout(r, Math.max(0, ate - performance.now())));

async function pedirCodigo(req, body) {
  const c = cfg(), alvo = destinoDe(body.contacto), fim = performance.now() + atraso();
  if (!alvo) throw erro(400, 'Escreva o e-mail ou o telemóvel (9 dígitos) que deu à clínica.');
  if (!(alvo.canal === 'email' ? COM.emailConfigurado(c) : COM.smsConfigurado(c)))
    throw erro(400, alvo.canal === 'email' ? 'Nesta clínica o código é enviado por SMS: escreva o seu telemóvel.' : 'Nesta clínica o código é enviado por e-mail: escreva o seu e-mail.');
  if (contar('portal:ip:' + S.ipDe(req)) > MAX_CODIGOS_IP || contar('portal:d:' + hmac('destino|' + alvo.destino).slice(0, 32)) > MAX_CODIGOS_DESTINO) throw DEMASIADOS();
  if (pessoasDe(alvo).length && Number(get("SELECT COUNT(*) n FROM portal_codigos WHERE destino=? AND finalidade='entrar' AND t > ?", alvo.destino, Date.now() - 24 * 60 * MIN).n) >= MAX_CODIGOS_DIA) {
    D.log(null, 'portal: limite diário de códigos', `${alvo.canal} ${mascara(alvo.destino)}`); // a resposta não muda (não se revela que a ficha existe); a receção vê no registo
  } else if (pessoasDe(alvo).length) {
    const codigo = novoCodigo(alvo, 'entrar');
    try { await enviarCodigo(c, alvo, codigo); D.log(null, 'portal: código de entrada enviado', `${alvo.canal} ${mascara(alvo.destino)}`); }
    catch (e) { console.error('portal: envio do código:', e.message); D.log(null, 'portal: envio do código falhou', `${alvo.canal} ${mascara(alvo.destino)}: ${String(e.message).slice(0, 200)}`); }
  }
  await esperar(fim);
  return { ok: true, canal: alvo.canal }; // igual para um contacto que não existe
}

// ---------- sessão ----------
const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(p => { const i = p.indexOf('='); return i > 0 ? [p.slice(0, i).trim(), p.slice(i + 1).trim()] : ['', '']; }));
const cookie = (req, valor, idade) => `psid=${valor}; HttpOnly; Path=/portal; SameSite=Lax; Max-Age=${idade}${S.seguro(req) ? '; Secure' : ''}`;
const registarAcesso = pid => run(`INSERT INTO portal_pacientes (paciente_id, acesso_em) VALUES (?, agora()) ON CONFLICT (paciente_id) DO UPDATE SET acesso_em=excluded.acesso_em`, pid);

function entrar(req, res, body) {
  const ip = 'portal:e:' + S.ipDe(req);
  if (contados(ip) >= MAX_ENTRADAS_IP) throw DEMASIADOS();
  const alvo = destinoDe(body.contacto), codigo = String(body.codigo ?? '').replace(/\s/g, '');
  const falha = () => { contar(ip); return erro(401, 'Código incorreto ou expirado. Confirme os 6 dígitos ou peça um código novo.'); };
  if (!alvo || !/^\d{6}$/.test(codigo) || !conferirCodigo(alvo.destino, 'entrar', codigo)) throw falha();
  const pessoas = pessoasDe(alvo);
  if (!pessoas.length) throw falha(); // a ficha foi desativada (ou o contacto mudou) entre o pedido e a entrada
  const token = crypto.randomBytes(32).toString('base64url'), t = Date.now(), pid = pessoas.length === 1 ? pessoas[0].id : null;
  run('INSERT INTO portal_sessoes (token_hash, destino, canal, paciente_id, criado, visto) VALUES (?,?,?,?,?,?)', sha(token), alvo.destino, alvo.canal, pid, t, t);
  if (pid) registarAcesso(pid);
  D.log(null, 'portal: entrada', `${alvo.canal} ${mascara(alvo.destino)}${pid ? ' paciente=' + pid : ` (${pessoas.length} fichas)`}`);
  res.setHeader('Set-Cookie', cookie(req, token, SESSAO_MAX / 1000));
  return { ok: true, pessoa: pid, pessoas };
}
// → a sessão válida deste pedido (com as fichas a que chega) ou null
function lerSessao(req) {
  const t = cookies(req).psid;
  if (!t || !/^[\w-]{43}$/.test(t)) return null;
  const h = sha(t), s = get('SELECT * FROM portal_sessoes WHERE token_hash=?', h), agora = Date.now();
  if (!s) return null;
  if (agora - Number(s.criado) > SESSAO_MAX || agora - Number(s.visto) > SESSAO_PARADA) { run('DELETE FROM portal_sessoes WHERE token_hash=?', h); return null; }
  s.pessoas = pessoasDe(s);
  if (!s.pessoas.length) { run('DELETE FROM portal_sessoes WHERE token_hash=?', h); return null; } // já nenhuma ficha ativa tem este contacto
  if (!s.pessoas.some(p => p.id === s.paciente_id)) s.paciente_id = null;
  if (agora - Number(s.visto) > MIN) { run('UPDATE portal_sessoes SET visto=?, paciente_id=? WHERE token_hash=?', agora, s.paciente_id, h); if (s.paciente_id) registarAcesso(s.paciente_id); }
  return s;
}
function exigirSessao(req) { const s = lerSessao(req); if (!s) throw erro(401, 'A sessão terminou. Entre de novo com um código.', 'sessao'); return s; }
// o paciente em nome de quem o pedido é feito: SEMPRE o da sessão, nunca um id do pedido
function eu(s) { if (!s.paciente_id) throw erro(409, 'Escolha a pessoa.', 'escolher'); return s.paciente_id; }
function escolherPessoa(s, body) {
  const pid = Number(body.id);
  if (!s.pessoas.some(p => p.id === pid)) throw erro(404, 'Não encontrado');
  run('UPDATE portal_sessoes SET paciente_id=? WHERE token_hash=?', pid, s.token_hash); registarAcesso(pid);
  return { ok: true, pessoa: pid };
}
function estado(req) {
  const c = cfg(), s = lerSessao(req), r = regras(c);
  return { clinica: { nome: c.clinica_nome || 'Clínica', morada: [c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '), telefone: c.clinica_telefone || '', email: c.clinica_email || '' },
    canais: { email: COM.emailConfigurado(c), sms: COM.smsConfigurado(c) }, modo: r.modo,
    sessao: s ? { pessoa: s.paciente_id, pessoas: s.pessoas, contacto: mascara(s.destino) } : null };
}

// ---------- consultas e faturas ----------
// documentos que o paciente pode ver: emitidos (não anulados, não de formação), certificados, e em que o adquirente é ELE — um documento
// faturado à entidade (o nome ou o NIF do adquirente são os dela) não sai, nem orçamentos e pró-formas
function documentosDe(pid) {
  return all(`SELECT d.id, d.tipo, d.numero, d.data, d.total, d.ref_documento_id FROM documentos d LEFT JOIN entidades e ON e.id=d.entidade_id
    WHERE d.paciente_id=? AND d.estado='emitido' AND d.legado IS DISTINCT FROM 1 AND COALESCE(d.formacao,0)=0 AND d.tipo IN ('FT','FS','FR','NC','ND','RG')
      AND NOT (e.id IS NOT NULL AND (d.cliente_nome = e.nome OR (d.cliente_nif <> '999999990' AND d.cliente_nif = regexp_replace(COALESCE(e.nif,''), '[^0-9]', '', 'g'))))
    ORDER BY d.data DESC, d.id DESC LIMIT 500`, pid).map(d => ({ id: d.id, tipo: TIPOS[d.tipo] || d.tipo, numero: d.numero, data: d.data, total: d.total, ref: d.ref_documento_id }));
}
const ESTADO_PACIENTE = { REALIZADAS: 'Realizada', FALTAS: 'Faltou', INATIVAS: 'Desmarcada' };
const SQL_CONSULTA = `SELECT m.id, m.inicio, m.fim, m.confirmada_em, m.desmarcar_em, m.desmarcar_motivo, m.portal, md.nome medico, s.nome servico, e.nome estado_nome, COALESCE(e.categoria,'OUTRAS') categoria
  FROM marcacoes m LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id`;
function consultas(pid) {
  const agora = dataHora(), docs = documentosDe(pid), porId = new Map(docs.map(d => [d.id, d]));
  // como a aplicação liga documentos a consultas: os atos da consulta (tratamentos.marcacao_id) e o documento que os cobrou
  const liga = new Map();
  for (const r of all(`SELECT t.marcacao_id, t.documento_id FROM tratamentos t WHERE t.paciente_id=? AND t.marcacao_id IS NOT NULL AND t.documento_id IS NOT NULL
    UNION SELECT t.marcacao_id, l.documento_id FROM tratamentos t JOIN documento_linhas l ON l.tratamento_id=t.id WHERE t.paciente_id=? AND t.marcacao_id IS NOT NULL`, pid, pid)) {
    if (!porId.has(r.documento_id)) continue;
    if (!liga.has(r.marcacao_id)) liga.set(r.marcacao_id, new Set());
    liga.get(r.marcacao_id).add(r.documento_id);
  }
  for (const ids of liga.values()) for (const d of docs) if (d.ref && ids.has(d.ref)) ids.add(d.id); // recibos e notas de crédito dessas faturas
  const linhas = all(`${SQL_CONSULTA} WHERE m.paciente_id=? ORDER BY m.inicio DESC, m.id DESC LIMIT 300`, pid).map(m => {
    const futura = m.inicio > agora && m.categoria === 'OUTRAS';
    return { id: m.id, inicio: m.inicio, fim: m.fim, duracao: Math.max(0, Math.round((new Date(m.fim) - new Date(m.inicio)) / 60000)), medico: m.medico || '', tratamento: m.servico || 'Consulta',
      estado: ESTADO_PACIENTE[m.categoria] || (m.confirmada_em || m.estado_nome === 'Confirmada' ? 'Confirmada' : 'Marcada'), futura, pelo_paciente: !!m.portal,
      confirmada: futura && !!m.confirmada_em && !m.desmarcar_em, pediu_desmarcar: futura && !!m.desmarcar_em,
      documentos: m.categoria === 'REALIZADAS' ? [...(liga.get(m.id) || [])].map(id => porId.get(id)).sort((a, b) => a.id - b.id) : [] };
  });
  return { proximas: linhas.filter(l => l.futura).reverse(), passadas: linhas.filter(l => !l.futura), faturas: docs };
}
function consultaMinha(pid, id) {
  const m = get(`${SQL_CONSULTA} WHERE m.id=? AND m.paciente_id=?`, id, pid);
  if (!m) throw erro(404, 'Não encontrado');
  return m;
}
function responder(pid, id, acao, body) {
  const m = consultaMinha(pid, id);
  if (m.inicio <= dataHora() || m.categoria !== 'OUTRAS') throw erro(409, 'Esta consulta já não pode ser alterada aqui. Ligue para a clínica.');
  COM.responder(m, acao, body.motivo, ' (Área do paciente)');
  return { ok: true };
}
const icsTexto = t => String(t || '').replace(/[\\;,]/g, c => '\\' + c).replace(/\r?\n/g, '\\n');
const icsData = iso => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function ics(pid, id, res) {
  const m = consultaMinha(pid, id), c = cfg();
  const linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Clinica Dentaria//Area do paciente//PT', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:consulta-${m.id}@${sha(cfg().clinica_nome || 'clinica').slice(0, 12)}.portal`, `DTSTAMP:${icsData(new Date())}`, `DTSTART:${icsData(m.inicio)}`, `DTEND:${icsData(m.fim)}`,
    `SUMMARY:${icsTexto(`${m.servico || 'Consulta'} — ${c.clinica_nome || 'Clínica'}`)}`, `LOCATION:${icsTexto([c.clinica_nome, c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '))}`,
    `DESCRIPTION:${icsTexto([m.medico && 'Com ' + m.medico, c.clinica_telefone && 'Telefone da clínica: ' + c.clinica_telefone].filter(Boolean).join('\n'))}`, 'END:VEVENT', 'END:VCALENDAR'];
  res.writeHead(200, { ...CAB, 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="consulta-${m.inicio.slice(0, 10)}.ics"` });
  res.end(linhas.join('\r\n') + '\r\n');
}
// 2.ª via: o mesmo HTML e o mesmo caminho da reimpressão interna (GET …/html?via=2) — não cria documento nem mexe no contador de impressões
function documento(pid, id, res) {
  if (!documentosDe(pid).some(d => d.id === id)) throw erro(404, 'Não encontrado');
  res.writeHead(200, { ...IMP.CABECALHOS, 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  res.end(IMP.documentoHtml(id, { via: 2 }));
}

// ---------- marcar ----------
const servicosMarcaveis = () => all('SELECT id, nome, duracao_min, especialidade_id FROM servicos WHERE ativo=1 AND portal=1 ORDER BY nome, id');
function servicoMarcavel(id) {
  const s = get('SELECT id, nome, duracao_min, especialidade_id FROM servicos WHERE id=? AND ativo=1 AND portal=1', Number(id) || 0);
  if (!s) throw erro(400, 'Este tratamento não pode ser marcado aqui. Ligue para a clínica.');
  return s;
}
// quem faz o tratamento: os médicos ativos da especialidade dele; sem especialidade (ou sem ninguém dela), todos os ativos
function medicosDe(serv) {
  const ms = all('SELECT id, nome, especialidade_id FROM medicos WHERE ativo=1 ORDER BY nome, id');
  const esp = ms.filter(m => serv.especialidade_id && m.especialidade_id === serv.especialidade_id);
  return (esp.length ? esp : ms).map(m => ({ id: m.id, nome: m.nome }));
}
const duracao = serv => Math.min(600, Math.max(5, Number(serv.duracao_min) || 30));
const maisDias = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return dataLocal(d); };
const ATIVAS = "(m.estado_id IS NULL OR m.estado_id NOT IN (SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS')))";
// Vagas reais de `de` a `ate` para um tratamento e um conjunto de médicos: dentro do horário e dos dias de trabalho da clínica, fora de
// feriados, sem bater em marcações ativas nem bloqueios do médico (ou de todos), com um gabinete livre (se a clínica os usa), sem
// sobreposição com outra marcação do próprio paciente, e dentro da antecedência mínima e máxima. As mesmas regras da agenda interna
// (pesquisa-vagas e guardarMarcacao), lidas em três consultas para o intervalo todo.
function vagas(pid, serv, medicos, de, ate, c, r) {
  const dur = duracao(serv), agora = new Date();
  const minimo = dataHora(new Date(agora.getTime() + r.min_horas * 3600e3)), ultimo = maisDias(dataLocal(agora), r.max_dias);
  if (de < minimo.slice(0, 10)) de = minimo.slice(0, 10);
  if (ate > ultimo) ate = ultimo;
  if (de > ate || !medicos.length) return [];
  const hMin = minutos(c.agenda_inicio || '08:00'), hMax = minutos(c.agenda_fim || '20:00');
  const diasSemana = String(c.agenda_dias || '1,2,3,4,5').split(',').filter(Boolean).map(Number);
  const passo = dur < 30 ? Math.max(15, Number(c.agenda_intervalo) || 15) : 30;
  const marc = all(`SELECT m.medico_id, m.gabinete_id, m.paciente_id, m.inicio, m.fim FROM marcacoes m WHERE m.inicio >= ? AND m.inicio < ? AND ${ATIVAS}`, maisDias(de, -1), ate + 'U');
  const bloq = all('SELECT medico_id, inicio, fim FROM bloqueios WHERE inicio <= ? AND fim >= ?', ate + 'T23:59', de + 'T00:00');
  const gabs = all('SELECT id FROM gabinetes WHERE ativo=1 ORDER BY id').map(g => g.id);
  const fer = {}, feriado = dia => (fer[dia.slice(0, 4)] ||= new Set(S.feriadosAno(Number(dia.slice(0, 4))).map(x => x.data))).has(dia);
  const out = [];
  for (let dia = de; dia <= ate; dia = maisDias(dia, 1)) {
    if (!diasSemana.includes(new Date(dia + 'T12:00:00').getDay()) || feriado(dia)) continue;
    const doDia = marc.filter(m => m.inicio < dia + 'U' && m.fim > dia), horas = [];
    for (let t = hMin; t + dur <= hMax; t += passo) {
      const ini = `${dia}T${hhmm(t)}`, fim = `${dia}T${hhmm(t + dur)}`, bate = m => m.inicio < fim && m.fim > ini;
      if (ini < minimo || doDia.some(m => m.paciente_id === pid && bate(m))) continue;
      const livres = medicos.filter(mid => !doDia.some(m => m.medico_id === mid && bate(m)) && !bloq.some(b => (b.medico_id === mid || b.medico_id == null) && bate(b)));
      const gab = gabs.find(g => !doDia.some(m => m.gabinete_id === g && bate(m)));
      if (!livres.length || (gabs.length && gab === undefined)) continue;
      // "qualquer médico": fica o que tem o dia mais livre
      livres.sort((a, b) => doDia.filter(m => m.medico_id === a).length - doDia.filter(m => m.medico_id === b).length || a - b);
      horas.push({ hora: hhmm(t), fim, medicos: livres, gabinete: gab ?? null });
    }
    if (horas.length) out.push({ dia, horas });
  }
  return out;
}
const futurasDoPaciente = pid => Number(get(`SELECT COUNT(*) n FROM marcacoes m WHERE m.paciente_id=? AND m.portal=1 AND m.inicio > ? AND ${ATIVAS}`, pid, dataHora()).n);
const pedidosAbertos = pid => all(`SELECT id, interesse, criado_em FROM contactos WHERE paciente_id=? AND origem=? AND estado IN ('novo','contactado') AND interesse LIKE ? ORDER BY id DESC LIMIT 10`, pid, ORIGEM, PEDIDO + '%');
function marcarInfo(pid) {
  const c = cfg(), r = regras(c);
  return { ...r, servicos: servicosMarcaveis().map(s => ({ id: s.id, nome: s.nome, duracao: duracao(s), medicos: medicosDe(s) })), futuras: r.modo === 'direta' ? futurasDoPaciente(pid) : 0,
    pedidos: pedidosAbertos(pid).map(p => ({ texto: p.interesse, quando: p.criado_em })) };
}
function candidatos(serv, medicoId) {
  const ms = medicosDe(serv), mid = Number(medicoId) || 0, cand = mid ? ms.filter(m => m.id === mid) : ms;
  if (!cand.length) throw erro(400, 'Escolha um médico da lista.');
  return cand;
}
function vagasApi(pid, q) {
  const c = cfg(), r = regras(c);
  if (r.modo !== 'direta') throw erro(409, 'Nesta clínica as marcações são feitas por pedido.');
  const serv = servicoMarcavel(q.get('servico_id')), cand = candidatos(serv, q.get('medico_id'));
  const de = /^\d{4}-\d\d-\d\d$/.test(q.get('de') || '') && q.get('de') > dataLocal() ? q.get('de') : dataLocal();
  const dias = vagas(pid, serv, cand.map(m => m.id), de, maisDias(de, 13), c, r);
  const nomes = new Map(cand.map(m => [m.id, m.nome]));
  return { de, seguinte: maisDias(de, 14) <= maisDias(dataLocal(), r.max_dias) ? maisDias(de, 14) : null,
    dias: dias.map(d => ({ dia: d.dia, horas: d.horas.map(h => ({ hora: h.hora, medico: nomes.get(h.medicos[0]) })) })) };
}
const INDISPONIVEL = () => erro(409, 'Esse horário já não está disponível. Escolha outro.', 'indisponivel');
function marcar(pid, body, req) {
  const c = cfg(), r = regras(c);
  if (r.modo !== 'direta') throw erro(409, 'Nesta clínica as marcações são feitas por pedido.');
  const serv = servicoMarcavel(body.servico_id), cand = candidatos(serv, body.medico_id), ini = String(body.inicio || '');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(ini) || Number.isNaN(new Date(ini).getTime())) throw erro(400, 'Escolha o dia e a hora.');
  // dentro da transação (as transações de escrita ficam em fila entre instâncias): de dois pacientes no mesmo horário, o segundo já o encontra ocupado
  const id = tx(() => {
    if (futurasDoPaciente(pid) >= r.max_futuras)
      throw erro(409, `Já tem ${r.max_futuras} ${r.max_futuras === 1 ? 'consulta marcada' : 'consultas marcadas'} por si. Para marcar mais, ligue para a clínica.`, 'limite');
    const dia = ini.slice(0, 10), v = vagas(pid, serv, cand.map(m => m.id), dia, dia, c, r)[0]?.horas.find(h => h.hora === ini.slice(11));
    if (!v) throw INDISPONIVEL();
    let m;
    try { m = S.guardarMarcacao(null, { paciente_id: pid, medico_id: v.medicos[0], gabinete_id: v.gabinete, servico_id: serv.id, inicio: ini, fim: v.fim }, AUTOR, S.baseDe(req)); }
    catch (e) { if (e.status === 409) throw INDISPONIVEL(); throw e; }
    run('UPDATE marcacoes SET portal=1 WHERE id=?', m.id);
    D.log(null, 'portal: marcação pelo paciente', `paciente=${pid} marcação=${m.id} ${ini}`);
    return m.id;
  });
  return { ok: true, id };
}
const ALTURAS = { manha: 'manhãs', tarde: 'tardes', fim: 'fim do dia' }, SEMANA = { 1: 'seg', 2: 'ter', 3: 'qua', 4: 'qui', 5: 'sex', 6: 'sáb' };
// "Por pedido": um contacto do funil ligado ao paciente, em estado novo — é o que o Comercial › Hoje mostra em "Novo contacto"
function pedir(pid, body) {
  const serv = servicoMarcavel(body.servico_id), med = Number(body.medico_id) ? candidatos(serv, body.medico_id)[0] : null;
  const alturas = (Array.isArray(body.alturas) ? body.alturas : []).filter(a => Object.hasOwn(ALTURAS, a)).map(a => ALTURAS[a]);
  const dias = (Array.isArray(body.dias) ? body.dias : []).filter(d => Object.hasOwn(SEMANA, d)).map(d => SEMANA[d]);
  const nota = texto(body.nota, 300);
  const p = get('SELECT nome, telemovel, email FROM pacientes WHERE id=?', pid);
  return tx(() => {
    if (pedidosAbertos(pid).length >= 2) throw erro(409, 'Já tem pedidos à espera de resposta. A clínica vai contactá-lo em breve.', 'limite');
    const interesse = [`${PEDIDO}: ${serv.nome}${med ? ' com ' + med.nome : ''}`, [...new Set(alturas)].join(', '), [...new Set(dias)].join(', '), nota && `«${nota}»`].filter(Boolean).join(' · ').slice(0, 200);
    const id = Number(run('INSERT INTO contactos (nome, telemovel, email, origem, interesse, notas, estado, paciente_id) VALUES (?,?,?,?,?,?,?,?)',
      p.nome, p.telemovel, p.email, ORIGEM, interesse, nota, 'novo', pid).lastInsertRowid);
    D.log(null, 'portal: pedido de marcação', `paciente=${pid} contacto=${id}`);
    return { ok: true };
  });
}
// Quem ainda não é paciente não se regista aqui: deixa o contacto, que entra no funil do Comercial. A resposta é sempre a mesma.
function querSerPaciente(req, body) {
  if (contar('portal:n:' + S.ipDe(req)) > MAX_NOVOS_IP) throw DEMASIADOS();
  const nome = texto(body.nome, 120), tel = destinoDe(body.telemovel), email = String(body.email ?? '').trim().slice(0, 200) || null;
  if (!nome || nome.length < 3) throw erro(400, 'Escreva o seu nome.');
  if (!tel || tel.canal !== 'sms') throw erro(400, 'Escreva um telemóvel com 9 dígitos.');
  if (email && !EMAIL_RE.test(email)) throw erro(400, 'O e-mail não parece válido.');
  if (body.consentimento !== true) throw erro(400, 'Para a clínica o poder contactar, tem de dar o seu consentimento.');
  tx(() => {
    // o mesmo telemóvel já deixou um pedido em aberto: não se repete (nem se diz)
    if (get(`SELECT 1 FROM contactos WHERE origem=? AND estado IN ('novo','contactado') AND regexp_replace(COALESCE(telemovel,''), '[^0-9]', '', 'g')=?`, ORIGEM_NOVO, tel.destino)) return;
    const id = Number(run("INSERT INTO contactos (nome, telemovel, email, origem, interesse, consent_data, consent_texto, estado) VALUES (?,?,?,?,?,?,?,'novo')",
      nome, tel.destino, email, ORIGEM_NOVO, 'Quero ser paciente', dataLocal(), CONSENTIMENTO).lastInsertRowid);
    D.log(null, 'portal: novo contacto', `contacto=${id}`);
  });
  return { ok: true };
}

// ---------- perfil ----------
const CAMINHO_FOTO = pid => `fotos/${pid}`;
const URL_FOTO = pid => `/api/pacientes/${pid}/foto`;
function perfil(pid) {
  const p = get(`SELECT p.nome, p.email, p.telemovel, p.morada, p.cod_postal, p.localidade, p.nif, p.data_nasc, p.sms_ok, p.email_ok, p.foto, p.num_beneficiario, e.nome entidade_nome,
      pp.entidade_id pend_id, pp.beneficiario pend_benef, pe.nome pend_nome
    FROM pacientes p LEFT JOIN entidades e ON e.id=p.entidade_id LEFT JOIN portal_pacientes pp ON pp.paciente_id=p.id LEFT JOIN entidades pe ON pe.id=pp.entidade_id WHERE p.id=?`, pid);
  return { nome: p.nome, email: p.email || '', telemovel: p.telemovel || '', morada: p.morada || '', cod_postal: p.cod_postal || '', localidade: p.localidade || '', nif: p.nif || '', nif_fixo: nifFixo(pid), data_nasc: p.data_nasc || '',
    sms_ok: !!p.sms_ok, email_ok: !!p.email_ok, foto: !!p.foto,
    seguro: { atual: p.entidade_nome || '', beneficiario: p.num_beneficiario || '', pendente: p.pend_id ? { entidade_id: p.pend_id, nome: p.pend_nome || '', beneficiario: p.pend_benef || '' } : null },
    entidades: all('SELECT id, nome FROM entidades WHERE ativo=1 AND portal=1 ORDER BY nome, id') };
}
function dataNascimento(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const d = new Date(s + 'T12:00:00'), hoje = dataLocal();
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(d.getTime()) || dataLocal(d) !== s) throw erro(400, 'A data de nascimento não é uma data válida.');
  if (s > hoje) throw erro(400, 'A data de nascimento não pode ser no futuro.');
  if (s < `${Number(hoje.slice(0, 4)) - 120}${hoje.slice(4)}`) throw erro(400, 'Confirme o ano da data de nascimento.');
  return s;
}
// Nome, morada, preferências de contacto, NIF e data de nascimento valem logo. Os documentos já emitidos não mudam: guardam o nome, o NIF e a
// morada do adquirente à data da emissão (documentos.cliente_*, fiscal.js adquirente()). E-mail, telemóvel e seguro têm caminhos próprios.
function nifFixo(pid) { try { FISCAL.dadosMestres('pacientes', pid, { nif: '#' }); return false; } catch { return true; } }
function guardarPerfil(pid, body) {
  const atual = get('SELECT nome, morada, cod_postal, localidade, nif, data_nasc, sms_ok, email_ok FROM pacientes WHERE id=?', pid), o = {};
  const tem = k => Object.hasOwn(body, k);
  if (tem('nome')) { o.nome = texto(body.nome, 200); if (!o.nome || o.nome.length < 3) throw erro(400, 'Escreva o nome completo.'); }
  if (tem('morada')) o.morada = texto(body.morada, 200);
  if (tem('localidade')) o.localidade = texto(body.localidade, 80);
  if (tem('cod_postal')) { o.cod_postal = texto(body.cod_postal, 8); if (o.cod_postal && !/^\d{4}-\d{3}$/.test(o.cod_postal)) throw erro(400, 'Código postal no formato 0000-000.'); }
  for (const k of ['sms_ok', 'email_ok']) if (tem(k)) o[k] = body[k] === true || body[k] === 1 ? 1 : 0;
  if (tem('data_nasc')) o.data_nasc = dataNascimento(body.data_nasc);
  if (tem('nif')) {
    o.nif = String(body.nif ?? '').replace(/\s/g, '') || null;
    try { D.validarNif(o.nif); } catch { throw erro(400, 'O NIF não é válido: confirme os 9 dígitos.'); }
    // regra do programa de faturação certificado (fiscal.js dadosMestres): um NIF que já consta de documentos emitidos não se altera
    if (String(o.nif ?? '') !== String(atual.nif ?? '') && nifFixo(pid)) throw erro(409, 'O NIF já consta de faturas emitidas e não pode ser alterado aqui. Fale com a receção.', 'nif');
    // já está noutra ficha ativa: não se diz que existe
    if (o.nif && o.nif !== atual.nif && get("SELECT 1 FROM pacientes WHERE id<>? AND ativo=1 AND regexp_replace(COALESCE(nif,''), '[^0-9]', '', 'g')=?", pid, o.nif)) {
      D.log(null, 'portal: NIF recusado', `paciente=${pid}: já existe noutra ficha ativa`);
      throw erro(409, 'Não foi possível guardar este NIF. Fale com a receção.', 'nif');
    }
  }
  const mudou = Object.keys(o).filter(k => String(o[k] ?? '') !== String(atual[k] ?? ''));
  if (!mudou.length) return perfil(pid);
  tx(() => {
    run(`UPDATE pacientes SET ${mudou.map(k => k + '=?').join(', ')}, alterado_por=NULL, alterado_em=substr(agora(),1,16) WHERE id=?`, ...mudou.map(k => o[k]), pid);
    // nome, NIF e data de nascimento ficam com o valor antigo e o novo (há quem dependa deles: documentos futuros, aniversários, cheque-dentista)
    const det = mudou.map(k => ['nome', 'nif', 'data_nasc'].includes(k) ? `${k}: «${atual[k] ?? ''}» → «${o[k] ?? ''}»` : k).join('; ');
    D.log(null, 'portal: dados alterados pelo paciente', `paciente=${pid} ${det}`.slice(0, 900));
  });
  return perfil(pid);
}
// Mudar o e-mail ou o telemóvel: o NOVO contacto tem de provar que é de quem está na sessão (código), senão quem apanhasse uma sessão aberta
// ficava com a conta. O contacto antigo é avisado.
const CAMPOS = { email: 'email', telemovel: 'sms' };
async function pedirMudanca(req, s, pid, body) {
  const campo = Object.hasOwn(CAMPOS, body.campo) ? body.campo : null, alvo = destinoDe(body.valor), c = cfg(), fim = performance.now() + atraso();
  if (!campo || !alvo || alvo.canal !== CAMPOS[campo]) throw erro(400, campo === 'telemovel' ? 'Escreva um telemóvel com 9 dígitos.' : 'O e-mail não parece válido.');
  if (!(alvo.canal === 'email' ? COM.emailConfigurado(c) : COM.smsConfigurado(c))) throw erro(409, `Nesta clínica não é possível confirmar ${campo === 'email' ? 'um e-mail' : 'um telemóvel'} novo por aqui. Fale com a receção.`);
  if (contar('portal:ip:' + S.ipDe(req)) > MAX_CODIGOS_IP || contar('portal:d:' + hmac('destino|' + alvo.destino).slice(0, 32)) > MAX_CODIGOS_DESTINO) throw DEMASIADOS();
  const codigo = novoCodigo(alvo, campo, { paciente_id: pid, sessao: s.token_hash });
  try { await enviarCodigo(c, alvo, codigo, `confirmar o novo ${campo === 'email' ? 'e-mail' : 'telemóvel'}`); }
  catch (e) { console.error('portal: envio do código:', e.message); }
  await esperar(fim);
  return { ok: true };
}
async function confirmarMudanca(req, s, pid, body) {
  const campo = Object.hasOwn(CAMPOS, body.campo) ? body.campo : null, alvo = destinoDe(body.valor), codigo = String(body.codigo ?? '').replace(/\s/g, ''), ip = 'portal:e:' + S.ipDe(req);
  if (contados(ip) >= MAX_ENTRADAS_IP) throw DEMASIADOS();
  if (!campo || !alvo || alvo.canal !== CAMPOS[campo] || !/^\d{6}$/.test(codigo) || !conferirCodigo(alvo.destino, campo, codigo, { paciente_id: pid, sessao: s.token_hash })) {
    contar(ip); throw erro(401, 'Código incorreto ou expirado. Confirme os 6 dígitos ou peça um código novo.');
  }
  const antigo = get(`SELECT ${campo} v FROM pacientes WHERE id=?`, pid).v, c = cfg();
  tx(() => {
    run(`UPDATE pacientes SET ${campo}=?, alterado_por=NULL, alterado_em=substr(agora(),1,16) WHERE id=?`, alvo.destino, pid);
    // a sessão entrou pelo contacto que mudou: passa a ser a do novo (as outras sessões desse contacto deixam de chegar a esta ficha)
    if (s.canal === alvo.canal) run('UPDATE portal_sessoes SET destino=?, paciente_id=? WHERE token_hash=?', alvo.destino, pid, s.token_hash);
    D.log(null, 'portal: contacto alterado pelo paciente', `paciente=${pid} ${campo}: «${antigo ?? ''}» → «${alvo.destino}»`);
  });
  const velho = destinoDe(antigo);
  if (velho && velho.destino !== alvo.destino) {
    const aviso = `O ${campo === 'email' ? 'e-mail' : 'telemóvel'} da sua ficha na ${c.clinica_nome || 'clínica'} foi alterado na Área do paciente. Se não foi você, ligue já para a clínica${c.clinica_telefone ? ': ' + c.clinica_telefone : ''}.`;
    try {
      if (velho.canal === 'sms') { if (COM.smsConfigurado(c)) await COM.enviarSMS(c, { para: velho.destino, texto: aviso }); }
      else if (COM.emailConfigurado(c)) await COM.enviarEmail(c, { para: velho.destino, assunto: `Os seus dados de contacto foram alterados — ${c.clinica_nome || 'Clínica'}`, texto: aviso, auto: true });
    } catch (e) { console.error('portal: aviso ao contacto antigo:', e.message); }
  }
  return perfil(pid);
}
// O seguro que o paciente indica NÃO muda a entidade da ficha (as entidades dão descontos e comparticipações): fica por validar pela receção,
// que o vê na ficha e no Comercial › Hoje (um contacto ligado ao paciente; desaparece quando a receção decide)
const apagarTarefaSeguro = pid => run('DELETE FROM contactos WHERE paciente_id=? AND origem=? AND interesse LIKE ?', pid, ORIGEM, SEGURO + '%');
function indicarSeguro(pid, body) {
  const eid = Number(body.entidade_id) || 0, benef = texto(body.beneficiario, 40);
  const ent = eid ? get('SELECT id, nome FROM entidades WHERE id=? AND ativo=1 AND portal=1', eid) : null;
  if (eid && !ent) throw erro(400, 'Escolha um seguro da lista.');
  const p = get('SELECT nome, telemovel, email, entidade_id, num_beneficiario FROM pacientes WHERE id=?', pid);
  tx(() => {
    apagarTarefaSeguro(pid);
    if (!ent || (ent.id === p.entidade_id && (benef || '') === (p.num_beneficiario || ''))) { // sem seguro novo, ou o que já está validado: não há nada por validar
      run('UPDATE portal_pacientes SET entidade_id=NULL, beneficiario=NULL, seguro_em=NULL WHERE paciente_id=?', pid);
      return;
    }
    run(`INSERT INTO portal_pacientes (paciente_id, entidade_id, beneficiario, seguro_em) VALUES (?,?,?,agora())
      ON CONFLICT (paciente_id) DO UPDATE SET entidade_id=excluded.entidade_id, beneficiario=excluded.beneficiario, seguro_em=excluded.seguro_em`, pid, ent.id, benef);
    run("INSERT INTO contactos (nome, telemovel, email, origem, interesse, estado, paciente_id) VALUES (?,?,?,?,?,'novo',?)",
      p.nome, p.telemovel, p.email, ORIGEM, `${SEGURO}: ${ent.nome}${benef ? ' · n.º ' + benef : ''} (indicado pelo paciente; confirmar na ficha)`.slice(0, 200), pid);
    D.log(null, 'portal: seguro indicado pelo paciente', `paciente=${pid} entidade=${ent.id}${benef ? ' beneficiário=' + benef : ''} (por validar)`);
  });
  return perfil(pid);
}

// ---------- fotografia ----------
// Um só sítio: pacientes.foto. A ficha interna grava lá a imagem reduzida (data:…); o paciente carrega o ficheiro, que fica na tabela
// `ficheiros` (fotos/<paciente>) e em pacientes.foto fica o endereço interno que o serve (/api/pacientes/<id>/foto). O tipo vem dos primeiros
// bytes e as dimensões do cabeçalho da imagem; o servidor não a descodifica.
const FOTO_TIPOS = [
  { mime: 'image/jpeg', ok: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ok: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString('latin1', 12, 16) === 'IHDR' },
  { mime: 'image/webp', ok: b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
];
function dimensoes(b, mime) {
  try {
    if (mime === 'image/png') return [b.readUInt32BE(16), b.readUInt32BE(20)];
    if (mime === 'image/webp') {
      const tipo = b.toString('latin1', 12, 16);
      if (tipo === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      if (tipo === 'VP8L') { const n = b.readUInt32LE(21); return [(n & 0x3fff) + 1, ((n >>> 14) & 0x3fff) + 1]; }
      if (tipo === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
      return null;
    }
    for (let i = 2; i + 9 < b.length;) { // JPEG: percorre os segmentos até ao SOFn
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  } catch { /* cabeçalho truncado */ }
  return null;
}
function validarFoto(buf) {
  if (!buf.length) throw erro(400, 'Ficheiro vazio.');
  if (buf.length > FOTO_MAX) throw erro(413, 'A fotografia é demasiado grande: o limite é 2 MB.');
  const tipo = FOTO_TIPOS.find(t => t.ok(buf));
  if (!tipo) throw erro(415, 'A fotografia tem de ser uma imagem JPEG, PNG ou WebP.');
  const d = dimensoes(buf, tipo.mime);
  if (!d || d.some(n => !(n >= FOTO_LADO[0] && n <= FOTO_LADO[1]))) throw erro(415, 'Não foi possível ler a imagem, ou as dimensões não servem (entre 16 e 6000 píxeis de lado).');
  return tipo.mime;
}
async function carregarFoto(req, res, pid) {
  let buf;
  try { buf = await S.readBody(req, res, FOTO_MAX, true); } catch (e) { if (e.status === 413) e.message = 'A fotografia é demasiado grande: o limite é 2 MB.'; throw e; }
  const mime = validarFoto(buf);
  tx(() => {
    D.gravarFicheiro(CAMINHO_FOTO(pid), buf, mime);
    run('UPDATE pacientes SET foto=?, alterado_por=NULL, alterado_em=substr(agora(),1,16) WHERE id=?', `${URL_FOTO(pid)}?v=${Date.now().toString(36)}`, pid);
    D.log(null, 'portal: fotografia carregada pelo paciente', `paciente=${pid} ${mime} ${buf.length} bytes`);
  });
  return { ok: true };
}
function removerFoto(pid) {
  tx(() => {
    D.apagarFicheiro(CAMINHO_FOTO(pid));
    if (run('UPDATE pacientes SET foto=NULL, alterado_por=NULL, alterado_em=substr(agora(),1,16) WHERE id=? AND foto IS NOT NULL', pid).changes) D.log(null, 'portal: fotografia removida pelo paciente', `paciente=${pid}`);
  });
  return { ok: true };
}
// a fotografia de UM paciente (quem chama já verificou que quem pede pode vê-la): tipo fixado pela validação, nunca o que veio no pedido
function servirFoto(res, pid, extra = {}) {
  const valor = get('SELECT foto FROM pacientes WHERE id=?', pid)?.foto || '';
  let dados = null, mime = null;
  if (valor.startsWith(URL_FOTO(pid))) { const f = D.lerFicheiro(CAMINHO_FOTO(pid)); if (f) { dados = f.conteudo; mime = FOTO_TIPOS.find(t => t.ok(dados))?.mime; } }
  else {
    const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(valor);
    if (m) { dados = Buffer.from(m[1], 'base64'); mime = FOTO_TIPOS.find(t => t.ok(dados))?.mime; }
  }
  if (!dados || !mime) throw erro(404, 'Não encontrado');
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': dados.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    'Content-Disposition': 'inline; filename="fotografia"', 'Content-Security-Policy': "default-src 'none'; sandbox", ...extra });
  res.end(dados);
}

// ---------- lado da clínica: /api/pacientes/:id/foto e /api/pacientes/:id/portal (sessão interna; o server.js já aplicou a regra do médico) ----------
function daFicha(m, r2, pid, body, user, res) {
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  if (r2 === 'foto') { if (m !== 'GET') throw erro(405, 'Método não suportado'); servirFoto(res, pid); return undefined; }
  const ler = () => {
    const r = get(`SELECT pp.acesso_em, pp.entidade_id, pp.beneficiario, pp.seguro_em, e.nome entidade_nome FROM portal_pacientes pp LEFT JOIN entidades e ON e.id=pp.entidade_id WHERE pp.paciente_id=?`, pid) || {};
    return { ligado: ligado(cfg()), acesso_em: r.acesso_em || null, seguro: r.entidade_id ? { entidade_id: r.entidade_id, nome: r.entidade_nome || '', beneficiario: r.beneficiario || '', em: r.seguro_em } : null };
  };
  if (m === 'GET') return ler();
  if (m !== 'POST') throw erro(405, 'Método não suportado');
  if (!['admin', 'rececao'].includes(user.perfil)) throw erro(403, 'Só a receção e o administrador validam o seguro indicado pelo paciente');
  const pend = ler().seguro;
  if (!pend) throw erro(409, 'Não há nenhum seguro por validar');
  if (!['aceitar', 'rejeitar'].includes(body.seguro)) throw erro(400, 'Indique aceitar ou rejeitar');
  tx(() => {
    if (body.seguro === 'aceitar') run('UPDATE pacientes SET entidade_id=?, num_beneficiario=?, alterado_por=?, alterado_em=substr(agora(),1,16) WHERE id=?', pend.entidade_id, pend.beneficiario || null, user.id, pid);
    run('UPDATE portal_pacientes SET entidade_id=NULL, beneficiario=NULL, seguro_em=NULL WHERE paciente_id=?', pid);
    apagarTarefaSeguro(pid);
    D.log(user.id, `seguro indicado pelo paciente: ${body.seguro === 'aceitar' ? 'validado' : 'rejeitado'}`, `paciente=${pid} entidade=${pend.entidade_id}`);
  });
  return ler();
}

// ---------- HTTP ----------
const CAB = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const ESTATICOS = { '/portal/portal.css': ['portal.css', 'text/css; charset=utf-8'], '/portal/portal.js': ['portal.js', 'text/javascript; charset=utf-8'] };
const json = (res, status, corpo, extra = {}) => { res.writeHead(status, { ...CAB, 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(JSON.stringify(corpo)); };
const ficheiro = (res, nome, tipo, extra = {}) => { res.writeHead(200, { ...CAB, 'Cache-Control': 'no-cache', 'Content-Type': tipo, ...extra }); res.end(fs.readFileSync(path.join(PUB, nome))); };

async function rotas(req, res, url) {
  const m = req.method, c = cfg(), partes = url.pathname.split('/').filter(Boolean); // ['portal', ...]
  if (!ligado(c)) throw erro(404, 'Não encontrado');
  if (!['GET', 'HEAD', 'POST', 'DELETE'].includes(m)) throw erro(405, 'Método não suportado');
  const leitura = m === 'GET' || m === 'HEAD';
  if (partes.length === 1) { if (!leitura) throw erro(405, 'Método não suportado'); return ficheiro(res, 'pagina.html', 'text/html; charset=utf-8', { 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP }); }
  if (ESTATICOS[url.pathname] && leitura) return ficheiro(res, ...ESTATICOS[url.pathname]);
  if (url.pathname === '/portal/logo' && leitura) {
    const l = IMP.logotipo();
    if (!l) throw erro(404, 'Não encontrado');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(l.dados);
  }
  if (partes[1] !== 'api') throw erro(404, 'Não encontrado');
  const [, , r0, r1, r2] = partes, id = /^\d{1,9}$/.test(r1 || '') ? Number(r1) : null, q = url.searchParams;
  const foto = r0 === 'perfil' && r1 === 'foto';
  // pedidos que alteram dados: só da própria página (Origin e Sec-Fetch-Site), e o corpo é JSON (um formulário de outro site não passa)
  if (!leitura && (!S.origemOk(req) || !['same-origin', undefined].includes(req.headers['sec-fetch-site']))) throw erro(403, 'Origem do pedido não permitida');
  const body = m === 'POST' && !foto ? await S.readBody(req, res, 20e3) : {};
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw erro(400, 'Pedido inválido');
  const G = (cond = true) => leitura && cond, P = (cond = true) => m === 'POST' && cond;

  // sem sessão
  if (r0 === 'estado' && G(!r1)) return estado(req);
  if (r0 === 'codigo' && P(!r1)) return pedirCodigo(req, body);
  if (r0 === 'entrar' && P(!r1)) return entrar(req, res, body);
  if (r0 === 'novo' && P(!r1)) return querSerPaciente(req, body);
  if (r0 === 'sair' && P(!r1)) {
    const t = cookies(req).psid;
    if (t) run('DELETE FROM portal_sessoes WHERE token_hash=?', sha(t));
    res.setHeader('Set-Cookie', cookie(req, '', 0)); return { ok: true };
  }
  // com sessão
  const s = exigirSessao(req);
  if (r0 === 'pessoa' && P(!r1)) return escolherPessoa(s, body);
  const pid = eu(s);
  switch (r0) {
    case 'consultas':
      if (G(!r1)) return consultas(pid);
      if (id && r2 === 'ics' && G()) return ics(pid, id, res);
      if (id && ['confirmar', 'desmarcar'].includes(r2) && P()) return responder(pid, id, r2, body);
      break;
    case 'documentos': if (id && !r2 && G()) return documento(pid, id, res); break;
    case 'marcar': if (G(!r1)) return marcarInfo(pid); if (P(!r1)) return marcar(pid, body, req); break;
    case 'vagas': if (G(!r1)) return vagasApi(pid, q); break;
    case 'pedido': if (P(!r1)) return pedir(pid, body); break;
    case 'perfil':
      if (G(!r1)) return perfil(pid);
      if (P(!r1)) return guardarPerfil(pid, body);
      if (r1 === 'contacto' && P(!r2)) return pedirMudanca(req, s, pid, body);
      if (r1 === 'contacto' && r2 === 'confirmar' && P()) return confirmarMudanca(req, s, pid, body);
      if (r1 === 'seguro' && P(!r2)) return indicarSeguro(pid, body);
      if (foto && !r2) {
        if (leitura) return servirFoto(res, pid, { 'X-Robots-Tag': 'noindex, nofollow' });
        if (m === 'POST') return carregarFoto(req, res, pid);
        if (m === 'DELETE') return removerFoto(pid);
      }
      break;
  }
  throw erro(404, 'Não encontrado');
}
// /portal e /portal/…: a página, os seus ficheiros e a API do paciente. Nunca toca nas rotas internas (/api/*).
async function tratar(req, res, url) {
  try {
    const out = await rotas(req, res, url);
    if (out !== undefined && !res.headersSent) json(res, 200, out);
  } catch (e) {
    const valor = !e.status && /^22\w{3}$/.test(e.code), status = e.status || (valor ? 400 : 500);
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, status, { erro: status === 500 ? 'Erro interno' : valor ? 'Valor inválido' : e.message, ...(e.codigo && { codigo: e.codigo }) });
  }
}

function ligar(s) {
  S = s;
  // as marcas "marcável pelo paciente" e "seguro visível na Área do paciente" editam-se pelo CRUD genérico (só administradores)
  for (const t of ['servicos', 'entidades']) if (!S.TABLES[t].cols.includes('portal')) S.TABLES[t].cols.push('portal');
  return module.exports;
}

module.exports = { ligar, tratar, daFicha, destinoDe, dimensoes, vagas, regras };
