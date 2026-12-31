'use strict';
// Módulo Comercial (CRM): funil de contactos (quem ainda não é paciente), histórico de interações por pessoa, lista de seguimento
// diária ("Hoje"), campanhas por segmento e indicadores. Só administrador e receção: o perfil médico (e o assistente) recebem 403.
// O envio de mensagens a pacientes passa sempre pelo enviarMensagens do server.js (consentimento, histórico, fornecedores); aqui só se
// escolhe a quem. As mensagens de campanha a contactos do funil (que não têm ficha de paciente) usam as primitivas de comunicacao.js
// e ficam registadas em `interacoes`.
const D = require('./db');
const COM = require('./comunicacao');
const CHEQUE = require('./cheque');
const { all, get, run, tx } = D;

let S; // costuras do server.js: enviarMensagens
const erro = (status, msg, codigo, extra) => Object.assign(new Error(msg), { status }, codigo && { codigo }, extra && { extra });
const p2 = n => String(n).padStart(2, '0');
const hoje = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const agoraT = (d = new Date()) => `${hoje(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; // como marcacoes.inicio
const dataValida = s => /^\d{4}-\d\d-\d\d$/.test(String(s ?? '')) && !Number.isNaN(new Date(s + 'T12:00:00').getTime());
const txtv = (v, max = 500) => String(v ?? '').trim().slice(0, max) || null;
const digitos = t => String(t ?? '').replace(/\D/g, '').slice(-9);
const diasEntre = (de, ate) => Math.round((new Date(ate.slice(0, 10) + 'T12:00:00') - new Date(de.slice(0, 10) + 'T12:00:00')) / 864e5);
const meses = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setMonth(d.getMonth() + n); return hoje(d); };
const SQL_TEL = c => `right(regexp_replace(COALESCE(${c},''), '[^0-9]', '', 'g'), 9)`;

const PERFIS = ['admin', 'rececao'];
const ESTADOS = { novo: 'Novo', contactado: 'Contactado', agendado: 'Agendado', compareceu: 'Compareceu', perdido: 'Perdido' };
const ABERTOS = ['novo', 'contactado', 'agendado'];
const TIPOS = ['chamada', 'sms', 'email', 'presencial', 'nota'];
const ORIGENS = ['Telefone', 'Presencial', 'Site', 'Instagram', 'Facebook', 'Google', 'Recomendação de paciente', 'Outro'];
const CONSENTIMENTO = 'Autorizou ser contactado pela clínica por telefone, SMS e e-mail (marcações, lembretes e informações).';
const LIMITE_CAMPANHA = 500;
const NAO_ATENDEU = 'Não atendeu';

const origens = () => { const l = String(D.getConfig().comercial_origens || '').split(/[\n;]/).map(s => s.trim()).filter(Boolean); return l.length ? l : ORIGENS; };
const cfgNum = (k, def, min, max) => { const n = Math.trunc(Number(D.getConfig()[k])); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
const orcDias = () => cfgNum('comercial_orc_dias', 7, 1, 90); // orçamento em aberto sem seguimento há N dias
const revisoesDia = () => cfgNum('comercial_revisoes_dia', 5, 0, 50); // pacientes em revisão mostrados por dia

// ---------- contactos (funil) ----------
const CONTACTO_SQL = `SELECT c.*, u.nome responsavel_nome, p.nome paciente_nome, rp.nome recomendado_nome, m.inicio marcacao_inicio, e.nome marcacao_estado,
  e.categoria marcacao_categoria, (SELECT MAX(i.data) FROM interacoes i WHERE i.contacto_id=c.id) ultimo_contacto,
  (SELECT MAX(x.quando) FROM cancelamentos x WHERE x.contacto_id=c.id) cancelou_em
  FROM contactos c LEFT JOIN users u ON u.id=c.responsavel_id LEFT JOIN pacientes p ON p.id=c.paciente_id LEFT JOIN pacientes rp ON rp.id=c.recomendado_por
  LEFT JOIN marcacoes m ON m.id=c.marcacao_id LEFT JOIN estados e ON e.id=m.estado_id`;
function contacto(id) {
  const c = get(`${CONTACTO_SQL} WHERE c.id=?`, id);
  if (!c) throw erro(404, 'Contacto não encontrado');
  return c;
}

// Agendado → Compareceu sozinho: quando o paciente do contacto tem uma consulta realizada depois de o contacto ter sido criado.
// Corre no início das leituras do módulo (idempotente), para não mexer na gravação das marcações.
function sincronizar() {
  run(`UPDATE contactos SET estado='compareceu', proxima_data=NULL, proxima_acao=NULL, alterado_em=agora() WHERE estado='agendado' AND paciente_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=contactos.paciente_id AND e.categoria='REALIZADAS'
      AND m.inicio >= substr(contactos.criado_em, 1, 10))`);
}

// quem já existe com o mesmo telemóvel, e-mail ou nome: pacientes e contactos em aberto
function duplicados({ nome, telemovel, email }, excetoContacto = 0) {
  const tel = digitos(telemovel), mail = String(email ?? '').trim().toLowerCase(), nm = String(nome ?? '').trim();
  const cond = cols => {
    const w = [], p = [];
    if (tel.length === 9) for (const c of cols) { w.push(`${SQL_TEL(c)} = ?`); p.push(tel); }
    if (mail) { w.push('lower(email) = ?'); p.push(mail); }
    if (nm) { w.push('minusc(nome) = minusc(?)'); p.push(nm); }
    return [w.join(' OR '), p];
  };
  if (!tel && !mail && !nm) return [];
  const [wp, pp] = cond(['telemovel', 'telefone']), [wc, pc] = cond(['telemovel']);
  return [
    ...all(`SELECT 'paciente' tipo, id, nome, numero, telemovel, email FROM pacientes WHERE (${wp}) ORDER BY ativo DESC, id LIMIT 5`, ...pp),
    ...all(`SELECT 'contacto' tipo, id, nome, telemovel, email, estado FROM contactos WHERE (${wc}) AND id <> ? AND estado IN ('novo','contactado','agendado') ORDER BY id LIMIT 5`, ...pc, excetoContacto),
  ];
}

// campos editáveis de um contacto, validados; só os que vêm no pedido
function campos(body, atual = null) {
  const o = {};
  const tem = k => Object.hasOwn(body, k);
  if (tem('nome')) { o.nome = txtv(body.nome, 200); if (!o.nome) throw erro(400, 'O nome é obrigatório'); }
  if (tem('telemovel')) o.telemovel = txtv(body.telemovel, 30);
  if (tem('email')) { o.email = txtv(body.email, 200); if (o.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) throw erro(400, 'E-mail inválido'); }
  for (const [k, max] of [['origem', 80], ['interesse', 200], ['notas', 2000], ['proxima_acao', 200]]) if (tem(k)) o[k] = txtv(body[k], max);
  if (tem('proxima_data')) { o.proxima_data = body.proxima_data || null; if (o.proxima_data && !dataValida(o.proxima_data)) throw erro(400, 'Data da próxima ação inválida'); }
  for (const [k, t] of [['recomendado_por', 'pacientes'], ['responsavel_id', 'users']]) if (tem(k)) {
    o[k] = Number(body[k]) || null;
    if (o[k] && !get(`SELECT 1 FROM ${t} WHERE id=?`, o[k])) throw erro(400, k === 'responsavel_id' ? 'Responsável desconhecido' : 'Paciente que recomendou não encontrado');
  }
  if (tem('consentimento')) {
    if (body.consentimento) { o.consent_data = atual?.consent_data || hoje(); o.consent_texto = txtv(body.consent_texto, 500) || atual?.consent_texto || CONSENTIMENTO; }
    else { o.consent_data = null; o.consent_texto = null; }
  }
  return o;
}
const inserir = (t, o) => { const k = Object.keys(o); return Number(run(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map(c => o[c])).lastInsertRowid); };
const alterar = (t, id, o) => { const k = Object.keys(o); if (k.length) run(`UPDATE ${t} SET ${k.map(c => c + '=?').join(',')} WHERE id=?`, ...k.map(c => o[c]), id); };

function criarContacto(body, user) {
  const o = campos({ nome: '', ...body });
  if (!o.telemovel && !o.email) throw erro(400, 'Indique o telemóvel ou o e-mail: sem contacto não há como dar seguimento');
  if (!body.forcar) {
    const d = duplicados(o).filter(x => x.tipo === 'contacto' || digitos(x.telemovel) === digitos(o.telemovel) || (o.email && String(x.email || '').toLowerCase() === o.email.toLowerCase()));
    if (d.length) throw erro(409, `Já existe ${d[0].tipo === 'paciente' ? 'um paciente' : 'um contacto em aberto'} com estes dados: ${d[0].nome}`, 'duplicado', { duplicados: d });
  }
  if (!o.responsavel_id) o.responsavel_id = user.id;
  o.criado_por = user.id;
  const id = inserir('contactos', o);
  D.log(user.id, 'criar contacto', `id=${id}`);
  return contacto(id);
}

function alterarContacto(id, body, user) {
  const atual = contacto(id), o = campos(body, atual);
  if (Object.hasOwn(body, 'estado') && body.estado !== atual.estado) {
    if (!Object.hasOwn(ESTADOS, body.estado)) throw erro(400, 'Estado desconhecido');
    o.estado = body.estado;
    if (o.estado === 'perdido') {
      o.perdido_motivo = txtv(body.perdido_motivo, 200);
      if (!o.perdido_motivo) throw erro(400, 'Indique o motivo (ex.: preço, foi a outra clínica, não atende)');
      o.proxima_data = null; o.proxima_acao = null;
    } else o.perdido_motivo = null;
  }
  const fica = { ...atual, ...o };
  if (!fica.telemovel && !fica.email) throw erro(400, 'Indique o telemóvel ou o e-mail: sem contacto não há como dar seguimento');
  if (Object.keys(o).length) { o.alterado_em = agoraT().replace('T', ' '); alterar('contactos', id, o); D.log(user.id, 'editar contacto', `id=${id}${o.estado ? ' estado=' + o.estado : ''}`); }
  return contacto(id);
}

// "Marcar consulta" a partir do contacto: liga-o a um paciente que já exista (escolhido pela receção) ou cria a ficha.
// Sem escolha e com fichas parecidas não cria nada: devolve { duplicados } e quem decide é a pessoa que está a atender.
function contactoParaPaciente(id, body, user) {
  const c = contacto(id);
  if (c.paciente_id && get('SELECT 1 FROM pacientes WHERE id=?', c.paciente_id)) return { paciente: { id: c.paciente_id, nome: c.paciente_nome }, criado: false };
  if (Object.hasOwn(body, 'consentimento') && !!body.consentimento !== !!c.consent_data) alterar('contactos', id, campos({ consentimento: body.consentimento }, c));
  const consente = Object.hasOwn(body, 'consentimento') ? !!body.consentimento : !!c.consent_data;
  let pid = Number(body.paciente_id) || null;
  if (pid && !get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  if (!pid && !body.criar) {
    const d = duplicados(c, id).filter(x => x.tipo === 'paciente');
    if (d.length) return { duplicados: d };
  }
  // ficha nova: a data de nascimento é obrigatória (como em POST t/pacientes); sem ela, o cliente pergunta-a e repete o pedido
  if (!pid && !String(body.data_nasc ?? '').trim()) return { falta: 'data_nasc' };
  const criado = !pid, nasc = pid ? null : D.validarDataNasc(body.data_nasc, true);
  tx(() => {
    if (!pid) {
      pid = inserir('pacientes', { numero: (get('SELECT MAX(numero) m FROM pacientes').m || 0) + 1, nome: c.nome, data_nasc: nasc, telemovel: c.telemovel, email: c.email, origem: c.origem,
        notas: c.interesse ? `Interesse: ${c.interesse}` : null, sms_ok: consente ? 1 : 0, email_ok: consente ? 1 : 0, alterado_por: user.id, alterado_em: agoraT().replace('T', ' ') });
      D.log(user.id, 'criar pacientes', `id=${pid} (contacto ${id})`);
    } else if (c.origem) run('UPDATE pacientes SET origem=? WHERE id=? AND origem IS NULL', c.origem, pid);
    run('UPDATE contactos SET paciente_id=?, alterado_em=agora() WHERE id=?', pid, id);
    run('UPDATE interacoes SET paciente_id=? WHERE contacto_id=? AND paciente_id IS NULL', pid, id); // o histórico acompanha a pessoa para a ficha
  });
  return { paciente: get('SELECT id, nome FROM pacientes WHERE id=?', pid), criado };
}

function contactoAgendado(id, body, user) {
  const c = contacto(id), m = get('SELECT id, paciente_id FROM marcacoes WHERE id=?', Number(body.marcacao_id) || 0);
  if (!m || !c.paciente_id || m.paciente_id !== c.paciente_id) throw erro(400, 'A marcação não é deste contacto');
  run("UPDATE contactos SET estado='agendado', marcacao_id=?, perdido_motivo=NULL, proxima_data=NULL, proxima_acao=NULL, alterado_em=agora() WHERE id=?", m.id, id);
  D.log(user.id, 'editar contacto', `id=${id} estado=agendado marcacao=${m.id}`);
  return contacto(id);
}

function listarContactos(q) {
  const where = [], par = [], estado = q.get('estado') || 'abertos', s = (q.get('q') || '').trim().slice(0, 100);
  if (estado === 'abertos') where.push("c.estado IN ('novo','contactado','agendado')");
  else if (Object.hasOwn(ESTADOS, estado)) { where.push('c.estado=?'); par.push(estado); }
  if (s) { where.push('(minusc(c.nome) LIKE minusc(?) OR c.telemovel LIKE ? OR minusc(c.email) LIKE minusc(?) OR minusc(c.interesse) LIKE minusc(?))'); par.push(...Array(4).fill(`%${s}%`)); }
  const contagens = Object.fromEntries(Object.keys(ESTADOS).map(k => [k, 0]));
  for (const r of all('SELECT estado, COUNT(*) n FROM contactos GROUP BY estado')) contagens[r.estado] = Number(r.n);
  return { rows: all(`${CONTACTO_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE c.estado WHEN 'novo' THEN 0 WHEN 'contactado' THEN 1 WHEN 'agendado' THEN 2 WHEN 'compareceu' THEN 3 ELSE 4 END, COALESCE(c.proxima_data, '9999'), c.id DESC LIMIT 500`, ...par),
  contagens, origens: origens(), estados: ESTADOS };
}

// ---------- histórico de contactos por pessoa ----------
// interações registadas no Comercial + mensagens do histórico de mensagens (lidas de sms_historico, não duplicadas)
function historico({ contacto_id, paciente_id }) {
  const cid = Number(contacto_id) || 0;
  const pid = Number(paciente_id) || (cid && get('SELECT paciente_id FROM contactos WHERE id=?', cid)?.paciente_id) || 0;
  const out = all(`SELECT i.id, i.data, i.tipo, i.direcao, i.texto, i.resultado, u.nome user_nome, 'interacao' fonte FROM interacoes i LEFT JOIN users u ON u.id=i.user_id
    WHERE (i.contacto_id=? AND ? > 0) OR (i.paciente_id=? AND ? > 0) ORDER BY i.data DESC, i.id DESC LIMIT 300`, cid, cid, pid, pid);
  if (pid) out.push(...all(`SELECT h.id, h.data, COALESCE(h.canal, 'sms') tipo, 'saida' direcao, h.texto, h.estado resultado, COALESCE(u.nome, 'Automático') user_nome, 'mensagem' fonte, h.telefone destino
    FROM sms_historico h LEFT JOIN users u ON u.id=h.user_id WHERE h.paciente_id=? ORDER BY h.id DESC LIMIT 300`, pid));
  // contacto ainda sem ficha: as mensagens (campanhas) que lhe foram enviadas
  if (cid) out.push(...all(`SELECT h.id, h.data, COALESCE(h.canal, 'sms') tipo, 'saida' direcao, h.texto, h.estado resultado, COALESCE(u.nome, 'Automático') user_nome, 'mensagem' fonte, h.telefone destino
    FROM sms_historico h LEFT JOIN users u ON u.id=h.user_id WHERE h.contacto_id=? AND h.paciente_id IS NULL ORDER BY h.id DESC LIMIT 300`, cid));
  return out.sort((a, b) => String(b.data).localeCompare(String(a.data)));
}

// ---------- seguimentos: o que já foi tratado ou adiado na lista "Hoje" ----------
const CHAVE = /^[a-z]:\d+(:[\w-]{1,20}){0,2}$/;
// quando volta a aparecer uma linha dada como feita (se a situação se mantiver): orçamentos ao fim do prazo de seguimento, revisões daqui a 3 meses
function ateOmissao(chave) {
  const h = hoje();
  if (chave.startsWith('q:')) return D.addDays(h, 7); // cheque-dentista a caducar: volta a aparecer daqui a uma semana, se continuar sem consulta marcada
  return chave.startsWith('o:') ? D.addDays(h, orcDias()) : chave.startsWith('r:') ? D.addDays(h, 90) : chave.startsWith('e:') || chave.endsWith(':parado') ? D.addDays(h, 7) : null;
}
function gravarSeguimento(chave, estado, { ate = null, nota = null, titulo = null }, user) {
  if (!CHAVE.test(String(chave))) throw erro(400, 'Linha de seguimento inválida');
  run(`INSERT INTO seguimentos (chave, estado, ate, nota, titulo, user_id, data) VALUES (?,?,?,?,?,?,agora())
    ON CONFLICT (chave) DO UPDATE SET estado=excluded.estado, ate=excluded.ate, nota=excluded.nota, titulo=COALESCE(excluded.titulo, seguimentos.titulo), user_id=excluded.user_id, data=excluded.data`,
  chave, estado, ate, txtv(nota, 500), txtv(titulo, 200), user.id);
}
function seguimento(body, user) {
  const chave = String(body.chave || ''), estado = body.estado;
  if (!CHAVE.test(chave)) throw erro(400, 'Linha de seguimento inválida');
  if (!['feito', 'adiado', 'perdido'].includes(estado)) throw erro(400, 'Estado desconhecido');
  const cid = chave.startsWith('c:') ? Number(chave.split(':')[1]) : null;
  let ate = null;
  if (estado === 'adiado') {
    ate = body.ate;
    if (!dataValida(ate) || ate <= hoje()) throw erro(400, 'Escolha uma data futura para adiar');
    if (cid) alterarContacto(cid, { proxima_data: ate }, user); // nos contactos, adiar é mudar a data da próxima ação
  } else if (estado === 'perdido') {
    if (!txtv(body.nota)) throw erro(400, 'Indique o motivo');
    if (cid) alterarContacto(cid, { estado: 'perdido', perdido_motivo: body.nota }, user);
    else if (chave.startsWith('r:')) ate = D.addDays(hoje(), 365);
  } else ate = ateOmissao(chave);
  gravarSeguimento(chave, estado, { ate, nota: body.nota, titulo: body.titulo }, user);
  return { ok: true };
}

// ---------- interações ----------
function registarInteracao(body, user) {
  if (!TIPOS.includes(body.tipo)) throw erro(400, 'Tipo de contacto desconhecido');
  const cid = Number(body.contacto_id) || null;
  const c = cid ? contacto(cid) : null;
  const pid = Number(body.paciente_id) || c?.paciente_id || null;
  if (!cid && !pid) throw erro(400, 'Falta o contacto ou o paciente');
  if (pid && !get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  const texto = txtv(body.texto, 2000), resultado = txtv(body.resultado, 60);
  if (body.tipo === 'nota' && !texto) throw erro(400, 'Escreva a nota');
  let prox = body.proxima_data || null;
  if (prox && (!dataValida(prox) || prox < hoje())) throw erro(400, 'A data da próxima ação tem de ser hoje ou no futuro');
  // quem não atendeu não fica esquecido: volta à lista amanhã
  if (!prox && resultado === NAO_ATENDEU) prox = D.addDays(hoje(), 1);
  const proxAcao = txtv(body.proxima_acao, 200) || (prox && resultado === NAO_ATENDEU ? 'Voltar a ligar' : null);
  return tx(() => {
    const id = inserir('interacoes', { contacto_id: cid, paciente_id: pid, tipo: body.tipo, direcao: body.direcao === 'entrada' ? 'entrada' : 'saida', texto, resultado, user_id: user.id });
    if (c && body.tipo !== 'nota' && ABERTOS.includes(c.estado)) {
      run('UPDATE contactos SET estado=?, proxima_data=?, proxima_acao=?, alterado_em=agora() WHERE id=?',
        c.estado === 'novo' && resultado !== NAO_ATENDEU ? 'contactado' : c.estado, prox, proxAcao, cid);
    } else if (c && prox) run('UPDATE contactos SET proxima_data=?, proxima_acao=?, alterado_em=agora() WHERE id=?', prox, proxAcao, cid);
    if (body.chave) gravarSeguimento(body.chave, 'feito', { ate: prox || ateOmissao(String(body.chave)), nota: resultado, titulo: body.titulo }, user);
    return { id, proxima_data: prox };
  });
}

// ---------- "Hoje": a lista de trabalho da receção ----------
// pedidos de desmarcação: a coluna/estado é de outro módulo e pode ainda não existir — lê-se pelo catálogo, sem depender do nome exato
function pedidosDesmarcacao(agora) {
  const col = D.colunas('marcacoes').map(c => c.name).find(c => /^\w+$/.test(c) && /desmarc|cancel/.test(c));
  const cond = [col && `(m.${col} IS NOT NULL AND CAST(m.${col} AS TEXT) NOT IN ('', '0'))`, "minusc(e.nome) LIKE '%pedi%desmarc%'"].filter(Boolean).join(' OR ');
  return all(`SELECT m.id, m.inicio, m.paciente_id, p.nome, p.telemovel, p.email, md.nome medico_nome FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id
    LEFT JOIN estados e ON e.id=m.estado_id LEFT JOIN medicos md ON md.id=m.medico_id
    WHERE m.inicio > ? AND COALESCE(e.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS','REALIZADAS') AND (${cond}) ORDER BY m.inicio LIMIT 50`, agora);
}
const ATIVA = "COALESCE(fe.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS')";
const SEM_FUTURA = col => `NOT EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=${col} AND f.inicio > ? AND ${ATIVA})`;
const fmtD = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';
const haDias = n => n <= 0 ? 'hoje' : n === 1 ? 'ontem' : `há ${n} dias`;
const eur = n => (Number(n) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });

