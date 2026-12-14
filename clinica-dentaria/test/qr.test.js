'use strict';
// Testes do codificador QR (node --test). Sem ferramentas externas: um descodificador mínimo, escrito aqui só com
// literais da norma ISO/IEC 18004 (posições de alinhamento, estrutura de blocos, bits de versão), lê a matriz de volta.
// As matrizes "douradas" foram conferidas fora do repositório: iguais módulo a módulo às do python-qrcode 8.x
// e descodificadas pelo zxing-cpp a partir do SVG.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { qrMatriz, qrSvg, qrCapacidade } = require('../qr');

const AT1 = 'A:123456789*B:999999990*C:PT*D:FS*E:N*F:20190812*G:FS CDVF/12345*H:CDF7T5HD-12345*I1:PT*I7:0.65*I8:0.15*N:0.15*O:0.80*Q:YhGV*R:9999*S:NU;0.80';
const AT2 = 'A:123456789*B:999999990*C:PT*D:GT*E:N*F:20190720*G:GT G234CB/50987*H:GTVX4Y8B-50987*I1:0*N:0.00*O:0.00*Q:5uIg*R:9999';
const CLINICA = 'A:501234567*B:999999990*C:PT*D:FR*E:N*F:20261214*G:FR A2026/15*H:JFX7K2MN-15*I1:PT*I2:50.00*N:0.00*O:50.00*Q:aB3x*R:9999';
const enche = n => CLINICA.repeat(Math.ceil(n / CLINICA.length)).slice(0, n);

// Literais da norma (nível M): centros de alinhamento, [n.º de blocos, codewords de dados] por grupo, correção por bloco, bits de versão
const NORMA = {
  9: { alinh: [6, 26, 46], grupos: [[3, 36], [2, 37]], ec: 22, versao: 0x09a99 },
  10: { alinh: [6, 28, 50], grupos: [[4, 43], [1, 44]], ec: 26, versao: 0x0a4d3 },
  11: { alinh: [6, 30, 54], grupos: [[1, 50], [4, 51]], ec: 30, versao: 0x0bbf6 },
  12: { alinh: [6, 32, 58], grupos: [[6, 36], [2, 37]], ec: 22, versao: 0x0c762 },
  19: { alinh: [6, 30, 58, 86], grupos: [[3, 44], [11, 45]], ec: 26, versao: 0x13532 },
};
const MASCARAS = [
  (r, c) => (r + c) % 2 === 0, r => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
  (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0,
];

// 15 bits de formato das duas cópias (bit mais significativo primeiro), já sem a máscara 0x5412
function formato(m) {
  const t = m.length;
  const a = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const b = [];
  for (let i = 0; i < 7; i++) b.push([t - 1 - i, 8]);
  for (let i = 0; i < 8; i++) b.push([8, t - 8 + i]);
  const le = pos => pos.reduce((v, [l, c]) => (v << 1) | m[l][c], 0) ^ 0x5412;
  return [le(a), le(b)];
}
function restoBch(v, poli, grau) { for (let i = 31 - Math.clz32(v); i >= grau; i = 31 - Math.clz32(v)) v ^= poli << (i - grau); return v; }

// Descodifica a matriz → { versao, mascara, blocos (dados+correção), texto em bytes }
function descodifica(m) {
  const t = m.length, v = (t - 17) / 4, n = NORMA[v];
  const [f] = formato(m), mascara = (f >> 10) & 7;
  const fixo = (l, c) => (l < 9 && c < 9) || (l < 9 && c >= t - 8) || (l >= t - 8 && c < 9) || l === 6 || c === 6 ||
    (l < 6 && c >= t - 11) || (c < 6 && l >= t - 11) ||
    n.alinh.some(al => n.alinh.some(ac => Math.abs(l - al) <= 2 && Math.abs(c - ac) <= 2 &&
      !((al === 6 && ac === 6) || (al === 6 && ac === t - 7) || (al === t - 7 && ac === 6))));
  const bits = [];
  let sobe = true;
  for (let c = t - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let i = 0; i < t; i++) {
      const l = sobe ? t - 1 - i : i;
      for (const cc of [c, c - 1]) if (!fixo(l, cc)) bits.push(m[l][cc] ^ MASCARAS[mascara](l, cc));
    }
    sobe = !sobe;
  }
  const cw = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const tamanhos = n.grupos.flatMap(([q, d]) => Array(q).fill(d)), maior = Math.max(...tamanhos);
  const blocos = tamanhos.map(() => []);
  let k = 0;
  for (let i = 0; i < maior; i++) tamanhos.forEach((d, b) => { if (i < d) blocos[b].push(cw[k++]); });
  for (let i = 0; i < n.ec; i++) blocos.forEach(b => b.push(cw[k++]));
  const dados = blocos.flatMap((b, i) => b.slice(0, tamanhos[i]));
  const fluxo = dados.map(x => x.toString(2).padStart(8, '0')).join('');
  const nBits = v < 10 ? 8 : 16, comp = parseInt(fluxo.slice(4, 4 + nBits), 2), bytes = [];
  for (let i = 0; i < comp; i++) bytes.push(parseInt(fluxo.slice(4 + nBits + i * 8, 12 + nBits + i * 8), 2));
  return { versao: v, mascara, modo: parseInt(fluxo.slice(0, 4), 2), blocos, ec: n.ec, bytes: Buffer.from(bytes), usados: k, total: cw.length };
}

