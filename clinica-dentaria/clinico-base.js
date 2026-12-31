'use strict';
// Registo clínico: definições que não dependem da base de dados (categorias de dados por especialidade, modelos de nota de raiz)
// e a sementeira que as põe numa base nova ou antiga. Sem require('./db'): também é usado pelos dados de demonstração, dentro da transação do db.js.

const erro = (status, msg) => Object.assign(new Error(msg), { status });

// Dados que um ato pede conforme a categoria do tipo de tratamento (servicos.categoria_clinica).
// t: int | num | texto | opcao (lista com valor livre) | data
const CATEGORIAS = {
  endodontia: { nome: 'Endodontia', campos: [
    { k: 'canais', l: 'N.º de canais', t: 'int', min: 1, max: 6 },
    { k: 'comprimento', l: 'Comprimento de trabalho', t: 'texto', max: 120, ajuda: 'ex.: MV 20 mm · DV 19,5 mm · P 22 mm' },
    { k: 'obturacao', l: 'Material de obturação', t: 'opcao', max: 60, opcoes: ['Guta-percha e cimento resinoso', 'Guta-percha e cimento biocerâmico', 'Guta-percha termoplástica', 'MTA', 'Hidróxido de cálcio (provisório)'] },
  ] },
  implante: { nome: 'Implante', campos: [
    { k: 'marca', l: 'Marca', t: 'texto', max: 60 },
    { k: 'modelo', l: 'Modelo', t: 'texto', max: 60 },
    { k: 'diametro', l: 'Diâmetro (mm)', t: 'num', min: 2, max: 8 },
    { k: 'comprimento', l: 'Comprimento (mm)', t: 'num', min: 4, max: 20 },
    { k: 'torque', l: 'Torque de inserção (Ncm)', t: 'int', min: 0, max: 100 },
    { k: 'lote', l: 'Lote', t: 'texto', max: 40 },
    { k: 'udi', l: 'Identificador UDI', t: 'texto', max: 120, ajuda: 'o código que vem na etiqueta do implante' },
    { k: 'data_colocacao', l: 'Data de colocação', t: 'data' },
  ] },
  restauracao: { nome: 'Restauração', campos: [
    { k: 'material', l: 'Material', t: 'opcao', max: 60, opcoes: ['Compósito', 'Ionómero de vidro', 'Amálgama', 'Cerâmica', 'Provisório'] },
    { k: 'cor', l: 'Cor', t: 'texto', max: 20, ajuda: 'ex.: A2' },
  ] },
  ortodontia: { nome: 'Ortodontia', campos: [
    { k: 'aparelho', l: 'Aparelho', t: 'opcao', max: 60, opcoes: ['Fixo metálico', 'Fixo estético', 'Autoligável', 'Alinhadores', 'Removível', 'Contenção'] },
    { k: 'arco', l: 'Arco', t: 'texto', max: 60, ajuda: 'ex.: NiTi 0.014 superior' },
    { k: 'proxima_ativacao', l: 'Próxima ativação', t: 'data' },
  ] },
};

const dataReal = s => { const t = new Date(s + 'T00:00:00Z'); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(t) && t.toISOString().slice(0, 10) === s; };

// valida e normaliza os dados de um ato: só os campos da categoria, cada um no seu tipo; vazio = não fica
function validarDados(categoria, dados) {
  const def = Object.hasOwn(CATEGORIAS, categoria) ? CATEGORIAS[categoria] : null;
  if (!def) throw erro(400, 'Este tipo de tratamento não pede dados clínicos');
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw erro(400, 'Dados clínicos inválidos');
  const conhecidos = new Set(def.campos.map(c => c.k));
  const fora = Object.keys(dados).find(k => !conhecidos.has(k));
  if (fora) throw erro(400, `Campo desconhecido em ${def.nome}: ${String(fora).slice(0, 40)}`);
  const out = {};
  for (const c of def.campos) {
    let v = dados[c.k];
    if (v == null || (typeof v === 'string' && !v.trim())) continue;
    if (typeof v !== 'string' && typeof v !== 'number') throw erro(400, `${c.l}: valor inválido`);
    if (c.t === 'int' || c.t === 'num') {
      const n = Number(String(v).trim().replace(',', '.'));
      if (!Number.isFinite(n) || (c.t === 'int' && !Number.isInteger(n)) || n < c.min || n > c.max) throw erro(400, `${c.l}: indique um número ${c.t === 'int' ? 'inteiro ' : ''}entre ${c.min} e ${c.max}`);
      out[c.k] = n;
    } else if (c.t === 'data') {
      v = String(v).trim();
      if (!dataReal(v)) throw erro(400, `${c.l}: data inválida`);
      out[c.k] = v;
    } else {
      v = String(v).trim();
      if (v.length > c.max) throw erro(400, `${c.l}: no máximo ${c.max} caracteres`);
      if (/[\0-\x1f]/.test(v)) throw erro(400, `${c.l}: caracteres não permitidos`);
      out[c.k] = v;
    }
  }
  return out;
}