function listaHoje() {
  sincronizar();
  const h = hoje(), agora = agoraT(), itens = [];
  const ocultas = new Set(all('SELECT chave FROM seguimentos WHERE ate IS NULL OR ate > ?', h).map(r => r.chave));
  // ordem: por grupo (primeiro quem está à espera de resposta nossa) e, dentro dele, o mais antigo
  const por = (grupo, o) => { if (!ocultas.has(o.chave)) itens.push({ grupo, ...o }); };

  for (const m of pedidosDesmarcacao(agora)) por(0, { chave: `m:${m.id}:desm`, tipo: 'desmarcacao', filtro: 'agenda', motivo: 'Pediu para desmarcar', detalhe: `Consulta ${fmtD(m.inicio)} às ${m.inicio.slice(11, 16)} · ${m.medico_nome || ''}`,
    nome: m.nome, paciente_id: m.paciente_id, telemovel: m.telemovel, email: m.email, acao: 'abrir', marcacao_id: m.id, ordem: m.inicio });

  // marcações do próximo dia de trabalho por confirmar (ao sábado, as de segunda)
  let dia = D.addDays(h, 1); if (new Date(dia + 'T12:00:00').getDay() === 0) dia = D.addDays(dia, 1);
  for (const m of all(`SELECT m.id, m.inicio, m.paciente_id, m.lembrete_em, p.nome, p.telemovel, p.email, md.nome medico_nome FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id
    JOIN estados e ON e.id=m.estado_id LEFT JOIN medicos md ON md.id=m.medico_id WHERE m.inicio >= ? AND m.inicio < ? AND e.nome IN ('Marcada','A Confirmar') ORDER BY m.inicio`, dia, dia + 'U')) {
    por(4, { chave: `m:${m.id}:conf`, tipo: 'confirmar', filtro: 'agenda', motivo: `Por confirmar · ${dia === D.addDays(h, 1) ? 'amanhã' : fmtD(dia)} ${m.inicio.slice(11, 16)}`,
      detalhe: [m.medico_nome, m.lembrete_em && 'lembrete enviado'].filter(Boolean).join(' · '), nome: m.nome, paciente_id: m.paciente_id, telemovel: m.telemovel, email: m.email,
      acao: 'confirmar', marcacao_id: m.id, ordem: m.inicio });
  }

  // contactos do funil: novos sem resposta, próxima ação vencida ou para hoje, parados, e agendados que faltaram
  const cs = all(`SELECT c.*, m.inicio marcacao_inicio, e.categoria marcacao_categoria,
      (SELECT MAX(i.data) FROM interacoes i WHERE i.contacto_id=c.id) ultimo_contacto,
      (SELECT COUNT(*) FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=c.paciente_id AND f.inicio > ? AND ${ATIVA}) futuras
    FROM contactos c LEFT JOIN marcacoes m ON m.id=c.marcacao_id LEFT JOIN estados e ON e.id=m.estado_id WHERE c.estado IN ('novo','contactado','agendado') ORDER BY c.id`, agora);
  const faltasDeContactos = new Set();
  for (const c of cs) {
    const base = { nome: c.nome, contacto_id: c.id, paciente_id: c.paciente_id, telemovel: c.telemovel, email: c.email, filtro: 'contactos' };
    const sobre = [c.interesse, c.origem].filter(Boolean).join(' · ');
    if (c.estado === 'agendado') {
      if (c.marcacao_id && ['FALTAS', 'INATIVAS'].includes(c.marcacao_categoria) && !Number(c.futuras)) {
        faltasDeContactos.add(c.marcacao_id);
        por(3, { ...base, chave: `c:${c.id}:falta:${c.marcacao_id}`, tipo: 'contacto_faltou', motivo: c.marcacao_categoria === 'FALTAS' ? 'Faltou à 1.ª consulta' : '1.ª consulta desmarcada',
          detalhe: [`Era ${fmtD(c.marcacao_inicio)}`, sobre].filter(Boolean).join(' · '), acao: 'marcar', ordem: c.marcacao_inicio });
      }
    } else if (c.proxima_data && c.proxima_data <= h) {
      const n = diasEntre(c.proxima_data, h);
      por(2, { ...base, chave: `c:${c.id}:acao:${c.proxima_data}`, tipo: 'contacto_acao', motivo: n ? `Atrasado ${n} dia${n > 1 ? 's' : ''}` : 'Para hoje',
        detalhe: [c.proxima_acao || 'Dar seguimento', sobre].filter(Boolean).join(' · '), acao: 'ligar', ordem: c.proxima_data });
    } else if (c.estado === 'novo' && !c.proxima_data) {
      por(1, { ...base, chave: `c:${c.id}:novo`, tipo: 'contacto_novo', motivo: `Novo contacto · ${haDias(diasEntre(c.criado_em, h))}`, detalhe: sobre || 'Ainda ninguém respondeu', acao: 'ligar', ordem: c.criado_em });
    } else if (c.estado === 'contactado' && !c.proxima_data && diasEntre(c.ultimo_contacto || c.criado_em, h) >= 7) {
      por(7, { ...base, chave: `c:${c.id}:parado`, tipo: 'contacto_parado', motivo: `Sem seguimento ${haDias(diasEntre(c.ultimo_contacto || c.criado_em, h))}`, detalhe: sobre, acao: 'ligar', ordem: c.ultimo_contacto || c.criado_em });
    }
  }

  // faltas dos últimos 30 dias sem nova marcação (a mais recente de cada paciente)
  const vistos = new Set();
  for (const m of all(`SELECT m.id, m.inicio, m.paciente_id, m.servico_id, m.medico_id, p.nome, p.telemovel, p.email, md.nome medico_nome, s.nome servico_nome FROM marcacoes m
    JOIN estados e ON e.id=m.estado_id JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id
    WHERE e.categoria='FALTAS' AND m.inicio >= ? AND m.inicio < ? AND p.ativo=1
      AND NOT EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=m.paciente_id AND f.inicio > m.inicio AND ${ATIVA})
    ORDER BY m.inicio DESC`, D.addDays(h, -30), agora)) {
    if (vistos.has(m.paciente_id) || faltasDeContactos.has(m.id)) continue;
    vistos.add(m.paciente_id);
    por(5, { chave: `f:${m.id}`, tipo: 'falta', filtro: 'faltas', motivo: `Faltou ${haDias(diasEntre(m.inicio, h))}`, detalhe: [m.servico_nome, m.medico_nome].filter(Boolean).join(' · '), nome: m.nome,
      paciente_id: m.paciente_id, telemovel: m.telemovel, email: m.email, acao: 'marcar', medico_id: m.medico_id, servico_id: m.servico_id, modelo: 'Falta à consulta', ordem: m.inicio });
  }

  // lista de espera com vaga: uma desmarcação nos próximos 7 dias, do médico pedido (ou de qualquer um), cujo horário ninguém ocupou
  for (const r of all(`SELECT le.id, le.paciente_id, le.servico_id, le.preferencia, p.nome, p.telemovel, p.email, v.id vaga_id, v.inicio, v.fim, v.medico_id, md.nome medico_nome
    FROM lista_espera le JOIN pacientes p ON p.id=le.paciente_id JOIN LATERAL (
      SELECT m.id, m.inicio, m.fim, m.medico_id FROM marcacoes m JOIN estados e ON e.id=m.estado_id
      WHERE e.categoria='INATIVAS' AND m.inicio > ? AND m.inicio < ? AND (le.medico_id IS NULL OR m.medico_id=le.medico_id) AND m.paciente_id <> le.paciente_id
        AND NOT EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.medico_id=m.medico_id AND f.id <> m.id AND f.inicio < m.fim AND f.fim > m.inicio AND ${ATIVA})
      ORDER BY m.inicio LIMIT 1) v ON true
    LEFT JOIN medicos md ON md.id=v.medico_id WHERE le.estado='aguarda' ORDER BY le.criado_em, le.id LIMIT 20`, agora, D.addDays(h, 8))) {
    por(6, { chave: `e:${r.id}:${r.vaga_id}`, tipo: 'espera', filtro: 'agenda', motivo: 'Lista de espera · há vaga', detalhe: [`${fmtD(r.inicio)} às ${r.inicio.slice(11, 16)}`, r.medico_nome, r.preferencia && `prefere ${r.preferencia}`].filter(Boolean).join(' · '),
      nome: r.nome, paciente_id: r.paciente_id, telemovel: r.telemovel, email: r.email, acao: 'marcar', espera_id: r.id, medico_id: r.medico_id, servico_id: r.servico_id,
      data: r.inicio.slice(0, 10), hora: r.inicio.slice(11, 16), ordem: r.inicio });
  }

  // cheques-dentista por utilizar (ou com o tratamento a meio) a caducar, de pacientes sem consulta marcada: se caducar, o SNS já não o paga
  for (const c of CHEQUE.aCaducar()) {
    if (get(`SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=? AND f.inicio > ? AND f.inicio <= ? AND ${ATIVA} LIMIT 1`, c.paciente_id, agora, c.validade + 'U')) continue;
    const p = get('SELECT email FROM pacientes WHERE id=?', c.paciente_id);
    por(3, { chave: `q:${c.id}`, tipo: 'cheque', filtro: 'agenda', motivo: c.dias < 0 ? 'Cheque-dentista fora de prazo' : c.dias === 0 ? 'Cheque-dentista caduca hoje' : `Cheque-dentista caduca em ${c.dias} dia${c.dias > 1 ? 's' : ''}`,
      detalhe: [`N.º ${c.numero}`, `válido até ${fmtD(c.validade)}`, c.estado === 'em_tratamento' ? 'tratamento a meio' : 'por utilizar', c.medico_nome].filter(Boolean).join(' · '),
      nome: c.paciente_nome, paciente_id: c.paciente_id, telemovel: c.telemovel, email: p?.email, acao: 'marcar', medico_id: c.medico_id, ordem: c.validade });
  }

  // orçamentos em aberto há N dias em que ninguém falou com o paciente entretanto
  const n = orcDias();
  for (const o of all(`SELECT o.id, o.numero, o.data, o.total, o.paciente_id, p.nome, p.telemovel, p.email FROM orcamentos o JOIN pacientes p ON p.id=o.paciente_id
    WHERE o.estado='aberto' AND o.data <= ? AND o.data >= ? AND p.ativo=1 AND NOT EXISTS (SELECT 1 FROM interacoes i WHERE i.paciente_id=o.paciente_id AND i.data >= ?)
    ORDER BY o.data LIMIT 100`, D.addDays(h, -n), D.addDays(h, -365), D.addDays(h, -n))) {
    por(8, { chave: `o:${o.id}`, tipo: 'orcamento', filtro: 'orcamentos', motivo: `Orçamento sem resposta · ${haDias(diasEntre(o.data, h))}`, detalhe: `${o.numero || 'Orçamento'} · ${eur(o.total)}`, nome: o.nome,
      paciente_id: o.paciente_id, telemovel: o.telemovel, email: o.email, acao: 'ligar', orcamento_id: o.id, ordem: o.data });
  }

  // revisão: última consulta há 12 meses ou mais, sem marcação futura e sem contacto nos últimos 60 dias — poucos por dia, os mais recentes primeiro
  const lim = revisoesDia();
  if (lim) {
    const rev = all(`SELECT p.id, p.nome, p.telemovel, p.email, u.ultima FROM pacientes p
      JOIN (SELECT m.paciente_id, MAX(m.inicio) ultima FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE e.categoria='REALIZADAS' GROUP BY m.paciente_id) u ON u.paciente_id=p.id
      WHERE p.ativo=1 AND u.ultima < ? AND ${SEM_FUTURA('p.id')}
        AND NOT EXISTS (SELECT 1 FROM sms_historico h WHERE h.paciente_id=p.id AND h.data >= ?) AND NOT EXISTS (SELECT 1 FROM interacoes i WHERE i.paciente_id=p.id AND i.data >= ?)
      ORDER BY u.ultima DESC LIMIT 200`, meses(h, -12), agora, D.addDays(h, -60), D.addDays(h, -60)).filter(p => !ocultas.has(`r:${p.id}`));
    for (const p of rev.slice(0, lim)) por(9, { chave: `r:${p.id}`, tipo: 'revisao', filtro: 'revisao', motivo: 'Revisão em atraso', detalhe: `Última consulta ${p.ultima.slice(8, 10)}/${p.ultima.slice(5, 7)}/${p.ultima.slice(0, 4)}`,
      nome: p.nome, paciente_id: p.id, telemovel: p.telemovel, email: p.email, acao: 'mensagem', modelo: 'Revisão anual', ordem: p.ultima });
    if (rev.length > lim) itens.revisoesEmEspera = rev.length - lim;
  }
  // chamadas de retorno (automacoes.js): quem recebeu o e-mail e o SMS e continua sem consulta marcada
  for (const t of require('./automacoes').paraTelefonar(agora)) if (!itens.some(i => i.tipo === 'revisao' && i.paciente_id === t.paciente_id)) por(9, t);
  itens.sort((a, b) => a.grupo - b.grupo || String(a.ordem).localeCompare(String(b.ordem)));
  return itens;
}
function hojeApi() {
  const itens = listaHoje();
  return { itens, n: itens.length, revisoes_em_espera: itens.revisoesEmEspera || 0,
    feitos: all(`SELECT s.chave, s.estado, s.ate, s.nota, s.titulo, s.data, u.nome user_nome FROM seguimentos s LEFT JOIN users u ON u.id=s.user_id
      WHERE s.data >= ? AND s.titulo IS NOT NULL ORDER BY s.data DESC LIMIT 50`, hoje()) };
}

