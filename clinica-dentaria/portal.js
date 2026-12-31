'use strict';
// =====================================================================================================================================
// Área do paciente (/portal): o paciente vê as suas consultas e faturas, marca (ou pede) consultas e mantém os seus dados.
// São dados de saúde à vista da Internet, por isso as regras são poucas e estão todas aqui:
// - A conta é o e-mail de UMA ficha (contaDe) e uma palavra-passe (o mesmo scrypt das contas internas, db.js hashPassword). A palavra-passe
//   define-se por uma ligação de uso único enviada para esse e-mail (primeiro acesso, esquecimento, convite da receção); na base fica só o
//   SHA-256 do token. As respostas de entrar e de pedir a ligação são iguais, exista ou não a conta, e demoram o mesmo.
// - As tentativas de um estranho nunca fecham a porta ao dono: limites por endereço (em IPv6, por rede /64) e por par (conta, endereço).
//   Por conta há só um teto contra a adivinhação repartida por muitos endereços (MAX_FALHAS_CONTA em 15 min): atingido, a entrada por
//   palavra-passe dessa conta faz uma pausa, mas o dono entra sempre pela ligação enviada para o e-mail. Pedir ligações em nome de outro
//   não invalida a que ele já recebeu. A receção envia a ligação a partir da ficha, sem estes limites.
// - Sessão própria (cookie `psid`, só em /portal, HttpOnly, SameSite=Lax; 30 min parada, 12 h no máximo; tabela portal_sessoes). Não é uma
//   sessão das contas internas: /api/* nunca a lê, e o cookie interno (`sid`) não vale aqui. Trocar a palavra-passe encerra as outras.
// - A sessão chega à ficha da conta e às dos seus dependentes (pacientes.responsavel_id, que só a receção muda), relidas em cada pedido.
//   Cada leitura e escrita leva o paciente da sessão no WHERE: um id alheio dá 404.
// - Um dependente só tem conta própria se a receção a permitir na ficha dele (pacientes.conta_propria), com um e-mail só seu: entra e vê
//   apenas a sua ficha; o encarregado continua a vê-la enquanto a ligação existir, mas não lhe muda o e-mail.
// - Desmarcar e mudar a data: só consultas futuras e ativas da pessoa do pedido, fora da antecedência mínima (portal_alterar_h) e dentro
//   dos limites (portal_alteracoes). Por pedido, é o pedido de desmarcação das mensagens (comunicacao.js responder); em marcação direta,
//   a consulta muda mesmo, numa só transação (a data antiga só se perde quando a nova fica gravada).
// - Os códigos de 6 dígitos (e-mail ou SMS) servem só para confirmar um e-mail ou telemóvel novo no perfil.
// - Só sai o que é do paciente: consultas (sem notas), documentos emitidos em que ele é o adquirente, e a sua ficha administrativa.
//   Nada de notas clínicas, odontograma, anamnese, saldos ou documentos faturados a entidades.
// - Desligada (config portal_ativo ≠ 1), sem e-mail configurado ou sem endereço público: todas as rotas respondem 404.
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
const MAX_CODIGOS_DESTINO = 3, MAX_CODIGOS_IP = 10, MAX_ENTRADAS_IP = 20, MAX_NOVOS_IP = 3, MAX_PEDIDOS_IP = 10;
// palavras-passe erradas para a MESMA conta, vindas de quaisquer endereços, em 15 min: acima disto é adivinhação repartida (uma rede de
// máquinas dá a cada endereço as suas 20 tentativas). Quem se engana sozinho nunca lá chega: o par (conta, endereço) trava-o muito antes.
const MAX_FALHAS_CONTA = 30;
const MAX_CONVITES_HORA = 3, MAX_CONVITES_DIA = 10; // convites enviados pela clínica a partir de uma ficha
const PW_MIN = 10;
// ligações para definir a palavra-passe: não se envia outra se há uma válida enviada há menos de 5 min; no máximo 5 por dia e por conta
const ESPERA_LIGACAO = 5 * MIN, MAX_LIGACOES_DIA = 5;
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
  max_dias: inteiro(c.portal_max_dias, 60, 1, 365), max_futuras: inteiro(c.portal_max_futuras, 2, 1, 10),
  // desmarcar e mudar a data: antecedência mínima; mudanças de data por consulta e desmarcações em 30 dias (acima disso, "ligue para a clínica")
  alterar_h: inteiro(c.portal_alterar_h, 24, 0, 720), max_remarcacoes: inteiro(c.portal_max_remarcacoes, 3, 0, 20), max_desmarcacoes: inteiro(c.portal_max_desmarcacoes, 3, 0, 50) });

// ---------- segredo, contactos e limites ----------
function hmac(t) {
  let s = cfg().links_segredo;
  if (!s) { COM.token('p', 1); s = cfg().links_segredo; } // o segredo da instalação nasce no primeiro uso (comunicacao.js)
  return crypto.createHmac('sha256', s).update('portal|' + t).digest('hex');
}
const EMAIL_RE = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/;
const emailDe = v => { const s = String(v ?? '').trim().toLowerCase(); return s && s.length <= 200 && EMAIL_RE.test(s) ? s : null; };
// telemóvel → como se guarda na ficha, ou null. Formato internacional (E.164: + ou 00 e 8 a 15 dígitos); 9 dígitos sem indicativo são de
// Portugal e guardam-se assim (um +351 escrito também). É a mesma normalização do envio de SMS (comunicacao.js normalizarTelefone).
function telemovelDe(v) {
  const s = String(v ?? '').trim();
  if (!s || s.length > 40 || /[^\d\s().+-]/.test(s)) return null;
  const d = s.replace(/[^\d+]/g, ''), n = COM.normalizarTelefone(d);
  if (!/^(\+|00)/.test(d) && !/^\d{9}$/.test(d)) return null; // sem indicativo só os 9 dígitos nacionais
  if (!/^\+[1-9]\d{7,14}$/.test(n)) return null;
  if (n.startsWith('+351')) return /^\+3519\d{8}$/.test(n) ? n.slice(4) : null; // em Portugal, só telemóveis (recebem SMS)
  return n;
}
// o que o paciente escreve → { canal, destino } normalizado, ou null
function destinoDe(v) {
  const s = String(v ?? '').trim();
  if (s.includes('@')) { const e = emailDe(s); return e ? { canal: 'email', destino: e } : null; }
  const t = telemovelDe(s);
  return t ? { canal: 'sms', destino: t } : null;
}
// soma 1 à chave e devolve quantas vão na janela em curso (janela fixa: começa no primeiro pedido)
function contar(chave) {
  return Number(get(`INSERT INTO tentativas_login AS f (chave, n, t) VALUES (?,1,?) ON CONFLICT (chave) DO UPDATE
    SET n = CASE WHEN excluded.t - f.t < ${JANELA} THEN f.n ELSE 0 END + 1, t = CASE WHEN excluded.t - f.t < ${JANELA} THEN f.t ELSE excluded.t END RETURNING n`, chave, Date.now()).n);
}
const contados = chave => { const f = get('SELECT n, t FROM tentativas_login WHERE chave=?', chave); return f && Date.now() - Number(f.t) < JANELA ? Number(f.n) : 0; };
const DEMASIADOS = () => erro(429, 'Demasiados pedidos. Aguarde 15 minutos e volte a tentar.');
const mascara = d => d.includes('@') ? d.replace(/^(.).*(@.*)$/, '$1…$2') : '…' + d.slice(-3);

