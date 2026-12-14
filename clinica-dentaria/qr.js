'use strict';
// Codificador de códigos QR (ISO/IEC 18004) sem dependências, para o QR fiscal da AT:
// modo byte, correção de erros M, versão automática ≥ 9 (até 40), máscara escolhida pela penalização da norma.
// Bytes do texto: ISO-8859-1 (a interpretação por omissão do modo byte; igual ao Windows-1252 nos acentos
// portugueses; ASCII fica byte a byte). Se houver algum carácter fora do Latin-1 (ex.: "€"), o texto todo vai em UTF-8.
// shortcut: sem cabeçalho ECI nem modos numérico/alfanumérico; se um leitor falhar no UTF-8, acrescentar ECI 26.

// Únicas tabelas da norma que não se calculam (nível M, versões 1–40): codewords de correção por bloco e n.º de blocos.
const EC_M = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCOS_M = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

// GF(256) com o polinómio 0x11D
const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = (x << 1) ^ (x & 0x80 ? 0x11d : 0); }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

// Resto da divisão dos dados pelo gerador ∏(x − α^i), i < n
function reedSolomon(dados, n) {
  const g = new Uint8Array(n); g[n - 1] = 1;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) g[j] = mul(g[j], EXP[i]) ^ (g[j + 1] || 0);
  const r = new Uint8Array(n);
  for (const b of dados) { const f = b ^ r[0]; r.copyWithin(0, 1); r[n - 1] = 0; for (let j = 0; j < n; j++) r[j] ^= mul(g[j], f); }
  return r;
}

const nAlinh = v => (v === 1 ? 0 : Math.floor(v / 7) + 2);
function posAlinh(v) {
  const n = nAlinh(v), tam = 17 + 4 * v, pos = [];
  if (!n) return pos;
  const passo = v === 32 ? 26 : Math.ceil((4 * v + 4) / (2 * n - 2)) * 2;
  for (let i = 0, p = tam - 7; i < n - 1; i++, p -= passo) pos.unshift(p);
  return [6, ...pos];
}
// Módulos disponíveis para dados + correção
function modulosLivres(v) {
  const n = nAlinh(v);
  return (16 * v + 128) * v + 64 - (n ? (25 * n - 10) * n - 55 : 0) - (v >= 7 ? 36 : 0);
}
const codewordsDados = v => (modulosLivres(v) >> 3) - EC_M[v - 1] * BLOCOS_M[v - 1];
const bitsContagem = v => (v < 10 ? 8 : 16);
// Capacidade em bytes (modo byte, nível M)
const qrCapacidade = v => (codewordsDados(v) * 8 - 4 - bitsContagem(v)) >> 3;

function bytesDe(texto) {
  const s = String(texto);
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return Buffer.from(s, 'utf8');
  return Buffer.from(s, 'latin1');
}

function bch(valor, bits, poli) { let r = valor << bits; for (let i = 31 - Math.clz32(r); i >= bits; i--) if (r >>> i & 1) r ^= poli << (i - bits); return (valor << bits) | r; }

// Dados + correção, já intercalados por blocos
function codewords(bytes, v) {
  const total = codewordsDados(v), bits = [];
  const junta = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push(val >>> i & 1); };
  junta(4, 4); junta(bytes.length, bitsContagem(v));
  for (const b of bytes) junta(b, 8);
  junta(0, Math.min(4, total * 8 - bits.length));
  junta(0, (8 - bits.length % 8) % 8);
  const dados = new Uint8Array(total);
  for (let i = 0; i < total; i++) dados[i] = i * 8 < bits.length ? parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2) : ((i - bits.length / 8) % 2 ? 0x11 : 0xec);

  const nb = BLOCOS_M[v - 1], ec = EC_M[v - 1], curto = Math.floor(total / nb), longos = total % nb, blocos = [];
  for (let b = 0, k = 0; b < nb; b++) {
    const d = dados.subarray(k, k += curto + (b >= nb - longos ? 1 : 0));
    blocos.push({ d, e: reedSolomon(d, ec) });
  }
  const out = [];
  for (let i = 0; i <= curto; i++) for (const b of blocos) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ec; i++) for (const b of blocos) out.push(b.e[i]);
  return out;
}