// ---------- campanhas ----------
// segmento → pessoas. Filtros combináveis (E): cada um só conta se vier preenchido.
function segmento(f = {}) {
  const h = hoje(), agora = agoraT();
  if (f.publico === 'contactos') {
    const where = [], par = [];
    if (Object.hasOwn(ESTADOS, f.estado)) { where.push('estado=?'); par.push(f.estado); } else where.push("estado IN ('novo','contactado','agendado')");
    if (txtv(f.origem)) { where.push('origem=?'); par.push(txtv(f.origem)); }
    return all(`SELECT id, nome, telemovel, email, consent_data, estado, origem FROM contactos WHERE ${where.join(' AND ')} ORDER BY nome LIMIT 5000`, ...par)
      .map(c => ({ tipo: 'c', id: c.id, nome: c.nome, telemovel: c.telemovel, email: c.email, sms_ok: c.consent_data ? 1 : 0, email_ok: c.consent_data ? 1 : 0, info: [ESTADOS[c.estado], c.origem].filter(Boolean).join(' · ') }));
  }
  const where = ['p.ativo=1'], par = [];
  const int = (v, min, max) => { const n = Math.trunc(Number(v)); return v !== '' && v != null && Number.isFinite(n) && n >= min && n <= max ? n : null; };
  const sem = int(f.sem_consulta_meses, 1, 120), mes = int(f.aniversario_mes, 1, 12), imin = int(f.idade_min, 0, 120), imax = int(f.idade_max, 0, 120);
  let info = "''";
  if (sem) {
    where.push(`(SELECT MAX(m.inicio) FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=p.id AND e.categoria='REALIZADAS') < ?`, SEM_FUTURA('p.id'));
    par.push(meses(h, -sem), agora);
    info = "(SELECT 'Última consulta ' || to_char(MAX(m.inicio)::timestamp, 'DD/MM/YYYY') FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=p.id AND e.categoria='REALIZADAS')";
  }
  if (mes) { where.push('substr(p.data_nasc, 6, 2) = ?'); par.push(p2(mes)); if (!sem) info = "'Aniversário ' || substr(p.data_nasc, 9, 2) || '/' || substr(p.data_nasc, 6, 2)"; }
  // aniversário entre duas datas (só conta o dia e o mês; um intervalo que passa o fim do ano dá a volta)
  const dm = v => /^(\d{4}-)?\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v).slice(-5) : null, ade = dm(f.aniversario_de), aate = dm(f.aniversario_ate) || ade;
  if (ade) {
    where.push(ade <= aate ? 'substr(p.data_nasc, 6, 5) BETWEEN ? AND ?' : '(substr(p.data_nasc, 6, 5) >= ? OR substr(p.data_nasc, 6, 5) <= ?)'); par.push(ade, aate);
    if (!sem) info = "'Aniversário ' || substr(p.data_nasc, 9, 2) || '/' || substr(p.data_nasc, 6, 2)";
  }
  if (f.orcamento_aberto) where.push("EXISTS (SELECT 1 FROM orcamentos o WHERE o.paciente_id=p.id AND o.estado='aberto')");
  if (f.faltou) {
    where.push(`EXISTS (SELECT 1 FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=p.id AND e.categoria='FALTAS' AND m.inicio >= ?
      AND NOT EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=p.id AND f.inicio > m.inicio AND ${ATIVA}))`);
    par.push(D.addDays(h, -90));
  }
  if (Number(f.servico_id)) { where.push("EXISTS (SELECT 1 FROM tratamentos t WHERE t.paciente_id=p.id AND t.estado='realizado' AND t.servico_id=?)"); par.push(Number(f.servico_id)); }
  if (Number(f.medico_id)) { where.push('EXISTS (SELECT 1 FROM pacientes_medicos pm WHERE pm.paciente_id=p.id AND pm.medico_id=?)'); par.push(Number(f.medico_id)); }
  if (imin != null) { where.push('p.data_nasc <= ?'); par.push(meses(h, -12 * imin)); }
  if (imax != null) { where.push('p.data_nasc > ?'); par.push(meses(h, -12 * (imax + 1))); }
  return all(`SELECT p.id, p.nome, COALESCE(p.telemovel, p.telefone) telemovel, p.email, p.sms_ok, p.email_ok, ${info} info FROM pacientes p WHERE ${where.join(' AND ')} ORDER BY p.nome LIMIT 5000`, ...par)
    .map(p => ({ tipo: 'p', ...p }));
}
// para cada pessoa: por que canais pode receber, ou por que fica de fora (sem contacto / sem consentimento)
function elegibilidade(alvos, canais) {
  return alvos.map(a => {
    const por = canais.map(c => { const destino = c === 'sms' ? a.telemovel : a.email, ok = c === 'sms' ? a.sms_ok : a.email_ok; return { canal: c, destino: destino || '', estado: !destino ? 'sem contacto' : !ok ? 'sem consentimento' : 'ok' }; });
    const envia = por.filter(x => x.estado === 'ok');
    return { tipo: a.tipo, id: a.id, nome: a.nome, info: a.info || '', canais: envia.map(x => x.canal), destino: envia.map(x => x.destino).join(' · '),
      fora: envia.length ? null : por.some(x => x.estado === 'sem consentimento') ? 'sem consentimento' : 'sem contacto' };
  });
}
const lerCanais = body => { const c = (Array.isArray(body.canais) ? body.canais : []).filter(x => x === 'sms' || x === 'email'); if (!c.length) throw erro(400, 'Escolha SMS e/ou e-mail'); return [...new Set(c)]; };
function previsao(body) {
  const canais = lerCanais(body), lista = elegibilidade(segmento(body.segmento || {}), canais);
  // quanto ocupa o SMS (com o fim «Sair: …» das campanhas), no pior caso entre quem recebe
  const sms = canais.includes('sms') ? COM.medirSms({ modelo_id: body.modelo_id, alvos: lista.filter(x => x.canais.includes('sms')).slice(0, LIMITE_CAMPANHA) }) : null;
  if (sms) sms.envia = COM.smsConfigurado(D.getConfig());
  return { sms, total: lista.length, enviaveis: lista.filter(x => !x.fora).length, sem_consentimento: lista.filter(x => x.fora === 'sem consentimento').length,
    sem_contacto: lista.filter(x => x.fora === 'sem contacto').length, limite: LIMITE_CAMPANHA, lista: lista.slice(0, 500) };
}

