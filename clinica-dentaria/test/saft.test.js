'use strict';
// SAF-T (PT) 1.04_01 (docs/spec-faturacao-certificada.md §6; regras em docs/fiscal/R2-saft.md).
// Um cenário rico criado pela API numa base temporária; o ficheiro descarregado valida-se no XSD (xmllint, se existir)
// e nas regras que o XSD 1.0 não cobre. Os valores esperados são literais calculados à mão a partir do cenário.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-saft-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const S = require('../saft');

const XSD = path.join(__dirname, 'fixtures', 'saft', 'SAFTPT1.04_01.xsd10.xsd');
let base, cookie = '', ckRec;
async function api(metodo, url, corpo, ck = cookie) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const buf = Buffer.from(await r.arrayBuffer()); let body; try { body = JSON.parse(buf.toString()); } catch { body = buf; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, String(r.body?.erro || r.body?.error || JSON.stringify(r.body))); return r.body; };
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ANO = hoje().slice(0, 4), MES = hoje().slice(5, 7), PERIODO = `ano=${ANO}&mes=${MES}`;
const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
const doc = (tipo, paciente_id, linhas, extra = {}) => ok('POST', 'documentos', { tipo, paciente_id, linhas, ...extra });
const paciente = async (nome, extra = {}) => (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome, ...extra })).id;
const recibo = (paciente_id, documento_id, valor, metodo = 'Numerário') => ok('POST', 'recibos', { paciente_id, documento_id, valor, metodo });

// leitura do XML sem dependências: blocos e valores por nome de elemento
const blocos = (x, nome) => x.match(new RegExp(`<${nome}>[\\s\\S]*?</${nome}>`, 'g')) || [];
const val = (x, nome) => (x.match(new RegExp(`<${nome}>([^<]*)</${nome}>`)) || [])[1];
const vals = (x, nome) => [...x.matchAll(new RegExp(`<${nome}>([^<]*)</${nome}>`, 'g'))].map(m => m[1]);
const seccao = (x, nome) => (x.match(new RegExp(`<${nome}>[\\s\\S]*</${nome}>`)) || [''])[0];
const soma = a => Math.round(a.reduce((s, v) => s + Number(v), 0) * 100) / 100;
function xmllint(t, ficheiro) {
  const r = spawnSync('xmllint', ['--noout', '--schema', XSD, ficheiro], { encoding: 'utf8' });
  if (r.error) { t.skip('AVISO: xmllint não está instalado — validação XSD ignorada'); return false; }
  assert.equal(r.status, 0, r.stderr);
  return true;
}

// XSD 1.1 oficial (com as asserções que o xmllint, XSD 1.0, não corre): valida com o módulo Python xmlschema, se existir
const XSD11 = path.join(__dirname, 'fixtures', 'saft', 'SAFTPT1.04_01.xsd');
function xsd11(t, ficheiro) {
  const py = `import sys\ntry:\n    import xmlschema\nexcept ImportError:\n    sys.exit(77)\nerros = list(xmlschema.XMLSchema11(sys.argv[1]).iter_errors(sys.argv[2]))\nfor e in erros[:10]:\n    print(e.reason, '@', e.path)\nsys.exit(1 if erros else 0)`;
  const r = spawnSync('python3', ['-I', '-c', py, XSD11, ficheiro], { encoding: 'utf8' });
  if (r.error || r.status === 77) { t.skip('AVISO: python3 com o módulo xmlschema não está instalado — validação XSD 1.1 ignorada (pip install xmlschema)'); return false; }
  assert.equal(r.status, 0, (r.stdout + r.stderr).slice(0, 3000));
  return true;
}

