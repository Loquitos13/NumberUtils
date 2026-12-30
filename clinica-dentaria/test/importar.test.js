'use strict';
// Testes da importação de pacientes por ficheiro (node --test). Usa uma base de dados temporária e ficheiros sintéticos (nomes inventados).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-teste-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
const { server } = require('../server');
const D = require('../db');
const IMP = require('../importar');
const { parseCsv } = require('../public/js/csv');

let base, cookie = '', ckRec = '', ckMed = '';
async function api(metodo, url, corpo, ck = cookie) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const texto = await r.text();
  let body; try { body = JSON.parse(texto); } catch { body = texto; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const importar = (csv, mapa, extra = {}) => ok('POST', 'importar/pacientes', { csv, mapa, ...extra });
const contas = r => [r.criados, r.atualizados, r.duplicados, r.avisos, r.rejeitadas];
const b64 = (texto, enc = 'utf8') => Buffer.from(texto, enc).toString('base64');
const nomes = async q => (await ok('GET', 'pacientes?q=' + encodeURIComponent(q))).map(p => p.nome);
const ficha = async q => { const [p] = await ok('GET', 'pacientes?ativos=0&q=' + encodeURIComponent(q)); return p && ok('GET', 't/pacientes/' + p.id); };
// linhas do relatório (sem o cabeçalho): [linha, resultado, motivo]
const relatorio = csv => parseCsv(csv).slice(1);
// NIF válido a partir de 8 dígitos (inventados para os testes)
const nif = oito => { let s = 0; for (let i = 0; i < 8; i++) s += Number(oito[i]) * (9 - i); const c = 11 - (s % 11); return oito + (c >= 10 ? 0 : c); };
const N1 = nif('21000001'), N2 = nif('21000002'), N3 = nif('21000003'), N4 = nif('21000004');

// .xlsx mínimo: ZIP com as entradas comprimidas (deflate), como o Excel grava
function zip(ficheiros) {
  const partes = [], central = []; let off = 0;
  for (const [nome, texto] of Object.entries(ficheiros)) {
    const n = Buffer.from(nome), dados = Buffer.from(texto), comp = zlib.deflateRawSync(dados), crc = zlib.crc32(dados);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8); l.writeUInt32LE(crc, 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(dados.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(dados.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    partes.push(l, n, comp); central.push(c, n); off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(central.length / 2, 8); fim.writeUInt16LE(central.length / 2, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...partes, cd, fim]);
}
const xlsx = (folha, cadeias) => zip({
  '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml': '<workbook xmlns:r="x"><sheets><sheet name="Utentes" sheetId="7" r:id="rId3"/><sheet name="Outra" sheetId="8" r:id="rId4"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId4" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Target="worksheets/sheet2.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Folha errada</t></is></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': `<worksheet><sheetData>${folha}</sheetData></worksheet>`,
  'xl/sharedStrings.xml': `<sst>${cadeias.map(c => `<si>${c}</si>`).join('')}</sst>`,
}).toString('base64');

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  const entrar = async (perfil, login) => {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil });
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password: 'provisoria1' }) });
    const ck = r.headers.get('set-cookie').split(';')[0];
    await ok('POST', 'password', { atual: 'provisoria1', nova: 'uma-nova-boa' }, ck);
    return ck;
  };
  ckRec = await entrar('rececao', 'rec'); ckMed = await entrar('medico', 'med');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- ensaio ----------
test('ensaio: conta o que a importação faria, mostra as linhas interpretadas e não grava nada', async () => {
  const antes = D.get('SELECT (SELECT COUNT(*) FROM pacientes) p, (SELECT COUNT(*) FROM importacoes) i, (SELECT COUNT(*) FROM logs) l');
  const r = await importar('Nome;Contribuinte;Nasc\nANACLETA SIMULADA;123456789;01/02/1990\nRui Simulado;111111111;\n;;03/03/1993\n', ['nome', 'nif', 'data_nasc'], { simular: true });
  assert.deepEqual(contas(r), [2, 0, 0, 1, 1]);
  assert.equal(r.total, 3); assert.equal(r.sem_data_nasc, 1); assert.equal(r.id, undefined);
  assert.deepEqual(r.previa, [
    { linha: 2, resultado: 'criada', avisos: false, motivo: '', nome: 'Anacleta Simulada', data_nasc: '1990-02-01', nif: '123456789', telemovel: '' },
    { linha: 3, resultado: 'criada', avisos: true, motivo: 'sem data de nascimento; NIF inválido: ficou vazio', nome: 'Rui Simulado', data_nasc: '', nif: '', telemovel: '' },
    { linha: 4, resultado: 'rejeitada', avisos: false, motivo: 'Sem nome', nome: '', data_nasc: '1993-03-03', nif: '', telemovel: '' },
  ]);
  assert.deepEqual(r.motivos, [{ tipo: 'aviso', motivo: 'NIF inválido: ficou vazio', n: 1 }, { tipo: 'rejeitada', motivo: 'Sem nome', n: 1 }]);
  assert.deepEqual(relatorio(r.relatorio), [['2', 'Criada', ''], ['3', 'Criada com avisos', 'sem data de nascimento; NIF inválido: ficou vazio'], ['4', 'Rejeitada', 'Sem nome']]);
  assert.deepEqual(D.get('SELECT (SELECT COUNT(*) FROM pacientes) p, (SELECT COUNT(*) FROM importacoes) i, (SELECT COUNT(*) FROM logs) l'), antes);
  assert.equal((await ok('GET', 'importar')).ultima, null);
});

