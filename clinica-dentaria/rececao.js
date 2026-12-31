'use strict';
// Receção: o percurso do paciente no dia (chegou → em gabinete → a sair → concluída, com as horas), a sala de espera,
// a lista de saída, o que ficou por fazer do último dia de trabalho e as tarefas da equipa.
// Os estados são os da tabela `estados` (Presente = chegou, Em consulta = em gabinete, Concluída); "a sair" não é um estado novo:
// é a consulta que o médico já deu por terminada (saida_em, ou o fecho clínico da cobrança) e que a receção ainda não fechou.
const D = require('./db');
const { all, get, run } = D;

let S; // do servidor: soMeus, exigirPaciente, restrito, cobrancas (ids de marcações → Map id → estado da cobrança)
function ligar(s) { S = s; return module.exports; }

const erro = (status, msg) => Object.assign(new Error(msg), { status });
const p2 = n => String(n).padStart(2, '0');
const dia = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const agora = () => { const d = new Date(); return `${dia(d)} ${p2(d.getHours())}:${p2(d.getMinutes())}`; }; // hora de Lisboa (TZ em db.js)
const PERFIS = ['admin', 'rececao', 'medico', 'assistente'];
const gestao = u => ['admin', 'rececao'].includes(u.perfil);
const SEM_EFEITO = "(SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS'))";
// consulta com nota clínica: uma nota ligada à marcação, ou uma nota do paciente escrita no dia da consulta (as da ficha não trazem a marcação)
const SEM_NOTA = "NOT EXISTS (SELECT 1 FROM notas_clinicas n WHERE n.marcacao_id=m.id OR (n.paciente_id=m.paciente_id AND substr(n.data,1,10)=substr(m.inicio,1,10)))";
const SEM_FUTURA = `NOT EXISTS (SELECT 1 FROM marcacoes f WHERE f.paciente_id=m.paciente_id AND f.inicio > ? AND f.estado_id NOT IN ${SEM_EFEITO})`;
const dispensas = m => String(m.saida_dispensas || '').split(',').filter(Boolean);

// ---------- horas de cada passagem ----------
// chamado ao guardar uma marcação (server.js): `o` leva o que vai ser gravado. Voltar atrás (para Marcada, Faltou, Desmarcada) apaga as horas.
function carimbar(atual, o) {
  if (!o.estado_id || Number(o.estado_id) === Number(atual.estado_id)) return;
  const e = get('SELECT nome, categoria FROM estados WHERE id=?', o.estado_id);
  if (!e) return;
  const t = agora();
  if (e.categoria === 'REALIZADAS') o.concluida_em = atual.concluida_em || t;
  else if (e.nome === 'Em consulta') Object.assign(o, { chegou_em: atual.chegou_em || t, gabinete_em: atual.gabinete_em || t, concluida_em: null });
  else if (e.nome === 'Presente') Object.assign(o, { chegou_em: atual.chegou_em || t, gabinete_em: null, saida_em: null, concluida_em: null });
  else Object.assign(o, { chegou_em: null, gabinete_em: null, saida_em: null, concluida_em: null });
}

// fase do percurso, a partir do estado e das horas
function faseDe(m) {
  if (m.estado_categoria === 'REALIZADAS') return 'concluida';
  if (m.estado_categoria !== 'OUTRAS') return null;
  if ((m.saida_em || m.fecho_clinico) && ['Presente', 'Em consulta'].includes(m.estado_nome)) return 'a_sair';
  if (m.estado_nome === 'Em consulta') return 'gabinete';
  if (m.estado_nome === 'Presente') return 'chegou';
  return 'marcada';
}

// acrescenta a cada marcação da agenda: fase, hora de conclusão (a cobrança conclui sem passar por carimbar: vale a última alteração) e nota em falta
function anotar(rows) {
  const feitas = [];
  for (const m of rows) {
    m.fase = faseDe(m);
    if (m.fase === 'a_sair' && !m.saida_em) m.saida_em = String(m.fecho_clinico).replace('T', ' ');
    if (m.fase !== 'concluida') continue;
    if (!m.concluida_em) m.concluida_em = m.alterado_em || null;
    if (!dispensas(m).includes('nota')) feitas.push(Number(m.id));
  }
  if (!feitas.length) return rows;
  const sem = new Set(all(`SELECT m.id FROM marcacoes m WHERE m.id IN (${feitas.join(',')}) AND ${SEM_NOTA}`).map(r => r.id));
  for (const m of rows) if (sem.has(m.id)) m.sem_nota = 1;
  return rows;
}

