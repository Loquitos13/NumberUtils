'use strict';
// Correções da revisão da faturação certificada (fase 3): o que a emissão aceita tem de caber no SAF-T, tetos de valores e de tamanho,
// permissões do médico, adiantamentos já abatidos, snapshots do emitente e triggers das tabelas de apoio. Superfície HTTP, base temporária.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-fiscseg-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
// base "antiga": uma fatura por pagar emitida antes da certificação (fica como legado)
{
  const velha = new DatabaseSync(path.join(dir, 'clinica.db'));
  velha.exec(`CREATE TABLE documentos (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, numero TEXT, paciente_id INTEGER, entidade_id INTEGER, medico_id INTEGER,
      data TEXT, total_base REAL DEFAULT 0, total_iva REAL DEFAULT 0, total REAL DEFAULT 0, estado TEXT DEFAULT 'emitido', ref_documento_id INTEGER, notas TEXT,
      user_id INTEGER, criado_em TEXT DEFAULT (datetime('now','localtime')));
    INSERT INTO documentos (id, tipo, numero, paciente_id, data, total_base, total) VALUES (1, 'FT', 'FT 2025/7', 1, '2025-03-01', 40, 40);`);
  velha.close();
}
const { server } = require('../server');
const D = require('../db');
const F = require('../fiscal');

let base, cookie = '';
async function api(metodo, url, corpo, ck = cookie, headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck, ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const recusaM = async (status, ...a) => { const r = await api(...a); assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const recusa = (status, url, corpo, ck) => recusaM(status, 'POST', url, corpo, ck); // POST recusado
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hoje = () => iso(new Date());
const ha = dias => { const d = new Date(); d.setDate(d.getDate() - dias); return iso(d); };
const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
const doc = (tipo, paciente_id, linhas, extra = {}, ck = cookie) => ok('POST', 'documentos', { tipo, paciente_id, linhas, ...extra }, ck);
const paciente = async (nome, extra = {}) => (await ok('POST', 't/pacientes', { nome, ...extra })).id;
const saldo = async p => (await ok('GET', `pacientes/${p}/contacorrente`)).saldo;
async function entrar(login, perfil, extra = {}) {
  await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, ...extra });
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password: 'provisoria1' }) });
  const ck = r.headers.get('set-cookie').split(';')[0];
  await ok('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ck);
  return ck;
}

let pid, ckRec, ckMed, medico, pLeg, concluida, marcada;
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  await ok('PUT', 'fiscal/config', { fiscal_produtor_nif: '500000000', fiscal_produtor_nome: 'Produtor de Software, Lda' });
  pLeg = await paciente('Paciente Antigo'); // id 1: o dono da fatura legado
  assert.equal(pLeg, 1);
  medico = (await ok('POST', 't/medicos', { nome: 'Dra. Teste' })).id;
  pid = await paciente('Paciente Seguro', { medico_id: medico });
  ckRec = await entrar('rec', 'rececao');
  ckMed = await entrar('med', 'medico', { medico_id: medico });
  const est = (await ok('GET', 'lookups')).estados;
  concluida = est.find(e => e.nome === 'Concluída').id; marcada = est.find(e => e.nome === 'Marcada').id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- 1. o que a emissão aceita cabe no SAF-T ----------
test('recibo: o valor não pode passar das faturas escolhidas (o "por conta" acabou: recebe-se como adiantamento)', async () => {
  const p = await paciente('Sem Por Conta');
  const ft = await doc('FT', p, [L(20)]);
  const e = await recusa(400, 'recibos', { paciente_id: p, valor: 25, documento_ids: [ft.id] });
  assert.match(e.erro, /Receber adiantamento/);
  assert.match((await recusa(400, 'recibos', { paciente_id: p, valor: 5 })).erro, /Receber adiantamento/);
  assert.equal(await saldo(p), 20); // nada ficou registado
  const rg = await ok('POST', 'recibos', { paciente_id: p, valor: 20, documento_ids: [ft.id] });
  assert.deepEqual(rg.linhas.map(l => [l.ref_documento, l.total]), [[ft.numero, 20]]);
});