async function enviarCampanha(body, user) {
  const canais = lerCanais(body), nome = txtv(body.nome, 120);
  if (!nome) throw erro(400, 'Dê um nome à campanha (ex.: Revisões de outono)');
  const modelo = get('SELECT * FROM sms_modelos WHERE id=?', Number(body.modelo_id) || 0);
  if (!modelo) throw erro(400, 'Escolha um modelo de mensagem');
  // excluir: pessoas desmarcadas à mão na pré-visualização ("p12" = paciente 12, "c3" = contacto 3)
  const tirar = new Set((Array.isArray(body.excluir) ? body.excluir : []).slice(0, 5000).map(String));
  const lista = elegibilidade(segmento(body.segmento || {}), canais).filter(x => !tirar.has(x.tipo + x.id)), alvos = lista.filter(x => !x.fora);
  if (!alvos.length) throw erro(400, 'Ninguém neste segmento pode receber a mensagem (falta consentimento ou contacto)');
  if (alvos.length > LIMITE_CAMPANHA) throw erro(400, `Este segmento tem ${alvos.length} destinatários; o máximo por envio é ${LIMITE_CAMPANHA}. Aperte os filtros e envie por partes.`);
  // confirmação explícita: quem envia escreveu o número de destinatários que viu na pré-visualização
  // SMS de campanha sem endereço público não tinha como levar a ligação para deixar de receber: recusa-se antes de gravar a campanha
  if (canais.includes('sms') && COM.smsConfigurado(D.getConfig()) && !COM.baseUrl()) throw erro(400, 'Para enviar SMS de campanha falta o Endereço público (Configuração › E-mail e SMS): sem ele a mensagem não levava a ligação para deixar de receber.');
  if (Number(body.confirmar) !== alvos.length) throw erro(409, `Confirme o envio a ${alvos.length} destinatário(s)`, 'confirmar', { enviaveis: alvos.length });
  // a campanha fica gravada antes de enviar: um pedido repetido não a duplica em silêncio e os resultados ficam sempre ligados a ela
  const id = inserir('campanhas', { nome, segmento: JSON.stringify(body.segmento || {}).slice(0, 2000), modelo_id: modelo.id, canais: canais.join(','), excluidos: lista.length - alvos.length, user_id: user.id });
  const res = [];
  // cada pessoa recebe só pelos canais em que tem contacto e consentimento
  const grupos = new Map();
  for (const a of alvos.filter(x => x.tipo === 'p')) { const k = a.canais.join(','); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(a.id); }
  for (const [k, ids] of grupos) for (const r of await S.enviarMensagens({ modelo_id: modelo.id, canais: k.split(','), paciente_ids: ids, enviar: true, origem: 'campanha' }, user)) res.push({ paciente_id: r.paciente_id, canal: r.canal, destino: r.destino, estado: r.estado });
  // contactos do funil (sem ficha): o mesmo envio, com ligação de cancelamento própria; fica no histórico de mensagens com o contacto
  for (const a of alvos.filter(x => x.tipo === 'c')) {
    const c = get('SELECT id, nome, telemovel, email, consent_data FROM contactos WHERE id=?', a.id), ok = c.consent_data ? 1 : 0;
    for (const r of await S.enviarMensagens({ modelo_id: modelo.id, canais: a.canais, contactos: [{ contacto_id: c.id, nome: c.nome, telemovel: c.telemovel, email: c.email, sms_ok: ok, email_ok: ok }], enviar: true, origem: 'campanha' }, user))
      res.push({ contacto_id: c.id, canal: r.canal, destino: r.destino, estado: r.estado });
  }
  tx(() => { for (const r of res) inserir('campanha_destinatarios', { campanha_id: id, paciente_id: r.paciente_id || null, contacto_id: r.contacto_id || null, canal: r.canal, destino: r.destino, estado: r.estado }); });
  D.log(user.id, 'campanha', `id=${id} "${nome}" destinatários=${alvos.length}`);
  return campanha(id);
}

