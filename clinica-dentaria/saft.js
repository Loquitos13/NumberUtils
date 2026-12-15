'use strict';
// SAF-T (PT) de faturação, estrutura 1.04_01 (docs/spec-faturacao-certificada.md §6; regras em docs/fiscal/R2-saft.md).
// Lê só o que está gravado (snapshots dos documentos): nunca os legados, os de formação, nem os de outro ambiente.
// Um período sem documentos dá um ficheiro válido: Header, o cliente genérico e SalesInvoices a zeros (sem elementos vazios).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const D = require('./db');
const F = require('./fiscal');
const { all, get, run } = D;
const { r2, hoje, MOTIVOS_NC, COD_SAFT } = F;

const NS = 'urn:OECD:StandardAuditFile-Tax:PT_1.04_01';
// documentos.origem pode trazer vários números separados por "; " (fatura que abate mais de um adiantamento)
const origens = d => String(d.origem || '').split('; ').filter(n => RE_NUMERO.test(n));
const RE_NUMERO = /^[^ ]+ [^/^ ]+\/[0-9]+$/, RE_DATAHORA = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/, RE_DATA = /^\d{4}-\d\d-\d\d$/;
const TAXAS = { ISE: 'Isento', RED: 'Taxa reduzida', INT: 'Taxa intermédia', NOR: 'Taxa normal' };
const VERSAO = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
const erro = (status, msg) => Object.assign(new Error(msg), { status });

// ---------- codificação e XML ----------
// Windows-1252 = Latin-1 mais estes 27 caracteres em 0x80–0x9F ("\0" marca as 5 posições sem carácter)
const CP1252 = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';
// → { buf, perdidos }: o que não existe em Windows-1252 sai como "?" e fica na lista (uma vez cada)
function win1252(texto) {
  const bytes = [], perdidos = new Set();
  for (const ch of String(texto)) {
    const c = ch.codePointAt(0), i = c > 0xFF ? CP1252.indexOf(ch) : -1;
    if (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) bytes.push(c);
    else if (i >= 0) bytes.push(0x80 + i);
    else { bytes.push(0x3F); perdidos.add(ch); }
  }
  return { buf: Buffer.from(bytes), perdidos: [...perdidos] };
}
// texto de um elemento: sem caracteres de controlo, aparado, cortado ao máximo do XSD e escapado
const limpo = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim();
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// elemento simples; sem valor não se gera (R2: nada de elementos vazios)
const el = (nome, v, max) => { const t = limpo(v, max); return t ? `<${nome}>${esc(t)}</${nome}>` : ''; };
const grupo = (nome, ...filhos) => { const f = filhos.flat().filter(Boolean); return f.length ? `<${nome}>\n${f.join('\n')}\n</${nome}>` : ''; };
const m2 = v => (Number(v) || 0).toFixed(2);
// monetário/decimal sem perder precisão: 2 casas quando chega, senão até 6 (preço unitário líquido de desconto)
const dec = v => { const n = Number(v) || 0; return Math.abs(n - r2(n)) < 1e-9 ? n.toFixed(2) : String(Number(n.toFixed(6))); };

// ---------- período ----------
function periodo(p) {
  const ano = String(p?.ano ?? ''), mes = p?.mes == null || p.mes === '' ? null : String(p.mes);
  if (!/^\d{4}$/.test(ano) || Number(ano) < 2000 || Number(ano) > 2100) throw erro(400, 'Ano inválido (AAAA)');
  if (mes != null && !(/^\d{1,2}$/.test(mes) && Number(mes) >= 1 && Number(mes) <= 12)) throw erro(400, 'Mês inválido (1 a 12)');
  const mm = mes == null ? null : String(Number(mes)).padStart(2, '0');
  const fim = mm ? new Date(Number(ano), Number(mm), 0).getDate() : 31;
  return { ano, mes: mm, de: `${ano}-${mm || '01'}-01`, ate: `${ano}-${mm || '12'}-${fim}`, nome: mm ? `${ano}-${mm}` : ano };
}

