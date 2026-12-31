'use strict';
// Cheque-dentista (docs/cheque-dentista.md): registar → ligar atos → cobrar → faturado → pago. Testes na superfície HTTP, em base temporária.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-cheque-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.CRON_SECRET = 'segredo-do-cron-de-teste';
const { server } = require('../server');
const D = require('../db');
const { repartir, valorOmissao, cfg } = require('../cheque');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin') {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck[quem] || '' }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck[quem] = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const HOJE = iso(new Date()), dias = n => D.addDays(HOJE, n);

let MED, MED2, SV, ENT, seq = 0, hora = 0;
const NIF_ULS = '501442600'; // um NIF válido qualquer, só para o teste (a aplicação nunca traz um NIF preenchido)
async function paciente(extra = {}) { return (await ok('POST', 't/pacientes', { nome: `Criança ${++seq}`, data_nasc: '2016-05-04', ...extra })).id; }
const ato = async (pid, preco, extra = {}) => (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Ato ' + preco, preco, iva: 0, estado: 'realizado', data: HOJE, ...extra })).id;
const cheque = async (pid, extra = {}, quem) => ok('POST', 'cheques', { paciente_id: pid, numero: 'CD' + String(++seq).padStart(6, '0'), validade: dias(60), ...extra }, quem);
async function consulta(pid, precos) {
  const h = String(hora % 24).padStart(2, '0'); hora++;
  const mid = (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${HOJE}T${h}:00`, fim: `${HOJE}T${h}:04`, forcar: true })).id;
  const ts = []; for (const p of precos) ts.push(await ato(pid, p, { marcacao_id: mid }));
  return { mid, ts };
}
const entidade = nif => ok('PUT', 't/entidades/' + ENT, { nif });
const um = id => ok('GET', 'cheques/' + id);

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', comissao_pct: 50, ativo: 1 })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Beta', ativo: 1 })).id;
  SV = (await ok('POST', 't/servicos', { codigo: 'REST', nome: 'Restauração', preco: 60, iva: 0, ativo: 1 })).id;
  for (const [login, perfil, medico_id] of [['medA', 'medico', MED], ['medB', 'medico', MED2], ['rec', 'rececao', null], ['assist', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await ok('POST', 'login', { login, password: 'provisoria1' }, login);
  }
  ENT = (await ok('GET', 'cheques')).entidade.id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a entidade pagadora nasce sem NIF e os valores por omissão são os do Diário da República', async () => {
  const r = await ok('GET', 'cheques');
  assert.equal(r.entidade.nome, 'SNS — cheque-dentista'); assert.equal(r.entidade.nif, ''); assert.equal(r.entidade.configurada, false);
  assert.deepEqual(r.config.tipos, [['crianca_jovem', 'Crianças e jovens']]);
  assert.equal(r.config.valor, 45); assert.equal(r.config.alerta_dias, 30);
  // cheque inicial a 40 € só a partir de 2027-01-01 (Portaria 123/2026/1); os outros, e os de antes, 45 €
  const c = cfg();
  assert.equal(valorOmissao(c, '2026-12-20', 1), 45); assert.equal(valorOmissao(c, '2027-01-02', 1), 40); assert.equal(valorOmissao(c, '2027-01-02', 2), 45);
});

test('repartir: o valor do cheque pelos atos na proporção da tabela, ao cêntimo; sem preço, em partes iguais', () => {
  assert.deepEqual(repartir(45, [{ tabela: 60 }, { tabela: 30 }]), [30, 15]);
  assert.deepEqual(repartir(45, [{ tabela: 10 }, { tabela: 10 }, { tabela: 10 }]), [15, 15, 15]);
  const p = repartir(40, [{ tabela: 1 }, { tabela: 1 }, { tabela: 1 }]);
  assert.deepEqual(p, [13.33, 13.33, 13.34]);
  assert.deepEqual(repartir(45, [{ tabela: 0 }, { tabela: 80 }]), [22.5, 22.5]);
});

test('ciclo completo: registar → ligar atos → cobrar com cheque → faturado → pago; o paciente não paga nem fica por cobrar', async () => {
  await entidade(NIF_ULS);
  const pid = await paciente();
  const c = await cheque(pid, {}, 'rec');
  assert.equal(c.estado, 'por_utilizar'); assert.equal(c.valor, 45); assert.equal(c.tipo, 'crianca_jovem'); assert.equal(c.alerta, false);
  const { mid, ts } = await consulta(pid, [60, 30]);
  const antes = await ok('GET', `consultas/${mid}/cobranca`);
  assert.equal(antes.estado, 'por_cobrar'); assert.equal(antes.total, 90);
  assert.deepEqual(antes.cheques.map(x => x.numero), [c.numero]);
  assert.ok((await ok('GET', 'cobranca/pendentes')).some(x => x.paciente_id === pid));

  const r = await ok('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id }, 'rec');
  assert.equal(r.estado, 'cheque');
  assert.deepEqual(r.documentos.map(d => [d.tipo, d.total, d.cliente_nome, d.cliente_nif, d.paciente_id]), [['FT', 45, 'SNS — cheque-dentista', NIF_ULS, null]]);
  // fatura-se o valor do cheque (45 €), não o da tabela (90 €): uma linha por ato, isenta pelo art. 9.º
  assert.deepEqual(r.documentos[0].linhas.map(l => [l.tratamento_id, l.total, l.isencao_cod]), [[ts[0], 30, 'M07'], [ts[1], 15, 'M07']]);
  assert.match(r.documentos[0].notas, new RegExp(`Cheque-dentista n.º ${c.numero}`));
  assert.equal(r.cheque.estado, 'faturado'); assert.equal(r.cheque.documento_numero, r.documentos[0].numero);
  // o paciente: conta corrente a zero, nada por cobrar, consulta concluída
  const cc = await ok('GET', `pacientes/${pid}/contacorrente`);
  assert.equal(cc.saldo, 0); assert.equal(cc.movimentos.length, 0);
  assert.ok(!(await ok('GET', 'cobranca/pendentes')).some(x => x.paciente_id === pid));
  assert.ok(!(await ok('GET', 'listagens/pendentes')).rows.some(x => x.nome === `Criança ${seq - 1}`));
  assert.equal((await ok('GET', 'marcacoes/' + mid)).estado_nome, 'Concluída');
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).linhas.length, 0);
  // comissões e produção do médico: pelo valor do cheque
  const com = (await ok('GET', `listagens/comissoes?de=${HOJE}&ate=${HOJE}`)).rows.filter(x => x.numero === r.documentos[0].numero);
  assert.deepEqual(com.map(x => [x.medico_nome, x.valor, x.comissao]), [['Dra. Alfa', 30, 15], ['Dra. Alfa', 15, 7.5]]);
  const prod = (await ok('GET', `listagens/producao?de=${HOJE}&ate=${HOJE}`)).rows.filter(x => x.documento === r.documentos[0].numero);
  assert.deepEqual(prod.map(x => x.valor).sort((a, b) => a - b), [15, 30]);
  // um ato do cheque faturado já não se altera nem apaga
  assert.equal((await api('PUT', 't/tratamentos/' + ts[0], { preco: 1 })).status, 409);
  assert.equal((await api('DELETE', 't/tratamentos/' + ts[0])).status, 409);

  // o SNS pagou: sai o recibo (RG) à entidade pela data e meio indicados; a fatura fica saldada
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'pago', data: dias(1) })).status, 400);
  const pago = await ok('POST', `cheques/${c.id}/estado`, { estado: 'pago', data: HOJE }, 'rec');
  assert.equal(pago.estado, 'pago'); assert.equal(pago.pago_em, HOJE); assert.equal(pago.pago_metodo, 'Transferência');
  assert.match(pago.recibo_numero, /^RG /);
  const lista = await ok('GET', `cheques?paciente_id=${pid}`);
  assert.equal(lista.totais.recebido, 45); assert.equal(lista.rows[0].atos.length, 2);
  // histórico no log
  const log = D.all("SELECT detalhe FROM logs WHERE acao='cheque-dentista' AND detalhe LIKE ? ORDER BY id", `n.º ${c.numero}:%`).map(l => l.detalhe).join('\n');
  for (const t of ['registado', 'Por utilizar → Em tratamento', '→ Faturado', 'Faturado → Pago']) assert.match(log, new RegExp(t));
});

test('entidade por configurar (sem NIF) bloqueia a fatura e diz onde preencher; nada fica a meio', async () => {
  await entidade('');
  const pid = await paciente(), c = await cheque(pid), { mid, ts } = await consulta(pid, [50]);
  const r = await api('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id });
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'cheque_entidade'); assert.match(r.body.erro, /Configuração › Cheque-dentista/);
  assert.equal((await um(c.id)).estado, 'por_utilizar');
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).estado, 'por_cobrar');
  // sem concluir, os atos ficam ligados ao cheque (o paciente já não tem nada por cobrar) e a fatura fica para depois
  const a = await ok('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id, cheque_concluir: false });
  assert.equal(a.estado, 'cheque'); assert.deepEqual(a.documentos, []); assert.equal(a.cheque.estado, 'em_tratamento');
  const f = await api('POST', `cheques/${c.id}/faturar`, {});
  assert.equal(f.status, 409); assert.equal(f.body.codigo, 'cheque_entidade');
  await entidade(NIF_ULS);
  await ok('POST', `cheques/${c.id}/estado`, { estado: 'utilizado' });
  const ft = await ok('POST', `cheques/${c.id}/faturar`, {});
  assert.equal(ft.documento.total, 45); assert.equal(ft.documento.linhas[0].tratamento_id, ts[0]); assert.equal(ft.cheque.estado, 'faturado');
});

test('número repetido recusado; número e validade são validados; cheque caducado não se regista', async () => {
  const pid = await paciente(), c = await cheque(pid, { numero: ' ab 123 456 ' });
  assert.equal(c.numero, 'AB123456');
  const rep = await api('POST', 'cheques', { paciente_id: await paciente(), numero: 'ab123456', validade: dias(30) });
  assert.equal(rep.status, 409); assert.equal(rep.body.codigo, 'cheque_repetido');
  assert.equal((await api('POST', 'cheques', { paciente_id: pid, numero: 'x', validade: dias(30) })).status, 400);
  assert.equal((await api('POST', 'cheques', { paciente_id: pid, numero: 'ZZ9999', validade: '' })).status, 400);
  assert.equal((await api('POST', 'cheques', { paciente_id: pid, numero: 'ZZ9999', validade: dias(-1) })).status, 400);
  assert.equal((await api('POST', 'cheques', { paciente_id: pid, numero: 'ZZ9999', validade: dias(30), tipo: 'gravida' })).status, 400); // tipo não ativo
  const outro = await cheque(pid);
  assert.equal((await api('PUT', 'cheques/' + outro.id, { numero: 'AB123456' })).status, 409);
  assert.equal((await ok('PUT', 'cheques/' + outro.id, { validade: dias(90), notas: 'trocado pela escola' })).validade, dias(90));
});

test('caducidade: o cheque por utilizar caduca sozinho (leitura e tarefa diária); com atos feitos não caduca e fica assinalado', async () => {
  const pid = await paciente(), a = await cheque(pid), b = await cheque(pid), plano = await ato(pid, 60, { estado: 'planeado' }), feito = await ato(pid, 40);
  await ok('POST', `cheques/${a.id}/atos`, { ligar: [plano] });
  await ok('POST', `cheques/${b.id}/atos`, { ligar: [feito] });
  assert.equal((await um(a.id)).estado, 'por_utilizar'); assert.equal((await um(b.id)).estado, 'em_tratamento');
  D.run('UPDATE cheques_dentista SET validade=? WHERE id IN (?,?)', dias(-1), a.id, b.id);
  const cron = await fetch(base + '/api/cron/diario', { headers: { Authorization: 'Bearer segredo-do-cron-de-teste' } }).then(r => r.json());
  assert.equal(cron.cheques.caducados, 1);
  const ca = await um(a.id), cb = await um(b.id);
  assert.equal(ca.estado, 'caducado'); assert.equal(ca.atos.length, 0); // o ato planeado deixou de estar ligado
  assert.equal(cb.estado, 'em_tratamento'); assert.equal(cb.fora_de_prazo, true);
  // um cheque caducado não se usa: nem na cobrança nem para ligar atos
  assert.equal((await api('POST', `cheques/${a.id}/atos`, { ligar: [plano] })).status, 409);
  assert.deepEqual((await ok('GET', `pacientes/${pid}/cobranca?data=${HOJE}`)).cheques, []);
  // corrigir a validade (engano ao registar) volta a pô-lo por utilizar
  assert.equal((await ok('PUT', 'cheques/' + a.id, { validade: dias(10) })).estado, 'por_utilizar');
  // a caducar em ≤ 30 dias: alerta (lista "Hoje" do Comercial e painel do administrador)
  assert.equal((await um(a.id)).alerta, true);
  const hoje = (await ok('GET', 'comercial/hoje')).itens.filter(i => i.tipo === 'cheque' && i.paciente_id === pid);
  assert.deepEqual(hoje.map(i => [i.chave, i.acao]).sort(), [[`q:${a.id}`, 'marcar'], [`q:${b.id}`, 'marcar']]);
  const painel = (await ok('GET', 'admin')).cheques;
  assert.ok(painel.a_caducar >= 2); assert.equal(painel.entidade_ok, true);
  // com consulta marcada dentro da validade, sai da lista "Hoje"
  await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${dias(3)}T23:00`, fim: `${dias(3)}T23:30`, forcar: true });
  assert.deepEqual((await ok('GET', 'comercial/hoje')).itens.filter(i => i.tipo === 'cheque' && i.paciente_id === pid).map(i => i.chave), [`q:${b.id}`]);
});

