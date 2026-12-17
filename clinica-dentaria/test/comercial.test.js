'use strict';
// Comercial (CRM): funil de contactos, lista de seguimento "Hoje", histórico por pessoa, campanhas e indicadores.
// Testes na superfície HTTP, em base temporária. Sem fornecedor de SMS configurado, as mensagens ficam "preparadas".
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-comercial-'));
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
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dia = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const HOJE = dia(0);
const hoje = async (quem) => (await ok('GET', 'comercial/hoje', undefined, quem)).itens;
const linha = async chave => (await hoje()).find(i => i.chave === chave);
let MED, EST, MODELO, n = 0;
const novo = (extra = {}) => { n++; return ok('POST', 'comercial/contactos', { nome: `Contacto Teste ${n}`, telemovel: `9000002${String(n).padStart(2, '0')}`, ...extra }); };
// marcação num dia passado ou futuro, a horas que não chocam entre si
const marcar = async (pid, d, estado_id) => (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED, inicio: `${dia(d)}T${String(8 + (n % 10)).padStart(2, '0')}:00`, fim: `${dia(d)}T${String(8 + (n % 10)).padStart(2, '0')}:30`, estado_id, forcar: true })).id;

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', ativo: 1 })).id;
  EST = Object.fromEntries((await ok('GET', 'lookups')).estados.map(e => [e.categoria + ':' + e.nome, e.id]));
  MODELO = (await ok('POST', 't/sms_modelos', { nome: 'Campanha de teste', texto: 'Olá {nome}, temos novidades.', ativo: 1 })).id;
  for (const [login, perfil, medico_id] of [['rec', 'rececao', null], ['med', 'medico', MED], ['ass', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await ok('POST', 'login', { login, password: 'provisoria1' }, login);
  }
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const estadoDe = cat => { const k = Object.keys(EST).find(x => x.startsWith(cat + ':')); assert.ok(k, 'estado ' + cat); return EST[k]; };

test('permissões: admin e receção usam o módulo; médico e assistente recebem 403 em tudo', async () => {
  const c = await novo();
  const pedidos = [['GET', 'comercial/hoje'], ['GET', 'comercial/contagem'], ['GET', 'comercial/contactos'], ['GET', `comercial/contactos/${c.id}`], ['POST', 'comercial/contactos', { nome: 'X', telemovel: '900000299' }],
    ['PUT', `comercial/contactos/${c.id}`, { notas: 'x' }], ['POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'nota', texto: 'x' }], ['GET', `comercial/historico?contacto_id=${c.id}`],
    ['POST', 'comercial/seguimento', { chave: `c:${c.id}:novo`, estado: 'feito' }], ['GET', 'comercial/origens'], ['GET', 'comercial/campanhas'],
    ['POST', 'comercial/campanhas/previsao', { canais: ['sms'] }], ['POST', 'comercial/campanhas', { canais: ['sms'], nome: 'x', modelo_id: MODELO, confirmar: 1 }], ['GET', 'comercial/indicadores']];
  for (const [m, url, corpo] of pedidos) for (const quem of ['med', 'ass']) assert.equal((await api(m, url, corpo, quem)).status, 403, `${quem} ${m} ${url}`);
  for (const [m, url] of pedidos.filter(p => p[0] === 'GET')) for (const quem of ['rec', 'admin']) assert.equal((await api(m, url, undefined, quem)).status, 200, `${quem} ${url}`);
  // só o administrador apaga um contacto de vez e mexe na lista de origens
  assert.equal((await api('PUT', 'comercial/origens', { origens: ['Feira'] }, 'rec')).status, 403);
  assert.equal((await api('DELETE', `comercial/contactos/${c.id}`, undefined, 'rec')).status, 403);
  assert.deepEqual(await ok('PUT', 'comercial/origens', { origens: ['Feira', 'Site'] }), await ok('GET', 'comercial/origens', undefined, 'rec'));
  await ok('DELETE', `comercial/contactos/${c.id}`);
  assert.equal((await api('GET', `comercial/contactos/${c.id}`)).status, 404);
  assert.equal((await api('GET', 'comercial/hoje', undefined, 'ninguem')).status, 401);
});

test('contacto novo: nome e um contacto bastam; fica na lista de hoje; duplicado avisa antes de criar', async () => {
  assert.equal((await api('POST', 'comercial/contactos', { nome: 'Sem Contacto' })).status, 400);
  assert.equal((await api('POST', 'comercial/contactos', { telemovel: '900000298' })).status, 400);
  assert.equal((await api('POST', 'comercial/contactos', { nome: 'Mail Torto', email: 'isto-nao-e' })).status, 400);
  const c = await novo({ origem: 'Site', interesse: 'Implantes', consentimento: true }, 'rec');
  assert.equal(c.estado, 'novo'); assert.equal(c.consent_data, HOJE); assert.ok(c.consent_texto);
  const l = await linha(`c:${c.id}:novo`);
  assert.equal(l.nome, c.nome); assert.equal(l.telemovel, c.telemovel); assert.equal(l.acao, 'ligar');
  const rep = await api('POST', 'comercial/contactos', { nome: 'Outra Pessoa', telemovel: c.telemovel });
  assert.equal(rep.status, 409); assert.equal(rep.body.codigo, 'duplicado');
  await ok('POST', 'comercial/contactos', { nome: 'Outra Pessoa', telemovel: c.telemovel, forcar: true });
  const lista = await ok('GET', 'comercial/contactos?estado=novo&q=Implantes');
  assert.deepEqual(lista.rows.map(x => x.id), [c.id]);
  assert.ok(lista.contagens.novo >= 2);
});

test('registar uma chamada: novo → contactado, sai da lista; «não atendeu» volta amanhã; próxima ação vencida reaparece', async () => {
  const c = await novo();
  await ok('POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'chamada', resultado: 'Não atendeu', chave: `c:${c.id}:novo`, titulo: c.nome });
  let f = await ok('GET', `comercial/contactos/${c.id}`);
  assert.equal(f.estado, 'novo', 'quem não atendeu ainda não foi contactado');
  assert.equal(f.proxima_data, dia(1)); assert.equal(f.proxima_acao, 'Voltar a ligar');
  assert.equal(await linha(`c:${c.id}:novo`), undefined);
  await ok('POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'chamada', resultado: 'Atendeu', texto: 'Quer pensar', proxima_data: dia(3), proxima_acao: 'Ligar com preço' }, 'rec');
  f = await ok('GET', `comercial/contactos/${c.id}`);
  assert.equal(f.estado, 'contactado'); assert.equal(f.proxima_data, dia(3));
  assert.deepEqual(f.historico.map(h => h.resultado), ['Atendeu', 'Não atendeu']);
  assert.equal(f.historico[0].user_nome, 'rec');
  // a data chegou: volta à lista com a ação combinada
  D.run('UPDATE contactos SET proxima_data=? WHERE id=?', HOJE, c.id);
  const l = await linha(`c:${c.id}:acao:${HOJE}`);
  assert.ok(l, 'ação de hoje na lista'); assert.match(l.detalhe, /Ligar com preço/);
  assert.equal((await api('POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'fax' })).status, 400);
  assert.equal((await api('POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'nota' })).status, 400);
});

test('seguimento: adiar esconde até à data, resolvido passa a feito, perdido pede motivo e fecha o contacto', async () => {
  const a = await novo(), b = await novo(), c = await novo();
  const ch = x => `c:${x.id}:novo`;
  assert.equal((await api('POST', 'comercial/seguimento', { chave: 'x; DROP', estado: 'feito' })).status, 400);
  assert.equal((await api('POST', 'comercial/seguimento', { chave: ch(a), estado: 'adiado', ate: HOJE })).status, 400, 'adiar só para o futuro');
  await ok('POST', 'comercial/seguimento', { chave: ch(a), estado: 'adiado', ate: dia(2), titulo: a.nome });
  assert.equal(await linha(ch(a)), undefined);
  assert.equal((await ok('GET', `comercial/contactos/${a.id}`)).proxima_data, dia(2));
  await ok('POST', 'comercial/seguimento', { chave: ch(b), estado: 'feito', titulo: b.nome }, 'rec');
  assert.equal(await linha(ch(b)), undefined);
  assert.ok((await ok('GET', 'comercial/hoje')).feitos.some(f => f.chave === ch(b) && f.estado === 'feito' && f.user_nome === 'rec'));
  assert.equal((await api('POST', 'comercial/seguimento', { chave: ch(c), estado: 'perdido' })).status, 400);
  await ok('POST', 'comercial/seguimento', { chave: ch(c), estado: 'perdido', nota: 'Preço', titulo: c.nome });
  const f = await ok('GET', `comercial/contactos/${c.id}`);
  assert.equal(f.estado, 'perdido'); assert.equal(f.perdido_motivo, 'Preço');
  assert.equal((await api('PUT', `comercial/contactos/${a.id}`, { estado: 'perdido' })).status, 400, 'perdido sem motivo');
  assert.equal((await api('PUT', `comercial/contactos/${a.id}`, { estado: 'inventado' })).status, 400);
  // o contador do menu é o tamanho da lista
  assert.equal((await ok('GET', 'comercial/contagem')).n, (await hoje()).length);
});

test('marcar consulta: cria a ficha (com origem e consentimento), avisa de fichas parecidas, e segue agendado → compareceu', async () => {
  const c = await novo({ origem: 'Instagram', interesse: 'Branqueamento', consentimento: true });
  await ok('POST', 'comercial/interacoes', { contacto_id: c.id, tipo: 'chamada', resultado: 'Atendeu' });
  const r = await ok('POST', `comercial/contactos/${c.id}/paciente`, { data_nasc: '1980-05-20' }, 'rec');
  assert.equal(r.criado, true);
  const p = await ok('GET', `t/pacientes/${r.paciente.id}`);
  assert.equal(p.nome, c.nome); assert.equal(p.telemovel, c.telemovel); assert.equal(p.origem, 'Instagram'); assert.equal(p.sms_ok, 1);
  // segunda chamada não duplica a ficha
  assert.equal((await ok('POST', `comercial/contactos/${c.id}/paciente`, {})).paciente.id, p.id);
  // marcação de outra pessoa não serve
  const outro = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Alheio Qualquer' })).id;
  assert.equal((await api('POST', `comercial/contactos/${c.id}/agendar`, { marcacao_id: await marcar(outro, 3) })).status, 400);
  const mid = await marcar(p.id, 2);
  assert.equal((await ok('POST', `comercial/contactos/${c.id}/agendar`, { marcacao_id: mid })).estado, 'agendado');
  assert.equal((await hoje()).filter(i => i.chave.startsWith(`c:${c.id}:`)).length, 0, 'agendado sai do seguimento');
  // o histórico acompanha a pessoa para a ficha
  assert.equal((await ok('GET', `comercial/historico?paciente_id=${p.id}`)).length, 1);
  // consulta realizada → compareceu, sem ninguém tocar no contacto
  D.run('UPDATE marcacoes SET estado_id=? WHERE id=?', estadoDe('REALIZADAS'), mid);
  assert.equal((await ok('GET', `comercial/contactos/${c.id}`)).estado, 'compareceu');

  // ficha parecida já existente: não cria, devolve as candidatas; a receção escolhe ligar ou criar
  const ja = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Gervásia Pontífice', telemovel: '900000277' })).id;
  const d = await ok('POST', 'comercial/contactos', { nome: 'Gervásia Pontífice', telemovel: '900000277', origem: 'Site', forcar: true });
  const av = await ok('POST', `comercial/contactos/${d.id}/paciente`, {});
  assert.deepEqual(av.duplicados.map(x => x.id), [ja]); assert.equal(av.paciente, undefined);
  const lig = await ok('POST', `comercial/contactos/${d.id}/paciente`, { paciente_id: ja });
  assert.equal(lig.criado, false); assert.equal(lig.paciente.id, ja);
  assert.equal((await ok('GET', `t/pacientes/${ja}`)).origem, 'Site', 'o paciente fica com a origem do contacto');
  assert.equal((await api('POST', `comercial/contactos/${d.id}/paciente`, { paciente_id: 999999 })).status, 200, 'já ligado: devolve a ficha');
});

test('faltou à primeira consulta: o contacto volta ao seguimento; a falta de um paciente também aparece, até remarcar', async () => {
  const c = await novo();
  const pid = (await ok('POST', `comercial/contactos/${c.id}/paciente`, { criar: true, data_nasc: '1980-05-20' })).paciente.id;
  const mid = await marcar(pid, -1, estadoDe('FALTAS'));
  await ok('POST', `comercial/contactos/${c.id}/agendar`, { marcacao_id: mid });
  const l = await linha(`c:${c.id}:falta:${mid}`);
  assert.ok(l, 'contacto que faltou está na lista'); assert.equal(l.acao, 'marcar');
  assert.equal(await linha(`f:${mid}`), undefined, 'a mesma falta não aparece duas vezes');
  // paciente normal que faltou
  const p2 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Faltosa Recorrente', telemovel: '900000276' })).id;
  const m2 = await marcar(p2, -2, estadoDe('FALTAS'));
  assert.ok(await linha(`f:${m2}`));
  await marcar(p2, 5);
  assert.equal(await linha(`f:${m2}`), undefined, 'remarcou: sai da lista');
});

test('lista de hoje: consultas do próximo dia útil por confirmar e orçamentos parados; nada de dados clínicos', async () => {
  const p = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Confirmanda Tardia', telemovel: '900000275' })).id;
  let d = 1; while ([0, 6].includes(new Date(dia(d) + 'T12:00').getDay())) d++;
  const mid = await marcar(p, d);
  const l = await linha(`m:${mid}:conf`);
  assert.ok(l, 'por confirmar'); assert.equal(l.acao, 'confirmar'); assert.equal(l.paciente_id, p);
  const o = await ok('POST', 'orcamentos', { paciente_id: p, medico_id: MED, linhas: [{ descricao: 'Coroa', preco: 400, iva: 0, quantidade: 1 }] });
  D.run('UPDATE orcamentos SET data=? WHERE id=?', dia(-20), o.id);
  assert.ok(await linha(`o:${o.id}`), 'orçamento em aberto há 20 dias');
  const txt = JSON.stringify(await ok('GET', 'comercial/hoje'));
  for (const campo of ['alergias', 'diagnostico', 'nif']) assert.ok(!txt.includes(`"${campo}"`), campo);
});

test('campanhas: a previsão mostra quem fica de fora; só envia com o número confirmado e a quem consentiu', async () => {
  D.run('UPDATE pacientes SET ativo=0'); // segmento limpo
  const P = async (nome, extra) => (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome, ...extra })).id;
  const sim = await P('Aceita Mensagens', { telemovel: '900000271', sms_ok: 1, data_nasc: '1980-05-10' });
  const nao = await P('Recusa Mensagens', { telemovel: '900000272', sms_ok: 0, data_nasc: '1981-05-11' });
  const sem = await P('Sem Telemovel', { sms_ok: 1, data_nasc: '1982-05-12' });
  await P('Outro Mês', { telemovel: '900000273', sms_ok: 1, data_nasc: '1983-07-01' });
  const seg = { aniversario_mes: 5 };
  assert.equal((await api('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: [] })).status, 400);
  const pv = await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms'] }, 'rec');
  assert.deepEqual([pv.total, pv.enviaveis, pv.sem_consentimento, pv.sem_contacto, pv.limite], [3, 1, 1, 1, 500]);
  assert.deepEqual(pv.lista.map(x => [x.id, x.fora]).sort((a, b) => a[0] - b[0]), [[sim, null], [nao, 'sem consentimento'], [sem, 'sem contacto']]);
  const corpo = { nome: 'Aniversários de maio', segmento: seg, canais: ['sms'], modelo_id: MODELO };
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, nome: '' })).status, 400);
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, modelo_id: 0 })).status, 400);
  const semNum = await api('POST', 'comercial/campanhas', corpo);
  assert.equal(semNum.status, 409); assert.equal(semNum.body.codigo, 'confirmar');
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, confirmar: 3 })).status, 409, 'número errado não envia');
  assert.equal((await ok('GET', 'comercial/campanhas')).length, 0, 'nada ficou gravado');
  const k = await ok('POST', 'comercial/campanhas', { ...corpo, confirmar: 1 }, 'rec');
  assert.equal(k.destinatarios, 1); assert.equal(k.excluidos, 2);
  assert.deepEqual(k.lista.map(x => [x.paciente_id, x.canal, x.destino]), [[sim, 'sms', '900000271']]);
  // tudo o que sai fica no histórico de mensagens existente e no histórico da pessoa
  const hist = D.all('SELECT paciente_id, texto FROM sms_historico WHERE paciente_id IN (?, ?, ?)', sim, nao, sem);
  assert.equal(hist.length, 1); assert.equal(hist[0].paciente_id, sim); assert.match(hist[0].texto, /Aceita/);
  assert.ok((await ok('GET', `comercial/historico?paciente_id=${sim}`)).some(h => /novidades/.test(h.texto || '')));
  // marcou depois da campanha: conta como recuperado
  assert.equal(k.marcaram, 0);
  await marcar(sim, 4);
  assert.equal((await ok('GET', `comercial/campanhas/${k.id}`)).marcaram, 1);
  assert.equal((await ok('GET', 'comercial/indicadores')).recuperados, 1);
  // segmento vazio de elegíveis
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, segmento: { aniversario_mes: 11 }, confirmar: 0 })).status, 400);
});

