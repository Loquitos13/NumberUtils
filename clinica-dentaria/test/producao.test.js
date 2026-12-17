'use strict';
// Modo produção de ponta a ponta: uma base temporária entra em produção (n.º de certificado fictício, produtor, séries com códigos de
// validação com formato válido) e verifica-se o que só existe em produção: ATCUD "código-seq", QR com R:<certificado>, rodapé
// "XXXX-Processado por programa certificado n.º N/AT", "Emitido por programa certificado" nos recibos, SAF-T com SoftwareCertificateNumber
// e sem o prefixo PREPARACAO, série de formação (F), séries do ano novo e o bloqueio de voltar atrás.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-producao-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');
const FISCAL = require('../fiscal');

let base, cookie = '';
async function api(metodo, url, corpo) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const buf = Buffer.from(await r.arrayBuffer()), tipo = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, body: /json/.test(tipo) ? JSON.parse(buf.toString('utf8')) : buf };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body?.erro || String(r.body).slice(0, 300))); return r.body; };
const recusa = async (status, ...a) => { const r = await api(...a); assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ANO = hoje().slice(0, 4), CERT = 4321;
// códigos de validação com formato válido (consoantes maiúsculas e algarismos 2–9), um por tipo; os de formação e os do ano seguinte são outros
const COD = { FT: 'BCDFGH23', FR: 'JKLMNP45', FS: 'QRSTVW67', NC: 'XYZBCD89', ND: 'FGHJKL23', RG: 'MNPQRS45', OR: 'TVWXYZ67', PF: 'BDGJMQ89' };
const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
const doc = (tipo, paciente_id, linhas, extra = {}) => ok('POST', 'documentos', { tipo, paciente_id, linhas, ...extra });
const html = async id => (await ok('GET', `documentos/${id}/html`)).toString('utf8').replace(/ /g, ' ');
const h4 = d => d.hash[0] + d.hash[10] + d.hash[20] + d.hash[30];
const serie = (tipo_doc, identificador, extra = {}) => ok('POST', 'fiscal/series', { tipo_doc, identificador, ambiente: 'producao', ...extra });

let pid;
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Produção, Lda', clinica_nif: '500000000', clinica_morada: 'Rua do Teste, 1', clinica_cp: '4000-001 Porto' });
  pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente de Produção', nif: '123456789', morada: 'Rua A, 2', cod_postal: '1000-001', localidade: 'Lisboa' })).id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('entrar em produção: certificado, produtor e séries com código; os documentos de preparação ficam de fora', async () => {
  const prep = await doc('FR', pid, [L(10)]);
  assert.deepEqual([prep.ambiente, prep.atcud], ['preparacao', '0']);
  assert.match(await html(prep.id), /DOCUMENTO SEM VALIDADE FISCAL/);
  await recusa(409, 'POST', 'fiscal/producao');
  await ok('PUT', 'fiscal/config', { fiscal_cert_numero: CERT, fiscal_produtor_nif: '500000000', fiscal_produtor_nome: 'Produtor de Software, Lda' });
  for (const [t, c] of Object.entries(COD)) await serie(t, ANO, { codigo_validacao: c });
  const est = await ok('POST', 'fiscal/producao');
  assert.deepEqual([est.ambiente, est.cert_numero, est.pronto], ['producao', CERT, true]);
});

test('fatura-recibo em produção: ATCUD código-seq, QR com H e R:<certificado>, rodapé "XXXX-Processado por programa certificado n.º N/AT"', async () => {
  const d = await doc('FR', pid, [L(50)]);
  assert.deepEqual([d.numero, d.atcud, d.ambiente], [`FR ${ANO}/1`, `${COD.FR}-1`, 'producao']);
  assert.equal(d.hash.length, 172);
  assert.match(d.qr, new RegExp(`^A:500000000\\*B:123456789\\*C:PT\\*D:FR\\*E:N\\*F:${hoje().replace(/-/g, '')}\\*G:FR ${ANO}/1\\*H:${COD.FR}-1\\*`));
  assert.match(d.qr, new RegExp(`\\*Q:${h4(d).replace(/[+/]/g, '\\$&')}\\*R:${CERT}$`));
  const h = await html(d.id);
  assert.ok(h.includes(`${h4(d).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}-Processado por programa certificado n.º ${CERT}/AT`), 'menção de certificação com os 4 caracteres do hash');
  assert.ok(h.includes(`ATCUD:${COD.FR}-1`), 'ATCUD impresso');
  assert.ok(!/SEM VALIDADE FISCAL|processo de certificação/i.test(h), 'sem avisos de preparação');
  // sequência e ATCUD seguem a série
  const d2 = await doc('FR', pid, [L(20)]);
  assert.deepEqual([d2.numero, d2.atcud], [`FR ${ANO}/2`, `${COD.FR}-2`]);
});