test('ligar atos: só os do paciente, por faturar e sem oferta; desligar devolve-os ao "por cobrar"; reabrir e concluir', async () => {
  const pid = await paciente(), c = await cheque(pid), t1 = await ato(pid, 60), t2 = await ato(pid, 20), alheio = await ato(await paciente(), 10);
  assert.equal((await api('POST', `cheques/${c.id}/atos`, { ligar: [alheio] })).status, 400);
  const r = await ok('POST', `cheques/${c.id}/atos`, { ligar: [t1, t2] });
  assert.equal(r.estado, 'em_tratamento'); assert.equal(r.atos.length, 2);
  assert.equal((await ok('GET', `pacientes/${pid}/cobranca?data=${HOJE}`)).linhas.length, 0);
  assert.deepEqual((await ok('GET', `pacientes/${pid}/tratamentos`)).map(t => t.cheque_numero), [c.numero, c.numero]);
  const outro = await cheque(pid);
  assert.equal((await api('POST', `cheques/${outro.id}/atos`, { ligar: [t1] })).status, 409); // já é de outro cheque
  const d = await ok('POST', `cheques/${c.id}/atos`, { desligar: [t2] });
  assert.equal(d.atos.length, 1);
  assert.deepEqual((await ok('GET', `pacientes/${pid}/cobranca?data=${HOJE}`)).linhas.map(l => l.tratamento_id), [t2]);
  // ato já faturado ao paciente não vai pelo cheque
  await ok('POST', `pacientes/${pid}/cobrar?data=${HOJE}`, { pagamentos: [{ mecanismo: 'NU', valor: 20 }] });
  assert.equal((await api('POST', `cheques/${c.id}/atos`, { ligar: [t2] })).status, 409);
  assert.equal((await ok('POST', `cheques/${c.id}/estado`, { estado: 'utilizado' })).estado, 'utilizado');
  assert.equal((await api('POST', `cheques/${c.id}/atos`, { ligar: [await ato(pid, 5)] })).status, 409); // concluído: reabrir primeiro
  assert.equal((await ok('POST', `cheques/${c.id}/estado`, { estado: 'em_tratamento' })).estado, 'em_tratamento');
  // sem atos feitos volta a "por utilizar"
  assert.equal((await ok('POST', `cheques/${c.id}/atos`, { desligar: [t1] })).estado, 'por_utilizar');
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'utilizado' })).status, 409);
  assert.equal((await api('POST', `cheques/${c.id}/faturar`, {})).status, 409);
});