test('FISCAL.emitir recusa um recibo sem fatura de origem e descrições com menos de 2 caracteres', async () => {
  const p = await paciente('Regras Emitir');
  assert.throws(() => F.emitir({ tipo: 'RG', paciente_id: p, linhas: [{ descricao: 'Pagamento por conta', preco: 5 }], pagamentos: [{ valor: 5 }] }), { status: 400, message: /fatura/ });
  assert.throws(() => F.emitir({ tipo: 'RG', paciente_id: p, linhas: [{ descricao: 'Liquidação', preco: 5, ref_documento: 'FT INVENTADA/9' }], pagamentos: [{ valor: 5 }] }), { status: 400 });
  for (const descricao of ['X', ' \t.', '  a  ']) assert.match((await recusa(400, 'documentos', { tipo: 'FT', paciente_id: p, linhas: [L(10, { descricao })] })).erro, /2 caracteres/);
});

// ---------- 2. pagamento de documento legado ----------
test('pagar um documento anterior à certificação dá um recibo interno (legado), fora das séries e do SAF-T', async () => {
  const abertos = await ok('GET', `pacientes/${pLeg}/em-aberto`);
  assert.deepEqual(abertos.map(d => [d.numero, d.em_divida]), [['FT 2025/7', 40]]);
  const rc = await ok('POST', 'recibos', { paciente_id: pLeg, valor: 40, documento_ids: [1], metodo: 'Multibanco' });
  assert.equal(rc.legado, 1); assert.equal(rc.tipo, 'RC'); assert.equal(rc.hash, null); assert.equal(rc.atcud, null); assert.equal(rc.serie_id, null);
  assert.equal(rc.total, 40);
  assert.equal(await saldo(pLeg), 0);
  assert.deepEqual(await ok('GET', `pacientes/${pLeg}/em-aberto`), []);
  const v = await ok('GET', `saft/verificar?ano=${hoje().slice(0, 4)}`);
  assert.deepEqual(v.problemas.filter(x => x.nivel === 'erro'), []);
  assert.ok(!require('../saft').gerarSaft({ ano: hoje().slice(0, 4) }).toString('latin1').includes(rc.numero));
  assert.equal((await ok('POST', 'fiscal/verificar', {})).ok, true); // um documento sem série, mas legado: não é problema de integridade
  // não se mistura com faturas certificadas no mesmo recibo
  const ft = await doc('FT', pLeg, [L(10)]);
  D.run("INSERT INTO documentos (tipo, numero, paciente_id, data, total_base, total, legado) VALUES ('FT', 'FT 2025/8', 1, '2025-03-02', 15, 15, 1)");
  const outro = D.get("SELECT id FROM documentos WHERE numero='FT 2025/8'").id;
  assert.match((await recusa(400, 'recibos', { paciente_id: pLeg, valor: 25, documento_ids: [ft.id, outro] })).erro, /à parte/);
});