test('recibo em produção: ATCUD da série RG, sem assinatura, "Emitido por programa certificado n.º N/AT"', async () => {
  const ft = await doc('FT', pid, [L(80)]);
  assert.equal(ft.atcud, `${COD.FT}-1`);
  const rg = await ok('POST', 'recibos', { paciente_id: pid, valor: 80, documento_ids: [ft.id], metodo: 'Multibanco' });
  assert.deepEqual([rg.numero, rg.atcud, rg.hash, rg.ambiente], [`RG ${ANO}/1`, `${COD.RG}-1`, null, 'producao']);
  assert.match(rg.qr, new RegExp(`\\*H:${COD.RG}-1\\*.*\\*Q:0\\*R:${CERT}$`));
  const h = await html(rg.id);
  assert.ok(h.includes(`Emitido por programa certificado n.º ${CERT}/AT`), 'menção do recibo');
  assert.ok(!h.includes('-Processado por programa certificado'), 'o recibo não é assinado: não leva os 4 caracteres');
});

test('todos os tipos emitem em produção com o ATCUD da sua série; nenhum documento de produção fica com ATCUD "0"', async () => {
  const ft = await doc('FT', pid, [L(40)]);
  const nc = await doc('NC', pid, [L(15)], { ref_documento_id: ft.id, ref_motivo: 'desconto' });
  const nd = await doc('ND', pid, [L(5)], { ref_documento_id: ft.id });
  const fs_ = await doc('FS', pid, [L(25)]);
  const pf = await doc('PF', pid, [L(60)]);
  const o = await ok('POST', 'orcamentos', { paciente_id: pid, linhas: [L(300)] });
  const or = await ok('POST', `orcamentos/${o.id}/emitir`);
  const orDoc = await ok('GET', `documentos/${or.documento_id}`);
  for (const [d, t] of [[nc, 'NC'], [nd, 'ND'], [fs_, 'FS'], [pf, 'PF'], [orDoc, 'OR']]) {
    assert.match(d.atcud, new RegExp(`^${COD[t]}-\\d+$`), t);
    assert.match(d.qr, new RegExp(`\\*R:${CERT}$`), t);
    assert.ok((await html(d.id)).includes(`${h4(d).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}-Processado por programa certificado n.º ${CERT}/AT`), t);
  }
  assert.equal(D.get("SELECT COUNT(*) c FROM documentos WHERE ambiente='producao' AND (atcud IS NULL OR atcud='0' OR atcud NOT LIKE '%-%')").c, 0);
  assert.equal((await ok('POST', 'fiscal/verificar')).ok, true, 'cadeias de assinatura íntegras');
});

test('SAF-T em produção: SoftwareCertificateNumber = n.º do certificado, ficheiro sem prefixo PREPARACAO, só documentos de produção', async () => {
  const r = await api('GET', `saft?ano=${ANO}&mes=${hoje().slice(5, 7)}`);
  assert.equal(r.status, 200, String(r.body).slice(0, 300));
  assert.match(r.headers.get('content-disposition'), /attachment; filename="SAFT-PT_500000000_\d{4}-\d\d\.xml"/);
  const x = r.body.toString('latin1');
  assert.match(x, new RegExp(`<SoftwareCertificateNumber>${CERT}</SoftwareCertificateNumber>`));
  assert.match(x, /<ProductCompanyTaxID>500000000<\/ProductCompanyTaxID>/);
  const atcuds = [...x.matchAll(/<ATCUD>([^<]*)<\/ATCUD>/g)].map(m => m[1]);
  assert.ok(atcuds.length >= 9 && atcuds.every(a => /^[BCDFGHJKLMNPQRSTVWXYZ2-9]{8,}-\d+$/.test(a)), atcuds.join(' '));
  assert.ok(!x.includes(`FR P${ANO}/1`), 'o documento emitido em preparação não vai no SAF-T de produção');
  const v = await ok('GET', `saft/verificar?ano=${ANO}&mes=${hoje().slice(5, 7)}`);
  assert.deepEqual(v.problemas.filter(p => p.nivel === 'erro'), []);
  assert.ok(!v.problemas.some(p => /preparação/i.test(p.texto)), 'sem o aviso de preparação');
});