test('não se anula um cheque faturado sem anular o documento; anulado o documento, volta a ficar por faturar', async () => {
  const pid = await paciente(), c = await cheque(pid), { mid } = await consulta(pid, [70]);
  const r = await ok('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id });
  const an = await api('POST', `cheques/${c.id}/estado`, { estado: 'anulado', motivo: 'engano' });
  assert.equal(an.status, 409); assert.equal(an.body.codigo, 'cheque_faturado'); assert.match(an.body.erro, new RegExp(r.documentos[0].numero.replace(/[/ ]/g, '.')));
  assert.equal((await api('PUT', 'cheques/' + c.id, { validade: dias(5) })).status, 409);
  await ok('POST', `documentos/${r.documentos[0].id}/anular`, { motivo: 'Cheque faturado por engano' });
  const depois = await um(c.id);
  assert.equal(depois.estado, 'utilizado'); assert.equal(depois.documento_id, null);
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'anulado' })).status, 400); // falta o motivo
  const fim = await ok('POST', `cheques/${c.id}/estado`, { estado: 'anulado', motivo: 'Cheque devolvido' });
  assert.equal(fim.estado, 'anulado'); assert.match(fim.notas, /Cheque devolvido/);
  // os atos voltam a ficar por cobrar ao paciente (a receção decide: cobrar ou oferecer)
  assert.equal((await ok('GET', `consultas/${mid}/cobranca`)).estado, 'por_cobrar');
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'em_tratamento' })).status, 409);
});

