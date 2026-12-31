'use strict';
// Mensagens que trabalham sozinhas, além dos lembretes (comunicacao.js):
//   1. Chamadas de retorno — quem não vem há N meses e não tem consulta marcada recebe um e-mail; sem marcar, um SMS ao fim de X dias;
//      sem marcar, entra na lista «Hoje» do Comercial para a receção telefonar.
//   2. Vaga livre → lista de espera — a receção avisa quem está à espera e serve para aquela vaga; o primeiro que aceitar fica com ela.
//   3. Pedido de avaliação — depois da consulta, «Como correu?» de 1 a 5: 4–5 leva ao Google da clínica, 1–3 pede um comentário só para a clínica.
// Tudo desligado por omissão. A configuração vive na tabela config (chaves retorno_*, vaga_*, avaliacao_*) e grava-se por PUT /api/config.
//
// Desenhado para o cron correr UMA vez por dia (Vercel): cada passo é decidido por datas gravadas, nunca por "quantas vezes correu", e
// cada envio é reservado na base de dados ANTES de sair (linha de chave única ou UPDATE … WHERE … IS NULL): duas execuções ao mesmo
// tempo nunca enviam a dobrar. O envio é sempre COM.enviarA: consentimento, histórico, fila de reenvio e ligação de cancelamento são os de lá.
//
// Páginas públicas em /r/<token>: o token são 128 bits aleatórios (na base de dados fica só o resumo SHA-256), não leva dados pessoais,
// o GET nunca altera nada, as respostas repetidas são idempotentes e o limite por endereço é o das páginas /c/ (comunicacao.js).
// WhatsApp: não existe. Precisava de uma conta WhatsApp Business (API da Meta ou de um parceiro), número verificado e modelos de
// mensagem aprovados pela Meta um a um; ficaria como mais um canal em comunicacao.js (entregar), sem mexer aqui.
const crypto = require('node:crypto');
const D = require('./db');
const COM = require('./comunicacao');
const { all, get, run, tx } = D;
const { pagina, bloqueado, contar, corpoForm, escHtml } = COM.publico;