// ---------- sala de espera ----------
const HOJE_SQL = `SELECT m.id, m.paciente_id, m.medico_id, m.inicio, m.fim, m.chegou_em, m.gabinete_em, m.saida_em, m.fecho_clinico, p.nome paciente_nome,
  md.nome medico_nome, md.cor medico_cor, g.nome gabinete_nome, s.nome servico_nome, e.nome estado_nome, e.categoria estado_categoria
  FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN gabinetes g ON g.id=m.gabinete_id
  LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id`;
// quem está na clínica agora. O médico só recebe as suas consultas, e só de pacientes que lhe estão atribuídos.
function naClinica(user) {
  const d = dia(), where = ['m.inicio >= ?', 'm.inicio < ?', "e.nome IN ('Presente','Em consulta')"], params = [d, d + 'U'];
  if (S.restrito(user)) { where.push('m.medico_id = ?'); params.push(user.medico_id ?? -1); }
  S.soMeus(user, 'm.paciente_id', where, params);
  const rows = all(`${HOJE_SQL} WHERE ${where.join(' AND ')} ORDER BY COALESCE(m.chegou_em, m.inicio), m.id`, ...params);
  const de = f => rows.filter(m => (m.fase = faseDe(m)) === f).map(m => ({ id: m.id, paciente_id: m.paciente_id, paciente_nome: m.paciente_nome, medico_id: m.medico_id, medico_nome: m.medico_nome,
    medico_cor: m.medico_cor, gabinete_nome: m.gabinete_nome, servico_nome: m.servico_nome, inicio: m.inicio, chegou_em: m.chegou_em, gabinete_em: m.gabinete_em,
    saida_em: m.saida_em || (m.fecho_clinico ? String(m.fecho_clinico).replace('T', ' ') : null), fase: f }));
  return { espera: de('chegou'), gabinete: de('gabinete'), a_sair: de('a_sair') };
}

// a marcação de um pedido: 404 se não existe; o médico só chega às dos pacientes que lhe estão atribuídos
function marcacaoDe(user, mid) {
  const m = get('SELECT m.*, e.nome estado_nome, e.categoria estado_categoria FROM marcacoes m LEFT JOIN estados e ON e.id=m.estado_id WHERE m.id=?', mid);
  if (!m) throw erro(404, 'Marcação não encontrada');
  if (S.restrito(user)) S.exigirPaciente(user, m.paciente_id);
  return m;
}

// o médico (ou a assistente) deu a consulta por terminada: o paciente vai a caminho da receção
function sair(user, mid) {
  const m = marcacaoDe(user, mid);
  if (!['chegou', 'gabinete', 'a_sair'].includes(faseDe(m))) throw erro(409, 'Só uma consulta com o paciente na clínica pode passar a "a sair".');
  const t = agora();
  run('UPDATE marcacoes SET saida_em=COALESCE(saida_em, ?), chegou_em=COALESCE(chegou_em, ?), gabinete_em=COALESCE(gabinete_em, ?) WHERE id=?', t, t, t, mid);
  D.log(user.id, 'consulta a sair', `id=${mid}`);
  return { ok: true, saida_em: get('SELECT saida_em FROM marcacoes WHERE id=?', mid).saida_em };
}