test('dar como pago emite o recibo pelo caminho normal: fatura saldada, um só recibo (409 à segunda, mesmo em simultâneo)', async () => {
  await entidade(NIF_ULS);
  const pid = await paciente(), c = await cheque(pid), { mid } = await consulta(pid, [70]);
  const ft = (await ok('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id })).documentos[0];
  assert.equal((await ok('GET', 'documentos/' + ft.id)).em_divida, 45);
  // só receção e administrador; data futura ou anterior à fatura recusada
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'pago' }, 'medA')).status, 403);
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'pago', data: dias(-1) })).status, 400);
  // dois pedidos ao mesmo tempo: um passa, o outro leva 409
  const rs = await Promise.all([api('POST', `cheques/${c.id}/estado`, { estado: 'pago', metodo: 'Transferência' }, 'rec'), api('POST', `cheques/${c.id}/estado`, { estado: 'pago' })]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  const pago = rs.find(r => r.status === 200).body;
  assert.equal(pago.estado, 'pago'); assert.ok(pago.recibo_id); assert.match(pago.recibo_numero, /^RG /);
  assert.equal((await api('POST', `cheques/${c.id}/estado`, { estado: 'pago' })).status, 409);
  const recibos = D.all("SELECT DISTINCT recibo_id FROM pagamentos WHERE documento_id=?", ft.id);
  assert.equal(recibos.length, 1, 'um só recibo');
  // o recibo: RG em nome da entidade, liquida a fatura do cheque, por transferência, sem paciente
  const rg = await ok('GET', 'documentos/' + pago.recibo_id);
  assert.deepEqual([rg.tipo, rg.total, rg.cliente_nif, rg.paciente_id, rg.data, rg.estado], ['RG', 45, NIF_ULS, null, HOJE, 'emitido']);
  assert.deepEqual(rg.linhas.map(l => [l.ref_documento, l.total]), [[ft.numero, 45]]);
  assert.deepEqual(rg.pagamentos.map(p => [p.documento_id, p.valor, p.metodo, p.mecanismo, p.paciente_id, p.estado]), [[ft.id, 45, 'Transferência', 'TB', null, 'ativo']]);
  // a fatura fica saldada e não aparece em saldos/devedores; o paciente continua sem movimentos
  const f2 = await ok('GET', 'documentos/' + ft.id);
  assert.equal(f2.em_divida, 0); assert.equal(f2.pago, 45);
  assert.ok(!(await ok('GET', 'devedores')).some(d => d.id === pid));
  const cc = await ok('GET', `pacientes/${pid}/contacorrente`);
  assert.equal(cc.saldo, 0); assert.equal(cc.movimentos.length, 0);
  // entra na caixa do dia pelo meio indicado
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='emitir RG' AND detalhe=?", pago.recibo_numero));
});

