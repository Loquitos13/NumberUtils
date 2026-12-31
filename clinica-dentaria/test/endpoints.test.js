'use strict';
// Matriz de autorização: todos os endpoints × {sem sessão, sessão expirada, trocar_pw, assistente, receção, médico, admin}.
// Também: ficheiros estáticos (path traversal), JSON inválido, corpo demasiado grande, rotas e métodos desconhecidos.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-teste-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');

let port;
// pedido em bruto (sem normalização do caminho pelo cliente); status 0 = sem resposta em 3 s
function pedido(metodo, caminho, { corpo, ck, tipo = 'application/json', headers = {} } = {}) {
  return new Promise(resolve => {
    const h = { ...headers }; if (ck) h.Cookie = ck; if (corpo !== undefined) h['Content-Type'] = tipo;
    const r = http.request({ host: '127.0.0.1', port, path: caminho, method: metodo, headers: h }, res => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, texto: Buffer.concat(ch).toString('utf8') }));
      res.on('error', () => resolve({ status: 0 }));
    });
    r.setTimeout(3000, () => { r.destroy(); resolve({ status: 0, timeout: true }); });
    r.on('error', e => resolve({ status: 0, erro: e.code }));
    r.end(corpo === undefined ? undefined : Buffer.isBuffer(corpo) ? corpo : typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
  });
}
const sid = r => (r.headers['set-cookie'] || [''])[0].split(';')[0];
const login = async (l, p) => { const r = await pedido('POST', '/api/login', { corpo: { login: l, password: p } }); assert.equal(r.status, 200, r.texto); return sid(r); };

const ck = {};
let MD; // médico do utilizador u_medico (o perfil médico só acede aos pacientes que lhe estão atribuídos)
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  ck.admin = await login('admin', 'segredo-de-teste');
  for (const perfil of ['assistente', 'rececao', 'medico', 'trocar']) {
    const r = await pedido('POST', '/api/users', { ck: ck.admin, corpo: { nome: perfil, login: 'u_' + perfil, password: 'provisoria1', perfil: perfil === 'trocar' ? 'rececao' : perfil } });
    assert.equal(r.status, 200, r.texto);
    ck[perfil] = await login('u_' + perfil, 'provisoria1');
    if (perfil !== 'trocar') assert.equal((await pedido('POST', '/api/password', { ck: ck[perfil], corpo: { atual: 'provisoria1', nova: 'nova-pw-' + perfil } })).status, 200);
  }
  ck.expirada = 'sid=sessao-expirada-teste';
  D.run("INSERT INTO sessions VALUES (?, 1, agora('-13 hours'))", require('node:crypto').createHash('sha256').update('sessao-expirada-teste').digest('hex')); // na tabela fica o resumo do token
  ck.nenhuma = undefined;
  D.run("INSERT INTO pacientes (id, numero, nome) VALUES (1, 1, 'Paciente da matriz')"); D.get("SELECT setval(pg_get_serial_sequence('pacientes','id'), 1)"); // id explícito: a sequência do Postgres não avança sozinha
  // as leituras pacientes/1/... têm de encontrar a ficha
  MD = JSON.parse((await pedido('POST', '/api/t/medicos', { ck: ck.admin, corpo: { nome: 'Dr. Matriz' } })).texto).id;
  D.run("UPDATE users SET medico_id=? WHERE login='u_medico'", MD);
  assert.equal((await pedido('POST', '/api/pacientes/1/medicos', { ck: ck.admin, corpo: { medico_id: MD } })).status, 200);
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- inventário de endpoints (router api() em server.js) ----------
// acesso: 'todos' = qualquer utilizador autenticado; 'admin' = só administrador; 'sempre' = também com trocar_pw
const N = 999999; // ids inexistentes: os pedidos não alteram dados
const E = [];
const ep = (acesso, metodo, url, corpo, extra = {}) => E.push({ acesso, metodo, url, corpo, ...extra });
ep('sempre', 'GET', 'me'); ep('sempre', 'POST', 'password', {}); ep('todos', 'PUT', 'aparencia', {}); ep('todos', 'GET', 'dois-passos'); ep('todos', 'POST', 'dois-passos/iniciar', {});
for (const u of ['seguranca', 'seguranca/acessos']) ep('admin', 'GET', u); ep('admin', 'PUT', 'seguranca/rede', {}); ep('admin', 'PUT', 'seguranca/inatividade', {}); ep('admin', 'POST', 'seguranca/cifrar', {});
ep('todos', 'GET', 'config'); ep('admin', 'PUT', 'config', {});
ep('todos', 'GET', 'servicos-frequentes'); ep('todos', 'GET', 'lookups');
ep('admin', 'GET', 'admin'); ep('admin', 'POST', 'admin/demo', {}); ep('admin', 'POST', 'admin/demo-repor', {}); ep('admin', 'GET', 'users'); ep('admin', 'POST', 'users', {}); ep('admin', 'PUT', `users/${N}`, {}); ep('admin', 'DELETE', `users/${N}`);
ep('admin', 'POST', 'importar/pacientes', {});
ep('admin', 'GET', 'importar'); ep('admin', 'GET', 'importar/modelo'); ep('admin', 'GET', `importar/relatorio/${N}`); ep('admin', 'POST', 'importar/analisar', {}); ep('admin', 'POST', 'importar/desfazer', {});
const TABELAS = { especialidades: 1, medicos: 1, gabinetes: 1, estados: 1, razoes_visita: 1, feriados: 1, entidades: 1, servicos: 1, laboratorios: 0, armazens: 1,
  produtos: 0, sms_modelos: 1, pacientes: 0, tratamentos: 0, dentes_condicoes: 0, notas_clinicas: 0, proteses: 0, ivas: 1, bloqueios: 0, lista_espera: 0,
  anamnese_perguntas: 1, anexos: 0, movimentos_stock: 0 };
