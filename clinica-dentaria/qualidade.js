'use strict';
// Registos de qualidade (frente ENTIDADES, ronda 4; Portaria n.º 99/2024/1): ciclos de esterilização e equipamentos com as suas manutenções,
// calibrações e testes (inclui o registo da prática de radiologia e a sua validade). Nada se apaga: um registo errado anula-se, com motivo,
// e fica à vista riscado. As datas a vencer aparecem no Painel do administrador (painel()).
const D = require('./db');
const { all, get, run } = D;

const erro = (status, msg) => Object.assign(new Error(msg), { status });
const p2 = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const dataOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
const dataHoraOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(s) && dataOk(s.slice(0, 10));
const txt = (v, max = 200) => String(v ?? '').trim().slice(0, max) || null;
const soAdmin = u => { if (u.perfil !== 'admin') throw erro(403, 'Apenas administradores gerem a lista de equipamentos'); };
const dias = d => Math.round((new Date(d + 'T12:00:00Z') - new Date(hoje() + 'T12:00:00Z')) / 864e5);

const TIPOS_EQ = { autoclave: 'Autoclave', rx: 'Radiologia (RX)', compressor: 'Compressor', aspiracao: 'Aspiração', cadeira: 'Cadeira / equipamento dentário', outro: 'Outro' };
const TIPOS_REG = { manutencao: 'Manutenção', calibracao: 'Calibração', teste: 'Teste / verificação' };
const IND = { conforme: 'Conforme', nao_conforme: 'Não conforme', na: 'Não aplicável' };
const AVISO_DIAS = 30;

// ---------- equipamentos ----------
function equipamento(id) {
  const e = get('SELECT * FROM equipamentos WHERE id=?', id);
  if (!e) throw erro(404, 'Equipamento não encontrado');
  return e;
}
// o que vence em cada equipamento: a data "próxima" do último registo (não anulado) de cada tipo, e a validade do registo da prática de RX
function prazos(e, regs) {
  const out = [];
  for (const [t, nome] of Object.entries(TIPOS_REG)) {
    const u = regs.find(r => r.equipamento_id === e.id && r.tipo === t && !r.anulado_em);
    if (u?.proxima) out.push({ que: nome, data: u.proxima, dias: dias(u.proxima) });
  }
  if (e.tipo === 'rx') {
    if (e.rx_registo_validade) out.push({ que: 'Registo da prática de radiologia', data: e.rx_registo_validade, dias: dias(e.rx_registo_validade) });
    else out.push({ que: 'Registo da prática de radiologia', data: null, dias: null, falta: true });
  }
  return out.map(p => ({ ...p, alerta: p.falta || p.dias <= AVISO_DIAS, vencido: !p.falta && p.dias < 0 }));
}
function equipamentos() {
  const regs = all('SELECT * FROM equipamento_registos ORDER BY data DESC, id DESC');
  return all('SELECT * FROM equipamentos ORDER BY ativo DESC, nome').map(e => ({ ...e, tipo_nome: TIPOS_EQ[e.tipo] || e.tipo, prazos: e.ativo ? prazos(e, regs) : [],
    ultimo: regs.find(r => r.equipamento_id === e.id && !r.anulado_em) || null }));
}
function guardarEquipamento(id, b, user) {
  soAdmin(user);
  if (id) equipamento(id);
  const nome = txt(b.nome, 100);
  if (!nome) throw erro(400, 'O equipamento tem de ter nome');
  const tipo = TIPOS_EQ[b.tipo] ? b.tipo : 'outro';
  for (const k of ['rx_registo_data', 'rx_registo_validade']) if (b[k] && !dataOk(b[k])) throw erro(400, 'Data inválida');
  const o = [nome, tipo, txt(b.marca, 80), txt(b.modelo, 80), txt(b.n_serie, 80), txt(b.local, 80), tipo === 'rx' ? b.rx_registo_data || null : null, tipo === 'rx' ? b.rx_registo_validade || null : null,
    txt(b.observacoes, 1000), b.ativo === false || b.ativo === 0 || b.ativo === '0' ? 0 : 1];
  if (id) run('UPDATE equipamentos SET nome=?, tipo=?, marca=?, modelo=?, n_serie=?, local=?, rx_registo_data=?, rx_registo_validade=?, observacoes=?, ativo=? WHERE id=?', ...o, id);
  else id = Number(run('INSERT INTO equipamentos (nome, tipo, marca, modelo, n_serie, local, rx_registo_data, rx_registo_validade, observacoes, ativo) VALUES (?,?,?,?,?,?,?,?,?,?)', ...o).lastInsertRowid);
  D.log(user.id, 'equipamento', `id=${id} ${nome}`);
  return equipamento(id);
}
const registosDe = id => all(`SELECT r.*, u.nome user_nome, a.nome anulado_por_nome FROM equipamento_registos r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN users a ON a.id=r.anulado_por
  WHERE r.equipamento_id=? ORDER BY r.data DESC, r.id DESC LIMIT 500`, id).map(r => ({ ...r, tipo_nome: TIPOS_REG[r.tipo] || r.tipo }));