// ---------- modelos de nota ----------
// No texto, [a|b|c] é um campo de escolha e […] (ou [...]) um campo livre; o resto é texto corrido.
const RE_CAMPO = /\[([^\[\]\n]*)\]/g;
function partes(texto) {
  const out = []; let i = 0;
  for (const m of String(texto).matchAll(RE_CAMPO)) {
    const dentro = m[1].trim(), livre = dentro === '…' || dentro === '...';
    const opcoes = dentro.split('|').map(s => s.trim());
    if (!livre && (opcoes.length < 2 || opcoes.some(o => !o))) continue; // parênteses retos que não são um campo: ficam como texto
    if (m.index > i) out.push({ texto: texto.slice(i, m.index) });
    out.push(livre ? { livre: true } : { opcoes });
    i = m.index + m[0].length;
  }
  if (i < texto.length) out.push({ texto: texto.slice(i) });
  return out;
}
function validarModelo(o, atual = {}) {
  const m = { ...atual, ...o };
  const nome = String(m.nome ?? '').trim(), texto = String(m.texto ?? '').replace(/\r\n/g, '\n').trim();
  if (!nome) throw erro(400, 'Dê um nome ao modelo');
  if (nome.length > 80) throw erro(400, 'Nome do modelo: no máximo 80 caracteres');
  if (!texto) throw erro(400, 'Escreva o texto do modelo');
  if (texto.length > 4000) throw erro(400, 'Texto do modelo: no máximo 4000 caracteres');
  const campos = partes(texto).filter(p => p.opcoes);
  if (campos.some(p => p.opcoes.length > 12)) throw erro(400, 'Um campo de escolha leva no máximo 12 opções');
  const ordem = m.ordem == null || m.ordem === '' ? 0 : Number(m.ordem);
  if (!Number.isInteger(ordem) || ordem < 0 || ordem > 9999) throw erro(400, 'Ordem inválida');
  return { nome, texto, ordem, ativo: m.ativo === 0 || m.ativo === false || m.ativo === '0' ? 0 : 1 };
}