// README "Permissões": próteses e tratamentos realizados só o admin apaga (ver o teste dos registos clínicos abaixo)
for (const [t, adm] of Object.entries(TABELAS)) {
  ep('todos', 'GET', `t/${t}`); ep('todos', 'GET', `t/${t}/${N}`);
  ep(adm ? 'admin' : 'todos', 'POST', `t/${t}`, {});
  ep(adm ? 'admin' : 'todos', 'PUT', `t/${t}/${N}`, {}, { soNegado: true }); // autorizados: ver o teste "PUT t/<tabela>/<id inexistente>"
  ep(adm || ['proteses', 'anexos'].includes(t) ? 'admin' : 'todos', 'DELETE', `t/${t}/${N}`);
}
ep('admin', 'POST', `pacientes/${N}/medicos`, {}, { rececao: true }); ep('admin', 'DELETE', `pacientes/${N}/medicos/1`, undefined, { rececao: true });
for (const s of ['resumo', 'perio', 'marcacoes', 'em-aberto', 'tratamentos', 'notas', 'anamnese-extra', 'contacorrente']) ep('todos', 'GET', `pacientes/1/${s}`);
ep('todos', 'GET', 'pacientes'); ep('todos', 'GET', 'pacientes?q=a'); ep('todos', 'PUT', `pacientes/${N}/anamnese-extra`, {});
ep('todos', 'POST', `pacientes/${N}/anexos`, undefined, { binario: true });
// Área do paciente na ficha: todos veem o estado e a fotografia; validar o seguro indicado e enviar o convite é da receção e do administrador
ep('todos', 'GET', 'pacientes/1/portal'); ep('todos', 'GET', `pacientes/${N}/foto`); ep('admin', 'POST', `pacientes/${N}/portal`, {}, { rececao: true });
ep('todos', 'PUT', `anamnese/${N}`, {}); ep('todos', 'GET', `perio/${N}`);
ep('todos', 'POST', 'notas', {}); ep('admin', 'DELETE', `notas/${N}`);
ep('todos', 'GET', 'agenda'); ep('todos', 'GET', `marcacoes/${N}`); ep('todos', 'POST', 'marcacoes', {}); ep('todos', 'PUT', `marcacoes/${N}`, {});
ep('todos', 'DELETE', `marcacoes/${N}`); ep('todos', 'GET', 'pesquisa-vagas?medico_id=1'); ep('todos', 'GET', 'bloqueios'); ep('todos', 'GET', 'espera');
ep('todos', 'GET', 'listagens/agenda'); ep('todos', 'GET', 'feriados');
ep('todos', 'GET', 'orcamentos'); ep('todos', 'GET', `orcamentos/${N}`); ep('todos', 'POST', 'orcamentos', {}); ep('todos', 'PUT', `orcamentos/${N}`, {});
ep('todos', 'POST', `orcamentos/${N}/aceitar`, {}); ep('todos', 'POST', `orcamentos/${N}/recusar`, {}); ep('todos', 'DELETE', `orcamentos/${N}`);
ep('todos', 'GET', 'documentos'); ep('todos', 'GET', `documentos/${N}`); ep('todos', 'POST', 'documentos', {}); ep('admin', 'POST', `documentos/${N}/anular`, {}, { rececao: true }); // anular documentos: só administradores e receção
ep('todos', 'POST', `documentos/${N}/email`, {}); ep('todos', 'POST', 'recibos', {}); ep('todos', 'GET', 'devedores');
ep('todos', 'GET', 'stocks/existencias'); ep('todos', 'GET', 'stocks/lotes?produto_id=1'); ep('todos', 'GET', 'stocks/movimentos'); ep('todos', 'POST', 'stocks/transferir', {});
ep('todos', 'GET', 'proteses'); ep('todos', 'GET', 'estatisticas'); ep('todos', 'GET', 'aniversarios'); ep('todos', 'GET', 'revisoes');
ep('todos', 'POST', 'sms/preparar', {}); ep('todos', 'GET', 'sms/historico'); ep('todos', 'GET', 'sms/estado'); ep('todos', 'POST', 'sms/marcar-enviado', {});
ep('admin', 'POST', 'sms/teste', { canal: 'email', para: 'x@exemplo.pt' });
ep('admin', 'POST', 'sms/reenviar', {}, { rececao: true }); // reenviar uma mensagem falhada: administrador e receção
ep('todos', 'GET', 'dashboard'); ep('todos', 'GET', `anexos/${N}/ficheiro`);
ep('admin', 'GET', 'logs'); ep('admin', 'GET', 'backup');
ep('admin', 'GET', 'backup/estado'); ep('admin', 'GET', 'saft/enviados'); ep('admin', 'POST', 'saft/enviado', {});
ep('todos', 'GET', 'config/logo'); ep('admin', 'PUT', 'config/logo', undefined, { binario: true }); ep('admin', 'DELETE', 'config/logo');
ep('todos', 'POST', `documentos/${N}/impressao`, {}); ep('todos', 'POST', `orcamentos/${N}/impressao`, {});
// Cheque-dentista: todos leem (o médico só os dos seus pacientes) e ligam atos; registar, faturar e mudar estados é de admin e receção; a configuração só do admin
ep('todos', 'GET', 'cheques'); ep('todos', 'GET', `cheques/${N}`); ep('todos', 'GET', 'cheques/config'); ep('admin', 'PUT', 'cheques/config', {});
ep('todos', 'POST', `cheques/${N}/atos`, {});
for (const [m, url] of [['POST', 'cheques'], ['PUT', `cheques/${N}`], ['POST', `cheques/${N}/faturar`], ['POST', `cheques/${N}/estado`]]) ep('admin', m, url, {}, { rececao: true });
// Comercial (CRM): admin e receção; médico e assistente 403 (test/comercial.test.js cobre o comportamento)
for (const [m, url, corpo] of [['GET', 'comercial/hoje'], ['GET', 'comercial/contagem'], ['POST', 'comercial/seguimento', {}], ['GET', 'comercial/contactos'], ['POST', 'comercial/contactos', {}],
  ['GET', `comercial/contactos/${N}`], ['PUT', `comercial/contactos/${N}`, {}], ['POST', `comercial/contactos/${N}/paciente`, {}], ['POST', `comercial/contactos/${N}/agendar`, {}],
  ['POST', 'comercial/interacoes', {}], ['GET', 'comercial/historico'], ['GET', 'comercial/origens'], ['GET', 'comercial/campanhas'], ['GET', `comercial/campanhas/${N}`],
  ['POST', 'comercial/campanhas/previsao', {}], ['POST', 'comercial/campanhas', {}], ['GET', 'comercial/indicadores']]) ep('admin', m, url, corpo, { rececao: true });