// ---------- gravar ----------
test('importação cria os pacientes, mantém o n.º do ficheiro, numera os restantes e regista no log', async () => {
  const csv = 'Processo;Nome;Data Nascimento\n;Rui Real;1990-12-31\n50;Ana Real;03/04/1980\nP-7;Zulmiro Real;\n';
  const r = await importar(csv, ['numero', 'nome', 'data_nasc'], { nome: 'utentes <b>.csv' });
  assert.deepEqual(contas(r), [3, 0, 0, 1, 0]);
  const ps = (await ok('GET', 'pacientes?q=Real')).map(p => [p.nome, p.numero, p.data_nasc]);
  assert.deepEqual(ps, [['Ana Real', 50, '1980-04-03'], ['Rui Real', 51, '1990-12-31'], ['Zulmiro Real', 52, null]]);
  const u = (await ok('GET', 'importar')).ultima;
  assert.deepEqual([u.id, u.criados, u.ficheiro, u.pode_desfazer, u.utilizador], [r.id, 3, 'utentes b.csv', true, 'Administrador']);
  const log = D.get("SELECT acao, detalhe FROM logs WHERE acao='importar pacientes' ORDER BY id DESC LIMIT 1");
  assert.match(log.detalhe, /criados=3 atualizados=0 duplicados=0 avisos=1 rejeitadas=0/);
});

test('datas em vários formatos: dd/mm/aaaa, aaaa-mm-dd, dd-mm-aa, com hora, n.º de série do Excel; as impossíveis ficam vazias com aviso', async () => {
  const csv = 'Nome;Nasc\nData Um;05/06/1977\nData Dois;1977-06-05\nData Tres;5-6-77\nData Quatro;28281\nData Cinco;05.06.1977 00:00:00\nData Seis;31/02/1990\nData Sete;01/01/2090\nData Oito;amanhã\n';
  const r = await importar(csv, ['nome', 'data_nasc']);
  assert.deepEqual(contas(r), [8, 0, 0, 3, 0]);
  const ps = Object.fromEntries((await ok('GET', 'pacientes?q=Data ')).map(p => [p.nome, p.data_nasc]));
  assert.deepEqual(ps, { 'Data Um': '1977-06-05', 'Data Dois': '1977-06-05', 'Data Tres': '1977-06-05', 'Data Quatro': '1977-06-05', 'Data Cinco': '1977-06-05', 'Data Seis': null, 'Data Sete': null, 'Data Oito': null });
  assert.deepEqual(r.motivos, [{ tipo: 'aviso', motivo: 'Data de nascimento inválida: ficou vazia', n: 3 }]);
  assert.equal(IMP.lerData('3-4-05'), '2005-04-03'); assert.equal(IMP.lerData('19850403'), '1985-04-03'); assert.equal(IMP.lerData('1985-04-03T10:20:30'), '1985-04-03');
});

test('data de nascimento em falta: a importação aceita (a ficha fica "Em falta"); criar pela API continua a exigi-la', async () => {
  const r = await importar('Nome\nSemdata Importada\n', ['nome']);
  assert.deepEqual([contas(r), r.sem_data_nasc], [[1, 0, 0, 0, 0], 1]);
  assert.equal((await ficha('Semdata Importada')).data_nasc, null);
  assert.deepEqual(await api('POST', 't/pacientes', { nome: 'Semdata Manual' }).then(r => [r.status, r.body]), [400, { erro: 'A data de nascimento é obrigatória' }]);
});

test('NIF inválido é aviso e a ficha entra sem NIF; telemóveis, e-mail, código postal e género são normalizados', async () => {
  const csv = 'Nome;NIF;Telemóvel;Telefone;Email;CP;Sexo\n'
    + 'Norma Um;PT 123 456 789;+351 912 345 678;22 345 67 89;Norma@Example.COM;4400123;Feminino\n'
    + 'Norma Dois;111111111;00351912345679;12345;sem email;4400-123;x\n'
    + 'Norma Tres;999999990;+34 600 111 222;;norma3@example.com;;m\n';
  const r = await importar(csv, ['nome', 'nif', 'telemovel', 'telefone', 'email', 'cod_postal', 'genero']);
  assert.deepEqual(contas(r), [3, 0, 0, 1, 0]);
  const f = async n => { const p = await ficha(n); return [p.nif, p.telemovel, p.telefone, p.email, p.cod_postal, p.genero]; };
  assert.deepEqual(await f('Norma Um'), ['123456789', '912345678', '223456789', 'norma@example.com', '4400-123', 'F']);
  assert.deepEqual(await f('Norma Dois'), [null, '912345679', null, null, '4400-123', null]);
  assert.deepEqual(await f('Norma Tres'), [null, '+34600111222', null, 'norma3@example.com', null, 'M']);
  assert.equal(relatorio(r.relatorio)[1][2], 'sem data de nascimento; NIF inválido: ficou vazio; Telefone inválido: ficou vazio; Género não reconhecido: ficou vazio');
});

