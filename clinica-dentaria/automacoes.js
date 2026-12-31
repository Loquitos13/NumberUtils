'use strict';
// Mensagens que trabalham sozinhas, além dos lembretes (comunicacao.js):
//   1. Chamadas de retorno — quem não vem há N meses e não tem consulta marcada recebe um e-mail; sem marcar, um SMS ao fim de X dias;
//      sem marcar, entra na lista «Hoje» do Comercial para a receção telefonar.
//   2. Vaga livre → lista de espera — a receção avisa quem está à espera e serve para aquela vaga; quem a quer PEDE-a pela ligação e fica em fila
//      por ordem de pedido; a marcação só existe depois de a receção ou o administrador aceitarem o pedido (Início e Agenda).
//   3. Pedido de avaliação — depois da consulta, «Como correu?» de 1 a 5: todos veem a ligação do Google da clínica; 1–3 podem deixar um
//      comentário só para a clínica. O administrador revê cada resposta (aceite / arquivada) e pode registar à mão as que chegam por outra via.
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
  vaga_texto: 'Olá {primeiro_nome}, abriu uma vaga na {clinica}: {dia_semana}, {data} às {hora}, com {medico}.\nSe a quiser, peça-a aqui (a clínica confirma por ordem de pedido): {link_vaga}',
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
  return all(`SELECT a.id, a.medico_id, a.inicio, a.fim, a.criado_em, a.ocupada_em, a.marcacao_id, p.nome ocupada_por, (SELECT COUNT(*) FROM vaga_convites k WHERE k.aviso_id=a.id AND k.enviado_em IS NOT NULL) n,
      (SELECT COUNT(*) FROM vaga_convites k WHERE k.aviso_id=a.id AND k.pedido_estado='pendente') pedidos,
      (SELECT string_agg(x.nome, ', ' ORDER BY k.id) FROM vaga_convites k JOIN pacientes x ON x.id=k.paciente_id WHERE k.aviso_id=a.id AND k.enviado_em IS NOT NULL) nomes
    FROM vaga_avisos a LEFT JOIN pacientes p ON p.id=a.paciente_id WHERE a.inicio >= ? AND a.inicio < ? ORDER BY a.inicio, a.id`, de, ate + 'U').map(a => ({ ...a, n: Number(a.n), pedidos: Number(a.pedidos) }));
}

// ---------- pedidos de vaga: a receção ou o administrador validam ----------
const FILA = "k.pedido_estado='pendente' ORDER BY k.pedido_ordem, k.id";
const quandoVaga = inicio => { const [d, h] = inicio.split('T'); return `${DIAS[new Date(inicio).getDay()]}, ${d.split('-').reverse().join('/')} às ${h}`; };
// vagas com pedidos por validar (as que ainda não passaram), cada uma com a fila por ordem de pedido; `impedimento` diz porque já não se pode aceitar
function vagaPedidos() {
  const agoraT = dataHora(new Date()), vagas = new Map();
  for (const k of all(`SELECT k.id, k.aviso_id, k.paciente_id, k.pedido_em, p.nome, COALESCE(NULLIF(p.telemovel,''), p.telefone) telemovel, le.preferencia, a.medico_id, a.inicio, a.fim, md.nome medico_nome
      FROM vaga_convites k JOIN vaga_avisos a ON a.id=k.aviso_id JOIN pacientes p ON p.id=k.paciente_id LEFT JOIN medicos md ON md.id=a.medico_id LEFT JOIN lista_espera le ON le.id=k.espera_id
      WHERE a.inicio > ? AND a.paciente_id IS NULL AND ${FILA.replace('ORDER BY', 'ORDER BY a.inicio, a.id,')}`, agoraT)) {
    if (!vagas.has(k.aviso_id)) vagas.set(k.aviso_id, { aviso_id: k.aviso_id, medico_id: k.medico_id, medico_nome: k.medico_nome, inicio: k.inicio, fim: k.fim, impedimento: vagaOcupada(k, agoraT), pedidos: [] });
    const v = vagas.get(k.aviso_id);
    v.pedidos.push({ id: k.id, paciente_id: k.paciente_id, nome: k.nome, telemovel: k.telemovel, preferencia: k.preferencia, pedido_em: k.pedido_em, posicao: v.pedidos.length + 1 });
  }
  return [...vagas.values()];
}
// mensagem de serviço a quem pediu a vaga (pelos canais do aviso que a pessoa autoriza); uma falha de envio não desfaz a decisão
async function vagaDizer(pid, assunto, txt, user, base) {
  const c = D.getConfig(), p = get("SELECT id, nome, email, COALESCE(NULLIF(telemovel,''), telefone) tel, email_ok, sms_ok FROM pacientes WHERE id=?", pid);
  const canais = p ? regras(c).vaga.canais.filter(k => canalPossivel(c, p, k, true)) : [];
  if (!canais.length) return false;
  try { return enviou(await COM.enviarA({ paciente_ids: [pid], canais, origem: 'vaga', marketing: false, enviar: true, user, base, assunto, texto: txt })); }
  catch (e) { console.error('pedido de vaga:', e.message); return false; }
}
// POST automacoes/vaga-aceitar/:id e automacoes/vaga-recusar/:id { motivo? } — :id é o pedido (convite). Aceitar cria a marcação Confirmada, avisa
// quem pediu e fecha os outros pedidos da vaga; recusar tira o pedido da fila (o seguinte passa a primeiro). Tudo numa transação: dois cliques
// ao mesmo tempo, ou dois pedidos da mesma vaga aceites ao mesmo tempo, dão uma só marcação.
// POST automacoes/vaga-atribuir/:aviso { espera_id } — a receção dá a vaga a alguém da lista de espera desse médico, tenha ou não pedido.
// POST automacoes/vaga-pendente/:id — um pedido já decidido volta a «pendente» (ver vagaPendente).
const LER_PEDIDO = `SELECT k.id, k.aviso_id, k.espera_id, k.paciente_id, k.pedido_estado, k.direto, k.enviado_em, k.decisao_avisada, a.medico_id, a.inicio, a.fim, a.paciente_id ocupada_por, a.marcacao_id, p.nome
  FROM vaga_convites k JOIN vaga_avisos a ON a.id=k.aviso_id JOIN pacientes p ON p.id=k.paciente_id WHERE k.id=?`;