ep('admin', 'DELETE', `comercial/contactos/${N}`); ep('admin', 'PUT', 'comercial/origens', {});
// Receção: sala de espera, lista de saída e tarefas são de todos (o médico só com os seus pacientes: test/rececao.test.js); "ontem ficou por fazer" é da receção e do admin
ep('todos', 'GET', 'rececao/resumo'); ep('todos', 'GET', 'rececao/equipa'); ep('admin', 'GET', 'rececao/ontem', undefined, { rececao: true });
ep('todos', 'POST', `rececao/marcacoes/${N}/sair`, {}); ep('todos', 'GET', `rececao/saida/${N}`); ep('todos', 'POST', `rececao/saida/${N}/dispensar`, {});
ep('todos', 'GET', 'rececao/tarefas'); ep('todos', 'POST', 'rececao/tarefas', {}); ep('todos', 'PUT', `rececao/tarefas/${N}`, {}); ep('todos', 'DELETE', `rececao/tarefas/${N}`);

// Documentos para assinar (consentimentos.js): todos pedem, assinam e veem (o médico só os dos seus pacientes); os modelos e a anulação são só do administrador
ep('todos', 'GET', 'consentimentos'); ep('todos', 'GET', 'consentimentos?paciente_id=1'); ep('todos', 'GET', 'consentimentos/modelos'); ep('todos', 'POST', 'consentimentos', {});
ep('admin', 'POST', 'consentimentos/modelos', {}); ep('admin', 'PUT', `consentimentos/modelos/${N}`, {}); ep('admin', 'DELETE', `consentimentos/modelos/${N}`);
ep('todos', 'GET', `consentimentos/${N}`); ep('todos', 'GET', `consentimentos/${N}/html`); ep('todos', 'DELETE', `consentimentos/${N}`);
for (const a of ['assinar', 'recusar', 'validar']) ep('todos', 'POST', `consentimentos/${N}/${a}`, {});
ep('admin', 'POST', `consentimentos/${N}/anular`, {});
// Frente ENTIDADES (ronda 4). Convenções: todos leem as tabelas (o preço proposto precisa delas); gravá-las e importá-las é só do administrador;
// os valores a receber são de admin e receção. Autorizações: todos (o médico só as dos seus pacientes: test/atribuicao.test.js).
ep('todos', 'GET', 'convencoes'); ep('todos', 'GET', `convencoes/${N}`); ep('todos', 'GET', 'convencoes/preco?paciente_id=1');
ep('admin', 'PUT', `convencoes/${N}/precos`, {}); ep('admin', 'POST', `convencoes/${N}/importar`, {});
ep('admin', 'GET', 'convencoes/receber', undefined, { rececao: true }); ep('admin', 'POST', 'convencoes/receber/estado', {}, { rececao: true });
ep('todos', 'GET', 'autorizacoes'); ep('todos', 'GET', `autorizacoes/${N}`); ep('todos', 'POST', 'autorizacoes', {}); ep('todos', 'PUT', `autorizacoes/${N}`, {}); ep('todos', 'POST', `autorizacoes/${N}/anular`, {});
// Registos de qualidade: todos registam ciclos e intervenções; a lista de equipamentos é do administrador
ep('todos', 'GET', 'qualidade'); ep('todos', 'GET', 'qualidade/ciclos'); ep('todos', 'POST', 'qualidade/ciclos', {}); ep('todos', 'POST', `qualidade/ciclos/${N}/anular`, {});
ep('admin', 'POST', 'qualidade/equipamentos', {}); ep('admin', 'PUT', `qualidade/equipamentos/${N}`, {});
ep('todos', 'GET', `qualidade/equipamentos/${N}/registos`); ep('todos', 'POST', `qualidade/equipamentos/${N}/registos`, {}); ep('todos', 'POST', `qualidade/registos/${N}/anular`, {});
// Encomendas a fornecedores e validades: como os stocks, todos
ep('todos', 'GET', 'encomendas'); ep('todos', 'GET', 'encomendas/validades'); ep('todos', 'GET', `encomendas/${N}`); ep('todos', 'POST', 'encomendas', {}); ep('todos', 'PUT', `encomendas/${N}`, {});
for (const a of ['enviar', 'receber', 'anular']) ep('todos', 'POST', `encomendas/${N}/${a}`, {});
// Mensagens que trabalham sozinhas (automacoes.js): avisar a lista de espera e ver as avaliações, admin e receção; a configuração, o ensaio e a pré-visualização só o administrador
for (const [m, url, corpo] of [['GET', 'automacoes/vagas?de=2031-01-01'], ['GET', `automacoes/vaga?medico_id=${N}&inicio=2031-01-01T10:00&fim=2031-01-01T10:30`], ['POST', 'automacoes/vaga', {}], ['GET', 'automacoes/avaliacoes']]) ep('admin', m, url, corpo, { rececao: true });
ep('admin', 'GET', 'automacoes'); ep('admin', 'GET', 'automacoes/retorno/ensaio'); ep('admin', 'POST', 'automacoes/previa', {});
// pedidos de vaga («Quero esta vaga»): validam a receção e o administrador; aceitar/arquivar e registar avaliações à mão: só o administrador
for (const [m, url] of [['GET', 'automacoes/vagas/pedidos'], ['POST', `automacoes/vaga-aceitar/${N}`], ['POST', `automacoes/vaga-recusar/${N}`], ['GET', `automacoes/vaga-fila/${N}`], ['POST', `automacoes/vaga-atribuir/${N}`], ['POST', `automacoes/vaga-pendente/${N}`]]) ep('admin', m, url, m === 'POST' ? {} : undefined, { rececao: true });
ep('admin', 'POST', 'automacoes/avaliacoes', {}); ep('admin', 'POST', `automacoes/avaliacoes/${N}`, {});
// Registo clínico: todos leem os modelos e as definições e registam no ato; gerir modelos e a categoria de cada tratamento é só do administrador
for (const s of ['plano', 'implantes', 'imagens']) ep('todos', 'GET', `pacientes/1/${s}`);
ep('todos', 'POST', `pacientes/${N}/plano/aceitar`, {}); ep('todos', 'POST', `pacientes/${N}/plano/repor`, {});
ep('todos', 'GET', 'clinico/definicoes'); ep('todos', 'GET', 'clinico/modelos');
ep('admin', 'POST', 'clinico/modelos', {}); ep('admin', 'PUT', `clinico/modelos/${N}`, {}); ep('admin', 'DELETE', `clinico/modelos/${N}`); ep('admin', 'PUT', `clinico/servicos/${N}`, {});
ep('todos', 'PUT', `clinico/atos/${N}`, {}); ep('todos', 'GET', `clinico/atos/${N}/implante`);
ep('todos', 'PUT', `clinico/imagens/${N}/miniatura`, {}); ep('todos', 'GET', `clinico/imagens/${N}/miniatura`);