// atribuição simples por data: quem recebeu a campanha e teve uma marcação criada nos 30 dias seguintes
const MARCOU = `EXISTS (SELECT 1 FROM marcacoes m WHERE m.paciente_id=COALESCE(d.paciente_id, c.paciente_id) AND m.criado_em >= k.criado_em
  AND m.criado_em < to_char(k.criado_em::timestamp + interval '30 days', 'YYYY-MM-DD HH24:MI:SS'))`;
const CAMPANHAS_SQL = `SELECT k.*, u.nome user_nome, sm.nome modelo_nome,
  (SELECT COUNT(DISTINCT COALESCE(d.paciente_id, -d.contacto_id)) FROM campanha_destinatarios d WHERE d.campanha_id=k.id) destinatarios,
  (SELECT COUNT(*) FROM campanha_destinatarios d WHERE d.campanha_id=k.id AND d.estado='enviado') enviados,
  (SELECT COUNT(*) FROM campanha_destinatarios d WHERE d.campanha_id=k.id AND d.estado='preparado') preparados,
  (SELECT COUNT(*) FROM campanha_destinatarios d WHERE d.campanha_id=k.id AND d.estado NOT IN ('enviado','preparado')) falhados,
  (SELECT COUNT(DISTINCT COALESCE(d.paciente_id, c.paciente_id)) FROM campanha_destinatarios d LEFT JOIN contactos c ON c.id=d.contacto_id
    WHERE d.campanha_id=k.id AND d.estado IN ('enviado','preparado') AND ${MARCOU}) marcaram
  FROM campanhas k LEFT JOIN users u ON u.id=k.user_id LEFT JOIN sms_modelos sm ON sm.id=k.modelo_id`;
