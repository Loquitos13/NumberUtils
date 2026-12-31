'use strict';
// Mensagens para pacientes e contactos: e-mail (SMTP) e SMS (Twilio ou API HTTP genérica), sem dependências externas.
//
// ── Para outros módulos (campanhas do Comercial, etc.): UMA função, estável ──────────────────────────────────────────────────────
//   const COM = require('./comunicacao');
//   const linhas = await COM.enviarA({
//     paciente_ids: [1, 2],            // e/ou
//     marcacao_ids: [10],              // a mensagem leva {data} {hora} {medico}… e as ligações {link} da marcação; e/ou
//     contactos: [{ contacto_id, nome, telemovel, email, sms_ok, email_ok }],   // quem ainda não é paciente; sem *_ok = sem consentimento
//     modelo_id: 3,                    // um modelo de sms_modelos …
//     texto: 'Olá {primeiro_nome}…', assunto: 'Assunto do e-mail',              // … ou texto livre (com as mesmas variáveis)
//     canais: ['sms', 'email'],        // por omissão ['sms']
//     origem: 'campanha',              // fica no histórico (sms_historico.origem); 'campanha', 'aniversario' e 'revisao' são marketing
//     enviar: true,                    // false: só prepara (devolve os textos, grava "preparado", não envia)
//     user,                            // quem pediu (fica no histórico); null nos automáticos
//     base: 'https://clinica.pt',      // endereço público para as ligações; por omissão a config url_publica
//   });
//   → [{ id, paciente_id, contacto_id, nome, canal, destino, texto, assunto, estado, erro, a_repetir }]   (a_repetir: falha passageira, vai ser tentada de novo)
//     estado: 'enviado' | 'erro' | 'sem consentimento' | 'sem número' | 'sem e-mail' | 'preparado' (sem fornecedor configurado ou enviar=false)
// Garante: consentimento (sms_ok/email_ok do paciente ou do contacto; quem cancelou pela ligação da mensagem fica "sem consentimento"),
// uma linha no histórico por destinatário e canal, no máximo 5 envios em simultâneo, e nunca rebenta por causa de um destinatário
// (o erro do fornecedor vem em `erro`). Mensagens de marketing levam a ligação de cancelamento: no e-mail com o cabeçalho List-Unsubscribe, no
// SMS no fim do texto (« Sair: …»); sem endereço público o SMS de marketing não sai.
// Não garante limites de quantidade: quem chama parte uma campanha grande em lotes (no alojamento serverless um pedido tem 30 s).
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const D = require('./db');

