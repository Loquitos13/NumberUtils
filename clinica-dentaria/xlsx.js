'use strict';
// Leitor mínimo de Excel (.xlsx) para a importação: devolve as linhas da 1.ª folha como listas de texto. Sem dependências.
// Um .xlsx é um ZIP com XML lá dentro; lê-se o diretório central, a folha e as cadeias partilhadas.
// shortcut: não lê os estilos, por isso uma data vem como o número de série do Excel (a importação converte-o nas colunas de data);
// sem ZIP64 nem ficheiros com palavra-passe (esses são outro formato e caem no aviso de "Guardar como CSV").
const zlib = require('node:zlib');

const MAX_XML = 30e6; // teto do XML descomprimido (defesa contra ficheiros-bomba)
const MAX_LINHAS = 200000;
const erro = msg => Object.assign(new Error(msg), { status: 400 });
const ILEGIVEL = 'Não foi possível ler este ficheiro Excel. No Excel, use Guardar como › CSV e carregue esse ficheiro.';

function entradas(buf) {
  const min = Math.max(0, buf.length - 22 - 65535);
  let i = buf.length - 22;
  while (i >= min && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < min) throw erro(ILEGIVEL);
  const n = buf.readUInt16LE(i + 10); let p = buf.readUInt32LE(i + 16);
  if (n === 0xffff || p === 0xffffffff) throw erro(ILEGIVEL);
  const m = new Map();
  for (let k = 0; k < n; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw erro(ILEGIVEL);
    const nl = buf.readUInt16LE(p + 28);
    m.set(buf.toString('utf8', p + 46, p + 46 + nl), { metodo: buf.readUInt16LE(p + 10), comp: buf.readUInt32LE(p + 20), tam: buf.readUInt32LE(p + 24), local: buf.readUInt32LE(p + 42) });
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return m;
}

function ler(buf, e) {
  if (!e) return '';
  if (e.tam > MAX_XML) throw erro('A folha de Excel é demasiado grande. Use Guardar como › CSV e divida o ficheiro.');
  const p = e.local;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) throw erro(ILEGIVEL);
  const ini = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28), dados = buf.subarray(ini, ini + e.comp);
  let xml;
  if (e.metodo === 0) xml = dados.toString('utf8');
  else if (e.metodo === 8) {
    try { xml = zlib.inflateRawSync(dados, { maxOutputLength: MAX_XML }).toString('utf8'); } catch { throw erro(ILEGIVEL); }
  } else throw erro(ILEGIVEL);
  return xml.replace(/<(\/?)[A-Za-z0-9]+:/g, '<$1'); // etiquetas com prefixo (<x:row>) leem-se como as outras
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const texto = s => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
  if (e[0] !== '#') return Object.hasOwn(ENT, e) ? ENT[e] : m;
  const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  try { return String.fromCodePoint(n); } catch { return ''; }
}).replace(/_x000D_/g, '');
const attr = (s, nome) => (new RegExp(`(?:^|\\s)(?:\\w+:)?${nome}="([^"]*)"`).exec(s) || [])[1]; // r:id lê-se como id
// todos os <t> de um bloco (texto com formatação vem em vários pedaços); a leitura fonética (<rPh>) fica de fora
const tDe = x => [...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map(m => texto(m[1] || '')).join('');
const coluna = ref => { let n = 0; for (const c of ref) { if (c < 'A' || c > 'Z') break; n = n * 26 + c.charCodeAt(0) - 64; } return n - 1; };

// Buffer do .xlsx → [[célula, …], …]; a posição na lista é a linha do Excel menos 1 (linhas vazias ficam [])
function lerXlsx(buf) {
  const z = entradas(buf);
  // 1.ª folha pela ordem do livro; se o livro não disser, a de número mais baixo
  let caminho;
  const rid = attr((/<sheet\b([^>]*)>/.exec(ler(buf, z.get('xl/workbook.xml'))) || [])[1] || '', 'id');
  if (rid) for (const [, a] of ler(buf, z.get('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b([^>]*)>/g)) {
    if (attr(a, 'Id') === rid) { const t = texto(attr(a, 'Target') || ''); caminho = t.startsWith('/') ? t.slice(1) : 'xl/' + t; }
  }
  if (!z.has(caminho)) caminho = [...z.keys()].filter(k => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
  if (!caminho) throw erro(ILEGIVEL);
  const cadeias = [...ler(buf, z.get('xl/sharedStrings.xml')).matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map(m => tDe(m[1] || ''));
  const linhas = [];
  let seguinte = 0;
  for (const [, a, corpo] of ler(buf, z.get(caminho)).matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(a, 'r')) || seguinte + 1;
    if (r > MAX_LINHAS) throw erro('A folha de Excel tem demasiadas linhas. Divida o ficheiro em partes.');
    seguinte = r;
    const linha = []; let prox = 0;
    for (const [, ca, cc] of (corpo || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(ca, 'r'), i = ref ? coluna(ref) : prox, t = attr(ca, 't');
      prox = i + 1;
      if (i < 0 || i > 500 || !cc) continue;
      const v = texto((/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cc) || [])[1] || '');
      let val;
      if (t === 's') val = cadeias[Number(v)] ?? '';
      else if (t === 'inlineStr') val = tDe(cc);
      else if (t === 'e') val = '';
      else if (t === 'str' || t === 'b') val = v;
      else val = /^-?[\d.]+[eE][-+]?\d+$/.test(v) ? String(Number(v)) : v; // 9.12345678E8 → 912345678
      if (val !== '') linha[i] = val;
    }
    linhas[r - 1] = Array.from(linha, v => v ?? '');
  }
  return Array.from(linhas, l => l || []);
}

module.exports = { lerXlsx };