const MASCARAS = [
  (x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3,
  (x, y) => ((x / 3 | 0) + (y / 2 | 0)) % 2, (x, y) => x * y % 2 + x * y % 3,
  (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2,
];

function penalizacao(m) {
  const t = m.length; let p = 0, escuros = 0;
  const linha = (l) => {
    for (let i = 0, run = 1; i < t; i++) {
      if (i + 1 < t && l[i + 1] === l[i]) run++; else { if (run >= 5) p += run - 2; run = 1; }
    }
    const s = l.join('');
    for (const padrao of ['10111010000', '00001011101']) for (let i = s.indexOf(padrao); i >= 0; i = s.indexOf(padrao, i + 1)) p += 40;
  };
  for (let y = 0; y < t; y++) {
    linha(m[y]); linha(m.map(l => l[y]));
    for (let x = 0; x < t; x++) {
      escuros += m[y][x];
      if (x + 1 < t && y + 1 < t && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
    }
  }
  return p + Math.floor(Math.abs(escuros * 100 / (t * t) - 50) / 5) * 10;
}

// → boolean[][] (true = módulo escuro), sem margem. Lança se o texto não couber na versão 40.
function qrMatriz(texto, { versaoMin = 9 } = {}) {
  const bytes = bytesDe(texto);
  let v = Math.max(1, versaoMin);
  while (v <= 40 && qrCapacidade(v) < bytes.length) v++;
  if (v > 40) throw new Error(`Texto demasiado longo para um código QR (${bytes.length} bytes)`);

  const t = 17 + 4 * v;
  const m = Array.from({ length: t }, () => new Array(t).fill(0));
  const fixo = Array.from({ length: t }, () => new Array(t).fill(false));
  const poe = (x, y, escuro) => { if (x >= 0 && x < t && y >= 0 && y < t) { m[y][x] = escuro ? 1 : 0; fixo[y][x] = true; } };

  for (let i = 0; i < t; i++) { poe(6, i, i % 2 === 0); poe(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [t - 4, 3], [3, t - 4]]) // localizadores + separadores
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); poe(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const pa = posAlinh(v), ult = pa.length - 1;
  pa.forEach((cx, i) => pa.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === ult) || (i === ult && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) poe(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const formato = (masc) => { // nível M = 00
    const b = bch(masc, 10, 0x537) ^ 0x5412, bit = i => b >>> i & 1;
    for (let i = 0; i <= 5; i++) poe(8, i, bit(i));
    poe(8, 7, bit(6)); poe(8, 8, bit(7)); poe(7, 8, bit(8));
    for (let i = 9; i < 15; i++) poe(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) poe(t - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) poe(8, t - 15 + i, bit(i));
    poe(8, t - 8, 1);
  };
  formato(0); // reserva os módulos
  if (v >= 7) {
    const b = bch(v, 12, 0x1f25);
    for (let i = 0; i < 18; i++) { const a = t - 11 + i % 3, c = i / 3 | 0; poe(a, c, b >>> i & 1); poe(c, a, b >>> i & 1); }
  }

  const cw = codewords(bytes, v);
  let k = 0;
  for (let dir = t - 1; dir >= 1; dir -= 2) { // ziguezague em colunas duplas, da direita para a esquerda
    if (dir === 6) dir = 5;
    for (let i = 0; i < t; i++) for (let j = 0; j < 2; j++) {
      const x = dir - j, y = (dir + 1) & 2 ? i : t - 1 - i;
      if (!fixo[y][x] && k < cw.length * 8) { m[y][x] = cw[k >> 3] >>> (7 - (k & 7)) & 1; k++; }
    }
  }

  const aplica = (masc) => { for (let y = 0; y < t; y++) for (let x = 0; x < t; x++) if (!fixo[y][x] && MASCARAS[masc](x, y) === 0) m[y][x] ^= 1; };
  let melhor = 0, minimo = Infinity;
  for (let masc = 0; masc < 8; masc++) {
    aplica(masc); formato(masc);
    const p = penalizacao(m);
    if (p < minimo) { minimo = p; melhor = masc; }
    aplica(masc); // XOR desfaz
  }
  aplica(melhor); formato(melhor);
  return m.map(l => l.map(Boolean));
}

// SVG do código: `mm` é o lado do símbolo SEM a margem (zona de silêncio de 4 módulos), por isso imprime ≥ mm × mm.
function qrSvg(texto, { mm = 30, versaoMin = 9 } = {}) {
  const m = qrMatriz(texto, { versaoMin }), t = m.length, lado = +(mm * (t + 8) / t).toFixed(2);
  let d = '';
  m.forEach((l, y) => { for (let x = 0; x < t; x++) if (l[x]) { let f = x; while (l[f + 1]) f++; d += `M${x + 4} ${y + 4}h${f - x + 1}v1h-${f - x + 1}z`; x = f; } });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t + 8} ${t + 8}" width="${lado}mm" height="${lado}mm" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

module.exports = { qrMatriz, qrSvg, qrCapacidade };