test('campanhas: aniversário entre duas datas (dá a volta ao ano) e pessoas desmarcadas à mão não recebem', async () => {
  D.run('UPDATE pacientes SET ativo=0'); // segmento limpo
  const P = async (nome, data_nasc) => (await ok('POST', 't/pacientes', { nome, data_nasc, telemovel: '900000281', sms_ok: 1 })).id;
  const a = await P('Faz Anos Dia Dez', '1980-06-10'), b = await P('Faz Anos Dia Doze', '1991-06-12'), c = await P('Faz Anos Depois', '1975-06-20'), d = await P('Faz Anos Em Janeiro', '1960-01-02');
  const ids = async seg => (await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms'] })).lista.map(x => x.id).sort((x, y) => x - y);
  assert.deepEqual(await ids({ aniversario_de: '2026-06-10', aniversario_ate: '2026-06-12' }), [a, b], 'só o dia e o mês contam, com os extremos');
  assert.deepEqual(await ids({ aniversario_de: '2026-06-12' }), [b], 'sem "até": só esse dia');
  assert.deepEqual(await ids({ aniversario_de: '2026-12-28', aniversario_ate: '2027-01-03' }), [d], 'intervalo que passa o fim do ano');
  assert.deepEqual(await ids({ aniversario_de: "x' OR 1=1 --", aniversario_ate: '2026-06-12' }), [a, b, c, d].sort((x, y) => x - y), 'data inválida: o filtro não conta (e não entra no SQL)');
  // desmarcar uma pessoa: o número a confirmar é o que sobra, e ela não recebe
  const corpo = { nome: 'Parabéns', segmento: { aniversario_de: '2026-06-10', aniversario_ate: '2026-06-12' }, canais: ['sms'], modelo_id: MODELO, excluir: ['p' + b] };
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, confirmar: 2 })).status, 409, 'o número tem de ser o de quem recebe mesmo');
  const k = await ok('POST', 'comercial/campanhas', { ...corpo, confirmar: 1 });
  assert.deepEqual(k.lista.map(x => x.paciente_id), [a]); assert.equal(k.excluidos, 0);
  assert.equal(D.all('SELECT 1 FROM sms_historico WHERE paciente_id=?', b).length, 0);
  assert.equal((await api('POST', 'comercial/campanhas', { ...corpo, excluir: ['p' + a, 'p' + b], confirmar: 0 })).status, 400, 'todos desmarcados: nada a enviar');
});

