'use strict';
// Importação de pacientes a partir de um ficheiro (CSV ou Excel) exportado de outro programa (NoviGest, Excel…).
// O ficheiro nunca fica guardado: vem no pedido, é lido em memória e deitado fora. Fica só o resultado (tabela importacoes).
// Ainda não se conhece o formato da exportação do NoviGest: quando se souber, basta acrescentar os nomes das colunas dele a CAMPOS.
// De fora, de propósito: marcações e saldos (precisam do ficheiro real para se fazerem com segurança) e documentos fiscais
// (a faturação certificada não aceita o histórico de outro programa).

const zlib = require('node:zlib');
const D = require('./db');
const { parseCsv, separadorCsv } = require('./public/js/csv');
const { lerXlsx } = require('./xlsx');

const LIMITES = { bytes: 5 * 1024 * 1024, linhas: 20000 };
const erro = (msg, status = 400) => Object.assign(new Error(msg), { status });
const num = n => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');

// ---------- ficheiro → linhas ----------
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const GRANDE = `O ficheiro tem mais de 5 MB. Divida-o em partes (por exemplo, por letra do nome) e importe uma de cada vez.`;
// body.ficheiro: bytes do ficheiro em base64 (com body.gzip, comprimidos pelo browser); body.csv: o texto do CSV (ou os bytes em base64)
function bytesDe(body) {
  if (typeof body.ficheiro === 'string' && body.ficheiro) {
    if (body.ficheiro.length > LIMITES.bytes * 1.4 || !B64.test(body.ficheiro) || body.ficheiro.length % 4) throw body.ficheiro.length > LIMITES.bytes * 1.4 ? erro(GRANDE, 413) : erro('Ficheiro ilegível');
    let buf = Buffer.from(body.ficheiro, 'base64');
    if (body.gzip) {
      try { buf = zlib.gunzipSync(buf, { maxOutputLength: LIMITES.bytes + 1 }); } catch (e) { throw e.code === 'ERR_BUFFER_TOO_LARGE' ? erro(GRANDE, 413) : erro('Ficheiro ilegível'); }
    }
    return buf;
  }
  if (typeof body.csv === 'string' && body.csv) return B64.test(body.csv) && body.csv.length % 4 === 0 ? Buffer.from(body.csv, 'base64') : Buffer.from(body.csv, 'utf8');
  throw erro('Falta o ficheiro');
}

function textoDe(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return [new TextDecoder('utf-16le').decode(buf), 'UTF-16'];
  if (buf[0] === 0xfe && buf[1] === 0xff) return [new TextDecoder('utf-16be').decode(buf), 'UTF-16'];
  try { return [new TextDecoder('utf-8', { fatal: true }).decode(buf), 'UTF-8']; } catch { return [new TextDecoder('windows-1252').decode(buf), 'Windows-1252']; }
}

// → { tipo, separador, codificacao, cab: índice da linha dos cabeçalhos, linhas: [[…]] } (a posição + 1 é a linha no Excel)
function lerFicheiro(body) {
  const buf = bytesDe(body);
  if (buf.length > LIMITES.bytes) throw erro(GRANDE, 413);
  let f;
  if (buf.length > 3 && buf.readUInt32BE(0) === 0xd0cf11e0) throw erro('Este é um ficheiro Excel antigo (.xls) ou protegido por palavra-passe. No Excel, use Guardar como › CSV e carregue esse ficheiro.');
  if (buf.length > 3 && buf.readUInt32LE(0) === 0x04034b50) f = { tipo: 'xlsx', linhas: lerXlsx(buf) };
  else {
    const [texto, codificacao] = textoDe(buf);
    if (texto.includes('\0')) throw erro('O ficheiro não é um CSV nem um Excel (.xlsx).');
    try { f = { tipo: 'csv', codificacao, separador: separadorCsv(texto), linhas: parseCsv(texto) }; } catch (e) { throw erro(e.message); }
  }
  const vazia = l => !l.some(c => String(c).trim());
  while (f.linhas.length && vazia(f.linhas.at(-1))) f.linhas.pop();
  f.cab = f.linhas.findIndex(l => !vazia(l));
  f.dados = [];
  if (f.cab >= 0) f.linhas.forEach((l, i) => { if (i > f.cab && !vazia(l)) f.dados.push(i); });
  if (!f.dados.length) throw erro('O ficheiro não tem linhas de dados (a 1.ª linha tem de ter os nomes das colunas).');
  if (f.dados.length > LIMITES.linhas) throw erro(`O ficheiro tem ${num(f.dados.length)} linhas; o máximo é ${num(LIMITES.linhas)} de cada vez. Divida-o em partes e importe uma de cada vez.`, 413);
  return f;
}