let S = {}; // costuras do server.js: guardarMarcacao, baseDe
const erro = (status, msg) => Object.assign(new Error(msg), { status });
const p2 = n => String(n).padStart(2, '0');
const dataLocal = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dataHora = d => `${dataLocal(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; // como marcacoes.inicio
const minutos = h => { const [a, b] = String(h || '').split(':').map(Number); return a * 60 + (b || 0); };
const menosDias = (d, n) => new Date(d.getTime() - n * 864e5);
const menosMeses = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() - n); return x; };
const fmtData = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
const DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const AUTOR = Object.freeze({ id: null, perfil: 'rececao', nome: 'Lista de espera' });
const ATIVA = "COALESCE(fe.categoria,'OUTRAS') NOT IN ('INATIVAS','FALTAS')";
const COM_FUTURA = col => `EXISTS (SELECT 1 FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=${col} AND f.inicio > ? AND ${ATIVA})`;
// quem carregou em «não quero receber» e não voltou a autorizar na receção: fora de tudo, também da lista para telefonar
const CANCELOU = 'EXISTS (SELECT 1 FROM cancelamentos k WHERE k.paciente_id=p.id) AND COALESCE(p.email_ok,0)=0 AND COALESCE(p.sms_ok,0)=0';

// ---------- configuração ----------
const TEXTOS = {
  retorno_assunto: 'Está na altura da sua consulta de rotina',
  retorno_email: 'Olá {primeiro_nome},\n\nJá passaram {meses} meses desde a sua última consulta na {clinica}. Uma consulta de rotina ajuda a tratar cedo o que for preciso.\n\nPara marcar, ligue {telefone_clinica} ou responda a este e-mail.',
  retorno_sms: 'Olá {primeiro_nome}, já passaram {meses} meses desde a sua última consulta na {clinica}. Para marcar a consulta de rotina ligue {telefone_clinica}.',
  vaga_assunto: 'Abriu uma vaga: {data} às {hora}',
  vaga_texto: 'Olá {primeiro_nome}, abriu uma vaga na {clinica}: {dia_semana}, {data} às {hora}, com {medico}.\nFica com ela quem responder primeiro: {link_vaga}',
  avaliacao_assunto: 'Como correu a sua consulta?',
  avaliacao_texto: 'Olá {primeiro_nome}, obrigado pela sua visita à {clinica}.\nComo correu a consulta? Demora 10 segundos: {link_avaliacao}',
};
const OMISSAO = { retorno_auto: '0', retorno_meses: '6', retorno_sms_dias: '7', retorno_tel_dias: '7', retorno_max_dia: '30', vaga_canais: 'sms,email',
  avaliacao_auto: '0', avaliacao_horas: '2', avaliacao_canais: 'email', avaliacao_google: '', ...TEXTOS };
const inteiro = (c, k, min, max) => { const n = Math.round(Number(c[k])); return Number.isFinite(n) && String(c[k] ?? '').trim() !== '' ? Math.min(max, Math.max(min, n)) : Number(OMISSAO[k]); };
const texto = (c, k) => String(c[k] ?? '').trim() || TEXTOS[k];
function regras(c = D.getConfig()) {
  const google = String(c.avaliacao_google || '').trim();
  return {
    retorno: { ligado: c.retorno_auto === '1', meses: inteiro(c, 'retorno_meses', 1, 60), sms_dias: inteiro(c, 'retorno_sms_dias', 1, 90), tel_dias: inteiro(c, 'retorno_tel_dias', 1, 90), max_dia: inteiro(c, 'retorno_max_dia', 1, 200) },
    vaga: { canais: String(c.vaga_canais ?? OMISSAO.vaga_canais).split(',').filter(x => x === 'sms' || x === 'email') },
    avaliacao: { ligado: c.avaliacao_auto === '1', horas: inteiro(c, 'avaliacao_horas', 0, 72), canais: String(c.avaliacao_canais || OMISSAO.avaliacao_canais).split(',').filter(x => x === 'sms' || x === 'email'),
      google: /^https:\/\/[^\s"'<>]{4,300}$/.test(google) ? google : '' },
  };
}
const MAX_AVISOS_DIA = 2, MAX_CONVITES = 10, MESES_AVALIACAO = 6, DIAS_AVALIACAO = 30;
const dentroDoHorario = (c, agora) => { const m = agora.getHours() * 60 + agora.getMinutes(); return m >= minutos(c.envio_de || '08:00') && m < minutos(c.envio_ate || '21:00'); };
const canalPossivel = (c, p, canal, base) => canal === 'email' ? !!(p.email && p.email_ok && COM.emailConfigurado(c)) : !!(p.tel && p.sms_ok && COM.smsConfigurado(c) && base);
const enviou = linhas => linhas.some(l => l.estado === 'enviado' || l.a_repetir); // a_repetir: falha passageira, a fila de reenvio trata dela

// ---------- tokens das páginas públicas ----------
const resumo = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const novoToken = () => crypto.randomBytes(16).toString('base64url'); // 22 caracteres

// =====================================================================================================================================
// 1. Chamadas de retorno
// =====================================================================================================================================
// Quem entra: paciente ativo, última consulta realizada há `meses` ou mais, sem consulta marcada, que não cancelou as mensagens e que
// não recebeu outra chamada de retorno (nem a «Revisão» automática) dentro do mesmo período.
function retornoElegiveis(meses, agora, limite) {
  const lim = menosMeses(agora, meses), periodo = dataHora(lim);
  return all(`SELECT p.id, p.nome, p.email, COALESCE(NULLIF(p.telemovel,''), p.telefone) tel, p.email_ok, p.sms_ok, u.ultima FROM pacientes p
    JOIN (SELECT m.paciente_id, MAX(m.inicio) ultima FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE e.categoria='REALIZADAS' GROUP BY m.paciente_id) u ON u.paciente_id=p.id
    WHERE p.ativo=1 AND u.ultima < ? AND NOT ${COM_FUTURA('p.id')} AND NOT (${CANCELOU})
      AND NOT EXISTS (SELECT 1 FROM retornos r WHERE r.paciente_id=p.id AND r.iniciado_em > ?)
      AND NOT EXISTS (SELECT 1 FROM envios_automaticos x WHERE x.tipo='revisao' AND x.paciente_id=p.id AND x.enviado_em > ?)
    ORDER BY u.ultima DESC, p.id ${limite ? 'LIMIT ' + Number(limite) : ''}`, dataLocal(lim) + 'U', dataHora(agora), periodo, periodo);
}
const mesesDesde = (iso, agora) => { const d = new Date(iso); return Math.max(1, (agora.getFullYear() - d.getFullYear()) * 12 + agora.getMonth() - d.getMonth() - (agora.getDate() < d.getDate() ? 1 : 0)); };
const enviarRetorno = (c, p, canal, agora, base) => COM.enviarA({ paciente_ids: [p.id], canais: [canal], origem: 'retorno', marketing: true, enviar: true, base,
  assunto: texto(c, 'retorno_assunto'), texto: COM.renderModelo(texto(c, canal === 'email' ? 'retorno_email' : 'retorno_sms'), { meses: mesesDesde(p.ultima, agora) }) });

// → { retorno: n mensagens, retorno_telefone: n que passaram para a lista de telefonemas, aviso? }
async function retornoPassos({ agora = new Date(), base, prazo = Infinity } = {}) {
  const c = D.getConfig(), r = regras(c).retorno, res = {};
  if (!r.ligado) return res;
  const txt = dataHora(agora), pub = COM.baseUrl(base);
  if (!COM.emailConfigurado(c) && !COM.smsConfigurado(c)) return { aviso: 'Chamadas de retorno: falta configurar o e-mail ou o SMS; nada foi enviado.' };
  // quem entretanto marcou (ou veio) sai da sequência; quem ficou inativo ou cancelou as mensagens também
  run(`UPDATE retornos SET fechado_em=?, fecho='marcou' WHERE fechado_em IS NULL AND (${COM_FUTURA('retornos.paciente_id')}
    OR EXISTS (SELECT 1 FROM marcacoes m JOIN estados e ON e.id=m.estado_id WHERE m.paciente_id=retornos.paciente_id AND e.categoria='REALIZADAS' AND m.inicio > retornos.iniciado_em))`, txt, txt);
  run(`UPDATE retornos SET fechado_em=?, fecho='sem autorização' WHERE fechado_em IS NULL AND EXISTS (SELECT 1 FROM pacientes p WHERE p.id=retornos.paciente_id AND (p.ativo=0 OR (${CANCELOU})))`, txt);
  const sel = `SELECT r.id rid, p.id, p.nome, p.email, COALESCE(NULLIF(p.telemovel,''), p.telefone) tel, p.email_ok, p.sms_ok, r.ref ultima FROM retornos r JOIN pacientes p ON p.id=r.paciente_id
    WHERE r.fechado_em IS NULL AND r.telefone_em IS NULL`;
  const paraTelefone = rid => { if (run('UPDATE retornos SET telefone_em=? WHERE id=? AND telefone_em IS NULL AND fechado_em IS NULL', txt, rid).changes) res.retorno_telefone = (res.retorno_telefone || 0) + 1; };
  const conta = linhas => { if (enviou(linhas)) res.retorno = (res.retorno || 0) + 1; };
  // 2.º passo: o SMS, a quem recebeu o e-mail há sms_dias e não marcou (sem SMS possível, passa já para o telefone)
  for (const p of all(`${sel} AND r.sms_em IS NULL AND r.email_em IS NOT NULL AND r.email_em <= ? ORDER BY r.id`, dataHora(menosDias(agora, r.sms_dias)))) {
    if (Date.now() >= prazo) break;
    if (!(p.tel && p.sms_ok && COM.smsConfigurado(c))) { paraTelefone(p.rid); continue; }
    if (!pub) { res.aviso = 'Chamadas de retorno: falta o Endereço público (Configuração › E-mail e SMS); os SMS ficam à espera.'; continue; }
    if (!run('UPDATE retornos SET sms_em=? WHERE id=? AND sms_em IS NULL AND telefone_em IS NULL AND fechado_em IS NULL', txt, p.rid).changes) continue;
    try { conta(await enviarRetorno(c, p, 'sms', agora, base)); } catch (e) { console.error('chamada de retorno:', e.message); }
  }
  // 3.º passo: a lista de telefonemas, a quem recebeu o SMS há tel_dias e não marcou
  res.retorno_telefone = (res.retorno_telefone || 0) + run(`UPDATE retornos SET telefone_em=? WHERE fechado_em IS NULL AND telefone_em IS NULL AND sms_em IS NOT NULL AND sms_em <= ?`, txt, dataHora(menosDias(agora, r.tel_dias))).changes;
  if (!res.retorno_telefone) delete res.retorno_telefone;
  // 1.º passo: quem entra hoje (poucos por dia: ligar a regra não despeja a base de dados toda de uma vez)
  const resto = r.max_dia - Number(get('SELECT COUNT(*) n FROM retornos WHERE iniciado_em >= ?', dataLocal(agora)).n);
  for (const p of resto > 0 ? retornoElegiveis(r.meses, agora, resto) : []) {
    if (Date.now() >= prazo) break;
    const email = canalPossivel(c, p, 'email'), sms = !email && canalPossivel(c, p, 'sms', pub);
    if (!run('INSERT INTO retornos (paciente_id, ref, iniciado_em, email_em, sms_em, telefone_em) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING', p.id, p.ultima.slice(0, 10), txt, email ? txt : null, sms ? txt : null, email || sms ? null : txt).changes) continue;
    if (!email && !sms) { res.retorno_telefone = (res.retorno_telefone || 0) + 1; continue; }
    try { conta(await enviarRetorno(c, p, email ? 'email' : 'sms', agora, base)); } catch (e) { console.error('chamada de retorno:', e.message); }
  }
  if (res.retorno || res.retorno_telefone) D.log(null, 'chamadas de retorno', `mensagens=${res.retorno || 0} telefone=${res.retorno_telefone || 0}`);
  return res;
}

// ensaio: quantas pessoas a regra abrangia hoje, sem enviar nem gravar nada
function retornoEnsaio(q) {
  const c = D.getConfig(), r = regras(c).retorno, agora = new Date();
  const meses = q.get('meses') ? Math.min(60, Math.max(1, Math.round(Number(q.get('meses'))) || r.meses)) : r.meses;
  const lista = retornoElegiveis(meses, agora);
  const email = lista.filter(p => p.email && p.email_ok).length, sms = lista.filter(p => !(p.email && p.email_ok) && p.tel && p.sms_ok).length;
  const curso = get(`SELECT COUNT(*) FILTER (WHERE telefone_em IS NULL AND sms_em IS NULL) email, COUNT(*) FILTER (WHERE telefone_em IS NULL AND sms_em IS NOT NULL) sms,
    COUNT(*) FILTER (WHERE telefone_em IS NOT NULL) telefone FROM retornos WHERE fechado_em IS NULL`);
  return { meses, total: lista.length, email, sms, telefone: lista.length - email - sms, por_dia: r.max_dia, dias: Math.ceil(lista.length / r.max_dia),
    cancelaram: Number(get(`SELECT COUNT(*) n FROM pacientes p WHERE p.ativo=1 AND ${CANCELOU}`).n),
    exemplos: lista.slice(0, 8).map(p => ({ id: p.id, nome: p.nome, ultima: p.ultima.slice(0, 10) })),
    em_curso: { email: Number(curso.email), sms: Number(curso.sms), telefone: Number(curso.telefone) },
    marcaram: Number(get("SELECT COUNT(*) n FROM retornos WHERE fecho='marcou'").n),
    fornecedor: { email: COM.emailConfigurado(c), sms: COM.smsConfigurado(c), endereco: !!COM.baseUrl() }, revisao_ligada: c.revisao_auto === '1' };
}

// para a lista «Hoje» do Comercial (comercial.js): quem já recebeu as mensagens e continua sem consulta marcada
function paraTelefonar(agoraT) {
  return all(`SELECT r.id, r.ref, r.email_em, r.sms_em, r.telefone_em, p.id paciente_id, p.nome, p.telemovel, p.email FROM retornos r JOIN pacientes p ON p.id=r.paciente_id
    WHERE r.telefone_em IS NOT NULL AND r.fechado_em IS NULL AND p.ativo=1 AND NOT (${CANCELOU}) AND NOT ${COM_FUTURA('p.id')} ORDER BY r.telefone_em, r.id LIMIT 100`, agoraT).map(r => ({
    chave: `t:${r.id}`, tipo: 'retorno', filtro: 'revisao', motivo: 'Chamada de retorno · telefonar',
    detalhe: [`Última consulta ${fmtData(r.ref)}`, r.email_em || r.sms_em ? `sem resposta ${[r.email_em && 'ao e-mail', r.sms_em && 'ao SMS'].filter(Boolean).join(' nem ')}` : 'sem e-mail nem SMS autorizados'].join(' · '),
    nome: r.nome, paciente_id: r.paciente_id, telemovel: r.telemovel, email: r.email, acao: 'ligar', ordem: r.telefone_em }));
}

// =====================================================================================================================================
// 2. Vaga livre → lista de espera
// =====================================================================================================================================
const RE_DH = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
function lerVaga(o) {
  const medico_id = Number(o.medico_id), inicio = String(o.inicio || ''), fim = String(o.fim || '');
  if (!Number.isInteger(medico_id) || medico_id <= 0) throw erro(400, 'Escolha o médico');
  if (!RE_DH.test(inicio) || !RE_DH.test(fim) || fim <= inicio || fim.slice(0, 10) !== inicio.slice(0, 10) || Number.isNaN(new Date(inicio).getTime())) throw erro(400, 'Horário inválido');
  const medico = get('SELECT id, nome FROM medicos WHERE id=? AND ativo=1', medico_id);
  if (!medico) throw erro(404, 'Médico não encontrado');
  return { medico_id, inicio, fim, medico };
}
// → null se a vaga está livre; senão o motivo
function vagaOcupada(v, agoraT) {
  if (v.inicio <= agoraT) return 'Esta hora já passou.';
  const m = get(`SELECT p.nome FROM marcacoes f JOIN pacientes p ON p.id=f.paciente_id LEFT JOIN estados fe ON fe.id=f.estado_id
    WHERE f.medico_id=? AND f.inicio < ? AND f.fim > ? AND f.inicio >= ? AND ${ATIVA} LIMIT 1`, v.medico_id, v.fim, v.inicio, D.addDays(v.inicio.slice(0, 10), -1));
  if (m) return 'Esta hora já está ocupada.';
  if (get('SELECT 1 FROM bloqueios WHERE (medico_id=? OR medico_id IS NULL) AND inicio < ? AND fim > ?', v.medico_id, v.fim, v.inicio)) return 'A agenda está bloqueada nessa hora.';
  // dias e horas em que a clínica abre (Configuração › Agenda) e feriados: ninguém é chamado para uma hora em que a porta está fechada
  const c = D.getConfig(), dia = v.inicio.slice(0, 10);
  if (!(c.agenda_dias || '1,2,3,4,5').split(',').map(Number).includes(new Date(dia + 'T12:00').getDay())) return 'A clínica não abre nesse dia da semana.';
  if (v.inicio.slice(11) < (c.agenda_inicio || '08:00') || v.fim.slice(11) > (c.agenda_fim || '20:00')) return 'Essa hora fica fora do horário da clínica.';
  const fer = S.feriadosAno ? S.feriadosAno(Number(dia.slice(0, 4))).find(f => f.data === dia) : null;
  if (fer) return `Esse dia é feriado (${fer.nome}).`;
  return null;
}
// a preferência é texto livre: só se exclui quando diz claramente outra coisa («manhãs», «tardes», dias da semana)
const semAcentos = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const SEMANA = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
function serve(preferencia, inicio) {
  const t = semAcentos(preferencia), hora = Number(inicio.slice(11, 13));
  if (/manha/.test(t) && !/tarde/.test(t) && hora >= 13) return false;
  if (/tarde/.test(t) && !/manha/.test(t) && hora < 13) return false;
  const dias = SEMANA.filter(d => t.includes(d));
  return !dias.length || dias.includes(SEMANA[new Date(inicio).getDay()]);
}
// quem está na lista e a quem a vaga serve, por ordem de chegada à lista; `fora` diz porque alguém não é avisado
function vagaCandidatos(v, agora, base) {
  const c = D.getConfig(), r = regras(c).vaga, hoje = dataLocal(agora);
  return all(`SELECT le.id espera_id, le.preferencia, le.servico_id, p.id, p.nome, p.email, COALESCE(NULLIF(p.telemovel,''), p.telefone) tel, p.email_ok, p.sms_ok, p.ativo,
      (SELECT COUNT(*) FROM vaga_convites k WHERE k.paciente_id=p.id AND k.enviado_em >= ?) hoje,
      (SELECT COUNT(*) FROM vaga_convites k JOIN vaga_avisos a ON a.id=k.aviso_id WHERE k.paciente_id=p.id AND a.medico_id=? AND a.inicio=?) ja,
      (SELECT COUNT(*) FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=p.id AND f.inicio < ? AND f.fim > ? AND ${ATIVA}) ocupado
    FROM lista_espera le JOIN pacientes p ON p.id=le.paciente_id WHERE le.estado='aguarda' AND (le.medico_id IS NULL OR le.medico_id=?) ORDER BY le.criado_em, le.id`,
  hoje, v.medico_id, v.inicio, v.fim, v.inicio, v.medico_id).map(p => {
    const canais = r.canais.filter(k => canalPossivel(c, p, k, true));
    const fora = !p.ativo ? 'ficha inativa' : Number(p.ja) ? 'já foi avisado desta vaga' : !serve(p.preferencia, v.inicio) ? `prefere ${p.preferencia}` : Number(p.ocupado) ? 'já tem consulta a essa hora'
      : Number(p.hoje) >= MAX_AVISOS_DIA ? `já recebeu ${MAX_AVISOS_DIA} avisos hoje` : !canais.length ? 'sem SMS nem e-mail autorizado' : null;
    return { espera_id: p.espera_id, servico_id: p.servico_id, paciente_id: p.id, nome: p.nome, preferencia: p.preferencia, canais, fora };
  });
}
function vagaPrevia(q) {
  const v = lerVaga({ medico_id: q.get('medico_id'), inicio: q.get('inicio'), fim: q.get('fim') }), agora = new Date(), c = D.getConfig();
  const lista = vagaCandidatos(v, agora);
  const falta = vagaOcupada(v, dataHora(agora)) || (!COM.emailConfigurado(c) && !COM.smsConfigurado(c) ? 'Falta configurar o e-mail ou o SMS (Configuração › E-mail e SMS).' : null);
  return { medico: v.medico.nome, inicio: v.inicio, fim: v.fim, impedimento: falta, avisar: lista.filter(p => !p.fora).slice(0, MAX_CONVITES).map(({ nome, canais, preferencia }) => ({ nome, canais, preferencia })),
    fora: lista.filter(p => p.fora).map(({ nome, fora }) => ({ nome, motivo: fora })), maximo: MAX_CONVITES };
}
async function vagaAvisar(body, user, base) {
  const v = lerVaga(body), agora = new Date(), txt = dataHora(agora), c = D.getConfig();
  const ocupada = vagaOcupada(v, txt); if (ocupada) throw erro(409, ocupada);
  if (!COM.emailConfigurado(c) && !COM.smsConfigurado(c)) throw erro(409, 'Falta configurar o e-mail ou o SMS (Configuração › E-mail e SMS).');
  const pub = COM.baseUrl(base); if (!pub) throw erro(409, 'Falta o Endereço público (Configuração › E-mail e SMS): sem ele a mensagem não leva a ligação para aceitar a vaga.');
  const quem = vagaCandidatos(v, agora).filter(p => !p.fora).slice(0, MAX_CONVITES);
  if (!quem.length) throw erro(409, 'Ninguém na lista de espera serve para esta vaga.');
  // a mesma vaga avisada outra vez (entrou mais gente na lista): é o mesmo aviso, com mais convites
  const aviso = get('SELECT id FROM vaga_avisos WHERE medico_id=? AND inicio=? AND paciente_id IS NULL ORDER BY id DESC LIMIT 1', v.medico_id, v.inicio)?.id
    || Number(run('INSERT INTO vaga_avisos (medico_id, inicio, fim, criado_por, criado_em) VALUES (?,?,?,?,?)', v.medico_id, v.inicio, v.fim, user.id, txt).lastInsertRowid);
  const [d, h] = v.inicio.split('T'), linhas = [];
  for (const p of quem) {
    const t = novoToken();
    // reserva: o limite diário e o "já avisado" contam-se na própria instrução (dois cliques ao mesmo tempo não avisam a dobrar)
    const cid = run(`INSERT INTO vaga_convites (aviso_id, espera_id, paciente_id, token, enviado_em) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM vaga_convites k WHERE k.paciente_id=? AND k.enviado_em >= ?) < ?
      AND NOT EXISTS (SELECT 1 FROM vaga_convites k WHERE k.aviso_id=? AND k.paciente_id=?)`, aviso, p.espera_id, p.paciente_id, resumo(t), txt, p.paciente_id, dataLocal(agora), MAX_AVISOS_DIA, aviso, p.paciente_id);
    if (!cid.changes) continue;
    const ctx = { data: d.split('-').reverse().join('/'), hora: h, dia_semana: DIAS[new Date(v.inicio).getDay()], medico: v.medico.nome, link_vaga: `${pub}/r/v${t}` };
    let r = [];
    try { r = await COM.enviarA({ paciente_ids: [p.paciente_id], canais: p.canais, origem: 'vaga', marketing: false, enviar: true, user, base, assunto: COM.renderModelo(texto(c, 'vaga_assunto'), ctx), texto: COM.renderModelo(texto(c, 'vaga_texto'), ctx) }); }
    catch (e) { console.error('aviso de vaga:', e.message); }
    if (!enviou(r)) run('DELETE FROM vaga_convites WHERE id=?', Number(cid.lastInsertRowid)); // não chegou a sair: não conta para o limite nem para o "aviso enviado a N"
    linhas.push({ nome: p.nome, canais: r.filter(l => l.estado === 'enviado' || l.a_repetir).map(l => l.canal), erro: enviou(r) ? null : (r.find(l => l.erro)?.erro || r[0]?.estado || 'não enviado') });
  }
  const enviados = linhas.filter(l => !l.erro).length;
  if (!get('SELECT 1 FROM vaga_convites WHERE aviso_id=?', aviso)) run('DELETE FROM vaga_avisos WHERE id=?', aviso);
  D.log(user.id, 'avisar lista de espera', `médico=${v.medico_id} ${v.inicio} avisados=${enviados}`);
  return { aviso_id: enviados ? aviso : null, enviados, linhas };
}
// avisos de um intervalo de dias, para a agenda mostrar «aviso enviado a N» em cima da vaga
function vagaAvisos(q) {
  const de = String(q.get('de') || ''), ate = String(q.get('ate') || de);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) throw erro(400, 'Indique as datas');
  return all(`SELECT a.id, a.medico_id, a.inicio, a.fim, a.criado_em, a.ocupada_em, a.marcacao_id, p.nome ocupada_por, (SELECT COUNT(*) FROM vaga_convites k WHERE k.aviso_id=a.id) n,
      (SELECT string_agg(x.nome, ', ' ORDER BY k.id) FROM vaga_convites k JOIN pacientes x ON x.id=k.paciente_id WHERE k.aviso_id=a.id) nomes
    FROM vaga_avisos a LEFT JOIN pacientes p ON p.id=a.paciente_id WHERE a.inicio >= ? AND a.inicio < ? ORDER BY a.inicio, a.id`, de, ate + 'U').map(a => ({ ...a, n: Number(a.n) }));
}

// página pública da vaga: GET mostra, POST aceita (o primeiro fica com ela, numa transação)
function paginaVaga(req, res, cfg, k, aqui, post, base) {
  const agoraT = dataHora(new Date());
  const v = { medico_id: k.medico_id, inicio: k.inicio, fim: k.fim };
  const [d, h] = k.inicio.split('T');
  const quando = `<dl><dt>Data</dt><dd>${DIAS[new Date(k.inicio).getDay()]}, ${d.split('-').reverse().join('/')} às ${h}</dd>${k.medico_nome ? `<dt>Com</dt><dd>${escHtml(k.medico_nome)}</dd>` : ''}</dl>`;
  const ola = escHtml(String(k.paciente_nome || '').split(' ')[0]);
  const minha = k.ocupada_por === k.paciente_id;
  if (post && !minha && !k.ocupada_por) {
    try {
      tx(() => {
        // só um consegue gravar o seu nome na vaga; a marcação passa pelas regras da agenda (outra consulta nessa hora, bloqueio, feriado)
        if (!run('UPDATE vaga_avisos SET paciente_id=?, ocupada_em=? WHERE id=? AND paciente_id IS NULL', k.paciente_id, agoraT, k.aviso_id).changes) throw erro(409, 'ocupada');
        if (vagaOcupada(v, agoraT)) throw erro(409, 'ocupada');
        const conf = get("SELECT id FROM estados WHERE nome='Confirmada' AND ativo=1")?.id;
        const serv = k.espera_id ? get('SELECT servico_id FROM lista_espera WHERE id=?', k.espera_id)?.servico_id : null;
        const m = S.guardarMarcacao(null, { paciente_id: k.paciente_id, medico_id: k.medico_id, servico_id: serv || null, inicio: k.inicio, fim: k.fim, ...(conf && { estado_id: conf }),
          notas: 'Vaga da lista de espera, aceite pelo paciente pela ligação da mensagem.' }, AUTOR, base);
        run('UPDATE marcacoes SET confirmada_em=agora() WHERE id=?', m.id);
        run('UPDATE vaga_avisos SET marcacao_id=? WHERE id=?', m.id, k.aviso_id);
        if (k.espera_id) run("UPDATE lista_espera SET estado='marcado' WHERE id=? AND estado='aguarda'", k.espera_id);
        D.log(null, 'lista de espera: vaga aceite', `paciente=${k.paciente_id} marcação=${m.id} ${k.inicio}`);
      });
    } catch (e) { if (e.status !== 409) throw e; }
    res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (post) { res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end(); }
  if (minha) return pagina(res, 200, cfg, `<h1>A vaga é sua</h1><p class="ok">Obrigado, ${ola}. A consulta ficou marcada e confirmada.</p>${quando}<p>Se afinal não puder vir, ligue-nos${cfg.clinica_telefone ? `: <b>${escHtml(cfg.clinica_telefone)}</b>` : ''}.</p>`);
  if (k.ocupada_por || vagaOcupada(v, agoraT)) return pagina(res, 200, cfg, `<h1>Esta vaga já foi ocupada</h1><p class="al">Outra pessoa respondeu primeiro.</p><p>Continua na nossa lista de espera: avisamos quando abrir outra vaga.</p>`);
  return pagina(res, 200, cfg, `<h1>${ola}, quer esta vaga?</h1>${quando}<p>Fica com ela quem responder primeiro.</p><form method="post" action="${aqui}"><button class="p">Quero esta vaga</button></form>
    <p style="font-size:14px;color:#6b7280">Se não lhe der jeito, não precisa de fazer nada: continua na lista de espera.</p>`);
}

// =====================================================================================================================================
// 3. Pedido de avaliação (e questionário de satisfação)
// =====================================================================================================================================
// → { avaliacoes: n pedidos enviados, aviso? }
async function avaliacaoPedidos({ agora = new Date(), base, prazo = Infinity } = {}) {
  const c = D.getConfig(), r = regras(c).avaliacao, res = {};
  if (!r.ligado) return res;
  const pub = COM.baseUrl(base);
  if (!pub) return { aviso: 'Pedidos de avaliação: falta o Endereço público (Configuração › E-mail e SMS); nada foi enviado.' };
  const txt = dataHora(agora), seis = dataHora(menosMeses(agora, MESES_AVALIACAO));
  const recente = 'EXISTS (SELECT 1 FROM avaliacoes a WHERE a.paciente_id=? AND a.pedido_em > ?)';
  // consultas realizadas que acabaram há `horas` ou mais (e há menos de 3 dias: ligar a regra não vai buscar consultas antigas)
  const lista = all(`SELECT m.id, m.paciente_id pid, m.medico_id, p.email, COALESCE(NULLIF(p.telemovel,''), p.telefone) tel, p.email_ok, p.sms_ok FROM marcacoes m JOIN estados e ON e.id=m.estado_id JOIN pacientes p ON p.id=m.paciente_id
    WHERE e.categoria='REALIZADAS' AND m.fim <= ? AND m.fim >= ? AND p.ativo=1 AND NOT EXISTS (SELECT 1 FROM avaliacoes a WHERE a.paciente_id=m.paciente_id AND a.pedido_em > ?) ORDER BY m.fim, m.id`,
  dataHora(new Date(agora.getTime() - r.horas * 3600e3)), dataHora(menosDias(agora, 3)), seis);
  for (const m of lista) {
    if (Date.now() >= prazo) break;
    const canal = r.canais.find(k => canalPossivel(c, m, k, pub)); // um só canal: o primeiro que a pessoa autoriza
    if (!canal) continue;
    const t = novoToken();
    // no máximo um pedido por paciente a cada 6 meses: conta-se na própria instrução
    if (!run(`INSERT INTO avaliacoes (paciente_id, marcacao_id, medico_id, token, pedido_em) SELECT ?,?,?,?,? WHERE NOT ${recente} ON CONFLICT DO NOTHING`, m.pid, m.id, m.medico_id, resumo(t), txt, m.pid, seis).changes) continue;
    try {
      const ctx = { link_avaliacao: `${pub}/r/a${t}` };
      const l = await COM.enviarA({ paciente_ids: [m.pid], canais: [canal], origem: 'avaliacao', marketing: true, enviar: true, base, assunto: texto(c, 'avaliacao_assunto'), texto: COM.renderModelo(texto(c, 'avaliacao_texto'), ctx) });
      if (enviou(l)) res.avaliacoes = (res.avaliacoes || 0) + 1;
    } catch (e) { console.error('pedido de avaliação:', e.message); }
  }
  if (res.avaliacoes) D.log(null, 'pedidos de avaliação', `n=${res.avaliacoes}`);
  return res;
}
// respostas e pedidos, do mais recente para o mais antigo, com a média
function avaliacoesLista(q) {
  const de = /^\d{4}-\d{2}-\d{2}$/.test(q.get('de') || '') ? q.get('de') : '0000', ate = /^\d{4}-\d{2}-\d{2}$/.test(q.get('ate') || '') ? q.get('ate') : '9999';
  const linhas = all(`SELECT a.id, a.pedido_em, a.respondeu_em, a.nota, a.comentario, a.paciente_id, p.nome paciente_nome, md.nome medico_nome, m.inicio consulta FROM avaliacoes a
    JOIN pacientes p ON p.id=a.paciente_id LEFT JOIN medicos md ON md.id=a.medico_id LEFT JOIN marcacoes m ON m.id=a.marcacao_id
    WHERE a.pedido_em >= ? AND a.pedido_em < ? ORDER BY COALESCE(a.respondeu_em, '') DESC, a.pedido_em DESC, a.id DESC LIMIT 500`, de, ate + 'U');
  const com = linhas.filter(l => l.nota != null), media = l => l.length ? Math.round(l.reduce((s, x) => s + x.nota, 0) / l.length * 10) / 10 : null;
  const medicos = [...new Set(com.map(l => l.medico_nome).filter(Boolean))].map(nome => { const l = com.filter(x => x.medico_nome === nome); return { nome, n: l.length, media: media(l) }; }).sort((a, b) => b.n - a.n);
  const r = regras();
  return { pedidos: linhas.length, respostas: com.length, media: media(com), distribuicao: [1, 2, 3, 4, 5].map(n => com.filter(l => l.nota === n).length), por_medico: medicos, linhas,
    ligado: r.avaliacao.ligado, google: !!r.avaliacao.google };
}
const NOTAS = ['', 'Muito mal', 'Mal', 'Assim-assim', 'Bem', 'Muito bem'];
const ESTILO_NOTA = '<style>.n{display:flex;gap:6px;margin:0 0 6px}.n button{min-height:56px;padding:6px 2px;font-size:20px}.n+.e{display:flex;justify-content:space-between;font-size:13px;color:#6b7280;margin:0 0 8px}textarea{width:100%;min-height:110px;padding:10px 12px;border:1px solid #9ca3af;border-radius:6px;font:inherit;margin:0 0 10px}a.b{display:block;text-align:center;min-height:50px;padding:12px 16px;border-radius:6px;font-weight:600;text-decoration:none;background:#1c44a0;color:#fff}</style>';
function paginaAvaliacao(req, res, cfg, a, aqui, f) {
  const google = regras(cfg).avaliacao.google;
  if (f) {
    const nota = Number(f.get('nota'));
    if (a.nota == null && Number.isInteger(nota) && nota >= 1 && nota <= 5) {
      if (run('UPDATE avaliacoes SET nota=?, respondeu_em=? WHERE id=? AND nota IS NULL', nota, dataHora(new Date()), a.id).changes) D.log(null, 'avaliação recebida', `id=${a.id} nota=${nota}`);
    } else if (a.nota != null && a.nota <= 3 && f.has('comentario')) {
      // texto de quem não tem sessão: 1000 caracteres, sem começar por = + - @ (a lista exporta-se para folha de cálculo)
      const t = String(f.get('comentario') || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/^[=+\-@\s]+/, '').trim().slice(0, 1000);
      if (t) run('UPDATE avaliacoes SET comentario=? WHERE id=?', t, a.id);
    }
    res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end();
  }
  const ola = escHtml(String(a.paciente_nome || '').split(' ')[0]);
  if (a.nota == null) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>${ola}, como correu a sua consulta?</h1><p>Escolha de 1 a 5.</p>
    <form method="post" action="${aqui}"><div class="n">${[1, 2, 3, 4, 5].map(n => `<button name="nota" value="${n}" aria-label="${n} — ${NOTAS[n]}">${n}</button>`).join('')}</div><div class="e"><span>Muito mal</span><span>Muito bem</span></div></form>`);
  if (a.nota >= 4) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>Obrigado, ${ola}!</h1><p class="ok">Ficamos contentes por ter corrido ${a.nota === 5 ? 'muito bem' : 'bem'}.</p>${google
    ? `<p>Se tiver um minuto, a sua opinião no Google ajuda outras pessoas a encontrar a clínica.</p><a class="b" href="${escHtml(google)}" rel="noopener noreferrer">Deixar a minha opinião no Google</a>` : ''}`);
  if (!a.comentario) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>Obrigado pela sinceridade</h1><p>Lamentamos que não tenha corrido como esperava. O que podemos melhorar?</p>
    <form method="post" action="${aqui}"><label for="co">O seu comentário (fica só para a clínica)</label><textarea id="co" name="comentario" maxlength="1000" required></textarea><button class="p">Enviar comentário</button></form>`);
  return pagina(res, 200, cfg, `<h1>Obrigado, ${ola}</h1><p class="ok">Recebemos o seu comentário. Fica só para a clínica e vamos lê-lo com atenção.</p>`);
}