// Síndromes de Reed–Solomon em GF(256)/0x11D: o bloco avaliado em α^0 … α^(ec−1) tem de dar zero
function sindromes(bloco, ec) {
  const gmul = (a, b) => { let r = 0; for (; b; b >>= 1, a = (a << 1) ^ (a & 0x80 ? 0x11d : 0)) if (b & 1) r ^= a; return r; };
  const s = [];
  for (let i = 0, alfa = 1; i < ec; i++, alfa = gmul(alfa, 2)) s.push(bloco.reduce((acc, x) => gmul(acc, alfa) ^ x, 0));
  return s;
}

test('capacidade em bytes (nível M) das versões 9–12 é a da norma', () => {
  assert.deepEqual([9, 10, 11, 12].map(qrCapacidade), [180, 213, 251, 287]);
});

test('tamanho = 17 + 4 × versão; a versão sobe exatamente nos limites de capacidade', () => {
  for (const [n, v] of [[0, 9], [180, 9], [181, 10], [213, 10], [214, 11], [251, 11], [252, 12], [287, 12], [288, 13], [600, 19], [2331, 40]]) {
    const m = qrMatriz(enche(n));
    assert.equal(m.length, 17 + 4 * v, `${n} bytes → versão ${v}`);
    assert.ok(m.every(l => l.length === m.length && l.every(x => typeof x === 'boolean')));
  }
});

test('versão mínima 9 por omissão; versaoMin configurável; texto demasiado longo lança', () => {
  assert.equal(qrMatriz('x').length, 53);
  assert.equal(qrMatriz('x', { versaoMin: 1 }).length, 21);
  assert.equal(qrMatriz('x', { versaoMin: 15 }).length, 77);
  assert.throws(() => qrMatriz(enche(2332)), /demasiado longo/);
});