// ---------- contas ----------
// A conta é de UMA ficha: a ativa com esse e-mail que não é dependente de ninguém, ou um dependente a quem a receção permitiu conta própria
// (conta_propria; só se dá com um e-mail que não está em mais nenhuma ficha ativa). Se o e-mail estiver em várias fichas assim, é a que tem
// dependentes (o encarregado); depois a que tem conta própria permitida; senão a adulta (ou sem data) mais antiga. A receção corrige ligando
// os dependentes ao encarregado ou mudando o e-mail das outras fichas. Sem essa permissão, por um dependente entra só o encarregado.
function contaDe(email) {
  if (!email) return null;
  const d = new Date(); d.setFullYear(d.getFullYear() - 18);
  return get(`SELECT p.id, p.nome, p.numero, minusc(p.email) email FROM pacientes p WHERE p.ativo=1 AND (p.responsavel_id IS NULL OR COALESCE(p.conta_propria,0)=1) AND minusc(p.email)=minusc(?)
    ORDER BY CASE WHEN EXISTS (SELECT 1 FROM pacientes x WHERE x.responsavel_id=p.id AND x.ativo=1) THEN 0 ELSE 1 END, CASE WHEN COALESCE(p.conta_propria,0)=1 THEN 0 ELSE 1 END,
      CASE WHEN p.data_nasc IS NULL OR p.data_nasc <= ? THEN 0 ELSE 1 END, p.id LIMIT 1`, email, dataLocal(d)) || null;
}
// a ficha da conta e as dos seus dependentes ativos: é o conjunto a que a sessão chega, lido em cada pedido
const pessoasDe = contaId => all('SELECT id, nome FROM pacientes WHERE ativo=1 AND (id=? OR responsavel_id=?) ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END, nome, id LIMIT 30', contaId, contaId, contaId);
// regras mínimas da palavra-passe: comprimento, sem regras de composição
function validarPw(pw, email) {
  if (typeof pw !== 'string' || pw.length < PW_MIN) throw erro(400, `A palavra-passe tem de ter pelo menos ${PW_MIN} caracteres.`, 'pw');
  if (pw.length > 200) throw erro(400, 'A palavra-passe é demasiado longa (máximo 200 caracteres).', 'pw');
  if (email && pw.toLowerCase() === email) throw erro(400, 'A palavra-passe não pode ser o seu e-mail.', 'pw');
  return pw;
}
const HASH_FALSO = D.hashPassword(crypto.randomBytes(16).toString('hex')); // o scrypt corre também para e-mails sem conta (sem enumeração por tempo)

// ---------- ligação para definir a palavra-passe (primeiro acesso, esquecimento, convite da receção) ----------
// Um token de 256 bits, de uso único; na base fica só o SHA-256. A ligação leva-o depois do # (não chega ao servidor nem aos registos de
// acesso; quem abre a ligação só o gasta quando submete a palavra-passe nova, por isso os filtros de correio que "visitam" ligações não o gastam).
// O endereço da ligação NUNCA vem do pedido (cabeçalho Host): é o endereço público configurado.
const VALIDADE = { pw: 60 * MIN, convite: 24 * 60 * MIN };
const ligacoesDe = pid => all("SELECT id, finalidade, usado, t FROM portal_codigos WHERE paciente_id=? AND finalidade IN ('pw','convite') AND t > ? ORDER BY id DESC", pid, Date.now() - 24 * 60 * MIN);
const valida = (l, agora = Date.now()) => !l.usado && agora - Number(l.t) < VALIDADE[l.finalidade];
// → 'enviada' | 'recente' (há uma ligação válida enviada há pouco: não se envia outra) | 'teto' (limite diário de e-mails para esta conta).
// Em nenhum caso se anula uma ligação já enviada: quem pede em nome de outro não lha tira. O teto só trava enquanto houver uma ligação
// válida por usar (está na caixa de correio do dono): esgotado o teto e expiradas todas, o dono volta a conseguir uma — senão, cinco
// pedidos de um estranho deixavam-no um dia inteiro sem forma de recuperar a conta (no pior caso sai uma por hora).
async function enviarLigacao(c, conta, finalidade, semLimites = false) {
  const agora = Date.now(), ls = ligacoesDe(conta.id);
  if (!semLimites) {
    if (ls.some(l => valida(l, agora) && agora - Number(l.t) < ESPERA_LIGACAO)) return 'recente';
    if (ls.length >= MAX_LIGACOES_DIA && ls.some(l => valida(l, agora))) { D.log(null, 'portal: limite diário de ligações', `paciente=${conta.id}`); return 'teto'; }
  }
  const token = crypto.randomBytes(32).toString('base64url'), clinica = c.clinica_nome || 'Clínica';
  tx(() => {
    run('DELETE FROM portal_codigos WHERE t < ?', agora - 48 * 60 * MIN);
    run('DELETE FROM portal_sessoes WHERE criado < ?', agora - SESSAO_MAX);
    run('INSERT INTO portal_codigos (destino, canal, finalidade, codigo_hash, paciente_id, t) VALUES (?,?,?,?,?,?)', conta.email, 'email', finalidade, sha(token), conta.id, agora);
  });
  const url = `${COM.portalBase(c)}/portal#definir=${token}`, prazo = finalidade === 'convite' ? '24 horas' : '1 hora';
  await COM.enviarEmail(c, { para: conta.email, assunto: `${finalidade === 'convite' ? 'A sua Área do paciente' : 'Definir a palavra-passe'}: ${clinica}`, auto: true,
    texto: `${finalidade === 'convite' ? `A ${clinica} convida-o a usar a Área do paciente: consultas, faturas, marcações e os seus dados.` : `Recebemos um pedido para definir a palavra-passe da sua Área do paciente (${clinica}).`}\n\n`
      + `Abra esta ligação para escolher a palavra-passe (vale ${prazo} e só serve uma vez):\n${url}\n\nSe não pediu nada, ignore esta mensagem: a sua conta fica como estava.` });
  D.log(null, 'portal: ligação de acesso enviada', `paciente=${conta.id} ${finalidade} ${mascara(conta.email)}`);
  return 'enviada';
}
// atraso mínimo comum: com ou sem conta, a resposta demora o mesmo (o envio da mensagem cabe quase sempre dentro dele)
const atraso = () => { const f = process.env.PORTAL_ATRASO_MS; return f != null && f !== '' ? Number(f) || 0 : 1200 + crypto.randomInt(0, 800); };
const esperar = ate => new Promise(r => setTimeout(r, Math.max(0, ate - performance.now())));

// "Primeiro acesso" e "Esqueci-me": a resposta é sempre a mesma. Limite só por endereço de quem pede; por conta nunca se recusa nem se
// invalida nada (não se envia outro e-mail se há um recente; o teto diário só poupa a caixa de correio).
async function recuperar(req, body) {
  const c = cfg(), email = emailDe(body.email), fim = performance.now() + atraso();
  if (!email) throw erro(400, 'Escreva o e-mail que deu à clínica.');
  if (contar('portal:ip:' + S.ipDe(req)) > MAX_PEDIDOS_IP) throw DEMASIADOS();
  const conta = contaDe(email);
  if (conta) {
    // a resposta NÃO espera pelo servidor de e-mail: com um SMTP lento (mais do que o atraso comum) demorava mais para um e-mail com conta
    // do que para um sem conta, e isso dizia quem é paciente. O envio continua depois da resposta (num alojamento serverless, waitUntil).
    const envio = enviarLigacao(c, conta, 'pw')
      .catch(e => { console.error('portal: envio da ligação:', e.message); D.log(null, 'portal: envio da ligação falhou', `paciente=${conta.id}: ${String(e.message).slice(0, 200)}`); });
    // numa função serverless o processo pode parar depois da resposta: aí o envio entrega-se ao waitUntil da plataforma e, se não o houver,
    // espera-se por ele como antes (a diferença de tempo só existe com um SMTP mais lento do que o atraso comum)
    const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(envio); else if (process.env.VERCEL) await envio;
  }
  await esperar(fim);
  return { ok: true }; // igual para um e-mail sem conta
}

