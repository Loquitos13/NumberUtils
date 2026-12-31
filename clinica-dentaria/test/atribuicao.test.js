'use strict';
// Atribuição de pacientes a médicos: o perfil "medico" só acede aos pacientes que lhe estão atribuídos.
// Matriz: médico A atribuído a P1 e não a P2 → cada rota de paciente dá P1 ≠ 403 e P2 = 403 (codigo nao_atribuido).
// Um teste lê o router de server.js: uma rota nova que não esteja classificada aqui faz falhar a suite.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-atrib-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');

let port;
function pedido(metodo, url, { corpo, ck, tipo = 'application/json' } = {}) {
  return new Promise(resolve => {
    const h = {}; if (ck) h.Cookie = ck; if (corpo !== undefined) h['Content-Type'] = tipo;
    const r = http.request({ host: '127.0.0.1', port, path: '/api/' + url, method: metodo, headers: h }, res => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => {
        const texto = Buffer.concat(ch).toString('utf8'); let json; try { json = JSON.parse(texto); } catch { /* binário */ }
        resolve({ status: res.statusCode, texto, json });
      });
    });
    r.on('error', e => resolve({ status: 0, texto: e.code }));
    r.end(corpo === undefined ? undefined : Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
  });
}
const ok = async (metodo, url, corpo, quem = 'admin') => {
  const r = await pedido(metodo, url, { corpo, ck: ck[quem] });
  assert.ok(r.status === 200, `${quem} ${metodo} ${url}: ${r.status} ${r.texto.slice(0, 200)}`);
  return r.json;
};

// devolve o cookie da sessão
const entrar = (login, password) => new Promise(res => {
  const q = http.request({ host: '127.0.0.1', port, path: '/api/login', method: 'POST', headers: { 'Content-Type': 'application/json' } }, s => { s.resume(); res((s.headers['set-cookie'] || [''])[0].split(';')[0]); });
  q.end(JSON.stringify({ login, password }));
});
const ck = {};
let MA, MB, P1, P2, ISE, MODELO;
const DIA = k => new Date(Date.now() + k * 864e5).toISOString().slice(0, 10);
const HOJE = DIA(0);
let hora = 0; // cada marcação criada no teste num horário diferente
const proxHorario = () => { const h = 8 + (hora % 10), d = `2031-0${1 + Math.floor(hora / 10) % 9}-${String(1 + Math.floor(hora / 90) % 28).padStart(2, '0')}`; hora++; return [`${d}T${String(h).padStart(2, '0')}:00`, `${d}T${String(h).padStart(2, '0')}:30`]; };

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  ck.admin = await entrar('admin', 'segredo-de-teste');
  MA = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa', ativo: 1 })).id;
  MB = (await ok('POST', 't/medicos', { nome: 'Dr. Beta', ativo: 1 })).id;
  for (const [login, perfil, medico_id] of [['medA', 'medico', MA], ['medB', 'medico', MB], ['medSem', 'medico', null], ['rececao', 'rececao', null], ['assistente', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    ck[login] = await entrar(login, 'provisoria1');
  }
  ISE = D.get("SELECT id FROM ivas WHERE codigo='ISE'").id;
  MODELO = D.get('SELECT id FROM sms_modelos LIMIT 1').id;
  // P1 é da Dra. Alfa (médico assistente na ficha); P2 só tem o Dr. Beta (via marcação da receção)
  P1 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Visível', medico_id: MA })).id;
  P2 = (await ok('POST', 't/pacientes', { nome: 'Paciente Segredo', data_nasc: '1980-' + HOJE.slice(5), ativo: 1 })).id;
  const [i, f] = proxHorario();
  await ok('POST', 'marcacoes', { paciente_id: P2, medico_id: MB, inicio: i, fim: f, forcar: true }, 'rececao');
  // P2 aparece em todas as listas para a receção: dívida, pagamento, aniversário hoje, espera, próteses, SMS, marcações do último mês
  await ok('POST', 'documentos', { tipo: 'FT', paciente_id: P2, medico_id: MB, linhas: [{ descricao: 'Consulta', preco: 40, iva_id: ISE }] });
  await ok('POST', 'documentos', { tipo: 'FR', paciente_id: P2, medico_id: MB, linhas: [{ descricao: 'RX', preco: 15, iva_id: ISE }] });
  const est = n => D.get('SELECT id FROM estados WHERE nome=?', n).id;
  for (const [k, e] of [[3, 'Marcada'], [4, 'Faltou'], [5, 'Desmarcada']])
    D.run('INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id) VALUES (?,?,?,?,?)', P2, MB, `${DIA(-k)}T09:00`, `${DIA(-k)}T09:30`, est(e));
  // revisão em atraso: outro paciente não atribuído, só com uma consulta realizada há anos
  const P6 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Outro Segredo' })).id;
  D.run('INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id) VALUES (?,?,?,?,?)', P6, MB, '2020-01-10T09:00', '2020-01-10T09:30', est('Concluída'));
  await ok('POST', 't/lista_espera', { paciente_id: P2, medico_id: MB });
  await ok('POST', 't/proteses', { paciente_id: P2, medico_id: MB, descricao: 'Coroa', fase: 'pedido' });
  await ok('POST', 'sms/preparar', { modelo_id: MODELO, paciente_ids: [P2] });
  await ok('POST', 'orcamentos', { paciente_id: P2, medico_id: MB, data: HOJE, linhas: [{ descricao: 'Implante', preco: 900, iva_id: ISE }] });
  await ok('POST', 't/tratamentos', { paciente_id: P2, medico_id: MB, descricao: 'Exodontia', estado: 'realizado', data: HOJE, preco: 50 });
  // uma oferta de P2 (relatório de ofertas)
  D.run("INSERT INTO tratamentos (paciente_id, medico_id, descricao, estado, data, preco, oferta_motivo, oferta_em) VALUES (?,?,'Destartarização','realizado',?,30,'cortesia',?)", P2, MB, HOJE, HOJE + ' 10:00');
  for (const k of ['condicao', 'nota', 'anexo', 'cheque', 'autorizacao']) await novo[k](P2);
  // receção: uma tarefa da equipa sobre P2 e P2 na sala de espera do Dr. Beta (hoje)
  await ok('POST', 'rececao/tarefas', { texto: 'Ligar ao paciente', paciente_id: P2 }, 'rececao');
  const espera = (await ok('POST', 'marcacoes', { paciente_id: P2, medico_id: MB, inicio: `${HOJE}T08:00`, fim: `${HOJE}T08:15`, forcar: true, sem_aviso: 1 })).id;
  await ok('PUT', `marcacoes/${espera}`, { estado_id: est('Presente'), forcar: true });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- fábrica de registos (criados pelo admin) para um paciente ----------
let nCheque = 0;
const novo = {
  marcacao: async p => { const [i, f] = proxHorario(); return (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: p === P1 ? MA : MB, inicio: i, fim: f, forcar: true, sem_aviso: 1 })).id; },
  presente: async p => { const id = await novo.marcacao(p); await ok('PUT', `marcacoes/${id}`, { estado_id: D.get("SELECT id FROM estados WHERE nome='Presente'").id, forcar: true }); return id; },
  tratamento: async p => (await ok('POST', 't/tratamentos', { paciente_id: p, descricao: 'Restauração', estado: 'planeado', preco: 10 })).id,
  condicao: async p => (await ok('POST', 't/dentes_condicoes', { paciente_id: p, dente: '11', condicao: 'carie' })).id,
  protese: async p => (await ok('POST', 't/proteses', { paciente_id: p, descricao: 'Coroa' })).id,
  espera: async p => (await ok('POST', 't/lista_espera', { paciente_id: p })).id,
  nota: async p => (await ok('POST', 'notas', { paciente_id: p, texto: 'nota' })).id,
  perio: async p => (await ok('POST', `pacientes/${p}/perio`, { data: '2026-01-01', dados: {} })).id,
  anexo: async p => { const r = await pedido('POST', `pacientes/${p}/anexos?nome=a.pdf`, { ck: ck.admin, corpo: Buffer.from('%PDF-1.4 teste'), tipo: 'application/octet-stream' }); assert.equal(r.status, 200, r.texto); return r.json.id; },
  imagem: async p => { const r = await pedido('POST', `pacientes/${p}/anexos?nome=a.png&categoria=RX`, { ck: ck.admin, corpo: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), tipo: 'application/octet-stream' }); assert.equal(r.status, 200, r.texto); return r.json.id; },
  orcamento: async p => (await ok('POST', 'orcamentos', { paciente_id: p, linhas: [{ descricao: 'Coroa', preco: 300, iva_id: ISE }] })).id,
  documento: async p => (await ok('POST', 'documentos', { tipo: 'FR', paciente_id: p, linhas: [{ descricao: 'Consulta', preco: 10, iva_id: ISE }] })).id,
  cheque: async p => (await ok('POST', 'cheques', { paciente_id: p, numero: 'T' + (++nCheque) + '-' + p, validade: DIA(60) })).id,
  // documento para assinar (por assinar): um por paciente e modelo; pedir outro substitui o anterior
  consent: async p => (await ok('POST', 'consentimentos', { paciente_id: p, modelo_id: await modeloImagem() })).id,
  autorizacao: async p => (await ok('POST', 'autorizacoes', { paciente_id: p, descricao: 'Coroa', entidade_id: D.get('SELECT id FROM entidades ORDER BY id LIMIT 1').id })).id,
  sms: async p => Number(D.run("INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado) VALUES (?, '910000000', 'x', agora(), 'preparado')", p).lastInsertRowid),
};
let MOD_IMG;
const modeloImagem = async () => MOD_IMG ??= (await ok('GET', 'consentimentos/modelos')).modelos.find(m => m.tipo === 'imagem').id;
const PDF = { corpo: Buffer.from('%PDF-1.4 teste'), tipo: 'application/octet-stream' };