test('campanhas a contactos do funil: só quem deu consentimento; fica no histórico do contacto', async () => {
  D.run("UPDATE contactos SET estado='perdido', perdido_motivo='teste' WHERE estado IN ('novo','contactado','agendado')");
  const com = await novo({ origem: 'Feira', consentimento: true }), semC = await novo({ origem: 'Feira' });
  const seg = { publico: 'contactos', origem: 'Feira' };
  const pv = await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms', 'email'] });
  assert.deepEqual([pv.total, pv.enviaveis, pv.sem_consentimento], [2, 1, 1]);
  const k = await ok('POST', 'comercial/campanhas', { nome: 'Feira', segmento: seg, canais: ['sms', 'email'], modelo_id: MODELO, confirmar: 1 });
  assert.deepEqual(k.lista.map(x => [x.contacto_id, x.canal]), [[com.id, 'sms']], 'só pelo canal em que há contacto');
  assert.equal((await ok('GET', `comercial/contactos/${com.id}`)).historico.length, 1);
  assert.equal((await ok('GET', `comercial/contactos/${semC.id}`)).historico.length, 0);
});

test('limite de segurança: um segmento acima de 500 destinatários não é enviado', async () => {
  D.run('UPDATE pacientes SET ativo=0');
  D.tx(() => { for (let i = 0; i < 501; i++) D.run('INSERT INTO pacientes (numero, nome, telemovel, sms_ok, data_nasc) VALUES (?,?,?,1,?)', 5000 + i, `Massa ${i}`, `9100${String(i).padStart(5, '0')}`, '1990-03-03'); });
  const antes = (await ok('GET', 'comercial/campanhas')).length;
  const r = await api('POST', 'comercial/campanhas', { nome: 'Grande demais', segmento: { aniversario_mes: 3 }, canais: ['sms'], modelo_id: MODELO, confirmar: 501 });
  assert.equal(r.status, 400); assert.match(r.body.error || r.body.erro || JSON.stringify(r.body), /500/);
  assert.equal((await ok('GET', 'comercial/campanhas')).length, antes);
  assert.equal(Number(D.get("SELECT COUNT(*) n FROM sms_historico WHERE telefone LIKE '9100%'").n), 0);
});

test('indicadores: funil, origens, faltas e orçamentos do período; período inválido é recusado', async () => {
  const s = await ok('GET', `comercial/indicadores?de=${dia(-30)}&ate=${HOJE}`, undefined, 'rec');
  assert.deepEqual(s.funil.map(f => f.nome), ['Contactos novos', 'Contactados', 'Agendados', 'Compareceram']);
  const [tot, cont, ag, comp] = s.funil.map(f => f.n);
  assert.ok(tot >= cont && cont >= ag && ag >= comp && comp >= 1, JSON.stringify(s.funil));
  assert.equal(s.por_origem.reduce((a, o) => a + o.n, 0), tot);
  assert.ok(s.faltas.faltas >= 2 && s.faltas.taxa > 0);
  assert.equal(s.orcamentos.em_aberto, 1); assert.equal(s.orcamentos.valor_aberto, 400);
  assert.ok(s.resposta_horas != null && s.sem_resposta >= 0);
  assert.equal((await api('GET', `comercial/indicadores?de=${HOJE}&ate=${dia(-3)}`)).status, 400);
  assert.equal((await ok('GET', `comercial/indicadores?de=${dia(-400)}&ate=${dia(-390)}`)).funil[0].n, 0);
});