const numeros = k => { for (const c of ['destinatarios', 'enviados', 'preparados', 'falhados', 'marcaram']) k[c] = Number(k[c]); return k; };
function campanha(id) {
  const k = get(`${CAMPANHAS_SQL} WHERE k.id=?`, id);
  if (!k) throw erro(404, 'Campanha não encontrada');
  k.lista = all(`SELECT d.canal, d.destino, d.estado, d.paciente_id, d.contacto_id, COALESCE(p.nome, c.nome) nome, (${MARCOU})::int marcou
    FROM campanha_destinatarios d JOIN campanhas k ON k.id=d.campanha_id LEFT JOIN pacientes p ON p.id=d.paciente_id LEFT JOIN contactos c ON c.id=d.contacto_id
    WHERE d.campanha_id=? ORDER BY 6, d.id`, id);
  return numeros(k);
}

// ---------- indicadores ----------
function indicadores(q) {
  sincronizar();
  const h = hoje(), de = dataValida(q.get('de')) ? q.get('de') : h.slice(0, 8) + '01', ate = dataValida(q.get('ate')) ? q.get('ate') : h;
  if (de > ate || diasEntre(de, ate) > 800) throw erro(400, 'Período inválido (no máximo dois anos)');
  const fim = ate + 'U'; // datas em texto: tudo o que começa por `ate` fica abaixo de `ate` + 'U'
  const pct = (a, b) => b ? Math.round((a / b) * 1000) / 10 : null;
  const f = get(`SELECT COUNT(*) total,
      COUNT(*) FILTER (WHERE c.estado IN ('contactado','agendado','compareceu') OR EXISTS (SELECT 1 FROM interacoes i WHERE i.contacto_id=c.id AND i.tipo <> 'nota' AND COALESCE(i.resultado,'') <> '${NAO_ATENDEU}')) contactados,
      COUNT(*) FILTER (WHERE c.estado IN ('agendado','compareceu') OR c.marcacao_id IS NOT NULL) agendados,
      COUNT(*) FILTER (WHERE c.estado='compareceu') compareceram, COUNT(*) FILTER (WHERE c.estado='perdido') perdidos
    FROM contactos c WHERE c.criado_em >= ? AND c.criado_em < ?`, de, fim);
  for (const k of Object.keys(f)) f[k] = Number(f[k]);
  const resp = get(`SELECT AVG(horas) media, COUNT(*) n FROM (SELECT EXTRACT(EPOCH FROM (MIN(i.data)::timestamp - c.criado_em::timestamp)) / 3600 horas
    FROM contactos c JOIN interacoes i ON i.contacto_id=c.id AND i.tipo <> 'nota' WHERE c.criado_em >= ? AND c.criado_em < ? GROUP BY c.id, c.criado_em) t`, de, fim);
  const marc = get(`SELECT COUNT(*) FILTER (WHERE COALESCE(e.categoria,'OUTRAS') <> 'INATIVAS') total, COUNT(*) FILTER (WHERE e.categoria='FALTAS') faltas
    FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id WHERE m.inicio >= ? AND m.inicio < ? AND m.inicio < ?`, de, fim, agoraT());
  const orc = get(`SELECT COUNT(*) total, COUNT(*) FILTER (WHERE estado='aceite') aceites, COUNT(*) FILTER (WHERE estado='recusado') recusados FROM orcamentos WHERE data >= ? AND data <= ?`, de, ate);
  const aberto = get("SELECT COUNT(*) n, COALESCE(SUM(total), 0) valor FROM orcamentos WHERE estado='aberto'");
  const camp = all(`${CAMPANHAS_SQL} WHERE k.criado_em >= ? AND k.criado_em < ? ORDER BY k.id DESC`, de, fim).map(numeros);
  return {
    de, ate,
    por_origem: all(`SELECT COALESCE(origem, 'Sem origem') nome, COUNT(*) n FROM contactos WHERE criado_em >= ? AND criado_em < ? GROUP BY 1 ORDER BY 2 DESC, 1`, de, fim).map(r => ({ nome: r.nome, n: Number(r.n) })),
    funil: [['Contactos novos', f.total, null], ['Contactados', f.contactados, f.total], ['Agendados', f.agendados, f.contactados], ['Compareceram', f.compareceram, f.agendados]]
      .map(([nome, n, ant]) => ({ nome, n, taxa: ant == null ? null : pct(n, ant) })),
    perdidos: f.perdidos, conversao: pct(f.compareceram, f.total),
    resposta_horas: resp.media == null ? null : Math.round(Number(resp.media) * 10) / 10, sem_resposta: f.total - Number(resp.n),
    faltas: { total: Number(marc.total), faltas: Number(marc.faltas), taxa: pct(Number(marc.faltas), Number(marc.total)) },
    orcamentos: { total: Number(orc.total), aceites: Number(orc.aceites), recusados: Number(orc.recusados), taxa: pct(Number(orc.aceites), Number(orc.total)), em_aberto: Number(aberto.n), valor_aberto: Number(aberto.valor) },
    novos_pacientes: all('SELECT substr(criado_em, 1, 7) mes, COUNT(*) n FROM pacientes WHERE criado_em >= ? AND criado_em < ? GROUP BY 1 ORDER BY 1', de, fim).map(r => ({ mes: r.mes, n: Number(r.n) })),
    campanhas: camp.length, recuperados: camp.reduce((s, k) => s + k.marcaram, 0),
  };
}