// ---------- todas as rotas que expõem ou alteram dados de um paciente ----------
// cada entrada: (paciente) → [método, url, corpo?, opções?]; os registos de que precisa são criados de novo para cada paciente
const ROTAS = [
  ...['resumo', 'marcacoes', 'em-aberto', 'tratamentos', 'notas', 'anamnese-extra', 'contacorrente', 'perio'].map(s => p => ['GET', `pacientes/${p}/${s}`]),
  p => ['PUT', `pacientes/${p}/anamnese-extra`, {}],
  p => ['GET', `pacientes/${p}/portal`], p => ['GET', `pacientes/${p}/foto`], // Área do paciente na ficha (estado da conta, dependentes) e a fotografia
  p => ['POST', `pacientes/${p}/perio`, { data: '2026-02-01', dados: {} }],
  // registo clínico: plano (fases e alternativas), implantes, imagens, dados do ato e miniaturas
  ...['plano', 'implantes', 'imagens'].map(s => p => ['GET', `pacientes/${p}/${s}`]),
  p => ['POST', `pacientes/${p}/plano/aceitar`, { alternativa: 'A' }], p => ['POST', `pacientes/${p}/plano/repor`, {}], // P1: 409 (sem alternativas), nunca 403
  async p => ['PUT', `clinico/atos/${await novo.tratamento(p)}`, { fase: 1 }],
  async p => ['GET', `clinico/atos/${await novo.tratamento(p)}/implante`], // P1: 404 (não é um implante)
  async p => ['PUT', `clinico/imagens/${await novo.imagem(p)}/miniatura`, { data: 'data:image/jpeg;base64,/9j/4AAQ' }],
  async p => ['GET', `clinico/imagens/${await novo.imagem(p)}/miniatura`], // P1: 404 (sem miniatura)
  p => ['POST', `pacientes/${p}/anexos?nome=x.pdf`, PDF.corpo, { tipo: PDF.tipo }],
  p => ['PUT', `anamnese/${p}`, { alergias: 'nenhuma' }],
  // cobrança da consulta
  async p => ['GET', `consultas/${await novo.marcacao(p)}/cobranca`],
  async p => ['POST', `consultas/${await novo.marcacao(p)}/cobrar`, { sem_cobranca: 'controlo' }],
  p => ['GET', `pacientes/${p}/cobranca?servico_id=1`], // a linha de um tratamento a acrescentar na janela Cobrar (400 se o serviço 1 não existir, nunca 403)
  // cheque-dentista: o médico vê os dos seus pacientes e liga atos (registar, faturar e mudar estados é da receção: test/cheque.test.js)
  p => ['GET', `cheques?paciente_id=${p}`],
  async p => ['GET', `cheques/${await novo.cheque(p)}`],
  async p => ['POST', `cheques/${await novo.cheque(p)}/atos`, { ligar: [await novo.tratamento(p)] }],
  async p => ['POST', `cheques/${await novo.cheque(P1)}/atos`, { ligar: [await novo.tratamento(p)] }], // ato de outro paciente num cheque do paciente visível
  p => ['POST', `pacientes/${p}/adiantamento`, { valor: 10, pagamentos: [{ mecanismo: 'NU', valor: 10 }] }],
  async p => ['GET', `perio/${await novo.perio(p)}`],
  async p => ['PUT', `perio/${await novo.perio(p)}`, { notas: 'x' }],
  // receção: lista de saída e "a sair" de uma consulta, tarefas com paciente (rececao.js)
  async p => ['GET', `rececao/saida/${await novo.marcacao(p)}`],
  async p => ['POST', `rececao/saida/${await novo.marcacao(p)}/dispensar`, { linha: 'nota' }],
  async p => ['POST', `rececao/marcacoes/${await novo.presente(p)}/sair`, {}],
  p => ['POST', 'rececao/tarefas', { texto: 'Ligar ao paciente', paciente_id: p }],
  async p => ['POST', 'rececao/tarefas', { texto: 'Rever a consulta', marcacao_id: await novo.marcacao(p) }],
  p => ['GET', `rececao/tarefas?paciente_id=${p}`],
  p => ['POST', 'notas', { paciente_id: p, texto: 'nota do médico' }],
  async p => ['GET', `marcacoes/${await novo.marcacao(p)}`],
  async p => ['PUT', `marcacoes/${await novo.marcacao(p)}`, { notas: 'x' }],
  async p => ['DELETE', `marcacoes/${await novo.marcacao(p)}`],
  p => { const [i, f] = proxHorario(); return ['POST', 'marcacoes', { paciente_id: p, medico_id: MA, inicio: i, fim: f, forcar: true, sem_aviso: 1 }]; },
  async p => ['PUT', `marcacoes/${await novo.marcacao(P1)}`, { paciente_id: p }], // mudar a marcação para outro paciente
  p => ['GET', `orcamentos?paciente_id=${p}`],
  async p => ['GET', `orcamentos/${await novo.orcamento(p)}`],
  async p => ['PUT', `orcamentos/${await novo.orcamento(p)}`, { paciente_id: p, linhas: [{ descricao: 'Coroa', preco: 1, iva_id: ISE }] }],
  p => ['POST', 'orcamentos', { paciente_id: p, linhas: [{ descricao: 'Coroa', preco: 1, iva_id: ISE }] }],
  async p => ['POST', `orcamentos/${await novo.orcamento(p)}/aceitar`, {}],
  async p => ['POST', `orcamentos/${await novo.orcamento(p)}/recusar`, {}],
  async p => ['DELETE', `orcamentos/${await novo.orcamento(p)}`],
  async p => ['POST', 'orcamentos', { paciente_id: P1, linhas: [{ descricao: 'Coroa', preco: 1, iva_id: ISE, tratamento_id: await novo.tratamento(p) }] }], // linha com tratamento de outro paciente
  p => ['GET', `documentos?paciente_id=${p}`],
  async p => ['GET', `documentos/${await novo.documento(p)}`],
  p => ['POST', 'documentos', { tipo: 'FR', paciente_id: p, linhas: [{ descricao: 'Consulta', preco: 10, iva_id: ISE }] }],
  async p => ['POST', `documentos/${await novo.documento(p)}/email`, {}],
  p => ['POST', 'recibos', { paciente_id: p, valor: 1 }], // P1: 400 (sem fatura escolhida), nunca 403
  p => ['GET', `proteses?paciente_id=${p}`],
  p => ['GET', `listagens/agenda?paciente_id=${p}`],
  p => ['GET', `listagens/movimentos?paciente_id=${p}`],
  p => ['POST', 'sms/preparar', { modelo_id: MODELO, paciente_ids: [p] }],
  async p => ['POST', 'sms/preparar', { modelo_id: MODELO, marcacao_ids: [await novo.marcacao(p)] }],
  async p => ['POST', 'sms/marcar-enviado', { ids: [await novo.sms(p)] }],
  async p => ['GET', `anexos/${await novo.anexo(p)}/ficheiro`],
  // documentos para assinar: pedir, ver, imprimir, assinar, recusar, validar e retirar (anular é só do administrador: test/consentimentos.test.js)
  async p => ['POST', 'consentimentos', { paciente_id: p, modelo_id: await modeloImagem() }],
  async p => ['POST', 'consentimentos', { paciente_id: P1, orcamento_id: await novo.orcamento(p) }], // orçamento de outro paciente num pedido do paciente visível
  async p => ['GET', `consentimentos/${await novo.consent(p)}/html`],
  async p => ['POST', `consentimentos/${await novo.consent(p)}/assinar`, { nome: 'Paciente' }], // P1: 400 (falta a assinatura), nunca 403
  async p => ['POST', `consentimentos/${await novo.consent(p)}/recusar`, { motivo: 'x' }],
  async p => ['POST', `consentimentos/${await novo.consent(p)}/validar`, {}],
  async p => ['DELETE', `consentimentos/${await novo.consent(p)}`],
  p => ['GET', `consentimentos?paciente_id=${p}`],
  async p => ['GET', `consentimentos/${await novo.consent(p)}`], // fica um por assinar para cada paciente: é o que a lista «consentimentos» mostra
  // CRUD genérico: todas as tabelas com paciente_id (e a própria ficha)
  p => ['GET', `t/pacientes/${p}`],
  p => ['PUT', `t/pacientes/${p}`, { notas: 'x' }],
  ...Object.entries({ tratamento: 'tratamentos', condicao: 'dentes_condicoes', nota: 'notas_clinicas', protese: 'proteses', espera: 'lista_espera', anexo: 'anexos' }).flatMap(([k, t]) => [
    async p => ['GET', `t/${t}/${await novo[k](p)}`],
    p => ['GET', `t/${t}?paciente_id=${p}`],
    async p => ['PUT', `t/${t}/${await novo[k](p)}`, { descricao: 'x' }],
    ...(['nota', 'anexo'].includes(k) ? [] : [p => ['POST', `t/${t}`, { paciente_id: p, descricao: 'x', dente: '11', condicao: 'carie' }]]),
    ...(['tratamento', 'condicao', 'espera'].includes(k) ? [async p => ['DELETE', `t/${t}/${await novo[k](p)}`]] : []), // os outros só o admin apaga
  ]),
  async p => ['PUT', `t/tratamentos/${await novo.tratamento(P1)}`, { paciente_id: p }], // passar um tratamento para outro paciente
  // referências a registos de outro paciente (orçamento, marcação) num registo do paciente visível
  async p => ['POST', 't/tratamentos', { paciente_id: P1, descricao: 'x', orcamento_id: await novo.orcamento(p) }],
  async p => ['POST', 't/tratamentos', { paciente_id: P1, descricao: 'x', marcacao_id: await novo.marcacao(p) }],
  async p => ['POST', 'notas', { paciente_id: P1, texto: 'x', marcacao_id: await novo.marcacao(p) }],
  // agregado familiar: ligar uma ficha nova à família de outro paciente
  p => ['POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Familiar', agregado_id: p }],
  // convenções e autorizações (frente ENTIDADES): o preço convencionado do paciente e os pedidos de autorização dele
  p => ['GET', `convencoes/preco?paciente_id=${p}`], p => ['GET', `autorizacoes?paciente_id=${p}`],
  p => ['POST', 'autorizacoes', { paciente_id: p, descricao: 'Implante', entidade_id: D.get('SELECT id FROM entidades ORDER BY id LIMIT 1').id }],
  async p => ['GET', `autorizacoes/${await novo.autorizacao(p)}`],
  async p => ['PUT', `autorizacoes/${await novo.autorizacao(p)}`, { estado: 'pedida' }],
  async p => ['POST', `autorizacoes/${await novo.autorizacao(p)}/anular`, { motivo: 'teste' }],
];

