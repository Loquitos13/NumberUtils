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

let MED, MED2, SV, SV23, CONCL, EMCONS, hora = 0;
// consulta de hoje para um paciente novo, com os atos feitos indicados (preços)
async function consulta({ precos = [], entidade_id, nif, servico_id = null, nome = 'Paciente', medico_id = MED } = {}) {
  const pid = (await ok('POST', 't/pacientes', { nome: `${nome} ${hora}`, entidade_id, nif })).id;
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
  const pid = (await ok('POST', 't/pacientes', { nome: 'Atrasado' })).id;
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
  const pid = (await ok('POST', 't/pacientes', { nome: 'Antigo' })).id;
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
  assert.deepEqual(r.documentos, []); assert.equal(r.estado, 'cobrada');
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
  // nas comissões o adiantamento conta para esse médico, na data do recebimento
  const com = (await ok('GET', `listagens/comissoes?de=${HOJE}&ate=${HOJE}`)).rows.filter(x => x.paciente_nome.startsWith('Paciente') && x.descricao.startsWith('Adiantamento') && x.valor === 12);
  assert.deepEqual(com.map(x => x.medico_nome), ['Dr. Beta']);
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

test('S4: dois adiantamentos abatidos numa fatura — origem com o 1.º e todos nas notas; desconto gravado com 2 casas quando chega', async () => {
  const { mid, pid } = await consulta({ precos: [100] });
  const a = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 20, pagamentos: [{ mecanismo: 'NU', valor: 20 }] });
  const b = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 13.33, pagamentos: [{ mecanismo: 'NU', valor: 13.33 }] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 66.67 }] });
  const d = r.documentos[0];
  assert.equal(d.origem, a.numero);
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

test('adiantamento que cobre tudo: não há novo documento e a consulta fica cobrada', async () => {
  const { mid, pid } = await consulta({ precos: [30] });
  const ad = await ok('POST', `pacientes/${pid}/adiantamento`, { valor: 100, pagamentos: [{ mecanismo: 'NU', valor: 100 }] });
  const r = await ok('POST', `consultas/${mid}/cobrar`, {});
  assert.deepEqual(r.documentos, []); assert.equal(r.estado, 'cobrada');
  assert.equal((await ok('GET', `pacientes/${pid}/tratamentos`))[0].documento_id, ad.id);
  // restam 70 € para a próxima
  const mid2 = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${HOJE}T23:40`, fim: `${HOJE}T23:45`, forcar: true })).id;
  await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Outro', preco: 90, iva: 0, estado: 'realizado', data: HOJE, marcacao_id: mid2 });
  const c = await ok('GET', `consultas/${mid2}/cobranca`);
  assert.equal(c.abate, 70); assert.equal(c.a_pagar, 20);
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