// ---------- 3. adiantamentos já abatidos ----------
test('adiantamento já abatido: a nota de crédito só vai até ao saldo por abater e a anulação pede primeiro a da fatura', async () => {
  const p = await paciente('Adiantado');
  const ad = await ok('POST', `pacientes/${p}/adiantamento`, { valor: 100 });
  const m = await ok('POST', 'marcacoes', { paciente_id: p, medico_id: medico, inicio: hoje() + 'T09:00', fim: hoje() + 'T09:30', estado_id: marcada, forcar: true });
  await ok('POST', 't/tratamentos', { paciente_id: p, descricao: 'Coroa', preco: 150, estado: 'realizado', data: hoje(), medico_id: medico, marcacao_id: m.id });
  const c = await ok('POST', `consultas/${m.id}/cobrar`, { pagamentos: [{ metodo: 'Numerário', valor: 50 }] });
  const fatura = c.documentos[0];
  assert.equal(fatura.total, 50); // 150 − 100 de adiantamento
  const nc = (valor) => api('POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ad.id, ref_motivo: 'devolucao', linhas: [{ descricao: 'Adiantamento por conta de tratamento', preco: valor, iva: 0 }] });
  const e = await nc(100);
  assert.equal(e.status, 400); assert.match(e.body.erro, /abatido/);
  const an = await recusa(409, `documentos/${ad.id}/anular`, { motivo: 'engano' });
  assert.ok(an.erro.includes(`Anule primeiro a fatura ${fatura.numero}`), an.erro);
  // anulada a fatura que o abateu, o adiantamento volta a estar por inteiro por abater
  await ok('POST', `documentos/${fatura.id}/anular`, { motivo: 'engano' });
  assert.equal((await nc(100)).status, 200);
});

// ---------- 4. tetos ----------
test('valores sem teto, linhas a mais e textos enormes são recusados na emissão e nos orçamentos', async () => {
  const p = pid, r = corpo => recusa(400, 'documentos', { tipo: 'FT', paciente_id: p, ...corpo });
  assert.match((await r({ linhas: [L(1e300)] })).erro, /1 000 000/);
  assert.match((await r({ linhas: [L(1000001)] })).erro, /1 000 000/);
  assert.match((await r({ linhas: [L(1e6, { qtd: 11 })] })).erro, /10 000 000/);
  assert.equal((await api('POST', 'documentos', { tipo: 'FT', paciente_id: p, linhas: [L('abc')] })).status, 400);
  assert.match((await r({ linhas: Array.from({ length: 201 }, () => L(1)) })).erro, /200 linhas/);
  assert.match((await r({ linhas: [L(1, { descricao: 'd'.repeat(201) })] })).erro, /200 caracteres/);
  assert.match((await r({ linhas: [L(1)], notas: 'n'.repeat(1001) })).erro, /1000 caracteres/);
  await r({ linhas: [L(1, { dente: '1'.repeat(21) })] }); await r({ linhas: [L(1)], origem: 'o'.repeat(61) });
  assert.equal((await api('POST', 'documentos', { tipo: 'FT', paciente_id: p, linhas: [L(1, { iva_id: { a: 1 } })] })).status, 400); // nunca 500
  // os limites exatos passam
  const d = await doc('FT', p, Array.from({ length: 200 }, () => L(1, { descricao: 'd'.repeat(200) })), { notas: 'n'.repeat(1000) });
  assert.equal(d.total, 200);
  await ok('POST', `documentos/${d.id}/anular`, { motivo: 'teste de limites' });
  // orçamentos (rascunho): as mesmas regras
  const o = corpo => recusa(400, 'orcamentos', { paciente_id: p, ...corpo });
  assert.match((await o({ linhas: [L(1e300)] })).erro, /1 000 000/);
  assert.match((await o({ linhas: Array.from({ length: 201 }, () => L(1)) })).erro, /200 linhas/);
  assert.match((await o({ linhas: [L(1, { descricao: 'd'.repeat(201) })] })).erro, /200 caracteres/);
  assert.match((await o({ linhas: [L(1)], notas: 'n'.repeat(1001) })).erro, /1000 caracteres/);
  // séries: número inicial
  for (const num_inicial of [1e300, 1e9 + 1, 2 ** 53, 1.5]) await recusa(400, 'fiscal/series', { tipo_doc: 'FT', identificador: 'TETO', num_inicial });
});

// ---------- 5. datas ----------
test('data da prestação e validade do orçamento têm de ser datas reais (AAAA-MM-DD)', async () => {
  for (const data_prestacao of ['<img src=x onerror=alert(1)>', '2026-02-30', '26-01-01', '2026-1-1']) {
    assert.match((await recusa(400, 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(10)], data_prestacao })).erro, /prestação/);
  }
  for (const validade of ['"><script>', '2026-13-01']) assert.match((await recusa(400, 'orcamentos', { paciente_id: pid, linhas: [L(10)], validade })).erro, /[Vv]alidade/);
  const o = await ok('POST', 'orcamentos', { paciente_id: pid, linhas: [L(10)], validade: '2030-01-31' });
  assert.equal(o.validade, '2030-01-31');
});