async function executar(rota, p, quem) {
  const [metodo, url, corpo, opt = {}] = await rota(p);
  const r = await pedido(metodo, url, { corpo, ck: ck[quem], ...opt });
  return { r, desc: `${metodo} ${url.replace(String(p), 'P')}` };
}

test(`matriz: médico A acede a P1 e recebe 403 em P2, em ${ROTAS.length} rotas`, async () => {
  const falhas = [];
  for (const rota of ROTAS) {
    const a = await executar(rota, P1, 'medA');
    if (a.r.status === 403 || a.r.status >= 500 || !a.r.status) falhas.push(`P1 ${a.desc}: ${a.r.status} ${a.r.texto.slice(0, 120)}`);
    const b = await executar(rota, P2, 'medA');
    if (b.r.status !== 403 || b.r.json?.codigo !== 'nao_atribuido') falhas.push(`P2 ${b.desc}: ${b.r.status} ${b.r.texto.slice(0, 120)}`);
  }
  assert.deepEqual(falhas, []);
});

test('receção e assistente acedem aos dois pacientes em todas as rotas', async () => {
  const falhas = [];
  for (const quem of ['rececao', 'assistente']) for (const rota of ROTAS) for (const p of [P1, P2]) {
    const { r, desc } = await executar(rota, p, quem);
    if (r.status === 403 || r.status >= 500 || !r.status) falhas.push(`${quem} ${desc}: ${r.status} ${r.texto.slice(0, 120)}`);
  }
  assert.deepEqual(falhas, []);
  // as marcações da receção com a Dra. Alfa para P2 atribuíram-lha (é o esperado); repõe o cenário para os testes seguintes
  assert.ok(D.get('SELECT 1 FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', P2, MA));
  D.run('DELETE FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', P2, MA);
});

