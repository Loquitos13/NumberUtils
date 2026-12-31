'use strict';
// Cobrança da consulta (spec §7): cada consulta termina com pagamento, oferta ou "sem cobrança" com motivo.
// Testes na superfície HTTP, em base temporária; os dias úteis são uma função pura.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-cobranca-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');
const { diasUteis, ofertaCompor, ofertaDecompor } = require('../cobranca');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin') {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck[quem] || '' }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck[quem] = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const HOJE = iso(new Date());

let MED, MED2, MEDC, SV, SV23, CONCL, EMCONS, hora = 0;
// linhas da listagem de comissões de um paciente: [descrição, valor do ato, comissão]
const comissoes = async pid => { const nome = (await ok('GET', `t/pacientes/${pid}`)).nome; return (await ok('GET', `listagens/comissoes?de=${HOJE}&ate=${HOJE}`)).rows.filter(x => x.paciente_nome === nome).map(x => [x.descricao, x.valor, x.comissao]); };
// consulta de hoje para um paciente novo, com os atos feitos indicados (preços)
async function consulta({ precos = [], entidade_id, nif, servico_id = null, nome = 'Paciente', medico_id = MED } = {}) {
  const pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: `${nome} ${hora}`, entidade_id, nif })).id;
  const h = String(hora % 24).padStart(2, '0'), min = String(Math.floor(hora / 24) * 5).padStart(2, '0'); hora++;
  const mid = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id, servico_id, inicio: `${HOJE}T${h}:${min}`, fim: `${HOJE}T${h}:${min}`.replace(/:(\d\d)$/, (_, x) => ':' + String(Number(x) + 4).padStart(2, '0')), forcar: true })).id;
  const ts = [];
  for (const preco of precos) ts.push((await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id, servico_id: SV, descricao: 'Ato ' + preco, preco, iva: 0, estado: 'realizado', data: HOJE, marcacao_id: mid })).id);
  return { pid, mid, ts };
}
const cobrar = (mid, corpo, quem) => api('POST', `consultas/${mid}/cobrar`, corpo, quem);
const estado = async mid => (await ok('GET', `consultas/${mid}/cobranca`)).estado;
const saldo = async pid => (await ok('GET', `pacientes/${pid}/contacorrente`)).saldo;

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', ativo: 1 })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Beta', ativo: 1 })).id;
  MEDC = (await ok('POST', 't/medicos', { nome: 'Dra. Comissão', comissao_pct: 50, ativo: 1 })).id;
  SV = (await ok('POST', 't/servicos', { codigo: 'CONS', nome: 'Consulta de avaliação', preco: 40, iva: 0, ativo: 1 })).id;
  SV23 = (await ok('POST', 't/servicos', { codigo: 'BRANQ', nome: 'Branqueamento', preco: 100, iva: 23, ativo: 1 })).id;
  const est = (await ok('GET', 'lookups')).estados;
  CONCL = est.find(e => e.nome === 'Concluída').id; EMCONS = est.find(e => e.nome === 'Em consulta').id;
  for (const [login, medico_id] of [['medA', MED], ['medB', MED2]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil: 'medico', medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await ok('POST', 'login', { login, password: 'provisoria1' }, login);
  }
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('pagamento total → fatura-recibo com um pagamento por mecanismo; a consulta fica cobrada e Concluída', async () => {
  const { mid, pid, ts } = await consulta({ precos: [50, 35] });
  const antes = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(antes.estado, 'por_cobrar'); assert.equal(antes.total, 85); assert.equal(antes.linhas.length, 2);
  assert.equal(antes.linhas[0].isencao_cod, 'M07');
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 85 }] });
  assert.equal(r.estado, 'cobrada');
  assert.deepEqual(r.documentos.map(d => d.tipo), ['FR']);
  assert.equal(r.documentos[0].total, 85);
  assert.equal(r.documentos[0].linhas[0].isencao_motivo, 'Isento artigo 9.º do CIVA');
  assert.deepEqual(r.documentos[0].pagamentos.map(p => [p.mecanismo, p.valor]), [['NU', 85]]);
  assert.equal(await saldo(pid), 0);
  assert.equal((await ok('GET', 'marcacoes/' + mid)).estado_nome, 'Concluída');
  assert.ok((await ok('GET', `pacientes/${pid}/tratamentos`)).every(t => ts.includes(t.id) && t.documento_id === r.documentos[0].id));
});

test('pagamento misto NU + CD com soma = total → uma FR com dois pagamentos', async () => {
  const { mid } = await consulta({ precos: [85] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 20 }, { metodo: 'Multibanco', valor: 65 }] });
  assert.deepEqual(r.documentos.map(d => d.tipo), ['FR']);
  assert.deepEqual(r.documentos[0].pagamentos.map(p => [p.mecanismo, p.valor]), [['NU', 20], ['CD', 65]]);
});

test('soma dos pagamentos ≠ total é recusada com mensagem (a mais; ou a menos sem confirmar o parcial)', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  const mais = await cobrar(mid, { pagamentos: [{ mecanismo: 'NU', valor: 90 }] });
  assert.equal(mais.status, 400); assert.match(mais.body.erro, /90,00.*85,00/);
  const menos = await cobrar(mid, { pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  assert.equal(menos.status, 400); assert.match(menos.body.erro, /parcial/i);
  assert.equal(await estado(mid), 'por_cobrar');
  assert.equal((await ok('GET', 'documentos?paciente_id=' + pid)).length, 0);
});

test('pagamento parcial → FT + RG pelo valor recebido e saldo certo', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { parcial: true, pagamentos: [{ mecanismo: 'CD', valor: 50 }] });
  assert.deepEqual(r.documentos.map(d => d.tipo), ['FT', 'RG']);
  assert.equal(r.documentos[0].total, 85); assert.equal(r.documentos[1].total, 50);
  assert.equal(r.documentos[0].em_divida, 35);
  assert.equal(r.estado, 'parcial');
  assert.equal(await saldo(pid), 35);
});

test('nada pago → só fatura; fica em dívida', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [] });
  assert.deepEqual(r.documentos.map(d => d.tipo), ['FT']);
  assert.equal(await saldo(pid), 85);
  assert.equal(r.estado, 'parcial');
});

test('oferta total em modo "registo": sem documento, tratamento marcado e no relatório de ofertas', async () => {
  const { mid, pid, ts } = await consulta({ precos: [60], nome: 'Oferecida' });
  const sem = await cobrar(mid, { linhas: [{ tratamento_id: ts[0], oferta_motivo: 'outro' }] });
  assert.equal(sem.status, 400); assert.match(sem.body.erro, /motivo/i);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], oferta_motivo: 'cortesia', oferta_texto: 'familiar' }] });
  assert.equal(r.estado, 'oferta'); assert.deepEqual(r.documentos, []);
  const t = (await ok('GET', `pacientes/${pid}/tratamentos`))[0];
  assert.equal(t.oferta_motivo, 'cortesia: familiar'); assert.equal(t.documento_id, null); assert.ok(t.oferta_em);
  assert.equal(await saldo(pid), 0);
  const rel = await ok('GET', `listagens/ofertas?de=${HOJE}&ate=${HOJE}`);
  const linha = rel.rows.find(x => x.paciente_nome.startsWith('Oferecida'));
  assert.equal(linha.motivo, 'Cortesia'); assert.equal(linha.valor, 60); assert.equal(linha.medico_nome, 'Dra. Alfa');
  assert.equal((await ok('GET', 'marcacoes/' + mid)).estado_nome, 'Concluída');
});

test('oferta total em modo "fatura": documento de total 0 com a linha a 100 % de desconto', async () => {
  await ok('PUT', 'fiscal/config', { oferta_modo: 'fatura' });
  try {
    const { mid, ts } = await consulta({ precos: [60] });
    const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], oferta_motivo: 'promocao' }] });
    assert.equal(r.estado, 'oferta');
    assert.equal(r.documentos.length, 1); assert.equal(r.documentos[0].total, 0);
    const l = r.documentos[0].linhas[0];
    assert.equal(l.preco, 60); assert.equal(l.desconto_pct, 100); assert.equal(l.total, 0); assert.equal(l.oferta_motivo, 'promocao'); assert.equal(l.isencao_cod, 'M99');
  } finally { await ok('PUT', 'fiscal/config', { oferta_modo: 'registo' }); }
});