test('desfazer «pago» só anulando o recibo (receção ou admin): o cheque volta a faturado e pode ser recebido de novo', async () => {
  const pid = await paciente({ medico_id: MED }), c = await cheque(pid), { mid } = await consulta(pid, [70]);
  const ft = (await ok('POST', `consultas/${mid}/cobrar`, { cheque_id: c.id })).documentos[0];
  const pago = await ok('POST', `cheques/${c.id}/estado`, { estado: 'pago', metodo: 'Multibanco' });
  assert.equal(pago.pago_metodo, 'Multibanco');
  // o atalho antigo já não existe: sem anular o recibo o cheque não volta atrás, e a fatura não se anula com o recibo ativo
  const d = await api('POST', `cheques/${c.id}/estado`, { estado: 'faturado' });
  assert.equal(d.status, 409); assert.equal(d.body.codigo, 'cheque_recibo'); assert.match(d.body.erro, /RG /);
  assert.equal((await api('POST', `documentos/${ft.id}/anular`, { motivo: 'engano' })).status, 409);
  assert.equal((await um(c.id)).estado, 'pago');
  // o médico não anula documentos
  assert.equal((await api('POST', `documentos/${pago.recibo_id}/anular`, { motivo: 'engano' }, 'medA')).status, 403);
  await ok('POST', `documentos/${pago.recibo_id}/anular`, { motivo: 'Recebimento registado por engano' }, 'rec');
  const depois = await um(c.id);
  assert.deepEqual([depois.estado, depois.pago_em, depois.pago_metodo, depois.recibo_id, depois.documento_id], ['faturado', null, null, null, ft.id]);
  assert.equal((await ok('GET', 'documentos/' + ft.id)).em_divida, 45);
  assert.match(D.all("SELECT detalhe FROM logs WHERE acao='cheque-dentista' AND detalhe LIKE ?", `n.º ${c.numero}:%`).map(l => l.detalhe).join('\n'), /recibo foi anulado/);
  // recebe-se outra vez: recibo novo
  const outra = await ok('POST', `cheques/${c.id}/estado`, { estado: 'pago' });
  assert.equal(outra.estado, 'pago'); assert.notEqual(outra.recibo_id, pago.recibo_id);
  assert.equal(D.all("SELECT 1 FROM pagamentos WHERE documento_id=? AND estado='ativo'", ft.id).length, 1);
});