// ---------- 6. IVA ----------
test('a taxa de IVA tem de existir ativa na tabela; com serviço usa-se o IVA do serviço', async () => {
  assert.match((await recusa(400, 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(10, { iva: 7 })] })).erro, /tabela de IVA/);
  const ivas = await ok('GET', 't/ivas'), nor = ivas.find(v => v.taxa === 23 && v.regiao === 'PT');
  const inativa = (await ok('POST', 't/ivas', { taxa: 17, descricao: 'Antiga', regiao: 'PT', codigo: 'NOR', ativo: 0 })).id;
  await recusa(400, 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(10, { iva: 17 })] });
  await recusa(400, 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(10, { iva_id: inativa })] });
  await recusa(400, 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [L(10, { iva_id: 99999 })] });
  // serviço a 23 %: o cliente não o consegue faturar como isento
  const s = (await ok('POST', 't/servicos', { codigo: 'ESC1', nome: 'Escova elétrica', preco: 100, iva: 23, iva_id: nor.id })).id;
  const d = await doc('FT', pid, [{ descricao: 'Escova elétrica', servico_id: s, preco: 100, iva: 0 }]);
  assert.equal(d.total, 123); assert.equal(d.linhas[0].iva, 23); assert.equal(d.linhas[0].iva_codigo, 'NOR');
});

// ---------- 7. permissões ----------
test('o médico não anula documentos nem emite notas de crédito ou de débito (403); a receção sim', async () => {
  const ft = await doc('FT', pid, [L(30)]);
  const nc = { tipo: 'NC', paciente_id: pid, ref_documento_id: ft.id, linhas: [L(5)] };
  assert.match((await recusa(403, 'documentos', nc, ckMed)).erro, /receção/);
  await recusa(403, 'documentos', { ...nc, tipo: 'ND' }, ckMed);
  assert.match((await recusa(403, `documentos/${ft.id}/anular`, { motivo: 'engano' }, ckMed)).erro, /receção/);
  const o = await ok('POST', 'orcamentos', { paciente_id: pid, linhas: [L(10)] });
  await ok('POST', `orcamentos/${o.id}/emitir`, {});
  await recusa(403, `orcamentos/${o.id}/anular`, { motivo: 'engano' }, ckMed);
  await ok('POST', 'documentos', nc, ckRec);
  await ok('POST', `orcamentos/${o.id}/anular`, { motivo: 'engano' }, ckRec);
  const outra = await doc('FT', pid, [L(1)], {}, ckMed); // o médico continua a poder faturar
  await ok('POST', `documentos/${outra.id}/anular`, { motivo: 'engano' }, ckRec);
});

test('marcação com fecho clínico, "sem cobrança" ou atos feitos não se apaga (409); só o administrador', async () => {
  const nova = async h => (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: medico, inicio: `${hoje()}T${h}:00`, fim: `${hoje()}T${h}:30`, estado_id: marcada, forcar: true })).id;
  const comAto = await nova('10'), fechada = await nova('11'), semCob = await nova('12'), limpa = await nova('13');
  await ok('POST', 't/tratamentos', { paciente_id: pid, descricao: 'Extração', preco: 40, estado: 'realizado', data: hoje(), marcacao_id: comAto });
  assert.equal((await recusaM(409, 'PUT', `marcacoes/${fechada}`, { estado_id: concluida }, ckMed)).codigo, 'por_cobrar'); // fica com fecho clínico
  await ok('POST', `consultas/${semCob}/cobrar`, { sem_cobranca: 'Só veio mostrar o aparelho' }, ckRec);
  for (const id of [comAto, fechada, semCob]) {
    assert.match((await recusaM(409, 'DELETE', `marcacoes/${id}`, null, ckRec)).erro, /administrador/);
    await recusaM(409, 'DELETE', `marcacoes/${id}`, null, ckMed);
  }
  await ok('DELETE', `marcacoes/${limpa}`, null, ckRec);
  await ok('DELETE', `marcacoes/${fechada}`); // admin
});