test('fatura mista: o ato oferecido sai como linha a 100 % com o código configurado; só o resto se paga', async () => {
  await ok('PUT', 'fiscal/config', { oferta_isencao: 'M07' });
  try {
    const { mid, ts } = await consulta({ precos: [50, 35] });
    const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0] }, { tratamento_id: ts[1], oferta_motivo: 'garantia' }], pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
    assert.deepEqual(r.documentos.map(d => d.tipo), ['FR']); assert.equal(r.documentos[0].total, 50);
    const of = r.documentos[0].linhas.find(l => l.tratamento_id === ts[1]);
    assert.equal(of.desconto_pct, 100); assert.equal(of.total, 0); assert.equal(of.preco, 35); assert.equal(of.desconto_valor, 35);
    assert.equal(of.isencao_cod, 'M07'); assert.equal(of.oferta_motivo, 'garantia');
    assert.equal(r.estado, 'cobrada');
    assert.ok((await ok('GET', `listagens/ofertas?de=${HOJE}&ate=${HOJE}`)).rows.some(x => x.motivo === 'Garantia' && x.documento === r.documentos[0].numero));
  } finally { await ok('PUT', 'fiscal/config', { oferta_isencao: 'M99' }); }
});

test('desconto da entidade do paciente aplicado ao preço de tabela', async () => {
  const ent = (await ok('POST', 't/entidades', { nome: 'Seguro X', desconto_pct: 10, ativo: 1 })).id;
  const { pid, mid } = await consulta({ entidade_id: ent });
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Consulta de avaliação', estado: 'realizado', data: HOJE, marcacao_id: mid });
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(c.linhas[0].preco, 40); assert.equal(c.linhas[0].desconto_pct, 10); assert.equal(c.total, 36);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 36 }] });
  assert.equal(r.documentos[0].total, 36);
});

test('consulta sem atos: propõe o serviço da marcação ao preço de tabela e cobra-o', async () => {
  const { mid, pid } = await consulta({ servico_id: SV });
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(c.estado, 'sem_atos');
  assert.deepEqual(c.linhas.map(l => [l.servico_id, l.descricao, l.preco, l.proposta]), [[SV, 'Consulta de avaliação', 40, true]]);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ metodo: 'MB WAY', valor: 40 }] });
  assert.equal(r.documentos[0].tipo, 'FR'); assert.equal(r.documentos[0].linhas[0].descricao, 'Consulta de avaliação');
  const t = await ok('GET', `pacientes/${pid}/tratamentos`);
  assert.equal(t.length, 1); assert.equal(t[0].estado, 'realizado'); assert.equal(t[0].marcacao_id, mid);
});

test('concluir uma consulta por cobrar é recusado com o que falta; a pendência fica visível e a cobrança conclui-a', async () => {
  const { mid } = await consulta({ precos: [85] });
  const r = await api('PUT', 'marcacoes/' + mid, { estado_id: CONCL, forcar: true });
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'por_cobrar'); assert.match(r.body.erro, /85,00 €/);
  await ok('PUT', 'marcacoes/' + mid, { estado_id: EMCONS, forcar: true }); // os outros estados não são bloqueados
  const ag = (await ok('GET', `agenda?de=${HOJE}&ate=${HOJE}`)).find(m => m.id === mid);
  assert.deepEqual([ag.cobranca.estado, ag.cobranca.valor], ['por_cobrar', 85]);
  assert.ok((await ok('GET', 'dashboard')).hoje.find(m => m.id === mid).cobranca);
  assert.ok((await ok('GET', 'cobranca/pendentes')).some(p => p.marcacao_id === mid && p.valor === 85 && p.dias_uteis === 0 && !p.atraso));
  await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 85 }] });
  assert.equal((await ok('GET', 'marcacoes/' + mid)).estado_nome, 'Concluída');
  assert.ok(!(await ok('GET', 'cobranca/pendentes')).some(p => p.marcacao_id === mid));
});

test('consulta sem atos: concluir pede cobrança ou "sem cobrança" com motivo; fica pendente na receção', async () => {
  const { mid } = await consulta({ servico_id: SV });
  const r = await api('PUT', 'marcacoes/' + mid, { estado_id: CONCL, forcar: true });
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'por_cobrar');
  assert.ok((await ok('GET', 'cobranca/pendentes')).some(p => p.marcacao_id === mid && p.valor === 40), 'o fecho clínico deixa a pendência visível');
  const sem = await cobrar(mid, { sem_cobranca: '  ' });
  assert.equal(sem.status, 400); assert.match(sem.body.erro, /motivo/i);
  const s = await ok('POST', `consultas/${mid}/cobrar`, { sem_cobranca: 'Controlo incluído no tratamento anterior' });
  assert.equal(s.estado, 'sem_cobranca');
  assert.equal((await ok('GET', 'marcacoes/' + mid)).estado_nome, 'Concluída');
  assert.ok(!(await ok('GET', 'cobranca/pendentes')).some(p => p.marcacao_id === mid));
});

test('"sem cobrança" não serve para consultas com atos feitos', async () => {
  const { mid } = await consulta({ precos: [30] });
  const r = await cobrar(mid, { sem_cobranca: 'esqueci-me' });
  assert.equal(r.status, 400); assert.match(r.body.erro, /oferta/i);
});

test('dias úteis: fins de semana e feriados não contam', () => {
  const fer = new Set(['2026-12-08']);
  assert.equal(diasUteis('2026-12-07', '2026-12-14', fer), 4); // seg → seg seguinte: 9, 10, 11 e 14 (8 é feriado)
  assert.equal(diasUteis('2026-12-07', '2026-12-14', new Set()), 5);
  assert.equal(diasUteis('2026-12-11', '2026-12-13', fer), 0); // sexta → domingo
  assert.equal(diasUteis('2026-12-14', '2026-12-14', fer), 0);
  assert.equal(diasUteis('2026-12-24', '2027-01-04', new Set(['2026-12-25', '2027-01-01'])), 5); // passa o ano: 28, 29, 30, 31 e 4
});

test('pendentes: ato feito há semanas aparece em atraso (≥ 5.º dia útil), com os feriados da clínica', async () => {
  const pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Atrasado' })).id;
  const ha = n => iso(new Date(Date.now() - n * 864e5));
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Ato antigo', preco: 70, iva: 0, estado: 'realizado', data: ha(30) });
  // L13: a cobrança é obrigatória desde o 1.º arranque (config cobranca_desde = hoje); o que é anterior não é pendência
  assert.equal((await ok('GET', 'config')).cobranca_desde, HOJE);
  assert.ok(!(await ok('GET', 'cobranca/pendentes')).some(x => x.paciente_id === pid), 'ato anterior a cobranca_desde não fica por cobrar');
  await ok('PUT', 'config', { cobranca_desde: ha(60) });
  const p = (await ok('GET', 'cobranca/pendentes')).find(x => x.paciente_id === pid);
  assert.equal(p.valor, 70); assert.equal(p.marcacao_id, null); assert.equal(p.atraso, true);
  assert.ok(p.dias_uteis >= 15 && p.dias_uteis <= 22, 'cerca de 20 dias úteis em 30 dias: ' + p.dias_uteis);
  // um feriado novo dentro do intervalo tira um dia útil (se cair num dia de semana)
  let d = 2; while ([0, 6].includes(new Date(Date.now() - d * 864e5).getDay())) d++;
  await ok('POST', 't/feriados', { nome: 'Feriado de teste', data: ha(d), fixo: 0, ativo: 1 });
  assert.equal((await ok('GET', 'cobranca/pendentes')).find(x => x.paciente_id === pid).dias_uteis, p.dias_uteis - 1);
  assert.ok((await ok('GET', 'listagens/por-cobrar')).rows.some(x => x.paciente_nome === 'Atrasado'));
});