test('nomes em MAIÚSCULAS passam a maiúscula inicial; a opção desliga-se; nome e apelido em colunas separadas juntam-se', async () => {
  const csv = 'Nome;Apelido\nMAIUSCULINA DA CONCEIÇÃO;D\'OREY E SOUSA\nMista;McTavish\n';
  await importar(csv, ['nome', 'apelido']);
  assert.deepEqual(await nomes('Maiusculina'), ["Maiusculina da Conceição d'Orey e Sousa"]);
  assert.deepEqual(await nomes('Mista'), ['Mista McTavish']);
  await importar('Nome\nGRITADO TAL QUAL\n', ['nome'], { capitalizar: false });
  assert.deepEqual(await nomes('GRITADO'), ['GRITADO TAL QUAL']);
});

// ---------- leitura do ficheiro ----------
test('separador detetado: ponto e vírgula, vírgula e tabulação', async () => {
  for (const [sep, nome] of [[';', 'Ponto'], [',', 'Virgula'], ['\t', 'Tabulada']]) {
    const csv = ['Nome', 'Localidade'].join(sep) + '\n' + [`Sep ${nome}`, 'Gaia'].join(sep) + '\n';
    const a = await ok('POST', 'importar/analisar', { csv });
    assert.deepEqual([a.tipo, a.separador, a.cabecalho, a.total, a.sugestao], ['csv', sep, ['Nome', 'Localidade'], 1, ['nome', 'localidade']]);
    assert.deepEqual(contas(await importar(csv, a.sugestao)), [1, 0, 0, 0, 0]);
    assert.equal((await ficha(`Sep ${nome}`)).localidade, 'Gaia');
  }
});

test('codificação detetada a partir dos bytes: Windows-1252, UTF-8 com BOM e UTF-16 (texto Unicode do Excel)', async () => {
  const casos = [['Windows-1252', b64('Nome;Localidade\nJoão Latino;Évora\n', 'latin1'), 'João Latino', 'Évora'],
    ['UTF-8', b64('\uFEFFNome,Localidade\nInês Unicode,Óbidos\n'), 'Inês Unicode', 'Óbidos'],
    ['UTF-16', b64('\uFEFFNome\tLocalidade\nZé Dezasseis\tÍlhavo\n', 'utf16le'), 'Zé Dezasseis', 'Ílhavo']];
  for (const [cod, ficheiro, nome, local] of casos) {
    const a = await ok('POST', 'importar/analisar', { ficheiro });
    assert.deepEqual([a.codificacao, a.cabecalho], [cod, ['Nome', 'Localidade']]);
    assert.deepEqual(contas(await ok('POST', 'importar/pacientes', { ficheiro, mapa: ['nome', 'localidade'] })), [1, 0, 0, 0, 0]);
    assert.equal((await ficha(nome)).localidade, local);
  }
});

test('Excel .xlsx: lê a 1.ª folha do livro (cadeias partilhadas, texto na célula, números, datas em n.º de série, células e linhas vazias)', async () => {
  const folha = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" s="1"><v>28281</v></c><c r="C2"><v>9.12345671E8</v></c><c r="D2" t="inlineStr"><is><t>Gaia &amp; Porto</t></is></c></row>'
    + '<row r="3"/>'
    + '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="D4" t="str"><v>Espinho</v></c></row>';
  const ficheiro = xlsx(folha, ['<t>Nome</t>', '<t>Data Nasc.</t>', '<t>Telemóvel</t>', '<t>Localidade</t>', '<r><t>Excelina </t></r><r><t>Folha</t></r><rPh><t>lixo</t></rPh>', '<t xml:space="preserve">Xavier Folha</t>']);
  const a = await ok('POST', 'importar/analisar', { ficheiro });
  assert.deepEqual([a.tipo, a.cabecalho, a.total, a.sugestao, a.exemplos], ['xlsx', ['Nome', 'Data Nasc.', 'Telemóvel', 'Localidade'], 2, ['nome', 'data_nasc', 'telemovel', 'localidade'], ['Excelina Folha', '28281', '912345671', 'Gaia & Porto']]);
  const r = await ok('POST', 'importar/pacientes', { ficheiro, mapa: a.sugestao });
  assert.deepEqual(contas(r), [2, 0, 0, 0, 0]);
  assert.deepEqual(r.previa.map(p => p.linha), [2, 4], 'o n.º da linha é o do Excel');
  const p = await ficha('Excelina Folha');
  assert.deepEqual([p.data_nasc, p.telemovel, p.localidade], ['1977-06-05', '912345671', 'Gaia & Porto']);
  assert.equal((await ficha('Xavier Folha')).localidade, 'Espinho');
});

