'use strict';
// Faturação de demonstração (DEMO=1), segundo passo dos dados de demonstração: seis meses de faturas-recibo, faturas por pagar, recibos,
// notas de crédito, documentos anulados, adiantamentos e a caixa de hoje — para a Faturação, os Saldos, o Fecho de caixa e as Estatísticas
// terem conteúdo.
//
// Os documentos saem TODOS pelo núcleo fiscal (FISCAL.emitir / FISCAL.anular), como na aplicação: série de preparação, numeração, assinatura e
// cadeia de hashes são as dele. Aqui não há SQL sobre documentos, linhas nem pagamentos.
//
// Porque é um passo à parte, e não o fim de seedDemo: seedDemo corre a meio do carregamento de db.js, antes do module.exports, e o núcleo
// fiscal precisa de db.js inteiro (getConfig, lerFicheiro, gravarFicheiro). Por isso db.js chama isto na última linha.
//
// AOS LOTES. São várias centenas de documentos e cada um custa cerca de 14 idas à base de dados: num alojamento com 30 s por pedido não cabem num só.
// Por isso o trabalho é uma lista ordenada de passos, sempre a mesma (sai dos atos que o primeiro passo criou e do dia em que a base nasceu),
// e cada lote faz os passos seguintes numa transação própria e grava até onde chegou (config demo_faturacao_passo = {dia, max, feitos, total}).
// O lote seguinte — no mesmo arranque (instalação local) ou, num alojamento, pedido pelo painel do administrador (POST /api/admin/demo, enquanto
// houver trabalho) ou pelo cron — continua daí. Tudo ou nada por lote:
// um lote interrompido não deixa nada gravado e repete-se. Nunca duplica: a marca é relida dentro da transação (as transações de escrita
// ficam em fila entre instâncias) e um ato que já tenha documento é saltado.
//
// Só corre com a marca demo_faturacao='pendente', que só o seedDemo desta versão grava: uma base de demonstração criada antes (ou qualquer
// outra base) nunca é tocada. Um erro fica registado e a marca passa a 'falhou': nunca impede o arranque nem se repete a cada arranque.
// Um passo que o núcleo fiscal recuse (por exemplo porque entretanto alguém emitiu um documento com data posterior na mesma série) é saltado.
const D = require('./db');

const MARCA = 'demo_faturacao', PASSO = 'demo_faturacao_passo';
const LOTE = 40; // documentos por lote
const marca = () => D.get('SELECT valor FROM config WHERE chave=?', MARCA)?.valor;
const gravar = (k, v) => D.run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', k, v);
const gravarMarca = v => gravar(MARCA, v);
const lerPasso = () => { try { return JSON.parse(D.get('SELECT valor FROM config WHERE chave=?', PASSO)?.valor || 'null'); } catch { return null; } };
const p2 = n => String(n).padStart(2, '0');
const isoL = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const mais = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoL(d); };
const r2 = n => Math.round(n * 100) / 100;
const MEIOS = ['Multibanco', 'Numerário', 'MB WAY', 'Multibanco', 'Cartão de crédito', 'Transferência', 'Numerário'];
let pendente = null; // nesta instância: ainda há lotes por fazer? (null: por ver)