// [nome, categoria de dados (ou null), códigos dos tratamentos de raiz a que fica associado, texto]
const MODELOS_BASE = [
  ['Avaliação', null, ['C001'],
    'Motivo da consulta: […]\nExame extraoral: [sem alterações|com alterações]\nTecidos moles: [sem alterações|com alterações]\nHigiene oral: [boa|razoável|insuficiente]\nExames pedidos: [nenhum|RX periapical|ortopantomografia]\nDiagnóstico e plano: […]'],
  ['Destartarização', null, ['H001'],
    'Destartarização [supragengival|supra e subgengival] com [ultrassons|ultrassons e curetas], polimento com [pasta profilática|jato de bicarbonato].\nHemorragia à sondagem: [localizada|generalizada|ausente]\nInstruções de higiene oral: [escovagem e fio|escovagem e escovilhões|reforço da técnica]\nPróxima higiene: [6 meses|4 meses|3 meses]'],
  ['Restauração', 'restauracao', ['R001', 'R002', 'R003'],
    'Anestesia: [articaína 4% 1:100 000|lidocaína 2% 1:80 000|mepivacaína 3% sem vasoconstritor|sem anestesia]\nIsolamento: [absoluto|relativo]\nRemoção de cárie [superficial|média|profunda], proteção pulpar: [não necessária|ionómero de vidro|hidróxido de cálcio]\nRestauração a compósito, ajuste oclusal e polimento.\nObservações: […]'],
  ['Endodontia', 'endodontia', ['E001', 'E002', 'E003'],
    'Diagnóstico: [pulpite irreversível|necrose pulpar|periodontite apical|retratamento]\nAnestesia: [articaína 4% 1:100 000|lidocaína 2% 1:80 000|mepivacaína 3% sem vasoconstritor]\nIsolamento absoluto. Instrumentação [rotatória|reciprocante|manual], irrigação com hipoclorito de sódio.\nSessão: [única|1.ª de 2|2.ª de 2]\nMedicação intracanal: [nenhuma|hidróxido de cálcio]\nRestauração: [provisória|definitiva]\nObservações: […]'],
  ['Exodontia', null, ['X001', 'X002'],
    'Anestesia: [articaína 4% 1:100 000|lidocaína 2% 1:80 000|mepivacaína 3% sem vasoconstritor]\nExodontia [simples|com odontosecção|com retalho], alvéolo [íntegro|curetado].\nSutura: [não|seda 3-0|reabsorvível]\nHemostase confirmada. Indicações pós-operatórias dadas [oralmente|oralmente e por escrito].\nMedicação: [nenhuma|analgésico|analgésico e antibiótico]\nObservações: […]'],
  ['Implante', 'implante', ['I001'],
    'Anestesia: [articaína 4% 1:100 000|lidocaína 2% 1:80 000]\nRetalho: [de espessura total|sem retalho]\nLeito preparado segundo o protocolo do fabricante. Estabilidade primária: [boa|razoável|baixa]\nEnxerto: [não|osso autólogo|biomaterial|biomaterial e membrana]\nFecho: [parafuso de cobertura|pilar de cicatrização]\nSutura: [seda 3-0|reabsorvível|monofilamento]\nIndicações pós-operatórias dadas [oralmente|oralmente e por escrito]. Controlo: [7 dias|10 dias|15 dias]'],
  ['Controlo de ortodontia', 'ortodontia', ['O002', 'O003'],
    'Higiene: [boa|razoável|insuficiente]\nBrackets descolados: [nenhum|1|2 ou mais]\nArco superior: [mantido|trocado]\nArco inferior: [mantido|trocado]\nElásticos: [não|classe II|classe III|intermaxilares]\nColaboração: [boa|irregular]\nObservações: […]'],
  ['Odontopediatria', null, ['OP01'],
    'Acompanhado por: [mãe|pai|outro familiar]\nComportamento: [colaborante|colaborante com apoio|não colaborante]\nHigiene oral: [boa|razoável|insuficiente]\nCárie: [sem lesões|lesões iniciais|lesões cavitadas]\nAplicação de flúor: [sim|não]\nSelantes: [não indicados|indicados|aplicados]\nConselhos de alimentação e escovagem dados aos pais.\nObservações: […]'],
];

// Põe os modelos de raiz e associa-os (com a categoria de dados) aos tratamentos de raiz, pelo código. Corre uma só vez por base (marca em config).
// bd: { run, all } (os do db.js). Uma clínica que já mudou a categoria ou o modelo de um tratamento não é tocada.
function semearBase({ run, all }) {
  if (all("SELECT 1 x FROM config WHERE chave='clinico_semeado'").length) return false;
  const ids = {};
  if (!all('SELECT 1 x FROM notas_modelos LIMIT 1').length) {
    MODELOS_BASE.forEach(([nome, , , texto], i) => { ids[nome] = all('INSERT INTO notas_modelos (nome, texto, ordem) VALUES (?,?,?) RETURNING id', nome, texto, (i + 1) * 10)[0].id; });
  }
  for (const [nome, categoria, codigos] of MODELOS_BASE) for (const c of codigos) {
    if (categoria) run('UPDATE servicos SET categoria_clinica=? WHERE codigo=? AND categoria_clinica IS NULL', categoria, c);
    if (ids[nome]) run('UPDATE servicos SET modelo_nota_id=? WHERE codigo=? AND modelo_nota_id IS NULL', ids[nome], c);
  }
  run("INSERT INTO config VALUES ('clinico_semeado', '1') ON CONFLICT DO NOTHING");
  return true;
}

module.exports = { CATEGORIAS, MODELOS_BASE, validarDados, validarModelo, partes, semearBase, dataReal, erro };