test('a mensagem de 403 é a combinada com o dono', async () => {
  const r = await pedido('GET', `pacientes/${P2}/resumo`, { ck: ck.medA });
  assert.deepEqual(r.json, { erro: 'Este paciente não lhe está atribuído. Peça à receção para o atribuir.', codigo: 'nao_atribuido' });
});

// ---------- listas e pesquisas: o médico não vê P2 por nenhuma via ----------
const LISTAS = ['autorizacoes', 'autorizacoes?estado=todas', 'consentimentos', 'pacientes', 'pacientes?q=Paciente', 'pacientes?ativos=0', 't/pacientes', 't/pacientes?nome=Paciente%20Segredo', 't/tratamentos', 't/dentes_condicoes', 't/notas_clinicas', 't/proteses', 't/lista_espera', 't/anexos',
  'orcamentos', 'documentos', 'cheques', 'proteses', 'espera', 'devedores', 'revisoes', 'aniversarios', 'sms/historico', 'dashboard', 'cobranca/pendentes', 'listagens/por-cobrar', 'rececao/tarefas', 'rececao/resumo',
  ...['agenda', 'confirmar', 'remarcacoes', 'faltas', 'espera', 'caixa', 'comissoes', 'pendentes', 'producao', 'orcamentos', 'movimentos', 'ofertas'].map(t => `listagens/${t}?de=${DIA(-300)}&ate=${HOJE}`)];
test(`listas (${LISTAS.length}): o médico A só vê P1; receção vê P2`, async () => {
  const falhas = [];
  for (const u of LISTAS) {
    const temP2 = r => r.texto.includes('Segredo') || r.texto.includes(`"paciente_id":${P2},`);
    const ver = await pedido('GET', u, { ck: ck.rececao });
    if (!temP2(ver)) falhas.push(`receção não vê P2 em ${u} (teste sem efeito)`);
    const r = await pedido('GET', u, { ck: ck.medA });
    if (r.status !== 200 || temP2(r)) falhas.push(`médico vê P2 em ${u}: ${r.status}`);
  }
  assert.deepEqual(falhas, []);
  const lista = (await pedido('GET', 'pacientes', { ck: ck.medA })).json;
  assert.deepEqual(lista.map(p => p.nome).filter(n => n !== 'Familiar'), ['Paciente Visível']); // as fichas "Familiar" criou-as o próprio médico na matriz
  assert.deepEqual((await pedido('GET', 'pacientes', { ck: ck.medSem })).json, [], 'médico sem medico_id não vê ninguém');
  assert.equal((await pedido('GET', `pacientes/${P1}/resumo`, { ck: ck.medSem })).status, 403);
});

