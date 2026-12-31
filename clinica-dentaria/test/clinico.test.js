'use strict';
// Registo clínico (clinico.js): modelos de nota, dados por especialidade no ato, implantes, plano com fases e alternativas, imagens da ficha.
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
const ANX = require('../anexos');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin', extra = {}) {
  const bin = Buffer.isBuffer(corpo);
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': bin ? 'application/octet-stream' : 'application/json', Cookie: ck[quem] || '', ...extra },
    body: corpo === undefined ? undefined : bin ? corpo : JSON.stringify(corpo) });
  const tipo = r.headers.get('content-type') || '';
  return { status: r.status, tipo, headers: r.headers, body: tipo.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); return r.body; };
const entrar = async (quem, login, password) => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) });
  assert.equal(r.status, 200); ck[quem] = r.headers.get('set-cookie').split(';')[0];
};
const PNG = extra => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra || 64, 7)]);
const MINI = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');

let P, P2, MA, MB, SV;
before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await entrar('admin', 'admin', 'segredo-de-teste');
  MA = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa' })).id; MB = (await ok('POST', 't/medicos', { nome: 'Dr. Beta' })).id;
  for (const [login, perfil, medico_id] of [['rec', 'rececao', null], ['medA', 'medico', MA], ['ass', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await entrar(login, login, 'provisoria1');
  }
  P = (await ok('POST', 't/pacientes', { nome: 'Paciente Clínico', data_nasc: '1980-05-20', medico_id: MA })).id;
  P2 = (await ok('POST', 't/pacientes', { nome: 'Paciente <b>Outro</b>', data_nasc: '1975-01-02', medico_id: MB })).id;
  SV = Object.fromEntries(D.all('SELECT * FROM servicos').map(s => [s.codigo, s]));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const novoAto = async (codigo, extra = {}) => (await ok('POST', 't/tratamentos', { paciente_id: P, medico_id: MA, servico_id: SV[codigo].id, descricao: SV[codigo].nome, preco: SV[codigo].preco, estado: 'planeado', data: '2026-03-10', ...extra })).id;

// ---------- modelos de nota ----------
test('modelos de raiz: oito, com campos de escolha, e associados aos tratamentos de raiz', async () => {
  const ms = await ok('GET', 'clinico/modelos', undefined, 'ass');
  assert.deepEqual(ms.map(m => m.nome), ['Avaliação', 'Destartarização', 'Restauração', 'Endodontia', 'Exodontia', 'Implante', 'Controlo de ortodontia', 'Odontopediatria']);
  assert.match(ms.find(m => m.nome === 'Restauração').texto, /Anestesia: \[articaína[^\]]*\|lidocaína[^\]]*\|/);
  const endo = ms.find(m => m.nome === 'Endodontia');
  assert.equal(SV.E002.modelo_nota_id, endo.id); assert.equal(SV.E002.categoria_clinica, 'endodontia');
  assert.equal(SV.I001.categoria_clinica, 'implante'); assert.equal(SV.R001.categoria_clinica, 'restauracao'); assert.equal(SV.O003.categoria_clinica, 'ortodontia');
  assert.equal(SV.C001.categoria_clinica, null);
  // os tipos de tratamento chegam à interface com a categoria e o modelo
  const lk = await ok('GET', 'lookups', undefined, 'medA');
  assert.equal(lk.servicos.find(s => s.codigo === 'I001').categoria_clinica, 'implante');
  const defs = await ok('GET', 'clinico/definicoes', undefined, 'medA');
  assert.deepEqual(Object.keys(defs.categorias), ['endodontia', 'implante', 'restauracao', 'ortodontia']);
  assert.ok(defs.categorias.implante.campos.some(c => c.k === 'udi') && defs.categorias.implante.campos.some(c => c.k === 'lote'));
});

test('modelos: só o administrador cria, altera e elimina; o texto é validado', async () => {
  for (const quem of ['rec', 'medA', 'ass']) assert.equal((await api('POST', 'clinico/modelos', { nome: 'X', texto: 'y' }, quem)).status, 403);
  assert.equal((await api('POST', 'clinico/modelos', { nome: '', texto: 'y' })).status, 400);
  assert.equal((await api('POST', 'clinico/modelos', { nome: 'Sem texto', texto: '  ' })).status, 400);
  assert.equal((await api('POST', 'clinico/modelos', { nome: 'Grande', texto: 'x'.repeat(4001) })).status, 400);
  assert.equal((await api('POST', 'clinico/modelos', { nome: 'Muitas', texto: `[${Array.from({ length: 13 }, (_, i) => 'o' + i).join('|')}]` })).status, 400);
  const m = await ok('POST', 'clinico/modelos', { nome: 'Branqueamento', texto: 'Cor inicial: […]\nGel: [16%|35%]', ordem: 90 });
  assert.equal(m.ativo, 1);
  assert.equal((await api('POST', 'clinico/modelos', { nome: 'branqueamento', texto: 'x' })).status, 409, 'nome repetido');
  const e = await ok('PUT', `clinico/modelos/${m.id}`, { ativo: 0 });
  assert.equal(e.ativo, 0); assert.equal(e.texto, 'Cor inicial: […]\nGel: [16%|35%]', 'alterar um campo não apaga os outros');
  assert.equal((await api('PUT', 'clinico/modelos/999999', { nome: 'x', texto: 'y' })).status, 404);
  // associar a um tratamento e eliminar: a associação desaparece com o modelo
  assert.equal((await api('PUT', `clinico/servicos/${SV.B001.id}`, { modelo_nota_id: m.id }, 'rec')).status, 403);
  assert.equal((await api('PUT', `clinico/servicos/${SV.B001.id}`, { categoria_clinica: 'inventada' })).status, 400);
  assert.equal((await api('PUT', `clinico/servicos/${SV.B001.id}`, { modelo_nota_id: 999999 })).status, 400);
  assert.deepEqual(await ok('PUT', `clinico/servicos/${SV.B001.id}`, { modelo_nota_id: m.id, categoria_clinica: 'restauracao' }), { id: SV.B001.id, categoria_clinica: 'restauracao', modelo_nota_id: m.id });
  assert.equal((await api('DELETE', `clinico/modelos/${m.id}`, undefined, 'medA')).status, 403);
  await ok('DELETE', `clinico/modelos/${m.id}`);
  assert.equal(D.get('SELECT modelo_nota_id FROM servicos WHERE id=?', SV.B001.id).modelo_nota_id, null);
  await ok('PUT', `clinico/servicos/${SV.B001.id}`, { categoria_clinica: '' });
  assert.equal(D.get('SELECT categoria_clinica FROM servicos WHERE id=?', SV.B001.id).categoria_clinica, null);
});

test('partes de um modelo: escolha, campo livre e texto', () => {
  const { partes } = require('../clinico-base');
  assert.deepEqual(partes('Anestesia: [articaína|lidocaína|sem]. Obs.: […] [nota] fim'),
    [{ texto: 'Anestesia: ' }, { opcoes: ['articaína', 'lidocaína', 'sem'] }, { texto: '. Obs.: ' }, { livre: true }, { texto: ' [nota] fim' }]);
});

// ---------- dados por especialidade ----------
test('dados do ato: validados pela categoria do tipo de tratamento e guardados como JSON', async () => {
  const endo = await novoAto('E002', { dente: '36' });
  const r = await ok('PUT', `clinico/atos/${endo}`, { dados: { canais: '3', comprimento: ' MV 20 mm · DV 19,5 mm ', obturacao: 'Guta-percha e cimento resinoso' } }, 'medA');
  assert.deepEqual(r.dados, { canais: 3, comprimento: 'MV 20 mm · DV 19,5 mm', obturacao: 'Guta-percha e cimento resinoso' });
  const t = (await ok('GET', `pacientes/${P}/tratamentos`)).find(x => x.id === endo);
  assert.deepEqual(JSON.parse(t.dados_clinicos), r.dados);
  for (const dados of [{ canais: 9 }, { canais: 2.5 }, { canais: 'três' }, { inventado: 1 }, { comprimento: 'x'.repeat(121) }, { obturacao: { a: 1 } }, 'texto', [1]]) {
    assert.equal((await api('PUT', `clinico/atos/${endo}`, { dados })).status, 400, JSON.stringify(dados));
  }
  // campos vazios não ficam; tudo vazio apaga os dados
  assert.equal((await ok('PUT', `clinico/atos/${endo}`, { dados: { canais: '', comprimento: null } })).dados, null);
  // tratamento sem categoria: não pede dados
  const cons = await novoAto('C001');
  assert.equal((await api('PUT', `clinico/atos/${cons}`, { dados: { canais: 1 } })).status, 400);
  assert.equal((await api('PUT', 'clinico/atos/999999', { dados: {} })).status, 404);
  // restauração e ortodontia
  const rest = await novoAto('R002', { dente: '16', faces: 'OM' });
  assert.deepEqual((await ok('PUT', `clinico/atos/${rest}`, { dados: { material: 'Compósito', cor: 'A2' } })).dados, { material: 'Compósito', cor: 'A2' });
  const orto = await novoAto('O003');
  assert.equal((await api('PUT', `clinico/atos/${orto}`, { dados: { proxima_ativacao: '2026-02-30' } })).status, 400);
  assert.deepEqual((await ok('PUT', `clinico/atos/${orto}`, { dados: { aparelho: 'Fixo metálico', arco: 'NiTi 0.014', proxima_ativacao: '2026-04-14' } })).dados,
    { aparelho: 'Fixo metálico', arco: 'NiTi 0.014', proxima_ativacao: '2026-04-14' });
  // um ato faturado continua a aceitar os dados clínicos (não são dados fiscais)
});

test('implantes e dispositivos: lista da ficha com lote e UDI, e o documento para o paciente', async () => {
  assert.deepEqual(await ok('GET', `pacientes/${P}/implantes`), []);
  const imp = await novoAto('I001', { dente: '46', estado: 'realizado' });
  let l = await ok('GET', `pacientes/${P}/implantes`, undefined, 'medA');
  assert.equal(l.length, 1); assert.equal(l[0].completo, false); assert.deepEqual(l[0].dados, {});
  assert.equal((await api('PUT', `clinico/atos/${imp}`, { dados: { diametro: 12 } })).status, 400);
  assert.equal((await api('PUT', `clinico/atos/${imp}`, { dados: { torque: 35.5 } })).status, 400);
  const dados = { marca: 'Marca <Exemplo>', modelo: 'Cónico', diametro: '4,1', comprimento: 10, torque: 35, lote: 'L-2026-0042', udi: '(01)00000000000000(17)301231(10)L-2026-0042', data_colocacao: '2026-03-10' };
  const r = await ok('PUT', `clinico/atos/${imp}`, { dados }, 'medA');
  assert.equal(r.dados.diametro, 4.1);
  l = await ok('GET', `pacientes/${P}/implantes`);
  assert.equal(l[0].completo, true); assert.equal(l[0].dados.lote, 'L-2026-0042'); assert.equal(l[0].dente, '46'); assert.equal(l[0].medico_nome, 'Dra. Alfa');
  // um implante só planeado e sem dados não é um dispositivo colocado
  await novoAto('I001', { dente: '36' });
  assert.equal((await ok('GET', `pacientes/${P}/implantes`)).length, 1);
  // documento
  const d = await api('GET', `clinico/atos/${imp}/implante`, undefined, 'medA');
  assert.equal(d.status, 200); assert.match(d.tipo, /text\/html/);
  const html = d.body.toString('utf8');
  for (const t of ['Informação do implante', 'Paciente Clínico', 'L-2026-0042', '(01)00000000000000(17)301231(10)L-2026-0042', '4,1 × 10 mm', '35 Ncm', '10/03/2026', 'Dra. Alfa', 'Marca &lt;Exemplo&gt;']) assert.ok(html.includes(t), t);
  assert.ok(!html.includes('<Exemplo>') && !/<script/i.test(html));
  assert.match(d.headers.get('content-security-policy'), /default-src 'none'/);
  const cons = await novoAto('C001');
  assert.equal((await api('GET', `clinico/atos/${cons}/implante`)).status, 404);
});

// ---------- plano: fases e alternativas ----------
test('plano: fases ordenadas; atos sem fase continuam a funcionar', async () => {
  const pid = (await ok('POST', 't/pacientes', { nome: 'Paciente Fases', data_nasc: '1990-01-01', medico_id: MA })).id;
  const mk = async (codigo, extra) => (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MA, servico_id: SV[codigo].id, descricao: SV[codigo].nome, preco: SV[codigo].preco, estado: 'planeado', ...extra })).id;
  const a = await mk('H001'), b = await mk('R001', { dente: '16' }), c = await mk('P001', { dente: '16' });
  for (const fase of [0, 10, 1.5, 'x']) assert.equal((await api('PUT', `clinico/atos/${b}`, { fase })).status, 400, String(fase));
  assert.equal((await ok('PUT', `clinico/atos/${a}`, { fase: 1 }, 'medA')).fase, 1);
  await ok('PUT', `clinico/atos/${c}`, { fase: 2 });
  const pl = await ok('GET', `pacientes/${pid}/plano`, undefined, 'medA');
  assert.deepEqual(pl.atos.map(t => [t.id, t.fase]), [[a, 1], [c, 2], [b, null]]);
  assert.equal(pl.total, 550); assert.deepEqual(pl.alternativas, []); assert.equal(pl.aceite, null);
  assert.equal(pl.atos[0].total, 50);
  assert.equal((await ok('PUT', `clinico/atos/${a}`, { fase: null })).fase, null);
  // o que já existia não mudou: os três continuam planeados na lista de tratamentos e no "por realizar"
  assert.equal((await ok('GET', `pacientes/${pid}/tratamentos`)).filter(t => t.estado === 'planeado').length, 3);
  assert.equal((await ok('GET', `pacientes/${pid}/resumo`)).por_realizar, 550);
});

