'use strict';
// Cobrança da consulta (docs/spec-faturacao-certificada.md §7): cada consulta termina com pagamento, oferta ou "sem cobrança" com motivo.
// Decide o documento (FR / FT + RG / FT / nenhum) e chama FISCAL.emitir dentro de uma transação; a emissão em si é do núcleo fiscal.
const D = require('./db');
const FISCAL = require('./fiscal');
const CHEQUE = require('./cheque');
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
  e.id ent_id, e.comparticipacao_pct ent_comp, (SELECT ce.nome FROM entidades ce WHERE ce.id=t.conv_entidade_id) conv_nome,
  d.id doc_id, d.numero doc_numero, d.tipo doc_tipo, d.total doc_total,
  COALESCE((SELECT SUM(valor) FROM pagamentos pg WHERE pg.documento_id=d.id AND pg.estado='ativo'),0) doc_pago,
  COALESCE((SELECT SUM(total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) doc_nc
  FROM tratamentos t JOIN pacientes p ON p.id=t.paciente_id LEFT JOIN entidades e ON e.id=p.entidade_id LEFT JOIN servicos s ON s.id=t.servico_id
  LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' AND d.formacao=0`;
const porCobrar = t => !t.doc_id && !t.oferta_motivo && !t.cheque_id; // o ato pelo cheque-dentista é pago pelo SNS: nunca fica por cobrar ao paciente
const pendente = (t, de = desde()) => porCobrar(t) && (!t.data || t.data >= de); // os atos anteriores a cobranca_desde cobram-se se se quiser, mas não ficam pendentes
const emDivida = t => t.doc_id ? r2(t.doc_total - t.doc_pago - t.doc_nc) : 0;

// Terceiro pagador (R4, regra 17: copagamento + comparticipação = valor do ato): a entidade paga `comp` % do valor do ato (preço menos o
// desconto comercial `desc` %) e o paciente o resto. A linha do paciente mantém o preço de tabela e leva um só desconto que junta os dois;
// `comparticipacao` é a parte da entidade em euros (o que a linha do paciente deixou de levar), a faturar-lhe depois. Sem comparticipação
// (0, por omissão) a linha sai como sempre saiu.
function linhaRepartida(l, desc, comp) {
  comp = Math.min(Math.max(Number(comp) || 0, 0), 100);
  if (!comp) return S.linhaFiscal({ ...l, desconto_pct: desc });
  const doPaciente = S.linhaFiscal({ ...l, desconto_pct: Number((100 - (100 - desc) * (100 - comp) / 100).toFixed(6)) });
  return { ...doPaciente, comparticipacao: r2(S.linhaFiscal({ ...l, desconto_pct: desc }).total - doPaciente.total) };
}
// Linha de cobrança de um ato: preço do ato (o da tabela à data em que foi registado; sem preço → tabela de hoje),
// desconto do ato ou, não havendo, o da entidade do paciente; comparticipação da entidade; IVA/isenção do serviço.
function linhaDe(t) {
  const doServico = t.servico_id && !t.iva_id && !(t.iva > 0);
  const o = t.oferta_motivo ? ofertaDecompor(t.oferta_motivo) : null;
  return { ...linhaRepartida({ descricao: t.descricao || t.sv_nome, dente: t.dente, servico_id: t.servico_id, tratamento_id: t.id, qtd: 1,
    preco: t.preco > 0 ? t.preco : t.sv_preco || 0, iva: doServico ? t.sv_iva : t.iva, iva_id: doServico ? t.sv_iva_id : t.iva_id },
  t.desconto_pct > 0 ? t.desconto_pct : t.ent_desc || 0, t.ent_comp),
  oferta_motivo: t.oferta_motivo || null, oferta_chave: o?.chave || null, oferta_texto: o?.texto || null, data: t.data, ajuste_motivo: t.ajuste_motivo || null,
  preco_original: t.preco_original > 0 ? t.preco_original : null, // o preço de tabela de um ato que foi cobrado acima dele
  // ato de convenção com repartição (convencoes.js): o que cabe a cada parte, para a janela oferecer "cobrar só a parte do paciente"
  conv: t.conv_entidade_id && t.parte_paciente != null ? { paciente: t.parte_paciente, entidade: t.parte_entidade || 0, nome: t.conv_nome } : null };
}
// ---------- valor personalizado ao cobrar ----------
// Quem cobra pode escrever o valor final de uma linha ({ valor, motivo? } no pedido). Até ao preço do ato, o valor entra pelo mecanismo de
// sempre, o desconto do ato (tratamentos.desconto_pct): documento, conta corrente e estatísticas fazem as contas como já faziam. ACIMA do preço
// do ato não há desconto que o dê: o preço do ato sobe nesse momento (sem desconto) e o preço que tinha fica em tratamentos.preco_original, para
// a auditoria e para se poder voltar a ele; tudo o resto lê o preço do ato, por isso continua certo. Mais do dobro pede confirmação expressa
// ({ confirmar_acima: true }). O motivo é opcional, fica no ato (ajuste_motivo) e no registo de auditoria, e não vai para o documento fiscal.
const tabelaDe = l => l.preco_original > 0 ? l.preco_original : l.preco; // o preço de tabela do ato (o que tinha antes de ser cobrado acima)
const baseDe = l => ({ descricao: l.descricao, dente: l.dente, servico_id: l.servico_id, tratamento_id: l.tratamento_id, qtd: 1, preco: tabelaDe(l), iva: l.iva, iva_id: l.iva_id });
const maximoDe = (l, comp) => linhaRepartida(baseDe(l), 0, comp).total; // o preço de tabela sem desconto nenhum (com comparticipação, a parte do paciente)
function acimaDaTabela(l, v, max, pac, motivo, confirmado) {
  const ficha = 'altere o preço do ato na ficha do paciente';
  if (Number(pac.entidade_comparticipacao) > 0) throw erro(400, `"${l.descricao}" tem comparticipação de ${pac.entidade_nome}: para cobrar acima do preço de tabela (${dec(max)} €), ${ficha}.`);
  if (pac.entidade_desconto > 0) throw erro(400, `"${l.descricao}" tem o desconto de ${pac.entidade_nome} (${String(pac.entidade_desconto).replace('.', ',')} %): para cobrar acima do preço de tabela, retire a entidade ou ${ficha}.`);
  if (max > 0 && v > 2 * max && !confirmado) throw erro(409, `Vai cobrar ${dec(v)} € por "${l.descricao}": é mais do dobro do preço de tabela (${dec(max)} €). Confirme o valor para emitir.`, 'valor_acima');
  // o preço novo (sem IVA) é a base, ao cêntimo, cujo total com IVA dá o valor escrito; há valores que nenhuma base dá
  const alvo = r2(v / (1 + (Number(l.iva) || 0) / 100));
  let nl;
  for (const d of [0, -0.01, 0.01, -0.02, 0.02]) { nl = S.linhaFiscal({ ...baseDe(l), preco: r2(alvo + d), desconto_pct: 0 }); if (nl.total === v) break; }
  if (nl.total !== v) throw erro(400, `Com IVA a ${String(l.iva).replace('.', ',')} % não há preço que dê exatamente ${dec(v)} € em "${l.descricao}": o valor possível mais próximo é ${dec(nl.total)} €.`);
  return { ...l, ...nl, preco_original: tabelaDe(l), ajuste: { de: l.total, para: v, pct: 0, preco: nl.preco, preco_original: tabelaDe(l), tabela: max, motivo: motivo === undefined ? null : motivo } };
}
function ajustar(l, ped, pac, confirmado) {
  const motivo = ped.motivo == null ? undefined : String(ped.motivo).replace(/\s+/g, ' ').trim().slice(0, 120) || null;
  if (ped.valor == null || ped.valor === '') return motivo === undefined ? l : { ...l, ajuste: { motivo } };
  const n = typeof ped.valor === 'string' ? Number(ped.valor.replace(',', '.')) : ped.valor;
  if (typeof n !== 'number' || !Number.isFinite(n) || n >= 1e6) throw erro(400, `Valor a cobrar inválido em "${l.descricao}": escreva um número, por exemplo 35,00`);
  const v = r2(n), comp = pac.entidade_comparticipacao;
  if (v < 0) throw erro(400, `O valor a cobrar em "${l.descricao}" não pode ser negativo.`);
  if (v === l.total) return motivo === undefined ? l : { ...l, ajuste: { motivo } };
  if (v === 0) throw erro(400, `Para não cobrar nada por "${l.descricao}", marque o ato como Oferta (com o motivo).`);
  const max = maximoDe(l, comp);
  if (v > max) return acimaDaTabela(l, v, max, pac, motivo, confirmado);
  // a percentagem com 2 casas quando dá o valor ao cêntimo; senão a exata
  const exata = (1 - v / max) * 100;
  let nl, pct;
  for (pct of [Math.round(exata * 100) / 100, exata]) { nl = linhaRepartida(baseDe(l), pct, comp); if (nl.total === v) break; }
  if (nl.total !== v) throw erro(400, `Não há desconto que dê exatamente ${dec(v)} € em "${l.descricao}": o valor possível mais próximo é ${dec(nl.total)} €.`);
  // sem desconto no ato, a conta volta a usar o da entidade do paciente: o preço inteiro pede que se tire esse desconto na ficha
  if (!(pct > 0) && pac.entidade_desconto > 0) throw erro(400, `"${l.descricao}" tem o desconto de ${pac.entidade_nome} (${String(pac.entidade_desconto).replace('.', ',')} %): para cobrar o preço inteiro, retire a entidade ou altere o ato na ficha do paciente.`);
  // um ato que tinha sido cobrado acima da tabela e volta a um valor dentro dela: o preço de tabela é reposto
  return { ...l, ...nl, preco_original: null, ajuste: { de: l.total, para: v, pct: Math.max(0, pct), ...(l.preco_original > 0 && { preco: nl.preco, preco_original: null }), motivo: motivo === undefined ? null : motivo } };
}
// grava o valor personalizado no ato e regista quem, de quanto para quanto e porquê (os documentos de formação não mexem nos atos)
function gravarAjuste(l, user) {
  const a = l.ajuste;
  if (!a || !l.tratamento_id || user.formacao) return;
  if (a.para == null) { run('UPDATE tratamentos SET ajuste_motivo=? WHERE id=?', a.motivo, l.tratamento_id); return; }
  run('UPDATE tratamentos SET desconto_pct=?, ajuste_motivo=? WHERE id=?', a.pct, a.motivo, l.tratamento_id);
  if ('preco' in a) run('UPDATE tratamentos SET preco=?, preco_original=? WHERE id=?', a.preco, a.preco_original, l.tratamento_id);
  D.log(user.id, 'cobrança: valor alterado', `ato=${l.tratamento_id} "${l.descricao}" de ${dec(a.de)} € para ${dec(a.para)} €${a.tabela != null ? ` (acima do preço de tabela, ${dec(a.tabela)} €)` : ''}${a.motivo ? ` motivo=${a.motivo}` : ''}`.slice(0, 300));
}
// Tratamento acrescentado na janela Cobrar ({ novo: true, servico_id, dente?, medico_id? }): ao preço de tabela (com o desconto e a
// comparticipação da entidade do paciente), como o serviço proposto pela marcação. Só passa a ato feito quando a cobrança é emitida.
function linhaNova(ped, pid) {
  const s = get('SELECT id, ativo FROM servicos WHERE id=?', Number(ped.servico_id) || 0);
  if (!s || !s.ativo) throw erro(400, 'Tratamento inválido: escolha-o na lista');
  const dente = String(ped.dente ?? '').replace(/\s+/g, ' ').trim();
  if (dente.length > 20) throw erro(400, 'Dente(s): no máximo 20 caracteres.');
  let medico = null;
  if (ped.medico_id) {
    medico = get('SELECT id, nome FROM medicos WHERE id=?', Number(ped.medico_id) || 0);
    if (!medico) throw erro(400, 'Médico inválido: escolha-o na lista');
  }
  const l = { ...proposta(s.id, pid), proposta: false, nova: true, dente: dente || null, medico_id: medico?.id || null, medico_nome: medico?.nome || null };
  return { ...l, maximo: maximoDe(l, get('SELECT e.comparticipacao_pct c FROM pacientes p JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?', pid)?.c) };
}
// consulta sem atos: o serviço da marcação ao preço de tabela
function proposta(servicoId, pid) {
  const s = get('SELECT * FROM servicos WHERE id=?', servicoId);
  if (!s) return null;
  const ent = get('SELECT e.desconto_pct, e.comparticipacao_pct FROM pacientes p JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?', pid);
  return { ...linhaRepartida({ descricao: s.nome, servico_id: s.id, qtd: 1, preco: s.preco, iva: s.iva, iva_id: s.iva_id }, ent?.desconto_pct || 0, ent?.comparticipacao_pct),
    tratamento_id: null, oferta_motivo: null, oferta_chave: null, oferta_texto: null, proposta: true };
}

// estado da cobrança de uma marcação a partir dos atos feitos nela
function estadoDe(m, feitos, de = desde()) {
  if (feitos.some(t => pendente(t, de))) return 'por_cobrar';
  if (!feitos.length) return m.sem_cobranca ? 'sem_cobranca' : m.fecho_clinico && String(m.inicio || '9') >= de ? 'por_cobrar' : 'sem_atos';
  if (feitos.some(porCobrar)) return 'sem_atos'; // só atos anteriores a cobranca_desde: nem pendente nem cobrada
  const doPaciente = feitos.filter(t => !t.cheque_id);
  if (!doPaciente.length) return 'cheque'; // tudo pelo cheque-dentista
  if (doPaciente.every(t => t.oferta_motivo)) return 'oferta';
  return doPaciente.some(t => emDivida(t) > 0.004) ? 'parcial' : 'cobrada';
}
// junta a cada marcação { cobranca: { estado, valor, a_pagar } } (valor: o que falta cobrar; a_pagar: depois de abatidos os adiantamentos do
// paciente) — agenda, Início, consulta. Duas consultas à base para a lista toda (atos; saldos de adiantamento), nunca uma por marcação.
function estados(rows) {
  if (!rows.length) return rows;
  const porMarc = new Map(), de = desde();
  for (const t of all(`${SQL_T} WHERE t.estado='realizado' AND t.marcacao_id IN (${rows.map(r => Number(r.id) || 0).join(',')}) ORDER BY t.id`)) {
    if (!porMarc.has(t.marcacao_id)) porMarc.set(t.marcacao_id, []);
    porMarc.get(t.marcacao_id).push(t);
  }
  const porAbater = [];
  for (const m of rows) {
    const feitos = porMarc.get(m.id) || [], estado = estadoDe(m, feitos, de);
    const linhas = estado !== 'por_cobrar' ? [] : feitos.length ? feitos.filter(porCobrar).map(linhaDe) : [proposta(m.servico_id, m.paciente_id)].filter(Boolean);
    const valor = r2(linhas.reduce((a, l) => a + l.total, 0));
    m.cobranca = { estado, valor, a_pagar: valor };
    if (valor > 0) porAbater.push([m, linhas]);
  }
  if (!porAbater.length) return rows;
  // saldo por paciente e taxa de IVA (o abate é por taxa); só contas, sem recalcular linhas fiscais: é o rótulo de um botão.
  // Cada consulta vê o saldo inteiro do paciente (o que se pagaria cobrando-a agora); duas do mesmo paciente não o repartem entre si.
  const saldo = new Map();
  for (const a of saldosAdiantamento(porAbater.map(([m]) => m.paciente_id))) saldo.set(`${a.paciente_id}|${a.iva}`, (saldo.get(`${a.paciente_id}|${a.iva}`) || 0) + a.saldo);
  if (saldo.size) for (const [m, linhas] of porAbater) {
    const porTaxa = new Map();
    for (const l of linhas) porTaxa.set(l.iva, (porTaxa.get(l.iva) || 0) + l.total);
    let abate = 0;
    for (const [iva, v] of porTaxa) abate += Math.min(v, saldo.get(`${m.paciente_id}|${iva}`) || 0);
    m.cobranca.a_pagar = r2(m.cobranca.valor - abate);
  }
  return rows;
}

// ---------- adiantamentos ----------
// saldo por abater de cada fatura-recibo de adiantamento do paciente (ou dos pacientes: aceita uma lista). Um abate conta enquanto o ato estiver
// ligado à fatura (não anulada) que o abateu. Caso antigo (versões que não emitiam fatura final quando o adiantamento cobria o ato inteiro):
// abate com documento_id NULL e o ato ligado a UM dos adiantamentos que o cobriram; contam os abates de todos eles e continuam válidos.
// A tabela só leva inserções: desfazer um abate é inserir o simétrico (ver cobrar).
// instrução preparada por n.º de pacientes (até 50: o dia da agenda); listas maiores (agenda de um ano) vão com os ids, que são números, no texto
const stSaldos = new Map();
const sqlSaldos = lista => `SELECT d.id, d.numero, d.paciente_id, l.iva, d.total
      - COALESCE((SELECT SUM(a.valor) FROM adiantamento_abates a JOIN tratamentos t ON t.id=a.tratamento_id WHERE a.adiantamento_id=d.id AND CASE WHEN a.documento_id IS NULL
          THEN EXISTS (SELECT 1 FROM adiantamento_abates x WHERE x.tratamento_id=a.tratamento_id AND x.documento_id IS NULL AND x.adiantamento_id=t.documento_id)
          ELSE t.documento_id=a.documento_id AND EXISTS (SELECT 1 FROM documentos f WHERE f.id=a.documento_id AND f.estado='emitido') END),0)
      - COALESCE((SELECT SUM(n.total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) saldo
    FROM documentos d JOIN documento_linhas l ON l.documento_id=d.id AND l.produto_codigo='${ADIANT}'
    WHERE d.paciente_id IN (${lista}) AND d.tipo='FR' AND d.estado='emitido' AND d.formacao=0 ORDER BY d.id`;
function saldosAdiantamento(pid) {
  const pids = [...new Set([].concat(pid).map(Number).filter(Number.isFinite))];
  if (!pids.length) return [];
  let rows;
  if (pids.length > 50) rows = all(sqlSaldos(pids.join(',')));
  else {
    if (!stSaldos.has(pids.length)) stSaldos.set(pids.length, D.db.prepare(sqlSaldos(pids.map(() => '?').join(','))));
    rows = stSaldos.get(pids.length).all(...pids);
  }
  return rows.map(a => ({ ...a, saldo: r2(a.saldo) })).filter(a => a.saldo > 0.004);
}
// Abate os adiantamentos às linhas a pagar com a mesma taxa de IVA, sem linhas negativas (R4, regra 8): a linha mantém o preço
// e leva um desconto pelo valor abatido. Uma linha coberta por inteiro vai à fatura final com desconto de 100 % (total 0): o ato fica
// titulado por essa fatura, que referencia o adiantamento (R4: "a fatura final referencia e abate os adiantamentos").
function abater(linhas, saldos) {
  const faturar = [], abates = [];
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
    if (resta <= 0.004) { faturar.push({ ...l, ...S.linhaFiscal({ ...l, desconto_pct: 100 }) }); continue; }
    // a percentagem com 2 casas quando chega para o total bater ao cêntimo; senão a exata (o núcleo grava o desconto_valor e a impressão mostra-o em €)
    const exata = (1 - resta / (l.qtd * l.preco * (1 + l.iva / 100))) * 100;
    let nl;
    for (const pct of [Math.round(exata * 100) / 100, exata]) { nl = { ...l, ...S.linhaFiscal({ ...l, desconto_pct: pct }) }; if (Math.abs(nl.total - resta) < 0.005) break; }
    const dif = r2(nl.total - resta); // com IVA, o arredondamento pode deixar 1 cêntimo: o abate registado é o que a linha realmente levou
    if (dif) { const u = meus.at(-1); u.valor = r2(u.valor - dif); u.adiantamento.saldo = r2(u.adiantamento.saldo + dif); }
    faturar.push(nl);
  }
  return { faturar, abates, abate: r2(abates.reduce((a, x) => a + x.valor, 0)) };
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
// O que se cobra de uma vez: uma consulta ({ mid }) ou, para os atos registados na ficha fora de uma marcação, um paciente num dia ({ pid, data }).
// O segundo caso faz de conta que é uma consulta sem marcação: mesma resposta, mesma janela "Cobrar", mesmas regras.
function semMarcacao(pid, data) {
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  if (!FISCAL.dataValida(data)) throw erro(400, 'Indique o dia dos atos a cobrar (AAAA-MM-DD)');
  return { id: null, paciente_id: pid, inicio: data, medico_id: null, medico_nome: null, servico_id: null, servico_nome: null, sem_cobranca: null };
}
// GET /api/consultas/:id/cobranca e /api/pacientes/:id/cobranca?data=
function ver(alvo) {
  const mid = alvo.mid || null, m = mid ? marcacao(mid) : semMarcacao(alvo.pid, alvo.data);
  const paciente = get(`SELECT p.id, p.nome, p.numero, p.nif, p.email, p.entidade_id, e.nome entidade_nome, e.desconto_pct entidade_desconto, e.comparticipacao_pct entidade_comparticipacao
    FROM pacientes p LEFT JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?`, m.paciente_id);
  const feitos = all(`${SQL_T} WHERE t.estado='realizado' AND t.paciente_id=? ORDER BY t.id`, m.paciente_id);
  const nesta = feitos.filter(t => mid ? t.marcacao_id === mid : !t.marcacao_id && t.data === alvo.data);
  if (!mid) { // sem marcação, o médico do documento é o dos atos (se for só um)
    const meds = [...new Set(nesta.filter(t => !t.doc_id).map(t => t.medico_id))];
    if (meds.length === 1 && meds[0]) Object.assign(m, { medico_id: meds[0], medico_nome: nesta.find(t => t.medico_id === meds[0]).medico_nome });
  }
  // por cobrar nesta consulta (as ofertas ainda sem documento aparecem marcadas: podem ser desfeitas)
  let linhas = nesta.filter(t => !t.doc_id && !t.cheque_id).map(linhaDe);
  if (!nesta.length && !m.sem_cobranca && m.servico_id) linhas = [proposta(m.servico_id, m.paciente_id)].filter(Boolean);
  const comMaximo = l => ({ ...l, maximo: maximoDe(l, paciente.entidade_comparticipacao) }); // até onde o valor da linha pode ser alterado ao cobrar
  const pagas = linhas.filter(l => !l.oferta_motivo);
  const total = r2(pagas.reduce((a, l) => a + l.total, 0));
  const adiantamentos = saldosAdiantamento(m.paciente_id); // por abater: [{ numero, iva, saldo }]
  const { abate } = abater(pagas, adiantamentos.map(a => ({ ...a })));
  const docs = new Map();
  for (const t of nesta) if (t.doc_id) docs.set(t.doc_id, { id: t.doc_id, numero: t.doc_numero, tipo: t.doc_tipo, total: t.doc_total, em_divida: emDivida(t) });
  const cfg = D.getConfig();
  return { marcacao: m, paciente, estado: estadoDe(m, nesta), n_atos: nesta.length, linhas: linhas.map(comMaximo), total, abate, a_pagar: r2(total - abate),
    comparticipacao: r2(pagas.reduce((a, l) => a + (l.comparticipacao || 0), 0)), // parte da entidade (a faturar-lhe depois): não entra no total do paciente
    adiantamentos,
    // atos do paciente feitos noutras alturas e ainda por faturar: a janela deixa juntá-los
    outros: feitos.filter(t => !nesta.includes(t) && porCobrar(t)).map(linhaDe).map(comMaximo),
    // cheques-dentista que o paciente pode usar hoje: a janela oferece "Cheque-dentista" a quem paga
    cheques: get('SELECT 1 FROM cheques_dentista WHERE paciente_id=? LIMIT 1', m.paciente_id) ? CHEQUE.ativosDe(m.paciente_id).map(({ id, numero, valor, validade, estado, n_feitos }) => ({ id, numero, valor, validade, estado, n_feitos })) : [],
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
  if (e) run("UPDATE marcacoes SET estado_id=?, alterado_por=?, alterado_em=substr(agora(),1,16) WHERE id=?", e.id, user.id, mid);
  return m.cobranca.estado;
}

// POST /api/consultas/:id/cobrar e /api/pacientes/:id/cobrar?data= { linhas?: [{ tratamento_id | servico_id, oferta_motivo?, oferta_texto?, valor?, motivo? }], nif?,
//   pagamentos?: [{ mecanismo | metodo, valor }], parcial?, sem_cobranca?, confirmar_acima? } — sem `linhas`: tudo o que está por cobrar na consulta
//   (ou o serviço da marcação, se não houver atos). As linhas podem ser só algumas (as outras ficam por cobrar), juntar atos por cobrar de outros
//   dias do mesmo paciente e levar tratamentos novos ({ novo: true, servico_id, dente?, medico_id? }). Devolve { estado, documentos }.
function cobrar(alvo, b, user) {
  return D.tx(() => {
    const c = ver(alvo), m = c.marcacao, mid = m.id, pid = m.paciente_id;
    const onde = mid ? `marcacao=${mid}` : `paciente=${pid} dia=${alvo.data}`;
    const temAtos = c.n_atos > 0;
    if (b.sem_cobranca != null) {
      const motivo = String(b.sem_cobranca).trim().slice(0, 200);
      if (!mid) throw erro(400, 'O "sem cobrança" é só para consultas marcadas sem atos: estes atos cobram-se ou marcam-se como oferta');
      if (!motivo) throw erro(400, 'Indique o motivo de não haver cobrança');
      if (temAtos) throw erro(400, 'Esta consulta tem atos feitos: cobre-os ou marque-os como oferta (o "sem cobrança" é só para consultas sem atos)');
      run('UPDATE marcacoes SET sem_cobranca=? WHERE id=?', motivo, mid);
      D.log(user.id, 'consulta sem cobrança', `marcacao=${mid} motivo=${motivo}`);
      return { estado: concluir(mid, user), documentos: [] };
    }
    const pedidas = Array.isArray(b.linhas) ? b.linhas : c.linhas.filter(l => !l.oferta_motivo).map(l => ({ tratamento_id: l.tratamento_id, servico_id: l.servico_id }));
    if (!pedidas.length) {
      if (['cobrada', 'parcial', 'oferta', 'sem_cobranca'].includes(c.estado)) throw erro(409, mid ? 'Esta consulta já está cobrada. Atualize a página.' : 'Estes atos já estão cobrados. Atualize a página.');
      throw erro(400, mid ? 'Não há atos para cobrar: registe o ato na consulta ou indique o motivo de não haver cobrança' : 'Não há atos por cobrar nesse dia fora de uma marcação. Atualize a página.');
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
      } else if (ped?.servico_id && mid && !ped.novo) {
        // o serviço proposto passa a ato feito nesta consulta (só quando a consulta não tem atos: um 2.º pedido não o duplica)
        if (temAtos) throw erro(409, 'Esta consulta já tem atos registados ou cobrados. Atualize a página.');
        l = proposta(ped.servico_id, pid);
        if (!l) throw erro(400, 'Serviço inválido');
        if (!user.formacao) l.tratamento_id = Number(run(`INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, estado, data, preco, desconto_pct, iva, iva_id, marcacao_id)
          VALUES (?,?,?,?,'realizado',?,?,?,?,?,?)`, pid, m.medico_id, l.servico_id, l.descricao, dataAto, l.preco, c.paciente.entidade_desconto || 0, l.iva, l.iva_id, mid).lastInsertRowid);
      } else if (ped?.novo && ped.servico_id) {
        // tratamento acrescentado na janela: passa a ato feito (nesta consulta, ou neste dia) e entra na mesma cobrança
        l = linhaNova(ped, pid);
        if (!user.formacao) l.tratamento_id = Number(run(`INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco, desconto_pct, iva, iva_id, marcacao_id)
          VALUES (?,?,?,?,?,'realizado',?,?,?,?,?,?)`, pid, l.medico_id || m.medico_id, l.servico_id, l.descricao, l.dente, dataAto, l.preco, c.paciente.entidade_desconto || 0, l.iva, l.iva_id, mid).lastInsertRowid);
        if (l.tratamento_id) D.log(user.id, 'cobrança: tratamento acrescentado', `${onde} ato=${l.tratamento_id} "${l.descricao}"${l.dente ? ` dente=${l.dente}` : ''}`);
      } else throw erro(400, 'Linha inválida: indique o ato');
      if (!oferta) { l = ajustar(l, ped, c.paciente, b.confirmar_acima === true); gravarAjuste(l, user); } // valor personalizado: entra pelo desconto do ato, antes de emitir
      return { ...l, oferta_motivo: oferta };
    });
    const cfg = D.getConfig();
    const ofertas = linhas.filter(l => l.oferta_motivo);
    if (b.cheque_id) return comCheque(b, linhas, ofertas, { mid, pid, onde, alvo }, user);
    const { faturar, abates } = abater(linhas.filter(l => !l.oferta_motivo), saldosAdiantamento(pid));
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
    // a parte da entidade (terceiro pagador) de cada ato faturado ao paciente; os atos oferecidos não se faturam à entidade
    const comp = faturar.filter(l => l.comparticipacao > 0);
    const docs = [];
    if (faturar.length || naFatura.length) {
      // fatura-recibo só quando há dinheiro recebido neste ato; coberta por inteiro pelo adiantamento (total 0) sai fatura, sem pagamentos
      const pago = total > 0 && Math.abs(recebido - total) <= 0.004;
      const usados = [...new Set(abates.map(a => a.adiantamento))];
      const notas = [
        usados.length && `${usados.length > 1 ? 'Adiantamentos abatidos' : 'Abatido o adiantamento'}: ${usados.map(a => `${a.numero} (${dec(abates.filter(x => x.adiantamento === a).reduce((s, x) => s + x.valor, 0))} €)`).join('; ')}`,
        comp.length && `Comparticipação ${c.paciente.entidade_nome} ${String(Number(c.paciente.entidade_comparticipacao)).replace('.', ',')} %: ${dec(comp.reduce((s, l) => s + l.comparticipacao, 0))} €, a faturar à entidade`,
      ].filter(Boolean).join('. ') || null;
      const base = { paciente_id: pid, nif: b.nif, entidade_id: c.paciente.entidade_id, medico_id: m.medico_id, formacao: user.formacao, confirmar_relogio: b.confirmar_relogio };
      const ft = FISCAL.emitir({ ...base, tipo: pago ? 'FR' : 'FT', data_prestacao: dataAto, linhas: [...faturar, ...naFatura], pagamentos: pago ? pags : [],
        // referência estruturada a todos os adiantamentos abatidos: os números separados por "; " (no SAF-T, um OrderReferences por número); os valores ficam nas notas
        origem: usados.map(a => a.numero).join('; ') || null, notas }, user);
      docs.push(ft);
      if (!pago && recebido > 0) { // parcial: fatura + recibo pelo valor recebido
        const numero = get('SELECT numero FROM documentos WHERE id=?', ft).numero;
        docs.push(FISCAL.emitir({ ...base, tipo: 'RG', ref_documento_id: ft, linhas: [{ descricao: `Liquidação ${numero} de ${hoje().split('-').reverse().join('/')}`, preco: recebido, ref_documento: numero }],
          pagamentos: pags.map(p => ({ ...p, documento_id: ft })) }, user));
      }
    }
    if (!user.formacao) { // os documentos de formação não mexem nos atos
      for (const l of [...faturar, ...ofertas]) {
        const of = l.oferta_motivo;
        run(`UPDATE tratamentos SET documento_id=?, oferta_motivo=?, oferta_por=?, oferta_em=${of ? "substr(agora(),1,16)" : 'NULL'} WHERE id=?`,
          faturar.includes(l) || naFatura.length ? docs[0] : null, of, of ? user.id : null, l.tratamento_id);
        // abates de uma cobrança anterior entretanto desfeita: a tabela só leva inserções, por isso anulam-se com o simétrico
        run(`INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) SELECT adiantamento_id, documento_id, tratamento_id, -SUM(valor)
          FROM adiantamento_abates WHERE tratamento_id=? GROUP BY adiantamento_id, documento_id, tratamento_id HAVING ABS(SUM(valor)) > 0.004`, l.tratamento_id);
      }
      for (const a of abates) run('INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) VALUES (?,?,?,?)', a.adiantamento.id, docs[0], a.tratamento_id, a.valor);
      for (const l of comp) run('INSERT INTO entidade_atos (entidade_id, tratamento_id, documento_id, valor) VALUES (?,?,?,?)', c.paciente.entidade_id, l.tratamento_id, docs[0], l.comparticipacao);
      if (ofertas.length) D.log(user.id, 'oferta', `${onde} ${ofertas.map(l => `${l.descricao} (${l.oferta_motivo})`).join('; ')}`.slice(0, 300));
      // o NIF pedido ao balcão fica na ficha que não o tinha (R1: depois de haver documentos só se preenche se estava vazio)
      const nif = String(b.nif ?? '').replace(/\s/g, '');
      if (nif && nif !== '999999990') { D.validarNif(nif); run("UPDATE pacientes SET nif=? WHERE id=? AND COALESCE(nif,'')=''", nif, pid); }
    }
    return { estado: mid ? concluir(mid, user) : ver(alvo).estado, documentos: docs.map(S.docComLinhas) };
  });
}

// Cobrar com cheque-dentista { cheque_id, cheque_concluir? }: o paciente paga 0 e não leva documento; os atos ficam ligados ao cheque e, com o
// tratamento concluído (por omissão), sai a fatura do cheque à entidade pagadora (cheque.js). As ofertas marcadas ficam como oferta.
function comCheque(b, linhas, ofertas, { mid, pid, onde, alvo }, user) {
  if ((Array.isArray(b.pagamentos) ? b.pagamentos : []).some(p => p && Number(p.valor))) throw erro(400, 'Com cheque-dentista o paciente não paga nada: retire os pagamentos.');
  if (user.formacao) throw erro(409, 'A cobrança com cheque-dentista não se faz em modo de formação.');
  const pelos = linhas.filter(l => !l.oferta_motivo);
  if (!pelos.length) throw erro(400, 'Não há atos para o cheque-dentista: todos estão marcados como oferta.');
  for (const l of ofertas) run("UPDATE tratamentos SET oferta_motivo=?, oferta_por=?, oferta_em=substr(agora(),1,16) WHERE id=?", l.oferta_motivo, user.id, l.tratamento_id);
  if (ofertas.length) D.log(user.id, 'oferta', `${onde} ${ofertas.map(l => `${l.descricao} (${l.oferta_motivo})`).join('; ')}`.slice(0, 300));
  const r = CHEQUE.cobrar(Number(b.cheque_id), pelos.map(l => l.tratamento_id), b.cheque_concluir !== false, b, user);
  if (r.cheque.paciente_id !== pid) throw erro(400, 'O cheque-dentista não é deste paciente');
  return { estado: mid ? concluir(mid, user) : ver(alvo).estado, documentos: r.documento ? [r.documento] : [], cheque: r.cheque };
}

// ---------- terceiros pagadores: a parte da entidade, faturada de uma vez ----------
// Atos com comparticipação ainda por faturar à entidade: o registo vale enquanto o ato estiver ligado à fatura do paciente que o gerou (não
// anulada) e não houver fatura à entidade, não anulada, com esse ato. Paciente só pelo n.º de processo (privacidade; guia, pergunta 24).
function porFaturarEntidade(eid, de, ate) {
  return all(`SELECT r.id, r.tratamento_id, r.valor, t.data, t.descricao, t.dente, t.servico_id, t.iva, t.iva_id, s.iva sv_iva, s.iva_id sv_iva_id, p.numero paciente_numero,
      d.numero documento, e.nome entidade_nome FROM entidade_atos r JOIN tratamentos t ON t.id=r.tratamento_id AND t.documento_id=r.documento_id
    JOIN documentos d ON d.id=r.documento_id AND d.estado='emitido' JOIN pacientes p ON p.id=t.paciente_id JOIN entidades e ON e.id=r.entidade_id LEFT JOIN servicos s ON s.id=t.servico_id
    WHERE r.fatura_id IS NULL AND r.valor > 0 ${eid ? 'AND r.entidade_id=?' : ''} AND COALESCE(t.data, d.data) BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM entidade_atos x JOIN documentos f ON f.id=x.fatura_id AND f.estado='emitido' WHERE x.tratamento_id=r.tratamento_id AND x.entidade_id=r.entidade_id)
    ORDER BY e.nome, t.data, r.id`, ...[eid, de, ate].filter(v => v != null));
}
const soRececao = user => { if (!['admin', 'rececao'].includes(user.perfil)) throw erro(403, 'Só a receção e os administradores faturam às entidades.'); };
// POST /api/entidades/:id/faturar { de, ate } → UMA fatura (FT) em nome da entidade, com uma linha por ato do período
function faturarEntidade(eid, b, user) {
  soRececao(user);
  const ent = get('SELECT * FROM entidades WHERE id=?', eid);
  if (!ent) throw erro(404, 'Entidade não encontrada');
  if (!FISCAL.dataValida(b.de) || !FISCAL.dataValida(b.ate) || b.de > b.ate) throw erro(400, 'Indique o período a faturar (de, até)');
  if (user.formacao) throw erro(409, 'A fatura à entidade não se emite em modo de formação (marcaria os atos como faturados).');
  return D.tx(() => {
    const atos = porFaturarEntidade(eid, b.de, b.ate);
    if (!atos.length) throw erro(409, `Não há atos por faturar a ${ent.nome} nesse período. Gere a listagem outra vez.`);
    const linhas = atos.map(a => {
      const doServico = a.servico_id && !a.iva_id && !(a.iva > 0), iva = Number(doServico ? a.sv_iva : a.iva) || 0;
      // o valor registado tem o IVA incluído: a linha leva a base (com IVA pode diferir 1 cêntimo; os atos de saúde são isentos)
      return { ...S.linhaFiscal({ descricao: `${a.descricao} · processo n.º ${a.paciente_numero ?? '-'} · ${a.data.split('-').reverse().join('/')}`.slice(0, 200), servico_id: a.servico_id, qtd: 1,
        preco: r2(a.valor / (1 + iva / 100)), iva, iva_id: doServico ? a.sv_iva_id : a.iva_id }), tratamento_id: a.tratamento_id };
    });
    const ft = FISCAL.emitir({ tipo: 'FT', faturar_entidade: true, entidade_id: eid, linhas, data_prestacao: atos.at(-1).data <= hoje() ? atos.at(-1).data : hoje(),
      notas: `Comparticipação dos atos de ${b.de.split('-').reverse().join('/')} a ${b.ate.split('-').reverse().join('/')} (${atos.length} ato${atos.length > 1 ? 's' : ''})`, confirmar_relogio: b.confirmar_relogio }, user);
    for (const a of atos) run('INSERT INTO entidade_atos (entidade_id, tratamento_id, documento_id, fatura_id, valor) SELECT entidade_id, tratamento_id, documento_id, ?, valor FROM entidade_atos WHERE id=?', ft, a.id);
    return S.docComLinhas(ft);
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
  run("UPDATE marcacoes SET fecho_clinico=COALESCE(fecho_clinico, substr(agora(),1,16)) WHERE id=?", m.id);
  const v = estados([{ ...m, fecho_clinico: 1 }])[0].cobranca.valor;
  throw erro(409, `${v > 0 ? `Falta cobrar ${dec(v)} € (ou marcar como oferta)` : 'Falta cobrar a consulta ou indicar o motivo de não haver cobrança'}. A consulta fica "Por cobrar" na receção e passa a Concluída quando for cobrada.`, 'por_cobrar');
}

// GET /api/cobranca/pendentes → atos feitos sem fatura (por consulta; os da ficha, por paciente e dia) e consultas fechadas pelo médico por cobrar,
// com os dias úteis decorridos; `atraso` a partir do 5.º dia útil (art. 36.º n.º 1 do CIVA)
function pendentes(user) {
  const de = desde(); // o que é anterior à cobrança obrigatória não é pendência
  const params = [de], where = S.soMeus(user, 't.paciente_id', ["t.estado='realizado'", 'd.id IS NULL', 't.oferta_motivo IS NULL', 't.cheque_id IS NULL', '(t.data IS NULL OR t.data >= ?)'], params);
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
    JOIN pacientes p ON p.id=m.paciente_id LEFT JOIN medicos md ON md.id=m.medico_id LEFT JOIN servicos s ON s.id=m.servico_id WHERE ${w2.join(' AND ')} ORDER BY m.id`, ...p2_)) {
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
  if (tipo === 'faturar-entidade') { // "a faturar à entidade": escolhe-se a entidade e o período; o botão "Emitir fatura à entidade" está no ecrã da listagem
    soRececao(user);
    const eid = Number(q.get('entidade_id')) || null;
    return { titulo: 'A faturar a entidades', grupo: 'entidade_nome', entidade_id: eid, cols: [{ k: 'data', h: 'Data', t: D_ }, { k: 'paciente_numero', h: 'N.º de processo' }, { k: 'descricao', h: 'Ato' },
      { k: 'dente', h: 'Dente' }, { k: 'documento', h: 'Fatura do paciente' }, { k: 'valor', h: 'Comparticipação', t: M }], rows: porFaturarEntidade(eid, de, ate) };
  }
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

// router: /api/consultas/:id/cobranca | cobrar, /api/pacientes/:id/cobranca | cobrar ?data= (atos fora de uma marcação),
// /api/entidades/:id/faturar e /api/cobranca/pendentes
function api(m, [r0, r1, r2_], body, user, q) {
  const id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  const alvo = r0 === 'consultas' ? { mid: id } : r0 === 'pacientes' ? { pid: id, data: q?.get('data') || '' } : null;
  // linha de um tratamento a acrescentar na janela Cobrar (o preço que o servidor vai usar): GET pacientes/:id/cobranca?servico_id=&dente=&medico_id=
  if (r0 === 'pacientes' && id && m === 'GET' && r2_ === 'cobranca' && q?.get('servico_id')) {
    if (!get('SELECT 1 FROM pacientes WHERE id=?', id)) throw erro(404, 'Paciente não encontrado');
    return { linha: linhaNova({ servico_id: q.get('servico_id'), dente: q.get('dente'), medico_id: q.get('medico_id') }, id) };
  }
  if (alvo && id && m === 'GET' && r2_ === 'cobranca') { const { marcacao: mk, ...c } = ver(alvo); return { ...c, marcacao: { id: mk.id, inicio: mk.inicio, medico_id: mk.medico_id, medico_nome: mk.medico_nome, servico_nome: mk.servico_nome } }; }
  if (alvo && id && m === 'POST' && r2_ === 'cobrar') return cobrar(alvo, body, user);
  if (r0 === 'entidades' && id && m === 'POST' && r2_ === 'faturar') return faturarEntidade(id, body, user);
  if (r0 === 'cobranca' && m === 'GET' && r1 === 'pendentes') return pendentes(user);
  throw erro(404, 'Rota não encontrada');
}

// liga as costuras do server.js; no 1.º arranque com cobrança fixa a data a partir da qual ela é obrigatória
function ligar(s) {
  S = s;
  run('INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT DO NOTHING', 'cobranca_desde', hoje());
  return module.exports;
}

module.exports = { ligar, api, adiantamento, estados, aoMudarEstado, listagem, pendentes, saldosAdiantamento, diasUteis, MOTIVOS, ofertaCompor, ofertaDecompor };