// ---------- campos e sugestão pelo nome da coluna ----------
// campo → [rótulo, nomes de cabeçalho que o sugerem (já passados por chave())]
const CAMPOS = {
  nome: ['Nome', ['nome', 'nomecompleto', 'paciente', 'utente', 'nomeutente', 'nomepaciente', 'cliente', 'nomecliente', 'primeironome', 'nomeproprio']],
  apelido: ['Apelido (junta ao nome)', ['apelido', 'apelidos', 'sobrenome', 'ultimonome']],
  numero: ['N.º de processo', ['nprocesso', 'processo', 'n', 'nficha', 'ficha', 'codigo', 'nprocessoclinico', 'ncliente', 'npaciente', 'codigoutente', 'codigopaciente', 'codigocliente']],
  data_nasc: ['Data de nascimento', ['datanascimento', 'datanasc', 'nascimento', 'dn', 'nasc', 'dnasc', 'datanas']],
  genero: ['Género', ['genero', 'sexo']],
  nif: ['NIF', ['nif', 'contribuinte', 'ncontribuinte', 'nfiscal', 'nidentificacaofiscal', 'nifcontribuinte']],
  sns: ['N.º de utente (SNS)', ['sns', 'nsns', 'nutente', 'nutentesns', 'utentesns', 'nus', 'cartaoutente']],
  cc: ['Cartão de cidadão', ['cc', 'cartaocidadao', 'bi', 'ncc', 'nbi', 'ccbi', 'bicc', 'ncartaocidadao']],
  telemovel: ['Telemóvel', ['telemovel', 'movel', 'celular', 'contacto', 'contactotelefonico', 'telemovel1', 'contacto1']],
  telefone: ['Telefone', ['telefone', 'telefonefixo', 'fixo', 'telefone1', 'telefone2', 'telemovel2', 'contacto2']],
  email: ['E-mail', ['email', 'mail', 'correioeletronico', 'enderecoeletronico', 'emailpessoal']],
  morada: ['Morada', ['morada', 'endereco', 'rua', 'morada1', 'moradacompleta']],
  cod_postal: ['Código postal', ['codigopostal', 'cp', 'cpostal', 'postal']],
  localidade: ['Localidade', ['localidade', 'cidade', 'concelho', 'localidadepostal']],
  profissao: ['Profissão', ['profissao']],
  entidade: ['Seguro / entidade (nome)', ['entidade', 'seguro', 'seguradora', 'subsistema', 'convencao', 'acordo', 'plano']],
  num_beneficiario: ['N.º de beneficiário', ['beneficiario', 'nbeneficiario', 'apolice', 'napolice', 'nseguro']],
  medico: ['Médico (nome)', ['medico', 'medicoassistente', 'dentista', 'medicodentista', 'medicoresponsavel']],
  notas: ['Observações', ['notas', 'observacoes', 'obs', 'observacao', 'nota', 'comentarios']],
  nacionalidade: ['Nacionalidade', ['nacionalidade']],
  contacto_emergencia: ['Contacto de emergência', ['contactoemergencia']],
  telefone_emergencia: ['Telefone de emergência', ['telefoneemergencia']],
  id_externo: ['N.º no programa antigo', ['id', 'idexterno', 'idutente', 'idpaciente']],
  rgpd_consent: ['Consentimento RGPD', ['rgpd', 'consentimentorgpd', 'consentimento']],
  sms_ok: ['Aceita SMS', ['sms', 'aceitasms']],
  email_ok: ['Aceita e-mail', ['aceitaemail', 'consentimentoemail']],
  ativo: ['Ativo', ['ativo', 'activo']],
};
// quando o nome não é exatamente um dos de cima: o que ele contém (por esta ordem)
const CONTEM = [['nascim', 'data_nasc'], ['contribuinte', 'nif'], ['nif', 'nif'], ['telemovel', 'telemovel'], ['telefone', 'telefone'], ['email', 'email'],
  ['postal', 'cod_postal'], ['morada', 'morada'], ['localidade', 'localidade'], ['observ', 'notas'], ['processo', 'numero'], ['seguro', 'entidade'], ['beneficiario', 'num_beneficiario']];
const PARTICULAS = new Set(['de', 'do', 'da', 'dos', 'das', 'o', 'a']);
const ABREV = { num: 'n', numero: 'n', nr: 'n', nro: 'n', dt: 'data', cod: 'codigo', tel: 'telefone', telef: 'telefone', tlm: 'telemovel', telem: 'telemovel' };
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "N.º de Contribuinte" → ncontribuinte; "Dt. Nasc." → datanasc
const chave = h => String(h).normalize('NFD').replace(/[\u0300-\u036fºª°]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t && !PARTICULAS.has(t)).map(t => Object.hasOwn(ABREV, t) ? ABREV[t] : t).join('');