let buf, xml, n = {}; // n: números dos documentos do cenário
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  await ok('POST', 'users', { nome: 'Receção', login: 'rec', password: 'provisoria1', perfil: 'rececao' });
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'rec', password: 'provisoria1' }) });
  ckRec = r.headers.get('set-cookie').split(';')[0];
  await api('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ckRec);
  await ok('PUT', 'fiscal/config', { fiscal_produtor_nif: '500000000', fiscal_produtor_nome: 'Produtor de Software, Lda' });

  const cf = await paciente('Consumidor final');
  const p1 = await paciente('José Açúcar & Filhos <Lda> — 5 €', { nif: '123456789', morada: 'Rua da Sé, 5', cod_postal: '1000-001', localidade: 'Lisboa' });
  const p2 = await paciente('Maria Sem Nif');
  const p3 = await paciente('Ωmega Coração');
  const nor = (await ok('GET', 't/ivas')).find(v => v.taxa === 23 && v.regiao === 'PT');

  n.frCf = (await doc('FR', cf, [L(50)])).numero;                                   // FR isenta a consumidor final sem dados
  n.frNif = (await doc('FR', p1, [L(60)], { pagamentos: [{ metodo: 'Numerário', valor: 20 }, { metodo: 'Multibanco', valor: 40 }] })).numero; // pagamento misto
  const ft = await doc('FT', p2, [L(100)]); n.ft = ft.numero;
  n.rg1 = (await recibo(p2, ft.id, 40)).numero;                                      // recibo parcial
  n.rg2 = (await recibo(p2, ft.id, 60, 'Transferência')).numero;                     // recibo final
  n.fs = (await doc('FS', p3, [L(30)])).numero;
  const mista = await doc('FT', p1, [L(30), { descricao: 'Escova elétrica', preco: 100, iva_id: nor.id }]); n.mista = mista.numero; // isento + 23 %
  n.ncParcial = (await doc('NC', p1, [L(10)], { ref_documento_id: mista.id, ref_motivo: 'desconto' })).numero;
  const ft70 = await doc('FT', p2, [L(70)]); n.ft70 = ft70.numero;
  n.ncTotal = (await doc('NC', p2, [L(70)], { ref_documento_id: ft70.id, ref_motivo: 'devolucao' })).numero;
  n.nd = (await doc('ND', p1, [L(15)], { ref_documento_id: mista.id })).numero;
  const anul = await doc('FT', p2, [L(99)]); n.anulada = anul.numero;
  await ok('POST', `documentos/${anul.id}/anular`, { motivo: 'Emitida por engano ao paciente errado' });
  const ft25 = await doc('FT', p2, [L(25)]);
  const rgA = await recibo(p2, ft25.id, 25); n.rgAnulado = rgA.numero;
  await ok('POST', `documentos/${rgA.id}/anular`, { motivo: 'Pagamento devolvido' });
  const o = await ok('POST', 'orcamentos', { paciente_id: p1, linhas: [L(300)] });
  n.or = (await ok('POST', `orcamentos/${o.id}/emitir`)).numero;
  n.pf = (await doc('PF', p1, [L(80)])).numero;
  n.desconto = (await doc('FT', p1, [L(33.33, { qtd: 3, desconto_pct: 10 })], { origem: n.or })).numero; // 3 × 33,33 − 10 % = 89,99; fatura o orçamento
  n.oferta = (await doc('FT', p1, [L(40), L(60, { descricao: 'Destartarização', desconto_pct: 100 })])).numero; // linha oferecida a 100 %
  await ok('POST', 'fiscal/formacao', { ativo: true });
  n.formacao = (await doc('FT', p2, [L(999)])).numero;                               // formação: nunca vai para o SAF-T
  await ok('POST', 'fiscal/formacao', { ativo: false });

  const d = await api('GET', `saft?${PERIODO}`);
  assert.equal(d.status, 200, d.body.toString().slice(0, 500));
  assert.match(d.headers.get('content-disposition'), /attachment; filename="PREPARACAO_SAFT-PT_500000000_\d{4}-\d{2}\.xml"/);
  buf = d.body; xml = buf.toString('latin1');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('o SAF-T do cenário valida no XSD (xmllint)', t => {
  const f = path.join(dir, 'saft.xml'); fs.writeFileSync(f, buf);
  xmllint(t, f);
});

test('Windows-1252: declaração coerente, acentos num só byte, € = 0x80, nada em UTF-8; fora do conjunto → "?" com aviso', async () => {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="Windows-1252"?>'));
  assert.ok(buf.includes(Buffer.from([0x41, 0xE7, 0xFA, 0x63, 0x61, 0x72])), 'Açúcar em Windows-1252');
  assert.ok(buf.includes(Buffer.from([0x35, 0x20, 0x80])), '"5 €" com € = 0x80');
  assert.ok(!buf.includes(Buffer.from('ç')) && !buf.includes(Buffer.from('€')) && !buf.includes(Buffer.from('Ω')), 'sem sequências UTF-8');
  assert.ok(xml.includes('<CompanyName>?mega Cora\xE7\xE3o</CompanyName>'));
  assert.ok(xml.includes('&amp; Filhos &lt;Lda&gt; \x97 5 \x80</CompanyName>'), 'XML escapado; travessão = 0x97');
  const v = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.ok(v.problemas.some(p => p.nivel === 'aviso' && /Windows-1252/.test(p.texto) && p.texto.includes('Ω')), JSON.stringify(v.problemas));
  const r = S.win1252('Açúcar € “x” Ω\u0081');
  assert.deepEqual([...r.buf], [0x41, 0xE7, 0xFA, 0x63, 0x61, 0x72, 0x20, 0x80, 0x20, 0x93, 0x78, 0x94, 0x20, 0x3F, 0x3F]);
  assert.deepEqual(r.perdidos, ['Ω', '\u0081']);
});

test('Header: versão, base F, período, produtor e ProductID com uma só "/"', () => {
  const h = seccao(xml, 'Header');
  assert.equal(val(h, 'AuditFileVersion'), '1.04_01');
  assert.equal(val(h, 'TaxAccountingBasis'), 'F');
  assert.equal(val(h, 'TaxRegistrationNumber'), '500000000');
  assert.equal(val(h, 'PostalCode'), '4400-000'); assert.equal(val(h, 'City'), 'Vila Nova de Gaia');
  assert.equal(val(h, 'StartDate'), `${ANO}-${MES}-01`);
  assert.equal(val(h, 'EndDate'), `${ANO}-${MES}-${new Date(Number(ANO), Number(MES), 0).getDate()}`);
  assert.equal(val(h, 'SoftwareCertificateNumber'), '0');
  assert.match(val(h, 'ProductID'), /^[^/]+\/[^/]+$/);
});

test('isenção ↔ taxa: linha a 0 % leva motivo e código; linha com taxa não leva nenhum', () => {
  const linhas = blocos(seccao(xml, 'SalesInvoices'), 'Line').concat(blocos(seccao(xml, 'WorkingDocuments'), 'Line'));
  assert.ok(linhas.length >= 17);
  for (const l of linhas) {
    const zero = Number(val(l, 'TaxPercentage')) === 0;
    assert.equal(/<TaxExemptionReason>/.test(l), zero, l); assert.equal(/<TaxExemptionCode>/.test(l), zero, l);
    if (zero) { assert.match(val(l, 'TaxExemptionCode'), /^M\d\d$/); assert.ok(val(l, 'TaxExemptionReason').length >= 6 && val(l, 'TaxExemptionReason').length <= 60); }
  }
  const nor = linhas.find(l => val(l, 'Description') === 'Escova el\xE9trica');
  assert.equal(val(nor, 'TaxCode'), 'NOR'); assert.equal(val(nor, 'TaxPercentage'), '23.00'); assert.equal(val(nor, 'CreditAmount'), '100.00');
});

test('SalesInvoices: NumberOfEntries conta todos; totais sem os anulados; FT/FS/FR/ND a crédito, NC a débito', () => {
  const si = seccao(xml, 'SalesInvoices'), inv = blocos(si, 'Invoice');
  assert.equal(val(si, 'NumberOfEntries'), '13'); assert.equal(inv.length, 13);
  assert.equal(val(si, 'TotalCredit'), '609.99'); // 50+60+100+30+130+70+15+25+89.99+40 (a anulada de 99 fica de fora)
  assert.equal(val(si, 'TotalDebit'), '80.00');   // NC 10 + NC 70
  for (const i of inv) {
    const nc = val(i, 'InvoiceType') === 'NC';
    assert.equal(/<DebitAmount>/.test(i), nc, val(i, 'InvoiceNo')); assert.equal(/<CreditAmount>/.test(i), !nc, val(i, 'InvoiceNo'));
  }
  const a = inv.find(i => val(i, 'InvoiceNo') === n.anulada);
  assert.equal(val(a, 'InvoiceStatus'), 'A'); assert.equal(val(a, 'Reason'), 'Emitida por engano ao paciente errado'); assert.equal(val(a, 'CreditAmount'), '99.00');
  assert.deepEqual(inv.filter(i => val(i, 'InvoiceStatus') !== 'N').map(i => val(i, 'InvoiceNo')), [n.anulada]);
  assert.ok(!xml.includes(n.formacao) && !xml.includes('999.00'), 'documentos de formação fora do ficheiro');
});

test('totais de cada documento: NetTotal + TaxPayable = GrossTotal = valor assinado (2 casas); linhas somam o NetTotal', async () => {
  const lista = await ok('GET', 'documentos'), porNumero = Object.fromEntries(lista.map(d => [d.numero, d]));
  for (const i of blocos(seccao(xml, 'SalesInvoices'), 'Invoice')) {
    const no = val(i, 'InvoiceNo'), g = val(i, 'GrossTotal');
    assert.match(g, /^\d+\.\d\d$/);
    assert.equal(soma([val(i, 'NetTotal'), val(i, 'TaxPayable')]), Number(g), no);
    assert.equal(Number(g), porNumero[no].total, no);
    assert.equal(val(i, 'Hash'), porNumero[no].hash, no); assert.equal(val(i, 'Hash').length, 172);
    assert.equal(soma(vals(i, 'CreditAmount').concat(vals(i, 'DebitAmount'))), Number(val(i, 'NetTotal')), no);
  }
  const mista = blocos(xml, 'Invoice').find(i => val(i, 'InvoiceNo') === n.mista);
  assert.deepEqual([val(mista, 'NetTotal'), val(mista, 'TaxPayable'), val(mista, 'GrossTotal')], ['130.00', '23.00', '153.00']);
});

test('desconto e oferta: UnitPrice líquido, SettlementAmount = desconto; oferta a 100 % sai a 0.00 com Tax', () => {
  const d = blocos(xml, 'Invoice').find(i => val(i, 'InvoiceNo') === n.desconto);
  assert.equal(val(d, 'Quantity'), '3'); assert.equal(val(d, 'CreditAmount'), '89.99'); assert.equal(val(d, 'SettlementAmount'), '10.00');
  assert.ok(Math.abs(Number(val(d, 'UnitPrice')) * 3 - 89.99) < 0.00001, val(d, 'UnitPrice'));
  assert.equal(val(d, 'OriginatingON'), n.or, 'OrderReferences para o orçamento faturado');
  const o = blocos(blocos(xml, 'Invoice').find(i => val(i, 'InvoiceNo') === n.oferta), 'Line')[1];
  assert.equal(val(o, 'UnitPrice'), '0.00'); assert.equal(val(o, 'CreditAmount'), '0.00'); assert.equal(val(o, 'SettlementAmount'), '60.00');
  assert.ok(/<Tax>/.test(o));
});

test('References das NC = InvoiceNo da fatura corrigida, com motivo', () => {
  const inv = blocos(xml, 'Invoice'), de = no => inv.find(i => val(i, 'InvoiceNo') === no);
  assert.equal(val(de(n.ncParcial), 'Reference'), n.mista); assert.equal(val(de(n.ncTotal), 'Reference'), n.ft70);
  assert.equal(val(seccao(de(n.ncParcial), 'References'), 'Reason'), 'Desconto posterior');
  assert.equal(val(de(n.nd), 'Reference'), n.mista);
  assert.ok(inv.some(i => val(i, 'InvoiceNo') === n.mista) && inv.some(i => val(i, 'InvoiceNo') === n.ft70));
});

test('pagamentos nas faturas-recibo: um Payment por meio (misto: NU 20 + CD 40)', () => {
  const fr = blocos(xml, 'Invoice').find(i => val(i, 'InvoiceNo') === n.frNif);
  assert.deepEqual(blocos(fr, 'Payment').map(p => [val(p, 'PaymentMechanism'), val(p, 'PaymentAmount'), val(p, 'PaymentDate')]), [['NU', '20.00', hoje()], ['CD', '40.00', hoje()]]);
});

test('Payments: recibos como RG, sem Hash, ligados à fatura; o anulado fica de fora dos totais', () => {
  const py = seccao(xml, 'Payments'), ps = blocos(py, 'Payment').filter(p => /<PaymentRefNo>/.test(p));
  assert.equal(val(py, 'NumberOfEntries'), '3'); assert.equal(val(py, 'TotalCredit'), '100.00'); assert.equal(val(py, 'TotalDebit'), '0.00');
  assert.deepEqual(ps.map(p => val(p, 'PaymentRefNo')), [n.rg1, n.rg2, n.rgAnulado]);
  assert.ok(!/<Hash>/.test(py));
  for (const p of ps) { assert.equal(val(p, 'PaymentType'), 'RG'); assert.equal(val(p, 'TaxPayable'), '0.00'); assert.equal(val(p, 'NetTotal'), val(p, 'GrossTotal')); }
  assert.deepEqual([val(ps[0], 'OriginatingON'), val(ps[0], 'InvoiceDate'), val(ps[0], 'CreditAmount'), val(ps[0], 'PaymentMechanism')], [n.ft, hoje(), '40.00', 'NU']);
  assert.equal(val(ps[1], 'PaymentMechanism'), 'TB');
  assert.deepEqual([val(ps[2], 'PaymentStatus'), val(ps[2], 'Reason')], ['A', 'Pagamento devolvido']);
});

test('WorkingDocuments: OR e PF assinados; orçamento faturado fica com estado F', () => {
  const wd = seccao(xml, 'WorkingDocuments'), ds = blocos(wd, 'WorkDocument');
  assert.equal(val(wd, 'NumberOfEntries'), '2'); assert.equal(val(wd, 'TotalCredit'), '80.00'); // só a PF: o orçamento faturado (F) não conta nos totais
  assert.equal(val(wd, 'TotalDebit'), '0.00');
  assert.deepEqual(ds.map(d => [val(d, 'DocumentNumber'), val(d, 'WorkType'), val(d, 'WorkStatus'), val(d, 'Hash').length]), [[n.or, 'OR', 'F', 172], [n.pf, 'PF', 'N', 172]]);
});

test('clientes e produtos: genérico só para quem não deu dados; chaves únicas e todas as referências existem', () => {
  const mf = seccao(xml, 'MasterFiles'), cs = blocos(mf, 'Customer'), ids = cs.map(c => val(c, 'CustomerID'));
  assert.equal(new Set(ids).size, ids.length); assert.equal(cs.length, 4);
  const g = cs.find(c => val(c, 'CompanyName') === 'Consumidor final');
  assert.deepEqual([val(g, 'CustomerTaxID'), val(g, 'AddressDetail'), val(g, 'City'), val(g, 'PostalCode'), val(g, 'Country')], ['999999990', 'Desconhecido', 'Desconhecido', 'Desconhecido', 'Desconhecido']);
  const j = cs.find(c => val(c, 'CustomerTaxID') === '123456789');
  assert.deepEqual([val(j, 'AddressDetail'), val(j, 'City'), val(j, 'PostalCode'), val(j, 'Country'), val(j, 'SelfBillingIndicator')], ['Rua da S\xE9, 5', 'Lisboa', '1000-001', 'PT', '0']);
  const m = cs.find(c => val(c, 'CompanyName') === 'Maria Sem Nif');
  assert.equal(val(m, 'CustomerTaxID'), '999999990'); assert.notEqual(val(m, 'CustomerID'), val(g, 'CustomerID'));
  const sd = seccao(xml, 'SourceDocuments');
  assert.equal(val(blocos(sd, 'Invoice').find(i => val(i, 'InvoiceNo') === n.frCf), 'CustomerID'), val(g, 'CustomerID'));
  for (const id of vals(sd, 'CustomerID')) assert.ok(ids.includes(id), id);
  const cods = blocos(mf, 'Product').map(p => val(p, 'ProductCode'));
  assert.equal(new Set(cods).size, cods.length); assert.equal(cods.length, 3); // Consulta, Escova elétrica, Destartarização
  for (const c of vals(sd, 'ProductCode')) assert.ok(cods.includes(c), c);
  for (const p of blocos(mf, 'Product')) { assert.equal(val(p, 'ProductType'), 'S'); assert.equal(val(p, 'ProductNumberCode'), val(p, 'ProductCode')); }
  const taxas = blocos(mf, 'TaxTableEntry').map(t => [val(t, 'TaxCountryRegion'), val(t, 'TaxCode'), val(t, 'TaxPercentage')]);
  assert.deepEqual(taxas.sort(), [['PT', 'ISE', '0.00'], ['PT', 'NOR', '23.00']]);
});

test('formato: números no padrão e sem falhas de sequência, datas sem zona nem milissegundos, nada vazio, nada negativo', () => {
  const nums = [...vals(xml, 'InvoiceNo'), ...vals(xml, 'DocumentNumber'), ...vals(xml, 'PaymentRefNo')], series = {};
  for (const no of nums) {
    assert.match(no, /^[^ ]+ [^/^ ]+\/[0-9]+$/);
    const [serie, seq] = no.split('/'); (series[serie] ||= []).push(Number(seq));
  }
  for (const [s, seqs] of Object.entries(series)) assert.deepEqual(seqs, seqs.map((_, i) => seqs[0] + i), `sequência de ${s}`);
  const dh = ['SystemEntryDate', 'InvoiceStatusDate', 'WorkStatusDate', 'PaymentStatusDate'].flatMap(e => vals(xml, e));
  assert.ok(dh.length >= 36); for (const v of dh) assert.match(v, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
  for (const e of ['InvoiceDate', 'WorkDate', 'TransactionDate', 'TaxPointDate', 'DateCreated', 'PaymentDate']) for (const v of vals(xml, e)) assert.match(v, /^\d{4}-\d\d-\d\d$/);
  assert.ok(!/<[A-Za-z]+\/>/.test(xml) && !/<([A-Za-z]+)>\s*<\/\1>/.test(xml), 'sem elementos vazios');
  assert.ok(!/>\s*-\d/.test(xml), 'sem valores negativos');
  assert.ok(!/<ATCUD>\s*</.test(xml)); assert.ok(vals(xml, 'ATCUD').every(a => a === '0'), 'preparação: ATCUD 0');
});

test('verificar: resumo do período e avisos antes de exportar; a exportação fica nos eventos fiscais', async () => {
  const v = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.equal(v.ok, true, JSON.stringify(v.problemas));
  assert.deepEqual(v.resumo, { faturas: 11, notas_credito: 2, recibos: 3, orcamentos: 2, total_credito: 609.99, total_debito: 80 });
  assert.ok(v.problemas.every(p => ['erro', 'aviso'].includes(p.nivel) && p.texto));
  assert.ok(v.problemas.some(p => /prepara/i.test(p.texto)), 'avisa que o ficheiro de preparação não serve para a AT');
  const ev = (await ok('GET', 'fiscal/eventos')).filter(e => e.tipo === 'exportação SAF-T');
  assert.equal(ev.length, 1); assert.ok(ev[0].detalhe.startsWith(`${ANO}-${MES}`), ev[0].detalhe);
  // dados da empresa em falta → erro, e a exportação é recusada com a indicação do que falta
  await ok('PUT', 'config', { clinica_morada: '' });
  const f = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.equal(f.ok, false); assert.ok(f.problemas.some(p => p.nivel === 'erro' && /Morada da clínica em falta \(Configuração › Empresa \/ clínica\)/.test(p.texto)), JSON.stringify(f.problemas));
  const r = await api('GET', `saft?${PERIODO}`); assert.equal(r.status, 409, JSON.stringify(r.body));
  await ok('PUT', 'config', { clinica_morada: 'Rua Exemplo, 100' });
});

// Decisão (R2: SalesInvoices é a tabela de base; "sem elementos vazios"): um período sem documentos dá um ficheiro válido
// com Header, o cliente genérico e SalesInvoices a zeros, e o verificar avisa que não houve faturação.
test('período sem documentos: ficheiro válido com Header, cliente genérico e SalesInvoices a zeros', async t => {
  const r = await api('GET', 'saft?ano=2001&mes=2'); assert.equal(r.status, 200);
  const x = r.body.toString('latin1');
  assert.deepEqual([val(x, 'StartDate'), val(x, 'EndDate'), val(x, 'NumberOfEntries'), val(x, 'TotalDebit'), val(x, 'TotalCredit')], ['2001-02-01', '2001-02-28', '0', '0.00', '0.00']);
  assert.ok(!/<Invoice>|<WorkingDocuments>|<Payments>|<Product>|<TaxTable>/.test(x)); assert.equal(blocos(x, 'Customer').length, 1);
  assert.ok(!/<[A-Za-z]+\/>/.test(x));
  const v = await ok('GET', 'saft/verificar?ano=2001&mes=2');
  assert.equal(v.ok, true); assert.ok(v.problemas.some(p => p.nivel === 'aviso' && /sem documentos/i.test(p.texto)));
  const f = path.join(dir, 'vazio.xml'); fs.writeFileSync(f, r.body); xmllint(t, f);
});

test('ano completo: de 1 de janeiro a 31 de dezembro, com os mesmos documentos', async () => {
  const x = (await api('GET', `saft?ano=${ANO}`)).body.toString('latin1');
  assert.deepEqual([val(x, 'StartDate'), val(x, 'EndDate'), val(x, 'FiscalYear')], [`${ANO}-01-01`, `${ANO}-12-31`, ANO]);
  assert.equal(val(seccao(x, 'SalesInvoices'), 'TotalDebit'), '80.00');
});

test('rotas: só administradores, só GET, parâmetros validados (nada chega ao SQL sem ser número)', async () => {
  assert.equal((await api('GET', `saft?${PERIODO}`, null, ckRec)).status, 403);
  assert.equal((await api('GET', `saft/verificar?${PERIODO}`, null, ckRec)).status, 403);
  assert.equal((await api('GET', `saft?${PERIODO}`, null, '')).status, 401);
  for (const q of ['', 'ano=', 'ano=abc', 'ano=2026;DROP TABLE documentos', "ano=2026' OR '1'='1", 'ano=1899', 'ano=2026.5', 'ano=2026&mes=13', 'ano=2026&mes=0', 'ano=2026&mes=1e0', 'ano=2026&mes=../x']) {
    assert.equal((await api('GET', `saft?${q}`)).status, 400, q);
    assert.equal((await api('GET', `saft/verificar?${q}`)).status, 400, q);
  }
  assert.equal((await api('POST', `saft?${PERIODO}`, {})).status, 404);
  assert.equal((await api('GET', `saft/outra?${PERIODO}`)).status, 404);
  assert.throws(() => S.gerarSaft({ ano: '2026', mes: '1; DROP' }), { status: 400 });
});

test('fatura com várias origens ("A; B") leva um OrderReferences por número e marca os dois orçamentos como faturados', async t => {
  const p = await paciente('Vários Abates');
  const ors = [];
  for (const v of [70, 90]) { const o = await ok('POST', 'orcamentos', { paciente_id: p, linhas: [L(v)] }); ors.push((await ok('POST', `orcamentos/${o.id}/emitir`)).numero); }
  const ft = await doc('FT', p, [L(100), L(60)], { origem: ors.join('; ') });
  const v = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.deepEqual(v.problemas.filter(x => x.nivel === 'erro'), []);
  const r = await api('GET', `saft?${PERIODO}`); assert.equal(r.status, 200);
  const x = r.body.toString('latin1'), inv = n => blocos(x, 'Invoice').find(b => b.includes(`<InvoiceNo>${n}</InvoiceNo>`));
  const linhas = blocos(inv(ft.numero), 'Line'); assert.equal(linhas.length, 2);
  for (const l of linhas) assert.deepEqual(blocos(l, 'OrderReferences').map(o => o.match(/<OriginatingON>(.*?)</)[1]), ors);
  for (const o of ors) assert.match(blocos(x, 'WorkDocument').find(b => b.includes(`<DocumentNumber>${o}</DocumentNumber>`)), /<WorkStatus>F</);
  const fx = path.join(dir, 'origens.xml'); fs.writeFileSync(fx, r.body);
  xsd11(t, fx);
});

test('XSD 1.1 oficial (xmlschema): o mês rico do cenário e um mês sem documentos validam, asserções incluídas', async t => {
  const rico = path.join(dir, 'rico11.xml'), vazio = path.join(dir, 'vazio11.xml');
  fs.writeFileSync(rico, (await api('GET', `saft?${PERIODO}`)).body);
  if (!xsd11(t, rico)) return;
  const v = await api('GET', 'saft?ano=2001&mes=2'); assert.equal(v.status, 200);
  fs.writeFileSync(vazio, v.body);
  xsd11(t, vazio);
  // o validador apanha mesmo um ficheiro errado (senão o teste acima não provava nada)
  const mau = path.join(dir, 'mau11.xml'); fs.writeFileSync(mau, Buffer.from(v.body.toString('latin1').replace('<TaxAccountingBasis>F<', '<TaxAccountingBasis>Z<'), 'latin1'));
  assert.throws(() => xsd11(t, mau), /TaxAccountingBasis|Z/);
});

test('marcar como enviado à AT: por mês, só admin, só meses acabados; desfaz-se; fica no registo fiscal', async () => {
  const d = new Date(); d.setDate(0); // último dia do mês anterior
  const ano = d.getFullYear(), mes = d.getMonth() + 1, nome = `${ano}-${String(mes).padStart(2, '0')}`;
  assert.deepEqual(await ok('GET', 'saft/enviados'), {});
  assert.equal((await api('POST', 'saft/enviado', { ano, mes }, ckRec)).status, 403);
  assert.equal((await api('GET', 'saft/enviados', null, ckRec)).status, 403);
  const r = await api('POST', 'saft/enviado', { ano: ANO, mes: MES }); assert.equal(r.status, 409); assert.match(r.body.erro, /ainda não acabou/);
  assert.equal((await api('POST', 'saft/enviado', { ano })).status, 400);
  assert.equal((await api('POST', 'saft/enviado', { ano: 'x', mes: 1 })).status, 400);
  const m = await ok('POST', 'saft/enviado', { ano, mes });
  assert.match(m[nome].em, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/); assert.equal(m[nome].por, 'Administrador');
  await ok('POST', 'saft/enviado', { ano, mes }); // repetir não duplica o evento
  assert.deepEqual(Object.keys(await ok('GET', 'saft/enviados')), [nome]);
  assert.deepEqual(await ok('POST', 'saft/enviado', { ano, mes, enviado: false }), {});
  const ev = (await ok('GET', 'fiscal/eventos')).filter(e => e.detalhe === nome).map(e => e.tipo);
  assert.deepEqual(ev, ['SAF-T desmarcado (não enviado)', 'SAF-T marcado como enviado à AT']);
  // a lista não se altera pela configuração geral
  assert.equal((await api('PUT', 'config', { saft_enviados: '{"2020-01":{}}' })).status, 400);
});

// Regressão (auditoria A1): a emissão e a exportação têm as mesmas regras — nada do que FISCAL.emitir aceita pode travar o SAF-T.
test('tudo o que a emissão aceita passa em verificarSaft: adiantamento (ProductType "O"), abate, oferta, textos no limite e anulados', async t => {
  const p = await paciente('Paciente Regressão', { nif: '123456789' }); // o mesmo NIF do José, com outro nome
  const ad = await ok('POST', `pacientes/${p}/adiantamento`, { valor: 80 });
  await doc('FT', p, [L(12.345, { descricao: 'Ab', qtd: 3, desconto_pct: 33.3 }), L(0.01, { descricao: 'ç'.repeat(200) })], { notas: 'n'.repeat(1000) });
  const fs1 = await doc('FS', p, [L(100)], { pago_ato: false });
  await recibo(p, fs1.id, 100, 'MB WAY');
  const an = await doc('FR', p, [L(7)]); await ok('POST', `documentos/${an.id}/anular`, { motivo: 'm' });
  assert.equal((await api('POST', 'recibos', { paciente_id: p, valor: 5 })).status, 400); // o "por conta" já não se emite
  const v = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.deepEqual(v.problemas.filter(x => x.nivel === 'erro'), []);
  assert.ok(v.problemas.some(x => x.nivel === 'aviso' && x.texto.includes('123456789') && /nomes diferentes/.test(x.texto)), JSON.stringify(v.problemas));
  const novo = (await api('GET', `saft?${PERIODO}`)).body;
  const x = novo.toString('latin1'), prod = blocos(x, 'Product');
  assert.deepEqual(prod.filter(b => val(b, 'ProductType') === 'O').map(b => val(b, 'ProductCode')), ['ADIANT']);
  assert.ok(x.includes(ad.numero));
  const f = path.join(dir, 'regressao.xml'); fs.writeFileSync(f, novo); xmllint(t, f);
});

// Recibos "por conta" de versões anteriores só podem existir anulados (a verificação mandava anulá-los): já não travam a exportação.
test('um recibo "por conta" antigo, já anulado, não impede a exportação e o ficheiro continua válido no XSD', async t => {
  const D = require('../db');
  const s = D.get("SELECT * FROM series_fiscais WHERE tipo_doc='RG' AND estado='A' AND tipo_serie='N'"), seq = s.ultimo + 1, numero = `RG ${s.identificador}/${seq}`;
  const agora = `${hoje()}T23:59:59`;
  const id = Number(D.run(`INSERT INTO documentos (tipo, numero, paciente_id, data, total_base, total, estado, serie_id, seq, system_entry_date, atcud, ambiente, legado, cliente_nome, cliente_nif, cliente_pais, estado_em, estado_por, estado_motivo)
    VALUES ('RG', ?, 1, ?, 5, 5, 'emissao', ?, ?, ?, '0', 'preparacao', 0, 'Consumidor final', '999999990', 'PT', ?, 1, 'Recibo por conta: substituído por adiantamento')`, numero, hoje(), s.id, seq, agora, agora).lastInsertRowid);
  D.run("INSERT INTO documento_linhas (documento_id, descricao, qtd, preco, total) VALUES (?, 'Pagamento por conta', 1, 5, 5)", id);
  D.run("UPDATE documentos SET estado='anulado' WHERE id=?", id);
  D.run('UPDATE series_fiscais SET ultimo=? WHERE id=?', seq, s.id);
  const v = await ok('GET', `saft/verificar?${PERIODO}`);
  assert.deepEqual(v.problemas.filter(x => x.nivel === 'erro'), []);
  const r = await api('GET', `saft?${PERIODO}`);
  assert.equal(r.status, 200);
  const py = blocos(seccao(r.body.toString('latin1'), 'Payments'), 'Payment').find(b => val(b, 'PaymentRefNo') === numero);
  assert.deepEqual([val(py, 'PaymentStatus'), val(py, 'OriginatingON')], ['A', 'Desconhecido']);
  const f = path.join(dir, 'anulado.xml'); fs.writeFileSync(f, r.body); xmllint(t, f);
});