test('cobranca_desde: consulta antiga com atos sem documento não fica "por cobrar" nem impede concluir; a de hoje fica', async () => {
  const pid = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Antigo' })).id;
  const dia = iso(new Date(Date.now() - 90 * 864e5)); // anterior aos 60 dias do teste de cima
  const mid = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${dia}T10:00`, fim: `${dia}T10:30`, forcar: true })).id;
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Ato de há 3 meses', preco: 70, iva: 0, estado: 'realizado', data: dia, marcacao_id: mid });
  assert.equal((await ok('GET', 'marcacoes/' + mid)).cobranca.estado, 'sem_atos');
  assert.ok(!(await ok('GET', 'cobranca/pendentes')).some(x => x.paciente_id === pid));
  assert.equal((await api('PUT', 'marcacoes/' + mid, { estado_id: CONCL })).status, 200);
  // continua a poder cobrar-se, se a clínica quiser
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).total, 70);
  const nova = await consulta({ precos: [10] });
  assert.equal((await ok('GET', 'marcacoes/' + nova.mid)).cobranca.estado, 'por_cobrar');
});

test('L1: dois adiantamentos a cobrir um ato — o saldo de cada um fica certo (30 + 30, ato de 50 → 0 e 10)', async () => {
  const { mid, pid } = await consulta({ precos: [50] });
  const adA = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 30, pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  const adB = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 30, pagamentos: [{ mecanismo: 'NU', valor: 30 }], confirmar: true });
  const r = await ok('POST', `consultas/${mid}/cobrar`, {});
  assert.deepEqual(r.documentos.map(d => [d.tipo, d.total, d.origem]), [['FT', 0, `${adA.numero}; ${adB.numero}`]]); assert.equal(r.estado, 'cobrada');
  const mid2 = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${HOJE}T23:30`, fim: `${HOJE}T23:35`, forcar: true })).id;
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Seguinte', preco: 40, iva: 0, estado: 'realizado', data: HOJE, marcacao_id: mid2 });
  const c = await ok('GET', `consultas/${mid2}/cobranca`);
  assert.deepEqual(c.adiantamentos.map(a => [a.numero, a.saldo]), [[adB.numero, 10]], 'A gasto, B com 10 €: ' + adA.numero);
  assert.equal(c.abate, 10); assert.equal(c.a_pagar, 30);
  const f = await ok('POST', `consultas/${mid2}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  assert.equal(f.documentos[0].total, 30);
  assert.deepEqual((await ok('GET', `consultas/${mid2}/cobranca`)).adiantamentos, []);
});

test('abates só com inserções: fatura com abate anulada devolve o saldo; cobrar outra vez volta a gastá-lo uma só vez', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 50, pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 35 }] });
  await ok('POST', `documentos/${r.documentos[0].id}/anular`, { motivo: 'engano' });
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).abate, 50, 'a fatura anulada já não gasta o adiantamento');
  const antes = D.all('SELECT id, valor FROM adiantamento_abates ORDER BY id');
  await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 35 }] });
  const depois = D.all('SELECT id, valor FROM adiantamento_abates ORDER BY id');
  assert.deepEqual(depois.slice(0, antes.length), antes, 'nenhuma linha alterada nem apagada');
  assert.deepEqual(depois.slice(antes.length).map(a => a.valor), [-50, 50], 'o abate antigo anula-se com o simétrico');
  assert.deepEqual((await ok('GET', `consultas/${mid}/cobranca`)).adiantamentos, []);
});

test('L10: adiantamento com IVA dá exatamente o valor recebido; valor impossível → erro com os dois valores mais próximos', async () => {
  const { pid } = await consulta({});
  for (const valor of [100, 123, 519.99, 0.05]) {
    const ad = await ok('POST', `pacientes/${pid}/adiantamento`, { valor, servico_id: SV23, pagamentos: [{ mecanismo: 'NU', valor }] });
    assert.equal(ad.total, valor); assert.equal(ad.linhas[0].iva, 23); assert.equal(ad.linhas[0].total, valor);
    assert.equal(Math.round((ad.total_base + ad.total_iva) * 100), Math.round(valor * 100));
  }
  const r = await api('POST', `pacientes/${pid}/adiantamento`, { valor: 520, servico_id: SV23, pagamentos: [{ mecanismo: 'NU', valor: 520 }] });
  assert.equal(r.status, 400); assert.equal(r.body.codigo, 'valor_impossivel');
  assert.match(r.body.erro, /23 %.*520,00 €.*519,99 € e 520,01 €/);
});

test('L11: o adiantamento leva médico — o do pedido; senão o da consulta prevista; senão o único atribuído ao paciente', async () => {
  const { pid, mid } = await consulta({}); // marcação com a Dra. Alfa: fica a única médica atribuída
  const ad = (extra, valor) => api('POST', `pacientes/${pid}/adiantamento`, { valor, pagamentos: [{ mecanismo: 'NU', valor }], ...extra });
  assert.equal((await ad({}, 11)).body.medico_id, MED, 'único médico atribuído');
  assert.equal((await ad({ medico_id: MED2 }, 12)).body.medico_id, MED2, 'o do pedido');
  assert.equal((await ad({ medico_id: 99999 }, 13)).status, 400);
  await ok('POST', `pacientes/${pid}/medicos`, { medico_id: MED2 });
  assert.equal((await ad({}, 14)).body.medico_id, null, 'dois médicos atribuídos e nada indicado: fica sem médico');
  assert.equal((await ad({ marcacao_id: mid }, 15)).body.medico_id, MED, 'o da consulta indicada');
  const amanha = iso(new Date(Date.now() + 864e5));
  await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED2, servico_id: SV23, inicio: `${amanha}T09:00`, fim: `${amanha}T09:30`, forcar: true });
  assert.equal((await ad({ servico_id: SV23 }, 123)).body.medico_id, MED2, 'o da consulta marcada para o tratamento previsto');
  // a fatura-recibo de adiantamento não dá comissão por si: a comissão é do ato, quando for feito e faturado
  assert.deepEqual((await ok('GET', `listagens/comissoes?de=${HOJE}&ate=${HOJE}`)).rows.filter(x => x.descricao.startsWith('Adiantamento')), []);
});

test('L19: adiantamento repetido (mesmo paciente e valor em menos de 30 s) → 409, salvo confirmar', async () => {
  const { pid } = await consulta({});
  const corpo = { valor: 60, pagamentos: [{ mecanismo: 'NU', valor: 60 }] };
  await ok('POST', `pacientes/${pid}/adiantamento`, corpo);
  const r = await api('POST', `pacientes/${pid}/adiantamento`, corpo);
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'adiantamento_repetido'); assert.match(r.body.erro, /60,00 €.*confirme/);
  assert.equal((await ok('GET', 'documentos?paciente_id=' + pid)).length, 1);
  await ok('POST', `pacientes/${pid}/adiantamento`, { ...corpo, valor: 61, pagamentos: [{ mecanismo: 'NU', valor: 61 }] }); // outro valor: passa
  await ok('POST', `pacientes/${pid}/adiantamento`, { ...corpo, confirmar: true });
  assert.equal((await ok('GET', 'documentos?paciente_id=' + pid)).length, 3);
  // passados 30 s já não é repetição (o system_entry_date é do núcleo: recua-se o relógio do teste)
  const real = Date.now; Date.now = () => real() + 31000;
  try { assert.equal((await api('POST', `pacientes/${pid}/adiantamento`, { ...corpo, confirmar_relogio: true })).status, 200); } finally { Date.now = real; }
});

test('S4: dois adiantamentos abatidos numa fatura — origem com os dois ("; ") e os valores nas notas; desconto gravado com 2 casas quando chega', async () => {
  const { mid, pid } = await consulta({ precos: [100] });
  const a = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 20, pagamentos: [{ mecanismo: 'NU', valor: 20 }] });
  const b = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 13.33, pagamentos: [{ mecanismo: 'NU', valor: 13.33 }] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 66.67 }] });
  const d = r.documentos[0];
  assert.equal(d.origem, `${a.numero}; ${b.numero}`);
  assert.equal(d.notas, `Adiantamentos abatidos: ${a.numero} (20,00 €); ${b.numero} (13,33 €)`);
  assert.equal(d.linhas[0].desconto_pct, 33.33); assert.equal(d.linhas[0].desconto_valor, 33.33); assert.equal(d.total, 66.67);
  // 85 € com 50 € abatidos: nenhuma percentagem de 2 casas dá 35,00 € → fica a exata, com o valor do desconto gravado ao cêntimo
  const x = await consulta({ precos: [85] });
  const c = await ok('POST', `pacientes/${x.pid}/adiantamento`, { valor: 50, pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  const e = (await ok('POST', `consultas/${x.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 35 }] })).documentos[0];
  assert.equal(e.origem, c.numero); assert.equal(e.notas, `Abatido o adiantamento: ${c.numero} (50,00 €)`);
  assert.equal(e.linhas[0].desconto_valor, 50); assert.equal(e.linhas[0].total, 35);
});

test('ST8: oferta_motivo "chave: texto" compõe-se e decompõe-se num só sítio', () => {
  assert.equal(ofertaCompor('cortesia', ''), 'cortesia');
  assert.equal(ofertaCompor('outro', 'amigo: da casa'), 'outro: amigo: da casa');
  assert.deepEqual(ofertaDecompor('outro: amigo: da casa'), { chave: 'outro', texto: 'amigo: da casa', rotulo: 'Outro' });
  assert.deepEqual(ofertaDecompor('promocao'), { chave: 'promocao', texto: '', rotulo: 'Promoção' });
  assert.deepEqual(ofertaDecompor(null), { chave: '', texto: '', rotulo: '' });
});