// ---------- destinos de saída (servidor SMTP e API de SMS, que o administrador escreve na configuração) ----------
// Num alojamento (VERCEL ou DATABASE_URL) a aplicação corre dentro da rede do fornecedor: um destino interno (loopback, redes privadas,
// link-local — onde vive o serviço de metadados 169.254.169.254 —, CGNAT, multicast) dava a quem tivesse a conta de administrador um
// pé nessa rede. O nome resolve-se aqui e é o endereço resolvido que se confere e a que se liga (o `lookup` é o da própria ligação:
// não há segunda resolução entre conferir e ligar). Numa instalação local não se aplica (o SMTP da clínica pode estar na rede dela).
const alojado = () => !!(process.env.VERCEL || process.env.DATABASE_URL);
function ipInterno(ip) {
  ip = String(ip).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const m4 = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (m4) ip = m4[1];
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (!net.isIPv6(ip)) return true; // não é um endereço: não se liga
  const h = parseInt(ip.split(':')[0] || '0', 16);
  return /^[0:]*[01]?$/.test(ip) /* :: e ::1 */ || /^(::ffff:|64:ff9b::)/.test(ip) /* IPv4 embutido em hexadecimal */ || (h & 0xfe00) === 0xfc00 || (h & 0xffc0) === 0xfe80 || (h & 0xff00) === 0xff00;
}
const erroDestino = host => Object.assign(new Error(`Destino não permitido: "${host}" é um endereço de rede interna.`), { code: 'EDESTINO' });
// para net.connect / tls.connect / http(s).request: resolve e recusa endereços internos
function lookupPublico(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { ...opts, all: true }, (e, lista) => {
    if (e) return cb(e);
    if (alojado() && lista.some(x => ipInterno(x.address))) return cb(erroDestino(host));
    return opts.all ? cb(null, lista) : cb(null, lista[0].address, lista[0].family);
  });
}
// um endereço escrito diretamente (sem nome) não passa pelo lookup: confere-se antes de ligar
function conferirDestino(host) { if (alojado() && net.isIP(String(host).replace(/^\[|\]$/g, '')) && ipInterno(host)) throw erroDestino(host); }
// pedido HTTP(S) simples para a API de SMS: sem seguir redirecionamentos (um 302 para um endereço interno não é seguido) e só com o estado
function pedirHttp(url, { method, headers, body }) {
  let u; try { u = new URL(url); } catch { throw new Error('O URL da API de SMS não é válido'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('O URL da API de SMS tem de começar por https://');
  conferirDestino(u.hostname);
  return new Promise((res, rej) => {
    const dados = body == null ? null : Buffer.from(String(body));
    const r = (u.protocol === 'https:' ? https : http).request(u, { method, headers: { ...headers, ...(dados && { 'Content-Length': dados.length }) }, lookup: lookupPublico, timeout: 20000 }, resp => {
      resp.resume(); resp.on('end', () => res({ status: resp.statusCode, ok: resp.statusCode >= 200 && resp.statusCode < 300 })); resp.on('error', rej);
    });
    r.on('timeout', () => r.destroy(new Error('SMS: tempo de espera esgotado')));
    r.on('error', rej);
    r.end(dados || undefined);
  });
}

// ---------- falhas transitórias e definitivas ----------
// Transitória = vale a pena tentar outra vez mais tarde (o fornecedor não respondeu, a ligação caiu, 5xx/429 do fornecedor de SMS,
// 4xx do servidor de e-mail). Definitiva = repetir dava o mesmo (endereço ou número inválido, recusa permanente, configuração em falta).
const REDE = /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/;
function transitoria(e) {
  if (!e) return false;
  if (typeof e.transitoria === 'boolean') return e.transitoria;
  if (e.smtp) return e.smtp >= 400 && e.smtp < 500;
  if (e.http) return e.http >= 500 || e.http === 429 || e.http === 408;
  return REDE.test(e.code || (e.cause && e.cause.code) || '') || /tempo de espera|fechou a ligação a meio|fetch failed/.test(e.message || '');
}

// ---------- SMTP ----------
function smtpSessao(sock) {
  let buf = ''; const fila = [];
  const onData = d => {
    buf += d.toString('utf8');
    let m;
    // resposta completa: última linha "NNN texto"
    while ((m = buf.match(/^(?:\d{3}-[^\r\n]*\r?\n)*\d{3}(?: [^\r\n]*)?\r?\n/))) {
      const bloco = m[0]; buf = buf.slice(bloco.length);
      const linhas = bloco.trim().split(/\r?\n/);
      const r = { code: Number(linhas[linhas.length - 1].slice(0, 3)), text: linhas.join('\n') };
      const w = fila.shift(); if (w) w(r);
    }
  };
  sock.on('data', onData);
  // a ligação cai a meio (erro ou fecho): quem espera uma resposta recebe o motivo em vez de ficar pendurado
  let caiu = null;
  const cair = e => { caiu = caiu || e; for (const w of fila.splice(0)) w(Promise.reject(caiu)); };
  const onErro = e => cair(e), onFecho = () => cair(new Error('SMTP: o servidor fechou a ligação a meio'));
  sock.on('error', onErro); sock.on('close', onFecho);
  const ler = () => new Promise(res => caiu ? res(Promise.reject(caiu)) : fila.push(res));
  return {
    ler,
    // nome: o que aparece no erro (nunca a linha enviada: no AUTH é o utilizador e a palavra-passe em Base64)
    async cmd(linha, esperado, nome = linha.split(' ')[0]) {
      const p = ler();
      sock.write(linha + '\r\n');
      const r = await p;
      if (esperado && !esperado.includes(r.code)) throw Object.assign(new Error(`SMTP: ${nome} recusado — ${r.text}`), { smtp: r.code });
      return r;
    },
    desligar() { sock.removeListener('data', onData); sock.removeListener('error', onErro); sock.removeListener('close', onFecho); },
  };
}

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const hdr = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
// cabeçalhos longos (assunto, nome): palavras codificadas de 75 caracteres no máximo (RFC 2047), sem partir um carácter a meio
function hdrLongo(s) {
  s = String(s || '');
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const partes = ['']; for (const c of s) { if (Buffer.byteLength(partes.at(-1) + c) > 45) partes.push(''); partes[partes.length - 1] += c; }
  return partes.map(p => `=?UTF-8?B?${b64(p)}?=`).join('\r\n ');
}
function quebra76(s) { return s.replace(/.{1,76}/g, '$&\r\n'); }
const EMAIL_RE = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/;

// o erro tal como o administrador o percebe (o texto original do servidor vai sempre no fim)
function erroSmtp(e, host, port) {
  const c = e.code || '', t = e.message || String(e);
  if (c === 'EDESTINO') return e;
  const trans = transitoria(e);
  const dica = /ENOTFOUND|EAI_AGAIN/.test(c) ? `Servidor "${host}" não encontrado: confirme o nome do servidor SMTP.`
    : c === 'ECONNREFUSED' ? `O servidor ${host} recusou a ligação na porta ${port}: confirme a porta (587 com STARTTLS, 465 com SSL/TLS).`
    : c === 'ETIMEDOUT' || /tempo de espera/.test(t) ? `Sem resposta de ${host}:${port}: a porta pode estar errada ou bloqueada pela rede ou pelo alojamento.`
    : /WRONG_VERSION_NUMBER|EPROTO/.test(c + t) ? 'A segurança escolhida não corresponde à porta: 465 usa SSL/TLS, 587 usa STARTTLS.'
    : /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY/.test(c) ? `O certificado de ${host} não é válido para este nome: confirme o nome do servidor SMTP.`
    : e.smtp === 535 || e.smtp === 534 ? 'O servidor recusou o utilizador ou a palavra-passe. Muitos fornecedores exigem uma palavra-passe de aplicação ou uma chave SMTP própria, diferente da palavra-passe da conta.'
    : e.smtp === 550 || e.smtp === 553 || e.smtp === 554 ? 'O servidor recusou o remetente ou o destinatário: o e-mail do remetente tem de ser um endereço ou domínio autorizado nesse fornecedor.'
    : e.smtp >= 400 && e.smtp < 500 ? 'O servidor de e-mail não aceitou a mensagem agora (recusa temporária).'
    : '';
  return Object.assign(new Error(dica ? `${dica} (${t.replace(/\s+/g, ' ').slice(0, 300)})` : t), { code: c, smtp: e.smtp, transitoria: trans });
}

// inline: [{ cid, tipo, conteudo }] imagens embutidas no HTML (src="cid:…"); replyTo: por omissão o e-mail da clínica;
// cancelar: URL de cancelamento (List-Unsubscribe, mensagens de marketing); auto: mensagem automática (não pede respostas automáticas)
async function enviarEmail(cfg, { para, assunto, html, texto, anexos = [], inline = [], replyTo, cancelar, auto }) {
  if (!cfg.smtp_host || !cfg.smtp_de) throw new Error('E-mail não configurado (Configuração → E-mail e SMS)');
  if (!para || !EMAIL_RE.test(para)) throw new Error('Endereço de e-mail inválido');
  if (!EMAIL_RE.test(cfg.smtp_de)) throw new Error('O e-mail do remetente não é válido (Configuração → E-mail e SMS)');
  const port = Number(cfg.smtp_porta) || (cfg.smtp_seguranca === 'ssl' ? 465 : 587);
  const seg = cfg.smtp_seguranca || 'starttls';
  const host = String(cfg.smtp_host).trim();
  let sock;
  try {
    conferirDestino(host);
    sock = await new Promise((res, rej) => {
      const s = seg === 'ssl' ? tls.connect({ host, port, servername: host, lookup: lookupPublico }, () => res(s)) : net.connect({ host, port, lookup: lookupPublico }, () => res(s));
      s.setTimeout(20000, () => { s.destroy(new Error('SMTP: tempo de espera esgotado')); });
      s.once('error', rej);
    });
    let ses = smtpSessao(sock);
    let r = await ses.ler(); if (r.code !== 220) throw Object.assign(new Error(`SMTP: o servidor não respondeu como um servidor de e-mail (${r.code || 'sem código'})`), { smtp: r.code }); // nunca o texto: podia ser outro serviço
    const ehlo = 'EHLO ' + (os.hostname().replace(/[^a-zA-Z0-9.-]/g, '') || 'clinica');
    r = await ses.cmd(ehlo, [250]);
    if (seg === 'starttls') {
      if (!/STARTTLS/i.test(r.text)) throw new Error('O servidor SMTP não suporta STARTTLS. Escolha SSL ou "sem cifra".');
      await ses.cmd('STARTTLS', [220]);
      ses.desligar();
      const claro = sock;
      sock = await new Promise((res, rej) => { const s = tls.connect({ socket: claro, servername: host }, () => res(s)); s.once('error', rej); });
      ses = smtpSessao(sock);
      r = await ses.cmd(ehlo, [250]);
    }
    if (cfg.smtp_utilizador) {
      // LOGIN é o que quase todos anunciam; um servidor que só anuncie PLAIN recebe PLAIN
      const mecs = (/^250[- ]AUTH[ =](.*)$/mi.exec(r.text) || [])[1] || '';
      if (/\bPLAIN\b/i.test(mecs) && !/\bLOGIN\b/i.test(mecs)) await ses.cmd('AUTH PLAIN ' + b64(`\0${cfg.smtp_utilizador}\0${cfg.smtp_password || ''}`), [235], 'AUTH (utilizador e palavra-passe)');
      else {
        await ses.cmd('AUTH LOGIN', [334]);
        await ses.cmd(b64(cfg.smtp_utilizador), [334], 'AUTH (utilizador)');
        await ses.cmd(b64(cfg.smtp_password || ''), [235], 'AUTH (utilizador e palavra-passe)');
      }
    }
    const de = cfg.smtp_de;
    await ses.cmd(`MAIL FROM:<${de}>`, [250]);
    await ses.cmd(`RCPT TO:<${para}>`, [250, 251]);
    await ses.cmd('DATA', [354]);
    const fr = () => 'b' + crypto.randomBytes(12).toString('hex');
    const fronteira = fr(), alt = fr(), rel = fr();
    const nome = cfg.smtp_nome || cfg.clinica_nome || '';
    const corpoTexto = texto || String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
    const resposta = [replyTo, cfg.clinica_email].find(e => e && EMAIL_RE.test(e) && e !== de);
    const alternativa = [
      `Content-Type: multipart/alternative; boundary="${alt}"`, '',
      `--${alt}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', quebra76(b64(corpoTexto)),
      `--${alt}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', quebra76(b64(html || corpoTexto.replace(/\n/g, '<br>'))),
      `--${alt}--`,
    ].join('\r\n');
    // com imagens embutidas: multipart/related (texto+HTML, imagens) dentro do multipart/mixed dos anexos
    const corpo = !inline.length ? alternativa : [
      `Content-Type: multipart/related; boundary="${rel}"`, '', `--${rel}`, alternativa,
      ...inline.map(a => `--${rel}\r\nContent-Type: ${a.tipo || 'image/png'}\r\nContent-ID: <${a.cid}>\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\n${quebra76(Buffer.from(a.conteudo).toString('base64'))}`),
      `--${rel}--`,
    ].join('\r\n');
    let msg = [
      `From: ${nome ? `${hdrLongo(nome.replace(/[<>"\r\n]/g, ''))} <${de}>` : de}`, `To: <${para}>`, `Subject: ${hdrLongo(assunto || '')}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${crypto.randomUUID()}@${de.split('@')[1]}>`,
      ...(resposta ? [`Reply-To: <${resposta}>`] : []),
      // cancelamento com um clique (RFC 8058): os leitores de e-mail mostram "anular subscrição" e fazem o POST sozinhos
      ...(cancelar && /^https?:\/\/[^\s<>]+$/.test(cancelar) ? [`List-Unsubscribe: <${cancelar}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'] : []),
      ...(auto ? ['Auto-Submitted: auto-generated', 'X-Auto-Response-Suppress: All'] : []),
      'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${fronteira}"`, '',
      `--${fronteira}`, corpo,
    ].join('\r\n');
    for (const a of anexos) {
      msg += `\r\n--${fronteira}\r\nContent-Type: ${a.tipo || 'application/octet-stream'}; name="${hdr(a.nome)}"\r\nContent-Disposition: attachment; filename="${hdr(a.nome)}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${quebra76(Buffer.from(a.conteudo).toString('base64'))}`;
    }
    msg += `\r\n--${fronteira}--\r\n`;
    // "dot-stuffing": linhas começadas por "." passam a ".."
    msg = msg.replace(/\r\n\./g, '\r\n..');
    await ses.cmd(msg + '\r\n.', [250], 'A mensagem');
    await ses.cmd('QUIT').catch(() => {});
  } catch (e) { throw erroSmtp(e, host, port); }
  finally { if (sock) { sock.on('error', () => {}); sock.end(); } }
}

// ---------- SMS ----------
function normalizarTelefone(t, indicativo = '351') {
  let s = String(t || '').replace(/[^\d+]/g, '');
  if (!s) return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!s.startsWith('+')) s = (s.length === 9 ? '+' + indicativo : '+') + s;
  return s;
}

async function enviarSMS(cfg, { para, texto }) {
  const prov = cfg.sms_fornecedor || '';
  const to = normalizarTelefone(para, cfg.sms_indicativo || '351');
  if (!prov) throw new Error('SMS não configurado (Configuração → E-mail e SMS)');
  if (!/^\+\d{8,15}$/.test(to)) throw new Error('Número de telemóvel inválido');
  let r;
  try {
  if (prov === 'twilio') {
    if (!cfg.sms_conta || !cfg.sms_token || !cfg.sms_remetente) throw new Error('Twilio: falta conta, token ou remetente');
    r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sms_conta)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.sms_conta}:${cfg.sms_token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: cfg.sms_remetente, Body: texto }),
    });
  } else if (prov === 'http') {
    if (!cfg.sms_url) throw new Error('Indique o URL da API de SMS');
    const sub = (tpl, enc) => String(tpl || '').replace(/\{(para|numero|texto|remetente|token)\}/g, (m, k) => {
      const v = String({ para: to, numero: to.replace(/^\+/, ''), texto, remetente: cfg.sms_remetente || '', token: cfg.sms_token || '' }[k]);
      return enc === 'json' ? JSON.stringify(v).slice(1, -1) : encodeURIComponent(v);
    });
    const metodo = (cfg.sms_metodo || 'POST').toUpperCase();
    const headers = {};
    if (cfg.sms_token && cfg.sms_auth_header) headers[cfg.sms_auth_header] = (cfg.sms_auth_prefixo ? cfg.sms_auth_prefixo + ' ' : '') + cfg.sms_token;
    let body;
    if (metodo !== 'GET' && cfg.sms_corpo) {
      // modelo JSON: valores escapados para JSON; senão form-urlencoded: valores codificados (& e = não injetam parâmetros)
      body = sub(cfg.sms_corpo, 'json');
      try { JSON.parse(body); headers['Content-Type'] = 'application/json'; } catch { body = sub(cfg.sms_corpo); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    }
    r = await pedirHttp(sub(cfg.sms_url), { method: metodo, headers, body });
  } else throw new Error('Fornecedor de SMS desconhecido');
  } catch (e) { // sem resposta do fornecedor (rede, tempo esgotado): transitória, com um texto que se perceba
    if (e.code === 'EDESTINO' || !transitoria(e)) throw e;
    throw Object.assign(new Error(`Sem resposta do fornecedor de SMS (${String(e.cause?.code || e.code || e.message).slice(0, 80)})`), { transitoria: true });
  }
  // só o estado: o corpo da resposta (de um URL que o administrador escreve) não volta para o ecrã nem para o histórico
  if (r.body) await r.body.cancel().catch(() => {});
  if (!r.ok) throw Object.assign(new Error(`SMS recusado pelo fornecedor (HTTP ${r.status})${r.status === 401 || r.status === 403 ? ': confirme a chave/token' : r.status >= 300 && r.status < 400 ? ': o URL redireciona para outro endereço'
    : r.status === 429 || r.status >= 500 ? ': o fornecedor está indisponível ou ocupado' : ': o número ou o texto não foi aceite'}`), { http: r.status });
  return `HTTP ${r.status}`;
}

function renderModelo(texto, ctx) {
  return String(texto || '').replace(/\{(\w+)\}/g, (m, k) => (ctx[k] !== undefined && ctx[k] !== null ? ctx[k] : m));
}

// =====================================================================================================================================
// Envio a pacientes, marcações e contactos (a função que o resto da aplicação usa: ver o topo do ficheiro)
// =====================================================================================================================================
const erro400 = msg => Object.assign(new Error(msg), { status: 400 });
const escHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p2 = n => String(n).padStart(2, '0');
const dataLocal = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dataHora = d => `${dataLocal(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; // como marcacoes.inicio
const emailConfigurado = c => !!(c.smtp_host && c.smtp_de);
const smsConfigurado = c => !!c.sms_fornecedor;
const MARKETING = ['aniversario', 'revisao', 'campanha']; // origens que levam ligação de cancelamento
const DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

// ---------- ligações públicas (/c/<token>) ----------
// O token é `<tipo><id em base 36>.<HMAC-SHA256(segredo da instalação, tipo|id) truncado a 128 bits>`: não se adivinha nem se enumera (sem o
// segredo, 2^128 tentativas por id), não ocupa colunas (não sai em nenhuma leitura de marcações ou pacientes) e a mesma marcação tem sempre a
// mesma ligação (a do lembrete é a da confirmação). Tipos: m = marcação (confirmar/desmarcar), p = paciente e c = contacto (cancelar mensagens).
// O segredo (256 bits aleatórios) nasce no primeiro uso e vive na config (links_segredo: nunca sai pela API).
function segredo() {
  let s = D.getConfig().links_segredo;
  if (!s) {
    D.run("INSERT INTO config VALUES ('links_segredo', ?) ON CONFLICT DO NOTHING", crypto.randomBytes(32).toString('hex')); // duas instâncias ao mesmo tempo: fica o da primeira
    s = D.get("SELECT valor FROM config WHERE chave='links_segredo'").valor;
  }
  return s;
}
const assinar = (tipo, id) => crypto.createHmac('sha256', segredo()).update(`${tipo}|${id}`).digest().subarray(0, 16).toString('base64url');
const token = (tipo, id) => `${tipo}${Number(id).toString(36)}.${assinar(tipo, id)}`;
// → { tipo, id } ou null; a assinatura compara-se em tempo constante
function lerToken(t) {
  const m = /^([mpc])([0-9a-z]{1,10})\.([A-Za-z0-9_-]{22})$/.exec(String(t || ''));
  if (!m) return null;
  const id = parseInt(m[2], 36);
  return crypto.timingSafeEqual(Buffer.from(assinar(m[1], id)), Buffer.from(m[3])) ? { tipo: m[1], id } : null;
}
// Endereço público da aplicação: a config url_publica; sem ela, o endereço do pedido que originou o envio (quem chama passa-o);
// sem pedido (cron), o domínio de produção que a Vercel dá. '' = não se sabe: as mensagens saem sem as linhas das ligações.
function baseUrl(doPedido) {
  const c = String(D.getConfig().url_publica || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/.test(c)) return c;
  if (doPedido && /^https?:\/\/[\w.-]+(:\d+)?$/.test(doPedido)) return doPedido;
  const v = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return v && /^[\w.-]+$/.test(v) ? 'https://' + v : '';
}
const AVISO_SEM_URL = 'Falta o endereço público da aplicação (Configuração › E-mail e SMS): as mensagens saíram sem a ligação para o paciente responder.';
const usaLinks = t => /\{link(_confirmar|_desmarcar|_cancelar|_area)?\}/.test(t || '');
// Área do paciente (portal.js): só existe ligada pelo administrador e com um canal para enviar o código de entrada
// endereço da Área do paciente para as ligações de definir a palavra-passe: só o que está configurado (url_publica; senão o que o
// administrador tinha no navegador quando guardou a secção, portal_url; na Vercel, o domínio de produção) — nunca o cabeçalho Host de um pedido
function portalBase(c) {
  for (const v of [c.url_publica, c.portal_url]) { const u = String(v || '').trim().replace(/\/+$/, ''); if (/^https?:\/\/[\w.-]+(:\d+)?$/.test(u)) return u; }
  const v = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return v && /^[\w.-]+$/.test(v) ? 'https://' + v : '';
}
// a conta do paciente é o e-mail: sem e-mail configurado (ou sem endereço público) não há como definir a palavra-passe e a área fica fechada
const portalLigado = c => c.portal_ativo === '1' && emailConfigurado(c) && !!portalBase(c);
// uma linha do modelo com uma ligação que não existe (sem endereço público, consulta já passada, destinatário sem ficha) não se envia
const semLinksVazios = (texto, links) => String(texto || '').split('\n').filter(l => (l.match(/\{link\w*\}/g) || []).every(v => links[v.slice(1, -1)])).join('\n');

// ---------- e-mail em HTML ----------
// Tabela simples, estilos em linha (é o que os leitores de e-mail respeitam), 560 px, sem imagens remotas: o logótipo vai embutido (cid:logo).
function emailHtml(cfg, { texto, botoes = [], cancelar, logo }) {
  const fonte = 'font-family:Arial,Helvetica,sans-serif';
  const paragrafos = escHtml(texto).split(/\n{2,}/).map(par => `<p style="margin:0 0 14px">${par.replace(/\n/g, '<br>').replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" style="color:#1c44a0">${u}</a>`)}</p>`).join('');
  const botao = (b, i) => `<a href="${escHtml(b.url)}" style="display:inline-block;margin:6px 8px 6px 0;padding:13px 22px;border-radius:6px;font-size:16px;font-weight:bold;text-decoration:none;${i === 0
    ? 'background:#1c44a0;color:#ffffff;border:1px solid #1c44a0' : 'background:#ffffff;color:#111827;border:1px solid #9ca3af'}">${escHtml(b.texto)}</a>`;
  const rodape = [cfg.clinica_nome, [cfg.clinica_morada, cfg.clinica_cp].filter(Boolean).join(', '), cfg.clinica_telefone].filter(Boolean).map(escHtml).join(' · ');
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px">
<tr><td style="padding:24px 28px 20px;${fonte};font-size:15px;line-height:1.55;color:#111827">
${logo ? `<img src="cid:logo" alt="${escHtml(cfg.clinica_nome || 'Clínica')}" height="44" style="display:block;height:44px;margin:0 0 20px;border:0">` : `<div style="font-size:18px;font-weight:bold;margin:0 0 18px">${escHtml(cfg.clinica_nome || '')}</div>`}
${paragrafos}${botoes.length ? `<div style="margin:18px 0 4px">${botoes.map(botao).join('')}</div>` : ''}
</td></tr></table>
<div style="max-width:560px;padding:14px 8px 0;${fonte};font-size:12px;line-height:1.5;color:#6b7280">${rodape}${cancelar ? `<br><a href="${escHtml(cancelar)}" style="color:#6b7280">Não quero receber estas mensagens</a>` : ''}</div>
</td></tr></table></body></html>`;
}
function logoEmail() {
  try { const l = require('./impressao').logotipo(); return l && l.dados.length <= 200e3 ? l.dados : null; } catch { return null; }
}

// o e-mail de "Testar e-mail": com o aspeto das mensagens a sério, para o administrador ver o que o paciente vai receber
function emailDeTeste(cfg, para) {
  const base = baseUrl(), texto = 'Se recebeu esta mensagem, o envio de e-mail da clínica está a funcionar.\n\nÉ este o aspeto das mensagens que os pacientes recebem.' + (base ? ' Os botões abaixo são um exemplo e não alteram nenhuma consulta.' : '');
  const logo = logoEmail();
  return module.exports.enviarEmail(cfg, { para, assunto: 'Teste de e-mail — ' + (cfg.clinica_nome || 'Clínica'), texto,
    html: emailHtml(cfg, { texto, logo, botoes: base ? [{ texto: 'Confirmo a consulta', url: base }, { texto: 'Não posso ir', url: base }] : [] }), inline: logo ? [{ cid: 'logo', tipo: 'image/png', conteudo: logo }] : [] });
}

// ---------- SMS: contagem e saída das mensagens de marketing ----------
// Um SMS leva 160 caracteres do alfabeto GSM (153 cada, se forem vários); com um carácter fora dele (ã, õ, ç, á… e emojis) passa a 70 (67 cada).
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà', GSM2 = '^{}\\[~]|€';
function contarSms(texto) {
  const t = String(texto || ''); let n = 0;
  for (const ch of t) { if (GSM.includes(ch)) n++; else if (GSM2.includes(ch)) n += 2; else return { caracteres: t.length, partes: t.length <= 70 ? 1 : Math.ceil(t.length / 67), unicode: true }; }
  return { caracteres: n, partes: n <= 160 ? 1 : Math.ceil(n / 153), unicode: false };
}
// SMS de marketing (aniversário, revisão, campanha) sem {link_cancelar} no modelo: leva este fim, com a ligação para deixar de receber
const SUFIXO_SAIR = ' Sair: ';
const SEM_SAIDA = 'SMS de marketing não enviado: falta o Endereço público (Configuração › E-mail e SMS). Sem ele a mensagem saía sem a ligação para deixar de receber.';

// ---------- fila de reenvio ----------
// Uma falha transitória volta a tentar-se sozinha: até 3 vezes, 15 minutos depois, 2 horas depois e no dia seguinte à abertura, sempre dentro
// do horário de envio. Cada linha do histórico é UM envio: a tentativa reserva-a primeiro (UPDATE … WHERE reenvios=<o que leu>, atómico), por
// isso duas execuções ao mesmo tempo nunca enviam a dobrar, e uma linha "enviado" nunca volta a sair. Se o processo morrer a meio de uma
// tentativa, a linha fica "erro" sem nova data: não se repete sozinha (não se sabe se chegou); a receção decide com o botão «Reenviar».
const MAX_REENVIOS = 3, ESPERAS = [15, 120]; // minutos; a 3.ª é no dia seguinte
function proximaTentativa(feitos, agora, cfg) {
  if (feitos >= MAX_REENVIOS) return null;
  const ab = minutos(cfg.envio_de || '08:00'), fe = minutos(cfg.envio_ate || '21:00');
  const abrir = d => { d.setHours(Math.floor(ab / 60), ab % 60, 0, 0); return d; };
  let d;
  if (feitos < ESPERAS.length) d = new Date(agora.getTime() + ESPERAS[feitos] * 60e3);
  else { d = new Date(agora); d.setDate(d.getDate() + 1); abrir(d); }
  const m = d.getHours() * 60 + d.getMinutes();
  if (m >= fe) { d.setDate(d.getDate() + 1); abrir(d); } else if (m < ab) abrir(d);
  return dataHora(d);
}
const carga = h => { try { return JSON.parse(h.carga) || {}; } catch { return {}; } };
// um contacto do funil pode receber: existe, tem autorização registada (quem cancela pela ligação perde-a) — ver paginaPublica
const contactoCancelou = cid => !!D.get('SELECT 1 FROM cancelamentos WHERE contacto_id=?', cid) && !D.get('SELECT 1 FROM contactos WHERE id=? AND consent_data IS NOT NULL', cid);
// → null se ainda faz sentido enviar esta linha do histórico; senão o motivo, em palavras. automatico: também o prazo de 3 dias
function motivoNaoReenviar(h, c, agora, automatico) {
  const origem = h.origem || 'manual', sms = h.canal !== 'email';
  if (h.paciente_id) {
    const p = D.get('SELECT ativo, sms_ok, email_ok FROM pacientes WHERE id=?', h.paciente_id);
    if (!p) return 'a ficha já não existe';
    if (!(sms ? p.sms_ok : p.email_ok)) return 'a pessoa deixou de autorizar mensagens';
    if (!p.ativo) return 'o paciente está inativo';
  } else if (h.contacto_id != null) {
    if (!D.get('SELECT 1 FROM contactos WHERE id=? AND consent_data IS NOT NULL', h.contacto_id)) return 'a pessoa cancelou as mensagens ou o contacto já não existe';
  } else return 'a ficha já não existe';
  if (h.marcacao_id && ['manual', 'confirmacao', 'lembrete'].includes(origem)) {
    const m = D.get("SELECT m.inicio, COALESCE(e.categoria,'OUTRAS') categoria FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id WHERE m.id=?", h.marcacao_id);
    if (!m) return 'a consulta foi apagada';
    if (m.categoria === 'INATIVAS' || m.categoria === 'FALTAS') return 'a consulta foi desmarcada';
    if (m.categoria !== 'OUTRAS' || m.inicio <= dataHora(agora)) return 'a consulta já passou';
    if (c.inicio && c.inicio !== m.inicio) return 'a consulta mudou de data';
  }
  if (origem === 'falta' && D.get(`SELECT 1 x FROM pacientes p WHERE p.id=? AND ${SQL_FUTURA()}`, h.paciente_id, dataHora(agora))) return 'a pessoa já remarcou';
  if (origem === 'aniversario' && c.em && dataLocal(new Date(c.em)) !== dataLocal(agora)) return 'o aniversário já passou';
  if (MARKETING.includes(origem) && sms && !/\/c\/[pc][0-9a-z]+\./.test(h.texto || '')) return 'a mensagem não tem a ligação para deixar de receber';
  if (automatico && (!c.em || agora.getTime() - c.em > 3 * 864e5)) return 'passou demasiado tempo';
  return null;
}
// envia o que uma linha do histórico guarda (o SMS é o texto; o e-mail vai na carga, tal como ia sair)
function entregar(cfg, canal, destino, texto, email, logo) {
  if (canal === 'sms') return module.exports.enviarSMS(cfg, { para: destino, texto });
  if (logo === undefined) logo = String(email.html || '').includes('cid:logo') ? logoEmail() : null;
  return module.exports.enviarEmail(cfg, { para: destino, ...email, inline: logo ? [{ cid: 'logo', tipo: 'image/png', conteudo: logo }] : [] });
}
// depois de uma mensagem chegar ao fornecedor: a agenda mostra "mensagem enviada" e uma tentativa pendente de uma mensagem igual já não sai
function aoEntregar(h, haFila) {
  if (h.marcacao_id) D.run('UPDATE marcacoes SET aviso_em=agora() WHERE id=?', h.marcacao_id);
  if (haFila) D.run("UPDATE sms_historico SET proxima_em=NULL, erro='Não reenviada: saiu entretanto uma mensagem igual' WHERE estado='erro' AND proxima_em IS NOT NULL AND id<>? AND canal=? AND telefone=? AND texto=?", h.id, h.canal, h.telefone, h.texto);
}
// uma tentativa de reenvio de uma linha. manual: pedido pela receção (o motivo de não enviar vem como erro 409 e a linha fica como estava)
async function reenviarUm(id, { agora = new Date(), manual = false, cfg = D.getConfig() } = {}) {
  const h = D.get('SELECT * FROM sms_historico WHERE id=?', id);
  if (!h) throw Object.assign(new Error('Mensagem não encontrada'), { status: 404 });
  const c = carga(h), canal = h.canal === 'email' ? 'email' : 'sms', feitos = Number(h.reenvios) || 0;
  if (h.estado !== 'erro') { if (manual) throw Object.assign(new Error(h.estado === 'enviado' ? 'Esta mensagem já foi enviada' : 'Só se reenviam mensagens que falharam'), { status: 409 }); return null; }
  const motivo = motivoNaoReenviar(h, c, agora, !manual);
  if (motivo && manual) throw Object.assign(new Error(`Não foi reenviada: ${motivo}.`), { status: 409 });
  if (manual && !(canal === 'sms' ? smsConfigurado(cfg) : emailConfigurado(cfg))) throw Object.assign(new Error(`Configure primeiro o envio de ${canal === 'sms' ? 'SMS' : 'e-mail'} (Configuração › E-mail e SMS).`), { status: 409 });
  // reserva: só continua quem conseguiu gravar (outra execução ou outro clique fica de fora)
  if (!D.run("UPDATE sms_historico SET reenvios=?, proxima_em=NULL WHERE id=? AND estado='erro' AND COALESCE(reenvios,0)=?", feitos + 1, id, feitos).changes) return null;
  if (motivo) { D.run('UPDATE sms_historico SET erro=? WHERE id=?', `Não reenviada: ${motivo}.`, id); return 'erro'; }
  try {
    let email = null;
    if (canal === 'email') {
      const i = String(h.texto || '').indexOf('\n\n'); // linhas antigas, sem carga: o assunto é a 1.ª linha
      email = c.email || { assunto: i < 0 ? '' : h.texto.slice(0, i), texto: i < 0 ? h.texto : h.texto.slice(i + 2) };
      if (!email.html) { const logo = logoEmail(); email.html = emailHtml(cfg, { texto: email.texto, logo }); }
    }
    await entregar(cfg, canal, h.telefone, h.texto, email);
    D.run("UPDATE sms_historico SET estado='enviado', erro=NULL, carga=NULL WHERE id=?", id);
    aoEntregar({ ...h, canal }, true);
    if (h.origem === 'campanha') D.run(`UPDATE campanha_destinatarios SET estado='enviado' WHERE id=(SELECT MAX(d.id) FROM campanha_destinatarios d WHERE d.estado='erro' AND d.canal=? AND d.destino=?
      AND d.paciente_id IS NOT DISTINCT FROM ? AND d.contacto_id IS NOT DISTINCT FROM ?)`, canal, h.telefone, h.paciente_id, h.paciente_id ? null : h.contacto_id);
    return 'enviado';
  } catch (e) {
    const proxima = transitoria(e) ? proximaTentativa(feitos + 1, agora, cfg) : null;
    D.run('UPDATE sms_historico SET erro=?, proxima_em=? WHERE id=?', String(e.message || e).slice(0, 500), proxima, id);
    return 'erro';
  }
}
// as tentativas que já venceram. prazo: instante (ms) a partir do qual não se começam mais (o resto fica para a execução seguinte) → quantas saíram
let aReenviar = false;
async function reenviarFila({ agora = new Date(), prazo = Infinity } = {}) {
  if (aReenviar) return 0;
  const cfg = D.getConfig(), min = agora.getHours() * 60 + agora.getMinutes();
  if (min < minutos(cfg.envio_de || '08:00') || min >= minutos(cfg.envio_ate || '21:00')) return 0;
  aReenviar = true;
  let n = 0;
  try {
    const fila = D.all("SELECT id FROM sms_historico WHERE proxima_em IS NOT NULL AND proxima_em <= ? AND estado='erro' ORDER BY proxima_em, id LIMIT 200", dataHora(agora));
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(4, fila.length) }, async () => {
      while (i < fila.length && Date.now() < prazo) { if (await reenviarUm(fila[i++].id, { agora, cfg }) === 'enviado') n++; }
    }));
    if (n) D.log(null, 'mensagens reenviadas', `n=${n}`);
  } catch (e) { console.error('reenvio de mensagens:', e.message); }
  finally { aReenviar = false; }
  return n;
}
// Num alojamento em que o cron corre uma vez por dia, as tentativas dos 15 minutos e das 2 horas aproveitam a atividade: qualquer pedido
// com sessão chama isto. Custa uma leitura por instância de 5 em 5 minutos; só quando há tentativas vencidas é que envia (em segundo plano).
let ultimaVez = 0;
function aproveitar() {
  const t = Date.now();
  if (t - ultimaVez < 5 * 60e3 && t >= ultimaVez) return;
  ultimaVez = t;
  try {
    if (!D.get("SELECT 1 x FROM sms_historico WHERE proxima_em IS NOT NULL AND proxima_em <= ? AND estado='erro' LIMIT 1", dataHora(new Date()))) return;
    setImmediate(() => reenviarFila({ prazo: Date.now() + 15e3 }).catch(e => console.error('reenvio de mensagens:', e.message)));
  } catch (e) { console.error('reenvio de mensagens:', e.message); }
}
// POST sms/reenviar: a receção volta a tentar uma mensagem falhada, com as mesmas salvaguardas → a linha do histórico
async function reenviarManual(id, user) {
  if (!Number.isInteger(Number(id)) || Number(id) <= 0) throw erro400('Indique a mensagem a reenviar');
  const estado = await reenviarUm(Number(id), { manual: true });
  if (!estado) throw Object.assign(new Error('Esta mensagem já está a ser reenviada'), { status: 409 });
  D.log(user ? user.id : null, 'reenviar mensagem', `id=${Number(id)} ${estado}`);
  const h = D.get('SELECT id, estado, erro, reenvios, proxima_em FROM sms_historico WHERE id=?', Number(id));
  return { ...h, max_reenvios: MAX_REENVIOS };
}
// Quanto ocupa o SMS de um modelo, já com o fim «Sair: …» se for de marketing: o pior caso entre as pessoas dadas ({ tipo: 'p'|'c', id, nome })
function medirSms({ modelo_id, alvos = [], marketing = true }) {
  const cfg = D.getConfig(), modelo = D.get('SELECT texto FROM sms_modelos WHERE id=?', Number(modelo_id) || 0);
  if (!modelo) return null;
  const base = baseUrl();
  let pior = null, sufixo = false;
  for (const a of alvos.length ? alvos : [{ tipo: 'p', id: 99999, nome: 'Maria Exemplo' }]) {
    const sair = base ? `${base}/c/${token(a.tipo === 'c' ? 'c' : 'p', a.id)}` : '', links = sair ? { link_cancelar: sair } : {};
    const leva = marketing && !!sair && !modelo.texto.includes('{link_cancelar}');
    const t = renderModelo(semLinksVazios(modelo.texto, links), { nome: a.nome, primeiro_nome: String(a.nome || '').split(' ')[0], clinica: cfg.clinica_nome, telefone_clinica: cfg.clinica_telefone,
      email_clinica: cfg.clinica_email, morada_clinica: [cfg.clinica_morada, cfg.clinica_cp].filter(Boolean).join(', '), ...links }) + (leva ? SUFIXO_SAIR + sair : '');
    const c = contarSms(t); if (!pior || c.partes > pior.partes || (c.partes === pior.partes && c.caracteres > pior.caracteres)) pior = c;
    sufixo = sufixo || leva;
  }
  return { ...pior, sufixo, sem_endereco: marketing && !base };
}

const SQL_MARC = `SELECT m.id, m.paciente_id, m.inicio, md.nome medico_nome, s.nome servico_nome, g.nome gabinete_nome FROM marcacoes m
  LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN gabinetes g ON g.id=m.gabinete_id WHERE m.id=?`;
const lista = v => Array.isArray(v) ? v : [];

async function enviarA(o) {
  const cfg = D.getConfig();
  const modelo = o.modelo_id != null || !o.texto ? D.get('SELECT * FROM sms_modelos WHERE id=?', Number(o.modelo_id) || 0) : { texto: String(o.texto), assunto: o.assunto, nome: o.assunto || cfg.clinica_nome || '' };
  if (!modelo) throw erro400('Escolha um modelo de mensagem');
  const canais = (lista(o.canais).length ? o.canais : ['sms']).filter(c => c === 'sms' || c === 'email');
  const origem = String(o.origem || 'manual').slice(0, 30), marketing = o.marketing ?? MARKETING.includes(origem);
  const base = usaLinks(modelo.texto) || marketing ? baseUrl(o.base) : '';
  const agora = dataHora(new Date());
  const alvos = [];
  for (const mid of lista(o.marcacao_ids)) {
    const m = D.get(SQL_MARC, mid); if (!m) continue;
    const [d, h] = m.inicio.split('T');
    const extra = { data: d.split('-').reverse().join('/'), hora: h, dia_semana: DIAS[new Date(m.inicio).getDay()], medico: m.medico_nome || '', servico: m.servico_nome || '', gabinete: m.gabinete_nome || '' };
    const u = base && m.inicio > agora ? `${base}/c/${token('m', m.id)}` : ''; // consulta já começada: a ligação já não servia
    alvos.push({ p: D.get('SELECT * FROM pacientes WHERE id=?', m.paciente_id), extra, marcacao_id: m.id, inicio: m.inicio, links: u ? { link: u, link_confirmar: u + '?a=c', link_desmarcar: u + '?a=d' } : {} });
  }
  for (const pid of lista(o.paciente_ids)) { const p = D.get('SELECT * FROM pacientes WHERE id=?', pid); if (p) alvos.push({ p, extra: {}, links: {} }); }
  for (const c of lista(o.contactos)) {
    if (!c || typeof c !== 'object') continue;
    const cid = Number.isInteger(c.contacto_id) ? c.contacto_id : null;
    const cancelou = cid != null && contactoCancelou(cid);
    alvos.push({ p: { id: null, contacto_id: cid, nome: String(c.nome || ''), telemovel: String(c.telemovel || ''), email: String(c.email || ''), sms_ok: c.sms_ok && !cancelou ? 1 : 0, email_ok: c.email_ok && !cancelou ? 1 : 0 }, extra: {}, links: {} });
  }
  const logo = canais.includes('email') ? logoEmail() : null;
  const out = [], tarefas = [];
  const haFila = !!D.get('SELECT 1 x FROM sms_historico WHERE proxima_em IS NOT NULL LIMIT 1');
  for (const { p, extra, marcacao_id, inicio, links } of alvos) {
    if (!p) continue;
    if (base && p.id && portalLigado(cfg)) links.link_area = `${base}/portal`; // {link_area}: a entrada da Área do paciente (pede sempre a palavra-passe)
    if (base && (p.id || p.contacto_id != null)) links.link_cancelar = `${base}/c/${p.id ? token('p', p.id) : token('c', p.contacto_id)}`;
    const ctx = { nome: p.nome, primeiro_nome: (p.nome || '').split(' ')[0], clinica: cfg.clinica_nome, telefone_clinica: cfg.clinica_telefone,
      email_clinica: cfg.clinica_email, morada_clinica: [cfg.clinica_morada, cfg.clinica_cp].filter(Boolean).join(', '), ...extra, ...links };
    const texto = renderModelo(semLinksVazios(modelo.texto, links), ctx);
    const assunto = renderModelo(modelo.assunto || modelo.nome, ctx).replace(/\s+/g, ' ');
    // SMS de marketing: se o modelo não trouxer a ligação de cancelamento, vai no fim (as mensagens de serviço não a levam)
    const sair = marketing && !(links.link_cancelar && (modelo.texto || '').includes('{link_cancelar}'));
    const textoSms = sair && links.link_cancelar ? texto + SUFIXO_SAIR + links.link_cancelar : texto;
    for (const canal of canais) tarefas.push(async () => {
      const destino = canal === 'sms' ? (p.telemovel || p.telefone || '') : (p.email || '');
      const txt = canal === 'sms' ? textoSms : texto;
      let estado, erro = null, proxima = null, guardar = null;
      if (!destino) estado = canal === 'sms' ? 'sem número' : 'sem e-mail';
      else if (canal === 'sms' ? !p.sms_ok : !p.email_ok) estado = 'sem consentimento';
      else if (o.enviar === false || !(canal === 'sms' ? smsConfigurado(cfg) : emailConfigurado(cfg))) estado = 'preparado';
      else if (canal === 'sms' && sair && !links.link_cancelar) { estado = 'erro'; erro = SEM_SAIDA; } // sem forma de cancelar não sai
      else {
        let email = null;
        if (canal === 'email') {
          // no HTML as ligações são botões: as linhas do modelo que as trazem ficam só na versão de texto
          const t = modelo.texto || '', tem = v => t.includes(`{${v}}`) && links[v];
          const botoes = [(tem('link') || tem('link_confirmar')) && { texto: 'Confirmo a consulta', url: links.link_confirmar },
            (tem('link') || tem('link_desmarcar')) && { texto: 'Não posso ir', url: links.link_desmarcar }, tem('link_area') && { texto: 'Abrir a minha área', url: links.link_area }].filter(Boolean);
          const cancelar = marketing ? links.link_cancelar : undefined;
          email = { assunto, texto: cancelar && !t.includes('{link_cancelar}') ? `${texto}\n\nNão quero receber estas mensagens: ${cancelar}` : texto,
            html: emailHtml(cfg, { texto: renderModelo(semLinksVazios(t, {}), ctx), botoes, cancelar, logo }), cancelar, auto: origem !== 'manual' && origem !== 'campanha' };
        }
        try { await entregar(cfg, canal, destino, txt, email, logo); estado = 'enviado'; }
        catch (e) {
          estado = 'erro'; erro = String(e.message || e).slice(0, 500);
          // o que é preciso para voltar a tentar a mesma mensagem; uma falha transitória entra na fila de reenvio
          guardar = JSON.stringify({ em: Date.now(), ...(inicio && { inicio }), ...(email && { email }) });
          if (transitoria(e)) proxima = proximaTentativa(0, new Date(), cfg);
        }
      }
      const gravado = canal === 'email' ? `${assunto}\n\n${texto}` : txt;
      const id = Number(D.run('INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado, user_id, canal, erro, marcacao_id, origem, contacto_id, proxima_em, carga) VALUES (?,?,?,agora(),?,?,?,?,?,?,?,?,?)',
        p.id, destino, gravado, estado, o.user ? o.user.id : null, canal, erro, marcacao_id || null, origem, p.contacto_id ?? null, proxima, guardar).lastInsertRowid);
      if (estado === 'enviado') aoEntregar({ id, canal, telefone: destino, texto: gravado, marcacao_id }, haFila);
      out.push({ id, paciente_id: p.id, contacto_id: p.contacto_id ?? null, nome: p.nome, canal, destino, telefone: canal === 'sms' ? destino : '', texto: txt, assunto, estado, erro, ...(proxima && { a_repetir: true }) });
    });
  }
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(5, tarefas.length) }, async () => { while (i < tarefas.length) await tarefas[i++](); }));
  return out;
}

// =====================================================================================================================================
// Automatismos
// =====================================================================================================================================
// Cada um liga-se em separado (config <chave>_auto = '1'), com modelo (<chave>_modelo_id) e canais (<chave>_canais) próprios.
// Correm de 5 em 5 minutos no processo permanente (instalação local) e pelo cron do alojamento, que no plano gratuito da Vercel corre UMA
// vez por dia: nada aqui depende de quantas vezes corre. Cada envio é decidido uma vez, com uma marca gravada ANTES de enviar
// (marcacoes.lembrete_em no lembrete; uma linha de chave única em envios_automaticos nos outros): duas execuções ao mesmo tempo,
// duas instâncias ou o cron repetido nunca enviam a dobrar. Um envio que falhe no fornecedor por um motivo passageiro volta a tentar-se pela fila de
// reenvio (acima: "fila de reenvio"), que trabalha sobre a linha do histórico e não sobre estas marcas.
// Só saem dentro do horário de envio (config envio_de/envio_ate, por omissão 08:00–21:00): ninguém recebe os parabéns à meia-noite.
// Nunca para pacientes inativos; o consentimento (sms_ok/email_ok) é verificado em enviarA.
const AUTOMATISMOS = Object.keys(D.AUTOMATISMOS); // confirmacao, lembrete, falta, aniversario, revisao, posconsulta
const minutos = h => { const [a, b] = String(h || '').split(':').map(Number); return a * 60 + (b || 0); };
function ligado(cfg, chave) {
  if (cfg[chave + '_auto'] !== '1' || !cfg[chave + '_modelo_id']) return null;
  const canais = (cfg[chave + '_canais'] || 'sms').split(',').filter(c => (c === 'sms' && smsConfigurado(cfg)) || (c === 'email' && emailConfigurado(cfg)));
  return canais.length ? { modelo_id: Number(cfg[chave + '_modelo_id']), canais } : null; // sem fornecedor configurado não se gasta a marca
}
const SQL_FUTURA = (p = 'p.id') => `EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=${p} AND f.inicio > ? AND COALESCE(fe.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS'))`;

// REGRA DO LEMBRETE — cada marcação recebe um lembrete exatamente uma vez, e nunca depois de a consulta começar:
//  1. Quem marca já dentro da antecedência (lembrete_horas, por omissão 24 h) não recebe lembrete: acabou de combinar a hora e, com a
//     confirmação automática ligada, já recebeu a confirmação. O servidor grava lembrete_em ao criar a marcação (lembreteAoMarcar).
//     Remarcar repõe a regra para a data nova.
//  2. No processo permanente (de 5 em 5 minutos) o lembrete sai quando faltam lembrete_horas para a consulta. Na última hora do horário de
//     envio saem já os que venceriam durante a noite (para não chegarem de manhã, em cima da consulta).
//  3. No cron diário (`diario`) saem de uma vez todas as marcações até ao FIM DO DIA de (agora + lembrete_horas): com 24 h e o cron de manhã,
//     as de hoje que ainda faltem e todas as de amanhã. Assim nenhuma fica à espera de uma execução que só vem depois da consulta: quem
//     marca depois do cron para o dia seguinte está no caso 1; quem marca para mais tarde é apanhado pelo cron do dia seguinte.
//  A marca (UPDATE … WHERE lembrete_em IS NULL) é atómica: só envia quem a conseguiu gravar.
function janelaLembrete(cfg, agora, diario) {
  const horas = Math.max(1, Number(cfg.lembrete_horas) || 24);
  if (diario) { const f = new Date(agora.getTime() + horas * 3600e3); return `${dataLocal(f)}T23:59`; }
  let de = agora;
  if (agora.getHours() * 60 + agora.getMinutes() + 60 >= minutos(cfg.envio_ate || '21:00')) { // última hora: conta a partir da abertura de amanhã
    const ab = minutos(cfg.envio_de || '08:00'); de = new Date(agora); de.setDate(de.getDate() + 1); de.setHours(Math.floor(ab / 60), ab % 60, 0, 0);
  }
  return dataHora(new Date(de.getTime() + horas * 3600e3));
}
// ao criar ou remarcar: → true se a marcação já nasce dentro da antecedência do lembrete (fica marcada como tratada, ponto 1 da regra)
const lembreteAoMarcar = (cfg, inicio, agora = new Date()) => cfg.lembrete_auto === '1' && String(inicio) <= dataHora(new Date(agora.getTime() + Math.max(1, Number(cfg.lembrete_horas) || 24) * 3600e3));

// candidatos de cada automatismo diário → [{ paciente_id, marcacao_id, ref }] (a chave única do envio)
function candidatos(tipo, cfg, agora) {
  const hoje = dataLocal(agora), dia = n => { const d = new Date(agora); d.setDate(d.getDate() + n); return dataLocal(d); };
  if (tipo === 'falta' || tipo === 'posconsulta') {
    // consultas de ontem (e de anteontem, se o cron falhou um dia): uma mensagem por paciente e por dia. A quem faltou e já remarcou não se pede para remarcar.
    return D.all(`SELECT MIN(m.id) marcacao_id, m.paciente_id, '' ref FROM marcacoes m JOIN estados e ON e.id=m.estado_id JOIN pacientes p ON p.id=m.paciente_id
      WHERE e.categoria=? AND m.inicio >= ? AND m.inicio < ? AND p.ativo=1 ${tipo === 'falta' ? 'AND NOT ' + SQL_FUTURA() : 'AND ?::text IS NOT NULL'}
      GROUP BY m.paciente_id, substr(m.inicio,1,10) ORDER BY 1`, tipo === 'falta' ? 'FALTAS' : 'REALIZADAS', dia(-2), hoje, dataHora(agora));
  }
  if (tipo === 'aniversario') {
    // no dia; quem nasceu a 29 de fevereiro recebe a 28 nos anos comuns
    const md = [hoje.slice(5)]; if (md[0] === '02-28' && new Date(agora.getFullYear(), 1, 29).getMonth() !== 1) md.push('02-29');
    return D.all(`SELECT id paciente_id, 0 marcacao_id, ?::text ref FROM pacientes WHERE ativo=1 AND substr(data_nasc,6) IN (${md.map(() => '?').join(',')}) ORDER BY id`, hoje.slice(0, 4), ...md);
  }
  if (tipo === 'revisao') {
    // quem faz hoje N meses sem consulta realizada (ou fez nos últimos 30 dias: o cron pode ter falhado, o automatismo pode ter sido ligado
    // há pouco) e não tem marcação futura. Ligar o automatismo não dispara para todos os pacientes antigos de uma vez: esses tratam-se em
    // Comunicação › Sem consulta. Nunca mais de uma mensagem por paciente a cada N meses, mesmo que N mude ou a ficha ganhe consultas antigas.
    const meses = Math.max(1, Math.round(Number(cfg.revisao_meses)) || 12);
    const lim = new Date(agora); lim.setMonth(lim.getMonth() - meses);
    const antes = new Date(lim); antes.setDate(antes.getDate() - 30);
    return D.all(`SELECT p.id paciente_id, 0 marcacao_id, substr(u.ultima,1,10) ref FROM pacientes p
      JOIN (SELECT m.paciente_id, MAX(m.inicio) ultima FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE e.categoria='REALIZADAS' GROUP BY m.paciente_id) u ON u.paciente_id=p.id
      WHERE p.ativo=1 AND u.ultima >= ? AND u.ultima < ? AND NOT ${SQL_FUTURA()}
        AND NOT EXISTS (SELECT 1 FROM envios_automaticos x WHERE x.tipo='revisao' AND x.paciente_id=p.id AND x.enviado_em > ?) ORDER BY p.id`,
    dataLocal(antes), dataLocal(lim) + 'U', dataHora(agora), dataHora(lim));
  }
  return [];
}

// → { lembretes: n, falta: n, aniversario: n, revisao: n, posconsulta: n, aviso? } (quantos destinatários tratados nesta execução)
// diario: chamada pelo cron (janela do lembrete até ao fim do dia); base: endereço público (ver baseUrl); prazo: instante (ms) a partir
// do qual não se começam mais envios (o pedido do cron tem 30 s: o que ficar por marcar sai na execução seguinte); agora: relógio (testes)
let aCorrer = false; // só poupa trabalho dentro do mesmo processo; quem garante é a marca na base de dados
async function automaticos(o = {}) {
  const reenviadas = await reenviarFila(o); // primeiro o que ficou por entregar
  const res = await automaticosDoDia(o);
  return reenviadas ? { ...res, reenviadas } : res;
}
async function automaticosDoDia({ agora = new Date(), diario = false, base, prazo = Infinity } = {}) {
  const cfg = D.getConfig(), res = { lembretes: 0 };
  const ativos = AUTOMATISMOS.filter(k => k !== 'confirmacao').map(k => [k, ligado(cfg, k)]).filter(([, a]) => a);
  if (!ativos.length || aCorrer) return res;
  const min = agora.getHours() * 60 + agora.getMinutes();
  if (min < minutos(cfg.envio_de || '08:00') || min >= minutos(cfg.envio_ate || '21:00')) return { ...res, aviso: `Fora do horário de envio (${cfg.envio_de || '08:00'}–${cfg.envio_ate || '21:00'}): nada foi enviado.` };
  aCorrer = true;
  try {
    const txt = dataHora(agora), fila = [];
    for (const [tipo, a] of ativos) {
      if (usaLinks(D.get('SELECT texto FROM sms_modelos WHERE id=?', a.modelo_id)?.texto) && !baseUrl(base)) res.aviso = AVISO_SEM_URL;
      if (MARKETING.includes(tipo) && a.canais.includes('sms') && !baseUrl(base)) { // SMS de marketing sem forma de cancelar não sai (e não gasta a marca)
        res.aviso = SEM_SAIDA; a.canais = a.canais.filter(c => c !== 'sms');
        if (!a.canais.length) continue;
      }
      if (tipo === 'lembrete') {
        for (const { id } of D.all(`SELECT m.id FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id JOIN pacientes p ON p.id=m.paciente_id
          WHERE m.inicio > ? AND m.inicio <= ? AND m.lembrete_em IS NULL AND p.ativo=1 AND COALESCE(e.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS','REALIZADAS') ORDER BY m.inicio, m.id`, txt, janelaLembrete(cfg, agora, diario))) {
          fila.push({ tipo, a, marcar: () => D.run('UPDATE marcacoes SET lembrete_em=? WHERE id=? AND lembrete_em IS NULL', txt, id).changes, alvo: { marcacao_ids: [id] } });
        }
      } else for (const c of candidatos(tipo, cfg, agora)) {
        fila.push({ tipo, a, alvo: c.marcacao_id ? { marcacao_ids: [c.marcacao_id] } : { paciente_ids: [c.paciente_id] },
          marcar: () => D.run('INSERT INTO envios_automaticos (tipo, paciente_id, marcacao_id, ref, enviado_em) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING', tipo, c.paciente_id, c.marcacao_id, c.ref, txt).changes });
      }
    }
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(4, fila.length) }, async () => {
      while (i < fila.length && Date.now() < prazo) {
        const f = fila[i++];
        if (!f.marcar()) continue; // outra execução ficou com este envio
        const k = f.tipo === 'lembrete' ? 'lembretes' : f.tipo;
        try { await enviarA({ ...f.alvo, ...f.a, origem: f.tipo, base, enviar: true }); res[k] = (res[k] || 0) + 1; } catch (e) { console.error(`automático ${f.tipo}:`, e.message); }
      }
    }));
    if (i < fila.length) res.aviso = [res.aviso, `Ficaram ${fila.length - i} envio(s) para a próxima execução (tempo do pedido esgotado).`].filter(Boolean).join(' ');
    const total = Object.entries(res).filter(([k, v]) => k !== 'aviso' && v);
    if (total.length) D.log(null, 'mensagens automáticas', total.map(([k, v]) => `${k}=${v}`).join(' '));
  } catch (e) { console.error('mensagens automáticas:', e.message); }
  finally { aCorrer = false; }
  return res;
}

// =====================================================================================================================================
// Página pública (/c/…): o paciente responde a partir da mensagem, sem sessão
// =====================================================================================================================================
// GET nunca altera nada (os leitores de e-mail e os antivírus abrem as ligações sozinhos): só o POST do botão. Respostas repetidas são
// idempotentes. Um token errado, de uma marcação que não existe ou já passada dá sempre a mesma página. Sem dados clínicos: clínica,
// data/hora, médico e o primeiro nome. Limite por endereço (tentativas_login, chave pub:<ip>): 30 tokens errados ou respostas em 10 minutos.
const JANELA_PUB = 10 * 60e3, MAX_PUB = 30;
const bloqueado = ip => { const f = D.get('SELECT n, t FROM tentativas_login WHERE chave=?', 'pub:' + ip); return !!f && f.n >= MAX_PUB && Date.now() - f.t < JANELA_PUB; };
const contar = ip => D.run(`INSERT INTO tentativas_login AS f (chave, n, t) VALUES (?,1,?)
  ON CONFLICT (chave) DO UPDATE SET n = CASE WHEN excluded.t - f.t < ${JANELA_PUB} THEN f.n ELSE 0 END + 1, t = excluded.t`, 'pub:' + ip, Date.now());

function pagina(res, status, cfg, corpo, extra = {}) {
  const nome = escHtml(cfg.clinica_nome || 'Clínica');
  const html = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${nome}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;color:#111827;font:16px/1.5 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:460px;margin:0 auto;padding:28px 16px 40px}.c{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:24px 22px}
img{display:block;height:44px;margin:0 0 20px}h1{font-size:20px;line-height:1.3;margin:0 0 14px}p{margin:0 0 14px}
dl{margin:0 0 20px;padding:12px 14px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px}dt{font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em}dd{margin:0 0 8px;font-weight:600}dd:last-child{margin:0}
button{display:block;width:100%;min-height:50px;padding:12px 16px;border-radius:6px;font:inherit;font-weight:600;cursor:pointer;border:1px solid #9ca3af;background:#fff;color:#111827}
button.p{background:#1c44a0;border-color:#1c44a0;color:#fff}button:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
form{margin:0 0 12px}label{display:block;font-size:14px;color:#374151;margin:14px 0 4px}input{width:100%;min-height:46px;padding:10px 12px;border:1px solid #9ca3af;border-radius:6px;font:inherit;margin:0 0 10px}
.ok{border-left:4px solid #1c44a0;padding:10px 12px;background:#e7ecf8;border-radius:4px}.al{border-left:4px solid #dc2626;padding:10px 12px;background:#fef2f2;border-radius:4px}
.sep{border-top:1px solid #e5e7eb;margin:20px 0 6px}footer{font-size:13px;color:#6b7280;padding:14px 6px 0}a{color:#1c44a0}
</style></head><body><main><div class="c"><img src="/c/logo" alt="${nome}">${corpo}</div>
${portalLigado(cfg) && status < 400 ? '<p style="margin:14px 6px 0;font-size:14px"><a href="/portal">Abrir a minha área</a> — consultas, faturas e dados pessoais (entra com o seu e-mail e palavra-passe).</p>' : ''}
<footer>${[nome, escHtml([cfg.clinica_morada, cfg.clinica_cp].filter(Boolean).join(', ')), cfg.clinica_telefone && `<a href="tel:${escHtml(String(cfg.clinica_telefone).replace(/[^\d+]/g, ''))}">${escHtml(cfg.clinica_telefone)}</a>`].filter(Boolean).join(' · ')}</footer></main></body></html>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", ...extra });
  res.end(html);
}
const corpoForm = req => new Promise((resolve, reject) => {
  let n = 0; const partes = [];
  req.on('data', c => { n += c.length; if (n > 4096) { reject(Object.assign(new Error('Pedido demasiado grande'), { status: 413 })); req.destroy(); } else partes.push(c); });
  req.on('end', () => resolve(new URLSearchParams(Buffer.concat(partes).toString('utf8'))));
  req.on('error', reject);
});

// Resposta do paciente a uma marcação futura e ativa: confirmar ou pedir para desmarcar. É o mesmo passo para a ligação da mensagem (/c/<token>)
// e para a Área do paciente (portal.js). m: { id, estado_nome, confirmada_em, desmarcar_em, desmarcar_motivo }. → false se a ação não existe.
function responder(m, acao, motivoBruto, via = '') {
  // texto de quem não tem sessão: sem mudanças de linha, 300 caracteres, e sem começar por = + - @ (a lista da receção exporta-se para folha de cálculo)
  const motivo = String(motivoBruto || '').replace(/\s+/g, ' ').replace(/^[=+\-@\s]+/, '').trim().slice(0, 300) || null;
  const estado = nome => D.get('SELECT id FROM estados WHERE nome=? AND ativo=1', nome)?.id;
  if (acao === 'confirmar' && (!m.confirmada_em || m.desmarcar_em)) {
    // "Confirmada" na agenda é o estado com esse nome: só se mexe em quem ainda está por confirmar (não em quem já está presente, etc.)
    const conf = ['Marcada', 'A Confirmar'].includes(m.estado_nome) && estado('Confirmada');
    D.run(`UPDATE marcacoes SET confirmada_em=agora(), desmarcar_em=NULL, desmarcar_motivo=NULL${conf ? ', estado_id=' + Number(conf) : ''} WHERE id=?`, m.id);
    D.log(null, 'resposta do paciente', `marcação=${m.id} confirmou${via}`);
  } else if (acao === 'desmarcar' && (!m.desmarcar_em || motivo !== m.desmarcar_motivo)) {
    // NÃO apaga nem liberta o horário: fica o pedido, a vermelho na agenda e na lista da receção, que liga e remarca
    const volta = m.estado_nome === 'Confirmada' && estado('A Confirmar');
    D.run(`UPDATE marcacoes SET desmarcar_em=COALESCE(desmarcar_em, agora()), desmarcar_motivo=?, confirmada_em=NULL${volta ? ', estado_id=' + Number(volta) : ''} WHERE id=?`, motivo, m.id);
    if (!m.desmarcar_em) D.log(null, 'resposta do paciente', `marcação=${m.id} pediu para desmarcar${via}`);
  } else if (acao !== 'confirmar' && acao !== 'desmarcar') return false;
  return true;
}

// ip: o endereço de quem pede, como o servidor o determina para o bloqueio do login
async function paginaPublica(req, res, url, ip) {
  const cfg = D.getConfig(), partes = url.pathname.split('/').filter(Boolean); // ['c', token]
  const post = req.method === 'POST';
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
  if (partes[1] === 'logo' && partes.length === 2) {
    const l = require('./impressao').logotipo();
    if (!l) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(l.dados);
  }
  const invalida = () => pagina(res, 404, cfg, `<h1>Esta ligação já não é válida</h1><p>A ligação está incompleta ou a consulta já passou.</p>${cfg.clinica_telefone ? `<p>Para falar connosco: <b>${escHtml(cfg.clinica_telefone)}</b>.</p>` : ''}`);
  if (bloqueado(ip)) return pagina(res, 429, cfg, '<h1>Demasiados pedidos</h1><p>Aguarde alguns minutos e volte a tentar.</p>', { 'Retry-After': '600' });
  const t = partes.length === 2 ? lerToken(partes[1]) : null;
  if (!t) { contar(ip); return invalida(); }
  const f = post ? await corpoForm(req) : new URLSearchParams();
  if (post) contar(ip);

  if (t.tipo !== 'm') { // cancelar mensagens (paciente ou contacto); o POST também é o "um clique" dos leitores de e-mail (List-Unsubscribe-Post)
    const col = t.tipo === 'p' ? 'paciente_id' : 'contacto_id';
    if (t.tipo === 'p' && !D.get('SELECT 1 FROM pacientes WHERE id=?', t.id)) return invalida();
    if (post) {
      D.tx(() => {
        if (t.tipo === 'p') D.run('UPDATE pacientes SET email_ok=0, sms_ok=0 WHERE id=?', t.id);
        if (t.tipo === 'c') D.run('UPDATE contactos SET consent_data=NULL, consent_texto=NULL, alterado_em=agora() WHERE id=?', t.id); // deixa de entrar em campanhas
        if (!D.get(`SELECT 1 FROM cancelamentos WHERE ${col}=?`, t.id)) { D.run(`INSERT INTO cancelamentos (${col}) VALUES (?)`, t.id); D.log(null, 'cancelar mensagens', `${t.tipo === 'p' ? 'paciente' : 'contacto'}=${t.id} (pela ligação da mensagem)`); }
      });
      return pagina(res, 200, cfg, '<h1>Pedido registado</h1><p class="ok">Não voltamos a enviar-lhe mensagens por e-mail nem por SMS.</p><p>Se mudar de ideias, diga-nos na receção.</p>');
    }
    return pagina(res, 200, cfg, `<h1>Deixar de receber mensagens?</h1><p>Deixamos de lhe enviar e-mails e SMS, incluindo os lembretes das consultas.</p>
      <form method="post" action="/c/${escHtml(partes[1])}"><button class="p">Não quero receber mensagens</button></form>`);
  }

  // marcação: confirmar ou pedir para desmarcar, até ao início da consulta
  const m = D.get(`SELECT m.id, m.inicio, m.estado_id, m.confirmada_em, m.desmarcar_em, m.desmarcar_motivo, e.nome estado_nome, COALESCE(e.categoria,'OUTRAS') categoria, md.nome medico_nome, p.nome paciente_nome
    FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id LEFT JOIN medicos md ON md.id=m.medico_id JOIN pacientes p ON p.id=m.paciente_id WHERE m.id=?`, t.id);
  if (!m || m.inicio <= dataHora(new Date()) || m.categoria !== 'OUTRAS') return invalida(); // expira no início da consulta; desmarcada/cancelada pela clínica também
  const aqui = '/c/' + partes[1];
  if (post) {
    if (!responder(m, f.get('acao'), f.get('motivo'))) return invalida();
    res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end(); // depois do POST, um GET: atualizar a página não repete nada
  }
  const [d, h] = m.inicio.split('T');
  const quando = `<dl><dt>Data</dt><dd>${DIAS[new Date(m.inicio).getDay()]}, ${d.split('-').reverse().join('/')} às ${h}</dd>${m.medico_nome ? `<dt>Com</dt><dd>${escHtml(m.medico_nome)}</dd>` : ''}</dl>`;
  const fConf = (txt, cls = 'p') => `<form method="post" action="${aqui}"><input type="hidden" name="acao" value="confirmar"><button class="${cls}">${txt}</button></form>`;
  const fDesm = (txt, cls = '') => `<form method="post" action="${aqui}"><input type="hidden" name="acao" value="desmarcar"><label for="mo">Motivo (opcional)</label><input id="mo" name="motivo" maxlength="300" autocomplete="off"><button class="${cls}">${txt}</button></form>`;
  const ola = escHtml((m.paciente_nome || '').split(' ')[0]);
  let corpo;
  if (m.desmarcar_em) corpo = `<h1>Pedido registado</h1><p class="al">Ficámos a saber que não pode vir. A clínica vai contactá-lo para remarcar.</p>${quando}<div class="sep"></div><p>Afinal pode vir?</p>${fConf('Afinal posso ir: confirmo', '')}`;
  else if (m.confirmada_em) corpo = `<h1>Consulta confirmada</h1><p class="ok">Obrigado, ${ola}. Contamos consigo.</p>${quando}<div class="sep"></div><p>Surgiu um imprevisto?</p>${fDesm('Afinal não posso ir')}`;
  else if (url.searchParams.get('a') === 'd') corpo = `<h1>Não pode vir à consulta?</h1>${quando}<p>Diga-nos e a clínica liga-lhe para remarcar.</p>${fDesm('Não posso ir', 'p')}<div class="sep"></div>${fConf('Afinal posso ir: confirmo', '')}`;
  else corpo = `<h1>${ola}, confirma a sua consulta?</h1>${quando}${fConf('Confirmo')}<div class="sep"></div>${fDesm('Não posso ir')}`;
  return pagina(res, 200, cfg, corpo);
}

// o que as outras páginas públicas sem sessão (automacoes.js, /r/…) partilham com estas: o mesmo aspeto e o mesmo limite por endereço
const publico = { pagina, bloqueado, contar, corpoForm, escHtml };
module.exports = { publico, reenviarFila, reenviarManual, aproveitar, medirSms, contarSms, MAX_REENVIOS, ipInterno, enviarEmail, enviarSMS, renderModelo, emailDeTeste, enviarA, automaticos, lembreteAoMarcar, paginaPublica, baseUrl, token, emailConfigurado, smsConfigurado, AUTOMATISMOS, MARKETING, responder, portalLigado, portalBase, normalizarTelefone };