test('plano: alternativas com total de cada uma; aceitar uma arquiva as outras; repor volta atrás', async () => {
  const pid = (await ok('POST', 't/pacientes', { nome: 'Paciente Alternativas', data_nasc: '1990-01-01', medico_id: MA })).id;
  const mk = async (codigo, extra) => (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MA, servico_id: SV[codigo].id, descricao: SV[codigo].nome, preco: SV[codigo].preco, estado: 'planeado', ...extra })).id;
  const comum = await mk('H001');
  const a1 = await mk('I001', { dente: '46' }), a2 = await mk('I002', { dente: '46' }), b1 = await mk('P002');
  assert.equal((await api('PUT', `clinico/atos/${a1}`, { alternativa: 'Z' })).status, 400);
  assert.deepEqual(await ok('PUT', `clinico/atos/${a1}`, { alternativa: 'a', fase: 1 }, 'medA'), { id: a1, estado: 'proposto', fase: 1, alternativa: 'A', categoria_clinica: 'implante', dados: null });
  await ok('PUT', `clinico/atos/${a2}`, { alternativa: 'A', fase: 2 }); await ok('PUT', `clinico/atos/${b1}`, { alternativa: 'B' });
  let pl = await ok('GET', `pacientes/${pid}/plano`);
  assert.deepEqual(pl.alternativas, [{ letra: 'A', estado: 'proposta', n: 2, total: 1500 }, { letra: 'B', estado: 'proposta', n: 1, total: 500 }]);
  assert.equal(pl.total, 50, 'o total do plano só conta o que está decidido');
  // enquanto não se decide, as propostas não aparecem como "por fazer" no resto da aplicação
  assert.deepEqual((await ok('GET', `pacientes/${pid}/tratamentos`)).map(t => t.id), [comum]);
  assert.equal((await ok('GET', `pacientes/${pid}/resumo`)).por_realizar, 50);
  // tirar da alternativa devolve o ato ao plano
  assert.equal((await ok('PUT', `clinico/atos/${b1}`, { alternativa: null })).estado, 'planeado');
  await ok('PUT', `clinico/atos/${b1}`, { alternativa: 'B' });
  assert.equal((await api('POST', `pacientes/${pid}/plano/aceitar`, { alternativa: 'C' })).status, 409);
  assert.equal((await api('POST', `pacientes/${pid}/plano/aceitar`, {})).status, 400);
  pl = await ok('POST', `pacientes/${pid}/plano/aceitar`, { alternativa: 'A' }, 'medA');
  assert.deepEqual(pl.alternativas, [{ letra: 'B', estado: 'arquivada', n: 1, total: 500 }]);
  assert.equal(pl.aceite, 'A'); assert.equal(pl.total, 1550);
  assert.deepEqual(pl.atos.filter(t => t.estado === 'planeado').map(t => t.id).sort(), [comum, a1, a2].sort());
  assert.deepEqual((await ok('GET', `pacientes/${pid}/tratamentos`)).map(t => t.id).sort(), [comum, a1, a2].sort());
  assert.equal((await api('PUT', `clinico/atos/${b1}`, { alternativa: 'A' })).status, 409, 'arquivado não muda de alternativa');
  assert.equal((await api('POST', `pacientes/${pid}/plano/aceitar`, { alternativa: 'B' })).status, 409);
  // repor: o que ainda não foi feito volta a ser proposta
  await ok('PUT', `t/tratamentos/${a1}`, { estado: 'realizado', data: '2026-03-10' });
  pl = await ok('POST', `pacientes/${pid}/plano/repor`, {});
  assert.deepEqual(pl.alternativas.map(x => [x.letra, x.estado, x.n]), [['A', 'proposta', 1], ['B', 'proposta', 1]]);
  assert.equal(D.get('SELECT estado FROM tratamentos WHERE id=?', a1).estado, 'realizado', 'o que já foi feito fica feito');
  assert.equal((await api('PUT', `clinico/atos/${a1}`, { alternativa: 'B' })).status, 409, 'um ato feito não muda de alternativa');
});