test('padrões de função: localizadores, separadores, temporização, alinhamento e módulo escuro', () => {
  for (const texto of [AT1, enche(600)]) {
    const m = qrMatriz(texto), t = m.length, v = (t - 17) / 4;
    const LOCALIZADOR = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
    for (const [l0, c0] of [[0, 0], [0, t - 7], [t - 7, 0]]) {
      for (let l = 0; l < 7; l++) assert.equal(m[l0 + l].slice(c0, c0 + 7).map(Number).join(''), LOCALIZADOR[l]);
      for (let i = -1; i <= 7; i++) for (const [l, c] of [[l0 - 1, c0 + i], [l0 + 7, c0 + i], [l0 + i, c0 - 1], [l0 + i, c0 + 7]])
        if (l >= 0 && c >= 0 && l < t && c < t) assert.equal(m[l][c], false, `separador ${l},${c}`);
    }
    for (let i = 8; i < t - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
    const a = NORMA[v].alinh;
    let vistos = 0;
    for (const l of a) for (const c of a) {
      if ((l === 6 && c === 6) || (l === 6 && c === t - 7) || (l === t - 7 && c === 6)) continue;
      vistos++;
      for (let dl = -2; dl <= 2; dl++) for (let dc = -2; dc <= 2; dc++)
        assert.equal(m[l + dl][c + dc], Math.max(Math.abs(dl), Math.abs(dc)) !== 1, `alinhamento ${l},${c}`);
    }
    assert.equal(vistos, a.length ** 2 - 3);
    assert.equal(m[t - 8][8], true);
  }
});

test('bits de formato: duas cópias iguais, BCH válido, nível M e a máscara realmente aplicada', () => {
  const vistas = new Set();
  for (const texto of [AT1, AT2, CLINICA, 'x', 'U'.repeat(100), '*'.repeat(30), enche(180), enche(250), enche(600)]) {
    const m = qrMatriz(texto), [a, b] = formato(m);
    assert.equal(a, b);
    assert.equal(restoBch(a, 0x537, 10), 0, 'BCH(15,5)');
    assert.equal(a >> 13, 0b00, 'nível M');
    const d = descodifica(m);
    assert.equal(d.bytes.toString('latin1'), texto, 'com a máscara indicada o texto lê-se'); // máscara errada → lixo
    vistas.add(d.mascara);
  }
  assert.ok(vistas.size > 1, 'a escolha da máscara depende do conteúdo');
});

test('bits de versão (≥ 7): duas cópias com o valor da norma', () => {
  for (const [n, v] of [[1, 9], [200, 10], [240, 11], [280, 12], [600, 19]]) {
    const m = qrMatriz(enche(n)), t = m.length;
    let a = 0, b = 0;
    for (let i = 17; i >= 0; i--) { a = (a << 1) | m[Math.floor(i / 3)][t - 11 + i % 3]; b = (b << 1) | m[t - 11 + i % 3][Math.floor(i / 3)]; }
    assert.equal(a, NORMA[v].versao, `versão ${v}`);
    assert.equal(b, NORMA[v].versao);
  }
});

test('Reed–Solomon: síndromes nulas em todos os blocos; modo byte; todos os codewords colocados', () => {
  for (const n of [0, 1, 116, 141, 179, 180, 181, 213, 214, 251, 252, 287, 600]) {
    const d = descodifica(qrMatriz(enche(n)));
    assert.equal(d.modo, 0b0100);
    assert.equal(d.usados, d.total);
    assert.equal(d.bytes.toString('latin1'), enche(n));
    for (const b of d.blocos) assert.ok(sindromes(b, d.ec).every(s => s === 0), `${n} bytes`);
  }
  // o teste distingue: um codeword trocado deixa de ter síndromes nulas
  const b = descodifica(qrMatriz(AT1)).blocos[0]; b[3] ^= 1;
  assert.ok(sindromes(b, 22).some(s => s !== 0));
});

test('bytes: ASCII exato; acentos em ISO-8859-1 (1 byte); fora do Latin-1 → UTF-8', () => {
  assert.deepEqual(descodifica(qrMatriz(AT1)).bytes, Buffer.from(AT1, 'ascii'));
  const s = `${CLINICA}*S:Clínica São João; ação n.º 5`;
  assert.deepEqual(descodifica(qrMatriz(s)).bytes, Buffer.from(s, 'latin1'));
  assert.deepEqual(descodifica(qrMatriz('S:Preço 50 €')).bytes, Buffer.from('S:Preço 50 €', 'utf8'));
});

test('matrizes douradas dos exemplos oficiais da AT e da clínica (conferidas com implementação independente)', () => {
  const hash = t => crypto.createHash('sha256').update(qrMatriz(t).map(l => l.map(Number).join('')).join('\n')).digest('hex');
  assert.equal(hash(AT1), '2be4ed7c5a621147e17bf871afb09d90e00cdf3e9c70b3c00bfeaa571326a54c');
  assert.equal(hash(AT2), '3f01b8ccc5f5049cf410fc9fd82c5c70e53bbf8124f9748a7d8c824c4b2f6c70');
  assert.equal(hash(CLINICA), 'c5f0ab1b19741a4c1ad68ba813ba25f53e30ebe62a91da67dbeeb5aca3f68841');
  assert.equal(hash(enche(600)), '80692739527ec82308e612261412dacaaafc6804345fc40086ea358db57835ca');
});

test('SVG: viewBox em módulos com margem de 4, lado em mm (símbolo ≥ 30 mm), preto sobre branco e os mesmos módulos', () => {
  const m = qrMatriz(AT1), svg = qrSvg(AT1);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 61 61" width="34\.53mm" height="34\.53mm" shape-rendering="crispEdges">/);
  assert.match(svg, /<rect width="100%" height="100%" fill="#fff"\/>/);
  assert.match(svg, /fill="#000"\/><\/svg>$/);
  const pintado = m.map(l => l.map(() => false));
  for (const [, x, y, w] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < +w; i++) pintado[y - 4][x - 4 + i] = true;
  assert.deepEqual(pintado, m);
  assert.match(qrSvg(AT1, { mm: 40 }), /width="46\.04mm"/);
  assert.match(qrSvg(enche(200)), /viewBox="0 0 65 65"/);
});