// campo sugerido para cada coluna; o mapa da última importação (guardado) ganha, depois o nome exato, depois o que contém
function sugerir(cabecalho, guardado = {}) {
  const ks = cabecalho.map(chave), out = ks.map(() => ''), usados = new Set();
  const dar = (i, c) => { if (c && !out[i] && !usados.has(c)) { out[i] = c; usados.add(c); } };
  const tem = k => Object.hasOwn(guardado, k); // nunca `in`: uma coluna chamada "constructor" não é um campo guardado
  ks.forEach((k, i) => { if (tem(k)) { out[i] = guardado[k]; usados.add(guardado[k]); } });
  ks.forEach((k, i) => { if (!tem(k)) dar(i, Object.keys(CAMPOS).find(c => CAMPOS[c][1].includes(k))); });
  ks.forEach((k, i) => { if (!tem(k) && !/emergencia|medico|encarregado|responsavel|empresa/.test(k)) dar(i, (CONTEM.find(([t]) => k.includes(t)) || [])[1]); });
  return out;
}
const mapaGuardado = () => {
  try { const m = JSON.parse(D.get("SELECT mapa FROM importacoes WHERE tipo='pacientes' ORDER BY id DESC LIMIT 1")?.mapa || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; }
};
const NAO_MAPEAVEIS = ['id', 'criado_em', 'alterado_por', 'alterado_em', 'foto', 'responsavel_id'];
// o que se pode pedir no mapa: os campos de cima e, só pela API, as outras colunas da ficha
const camposValidos = () => new Set([...Object.keys(CAMPOS), ...D.colunas('pacientes').map(c => c.name).filter(c => !NAO_MAPEAVEIS.includes(c))]);

// POST /api/importar/analisar {ficheiro} → o que o ecrã precisa para o passo "Colunas"
function analisar(body) {
  const f = lerFicheiro(body), cabecalho = f.linhas[f.cab].map(c => String(c).trim());
  const guardado = mapaGuardado(), validos = camposValidos();
  for (const k of Object.keys(guardado)) if (!validos.has(guardado[k]) && guardado[k] !== '') delete guardado[k];
  const ks = cabecalho.map(chave);
  return { tipo: f.tipo, separador: f.separador, codificacao: f.codificacao, total: f.dados.length, cabecalho,
    sugestao: sugerir(cabecalho, guardado), guardado: ks.some(k => Object.hasOwn(guardado, k)),
    exemplos: cabecalho.map((_, i) => { for (const n of f.dados.slice(0, 200)) { const v = String(f.linhas[n][i] ?? '').trim(); if (v) return v.slice(0, 60); } return ''; }) };
}

// ---------- interpretar os valores ----------
const iso = (a, m, d) => {
  const s = `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, t = new Date(s + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === s ? s : null;
};
// dd/mm/aaaa, aaaa-mm-dd, dd-mm-aa (separados por / - .), com ou sem hora, aaaammdd e o número de série do Excel → AAAA-MM-DD ou null
function lerData(v) {
  const s = String(v).trim().replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?Z?$/, '');
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return iso(m[1], m[2], m[3]);
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) return iso(m[3], m[2], m[1]);
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(s))) { // ano com 2 dígitos: o século que não dá uma data no futuro
    const agora = new Date().getFullYear();
    return iso(2000 + Number(m[3]) > agora ? 1900 + Number(m[3]) : 2000 + Number(m[3]), m[2], m[1]);
  }
  if ((m = /^(19|20)(\d\d)(\d\d)(\d\d)$/.exec(s))) return iso(m[1] + m[2], m[3], m[4]);
  if (/^\d{1,5}(\.\d+)?$/.test(s)) { // n.º de série do Excel: dias desde 1899-12-30
    const n = Math.floor(Number(s));
    return n >= 1 && n < 80000 ? new Date(Date.UTC(1899, 11, 30) + n * 864e5).toISOString().slice(0, 10) : null;
  }
  return null;
}
// → como se guarda na ficha: 9 dígitos nos números portugueses (sem +351), +indicativo… nos estrangeiros; null se não for um telefone
function lerTelefone(v) {
  let s = String(v).split(/[/;,|]| ou /)[0].replace(/\.0+$/, '').replace(/[\s().-]/g, '');
  if (/^00/.test(s)) s = '+' + s.slice(2);
  if (!/^\+?\d+$/.test(s)) return null;
  if (s.startsWith('+351')) s = s.slice(4);
  else if (/^351\d{9}$/.test(s)) s = s.slice(3);
  return (s[0] === '+' ? /^\+[1-9]\d{7,14}$/ : /^[2369]\d{8}$/).test(s) ? s : null;
}
const EMAIL_RE = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/;
const MINUSCULAS = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'del', 'di', 'von', 'van', 'd']);
// "MARIA DA CONCEIÇÃO D'OREY" → "Maria da Conceição d'Orey" (só nomes escritos todos em maiúsculas)
function capitalizar(nome) {
  if (nome !== nome.toUpperCase() || nome === nome.toLowerCase()) return nome;
  return nome.toLowerCase().replace(/[\p{L}\p{M}]+/gu, (p, i) => i && MINUSCULAS.has(p) ? p : p[0].toUpperCase() + p.slice(1));
}
const GENERO = { m: 'M', masculino: 'M', masc: 'M', homem: 'M', h: 'M', f: 'F', feminino: 'F', fem: 'F', mulher: 'F', o: 'O', outro: 'O' };
const NOMES_DATA = { data_nasc: 'Data de nascimento', rgpd_data: 'Data do consentimento RGPD' };
// colunas com id de outra tabela: o valor tem de existir (senão a FOREIGN KEY abortava a importação toda)
const FKS = { entidade_id: ['entidades', 'Entidade'], medico_id: ['medicos', 'Médico'], razao_visita_id: ['razoes_visita', 'Razão da visita'], agregado_id: ['pacientes', 'Agregado'] };
const FLAGS = ['ativo', 'sms_ok', 'email_ok', 'rgpd_consent'];
const SIM = ['1', 'sim', 's', 'x', 'true', 'verdadeiro'], NAO = ['0', 'não', 'nao', 'n', 'false', 'falso'];
const SEM_VALOR = /^(-+|n\/?a|sem ?e?-?mail|sem|nao tem|não tem|null|nulo|#n\/d)$/i;
// colunas com o nome (o programa antigo exporta nomes, não ids): campo → [coluna id, aviso, nomes aceites]
const POR_NOME = { entidade: ['entidade_id', 'Seguro/entidade desconhecido', 'SELECT id, nome FROM entidades ORDER BY ativo DESC, id'],
  medico: ['medico_id', 'Médico desconhecido', 'SELECT id, nome, abreviatura FROM medicos ORDER BY ativo DESC, id'] };
// nome normalizado → id; os nomes ganham às abreviaturas; nos repetidos ganha o ativo (e depois o mais antigo)
function nomesPara(sql) {
  const m = new Map(), rows = D.all(sql);
  for (const k of ['nome', 'abreviatura']) for (const r of rows) if (r[k] && !m.has(norm(r[k]))) m.set(norm(r[k]), r.id);
  return m;
}

// Normaliza uma linha no sítio. Só a falta do nome a rejeita (devolve o motivo); o resto que não se percebe fica vazio, com aviso.
function interpretar(o, ctx, avisos) {
  if (o.apelido) { o.nome = [o.nome, o.apelido].filter(Boolean).join(' '); }
  delete o.apelido;
  if (o.nome) o.nome = o.nome.replace(/\s+/g, ' ');
  if (o.nome && ctx.capitalizar) o.nome = capitalizar(o.nome);
  const tirar = (k, aviso) => { delete o[k]; avisos.push(aviso); };
  for (const k of Object.keys(o)) {
    if (k !== 'nome' && SEM_VALOR.test(o[k])) { delete o[k]; continue; }
    const max = k === 'notas' ? 4000 : 200;
    if (o[k].length > max) { o[k] = o[k].slice(0, max); avisos.push(`${(CAMPOS[k] || [k])[0]}: texto cortado aos ${max} caracteres`); }
  }
  for (const [k, [col, aviso]] of Object.entries(POR_NOME)) if (o[k]) {
    const id = ctx.nomes[k].get(norm(o[k]));
    if (id === undefined) avisos.push(`${aviso}: ${o[k]}`); else o[col] = id;
    delete o[k];
  }
  for (const k of Object.keys(NOMES_DATA)) if (o[k]) {
    let v = lerData(o[k]);
    if (v && k === 'data_nasc') { try { D.validarDataNasc(v); } catch { v = null; } }
    if (v) o[k] = v; else tirar(k, `${NOMES_DATA[k]} inválida: ficou vazia`);
  }
  if (o.numero) { const n = o.numero.replace(/\.0+$/, ''); if (/^\d{1,9}$/.test(n) && Number(n) > 0) o.numero = Number(n); else tirar('numero', 'N.º de processo não é um número: recebe o seguinte'); }
  if (o.nif) {
    o.nif = o.nif.replace(/^PT/i, '').replace(/\.0+$/, '').replace(/[\s.-]/g, '');
    if (/^(0+|999999990)$/.test(o.nif)) delete o.nif; // "consumidor final": é não ter NIF
    else { try { D.validarNif(o.nif); } catch { tirar('nif', 'NIF inválido: ficou vazio'); } }
  }
  for (const k of ['telemovel', 'telefone', 'telefone_emergencia']) if (o[k]) {
    const t = lerTelefone(o[k]);
    if (t) o[k] = t; else tirar(k, `${CAMPOS[k][0]} inválido: ficou vazio`);
  }
  if (o.email) { o.email = o.email.toLowerCase(); if (!EMAIL_RE.test(o.email)) tirar('email', 'E-mail inválido: ficou vazio'); }
  if (o.cod_postal) o.cod_postal = o.cod_postal.replace(/^(\d{4})\s*(\d{3})$/, '$1-$2');
  if (o.genero) { const g = Object.hasOwn(GENERO, norm(o.genero)) && GENERO[norm(o.genero)]; if (g) o.genero = g; else tirar('genero', 'Género não reconhecido: ficou vazio'); }
  for (const k of ['sns', 'cc', 'num_beneficiario', 'id_externo']) if (o[k]) o[k] = o[k].replace(/\.0+$/, '');
  for (const [k, [tabela, nome]] of Object.entries(FKS)) if (o[k] !== undefined && typeof o[k] !== 'number') {
    if (/^\d{1,9}$/.test(o[k]) && D.get(`SELECT 1 FROM ${tabela} WHERE id=?`, Number(o[k]))) o[k] = Number(o[k]); else tirar(k, `${nome} inexistente: ${o[k]}`);
  }
  for (const k of FLAGS) if (o[k]) {
    const v = o[k].toLowerCase();
    if (SIM.includes(v)) o[k] = 1; else if (NAO.includes(v)) o[k] = 0; else tirar(k, `${(CAMPOS[k] || [k])[0]}: valor não reconhecido (sim/não)`);
  }
  return o.nome ? null : 'Sem nome';
}

// ---------- relatório ----------
// ' antes de = + - @ evita que o Excel trate o texto como fórmula
const celula = v => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
const csvDe = (cab, linhas) => '\uFEFF' + [cab, ...linhas].map(l => l.map(celula).join(';')).join('\r\n') + '\r\n';
const RESULTADO = { criada: 'Criada', atualizada: 'Atualizada', duplicada: 'Já existe', rejeitada: 'Rejeitada' };

// ---------- importar ----------
const telChave = t => t ? String(t).replace(/\D/g, '').slice(-9) : '';

// POST /api/importar/pacientes {ficheiro|csv, mapa: [campo por coluna], simular, duplicados: 'saltar'|'atualizar', capitalizar}
// → { criados, atualizados, duplicados, avisos, rejeitadas, sem_data_nasc, motivos, previa, relatorio } (com simular não grava nada)
function importarPacientes(body, user) {
  const f = lerFicheiro(body);
  const mapa = Array.isArray(body.mapa) ? body.mapa.map(c => c || '') : [];
  const validos = camposValidos(), fora = mapa.filter(c => c && !validos.has(c));
  if (fora.length) throw erro('Campo desconhecido: ' + fora.join(', '));
  if (!mapa.includes('nome')) throw erro('Associe uma coluna ao nome');
  const atualizar = body.duplicados === 'atualizar', simular = !!body.simular;
  const ctx = { capitalizar: body.capitalizar !== false && body.capitalizar !== 0, nomes: Object.fromEntries(Object.entries(POR_NOME).map(([k, [, , sql]]) => [k, nomesPara(sql)])) };
  const out = { simular, total: f.dados.length, criados: 0, atualizados: 0, duplicados: 0, avisos: 0, rejeitadas: 0, sem_data_nasc: 0, motivos: [], previa: [] };

  const correr = () => {
    // fichas que já existem, e as que este ficheiro vai criando: o repetido reconhece-se em memória (20 000 linhas não são 60 000 consultas)
    const porNif = new Map(), porData = new Map(), porTel = new Map(), porNum = new Map();
    const registar = (r, ref) => {
      const n = norm(r.nome);
      if (r.nif && !porNif.has(r.nif)) porNif.set(r.nif, ref);
      if (r.data_nasc && !porData.has(n + '|' + r.data_nasc)) porData.set(n + '|' + r.data_nasc, ref);
      for (const t of [r.telemovel, r.telefone]) if (telChave(t) && !porTel.has(n + '|' + telChave(t))) porTel.set(n + '|' + telChave(t), ref);
      if (r.numero) porNum.set(Number(r.numero), { ...ref, nome: n });
    };
    for (const r of D.all('SELECT id, numero, nome, nif, data_nasc, telemovel, telefone FROM pacientes ORDER BY id')) registar(r, { id: r.id });
    let proximo = (D.get('SELECT MAX(numero) m FROM pacientes').m || 0);
    for (const n of f.dados) { const i = mapa.indexOf('numero'), v = i >= 0 ? String(f.linhas[n][i] ?? '').trim().replace(/\.0+$/, '') : ''; if (/^\d{1,9}$/.test(v)) proximo = Math.max(proximo, Number(v)); }
    const alterado_em = D.get('SELECT substr(agora(),1,16) t').t;
    const novos = [], mudancas = [], relatorio = [], contagem = new Map();
    const contar = (motivo, tipo) => { const k = tipo + '|' + motivo; contagem.set(k, (contagem.get(k) || 0) + 1); };

    for (const n of f.dados) {
      const o = {}, avisos = [], notas = [];
      mapa.forEach((c, i) => { const v = String(f.linhas[n][i] ?? '').trim(); if (c && v && !(c in o)) o[c] = v; });
      let resultado = 'criada', grupo = '';
      const motivo = interpretar(o, ctx, avisos);
      if (motivo) { resultado = 'rejeitada'; notas.push(motivo); } else {
        const nn = norm(o.nome);
        // 1.º o NIF, depois nome + data de nascimento, depois nome + telefone; por fim nome + n.º de processo (reimportar o mesmo ficheiro)
        let dup = o.nif && porNif.get(o.nif), como = 'mesmo NIF';
        if (!dup && o.data_nasc) { dup = porData.get(nn + '|' + o.data_nasc); como = 'mesmo nome e data de nascimento'; }
        if (!dup) for (const t of [o.telemovel, o.telefone]) if (!dup && telChave(t)) { dup = porTel.get(nn + '|' + telChave(t)); como = 'mesmo nome e telefone'; }
        if (!dup && o.numero && porNum.get(o.numero)?.nome === nn) { dup = porNum.get(o.numero); como = 'mesmo nome e n.º de processo'; }
        if (dup) {
          resultado = 'duplicada'; grupo = dup.id ? `Já existe uma ficha: ${como}` : 'Repetida no ficheiro';
          const onde = dup.id ? 'já existe uma ficha' : `repetida no ficheiro (linha ${dup.linha})`;
          if (atualizar && dup.id) {
            const atual = D.get('SELECT * FROM pacientes WHERE id=?', dup.id), campos = {};
            for (const [k, v] of Object.entries(o)) {
              if (k === 'numero' || FLAGS.includes(k) || (atual[k] !== null && atual[k] !== '')) continue; // nunca por cima do que já lá está
              if (k === 'nif' && D.get('SELECT 1 FROM documentos WHERE paciente_id=? LIMIT 1', dup.id)) { avisos.push('NIF não preenchido: a ficha já tem documentos'); continue; }
              campos[k] = v;
            }
            if (Object.keys(campos).length) { resultado = 'atualizada'; mudancas.push({ id: dup.id, campos }); notas.push(`${onde} (${como}); preenchido: ${Object.keys(campos).map(k => (CAMPOS[k] || CAMPOS[k.replace(/_id$/, '')] || [k])[0]).join(', ')}`); }
            else notas.push(`${onde} (${como}); nada por preencher`);
          } else notas.push(`${onde} (${como})`);
        } else {
          const usado = o.numero && porNum.get(o.numero);
          if (usado) { delete o.numero; avisos.push('N.º de processo já usado por outra ficha: recebe o seguinte'); }
          if (!o.numero) o.numero = ++proximo;
          if (!o.data_nasc) { out.sem_data_nasc++; notas.push('sem data de nascimento'); }
          registar(o, { linha: n + 1 });
          novos.push(o);
        }
      }
      out[{ criada: 'criados', atualizada: 'atualizados', duplicada: 'duplicados', rejeitada: 'rejeitadas' }[resultado]]++;
      const comAvisos = avisos.length && (resultado === 'criada' || resultado === 'atualizada');
      if (comAvisos) out.avisos++;
      if (resultado === 'rejeitada') contar(motivo, 'rejeitada'); else if (resultado === 'duplicada') contar(grupo, 'duplicada'); else for (const a of avisos) contar(a, 'aviso');
      const texto = [...notas, ...(resultado === 'criada' || resultado === 'atualizada' ? avisos : [])].join('; ');
      const rotulo = RESULTADO[resultado] + (comAvisos ? ' com avisos' : '');
      relatorio.push([n + 1, rotulo, texto]);
      if (out.previa.length < 50) out.previa.push({ linha: n + 1, resultado, avisos: !!comAvisos, motivo: texto, nome: o.nome || '', data_nasc: o.data_nasc || '', nif: o.nif || '', telemovel: o.telemovel || o.telefone || '' });
    }
    out.motivos = [...contagem].map(([k, n]) => ({ tipo: k.split('|')[0], motivo: k.slice(k.indexOf('|') + 1), n })).sort((a, b) => b.n - a.n).slice(0, 30);
    out.relatorio = csvDe(['Linha', 'Resultado', 'Motivo'], relatorio);
    if (simular) return;

    // gravar: as fichas novas entram em blocos (uma instrução por 100 linhas)
    const ids = [];
    const cols = [...new Set(novos.flatMap(o => Object.keys(o)))].concat('alterado_por', 'alterado_em');
    for (let i = 0; i < novos.length; i += 100) {
      const bloco = novos.slice(i, i + 100), params = [];
      const valores = bloco.map(o => '(' + cols.map(c => {
        const v = c === 'alterado_por' ? user.id : c === 'alterado_em' ? alterado_em : o[c];
        if (v === undefined) return 'DEFAULT';
        params.push(v); return '?';
      }).join(',') + ')').join(',');
      const criadas = D.all(`INSERT INTO pacientes (${cols.join(',')}) VALUES ${valores} RETURNING id`, ...params);
      criadas.forEach((r, j) => { ids.push(r.id); bloco[j].id = r.id; });
    }
    // o médico da ficha fica atribuído ao paciente (só assim o perfil médico o vê)
    const atribuir = (pid, mid) => D.run("INSERT INTO pacientes_medicos (paciente_id, medico_id, motivo, atribuido_por) VALUES (?,?,'Médico assistente',?) ON CONFLICT DO NOTHING", pid, mid, user.id);
    for (const o of novos) if (o.medico_id) atribuir(o.id, o.medico_id);
    for (const { id, campos } of mudancas) {
      const ks = Object.keys(campos);
      D.run(`UPDATE pacientes SET ${ks.map(k => k + '=?').join(',')}, alterado_por=?, alterado_em=? WHERE id=?`, ...Object.values(campos), user.id, alterado_em, id);
      if (campos.medico_id) atribuir(id, campos.medico_id);
    }
    const cab = f.linhas[f.cab].map(chave), guardar = {};
    cab.forEach((k, i) => { if (k && !Object.hasOwn(guardar, k)) guardar[k] = mapa[i] || ''; });
    out.id = Number(D.run(`INSERT INTO importacoes (tipo, user_id, ficheiro, mapa, criados, atualizados, duplicados, avisos, rejeitadas, relatorio) VALUES ('pacientes',?,?,?,?,?,?,?,?,?)`,
      user.id, String(body.nome || '').replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 120), JSON.stringify(guardar), out.criados, out.atualizados, out.duplicados, out.avisos, out.rejeitadas, out.relatorio).lastInsertRowid);
    for (let i = 0; i < ids.length; i += 500) {
      const b = ids.slice(i, i + 500);
      D.all(`INSERT INTO importacao_fichas (importacao_id, paciente_id) VALUES ${b.map(() => '(?,?)').join(',')} RETURNING id`, ...b.flatMap(p => [out.id, p]));
    }
    for (const { id, campos } of mudancas) D.run('INSERT INTO importacao_fichas (importacao_id, paciente_id, campos) VALUES (?,?,?)', out.id, id, JSON.stringify(campos));
  };
  if (simular) correr(); else D.tx(correr);
  if (!simular) D.log(user.id, 'importar pacientes', `importação=${out.id} criados=${out.criados} atualizados=${out.atualizados} duplicados=${out.duplicados} avisos=${out.avisos} rejeitadas=${out.rejeitadas}`);
  return out;
}

// ---------- última importação e desfazer ----------
// fichas criadas por esta importação que já têm alguma coisa (marcações, tratamentos, documentos, notas, anexos… qualquer tabela com
// paciente_id, menos a atribuição ao médico que a própria importação fez) ou de que outra ficha depende
let ATIVIDADE;
const comAtividade = id => D.get(`SELECT COUNT(*) n FROM importacao_fichas f WHERE f.importacao_id=? AND f.campos IS NULL AND (
  ${(ATIVIDADE ||= D.tabelas().filter(t => !['importacao_fichas', 'pacientes_medicos'].includes(t) && D.colunas(t).some(c => c.name === 'paciente_id'))).map(t => `EXISTS (SELECT 1 FROM ${t} x WHERE x.paciente_id=f.paciente_id)`).join(' OR ')}
  OR EXISTS (SELECT 1 FROM pacientes x WHERE x.responsavel_id=f.paciente_id OR x.agregado_id=f.paciente_id))`, id).n;

function ultima() {
  const u = D.get(`SELECT i.id, i.criado_em, i.ficheiro, i.criados, i.atualizados, i.duplicados, i.avisos, i.rejeitadas, i.desfeita_em, u.nome utilizador
    FROM importacoes i LEFT JOIN users u ON u.id=i.user_id ORDER BY i.id DESC LIMIT 1`);
  if (!u) return null;
  u.com_atividade = u.desfeita_em ? 0 : comAtividade(u.id);
  u.pode_desfazer = !u.desfeita_em && !u.com_atividade;
  return u;
}

// POST /api/importar/desfazer {id}: apaga as fichas criadas e esvazia os campos preenchidos pela última importação
function desfazer(body, user) {
  return D.tx(() => {
    const u = ultima();
    if (!u || u.id !== Number(body.id)) throw erro('Só se pode desfazer a última importação. Atualize a página.', 409);
    if (u.desfeita_em) throw erro('Esta importação já foi desfeita.', 409);
    if (u.com_atividade) throw erro(`Já não se pode desfazer: ${u.com_atividade === 1 ? 'uma das fichas criadas já tem' : u.com_atividade + ' das fichas criadas já têm'} marcações, tratamentos, documentos ou outros registos.`, 409);
    let repostos = 0;
    for (const m of D.all('SELECT paciente_id, campos FROM importacao_fichas WHERE importacao_id=? AND campos IS NOT NULL', u.id)) {
      const campos = JSON.parse(m.campos), atual = D.get('SELECT * FROM pacientes WHERE id=?', m.paciente_id);
      // só o que continua como a importação deixou; o que alguém mudou entretanto fica
      const ks = Object.keys(campos).filter(k => atual && k in atual && String(atual[k]) === String(campos[k]) && !(k === 'nif' && D.get('SELECT 1 FROM documentos WHERE paciente_id=? LIMIT 1', m.paciente_id)));
      if (!ks.length) continue;
      D.run(`UPDATE pacientes SET ${ks.map(k => k + '=NULL').join(',')} WHERE id=?`, m.paciente_id);
      if (ks.includes('medico_id')) D.run("DELETE FROM pacientes_medicos WHERE paciente_id=? AND medico_id=? AND motivo='Médico assistente'", m.paciente_id, campos.medico_id);
      repostos++;
    }
    const apagadas = D.run('DELETE FROM pacientes WHERE id IN (SELECT paciente_id FROM importacao_fichas WHERE importacao_id=? AND campos IS NULL)', u.id).changes;
    D.run('DELETE FROM importacao_fichas WHERE importacao_id=?', u.id);
    D.run('UPDATE importacoes SET desfeita_em=agora(), desfeita_por=? WHERE id=?', user.id, u.id);
    D.log(user.id, 'desfazer importação', `importação=${u.id} fichas apagadas=${apagadas} fichas repostas=${repostos}`);
    return { ok: true, apagadas, repostos };
  });
}

const MODELO = csvDe(['N.º processo', 'Nome', 'Data de nascimento', 'Género', 'NIF', 'N.º utente SNS', 'Telemóvel', 'Telefone', 'E-mail', 'Morada', 'Código postal', 'Localidade', 'Seguro', 'N.º beneficiário', 'Observações'], [
  ['1', 'Felisberta Exemplo Modelo', '14/03/1985', 'F', '', '', '900000101', '', 'felisberta@example.com', 'Rua do Exemplo, 1', '4400-001', 'Vila Nova de Gaia', '', '', 'Apague estas duas linhas de exemplo'],
  ['2', 'Gervásio Exemplo Modelo', '02/11/1972', 'M', '', '', '900000102', '', '', '', '', '', '', '', ''],
]);

// router: /api/importar/… (só administrador; quem chama já o verificou)
function rota(m, r1, r2, body, user, enviar) {
  const csv = (nome, texto) => enviar(texto, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (m === 'GET' && !r1) return { limites: LIMITES, campos: Object.entries(CAMPOS).map(([k, [rotulo]]) => [k, rotulo]), ultima: ultima() };
  if (m === 'GET' && r1 === 'modelo') return csv('modelo-pacientes.csv', MODELO);
  if (m === 'GET' && r1 === 'relatorio' && /^\d+$/.test(r2 || '')) {
    const r = D.get('SELECT relatorio FROM importacoes WHERE id=?', Number(r2));
    if (!r) throw erro('Não encontrado', 404);
    return csv(`importacao-${r2}.csv`, r.relatorio);
  }
  if (m === 'POST' && r1 === 'analisar') return analisar(body);
  if (m === 'POST' && r1 === 'pacientes') return importarPacientes(body, user);
  if (m === 'POST' && r1 === 'desfazer') return desfazer(body, user);
  throw erro('Rota não encontrada', 404);
}

module.exports = { rota, importarPacientes, analisar, LIMITES, lerData, lerTelefone, capitalizar, sugerir, celula };