test('odontograma e consulta: o ato regista-se e liga-se ao cheque ativo pelo caminho de sempre; a lista de tratamentos diz que vai pelo cheque; desliga-se até faturar', async () => {
  const pid = await paciente({ medico_id: MED }), c = await cheque(pid), fora = await cheque(pid);
  D.run('UPDATE cheques_dentista SET validade=? WHERE id=?', dias(-2), fora.id);
  await ato(pid, 10, { cheque_id: fora.id }); // um ato feito segura o cheque fora de prazo (não caduca sozinho)
  D.run('UPDATE tratamentos SET cheque_id=? WHERE paciente_id=? AND cheque_id IS NULL', fora.id, pid);
  // o que a escolha "Pago por" oferece: só os cheques por utilizar ou em tratamento dentro da validade
  const ativos = (await ok('GET', `pacientes/${pid}/resumo`, null, 'medA')).cheques.ativos;
  assert.deepEqual(ativos.map(x => x.id), [c.id]);
  // o médico regista o ato (o corpo do tratamento não aceita cheque_id à socapa) e liga-o
  const t = (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MED, servico_id: SV, descricao: 'Selante', dente: '16', preco: 30, iva: 0, estado: 'realizado', data: HOJE, cheque_id: c.id }, 'medA')).id;
  const lista = () => ok('GET', `pacientes/${pid}/tratamentos`, null, 'medA');
  assert.equal((await lista()).find(x => x.id === t).cheque_id, null);
  await ok('POST', `cheques/${c.id}/atos`, { ligar: [t] }, 'medA');
  let l = (await lista()).find(x => x.id === t);
  assert.deepEqual([l.cheque_id, l.cheque_numero, l.cheque_estado], [c.id, c.numero, 'em_tratamento']);
  // fora da validade não se liga
  const t2 = await ato(pid, 20);
  assert.equal((await api('POST', `cheques/${fora.id}/atos`, { ligar: [t2] }, 'medA')).status, 409);
  // desligar enquanto não está faturado
  await ok('POST', `cheques/${c.id}/atos`, { desligar: [t] }, 'medA');
  assert.equal((await lista()).find(x => x.id === t).cheque_id, null);
  await ok('POST', `cheques/${c.id}/atos`, { ligar: [t] }, 'medA');
  await ok('POST', `cheques/${c.id}/faturar`, {}, 'rec');
  const r = await api('POST', `cheques/${c.id}/atos`, { desligar: [t] }, 'medA');
  assert.equal(r.status, 409);
  l = (await lista()).find(x => x.id === t);
  assert.deepEqual([l.cheque_id, l.cheque_estado], [c.id, 'faturado']);
});