// ---------- 8. NC por linha, estado na criação, edição + Concluída ----------
test('nota de crédito: quando a origem tem atos, cada linha diz que ato credita (sem isso fugia ao limite por linha)', async () => {
  const p = await paciente('NC por linha');
  const [a, b] = await Promise.all(['Ato A', 'Ato B'].map(async descricao => (await ok('POST', 't/tratamentos', { paciente_id: p, descricao, preco: 50, estado: 'realizado', data: hoje() })).id));
  const ft = await doc('FT', p, [{ tratamento_id: a, descricao: 'Ato A', preco: 50, iva: 0 }, { tratamento_id: b, descricao: 'Ato B', preco: 50, iva: 0 }]);
  const nc = linhas => api('POST', 'documentos', { tipo: 'NC', paciente_id: p, ref_documento_id: ft.id, linhas });
  assert.equal((await nc([{ tratamento_id: a, descricao: 'Ato A', preco: 50, iva: 0 }])).status, 200);
  const e = await nc([{ descricao: 'Ato A', preco: 50, iva: 0 }]); // sem tratamento_id: creditava o Ato A segunda vez
  assert.equal(e.status, 400); assert.match(e.body.erro, /ato/i);
  assert.equal((await nc([{ tratamento_id: a, descricao: 'Ato A', preco: 1, iva: 0 }])).status, 400);
  assert.equal((await nc([{ tratamento_id: b, descricao: 'Ato B', preco: 50, iva: 0 }])).status, 200);
});

test('criar uma marcação já "Concluída" passa pela cobrança: fica por cobrar e devolve 409 com o id', async () => {
  const r = await recusa(409, 'marcacoes', { paciente_id: pid, medico_id: medico, inicio: hoje() + 'T15:00', fim: hoje() + 'T15:30', estado_id: concluida, notas: 'veio sem marcar', forcar: true });
  assert.equal(r.codigo, 'por_cobrar'); assert.ok(r.marcacao_id);
  const m = await ok('GET', `marcacoes/${r.marcacao_id}`);
  assert.notEqual(m.estado_id, concluida); assert.equal(m.notas, 'veio sem marcar'); assert.ok(m.fecho_clinico); assert.equal(m.cobranca.estado, 'por_cobrar');
});

test('editar a marcação e pô-la "Concluída" por cobrar: a edição fica gravada e só depois vem o 409', async () => {
  const m = await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: medico, inicio: hoje() + 'T16:00', fim: hoje() + 'T16:30', estado_id: marcada, forcar: true });
  const r = await recusaM(409, 'PUT', `marcacoes/${m.id}`, { estado_id: concluida, notas: 'trouxe o RX', fim: hoje() + 'T16:45', forcar: true });
  assert.equal(r.codigo, 'por_cobrar');
  const d = await ok('GET', `marcacoes/${m.id}`);
  assert.equal(d.notas, 'trouxe o RX'); assert.equal(d.fim, hoje() + 'T16:45'); assert.equal(d.estado_id, marcada); assert.ok(d.fecho_clinico);
});

test('num ato faturado a marcação não se troca (só as notas se editam)', async () => {
  const p = await paciente('Ato Faturado');
  const t = (await ok('POST', 't/tratamentos', { paciente_id: p, descricao: 'Selante', preco: 25, estado: 'realizado', data: hoje() })).id;
  await doc('FT', p, [{ tratamento_id: t, descricao: 'Selante', preco: 25, iva: 0 }]);
  await recusaM(409, 'PUT', `t/tratamentos/${t}`, { marcacao_id: null });
  await ok('PUT', `t/tratamentos/${t}`, { notas: 'correu bem' });
});

