'use strict';
// Impressão dos documentos (docs/spec-faturacao-certificada.md §5): HTML feito no servidor a partir do que está gravado.
// Superfície HTTP (GET documentos/:id/html, orcamentos/:id/html, POST documentos/:id/email) numa base temporária + paginação pura.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-imp-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
{ // um documento emitido pela versão anterior: fica como legado
  const velha = new DatabaseSync(path.join(dir, 'clinica.db'));
  velha.exec(`CREATE TABLE documentos (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, numero TEXT, paciente_id INTEGER, entidade_id INTEGER, medico_id INTEGER,
      data TEXT, total_base REAL DEFAULT 0, total_iva REAL DEFAULT 0, total REAL DEFAULT 0, estado TEXT DEFAULT 'emitido', ref_documento_id INTEGER, notas TEXT,
      user_id INTEGER, criado_em TEXT DEFAULT (datetime('now','localtime')));
    INSERT INTO documentos (tipo, numero, data, total_base, total) VALUES ('FR', 'FR 2025/7', '2025-03-01', 40, 40);`);
  velha.close();
}
const { server } = require('../server');
const D = require('../db');
const COM = require('../comunicacao');
const IMP = require('../impressao');

let base, cookie = '';
async function api(metodo, url, corpo, ck = cookie) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body, tipo: r.headers.get('content-type') };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const html = async (id, q = '', ck) => (await ok('GET', `documentos/${id}/html${q}`, null, ck)).replace(/\u00a0/g, ' '); // os valores levam espaço não separável antes do €
const entrar = async (login, password) => (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) })).headers.get('set-cookie').split(';')[0];
const L = (preco, extra = {}) => ({ descricao: 'Consulta de medicina dentária', preco, iva: 0, ...extra });
const doc = (tipo, paciente_id, linhas, extra = {}) => ok('POST', 'documentos', { tipo, paciente_id, linhas, ...extra });
const ANO = String(new Date().getFullYear());
const dataPt = iso => iso.split('-').reverse().join('/');
const ATCUD_QR = /<div class="mono">ATCUD:[^<]+<\/div><svg /; // o ATCUD imediatamente acima do código QR
const PREP = 'Documento sem validade fiscal — programa em processo de certificação pela AT';
const NAO_FATURA = 'Este documento não serve de fatura';
const CAIXA_PREP = '<div class="aviso forte">DOCUMENTO SEM VALIDADE FISCAL — programa em processo de certificação pela AT</div>';
const paginas = h => h.split('<section class="pg">').slice(1);
// mexer num documento emitido só é possível sem os triggers fiscais (os testes simulam dados gravados; a aplicação nunca o faz)
function semTriggers(fn) {
  D.db.exec('DROP TRIGGER fiscal_doc_upd; DROP TRIGGER fiscal_lin_upd; DROP TRIGGER IF EXISTS fiscal_pag_upd');
  try { fn(); } finally { D.triggersFiscais(); }
}
const colEmitente = () => { if (!D.all('PRAGMA table_info(documentos)').some(c => c.name === 'emitente')) D.db.exec('ALTER TABLE documentos ADD COLUMN emitente TEXT'); };

let semNif, comNif, medico, ckMed, nor;
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  semNif = (await ok('POST', 't/pacientes', { nome: 'Rui <b>Sem</b> Nif', email: 'rui@exemplo.pt' })).id;
  comNif = (await ok('POST', 't/pacientes', { nome: 'Marta Contribuinte', nif: '123456789', morada: 'Rua das Flores, 7', cod_postal: '4000-123', localidade: 'Porto' })).id;
  medico = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', ativo: 1 })).id;
  await ok('POST', 'users', { nome: 'Alfa', login: 'alfa', password: 'provisoria1', perfil: 'medico', medico_id: medico });
  D.run("UPDATE users SET trocar_pw=0 WHERE login='alfa'");
  ckMed = await entrar('alfa', 'provisoria1');
  nor = (await ok('GET', 't/ivas')).find(i => i.codigo === 'NOR' && i.regiao === 'PT');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('paginação: linhas por página, "a transportar" e fecho que não cabe vai para outra página', () => {
  const um = IMP.paginar(Array(5).fill(IMP.MM.linha), 60);
  assert.deepEqual(um, [[0, 1, 2, 3, 4]]);
  const dois = IMP.paginar(Array(30).fill(IMP.MM.linha), 60);
  assert.equal(dois.length, 2);
  assert.deepEqual(dois.flat(), [...Array(30).keys()], 'todas as linhas, pela ordem, uma só vez');
  assert.ok(dois[0].length > dois[1].length && dois[1].length > 0);
  const soFecho = IMP.paginar(Array(dois[0].length).fill(IMP.MM.linha), 120);
  assert.deepEqual(soFecho.map(p => p.length), [dois[0].length, 0], 'a última página só leva os totais');
  const altas = IMP.paginar(Array(10).fill(60), 60);
  assert.ok(altas.every(p => p.length <= 3) && altas.flat().length === 10, 'linhas altas (descrições longas) ocupam mais');
  assert.deepEqual(IMP.paginar([400], 60).map(p => p.length), [1, 0], 'uma linha maior do que a página não fica em ciclo');
  assert.equal(IMP.intervalos([1, 2, 3, 5]), '1 a 3 e 5');
  assert.equal(IMP.intervalos([1, 2, 4, 6, 7, 8]), '1, 2, 4 e 6 a 8');
  assert.equal(IMP.intervalos([4]), '4');
});