// ---------- router: /api/comercial/... ----------
async function api(m, [, r1, r2_, r3], body, user, q) {
  if (!PERFIS.includes(user.perfil)) throw erro(403, 'O módulo Comercial é só para a receção e o administrador');
  const id = /^\d+$/.test(r2_ || '') ? Number(r2_) : null;
  switch (r1) {
    case 'hoje': if (m === 'GET') return hojeApi(); break;
    case 'contagem': if (m === 'GET') return { n: listaHoje().length }; break;
    case 'seguimento': if (m === 'POST') return seguimento(body, user); break;
    case 'contactos':
      if (m === 'GET' && !r2_) { sincronizar(); return listarContactos(q); }
      if (m === 'POST' && !r2_) return criarContacto(body, user);
      if (!id) break;
      if (m === 'GET' && !r3) { sincronizar(); return { ...contacto(id), historico: historico({ contacto_id: id }), estados: ESTADOS, origens: origens() }; }
      if (m === 'PUT' && !r3) return alterarContacto(id, body, user);
      if (m === 'POST' && r3 === 'paciente') return contactoParaPaciente(id, body, user);
      if (m === 'POST' && r3 === 'agendar') return contactoAgendado(id, body, user);
      if (m === 'DELETE' && !r3) { // apagar de vez (pedido de eliminação de dados): só o administrador; no dia a dia usa-se "Perdido"
        if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores podem eliminar contactos');
        contacto(id); run('DELETE FROM contactos WHERE id=?', id); D.log(user.id, 'eliminar contacto', `id=${id}`); return { ok: true };
      }
      break;
    case 'interacoes': if (m === 'POST') return registarInteracao(body, user); break;
    case 'historico': if (m === 'GET') return historico({ contacto_id: q.get('contacto_id'), paciente_id: q.get('paciente_id') }); break;
    case 'origens':
      if (m === 'GET') return origens();
      if (m === 'PUT') {
        if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores podem alterar a lista de origens');
        const l = (Array.isArray(body.origens) ? body.origens : []).map(s => txtv(s, 80)).filter(Boolean).slice(0, 40);
        if (!l.length) throw erro(400, 'Indique pelo menos uma origem');
        run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', 'comercial_origens', [...new Set(l)].join('\n'));
        return origens();
      }
      break;
    case 'campanhas':
      if (m === 'GET' && !r2_) return all(`${CAMPANHAS_SQL} ORDER BY k.id DESC LIMIT 200`).map(numeros);
      if (m === 'GET' && id) return campanha(id);
      if (m === 'POST' && r2_ === 'previsao') return previsao(body);
      if (m === 'POST' && !r2_) return enviarCampanha(body, user);
      break;
    case 'indicadores': if (m === 'GET') return indicadores(q); break;
  }
  throw erro(404, 'Rota não encontrada');
}

function ligar(s) { S = s; return module.exports; }

module.exports = { ligar, api, listaHoje, segmento, ESTADOS, ORIGENS, LIMITE_CAMPANHA };