const PERFIS = ['nenhuma', 'expirada', 'trocar', 'assistente', 'rececao', 'medico', 'admin'];
function esperado(acesso, perfil, rececao) { // rececao: rota de admin que a receção também usa
  if (perfil === 'nenhuma' || perfil === 'expirada') return 401;
  if (perfil === 'trocar') return acesso === 'sempre' ? 'ok' : 403;
  if (acesso === 'admin' && perfil !== 'admin') return rececao && perfil === 'rececao' ? 'ok' : 403;
  return 'ok'; // autorizado: tudo menos 401/403, sem erro 5xx e com resposta
}

test(`inventário: ${E.length} endpoints × ${PERFIS.length} perfis`, () => assert.ok(E.length > 120));

for (const e of E) {
  test(`${e.metodo} /api/${e.url} [${e.acesso}]`, e.todo ? { todo: e.todo } : {}, async () => {
    const falhas = [];
    for (const perfil of PERFIS) {
      if (e.soNegado && esperado(e.acesso, perfil, e.rececao) === 'ok') continue;
      const opt = { ck: ck[perfil] };
      if (e.binario) { opt.corpo = Buffer.from('%PDF-1.4 teste'); opt.tipo = 'application/octet-stream'; } else if (e.corpo !== undefined) opt.corpo = e.corpo;
      const r = await pedido(e.metodo, '/api/' + e.url, opt);
      const exp = e.semMedico && perfil === 'medico' ? 403 : esperado(e.acesso, perfil, e.rececao);
      // 404 só é resposta válida quando o pedido usa um id inexistente (senão a rota pode ter desaparecido)
      const bom = exp === 'ok' ? r.status && ![401, 403].includes(r.status) && r.status < 500 && (r.status !== 404 || e.url.includes(String(N))) : r.status === exp;
      if (!bom) falhas.push(`${perfil}: esperado ${exp}, obtido ${r.status}${r.timeout ? ' (sem resposta)' : ''} ${(r.texto || '').slice(0, 80)}`);
    }
    assert.deepEqual(falhas, []);
  });
}