// ---------- 10. snapshots ----------
test('o documento guarda o emitente e a região do IVA à data da emissão; o NIF da clínica não muda com documentos emitidos', async () => {
  const ivas = await ok('GET', 't/ivas'), acores = ivas.find(v => v.regiao === 'PT-AC' && v.taxa === 16);
  const d = await doc('FT', pid, [L(10), { descricao: 'Escova', preco: 10, iva_id: acores.id }], { medico_id: medico });
  const em = JSON.parse(d.emitente);
  assert.equal(em.clinica_nif, '500000000'); assert.equal(em.clinica_nome, 'OralSaúde — Clínica de Saúde Oral'); assert.equal(em.medico_nome, 'Dra. Teste');
  assert.deepEqual(Object.keys(em).sort(), ['clinica_capital', 'clinica_cp', 'clinica_crc', 'clinica_email', 'clinica_ers', 'clinica_morada', 'clinica_nif', 'clinica_nome', 'clinica_telefone', 'medico_nome']);
  assert.deepEqual(d.linhas.map(l => l.regiao), ['PT', 'PT-AC']);
  // mudar a clínica e a tabela de IVA depois não mexe no que ficou gravado, e os triggers não deixam alterar
  await ok('PUT', 'config', { clinica_nome: 'Outro Nome, Lda' });
  await ok('PUT', `t/ivas/${acores.id}`, { regiao: 'PT-MA' });
  assert.equal(JSON.parse((await ok('GET', `documentos/${d.id}`)).emitente).clinica_nome, 'OralSaúde — Clínica de Saúde Oral');
  const linha = require('../saft').gerarSaft({ ano: hoje().slice(0, 4), mes: hoje().slice(5, 7) }).toString('latin1').split('<Line>').find(b => b.includes('<Description>Escova</Description>'));
  assert.ok(linha.includes('<TaxCountryRegion>PT-AC</TaxCountryRegion>'), linha); // o SAF-T lê a região da linha, não da tabela de hoje
  assert.throws(() => D.run("UPDATE documentos SET emitente='{}' WHERE id=?", d.id), /não pode ser alterado/);
  assert.throws(() => D.run("UPDATE documento_linhas SET regiao='PT' WHERE documento_id=?", d.id), /não pode ser alterado/);
  assert.match((await recusaM(409, 'PUT', 'config', { clinica_nif: '501442600' })).erro, /NIF/);
  await ok('PUT', 'config', { clinica_nif: '500000000', clinica_nome: 'OralSaúde — Clínica de Saúde Oral' }); // o mesmo NIF passa
  await ok('PUT', `t/ivas/${acores.id}`, { regiao: 'PT-AC' });
});

// ---------- 12. triggers das tabelas de apoio ----------
test('pagamentos, séries e registo fiscal não se alteram por fora da aplicação', async () => {
  const p = await paciente('Triggers');
  const fr = await doc('FR', p, [L(10)]);
  const pg = D.get('SELECT * FROM pagamentos WHERE recibo_id=?', fr.id);
  assert.throws(() => D.run('DELETE FROM pagamentos WHERE id=?', pg.id), /pagamento/i);
  assert.throws(() => D.run('UPDATE pagamentos SET valor=1 WHERE id=?', pg.id), /pagamento/i);
  assert.throws(() => D.run('UPDATE pagamentos SET documento_id=NULL WHERE id=?', pg.id), /pagamento/i);
  await ok('POST', `documentos/${fr.id}/anular`, { motivo: 'teste' }); // ativo → anulado passa
  assert.equal(D.get('SELECT estado FROM pagamentos WHERE id=?', pg.id).estado, 'anulado');
  assert.throws(() => D.run("UPDATE pagamentos SET estado='ativo' WHERE id=?", pg.id), /pagamento/i);
  const s = D.get('SELECT * FROM series_fiscais WHERE id=?', fr.serie_id);
  assert.throws(() => D.run('UPDATE series_fiscais SET ultimo=ultimo-1 WHERE id=?', s.id), /série/i);
  assert.throws(() => D.run("UPDATE series_fiscais SET codigo_validacao='BCDFGHJK' WHERE id=?", s.id), /série/i);
  const ev = D.get('SELECT id FROM fiscal_eventos ORDER BY id LIMIT 1').id;
  assert.throws(() => D.run("UPDATE fiscal_eventos SET detalhe='x' WHERE id=?", ev), /registo/i);
  assert.throws(() => D.run('DELETE FROM fiscal_eventos WHERE id=?', ev), /registo/i);
  // abates de adiantamento: só inserções (desfazer = linha simétrica)
  const ab = Number(D.run('INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) VALUES (?,?,?,?)', fr.id, null, 1, 1).lastInsertRowid);
  assert.throws(() => D.run('UPDATE adiantamento_abates SET valor=0 WHERE id=?', ab), /abate/i);
  assert.throws(() => D.run('DELETE FROM adiantamento_abates WHERE id=?', ab), /abate/i);
  D.run('INSERT INTO adiantamento_abates (adiantamento_id, documento_id, tratamento_id, valor) VALUES (?,?,?,?)', fr.id, null, 1, -1);
  // índices pedidos
  const idx = D.all("SELECT tbl_name t, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").map(i => i.sql.replace(/\s+/g, ' '));
  for (const alvo of ['tratamentos(marcacao_id)', 'tratamentos(documento_id)', 'documentos(origem)']) assert.ok(idx.some(sql => sql.includes(alvo)), alvo);
});

