'use strict';
// Segurança do acesso: rede da clínica ou VPN, verificação em dois passos, registo de quem abre cada ficha e o ecrã Configuração › Segurança.
// - Rede: com a restrição ligada, a API interna só responde a endereços da lista (IP ou rede CIDR). A Área do paciente, as ligações das mensagens
//   e as tarefas agendadas (que têm as suas próprias chaves) ficam de fora, senão os pacientes não entravam. Não se consegue gravar uma lista que
//   exclua quem a está a gravar. REDE_PERMITIDA fixa a lista pelo alojamento; REDE_LIVRE=1 é a saída de emergência: desliga a restrição.
// - Dois passos: códigos de 6 algarismos de uma aplicação de autenticação (TOTP, RFC 6238) mais 8 códigos de recuperação de uso único.
const crypto = require('node:crypto');
const net = require('node:net');
const D = require('./db');
const { qrSvg } = require('./qr');
const { all, get, run } = D;
const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status, ...(codigo && { codigo }) });

// ---------- rede ----------
const limpo = ip => { const s = String(ip || '').trim().replace(/%.*$/, ''); return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(s) ? s.slice(7) : s; };
// texto livre (um endereço por linha, ou separados por vírgulas; o que vier depois de # é nota) → [{ rede, bits, tipo, nota }]
function lerLista(t) {
  const l = [];
  for (const linha of String(t || '').split(/\n/)) {
    const [antes, ...nota] = linha.split('#');
    for (const x of antes.split(/[\s,;]+/).filter(Boolean)) {
      const [ip, b] = x.split('/'), v = net.isIP(ip), max = v === 4 ? 32 : 128, bits = b === undefined ? max : Number(b);
      if (!v || x.split('/').length > 2 || !(b === undefined || /^\d+$/.test(b)) || bits > max) throw erro(400, `"${x}" não é um endereço válido. Exemplos: 203.0.113.7 ou 10.8.0.0/24.`);
      if (bits < (v === 4 ? 8 : 16)) throw erro(400, `"${x}" abrange demasiados endereços: deixava entrar quase toda a gente.`);
      l.push({ rede: ip, bits, tipo: v === 4 ? 'ipv4' : 'ipv6', nota: nota.join('#').trim().slice(0, 60) });
    }
  }
  if (l.length > 100) throw erro(400, 'No máximo 100 endereços');
  return l;
}
function dentro(lista, ip) {
  ip = limpo(ip); const v = net.isIP(ip); if (!v) return false;
  const b = new net.BlockList(); for (const r of lista) b.addSubnet(r.rede, r.bits, r.tipo);
  return b.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}
let memo = null; // { t, ativa, lista, fixa }: relê-se de 10 em 10 segundos (cada leitura é uma ida à base de dados)
function regra() {
  if (memo && Date.now() - memo.t < 10e3) return memo;
  const env = process.env.REDE_PERMITIDA;
  let r;
  if (env) { let lista = []; try { lista = lerLista(env); } catch (e) { console.error('REDE_PERMITIDA:', e.message); } r = { ativa: true, lista, fixa: true }; } // com erro: lista vazia, ninguém entra
  else { const c = D.getConfig(); r = { ativa: c.rede_ativa === '1', lista: lerLista(c.rede_lista), fixa: false }; }
  return (memo = { ...r, t: Date.now() });
}
const local = ip => /^127\./.test(ip) || ip === '::1';
// → lança 403 se este endereço não pode usar a aplicação. semProxy: o endereço é o da ligação (o próprio servidor entra sempre)
function exigirRede(ip, semProxy) {
  if (process.env.REDE_LIVRE === '1') return;
  const r = regra(); ip = limpo(ip);
  if (!r.ativa || (semProxy && local(ip)) || dentro(r.lista, ip)) return;
  throw erro(403, `Só se entra na aplicação a partir da rede da clínica ou da VPN. O endereço deste aparelho (${ip || 'desconhecido'}) não está autorizado.`, 'rede');
}
function gravarRede(body, ip, semProxy, user) {
  if (process.env.REDE_PERMITIDA) throw erro(409, 'A lista está fixada pelo alojamento (REDE_PERMITIDA) e só se muda lá.');
  const lista = lerLista(body.lista), ativa = !!body.ativa;
  if (ativa && !lista.length) throw erro(400, 'Indique pelo menos um endereço antes de ligar a restrição.');
  if (ativa && !(semProxy && local(limpo(ip))) && !dentro(lista, ip)) throw erro(409, `O endereço que está a usar agora (${limpo(ip)}) não está na lista: ficava sem acesso. Acrescente-o primeiro.`);
  D.tx(() => { D.gravarConfig('rede_lista', String(body.lista || '').trim().slice(0, 8000)); D.gravarConfig('rede_ativa', ativa ? '1' : '0'); });
  memo = null;
  D.log(user.id, 'segurança: acesso por rede', `${ativa ? 'ligado' : 'desligado'}, ${lista.length} endereço(s)`);
}