test('ficheiros que não se conseguem ler dão uma mensagem que diz o que fazer', async () => {
  const xls = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600)]).toString('base64');
  assert.match((await api('POST', 'importar/analisar', { ficheiro: xls })).body.erro, /Excel antigo \(\.xls\).*Guardar como › CSV/);
  const estragado = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(300, 7)]).toString('base64');
  assert.deepEqual(await api('POST', 'importar/analisar', { ficheiro: estragado }).then(r => [r.status, r.body.erro]), [400, 'Não foi possível ler este ficheiro Excel. No Excel, use Guardar como › CSV e carregue esse ficheiro.']);
  assert.deepEqual(await api('POST', 'importar/pacientes', { csv: 'Nome;Notas\n"Ana Aspas;x\nRui;y\n', mapa: ['nome', 'notas'], simular: true }).then(r => [r.status, r.body.erro]), [400, 'CSV inválido: aspas por fechar']);
  assert.deepEqual(await api('POST', 'importar/analisar', { csv: 'Nome;NIF\n\n' }).then(r => [r.status, r.body.erro]), [400, 'O ficheiro não tem linhas de dados (a 1.ª linha tem de ter os nomes das colunas).']);
  assert.equal((await api('POST', 'importar/analisar', {})).body.erro, 'Falta o ficheiro');
  assert.equal((await api('POST', 'importar/pacientes', { csv: 'Apelido\nSó\n', mapa: ['apelido'] })).body.erro, 'Associe uma coluna ao nome');
});

// ---------- colunas ----------
test('colunas: sugestão pelo nome do cabeçalho (sinónimos), sem repetir campos', () => {
  const cab = ['N.º Processo', 'Nome do Utente', 'Dt. Nasc.', 'N.º de Contribuinte', 'Nº Utente', 'Contacto', 'Tel.', 'E-mail', 'Morada', 'Cód. Postal', 'Localidade', 'Seguradora', 'Obs.', 'Telefone de emergência', 'Nome do médico', 'Data de Nascimento', 'Saldo'];
  assert.deepEqual(IMP.sugerir(cab), ['numero', 'nome', 'data_nasc', 'nif', 'sns', 'telemovel', 'telefone', 'email', 'morada', 'cod_postal', 'localidade', 'entidade', 'notas', 'telefone_emergencia', '', '', '']);
  assert.deepEqual(IMP.sugerir(['Paciente', 'NIF', 'Nascimento', 'Telemóvel', 'Entidade', 'Observações', 'Ficha']), ['nome', 'nif', 'data_nasc', 'telemovel', 'entidade', 'notas', 'numero']);
});

test('colunas: o mapa usado numa importação fica guardado e é o sugerido da próxima vez (também as colunas ignoradas)', async () => {
  const csv = 'Designação;Sítio;Utente\nGuardada Mapa;Mapalândia;Ignorado\n';
  const a = await ok('POST', 'importar/analisar', { csv });
  assert.deepEqual([a.sugestao, a.guardado], [['', '', 'nome'], false]);
  await importar(csv, ['nome', 'localidade', ''], { simular: true });
  assert.deepEqual((await ok('POST', 'importar/analisar', { csv })).sugestao, ['', '', 'nome'], 'o ensaio não guarda o mapa');
  await importar(csv, ['nome', 'localidade', '']);
  const b = await ok('POST', 'importar/analisar', { csv: 'SÍTIO;designacao;utente;NIF\nx;y;z;\n' });
  assert.deepEqual([b.sugestao, b.guardado], [['localidade', 'nome', '', 'nif'], true]);
  assert.equal((await ficha('Guardada Mapa')).localidade, 'Mapalândia');
});

test('nomes de colunas e valores que coincidem com propriedades internas do JavaScript não baralham a leitura', async () => {
  const csv = 'Constructor;Nome;Sexo;__proto__;toString\nx;Protolina Segura;constructor;y;z\n';
  const a = await ok('POST', 'importar/analisar', { csv });
  assert.deepEqual(a.sugestao, ['', 'nome', 'genero', '', '']);
  const r = await importar(csv, a.sugestao);
  assert.deepEqual(contas(r), [1, 0, 0, 1, 0]);
  assert.equal((await ficha('Protolina Segura')).genero, null);
  assert.deepEqual((await ok('POST', 'importar/analisar', { csv })).sugestao, ['', 'nome', 'genero', '', '']);
});