// ---------- 14. datas retroativas, rotas e origem ----------
test('quem não é administrador só emite com data até 7 dias atrás', async () => {
  const p = await paciente('Retroativo');
  await doc('PF', p, [L(5)], { data: ha(9) }); // o administrador pode (ex.: recuperar faturação de uma avaria)
  assert.match((await recusa(400, 'documentos', { tipo: 'PF', paciente_id: p, linhas: [L(5)], data: ha(8) }, ckRec)).erro, /7 dias/);
  await doc('PF', p, [L(5)], { data: ha(7) }, ckRec);
});

test('/api/t/constructor e /api/t/__proto__ são 404 e não 500', async () => {
  for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) await recusaM(404, 'GET', `t/${t}`);
  for (const t of ['constructor', '__proto__']) assert.equal((await api('POST', `t/${t}`, { nome: 'x' })).status, 404);
});

test('X-Forwarded-Host só conta com TRUST_PROXY=1: sem ele, a origem compara-se com o Host', async () => {
  const r = await api('POST', 'notas', { texto: 'a' }, ckRec, { Origin: 'https://clinica.exemplo', 'X-Forwarded-Host': 'clinica.exemplo' });
  assert.equal(r.status, 403);
});

// ---------- 15. listas únicas ----------
test('os lookups trazem os meios de pagamento e os motivos da nota de crédito (uma só lista, a do núcleo fiscal)', async () => {
  const l = await ok('GET', 'lookups');
  assert.deepEqual(l.meios_pagamento, ['Numerário', 'Multibanco', 'Cartão de crédito', 'Transferência', 'Cheque', 'Referência MB', 'MB WAY', 'Cheque-dentista', 'Outro']);
  assert.deepEqual(l.motivos_nc, [['devolucao', 'Devolução'], ['desconto', 'Desconto posterior'], ['rescisao', 'Rescisão'], ['outro', 'Outro motivo']]);
  assert.equal(typeof F.r2, 'function'); assert.equal(F.hoje(), hoje()); assert.ok(F.COD_SAFT.includes('NU')); assert.equal(F.MOTIVOS_NC.devolucao, 'Devolução');
});

test('preparação: o e-mail do documento diz que não tem validade fiscal e leva o documento em anexo .html', async () => {
  const COM = require('../comunicacao');
  const p = await paciente('Com Email', { email: 'p@exemplo.pt' });
  const d = await doc('FR', p, [L(10)]);
  const enviados = []; const orig = COM.enviarEmail; COM.enviarEmail = async (cfg, m) => { enviados.push(m); };
  try { await ok('POST', `documentos/${d.id}/email`, { mensagem: 'Segue <b>o</b> documento' }); } finally { COM.enviarEmail = orig; }
  const m = enviados[0];
  assert.ok(m.assunto.startsWith('[PREPARAÇÃO — sem validade fiscal] '), m.assunto);
  assert.equal(m.anexos.length, 1); assert.match(m.anexos[0].nome, /^FR[ _-].*\.html$/); assert.equal(m.anexos[0].tipo, 'text/html; charset=utf-8');
  assert.ok(String(m.anexos[0].conteudo).includes(d.numero));
  assert.ok(m.html.includes('Segue &lt;b&gt;o&lt;/b&gt; documento')); assert.ok(m.html.includes('em anexo')); assert.ok(!m.html.includes('<svg'));
});