test('o médico só vê as suas consultas na agenda; uma consulta sua com um paciente não atribuído (P2) aparece mas não abre', async () => {
  const ag = (await pedido('GET', 'agenda?de=2031-01-01&ate=2031-12-31', { ck: ck.medA })).json;
  assert.ok(ag.length && ag.every(m => m.medico_id === MA), 'consultas de outros médicos na agenda do médico A');
  assert.ok((await pedido('GET', 'agenda?de=2031-01-01&ate=2031-12-31', { ck: ck.rececao })).json.some(m => m.medico_id === MB), 'a receção vê as de todos');
  const m2 = ag.find(m => m.paciente_id === P2);
  assert.ok(m2, 'P2 na agenda');
  assert.equal((await pedido('GET', `marcacoes/${m2.id}`, { ck: ck.medA })).status, 403);
});

// ---------- classificação do router: nenhuma rota fica de fora ----------
// rotas sem dados de pacientes (ou só de administrador); todas as outras têm de estar em ROTAS ou LISTAS
const SEM_PACIENTE = ['seguranca', 'dois-passos', 'logout', 'me', 'aparencia', 'password', 'config', 'servicos-frequentes', 'lookups', 'users', 'importar', 'pesquisa-vagas', 'bloqueios', 'feriados',
  'stocks', 'qualidade', 'encomendas' /* sem dados de pacientes */, 'estatisticas', 'logs', 'backup', 'fiscal', 'saft', 'admin' /* só administradores */, 'agenda' /* o médico só recebe as suas consultas (agendaPara) */,
  'comercial' /* só admin e receção, que veem todos os pacientes; o médico recebe 403 (teste abaixo) */, 'automacoes' /* idem */];
test('router: cada rota da API está classificada (com ou sem dados de pacientes)', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const router = src.slice(src.indexOf('async function api('), src.indexOf('// ---------- ficheiros estáticos'));
  const casos = [...router.matchAll(/^ {4}case '([a-z-]+)':/gm)].map(m => m[1]);
  assert.ok(casos.length > 25, 'leitura do router');
  const urls = [];
  for (const rota of ROTAS) urls.push((await rota(P1))[1]);
  urls.push(...LISTAS);
  const faltam = casos.filter(c => !SEM_PACIENTE.includes(c) && !urls.some(u => u.split(/[/?]/)[0] === c));
  assert.deepEqual(faltam, [], 'rotas com pacientes fora da matriz');
  // todas as tabelas do CRUD genérico com paciente_id estão na matriz
  const tabelas = D.tabelas()
    .filter(t => D.colunas(t).some(c => c.name === 'paciente_id') && src.includes(`\n  ${t}: {`));
  assert.deepEqual(tabelas.filter(t => !urls.some(u => u.startsWith(`t/${t}`))), []);
});

test('comercial: o médico e o assistente não entram (nem veem nomes de pacientes que não são seus)', async () => {
  for (const quem of ['medA', 'medB', 'assistente']) for (const url of ['comercial/hoje', 'comercial/contactos', 'comercial/campanhas', `comercial/historico?paciente_id=${P1}`, 'comercial/indicadores'])
    assert.equal((await pedido('GET', url, { ck: ck[quem] })).status, 403, `${quem} ${url}`);
});

test('automações (lista de espera, avaliações, chamadas de retorno): o médico e o assistente não entram', async () => {
  for (const quem of ['medA', 'medB', 'assistente']) for (const url of ['automacoes', 'automacoes/vagas?de=2031-01-01', 'automacoes/vaga?medico_id=1&inicio=2031-01-01T10:00&fim=2031-01-01T10:30', 'automacoes/avaliacoes', 'automacoes/retorno/ensaio'])
    assert.equal((await pedido('GET', url, { ck: ck[quem] })).status, 403, `${quem} ${url}`);
  assert.equal((await pedido('POST', 'automacoes/vaga', { ck: ck.medA, corpo: { medico_id: MA, inicio: '2031-06-02T10:00', fim: '2031-06-02T10:30' } })).status, 403);
  assert.equal((await pedido('GET', 'automacoes/avaliacoes', { ck: ck.rececao })).status, 200);
  // validar pedidos de vaga: só receção e administrador; aceitar e registar avaliações: só o administrador
  for (const quem of ['medA', 'medB', 'assistente']) {
    for (const url of ['automacoes/vagas/pedidos', 'automacoes/vaga-fila/1']) assert.equal((await pedido('GET', url, { ck: ck[quem] })).status, 403, `${quem} ${url}`);
    for (const url of ['automacoes/vaga-aceitar/1', 'automacoes/vaga-recusar/1', 'automacoes/vaga-atribuir/1', 'automacoes/vaga-pendente/1', 'automacoes/avaliacoes', 'automacoes/avaliacoes/1']) assert.equal((await pedido('POST', url, { ck: ck[quem], corpo: {} })).status, 403, `${quem} ${url}`);
    assert.deepEqual((await pedido('GET', 'dashboard', { ck: ck[quem] })).json.vagas_por_validar, [], `${quem}: o Início não mostra pedidos de vaga`);
  }
  assert.equal((await pedido('GET', 'automacoes/vagas/pedidos', { ck: ck.rececao })).status, 200);
  for (const url of ['automacoes/avaliacoes', 'automacoes/avaliacoes/1']) assert.equal((await pedido('POST', url, { ck: ck.rececao, corpo: { estado: 'aceite' } })).status, 403, `receção ${url}`);
});