function novoRegisto(eid, b, user) {
  equipamento(eid);
  if (!TIPOS_REG[b.tipo]) throw erro(400, 'Escolha o tipo: manutenção, calibração ou teste');
  const data = b.data || hoje();
  if (!dataOk(data)) throw erro(400, 'Data inválida');
  if (data > hoje()) throw erro(400, 'A data do registo não pode ser futura (a próxima data vai no campo «Próxima»)');
  if (b.proxima && !dataOk(b.proxima)) throw erro(400, 'Data da próxima intervenção inválida');
  if (b.proxima && b.proxima <= data) throw erro(400, 'A próxima data tem de ser depois da data do registo');
  const id = Number(run('INSERT INTO equipamento_registos (equipamento_id, tipo, data, descricao, resultado, executante, proxima, user_id) VALUES (?,?,?,?,?,?,?,?)',
    eid, b.tipo, data, txt(b.descricao, 1000), txt(b.resultado, 200), txt(b.executante, 120), b.proxima || null, user.id).lastInsertRowid);
  D.log(user.id, 'registo de equipamento', `equipamento=${eid} ${b.tipo} ${data}`);
  return get('SELECT * FROM equipamento_registos WHERE id=?', id);
}

// ---------- ciclos de esterilização ----------
const SQL_CICLO = `SELECT c.*, e.nome equipamento_nome, u.nome user_nome, a.nome anulado_por_nome FROM esterilizacao_ciclos c LEFT JOIN equipamentos e ON e.id=c.equipamento_id
  LEFT JOIN users u ON u.id=c.user_id LEFT JOIN users a ON a.id=c.anulado_por`;