test('campos fora da ficha são recusados; os campos conhecidos vêm com rótulo', async () => {
  for (const campo of ['pass_hash', 'foto', 'id', 'responsavel_id']) {
    assert.deepEqual(await api('POST', 'importar/pacientes', { csv: 'Nome;X\nA;1\n', mapa: ['nome', campo], simular: true }).then(r => [r.status, r.body]), [400, { erro: 'Campo desconhecido: ' + campo }]);
  }
  const i = await ok('GET', 'importar');
  assert.deepEqual(i.limites, { bytes: 5 * 1024 * 1024, linhas: 20000 });
  assert.deepEqual(i.campos.slice(0, 3), [['nome', 'Nome'], ['apelido', 'Apelido (junta ao nome)'], ['numero', 'N.º de processo']]);
});

test('seguro e médico pelo nome (sem acentos nem maiúsculas, ou abreviatura); o desconhecido é aviso e a ficha entra sem ele', async () => {
  const m = await ok('POST', 't/medicos', { nome: 'Dra. Ana Ribeiro', abreviatura: 'AR' });
  const csv = 'Nome;Seguro;Médico\nNm Um;medis;DRA. ANA RIBEIRO\nNm Dois;;ar\nNm Tres;Seguro X;\nNm Quatro;Médis;Dr. Ninguém\nNm Cinco;Seguro X;\n';
  const r = await importar(csv, ['nome', 'entidade', 'medico']);
  assert.deepEqual(contas(r), [5, 0, 0, 3, 0]);
  assert.deepEqual(r.motivos, [{ tipo: 'aviso', motivo: 'Seguro/entidade desconhecido: Seguro X', n: 2 }, { tipo: 'aviso', motivo: 'Médico desconhecido: Dr. Ninguém', n: 1 }]);
  const medis = (await ok('GET', 't/entidades')).find(e => e.nome === 'Médis').id;
  const ps = await ok('GET', 'pacientes?q=Nm ');
  const t = await Promise.all(ps.map(p => ok('GET', 't/pacientes/' + p.id)));
  assert.deepEqual(t.map(p => [p.nome, p.entidade_id, p.medico_id]), [['Nm Cinco', null, null], ['Nm Dois', null, m.id], ['Nm Quatro', medis, null], ['Nm Tres', null, null], ['Nm Um', medis, m.id]]);
  assert.equal(D.get('SELECT COUNT(*) n FROM pacientes_medicos WHERE medico_id=?', m.id).n, 2, 'o médico da ficha fica atribuído');
});

test('ids de tabelas e opções sim/não que não existem são avisos, sem abortar a importação', async () => {
  const csv = 'Nome;Entidade;Ativo;SMS\nFk Acme;ACME;;\nFk Zero;9999;;\nFk Flag;;talvez;\nFk Boa;1;não;sim\n';
  const r = await importar(csv, ['nome', 'entidade_id', 'ativo', 'sms_ok']);
  assert.deepEqual(contas(r), [4, 0, 0, 3, 0]);
  const p = await ficha('Fk Boa');
  assert.deepEqual([p.ativo, p.entidade_id, p.sms_ok], [0, 1, 1]);
  const z = await ficha('Fk Zero');
  assert.deepEqual([z.ativo, z.entidade_id, z.sms_ok], [1, null, 1], 'os valores por omissão da ficha mantêm-se');
});

// ---------- duplicados ----------
test('duplicados: pelo NIF, senão por nome e data de nascimento, senão por nome e telemóvel; por omissão saltam', async () => {
  await importar(`Nome;NIF;Nasc;Tlm\nDuplina Base;${N1};01/01/1970;910000001\n` + 'Duarte Base;;02/02/1972;\nDulce Base;;;910000003\n', ['nome', 'nif', 'data_nasc', 'telemovel']);
  const csv = 'Nome;NIF;Nasc;Tlm\n'
    + `Outro Nome Qualquer;${N1.replace(/(...)(...)/, '$1 $2 ')};;\n`           // mesmo NIF
    + 'DUARTE  BASE;;1972-02-02;\n'                     // mesmo nome (maiúsculas, espaços) e data
    + 'Dulce Báse;;;+351 910 000 003\n'                 // mesmo nome (acentos) e telemóvel
    + 'Dulce Base;;;910000009\n'                        // outro telemóvel: é outra pessoa
    + 'Duarte Base;;03/03/1973;\n'                      // outra data: é outra pessoa
    + `Dinis Novo;${N2};04/04/1974;\n`
    + `Dinis Novo Repetido;${N2};;\n`;              // repetido dentro do ficheiro
  const sim = await importar(csv, ['nome', 'nif', 'data_nasc', 'telemovel'], { simular: true });
  assert.deepEqual(contas(sim), [3, 0, 4, 0, 0]);
  assert.deepEqual(relatorio(sim.relatorio).map(l => l.slice(1)), [
    ['Já existe', 'já existe uma ficha (mesmo NIF)'], ['Já existe', 'já existe uma ficha (mesmo nome e data de nascimento)'], ['Já existe', 'já existe uma ficha (mesmo nome e telefone)'],
    ['Criada', 'sem data de nascimento'], ['Criada', ''], ['Criada', ''], ['Já existe', 'repetida no ficheiro (linha 7) (mesmo NIF)']]);
  assert.deepEqual(contas(await importar(csv, ['nome', 'nif', 'data_nasc', 'telemovel'])), [3, 0, 4, 0, 0]);
  assert.deepEqual(contas(await importar(csv, ['nome', 'nif', 'data_nasc', 'telemovel'])), [0, 0, 7, 0, 0], 'importar duas vezes não duplica');
  assert.deepEqual(await nomes('Base'), ['Duarte Base', 'Duarte Base', 'Dulce Base', 'Dulce Base', 'Duplina Base']);
  assert.equal((await nomes('Outro Nome Qualquer')).length, 0);
});