// ---------- atribuir / retirar ----------
test('atribuir e retirar: receção e admin sim (com log); médico e assistente 403', async () => {
  for (const quem of ['medA', 'medB', 'assistente']) {
    assert.equal((await pedido('POST', `pacientes/${P1}/medicos`, { ck: ck[quem], corpo: { medico_id: MB } })).status, 403, quem);
    assert.equal((await pedido('DELETE', `pacientes/${P1}/medicos/${MA}`, { ck: ck[quem] })).status, 403, quem);
  }
  assert.equal((await pedido('GET', `pacientes/${P1}/resumo`, { ck: ck.medB })).status, 403);
  const lista = await ok('POST', `pacientes/${P1}/medicos`, { medico_id: MB, motivo: 'Implante 36' }, 'rececao');
  assert.deepEqual(lista.map(a => [a.medico_id, a.nome, a.motivo]), [[MA, 'Dra. Alfa', 'Médico assistente'], [MB, 'Dr. Beta', 'Implante 36']]);
  assert.ok(lista.every(a => a.atribuido_em));
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='atribuir médico' AND detalhe LIKE ?", `%paciente=${P1}%medico=${MB}%`), 'log atribuir');
  // paciente com dois médicos: ambos acedem
  for (const quem of ['medA', 'medB']) assert.equal((await pedido('GET', `pacientes/${P1}/resumo`, { ck: ck[quem] })).status, 200, quem);
  const resumo = await ok('GET', `pacientes/${P1}/resumo`, undefined, 'medB');
  assert.deepEqual(resumo.medicos.map(a => a.nome), ['Dra. Alfa', 'Dr. Beta']);
  assert.equal((await pedido('POST', `pacientes/${P1}/medicos`, { ck: ck.admin, corpo: { medico_id: 999999 } })).status, 400);
  // retirar não apaga nada: só tira o acesso
  const notas = (await ok('GET', `pacientes/${P1}/notas`)).length;
  await ok('DELETE', `pacientes/${P1}/medicos/${MB}`, undefined, 'admin');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='retirar médico' AND detalhe LIKE ?", `%paciente=${P1}%medico=${MB}%`), 'log retirar');
  assert.equal((await pedido('GET', `pacientes/${P1}/resumo`, { ck: ck.medB })).status, 403);
  assert.equal((await ok('GET', `pacientes/${P1}/notas`)).length, notas);
});

test('marcação da receção com outro médico atribui-o (motivo = serviço); o médico não marca para pacientes que não são seus', async () => {
  const P3 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Três' })).id;
  assert.equal((await pedido('GET', `pacientes/${P3}/resumo`, { ck: ck.medB })).status, 403);
  const serv = await ok('POST', 't/servicos', { nome: 'Ortodontia — controlo', preco: 0, duracao_min: 30, ativo: 1 });
  const [i, f] = proxHorario();
  assert.equal((await pedido('POST', 'marcacoes', { ck: ck.medB, corpo: { paciente_id: P3, medico_id: MB, inicio: i, fim: f, forcar: true } })).status, 403);
  await ok('POST', 'marcacoes', { paciente_id: P3, medico_id: MB, servico_id: serv.id, inicio: i, fim: f, forcar: true }, 'rececao');
  assert.equal((await pedido('GET', `pacientes/${P3}/resumo`, { ck: ck.medB })).status, 200);
  assert.deepEqual((await ok('GET', `pacientes/${P3}/resumo`)).medicos.map(a => [a.medico_id, a.motivo]), [[MB, 'Ortodontia — controlo']]);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='atribuir médico' AND detalhe LIKE ?", `%paciente=${P3}%medico=${MB}%`));
});

test('o médico assistente na ficha cria a atribuição', async () => {
  const P4 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Quatro' }, 'rececao')).id;
  assert.equal((await pedido('GET', `pacientes/${P4}/resumo`, { ck: ck.medB })).status, 403);
  await ok('PUT', `t/pacientes/${P4}`, { medico_id: MB }, 'rececao');
  assert.equal((await pedido('GET', `pacientes/${P4}/resumo`, { ck: ck.medB })).status, 200);
  const P5 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Cinco', medico_id: MB }, 'rececao')).id;
  assert.equal((await pedido('GET', `pacientes/${P5}/resumo`, { ck: ck.medB })).status, 200);
});