test('permissões: receção e admin gerem; o médico vê os cheques dos seus pacientes e liga atos; os outros não mexem', async () => {
  const meu = await paciente({ medico_id: MED }), doOutro = await paciente({ medico_id: MED2 });
  const c1 = await cheque(meu, {}, 'rec'), c2 = await cheque(doOutro);
  // o médico não regista, não altera, não fatura nem muda estados
  assert.equal((await api('POST', 'cheques', { paciente_id: meu, numero: 'MED001', validade: dias(30) }, 'medA')).status, 403);
  assert.equal((await api('PUT', 'cheques/' + c1.id, { notas: 'x' }, 'medA')).status, 403);
  assert.equal((await api('POST', `cheques/${c1.id}/faturar`, {}, 'medA')).status, 403);
  assert.equal((await api('POST', `cheques/${c1.id}/estado`, { estado: 'anulado', motivo: 'x' }, 'medA')).status, 403);
  // vê só os dos seus pacientes (regra soMeus) e liga-lhes atos
  const ids = (await ok('GET', 'cheques', null, 'medA')).rows.map(x => x.id);
  assert.ok(ids.includes(c1.id)); assert.ok(!ids.includes(c2.id));
  assert.equal((await api('GET', 'cheques/' + c2.id, null, 'medA')).status, 403);
  assert.equal((await api('GET', `cheques?paciente_id=${doOutro}`, null, 'medA')).status, 403);
  const t = (await ok('POST', 't/tratamentos', { paciente_id: meu, medico_id: MED, descricao: 'Selante', preco: 25, estado: 'realizado', data: HOJE }, 'medA')).id;
  assert.equal((await ok('POST', `cheques/${c1.id}/atos`, { ligar: [t] }, 'medA')).estado, 'em_tratamento');
  assert.equal((await api('POST', `cheques/${c2.id}/atos`, { ligar: [t] }, 'medA')).status, 403);
  // cobrar com cheque é da receção
  const { mid } = await consulta(meu, [30]);
  assert.equal((await api('POST', `consultas/${mid}/cobrar`, { cheque_id: c1.id }, 'medA')).status, 403);
  // o assistente vê (como vê os pacientes) mas não gere
  assert.equal((await api('POST', 'cheques', { paciente_id: meu, numero: 'ASS001', validade: dias(30) }, 'assist')).status, 403);
  assert.equal((await api('GET', 'cheques', null, 'assist')).status, 200);
  // sem sessão: nada
  assert.equal((await fetch(base + '/api/cheques')).status, 401);
});

test('a ficha diz se o paciente tem cheques ou idade para os ter; os adultos sem cheques não', async () => {
  const crianca = await paciente(), adulto = await paciente({ data_nasc: '1980-01-01' });
  assert.deepEqual((await ok('GET', `pacientes/${adulto}/resumo`)).cheques, { total: 0, ativos: [], elegivel: false });
  assert.equal((await ok('GET', `pacientes/${crianca}/resumo`)).cheques.elegivel, true);
  const c = await cheque(crianca);
  const r = (await ok('GET', `pacientes/${crianca}/resumo`)).cheques;
  assert.equal(r.total, 1); assert.deepEqual(r.ativos.map(x => [x.id, x.estado]), [[c.id, 'por_utilizar']]);
});

test('configuração: só o administrador; o NIF da entidade é validado; as chaves do cheque não se mexem pela configuração geral', async () => {
  assert.equal((await api('PUT', 'cheques/config', { cheque_valor: 50 }, 'rec')).status, 403);
  assert.equal((await api('PUT', 'cheques/config', { entidade: { nome: 'ULS de teste', nif: '12345' } })).status, 400); // não tem 9 dígitos
  assert.equal((await api('PUT', 'cheques/config', { entidade: { nome: 'ULS de teste', nif: '999999990' } })).status, 400); // consumidor final não é entidade
  assert.equal((await api('PUT', 'cheques/config', { cheque_tipos: ['inventado'] })).status, 400);
  assert.equal((await api('PUT', 'config', { cheque_entidade_id: '1' })).status, 400);
  const r = await ok('PUT', 'cheques/config', { entidade: { nome: 'ULS de teste', nif: NIF_ULS, morada: 'Rua do Teste, 1' }, cheque_valor: '47,5', cheque_alerta_dias: 15, cheque_tipos: ['crianca_jovem', 'gravida'] });
  assert.deepEqual([r.entidade.nome, r.entidade.nif, r.entidade.configurada, r.config.valor, r.config.alerta_dias], ['ULS de teste', NIF_ULS, true, 47.5, 15]);
  assert.deepEqual(r.config.tipos.map(t => t[0]), ['crianca_jovem', 'gravida']);
  assert.equal((await cheque(await paciente())).valor, 47.5); // o cheque novo nasce com o valor configurado
  await ok('PUT', 'cheques/config', { cheque_valor: 45, cheque_alerta_dias: 30, cheque_tipos: ['crianca_jovem'] });
});