test('n.º de processo: o mesmo n.º com outro nome não é duplicado (recebe n.º novo, com aviso); com o mesmo nome, é', async () => {
  await importar('N;Nome\n700;Procópio Setecentos\n', ['numero', 'nome']);
  const r = await importar('N;Nome\n700;Quitéria Outra\n700;PROCÓPIO SETECENTOS\n', ['numero', 'nome']);
  assert.deepEqual(contas(r), [1, 0, 1, 1, 0]);
  const q = await ficha('Quitéria Outra');
  assert.ok(q.numero > 700);
  assert.match(relatorio(r.relatorio)[0][2], /N\.º de processo já usado por outra ficha: recebe o seguinte/);
});

test('"atualizar campos vazios": preenche só o que está vazio, nunca sobrepõe, e não mexe no NIF de uma ficha com documentos', async () => {
  await importar('Nome;NIF;Nasc;Tlm;Local\nAtualina Vazia;;05/05/1975;910000050;Gaia\nAtualino Documentado;;06/06/1976;;\n', ['nome', 'nif', 'data_nasc', 'telemovel', 'localidade']);
  const doc = await ficha('Atualino Documentado');
  D.run("INSERT INTO documentos (tipo, numero, paciente_id, data, total, legado) VALUES ('FT', 'ANTIGA 1', ?, '2020-01-01', 10, 1)", doc.id);
  const csv = `Nome;NIF;Nasc;Tlm;Local;Email\nAtualina Vazia;${N3};05/05/1975;910000099;Porto;atualina@example.com\nAtualino Documentado;${N4};06/06/1976;910000051;;\n`;
  const mapa = ['nome', 'nif', 'data_nasc', 'telemovel', 'localidade', 'email'];
  assert.deepEqual(contas(await importar(csv, mapa)), [0, 0, 2, 0, 0], 'por omissão salta');
  assert.equal((await ficha('Atualina Vazia')).email, null);
  const r = await importar(csv, mapa, { duplicados: 'atualizar' });
  assert.deepEqual(contas(r), [0, 2, 0, 1, 0]);
  const a = await ficha('Atualina Vazia');
  assert.deepEqual([a.nif, a.telemovel, a.localidade, a.email], [N3, '910000050', 'Gaia', 'atualina@example.com']);
  const d = await ficha('Atualino Documentado');
  assert.deepEqual([d.nif, d.telemovel], [null, '910000051']);
  assert.deepEqual(relatorio(r.relatorio).map(l => l.slice(1)), [
    ['Atualizada', 'já existe uma ficha (mesmo nome e data de nascimento); preenchido: NIF, E-mail'],
    ['Atualizada com avisos', 'já existe uma ficha (mesmo nome e data de nascimento); preenchido: Telemóvel; NIF não preenchido: a ficha já tem documentos']]);
  assert.deepEqual(contas(await importar(csv, mapa, { duplicados: 'atualizar' })), [0, 0, 2, 0, 0], 'à segunda já não há nada por preencher');
  // desfazer repõe os campos preenchidos (e só esses)
  assert.deepEqual(await ok('POST', 'importar/desfazer', { id: (await ok('GET', 'importar')).ultima.id }), { ok: true, apagadas: 0, repostos: 0 });
});

