'use strict';
// Frente ENTIDADES (ronda 4): convenções (tabela de preços por entidade), aplicação ao ato e ao orçamento, autorizações, valores a receber,
// registos de qualidade e encomendas. Testes na superfície HTTP, em base temporária. Entidades com nomes claramente fictícios.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-conv-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin') {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck[quem] || '' }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck[quem] = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const nega = async (status, ...a) => { const r = await api(...a); assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const HOJE = iso(new Date()), dias = n => D.addDays(HOJE, n);

let MED, MED2, REST, COROA, CONS, ENT, ENT2, P, seq = 0;
const paciente = async (extra = {}) => (await ok('POST', 't/pacientes', { nome: `Paciente Fictício ${++seq}`, data_nasc: '1980-05-04', medico_id: MED, ...extra })).id;
const ato = (pid, sv, extra = {}, quem) => ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: sv.id, descricao: sv.nome, preco: sv.preco, iva: 0, estado: 'planeado', data: HOJE, ...extra }, quem);

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', ativo: 1 })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Beta', ativo: 1 })).id;
  REST = await ok('POST', 't/servicos', { codigo: 'REST', nome: 'Restauração', preco: 60, iva: 0, ativo: 1 });
  COROA = await ok('POST', 't/servicos', { codigo: 'COR', nome: 'Coroa cerâmica', preco: 450, iva: 0, ativo: 1 });
  CONS = await ok('POST', 't/servicos', { codigo: 'CON', nome: 'Consulta', preco: 30, iva: 0, ativo: 1 });
  for (const [login, perfil, medico_id] of [['medA', 'medico', MED], ['medB', 'medico', MED2], ['rec', 'rececao', null], ['assist', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await ok('POST', 'login', { login, password: 'provisoria1' }, login);
  }
  ENT = (await ok('POST', 't/entidades', { nome: 'Seguradora Fictícia (teste)', tipo: 'seguradora', telefone: '900000100', email: 'convencoes@example.com', observacoes: 'Só para testes', ativo: 1 })).id;
  ENT2 = (await ok('POST', 't/entidades', { nome: 'Plano Inventado (teste)', tipo: 'plano', ativo: 1 })).id;
  P = await paciente({ entidade_id: ENT, num_beneficiario: 'BF-001', seguro_validade: dias(200) });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- 1. entidade e tabela de preços ----------
test('entidade: tipo, contactos e observações gravam-se; a lista das convenções conta atos e pacientes', async () => {
  const r = await ok('GET', 'convencoes');
  const e = r.entidades.find(x => x.id === ENT);
  assert.deepEqual([e.tipo, e.tipo_nome, e.telefone, e.email, e.observacoes, e.n_atos, e.n_pacientes], ['seguradora', 'Seguradora', '900000100', 'convencoes@example.com', 'Só para testes', 0, 1]);
  assert.equal(r.entidades.find(x => x.id === ENT2).tipo_nome, 'Plano de saúde');
  assert.ok(r.tipos.some(([k]) => k === 'subsistema'));
});

test('tabela: só o administrador grava; valor ou percentagem; a parte do paciente é o resto', async () => {
  const linhas = [{ servico_id: REST.id, preco: 50, modo: 'valor', parte_entidade: 35, codigo: 'A-101', autorizacao: 0 },
    { servico_id: COROA.id, preco: 400, modo: 'pct', parte_entidade: 60, codigo: 'P-900', autorizacao: 1 }];
  for (const quem of ['rec', 'assist', 'medA']) await nega(403, 'PUT', `convencoes/${ENT}/precos`, { linhas }, quem);
  const r = await ok('PUT', `convencoes/${ENT}/precos`, { linhas });
  assert.deepEqual(r.precos.map(p => [p.servico_codigo, p.preco, p.modo, p.entidade_eur, p.paciente_eur, p.codigo, p.autorizacao]),
    [['COR', 400, 'pct', 240, 160, 'P-900', 1], ['REST', 50, 'valor', 35, 15, 'A-101', 0]]);
  // todos leem a tabela (precisam do preço para o propor)
  for (const quem of ['rec', 'assist', 'medA']) assert.equal((await ok('GET', `convencoes/${ENT}`, null, quem)).precos.length, 2);
  await nega(400, 'PUT', `convencoes/${ENT}/precos`, { linhas: [{ servico_id: REST.id, preco: 50, modo: 'valor', parte_entidade: 80 }] });
  await nega(400, 'PUT', `convencoes/${ENT}/precos`, { linhas: [{ servico_id: REST.id, preco: 50, modo: 'pct', parte_entidade: 120 }] });
  await nega(400, 'PUT', `convencoes/${ENT}/precos`, { linhas: [{ servico_id: 999999, preco: 50 }] });
  await nega(404, 'GET', 'convencoes/999999');
  // gravar outra vez a mesma linha altera-a (não duplica); remover tira-a
  await ok('PUT', `convencoes/${ENT2}/precos`, { linhas: [{ servico_id: CONS.id, preco: 20, parte_entidade: 5 }] });
  await ok('PUT', `convencoes/${ENT2}/precos`, { linhas: [{ servico_id: CONS.id, preco: 22, parte_entidade: 5 }] });
  assert.deepEqual((await ok('GET', `convencoes/${ENT2}`)).precos.map(p => p.preco), [22]);
  assert.equal((await ok('PUT', `convencoes/${ENT2}/precos`, { remover: [CONS.id] })).precos.length, 0);
});

test('importar CSV: reconhece o tratamento pelo código ou pelo nome, rejeita o que não conhece e diz porquê', async () => {
  const linhas = [{ codigo: 'CON', preco: '25,00', modo: 'valor', parte_paciente: '10', codigo_ato: 'C-1', autorizacao: 'não' },
    { tratamento: 'restauração', preco: '48', modo: 'percentagem', parte_entidade: '50', autorizacao: 'sim' },
    { codigo: 'NAOEXISTE', tratamento: 'Tratamento inventado', preco: '10' }, { codigo: 'COR', preco: 'abc' }];
  await nega(403, 'POST', `convencoes/${ENT2}/importar`, { linhas }, 'rec');
  const sim = await ok('POST', `convencoes/${ENT2}/importar`, { linhas, simular: true });
  assert.deepEqual([sim.importadas, sim.rejeitadas.length], [2, 2]);
  assert.equal((await ok('GET', `convencoes/${ENT2}`)).precos.length, 0, 'a simulação não grava');
  const r = await ok('POST', `convencoes/${ENT2}/importar`, { linhas });
  assert.deepEqual(r.rejeitadas.map(x => x.linha), [4, 5]);
  assert.match(r.rejeitadas[0].motivo, /não encontrado/);
  assert.deepEqual(r.precos.map(p => [p.servico_codigo, p.preco, p.modo, p.entidade_eur, p.paciente_eur, p.codigo, p.autorizacao]), [['CON', 25, 'valor', 15, 10, 'C-1', 0], ['REST', 48, 'pct', 24, 24, null, 1]]);
  await nega(400, 'POST', `convencoes/${ENT2}/importar`, { linhas: [] });
});

// ---------- 2. aplicação ----------
test('preço proposto: o paciente com entidade recebe o preço convencionado e a repartição; sem tabela, o preço da clínica', async () => {
  const pr = await ok('GET', `convencoes/preco?paciente_id=${P}`, null, 'medA');
  assert.equal(pr.entidade.nome, 'Seguradora Fictícia (teste)'); assert.equal(pr.valida, true);
  assert.deepEqual(pr.precos[REST.id], { preco: 50, entidade_eur: 35, paciente_eur: 15, codigo: 'A-101', autorizacao: 0, modo: 'valor', parte_entidade: 35 });
  // a interface manda o preço de tabela da clínica e o desconto geral da entidade: o servidor troca-os pelo convencionado
  const t = await ato(P, REST);
  assert.deepEqual([t.preco, t.desconto_pct, t.conv_entidade_id, t.conv_codigo, t.parte_entidade, t.parte_paciente], [50, 0, ENT, 'A-101', 35, 15]);
  // ato fora da tabela: fica como veio, sem repartição
  const c = await ato(P, CONS);
  assert.deepEqual([c.preco, c.conv_entidade_id, c.parte_entidade], [30, null, null]);
  // paciente particular: nada muda
  const part = await paciente();
  assert.deepEqual((({ preco, conv_entidade_id }) => [preco, conv_entidade_id])(await ato(part, REST)), [60, null]);
  assert.deepEqual((await ok('GET', `convencoes/preco?paciente_id=${part}`)).precos, {});
});

test('o preço pode sempre ser alterado à mão: a repartição acompanha-o e o significado de preco não muda', async () => {
  const t = await ato(P, REST, { preco: 44 }); // escrito à mão ao registar: respeita-se
  assert.deepEqual([t.preco, t.parte_entidade, t.parte_paciente], [44, 35, 9]);
  const a = await ok('PUT', `t/tratamentos/${t.id}`, { preco: 30 }); // abaixo da parte fixa: a entidade nunca paga mais do que o ato
  assert.deepEqual([a.preco, a.parte_entidade, a.parte_paciente], [30, 30, 0]);
  const pc = await ato(P, COROA);
  assert.deepEqual([pc.preco, pc.parte_entidade, pc.parte_paciente], [400, 240, 160]);
  const pc2 = await ok('PUT', `t/tratamentos/${pc.id}`, { preco: 500, desconto_pct: 10 });
  assert.deepEqual([pc2.preco, pc2.parte_entidade, pc2.parte_paciente], [500, 270, 180]);
  // o que a ficha lê traz as colunas novas
  const lista = await ok('GET', `pacientes/${P}/tratamentos`);
  assert.equal(lista.find(x => x.id === pc.id).parte_entidade, 270);
});

test('seguro fora da validade ou entidade desativada: não se aplica a convenção', async () => {
  const caducado = await paciente({ entidade_id: ENT, seguro_validade: dias(-1) });
  const pr = await ok('GET', `convencoes/preco?paciente_id=${caducado}`);
  assert.deepEqual([pr.valida, pr.motivo, pr.precos], [false, 'seguro fora da validade', {}]);
  assert.deepEqual((({ preco, conv_entidade_id }) => [preco, conv_entidade_id])(await ato(caducado, REST)), [60, null]);
  const p3 = await paciente({ entidade_id: ENT2 });
  await ok('PUT', `t/entidades/${ENT2}`, { ativo: 0 });
  assert.equal((await ok('GET', `convencoes/preco?paciente_id=${p3}`)).valida, false);
  await ok('PUT', `t/entidades/${ENT2}`, { ativo: 1 });
});

test('orçamento: cada linha fica com o que cabe a cada parte e o total mostra Paciente X · Entidade Y; aceitar leva a repartição para o plano', async () => {
  const p = await paciente({ entidade_id: ENT });
  const o = await ok('POST', 'orcamentos', { paciente_id: p, medico_id: MED, linhas: [{ servico_id: REST.id, descricao: 'Restauração', dente: '16', qtd: 2, preco: 50, iva: 0 },
    { servico_id: COROA.id, descricao: 'Coroa cerâmica', qtd: 1, preco: 400, iva: 0 }, { servico_id: CONS.id, descricao: 'Consulta', qtd: 1, preco: 30, iva: 0 }] });
  assert.deepEqual(o.linhas.map(l => [l.conv_entidade_id, l.parte_entidade, l.parte_paciente]), [[ENT, 35, 65], [ENT, 240, 160], [null, null, null]]);
  assert.deepEqual(o.convencao, { entidade_id: ENT, nome: 'Seguradora Fictícia (teste)', entidade: 275, paciente: 255 });
  assert.equal(o.total, 530, 'o total do orçamento é o de sempre');
  const lido = await ok('GET', `orcamentos/${o.id}`);
  assert.deepEqual(lido.linhas.map(l => l.parte_entidade), [35, 240, null]);
  // a coroa exige autorização: fica um pedido «por pedir» ligado ao orçamento (um só, mesmo gravando outra vez)
  await ok('PUT', `orcamentos/${o.id}`, { paciente_id: p, medico_id: MED, linhas: lido.linhas });
  const auts = (await ok('GET', `autorizacoes?paciente_id=${p}`)).rows;
  assert.deepEqual(auts.map(a => [a.orcamento_id, a.estado, a.descricao, a.valor]), [[o.id, 'por_pedir', 'Coroa cerâmica', 240]]);
  await ok('POST', `orcamentos/${o.id}/aceitar`);
  const plano = (await ok('GET', `pacientes/${p}/tratamentos`)).filter(t => t.orcamento_id === o.id);
  assert.deepEqual(plano.map(t => [t.descricao, t.parte_entidade, t.parte_paciente]).sort(), [['Consulta', null, null], ['Coroa cerâmica', 240, 160], ['Restauração', 35, 15], ['Restauração', 35, 15]]);
});

// ---------- 3. autorizações ----------
test('autorizações: nasce «por pedir» com o ato que a exige; pedida → aprovada com n.º (obrigatório) ou recusada; não se apaga, anula-se com motivo', async () => {
  const p = await paciente({ entidade_id: ENT });
  const t = await ato(p, COROA, {}, 'medA');
  let lista = (await ok('GET', `autorizacoes?paciente_id=${p}`)).rows;
  assert.deepEqual(lista.map(a => [a.tratamento_id, a.estado, a.estado_nome, a.pendente, a.entidade_nome, a.valor]), [[t.id, 'por_pedir', 'Por pedir', true, 'Seguradora Fictícia (teste)', 240]]);
  const id = lista[0].id;
  const pedida = await ok('PUT', `autorizacoes/${id}`, { estado: 'pedida' }, 'rec');
  assert.deepEqual([pedida.estado, pedida.pedida_em, pedida.respondida_em], ['pedida', HOJE, null]);
  await nega(400, 'PUT', `autorizacoes/${id}`, { estado: 'aprovada' });
  const apr = await ok('PUT', `autorizacoes/${id}`, { estado: 'aprovada', numero: 'AUT-2026-77', validade: dias(90) });
  assert.deepEqual([apr.estado, apr.numero, apr.respondida_em, apr.validade, apr.pendente], ['aprovada', 'AUT-2026-77', HOJE, dias(90), false]);
  assert.equal((await ok('GET', 'autorizacoes')).rows.some(a => a.id === id), false, 'já não está nas pendentes');
  assert.equal((await ok('GET', 'autorizacoes?estado=aprovada')).rows.some(a => a.id === id), true);
  // pedido feito à mão, para um orçamento ou só com descrição
  const m = await ok('POST', 'autorizacoes', { paciente_id: p, descricao: 'Tratamento ortodôntico', valor: 300, estado: 'pedida', pedida_em: dias(-3) }, 'assist');
  assert.deepEqual([m.estado, m.pedida_em, m.entidade_id], ['pedida', dias(-3), ENT]);
  const rec = await ok('PUT', `autorizacoes/${m.id}`, { estado: 'recusada', notas: 'Fora do plano' });
  assert.deepEqual([rec.estado, rec.respondida_em, rec.notas], ['recusada', HOJE, 'Fora do plano']);
  await nega(400, 'POST', 'autorizacoes', { paciente_id: p });
  await nega(400, 'POST', 'autorizacoes', { paciente_id: await paciente(), descricao: 'x' }); // sem entidade na ficha
  await nega(400, 'POST', `autorizacoes/${m.id}/anular`, {});
  const an = await ok('POST', `autorizacoes/${m.id}/anular`, { motivo: 'Pedido em duplicado' });
  assert.deepEqual([an.estado_nome, an.anulada_motivo], ['Anulada', 'Pedido em duplicado']);
  await nega(409, 'PUT', `autorizacoes/${m.id}`, { estado: 'pedida' });
  await nega(404, 'DELETE', `autorizacoes/${m.id}`);
  assert.ok(D.get('SELECT 1 FROM autorizacoes WHERE id=?', m.id), 'continua na base de dados');
});

test('autorizações: o médico só vê e mexe nas dos seus pacientes', async () => {
  const alheio = await paciente({ medico_id: MED2, entidade_id: ENT });
  const a = await ok('POST', 'autorizacoes', { paciente_id: alheio, descricao: 'Implante' });
  assert.equal((await ok('GET', 'autorizacoes', null, 'medA')).rows.some(x => x.paciente_id === alheio), false);
  assert.equal((await ok('GET', 'autorizacoes', null, 'medB')).rows.some(x => x.id === a.id), true);
  assert.equal((await ok('GET', 'autorizacoes', null, 'assist')).rows.some(x => x.id === a.id), true);
  for (const [m, url, corpo] of [['GET', `autorizacoes/${a.id}`], ['PUT', `autorizacoes/${a.id}`, { estado: 'pedida' }], ['POST', `autorizacoes/${a.id}/anular`, { motivo: 'x' }],
    ['POST', 'autorizacoes', { paciente_id: alheio, descricao: 'y' }], ['GET', `autorizacoes?paciente_id=${alheio}`], ['GET', `convencoes/preco?paciente_id=${alheio}`]])
    assert.equal((await api(m, url, corpo, 'medA')).status, 403, `${m} ${url}`);
});

// ---------- 4. valores a receber ----------
test('valores a receber: só os atos realizados com parte da entidade, por entidade e mês; marca-se à mão por faturar → faturado → recebido', async () => {
  const p = await paciente({ entidade_id: ENT, num_beneficiario: 'BF-777' });
  const feito = await ato(p, REST, { estado: 'realizado', dente: '26' });
  await ato(p, REST); // planeado: não conta
  await ato(p, CONS, { estado: 'realizado' }); // fora da tabela: não conta
  for (const quem of ['medA', 'assist']) { await nega(403, 'GET', 'convencoes/receber', null, quem); await nega(403, 'POST', 'convencoes/receber/estado', { ids: [feito.id], estado: 'faturado' }, quem); }
  const mes = HOJE.slice(0, 7);
  let r = await ok('GET', `convencoes/receber?entidade_id=${ENT}&mes=${mes}`, null, 'rec');
  const linha = r.rows.find(x => x.id === feito.id);
  assert.deepEqual([linha.paciente_numero > 0, linha.num_beneficiario, linha.codigo, linha.dente, linha.parte_entidade, linha.estado, linha.estado_nome], [true, 'BF-777', 'A-101', '26', 35, 'por_faturar', 'Por faturar']);
  assert.ok(r.rows.every(x => x.entidade_id === ENT && x.data.startsWith(mes)));
  const antes = r.resumo.find(x => x.entidade_id === ENT && x.mes === mes);
  assert.ok(antes.por_faturar >= 35 && antes.faturado === 0);
  const docs = D.get('SELECT COUNT(*)::int n FROM documentos').n;
  assert.deepEqual(await ok('POST', 'convencoes/receber/estado', { ids: [feito.id], estado: 'faturado', ref: 'Lote 12/2026' }, 'rec'), { ok: true, alterados: 1 });
  r = await ok('GET', `convencoes/receber?entidade_id=${ENT}&mes=${mes}&estado=faturado`);
  assert.deepEqual(r.rows.map(x => [x.id, x.estado, x.ref]), [[feito.id, 'faturado', 'Lote 12/2026']]);
  const depois = r.resumo.find(x => x.entidade_id === ENT && x.mes === mes);
  assert.deepEqual([depois.faturado, Math.round((antes.por_faturar - depois.por_faturar) * 100) / 100], [35, 35]);
  await ok('POST', 'convencoes/receber/estado', { ids: [feito.id], estado: 'recebido' });
  assert.equal((await ok('GET', `convencoes/receber?estado=recebido`)).rows[0].ref, 'Lote 12/2026', 'a referência mantém-se');
  assert.equal(D.get('SELECT COUNT(*)::int n FROM documentos').n, docs, 'não emite documentos fiscais');
  await nega(400, 'POST', 'convencoes/receber/estado', { ids: [feito.id], estado: 'pago' });
  await nega(400, 'POST', 'convencoes/receber/estado', { ids: [], estado: 'faturado' });
  // depois de faturado à entidade, mudar o preço do ato já não mexe na parte dela
  await ok('PUT', `t/tratamentos/${feito.id}`, { preco: 20 });
  assert.equal(D.get('SELECT parte_entidade FROM tratamentos WHERE id=?', feito.id).parte_entidade, 35);
  const pn = await ok('GET', 'admin');
  assert.ok(pn.convencoes.autorizacoes >= 1 && typeof pn.convencoes.por_faturar === 'number');
});

// ---------- 6. registos de qualidade ----------
let AUTOCLAVE, RX;
test('equipamentos: só o administrador os cria; o RX guarda o registo da prática e a validade; o que vence em 30 dias é alerta', async () => {
  await nega(403, 'POST', 'qualidade/equipamentos', { nome: 'Autoclave X' }, 'assist');
  await nega(400, 'POST', 'qualidade/equipamentos', { nome: '' });
  AUTOCLAVE = (await ok('POST', 'qualidade/equipamentos', { nome: 'Autoclave classe B (teste)', tipo: 'autoclave', marca: 'Marca Inventada', n_serie: 'SN-0001', local: 'Sala de esterilização' })).id;
  RX = (await ok('POST', 'qualidade/equipamentos', { nome: 'RX intraoral (teste)', tipo: 'rx', rx_registo_data: dias(-1800), rx_registo_validade: dias(20) })).id;
  const semReg = (await ok('POST', 'qualidade/equipamentos', { nome: 'Ortopantomógrafo (teste)', tipo: 'rx' })).id;
  await ok('POST', `qualidade/equipamentos/${AUTOCLAVE}/registos`, { tipo: 'manutencao', data: dias(-340), descricao: 'Revisão anual', executante: 'Assistência Técnica Fictícia', proxima: dias(25) }, 'assist');
  await ok('POST', `qualidade/equipamentos/${AUTOCLAVE}/registos`, { tipo: 'calibracao', data: dias(-400), proxima: dias(-35), resultado: 'Conforme' });
  await ok('POST', `qualidade/equipamentos/${RX}/registos`, { tipo: 'teste', data: dias(-10), descricao: 'Controlo de qualidade', proxima: dias(355) });
  await nega(400, 'POST', `qualidade/equipamentos/${RX}/registos`, { tipo: 'outra', data: HOJE });
  await nega(400, 'POST', `qualidade/equipamentos/${RX}/registos`, { tipo: 'teste', data: dias(2) });
  await nega(400, 'POST', `qualidade/equipamentos/${RX}/registos`, { tipo: 'teste', data: HOJE, proxima: dias(-2) });
  const r = await ok('GET', 'qualidade', null, 'assist');
  const al = r.alertas.map(a => [a.equipamento_id, a.que, a.dias, a.vencido, !!a.falta]);
  assert.deepEqual(al, [[semReg, 'Registo da prática de radiologia', null, false, true], [AUTOCLAVE, 'Calibração', -35, true, false], [RX, 'Registo da prática de radiologia', 20, false, false], [AUTOCLAVE, 'Manutenção', 25, false, false]]);
  const pn = (await ok('GET', 'admin')).qualidade;
  assert.deepEqual([pn.equipamentos, pn.vencidos, pn.a_vencer], [3, 2, 2]);
  // um registo novo com a próxima data mais à frente tira o alerta
  await ok('POST', `qualidade/equipamentos/${AUTOCLAVE}/registos`, { tipo: 'calibracao', data: HOJE, proxima: dias(365) });
  assert.equal((await ok('GET', 'qualidade')).alertas.some(a => a.que === 'Calibração'), false);
  await ok('PUT', `qualidade/equipamentos/${semReg}`, { nome: 'Ortopantomógrafo (teste)', tipo: 'rx', ativo: 0 });
  assert.equal((await ok('GET', 'qualidade')).alertas.some(a => a.equipamento_id === semReg), false, 'equipamento inativo não avisa');
});

test('ciclos de esterilização: indicadores, operador e n.º de ciclo; não conforme obriga a observações; nunca se apaga, anula-se com motivo', async () => {
  const c = await ok('POST', 'qualidade/ciclos', { data: `${HOJE} 09:15`, equipamento_id: AUTOCLAVE, numero_ciclo: '101', tipo: 'B 134 °C', ind_fisico: 'conforme', ind_quimico: 'conforme', ind_biologico: 'na' }, 'assist');
  assert.deepEqual([c.resultado, c.operador, c.equipamento_nome, c.data], ['conforme', 'assist', 'Autoclave classe B (teste)', `${HOJE} 09:15`]);
  await nega(409, 'POST', 'qualidade/ciclos', { data: `${HOJE} 10:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '101', ind_quimico: 'conforme' });
  await nega(400, 'POST', 'qualidade/ciclos', { data: `${HOJE} 10:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '102' }); // sem indicadores
  await nega(400, 'POST', 'qualidade/ciclos', { data: `${HOJE} 10:00`, numero_ciclo: '102', ind_quimico: 'conforme' }); // sem autoclave
  await nega(400, 'POST', 'qualidade/ciclos', { data: `${dias(3)} 10:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '102', ind_quimico: 'conforme' });
  await nega(400, 'POST', 'qualidade/ciclos', { data: `${HOJE} 10:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '102', ind_quimico: 'nao_conforme' });
  const nc = await ok('POST', 'qualidade/ciclos', { data: `${HOJE}T10:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '102', ind_quimico: 'nao_conforme', operador: 'Assistente Fictícia', observacoes: 'Carga reprocessada no ciclo seguinte' }, 'rec');
  assert.deepEqual([nc.resultado, nc.operador], ['nao_conforme', 'Assistente Fictícia']);
  const l = await ok('GET', `qualidade/ciclos?de=${HOJE}&ate=${HOJE}`, null, 'medA');
  assert.deepEqual(l.rows.map(x => x.numero_ciclo), ['102', '101']);
  assert.equal(l.seguinte[AUTOCLAVE], 103);
  assert.deepEqual(l.autoclaves.map(a => a.id), [AUTOCLAVE]);
  await nega(404, 'DELETE', `qualidade/ciclos/${c.id}`);
  await nega(403, 'POST', `qualidade/ciclos/${c.id}/anular`, { motivo: 'engano' }, 'rec'); // nem autor nem administrador
  await nega(400, 'POST', `qualidade/ciclos/${c.id}/anular`, {}, 'assist');
  const an = await ok('POST', `qualidade/ciclos/${c.id}/anular`, { motivo: 'Registado no autoclave errado' }, 'assist');
  assert.ok(an.anulado_em && an.anulado_motivo === 'Registado no autoclave errado');
  await nega(409, 'POST', `qualidade/ciclos/${c.id}/anular`, { motivo: 'outra vez' });
  assert.equal((await ok('GET', 'qualidade/ciclos')).rows.length, 2, 'o anulado continua na lista');
  await ok('POST', 'qualidade/ciclos', { data: `${HOJE} 11:00`, equipamento_id: AUTOCLAVE, numero_ciclo: '101', ind_quimico: 'conforme' }); // o n.º de um ciclo anulado fica livre
  assert.equal((await ok('GET', 'admin')).qualidade.nao_conformes_30d, 1);
  const regs = (await ok('GET', `qualidade/equipamentos/${AUTOCLAVE}/registos`)).registos;
  const anr = await ok('POST', `qualidade/registos/${regs[0].id}/anular`, { motivo: 'Data errada' });
  assert.equal(anr.anulado_motivo, 'Data errada');
  assert.equal((await ok('GET', `qualidade/equipamentos/${AUTOCLAVE}/registos`)).registos.length, regs.length);
});

// ---------- 8. encomendas e validades ----------
test('encomenda: dos artigos abaixo do mínimo → rascunho → enviada → receção, que dá entrada no stock com lote e validade', async () => {
  const arm = D.get('SELECT id FROM armazens ORDER BY id LIMIT 1').id;
  const luvas = (await ok('POST', 't/produtos', { codigo: 'LUV', nome: 'Luvas de nitrilo M (teste)', unidade: 'cx', stock_min: 5, stock_ideal: 12, preco_custo: 6.5, fornecedor: 'Fornecedor Fictício, Lda.', ativo: 1 })).id;
  const anest = (await ok('POST', 't/produtos', { codigo: 'ANE', nome: 'Anestésico (teste)', unidade: 'cx', stock_min: 2, stock_ideal: 4, preco_custo: 30, fornecedor: 'Fornecedor Fictício, Lda.', ativo: 1 })).id;
  await ok('POST', 't/movimentos_stock', { produto_id: luvas, armazem_id: arm, tipo: 'entrada', qtd: 2, lote: 'L1', validade: dias(30) });
  await ok('POST', 't/movimentos_stock', { produto_id: anest, armazem_id: arm, tipo: 'entrada', qtd: 3, lote: 'A1', validade: dias(400) });
  let r = await ok('GET', 'encomendas', null, 'assist');
  assert.deepEqual(r.sugestao.filter(s => [luvas, anest].includes(s.produto_id)).map(s => [s.produto_id, s.qtd, s.pedir]), [[luvas, 2, 10]]);
  await nega(400, 'POST', 'encomendas', { fornecedor: 'X', linhas: [] });
  const e = await ok('POST', 'encomendas', { fornecedor: 'Fornecedor Fictício, Lda.', notas: 'Entrega de manhã', linhas: [{ produto_id: luvas, qtd: 10 }, { produto_id: anest, qtd: 2 }] }, 'assist');
  assert.deepEqual([e.estado, e.numero, e.linhas.length], ['rascunho', 'ENC-0001', 2]);
  assert.equal((await ok('GET', 'encomendas')).sugestao.find(s => s.produto_id === luvas).pedir, 0, 'o que já vem a caminho não se pede outra vez');
  await nega(409, 'POST', `encomendas/${e.id}/receber`, {});
  const ed = await ok('PUT', `encomendas/${e.id}`, { fornecedor: 'Fornecedor Fictício, Lda.', linhas: [{ produto_id: luvas, qtd: 10 }] });
  assert.equal(ed.linhas.length, 1);
  assert.equal((await ok('POST', `encomendas/${e.id}/enviar`)).estado, 'enviada');
  await nega(409, 'PUT', `encomendas/${e.id}`, { linhas: [{ produto_id: luvas, qtd: 1 }] });
  const antes = (await ok('GET', 'stocks/existencias')).find(p => p.id === luvas).qtd;
  await nega(400, 'POST', `encomendas/${e.id}/receber`, { linhas: [{ id: ed.linhas[0].id, qtd_recebida: 8, validade: 'amanhã' }] });
  const rec = await ok('POST', `encomendas/${e.id}/receber`, { armazem_id: arm, linhas: [{ id: ed.linhas[0].id, qtd_recebida: 8, lote: 'L2026-09', validade: dias(700) }] }, 'rec');
  assert.deepEqual([rec.estado, rec.recebida_em, rec.linhas[0].qtd_recebida, rec.linhas[0].lote], ['recebida', HOJE, 8, 'L2026-09']);
  assert.equal((await ok('GET', 'stocks/existencias')).find(p => p.id === luvas).qtd, antes + 8);
  const mov = (await ok('GET', 'stocks/movimentos')).find(m => m.produto_id === luvas && m.lote === 'L2026-09');
  assert.deepEqual([mov.tipo, mov.qtd, mov.validade, mov.motivo], ['entrada', 8, dias(700), 'Encomenda ENC-0001 · Fornecedor Fictício, Lda.']);
  await nega(409, 'POST', `encomendas/${e.id}/receber`, {});
  await nega(409, 'POST', `encomendas/${e.id}/anular`, { motivo: 'x' });
  const e2 = await ok('POST', 'encomendas', { linhas: [{ produto_id: anest, qtd: 1 }] });
  await nega(400, 'POST', `encomendas/${e2.id}/anular`, {});
  assert.equal((await ok('POST', `encomendas/${e2.id}/anular`, { motivo: 'Já não é precisa' })).estado, 'anulada');
  await nega(404, 'GET', 'encomendas/999999');
  // validades a 60 dias: o lote L1 das luvas (30 dias), não o do anestésico (400)
  const v = await ok('GET', 'encomendas/validades', null, 'medA');
  assert.equal(v.dias, 60);
  assert.deepEqual(v.rows.filter(x => [luvas, anest].includes(x.produto_id)).map(x => [x.lote, x.dias, x.qtd]), [['L1', 30, 2]]);
});