const prender = aviso => run('UPDATE vaga_avisos SET criado_em=criado_em WHERE id=?', aviso).changes; // prende a vaga: as decisões sobre ela fazem-se uma de cada vez
const estadoInicial = () => get("SELECT id FROM estados WHERE nome='Confirmada' AND ativo=1")?.id || null;
// dentro da transação e com a vaga presa: a vaga fica para o convite k (direto: atribuída pela receção sem pedido do paciente)
function ocupar(k, direto, user, base, agoraT, verbo) {
  const ocupada = k.ocupada_por ? 'Esta vaga já foi dada a outra pessoa.' : vagaOcupada(k, agoraT);
  if (ocupada) throw erro(409, `Não foi possível ${verbo}. ${ocupada}${direto ? '' : ' Recuse o pedido para avisar o paciente.'}`);
  if (!run('UPDATE vaga_avisos SET paciente_id=?, ocupada_em=? WHERE id=? AND paciente_id IS NULL', k.paciente_id, agoraT, k.aviso_id).changes) throw erro(409, 'Esta vaga já foi dada a outra pessoa.');
  const conf = estadoInicial();
  const serv = k.espera_id ? get('SELECT servico_id FROM lista_espera WHERE id=?', k.espera_id)?.servico_id : null;
  // a marcação passa pelas regras da agenda (outra consulta nessa hora, bloqueio, feriado); a mensagem ao paciente é a daqui (sem_aviso)
  const m = S.guardarMarcacao(null, { paciente_id: k.paciente_id, medico_id: k.medico_id, servico_id: serv || null, inicio: k.inicio, fim: k.fim, ...(conf && { estado_id: conf }), sem_aviso: true,
    notas: direto ? 'Vaga da lista de espera, atribuída pela receção.' : 'Vaga da lista de espera, pedida pelo paciente pela ligação da mensagem.' }, user, base);
  run('UPDATE marcacoes SET confirmada_em=agora() WHERE id=?', m.id);
  run('UPDATE vaga_avisos SET marcacao_id=? WHERE id=?', m.id, k.aviso_id);
  run("UPDATE vaga_convites SET pedido_estado='aceite', direto=?, decidido_por=?, decidido_em=?, recusa_motivo=NULL, decisao_avisada=NULL WHERE id=?", direto ? 1 : 0, user.id, agoraT, k.id);
  if (k.espera_id) run("UPDATE lista_espera SET estado='marcado' WHERE id=? AND estado='aguarda'", k.espera_id);
  const fechados = all(`SELECT k.id, k.paciente_id FROM vaga_convites k WHERE k.aviso_id=? AND ${FILA}`, k.aviso_id);
  run("UPDATE vaga_convites SET pedido_estado='fechado', decidido_por=?, decidido_em=? WHERE aviso_id=? AND pedido_estado='pendente'", user.id, agoraT, k.aviso_id);
  D.log(user.id, direto ? 'lista de espera: vaga atribuída pela receção' : 'lista de espera: pedido de vaga aceite', `paciente=${k.paciente_id} marcação=${m.id} ${k.inicio}`);
  return { k, fechados, marcacao_id: m.id, direto };
}
// depois da transação: as mensagens (uma falha de envio não desfaz a decisão) e a resposta
async function vagaResposta(r, aceitar, user, base) {
  const c = D.getConfig(), q = quandoVaga(r.k.inicio), tel = c.clinica_telefone ? ` Qualquer dúvida, ligue ${c.clinica_telefone}.` : '';
  let avisados = 0, avisado = false;
  if (aceitar) {
    avisado = await vagaDizer(r.k.paciente_id, r.direto ? 'Consulta marcada' : 'A vaga é sua', r.direto ? `Olá {primeiro_nome}, a {clinica} marcou-lhe a vaga que abriu: a consulta ficou marcada para ${q}.${tel}`
      : `Olá {primeiro_nome}, a vaga é sua: a consulta na {clinica} ficou marcada para ${q}.${tel}`, user, base);
    for (const f of r.fechados) if (await vagaDizer(f.paciente_id, 'A vaga já foi ocupada', `Olá {primeiro_nome}, obrigado pelo seu pedido. A vaga de ${q} na {clinica} acabou por ficar para outra pessoa. Continua na nossa lista de espera: avisamos quando abrir outra.`, user, base)) avisados++;
  } else avisado = await vagaDizer(r.k.paciente_id, 'Sobre a vaga que pediu', `Olá {primeiro_nome}, desta vez não conseguimos dar-lhe a vaga de ${q} na {clinica}. Continua na nossa lista de espera: avisamos quando abrir outra.${tel}`, user, base);
  if (avisado) { avisados++; run('UPDATE vaga_convites SET decisao_avisada=1 WHERE id=? AND pedido_estado=?', r.k.id, aceitar ? 'aceite' : 'recusado'); }
  return { ok: true, marcacao_id: r.marcacao_id || null, fechados: r.fechados.length, avisados, avisado, seguinte: get(`SELECT k.id FROM vaga_convites k WHERE k.aviso_id=? AND ${FILA} LIMIT 1`, r.k.aviso_id)?.id || null };
}
async function vagaDecidir(id, aceitar, body, user, base) {
  const agoraT = dataHora(new Date()), motivo = String(body?.motivo ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const r = tx(() => {
    let k = get(LER_PEDIDO, id);
    if (!k || !k.pedido_estado) throw erro(404, 'Pedido não encontrado');
    prender(k.aviso_id);
    k = get(LER_PEDIDO, id);
    if (k.pedido_estado !== 'pendente') throw erro(409, k.pedido_estado === 'aceite' ? 'Este pedido já foi aceite: a consulta está marcada.' : 'Este pedido já não está por validar. Atualize a página.');
    if (aceitar) return ocupar(k, false, user, base, agoraT, 'aceitar');
    run("UPDATE vaga_convites SET pedido_estado='recusado', decidido_por=?, decidido_em=?, recusa_motivo=?, decisao_avisada=NULL WHERE id=?", user.id, agoraT, motivo, id);
    D.log(user.id, 'lista de espera: pedido de vaga recusado', `paciente=${k.paciente_id} ${k.inicio}${motivo ? ` motivo=${motivo}` : ''}`);
    return { k, fechados: [] };
  });
  return vagaResposta(r, aceitar, user, base);
}
async function vagaAtribuir(aviso, body, user, base) {
  const agoraT = dataHora(new Date()), eid = Number(body?.espera_id) || 0;
  const r = tx(() => {
    if (!prender(aviso)) throw erro(404, 'Vaga não encontrada');
    const a = get('SELECT medico_id FROM vaga_avisos WHERE id=?', aviso);
    const le = get('SELECT le.id, le.paciente_id, le.estado, le.medico_id, p.nome, p.ativo FROM lista_espera le JOIN pacientes p ON p.id=le.paciente_id WHERE le.id=?', eid);
    if (!le) throw erro(400, 'Escolha a pessoa na lista de espera');
    if (le.estado !== 'aguarda' || (le.medico_id && le.medico_id !== a.medico_id)) throw erro(409, `${le.nome} já não está na lista de espera deste médico. Atualize a página.`);
    if (!le.ativo) throw erro(409, `A ficha de ${le.nome} está inativa.`);
    const c = get('SELECT id, pedido_estado FROM vaga_convites WHERE aviso_id=? AND paciente_id=? ORDER BY id LIMIT 1', aviso, le.paciente_id);
    if (c?.pedido_estado && c.pedido_estado !== 'pendente') throw erro(409, c.pedido_estado === 'aceite' ? `${le.nome} já ficou com esta vaga.` : `${le.nome} tem um pedido ${c.pedido_estado} nesta vaga: use «Voltar para pendente» nesse pedido.`);
    // quem não tinha sido avisado fica com um registo só para a decisão (sem data de envio: não conta como aviso)
    const cid = c?.id || Number(run('INSERT INTO vaga_convites (aviso_id, espera_id, paciente_id, token, enviado_em) VALUES (?,?,?,?,NULL)', aviso, le.id, le.paciente_id, resumo(novoToken())).lastInsertRowid);
    if (c) run('UPDATE vaga_convites SET espera_id=COALESCE(espera_id, ?) WHERE id=?', le.id, cid);
    return ocupar(get(LER_PEDIDO, cid), c?.pedido_estado !== 'pendente', user, base, agoraT, 'atribuir a vaga');
  });
  return vagaResposta(r, true, user, base);
}
// Um pedido já decidido volta a «pendente». De «recusado»: volta ao seu lugar na fila (a ordem de pedido nunca se perde). De «aceite» (ou atribuído
// pela receção): a consulta criada é apagada — só se continua como foi criada (mesmo paciente, médico e hora, ainda «Confirmada», sem atos nem
// cobrança) —, a vaga reabre e os pedidos fechados por causa dela voltam à fila pela ordem original. Quem já tinha recebido «a vaga é sua» recebe
// uma mensagem a dizer que a clínica volta a contactar; `ligar` diz à receção quando essa mensagem não saiu. Fica quem e quando.
async function vagaPendente(id, user, base) {
  const agoraT = dataHora(new Date());
  const r = tx(() => {
    let k = get(LER_PEDIDO, id);
    if (!k || !k.pedido_estado) throw erro(404, 'Pedido não encontrado');
    prender(k.aviso_id);
    k = get(LER_PEDIDO, id);
    if (!k?.pedido_estado || k.pedido_estado === 'pendente') throw erro(409, 'Este pedido já está pendente. Atualize a página.');
    if (k.inicio <= agoraT) throw erro(409, 'A hora desta vaga já passou: já não há nada para validar.');
    const outra = 'a vaga ficou para outra pessoa. Volte primeiro para pendente quem ficou com ela.';
    if (k.pedido_estado === 'fechado') throw erro(409, `Este pedido foi fechado porque ${outra}`);
    if (k.pedido_estado === 'recusado') {
      if (k.ocupada_por) throw erro(409, `Entretanto ${outra}`);
      run("UPDATE vaga_convites SET pedido_estado='pendente', decidido_por=NULL, decidido_em=NULL, recusa_motivo=NULL, decisao_avisada=NULL, reaberto_por=?, reaberto_em=? WHERE id=?", user.id, agoraT, id);
      D.log(user.id, 'lista de espera: pedido de vaga voltou a pendente', `paciente=${k.paciente_id} ${k.inicio} estava=recusado`);
      return { k, reabertos: 0 };
    }
    const m = k.marcacao_id ? get('SELECT m.*, e.nome estado_nome FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id WHERE m.id=?', k.marcacao_id) : null;
    if (m) { // a consulta só se desfaz se ninguém lhe mexeu
      const agenda = 'Trate-a na Agenda (desmarcar ou mudar a hora).';
      if (m.paciente_id !== k.paciente_id || m.medico_id !== k.medico_id || String(m.inicio).slice(0, 16) !== k.inicio || String(m.fim).slice(0, 16) !== k.fim) throw erro(409, `A consulta de ${k.nome} foi alterada depois de marcada: já não se desfaz daqui. ${agenda}`);
      if (m.fecho_clinico || m.sem_cobranca || get('SELECT 1 FROM tratamentos WHERE marcacao_id=? LIMIT 1', m.id)) throw erro(409, `A consulta de ${k.nome} já tem atos ou cobrança: não se desfaz.`);
      const conf = estadoInicial();
      if (conf && m.estado_id !== conf) throw erro(409, `A consulta de ${k.nome} já está «${m.estado_nome || 'noutro estado'}»: já não se desfaz daqui. ${agenda}`);
      run('DELETE FROM marcacoes WHERE id=?', m.id);
      D.log(user.id, 'eliminar marcação', `id=${m.id} (vaga da lista de espera voltou a pendente)`);
    }
    run('UPDATE vaga_avisos SET paciente_id=NULL, marcacao_id=NULL, ocupada_em=NULL WHERE id=?', k.aviso_id);
    if (!k.direto) run("UPDATE vaga_convites SET pedido_estado='pendente', decidido_por=NULL, decidido_em=NULL, decisao_avisada=NULL, reaberto_por=?, reaberto_em=? WHERE id=?", user.id, agoraT, id);
    else if (k.enviado_em) run('UPDATE vaga_convites SET pedido_estado=NULL, direto=0, decidido_por=NULL, decidido_em=NULL, decisao_avisada=NULL, reaberto_por=?, reaberto_em=? WHERE id=?', user.id, agoraT, id);
    else run('DELETE FROM vaga_convites WHERE id=?', id); // atribuída sem aviso nem pedido: a pessoa volta só à lista de espera
    const reabertos = run("UPDATE vaga_convites SET pedido_estado='pendente', decidido_por=NULL, decidido_em=NULL, decisao_avisada=NULL, reaberto_por=?, reaberto_em=? WHERE aviso_id=? AND pedido_estado='fechado'", user.id, agoraT, k.aviso_id).changes;
    if (k.espera_id) run("UPDATE lista_espera SET estado='aguarda' WHERE id=? AND estado='marcado'", k.espera_id);
    D.log(user.id, 'lista de espera: vaga voltou a pendente', `paciente=${k.paciente_id} ${k.inicio} estava=${k.direto ? 'atribuída' : 'aceite'} marcação=${m?.id || '—'} reabertos=${reabertos}`);
    return { k, reabertos, desfeita: true };
  });
  let avisado = false;
  if (r.desfeita && r.k.decisao_avisada) {
    const c = D.getConfig();
    avisado = await vagaDizer(r.k.paciente_id, 'Sobre a sua consulta', `Olá {primeiro_nome}, a vaga de ${quandoVaga(r.k.inicio)} na {clinica} ainda não está confirmada: a consulta não ficou marcada. Vamos voltar a contactar em breve.${c.clinica_telefone ? ` Qualquer dúvida, ligue ${c.clinica_telefone}.` : ''}`, user, base);
  }
  return { ok: true, desfeita: !!r.desfeita, reabertos: r.reabertos, avisados: avisado ? 1 : 0, ligar: !!r.desfeita && !avisado, nome: r.k.nome };
}
// GET automacoes/vaga-fila/:aviso → a vaga com a FILA COMPLETA (todos os pedidos, por ordem de chegada, com o estado e quem decidiu) e a lista de
// espera desse médico (quem não pediu esta vaga): a receção pode aceitar qualquer pedido ou dar a vaga a qualquer pessoa da lista.
function vagaFila(aviso) {
  const agoraT = dataHora(new Date());
  const a = get(`SELECT a.id aviso_id, a.medico_id, a.inicio, a.fim, a.criado_em, a.paciente_id, a.marcacao_id, a.ocupada_em, md.nome medico_nome, p.nome ocupada_nome FROM vaga_avisos a
    LEFT JOIN medicos md ON md.id=a.medico_id LEFT JOIN pacientes p ON p.id=a.paciente_id WHERE a.id=?`, aviso);
  if (!a) throw erro(404, 'Vaga não encontrada');
  const passou = a.inicio <= agoraT;
  let pos = 0;
  const pedidos = all(`SELECT k.id, k.paciente_id, k.pedido_estado estado, COALESCE(k.direto,0) direto, k.pedido_em, k.decidido_em, k.recusa_motivo, u.nome decidido_por, p.nome, COALESCE(NULLIF(p.telemovel,''), p.telefone) telemovel, le.preferencia
    FROM vaga_convites k JOIN pacientes p ON p.id=k.paciente_id LEFT JOIN users u ON u.id=k.decidido_por LEFT JOIN lista_espera le ON le.id=k.espera_id
    WHERE k.aviso_id=? AND k.pedido_estado IS NOT NULL ORDER BY COALESCE(k.direto,0), k.pedido_ordem, k.id`, aviso)
    .map(k => ({ ...k, direto: !!k.direto, posicao: k.direto ? null : ++pos, pode_voltar: !passou && (k.estado === 'aceite' || (k.estado === 'recusado' && !a.paciente_id)) }));
  const naFila = new Set(pedidos.map(k => k.paciente_id));
  const espera = all(`SELECT le.id espera_id, le.paciente_id, le.preferencia, le.criado_em desde, le.medico_id, p.nome, p.ativo, COALESCE(NULLIF(p.telemovel,''), p.telefone) telemovel, s.nome servico_nome,
      EXISTS (SELECT 1 FROM vaga_convites k WHERE k.aviso_id=? AND k.paciente_id=p.id AND k.enviado_em IS NOT NULL) avisado,
      (SELECT COUNT(*) FROM marcacoes f LEFT JOIN estados fe ON fe.id=f.estado_id WHERE f.paciente_id=p.id AND f.inicio < ? AND f.fim > ? AND ${ATIVA}) ocupado
    FROM lista_espera le JOIN pacientes p ON p.id=le.paciente_id LEFT JOIN servicos s ON s.id=le.servico_id WHERE le.estado='aguarda' AND (le.medico_id IS NULL OR le.medico_id=?) ORDER BY le.criado_em, le.id`,
  aviso, a.fim, a.inicio, a.medico_id).filter(p => !naFila.has(p.paciente_id)).map(p => {
    const motivo = !p.ativo ? 'ficha inativa' : Number(p.ocupado) ? 'já tem consulta a essa hora' : !serve(p.preferencia, a.inicio) ? `prefere ${p.preferencia}` : null;
    return { espera_id: p.espera_id, paciente_id: p.paciente_id, nome: p.nome, telemovel: p.telemovel, preferencia: p.preferencia, servico_nome: p.servico_nome, desde: p.desde, qualquer_medico: !p.medico_id, avisado: !!p.avisado, serve: !motivo, motivo };
  }).sort((x, y) => (y.serve ? 1 : 0) - (x.serve ? 1 : 0));
  return { aviso_id: a.aviso_id, medico_id: a.medico_id, medico_nome: a.medico_nome, inicio: a.inicio, fim: a.fim, criado_em: a.criado_em, passou, impedimento: a.paciente_id || passou ? null : vagaOcupada(a, agoraT),
    ocupada: a.paciente_id ? { paciente_id: a.paciente_id, nome: a.ocupada_nome, marcacao_id: a.marcacao_id, em: a.ocupada_em } : null,
    avisados: Number(get('SELECT COUNT(*) n FROM vaga_convites WHERE aviso_id=? AND enviado_em IS NOT NULL', aviso).n), pedidos, espera };
}
// vagas que ainda não passaram e foram decididas há pouco (dadas a alguém, ou com pedidos recusados e nenhum por validar): o Início mostra-as
// durante dois dias, para se poder voltar atrás («Voltar para pendente»)
function vagaDecididas() {
  const agora = new Date(), agoraT = dataHora(agora);
  return all(`SELECT a.id aviso_id, a.medico_id, a.inicio, a.fim, md.nome medico_nome, p.nome ocupada_nome, MAX(k.decidido_em) decidido_em, COUNT(*) FILTER (WHERE k.pedido_estado='recusado') recusados
    FROM vaga_avisos a JOIN vaga_convites k ON k.aviso_id=a.id AND k.pedido_estado IN ('aceite','recusado') LEFT JOIN medicos md ON md.id=a.medico_id LEFT JOIN pacientes p ON p.id=a.paciente_id
    WHERE a.inicio > ? AND k.decidido_em >= ? AND NOT EXISTS (SELECT 1 FROM vaga_convites x WHERE x.aviso_id=a.id AND x.pedido_estado='pendente')
    GROUP BY a.id, a.medico_id, a.inicio, a.fim, md.nome, p.nome ORDER BY a.inicio, a.id LIMIT 10`, agoraT, dataHora(menosDias(agora, 2))).map(v => ({ ...v, recusados: Number(v.recusados) }));
}

// página pública da vaga: GET mostra; POST regista o PEDIDO (não marca nada). A fila é por ordem de pedido; quem decide é a receção.
function paginaVaga(req, res, cfg, k, aqui, post) {
  const agoraT = dataHora(new Date());
  const [d, h] = k.inicio.split('T');
  const quando = `<dl><dt>Data</dt><dd>${DIAS[new Date(k.inicio).getDay()]}, ${d.split('-').reverse().join('/')} às ${h}</dd>${k.medico_nome ? `<dt>Com</dt><dd>${escHtml(k.medico_nome)}</dd>` : ''}</dl>`;
  const ola = escHtml(String(k.paciente_nome || '').split(' ')[0]);
  const tel = cfg.clinica_telefone ? `: <b>${escHtml(cfg.clinica_telefone)}</b>` : '';
  if (post) {
    if (!k.pedido_estado && !k.ocupada_por && !vagaOcupada(k, agoraT)) tx(() => {
      run('UPDATE vaga_avisos SET criado_em=criado_em WHERE id=?', k.aviso_id); // prende a vaga: a ordem dos pedidos é a ordem de chegada, sem empates
      if (run(`UPDATE vaga_convites SET pedido_estado='pendente', pedido_em=?, pedido_ordem=(SELECT COALESCE(MAX(x.pedido_ordem),0)+1 FROM vaga_convites x WHERE x.aviso_id=?)
        WHERE id=? AND pedido_estado IS NULL AND EXISTS (SELECT 1 FROM vaga_avisos a WHERE a.id=? AND a.paciente_id IS NULL)`, agoraT, k.aviso_id, k.id, k.aviso_id).changes)
        D.log(null, 'lista de espera: vaga pedida', `paciente=${k.paciente_id} ${k.inicio}`);
    });
    res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end();
  }
  const ocupada = `<h1>Esta vaga já foi ocupada</h1><p class="al">Ficou para outra pessoa.</p><p>Continua na nossa lista de espera: avisamos quando abrir outra vaga.</p>`;
  if (k.pedido_estado === 'aceite') return pagina(res, 200, cfg, `<h1>A vaga é sua</h1><p class="ok">Obrigado, ${ola}. A consulta ficou marcada e confirmada.</p>${quando}<p>Se afinal não puder vir, ligue-nos${tel}.</p>`);
  if (k.pedido_estado === 'recusado') return pagina(res, 200, cfg, `<h1>Desta vez não foi possível</h1><p class="al">${ola}, não conseguimos dar-lhe esta vaga.</p><p>Continua na nossa lista de espera: avisamos quando abrir outra${cfg.clinica_telefone ? `. Se preferir, ligue-nos${tel}` : ''}.</p>`);
  if (k.pedido_estado === 'fechado' || k.ocupada_por || vagaOcupada(k, agoraT)) return pagina(res, 200, cfg, ocupada);
  if (k.pedido_estado === 'pendente') {
    const frente = Number(get("SELECT COUNT(*) n FROM vaga_convites x WHERE x.aviso_id=? AND x.pedido_estado='pendente' AND (x.pedido_ordem < ? OR (x.pedido_ordem = ? AND x.id < ?))", k.aviso_id, k.pedido_ordem, k.pedido_ordem, k.id).n);
    return pagina(res, 200, cfg, `<h1>Pedido recebido</h1>${frente
      ? `<p class="al">${ola}, há ${frente === 1 ? 'um pedido' : frente + ' pedidos'} à frente do seu; avisamos se a vaga ficar disponível.</p>`
      : `<p class="ok">Obrigado, ${ola}. A clínica confirma em breve por SMS/e-mail.</p>`}${quando}<p>A consulta só fica marcada depois de a clínica confirmar. Se afinal não puder vir, ligue-nos${tel}.</p>`);
  }
  return pagina(res, 200, cfg, `<h1>${ola}, quer esta vaga?</h1>${quando}<p>Os pedidos são atendidos por ordem de chegada e a clínica confirma por SMS/e-mail.</p><form method="post" action="${aqui}"><button class="p">Quero esta vaga</button></form>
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
// Todas as avaliações (qualquer nota), da mais recente para a mais antiga, com filtros (nota, médico, período, estado) e páginas de 50.
// O resumo (média, distribuição, por médico) é do período e do médico escolhidos, sem os filtros de nota e de estado, e vem duas vezes:
// todas as respostas e só as aceites pelo administrador.
const ORIGENS = { telefone: 'Telefone', presencial: 'Presencial', google: 'Google', outro: 'Outro' };
const POR_PAGINA = 50;
const estadoAval = l => l.nota == null ? null : l.estado === 'aceite' || l.estado === 'arquivada' ? l.estado : 'por_rever';
const comentarioLimpo = t => String(t || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/^[=+\-@\s]+/, '').trim().slice(0, 1000); // sem começar por = + - @ (a lista exporta-se para folha de cálculo)
const SQL_AVAL = `SELECT a.id, a.pedido_em, a.respondeu_em, a.nota, a.comentario, a.paciente_id, p.nome paciente_nome, a.medico_id, md.nome medico_nome, m.inicio consulta, a.estado, a.revisto_em, ur.nome revisto_por,
    a.origem, ug.nome registado_por FROM avaliacoes a JOIN pacientes p ON p.id=a.paciente_id LEFT JOIN medicos md ON md.id=a.medico_id LEFT JOIN marcacoes m ON m.id=a.marcacao_id
    LEFT JOIN users ur ON ur.id=a.revisto_por LEFT JOIN users ug ON ug.id=a.registado_por`;
function avaliacoesLista(q) {
  const de = /^\d{4}-\d{2}-\d{2}$/.test(q.get('de') || '') ? q.get('de') : '0000', ate = /^\d{4}-\d{2}-\d{2}$/.test(q.get('ate') || '') ? q.get('ate') : '9999';
  const medico = Number(q.get('medico_id')) || null, nota = Number(q.get('nota')) || null, estado = String(q.get('estado') || '');
  const periodo = all(`${SQL_AVAL} WHERE a.pedido_em >= ? AND a.pedido_em < ? ORDER BY COALESCE(a.respondeu_em, '') DESC, a.pedido_em DESC, a.id DESC LIMIT 5000`, de, ate + 'U').map(l => ({ ...l, estado: estadoAval(l) }));
  const base = periodo.filter(l => !medico || l.medico_id === medico);
  const com = base.filter(l => l.nota != null), aceites = com.filter(l => l.estado === 'aceite');
  const media = l => l.length ? Math.round(l.reduce((s, x) => s + x.nota, 0) / l.length * 10) / 10 : null;
  const dist = l => [1, 2, 3, 4, 5].map(n => l.filter(x => x.nota === n).length);
  const medicos = [...new Set(com.map(l => l.medico_nome).filter(Boolean))].map(nome => { const l = com.filter(x => x.medico_nome === nome); return { nome, n: l.length, media: media(l) }; }).sort((a, b) => b.n - a.n);
  const filtradas = base.filter(l => (!nota || l.nota === nota) && (!estado || (estado === 'respondidas' ? l.nota != null : estado === 'sem_resposta' ? l.nota == null : l.estado === estado)));
  const paginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA)), pagina = Math.min(paginas, Math.max(1, Math.round(Number(q.get('pagina'))) || 1));
  const r = regras();
  return { pedidos: base.filter(l => !l.origem).length, respostas: com.length, media: media(com), distribuicao: dist(com), por_medico: medicos,
    aceites: { n: aceites.length, media: media(aceites), distribuicao: dist(aceites) }, por_rever: com.filter(l => l.estado === 'por_rever').length, arquivadas: com.filter(l => l.estado === 'arquivada').length,
    sem_resposta: base.length - com.length, total: filtradas.length, pagina, paginas, por_pagina: POR_PAGINA, linhas: filtradas.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA),
    medicos: [...new Map(periodo.filter(l => l.medico_id).map(l => [l.medico_id, { id: l.medico_id, nome: l.medico_nome }])).values()], origens: ORIGENS,
    ligado: r.avaliacao.ligado, google: !!r.avaliacao.google };
}
// POST automacoes/avaliacoes/:id { estado: 'aceite' | 'arquivada' | 'por_rever' } — só o administrador; fica quem e quando
function avaliacaoRever(id, body, user) {
  const estado = String(body?.estado || '');
  if (!['aceite', 'arquivada', 'por_rever'].includes(estado)) throw erro(400, 'Estado inválido: aceite, arquivada ou por rever');
  const a = get('SELECT id, nota FROM avaliacoes WHERE id=?', id);
  if (!a) throw erro(404, 'Avaliação não encontrada');
  if (a.nota == null) throw erro(409, 'Este pedido ainda não teve resposta: não há nada para aceitar.');
  run('UPDATE avaliacoes SET estado=?, revisto_por=?, revisto_em=? WHERE id=?', estado === 'por_rever' ? null : estado, estado === 'por_rever' ? null : user.id, estado === 'por_rever' ? null : dataHora(new Date()), id);
  D.log(user.id, 'avaliação revista', `id=${id} estado=${estado}`);
  const l = get(`${SQL_AVAL} WHERE a.id=?`, id);
  return { ...l, estado: estadoAval(l) };
}
// POST automacoes/avaliacoes { paciente_id, nota, comentario?, origem, medico_id?, marcacao_id?, data? } — avaliação que chegou por outra via
// (telefone, ao balcão, Google), registada à mão pelo administrador: fica marcada com quem a registou e entra já como aceite.
function avaliacaoRegistar(body, user) {
  const pid = Number(body.paciente_id), nota = Number(body.nota), origem = String(body.origem || '');
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid || 0)) throw erro(400, 'Escolha o paciente');
  if (!Number.isInteger(nota) || nota < 1 || nota > 5) throw erro(400, 'A nota vai de 1 a 5');
  if (!ORIGENS[origem]) throw erro(400, 'Indique como chegou a avaliação: telefone, presencial, Google ou outro');
  const agora = new Date(), data = String(body.data || '');
  if (data && (!/^\d{4}-\d{2}-\d{2}$/.test(data) || Number.isNaN(new Date(data + 'T12:00').getTime()) || data > dataLocal(agora))) throw erro(400, 'Data inválida (não pode ser futura)');
  const quando = data && data !== dataLocal(agora) ? data + 'T12:00' : dataHora(agora);
  let medico = body.medico_id ? Number(body.medico_id) : null, marc = null;
  if (body.marcacao_id) {
    marc = get('SELECT id, medico_id FROM marcacoes WHERE id=? AND paciente_id=?', Number(body.marcacao_id) || 0, pid);
    if (!marc) throw erro(400, 'A consulta indicada não é deste paciente');
    if (get('SELECT 1 FROM avaliacoes WHERE marcacao_id=?', marc.id)) throw erro(409, 'Essa consulta já tem uma avaliação (ou um pedido enviado): registe sem indicar a consulta.');
    medico = medico || marc.medico_id;
  }
  if (medico && !get('SELECT 1 FROM medicos WHERE id=?', medico)) throw erro(400, 'Médico inválido: escolha-o na lista');
  const id = Number(run(`INSERT INTO avaliacoes (paciente_id, marcacao_id, medico_id, token, pedido_em, respondeu_em, nota, comentario, estado, revisto_por, revisto_em, origem, registado_por)
    VALUES (?,?,?,?,?,?,?,?,'aceite',?,?,?,?)`, pid, marc?.id || null, medico, resumo(novoToken()), quando, quando, nota, comentarioLimpo(body.comentario) || null, user.id, dataHora(agora), origem, user.id).lastInsertRowid);
  D.log(user.id, 'avaliação registada à mão', `id=${id} paciente=${pid} nota=${nota} origem=${origem}`);
  const l = get(`${SQL_AVAL} WHERE a.id=?`, id);
  return { ...l, estado: estadoAval(l) };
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
      const t = comentarioLimpo(f.get('comentario')); // texto de quem não tem sessão: 1000 caracteres
      if (t) run('UPDATE avaliacoes SET comentario=? WHERE id=?', t, a.id);
    }
    res.writeHead(303, { Location: aqui, 'Cache-Control': 'no-store' }); return res.end();
  }
  const ola = escHtml(String(a.paciente_nome || '').split(' ')[0]);
  if (a.nota == null) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>${ola}, como correu a sua consulta?</h1><p>Escolha de 1 a 5.</p>
    <form method="post" action="${aqui}"><div class="n">${[1, 2, 3, 4, 5].map(n => `<button name="nota" value="${n}" aria-label="${n} — ${NOTAS[n]}">${n}</button>`).join('')}</div><div class="e"><span>Muito mal</span><span>Muito bem</span></div></form>`);
  // a ligação do Google aparece a TODOS os que respondem, seja qual for a nota (as regras do Google não deixam escolher a quem se pede opinião)
  const noGoogle = frase => google ? `<p>${frase}</p><a class="b" href="${escHtml(google)}" rel="noopener noreferrer">Deixar a minha opinião no Google</a>` : '';
  if (a.nota >= 4) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>Obrigado, ${ola}!</h1><p class="ok">Ficamos contentes por ter corrido ${a.nota === 5 ? 'muito bem' : 'bem'}.</p>${noGoogle('Se tiver um minuto, a sua opinião no Google ajuda outras pessoas a encontrar a clínica.')}`);
  if (!a.comentario) return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>Obrigado pela sinceridade</h1><p>Lamentamos que não tenha corrido como esperava. O que podemos melhorar?</p>
    <form method="post" action="${aqui}"><label for="co">O seu comentário (fica só para a clínica)</label><textarea id="co" name="comentario" maxlength="1000" required></textarea><button class="p">Enviar comentário</button></form>
    ${noGoogle('Se preferir, também pode deixar a sua opinião no Google.')}`);
  return pagina(res, 200, cfg, `${ESTILO_NOTA}<h1>Obrigado, ${ola}</h1><p class="ok">Recebemos o seu comentário. Fica só para a clínica e vamos lê-lo com atenção.</p>${noGoogle('Se quiser, também pode deixar a sua opinião no Google.')}`);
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
    const k = get(`SELECT k.id, k.aviso_id, k.espera_id, k.paciente_id, k.pedido_estado, k.pedido_ordem, a.medico_id, a.inicio, a.fim, a.paciente_id ocupada_por, p.nome paciente_nome, md.nome medico_nome
      FROM vaga_convites k JOIN vaga_avisos a ON a.id=k.aviso_id JOIN pacientes p ON p.id=k.paciente_id LEFT JOIN medicos md ON md.id=a.medico_id WHERE k.token=?`, resumo(m[2]));
    if (!k || k.inicio <= dataHora(agora)) { if (!k) contar(ip); return invalida(); } // expira quando a hora da vaga chega
    return paginaVaga(req, res, cfg, k, aqui, post);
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
  if (r1 === 'vagas' && r2 === 'pedidos' && m === 'GET') return vagaPedidos();
  if (r1 === 'vagas' && m === 'GET') return vagaAvisos(q);
  if ((r1 === 'vaga-aceitar' || r1 === 'vaga-recusar') && m === 'POST' && /^\d+$/.test(r2 || '')) return vagaDecidir(Number(r2), r1 === 'vaga-aceitar', body, user, base);
  if (r1 === 'vaga-fila' && m === 'GET' && /^\d+$/.test(r2 || '')) return vagaFila(Number(r2));
  if (r1 === 'vaga-atribuir' && m === 'POST' && /^\d+$/.test(r2 || '')) return vagaAtribuir(Number(r2), body, user, base);
  if (r1 === 'vaga-pendente' && m === 'POST' && /^\d+$/.test(r2 || '')) return vagaPendente(Number(r2), user, base);
  if (r1 === 'vaga' && m === 'GET') return vagaPrevia(q);
  if (r1 === 'vaga' && m === 'POST') return vagaAvisar(body, user, base);
  if (r1 === 'avaliacoes' && m === 'GET') return avaliacoesLista(q);
  if (r1 === 'avaliacoes' && m === 'POST') { admin(); return /^\d+$/.test(r2 || '') ? avaliacaoRever(Number(r2), body, user) : avaliacaoRegistar(body, user); }
  throw erro(404, 'Rota não encontrada');
}

function ligar(s) { S = s; return module.exports; }
module.exports = { ligar, rota, paginaPublica, automaticos, aproveitar, paraTelefonar, regras, OMISSAO, retornoPassos, avaliacaoPedidos, vagaPedidos, vagaDecididas };