// ---------- relatório ----------
test('relatório: fica guardado, descarrega-se em CSV e as células não podem ser lidas como fórmulas', async () => {
  const r = await importar('Nome;Seguro\nRelatina Formula;=cmd|calc\n;x\n', ['nome', 'entidade']);
  const d = await api('GET', 'importar/relatorio/' + r.id);
  assert.equal(d.status, 200);
  assert.match(d.headers.get('content-type'), /^text\/csv/);
  assert.match(d.headers.get('content-disposition'), /attachment; filename="importacao-\d+\.csv"/);
  assert.equal(d.body, r.relatorio.replace(/^\uFEFF/, '')); assert.equal(r.relatorio[0], '\uFEFF', 'com BOM: o Excel abre-o com os acentos certos');
  assert.deepEqual(relatorio(d.body), [['2', 'Criada com avisos', 'sem data de nascimento; Seguro/entidade desconhecido: =cmd|calc'], ['3', 'Rejeitada', 'Sem nome']]);
  assert.ok(!d.body.includes('Relatina'), 'o relatório não repete os dados do ficheiro');
  for (const [v, esperado] of [['=1+1', `"'=1+1"`], ['+351', `"'+351"`], ['-2', `"'-2"`], ['@x', `"'@x"`], ['\tx', `"'\tx"`], ['a"b', '"a""b"'], ['normal', '"normal"']]) assert.equal(IMP.celula(v), esperado);
  assert.equal((await api('GET', 'importar/relatorio/999999')).status, 404);
  const modelo = await api('GET', 'importar/modelo');
  assert.match(modelo.headers.get('content-disposition'), /modelo-pacientes\.csv/);
  const linhas = parseCsv(modelo.body);
  assert.deepEqual(IMP.sugerir(linhas[0]).filter(c => !c), [], 'todas as colunas do modelo são reconhecidas');
  assert.deepEqual(contas(await importar(modelo.body, IMP.sugerir(linhas[0]), { simular: true })), [2, 0, 0, 0, 0]);
});

test('o ficheiro carregado não fica guardado: nem em disco, nem na base de dados', async () => {
  const antes = D.get('SELECT COUNT(*) n FROM ficheiros').n;
  const r = await importar('Nome;Coisa\nEfemerina Passageira;MARCA-QUE-NAO-PODE-FICAR\n', ['nome', '']);
  assert.equal(D.get('SELECT COUNT(*) n FROM ficheiros').n, antes);
  const linha = D.get('SELECT * FROM importacoes WHERE id=?', r.id);
  assert.ok(!JSON.stringify(linha).includes('MARCA-QUE-NAO-PODE-FICAR') && !JSON.stringify(linha).includes('Efemerina'));
  assert.deepEqual(fs.readdirSync(dir).filter(f => !['pg', 'ficheiros'].includes(f) && /csv|import/i.test(f)), []);
});

// ---------- desfazer ----------
test('desfazer a última importação: apaga as fichas criadas; deixa de ser possível quando uma delas tem marcações', async () => {
  const csv = 'Nome;Nasc\nDesfeita Um;01/01/1981\nDesfeita Dois;02/02/1982\n';
  const r1 = await importar(csv, ['nome', 'data_nasc']);
  assert.equal((await nomes('Desfeita')).length, 2);
  assert.deepEqual(await api('POST', 'importar/desfazer', { id: r1.id - 1 }).then(r => [r.status, r.body.erro]), [409, 'Só se pode desfazer a última importação. Atualize a página.']);
  assert.deepEqual(await ok('POST', 'importar/desfazer', { id: r1.id }), { ok: true, apagadas: 2, repostos: 0 });
  assert.equal((await nomes('Desfeita')).length, 0);
  const u = (await ok('GET', 'importar')).ultima;
  assert.ok(u.desfeita_em && !u.pode_desfazer);
  assert.deepEqual(await api('POST', 'importar/desfazer', { id: r1.id }).then(r => [r.status, r.body.erro]), [409, 'Esta importação já foi desfeita.']);
  assert.match(D.get("SELECT detalhe FROM logs WHERE acao='desfazer importação' ORDER BY id DESC LIMIT 1").detalhe, /fichas apagadas=2/);

  // volta a importar (as fichas apagadas já não contam como duplicados) e marca uma consulta a uma delas
  const r2 = await importar(csv, ['nome', 'data_nasc']);
  assert.deepEqual(contas(r2), [2, 0, 0, 0, 0]);
  const p = await ficha('Desfeita Um');
  const med = D.get('SELECT id FROM medicos ORDER BY id LIMIT 1').id;
  D.run("INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim, estado_id) VALUES (?,?, '2031-05-05T10:00', '2031-05-05T10:30', 1)", p.id, med);
  const u2 = (await ok('GET', 'importar')).ultima;
  assert.deepEqual([u2.pode_desfazer, u2.com_atividade], [false, 1]);
  assert.deepEqual(await api('POST', 'importar/desfazer', { id: r2.id }).then(r => [r.status, r.body.erro]), [409, 'Já não se pode desfazer: uma das fichas criadas já tem marcações, tratamentos, documentos ou outros registos.']);
  assert.equal((await nomes('Desfeita')).length, 2, 'não apaga nenhuma');
});

test('desfazer repõe os campos que a importação preencheu, menos os que alguém mudou entretanto', async () => {
  await importar('Nome;Nasc\nReposta Campos;03/03/1983\n', ['nome', 'data_nasc']);
  const r = await importar('Nome;Nasc;Email;Local\nReposta Campos;03/03/1983;reposta@example.com;Gaia\n', ['nome', 'data_nasc', 'email', 'localidade'], { duplicados: 'atualizar' });
  const p = await ficha('Reposta Campos');
  assert.deepEqual([p.email, p.localidade], ['reposta@example.com', 'Gaia']);
  await ok('PUT', 't/pacientes/' + p.id, { localidade: 'Porto' });
  assert.deepEqual(await ok('POST', 'importar/desfazer', { id: r.id }), { ok: true, apagadas: 0, repostos: 1 });
  const d = await ficha('Reposta Campos');
  assert.deepEqual([d.email, d.localidade], [null, 'Porto']);
});