// ---------- sessão ----------
const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(p => { const i = p.indexOf('='); return i > 0 ? [p.slice(0, i).trim(), p.slice(i + 1).trim()] : ['', '']; }));
const cookie = (req, valor, idade) => `psid=${valor}; HttpOnly; Path=/portal; SameSite=Lax; Max-Age=${idade}${S.seguro(req) ? '; Secure' : ''}`;
const registarAcesso = pid => run(`INSERT INTO portal_pacientes (paciente_id, acesso_em) VALUES (?, agora()) ON CONFLICT (paciente_id) DO UPDATE SET acesso_em=excluded.acesso_em`, pid);
function abrirSessao(req, res, conta) {
  const token = crypto.randomBytes(32).toString('base64url'), t = Date.now();
  run('INSERT INTO portal_sessoes (token_hash, destino, canal, paciente_id, conta_id, criado, visto) VALUES (?,?,?,?,?,?,?)', sha(token), '', 'conta', conta.id, conta.id, t, t);
  registarAcesso(conta.id);
  res.setHeader('Set-Cookie', cookie(req, token, SESSAO_MAX / 1000));
  return { ok: true, pessoa: conta.id, pessoas: pessoasDe(conta.id) };
}
// Falhas de palavra-passe: por endereço (20 em 15 min → esse endereço espera) e por par (conta, endereço), com espera que cresce a partir da
// 3.ª falha (1, 2, 4… s, no máximo 5 min). NUNCA há bloqueio da conta inteira: as falhas de um endereço não tocam em quem entra de outro.
const esperaDoPar = f => f && Number(f.n) >= 3 && Date.now() - Number(f.t) < JANELA ? Math.min(2 ** (Number(f.n) - 3), 300) * 1000 - (Date.now() - Number(f.t)) : 0;
const falhaNoPar = chave => run(`INSERT INTO tentativas_login AS f (chave, n, t) VALUES (?,1,?) ON CONFLICT (chave) DO UPDATE SET n = CASE WHEN excluded.t - f.t < ${JANELA} THEN f.n ELSE 0 END + 1, t = excluded.t`, chave, Date.now());
const SEGUNDOS = ms => { const s = Math.ceil(ms / 1000); return s >= 90 ? `${Math.ceil(s / 60)} minutos` : `${s} s`; };
// comSessao: quem já tem sessão aberta (trocar a palavra-passe, mudar o e-mail) não fica à espera do teto da conta, que é para quem entra
function conferirPw(req, email, pw, conta, comSessao = false) {
  const ip = S.ipDe(req), kConta = hmac('conta|' + (email || '')).slice(0, 32), kIp = 'portal:e:' + ip, kPar = `portal:c:${kConta}|${ip}`, kTeto = 'portal:a:' + kConta;
  if (contados(kIp) >= MAX_ENTRADAS_IP) throw DEMASIADOS();
  const espera = esperaDoPar(get('SELECT n, t FROM tentativas_login WHERE chave=?', kPar));
  if (espera > 0) throw erro(429, `Demasiadas tentativas falhadas. Aguarde ${SEGUNDOS(espera)} e volte a tentar.`);
  // igual para um e-mail sem conta (a chave é do e-mail escrito, exista ou não): não diz quem é paciente
  if (!comSessao && contados(kTeto) >= MAX_FALHAS_CONTA) throw erro(429, 'Houve demasiadas tentativas falhadas de entrar com este e-mail. Para entrar agora, peça uma ligação em «Primeiro acesso ou esqueci-me da palavra-passe»; ou aguarde 15 minutos.', 'teto_conta');
  // as mesmas idas à base de dados com ou sem conta (num Postgres remoto cada uma é uma ida à rede: a diferença media-se de fora)
  const h = get('SELECT pass_hash FROM portal_contas WHERE paciente_id=?', conta ? conta.id : -1)?.pass_hash;
  const certo = D.checkPassword(String(pw ?? '').slice(0, 200), h || HASH_FALSO) && !!h;
  if (!certo) { contar(kIp); falhaNoPar(kPar); if (!comSessao) contar(kTeto); return false; }
  run('DELETE FROM tentativas_login WHERE chave=?', kPar);
  return true;
}
function entrar(req, res, body) {
  const email = emailDe(body.email), conta = contaDe(email);
  if (!conferirPw(req, email, body.password, conta)) {
    D.log(null, 'portal: entrada falhada', email ? mascara(email) : '');
    throw erro(401, 'E-mail ou palavra-passe incorretos. Se é a primeira vez ou se esqueceu, peça uma ligação para definir a palavra-passe.');
  }
  D.log(null, 'portal: entrada', `paciente=${conta.id}`);
  return abrirSessao(req, res, conta);
}
// Definir a palavra-passe com a ligação recebida por e-mail: gasta a ligação, anula as outras, encerra todas as sessões da conta e entra.
function definir(req, res, body) {
  const kIp = 'portal:e:' + S.ipDe(req), token = String(body.token ?? '');
  if (contados(kIp) >= MAX_ENTRADAS_IP) throw DEMASIADOS();
  const l = /^[\w-]{43}$/.test(token) ? get("SELECT id, finalidade, usado, t, paciente_id, destino FROM portal_codigos WHERE codigo_hash=? AND finalidade IN ('pw','convite')", sha(token)) : null;
  const conta = l && valida(l) ? contaDe(l.destino) : null; // a ficha tem de continuar a ser a dona da conta desse e-mail
  const invalida = () => { contar(kIp); return erro(401, 'Esta ligação já não é válida. Peça outra em «Primeiro acesso ou esqueci-me da palavra-passe».', 'ligacao'); };
  if (!conta || conta.id !== l.paciente_id) throw invalida();
  if (body.password === undefined) return { ok: true, email: mascara(conta.email) }; // só confirmar que a ligação serve (a página mostra o formulário)
  const pw = validarPw(body.password, conta.email); // antes de gastar a ligação: uma palavra-passe recusada não a perde
  const hash = D.hashPassword(pw);
  tx(() => {
    if (run('UPDATE portal_codigos SET usado=1 WHERE id=? AND usado=0', l.id).changes !== 1) throw invalida();
    run("UPDATE portal_codigos SET usado=1 WHERE paciente_id=? AND finalidade IN ('pw','convite')", conta.id);
    run(`INSERT INTO portal_contas (paciente_id, pass_hash, pw_em) VALUES (?,?,agora()) ON CONFLICT (paciente_id) DO UPDATE SET pass_hash=excluded.pass_hash, pw_em=excluded.pw_em`, conta.id, hash);
    run('DELETE FROM portal_sessoes WHERE conta_id=?', conta.id);
    D.log(null, 'portal: palavra-passe definida', `paciente=${conta.id} (${l.finalidade === 'convite' ? 'convite da clínica' : 'ligação pedida'})`);
  });
  return abrirSessao(req, res, conta);
}
// Trocar a palavra-passe dentro da sessão: pede a atual e encerra as outras sessões da conta.
function trocarPw(req, s, body) {
  if (!conferirPw(req, s.conta.email, body.atual, s.conta, true)) throw erro(401, 'A palavra-passe atual não está certa.');
  const hash = D.hashPassword(validarPw(body.nova, s.conta.email));
  tx(() => {
    run('UPDATE portal_contas SET pass_hash=?, pw_em=agora() WHERE paciente_id=?', hash, s.conta.id);
    run('DELETE FROM portal_sessoes WHERE conta_id=? AND token_hash<>?', s.conta.id, s.token_hash);
    run("UPDATE portal_codigos SET usado=1 WHERE paciente_id=? AND finalidade IN ('pw','convite')", s.conta.id);
    D.log(null, 'portal: palavra-passe alterada', `paciente=${s.conta.id}`);
  });
  return { ok: true };
}
// → a sessão válida deste pedido, com a conta e as pessoas a que chega (ela e os dependentes), ou null. Tudo relido em cada pedido:
// desativar a ficha, mudar-lhe o e-mail, torná-la dependente ou desligar um dependente tem efeito no pedido seguinte.
function lerSessao(req) {
  const t = cookies(req).psid;
  if (!t || !/^[\w-]{43}$/.test(t)) return null;
  const h = sha(t), s = get('SELECT * FROM portal_sessoes WHERE token_hash=?', h), agora = Date.now();
  if (!s) return null;
  const fora = () => { run('DELETE FROM portal_sessoes WHERE token_hash=?', h); return null; };
  if (!s.conta_id || agora - Number(s.criado) > SESSAO_MAX || agora - Number(s.visto) > SESSAO_PARADA) return fora();
  const ficha = get('SELECT minusc(email) email FROM pacientes WHERE id=? AND ativo=1', s.conta_id), conta = ficha && contaDe(emailDe(ficha.email));
  if (!conta || conta.id !== s.conta_id || !get('SELECT 1 FROM portal_contas WHERE paciente_id=? AND pass_hash IS NOT NULL', conta.id)) return fora();
  s.conta = conta; s.pessoas = pessoasDe(conta.id);
  if (!s.pessoas.some(p => p.id === s.paciente_id)) s.paciente_id = conta.id; // a pessoa escolhida deixou de ser dependente: volta à própria
  if (agora - Number(s.visto) > MIN) { run('UPDATE portal_sessoes SET visto=?, paciente_id=? WHERE token_hash=?', agora, s.paciente_id, h); registarAcesso(s.paciente_id); }
  return s;
}
function exigirSessao(req) { const s = lerSessao(req); if (!s) throw erro(401, 'A sessão terminou. Entre de novo.', 'sessao'); return s; }
// o paciente em nome de quem o pedido é feito: SEMPRE o da sessão (a conta ou um dependente dela), nunca um id do pedido
const eu = s => s.paciente_id;
function escolherPessoa(s, body) {
  const pid = Number(body.id);
  if (!s.pessoas.some(p => p.id === pid)) throw erro(404, 'Não encontrado');
  run('UPDATE portal_sessoes SET paciente_id=? WHERE token_hash=?', pid, s.token_hash); registarAcesso(pid);
  return { ok: true, pessoa: pid };
}
function estado(req) {
  const c = cfg(), s = lerSessao(req), r = regras(c);
  return { clinica: { nome: c.clinica_nome || 'Clínica', morada: [c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '), telefone: c.clinica_telefone || '', email: c.clinica_email || '' },
    modo: r.modo, pw_min: PW_MIN, sms: COM.smsConfigurado(c), sessao: s ? { pessoa: s.paciente_id, pessoas: s.pessoas, conta: s.conta.id, email: mascara(s.conta.email) } : null };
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
const SQL_CONSULTA = `SELECT m.id, m.inicio, m.fim, m.medico_id, m.servico_id, m.confirmada_em, m.desmarcar_em, m.desmarcar_motivo, m.portal, md.nome medico, s.nome servico, e.nome estado_nome, COALESCE(e.categoria,'OUTRAS') categoria
  FROM marcacoes m LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id`;
// ---- desmarcar e mudar a data ----
const VIA = ' (Área do paciente)', MES = 30 * 24 * 60 * MIN;
const LIGUE = c => `Ligue para a clínica${c.clinica_telefone ? ': ' + c.clinica_telefone : ''}.`;
const horasTxt = n => n >= 48 && n % 24 === 0 ? `${n / 24} dias` : n === 1 ? '1 hora' : `${n} horas`;
const limiteAlterar = r => dataHora(new Date(Date.now() + r.alterar_h * 3600e3)); // consultas que começam até aqui já não se alteram
const feitas = (pid, tipo, desde, marcacaoId) => Number(get(`SELECT COUNT(*) n FROM portal_alteracoes WHERE paciente_id=? AND tipo=? AND t > ?${marcacaoId ? ' AND marcacao_id=?' : ''}`,
  pid, tipo, desde, ...(marcacaoId ? [marcacaoId] : [])).n);
const registar = (pid, marcacaoId, tipo) => run('INSERT INTO portal_alteracoes (paciente_id, marcacao_id, tipo, t) VALUES (?,?,?,?)', pid, marcacaoId, tipo, Date.now());
// o estado para onde vai a consulta desmarcada pelo paciente (liberta o horário); sem nenhum estado inativo, fica o pedido à receção
const estadoDesmarcada = () => get("SELECT id FROM estados WHERE ativo=1 AND categoria='INATIVAS' ORDER BY CASE WHEN nome='Desmarcada' THEN 0 ELSE 1 END, ordem, id LIMIT 1")?.id;
// Mudar a data sem passar pela receção só em marcação direta e para um tratamento que o paciente pode marcar; a duração é a da consulta
// que já existe (a receção pode tê-la alongado). → o tratamento, ou null (fica o pedido)
function servicoDireto(m, r) {
  if (r.modo !== 'direta' || !m.servico_id) return null;
  const s = get('SELECT id, nome, duracao_min, especialidade_id FROM servicos WHERE id=? AND ativo=1 AND portal=1', m.servico_id);
  const min = Math.round((new Date(m.fim) - new Date(m.inicio)) / 60000);
  return s ? { ...s, duracao_min: min > 0 ? min : s.duracao_min } : null;
}
function consultas(pid) {
  const c = cfg(), r = regras(c), limite = limiteAlterar(r), mudadas = new Map(all("SELECT marcacao_id, COUNT(*) n FROM portal_alteracoes WHERE paciente_id=? AND tipo='remarcar' GROUP BY marcacao_id", pid).map(x => [x.marcacao_id, Number(x.n)]));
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
    const futura = m.inicio > agora && m.categoria === 'OUTRAS', direto = futura && (mudadas.get(m.id) || 0) < r.max_remarcacoes ? servicoDireto(m, r) : null;
    return { id: m.id, inicio: m.inicio, fim: m.fim, duracao: Math.max(0, Math.round((new Date(m.fim) - new Date(m.inicio)) / 60000)), medico: m.medico || '', tratamento: m.servico || 'Consulta',
      estado: ESTADO_PACIENTE[m.categoria] || (m.confirmada_em || m.estado_nome === 'Confirmada' ? 'Confirmada' : 'Marcada'), futura, pelo_paciente: !!m.portal,
      confirmada: futura && !!m.confirmada_em && !m.desmarcar_em, pediu_desmarcar: futura && !!m.desmarcar_em,
      // pode desmarcar ou mudar a data aqui (fora da antecedência mínima); mudar a data: 'direta' (escolhe a vaga), 'pedido' ou 'limite'
      pode_alterar: futura && m.inicio > limite, mudar: !futura ? null : (mudadas.get(m.id) || 0) >= r.max_remarcacoes ? 'limite' : direto ? 'direta' : 'pedido',
      ...(direto && { medicos: medicosDe(direto) }), // com quem pode ficar, ao escolher a vaga nova
      documentos: m.categoria === 'REALIZADAS' ? [...(liga.get(m.id) || [])].map(id => porId.get(id)).sort((a, b) => a.id - b.id) : [] };
  });
  return { proximas: linhas.filter(l => l.futura).reverse(), passadas: linhas.filter(l => !l.futura), faturas: docs,
    alterar: { horas: r.alterar_h, desmarcar: r.modo === 'direta' && estadoDesmarcada() ? 'direta' : 'pedido' } };
}
function consultaMinha(pid, id) {
  const m = get(`${SQL_CONSULTA} WHERE m.id=? AND m.paciente_id=?`, id, pid);
  if (!m) throw erro(404, 'Não encontrado');
  return m;
}
function confirmar(pid, id) {
  const m = consultaMinha(pid, id);
  if (m.inicio <= dataHora() || m.categoria !== 'OUTRAS') throw erro(409, 'Esta consulta já não pode ser alterada aqui. Ligue para a clínica.');
  COM.responder(m, 'confirmar', null, VIA);
  return { ok: true };
}
// a consulta da pessoa do pedido, se ainda se pode desmarcar ou mudar aqui (chama-se dentro da transação que a altera)
function alteravel(pid, id, c, r) {
  const m = consultaMinha(pid, id);
  if (m.inicio <= dataHora() || m.categoria !== 'OUTRAS') throw erro(409, 'Esta consulta já não pode ser alterada aqui. ' + LIGUE(c));
  if (m.inicio <= limiteAlterar(r)) throw erro(409, `Faltam menos de ${horasTxt(r.alterar_h)} para a consulta: já não a pode desmarcar nem mudar aqui. ${LIGUE(c)}`, 'prazo');
  return m;
}
// Desmarcar. Por pedido: o pedido de desmarcação das mensagens (a consulta fica na agenda, a vermelho, e na lista da receção). Em marcação
// direta: passa a "Desmarcada" pelo caminho da agenda interna (guardarMarcacao), o horário fica livre e o motivo fica na marcação.
function desmarcar(pid, id, body, req) {
  const c = cfg(), r = regras(c);
  return tx(() => {
    const m = alteravel(pid, id, c, r);
    if (m.desmarcar_em) { COM.responder(m, 'desmarcar', body.motivo, VIA); return { ok: true, desmarcada: false }; } // pedido já feito: só muda o motivo
    const n = feitas(pid, 'desmarcar', Date.now() - MES);
    if (n >= r.max_desmarcacoes) throw erro(409, `Já desmarcou ${n} ${n === 1 ? 'consulta' : 'consultas'} nos últimos 30 dias. Para desmarcar esta, ${LIGUE(c).replace(/^L/, 'l')}`, 'limite');
    const fora = r.modo === 'direta' && estadoDesmarcada();
    if (fora) {
      S.guardarMarcacao(id, { estado_id: fora }, AUTOR, S.baseDe(req));
      run('UPDATE marcacoes SET desmarcar_em=agora(), desmarcar_motivo=?, confirmada_em=NULL WHERE id=?', texto(body.motivo, 300), id);
      D.log(null, 'portal: consulta desmarcada pelo paciente', `paciente=${pid} marcação=${id} ${m.inicio}`);
    } else COM.responder(m, 'desmarcar', body.motivo, VIA);
    registar(pid, id, 'desmarcar');
    return { ok: true, desmarcada: !!fora };
  });
}
// Mudar a data. Em marcação direta (e tratamento marcável): a MESMA marcação passa para a vaga nova pelo caminho da agenda interna, dentro
// de uma transação — se a vaga já não existir, a consulta fica como estava. Senão: pedido à receção, que é o pedido de desmarcação com a
// indicação "Pede outra data" (aparece onde a receção já vê esses pedidos).
function remarcar(pid, id, body, req) {
  const c = cfg(), r = regras(c);
  return tx(() => {
    const m = alteravel(pid, id, c, r), serv = servicoDireto(m, r), motivo = texto(body.motivo, 200);
    if (!m.desmarcar_em || serv) {
      const n = feitas(pid, 'remarcar', 0, id);
      if (n >= r.max_remarcacoes) throw erro(409, `Já mudou a data desta consulta ${n} ${n === 1 ? 'vez' : 'vezes'}. Para a mudar outra vez, ${LIGUE(c).replace(/^L/, 'l')}`, 'limite');
    }
    if (!serv) {
      COM.responder(m, 'desmarcar', ['Pede outra data', motivo].filter(Boolean).join(': '), VIA);
      if (!m.desmarcar_em) registar(pid, id, 'remarcar');
      return { ok: true, pedido: true };
    }
    const cand = candidatos(serv, body.medico_id), ini = String(body.inicio || '');
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(ini) || Number.isNaN(new Date(ini).getTime())) throw erro(400, 'Escolha o dia e a hora.');
    const dia = ini.slice(0, 10), v = vagas(pid, serv, cand.map(x => x.id), dia, dia, c, r, id)[0]?.horas.find(h => h.hora === ini.slice(11));
    if (!v) throw INDISPONIVEL();
    // a resposta do paciente era para a data antiga: uma consulta "Confirmada" volta ao estado inicial
    const inicial = m.estado_nome === 'Confirmada' && get("SELECT id FROM estados WHERE ativo=1 AND categoria='OUTRAS' ORDER BY ordem, id LIMIT 1")?.id;
    try { S.guardarMarcacao(id, { medico_id: v.medicos[0], gabinete_id: v.gabinete, inicio: ini, fim: v.fim, ...(inicial && { estado_id: inicial }) }, AUTOR, S.baseDe(req)); }
    catch (e) { if (e.status === 409) throw INDISPONIVEL(); throw e; }
    registar(pid, id, 'remarcar');
    D.log(null, 'portal: data mudada pelo paciente', `paciente=${pid} marcação=${id} ${m.inicio} → ${ini}${motivo ? ` «${motivo}»` : ''}`.slice(0, 900));
    return { ok: true, id };
  });
}
const icsTexto = t => String(t || '').replace(/[\\;,]/g, c => '\\' + c).replace(/\r?\n/g, '\\n');
const icsData = iso => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function ics(pid, id, res) {
  const m = consultaMinha(pid, id), c = cfg();
  const linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Clinica Dentaria//Area do paciente//PT', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:consulta-${m.id}@${sha(cfg().clinica_nome || 'clinica').slice(0, 12)}.portal`, `DTSTAMP:${icsData(new Date())}`, `DTSTART:${icsData(m.inicio)}`, `DTEND:${icsData(m.fim)}`,
    `SUMMARY:${icsTexto(`${m.servico || 'Consulta'}: ${c.clinica_nome || 'Clínica'}`)}`, `LOCATION:${icsTexto([c.clinica_nome, c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '))}`,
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
function vagas(pid, serv, medicos, de, ate, c, r, ignorar = 0) { // ignorar: a marcação que está a mudar de data (não ocupa o seu próprio lugar)
  const dur = duracao(serv), agora = new Date();
  const minimo = dataHora(new Date(agora.getTime() + r.min_horas * 3600e3)), ultimo = maisDias(dataLocal(agora), r.max_dias);
  if (de < minimo.slice(0, 10)) de = minimo.slice(0, 10);
  if (ate > ultimo) ate = ultimo;
  if (de > ate || !medicos.length) return [];
  const hMin = minutos(c.agenda_inicio || '08:00'), hMax = minutos(c.agenda_fim || '20:00');
  const diasSemana = String(c.agenda_dias || '1,2,3,4,5').split(',').filter(Boolean).map(Number);
  const passo = dur < 30 ? Math.max(15, Number(c.agenda_intervalo) || 15) : 30;
  const marc = all(`SELECT m.medico_id, m.gabinete_id, m.paciente_id, m.inicio, m.fim FROM marcacoes m WHERE m.inicio >= ? AND m.inicio < ? AND m.id <> ? AND ${ATIVAS}`, maisDias(de, -1), ate + 'U', Number(ignorar) || 0);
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
  // ?remarcar=<consulta>: vagas para mudar a data dessa consulta (da pessoa do pedido; alheia → 404), com o tratamento e a duração dela
  const rem = q.get('remarcar'), mid = rem == null ? 0 : /^\d{1,9}$/.test(rem) ? Number(rem) : -1, m = mid ? alteravel(pid, mid, c, r) : null;
  const serv = m ? servicoDireto(m, r) : servicoMarcavel(q.get('servico_id'));
  if (!serv) throw erro(409, 'A data desta consulta muda-se por pedido à clínica.');
  const cand = candidatos(serv, q.get('medico_id'));
  const de = /^\d{4}-\d\d-\d\d$/.test(q.get('de') || '') && q.get('de') > dataLocal() ? q.get('de') : dataLocal();
  const dias = vagas(pid, serv, cand.map(x => x.id), de, maisDias(de, 13), c, r, mid);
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
const TEL_MSG = 'Escreva um telemóvel: 9 dígitos, ou com o indicativo do país (por exemplo +34 612 345 678).';
// Quem ainda não é paciente não se regista aqui: deixa o contacto, que entra no funil do Comercial. A resposta é sempre a mesma.
function querSerPaciente(req, body) {
  if (contar('portal:n:' + S.ipDe(req)) > MAX_NOVOS_IP) throw DEMASIADOS();
  const nome = texto(body.nome, 120), tel = telemovelDe(body.telemovel), email = String(body.email ?? '').trim().slice(0, 200) || null;
  if (!nome || nome.length < 3) throw erro(400, 'Escreva o seu nome.');
  if (!tel) throw erro(400, TEL_MSG);
  if (email && !EMAIL_RE.test(email)) throw erro(400, 'O e-mail não parece válido.');
  if (body.consentimento !== true) throw erro(400, 'Para a clínica o poder contactar, tem de dar o seu consentimento.');
  tx(() => {
    // o mesmo telemóvel já deixou um pedido em aberto: não se repete (nem se diz)
    if (get(`SELECT 1 FROM contactos WHERE origem=? AND estado IN ('novo','contactado') AND regexp_replace(COALESCE(telemovel,''), '[^0-9]', '', 'g')=?`, ORIGEM_NOVO, tel.replace(/\D/g, ''))) return;
    const id = Number(run("INSERT INTO contactos (nome, telemovel, email, origem, interesse, consent_data, consent_texto, estado) VALUES (?,?,?,?,?,?,?,'novo')",
      nome, tel, email, ORIGEM_NOVO, 'Quero ser paciente', dataLocal(), CONSENTIMENTO).lastInsertRowid);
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
  return { nome: p.nome, email: p.email || '', telemovel: p.telemovel || '', morada: p.morada || '', cod_postal: p.cod_postal || '', localidade: p.localidade || '', nif: p.nif || '', nif_fixo: nifFixo(pid), data_nasc: p.data_nasc || '', data_nasc_fixa: !!p.data_nasc,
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
  if (tem('data_nasc')) {
    o.data_nasc = dataNascimento(body.data_nasc);
    // depois de preenchida só a receção a muda (a idade decide o cheque-dentista); numa ficha antiga sem data, o paciente preenche-a uma vez
    if (atual.data_nasc && o.data_nasc !== atual.data_nasc) throw erro(409, 'A data de nascimento só pode ser corrigida pela receção. Ligue para a clínica.', 'data_nasc');
  }
  if (tem('nif')) {
    o.nif = String(body.nif ?? '').replace(/\s/g, '') || null;
    try { D.validarNif(o.nif); } catch { throw erro(400, 'O NIF não é válido: confirme os 9 dígitos.'); }
    // regra do programa de faturação certificado (fiscal.js dadosMestres): um NIF que já consta de documentos emitidos não se altera
    if (String(o.nif ?? '') !== String(atual.nif ?? '') && nifFixo(pid)) throw erro(409, 'O NIF já consta de faturas emitidas e não pode ser alterado aqui. A fatura já emitida não muda; se o NIF estiver errado, fale com a receção, que a anula e emite outra.', 'nif');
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
// códigos de 6 dígitos (10 min, uso único, 5 tentativas; na base só o HMAC): servem apenas para confirmar um e-mail ou telemóvel novo
const hashCodigo = (destino, finalidade, codigo) => hmac(`codigo|${finalidade}|${destino}|${codigo}`);
function novoCodigo({ canal, destino }, finalidade, extra) {
  const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  tx(() => {
    run('UPDATE portal_codigos SET usado=1 WHERE destino=? AND finalidade=? AND paciente_id=? AND usado=0', destino, finalidade, extra.paciente_id); // só vale o último código pedido
    run('INSERT INTO portal_codigos (destino, canal, finalidade, codigo_hash, paciente_id, sessao, t) VALUES (?,?,?,?,?,?,?)', destino, canal, finalidade, hashCodigo(destino, finalidade, codigo), extra.paciente_id, extra.sessao, Date.now());
  });
  return codigo;
}
// a tentativa conta-se ANTES de comparar (dois pedidos ao mesmo tempo não ganham tentativas)
function conferirCodigo(destino, finalidade, codigo, extra) {
  const c = get('SELECT id, codigo_hash FROM portal_codigos WHERE destino=? AND finalidade=? AND usado=0 AND t > ? AND paciente_id=? AND sessao=? ORDER BY id DESC LIMIT 1',
    destino, finalidade, Date.now() - VALIDADE_CODIGO, extra.paciente_id, extra.sessao);
  const certo = igual(c ? c.codigo_hash : hmac('nenhum'), hashCodigo(destino, finalidade, codigo));
  if (!c || !run('UPDATE portal_codigos SET tentativas=tentativas+1 WHERE id=? AND usado=0 AND tentativas < ?', c.id, MAX_TENTATIVAS).changes) return false;
  return certo && run('UPDATE portal_codigos SET usado=1 WHERE id=? AND usado=0', c.id).changes === 1;
}
async function enviarCodigo(c, { canal, destino }, codigo, para) {
  const clinica = c.clinica_nome || 'Clínica';
  const frase = `${codigo} é o seu código para ${para} (${clinica}). Vale 10 minutos. Não o partilhe com ninguém.`;
  if (canal === 'sms') return COM.enviarSMS(c, { para: destino, texto: frase });
  return COM.enviarEmail(c, { para: destino, assunto: `Código de confirmação: ${clinica}`, auto: true, texto: `${frase}\n\nSe não pediu este código, ignore esta mensagem.` });
}
// o e-mail é a conta: um e-mail que já está noutra ficha ativa fora das desta conta não se aceita (podia tirar a conta a outra pessoa, ou
// passar esta para outra ficha); a mensagem não diz que existe
// nem o de um dependente com conta própria (é com ele que esse dependente entra), a não ser que seja a própria ficha que se está a mudar
const emailAlheio = (s, email, pid) => !!get(`SELECT 1 FROM pacientes WHERE ativo=1 AND minusc(email)=minusc(?) AND id<>? AND (id NOT IN (${s.pessoas.map(() => '?').join(',')}) OR COALESCE(conta_propria,0)=1)`, email, pid, ...s.pessoas.map(p => p.id));
// o e-mail de um dependente com conta própria é a conta DELE: o encarregado não o muda daqui (muda-o o próprio, com a sua palavra-passe, ou a receção)
function emailDeOutraConta(s, pid) {
  if (pid !== s.conta.id && get('SELECT 1 FROM pacientes WHERE id=? AND COALESCE(conta_propria,0)=1', pid)) throw erro(409, 'Esta pessoa tem conta própria: o e-mail muda-se na conta dela ou na receção.', 'conta_propria');
}
// Mudar o e-mail ou o telemóvel: o NOVO contacto tem de provar que é de quem está na sessão (código), senão quem apanhasse uma sessão aberta
// ficava com a conta. O contacto antigo é avisado.
const CAMPOS = { email: 'email', telemovel: 'sms' };
async function pedirMudanca(req, s, pid, body) {
  const campo = Object.hasOwn(CAMPOS, body.campo) ? body.campo : null, alvo = destinoDe(body.valor), c = cfg(), fim = performance.now() + atraso();
  if (!campo || !alvo || alvo.canal !== CAMPOS[campo]) throw erro(400, campo === 'telemovel' ? TEL_MSG : 'O e-mail não parece válido.');
  // o e-mail da própria conta é com o que se entra e se recupera a palavra-passe: mudá-lo pede a palavra-passe atual (uma sessão esquecida aberta não chega)
  if (campo === 'email') emailDeOutraConta(s, pid);
  if (campo === 'email' && pid === s.conta.id && !conferirPw(req, s.conta.email, body.atual, s.conta, true)) throw erro(401, 'A palavra-passe atual não está certa.', 'pw');
  if (campo === 'email' && emailAlheio(s, alvo.destino, pid)) { D.log(null, 'portal: e-mail recusado', `paciente=${pid}: já está noutra ficha`); throw erro(409, 'Não foi possível usar este e-mail. Fale com a receção.'); }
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
  if (campo === 'email') emailDeOutraConta(s, pid);
  tx(() => {
    run(`UPDATE pacientes SET ${campo}=?, alterado_por=NULL, alterado_em=substr(agora(),1,16) WHERE id=?`, alvo.destino, pid);
    if (campo === 'email' && emailAlheio(s, alvo.destino, pid)) throw erro(409, 'Não foi possível usar este e-mail. Fale com a receção.');
    // mudou o e-mail da conta: as ligações de definir a palavra-passe enviadas para o antigo deixam de servir e as outras sessões terminam
    if (campo === 'email' && pid === s.conta.id) {
      run("UPDATE portal_codigos SET usado=1 WHERE paciente_id=? AND finalidade IN ('pw','convite')", pid);
      run('DELETE FROM portal_sessoes WHERE conta_id=? AND token_hash<>?', pid, s.token_hash);
    }
    D.log(null, 'portal: contacto alterado pelo paciente', `paciente=${pid} ${campo}: «${antigo ?? ''}» → «${alvo.destino}»`);
  });
  const velho = destinoDe(antigo);
  if (velho && velho.destino !== alvo.destino) {
    const aviso = `O ${campo === 'email' ? 'e-mail' : 'telemóvel'} da sua ficha na ${c.clinica_nome || 'clínica'} foi alterado na Área do paciente. Se não foi você, ligue já para a clínica${c.clinica_telefone ? ': ' + c.clinica_telefone : ''}.`;
    try {
      if (velho.canal === 'sms') { if (COM.smsConfigurado(c)) await COM.enviarSMS(c, { para: velho.destino, texto: aviso }); }
      else if (COM.emailConfigurado(c)) await COM.enviarEmail(c, { para: velho.destino, assunto: `Os seus dados de contacto foram alterados: ${c.clinica_nome || 'Clínica'}`, texto: aviso, auto: true });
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
// estado da conta de uma ficha, para a receção: 'sem_email' | 'dependente' (a conta é do encarregado) | 'outra' (o e-mail é a conta de outra
// ficha) | 'por_definir' (ainda não definiu a palavra-passe) | 'ativa'. Um dependente com conta própria permitida é 'por_definir' ou 'ativa'.
function contaDaFicha(pid) {
  const p = get('SELECT p.email, p.responsavel_id, p.conta_propria, r.nome responsavel_nome FROM pacientes p LEFT JOIN pacientes r ON r.id=p.responsavel_id WHERE p.id=?', pid), email = emailDe(p.email);
  if (p.responsavel_id && !(p.conta_propria && contaDe(email)?.id === pid)) return { estado: 'dependente', de: { id: p.responsavel_id, nome: p.responsavel_nome } };
  if (!email) return { estado: 'sem_email' };
  const conta = contaDe(email);
  if (!conta) return { estado: 'sem_email' }; // ficha inativa
  if (conta.id !== pid) return { estado: 'outra', de: { id: conta.id, nome: conta.nome } };
  const c = get('SELECT pw_em FROM portal_contas WHERE paciente_id=? AND pass_hash IS NOT NULL', pid);
  return { estado: c ? 'ativa' : 'por_definir', conta, pw_em: c?.pw_em || null };
}
// Conta própria de um dependente: só com um e-mail só dele — diferente do do encarregado e fora de qualquer outra ficha ativa (senão tirava
// a conta a alguém, ou ficava sem ela). → null se pode, ou o que falta (frase para a receção)
function impedimentoContaPropria(pid) {
  const p = get('SELECT p.email, p.ativo, p.responsavel_id, r.email email_resp FROM pacientes p LEFT JOIN pacientes r ON r.id=p.responsavel_id WHERE p.id=?', pid), email = emailDe(p.email);
  if (!p.responsavel_id) return 'Esta ficha não é dependente de ninguém: já entra com o seu próprio e-mail.';
  if (!p.ativo) return 'A ficha está inativa.';
  if (!email) return 'Falta um e-mail próprio na ficha deste paciente.';
  if (email === emailDe(p.email_resp)) return 'O e-mail é o mesmo do encarregado: para ter conta própria precisa de um e-mail só seu.';
  if (get('SELECT 1 FROM pacientes WHERE id<>? AND ativo=1 AND minusc(email)=minusc(?)', pid, email)) return 'O e-mail desta ficha está também noutra ficha ativa: tem de ser só deste paciente.';
  return null;
}
const fecharConta = pid => run('DELETE FROM portal_contas WHERE paciente_id=?', pid).changes + run('DELETE FROM portal_sessoes WHERE conta_id=?', pid).changes
  + run("UPDATE portal_codigos SET usado=1 WHERE paciente_id=? AND usado=0", pid).changes;
async function daFicha(m, r2, pid, body, user, res) {
  const gere = ['admin', 'rececao'].includes(user.perfil);
  if (r2 === 'portal' && m === 'POST' && !gere) throw erro(403, 'Só a receção e o administrador gerem a Área do paciente na ficha');
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  if (r2 === 'foto') { if (m !== 'GET') throw erro(405, 'Método não suportado'); servirFoto(res, pid); return undefined; }
  const ler = () => {
    const r = get(`SELECT pp.acesso_em, pp.entidade_id, pp.beneficiario, pp.seguro_em, e.nome entidade_nome FROM portal_pacientes pp LEFT JOIN entidades e ON e.id=pp.entidade_id WHERE pp.paciente_id=?`, pid) || {};
    const ct = contaDaFicha(pid), f = get('SELECT p.responsavel_id, p.conta_propria, r.nome FROM pacientes p LEFT JOIN pacientes r ON r.id=p.responsavel_id WHERE p.id=?', pid);
    return { ligado: ligado(cfg()), acesso_em: r.acesso_em || null, seguro: r.entidade_id ? { entidade_id: r.entidade_id, nome: r.entidade_nome || '', beneficiario: r.beneficiario || '', em: r.seguro_em } : null,
      // nomes de outras fichas (encarregado, dependentes, dono da conta): só para quem gere a ligação — o médico pode não ter esses pacientes atribuídos
      conta: { estado: ct.estado, pw_em: ct.pw_em || null, de: gere ? ct.de || null : null },
      dependentes: gere ? all('SELECT id, nome, numero, data_nasc, ativo FROM pacientes WHERE responsavel_id=? ORDER BY nome, id', pid) : [],
      // dependente: quem é o encarregado e se tem (ou pode ter) conta própria — só para quem gere a ligação
      encarregado: gere && f.responsavel_id ? { id: f.responsavel_id, nome: f.nome } : null,
      conta_propria: gere && f.responsavel_id ? { ativa: !!f.conta_propria, impedimento: f.conta_propria ? null : impedimentoContaPropria(pid) } : null };
  };
  if (m === 'GET') return ler();
  if (m !== 'POST') throw erro(405, 'Método não suportado');
  if ('conta_propria' in body) { // permitir (ou retirar) a conta própria de um dependente
    const quer = body.conta_propria === true || body.conta_propria === 1;
    tx(() => {
      const tinha = !!get('SELECT conta_propria v FROM pacientes WHERE id=?', pid).v;
      if (quer === tinha) return;
      if (quer) { const falta = impedimentoContaPropria(pid); if (falta) throw erro(409, falta, 'conta_propria'); }
      run('UPDATE pacientes SET conta_propria=?, alterado_por=?, alterado_em=substr(agora(),1,16) WHERE id=?', quer ? 1 : 0, user.id, pid);
      // retirada a um dependente: a palavra-passe e as sessões dele acabam (volta a entrar só o encarregado); desligado do encarregado, a conta é dele na mesma
      if (!quer && get('SELECT responsavel_id r FROM pacientes WHERE id=?', pid).r) fecharConta(pid);
      D.log(user.id, 'Área do paciente: conta própria do dependente', `paciente=${pid}: ${quer ? 'permitida' : 'retirada'}`);
    });
    return ler();
  }
  if (body.convite) { // enviar a ligação para definir a palavra-passe (primeiro acesso, ou quem não consegue entrar): sem os limites do portal
    const c = cfg(), ct = contaDaFicha(pid);
    if (!ligado(c)) throw erro(409, 'A Área do paciente está desligada ou falta configurar o e-mail (Configuração › Área do paciente)');
    if (ct.estado === 'sem_email') throw erro(409, 'A ficha não tem e-mail (ou está inativa): a conta da Área do paciente é o e-mail');
    if (ct.estado === 'dependente') throw erro(409, `Esta ficha é dependente de ${ct.de.nome}: quem entra é o encarregado. Envie o convite a partir da ficha dele.`);
    if (ct.estado === 'outra') throw erro(409, `O e-mail desta ficha é a conta de ${ct.de.nome}. Ligue esta ficha ao encarregado ou dê-lhe um e-mail próprio.`);
    // sem os limites do portal, mas com teto próprio por ficha: um clique repetido (ou uma conta interna abusada) não enche a caixa de correio de ninguém.
    // O convite NÃO fecha as sessões abertas dessa conta: só a palavra-passe nova, quando o paciente a definir pela ligação, as encerra.
    const conv = all("SELECT t FROM portal_codigos WHERE paciente_id=? AND finalidade='convite' AND t > ?", ct.conta.id, Date.now() - 24 * 60 * MIN), naHora = conv.filter(l => Date.now() - Number(l.t) < 60 * MIN).length;
    if (naHora >= MAX_CONVITES_HORA) throw erro(429, `Já foram enviados ${naHora} convites para esta ficha na última hora. O paciente deve usar o mais recente (vale 24 horas); se não o recebeu, confirme o e-mail da ficha e tente daqui a uma hora.`, 'convites');
    if (conv.length >= MAX_CONVITES_DIA) throw erro(429, `Já foram enviados ${conv.length} convites para esta ficha nas últimas 24 horas. Confirme o e-mail da ficha com o paciente e volte a tentar amanhã.`, 'convites');
    try { await enviarLigacao(c, ct.conta, 'convite', true); } catch (e) { throw erro(502, 'Não foi possível enviar o e-mail: ' + String(e.message).slice(0, 200)); }
    D.log(user.id, 'convite para a Área do paciente', `paciente=${pid}`);
    return ler();
  }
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
// Encarregado (pacientes.responsavel_id), no CRUD da ficha interna: só a receção e o administrador o mudam; o encarregado tem de existir, não
// pode ser o próprio, nem ser dependente de alguém, e quem tem dependentes não pode passar a dependente (sem cadeias nem ciclos).
function validarResponsavel(id, o, user) {
  if (!('responsavel_id' in o)) return;
  const novo = Number(o.responsavel_id) || null, atual = id ? get('SELECT responsavel_id r FROM pacientes WHERE id=?', id)?.r ?? null : null;
  o.responsavel_id = novo;
  if (novo === atual) return;
  if (!['admin', 'rececao'].includes(user.perfil)) throw erro(403, 'Só a receção e o administrador ligam um paciente ao encarregado');
  if (novo) {
    if (novo === Number(id)) throw erro(400, 'Um paciente não pode ser encarregado de si próprio');
    const r = get('SELECT responsavel_id FROM pacientes WHERE id=?', novo);
    if (!r) throw erro(400, 'Encarregado não encontrado');
    if (r.responsavel_id) throw erro(409, 'O encarregado escolhido é, ele próprio, dependente de outra pessoa');
    if (id && get('SELECT 1 FROM pacientes WHERE responsavel_id=?', id)) throw erro(409, 'Este paciente é encarregado de outros: não pode passar a dependente');
  }
  D.log(user.id, 'encarregado do paciente', `paciente=${id ?? 'novo'}: ${atual ?? '-'} → ${novo ?? '-'}`);
}
// As mesmas regras de estrutura, conferidas DENTRO da transação que grava a ficha (as transações de escrita correm uma de cada vez, em
// todas as instâncias: db.js tx): dois pedidos ao mesmo tempo — A passa a dependente de B e B de A — já não deixam uma cadeia nem um ciclo.
function conferirCadeia(id, responsavelId) {
  const novo = Number(responsavelId) || null;
  if (!novo) return;
  if (get('SELECT responsavel_id r FROM pacientes WHERE id=?', novo)?.r) throw erro(409, 'O encarregado escolhido é, ele próprio, dependente de outra pessoa');
  if (id && get('SELECT 1 FROM pacientes WHERE responsavel_id=?', id)) throw erro(409, 'Este paciente é encarregado de outros: não pode passar a dependente');
}

// E-mail da ficha no CRUD interno. A conta da Área do paciente É o e-mail, por isso:
// - numa ficha com dependentes (um encarregado) só a receção e o administrador o mudam, como só eles ligam dependentes: quem o mudasse
//   para um endereço seu e pedisse a ligação de «esqueci-me» entrava na conta e chegava às fichas dos dependentes (um médico, a pacientes
//   que não lhe estão atribuídos);
// - → true se o e-mail muda mesmo (quem chama grava a ficha e chama emailMudadoPelaClinica na mesma transação).
function validarEmailDaConta(id, o, user) {
  if (!('email' in o)) return false;
  const atual = get('SELECT email FROM pacientes WHERE id=?', id)?.email;
  if (String(o.email ?? '').trim().toLowerCase() === String(atual ?? '').trim().toLowerCase()) return false;
  if (!['admin', 'rececao'].includes(user.perfil) && get('SELECT 1 FROM pacientes WHERE responsavel_id=?', id))
    throw erro(403, 'Este paciente é encarregado de outros: só a receção e o administrador lhe mudam o e-mail (é com ele que entra na Área do paciente).');
  return true;
}
// A clínica mudou o e-mail (estava errado, era de outra pessoa): quem tinha a conta pelo e-mail antigo deixa de entrar — a palavra-passe,
// as sessões e as ligações por usar acabam ali. O dono do e-mail novo define a sua pela ligação de primeiro acesso.
function emailMudadoPelaClinica(pid, user) {
  if (fecharConta(pid)) D.log(user.id, 'Área do paciente: conta encerrada', `paciente=${pid}: o e-mail da ficha foi alterado pela clínica`);
  // dependente com conta própria: o e-mail novo tem de continuar a ser só dele (senão a permissão cai, e a receção volta a dá-la quando estiver certo)
  if (get('SELECT 1 FROM pacientes WHERE id=? AND responsavel_id IS NOT NULL AND COALESCE(conta_propria,0)=1', pid) && impedimentoContaPropria(pid)) {
    run('UPDATE pacientes SET conta_propria=0 WHERE id=?', pid);
    D.log(user.id, 'Área do paciente: conta própria do dependente', `paciente=${pid}: retirada (o e-mail novo não é só dele)`);
  }
}

// ---------- HTTP ----------
const CAB = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const ESTATICOS = { '/portal/portal.css': ['portal.css', 'text/css; charset=utf-8'], '/portal/portal.js': ['portal.js', 'text/javascript; charset=utf-8'],
  '/portal/docs.js': ['docs.js', 'text/javascript; charset=utf-8'], '/portal/assinatura.js': ['../js/assinatura.js', 'text/javascript; charset=utf-8'] };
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
  const body = m === 'POST' && !foto ? await S.readBody(req, res, r0 === 'assinar' ? 700e3 : 20e3) : {}; // assinar: o pedido leva a imagem da assinatura
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw erro(400, 'Pedido inválido');
  const G = (cond = true) => leitura && cond, P = (cond = true) => m === 'POST' && cond;

  // sem sessão
  if (r0 === 'estado' && G(!r1)) return estado(req);
  if (r0 === 'entrar' && P(!r1)) return entrar(req, res, body);
  if (r0 === 'recuperar' && P(!r1)) return recuperar(req, body);
  if (r0 === 'definir' && P(!r1)) return definir(req, res, body);
  if (r0 === 'novo' && P(!r1)) return querSerPaciente(req, body);
  if (r0 === 'sair' && P(!r1)) {
    const t = cookies(req).psid;
    if (t) run('DELETE FROM portal_sessoes WHERE token_hash=?', sha(t));
    res.setHeader('Set-Cookie', cookie(req, '', 0)); return { ok: true };
  }
  // com sessão
  const s = exigirSessao(req);
  if (r0 === 'pessoa' && P(!r1)) return escolherPessoa(s, body);
  // a pessoa do pedido: a que a página diz (cabeçalho X-Pessoa; em ligações e imagens, ?p=), desde que seja da conta; senão a escolhida na sessão.
  // Assim, duas janelas abertas em pessoas diferentes não trocam os dados uma da outra.
  const pedida = req.headers['x-pessoa'] ?? q.get('p');
  if (pedida != null) { if (!s.pessoas.some(p => String(p.id) === String(pedida))) throw erro(404, 'Não encontrado'); s.paciente_id = Number(pedida); }
  const pid = eu(s);
  if (leitura) D.restringir({ pacientes: s.pessoas.map(p => p.id) }); // na base de dados (rls.js) só se lê a conta e os dependentes
  switch (r0) {
    case 'consultas':
      if (G(!r1)) return consultas(pid);
      if (id && r2 === 'ics' && G()) return ics(pid, id, res);
      if (id && r2 === 'confirmar' && P()) return confirmar(pid, id);
      if (id && r2 === 'desmarcar' && P()) return desmarcar(pid, id, body, req);
      if (id && r2 === 'remarcar' && P()) return remarcar(pid, id, body, req);
      break;
    case 'documentos': if (id && !r2 && G()) return documento(pid, id, res); break;
    // documentos para assinar (consentimentos.js): só os da pessoa do pedido
    case 'assinar': return require('./consentimentos').portalRota(m, partes.slice(3), pid, body, s, S.ipDe(req),
      html => { res.writeHead(200, { ...IMP.CABECALHOS, 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' }); res.end(html); });
    case 'marcar': if (G(!r1)) return marcarInfo(pid); if (P(!r1)) return marcar(pid, body, req); break;
    case 'vagas': if (G(!r1)) return vagasApi(pid, q); break;
    case 'pedido': if (P(!r1)) return pedir(pid, body); break;
    case 'perfil':
      if (G(!r1)) return perfil(pid);
      if (P(!r1)) return guardarPerfil(pid, body);
      if (r1 === 'contacto' && P(!r2)) return pedirMudanca(req, s, pid, body);
      if (r1 === 'contacto' && r2 === 'confirmar' && P()) return confirmarMudanca(req, s, pid, body);
      if (r1 === 'seguro' && P(!r2)) return indicarSeguro(pid, body);
      if (r1 === 'password' && P(!r2)) return trocarPw(req, s, body);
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

module.exports = { ligar, tratar, daFicha, validarResponsavel, conferirCadeia, validarEmailDaConta, emailMudadoPelaClinica, destinoDe, telemovelDe, contaDe, dimensoes, vagas, regras };