// A lista de passos, sempre a mesma para a mesma base: { data, ordem, n (documentos que emite), fn(ctx) }
function plano(ref, FISCAL, admin) {
  const hoje = ref.dia, ontem = mais(hoje, -1);
  // os atos feitos em consultas que o primeiro passo criou, com a taxa de IVA do serviço (a linha vai como a aplicação a monta em linhaFiscal)
  const atos = D.all(`SELECT t.id, t.paciente_id, t.medico_id, t.servico_id, t.descricao, t.dente, t.preco, t.desconto_pct, t.data, t.marcacao_id, t.documento_id,
      v.id iva_id, v.taxa, v.codigo, v.regiao, v.isencao_cod, v.isencao_motivo
    FROM tratamentos t JOIN servicos s ON s.id=t.servico_id JOIN ivas v ON v.id=s.iva_id AND v.ativo=1
    WHERE t.estado='realizado' AND t.cheque_id IS NULL AND t.oferta_motivo IS NULL AND t.marcacao_id IS NOT NULL AND t.preco > 0 AND t.data <= ? AND t.id <= ?
    ORDER BY t.data, t.id`, hoje, ref.max);
  const iva = v => ({ iva: Number(v.taxa) || 0, iva_id: v.iva_id, iva_codigo: Number(v.taxa) ? (['RED', 'INT', 'NOR'].includes(v.codigo) ? v.codigo : 'NOR') : 'ISE', regiao: v.regiao,
    isencao_cod: Number(v.taxa) ? null : v.isencao_cod, isencao_motivo: Number(v.taxa) ? null : v.isencao_motivo });
  const linha = t => ({ descricao: t.descricao, dente: t.dente, servico_id: t.servico_id, tratamento_id: t.id, qtd: 1, preco: t.preco, desconto_pct: t.desconto_pct || 0, ...iva(t) });
  const total = t => r2(t.preco * (1 - (t.desconto_pct || 0) / 100));
  const rx = D.get("SELECT s.id servico_id, s.nome descricao, s.preco, v.id iva_id, v.taxa, v.codigo, v.regiao, v.isencao_cod, v.isencao_motivo FROM servicos s JOIN ivas v ON v.id=s.iva_id WHERE s.codigo='D002'");
  const isento = D.get("SELECT v.id iva_id, v.taxa, v.codigo, v.regiao, v.isencao_cod, v.isencao_motivo FROM ivas v WHERE v.codigo='ISE' AND v.ativo=1 ORDER BY v.id LIMIT 1");

  // seis meses: quase todos os atos feitos foram cobrados no dia (um em cada 23 ficou por faturar); hoje: as consultas por cobrar, menos duas
  // (ficam para mostrar a cobrança)
  const passados = atos.filter(t => t.data < hoje), deHoje = atos.filter(t => t.data === hoje);
  const escolhidos = passados.filter((_, i) => i % 23 !== 7);
  const passos = [];
  const base = t => ({ paciente_id: t.paciente_id, medico_id: t.medico_id, data: t.data, data_prestacao: t.data });
  // o documento que ficou ligado a um ato: o deste lote (ctx.doc) ou o de um lote anterior (na base de dados)
  const docDe = (t, ctx) => { const id = ctx.doc.get(t.id) ?? D.get('SELECT documento_id d FROM tratamentos WHERE id=?', t.id)?.d; return id ? D.get("SELECT id, numero, estado FROM documentos WHERE id=? AND estado='emitido'", id) : null; };
  const livre = (t, ctx) => !t.documento_id && !ctx.doc.has(t.id); // (documento_id lido no início do lote: já faturado num lote anterior ou pela clínica)
  const FT = []; // as faturas por pagar, pela ordem em que vão sair
  escolhidos.forEach((t, i) => {
    const linhas = [linha(t)];
    if (rx && i % 4 === 1 && t.dente) linhas.push({ descricao: rx.descricao, dente: t.dente, servico_id: rx.servico_id, qtd: 1, preco: rx.preco, desconto_pct: t.desconto_pct || 0, ...iva(rx) });
    const tot = r2(linhas.reduce((a, l) => a + r2(l.preco * (1 - l.desconto_pct / 100)), 0));
    if (i % 11 === 4) { // fatura sem pagamento: fica em dívida (Saldos de pacientes)
      FT.push({ t, tot });
      passos.push({ data: t.data, ordem: i, n: 1, fn: ctx => { if (livre(t, ctx)) ctx.ligar(t, FISCAL.emitir({ ...base(t), tipo: 'FT', linhas }, admin)); } });
      return;
    }
    const pagamentos = i % 7 === 3 && tot >= 60 ? [{ metodo: 'Numerário', valor: 20 }, { metodo: 'Multibanco', valor: r2(tot - 20) }] : [{ metodo: MEIOS[i % MEIOS.length], valor: tot }];
    if (i % 120 === 10) { // emitida com o meio de pagamento errado: anula-se e emite-se outra (um documento emitido nunca se altera)
      passos.push({ data: t.data, ordem: i - 0.5, n: 1, fn: ctx => { if (livre(t, ctx)) FISCAL.anular(FISCAL.emitir({ ...base(t), tipo: 'FR', linhas, pagamentos: [{ metodo: 'Cheque', valor: tot }] }, admin),
        ['Meio de pagamento errado: emitida de novo', 'Paciente errado: emitida de novo na ficha certa', 'Valor errado: emitida de novo'][Math.floor(i / 120) % 3], admin); } });
    }
    passos.push({ data: t.data, ordem: i, n: 1, fn: ctx => { if (livre(t, ctx)) ctx.ligar(t, FISCAL.emitir({ ...base(t), tipo: 'FR', linhas, pagamentos }, admin)); } });
    // devolução de parte do valor de uma fatura-recibo já paga (três no período): o paciente fica com um crédito na conta corrente
    if (i % 140 === 37 && tot >= 40) {
      const d = mais(t.data, 2) > ontem ? t.data : mais(t.data, 2), dev = d.slice(0, 7) === t.data.slice(0, 7) ? d : t.data;
      passos.push({ data: dev, ordem: 500 + i, n: 1, fn: ctx => { const f = docDe(t, ctx); if (!f) return;
        FISCAL.emitir({ tipo: 'NC', paciente_id: t.paciente_id, medico_id: t.medico_id, data: dev, ref_documento_id: f.id, ref_motivo: 'devolucao',
          linhas: [{ ...linha(t), descricao: `Devolução parcial: ${t.descricao}`.slice(0, 200), preco: r2(Math.min(25, total(t) / 2)), desconto_pct: 0 }] }, admin); } });
    }
  });
  // o que acontece depois às faturas por pagar: de quatro em quatro, a 1.ª é paga por inteiro, a 2.ª em parte, a 3.ª fica em dívida ou leva um
  // desconto por nota de crédito, a 4.ª fica em dívida
  const depois = (f, dias) => { const d = mais(f.t.data, dias); return d > ontem ? (f.t.data > ontem ? f.t.data : ontem) : d; };
  // a nota de crédito sai no mês da fatura: noutro mês, as estatísticas desse mês mostravam um médico com valor negativo
  const noMes = (f, dias) => { const d = depois(f, dias); return d.slice(0, 7) === f.t.data.slice(0, 7) ? d : f.t.data; };
  const recibo = (f, k, valor, metodo, dias) => passos.push({ data: depois(f, dias), ordem: 1000 + k, n: 1, fn: ctx => {
    const doc = docDe(f.t, ctx), data = depois(f, dias); if (!doc) return;
    FISCAL.emitir({ tipo: 'RG', paciente_id: f.t.paciente_id, medico_id: f.t.medico_id, data, ref_documento_id: doc.id,
      linhas: [{ descricao: `Liquidação ${doc.numero} de ${data.split('-').reverse().join('/')}`, preco: valor, ref_documento: doc.numero }], pagamentos: [{ metodo, valor, documento_id: doc.id }] }, admin);
  } });
  FT.forEach((f, k) => {
    if (k % 4 === 0) recibo(f, k, f.tot, ['Transferência', 'Multibanco', 'MB WAY'][(k / 4) % 3], 4 + k % 9);
    else if (k % 4 === 1) recibo(f, k, r2(Math.min(f.tot / 2, 40)), 'Multibanco', 9);
    else if (k % 8 === 2) passos.push({ data: noMes(f, 4), ordem: 1000 + k, n: 1, fn: ctx => { const doc = docDe(f.t, ctx), valor = r2(Math.min(15, total(f.t) / 2)); if (!doc) return;
      FISCAL.emitir({ tipo: 'NC', paciente_id: f.t.paciente_id, medico_id: f.t.medico_id, data: noMes(f, 4), ref_documento_id: doc.id, ref_motivo: 'desconto',
        linhas: [{ ...linha(f.t), descricao: `Desconto: ${f.t.descricao}`.slice(0, 200), preco: valor, desconto_pct: 0 }] }, admin); } });
  });
  // adiantamentos: quem aceitou um orçamento grande deixou um valor por conta (fica como crédito na conta corrente até ao tratamento)
  if (isento) D.all(`SELECT o.id, o.paciente_id, o.medico_id, o.data, o.total FROM orcamentos o WHERE o.estado='aceite' AND o.total >= 600 AND o.data < ? AND o.data >= ? AND o.id <= ? ORDER BY o.id LIMIT 6`, hoje, mais(hoje, -170), ref.maxOrc || 0)
    .forEach((o, k) => passos.push({ data: o.data, ordem: 3000 + k, n: 1, fn: () => { const valor = [200, 150, 300, 250, 100, 400][k % 6];
      if (D.get(`SELECT 1 FROM documentos d JOIN documento_linhas l ON l.documento_id=d.id AND l.produto_codigo=? WHERE d.paciente_id=? AND d.estado='emitido' LIMIT 1`, FISCAL.ADIANT, o.paciente_id)) return;
      FISCAL.emitir({ tipo: 'FR', paciente_id: o.paciente_id, medico_id: o.medico_id, data: o.data,
        linhas: [{ descricao: 'Adiantamento por conta de tratamento', qtd: 1, preco: valor, desconto_pct: 0, produto_codigo: FISCAL.ADIANT, ...iva(isento) }], pagamentos: [{ metodo: MEIOS[(k + 2) % MEIOS.length], valor }] }, admin); } }));
  // orçamentos: os que já tiveram resposta (e dois em cada três dos que estão em aberto) foram emitidos — têm número e já não se alteram;
  // os outros ficam em rascunho
  if (isento) {
    const orcs = new Map();
    for (const l of D.all(`SELECT o.id, o.paciente_id, o.medico_id, o.data, o.estado, o.documento_id, o.notas, l.descricao, l.qtd, l.preco, l.servico_id FROM orcamentos o JOIN orcamento_linhas l ON l.orcamento_id=o.id
      WHERE o.id <= ? AND o.data <= ? ORDER BY o.id, l.id`, ref.maxOrc || 0, hoje)) { if (!orcs.has(l.id)) orcs.set(l.id, { ...l, linhas: [] }); orcs.get(l.id).linhas.push(l); }
    for (const o of orcs.values()) {
      if (o.estado === 'aberto' && o.id % 3 === 0) continue; // (os já emitidos ficam no plano, para ele ser o mesmo em todos os lotes; o passo é que não repete)
      passos.push({ data: o.data, ordem: 4000 + o.id, n: 1, fn: () => {
        if (D.get('SELECT documento_id d FROM orcamentos WHERE id=?', o.id)?.d) return;
        const id = FISCAL.emitir({ tipo: 'OR', paciente_id: o.paciente_id, medico_id: o.medico_id, data: o.data, notas: o.notas,
          linhas: o.linhas.map(l => ({ descricao: l.descricao, servico_id: l.servico_id, qtd: l.qtd || 1, preco: l.preco, desconto_pct: 0, ...iva(isento) })) }, admin);
        D.run('UPDATE orcamentos SET documento_id=?, numero=(SELECT numero FROM documentos WHERE id=?) WHERE id=?', id, id, o.id);
      } });
    }
  }
  deHoje.slice(0, Math.max(0, deHoje.length - 2)).forEach((t, i) => passos.push({ data: hoje, ordem: 5000 + i, n: 1, fn: ctx => {
    if (livre(t, ctx)) ctx.ligar(t, FISCAL.emitir({ ...base(t), tipo: 'FR', linhas: [linha(t)], pagamentos: [{ metodo: MEIOS[(i * 2) % MEIOS.length], valor: total(t) }] }, admin), t.marcacao_id);
  } }));
  return passos.sort((a, b) => a.data.localeCompare(b.data) || a.ordem - b.ordem);
}