test('só a receção/admin atribuem: um médico que grava a ficha com outro médico não o atribui; o médico que cria um paciente fica com acesso', async () => {
  const P6 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Seis' }, 'medA')).id;
  assert.equal((await pedido('GET', `pacientes/${P6}/resumo`, { ck: ck.medA })).status, 200, 'quem cria fica com acesso');
  assert.equal((await pedido('GET', `pacientes/${P6}/resumo`, { ck: ck.medB })).status, 403);
  const r = await pedido('PUT', `t/pacientes/${P6}`, { ck: ck.medA, corpo: { medico_id: MB } });
  assert.equal(r.status, 409, 'um médico não atribui colegas');
  assert.equal(r.json.erro, 'O Dr. Beta não tem este paciente atribuído. Peça à receção para o atribuir.');
  assert.equal(D.get('SELECT medico_id FROM pacientes WHERE id=?', P6).medico_id, null, 'não gravou');
  assert.equal((await pedido('GET', `pacientes/${P6}/resumo`, { ck: ck.medB })).status, 403);
  assert.equal((await pedido('POST', 't/pacientes', { ck: ck.medA, corpo: { data_nasc: '1980-05-20', nome: 'Paciente Sete', medico_id: MB } })).status, 409, 'nem ao criar');
  assert.ok(!D.get("SELECT 1 FROM pacientes WHERE nome='Paciente Sete'"), 'a ficha não ficou criada');
  await ok('PUT', `t/pacientes/${P6}`, { medico_id: MA }, 'medA'); // a si próprio (já atribuído) pode
  assert.equal((await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Oito', medico_id: MA }, 'medA')).medico_id, MA);
});

test('médico ou assistente que marcam com um médico sem o paciente atribuído recebem 409 (só a receção atribui)', async () => {
  const [i, f] = proxHorario();
  for (const quem of ['medA', 'assistente']) {
    const r = await pedido('POST', 'marcacoes', { ck: ck[quem], corpo: { paciente_id: P1, medico_id: MB, inicio: i, fim: f, forcar: true, sem_aviso: 1 } });
    assert.equal(r.status, 409, quem);
    assert.deepEqual(r.json, { erro: 'O Dr. Beta não tem este paciente atribuído. Peça à receção para marcar.', codigo: 'medico_nao_atribuido' });
  }
  assert.ok(!D.get('SELECT 1 FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', P1, MB), 'ninguém atribuiu');
  const mk = await ok('POST', 'marcacoes', { paciente_id: P1, medico_id: MA, inicio: i, fim: f, forcar: true, sem_aviso: 1 }, 'assistente');
  assert.equal((await pedido('PUT', `marcacoes/${mk.id}`, { ck: ck.assistente, corpo: { medico_id: MB, forcar: true } })).status, 409, 'mudar para outro médico');
  assert.equal(D.get('SELECT medico_id FROM marcacoes WHERE id=?', mk.id).medico_id, MA, 'não gravou');
  await ok('PUT', `marcacoes/${mk.id}`, { notas: 'ok' }, 'medA');
});

test('retirar uma atribuição não é desfeito ao gravar uma marcação antiga ou a ficha', async () => {
  const P9 = (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: 'Paciente Nove', medico_id: MB }, 'rececao')).id;
  const mk = await novo.marcacao(P9); // admin, com o Dr. Beta
  await ok('DELETE', `pacientes/${P9}/medicos/${MB}`, undefined, 'rececao');
  await ok('PUT', `marcacoes/${mk}`, { notas: 'nota editada' }, 'rececao');
  const [i, f] = proxHorario();
  await ok('PUT', `marcacoes/${mk}`, { inicio: i, fim: f, forcar: true }, 'rececao');
  await ok('PUT', `t/pacientes/${P9}`, { notas: 'ficha editada', medico_id: MB }, 'rececao');
  assert.equal((await pedido('GET', `pacientes/${P9}/resumo`, { ck: ck.medB })).status, 403, 'continua retirada');
  const [i2, f2] = proxHorario(); // uma marcação nova com o médico volta a atribuir
  await ok('POST', 'marcacoes', { paciente_id: P9, medico_id: MB, inicio: i2, fim: f2, forcar: true, sem_aviso: 1 }, 'rececao');
  assert.equal((await pedido('GET', `pacientes/${P9}/resumo`, { ck: ck.medB })).status, 200);
});

test('ids em texto em vez de lista não contornam a verificação (SMS)', async () => {
  for (const corpo of [{ paciente_ids: String(P2) }, { marcacao_ids: String(await novo.marcacao(P2)) }]) {
    const r = await pedido('POST', 'sms/preparar', { ck: ck.medA, corpo: { modelo_id: MODELO, ...corpo } });
    assert.ok(!r.texto.includes('Segredo'), `${JSON.stringify(corpo)}: ${r.texto.slice(0, 120)}`);
  }
  const hid = await novo.sms(P2);
  const ids = [hid, ...String(hid)].map(Number); // "12" percorrido letra a letra dava os ids 1 e 2
  for (const i of ids) D.run("UPDATE sms_historico SET estado='preparado' WHERE id=?", i);
  await pedido('POST', 'sms/marcar-enviado', { ck: ck.medA, corpo: { ids: String(hid) } });
  assert.deepEqual(ids.map(i => D.get('SELECT estado FROM sms_historico WHERE id=?', i)?.estado).filter(e => e === 'enviado'), []);
});

test('agregado familiar: o médico não lê a família de pacientes que não são seus', async () => {
  D.run('UPDATE pacientes SET agregado_id=? WHERE id=?', P2, P1);
  try {
    const r = await ok('GET', `pacientes/${P1}/resumo`, undefined, 'medA');
    assert.equal(r.titular_nome, null);
    assert.deepEqual(r.agregado, []);
    assert.ok((await ok('GET', `pacientes/${P1}/resumo`, undefined, 'rececao')).titular_nome, 'a receção vê o titular');
  } finally { D.run('UPDATE pacientes SET agregado_id=NULL WHERE id=?', P1); }
});

test('listagens do médico: só pacientes atribuídos, mesmo em linhas com o nome dele (ex.: depois de retirada a atribuição)', async () => {
  const est = D.get("SELECT id FROM estados WHERE nome='Marcada'").id;
  D.run('INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id, notas, remarcacoes) VALUES (?,?,?,?,?,?,1)', P2, MA, `${DIA(-2)}T11:00`, `${DIA(-2)}T11:30`, est, 'x');
  D.run("INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id, desmarcar_em) VALUES (?,?,?,?,?,'2031-01-01 10:00')", P2, MA, `${DIA(400)}T11:00`, `${DIA(400)}T11:30`, est); // pediu para desmarcar
  D.run('INSERT INTO lista_espera (paciente_id, medico_id) VALUES (?,?)', P2, MA);
  D.run("INSERT INTO tratamentos (paciente_id, medico_id, descricao, estado, data, preco) VALUES (?,?,'Exo','realizado',?,20)", P2, MA, HOJE);
  await ok('POST', 'orcamentos', { paciente_id: P2, medico_id: MA, data: HOJE, linhas: [{ descricao: 'Ato', preco: 1, iva_id: ISE }] });
  await ok('POST', 'documentos', { tipo: 'FR', paciente_id: P2, medico_id: MA, linhas: [{ descricao: 'Ato', preco: 1, iva_id: ISE }] });
  const falhas = [];
  for (const t of ['agenda', 'confirmar', 'remarcacoes', 'pedidos-desmarcacao', 'espera', 'caixa', 'comissoes', 'producao', 'orcamentos', 'movimentos']) {
    const url = `listagens/${t}?de=${DIA(-30)}&ate=${HOJE}`;
    if (!(await pedido('GET', url, { ck: ck.rececao })).texto.includes('Segredo')) falhas.push(`${t}: teste sem efeito`);
    const r = await pedido('GET', url, { ck: ck.medA });
    if (r.status !== 200 || r.texto.includes('Segredo')) falhas.push(t);
  }
  assert.deepEqual(falhas, []);
});