// ---------- perfis e limites ----------
test('só o administrador: receção e médico recebem 403 em todas as rotas da importação', async () => {
  const rotas = [['GET', 'importar'], ['GET', 'importar/modelo'], ['GET', 'importar/relatorio/1'], ['POST', 'importar/analisar', { csv: 'Nome\nIntruso\n' }],
    ['POST', 'importar/pacientes', { csv: 'Nome\nIntruso\n', mapa: ['nome'] }], ['POST', 'importar/desfazer', { id: 1 }]];
  for (const ck of [ckRec, ckMed]) for (const [m, url, corpo] of rotas) assert.equal((await api(m, url, corpo, ck)).status, 403, `${m} ${url}`);
  assert.equal((await nomes('Intruso')).length, 0);
  assert.equal((await api('GET', 'importar', undefined, '')).status, 401);
});

test('limites: mais de 20 000 linhas ou mais de 5 MB são recusados com uma mensagem clara, antes de gravar', async () => {
  const muitas = 'Nome\n' + Array.from({ length: 20001 }, (_, i) => 'Limite ' + i).join('\n');
  assert.deepEqual(await api('POST', 'importar/pacientes', { csv: muitas, mapa: ['nome'] }).then(r => [r.status, r.body.erro]),
    [413, 'O ficheiro tem 20 001 linhas; o máximo é 20 000 de cada vez. Divida-o em partes e importe uma de cada vez.']);
  const GRANDE = 'O ficheiro tem mais de 5 MB. Divida-o em partes (por exemplo, por letra do nome) e importe uma de cada vez.';
  // 5 MB e picos de texto repetido: comprimido cabe no pedido, mas o ficheiro em si passa do limite
  const grande = Buffer.from('Nome;Notas\nLimite Grande;' + 'x'.repeat(5 * 1024 * 1024) + '\n');
  assert.deepEqual(await api('POST', 'importar/analisar', { ficheiro: zlib.gzipSync(grande).toString('base64'), gzip: true }).then(r => [r.status, r.body.erro]), [413, GRANDE]);
  assert.equal((await nomes('Limite')).length, 0);
  // comprimido pelo browser (gzip) e dentro do limite: lê-se normalmente
  const pequeno = zlib.gzipSync(Buffer.from('Nome;Localidade\nComprimida Gzip;Gaia\n')).toString('base64');
  assert.deepEqual(contas(await ok('POST', 'importar/pacientes', { ficheiro: pequeno, gzip: true, mapa: ['nome', 'localidade'] })), [1, 0, 0, 0, 0]);
  assert.equal((await api('POST', 'importar/analisar', { ficheiro: 'isto não é base64!' })).body.erro, 'Ficheiro ilegível');
});

// ---------- leitor de CSV ----------
test('parser: deteta o separador ; , e tabulação', () => {
  assert.deepEqual(parseCsv('Nome;NIF\nAna, Silva;123\n'), [['Nome', 'NIF'], ['Ana, Silva', '123']]);
  assert.deepEqual(parseCsv('Nome,NIF\r\nRui;Lopes,456'), [['Nome', 'NIF'], ['Rui;Lopes', '456']]);
  assert.deepEqual(parseCsv('Nome\tNIF\r\nRui, Lopes; Lda\t456'), [['Nome', 'NIF'], ['Rui, Lopes; Lda', '456']]);
});

test('parser: aspas, aspas duplicadas e quebras de linha dentro de aspas', () => {
  assert.deepEqual(parseCsv('Nome;Notas\n"Silva; Ana";"diz ""olá""\nsegunda linha"\nRui;'),
    [['Nome', 'Notas'], ['Silva; Ana', 'diz "olá"\nsegunda linha'], ['Rui', '']]);
});

test('parser: ignora o BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFNome;NIF\nAna;1'), [['Nome', 'NIF'], ['Ana', '1']]);
});

test('parser: aspas a meio do campo são texto, não abrem um campo entre aspas', () => {
  assert.deepEqual(parseCsv('Nome;Notas\nAna "Mimi;x\nRui;y\n'), [['Nome', 'Notas'], ['Ana "Mimi', 'x'], ['Rui', 'y']]);
});

test('parser: aspas por fechar no fim do ficheiro dão erro', () => {
  assert.throws(() => parseCsv('Nome;Notas\n"Ana;x\nRui;y\n'), /aspas por fechar/);
});

test('parser: separadores dentro de aspas no cabeçalho não contam para detetar o separador', () => {
  assert.deepEqual(parseCsv('"Apelido; Nome; Outro",NIF\nSilva,123\n'), [['Apelido; Nome; Outro', 'NIF'], ['Silva', '123']]);
});