test('plano: aceitar o orçamento feito de uma alternativa aceita-a e arquiva as outras', async () => {
  const pid = (await ok('POST', 't/pacientes', { nome: 'Paciente Orçamento', data_nasc: '1990-01-01', medico_id: MA })).id;
  const ISE = D.get("SELECT id FROM ivas WHERE codigo='ISE'").id;
  const mk = async (codigo, alternativa) => { const id = (await ok('POST', 't/tratamentos', { paciente_id: pid, medico_id: MA, servico_id: SV[codigo].id, descricao: SV[codigo].nome, preco: SV[codigo].preco, iva_id: ISE, estado: 'planeado' })).id;
    await ok('PUT', `clinico/atos/${id}`, { alternativa }); return id; };
  const a = await mk('P003', 'A'), b = await mk('P002', 'B');
  const o = await ok('POST', 'orcamentos', { paciente_id: pid, medico_id: MA, linhas: [{ tratamento_id: b, servico_id: SV.P002.id, descricao: SV.P002.nome, preco: 480, iva_id: ISE }] });
  let pl = await ok('GET', `pacientes/${pid}/plano`);
  assert.equal(pl.atos.find(t => t.id === b).orcamento_id, o.id);
  await ok('POST', `orcamentos/${o.id}/aceitar`, {});
  pl = await ok('GET', `pacientes/${pid}/plano`);
  assert.equal(pl.aceite, 'B'); assert.equal(pl.total, 480, 'o preço é o do orçamento aceite');
  assert.equal(pl.atos.find(t => t.id === a).estado, 'arquivado');
  assert.deepEqual((await ok('GET', `pacientes/${pid}/tratamentos`)).map(t => [t.id, t.estado]), [[b, 'planeado']]);
});