let fr;
test('fatura-recibo isenta sem NIF: consumidor final, ATCUD acima do QR, isenção por extenso, pagamento, menção de preparação', async () => {
  fr = await doc('FR', semNif, [L(50, { dente: '16' }), L(25, { descricao: 'Destartarização' })], { metodo: 'Multibanco' });
  const r = await api('GET', `documentos/${fr.id}/html`);
  assert.equal(r.status, 200); assert.match(r.tipo, /^text\/html; charset=utf-8/);
  const h = r.body;
  assert.match(h, /^<!doctype html>/); assert.doesNotMatch(h, /<script|<link|<img(?! class="logo" src="data:image\/png;base64,)|https?:\/\/(?!www\.w3\.org)/, 'autónomo: sem scripts nem recursos de fora (o logótipo vai embutido)');
  assert.equal(h.split('<img class="logo"').length - 1, 1, 'logótipo da clínica no cabeçalho da 1.ª página');
  assert.ok(h.includes('Fatura-recibo') && h.includes(fr.numero) && h.includes(dataPt(fr.data)));
  assert.ok(h.includes('NIF: Consumidor final'), 'sem NIF');
  assert.ok(h.includes('Rui &lt;b&gt;Sem&lt;/b&gt; Nif') && !h.includes('<b>Sem</b>'), 'campos escapados');
  assert.match(h, ATCUD_QR);
  assert.equal(h.split('ATCUD:0').length - 1, 2, 'no rodapé da página e acima do QR');
  assert.match(h, /<svg [^>]*width="3[0-9.]+mm" height="3[0-9.]+mm"/, 'QR com pelo menos 30 × 30 mm');
  const q = fr.hash[0] + fr.hash[10] + fr.hash[20] + fr.hash[30];
  assert.ok(h.includes(`${q.replace(/&/g, '&amp;')}-${PREP}`), 'os 4 caracteres do hash e a menção de preparação');
  assert.doesNotMatch(h, /programa certificado n\.º/, 'em preparação não se diz certificado');
  assert.ok(h.includes('<b>Motivo de isenção de IVA:</b>') && /\(M\d\d\) — todas as linhas/.test(h), 'motivo de isenção com referência às linhas');
  assert.ok(h.includes('Multibanco 75,00'), 'meio de pagamento');
  assert.ok(h.includes('· dente 16') && h.includes('50,00') && h.includes('Página 1 de 1'));
  assert.ok(!h.includes(NAO_FATURA) && !h.includes('ANULADO') && !h.includes('Formação'));
  assert.ok(paginas(h)[0].split('</header>')[0].includes(CAIXA_PREP), 'S5: caixa de aviso de preparação no cabeçalho');
});

test('cliente com NIF: sai o que ficou gravado na emissão, mesmo que a ficha mude depois', async () => {
  const ft = await doc('FT', comNif, [L(30)]);
  await ok('PUT', `t/pacientes/${comNif}`, { nome: 'Marta Mudou', morada: 'Outra rua', nif: '123456789' });
  const h = await html(ft.id);
  assert.ok(h.includes('Marta Contribuinte') && h.includes('Rua das Flores, 7') && h.includes('4000-123 Porto') && h.includes('NIF: 123456789'));
  assert.ok(!h.includes('Marta Mudou') && !h.includes('Consumidor final'));
});

test('Original na 1.ª impressão e 2.ª via nas seguintes; ver no ecrã não conta', async () => {
  for (let i = 0; i < 2; i++) assert.ok((await html(fr.id)).includes('<div class="via">Original</div>'), 'pré-visualização');
  assert.equal(D.get('SELECT impressoes FROM documentos WHERE id=?', fr.id).impressoes, 0);
  assert.ok((await html(fr.id, '?via=2')).includes('<div class="via">2.ª via</div>'), 'via pedida');
  // um GET nunca conta, nem com o antigo ?imprimir=1: imprimir é POST …/impressao
  assert.ok((await html(fr.id, '?imprimir=1')).includes('<div class="via">Original</div>'));
  assert.equal(D.get('SELECT impressoes FROM documentos WHERE id=?', fr.id).impressoes, 0);
  const imprimir = async () => { const r = await api('POST', `documentos/${fr.id}/impressao`, {}); assert.equal(r.status, 200); assert.match(r.tipo, /text\/html/); return r.body.replace(/\u00a0/g, ' '); };
  assert.ok((await imprimir()).includes('<div class="via">Original</div>'));
  const segunda = await imprimir();
  assert.ok(segunda.includes('Rui &lt;b&gt;Sem&lt;/b&gt; Nif') && segunda.includes('Multibanco 75,00'), 'a 2.ª via tem o conteúdo do original');
  assert.equal(D.get('SELECT impressoes FROM documentos WHERE id=?', fr.id).impressoes, 2);
  assert.equal((await ok('GET', `documentos/${fr.id}`)).hash, fr.hash, 'imprimir não mexe no documento');
  // S6: depois de impresso, pedir via=1 já não devolve um "Original"
  for (const q of ['?via=1']) { const h = await html(fr.id, q); assert.ok(h.includes('<div class="via">2.ª via</div>') && !h.includes('Original'), q); }
});

test('nota de crédito: documento de origem e motivo', async () => {
  const nc = await doc('NC', semNif, [L(25, { descricao: 'Destartarização' })], { ref_documento_id: fr.id, ref_motivo: 'devolucao' });
  const h = await html(nc.id);
  assert.ok(h.includes('Nota de crédito') && h.includes('Documento de origem') && h.includes(`${fr.numero} de ${dataPt(fr.data)}`) && h.includes('Motivo: Devolução'));
  assert.match(h, ATCUD_QR); assert.ok(!h.includes(NAO_FATURA));
});

test('recibo: faturas liquidadas, meio de pagamento, não serve de fatura', async () => {
  const ft = await doc('FT', comNif, [L(80)]);
  const rg = await ok('POST', 'recibos', { paciente_id: comNif, valor: 80, documento_ids: [ft.id], metodo: 'Numerário' });
  const h = await html(rg.id);
  assert.ok(h.includes('<h1>Recibo</h1>') && h.includes(`Liquidação ${ft.numero}`) && h.includes('Numerário 80,00') && h.includes('Total recebido'));
  assert.ok(h.includes(NAO_FATURA)); assert.match(h, ATCUD_QR);
  assert.ok(h.includes(`>${PREP}`), 'recibo: sem caracteres do hash');
});

test('orçamento: o rascunho não tem HTML; emitido leva a hora, a validade e a menção de que não é fatura', async () => {
  const o = await ok('POST', 'orcamentos', { paciente_id: comNif, linhas: [L(120, { descricao: 'Coroa cerâmica' })] });
  const r = await api('GET', `orcamentos/${o.id}/html`);
  assert.equal(r.status, 409); assert.match(r.body.erro, /rascunho/);
  const e = await ok('POST', `orcamentos/${o.id}/emitir`, {});
  const d = await ok('GET', `documentos/${e.documento_id}`);
  const h = await ok('GET', `orcamentos/${o.id}/html`);
  assert.ok(h.includes('<h1>Orçamento</h1>') && h.includes(e.numero) && h.includes(NAO_FATURA) && h.includes(`Válido até ${dataPt(e.validade)}`));
  assert.ok(h.includes(`Data: ${dataPt(d.data)} ${d.system_entry_date.slice(11, 16)}`), 'data e hora');
  assert.match(h, ATCUD_QR);
  const pf = await doc('PF', comNif, [L(120)]);
  assert.ok((await html(pf.id)).includes(NAO_FATURA));
  // documento a meio da emissão (nunca visível, mas a impressão não o aceita) e documento inexistente
  const meio = D.run("INSERT INTO documentos (tipo, numero, data, total, estado, legado) VALUES ('FT', 'FT X/1', '2026-01-01', 1, 'emissao', 0)").lastInsertRowid;
  assert.equal((await api('GET', `documentos/${meio}/html`)).status, 409);
  assert.equal((await api('GET', 'documentos/99999/html')).status, 404);
  assert.equal((await api('GET', 'orcamentos/99999/html')).status, 404);
});

test('anulado: marca ANULADO e motivo', async () => {
  const d = await doc('FT', comNif, [L(15)]);
  await ok('POST', `documentos/${d.id}/anular`, { motivo: 'NIF errado <x>' });
  const h = await html(d.id);
  assert.ok(h.includes('<div class="marca" aria-hidden="true">ANULADO</div>') && /class="anul">ANULADO em \d\d\/\d\d\/\d{4} — Motivo: NIF errado &lt;x&gt;/.test(h));
  assert.match(h, ATCUD_QR);
});

test('fatura mista de 30 linhas: 2 páginas, ATCUD e cabeçalho da tabela em ambas, transporte, totais por taxa só no fim', async () => {
  const linhas = [...Array(29).keys()].map(i => L(10, { descricao: `Tratamento ${i + 1}` }));
  linhas.push({ descricao: 'Escova elétrica', preco: 100, iva_id: nor.id, desconto_pct: 10 });
  const d = await doc('FT', comNif, linhas);
  const h = await html(d.id);
  const pags = h.split('<section class="pg">').slice(1);
  assert.equal(pags.length, 2);
  pags.forEach((p, i) => {
    assert.ok(p.includes(`Página ${i + 1} de 2`) && p.includes('ATCUD:0') && p.includes('<thead>') && p.includes(d.numero) && p.includes('Fatura'), `página ${i + 1}`);
  });
  assert.ok(pags[0].includes('A transportar') && !pags[0].includes('Transportado') && !pags[0].includes('<svg'));
  assert.ok(pags[1].includes('Transportado') && !pags[1].includes('A transportar') && ATCUD_QR.test(pags[1]));
  assert.equal(h.split('class="tot"').length - 1, 1, 'totais só na última página');
  assert.ok(pags[1].includes('linhas 1 a 29') && pags[1].includes('<td>23 %</td><td class="r nw">90,00') && pags[1].includes('20,70') && pags[1].includes('400,70'), 'totais por taxa');
  assert.ok(h.includes('10 %') && h.includes('Total c/ IVA'));
  pags.forEach((p, i) => assert.ok(p.split('</header>')[0].includes(CAIXA_PREP), `S5: caixa de aviso no cabeçalho da página ${i + 1}`));
  assert.equal(h.split(CAIXA_PREP).length - 1, 2);
});

test('e-mail: leva em anexo o HTML do servidor (o mesmo da impressão) e conta como via entregue', async () => {
  const d = await doc('FR', semNif, [L(30)]);
  const original = await html(d.id);
  const enviados = []; const orig = COM.enviarEmail; COM.enviarEmail = async (cfg, m) => { enviados.push(m); };
  try {
    await ok('POST', `documentos/${d.id}/email`, { html: '<a href="http://phish">clique</a>', mensagem: 'Olá <script>\nsegue o documento' });
  } finally { COM.enviarEmail = orig; }
  const m = enviados[0];
  assert.equal(m.para, 'rui@exemplo.pt');
  assert.ok(!m.html.includes('phish') && !m.html.includes('<script>'), 'HTML do cliente ignorado, mensagem escapada');
  assert.ok(m.html.includes('Olá &lt;script&gt;<br>segue o documento'));
  const anexo = String(m.anexos[0].conteudo); // o documento vai em anexo .html; o corpo leva só a mensagem
  assert.match(m.anexos[0].nome, /\.html$/);
  assert.match(anexo, ATCUD_QR);
  assert.ok(anexo.includes(d.numero) && anexo.includes('30,00') && anexo.includes(PREP) && anexo.includes('<div class="via">Original</div>'));
  assert.equal(anexo.replace(/\u00a0/g, ' '), original.replace(/\u00a0/g, ' '), 'igual à impressão');
  assert.ok((await html(d.id)).includes('2.ª via') && (await html(d.id, '?via=1')).includes('2.ª via'), 'depois do envio, a impressão já é 2.ª via, mesmo pedindo via=1');
});

test('médico: só imprime documentos de pacientes que lhe estão atribuídos', async () => {
  const r = await api('GET', `documentos/${fr.id}/html`, null, ckMed);
  assert.equal(r.status, 403); assert.equal(r.body.codigo, 'nao_atribuido');
  await ok('POST', `pacientes/${semNif}/medicos`, { medico_id: medico });
  assert.ok((await html(fr.id, '', ckMed)).includes(fr.numero));
  assert.equal((await api('GET', `documentos/${fr.id}/html`, null, '')).status, 401);
});

test('legado: imprime marcado como anterior à faturação certificada, sem ATCUD nem QR', async () => {
  const antigo = D.get("SELECT id FROM documentos WHERE numero='FR 2025/7'");
  const h = await html(antigo.id);
  assert.ok(h.includes('Documento anterior à faturação certificada — sem validade fiscal') && h.includes('FR 2025/7') && h.includes('40,00'));
  assert.ok(!h.includes('ATCUD') && !h.includes('<svg') && !h.includes('certificação pela AT'));
});

test('formação: menção própria e cabeçalho com os dados do produtor', async () => {
  await ok('PUT', 'fiscal/config', { fiscal_produtor_nif: '123456789', fiscal_produtor_nome: 'Produtor, Lda' });
  await ok('POST', 'fiscal/formacao', { ativo: true });
  const f = await doc('FR', semNif, [L(10)]);
  await ok('POST', 'fiscal/formacao', { ativo: false });
  const h = await html(f.id);
  assert.ok(h.includes('<div class="aviso forte">Documento emitido para fins de Formação</div>') && h.includes('<b>Produtor, Lda</b>NIF 123456789'));
  assert.ok(h.split('</header>')[0].includes(CAIXA_PREP), 'formação em preparação: as duas caixas no cabeçalho');
});

test('L9: a base e o IVA por taxa batem ao cêntimo com os totais gravados (8,50 −5 %; 5,30 −5 %; 6,30 −25 %; 9,10 −25 %)', async () => {
  const casos = [[8.5, 5], [5.3, 5], [6.3, 25], [9.1, 25]];
  const eur = v => v.toFixed(2).replace('.', ',') + ' €';
  for (const [preco, desconto_pct] of casos) { // cada linha sozinha: a base impressa é a do documento
    const d = await doc('FT', comNif, [{ descricao: 'Escova', preco, desconto_pct, iva_id: nor.id }]);
    assert.ok((await html(d.id)).includes(`<td>23 %</td><td class="r nw">${eur(d.total_base)}</td><td class="r nw">${eur(d.total_iva)}</td>`), `${preco} −${desconto_pct} %: base ${d.total_base}`);
  }
  const d = await doc('FT', comNif, [...casos.map(([preco, desconto_pct]) => ({ descricao: 'Escova', preco, desconto_pct, iva_id: nor.id })), L(7.77, { desconto_pct: 5 })]);
  const h = await html(d.id);
  assert.equal(d.total_base, 32.06); // 8,08 + 5,04 + 4,73 + 6,83 a 23 % e 7,38 isenta
  assert.ok(h.includes(`<td>23 %</td><td class="r nw">${eur(24.68)}</td><td class="r nw">${eur(d.total_iva)}</td>`) && h.includes(`<td>Isento</td><td class="r nw">${eur(7.38)}</td>`), 'quadro de taxas');
  assert.ok(h.includes(`Total sem IVA</td><td class="r nw">${eur(d.total_base)}`));
});

test('S4: desconto impresso com 2 casas no máximo; um abate que não é percentagem redonda sai em €; a oferta sai por extenso', async () => {
  const d = await doc('FT', comNif, [L(85, { desconto_pct: (1 - 35 / 85) * 100 }), L(100, { desconto_pct: 33.33 }), L(10, { desconto_pct: 12.5 }), L(20, { desconto_pct: 12.345 })]);
  semTriggers(() => D.run("UPDATE documento_linhas SET oferta_motivo='outro: amigo <da> casa' WHERE documento_id=? AND preco=20", d.id)); // as ofertas vêm da cobrança da consulta
  const h = await html(d.id);
  assert.doesNotMatch(h, /\d,\d{3,} %/, 'nenhuma percentagem com mais de 2 casas');
  assert.ok(h.includes('<td class="r nw">50,00 €</td>') && h.includes('<td class="r nw">33,33 %</td>') && h.includes('<td class="r nw">12,5 %</td>') && h.includes('<td class="r nw">2,47 €</td>'));
  assert.ok(h.includes('<div class="sub">Oferta: Outro — amigo &lt;da&gt; casa</div>'));
});

test('L8: emitente e médico saem como ficaram gravados na emissão (documentos.emitente), não como estão hoje', async () => {
  await ok('PUT', 'config', { clinica_nome: 'Clínica Antiga', clinica_morada: 'Rua Velha, 1', clinica_ers: 'E1' });
  const d = await doc('FT', comNif, [L(20)], { medico_id: medico });
  // a emissão grava o emitente
  assert.ok((await html(d.id)).includes('<b>Clínica Antiga</b>Rua Velha, 1') && (await html(d.id)).includes('Médico: Dra. Alfa'));
  colEmitente(); // noutro ramo a emissão já a preenche; aqui grava-se à mão o que a emissão gravaria
  const e = await doc('FT', comNif, [...Array(30).keys()].map(i => L(10, { descricao: `Tratamento ${i + 1}` })), { medico_id: medico });
  if (!D.get('SELECT emitente FROM documentos WHERE id=?', e.id).emitente) {
    semTriggers(() => D.run('UPDATE documentos SET emitente=? WHERE id=?', JSON.stringify({ clinica_nome: 'Clínica Antiga', clinica_morada: 'Rua Velha, 1', clinica_ers: 'E1', medico_nome: 'Dra. Alfa' }), e.id));
  }
  await ok('PUT', 'config', { clinica_nome: 'Clínica Nova', clinica_morada: 'Avenida Nova, 2', clinica_ers: '' });
  await ok('PUT', 't/medicos/' + medico, { nome: 'Dra. Alfa Casada', ativo: 1 });
  try {
    const h = await html(e.id), pags = paginas(h);
    assert.ok(h.includes('<b>Clínica Antiga</b>Rua Velha, 1<br>') && h.includes('ERS n.º E1') && h.includes('Médico: Dra. Alfa<br>'), 'cabeçalho da emissão');
    assert.ok(pags[1].includes('<span>Clínica Antiga</span>'), 'cabeçalho das páginas seguintes');
    assert.ok(!h.includes('Clínica Nova') && !h.includes('Avenida Nova') && !h.includes('Casada'));
    assert.ok((await html(d.id)).includes('Clínica Nova') || !!D.get('SELECT emitente FROM documentos WHERE id=?', d.id).emitente, 'sem snapshot cai para os dados atuais');
    semTriggers(() => D.run("UPDATE documentos SET emitente='{isto não é JSON' WHERE id=?", e.id));
    assert.ok((await html(e.id)).includes('Clínica Nova'), 'snapshot ilegível: dados atuais, sem erro');
  } finally { await ok('PUT', 't/medicos/' + medico, { nome: 'Dra. Alfa', ativo: 1 }); }
});

test('M1: documento de 200 linhas gera-se em menos de 300 ms', async () => {
  const d = await doc('FT', comNif, [...Array(200).keys()].map(i => L(10, { descricao: `Tratamento ${i + 1}` })));
  IMP.documentoHtml(d.id); // aquece (tipos de letra do QR, etc. não contam)
  const t0 = performance.now(); const h = IMP.documentoHtml(d.id); const ms = performance.now() - t0;
  assert.ok(h.includes('todas as linhas') && paginas(h).length >= 6);
  assert.ok(ms < 300, `${ms.toFixed(0)} ms`);
});

test('produção: "XXXX-Processado por programa certificado n.º N/AT"; recibos "Emitido por programa certificado n.º N/AT"', async () => {
  const COD = { FT: 'CDF7T5HD', FR: 'JFX7K2MN', NC: 'GTVX4Y8B', RG: 'RGX7K2MN', OR: 'BCDFGHJK' };
  await ok('PUT', 'fiscal/config', { fiscal_cert_numero: 9999 });
  for (const t of Object.keys(COD)) await ok('POST', 'fiscal/series', { tipo_doc: t, identificador: ANO, ambiente: 'producao', codigo_validacao: COD[t] });
  await ok('POST', 'fiscal/producao');
  const ft = await doc('FT', comNif, [L(60)]);
  const h = await html(ft.id);
  const q = (ft.hash[0] + ft.hash[10] + ft.hash[20] + ft.hash[30]).replace(/&/g, '&amp;');
  assert.ok(h.includes(`>${q}-Processado por programa certificado n.º 9999/AT<`), 'menção dos documentos assinados');
  assert.ok(h.includes(`<div class="mono">ATCUD:${COD.FT}-1</div><svg `) && h.split(`ATCUD:${COD.FT}-1`).length - 1 === 2);
  assert.ok(!h.includes('sem validade fiscal'));
  const rg = await ok('POST', 'recibos', { paciente_id: comNif, valor: 60, documento_ids: [ft.id] });
  const hr = await html(rg.id);
  assert.ok(hr.includes('>Emitido por programa certificado n.º 9999/AT<') && !hr.includes('Processado por') && hr.includes(`ATCUD:${COD.RG}-1`));
  // em preparação, o que já estava emitido continua a sair como estava
  assert.ok((await html(fr.id)).includes(PREP));
});

// ÚLTIMO teste: estraga os dados todos de propósito
test('M4: nenhum campo vindo da BD sai sem escape — <style>/<script> em todos os campos de texto, datas incluídas', async () => {
  const X = '"><script>alert(1)</script><style>*{display:none}</style>';
  const or = await ok('POST', 'orcamentos', { paciente_id: comNif, medico_id: medico, linhas: [L(120, { descricao: 'Coroa', dente: '11' })] });
  const orDoc = (await ok('POST', `orcamentos/${or.id}/emitir`, {})).documento_id;
  const ft = await doc('FR', comNif, [L(50, { dente: '16' }), L(20, { desconto_pct: 10 })], { medico_id: medico, metodo: 'Multibanco', data_prestacao: fr.data });
  const nc = await doc('NC', comNif, [L(10)], { ref_documento_id: ft.id, ref_motivo: 'outro' });
  const an = await doc('FT', comNif, [L(15)]); await ok('POST', `documentos/${an.id}/anular`, { motivo: 'x' });
  const ids = [orDoc, ft.id, nc.id, an.id, fr.id, D.get("SELECT id FROM documentos WHERE numero='FR 2025/7'").id, D.get('SELECT id FROM documentos WHERE formacao=1').id];
  colEmitente();
  const cols = (t, fora) => D.all(`PRAGMA table_info(${t})`).filter(c => !c.pk && !/_id$|^id$/.test(c.name) && !fora.includes(c.name)).map(c => c.name);
  semTriggers(() => {
    D.db.exec('DROP TRIGGER IF EXISTS fiscal_lin_ins; DROP TRIGGER IF EXISTS fiscal_lin_del');
    const set = (t, fora, onde = '') => D.run(`UPDATE ${t} SET ${cols(t, fora).map(c => `${c}=?`).join(', ')} ${onde}`, ...cols(t, fora).map(() => X));
    set('documentos', ['estado', 'legado', 'formacao', 'tipo', 'impressoes', 'emitente', 'seq']); // estado e tipo escolhem o ramo; o resto é texto que se imprime
    set('documento_linhas', []); set('pacientes', ['ativo']); set('medicos', ['ativo']); set('orcamentos', ['estado']);
    D.run('UPDATE pagamentos SET metodo=?', X);
    D.run('UPDATE config SET valor=? WHERE chave LIKE ? OR chave LIKE ?', X, 'clinica_%', 'fiscal_produtor_%');
  });
  const ver = (h, nome) => {
    assert.ok(!/<script/i.test(h), nome + ': <script>');
    assert.equal(h.split(/<style/i).length - 1, 1, nome + ': só a folha de estilos do documento');
    assert.ok(h.includes('&lt;script&gt;'), nome + ': o texto injetado aparece, escapado');
  };
  for (const id of ids) ver(IMP.documentoHtml(id), 'documento ' + id);
  // o mesmo com o emitente gravado na emissão, e com o tipo de documento estragado
  semTriggers(() => {
    D.run('UPDATE documentos SET emitente=?', JSON.stringify(Object.fromEntries(['clinica_nome', 'clinica_nif', 'clinica_morada', 'clinica_cp', 'clinica_telefone', 'clinica_email', 'clinica_ers', 'clinica_capital', 'clinica_crc', 'medico_nome'].map(k => [k, X]))));
    D.run('UPDATE documentos SET tipo=? WHERE id=?', X, an.id);
  });
  for (const id of ids) ver(IMP.documentoHtml(id), 'com emitente gravado, documento ' + id);
});

// ---------- logótipo configurável (Configuração › Empresa / clínica) ----------
// PNG mínimo válido: assinatura + IHDR + IDAT + IEND (cor: um píxel, para os dois logótipos de teste serem diferentes)
function png(cor = 0) {
  const zlib = require('node:zlib');
  const bloco = (tipo, dados) => { const b = Buffer.concat([Buffer.from(tipo, 'latin1'), dados]), c = Buffer.alloc(4), t = Buffer.alloc(4); t.writeUInt32BE(dados.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([t, b, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(Buffer.from([0, cor]))), bloco('IEND', Buffer.alloc(0))]);
}
const logoReq = (metodo, corpo, ck = cookie) => fetch(base + '/api/config/logo', { method: metodo, headers: { Cookie: ck, ...(corpo ? { 'Content-Type': 'image/png' } : {}) }, body: corpo });

test('logótipo: carrega-se um PNG (admin), os documentos passam a sair com ele sem reiniciar, e remove-se', async () => {
  const fabrica = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'logo.png'));
  const g0 = await logoReq('GET');
  assert.deepEqual([g0.status, g0.headers.get('content-type'), g0.headers.get('x-logotipo'), g0.headers.get('x-content-type-options')], [200, 'image/png', 'fabrica', 'nosniff']);
  assert.deepEqual(Buffer.from(await g0.arrayBuffer()), fabrica);
  assert.ok((await html(fr.id)).includes(fabrica.toString('base64')), 'sem logótipo próprio sai o de fábrica');

  const meu = png(7);
  const r = await logoReq('PUT', meu); assert.equal(r.status, 200, await r.clone().text()); assert.deepEqual(await r.json(), { ok: true, proprio: true });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'logo.png')), meu);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'logo.png')).mode & 0o777, 0o600);
  const g1 = await logoReq('GET'); assert.equal(g1.headers.get('x-logotipo'), 'proprio'); assert.deepEqual(Buffer.from(await g1.arrayBuffer()), meu);
  let h = await html(fr.id);
  assert.ok(h.includes(`src="data:image/png;base64,${meu.toString('base64')}"`) && !h.includes(fabrica.toString('base64')), 'o documento relê o logótipo quando muda');
  // trocar por outro do mesmo tamanho também se nota (a cache não fica presa ao primeiro)
  const outro = png(9); assert.equal(outro.length, meu.length);
  await new Promise(r_ => setTimeout(r_, 20));
  assert.equal((await logoReq('PUT', outro)).status, 200);
  h = await html(fr.id); assert.ok(h.includes(outro.toString('base64')) && !h.includes(meu.toString('base64')));
  assert.ok(D.get("SELECT 1 x FROM logs WHERE acao='logótipo dos documentos' AND detalhe LIKE 'carregado%'"), 'fica no registo');

  const d = await logoReq('DELETE'); assert.deepEqual([d.status, await d.json()], [200, { ok: true, proprio: false }]);
  assert.ok(!fs.existsSync(path.join(dir, 'logo.png')));
  assert.ok((await html(fr.id)).includes(fabrica.toString('base64')), 'removido: volta o de fábrica');
  assert.equal((await logoReq('DELETE')).status, 200, 'remover outra vez não dá erro');
});