// =====================================================================================================================================
// Páginas públicas /r/<token>
// =====================================================================================================================================
async function paginaPublica(req, res, url, ip) {
  const cfg = D.getConfig(), partes = url.pathname.split('/').filter(Boolean); // ['r', token]
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
  const post = req.method === 'POST';
  const invalida = () => pagina(res, 404, cfg, `<h1>Esta ligação já não é válida</h1><p>A ligação está incompleta ou já passou do prazo.</p>${cfg.clinica_telefone ? `<p>Para falar connosco: <b>${escHtml(cfg.clinica_telefone)}</b>.</p>` : ''}`);
  if (bloqueado(ip)) return pagina(res, 429, cfg, '<h1>Demasiados pedidos</h1><p>Aguarde alguns minutos e volte a tentar.</p>', { 'Retry-After': '600' });
  const m = partes.length === 2 ? /^([va])([A-Za-z0-9_-]{22})$/.exec(partes[1]) : null;
  if (!m) { contar(ip); return invalida(); }
  const f = post ? await corpoForm(req) : null;
  if (post) contar(ip);
  const aqui = '/r/' + m[1] + m[2], agora = new Date();
  if (m[1] === 'v') {
    const k = get(`SELECT k.id, k.aviso_id, k.espera_id, k.paciente_id, a.medico_id, a.inicio, a.fim, a.paciente_id ocupada_por, p.nome paciente_nome, md.nome medico_nome
      FROM vaga_convites k JOIN vaga_avisos a ON a.id=k.aviso_id JOIN pacientes p ON p.id=k.paciente_id LEFT JOIN medicos md ON md.id=a.medico_id WHERE k.token=?`, resumo(m[2]));
    if (!k || k.inicio <= dataHora(agora)) { if (!k) contar(ip); return invalida(); } // expira quando a hora da vaga chega
    return paginaVaga(req, res, cfg, k, aqui, post, S.baseDe ? S.baseDe(req) : undefined);
  }
  const a = get('SELECT a.id, a.nota, a.comentario, a.pedido_em, p.nome paciente_nome FROM avaliacoes a JOIN pacientes p ON p.id=a.paciente_id WHERE a.token=?', resumo(m[2]));
  if (!a || a.pedido_em < dataHora(menosDias(agora, DIAS_AVALIACAO))) { if (!a) contar(ip); return invalida(); } // o pedido vale 30 dias
  return paginaAvaliacao(req, res, cfg, a, aqui, f);
}