test('agenda e painel do médico: marcações de pacientes não atribuídos sem notas nem telemóvel; contagens só dos seus', async () => {
  const est = D.get("SELECT id FROM estados WHERE nome='Marcada'").id;
  D.run("UPDATE pacientes SET telemovel='919999999' WHERE id=?", P2);
  D.run('INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id, notas) VALUES (?,?,?,?,?,?)', P2, MA, `${HOJE}T23:00`, `${HOJE}T23:30`, est, 'nota secreta');
  D.run("INSERT INTO proteses (paciente_id, descricao, fase) VALUES (?, 'x', 'recebido')", P2);
  D.run("INSERT INTO proteses (paciente_id, descricao, fase, data_prevista) VALUES (?, 'x', 'pedido', '2020-01-01')", P2);
  for (const url of ['agenda?de=' + HOJE, 'dashboard']) {
    const r = await ok('GET', url, undefined, 'medA');
    const m = (r.hoje || r).find(x => x.paciente_id === P2 && x.inicio === `${HOJE}T23:00`);
    assert.ok(m, url);
    assert.equal(m.nao_atribuido, 1, url);
    assert.ok(!JSON.stringify(r).includes('nota secreta'), url);
    assert.ok(!JSON.stringify(r).includes('919999999'), url);
    assert.ok(JSON.stringify(await ok('GET', url, undefined, 'rececao')).includes('nota secreta'), 'a receção vê as notas');
  }
  const d = await ok('GET', 'dashboard', undefined, 'medA');
  const n = async f => (await ok('GET', 'proteses?filtro=' + f, undefined, 'medA')).length;
  assert.equal(d.proteses_atraso, await n('atraso'));
  assert.equal(d.proteses_clinica, await n('na_clinica'));
  assert.equal(d.orcamentos_abertos, (await ok('GET', 'orcamentos?estado=aberto', undefined, 'medA')).length);
});

// ---------- migração ----------
test('tratamento com mais de 20 caracteres em "dente" é recusado ao gravar e não parte o Início', async () => {
  const r = await pedido('POST', 't/tratamentos', { ck: ck.admin, corpo: { paciente_id: P1, descricao: 'Branqueamento', estado: 'realizado', data: HOJE, preco: 10, dente: '11,12,13,14,15,16,17,18' } });
  assert.equal(r.status, 400, r.texto);
  assert.equal((await pedido('GET', 'dashboard', { ck: ck.admin })).status, 200);
});

test('migração: base antiga fica com as atribuições semeadas; reabrir não duplica nem repõe as retiradas', () => {
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-migr-'));
  const corre = js => execFileSync(process.execPath, ['-e', `const D = require(${JSON.stringify(path.join(__dirname, '..', 'db.js'))}); ${js}`],
    { env: { ...process.env, DATA_DIR: d2, ADMIN_PASSWORD: 'x', DEMO: '' }, encoding: 'utf8' }).trim();
  try {
    // base "antiga": sem a tabela, com médicos em fichas, marcações e tratamentos
    corre(`D.db.exec('DROP TABLE IF EXISTS pacientes_medicos CASCADE'); D.run("DELETE FROM config WHERE chave IN ('atrib_seed_v2','esquema_versao')");
      for (const n of ['M1','M2','M3']) D.run('INSERT INTO medicos (nome) VALUES (?)', n);
      for (const n of ['A','B']) D.run('INSERT INTO pacientes (nome) VALUES (?)', n);
      D.run('UPDATE pacientes SET medico_id=1 WHERE id=1');
      D.run("INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim) VALUES (1,1,'2020-01-01T09:00','2020-01-01T09:30'),(2,2,'2020-01-01T10:00','2020-01-01T10:30')");
      D.run("INSERT INTO tratamentos (paciente_id, medico_id, descricao) VALUES (2,3,'x'),(2,3,'y')");
      for (const n of ['M4','M5','M6','M7','M8']) D.run('INSERT INTO medicos (nome) VALUES (?)', n);
      D.run('INSERT INTO lista_espera (paciente_id, medico_id) VALUES (1,4)');
      D.run("INSERT INTO orcamentos (paciente_id, medico_id, numero, data, total) VALUES (1,5,'OR x','2020-01-01',0)");
      D.run("INSERT INTO proteses (paciente_id, medico_id, descricao) VALUES (1,6,'x')");
      D.run("INSERT INTO notas_clinicas (paciente_id, medico_id, texto) VALUES (1,7,'x')");
      D.run("INSERT INTO documentos (paciente_id, medico_id, tipo, numero, data, total) VALUES (1,8,'FR','FR x','2020-01-01',0)")`);
    const pares = () => corre("console.log(JSON.stringify(D.all('SELECT paciente_id p, medico_id m, motivo, atribuido_por FROM pacientes_medicos ORDER BY 1,2')))");
    const todos = [[1, 1], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8], [2, 2], [2, 3]].map(([p, m]) => ({ p, m, motivo: 'migração', atribuido_por: null }));
    assert.deepEqual(JSON.parse(pares()), todos);
    corre("D.run('DELETE FROM pacientes_medicos WHERE paciente_id=2 AND medico_id=3')");
    assert.equal(JSON.parse(pares()).length, 7, 'reabrir: nem duplica nem repõe a retirada');
    // base migrada pela 1.ª versão (só fichas, marcações e tratamentos, sem a marca): o complemento corre uma vez
    // e não repõe o que a receção retirou entretanto (fica no log)
    corre(`D.run("DELETE FROM config WHERE chave IN ('atrib_seed_v2','esquema_versao')"); D.run('DELETE FROM pacientes_medicos WHERE medico_id > 3');
      D.run("INSERT INTO pacientes_medicos (paciente_id, medico_id, motivo) VALUES (2,3,'migração')");
      D.run('DELETE FROM pacientes_medicos WHERE paciente_id=1 AND medico_id=1'); D.log(1, 'retirar médico', 'paciente=1 medico=1');
      D.run('DELETE FROM pacientes_medicos WHERE paciente_id=1 AND medico_id=6'); D.log(1, 'retirar médico', 'paciente=1 medico=6')`);
    assert.deepEqual(JSON.parse(pares()), todos.filter(x => !(x.p === 1 && [1, 6].includes(x.m))));
    assert.equal(JSON.parse(pares()).length, 6, 'e não volta a correr');
  } finally { fs.rmSync(d2, { recursive: true, force: true }); }
});