// ---------- lista de saída ----------
const LINHAS = ['proxima', 'cobrar', 'contactos', 'nota'];
function saida(user, mid) {
  const m = marcacaoDe(user, mid), fora = dispensas(m);
  const p = get('SELECT id, nome, telemovel, email FROM pacientes WHERE id=?', m.paciente_id);
  const linhas = [];
  const viva = !['INATIVAS', 'FALTAS'].includes(m.estado_categoria);
  const n = agora().replace(' ', 'T');
  if (viva && !fora.includes('proxima') && !get(`SELECT 1 FROM marcacoes f WHERE f.paciente_id=? AND f.id<>? AND f.inicio > ? AND f.estado_id NOT IN ${SEM_EFEITO}`, p.id, mid, n)) linhas.push({ tipo: 'proxima' });
  const cob = viva ? S.cobrancas([mid]).get(mid) : null;
  if (cob && cob.estado === 'por_cobrar' && !fora.includes('cobrar')) linhas.push({ tipo: 'cobrar', valor: cob.a_pagar ?? cob.valor ?? 0 });
  const falta = ['telemovel', 'email'].filter(k => !String(p[k] || '').trim());
  if (falta.length && !fora.includes('contactos')) linhas.push({ tipo: 'contactos', falta, telemovel: p.telemovel || '', email: p.email || '' });
  if (viva && !fora.includes('nota') && get(`SELECT 1 FROM marcacoes m WHERE m.id=? AND ${SEM_NOTA}`, mid)) linhas.push({ tipo: 'nota', medico_id: m.medico_id });
  return { marcacao_id: m.id, paciente_id: p.id, paciente_nome: p.nome, medico_id: m.medico_id, inicio: m.inicio, linhas };
}
function dispensar(user, mid, linha) {
  const m = marcacaoDe(user, mid);
  if (!LINHAS.includes(linha)) throw erro(400, 'Linha desconhecida');
  const d = [...new Set([...dispensas(m), linha])];
  run('UPDATE marcacoes SET saida_dispensas=? WHERE id=?', d.join(','), mid);
  D.log(user.id, 'lista de saída: dispensar', `id=${mid} linha=${linha}`);
  return saida(user, mid);
}

// ---------- o que ficou por fazer no último dia de trabalho ----------
// último dia antes de hoje com consultas (até 10 dias atrás): fins de semana, feriados e férias saltam-se sozinhos
function ultimoDia() {
  const d = dia();
  return get(`SELECT substr(MAX(m.inicio),1,10) d FROM marcacoes m WHERE m.inicio < ? AND m.inicio >= ? AND m.estado_id NOT IN ${SEM_EFEITO}`, d, D.addDays(d, -10))?.d || null;
}
function ontem(user) {
  if (!gestao(user)) throw erro(403, 'Esta lista é da receção e do administrador');
  const d = ultimoDia(), n = agora().replace(' ', 'T');
  const r = { dia: d, ontem: d === D.addDays(dia(), -1), sem_proxima: [], orcamentos: [], sem_nota: [], por_cobrar: [] };
  // orçamentos aceites com atos ainda por fazer e sem nenhuma marcação futura (os dos últimos 90 dias: os mais antigos já não são "de ontem")
  r.orcamentos = all(`SELECT o.id, o.numero, o.data, o.total, o.paciente_id, p.nome paciente_nome, p.telemovel FROM orcamentos o JOIN pacientes p ON p.id=o.paciente_id
    WHERE o.estado='aceite' AND o.data >= ? AND EXISTS (SELECT 1 FROM tratamentos t WHERE t.orcamento_id=o.id AND t.estado='planeado')
    AND NOT EXISTS (SELECT 1 FROM marcacoes f WHERE f.paciente_id=o.paciente_id AND f.inicio > ? AND f.estado_id NOT IN ${SEM_EFEITO}) ORDER BY o.data DESC, o.id DESC`, D.addDays(dia(), -90), n);
  if (!d) return r;
  const base = `SELECT m.id marcacao_id, m.inicio, m.medico_id, m.paciente_id, m.saida_dispensas, p.nome paciente_nome, p.telemovel, md.nome medico_nome
    FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id JOIN estados e ON e.id=m.estado_id
    WHERE m.inicio >= ? AND m.inicio < ? AND e.categoria='REALIZADAS'`;
  const limpa = rows => rows.map(({ saida_dispensas, ...x }) => x);
  const vistos = new Set(); // um paciente com duas consultas no dia conta uma vez
  r.sem_proxima = limpa(all(`${base} AND ${SEM_FUTURA} ORDER BY m.inicio, m.id`, d, d + 'U', n).filter(m => !dispensas(m).includes('proxima') && !vistos.has(m.paciente_id) && vistos.add(m.paciente_id)));
  r.sem_nota = limpa(all(`${base} AND ${SEM_NOTA} ORDER BY m.inicio, m.id`, d, d + 'U').filter(m => !dispensas(m).includes('nota')));
  // consultas desse dia que ficaram por cobrar (o médico fechou a parte clínica, ou há atos feitos sem fatura)
  const doDia = all(`SELECT m.id marcacao_id, m.inicio, m.medico_id, m.paciente_id, p.nome paciente_nome, md.nome medico_nome FROM marcacoes m JOIN pacientes p ON p.id=m.paciente_id
      LEFT JOIN medicos md ON md.id=m.medico_id WHERE m.inicio >= ? AND m.inicio < ? AND m.estado_id NOT IN ${SEM_EFEITO} ORDER BY m.inicio, m.id`, d, d + 'U');
  const cob = S.cobrancas(doDia.map(m => m.marcacao_id));
  for (const m of doDia) { const c = cob.get(m.marcacao_id); if (c && c.estado === 'por_cobrar') r.por_cobrar.push({ ...m, valor: c.a_pagar ?? c.valor ?? 0 }); }
  return r;
}