function ciclos(q) {
  const where = [], params = [];
  if (dataOk(q.get('de') || '')) { where.push('c.data >= ?'); params.push(q.get('de')); }
  if (dataOk(q.get('ate') || '')) { where.push('c.data <= ?'); params.push(q.get('ate') + ' 23:59'); }
  if (q.get('equipamento_id')) { where.push('c.equipamento_id=?'); params.push(Number(q.get('equipamento_id'))); }
  const rows = all(`${SQL_CICLO} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.data DESC, c.id DESC LIMIT 500`, ...params);
  // o n.º seguinte de cada autoclave: o último ciclo numérico mais um
  const seguinte = {};
  for (const r of all("SELECT equipamento_id, MAX(CASE WHEN numero_ciclo ~ '^[0-9]{1,9}$' THEN numero_ciclo::int END) n FROM esterilizacao_ciclos WHERE anulado_em IS NULL GROUP BY equipamento_id")) if (r.n != null) seguinte[r.equipamento_id ?? 0] = Number(r.n) + 1;
  return { rows, seguinte, indicadores: Object.entries(IND), autoclaves: all("SELECT id, nome FROM equipamentos WHERE ativo=1 AND tipo='autoclave' ORDER BY nome") };
}
function novoCiclo(b, user) {
  const agora = new Date(), data = String(b.data || `${hoje()} ${p2(agora.getHours())}:${p2(agora.getMinutes())}`).replace('T', ' ');
  if (!dataHoraOk(data)) throw erro(400, 'Indique a data e a hora do ciclo');
  if (data.slice(0, 10) > hoje()) throw erro(400, 'A data do ciclo não pode ser futura');
  const eid = Number(b.equipamento_id) || null;
  if (!eid || !get('SELECT 1 FROM equipamentos WHERE id=?', eid)) throw erro(400, 'Escolha o autoclave');
  const num = txt(b.numero_ciclo, 30), operador = txt(b.operador, 80) || user.nome;
  if (!num) throw erro(400, 'Indique o n.º do ciclo');
  const ind = k => IND[b[k]] ? b[k] : 'na';
  const i = [ind('ind_fisico'), ind('ind_quimico'), ind('ind_biologico')];
  if (i.every(x => x === 'na')) throw erro(400, 'Registe o resultado de pelo menos um indicador');
  const resultado = i.includes('nao_conforme') ? 'nao_conforme' : 'conforme';
  if (resultado === 'nao_conforme' && !txt(b.observacoes)) throw erro(400, 'Ciclo não conforme: escreva nas observações o que foi feito com a carga');
  if (get('SELECT 1 FROM esterilizacao_ciclos WHERE equipamento_id=? AND numero_ciclo=? AND anulado_em IS NULL', eid, num)) throw erro(409, `Já existe o ciclo n.º ${num} neste autoclave`);
  const id = Number(run('INSERT INTO esterilizacao_ciclos (data, equipamento_id, numero_ciclo, tipo, ind_fisico, ind_quimico, ind_biologico, resultado, operador, observacoes, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    data, eid, num, txt(b.tipo, 60), ...i, resultado, operador, txt(b.observacoes, 1000), user.id).lastInsertRowid);
  D.log(user.id, 'ciclo de esterilização', `n.º ${num} ${resultado}`);
  return get(`${SQL_CICLO} WHERE c.id=?`, id);
}
// anular (nunca apagar): quem registou ou um administrador, sempre com motivo
function anular(tabela, id, b, user, nome) {
  const r = get(`SELECT * FROM ${tabela} WHERE id=?`, id);
  if (!r) throw erro(404, `${nome} não encontrado`);
  if (r.anulado_em) throw erro(409, 'Este registo já estava anulado');
  if (user.perfil !== 'admin' && r.user_id !== user.id) throw erro(403, 'Só quem fez o registo ou um administrador o pode anular');
  const motivo = txt(b.motivo, 300);
  if (!motivo) throw erro(400, 'Indique o motivo da anulação');
  run(`UPDATE ${tabela} SET anulado_em=substr(agora(),1,16), anulado_por=?, anulado_motivo=? WHERE id=?`, user.id, motivo, id);
  D.log(user.id, 'anular registo de qualidade', `${tabela} id=${id}: ${motivo}`);
  return get(`SELECT * FROM ${tabela} WHERE id=?`, id);
}

// ---------- alertas (Painel do administrador e topo do ecrã) ----------
function alertas() {
  const out = [];
  for (const e of equipamentos()) for (const p of e.prazos) if (p.alerta) out.push({ equipamento_id: e.id, equipamento: e.nome, ...p });
  return out.sort((a, b) => (a.dias ?? -9999) - (b.dias ?? -9999));
}
function painel() {
  const a = alertas();
  const nc = Number(get("SELECT COUNT(*) n FROM esterilizacao_ciclos WHERE anulado_em IS NULL AND resultado='nao_conforme' AND data >= ?", D.addDays(hoje(), -30)).n);
  const ultimo = get('SELECT MAX(data) d FROM esterilizacao_ciclos WHERE anulado_em IS NULL').d;
  return { equipamentos: Number(get('SELECT COUNT(*) n FROM equipamentos WHERE ativo=1').n), vencidos: a.filter(x => x.vencido || x.falta).length, a_vencer: a.filter(x => !x.vencido && !x.falta).length,
    alertas: a.slice(0, 6), nao_conformes_30d: nc, ultimo_ciclo: ultimo || null };
}

// router: /api/qualidade/…
function rota(m, [, r1, r2_, r3], q, body, user) {
  const id = /^\d+$/.test(r2_ || '') ? Number(r2_) : null;
  if (m === 'GET' && !r1) return { equipamentos: equipamentos(), alertas: alertas(), tipos_equipamento: Object.entries(TIPOS_EQ), tipos_registo: Object.entries(TIPOS_REG), aviso_dias: AVISO_DIAS };
  if (r1 === 'ciclos') {
    if (m === 'GET' && !r2_) return ciclos(q);
    if (m === 'POST' && !r2_) return novoCiclo(body, user);
    if (m === 'POST' && id && r3 === 'anular') return anular('esterilizacao_ciclos', id, body, user, 'Ciclo');
  }
  if (r1 === 'equipamentos') {
    if (m === 'POST' && !r2_) return guardarEquipamento(null, body, user);
    if (m === 'PUT' && id && !r3) return guardarEquipamento(id, body, user);
    if (m === 'GET' && id && r3 === 'registos') return { equipamento: equipamento(id), registos: registosDe(id) };
    if (m === 'POST' && id && r3 === 'registos') return novoRegisto(id, body, user);
  }
  if (r1 === 'registos' && m === 'POST' && id && r3 === 'anular') return anular('equipamento_registos', id, body, user, 'Registo');
  throw erro(404, 'Rota não encontrada');
}

module.exports = { rota, painel, alertas, TIPOS_EQ, TIPOS_REG };
