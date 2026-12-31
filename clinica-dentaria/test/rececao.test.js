'use strict';
// Receção: horas do percurso da consulta, sala de espera, lista de saída, "ontem ficou por fazer" e tarefas da equipa (node --test).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-teste-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin') {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck[quem] || '' }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, body: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

const p2 = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const HOJE = iso(new Date()), DIA = n => D.addDays(HOJE, n);
const HORA = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
let EST, MA, MB, P1, P2, SERV, hora = 8 * 60;
const est = n => EST.find(e => e.nome === n).id;
const marcar = async (p, med, d = HOJE, extra = {}) => {
  const i = hora; hora += 20;
  const hm = t => `${p2(Math.floor(t / 60))}:${p2(t % 60)}`;
  return (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: med, inicio: `${d}T${hm(i)}`, fim: `${d}T${hm(i + 15)}`, forcar: true, sem_aviso: 1, ...extra })).id;
};
const estado = (id, nome, quem = 'admin') => ok('PUT', `marcacoes/${id}`, { estado_id: est(nome), forcar: true }, quem);

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  ck.admin = (await api('POST', 'login', { login: 'admin', password: 'segredo-de-teste' })).cookie;
  MA = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa' })).id; MB = (await ok('POST', 't/medicos', { nome: 'Dr. Beta' })).id;
  for (const [login, perfil, medico_id] of [['rececao', 'rececao'], ['assistente', 'assistente'], ['medA', 'medico', MA], ['medB', 'medico', MB]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    ck[login] = (await api('POST', 'login', { login, password: 'provisoria1' })).cookie;
  }
  EST = (await ok('GET', 'lookups')).estados;
  D.run("UPDATE config SET valor=? WHERE chave='cobranca_desde'", DIA(-60)); // a cobrança já era obrigatória ontem
  SERV = (await ok('POST', 't/servicos', { nome: 'Consulta de teste', preco: 40, duracao_min: 15 })).id;
  P1 = (await ok('POST', 't/pacientes', { nome: 'Paciente Visível', data_nasc: '1980-05-20', medico_id: MA, telemovel: '900000101', email: 'visivel@example.com' })).id;
  P2 = (await ok('POST', 't/pacientes', { nome: 'Paciente Segredo', data_nasc: '1975-03-02', medico_id: MB })).id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('as horas de cada passagem ficam registadas e a agenda diz em que fase está a consulta', async () => {
  const id = await marcar(P1, MA);
  const ler = async () => (await ok('GET', `agenda?de=${HOJE}`)).find(m => m.id === id);
  let m = await ler();
  assert.deepEqual([m.fase, m.chegou_em, m.gabinete_em, m.concluida_em], ['marcada', null, null, null]);
  await estado(id, 'Presente'); m = await ler();
  assert.equal(m.fase, 'chegou'); assert.match(m.chegou_em, HORA); assert.equal(m.gabinete_em, null);
  const chegou = m.chegou_em;
  await estado(id, 'Em consulta'); m = await ler();
  assert.equal(m.fase, 'gabinete'); assert.equal(m.chegou_em, chegou, 'a hora de chegada não muda'); assert.match(m.gabinete_em, HORA);
  assert.match((await ok('POST', `rececao/marcacoes/${id}/sair`, {}, 'medA')).saida_em, HORA);
  m = await ler();
  assert.equal(m.fase, 'a_sair'); assert.equal(m.estado_nome, 'Em consulta', 'o estado da tabela não muda');
  await ok('POST', `consultas/${id}/cobrar`, { sem_cobranca: 'controlo' });
  m = await ler();
  assert.equal(m.fase, 'concluida'); assert.match(m.concluida_em, HORA);
  assert.equal((await ok('GET', `marcacoes/${id}`)).fase, 'concluida');
});

test('entrar em gabinete sem passar pela receção regista também a chegada; voltar atrás apaga as horas', async () => {
  const id = await marcar(P1, MA);
  let m = await estado(id, 'Em consulta');
  assert.match(m.chegou_em, HORA); assert.match(m.gabinete_em, HORA);
  m = await estado(id, 'Marcada');
  assert.deepEqual([m.chegou_em, m.gabinete_em, m.saida_em, m.concluida_em], [null, null, null, null]);
  assert.equal((await api('POST', `rececao/marcacoes/${id}/sair`, {})).status, 409, 'sem o paciente na clínica não há "a sair"');
  assert.equal((await api('POST', 'rececao/marcacoes/999999/sair', {})).status, 404);
  await estado(id, 'Faltou');
});

test('sala de espera: a receção vê todos; o médico só os seus (e só pacientes atribuídos)', async () => {
  const a = await marcar(P1, MA), b = await marcar(P2, MB), c = await marcar(P2, MA);
  D.run('DELETE FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', P2, MA); // a marcação atribuiu P2 à Dra. Alfa: repõe o cenário
  for (const id of [a, b, c]) await estado(id, 'Presente');
  const r = await ok('GET', 'rececao/resumo', null, 'rececao');
  assert.deepEqual(r.espera.map(m => m.id).sort(), [a, b, c].sort());
  assert.ok(r.espera.every(m => HORA.test(m.chegou_em) && m.inicio && m.paciente_nome));
  const ma = await ok('GET', 'rececao/resumo', null, 'medA');
  assert.deepEqual(ma.espera.map(m => m.id), [a], 'a consulta de outro médico e o paciente não atribuído não aparecem');
  assert.ok(!JSON.stringify(ma).includes('Segredo'));
  assert.deepEqual((await ok('GET', 'rececao/resumo', null, 'medB')).espera.map(m => m.id), [b]);
  await estado(a, 'Em consulta');
  const depois = await ok('GET', 'rececao/resumo', null, 'medA');
  assert.deepEqual([depois.espera.length, depois.gabinete.map(m => m.id)], [0, [a]]);
  assert.equal((await api('POST', `rececao/marcacoes/${b}/sair`, {}, 'medA')).status, 403, 'o médico não mexe na consulta de um paciente que não é seu');
  for (const id of [a, b, c]) await estado(id, 'Desmarcada');
});

test('lista de saída: só as linhas que se aplicam; cada uma resolve-se ou dispensa-se', async () => {
  const p = (await ok('POST', 't/pacientes', { nome: 'Sem Contactos', data_nasc: '1990-01-01' })).id;
  const id = await marcar(p, MA, HOJE, { servico_id: SERV });
  await estado(id, 'Presente'); await estado(id, 'Em consulta');
  await ok('POST', 't/tratamentos', { paciente_id: p, medico_id: MA, descricao: 'Consulta de teste', preco: 40, estado: 'realizado', data: HOJE, marcacao_id: id });
  let s = await ok('GET', `rececao/saida/${id}`);
  assert.deepEqual(s.linhas.map(l => l.tipo), ['proxima', 'cobrar', 'contactos', 'nota']);
  assert.equal(s.linhas[1].valor, 40);
  assert.deepEqual(s.linhas[2].falta, ['telemovel', 'email']);
  // resolver: próxima marcada, contactos completos, nota escrita, consulta cobrada
  await marcar(p, MA, DIA(14));
  await ok('PUT', `t/pacientes/${p}`, { telemovel: '900000102' });
  s = await ok('GET', `rececao/saida/${id}`);
  assert.deepEqual(s.linhas.map(l => l.tipo), ['cobrar', 'contactos', 'nota']);
  assert.deepEqual(s.linhas[1].falta, ['email']);
  await ok('POST', 'notas', { paciente_id: p, texto: 'Feito.', marcacao_id: id });
  s = await ok('POST', `rececao/saida/${id}/dispensar`, { linha: 'contactos' });
  assert.deepEqual(s.linhas.map(l => l.tipo), ['cobrar']);
  assert.equal((await api('POST', `rececao/saida/${id}/dispensar`, { linha: 'tudo' })).status, 400);
  assert.equal((await api('GET', 'rececao/saida/999999')).status, 404);
  // paciente com tudo em ordem: lista vazia
  const q = await marcar(P1, MA); await marcar(P1, MA, DIA(20));
  await ok('POST', 'notas', { paciente_id: P1, texto: 'Nota na ficha, no próprio dia.' });
  await ok('POST', `consultas/${q}/cobrar`, { sem_cobranca: 'controlo' });
  assert.deepEqual((await ok('GET', `rececao/saida/${q}`)).linhas, []);
});

test('nota clínica em falta: a agenda assinala as consultas concluídas sem nota', async () => {
  const p = (await ok('POST', 't/pacientes', { nome: 'Sem Nota', data_nasc: '1990-01-01' })).id;
  const a = await marcar(p, MA, DIA(-40)), b = await marcar(p, MA, DIA(-41)), c = await marcar(p, MA, DIA(-42));
  for (const id of [a, b]) await ok('POST', `consultas/${id}/cobrar`, { sem_cobranca: 'controlo' });
  await ok('POST', 'notas', { paciente_id: p, texto: 'Nota.', marcacao_id: b });
  const ag = await ok('GET', `agenda?de=${DIA(-45)}&ate=${DIA(-39)}`);
  const de = id => ag.find(m => m.id === id);
  assert.equal(de(a).sem_nota, 1);
  assert.equal(de(b).sem_nota, undefined, 'tem nota');
  assert.equal(de(c).sem_nota, undefined, 'não foi concluída');
  await ok('POST', `rececao/saida/${a}/dispensar`, { linha: 'nota' });
  assert.equal((await ok('GET', `marcacoes/${a}`)).sem_nota, undefined, 'dispensada');
});

test('ontem ficou por fazer: sem próxima marcação, orçamentos aceites, sem nota e por cobrar; só receção e admin', async () => {
  const antes = await ok('GET', 'rececao/ontem', null, 'rececao');
  const d = DIA(-1);
  const p = (await ok('POST', 't/pacientes', { nome: 'Atendido Ontem', data_nasc: '1990-01-01' })).id;
  const q = (await ok('POST', 't/pacientes', { nome: 'Com Tudo Feito', data_nasc: '1990-01-01' })).id;
  const a = await marcar(p, MA, d), b = await marcar(q, MA, d), c = await marcar(q, MA, d, { servico_id: SERV });
  for (const id of [a, b]) await ok('POST', `consultas/${id}/cobrar`, { sem_cobranca: 'controlo' });
  await ok('POST', 'notas', { paciente_id: q, texto: 'Nota.', marcacao_id: b });
  await marcar(q, MA, DIA(30));
  // c: o médico fechou a parte clínica e a cobrança ficou por fazer
  await ok('POST', 't/tratamentos', { paciente_id: q, medico_id: MA, descricao: 'Consulta de teste', preco: 40, estado: 'realizado', data: d, marcacao_id: c });
  assert.equal((await api('PUT', `marcacoes/${c}`, { estado_id: est('Concluída'), forcar: true })).status, 409);
  const ISE = D.get("SELECT id FROM ivas WHERE codigo='ISE'").id;
  const o = (await ok('POST', 'orcamentos', { paciente_id: p, medico_id: MA, data: HOJE, linhas: [{ descricao: 'Coroa', preco: 300, iva_id: ISE }] })).id;
  await ok('POST', `orcamentos/${o}/aceitar`, {});
  const r = await ok('GET', 'rececao/ontem', null, 'rececao');
  assert.equal(r.dia, d); assert.equal(r.ontem, true);
  const novos = k => r[k].filter(x => !antes[k].some(y => JSON.stringify(y) === JSON.stringify(x)));
  assert.deepEqual(novos('sem_proxima').map(x => x.paciente_id), [p]);
  assert.deepEqual(novos('sem_nota').map(x => x.marcacao_id), [a]);
  assert.deepEqual(novos('por_cobrar').map(x => [x.marcacao_id, x.valor]), [[c, 40]]);
  assert.deepEqual(novos('orcamentos').map(x => [x.id, x.paciente_id]), [[o, p]]);
  // dispensar na lista de saída tira da lista de ontem; marcar a consulta tira o orçamento
  await ok('POST', `rececao/saida/${a}/dispensar`, { linha: 'nota' });
  await marcar(p, MA, DIA(7));
  const r2 = await ok('GET', 'rececao/ontem');
  assert.ok(!r2.sem_nota.some(x => x.marcacao_id === a) && !r2.sem_proxima.some(x => x.paciente_id === p) && !r2.orcamentos.some(x => x.id === o));
  for (const quem of ['medA', 'assistente']) assert.equal((await api('GET', 'rececao/ontem', null, quem)).status, 403, quem);
});

test('tarefas: criar para uma pessoa, um perfil ou toda a equipa; cada um vê as suas; contador com atrasadas', async () => {
  const eq = await ok('GET', 'rececao/equipa', null, 'assistente');
  const uid = l => eq.find(u => u.nome === l).id;
  assert.ok(eq.every(u => u.id && u.nome && u.perfil) && !JSON.stringify(eq).includes('pass'));
  assert.equal((await api('POST', 'rececao/tarefas', { texto: '  ' })).status, 400);
  assert.equal((await api('POST', 'rececao/tarefas', { texto: 'x', para: 'perfil:chefe' })).status, 400);
  assert.equal((await api('POST', 'rececao/tarefas', { texto: 'x', para: 'user:999999' })).status, 400);
  assert.equal((await api('POST', 'rececao/tarefas', { texto: 'x', limite: 'amanhã' })).status, 400);
  const t1 = await ok('POST', 'rececao/tarefas', { texto: 'Ligar a confirmar a prótese', para: 'perfil:rececao', limite: DIA(-1), paciente_id: P1 }, 'medA');
  const t2 = await ok('POST', 'rececao/tarefas', { texto: 'Rever radiografia', para: 'user:' + uid('medA'), paciente_id: P1 }, 'rececao');
  const t3 = await ok('POST', 'rececao/tarefas', { texto: 'Encomendar luvas' }, 'assistente');
  assert.deepEqual([t1.para_perfil, t1.paciente_nome, t2.para_nome, t3.para_perfil, t3.para_user_id], ['rececao', 'Paciente Visível', 'medA', null, null]);
  const ids = async (quem, qs = '') => (await ok('GET', 'rececao/tarefas' + qs, null, quem)).map(t => t.id).sort();
  assert.deepEqual(await ids('rececao'), [t1.id, t2.id, t3.id].sort(), 'a receção vê a do seu perfil, a que criou e a de todos');
  assert.deepEqual(await ids('medA'), [t1.id, t2.id, t3.id].sort(), 'o médico vê a que criou, a que é para ele e a de todos');
  assert.deepEqual(await ids('medB'), [t3.id]);
  assert.deepEqual(await ids('assistente'), [t3.id]);
  assert.deepEqual(await ids('admin'), [t1.id, t2.id, t3.id].sort());
  assert.deepEqual(await ids('rececao', `?paciente_id=${P1}`), [t1.id, t2.id].sort());
  assert.deepEqual((await ok('GET', 'rececao/resumo', null, 'rececao')).tarefas, { abertas: 3, atrasadas: 1 });
  assert.deepEqual((await ok('GET', 'rececao/resumo', null, 'medB')).tarefas, { abertas: 1, atrasadas: 0 });
  // feita / reaberta
  const f = await ok('PUT', `rececao/tarefas/${t1.id}`, { feita: true }, 'rececao');
  assert.match(f.feita_em, HORA);
  assert.deepEqual((await ok('GET', 'rececao/resumo', null, 'rececao')).tarefas, { abertas: 2, atrasadas: 0 });
  assert.deepEqual(await ids('rececao', '?estado=feitas'), [t1.id]);
  assert.equal((await ok('PUT', `rececao/tarefas/${t1.id}`, { feita: false }, 'rececao')).feita_em, null);
  // quem não a vê não lhe mexe; só quem criou (ou o admin) apaga
  assert.equal((await api('PUT', `rececao/tarefas/${t2.id}`, { feita: true }, 'medB')).status, 404);
  assert.equal((await api('DELETE', `rececao/tarefas/${t3.id}`, null, 'rececao')).status, 403);
  await ok('DELETE', `rececao/tarefas/${t3.id}`, null, 'assistente');
  await ok('DELETE', `rececao/tarefas/${t1.id}`);
  assert.equal((await api('DELETE', 'rececao/tarefas/999999')).status, 404);
});

test('tarefas e atribuição: o médico não cria nem lê tarefas de um paciente que não é seu', async () => {
  assert.equal((await api('POST', 'rececao/tarefas', { texto: 'x', paciente_id: P2 }, 'medA')).status, 403);
  assert.equal((await api('GET', `rececao/tarefas?paciente_id=${P2}`, null, 'medA')).status, 403);
  const m = await marcar(P2, MB);
  assert.equal((await api('POST', 'rececao/tarefas', { texto: 'x', marcacao_id: m }, 'medA')).status, 403);
  assert.equal((await api('GET', `rececao/saida/${m}`, null, 'medA')).status, 403);
  assert.equal((await api('POST', `rececao/saida/${m}/dispensar`, { linha: 'nota' }, 'medA')).status, 403);
  // tarefa para toda a equipa sobre P2: o médico A lê o texto, mas não o paciente
  const t = await ok('POST', 'rececao/tarefas', { texto: 'Pedir exame', marcacao_id: m }, 'rececao');
  assert.equal(t.paciente_id, P2, 'a marcação dá o paciente');
  const visto = (await ok('GET', 'rececao/tarefas', null, 'medA')).find(x => x.id === t.id);
  assert.deepEqual([visto.texto, visto.paciente_id, visto.paciente_nome, visto.nao_atribuido], ['Pedir exame', null, null, 1]);
  assert.equal((await ok('GET', 'rececao/tarefas', null, 'medB')).find(x => x.id === t.id).paciente_nome, 'Paciente Segredo');
});

test('rotas desconhecidas e métodos errados dão 404', async () => {
  for (const [m, u] of [['GET', 'rececao'], ['GET', 'rececao/nada'], ['POST', 'rececao/resumo'], ['POST', 'rececao/ontem'], ['GET', 'rececao/marcacoes/1/sair'], ['PUT', 'rececao/tarefas']])
    assert.equal((await api(m, u, m === 'GET' ? null : {})).status, 404, `${m} ${u}`);
});