// ---------- imagens ----------
test('imagens da ficha: lista só as imagens, com os limites; dentes, filtro por dente e miniatura', async () => {
  const sobe = async (qs, corpo = PNG()) => { const r = await api('POST', `pacientes/${P}/anexos?${qs}`, corpo); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const rx = await sobe('nome=rx16.png&categoria=RX&dente=16&data=2026-03-01&descricao=periapical');
  const pano = await sobe('nome=pano.png&categoria=' + encodeURIComponent('RX panorâmica') + '&data=2026-03-02');
  const antes = await sobe('nome=antes.png&categoria=Antes&dente=' + encodeURIComponent('11, 21') + '&data=2026-03-03');
  assert.equal(antes.dente, '11,21');
  await sobe('nome=doc.pdf&categoria=Consentimento', Buffer.from('%PDF-1.4 teste'));
  assert.equal((await api('POST', `pacientes/${P}/anexos?nome=x.png&dente=99`, PNG())).status, 400);
  assert.equal((await api('POST', `pacientes/${P}/anexos?nome=x.png&categoria=Inventada`, PNG())).status, 400);
  const r = await ok('GET', `pacientes/${P}/imagens`, undefined, 'medA');
  assert.deepEqual(r.imagens.map(i => i.id), [antes.id, pano.id, rx.id], 'da mais recente para a mais antiga, sem o PDF');
  assert.ok(r.imagens.every(i => i.mini === false && !('ficheiro' in i)));
  assert.equal(r.limite_ficheiro, ANX.LIMITES.ficheiro); assert.equal(r.limite_total, ANX.LIMITES.total);
  assert.equal(r.usado, 72 * 3 + 14);
  assert.deepEqual(r.tipos.map(t => t[0]), ['RX', 'RX panorâmica', 'Foto intraoral', 'Antes', 'Depois', 'Outro']);
  assert.deepEqual((await ok('GET', `pacientes/${P}/imagens?dente=21`)).imagens.map(i => i.id), [antes.id]);
  assert.deepEqual((await ok('GET', `pacientes/${P}/imagens?dente=16`)).imagens.map(i => i.id), [rx.id]);
  assert.equal((await api('GET', `pacientes/${P}/imagens?dente=1`)).status, 400);
  // miniatura
  assert.equal((await api('GET', `clinico/imagens/${rx.id}/miniatura`)).status, 404);
  for (const data of ['data:text/html;base64,PHNjcmlwdD4=', 'https://exemplo.pt/a.jpg', 'data:image/jpeg;base64,' + 'A'.repeat(130e3), 12]) assert.equal((await api('PUT', `clinico/imagens/${rx.id}/miniatura`, { data })).status, 400);
  await ok('PUT', `clinico/imagens/${rx.id}/miniatura`, { data: MINI }, 'medA');
  const m = await api('GET', `clinico/imagens/${rx.id}/miniatura`, undefined, 'medA');
  assert.equal(m.status, 200); assert.equal(m.tipo, 'image/jpeg'); assert.deepEqual([...m.body.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.equal((await ok('GET', `pacientes/${P}/imagens`)).imagens.find(i => i.id === rx.id).mini, true);
  const pdf = D.get("SELECT id FROM anexos WHERE mime='application/pdf' AND paciente_id=?", P).id;
  assert.equal((await api('PUT', `clinico/imagens/${pdf}/miniatura`, { data: MINI })).status, 400);
  // eliminar a imagem leva a miniatura
  await ok('DELETE', `t/anexos/${rx.id}`);
  assert.equal(D.listarFicheiros('miniaturas/').length, 0);
});

test('imagens: limite total por paciente', async () => {
  const antes = ANX.LIMITES.total;
  try {
    ANX.LIMITES.total = ANX.usado(P) + 100;
    assert.equal((await api('POST', `pacientes/${P}/anexos?nome=a.png`, PNG(50))).status, 200);
    const r = await api('POST', `pacientes/${P}/anexos?nome=b.png`, PNG(50));
    assert.equal(r.status, 413); assert.match(r.body.erro, /limite por paciente/);
    assert.equal((await api('POST', `pacientes/${P2}/anexos?nome=b.png`, PNG(50))).status, 200, 'o limite é por paciente');
  } finally { ANX.LIMITES.total = antes; }
});

// ---------- periodontograma: autor ----------
test('periodontograma: cada exame fica com a data e o autor', async () => {
  const e = await ok('POST', `pacientes/${P}/perio`, { data: '2026-03-10', medico_id: MA, dados: {} }, 'medA');
  assert.equal(e.autor_nome, 'medA'); assert.equal(e.medico_nome, 'Dra. Alfa');
  await ok('PUT', `perio/${e.id}`, { notas: 'revisto' });
  assert.equal((await ok('GET', `perio/${e.id}`)).autor_nome, 'medA', 'quem corrige não passa a ser o autor');
});

// ---------- acesso ----------
test('o médico só chega aos atos e às imagens dos seus pacientes; receção e assistente a todos', async () => {
  const t2 = (await ok('POST', 't/tratamentos', { paciente_id: P2, medico_id: MB, servico_id: SV.I001.id, descricao: 'Implante', estado: 'realizado', dente: '36' })).id;
  const i2 = (await api('POST', `pacientes/${P2}/anexos?nome=x.png&categoria=RX`, PNG())).body.id;
  await ok('PUT', `clinico/imagens/${i2}/miniatura`, { data: MINI });
  const rotas = [['GET', `pacientes/${P2}/plano`], ['GET', `pacientes/${P2}/implantes`], ['GET', `pacientes/${P2}/imagens`], ['POST', `pacientes/${P2}/plano/aceitar`, { alternativa: 'A' }], ['POST', `pacientes/${P2}/plano/repor`, {}],
    ['PUT', `clinico/atos/${t2}`, { fase: 1 }], ['GET', `clinico/atos/${t2}/implante`], ['PUT', `clinico/imagens/${i2}/miniatura`, { data: MINI }], ['GET', `clinico/imagens/${i2}/miniatura`]];
  for (const [m, u, c] of rotas) {
    const r = await api(m, u, c, 'medA');
    assert.equal(r.status, 403, `${m} ${u}`); assert.equal(r.body.codigo, 'nao_atribuido');
    for (const quem of ['rec', 'ass']) { const s = (await api(m, u, c, quem)).status; assert.ok(![401, 403].includes(s) && s < 500, `${quem} ${m} ${u}: ${s}`); }
  }
  assert.equal((await api('GET', 'pacientes/999999/plano')).status, 404);
  assert.equal((await api('GET', 'clinico/coisa')).status, 404);
  assert.equal((await fetch(base + '/api/clinico/modelos')).status, 401);
});
