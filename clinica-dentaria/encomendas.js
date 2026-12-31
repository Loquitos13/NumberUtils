'use strict';
// Encomendas a fornecedores (frente ENTIDADES, ronda 4): dos artigos abaixo do mínimo faz-se uma encomenda; a receção da encomenda dá entrada
// no stock (movimentos_stock, com lote e validade por linha). Também a lista de lotes com a validade a acabar (60 dias).
const D = require('./db');
const { all, get, run, tx } = D;

const erro = (status, msg) => Object.assign(new Error(msg), { status });
const p2 = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const dataOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
const txt = (v, max = 200) => String(v ?? '').trim().slice(0, max) || null;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
// o mesmo sinal das existências (server.js)
const SINAL = "CASE WHEN m.tipo IN ('entrada','ajuste+','transf_entrada') THEN m.qtd WHEN m.tipo IN ('saida','ajuste-','transf_saida') THEN -m.qtd ELSE m.qtd END";
const ESTADOS = { rascunho: 'Rascunho', enviada: 'Enviada', recebida: 'Recebida', anulada: 'Anulada' };
const VALIDADE_DIAS = 60;

// artigos abaixo do mínimo, com o que já vem a caminho (encomendas enviadas) e a quantidade a pedir para chegar ao stock ideal
function sugestao() {
  return all(`SELECT p.id produto_id, p.codigo, p.nome, p.unidade, p.fornecedor, p.stock_min, p.stock_ideal, p.preco_custo,
      COALESCE((SELECT SUM(${SINAL}) FROM movimentos_stock m WHERE m.produto_id=p.id),0) qtd,
      COALESCE((SELECT SUM(l.qtd) FROM encomenda_linhas l JOIN encomendas e ON e.id=l.encomenda_id WHERE l.produto_id=p.id AND e.estado IN ('rascunho','enviada')),0) a_caminho
    FROM produtos p WHERE p.ativo=1 ORDER BY p.fornecedor NULLS LAST, p.nome`)
    .map(p => ({ ...p, qtd: r2(p.qtd), a_caminho: r2(p.a_caminho), pedir: Math.max(0, r2(Math.max(p.stock_ideal || 0, p.stock_min || 0) - p.qtd - p.a_caminho)) }))
    .filter(p => p.qtd < p.stock_min);
}
// lotes com existência e validade até daqui a 60 dias (ou já ultrapassada)
function validades() {
  const lim = D.addDays(hoje(), VALIDADE_DIAS), h = hoje();
  return all(`SELECT p.id produto_id, p.nome, p.unidade, m.lote, m.validade, a.nome armazem, SUM(${SINAL}) qtd FROM movimentos_stock m JOIN produtos p ON p.id=m.produto_id AND p.ativo=1
    LEFT JOIN armazens a ON a.id=m.armazem_id WHERE m.validade IS NOT NULL AND m.validade <= ? GROUP BY p.id, p.nome, p.unidade, m.lote, m.validade, a.nome HAVING SUM(${SINAL}) > 0 ORDER BY m.validade, p.nome`, lim)
    .map(l => ({ ...l, qtd: r2(l.qtd), dias: Math.round((new Date(l.validade + 'T12:00:00Z') - new Date(h + 'T12:00:00Z')) / 864e5) }));
}
const linhasDe = id => all('SELECT l.*, p.nome produto_nome, p.codigo, p.unidade, p.preco_custo FROM encomenda_linhas l JOIN produtos p ON p.id=l.produto_id WHERE l.encomenda_id=? ORDER BY l.id', id);
const vista = e => ({ ...e, estado_nome: ESTADOS[e.estado] || e.estado, numero: 'ENC-' + String(e.id).padStart(4, '0') });
function uma(id) {
  const e = get('SELECT e.*, u.nome user_nome, a.nome armazem_nome FROM encomendas e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN armazens a ON a.id=e.armazem_id WHERE e.id=?', id);
  if (!e) throw erro(404, 'Encomenda não encontrada');
  return { ...vista(e), linhas: linhasDe(id) };
}
function listar() {
  return { encomendas: all(`SELECT e.*, (SELECT COUNT(*) FROM encomenda_linhas l WHERE l.encomenda_id=e.id) n_linhas,
      (SELECT COALESCE(SUM(l.qtd * p.preco_custo),0) FROM encomenda_linhas l JOIN produtos p ON p.id=l.produto_id WHERE l.encomenda_id=e.id) valor
    FROM encomendas e ORDER BY CASE e.estado WHEN 'rascunho' THEN 0 WHEN 'enviada' THEN 1 ELSE 2 END, e.id DESC LIMIT 300`).map(e => ({ ...vista(e), n_linhas: Number(e.n_linhas), valor: r2(e.valor) })),
  sugestao: sugestao(), estados: Object.entries(ESTADOS) };
}
function linhasValidas(b) {
  const ls = (Array.isArray(b.linhas) ? b.linhas : []).map(l => ({ produto_id: Number(l.produto_id), qtd: Number(l.qtd) })).filter(l => l.produto_id && l.qtd > 0);
  if (!ls.length) throw erro(400, 'A encomenda tem de ter pelo menos um artigo com quantidade');
  if (ls.length > 300) throw erro(413, 'Demasiadas linhas');
  for (const l of ls) if (!get('SELECT 1 FROM produtos WHERE id=?', l.produto_id)) throw erro(400, 'Artigo desconhecido');
  return ls;
}
function guardar(id, b, user) {
  if (id && uma(id).estado !== 'rascunho') throw erro(409, 'Só um rascunho se pode alterar');
  const ls = linhasValidas(b);
  return tx(() => {
    if (id) { run('UPDATE encomendas SET fornecedor=?, notas=? WHERE id=?', txt(b.fornecedor, 120), txt(b.notas, 1000), id); run('DELETE FROM encomenda_linhas WHERE encomenda_id=?', id); }
    else id = Number(run("INSERT INTO encomendas (fornecedor, data, notas, user_id) VALUES (?,?,?,?)", txt(b.fornecedor, 120), hoje(), txt(b.notas, 1000), user.id).lastInsertRowid);
    for (const l of ls) run('INSERT INTO encomenda_linhas (encomenda_id, produto_id, qtd) VALUES (?,?,?)', id, l.produto_id, l.qtd);
    D.log(user.id, 'encomenda', `id=${id} guardada (${ls.length} artigos)`);
    return uma(id);
  });
}
function enviar(id, user) {
  const e = uma(id);
  if (e.estado !== 'rascunho') throw erro(409, `A encomenda já está ${e.estado_nome.toLowerCase()}`);
  run("UPDATE encomendas SET estado='enviada', enviada_em=? WHERE id=?", hoje(), id);
  D.log(user.id, 'encomenda', `id=${id} enviada`);
  return uma(id);
}
// POST encomendas/:id/receber { armazem_id, data, linhas: [{ id, qtd_recebida, lote, validade }] } → uma entrada de stock por linha recebida
function receber(id, b, user) {
  const e = uma(id);
  if (e.estado !== 'enviada') throw erro(409, e.estado === 'rascunho' ? 'Marque primeiro a encomenda como enviada ao fornecedor' : `A encomenda já está ${e.estado_nome.toLowerCase()}`);
  const arm = Number(b.armazem_id) || get('SELECT id FROM armazens WHERE ativo=1 ORDER BY id LIMIT 1')?.id;
  if (!arm || !get('SELECT 1 FROM armazens WHERE id=?', arm)) throw erro(400, 'Escolha o armazém onde entra a encomenda');
  const data = b.data || hoje();
  if (!dataOk(data) || data > hoje()) throw erro(400, 'Data de receção inválida');
  const rec = new Map((Array.isArray(b.linhas) ? b.linhas : []).map(l => [Number(l.id), l]));
  return tx(() => {
    let entradas = 0;
    for (const l of e.linhas) {
      const r = rec.get(l.id) || {}, qtd = r.qtd_recebida === '' || r.qtd_recebida == null ? l.qtd : Number(r.qtd_recebida);
      if (!(qtd >= 0)) throw erro(400, `Quantidade recebida inválida em «${l.produto_nome}»`);
      if (r.validade && !dataOk(r.validade)) throw erro(400, `Validade inválida em «${l.produto_nome}»`);
      run('UPDATE encomenda_linhas SET qtd_recebida=?, lote=?, validade=? WHERE id=?', qtd, txt(r.lote, 60), r.validade || null, l.id);
      if (qtd > 0) { run("INSERT INTO movimentos_stock (produto_id, armazem_id, tipo, qtd, lote, validade, data, motivo, user_id) VALUES (?,?,'entrada',?,?,?,?,?,?)",
        l.produto_id, arm, qtd, txt(r.lote, 60), r.validade || null, data, `Encomenda ${e.numero}${e.fornecedor ? ' · ' + e.fornecedor : ''}`, user.id); entradas++; }
    }
    run("UPDATE encomendas SET estado='recebida', recebida_em=?, armazem_id=? WHERE id=?", data, arm, id);
    D.log(user.id, 'encomenda', `id=${id} recebida (${entradas} entradas de stock)`);
    return uma(id);
  });
}
function anular(id, b, user) {
  const e = uma(id), motivo = txt(b.motivo, 300);
  if (e.estado === 'recebida') throw erro(409, 'Uma encomenda recebida não se anula: o stock já entrou. Corrija com um ajuste de inventário.');
  if (e.estado === 'anulada') throw erro(409, 'A encomenda já estava anulada');
  if (!motivo) throw erro(400, 'Indique o motivo');
  run("UPDATE encomendas SET estado='anulada', anulada_motivo=? WHERE id=?", motivo, id);
  D.log(user.id, 'encomenda', `id=${id} anulada: ${motivo}`);
  return uma(id);
}

// router: /api/encomendas/…
function rota(m, [, r1, r2_], body, user) {
  const id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  if (m === 'GET' && !r1) return listar();
  if (m === 'GET' && r1 === 'validades') return { rows: validades(), dias: VALIDADE_DIAS };
  if (m === 'GET' && id && !r2_) return uma(id);
  if (m === 'POST' && !r1) return guardar(null, body, user);
  if (m === 'PUT' && id && !r2_) return guardar(id, body, user);
  if (m === 'POST' && id && r2_ === 'enviar') return enviar(id, user);
  if (m === 'POST' && id && r2_ === 'receber') return receber(id, body, user);
  if (m === 'POST' && id && r2_ === 'anular') return anular(id, body, user);
  throw erro(404, 'Rota não encontrada');
}

module.exports = { rota, sugestao, validades };