// ---------- dados ----------
// Lê o período e devolve tudo o que o ficheiro leva, mais os problemas encontrados e o resumo.
function ler(p) {
  const per = periodo(p), c = D.getConfig(), producao = c.fiscal_ambiente === 'producao';
  const problemas = [], prob = (nivel, texto) => problemas.push({ nivel, texto });

  // empresa e produtor
  const nif = String(c.clinica_nif || '').replace(/\s/g, ''), cp = String(c.clinica_cp || '').trim();
  const cidade = limpo(c.clinica_localidade || cp.replace(/^\d{4}-\d{3}\s*/, ''), 50);
  const nifOk = v => { try { D.validarNif(v); return /^\d{9}$/.test(v); } catch { return false; } };
  const onde = 'Configuração › Empresa / clínica', ondeF = 'Configuração › Faturação certificada';
  if (!nifOk(nif)) prob('erro', `NIF da clínica em falta ou inválido (${onde})`);
  if (!limpo(c.clinica_nome)) prob('erro', `Nome da clínica em falta (${onde})`);
  if (!limpo(c.clinica_morada)) prob('erro', `Morada da clínica em falta (${onde})`);
  if (!/^\d{4}-\d{3}\b/.test(cp)) prob('erro', `Código postal da clínica em falta ou fora do formato NNNN-NNN (${onde})`);
  if (!cidade) prob('erro', `Localidade da clínica em falta: escreva-a a seguir ao código postal (${onde})`);
  const prodNif = String(c.fiscal_produtor_nif || '').replace(/\s/g, ''), prodNome = limpo(c.fiscal_produtor_nome, 100).replace(/\//g, '-');
  if (!nifOk(prodNif)) prob('erro', `NIF do produtor do programa em falta (${ondeF})`);
  if (!prodNome) prob('erro', `Nome do produtor do programa em falta (${ondeF})`);
  const cert = producao ? Number(c.fiscal_cert_numero) || 0 : 0;
  if (producao && !cert) prob('erro', `N.º de certificado do programa em falta (${ondeF})`);
  if (!producao) prob('aviso', 'Programa em preparação (ainda sem certificado da AT): este ficheiro serve para testar e não para entregar no e-Fatura');

  const DO_PERIODO = 'd.legado IS DISTINCT FROM 1 AND COALESCE(d.formacao,0)=0 AND d.ambiente=? AND d.data BETWEEN ? AND ?', pp = [producao ? 'producao' : 'preparacao', per.de, per.ate];
  const docs = all(`SELECT d.*, u.login login, ua.login login_estado FROM documentos d LEFT JOIN users u ON u.id=d.user_id LEFT JOIN users ua ON ua.id=d.estado_por
    WHERE ${DO_PERIODO} ORDER BY d.tipo, d.serie_id, d.seq`, ...pp);
  // linhas e pagamentos do período inteiro em duas consultas, agrupados em memória por documento (em vez de duas ou três consultas por documento)
  const porDoc = (rows, k) => { const m = new Map(); for (const r of rows) (m.get(r[k]) || m.set(r[k], []).get(r[k])).push(r); return m; };
  const linhasDe = porDoc(all(`SELECT l.*, COALESCE(NULLIF(l.regiao,''), v.regiao) regiao, s.nome servico_nome FROM documento_linhas l JOIN documentos d ON d.id=l.documento_id
    LEFT JOIN ivas v ON v.id=l.iva_id LEFT JOIN servicos s ON s.id=l.servico_id WHERE ${DO_PERIODO} ORDER BY l.id`, ...pp), 'documento_id');
  const pagsDe = porDoc(all(`SELECT g.recibo_id, g.mecanismo, g.valor, g.data FROM pagamentos g JOIN documentos d ON d.id=g.recibo_id WHERE ${DO_PERIODO} ORDER BY g.id`, ...pp), 'recibo_id');
  // data de um documento pelo número (faturas liquidadas, orçamentos faturados): os do período já cá estão; os de fora vêm em lotes
  const dataDe = {}, numeroDe = {};
  for (const d of docs) { dataDe[d.numero] = d.data; numeroDe[d.id] = d.numero; }
  const refs = new Set(docs.flatMap(origens));
  for (const ls of linhasDe.values()) for (const l of ls) if (l.ref_documento) refs.add(l.ref_documento);
  const fora = [...refs].filter(n => !(n in dataDe));
  for (let i = 0; i < fora.length; i += 500) {
    const lote = fora.slice(i, i + 500);
    for (const r of all(`SELECT numero, data FROM documentos WHERE legado IS DISTINCT FROM 1 AND numero IN (${lote.map(() => '?').join(',')})`, ...lote)) dataDe[r.numero] = r.data;
  }
  const dataDoc = numero => numero && (dataDe[numero] ??= get('SELECT data FROM documentos WHERE numero=? AND legado IS DISTINCT FROM 1', numero)?.data || null);
  // orçamentos já faturados (ainda que em parte): há fatura que os refere (índice documentos(origem)) ou tratamentos deles já faturados. Só se houver orçamentos no período.
  const faturadoEm = new Map(), marca = (k, em) => { if (em && !(faturadoEm.get(k) <= em)) faturadoEm.set(k, em); };
  if (docs.some(d => F.CLASSES[d.tipo] === 'WD')) {
    const FATURA = "f.estado='emitido' AND f.legado IS DISTINCT FROM 1 AND COALESCE(f.formacao,0)=0 AND f.tipo IN ('FT','FS','FR')";
    for (const r of all(`SELECT f.origem k, MIN(f.system_entry_date) em FROM documentos f WHERE f.origem IS NOT NULL AND ${FATURA} GROUP BY f.origem`)) for (const k of r.k.split('; ')) marca(k, r.em);
    for (const r of all(`SELECT o.documento_id k, MIN(f.system_entry_date) em FROM orcamentos o JOIN tratamentos t ON t.orcamento_id=o.id JOIN documentos f ON f.id=t.documento_id
      WHERE o.documento_id IS NOT NULL AND ${FATURA} GROUP BY o.documento_id`)) marca(numeroDe[r.k], r.em);
  }

  const nomesNif = new Map(); // NIF → nomes diferentes com que aparece nos documentos
  const clientes = new Map(), produtos = new Map(), taxas = new Map(), semMorada = new Set(), seqs = new Map();
  const sec = { SI: [], WD: [], PY: [] }, tot = { SI: [0, 0], WD: [0, 0], PY: [0, 0] }; // [débito, crédito]
  for (const d of docs) {
    const classe = F.CLASSES[d.tipo];
    if (!classe) { prob('erro', `${d.numero}: tipo de documento desconhecido (${d.tipo})`); continue; }
    const anulado = d.estado === 'anulado', debito = d.tipo === 'NC';
    const p = t => prob('erro', `${d.numero}: ${t}`);
    const pc = t => { if (!anulado) p(t); }; // conteúdo: um documento anulado vai como está (já não se corrige) e não impede a exportação
    if (!RE_NUMERO.test(d.numero || '')) p('número fora do formato "TIPO SÉRIE/N"');
    if (!RE_DATAHORA.test(d.system_entry_date || '')) p('data e hora de gravação inválidas');
    if (anulado && !RE_DATAHORA.test(d.estado_em || '')) p('data e hora da anulação inválidas');
    if (classe !== 'PY' && String(d.hash || '').length !== 172) p('sem assinatura válida (corra a verificação de integridade)');
    if (!d.atcud || (producao && d.atcud === '0')) p('sem ATCUD (série sem código de validação da AT)');
    if ([d.total, d.total_base, d.total_iva].some(v => !(v >= 0))) p('valores negativos');
    if (Math.abs(r2(d.total_base + d.total_iva) - d.total) > 0.005) p('o total sem IVA mais o IVA não dá o total do documento');
    (seqs.get(d.serie_id) || seqs.set(d.serie_id, []).get(d.serie_id)).push(d);

    // cliente: o genérico só para quem não deu nenhum dado; com NIF um por NIF, só com nome um por ficha
    const cnif = String(d.cliente_nif || '').replace(/\s/g, ''), cnome = limpo(d.cliente_nome, 100), comNif = cnif && cnif !== '999999990';
    const generico = !comNif && (!cnome || /^consumidor final$/i.test(cnome));
    const cid = generico ? 'CF' : comNif ? cnif : d.paciente_id ? 'P' + d.paciente_id : d.entidade_id ? 'E' + d.entidade_id : 'D' + d.id; // fatura a entidade sem paciente
    const pais = /^[A-Z]{2}$/.test(d.cliente_pais || '') ? d.cliente_pais : null;
    clientes.set(cid, generico ? { id: cid, nif: '999999990', nome: 'Consumidor final' }
      : { id: cid, nif: cnif || '999999990', nome: cnome, morada: d.cliente_morada, cidade: d.cliente_localidade, cp: d.cliente_cp, pais });
    if (comNif) (nomesNif.get(cnif) || nomesNif.set(cnif, new Set()).get(cnif)).add(cnome);
    if (!generico && comNif && !(limpo(d.cliente_morada) && limpo(d.cliente_localidade) && limpo(d.cliente_cp) && pais)) semMorada.add(cnome);

    const ls = linhasDe.get(d.id) || [];
    if (!ls.length) p('sem linhas');
    let somaLinhas = 0;
    const linhas = ls.map((l, i) => {
      if (classe === 'PY') { // recibo: cada linha liquida uma fatura
        const origem = l.ref_documento || (d.ref_documento_id && (numeroDe[d.ref_documento_id] ??= get('SELECT numero FROM documentos WHERE id=?', d.ref_documento_id)?.numero)) || null;
        const temOrigem = origem && dataDoc(origem);
        if (!temOrigem) pc('recibo sem fatura de origem ("por conta"): não pode ir no SAF-T. Anule-o e emita uma fatura-recibo de adiantamento.');
        if (!(l.total >= 0)) p('valores negativos');
        somaLinhas += l.total;
        // anulado sem origem (recibos "por conta" antigos): o XSD exige o elemento, vai "Desconhecido" com a data do recibo
        return { n: i + 1, origem: temOrigem ? origem : 'Desconhecido', origemData: temOrigem ? dataDoc(origem) : d.data, valor: l.total };
      }
      const base = r2(l.qtd * l.preco * (1 - (l.desconto_pct || 0) / 100)), taxa = Number(l.iva) || 0;
      if (!(l.qtd > 0) || !(l.preco >= 0) || !(base >= 0) || taxa < 0) p(`linha ${i + 1} com quantidade ou valores inválidos`);
      const isento = taxa === 0, mot = limpo(l.isencao_motivo, 60);
      if (isento && !(/^M\d\d$/.test(l.isencao_cod || '') && mot.length >= 6)) p(`linha ${i + 1} a 0 % sem motivo de isenção (código e texto)`);
      if (!isento && (l.isencao_cod || l.isencao_motivo)) p(`linha ${i + 1} com taxa de IVA e motivo de isenção`);
      const cod = isento ? 'ISE' : TAXAS[l.iva_codigo] && l.iva_codigo !== 'ISE' ? l.iva_codigo : 'NOR';
      const regiao = ['PT', 'PT-AC', 'PT-MA'].includes(l.regiao) ? l.regiao : 'PT';
      taxas.set(`${regiao}|${cod}|${taxa}`, { regiao, cod, taxa });
      // produto: o código gravado na linha; texto livre → código estável derivado da descrição
      const desc = limpo(l.descricao, 200), pdesc = limpo(l.servico_nome || l.descricao, 200);
      const pcod = limpo(l.produto_codigo, 60) || 'L' + crypto.createHash('sha1').update(pdesc).digest('hex').slice(0, 12).toUpperCase();
      const ja = produtos.get(pcod);
      if (!ja) produtos.set(pcod, { cod: pcod, desc: pdesc, tipo: l.produto_codigo === F.ADIANT ? 'O' : 'S' }); // "O": adiantamentos (R2)
      else if (ja.desc !== pdesc && !ja.avisado) { ja.avisado = true; prob('aviso', `O código de artigo "${pcod}" aparece com designações diferentes ("${ja.desc}" e "${pdesc}"): no ficheiro sai a primeira`); }
      if (pdesc.length < 2) pc(`linha ${i + 1} com descrição demasiado curta`);
      if ((d.tipo === 'NC' || d.tipo === 'ND') && !l.ref_documento) p(`linha ${i + 1} sem o documento de origem`);
      somaLinhas += base;
      return { n: i + 1, pcod, pdesc: (ja || produtos.get(pcod)).desc, desc, qtd: l.qtd, unidade: l.unidade || 'UN', unit: base / l.qtd, base, taxa, cod, regiao,
        isCod: isento ? l.isencao_cod : null, isMot: isento ? mot : null, desconto: r2(l.desconto_valor), ref: l.ref_documento, refMotivo: MOTIVOS_NC[l.ref_motivo] };
    });
    if (Math.abs(r2(somaLinhas) - (classe === 'PY' ? d.total : d.total_base)) > 0.005) p('as linhas não somam o total do documento');

    let estado = anulado ? 'A' : 'N', estadoEm = anulado ? d.estado_em : d.system_entry_date;
    if (classe === 'WD' && !anulado && faturadoEm.has(d.numero)) { estado = 'F'; estadoEm = faturadoEm.get(d.numero); }
    if (estado === 'N') tot[classe][debito ? 0 : 1] += somaLinhas; // totais: só documentos normais (nem anulados, nem orçamentos já faturados)
    const pags = classe === 'WD' ? [] : (pagsDe.get(d.id) || [])
      .map(g => ({ mec: COD_SAFT.includes(g.mecanismo) ? g.mecanismo : 'OU', valor: g.valor, data: RE_DATA.test(g.data || '') ? g.data : d.data }));
    sec[classe].push({ d, cid, linhas, estado, estadoEm, motivo: anulado ? d.estado_motivo : null, fonte: d.login || 'Desconhecido',
      fonteEstado: (anulado ? d.login_estado : null) || d.login || 'Desconhecido', pags, origens: origens(d).map(n => ({ n, data: dataDoc(n) })) });
  }
  // numeração sem falhas dentro do período (cada série)
  for (const ds of seqs.values()) for (let i = 1; i < ds.length; i++) {
    if (ds[i].seq !== ds[i - 1].seq + 1) prob('erro', `Falha na numeração entre ${ds[i - 1].numero} e ${ds[i].numero}: corra a verificação de integridade (${ondeF})`);
  }
  for (const [n_, nomes] of nomesNif) if (nomes.size > 1) prob('aviso', `O NIF ${n_} aparece com nomes diferentes (${[...nomes].slice(0, 3).map(x => `"${x}"`).join(', ')}): no ficheiro sai o do último documento`);
  if (semMorada.size) prob('aviso', `${semMorada.size} cliente(s) com NIF sem morada, localidade ou código postal (sai "Desconhecido"): ${[...semMorada].slice(0, 5).join(', ')}${semMorada.size > 5 ? '…' : ''}`);
  if (!docs.length) { prob('aviso', `Período sem documentos (${per.nome}): o ficheiro sai só com o cabeçalho e os totais a zero`); clientes.set('CF', { id: 'CF', nif: '999999990', nome: 'Consumidor final' }); }
  for (const k of Object.keys(tot)) tot[k] = tot[k].map(r2);
  const conta = f => sec.SI.filter(f).length;
  const resumo = { faturas: conta(x => x.d.tipo !== 'NC'), notas_credito: conta(x => x.d.tipo === 'NC'), recibos: sec.PY.length, orcamentos: sec.WD.length,
    total_credito: tot.SI[1], total_debito: tot.SI[0] };
  return { per, c, nif, cp, cidade, prodNif, prodNome, cert, producao, clientes: [...clientes.values()], produtos: [...produtos.values()], taxas: [...taxas.values()], sec, tot, problemas, resumo };
}

// ---------- XML (a ordem dos elementos é a do XSD) ----------
function xmlLinha(l, d, o, monta) {
  return grupo('Line', el('LineNumber', l.n),
    o.origens.map(g => grupo('OrderReferences', el('OriginatingON', g.n, 60), el('OrderDate', g.data))),
    el('ProductCode', l.pcod, 60), el('ProductDescription', l.pdesc, 200), el('Quantity', String(Number(l.qtd))), el('UnitOfMeasure', l.unidade, 20), el('UnitPrice', dec(l.unit)),
    el('TaxPointDate', d.data_prestacao && RE_DATA.test(d.data_prestacao) && d.data_prestacao <= d.data ? d.data_prestacao : d.data),
    l.ref && grupo('References', el('Reference', l.ref, 60), el('Reason', l.refMotivo, 50)),
    el('Description', l.desc, 200), el(monta, m2(l.base)),
    grupo('Tax', el('TaxType', 'IVA'), el('TaxCountryRegion', l.regiao), el('TaxCode', l.cod), el('TaxPercentage', m2(l.taxa))),
    el('TaxExemptionReason', l.isMot, 60), el('TaxExemptionCode', l.isCod),
    l.desconto > 0 && el('SettlementAmount', m2(l.desconto)));
}
const xmlEstado = (o, e, origem) => grupo('DocumentStatus', el(e + 'Status', o.estado), el(e + 'StatusDate', o.estadoEm), el('Reason', o.motivo, 50), el('SourceID', o.fonteEstado, 30), el(origem, 'P'));
const xmlPag = (nome, g) => grupo(nome, el('PaymentMechanism', g.mec), el('PaymentAmount', m2(g.valor)), el('PaymentDate', g.data));
const xmlTotais = (d, ...mais) => grupo('DocumentTotals', el('TaxPayable', m2(d.total_iva)), el('NetTotal', m2(d.total_base)), el('GrossTotal', m2(d.total)), ...mais);
const cabecalho = (nome, lista, t, filhos) => grupo(nome, el('NumberOfEntries', lista.length), el('TotalDebit', m2(t[0])), el('TotalCredit', m2(t[1])), filhos);

function xml(x) {
  const { per, c, sec, tot } = x;
  const D_ = 'Desconhecido', ou = (v, max) => limpo(v, max) || D_;
  const header = grupo('Header', el('AuditFileVersion', '1.04_01'), el('CompanyID', x.nif || D_), el('TaxRegistrationNumber', x.nif), el('TaxAccountingBasis', 'F'),
    el('CompanyName', ou(c.clinica_nome, 100), 100),
    grupo('CompanyAddress', el('AddressDetail', ou(c.clinica_morada, 210), 210), el('City', x.cidade || D_, 50), el('PostalCode', (x.cp.match(/^\d{4}-\d{3}/) || [])[0]), el('Country', 'PT')),
    el('FiscalYear', per.ano), el('StartDate', per.de), el('EndDate', per.ate), el('CurrencyCode', 'EUR'),
    el('DateCreated', hoje()), el('TaxEntity', 'Global'),
    el('ProductCompanyTaxID', x.prodNif), el('SoftwareCertificateNumber', x.cert), el('ProductID', `Clínica Dentária/${x.prodNome}`, 255),
    el('ProductVersion', VERSAO, 30));
  const master = grupo('MasterFiles',
    x.clientes.map(k => grupo('Customer', el('CustomerID', k.id, 30), el('AccountID', D_), el('CustomerTaxID', k.nif, 30), el('CompanyName', k.nome, 100),
      grupo('BillingAddress', el('AddressDetail', ou(k.morada, 210), 210), el('City', ou(k.cidade, 50), 50), el('PostalCode', ou(k.cp, 20), 20), el('Country', k.pais || D_)),
      el('SelfBillingIndicator', 0))),
    x.produtos.map(k => grupo('Product', el('ProductType', k.tipo), el('ProductCode', k.cod, 60), el('ProductDescription', k.desc, 200), el('ProductNumberCode', k.cod, 60))),
    grupo('TaxTable', x.taxas.map(t => grupo('TaxTableEntry', el('TaxType', 'IVA'), el('TaxCountryRegion', t.regiao), el('TaxCode', t.cod), el('Description', TAXAS[t.cod]), el('TaxPercentage', m2(t.taxa))))));
  const si = cabecalho('SalesInvoices', sec.SI, tot.SI, sec.SI.map(o => { const d = o.d; return grupo('Invoice', el('InvoiceNo', d.numero, 60), el('ATCUD', d.atcud, 100),
    xmlEstado(o, 'Invoice', 'SourceBilling'), el('Hash', d.hash, 172), el('HashControl', d.hash_control || '1'), el('Period', Number(d.data.slice(5, 7))), el('InvoiceDate', d.data), el('InvoiceType', d.tipo),
    grupo('SpecialRegimes', el('SelfBillingIndicator', 0), el('CashVATSchemeIndicator', 0), el('ThirdPartiesBillingIndicator', 0)),
    el('SourceID', o.fonte, 30), el('SystemEntryDate', d.system_entry_date), el('CustomerID', o.cid, 30),
    o.linhas.map(l => xmlLinha(l, d, o, d.tipo === 'NC' ? 'DebitAmount' : 'CreditAmount')),
    xmlTotais(d, o.pags.map(g => xmlPag('Payment', g)))); }));
  const wd = sec.WD.length && cabecalho('WorkingDocuments', sec.WD, tot.WD, sec.WD.map(o => { const d = o.d; return grupo('WorkDocument', el('DocumentNumber', d.numero, 60), el('ATCUD', d.atcud, 100),
    xmlEstado(o, 'Work', 'SourceBilling'), el('Hash', d.hash, 172), el('HashControl', d.hash_control || '1'), el('Period', Number(d.data.slice(5, 7))), el('WorkDate', d.data), el('WorkType', d.tipo),
    el('SourceID', o.fonte, 30), el('SystemEntryDate', d.system_entry_date), el('CustomerID', o.cid, 30),
    o.linhas.map(l => xmlLinha(l, d, o, 'CreditAmount')), xmlTotais(d)); }));
  const py = sec.PY.length && cabecalho('Payments', sec.PY, tot.PY, sec.PY.map(o => { const d = o.d; return grupo('Payment', el('PaymentRefNo', d.numero, 60), el('ATCUD', d.atcud, 100),
    el('Period', Number(d.data.slice(5, 7))), el('TransactionDate', d.data), el('PaymentType', 'RG'), xmlEstado(o, 'Payment', 'SourcePayment'),
    o.pags.map(g => xmlPag('PaymentMethod', g)), el('SourceID', o.fonte, 30), el('SystemEntryDate', d.system_entry_date), el('CustomerID', o.cid, 30),
    o.linhas.map(l => grupo('Line', el('LineNumber', l.n), grupo('SourceDocumentID', el('OriginatingON', l.origem, 60), el('InvoiceDate', l.origemData)), el('CreditAmount', m2(l.valor)))),
    grupo('DocumentTotals', el('TaxPayable', '0.00'), el('NetTotal', m2(d.total)), el('GrossTotal', m2(d.total)))); }));
  return `<?xml version="1.0" encoding="Windows-1252"?>\n<AuditFile xmlns="${NS}">\n${[header, master, grupo('SourceDocuments', si, wd, py)].join('\n')}\n</AuditFile>\n`;
}

// ---------- interface ----------
function construir(p) {
  const x = ler(p), { buf, perdidos } = win1252(xml(x));
  if (perdidos.length) x.problemas.push({ nivel: 'aviso', texto: `Caracteres que não existem em Windows-1252 saem como "?": ${perdidos.slice(0, 20).join(' ')}` });
  return { buf, per: x.per, nif: x.nif, producao: x.producao, ok: !x.problemas.some(q => q.nivel === 'erro'), problemas: x.problemas, resumo: x.resumo };
}
// → { ok, problemas: [{ nivel: 'erro' | 'aviso', texto }], resumo }; ok = sem erros (os avisos não impedem a exportação)
function verificarSaft(p) { const { ok, problemas, resumo } = construir(p); return { ok, problemas, resumo }; }
// recusa (409) enquanto houver erros, porque o ficheiro sairia inválido
function exportar(p) {
  const r = construir(p), erros = r.problemas.filter(q => q.nivel === 'erro');
  if (erros.length) throw erro(409, `O SAF-T de ${r.per.nome} não pode ser exportado: ${erros.slice(0, 3).map(q => q.texto).join('; ')}${erros.length > 3 ? `; e mais ${erros.length - 3}` : ''}. Use "Verificar" para a lista completa.`);
  return r;
}
// → Buffer em Windows-1252
const gerarSaft = p => exportar(p).buf;

// ---------- meses já entregues à AT ----------
// A aplicação não envia o ficheiro: é o administrador que diz que o entregou. Fica em config.saft_enviados ({ 'AAAA-MM': { em, por } })
// e, por ser um facto fiscal, no registo fiscal (que não se altera): marcar e desfazer são dois eventos.
function enviados() { try { const o = JSON.parse(D.getConfig().saft_enviados || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } }
function marcarEnviado(b, user) {
  const per = periodo({ ano: b?.ano, mes: b?.mes });
  if (!per.mes) throw erro(400, 'Escolha o mês (o SAF-T entrega-se mês a mês)');
  if (per.ate >= hoje()) throw erro(409, `O mês ${per.nome} ainda não acabou: só se marca como enviado depois de exportar e entregar o ficheiro.`);
  const mapa = enviados(), ja = !!mapa[per.nome], quer = b.enviado !== false && b.enviado !== 0;
  if (ja !== quer) D.tx(() => {
    if (quer) mapa[per.nome] = { em: hoje() + 'T' + new Date().toTimeString().slice(0, 5), por: user?.nome || user?.login || null }; else delete mapa[per.nome];
    run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', 'saft_enviados', JSON.stringify(mapa));
    run('INSERT INTO fiscal_eventos (user_id, tipo, detalhe) VALUES (?,?,?)', user?.id || null, quer ? 'SAF-T marcado como enviado à AT' : 'SAF-T desmarcado (não enviado)', per.nome);
    D.log(user?.id, quer ? 'marcar SAF-T enviado' : 'desmarcar SAF-T enviado', per.nome);
  });
  return enviados();
}

// rotas (só administradores: o server.js valida antes de chamar): GET /api/saft?ano=&mes=, GET /api/saft/verificar?ano=&mes=,
// GET /api/saft/enviados e POST /api/saft/enviado { ano, mes, enviado }
function api(m, recurso, q, user, res, body) {
  const p = { ano: q.get('ano'), mes: q.get('mes') };
  if (m === 'GET' && recurso === 'verificar') return verificarSaft(p);
  if (m === 'GET' && recurso === 'enviados') return enviados();
  if (m === 'POST' && recurso === 'enviado') return marcarEnviado(body, user);
  if (m !== 'GET' || recurso) throw erro(404, 'Rota não encontrada');
  const r = exportar(p), buf = r.buf;
  run('INSERT INTO fiscal_eventos (user_id, tipo, detalhe) VALUES (?,?,?)', user?.id || null, 'exportação SAF-T',
    `${r.per.nome} · ${r.resumo.faturas + r.resumo.notas_credito} faturas e notas de crédito, ${r.resumo.recibos} recibos, ${r.resumo.orcamentos} orçamentos · SHA-256 ${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}`);
  D.log(user?.id, 'exportar SAF-T', r.per.nome);
  res.writeHead(200, { 'Content-Type': 'application/xml; charset=windows-1252', 'Content-Length': buf.length, 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${r.producao ? '' : 'PREPARACAO_'}SAFT-PT_${r.nif.replace(/\D/g, '')}_${r.per.nome}.xml"` });
  res.end(buf);
  return undefined;
}

module.exports = { gerarSaft, verificarSaft, win1252, api, enviados };