// um lote: os passos seguintes, até LOTE documentos (ou até ao prazo `ate`, em ms de relógio) → { feitos, total, acabou }
function lote(ate) {
  const FISCAL = require('./fiscal'); // só aqui: db.js já acabou de carregar
  const admin = D.get("SELECT id, nome, perfil FROM users WHERE perfil='admin' AND ativo=1 ORDER BY id LIMIT 1"); // datas com mais de 7 dias: só um administrador
  if (!admin) throw new Error('sem administrador');
  let ref = lerPasso();
  if (!ref) { // primeiro lote: fixa o dia e os atos de que o plano sai (o que a clínica criar depois não entra)
    if (D.get('SELECT 1 FROM documentos LIMIT 1')) { gravarMarca('ignorada'); return { acabou: true, ignorada: true }; } // já há documentos: não se mistura nada com eles
    ref = { dia: isoL(new Date()), max: Number(D.get('SELECT COALESCE(MAX(id), 0) m FROM tratamentos').m), maxOrc: Number(D.get('SELECT COALESCE(MAX(id), 0) m FROM orcamentos').m), feitos: 0, saltados: 0 };
  }
  const passos = plano(ref, FISCAL, admin);
  ref.total = passos.length;
  const doc = new Map(), cobradas = [];
  const ctx = { doc, ligar: (t, id, marcacao) => { doc.set(t.id, Number(id)); if (marcacao) cobradas.push(Number(marcacao)); } };
  let n = 0, tentados = 0, falhas = 0;
  const docAntes = Number(D.get('SELECT COALESCE(MAX(id), 0) m FROM documentos').m);
  const logAntes = Number(D.get('SELECT COALESCE(MAX(id), 0) m FROM logs').m);
  while (ref.feitos < passos.length && n < LOTE && !(ate && n && Date.now() > ate)) {
    const p = passos[ref.feitos];
    try { D.tx(() => p.fn(ctx)); } // (dentro de outra transação é um SAVEPOINT: um passo recusado não estraga o lote)
    catch (e) { if (e.code === 'INDISPONIVEL' || !e.status) throw e; falhas++; ref.saltados++; ref.erro = String(e.message).slice(0, 160); }
    ref.feitos++; n += p.n; tentados++;
  }
  // o núcleo fiscal recusou passos e o lote não emitiu nada (emissão bloqueada, por exemplo): não vale a pena insistir
  if (falhas && Number(D.get('SELECT COALESCE(MAX(id), 0) m FROM documentos').m) === docAntes) throw new Error(ref.erro); // o núcleo fiscal recusa tudo (emissão bloqueada, por exemplo): não vale a pena insistir
  // como na cobrança da aplicação: o ato fica ligado ao documento e a consulta de hoje, já cobrada, passa a Concluída
  if (doc.size) D.run(`UPDATE tratamentos t SET documento_id=v.d FROM (VALUES ${[...doc].map(([t, d]) => `(${Number(t)},${Number(d)})`).join(',')}) v(t, d) WHERE t.id=v.t AND t.documento_id IS NULL`);
  if (cobradas.length) D.run(`UPDATE marcacoes SET estado_id=(SELECT id FROM estados WHERE nome='Concluída' AND categoria='REALIZADAS') WHERE id IN (${cobradas.join(',')})
    AND EXISTS (SELECT 1 FROM estados WHERE nome='Concluída' AND categoria='REALIZADAS')`);
  // o registo de atividade fica com a data de cada documento (senão eram centenas de linhas "emitir" no minuto do arranque, a tapar tudo o resto)
  D.run(`UPDATE logs l SET data = d.data || ' ' || lpad((9 + l.id % 9)::text, 2, '0') || ':' || lpad((l.id * 7 % 60)::text, 2, '0') || ':00'
    FROM documentos d WHERE l.id > ? AND l.acao LIKE 'emitir %' AND l.detalhe = d.numero AND d.data < ?`, logAntes, ref.dia);
  gravar(PASSO, JSON.stringify(ref));
  const acabou = ref.feitos >= passos.length;
  if (acabou) {
    gravarMarca('feita');
    D.log(null, 'dados de demonstração', `faturação: ${D.get('SELECT COUNT(*) n FROM documentos').n} documentos${ref.saltados ? ` (${ref.saltados} passos saltados: ${ref.erro})` : ''}`);
  }
  return { feitos: ref.feitos, total: passos.length, acabou };
}