test('um ato que vai pelo cheque não se fatura ao paciente pela faturação manual', async () => {
  const pid = await paciente(), c = await cheque(pid), t = await ato(pid, 60);
  await ok('POST', `cheques/${c.id}/atos`, { ligar: [t] });
  const r = await api('POST', 'documentos', { tipo: 'FT', paciente_id: pid, linhas: [{ descricao: 'Ato 60', preco: 60, iva: 0, tratamento_id: t }] });
  assert.equal(r.status, 409); assert.match(r.body.erro, /cheque-dentista n\.º/);
});

// o SAF-T do mês, com as faturas de cheque emitidas acima à entidade pagadora, continua a validar nos dois esquemas (se as ferramentas existirem)
test('SAF-T do mês com faturas de cheque-dentista valida no XSD 1.0 (xmllint) e no XSD 1.1 (xmlschema)', async t => {
  const { spawnSync } = require('node:child_process');
  await entidade(NIF_ULS);
  await ok('PUT', 'fiscal/config', { fiscal_produtor_nif: '500000000', fiscal_produtor_nome: 'Produtor de Software, Lda' });
  const pid = await paciente(), c = await cheque(pid), { mid } = await consulta(pid, [60, 25]);
  const f = await ok('POST', `consultas/${mid}/cobrar`, { linhas: (await ok('GET', `consultas/${mid}/cobranca`)).linhas.map(l => ({ tratamento_id: l.tratamento_id })), cheque_id: c.id });
  const pago = await ok('POST', `cheques/${c.id}/estado`, { estado: 'pago' }); // o recibo à entidade também vai no ficheiro
  const r = await fetch(`${base}/api/saft?ano=${HOJE.slice(0, 4)}&mes=${HOJE.slice(5, 7)}`, { headers: { Cookie: ck.admin } });
  assert.equal(r.status, 200, await r.clone().text());
  const buf = Buffer.from(await r.arrayBuffer()), xml = buf.toString('latin1'), ficheiro = path.join(dir, 'saft-cheque.xml');
  assert.ok(xml.includes(`<InvoiceNo>${f.documentos[0].numero}</InvoiceNo>`), 'a fatura do cheque está no ficheiro');
  assert.ok(xml.includes(`<CustomerTaxID>${NIF_ULS}</CustomerTaxID>`), 'a entidade pagadora é o cliente');
  assert.ok(xml.includes(`<PaymentRefNo>${pago.recibo_numero}</PaymentRefNo>`), 'o recibo do cheque está no ficheiro');
  fs.writeFileSync(ficheiro, buf);
  const fx = n => path.join(__dirname, 'fixtures', 'saft', n);
  const a = spawnSync('xmllint', ['--noout', '--schema', fx('SAFTPT1.04_01.xsd10.xsd'), ficheiro], { encoding: 'utf8' });
  const py = `import sys\ntry:\n    import xmlschema\nexcept ImportError:\n    sys.exit(77)\nerros = list(xmlschema.XMLSchema11(sys.argv[1]).iter_errors(sys.argv[2]))\nfor e in erros[:10]:\n    print(e.reason, '@', e.path)\nsys.exit(1 if erros else 0)`;
  const b = spawnSync('python3', ['-I', '-c', py, fx('SAFTPT1.04_01.xsd'), ficheiro], { encoding: 'utf8' });
  if (!a.error) assert.equal(a.status, 0, a.stderr);
  if (!b.error && b.status !== 77) assert.equal(b.status, 0, (b.stdout + b.stderr).slice(0, 3000));
  if (a.error || b.error || b.status === 77) t.skip(`AVISO: validação XSD parcial ou ignorada (xmllint: ${a.error ? 'não' : 'sim'}; xmlschema: ${b.error || b.status === 77 ? 'não' : 'sim'})`);
  else t.diagnostic('XSD 1.0 (xmllint) e XSD 1.1 (xmlschema): válido');
});