test('adiantamento: FR de adiantamento; a cobrança seguinte abate-o sem linhas negativas', async () => {
  const { mid, pid, ts } = await consulta({ precos: [85] });
  const mal = await api('POST', `pacientes/${pid}/adiantamento`, { valor: 50, pagamentos: [{ mecanismo: 'NU', valor: 40 }] });
  assert.equal(mal.status, 400);
  const ad = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 50, pagamentos: [{ mecanismo: 'TB', valor: 50 }] });
  assert.equal(ad.tipo, 'FR'); assert.equal(ad.total, 50);
  assert.equal(ad.linhas[0].descricao, 'Adiantamento por conta de tratamento'); assert.equal(ad.linhas[0].produto_codigo, 'ADIANT'); assert.equal(ad.linhas[0].isencao_cod, 'M07');
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(c.total, 85); assert.equal(c.abate, 50); assert.equal(c.a_pagar, 35);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 35 }] });
  assert.deepEqual(r.documentos.map(d => d.tipo), ['FR']);
  const doc = r.documentos[0];
  assert.equal(doc.total, 35);
  assert.ok(doc.linhas.every(l => l.preco >= 0 && l.total >= 0 && l.qtd > 0));
  assert.equal(doc.linhas[0].preco, 85); assert.equal(doc.linhas[0].desconto_valor, 50);
  assert.match(doc.notas, new RegExp(ad.numero.replace(/[/ ]/g, '.')));
  assert.equal(await saldo(pid), 0);
  assert.equal(ts.length, 1);
  // o adiantamento está gasto: a consulta seguinte paga-se por inteiro
  const mid2 = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${HOJE}T23:50`, fim: `${HOJE}T23:55`, forcar: true })).id;
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Outro', preco: 20, iva: 0, estado: 'realizado', data: HOJE, marcacao_id: mid2 });
  assert.equal((await ok('GET', `consultas/${mid2}/cobranca`)).abate, 0);
});

test('adiantamento que cobre tudo: fatura final de total 0 (preço normal, abate como desconto, referência ao adiantamento), sem pagamentos', async () => {
  const { mid, pid } = await consulta({ precos: [30] });
  const ad = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 100, pagamentos: [{ mecanismo: 'NU', valor: 100 }] });
  assert.equal((await api('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 5 }] })).status, 400, 'nada a pagar: pagamentos recusados');
  const r = await ok('POST', `consultas/${mid}/cobrar`, {});
  assert.equal(r.estado, 'cobrada'); assert.equal(r.documentos.length, 1);
  const ft = r.documentos[0];
  assert.deepEqual([ft.tipo, ft.total, ft.origem, ft.notas], ['FT', 0, ad.numero, `Abatido o adiantamento: ${ad.numero} (30,00 €)`]);
  assert.deepEqual(ft.linhas.map(l => [l.descricao, l.preco, l.desconto_pct, l.desconto_valor, l.total, l.isencao_cod]), [['Ato 30', 30, 100, 30, 0, 'M07']]);
  assert.deepEqual(ft.pagamentos || [], []);
  assert.equal((await ok('GET', `pacientes/${pid}/tratamentos`))[0].documento_id, ft.id, 'o ato fica ligado à fatura final, não ao adiantamento');
  assert.equal(await saldo(pid), 0);
  // restam 70 € para a próxima
  const mid2 = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${HOJE}T23:40`, fim: `${HOJE}T23:45`, forcar: true })).id;
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Outro', preco: 90, iva: 0, estado: 'realizado', data: HOJE, marcacao_id: mid2 });
  const c = await ok('GET', `consultas/${mid2}/cobranca`);
  assert.equal(c.abate, 70); assert.equal(c.a_pagar, 20);
  // anulada a fatura final, o ato volta a estar por cobrar e o adiantamento recupera os 30 €
  await ok('POST', `documentos/${ft.id}/anular`, { motivo: 'engano' });
  assert.equal(await estado(mid), 'por_cobrar');
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).adiantamentos[0].saldo, 100);
});

test('núcleo: total 0 só em ofertas ou quando a fatura abate um adiantamento do mesmo paciente', async () => {
  const a = await consulta({}), b = await consulta({});
  const ad = await ok('POST', `pacientes/${a.pid}/adiantamento`, { valor: 20, pagamentos: [{ mecanismo: 'NU', valor: 20 }] });
  const zero = (pid, origem) => api('POST', 'documentos', { tipo: 'FT', paciente_id: pid, origem, linhas: [{ descricao: 'Ato a zero', servico_id: SV, qtd: 1, preco: 40, desconto_pct: 100, iva: 0 }] });
  const sem = await zero(a.pid, null);
  assert.equal(sem.status, 400); assert.match(sem.body.erro, /superior a zero/);
  assert.equal((await zero(b.pid, ad.numero)).status, 400, 'adiantamento de outro paciente não serve');
  assert.equal((await zero(a.pid, 'FR INVENTADA/1')).status, 400);
  assert.equal((await zero(a.pid, ad.numero)).status, 200);
});

test('caso antigo: ato coberto por inteiro sem fatura final (ligado ao adiantamento) continua cobrado, gasta o saldo e dá comissão', async () => {
  const { mid, pid, ts } = await consulta({ precos: [30], medico_id: MEDC });
  const ad = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 100, pagamentos: [{ mecanismo: 'NU', valor: 100 }] });
  // como as versões anteriores gravavam: abate sem documento e o ato ligado à fatura-recibo de adiantamento
  D.run('INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) VALUES (?,NULL,?,30)', ad.id, ts[0]);
  D.run('UPDATE tratamentos SET documento_id=? WHERE id=?', ad.id, ts[0]);
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(c.estado, 'cobrada'); assert.deepEqual(c.linhas, []);
  assert.deepEqual(c.adiantamentos.map(x => x.saldo), [70]);
  assert.deepEqual(await comissoes(pid), [['Ato 30', 30, 15]]);
});

test('comissões com adiantamentos: do médico que fez o ato, sobre o valor do ato — adiantamento total, parcial e sem adiantamento', async () => {
  // adiantamento recebido em nome do Dr. Beta; os atos são da Dra. Comissão (50 %)
  const total = await consulta({ precos: [80], medico_id: MEDC });
  await ok('POST', `pacientes/${total.pid}/adiantamento`, { valor: 80, medico_id: MED2, pagamentos: [{ mecanismo: 'NU', valor: 80 }] });
  await ok('POST', `consultas/${total.mid}/cobrar`, {});
  assert.deepEqual(await comissoes(total.pid), [['Ato 80', 80, 40]], 'ato pago por inteiro pelo adiantamento: comissão sobre os 80 €, uma só vez');
  const parcial = await consulta({ precos: [80], medico_id: MEDC });
  await ok('POST', `pacientes/${parcial.pid}/adiantamento`, { valor: 50, medico_id: MED2, pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  await ok('POST', `consultas/${parcial.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  assert.deepEqual(await comissoes(parcial.pid), [['Ato 80', 80, 40]], 'pago em parte pelo adiantamento: sobre os 80 €, não sobre os 30 € pagos agora');
  const sem = await consulta({ precos: [80], medico_id: MEDC });
  await ok('POST', `consultas/${sem.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 80 }] });
  assert.deepEqual(await comissoes(sem.pid), [['Ato 80', 80, 40]]);
  // só adiantamento, ato ainda por fazer: nada para ninguém
  const so = await consulta({ medico_id: MEDC });
  await ok('POST', `pacientes/${so.pid}/adiantamento`, { valor: 60, medico_id: MEDC, pagamentos: [{ mecanismo: 'NU', valor: 60 }] });
  assert.deepEqual(await comissoes(so.pid), []);
  // as estatísticas usam a mesma base
  const e = (await ok('GET', `estatisticas?de=${HOJE}&ate=${HOJE}`)).fatMedico.find(f => f.nome === 'Dra. Comissão');
  const lst = (await ok('GET', `listagens/comissoes?de=${HOJE}&ate=${HOJE}&medico_id=${MEDC}`)).rows;
  assert.equal(e.total, lst.reduce((a, x) => a + x.valor, 0)); assert.equal(e.comissao, e.total / 2);
});

test('agenda: o valor do botão "Cobrar" já vem depois do abate (a_pagar), sem mexer no valor dos atos', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 50, pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  const outra = await consulta({ precos: [20] });
  const ag = await ok('GET', `agenda?de=${HOJE}&ate=${HOJE}`);
  assert.deepEqual(ag.find(m => m.id === mid).cobranca, { estado: 'por_cobrar', valor: 85, a_pagar: 35 });
  assert.deepEqual(ag.find(m => m.id === outra.mid).cobranca, { estado: 'por_cobrar', valor: 20, a_pagar: 20 });
  assert.deepEqual((await ok('GET', `marcacoes/${mid}`)).cobranca, { estado: 'por_cobrar', valor: 85, a_pagar: 35 });
});