test('série de formação (F) em produção: exige série própria com código; documento marcado, fora do SAF-T e das contas', async () => {
  await ok('POST', 'fiscal/formacao', { ativo: true });
  try {
    const sem = await recusa(409, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(999)] });
    assert.match(sem.erro, /série ativa de formação/i);
    const s = await serie('FT', 'F' + ANO, { tipo_serie: 'F' });
    assert.match((await recusa(409, 'POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(999)] })).erro, /código de validação/i);
    await ok('PUT', `fiscal/series/${s.id}`, { codigo_validacao: 'FRMCDS23' });
    const d = await doc('FT', pid, [L(999)]);
    assert.deepEqual([d.numero, d.atcud, d.formacao, d.ambiente], [`FT F${ANO}/1`, 'FRMCDS23-1', 1, 'producao']);
    const h = await html(d.id);
    assert.ok(h.includes('Documento emitido para fins de Formação'));
    const x = (await api('GET', `saft?ano=${ANO}`)).body.toString('latin1');
    assert.ok(!x.includes(`FT F${ANO}/1`) && !x.includes('FRMCDS23'), 'a formação nunca vai no SAF-T');
    assert.ok(!(await ok('GET', `pacientes/${pid}/contacorrente`)).movimentos.some(m => m.numero === d.numero), 'nem na conta corrente');
  } finally { await ok('POST', 'fiscal/formacao', { ativo: false }); }
});

// Item "série do ano novo": a escolha é de fiscal.js (serieParaEmitir): a série ativa com o ano do documento no identificador ganha;
// sem ela, em produção continua-se na ativa mais recente (a do ano anterior), que é o que o ecrã passa a avisar a partir de 1 de dezembro.
test('série do ano novo: sem série do ano continua na do ano anterior; criada (com código), passa a ser essa a usada', async () => {
  const user = { id: 1 }, proximo = String(Number(ANO) + 1), emitirEm = data => {
    const real = Date;
    // o relógio do processo passa para a data pedida só durante a emissão (a data do documento é a do dia)
    global.Date = class extends real { constructor(...a) { super(...(a.length ? a : [`${data}T10:00:00`])); } static now() { return new real(`${data}T10:00:00`).getTime(); } };
    try { return D.get('SELECT numero, atcud, data FROM documentos WHERE id=?', FISCAL.emitir({ tipo: 'FR', paciente_id: pid, linhas: [{ descricao: 'Consulta', qtd: 1, preco: 10, iva: 0, iva_codigo: 'ISE', isencao_cod: 'M07', isencao_motivo: 'Isento artigo 9.º do CIVA', total: 10 }],
      pagamentos: [{ metodo: 'Numerário', valor: 10 }], confirmar_relogio: true }, user)); }
    finally { global.Date = real; }
  };
  const antes = emitirEm(`${proximo}-01-02`);
  assert.equal(antes.data, `${proximo}-01-02`);
  assert.match(antes.numero, new RegExp(`^FR ${ANO}/\\d+$`), 'sem série do ano novo, continua na do ano anterior');
  // série do ano novo criada mas ainda sem código: é a escolhida e a emissão pede o código (não se emite às escondidas na série antiga)
  const s = await serie('FR', proximo);
  assert.throws(() => emitirEm(`${proximo}-01-03`), e => e.status === 409 && /código de validação/.test(e.message) && e.message.includes(`FR ${proximo}`));
  await ok('PUT', `fiscal/series/${s.id}`, { codigo_validacao: 'NVBCDF23' });
  const depois = emitirEm(`${proximo}-01-03`);
  assert.deepEqual([depois.numero, depois.atcud], [`FR ${proximo}/1`, 'NVBCDF23-1']);
  // os outros tipos, sem série do ano novo, continuam na deste ano
  assert.match((await doc('FT', pid, [L(12)], { confirmar_relogio: true })).numero, new RegExp(`^FT ${ANO}/\\d+$`));
});

test('sem caminho de volta: o ambiente não regressa à preparação, o certificado não volta a 0 e não se criam séries de preparação', async () => {
  assert.match((await recusa(409, 'POST', 'fiscal/producao')).erro, /já está em produção/);
  assert.equal((await ok('PUT', 'fiscal/config', { fiscal_ambiente: 'preparacao' })).fiscal_ambiente, 'producao');
  await recusa(400, 'PUT', 'config', { fiscal_ambiente: 'preparacao' });
  await recusa(400, 'PUT', 'fiscal/config', { fiscal_cert_numero: 0 });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'FT', identificador: 'P' + ANO + 'X', ambiente: 'preparacao' });
  await recusa(400, 'POST', 'fiscal/series', { tipo_doc: 'FT', identificador: 'T' + ANO, ambiente: 'producao', codigo_validacao: 'AABCDFGH23' }); // código de teste da AT
  assert.equal((await ok('GET', 'fiscal/estado')).ambiente, 'producao');
  assert.equal((await ok('GET', 'fiscal/series')).filter(s => s.ambiente === 'preparacao' && s.estado === 'A').length, 0);
  assert.equal((await ok('GET', 'lookups')).config.fiscal_ambiente, 'producao');
});