test('logótipo: só PNG a sério até 300 KB, só o administrador; nada do que é recusado fica no disco', async () => {
  const bom = png(1);
  const maus = { 'texto': Buffer.from('<script>alert(1)</script>'), 'JPEG': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]), 'vazio': Buffer.alloc(0),
    'SVG': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'só a assinatura PNG': bom.subarray(0, 8),
    'assinatura PNG + HTML': Buffer.concat([bom.subarray(0, 8), Buffer.from('<html><script>alert(1)</script></html>'.padEnd(80))]), 'PNG truncado': bom.subarray(0, bom.length - 5),
    'PNG com lixo no fim': Buffer.concat([bom, Buffer.from('<script>')]), 'dimensões absurdas': (() => { const b = Buffer.from(bom); b.writeUInt32BE(50000, 16); return b; })() };
  for (const [nome, corpo] of Object.entries(maus)) {
    const r = await logoReq('PUT', corpo.length ? corpo : undefined);
    assert.equal(r.status, 400, nome); assert.match((await r.json()).erro, /PNG|dimensões/, nome);
  }
  const grande = Buffer.concat([bom.subarray(0, bom.length - 12), Buffer.alloc(300e3), bom.subarray(bom.length - 12)]);
  const g = await logoReq('PUT', grande); assert.equal(g.status, 413); assert.match((await g.json()).erro, /300 KB/);
  assert.ok(!fs.existsSync(path.join(dir, 'logo.png')) && !fs.existsSync(path.join(dir, 'logo.png.tmp')), 'nada recusado fica gravado');
  // receção: vê o logótipo (sai nos documentos que imprime) mas não o altera
  await ok('POST', 'users', { nome: 'Receção do logótipo', login: 'rec_logo', password: 'provisoria1', perfil: 'rececao' });
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'rec_logo', password: 'provisoria1' }) });
  const ckRec = lr.headers.get('set-cookie').split(';')[0];
  assert.equal((await api('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ckRec)).status, 200);
  assert.equal((await logoReq('GET', undefined, ckRec)).status, 200);
  assert.equal((await logoReq('PUT', bom, ckRec)).status, 403);
  assert.equal((await logoReq('DELETE', undefined, ckRec)).status, 403);
  assert.equal((await fetch(base + '/api/config/logo')).status, 401);
  // pedido de outra origem (CSRF): recusado antes de ler o corpo
  const x = await fetch(base + '/api/config/logo', { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/png', Origin: 'http://sitio-malicioso.example' }, body: bom });
  assert.equal(x.status, 403);
  assert.ok(!fs.existsSync(path.join(dir, 'logo.png')));
});