// Faz um lote (ou, com { tudo: true }, todos de seguida). `ms`: tempo máximo de relógio para este lote (alojamento).
// → null (não era para correr) ou { documentos, feitos, total, acabou, instrucoes, ms } | { erro }
function correr({ tudo = false, ms = 0 } = {}) {
  if (process.env.DEMO !== '1' || D.faltaAdmin || pendente === false) return null;
  let res = null;
  try {
    if (marca() !== 'pendente') { pendente = false; return null; }
    pendente = true;
    const t0 = Date.now(), n0 = D.db.instrucoes;
    for (;;) {
      let r = null;
      D.tx(() => {
        if (marca() !== 'pendente') return; // outra instância fez (ou está a acabar de fazer) este passo
        r = lote(ms ? t0 + ms : 0);
      });
      if (!r || r.acabou) pendente = false;
      if (r && !r.ignorada) res = { ...r, documentos: Number(D.get('SELECT COUNT(*) n FROM documentos').n) };
      if (!tudo || !r || r.acabou) break;
    }
    if (res) Object.assign(res, { instrucoes: D.db.instrucoes - n0, ms: Date.now() - t0 });
  } catch (e) {
    res = { erro: e.message };
    console.error('Dados de demonstração: a faturação não foi criada —', e.message);
    // base indisponível: fica 'pendente' e o pedido seguinte repete; outro erro repetia-se sempre, por isso fica marcado
    if (e.code !== 'INDISPONIVEL') { pendente = false; try { gravarMarca('falhou'); D.log(null, 'dados de demonstração', `faturação falhou: ${String(e.message).slice(0, 200)}`); } catch { /* fica pendente */ } }
  }
  return res;
}

// Num alojamento: um lote por pedido enquanto houver trabalho (server.js chama isto em POST /api/admin/demo e no cron). Sem trabalho custa zero:
// a resposta fica em memória. Se outra instância estiver a meio de um lote, este pedido segue sem esperar por ela.
function continuar(ms = 6000) {
  if (pendente === false || process.env.DEMO !== '1' || D.faltaAdmin) return null;
  try {
    if (pendente === null && marca() !== 'pendente') { pendente = false; return null; }
    if (!D.get('SELECT pg_try_advisory_lock(364) ok').ok) return null;
    try { return correr({ ms }); } finally { D.get('SELECT pg_advisory_unlock(364)'); }
  } catch (e) { console.error('Dados de demonstração:', e.message); return null; }
}

// para o Painel do administrador: null (nada a dizer) ou { feitos, total } enquanto a faturação de demonstração está a ser preparada
function estado() {
  if (process.env.DEMO !== '1' || pendente === false) return null;
  if (marca() !== 'pendente') { pendente = false; return null; }
  const p = lerPasso();
  return { feitos: p?.feitos || 0, total: p?.total || 0 };
}

module.exports = { correr, continuar, estado, LOTE };