// ---------- verificação em dois passos (TOTP) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const paraB32 = b => { let bits = '', s = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) s += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return s; };
const deB32 = s => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const b = []; for (let i = 0; i + 8 <= bits.length; i += 8) b.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(b); };
function codigoDe(chave, passo) {
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(passo));
  const h = crypto.createHmac('sha1', deB32(chave)).update(m).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const igual = (a, b) => { a = Buffer.from(a); b = Buffer.from(b); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const resumo = c => crypto.createHash('sha256').update(c).digest('hex');
// → o passo (30 s) a que o código corresponde, aceitando um para cada lado (relógios desacertados), e só depois do último já usado
function passoDe(t, codigo) {
  const agora = Math.floor(Date.now() / 30e3);
  for (const p of [agora, agora - 1, agora + 1]) if (p > (t.n || 0) && igual(codigoDe(t.s, p), codigo)) return p;
  return null;
}
// confere e gasta o código (cada um só serve uma vez), numa transação: dois pedidos com o mesmo código não passam os dois
function conferir(uid, codigo) {
  codigo = String(codigo || '').toUpperCase().replace(/[\s-]/g, '');
  return D.tx(() => {
    const t = JSON.parse(get('SELECT totp FROM users WHERE id=?', uid)?.totp || 'null'); if (!t) return false;
    if (/^\d{6}$/.test(codigo)) { const p = passoDe(t, codigo); if (p === null) return false; t.n = p; }
    else { const i = (t.r || []).indexOf(resumo(codigo)); if (i < 0) return false; t.r.splice(i, 1); D.log(uid, 'segurança: entrou com código de recuperação', `restam ${t.r.length}`); }
    run('UPDATE users SET totp=? WHERE id=?', JSON.stringify(t), uid);
    return true;
  });
}
function doisPassos(m, acao, body, user) {
  const u = get('SELECT login, pass_hash, totp, totp_ativo FROM users WHERE id=?', user.id), t = JSON.parse(u.totp || 'null');
  if (m === 'GET' && !acao) return { ativo: !!u.totp_ativo, codigos: u.totp_ativo ? (t?.r || []).length : 0 };
  if (m !== 'POST') throw erro(405, 'Método não suportado');
  if (['iniciar', 'desligar'].includes(acao) && !D.checkPassword(String(body.password || ''), u.pass_hash)) throw erro(400, 'Palavra-passe incorreta');
  if (acao === 'iniciar') {
    if (u.totp_ativo) throw erro(409, 'A verificação em dois passos já está ligada');
    const s = paraB32(crypto.randomBytes(20)), nome = D.getConfig().clinica_nome || 'Clínica';
    run('UPDATE users SET totp=? WHERE id=?', JSON.stringify({ s, n: 0, r: [] }), user.id);
    return { chave: s, qr: qrSvg(`otpauth://totp/${encodeURIComponent(nome.slice(0, 40))}:${encodeURIComponent(u.login)}?secret=${s}&issuer=${encodeURIComponent(nome.slice(0, 40))}`) };
  }
  if (acao === 'confirmar') {
    if (u.totp_ativo || !t) throw erro(409, 'Comece de novo a ligação da aplicação');
    if (!conferir(user.id, body.codigo)) throw erro(400, 'Código incorreto. Confirme a hora do telemóvel e escreva o código que está a aparecer agora.');
    const codigos = Array.from({ length: 8 }, () => paraB32(crypto.randomBytes(8)).slice(0, 10)), atual = JSON.parse(get('SELECT totp FROM users WHERE id=?', user.id).totp);
    atual.r = codigos.map(resumo);
    run('UPDATE users SET totp=?, totp_ativo=1 WHERE id=?', JSON.stringify(atual), user.id);
    D.log(user.id, 'segurança: dois passos ligados', '');
    return { codigos: codigos.map(c => c.slice(0, 5) + '-' + c.slice(5)) };
  }
  if (acao === 'desligar') { desligar(user.id, user); return { ok: true }; }
  throw erro(404, 'Rota não encontrada');
}
function desligar(uid, por) {
  run('UPDATE users SET totp=NULL, totp_ativo=0 WHERE id=?', uid);
  D.log(por.id, 'segurança: dois passos desligados', uid === por.id ? '' : `utilizador=${uid}`);
}

// ---------- quem abriu a ficha de quem ----------
function registarAcesso(user, pid) {
  try { run(`INSERT INTO acessos_fichas AS a (paciente_id, user_id, dia) VALUES (?,?,substr(agora(),1,10)) ON CONFLICT (paciente_id, user_id, dia) DO UPDATE SET vezes=a.vezes+1, ultima=agora()`, pid, user.id); }
  catch (e) { if (e.code !== '23503') throw e; /* a ficha não existe: a rota responde 404 */ }
}
function acessos(q) {
  const pid = Number(q.get('paciente')) || null;
  return all(`SELECT a.paciente_id, p.nome paciente_nome, p.numero paciente_numero, u.nome user_nome, a.vezes, a.primeira, a.ultima FROM acessos_fichas a
    JOIN pacientes p ON p.id=a.paciente_id LEFT JOIN users u ON u.id=a.user_id ${pid ? 'WHERE a.paciente_id=?' : ''} ORDER BY a.ultima DESC, a.paciente_id LIMIT 500`, ...(pid ? [pid] : []));
}

// ---------- /api/seguranca (só administradores) ----------
function rota(m, acao, q, body, user, { ip, semProxy, https }) {
  if (m === 'GET' && acao === 'acessos') return acessos(q);
  if (m === 'PUT' && acao === 'rede') gravarRede(body, ip, semProxy, user);
  else if (m === 'PUT' && acao === 'inatividade') {
    const n = Number(body.minutos);
    if (![0, 5, 10, 15, 30, 60].includes(n)) throw erro(400, 'Escolha um dos tempos da lista');
    D.gravarConfig('sessao_inativa_min', n); D.log(user.id, 'segurança: fecho por inatividade', n ? `${n} min` : 'desligado');
  } else if (m === 'POST' && acao === 'cifrar') D.cifrarPendentes({ ms: D.remoto ? 15e3 : Infinity });
  else if (m !== 'GET' || acao) throw erro(404, 'Rota não encontrada');
  memo = null;
  const r = regra(), c = D.getConfig(), us = get("SELECT COUNT(*) n, SUM(CASE WHEN totp_ativo=1 THEN 1 ELSE 0 END) com, SUM(CASE WHEN perfil='admin' AND COALESCE(totp_ativo,0)=0 THEN 1 ELSE 0 END) admins_sem FROM users WHERE ativo=1");
  return { rede: { ativa: r.ativa, lista: r.fixa ? process.env.REDE_PERMITIDA : c.rede_lista || '', fixa: r.fixa, livre: process.env.REDE_LIVRE === '1', meu_ip: limpo(ip), local: semProxy && local(limpo(ip)), alojado: D.remoto },
    cifra: D.estadoCifra(), rls: D.estadoRls(), https, inatividade: minutosInativo(c), utilizadores: { total: us.n, com: us.com || 0, admins_sem: us.admins_sem || 0 } };
}
const minutosInativo = c => (c.sessao_inativa_min === undefined || c.sessao_inativa_min === '' ? 30 : Number(c.sessao_inativa_min) || 0);

module.exports = { exigirRede, rota, doisPassos, conferir, desligar, registarAcesso, lerLista, dentro, codigoDe, minutosInativo };
