'use strict';
// Cobrança da consulta (docs/spec-faturacao-certificada.md §7): cada consulta termina com pagamento, oferta ou "sem cobrança" com motivo.
// Decide o documento (FR / FT + RG / FT / nenhum) e chama FISCAL.emitir dentro de uma transação; a emissão em si é do núcleo fiscal.
const D = require('./db');
const FISCAL = require('./fiscal');
const { all, get, run } = D;
const { r2 } = FISCAL;

let S; // costuras do server.js: linhaFiscal, docComLinhas, feriadosAno, soMeus
const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status, codigo });
const dec = n => (Number(n) || 0).toFixed(2).replace('.', ',');
const p2 = n => String(n).padStart(2, '0');
const hoje = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const agora = (d = new Date()) => `${hoje(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; // como o system_entry_date dos documentos
const MOTIVOS = { promocao: 'Promoção', cortesia: 'Cortesia', garantia: 'Garantia', outro: 'Outro' };
// oferta_motivo como fica gravado (atos e linhas de documento): "chave" ou "chave: texto". Só estas duas funções conhecem o formato.
const ofertaCompor = (chave, texto) => texto ? `${chave}: ${texto}` : chave;
function ofertaDecompor(s) {
  const [chave, ...t] = String(s || '').split(': ');
  return { chave, texto: t.join(': '), rotulo: MOTIVOS[chave] || chave };
}
// data a partir da qual a cobrança é obrigatória (config cobranca_desde, posta no 1.º arranque com cobrança): o que é anterior não conta como "por cobrar"
const desde = () => D.getConfig().cobranca_desde || '';
const ADIANT = 'ADIANT'; // código de produto da linha de adiantamento (no SAF-T: ProductType "O")
const DESC_ADIANT = 'Adiantamento por conta de tratamento';

// dias úteis depois de `de` até `ate` (inclusive): sem sábados, domingos nem feriados. Função pura.
function diasUteis(de, ate, feriados = new Set()) {
  let n = 0;
  const d = new Date(de + 'T12:00:00Z'), fim = new Date(ate + 'T12:00:00Z');
  for (d.setUTCDate(d.getUTCDate() + 1); d <= fim; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() % 6 && !feriados.has(d.toISOString().slice(0, 10))) n++;
  }
  return n;
}

// atos com o serviço, o desconto da entidade do paciente e o documento ativo (anulados e formação não contam)
const SQL_T = `SELECT t.*, s.nome sv_nome, s.preco sv_preco, s.iva sv_iva, s.iva_id sv_iva_id, md.nome medico_nome, p.nome paciente_nome, e.desconto_pct ent_desc,
  d.id doc_id, d.numero doc_numero, d.tipo doc_tipo, d.total doc_total,
  COALESCE((SELECT SUM(valor) FROM pagamentos pg WHERE pg.documento_id=d.id AND pg.estado='ativo'),0) doc_pago,
  COALESCE((SELECT SUM(total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) doc_nc
  FROM tratamentos t JOIN pacientes p ON p.id=t.paciente_id LEFT JOIN entidades e ON e.id=p.entidade_id LEFT JOIN servicos s ON s.id=t.servico_id
  LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' AND d.formacao=0`;
const porCobrar = t => !t.doc_id && !t.oferta_motivo;
const pendente = (t, de = desde()) => porCobrar(t) && (!t.data || t.data >= de); // os atos anteriores a cobranca_desde cobram-se se se quiser, mas não ficam pendentes
const emDivida = t => t.doc_id ? r2(t.doc_total - t.doc_pago - t.doc_nc) : 0;

// Linha de cobrança de um ato: preço do ato (o da tabela à data em que foi registado; sem preço → tabela de hoje),
// desconto do ato ou, não havendo, o da entidade do paciente; IVA/isenção do serviço.
function linhaDe(t) {
  const doServico = t.servico_id && !t.iva_id && !(t.iva > 0);
  return { ...S.linhaFiscal({ descricao: t.descricao || t.sv_nome, dente: t.dente, servico_id: t.servico_id, tratamento_id: t.id, qtd: 1,
    preco: t.preco > 0 ? t.preco : t.sv_preco || 0, desconto_pct: t.desconto_pct > 0 ? t.desconto_pct : t.ent_desc || 0,
    iva: doServico ? t.sv_iva : t.iva, iva_id: doServico ? t.sv_iva_id : t.iva_id }), oferta_motivo: t.oferta_motivo || null, data: t.data };
}
// consulta sem atos: o serviço da marcação ao preço de tabela
function proposta(servicoId, pid) {
  const s = get('SELECT * FROM servicos WHERE id=?', servicoId);
  if (!s) return null;
  const ent = get('SELECT e.desconto_pct FROM pacientes p JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?', pid);
  return { ...S.linhaFiscal({ descricao: s.nome, servico_id: s.id, qtd: 1, preco: s.preco, desconto_pct: ent?.desconto_pct || 0, iva: s.iva, iva_id: s.iva_id }),
    tratamento_id: null, oferta_motivo: null, proposta: true };
}

// estado da cobrança de uma marcação a partir dos atos feitos nela
function estadoDe(m, feitos, de = desde()) {
  if (feitos.some(t => pendente(t, de))) return 'por_cobrar';
  if (!feitos.length) return m.sem_cobranca ? 'sem_cobranca' : m.fecho_clinico && String(m.inicio || '9') >= de ? 'por_cobrar' : 'sem_atos';
  if (feitos.some(porCobrar)) return 'sem_atos'; // só atos anteriores a cobranca_desde: nem pendente nem cobrada
  if (feitos.every(t => t.oferta_motivo)) return 'oferta';
  return feitos.some(t => emDivida(t) > 0.004) ? 'parcial' : 'cobrada';
}
// junta a cada marcação { cobranca: { estado, valor } } (valor: o que falta cobrar) — agenda, Início, consulta
function estados(rows) {
  if (!rows.length) return rows;
  const porMarc = new Map(), de = desde();
  for (const t of all(`${SQL_T} WHERE t.estado='realizado' AND t.marcacao_id IN (${rows.map(r => Number(r.id) || 0).join(',')})`)) {
    if (!porMarc.has(t.marcacao_id)) porMarc.set(t.marcacao_id, []);
    porMarc.get(t.marcacao_id).push(t);
  }
  for (const m of rows) {
    const feitos = porMarc.get(m.id) || [], estado = estadoDe(m, feitos, de);
    const valor = estado !== 'por_cobrar' ? 0 : feitos.length ? feitos.filter(porCobrar).reduce((a, t) => a + linhaDe(t).total, 0) : proposta(m.servico_id, m.paciente_id)?.total || 0;
    m.cobranca = { estado, valor: r2(valor) };
  }
  return rows;
}

// ---------- adiantamentos ----------
// saldo por abater de cada fatura-recibo de adiantamento do paciente. Um abate conta enquanto o ato estiver ligado à fatura (não anulada) que o abateu;
// num ato coberto por inteiro (documento_id NULL) o ato fica ligado a UM dos adiantamentos que o cobriram e contam os abates de todos eles.
// A tabela só leva inserções: desfazer um abate é inserir o simétrico (ver cobrar).
function saldosAdiantamento(pid) {
  return all(`SELECT d.id, d.numero, l.iva, d.total
      - COALESCE((SELECT SUM(a.valor) FROM adiantamento_abates a JOIN tratamentos t ON t.id=a.tratamento_id WHERE a.adiantamento_id=d.id AND CASE WHEN a.documento_id IS NULL
          THEN EXISTS (SELECT 1 FROM adiantamento_abates x WHERE x.tratamento_id=a.tratamento_id AND x.documento_id IS NULL AND x.adiantamento_id=t.documento_id)
          ELSE t.documento_id=a.documento_id AND EXISTS (SELECT 1 FROM documentos f WHERE f.id=a.documento_id AND f.estado='emitido') END),0)
      - COALESCE((SELECT SUM(n.total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) saldo
    FROM documentos d JOIN documento_linhas l ON l.documento_id=d.id AND l.produto_codigo='${ADIANT}'
    WHERE d.paciente_id=? AND d.tipo='FR' AND d.estado='emitido' AND d.formacao=0 ORDER BY d.id`, pid).map(a => ({ ...a, saldo: r2(a.saldo) })).filter(a => a.saldo > 0.004);
}
// Abate os adiantamentos às linhas a pagar com a mesma taxa de IVA, sem linhas negativas (R4, regra 8): a linha mantém o preço
// e leva um desconto pelo valor abatido. Uma linha coberta por inteiro não vai a nova fatura: fica titulada pelo adiantamento.
function abater(linhas, saldos) {
  const faturar = [], cobertas = [], abates = [];
  for (const l of linhas) {
    let resta = l.total;
    const meus = [];
    for (const a of saldos) {
      if (a.saldo <= 0.004 || a.iva !== l.iva || resta <= 0.004) continue;
      const v = r2(Math.min(a.saldo, resta));
      meus.push({ adiantamento: a, tratamento_id: l.tratamento_id, valor: v }); a.saldo = r2(a.saldo - v); resta = r2(resta - v);
    }
    abates.push(...meus);
    if (!meus.length) { faturar.push(l); continue; }
    if (resta <= 0.004) { cobertas.push(l); continue; }
    // a percentagem com 2 casas quando chega para o total bater ao cêntimo; senão a exata (o núcleo grava o desconto_valor e a impressão mostra-o em €)
    const exata = (1 - resta / (l.qtd * l.preco * (1 + l.iva / 100))) * 100;
    let nl;
    for (const pct of [Math.round(exata * 100) / 100, exata]) { nl = { ...l, ...S.linhaFiscal({ ...l, desconto_pct: pct }) }; if (Math.abs(nl.total - resta) < 0.005) break; }
    const dif = r2(nl.total - resta); // com IVA, o arredondamento pode deixar 1 cêntimo: o abate registado é o que a linha realmente levou
    if (dif) { const u = meus.at(-1); u.valor = r2(u.valor - dif); u.adiantamento.saldo = r2(u.adiantamento.saldo + dif); }
    faturar.push(nl);
  }
  return { faturar, cobertas, abates, abate: r2(abates.reduce((a, x) => a + x.valor, 0)) };
}

// médico do adiantamento: o do pedido; senão o da consulta prevista (a indicada, ou a próxima marcada com o tratamento previsto); senão o único atribuído ao paciente
function medicoDoAdiantamento(pid, b, s) {
  if (b.medico_id) {
    if (!get('SELECT 1 FROM medicos WHERE id=?', b.medico_id)) throw erro(400, 'Médico inválido: escolha-o na lista');
    return Number(b.medico_id);
  }
  const m = b.marcacao_id ? get('SELECT medico_id FROM marcacoes WHERE id=? AND paciente_id=?', b.marcacao_id, pid)
    : s ? get('SELECT medico_id FROM marcacoes WHERE paciente_id=? AND servico_id=? AND medico_id IS NOT NULL AND substr(inicio,1,10)>=? ORDER BY inicio LIMIT 1', pid, s.id, hoje()) : null;
  if (m?.medico_id) return m.medico_id;
  const meus = all('SELECT medico_id FROM pacientes_medicos WHERE paciente_id=? LIMIT 2', pid);
  return meus.length === 1 ? meus[0].medico_id : null;
}

// POST /api/pacientes/:id/adiantamento { valor, pagamentos, servico_id?, medico_id?, marcacao_id?, confirmar? } → fatura-recibo de adiantamento
// (art. 36.º n.º 1: na data do recebimento)
function adiantamento(pid, b, user) {
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  const valor = r2(b.valor);
  if (!(valor > 0)) throw erro(400, 'Indique o valor recebido');
  const s = b.servico_id ? get('SELECT * FROM servicos WHERE id=?', b.servico_id) : null;
  const taxa = Number(s?.iva) || 0;
  // pedido repetido (duplo clique, "voltar a tentar"): o mesmo valor para o mesmo paciente há menos de 30 s só passa com confirmação
  const rep = b.confirmar === true ? null : get(`SELECT d.numero FROM documentos d JOIN documento_linhas l ON l.documento_id=d.id AND l.produto_codigo='${ADIANT}'
    WHERE d.paciente_id=? AND d.tipo='FR' AND d.estado='emitido' AND d.formacao=? AND d.total=? AND d.system_entry_date>=? ORDER BY d.id DESC LIMIT 1`,
  pid, user.formacao ? 1 : 0, valor, agora(new Date(Date.now() - 30000)));
  if (rep) throw erro(409, `Acabou de ser registado um adiantamento de ${dec(valor)} € para este paciente (${rep.numero}). Se recebeu mesmo outro valor igual, confirme; senão, não repita.`, 'adiantamento_repetido');
  // taxa e isenção do tratamento previsto (sem tratamento indicado: ato de saúde isento). O documento tem de dar exatamente o valor recebido:
  // procura-se a base (ao cêntimo) cujo total com IVA é esse valor; há valores que nenhuma base dá (520,00 € a 23 %).
  const base = r2(valor / (1 + taxa / 100));
  const cands = [0, -0.01, 0.01, -0.02, 0.02].map(d => S.linhaFiscal({ descricao: DESC_ADIANT, qtd: 1, preco: r2(base + d), iva: taxa, iva_id: s?.iva_id }));
  const certa = cands.find(c => c.total === valor);
  if (!certa) {
    const abaixo = Math.max(...cands.map(c => c.total).filter(t => t < valor)), acima = Math.min(...cands.map(c => c.total).filter(t => t > valor));
    throw erro(400, `Com IVA a ${String(taxa).replace('.', ',')} % não há documento de exatamente ${dec(valor)} €: os valores possíveis mais próximos são ${dec(abaixo)} € e ${dec(acima)} €. Receba um deles e registe esse valor.`, 'valor_impossivel');
  }
  const l = { ...certa, produto_codigo: ADIANT };
  const pagamentos = Array.isArray(b.pagamentos) ? b.pagamentos : [{ metodo: b.metodo, mecanismo: b.mecanismo, valor: l.total }];
  return S.docComLinhas(FISCAL.emitir({ tipo: 'FR', paciente_id: pid, nif: b.nif, medico_id: medicoDoAdiantamento(pid, b, s), linhas: [l], pagamentos,
    notas: s ? `Tratamento previsto: ${s.nome}` : null, formacao: user.formacao, confirmar_relogio: b.confirmar_relogio }, user));
}

// ---------- a consulta ----------
function marcacao(mid) {
  const m = get(`SELECT m.*, md.nome medico_nome, s.nome servico_nome, e.nome estado_nome, e.categoria estado_categoria FROM marcacoes m
    LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id LEFT JOIN estados e ON e.id=m.estado_id WHERE m.id=?`, mid);
  if (!m) throw erro(404, 'Marcação não encontrada');
  return m;
}
// GET /api/consultas/:id/cobranca
function ver(mid) {
  const m = marcacao(mid);
  const paciente = get(`SELECT p.id, p.nome, p.numero, p.nif, p.email, p.entidade_id, e.nome entidade_nome, e.desconto_pct entidade_desconto FROM pacientes p
    LEFT JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?`, m.paciente_id);
  const feitos = all(`${SQL_T} WHERE t.estado='realizado' AND t.paciente_id=? ORDER BY t.id`, m.paciente_id);
  const nesta = feitos.filter(t => t.marcacao_id === mid);
  // por cobrar nesta consulta (as ofertas ainda sem documento aparecem marcadas: podem ser desfeitas)
  let linhas = nesta.filter(t => !t.doc_id).map(linhaDe);
  if (!nesta.length && !m.sem_cobranca && m.servico_id) linhas = [proposta(m.servico_id, m.paciente_id)].filter(Boolean);
  const total = r2(linhas.filter(l => !l.oferta_motivo).reduce((a, l) => a + l.total, 0));
  const { abate } = abater(linhas.filter(l => !l.oferta_motivo), saldosAdiantamento(m.paciente_id));
  const docs = new Map();
  for (const t of nesta) if (t.doc_id) docs.set(t.doc_id, { id: t.doc_id, numero: t.doc_numero, tipo: t.doc_tipo, total: t.doc_total, em_divida: emDivida(t) });
  const cfg = D.getConfig();
  return { marcacao: m, paciente, estado: estadoDe(m, nesta), n_atos: nesta.length, linhas, total, abate, a_pagar: r2(total - abate),
    adiantamentos: saldosAdiantamento(m.paciente_id), // por abater: [{ numero, iva, saldo }]
    // atos do paciente feitos noutras alturas e ainda por faturar: a janela deixa juntá-los
    outros: feitos.filter(t => t.marcacao_id !== mid && porCobrar(t)).map(linhaDe),
    documentos: [...docs.values()], sem_cobranca: m.sem_cobranca || null, oferta_modo: cfg.oferta_modo || 'registo' };
}

function ofertaDe(l) {
  if (!l.oferta_motivo) return null;
  const k = String(l.oferta_motivo), texto = String(l.oferta_texto ?? '').trim().slice(0, 60);
  if (!MOTIVOS[k]) throw erro(400, 'Motivo da oferta inválido: promoção, cortesia, garantia ou outro');
  if (k === 'outro' && !texto) throw erro(400, 'Indique o motivo da oferta (um texto curto)');
  return ofertaCompor(k, texto);
}
// passa a marcação a "Concluída" se ainda estava pendente e já não há nada por cobrar
function concluir(mid, user) {
  const m = estados([marcacao(mid)])[0];
  if (m.estado_categoria !== 'OUTRAS' || ['por_cobrar', 'sem_atos'].includes(m.cobranca.estado)) return m.cobranca.estado;
  const e = get("SELECT id FROM estados WHERE nome='Concluída' AND categoria='REALIZADAS'") || get("SELECT id FROM estados WHERE categoria='REALIZADAS' AND ativo=1 ORDER BY ordem LIMIT 1");
  if (e) run("UPDATE marcacoes SET estado_id=?, alterado_por=?, alterado_em=strftime('%Y-%m-%d %H:%M','now','localtime') WHERE id=?", e.id, user.id, mid);
  return m.cobranca.estado;
}

// POST /api/consultas/:id/cobrar { linhas?: [{ tratamento_id | servico_id, oferta_motivo?, oferta_texto? }], nif?, pagamentos?: [{ mecanismo | metodo, valor }],
//   parcial?, sem_cobranca? } — sem `linhas`: tudo o que está por cobrar na consulta (ou o serviço da marcação, se não houver atos).
// Devolve { estado, documentos }.
function cobrar(mid, b, user) {
  return D.tx(() => {
    const c = ver(mid), m = c.marcacao, pid = m.paciente_id;
    const temAtos = c.n_atos > 0;
    if (b.sem_cobranca != null) {
      const motivo = String(b.sem_cobranca).trim().slice(0, 200);
      if (!motivo) throw erro(400, 'Indique o motivo de não haver cobrança');
      if (temAtos) throw erro(400, 'Esta consulta tem atos feitos: cobre-os ou marque-os como oferta (o "sem cobrança" é só para consultas sem atos)');
      run('UPDATE marcacoes SET sem_cobranca=? WHERE id=?', motivo, mid);
      D.log(user.id, 'consulta sem cobrança', `marcacao=${mid} motivo=${motivo}`);
      return { estado: concluir(mid, user), documentos: [] };
    }
    const pedidas = Array.isArray(b.linhas) ? b.linhas : c.linhas.filter(l => !l.oferta_motivo).map(l => ({ tratamento_id: l.tratamento_id, servico_id: l.servico_id }));
    if (!pedidas.length) {
      if (['cobrada', 'parcial', 'oferta', 'sem_cobranca'].includes(c.estado)) throw erro(409, 'Esta consulta já está cobrada. Atualize a página.');
      throw erro(400, 'Não há atos para cobrar: registe o ato na consulta ou indique o motivo de não haver cobrança');
    }
    const candidatas = new Map([...c.linhas, ...c.outros].filter(l => l.tratamento_id).map(l => [l.tratamento_id, l]));
    const dataAto = m.inicio.slice(0, 10) <= hoje() ? m.inicio.slice(0, 10) : hoje();
    const linhas = pedidas.map(ped => {
      const oferta = ofertaDe(ped || {});
      let l;
      if (ped?.tratamento_id) {
        l = candidatas.get(Number(ped.tratamento_id));
        if (!l) {
          const t = get(`${SQL_T} WHERE t.id=?`, ped.tratamento_id);
          if (t?.doc_id && t.paciente_id === pid) throw erro(409, `"${t.descricao}" já está faturado (${t.doc_numero}). Atualize a página.`);
          throw erro(400, 'O ato não pertence a este paciente ou ainda não foi feito');
        }
        candidatas.delete(l.tratamento_id); // o mesmo ato não entra duas vezes
      } else if (ped?.servico_id) {
        // o serviço proposto passa a ato feito nesta consulta (só quando a consulta não tem atos: um 2.º pedido não o duplica)
        if (temAtos) throw erro(409, 'Esta consulta já tem atos registados ou cobrados. Atualize a página.');
        l = proposta(ped.servico_id, pid);
        if (!l) throw erro(400, 'Serviço inválido');
        if (!user.formacao) l.tratamento_id = Number(run(`INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, estado, data, preco, desconto_pct, iva, iva_id, marcacao_id)
          VALUES (?,?,?,?,'realizado',?,?,?,?,?,?)`, pid, m.medico_id, l.servico_id, l.descricao, dataAto, l.preco, l.desconto_pct, l.iva, l.iva_id, mid).lastInsertRowid);
      } else throw erro(400, 'Linha inválida: indique o ato ou o serviço');
      return { ...l, oferta_motivo: oferta };
    });
    const cfg = D.getConfig();
    const ofertas = linhas.filter(l => l.oferta_motivo);
    const { faturar, cobertas, abates } = abater(linhas.filter(l => !l.oferta_motivo), saldosAdiantamento(pid));
    const total = r2(faturar.reduce((a, l) => a + l.total, 0));
    const pags = (Array.isArray(b.pagamentos) ? b.pagamentos : []).filter(p => p && Number(p.valor));
    const recebido = r2(pags.reduce((a, p) => a + r2(p.valor), 0));
    if (pags.some(p => !(r2(p.valor) > 0))) throw erro(400, 'Valor de pagamento inválido');
    if (recebido > total + 0.004) {
      throw erro(400, total > 0 ? `Os pagamentos somam ${dec(recebido)} € e o total a pagar é ${dec(total)} €: corrija os valores (o troco não entra no documento).`
        : 'Não há nada a pagar nesta cobrança (oferta ou adiantamento): retire os pagamentos.');
    }
    if (recebido > 0 && recebido < total - 0.004 && !b.parcial) {
      throw erro(400, `Os pagamentos somam ${dec(recebido)} € e o total a pagar é ${dec(total)} €: corrija os valores ou confirme o pagamento parcial (fatura + recibo; ficam ${dec(total - recebido)} € em dívida).`);
    }
    // ofertas: numa fatura com atos pagos (ou sempre, em modo "fatura") saem como linha a 100 % de desconto, taxa 0 e o código configurado
    const cod = cfg.oferta_isencao === 'M07' ? 'M07' : 'M99';
    const naFatura = faturar.length || cfg.oferta_modo === 'fatura' ? ofertas.map(l => ({ ...l, desconto_pct: 100, iva: 0, iva_id: null, iva_codigo: 'ISE', regiao: null,
      isencao_cod: cod, isencao_motivo: D.ISENCOES.find(i => i[0] === cod)[1], total: 0 })) : [];
    const docs = [];
    if (faturar.length || naFatura.length) {
      const pago = faturar.length && Math.abs(recebido - total) <= 0.004;
      const usados = [...new Set(abates.filter(a => faturar.some(l => l.tratamento_id === a.tratamento_id)).map(a => a.adiantamento))];
      const base = { paciente_id: pid, nif: b.nif, entidade_id: c.paciente.entidade_id, medico_id: m.medico_id, formacao: user.formacao, confirmar_relogio: b.confirmar_relogio };
      const ft = FISCAL.emitir({ ...base, tipo: pago ? 'FR' : 'FT', data_prestacao: dataAto, linhas: [...faturar, ...naFatura], pagamentos: pago ? pags : [],
        // referência estruturada: `origem` só leva um documento (o 1.º adiantamento); havendo mais, ficam todos, com o valor de cada um, nas notas
        origem: usados[0]?.numero || null,
        notas: usados.length ? `${usados.length > 1 ? 'Adiantamentos abatidos' : 'Abatido o adiantamento'}: ${usados.map(a => `${a.numero} (${dec(abates.filter(x => x.adiantamento === a && faturar.some(l => l.tratamento_id === x.tratamento_id)).reduce((s, x) => s + x.valor, 0))} €)`).join('; ')}` : null }, user);
      docs.push(ft);
      if (!pago && recebido > 0) { // parcial: fatura + recibo pelo valor recebido
        const numero = get('SELECT numero FROM documentos WHERE id=?', ft).numero;
        docs.push(FISCAL.emitir({ ...base, tipo: 'RG', ref_documento_id: ft, linhas: [{ descricao: `Liquidação ${numero} de ${hoje().split('-').reverse().join('/')}`, preco: recebido, ref_documento: numero }],
          pagamentos: pags.map(p => ({ ...p, documento_id: ft })) }, user));
      }
    }
    if (!user.formacao) { // os documentos de formação não mexem nos atos
      const porAto = new Map(abates.map(a => [a.tratamento_id, a.adiantamento.id]));
      for (const l of [...faturar, ...cobertas, ...ofertas]) {
        const of = l.oferta_motivo;
        const docId = cobertas.includes(l) ? porAto.get(l.tratamento_id) : faturar.includes(l) || naFatura.length ? docs[0] : null;
        run(`UPDATE tratamentos SET documento_id=?, oferta_motivo=?, oferta_por=?, oferta_em=${of ? "strftime('%Y-%m-%d %H:%M','now','localtime')" : 'NULL'} WHERE id=?`, docId, of, of ? user.id : null, l.tratamento_id);
        // abates de uma cobrança anterior entretanto desfeita: a tabela só leva inserções, por isso anulam-se com o simétrico
        run(`INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) SELECT adiantamento_id, documento_id, tratamento_id, -SUM(valor)
          FROM adiantamento_abates WHERE tratamento_id=? GROUP BY adiantamento_id, documento_id HAVING ABS(SUM(valor)) > 0.004`, l.tratamento_id);
      }
      for (const a of abates) {
        run('INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) VALUES (?,?,?,?)', a.adiantamento.id, cobertas.some(l => l.tratamento_id === a.tratamento_id) ? null : docs[0], a.tratamento_id, a.valor);
      }
      if (ofertas.length) D.log(user.id, 'oferta', `marcacao=${mid} ${ofertas.map(l => `${l.descricao} (${l.oferta_motivo})`).join('; ')}`.slice(0, 300));
      if (cobertas.length) D.log(user.id, 'ato coberto por adiantamento', `marcacao=${mid} ${cobertas.map(l => l.descricao).join('; ')}`.slice(0, 300));
      // o NIF pedido ao balcão fica na ficha que não o tinha (R1: depois de haver documentos só se preenche se estava vazio)
      const nif = String(b.nif ?? '').replace(/\s/g, '');
      if (nif && nif !== '999999990') { D.validarNif(nif); run("UPDATE pacientes SET nif=? WHERE id=? AND COALESCE(nif,'')=''", nif, pid); }
    }
    return { estado: concluir(mid, user), documentos: docs.map(S.docComLinhas) };
  });
}

// Mudar o estado de uma marcação para "realizada" (Concluída) com a cobrança por fazer: recusa e diz o que falta.
// Não prende o médico: o pedido fica registado como fecho clínico e a consulta aparece "Por cobrar" na receção.
function aoMudarEstado(m, estadoId) {
  const cat = id => get('SELECT categoria FROM estados WHERE id=?', id)?.categoria;
  if (cat(estadoId) !== 'REALIZADAS' || cat(m.estado_id) === 'REALIZADAS') return;
  if (String(m.inicio || '9') < desde()) return; // consulta anterior à cobrança obrigatória
  const c = estados([{ ...m }])[0].cobranca;
  if (!['por_cobrar', 'sem_atos'].includes(c.estado)) return;
  run("UPDATE marcacoes SET fecho_clinico=COALESCE(fecho_clinico, strftime('%Y-%m-%d %H:%M','now','localtime')) WHERE id=?", m.id);
  const v = estados([{ ...m, fecho_clinico: 1 }])[0].cobranca.valor;
  throw erro(409, `${v > 0 ? `Falta cobrar ${dec(v)} € (ou marcar como oferta)` : 'Falta cobrar a consulta ou indicar o motivo de não haver cobrança'}. A consulta fica "Por cobrar" na receção e passa a Concluída quando for cobrada.`, 'por_cobrar');
}

// GET /api/cobranca/pendentes → atos feitos sem fatura (por consulta; os da ficha, por paciente e dia) e consultas fechadas pelo médico por cobrar,
// com os dias úteis decorridos; `atraso` a partir do 5.º dia útil (art. 36.º n.º 1 do CIVA)
function pendentes(user) {
  const de = desde(); // o que é anterior à cobrança obrigatória não é pendência
  const params = [de], where = S.soMeus(user, 't.paciente_id', ["t.estado='realizado'", 'd.id IS NULL', 't.oferta_motivo IS NULL', '(t.data IS NULL OR t.data >= ?)'], params);
  const grupos = new Map();
  for (const t of all(`${SQL_T} WHERE ${where.join(' AND ')} ORDER BY t.data, t.id`, ...params)) {
    const k = t.marcacao_id ? 'm' + t.marcacao_id : `p${t.paciente_id}|${t.data}`;
    if (!grupos.has(k)) grupos.set(k, { marcacao_id: t.marcacao_id || null, paciente_id: t.paciente_id, paciente_nome: t.paciente_nome, medico_nome: t.medico_nome, data: t.data, atos: [], valor: 0 });
    const g = grupos.get(k);
    g.atos.push(t.descricao); g.valor = r2(g.valor + linhaDe(t).total);
  }
  const p2_ = [de], w2 = S.soMeus(user, 'm.paciente_id', ['m.fecho_clinico IS NOT NULL', 'm.sem_cobranca IS NULL', 'm.inicio >= ?',
    "NOT EXISTS (SELECT 1 FROM tratamentos t WHERE t.marcacao_id=m.id AND t.estado='realizado')"], p2_);
  for (const m of all(`SELECT m.id, m.paciente_id, m.servico_id, m.inicio, p.nome paciente_nome, md.nome medico_nome, s.nome servico_nome FROM marcacoes m
    JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id WHERE ${w2.join(' AND ')}`, ...p2_)) {
    grupos.set('m' + m.id, { marcacao_id: m.id, paciente_id: m.paciente_id, paciente_nome: m.paciente_nome, medico_nome: m.medico_nome, data: m.inicio.slice(0, 10),
      atos: [m.servico_nome || 'Consulta'], valor: proposta(m.servico_id, m.paciente_id)?.total || 0 });
  }
  const rows = [...grupos.values()].filter(g => g.data).sort((a, b) => a.data.localeCompare(b.data));
  if (!rows.length) return rows;
  const h = hoje(), fer = new Set();
  for (let ano = Number(rows[0].data.slice(0, 4)); ano <= Number(h.slice(0, 4)); ano++) for (const f of S.feriadosAno(ano)) fer.add(f.data);
  return rows.map(({ atos, ...g }) => { const du = diasUteis(g.data, h, fer); return { ...g, n_atos: atos.length, descricao: atos.join(', ').slice(0, 120), dias_uteis: du, atraso: du >= 5 }; });
}

// GET /api/listagens/ofertas e /por-cobrar (formato das listagens do server.js)
function listagem(tipo, q, user) {
  const M = 'money', D_ = 'date';
  if (tipo === 'por-cobrar') {
    return { titulo: 'Atos feitos por cobrar', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'medico_nome', h: 'Médico' }, { k: 'descricao', h: 'Atos' },
      { k: 'dias_uteis', h: 'Dias úteis', t: 'num' }, { k: 'prazo', h: 'Prazo da fatura' }, { k: 'valor', h: 'Valor', t: M }],
    rows: pendentes(user).map(p => ({ ...p, prazo: p.atraso ? 'Em atraso (5.º dia útil)' : 'Dentro do prazo' })) };
  }
  const de = q.get('de') || hoje().slice(0, 8) + '01', ate = q.get('ate') || hoje();
  const params = [de, ate], where = S.soMeus(user, 't.paciente_id', ['t.oferta_motivo IS NOT NULL', 'substr(t.oferta_em,1,10) BETWEEN ? AND ?'], params);
  if (q.get('medico_id')) { where.push('t.medico_id = ?'); params.push(Number(q.get('medico_id'))); }
  const rows = all(`SELECT t.id tratamento_id, substr(t.oferta_em,1,10) data, t.oferta_motivo, t.descricao, t.dente, CASE WHEN t.preco > 0 THEN t.preco ELSE COALESCE(s.preco,0) END valor,
    p.nome paciente_nome, COALESCE(md.nome,'(sem médico)') medico_nome, u.nome user_nome, d.numero documento FROM tratamentos t JOIN pacientes p ON p.id=t.paciente_id
    LEFT JOIN servicos s ON s.id=t.servico_id LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN users u ON u.id=t.oferta_por
    LEFT JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' WHERE ${where.join(' AND ')} ORDER BY t.oferta_motivo, t.oferta_em, t.id`, ...params)
    .map(({ oferta_motivo, ...r }) => { const o = ofertaDecompor(oferta_motivo); return { ...r, motivo: o.rotulo, nota: o.texto }; });
  return { titulo: 'Ofertas', grupo: 'motivo', cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'paciente_nome', h: 'Paciente' }, { k: 'medico_nome', h: 'Médico' }, { k: 'descricao', h: 'Ato' },
    { k: 'dente', h: 'Dente' }, { k: 'nota', h: 'Nota' }, { k: 'user_nome', h: 'Registada por' }, { k: 'documento', h: 'Documento' }, { k: 'valor', h: 'Valor de tabela', t: M }], rows };
}

// router: /api/consultas/:id/cobranca | cobrar e /api/cobranca/pendentes
function api(m, [r0, r1, r2_], body, user) {
  const id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  if (r0 === 'consultas' && id && m === 'GET' && r2_ === 'cobranca') { const { marcacao: mk, ...c } = ver(id); return { ...c, marcacao: { id: mk.id, inicio: mk.inicio, medico_id: mk.medico_id, medico_nome: mk.medico_nome, servico_nome: mk.servico_nome } }; }
  if (r0 === 'consultas' && id && m === 'POST' && r2_ === 'cobrar') return cobrar(id, body, user);
  if (r0 === 'cobranca' && m === 'GET' && r1 === 'pendentes') return pendentes(user);
  throw erro(404, 'Rota não encontrada');
}

// liga as costuras do server.js; no 1.º arranque com cobrança fixa a data a partir da qual ela é obrigatória
function ligar(s) {
  S = s;
  run('INSERT OR IGNORE INTO config (chave, valor) VALUES (?,?)', 'cobranca_desde', hoje());
  return module.exports;
}

module.exports = { ligar, api, adiantamento, estados, aoMudarEstado, listagem, pendentes, saldosAdiantamento, diasUteis, MOTIVOS, ofertaCompor, ofertaDecompor };