// =====================================================================================================================================
// Execução automática e API
// =====================================================================================================================================
// substitui COM.automaticos no cron e no temporizador do server.js: primeiro os lembretes e companhia, depois o que é daqui
let aCorrer = false;
async function proprios(o = {}) {
  const agora = o.agora || new Date(), c = D.getConfig(), r = regras(c);
  if ((!r.retorno.ligado && !r.avaliacao.ligado) || aCorrer || !dentroDoHorario(c, agora)) return {};
  aCorrer = true;
  try {
    const a = await avaliacaoPedidos({ ...o, agora }), b = await retornoPassos({ ...o, agora });
    const aviso = [a.aviso, b.aviso].filter(Boolean).join(' ');
    return { ...a, ...b, ...(aviso && { aviso }) };
  } catch (e) { console.error('automações:', e.message); return {}; }
  finally { aCorrer = false; }
}
async function automaticos(o = {}) {
  const res = await COM.automaticos(o), meu = await proprios(o);
  const aviso = [res.aviso, meu.aviso].filter(Boolean).join(' ');
  return { ...res, ...meu, ...(aviso && { aviso }) };
}
// O atraso do pedido de avaliação conta-se em horas e o cron do alojamento é diário: qualquer pedido com sessão chama isto, que no máximo de
// 5 em 5 minutos (por instância) vê se há pedidos vencidos e envia-os em segundo plano. Sem atividade, saem no cron do dia seguinte.
let ultimaVez = 0;
function aproveitar() {
  const t = Date.now();
  if (t - ultimaVez < 5 * 60e3 && t >= ultimaVez) return;
  ultimaVez = t;
  try {
    const c = D.getConfig();
    if (c.avaliacao_auto !== '1' || aCorrer || !dentroDoHorario(c, new Date())) return;
    setImmediate(() => { if (aCorrer) return; aCorrer = true; avaliacaoPedidos({ prazo: Date.now() + 15e3 }).catch(e => console.error('pedido de avaliação:', e.message)).finally(() => { aCorrer = false; }); });
  } catch (e) { console.error('pedido de avaliação:', e.message); }
}