// ---------- tarefas da equipa ----------
const TAREFA_SQL = `SELECT t.*, p.nome paciente_nome, u.nome para_nome, c.nome criado_nome FROM tarefas t LEFT JOIN pacientes p ON p.id=t.paciente_id
  LEFT JOIN users u ON u.id=t.para_user_id LEFT JOIN users c ON c.id=t.criado_por`;
// cada um vê as que são para si, para o seu perfil, para toda a equipa, e as que criou; o administrador vê todas
function vejo(user, where, params) {
  if (user.perfil === 'admin') return;
  where.push('(t.para_user_id = ? OR t.para_perfil = ? OR t.criado_por = ? OR (t.para_user_id IS NULL AND t.para_perfil IS NULL))');
  params.push(user.id, user.perfil, user.id);
}
// tarefa de um paciente que não está atribuído ao médico: o texto fica (é para ele), o paciente não
function tapar(user, rows) {
  if (!S.restrito(user)) return rows;
  const meus = new Set(all('SELECT paciente_id FROM pacientes_medicos WHERE medico_id=?', user.medico_id ?? -1).map(r => r.paciente_id));
  for (const t of rows) if (t.paciente_id && !meus.has(t.paciente_id)) Object.assign(t, { paciente_id: null, paciente_nome: null, marcacao_id: null, nao_atribuido: 1 });
  return rows;
}
function tarefas(user, q) {
  const where = [], params = [], estado = q.get('estado') || 'abertas';
  if (estado === 'abertas') where.push('t.feita_em IS NULL'); else if (estado === 'feitas') where.push('t.feita_em IS NOT NULL');
  if (q.get('paciente_id')) { where.push('t.paciente_id = ?'); params.push(Number(q.get('paciente_id'))); }
  vejo(user, where, params);
  return tapar(user, all(`${TAREFA_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (t.feita_em IS NOT NULL), (t.limite IS NULL), t.limite, t.id DESC LIMIT 300`, ...params));
}
function contarTarefas(user) {
  const where = ['t.feita_em IS NULL'], params = [];
  vejo(user, where, params);
  const r = get(`SELECT COUNT(*) n, COUNT(*) FILTER (WHERE t.limite < ?) atrasadas FROM tarefas t WHERE ${where.join(' AND ')}`, dia(), ...params);
  return { abertas: Number(r.n), atrasadas: Number(r.atrasadas) };
}
function tarefaDe(user, id) {
  const where = ['t.id = ?'], params = [id];
  vejo(user, where, params);
  const t = get(`${TAREFA_SQL} WHERE ${where.join(' AND ')}`, ...params);
  if (!t) throw erro(404, 'Tarefa não encontrada');
  return t;
}
function campos(body, atual = {}) {
  const o = {};
  if ('texto' in body || !atual.id) {
    o.texto = String(body.texto || '').trim().slice(0, 500);
    if (!o.texto) throw erro(400, 'Escreva o que é para fazer');
  }
  if ('para' in body || !atual.id) { // para: '' (toda a equipa), 'perfil:<perfil>' ou 'user:<id>'
    const [tipo, v] = String(body.para || '').split(':');
    o.para_user_id = null; o.para_perfil = null;
    if (tipo === 'perfil') { if (!PERFIS.includes(v)) throw erro(400, 'Perfil desconhecido'); o.para_perfil = v; }
    else if (tipo === 'user') { if (!get('SELECT 1 FROM users WHERE id=? AND ativo=1', Number(v) || 0)) throw erro(400, 'Essa pessoa não existe ou está inativa'); o.para_user_id = Number(v); }
    else if (tipo) throw erro(400, 'Escolha para quem é a tarefa');
  }
  if ('limite' in body) {
    o.limite = body.limite || null;
    if (o.limite && !(/^\d{4}-\d{2}-\d{2}$/.test(o.limite) && !Number.isNaN(Date.parse(o.limite)))) throw erro(400, 'Data-limite inválida');
  }
  if ('paciente_id' in body) {
    o.paciente_id = body.paciente_id ? Number(body.paciente_id) : null;
    if (o.paciente_id && !get('SELECT 1 FROM pacientes WHERE id=?', o.paciente_id)) throw erro(400, 'Paciente não encontrado');
  }
  if (!atual.id && body.marcacao_id) {
    const m = get('SELECT paciente_id FROM marcacoes WHERE id=?', Number(body.marcacao_id) || 0);
    if (m) { o.marcacao_id = Number(body.marcacao_id); o.paciente_id = o.paciente_id || m.paciente_id; }
  }
  return o;
}
const gravar = (tabela, o, id) => {
  const k = Object.keys(o);
  if (id) { if (k.length) run(`UPDATE ${tabela} SET ${k.map(c => c + '=?').join(', ')} WHERE id=?`, ...k.map(c => o[c]), id); return id; }
  return Number(run(`INSERT INTO ${tabela} (${k.join(', ')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map(c => o[c])).lastInsertRowid);
};
function equipa() {
  return all("SELECT id, nome, perfil, medico_id FROM users WHERE ativo=1 ORDER BY nome, id");
}

// ---------- rotas: /api/rececao/… ----------
function rota(m, [, r1, r2, r3], body, user, q) {
  const id = /^\d+$/.test(r2 || '') ? Number(r2) : null;
  switch (r1) {
    case 'resumo': if (m === 'GET') return { ...naClinica(user), tarefas: contarTarefas(user) }; break;
    case 'equipa': if (m === 'GET') return equipa(); break;
    case 'ontem': if (m === 'GET') return ontem(user); break;
    case 'marcacoes': if (m === 'POST' && id && r3 === 'sair') return sair(user, id); break;
    case 'saida':
      if (m === 'GET' && id && !r3) return saida(user, id);
      if (m === 'POST' && id && r3 === 'dispensar') return dispensar(user, id, String(body.linha || ''));
      break;
    case 'tarefas': {
      if (m === 'GET' && !r2) return tarefas(user, q);
      if (m === 'POST' && !r2) {
        const o = campos(body);
        const nid = gravar('tarefas', { ...o, criado_por: user.id });
        D.log(user.id, 'criar tarefa', `id=${nid}${o.paciente_id ? ' paciente=' + o.paciente_id : ''}`);
        return tapar(user, [get(`${TAREFA_SQL} WHERE t.id=?`, nid)])[0];
      }
      if (m === 'PUT' && id) {
        const t = tarefaDe(user, id), o = campos(body, t);
        if ('feita' in body) Object.assign(o, body.feita ? { feita_em: t.feita_em || agora(), feita_por: t.feita_por || user.id } : { feita_em: null, feita_por: null });
        gravar('tarefas', o, id);
        D.log(user.id, 'feita' in body ? (body.feita ? 'tarefa feita' : 'tarefa reaberta') : 'editar tarefa', `id=${id}`);
        return tapar(user, [get(`${TAREFA_SQL} WHERE t.id=?`, id)])[0];
      }
      if (m === 'DELETE' && id) {
        const t = tarefaDe(user, id);
        if (user.perfil !== 'admin' && t.criado_por !== user.id) throw erro(403, 'Só quem criou a tarefa (ou um administrador) a pode apagar. Pode marcá-la como feita.');
        run('DELETE FROM tarefas WHERE id=?', id);
        D.log(user.id, 'apagar tarefa', `id=${id}`);
        return { ok: true };
      }
      break;
    }
  }
  throw erro(404, 'Não encontrado');
}

module.exports = { ligar, rota, carimbar, anotar, faseDe };