// ---------- totais de faturação por perfil ----------
// admin e receção veem a clínica; o médico só os seus atos e as suas consultas, e nenhum total da clínica; o assistente não vê valores em euros
test('estatísticas e painel por perfil: a faturação da clínica só chega a admin e receção', async () => {
  const j = async (perfil, url) => { const r = await pedido('GET', '/api/' + url, { ck: ck[perfil] }); assert.equal(r.status, 200, r.texto); return { o: JSON.parse(r.texto), texto: r.texto }; };
  const post = async (url, corpo) => { const r = await pedido('POST', '/api/' + url, { ck: ck.admin, corpo }); assert.equal(r.status, 200, r.texto); return JSON.parse(r.texto); };
  const antes = (await j('admin', 'estatisticas')).o.kpi, antesD = (await j('admin', 'dashboard')).o;
  const outro = (await post('t/medicos', { nome: 'Dra. Outra Pessoa', comissao_pct: 40 })).id;
  const p2 = (await post('t/pacientes', { nome: 'Paciente Alheio', data_nasc: '1980-05-20' })).id;
  const L = (preco, extra = {}) => ({ descricao: 'Consulta', preco, iva: 0, ...extra });
  await post('documentos', { tipo: 'FR', paciente_id: 1, medico_id: MD, linhas: [L(100)] });               // ato do médico: 100
  await post('documentos', { tipo: 'FR', paciente_id: p2, medico_id: outro, linhas: [L(251.37)] });        // ato de outro médico
  const t = (await post('t/tratamentos', { paciente_id: 1, medico_id: MD, descricao: 'Selante', preco: 30, estado: 'realizado', data: new Date().toISOString().slice(0, 10) })).id;
  await post('documentos', { tipo: 'FR', paciente_id: 1, medico_id: outro, linhas: [L(30, { descricao: 'Selante', tratamento_id: t })] }); // documento de outro, ato do médico: conta para quem fez o ato
  const hoje = new Date(); const ini = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
  await post('marcacoes', { paciente_id: 1, medico_id: MD, inicio: `${ini}T09:00`, fim: `${ini}T09:30` });
  await post('marcacoes', { paciente_id: p2, medico_id: outro, inicio: `${ini}T10:00`, fim: `${ini}T10:30` });
  const r2 = v => Math.round(v * 100) / 100;

  for (const perfil of ['admin', 'rececao']) {
    const { o: e } = await j(perfil, 'estatisticas'), { o: d } = await j(perfil, 'dashboard');
    assert.equal(e.ambito, 'clinica', perfil);
    assert.deepEqual([r2(e.kpi.faturado - antes.faturado), r2(e.kpi.recebido - antes.recebido)], [381.37, 381.37], perfil);
    assert.equal(typeof e.kpi.emDivida, 'number', perfil);
    assert.deepEqual(e.fatMedico.map(f => [f.nome, f.total]).sort(), [['Dr. Matriz', 130], ['Dra. Outra Pessoa', 251.37]], perfil);
    assert.equal(e.fatMedico.find(f => f.nome === 'Dra. Outra Pessoa').comissao, 100.55, perfil);
    assert.ok(e.recebMetodo.length && e.porMedico.length === 2, perfil);
    assert.deepEqual([r2(d.faturado_hoje - antesD.faturado_hoje), r2(d.recebido_hoje - antesD.recebido_hoje), d.ambito], [381.37, 381.37, 'clinica'], perfil);
  }

  const { o: e, texto } = await j('medico', 'estatisticas'), { o: d, texto: textoD } = await j('medico', 'dashboard');
  assert.equal(e.ambito, 'medico');
  assert.deepEqual([e.kpi.faturado, e.kpi.recebido, e.kpi.emDivida], [130, undefined, undefined], 'só os seus atos; nada recebido nem dívida da clínica');
  assert.deepEqual(e.fatMedico.map(f => [f.nome, f.total]), [['Dr. Matriz', 130]]);
  assert.deepEqual(e.fatMes.map(f => f.total), [130]);
  assert.deepEqual(e.recebMetodo, []);
  assert.deepEqual(e.porMedico.map(f => [f.nome, f.n]), [['Dr. Matriz', 1]]);
  assert.deepEqual([e.kpi.marcacoes, e.kpi.novos], [1, 1], 'as suas consultas e os pacientes novos que lhe estão atribuídos');
  assert.deepEqual(e.topServicos.map(s => s.nome), ['Selante']);
  assert.deepEqual([d.faturado_hoje, 'recebido_hoje' in d, d.ambito], [130, false, 'medico']);
  for (const t_ of [texto, textoD]) assert.ok(!/381[.,]37|251[.,]37|Outra Pessoa|Paciente Alheio/.test(t_.replace(/"hoje":\[.*?\],"proteses/, '')), 'nenhum número nem nome de outro médico: ' + t_.slice(0, 300));
  // o período pedido não alarga o que o médico vê, e o médico sem médico associado não vê números de ninguém
  assert.equal((await j('medico', 'estatisticas?de=2000-01-01&ate=2100-01-01')).o.kpi.faturado, 130);
  D.run("UPDATE users SET medico_id=NULL WHERE login='u_medico'");
  try {
    const s = (await j('medico', 'estatisticas')).o;
    assert.deepEqual([s.kpi.faturado, s.kpi.marcacoes, s.fatMedico, s.porMedico, (await j('medico', 'dashboard')).o.faturado_hoje], [0, 0, [], [], 0]);
  } finally { D.run("UPDATE users SET medico_id=? WHERE login='u_medico'", MD); }

  const { o: a } = await j('assistente', 'estatisticas'), { o: da } = await j('assistente', 'dashboard');
  assert.equal(a.ambito, 'atividade');
  assert.deepEqual([a.kpi.faturado, a.kpi.recebido, a.kpi.emDivida, a.fatMedico, a.fatMes, a.recebMetodo], [undefined, undefined, undefined, [], [], []]);
  assert.ok(a.kpi.marcacoes >= 2 && a.topServicos.every(s => !('valor' in s)), 'vê a atividade, sem euros');
  assert.deepEqual(['faturado_hoje' in da, 'recebido_hoje' in da, da.ambito], [false, false, 'atividade']);
});

test('PUT t/<tabela>/<id inexistente> responde 404', async () => {
  for (const t of ['pacientes', 'especialidades']) assert.equal((await pedido('PUT', `/api/t/${t}/${N}`, { ck: ck.admin, corpo: { nome: 'x' } })).status, 404, t);
});

test('login público, rotas desconhecidas → 401 sem sessão e 404 com sessão', async () => {
  assert.equal((await pedido('POST', '/api/login', { corpo: {} })).status, 401);
  assert.equal((await pedido('GET', '/api/nao-existe')).status, 401);
  assert.equal((await pedido('GET', '/api/nao-existe', { ck: ck.admin })).status, 404);
  assert.equal((await pedido('GET', '/api/t/users', { ck: ck.admin })).status, 404); // users/sessions/config não estão no CRUD genérico
  assert.equal((await pedido('GET', '/api/t/sessions', { ck: ck.admin })).status, 404);
  assert.equal((await pedido('GET', '/api/t/config', { ck: ck.admin })).status, 404);
  assert.equal((await pedido('PATCH', '/api/pacientes', { ck: ck.admin })).status, 404);
  assert.equal((await pedido('GET', '/api/pacientes/1/desconhecido', { ck: ck.admin })).status, 404);
  assert.equal((await pedido('GET', '/api/pacientes/1/documentos', { ck: ck.admin })).status, 404); // removidas: o cliente não as usa
  assert.equal((await pedido('GET', '/api/anamnese/1', { ck: ck.admin })).status, 404);
});

test('métodos não suportados em rotas só de leitura', async () => {
  for (const [m, u] of [['DELETE', 'lookups'], ['POST', 'agenda'], ['DELETE', 'dashboard'], ['PUT', 'devedores'], ['POST', 'revisoes'], ['DELETE', 'me'], ['GET', 'logout'], ['GET', 'login']])
    assert.ok([404, 405].includes((await pedido(m, '/api/' + u, { ck: ck.admin, corpo: m === 'DELETE' || m === 'GET' ? undefined : {} })).status), `${m} ${u}`);
  assert.equal((await pedido('GET', '/api/me', { ck: ck.admin })).status, 200, 'GET /api/logout não termina a sessão');
});

test('apagar registos clínicos: realizados e próteses só o admin; plano e odontograma qualquer perfil (com registo no log)', async () => {
  const novo = async (t, corpo) => JSON.parse((await pedido('POST', '/api/t/' + t, { ck: ck.admin, corpo })).texto).id;
  const pid = await novo('pacientes', { nome: 'Paciente Apagar', medico_id: MD });
  const realizado = await novo('tratamentos', { paciente_id: pid, descricao: 'Restauração', estado: 'realizado' });
  const planeado = await novo('tratamentos', { paciente_id: pid, descricao: 'Destartarização', estado: 'planeado' });
  const condicao = await novo('dentes_condicoes', { paciente_id: pid, dente: 11, condicao: 'carie' });
  const protese = await novo('proteses', { paciente_id: pid, descricao: 'Coroa' });
  for (const [u, id] of [['tratamentos', realizado], ['proteses', protese]])
    assert.equal((await pedido('DELETE', `/api/t/${u}/${id}`, { ck: ck.rececao })).status, 403, u);
  for (const [u, id] of [['tratamentos', planeado], ['dentes_condicoes', condicao]]) {
    assert.equal((await pedido('DELETE', `/api/t/${u}/${id}`, { ck: ck.medico })).status, 200, u);
    assert.ok(D.get('SELECT 1 FROM logs WHERE acao=? AND detalhe=?', `eliminar ${u}`, `id=${id}`), `log ${u}`);
  }
  for (const [u, id] of [['tratamentos', realizado], ['proteses', protese]])
    assert.equal((await pedido('DELETE', `/api/t/${u}/${id}`, { ck: ck.admin })).status, 200, u);
});

// desfazer um engano no próprio dia (odontograma: "Desfazer" depois de cada registo). O que decide é feito_em, que só o servidor escreve.
test('desfazer no próprio dia: um ato dado como feito hoje pode ser apagado ou voltar a «por fazer» por quem o registou; os dos outros e os antigos continuam só para o admin', async () => {
  const HOJE = new Date().toLocaleDateString('sv'); // a data local, como a vê o servidor
  const post = async (c, corpo) => { const r = await pedido('POST', '/api/t/tratamentos', { ck: c, corpo }); assert.equal(r.status, 200, r.texto); return JSON.parse(r.texto); };
  // feito agora → apaga-se (e fica no registo de atividade)
  const a = await post(ck.medico, { paciente_id: 1, medico_id: MD, descricao: 'RX periapical', dente: '16', estado: 'realizado', data: HOJE });
  assert.equal(String(a.feito_em).slice(0, 10), HOJE, 'feito_em fica com o momento em que o ato foi dado como feito');
  assert.equal((await pedido('DELETE', `/api/t/tratamentos/${a.id}`, { ck: ck.rececao })).status, 403, 'só quem o registou (ou o administrador)');
  assert.equal((await pedido('DELETE', `/api/t/tratamentos/${a.id}`, { ck: ck.medico })).status, 200);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='desfazer ato feito' AND detalhe LIKE ?", `id=${a.id} %`), 'o desfazer fica registado');
  // do plano → feito → volta a «por fazer»
  const b = await post(ck.medico, { paciente_id: 1, medico_id: MD, descricao: 'Restauração', dente: '26', estado: 'planeado' });
  assert.equal(b.feito_em, null);
  assert.equal((await pedido('PUT', `/api/t/tratamentos/${b.id}`, { ck: ck.assistente, corpo: { estado: 'realizado', data: HOJE } })).status, 200);
  assert.equal((await pedido('PUT', `/api/t/tratamentos/${b.id}`, { ck: ck.assistente, corpo: { estado: 'planeado' } })).status, 200);
  assert.deepEqual(D.get('SELECT estado, feito_em, feito_por FROM tratamentos WHERE id=?', b.id), { estado: 'planeado', feito_em: null, feito_por: null });
  // feito noutro dia: nem apagar nem voltar atrás, mesmo que o pedido traga feito_em ou a data de hoje
  const c = await post(ck.medico, { paciente_id: 1, medico_id: MD, descricao: 'Endodontia', dente: '36', estado: 'realizado', data: HOJE });
  D.run("UPDATE tratamentos SET feito_em=agora('-2 days') WHERE id=?", c.id);
  assert.equal((await pedido('PUT', `/api/t/tratamentos/${c.id}`, { ck: ck.medico, corpo: { feito_em: HOJE + ' 10:00:00', feito_por: 1, data: HOJE, notas: 'x' } })).status, 200);
  assert.notEqual(D.get('SELECT substr(feito_em,1,10) d FROM tratamentos WHERE id=?', c.id).d, HOJE, 'feito_em não se escreve pelo pedido');
  for (const p of ['medico', 'rececao', 'assistente']) {
    assert.equal((await pedido('DELETE', `/api/t/tratamentos/${c.id}`, { ck: ck[p] })).status, 403, p);
    assert.equal((await pedido('PUT', `/api/t/tratamentos/${c.id}`, { ck: ck[p], corpo: { estado: 'planeado' } })).status, 403, p);
  }
  // uma oferta já foi uma decisão de cobrança: não se desfaz por aqui
  const d = await post(ck.medico, { paciente_id: 1, medico_id: MD, descricao: 'Polimento', estado: 'realizado', data: HOJE });
  D.run("UPDATE tratamentos SET oferta_motivo='cortesia' WHERE id=?", d.id);
  assert.equal((await pedido('DELETE', `/api/t/tratamentos/${d.id}`, { ck: ck.medico })).status, 403);
  assert.equal((await pedido('DELETE', `/api/t/tratamentos/${c.id}`, { ck: ck.admin })).status, 200);
});

test('JSON inválido → 400 com sessão; sem sessão → 401 sem ler o corpo', async () => {
  for (const c of ['{', '{"a":', 'nao json', '\u0000', '[1,]']) {
    assert.equal((await pedido('POST', '/api/notas', { ck: ck.admin, corpo: c })).status, 400, c);
    assert.equal((await pedido('POST', '/api/notas', { corpo: c })).status, 401, c);
  }
});

test('JSON profundamente aninhado não derruba o servidor', async () => {
  const r = await pedido('POST', '/api/notas', { ck: ck.admin, corpo: '['.repeat(1e6) + ']'.repeat(1e6) });
  assert.ok(r.status === 400 || r.status === 413, String(r.status));
  assert.equal((await pedido('GET', '/api/me', { ck: ck.admin })).status, 200);
});

test('corpo acima de 5 MB → resposta 413', async () => {
  const r = await pedido('POST', '/api/notas', { ck: ck.admin, corpo: JSON.stringify({ texto: 'x'.repeat(6e6) }) });
  assert.equal(r.status, 413, JSON.stringify(r));
});

test('o servidor continua a responder depois de um corpo gigante', async () => {
  await pedido('POST', '/api/notas', { ck: ck.admin, corpo: JSON.stringify({ texto: 'x'.repeat(6e6) }) });
  assert.equal((await pedido('GET', '/api/me', { ck: ck.admin })).status, 200);
});

test('parâmetros numéricos inválidos não dão erro 500 (nem expõem SQL)', async () => {
  for (const u of ['servicos-frequentes?medico_id=abc', 'servicos-frequentes?medico_id=1%20OR%201', 'pacientes?limit=Infinity', 'pacientes?limit=1e999', 'pacientes?limit=-1', 'pacientes?limit=abc']) {
    const r = await pedido('GET', '/api/' + u, { ck: ck.admin });
    assert.ok(r.status < 500, `${u}: ${r.status} ${r.texto.slice(0, 100)}`);
    assert.doesNotMatch(r.texto, /SQL|no such|column/i, u);
  }
});

test('stocks/existencias?armazem_id inválido → 400; válido filtra pelo armazém', async () => {
  for (const a of ['x', '1 OR 1', '1.5']) assert.equal((await pedido('GET', `/api/stocks/existencias?armazem_id=${encodeURIComponent(a)}`, { ck: ck.admin })).status, 400, a);
  const prod = JSON.parse((await pedido('POST', '/api/t/produtos', { ck: ck.admin, corpo: { nome: 'Luvas Armazém', ativo: 1 } })).texto).id;
  assert.equal((await pedido('POST', '/api/t/movimentos_stock', { ck: ck.admin, corpo: { produto_id: prod, armazem_id: 1, tipo: 'entrada', qtd: 7 } })).status, 200);
  const qtd = async a => JSON.parse((await pedido('GET', `/api/stocks/existencias${a}`, { ck: ck.admin })).texto).find(p => p.id === prod).qtd;
  assert.deepEqual([await qtd('?armazem_id=1'), await qtd('?armazem_id=2'), await qtd('')], [7, 0, 7]);
});

test('pacientes?limit fica entre 1 e 1000', async () => {
  D.tx(() => { for (let i = 0; i < 1001; i++) D.run('INSERT INTO pacientes (numero, nome, ativo) VALUES (?,?,1)', 500000 + i, 'Limite ' + i); });
  const n = async l => JSON.parse((await pedido('GET', '/api/pacientes?limit=' + l, { ck: ck.admin })).texto).length;
  assert.equal(await n(-1), 1);
  assert.equal(await n(2), 2);
  assert.equal(await n('abc'), 200); // por omissão
  assert.equal(await n(100000), 1000);
  assert.equal(await n('Infinity'), 1000);
});

test('t/pacientes (lista) devolve no máximo 1000 fichas e sem fotografias; a ficha por id traz a foto', async () => {
  const foto = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  const id = JSON.parse((await pedido('POST', '/api/t/pacientes', { ck: ck.admin, corpo: { data_nasc: '1980-05-20', nome: 'Com Foto', foto } })).texto).id;
  const lista = JSON.parse((await pedido('GET', '/api/t/pacientes', { ck: ck.admin })).texto);
  assert.equal(lista.length, 1000);
  assert.ok(lista.every(p => !('foto' in p) && p.nome));
  assert.deepEqual(JSON.parse((await pedido('GET', `/api/t/pacientes?id=${id}`, { ck: ck.admin })).texto).map(p => p.nome), ['Com Foto']);
  assert.equal(JSON.parse((await pedido('GET', `/api/t/pacientes/${id}`, { ck: ck.admin })).texto).foto, foto);
});

test('erro 500 não expõe detalhes internos (só no console)', async () => {
  const orig = D.getConfig, err = console.error; const vistos = [];
  D.getConfig = () => { throw new Error('detalhe-secreto /caminho/clinica.db'); };
  console.error = (...a) => vistos.push(a.map(String).join(' '));
  try {
    const r = await pedido('GET', '/api/config', { ck: ck.admin });
    assert.equal(r.status, 500);
    assert.equal(JSON.parse(r.texto).erro, 'Erro interno');
  } finally { D.getConfig = orig; console.error = err; }
  assert.ok(vistos.some(v => v.includes('detalhe-secreto')));
});

// ---------- listagem de ocupação ----------
test('listagens/ocupacao e agenda/confirmar recusam intervalos acima de 1 ano (400)', async () => {
  for (const t of ['ocupacao', 'agenda', 'confirmar']) {
    for (const [de, ate] of [['2024-01-01', '2025-12-31'], ['1900-01-01', '2100-12-31'], ['abc', '2025-01-01']]) {
      const r = await pedido('GET', `/api/listagens/${t}?de=${de}&ate=${ate}`, { ck: ck.medico });
      assert.equal(r.status, 400, `${t} ${de}..${ate}: ${r.status}`);
    }
    assert.equal((await pedido('GET', `/api/listagens/${t}?de=2025-01-01&ate=2025-12-31`, { ck: ck.medico })).status, 200, t);
  }
});

test('listagens/ocupacao de um mês: valores calculados à mão', async () => {
  const cfgAntes = JSON.parse((await pedido('GET', '/api/config', { ck: ck.admin })).texto);
  const cfg = { agenda_inicio: '08:00', agenda_fim: '20:00', agenda_dias: '1,2,3,4,5', feriado_pascoa: '1', feriado_sexta_santa: '1', feriado_carnaval: '0', feriado_corpo_deus: '0' };
  assert.equal((await pedido('PUT', '/api/config', { ck: ck.admin, corpo: cfg })).status, 200);
  try {
    const md = JSON.parse((await pedido('POST', '/api/t/medicos', { ck: ck.admin, corpo: { nome: 'Dra. Ocupação', ativo: 1 } })).texto).id;
    D.run("INSERT INTO feriados (nome, data, fixo) VALUES ('Dia da Liberdade', '04-25', 1)");
    const est = n => D.get('SELECT id FROM estados WHERE nome=?', n)?.id ?? D.run('INSERT INTO estados (nome, categoria) VALUES (?,?)', n, { Faltou: 'FALTAS', Desmarcada: 'INATIVAS' }[n] || 'OUTRAS').lastInsertRowid;
    const pac = JSON.parse((await pedido('POST', '/api/t/pacientes', { ck: ck.admin, corpo: { data_nasc: '1980-05-20', nome: 'Paciente Ocupação' } })).texto).id;
    const marc = (i, f, e) => D.run('INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id) VALUES (?,?,?,?,?)', pac, md, i, f, est(e));
    marc('2030-04-02T09:00', '2030-04-02T10:00', 'Marcada');     // 60
    marc('2030-04-02T10:00', '2030-04-02T10:30', 'Faltou');      // faltas não contam
    marc('2030-04-03T14:00', '2030-04-03T14:45', 'Confirmada');  // 45
    marc('2030-04-03T15:00', '2030-04-03T15:30', 'Desmarcada');  // inativas não contam
    marc('2030-04-06T09:00', '2030-04-06T09:30', 'Marcada');     // sábado (fora dos dias de agenda)
    marc('2030-04-25T09:00', '2030-04-25T10:00', 'Marcada');     // feriado fixo
    marc('2030-04-19T09:00', '2030-04-19T10:00', 'Marcada');     // Sexta-feira Santa 2030
    marc('2030-04-30T19:30', '2030-04-30T20:00', 'Marcada');     // 30, último dia
    marc('2030-03-29T09:00', '2030-03-29T10:00', 'Marcada');     // fora do intervalo
    marc('2030-05-01T09:00', '2030-05-01T10:00', 'Marcada');     // fora do intervalo
    const bl = (i, f) => D.run("INSERT INTO bloqueios (medico_id, inicio, fim, tipo) VALUES (?,?,?,'ausencia')", md, i, f);
    bl('2030-04-03T08:00', '2030-04-03T12:00'); // 240
    bl('2030-04-10T18:00', '2030-04-10T22:00'); // 120 (corta às 20:00)
    bl('2030-04-15T00:00', '2030-04-16T23:59'); // 2 × 720
    const r = await pedido('GET', `/api/listagens/ocupacao?de=2030-04-01&ate=2030-04-30&medico_id=${md}`, { ck: ck.rececao });
    assert.equal(r.status, 200, r.texto);
    // abril 2030: 22 dias úteis − 19/4 (Sexta Santa) − 25/4 = 20 dias × 12 h = 240 h; bloqueado 1800 min = 30 h
    assert.deepEqual(JSON.parse(r.texto).rows, [{ medico_nome: 'Dra. Ocupação', marcacoes: 3, horas_disp: 210, horas_ocup: 2.25, taxa: 1.07 }]);
  } finally {
    await pedido('PUT', '/api/config', { ck: ck.admin, corpo: Object.fromEntries(Object.keys(cfg).map(k => [k, cfgAntes[k]])) });
  }
});

// ---------- ficheiros estáticos ----------
const SEGREDO = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').slice(0, 60);
test('ficheiros estáticos: index e 404', async () => {
  assert.equal((await pedido('GET', '/')).status, 200);
  assert.equal((await pedido('GET', '/nao-existe.js')).status, 404);
});
const TRAVESSIAS = ['/../server.js', '/..%2fserver.js', '/%2e%2e/server.js', '/%2e%2e%2fserver.js', '/%2E%2E%2Fserver.js', '/..\\server.js', '/..%5cserver.js',
  '/%5c..%5cserver.js', '/....//server.js', '/%252e%252e%252fserver.js', '/public/../server.js', '/..%2f..%2f..%2fetc%2fpasswd', '/%2e%2e%2f%2e%2e%2fetc/passwd',
  '/..%c0%afserver.js', '/index.html/..%2f..%2fserver.js', '/./../db.js', '/..%2fdata%2fclinica.db', `/..%2f${path.basename(dir)}`];
for (const p of TRAVESSIAS) test(`path traversal não expõe ficheiros: ${p}`, async () => {
  const r = await pedido('GET', p);
  assert.ok(r.status !== 200 || !r.texto.includes(SEGREDO), `${p} → ${r.status}`);
  assert.ok(!/root:x:0/.test(r.texto || ''));
  assert.ok(r.status > 0 && r.status < 500, `${p} → ${r.status}`);
});
test('path traversal com byte nulo → 4xx, nunca 500', async () => {
  for (const p of ['/%00', '/index.html%00.js', '/..%00/server.js']) {
    const r = await pedido('GET', p);
    assert.ok(r.status >= 400 && r.status < 500, `${p} → ${r.status} ${r.texto}`);
  }
});

test('painel do administrador: estado do sistema numa leitura, sem segredos', async () => {
  const r = await pedido('GET', '/api/admin', { ck: ck.admin }), p = JSON.parse(r.texto);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(p).sort(), ['alojamento', 'atividade', 'cheques', 'convencoes', 'copia', 'dados', 'fiscal', 'mensagens', 'numeros', 'qualidade', 'saft', 'segredos', 'utilizadores', 'versao']);
  assert.equal(p.fiscal.ambiente, 'preparacao');
  assert.ok(p.numeros.pacientes >= 0 && p.dados.base_bytes > 0 && p.utilizadores.sessoes.length >= 1);
  assert.doesNotMatch(JSON.stringify(p), /pass_hash|PRIVATE KEY|token/i);
});

test('admin/demo-repor: fora de uma instalação de demonstração alojada não apaga nada', async () => {
  const antes = D.get('SELECT COUNT(*)::int n FROM pacientes').n;
  const r = await pedido('POST', '/api/admin/demo-repor', { ck: ck.admin, corpo: { password: 'admin' } });
  assert.equal(r.status, 400); assert.match(r.texto, /demonstração alojada/);
  assert.equal(D.get('SELECT COUNT(*)::int n FROM pacientes').n, antes);
});