// pré-visualização de um texto com dados de exemplo: o que o paciente vai ler, e quantos SMS ocupa
function previa(body) {
  const c = D.getConfig(), base = COM.baseUrl() || 'https://clinica.example';
  const amanha = new Date(Date.now() + 864e5), d = dataLocal(amanha);
  const ctx = { nome: 'Maria Exemplo', primeiro_nome: 'Maria', clinica: c.clinica_nome || 'Clínica', telefone_clinica: c.clinica_telefone || '', email_clinica: c.clinica_email || '',
    morada_clinica: [c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '), meses: regras(c).retorno.meses, data: d.split('-').reverse().join('/'), hora: '10:30', dia_semana: DIAS[amanha.getDay()],
    medico: get('SELECT nome FROM medicos WHERE ativo=1 ORDER BY id LIMIT 1')?.nome || 'Dr. Exemplo', link_vaga: `${base}/r/v…`, link_avaliacao: `${base}/r/a…` };
  const t = COM.renderModelo(String(body.texto || '').slice(0, 2000), ctx), marketing = !!body.marketing;
  const sms = marketing ? `${t} Sair: ${base}/c/p1.${'x'.repeat(22)}` : t;
  return { assunto: COM.renderModelo(String(body.assunto || '').slice(0, 200), ctx), texto: t, sms: { ...COM.contarSms(sms), sufixo: marketing, texto: sms } };
}

// GET automacoes → regras e textos (com os de fábrica); o resto por sub-rota. Só administrador e receção; a configuração e o ensaio só o administrador.
function rota(m, r1, r2, body, user, q, base) {
  if (!['admin', 'rececao'].includes(user.perfil)) throw erro(403, 'Sem permissão');
  const admin = () => { if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores'); };
  if (m === 'GET' && !r1) { admin(); const c = D.getConfig(); return { regras: regras(c), valores: Object.fromEntries(Object.keys(OMISSAO).map(k => [k, String(c[k] ?? '').trim() === '' ? OMISSAO[k] : c[k]])), omissao: OMISSAO }; }
  if (r1 === 'retorno' && r2 === 'ensaio' && m === 'GET') { admin(); return retornoEnsaio(q); }
  if (r1 === 'previa' && m === 'POST') { admin(); return previa(body); }
  if (r1 === 'vagas' && m === 'GET') return vagaAvisos(q);
  if (r1 === 'vaga' && m === 'GET') return vagaPrevia(q);
  if (r1 === 'vaga' && m === 'POST') return vagaAvisar(body, user, base);
  if (r1 === 'avaliacoes' && m === 'GET') return avaliacoesLista(q);
  throw erro(404, 'Rota não encontrada');
}

function ligar(s) { S = s; return module.exports; }
module.exports = { ligar, rota, paginaPublica, automaticos, aproveitar, paraTelefonar, regras, OMISSAO, retornoPassos, avaliacaoPedidos };