test('atos feitos fora de uma marcação: cobram-se por paciente e dia, com as mesmas regras', async () => {
  const { pid } = await consulta({});
  const ontem = iso(new Date(Date.now() - 864e5));
  const ato = (preco, data) => ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED2, servico_id: SV, descricao: 'Na ficha ' + preco, preco, iva: 0, estado: 'realizado', data });
  const t1 = (await ato(25, HOJE)).id, t2 = (await ato(15, HOJE)).id; await ato(10, ontem);
  const pend = (await ok('GET', 'cobranca/pendentes')).filter(x => x.paciente_id === pid);
  assert.deepEqual(pend.map(x => [x.marcacao_id, x.data, x.valor, x.n_atos]), [[null, ontem, 10, 1], [null, HOJE, 40, 2]]);
  const c = await ok('GET', `pacientes/${pid}/cobranca?data=${HOJE}`);
  assert.equal(c.estado, 'por_cobrar'); assert.equal(c.total, 40); assert.equal(c.marcacao.id, null); assert.equal(c.marcacao.medico_nome, 'Dr. Beta');
  assert.deepEqual(c.linhas.map(l => l.tratamento_id), [t1, t2]); assert.equal(c.outros.length, 1, 'o de ontem pode juntar-se');
  assert.equal((await api('GET', `pacientes/${pid}/cobranca?data=14-12-2026`)).status, 400);
  assert.equal((await api('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, { sem_cobranca: 'não' })).status, 400);
  assert.equal((await api('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, { linhas: [{ servico_id: SV }] })).status, 400, 'sem marcação não há serviço proposto');
  assert.equal((await api('GET', `pacientes/${pid}/cobranca?data=${HOJE}`, null, 'medA')).status, 200);
  assert.equal((await api('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, {}, 'medB')).status, 403, 'médico não atribuído');
  const r = await ok('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, { linhas: [{ tratamento_id: t1 }, { tratamento_id: t2, oferta_motivo: 'cortesia' }], pagamentos: [{ mecanismo: 'NU', valor: 25 }] });
  assert.deepEqual(r.documentos.map(d => [d.tipo, d.total, d.medico_id]), [['FR', 25, MED2]]); assert.equal(r.estado, 'cobrada');
  assert.deepEqual((await ok('GET', 'cobranca/pendentes')).filter(x => x.paciente_id === pid).map(x => x.data), [ontem]);
  assert.equal((await api('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, {})).status, 409, 'repetido: já está cobrado');
  assert.equal((await api('POST', `pacientes/${pid}/cobrar?data=2020-01-01`, {})).status, 400);
});

test('resposta da cobrança: a oferta vem decomposta (oferta_chave, oferta_texto), sem o cliente partir o texto', async () => {
  const { mid, ts } = await consulta({ precos: [20, 30] });
  await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], oferta_motivo: 'outro', oferta_texto: 'Sorteio: 1.º prémio' }] });
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.deepEqual(c.linhas.map(l => [l.oferta_chave, l.oferta_texto]), [['outro', 'Sorteio: 1.º prémio'], [null, null]]);
});

test('terceiro pagador: o paciente paga a sua parte, a da entidade fica "a faturar" e sai numa só fatura à entidade', async () => {
  const ent = (await ok('POST', 't/entidades', { nome: 'Seguradora Teste', comparticipacao_pct: 70, ativo: 1 })).id;
  assert.equal((await api('POST', 't/entidades', { nome: 'Cem', comparticipacao_pct: 100 })).status, 400);
  const a = await consulta({ precos: [100], entidade_id: ent, medico_id: MEDC });
  const c = await ok('GET', `consultas/${a.mid}/cobranca`);
  assert.deepEqual([c.total, c.comparticipacao, c.a_pagar], [30, 70, 30]);
  assert.deepEqual(c.linhas.map(l => [l.preco, l.desconto_pct, l.total, l.comparticipacao]), [[100, 70, 30, 70]]);
  assert.equal((await ok('GET', `marcacoes/${a.mid}`)).cobranca.valor, 30, 'o botão "Cobrar" mostra a parte do paciente');
  const fr = (await ok('POST', `consultas/${a.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 30 }] })).documentos[0];
  assert.deepEqual([fr.tipo, fr.total, fr.linhas[0].preco, fr.linhas[0].desconto_valor], ['FR', 30, 100, 70]);
  assert.equal(fr.notas, 'Comparticipação Seguradora Teste 70 %: 70,00 €, a faturar à entidade');
  assert.deepEqual(await comissoes(a.pid), [['Ato 100', 100, 50]], 'a comissão conta sobre o valor do ato, não sobre a parte do paciente');
  // desconto comercial do ato (10 %) e comparticipação: 100 → ato 90 → paciente 27 + entidade 63; um ato oferecido não se fatura à entidade
  const b = await consulta({ precos: [100, 40], entidade_id: ent });
  await ok('PUT', `t/tratamentos/${b.ts[0]}`, { desconto_pct: 10 });
  const cb = await ok('GET', `consultas/${b.mid}/cobranca`);
  assert.deepEqual(cb.linhas.map(l => [l.total, l.comparticipacao]), [[27, 63], [12, 28]]);
  await ok('POST', `consultas/${b.mid}/cobrar`, { linhas: [{ tratamento_id: b.ts[0] }, { tratamento_id: b.ts[1], oferta_motivo: 'cortesia' }], pagamentos: [{ mecanismo: 'NU', valor: 27 }] });
  // fatura do paciente anulada antes de faturar à entidade: o registo deixa de contar
  const x = await consulta({ precos: [50], entidade_id: ent });
  const fx = (await ok('POST', `consultas/${x.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 15 }] })).documentos[0];
  await ok('POST', `documentos/${fx.id}/anular`, { motivo: 'engano' });
  const q = `de=${HOJE}&ate=${HOJE}&entidade_id=${ent}`;
  const lst = await ok('GET', `listagens/faturar-entidade?${q}`);
  const numero = async pid => (await ok('GET', `t/pacientes/${pid}`)).numero;
  assert.deepEqual(lst.rows.map(r => [r.paciente_numero, r.descricao, r.valor]), [[await numero(a.pid), 'Ato 100', 70], [await numero(b.pid), 'Ato 100', 63]]);
  assert.ok(!JSON.stringify(lst.rows).includes('Paciente'), 'o relatório identifica o paciente só pelo n.º de processo');
  assert.equal((await api('GET', `listagens/faturar-entidade?${q}`, null, 'medA')).status, 403);
  assert.equal((await api('POST', `entidades/${ent}/faturar`, { de: HOJE, ate: HOJE }, 'medA')).status, 403);
  const semNif = await api('POST', `entidades/${ent}/faturar`, { de: HOJE, ate: HOJE });
  assert.equal(semNif.status, 400); assert.match(semNif.body.erro, /NIF/);
  await ok('PUT', `t/entidades/${ent}`, { nif: '500000000', morada: 'Av. da Liberdade, 1', cod_postal: '1250-001', localidade: 'Lisboa' });
  assert.equal((await api('POST', `entidades/${ent}/faturar`, { de: HOJE })).status, 400);
  const ft = await ok('POST', `entidades/${ent}/faturar`, { de: HOJE, ate: HOJE });
  assert.deepEqual([ft.tipo, ft.total, ft.cliente_nome, ft.cliente_nif, ft.cliente_morada, ft.cliente_localidade, ft.paciente_id], ['FT', 133, 'Seguradora Teste', '500000000', 'Av. da Liberdade, 1', 'Lisboa', null]);
  const d = HOJE.split('-').reverse().join('/');
  assert.deepEqual(ft.linhas.map(l => [l.descricao, l.total]), [[`Ato 100 · processo n.º ${await numero(a.pid)} · ${d}`, 70], [`Ato 100 · processo n.º ${await numero(b.pid)} · ${d}`, 63]]);
  assert.ok(!JSON.stringify(ft).includes('Paciente '), 'sem o nome dos pacientes');
  // os registos ficam faturados: não voltam à lista nem a uma 2.ª fatura; e a tabela só leva inserções
  assert.deepEqual((await ok('GET', `listagens/faturar-entidade?${q}`)).rows, []);
  assert.equal((await api('POST', `entidades/${ent}/faturar`, { de: HOJE, ate: HOJE })).status, 409);
  assert.throws(() => D.run('UPDATE entidade_atos SET valor=0'), /não se altera/);
  assert.throws(() => D.run('DELETE FROM entidade_atos'), /não se apaga/);
  assert.deepEqual(await comissoes(a.pid), [['Ato 100', 100, 50]], 'a fatura à entidade não dá segunda comissão');
  // anulada a fatura à entidade, os atos voltam a estar por faturar
  await ok('POST', `documentos/${ft.id}/anular`, { motivo: 'período errado' });
  assert.equal((await ok('GET', `listagens/faturar-entidade?${q}`)).rows.length, 2);
  // o SAF-T aceita estes documentos (total 0 com abate, fatura à entidade)
  const v = await ok('GET', `saft/verificar?ano=${HOJE.slice(0, 4)}&mes=${HOJE.slice(5, 7)}`);
  assert.deepEqual(v.problemas.filter(p => p.nivel === 'erro' && /^(FT|FR|RG|NC) /.test(p.texto)), [], JSON.stringify(v.problemas));
});

test('médico não atribuído ao paciente → 403 em todas as rotas da cobrança', async () => {
  const { mid, pid } = await consulta({ precos: [85] }); // paciente da Dra. Alfa (atribuído pela marcação)
  for (const [m, url, corpo] of [['GET', `consultas/${mid}/cobranca`], ['POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 85 }] }],
    ['POST', `pacientes/${pid}/adiantamento`, { valor: 10, pagamentos: [{ mecanismo: 'NU', valor: 10 }] }]]) {
    const r = await api(m, url, corpo, 'medB');
    assert.equal(r.status, 403, `${m} ${url}`); assert.equal(r.body.codigo, 'nao_atribuido');
  }
  assert.ok(!(await ok('GET', 'cobranca/pendentes', null, 'medB')).some(p => p.paciente_id === pid), 'os pendentes do médico são só os dos seus pacientes');
  assert.ok((await ok('GET', 'cobranca/pendentes', null, 'medA')).some(p => p.paciente_id === pid));
  assert.equal((await api('GET', `consultas/${mid}/cobranca`, null, 'medA')).status, 200);
  assert.equal(await estado(mid), 'por_cobrar');
});

test('duplo clique em "Emitir" não cria dois documentos', async () => {
  const { mid, pid } = await consulta({ precos: [85] });
  const corpo = { pagamentos: [{ mecanismo: 'NU', valor: 85 }] };
  const [a, b] = await Promise.all([cobrar(mid, corpo), cobrar(mid, corpo)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal((await ok('GET', 'documentos?paciente_id=' + pid)).length, 1);
  // consulta sem atos (o serviço proposto vira ato): o 2.º pedido também não duplica
  const s = await consulta({ servico_id: SV });
  const c2 = { linhas: [{ servico_id: SV }], pagamentos: [{ mecanismo: 'NU', valor: 40 }] };
  const [c, d] = await Promise.all([cobrar(s.mid, c2), cobrar(s.mid, c2)]);
  assert.deepEqual([c.status, d.status].sort(), [200, 409]);
  assert.equal((await ok('GET', 'documentos?paciente_id=' + s.pid)).length, 1);
  assert.equal((await ok('GET', `pacientes/${s.pid}/tratamentos`)).length, 1);
});

test('NIF: o da ficha por omissão; vazio → consumidor final; um NIF novo fica na ficha que estava vazia', async () => {
  const a = await consulta({ precos: [10], nif: '123456789' });
  assert.equal((await ok('GET', `consultas/${a.mid}/cobranca`)).paciente.nif, '123456789');
  assert.equal((await ok('POST', `consultas/${a.mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 10 }] })).documentos[0].cliente_nif, '123456789');
  const b = await consulta({ precos: [10] });
  assert.equal((await cobrar(b.mid, { nif: '123456780', pagamentos: [{ mecanismo: 'NU', valor: 10 }] })).status, 400); // NIF inválido
  assert.equal((await ok('POST', `consultas/${b.mid}/cobrar`, { nif: '', pagamentos: [{ mecanismo: 'NU', valor: 10 }] })).documentos[0].cliente_nif, '999999990');
  const c = await consulta({ precos: [10] });
  await ok('POST', `consultas/${c.mid}/cobrar`, { nif: '123456789', pagamentos: [{ mecanismo: 'NU', valor: 10 }] });
  assert.equal((await ok('GET', 't/pacientes/' + c.pid)).nif, '123456789');
});

test('anular a fatura devolve a consulta a "por cobrar"; a oferta pode ser desfeita cobrando o ato', async () => {
  const { mid, ts } = await consulta({ precos: [25] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 25 }] });
  await ok('POST', `documentos/${r.documentos[0].id}/anular`, { motivo: 'engano' });
  assert.equal(await estado(mid), 'por_cobrar');
  await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], oferta_motivo: 'promocao' }] });
  const c = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(c.estado, 'oferta'); assert.equal(c.linhas[0].oferta_motivo, 'promocao');
  const r2 = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0] }], pagamentos: [{ mecanismo: 'NU', valor: 25 }] });
  assert.equal(r2.estado, 'cobrada');
  assert.ok(!(await ok('GET', `listagens/ofertas?de=${HOJE}&ate=${HOJE}`)).rows.some(x => x.tratamento_id === ts[0]));
});

// ---------- valor personalizado ao cobrar, com motivo opcional ----------
test('ao cobrar pode alterar-se o valor de uma linha (com motivo opcional): entra pelo desconto do ato; documento, conta corrente e ato batem certo', async () => {
  const { mid, pid, ts } = await consulta({ precos: [50, 30] });
  const antes = await ok('GET', `consultas/${mid}/cobranca`);
  assert.deepEqual(antes.linhas.map(l => [l.total, l.maximo, l.ajuste_motivo, l.conv]), [[50, 50, null, null], [30, 30, null, null]]);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], valor: 40, motivo: '  Desconto   familiar ' }, { tratamento_id: ts[1] }], pagamentos: [{ mecanismo: 'NU', valor: 70 }] });
  assert.equal(r.estado, 'cobrada');
  const doc = r.documentos[0];
  assert.equal(doc.total, 70);
  assert.deepEqual(doc.linhas.map(l => [l.preco, l.desconto_pct, l.total]), [[50, 20, 40], [30, 0, 30]]);
  assert.doesNotMatch(JSON.stringify(doc), /familiar/i, 'o motivo não vai para o documento fiscal');
  assert.equal(await saldo(pid), 0);
  const t = await ok('GET', `t/tratamentos/${ts[0]}`);
  assert.deepEqual([t.preco, t.desconto_pct, t.ajuste_motivo], [50, 20, 'Desconto familiar']);
  assert.equal((await ok('GET', `pacientes/${pid}/tratamentos`)).find(x => x.id === ts[0]).ajuste_motivo, 'Desconto familiar', 'aparece na lista de tratamentos da ficha');
  const log = (await ok('GET', 'logs')).find(l => l.acao === 'cobrança: valor alterado');
  assert.match(log.detalhe, new RegExp(`ato=${ts[0]} .*de 50,00 € para 40,00 €.*motivo=Desconto familiar`)); assert.equal(log.user_nome, 'Administrador'); assert.ok(log.data);
  // um documento já emitido não se altera
  const de_novo = await cobrar(mid, { linhas: [{ tratamento_id: ts[0], valor: 10 }], pagamentos: [{ mecanismo: 'NU', valor: 10 }] });
  assert.equal(de_novo.status, 409); assert.match(de_novo.body.erro, /já está faturado/);
  assert.equal((await ok('GET', `t/tratamentos/${ts[0]}`)).desconto_pct, 20);
});

test('valor personalizado: negativo, zero, absurdo ou sem número → 400 com mensagem clara, e nada fica gravado', async () => {
  const { mid, ts } = await consulta({ precos: [50] });
  const tenta = async (valor, quem) => cobrar(mid, { linhas: [{ tratamento_id: ts[0], valor, motivo: 'x' }], pagamentos: [] }, quem);
  for (const [valor, re] of [[-5, /não pode ser negativo/], [0, /Oferta/], ['abc', /Valor a cobrar inválido/], [1e9, /Valor a cobrar inválido/]]) {
    const r = await tenta(valor);
    assert.equal(r.status, 400, `${valor}: ${JSON.stringify(r.body)}`); assert.match(r.body.erro, re);
  }
  const t = await ok('GET', `t/tratamentos/${ts[0]}`);
  assert.deepEqual([t.desconto_pct || 0, t.ajuste_motivo, t.documento_id], [0, null, null]);
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).total, 50);
});

test('valor personalizado: valores que não dão percentagem redonda, IVA a 23 %, serviço proposto pela marcação e o médico no seu paciente', async () => {
  const a = await consulta({ precos: [50] });
  const ra = await ok('POST', `consultas/${a.mid}/cobrar`, { linhas: [{ tratamento_id: a.ts[0], valor: 33.33 }], pagamentos: [{ mecanismo: 'MB', valor: 33.33 }] });
  assert.equal(ra.documentos[0].total, 33.33); assert.equal(await saldo(a.pid), 0);
  assert.equal((await ok('GET', `t/tratamentos/${a.ts[0]}`)).ajuste_motivo, null, 'o motivo é opcional');
  // ato com IVA: o valor escrito é o que o paciente paga, com IVA
  const b = await consulta({});
  const tb = (await ok('POST', 't/tratamentos', { paciente_id: b.pid, medico_id: MED, servico_id: SV23, descricao: 'Branqueamento', preco: 100, iva: 23, estado: 'realizado', data: HOJE, marcacao_id: b.mid })).id;
  assert.equal((await ok('GET', `consultas/${b.mid}/cobranca`)).linhas[0].maximo, 123);
  const rb = await ok('POST', `consultas/${b.mid}/cobrar`, { linhas: [{ tratamento_id: tb, valor: 100, motivo: 'Acerto' }], pagamentos: [{ mecanismo: 'NU', valor: 100 }] });
  assert.equal(rb.documentos[0].total, 100); assert.equal(rb.documentos[0].linhas[0].preco, 100); assert.equal(await saldo(b.pid), 0);
  // consulta sem atos: o serviço da marcação passa a ato, já com o valor personalizado
  const c = await consulta({ servico_id: SV });
  const rc = await ok('POST', `consultas/${c.mid}/cobrar`, { linhas: [{ servico_id: SV, valor: 30, motivo: 'Cortesia de 1.ª consulta' }], pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  assert.equal(rc.documentos[0].total, 30);
  const [tc] = await ok('GET', `pacientes/${c.pid}/tratamentos`);
  assert.deepEqual([tc.preco, tc.desconto_pct, tc.ajuste_motivo], [40, 25, 'Cortesia de 1.ª consulta']);
  // quem pode cobrar pode ajustar: o médico, na consulta do seu paciente
  const d = await consulta({ precos: [60] });
  const rd = await api('POST', `consultas/${d.mid}/cobrar`, { linhas: [{ tratamento_id: d.ts[0], valor: 45, motivo: 'Colega' }], pagamentos: [{ mecanismo: 'NU', valor: 45 }] }, 'medA');
  assert.equal(rd.status, 200, JSON.stringify(rd.body)); assert.equal(rd.body.documentos[0].total, 45);
  assert.equal((await ok('GET', 'logs')).find(l => l.acao === 'cobrança: valor alterado' && l.detalhe.includes(`ato=${d.ts[0]} `)).user_nome, 'medA');
  // só o motivo, sem mexer no valor: fica no ato
  const e = await consulta({ precos: [20] });
  await ok('POST', `consultas/${e.mid}/cobrar`, { linhas: [{ tratamento_id: e.ts[0], valor: 20, motivo: 'Preço combinado ao telefone' }], pagamentos: [{ mecanismo: 'NU', valor: 20 }] });
  const te = await ok('GET', `t/tratamentos/${e.ts[0]}`);
  assert.deepEqual([te.desconto_pct || 0, te.ajuste_motivo], [0, 'Preço combinado ao telefone']);
});

test('valor personalizado com entidade: desconto da entidade respeitado; convenção com repartição → a janela recebe a parte do paciente para o atalho', async () => {
  const ent = (await ok('POST', 't/entidades', { nome: 'Seguro Ajuste', desconto_pct: 10, ativo: 1 })).id;
  const a = await consulta({ precos: [50], entidade_id: ent });
  assert.deepEqual((await ok('GET', `consultas/${a.mid}/cobranca`)).linhas.map(l => [l.total, l.maximo]), [[45, 50]]);
  const cheio = await cobrar(a.mid, { linhas: [{ tratamento_id: a.ts[0], valor: 50 }], pagamentos: [] });
  assert.equal(cheio.status, 400); assert.match(cheio.body.erro, /desconto de Seguro Ajuste/);
  const ra = await ok('POST', `consultas/${a.mid}/cobrar`, { linhas: [{ tratamento_id: a.ts[0], valor: 30 }], pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  assert.equal(ra.documentos[0].total, 30); assert.equal(ra.documentos[0].linhas[0].desconto_pct, 40);
  // ato de convenção: 50 € no total, 35 € da entidade, 15 € do paciente
  const b = await consulta({ precos: [50] });
  D.run("UPDATE tratamentos SET conv_entidade_id=?, parte_entidade=35, parte_paciente=15, conv_estado='por_faturar' WHERE id=?", ent, b.ts[0]);
  const vb = await ok('GET', `consultas/${b.mid}/cobranca`);
  assert.deepEqual(vb.linhas[0].conv, { paciente: 15, entidade: 35, nome: 'Seguro Ajuste' });
  assert.equal(vb.total, 50, 'o atalho não é automático: por omissão cobra-se o valor do ato');
  const rb = await ok('POST', `consultas/${b.mid}/cobrar`, { linhas: [{ tratamento_id: b.ts[0], valor: 15, motivo: 'Parte do paciente — Seguro Ajuste' }], pagamentos: [{ mecanismo: 'NU', valor: 15 }] });
  assert.equal(rb.documentos[0].total, 15); assert.equal(await saldo(b.pid), 0);
  const tb = await ok('GET', `t/tratamentos/${b.ts[0]}`);
  assert.deepEqual([tb.parte_entidade, tb.parte_paciente, tb.conv_estado, tb.ajuste_motivo], [35, 15, 'por_faturar', 'Parte do paciente — Seguro Ajuste']);
  // anulada a fatura, o ato volta a "por cobrar" com o valor e o motivo que tinha; pode repor-se o preço inteiro
  await ok('POST', `documentos/${rb.documentos[0].id}/anular`, { motivo: 'engano' });
  const vb2 = await ok('GET', `consultas/${b.mid}/cobranca`);
  assert.deepEqual([vb2.linhas[0].total, vb2.linhas[0].maximo, vb2.linhas[0].ajuste_motivo], [15, 50, 'Parte do paciente — Seguro Ajuste']);
  const rb2 = await ok('POST', `consultas/${b.mid}/cobrar`, { linhas: [{ tratamento_id: b.ts[0], valor: 50, motivo: '' }], pagamentos: [{ mecanismo: 'NU', valor: 50 }] });
  assert.equal(rb2.documentos[0].total, 50);
  const tb2 = await ok('GET', `t/tratamentos/${b.ts[0]}`);
  assert.deepEqual([tb2.desconto_pct, tb2.ajuste_motivo], [0, null]);
});

// ---------- cobrar acima do preço do ato; juntar e tirar tratamentos da mesma cobrança ----------
test('cobrar ACIMA do preço do ato: o preço do ato sobe (o de tabela fica guardado); documento, conta corrente, ficha e auditoria batem certo; mais do dobro pede confirmação', async () => {
  const { mid, pid, ts } = await consulta({ precos: [50, 30] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], valor: 60, motivo: 'Material especial' }, { tratamento_id: ts[1] }], pagamentos: [{ mecanismo: 'NU', valor: 90 }] });
  assert.equal(r.estado, 'cobrada');
  const doc = r.documentos[0];
  assert.equal(doc.total, 90);
  assert.deepEqual(doc.linhas.map(l => [l.preco, l.desconto_pct, l.total]), [[60, 0, 60], [30, 0, 30]]);
  assert.deepEqual(doc.pagamentos.map(p => p.valor), [90]);
  assert.equal(await saldo(pid), 0);
  const t = await ok('GET', `t/tratamentos/${ts[0]}`);
  assert.deepEqual([t.preco, t.desconto_pct, t.preco_original, t.ajuste_motivo], [60, 0, 50, 'Material especial']);
  const log = (await ok('GET', 'logs')).find(l => l.acao === 'cobrança: valor alterado' && l.detalhe.includes(`ato=${ts[0]} `));
  assert.match(log.detalhe, /de 50,00 € para 60,00 € \(acima do preço de tabela, 50,00 €\) motivo=Material especial/);
  assert.deepEqual((await comissoes(pid)).map(x => x[1]).sort(), [30, 60], 'as estatísticas leem o valor cobrado');
  // anulada a fatura, o ato volta a por cobrar pelo valor que tinha; a janela continua a saber o preço de tabela e pode voltar-se a ele
  await ok('POST', `documentos/${doc.id}/anular`, { motivo: 'engano' });
  const v = await ok('GET', `consultas/${mid}/cobranca`);
  assert.deepEqual(v.linhas.map(l => [l.total, l.maximo]), [[60, 50], [30, 30]]);
  const r2_ = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0], valor: 45 }, { tratamento_id: ts[1] }], pagamentos: [{ mecanismo: 'NU', valor: 75 }] });
  assert.deepEqual(r2_.documentos[0].linhas.map(l => [l.preco, l.desconto_pct, l.total]), [[50, 10, 45], [30, 0, 30]]);
  const t2 = await ok('GET', `t/tratamentos/${ts[0]}`);
  assert.deepEqual([t2.preco, t2.desconto_pct, t2.preco_original], [50, 10, null]);
  // mais do dobro: 409 valor_acima sem confirmação (nada gravado); com confirmação passa
  const b = await consulta({ precos: [40] });
  const semConf = await cobrar(b.mid, { linhas: [{ tratamento_id: b.ts[0], valor: 80.01 }], pagamentos: [{ mecanismo: 'NU', valor: 80.01 }] });
  assert.equal(semConf.status, 409); assert.equal(semConf.body.codigo, 'valor_acima'); assert.match(semConf.body.erro, /mais do dobro do preço de tabela \(40,00 €\)/);
  assert.deepEqual([(await ok('GET', `t/tratamentos/${b.ts[0]}`)).preco, await estado(b.mid)], [40, 'por_cobrar']);
  assert.equal((await ok('POST', `consultas/${b.mid}/cobrar`, { linhas: [{ tratamento_id: b.ts[0], valor: 80 }], pagamentos: [{ mecanismo: 'NU', valor: 80 }] })).documentos[0].total, 80, 'o dobro exato não pede confirmação');
  const c = await consulta({ precos: [40] });
  const comConf = await ok('POST', `consultas/${c.mid}/cobrar`, { linhas: [{ tratamento_id: c.ts[0], valor: 100 }], confirmar_acima: true, pagamentos: [{ mecanismo: 'NU', valor: 100 }] });
  assert.equal(comConf.documentos[0].total, 100); assert.equal(await saldo(c.pid), 0);
  // com IVA: o valor escrito é o que o paciente paga; o preço do ato fica com a base
  const d = await consulta({});
  const td = (await ok('POST', 't/tratamentos', { paciente_id: d.pid, medico_id: MED, servico_id: SV23, descricao: 'Branqueamento', preco: 100, iva: 23, estado: 'realizado', data: HOJE, marcacao_id: d.mid })).id;
  const rd = await ok('POST', `consultas/${d.mid}/cobrar`, { linhas: [{ tratamento_id: td, valor: 147.6 }], pagamentos: [{ mecanismo: 'MB', valor: 147.6 }] });
  assert.deepEqual([rd.documentos[0].total, rd.documentos[0].linhas[0].preco], [147.6, 120]); assert.equal(await saldo(d.pid), 0);
  assert.deepEqual((({ preco, preco_original }) => [preco, preco_original])(await ok('GET', `t/tratamentos/${td}`)), [120, 100]);
  // pagamento parcial de um valor acima: a dívida é sobre o valor cobrado
  const e = await consulta({ precos: [50] });
  const re = await ok('POST', `consultas/${e.mid}/cobrar`, { linhas: [{ tratamento_id: e.ts[0], valor: 70 }], pagamentos: [{ mecanismo: 'NU', valor: 20 }], parcial: true });
  assert.deepEqual(re.documentos.map(x => [x.tipo, x.total]), [['FT', 70], ['RG', 20]]); assert.equal(await saldo(e.pid), 50);
  // com desconto ou comparticipação da entidade não se cobra acima (o preço mexia na parte da entidade): mensagem clara
  const ent = (await ok('POST', 't/entidades', { nome: 'Seguro Acima', desconto_pct: 10, ativo: 1 })).id;
  const f = await consulta({ precos: [50], entidade_id: ent });
  const nao = await cobrar(f.mid, { linhas: [{ tratamento_id: f.ts[0], valor: 60 }], pagamentos: [] });
  assert.equal(nao.status, 400); assert.match(nao.body.erro, /desconto de Seguro Acima.*acima do preço de tabela/);
});

test('a mesma cobrança junta atos de outros dias e tratamentos novos, e deixa linhas de fora (ficam por cobrar); o documento sai com todas as linhas', async () => {
  const { mid, pid, ts } = await consulta({ precos: [50, 30] });
  const ontem = iso(new Date(Date.now() - 864e5));
  const antigo = (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Ato de ontem', preco: 25, iva: 0, estado: 'realizado', data: ontem })).id;
  const v = await ok('GET', `consultas/${mid}/cobranca`);
  assert.deepEqual(v.outros.map(l => [l.tratamento_id, l.total, l.data]), [[antigo, 25, ontem]]);
  // a linha de um tratamento novo, com o preço que o servidor vai usar (ainda não existe ato nenhum)
  const { linha } = await ok('GET', `pacientes/${pid}/cobranca?servico_id=${SV}&dente=36&medico_id=${MED2}`);
  assert.deepEqual([linha.descricao, linha.total, linha.maximo, linha.dente, linha.medico_nome, linha.tratamento_id], ['Consulta de avaliação', 40, 40, '36', 'Dr. Beta', null]);
  assert.equal((await ok('GET', `pacientes/${pid}/tratamentos`)).length, 3);
  assert.equal((await api('GET', `pacientes/${pid}/cobranca?servico_id=999999`)).status, 400);
  assert.equal((await api('GET', `pacientes/999999/cobranca?servico_id=${SV}`)).status, 404);
  assert.equal((await api('GET', `pacientes/${pid}/cobranca?servico_id=${SV}&dente=${'1'.repeat(21)}`)).status, 400);
  // cobra-se o 1.º ato da consulta (o 2.º fica de fora), o de ontem, um tratamento novo com dente e outro médico e outro novo acima da tabela
  const r = await ok('POST', `consultas/${mid}/cobrar`, { linhas: [{ tratamento_id: ts[0] }, { tratamento_id: antigo }, { novo: true, servico_id: SV, dente: '36', medico_id: MED2 },
    { novo: true, servico_id: SV23, valor: 130, motivo: 'Kit de manutenção' }], pagamentos: [{ mecanismo: 'NU', valor: 245 }] });
  const doc = r.documentos[0];
  assert.equal(r.estado, 'por_cobrar', 'a consulta continua com um ato por cobrar');
  assert.deepEqual(doc.linhas.map(l => [l.descricao, l.dente || null, l.total]), [['Ato 50', null, 50], ['Ato de ontem', null, 25], ['Consulta de avaliação', '36', 40], ['Branqueamento', null, 130]]);
  assert.equal(doc.total, 245); assert.deepEqual(doc.pagamentos.map(p => p.valor), [245]);
  assert.equal(await saldo(pid), 0);
  const atos = await ok('GET', `pacientes/${pid}/tratamentos`);
  assert.equal(atos.length, 5);
  const novo36 = atos.find(t => t.dente === '36'), novoKit = atos.find(t => t.descricao === 'Branqueamento');
  assert.deepEqual([novo36.estado, novo36.medico_id, novo36.marcacao_id, novo36.data, novo36.preco, novo36.documento_id], ['realizado', MED2, mid, HOJE, 40, doc.id]);
  assert.deepEqual([novoKit.medico_id, novoKit.preco_original, novoKit.ajuste_motivo, novoKit.documento_id], [MED, 100, 'Kit de manutenção', doc.id]);
  assert.equal(atos.find(t => t.id === ts[1]).documento_id, null, 'a linha tirada da cobrança não foi apagada: fica por cobrar');
  // o que ficou de fora cobra-se depois, sozinho
  const v2 = await ok('GET', `consultas/${mid}/cobranca`);
  assert.deepEqual([v2.linhas.map(l => l.tratamento_id), v2.total, v2.outros.length], [[ts[1]], 30, 0]);
  const r2_ = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 30 }] });
  assert.equal(r2_.estado, 'cobrada'); assert.equal(await saldo(pid), 0);
  // um pedido com um tratamento inválido não cria nada
  const x = await consulta({ precos: [10] });
  const mau = await cobrar(x.mid, { linhas: [{ tratamento_id: x.ts[0] }, { novo: true, servico_id: 999999 }], pagamentos: [{ mecanismo: 'NU', valor: 10 }] });
  assert.equal(mau.status, 400); assert.match(mau.body.erro, /Tratamento inválido/);
  assert.equal((await ok('GET', `pacientes/${x.pid}/tratamentos`)).length, 1); assert.equal(await estado(x.mid), 'por_cobrar');
  // atos da ficha (sem marcação): também se junta um tratamento novo, que fica nesse dia e sem marcação
  const y = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Sem Marcação Junta' })).id;
  const ty = (await ok('POST', 't/tratamentos', { paciente_id: y, medico_id: MED, servico_id: SV, descricao: 'Ato da ficha', preco: 20, iva: 0, estado: 'realizado', data: HOJE })).id;
  const ry = await ok('POST', `pacientes/${y}/cobrar?data=${HOJE}`, { linhas: [{ tratamento_id: ty }, { novo: true, servico_id: SV }], pagamentos: [{ mecanismo: 'NU', valor: 60 }] });
  assert.equal(ry.documentos[0].total, 60); assert.equal(ry.documentos[0].linhas.length, 2);
  const ny = (await ok('GET', `pacientes/${y}/tratamentos`)).find(t => t.id !== ty);
  assert.deepEqual([ny.marcacao_id, ny.data, ny.medico_id, !!ny.documento_id], [null, HOJE, MED, true]);
  // o médico de outro paciente não acrescenta tratamentos nem vê o preço
  assert.equal((await api('GET', `pacientes/${pid}/cobranca?servico_id=${SV}`, null, 'medB')).status, 403);
  assert.equal((await api('POST', `consultas/${mid}/cobrar`, { linhas: [{ novo: true, servico_id: SV }], pagamentos: [] }, 'medB')).status, 403);
});
