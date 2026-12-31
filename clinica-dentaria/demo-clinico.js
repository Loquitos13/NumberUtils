'use strict';
// Dados de demonstração do registo clínico (só com DEMO=1, chamado no fim de demo-dados.js, dentro da mesma transação):
// dados por especialidade em atos que já existem (implantes com lote e UDI, endodontias, restaurações), dois periodontogramas
// para comparar, imagens desenhadas aqui (não são radiografias de ninguém), fases no plano e duas alternativas por decidir.
// Não cria atos feitos nem mexe em preços: o que está por cobrar na demonstração fica igual.
const zlib = require('node:zlib');
const { semearBase } = require('./clinico-base');

// ---------- PNG mínimo (cinzentos ou RGB), sem dependências ----------
function png(w, h, canais, pixel) {
  const linha = w * canais + 1, raw = Buffer.alloc(linha * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = pixel(x / w, y / h), o = y * linha + 1 + x * canais;
    if (canais === 1) raw[o] = v; else { raw[o] = v[0]; raw[o + 1] = v[1]; raw[o + 2] = v[2]; }
  }
  const bloco = (tipo, dados) => { const t = Buffer.from(tipo), n = Buffer.alloc(4), c = Buffer.alloc(4);
    n.writeUInt32BE(dados.length); c.writeUInt32BE(zlib.crc32(Buffer.concat([t, dados])) >>> 0); return Buffer.concat([n, t, dados, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = canais === 1 ? 0 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(raw, { level: 9 })), bloco('IEND', Buffer.alloc(0))]);
}
const lim = v => Math.max(0, Math.min(255, Math.round(v)));
// um dente visto de lado: coroa arredondada e duas raízes; devolve 0..1 (quanto "osso/esmalte" há no ponto)
function dente(x, y, cx, larg, { coroa = 0.3, fim = 0.86, raizes = 2 } = {}) {
  const dx = (x - cx) / larg;
  if (Math.abs(dx) > 1) return 0;
  if (y < coroa - 0.18 || y > fim) return 0;
  if (y < coroa + 0.1) { const r = Math.hypot(dx, (y - coroa) / 0.2); return r < 1 ? 0.95 - r * 0.25 : 0; } // coroa (esmalte, mais clara)
  const t = (y - coroa - 0.1) / (fim - coroa - 0.1), meia = (1 - t * 0.75) * (raizes === 2 ? 0.42 : 0.6);
  const centros = raizes === 2 ? [-0.5, 0.5] : [0];
  return centros.some(c => Math.abs(dx - c * (1 - t * 0.2)) < meia) ? 0.62 - t * 0.12 : 0;
}
const ruido = (x, y) => ((Math.sin(x * 913.7 + y * 571.3) * 43758.5453) % 1) * 10;
// radiografia periapical de três dentes; com `implante`, o do meio é um implante com coroa (muito claro, com as espiras)
const periapical = implante => (x, y) => {
  let v = 34 + 26 * Math.sin(y * 3.1) + ruido(x, y); // osso
  if (y > 0.34) v += 22;
  for (const [cx, meio] of [[0.2, false], [0.5, true], [0.8, false]]) {
    if (meio && implante) {
      const dx = Math.abs(x - cx);
      if (y > 0.36 && y < 0.84 && dx < 0.055 - (y - 0.36) * 0.03) v = 236 - (Math.floor(y * 60) % 2) * 34;
      else if (y > 0.3 && y <= 0.36 && dx < 0.03) v = 225;
      else if (Math.hypot((x - cx) / 0.115, (y - 0.2) / 0.13) < 1) v = 214;
    } else if (meio) { if (y > 0.3 && y < 0.8 && Math.abs(x - cx) < 0.1) v -= 16; } // alvéolo vazio, antes do implante
    else { const d = dente(x, y, cx, 0.12); if (d) v = 70 + d * 150; }
  }
  return lim(v * (1 - Math.hypot(x - 0.5, y - 0.5) * 0.5));
};
// panorâmica: as duas arcadas em arco
const panoramica = (x, y) => {
  let v = 30 + ruido(x, y) + 40 * Math.exp(-(((y - 0.55) / 0.3) ** 2));
  const arco = 0.5 + 0.1 * Math.cos((x - 0.5) * Math.PI * 1.6);
  for (let i = 0; i < 14; i++) {
    const cx = 0.115 + i * 0.059, larg = 0.024;
    if (Math.abs(x - cx) > larg) continue;
    const sup = arco - 0.02 - y, inf = y - arco - 0.02;
    if (sup > 0 && sup < 0.2) v = 200 - sup * 420; else if (inf > 0 && inf < 0.2) v = 200 - inf * 420;
  }
  return lim(v * (1 - Math.abs(x - 0.5) * 0.5));
};
// fotografia intraoral: gengiva e dentes, a cores
const intraoral = (x, y) => {
  let c = [176 - y * 40, 84 - y * 26, 92 - y * 24];
  const arco = 0.42 + 0.1 * Math.cos((x - 0.5) * Math.PI * 1.5);
  for (let i = 0; i < 8; i++) {
    const cx = 0.12 + i * 0.108;
    if (Math.abs(x - cx) < 0.046 && y > arco - 0.16 && y < arco + 0.17 - Math.abs(x - cx) * 0.6) c = [236 - Math.abs(x - cx) * 300, 228 - Math.abs(x - cx) * 330, 204 - Math.abs(x - cx) * 380];
  }
  if (y > arco + 0.22) c = [70, 22, 30];
  return c.map(lim);
};

// ---------- periodontograma: valores estáveis, mais fundos nos molares ----------
function exame(fase, ausentes) {
  const dados = {};
  for (const q of [1, 2, 3, 4]) for (let n = 1; n <= 8; n++) {
    const d = q * 10 + n, k = d * 7;
    if (ausentes.includes(d)) { dados[d] = { ps: Array(6).fill(null), rec: Array(6).fill(null), hem: Array(6).fill(0), pla: Array(6).fill(0), mob: 0, furca: 0, ausente: 1 }; continue; }
    const molar = n >= 6, mau = molar && [16, 17, 26, 36, 37, 46].includes(d);
    const ps = [0, 1, 2, 3, 4, 5].map(i => { const prox = i % 3 !== 1; let v = 2 + (prox ? 1 : 0) + ((k + i * 3) % 5 === 0 ? 1 : 0) + (mau && prox ? 2 + ((k + i) % 2) : 0);
      if (fase === 2 && v >= 4) v -= 1 + ((k + i) % 3 === 0 ? 1 : 0); if (fase === 2 && d === 37 && i === 5) v = 6; return v; });
    const rec = [0, 1, 2, 3, 4, 5].map(i => (n === 1 && q > 2 ? 1 : 0) + (mau && i % 3 === 1 ? 1 : 0));
    dados[d] = { ps, rec, hem: ps.map((v, i) => (v >= (fase === 2 ? 5 : 4) || (fase === 1 && (k + i) % 4 === 0) ? 1 : 0)), pla: ps.map((v, i) => ((k + i * 5) % (fase === 2 ? 6 : 3) === 0 ? 1 : 0)),
      mob: mau && d === 37 ? 1 : 0, furca: [36, 46].includes(d) && fase === 1 ? 1 : 0, ausente: 0 };
  }
  return dados;
}

module.exports = function semearDemoClinico({ run, all }) {
  semearBase({ run, all });
  const hoje = new Date(), iso = n => { const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + n, 12); return d.toISOString().slice(0, 10); };
  const admin = all("SELECT id FROM users WHERE perfil='admin' ORDER BY id LIMIT 1")[0]?.id || null;
  const feitos = cat => all(`SELECT t.id, t.paciente_id, t.dente, t.data, t.medico_id FROM tratamentos t JOIN servicos s ON s.id=t.servico_id
    WHERE s.categoria_clinica=? AND t.estado='realizado' AND t.dados_clinicos IS NULL ORDER BY t.id`, cat);
  // (uma só instrução por categoria: com seis meses de atos são centenas de linhas)
  const por = (cat, lista) => { const ts = feitos(cat); for (let i = 0; i < ts.length; i += 400) { const l = ts.slice(i, i + 400);
    run(`UPDATE tratamentos t SET dados_clinicos=v.d FROM (VALUES ${l.map(t => `(${Number(t.id)}, ?)`).join(',')}) v(id, d) WHERE t.id=v.id`, ...l.map((t, k) => JSON.stringify(lista(t, i + k)))); } };

  // implantes já colocados: marca, medidas, lote e UDI (números inventados, no formato GS1 que vem na embalagem)
  const IMPL = [['Implantes Exemplo', 'Cónico EX-41', 4.1, 10, 35], ['Marca Fictícia', 'Ativo MF-43', 4.3, 11.5, 40], ['Implantes Exemplo', 'Curto EX-40', 4, 8.5, 30]];
  por('implante', (t, i) => { const [marca, modelo, diametro, comprimento, torque] = IMPL[i % 3], lote = `DM${String(48213 + i * 977)}`;
    return { marca, modelo, diametro, comprimento, torque, lote, udi: `(01)0999990000${String(1234 + i * 111).slice(-4).padStart(4, '0')}(17)${String(hoje.getFullYear() + 4).slice(2)}0630(10)${lote}`, data_colocacao: t.data }; });
  por('endodontia', (t, i) => ({ canais: [1, 2, 3][i % 3], comprimento: ['21 mm', 'V 20,5 mm; P 22 mm', 'MV 20 mm; DV 20,5 mm; P 22 mm'][i % 3], obturacao: ['Guta-percha e cimento resinoso', 'Guta-percha e cimento biocerâmico'][i % 2] }));
  por('restauracao', (t, i) => ({ material: ['Compósito nanohíbrido', 'Compósito bulk-fill'][i % 2], cor: ['A2', 'A3', 'A3,5'][i % 3] }));

  // a ficha de exemplo: a de um implante feito (ou, sem nenhum, a ficha 3)
  const imp = all(`SELECT t.id, t.paciente_id, t.dente, t.data, t.medico_id FROM tratamentos t JOIN servicos s ON s.id=t.servico_id WHERE s.categoria_clinica='implante' AND t.estado='realizado' AND t.paciente_id > 2 ORDER BY t.paciente_id, t.id LIMIT 1`)[0];
  const pid = imp?.paciente_id || 3, medico = imp?.medico_id || all('SELECT medico_id FROM pacientes WHERE id=?', pid)[0]?.medico_id || 1;
  const dImp = /^\d\d$/.test(imp?.dente || '') ? imp.dente : '36';

  // dois periodontogramas com seis meses de intervalo (o segundo melhora, menos num local do 37)
  const comImplante = all("SELECT t.dente FROM tratamentos t JOIN servicos s ON s.id=t.servico_id WHERE t.paciente_id=? AND s.categoria_clinica='implante'", pid).map(t => t.dente);
  const ausentes = [18, 28, 38, 48, [36, 46].find(d => !comImplante.includes(String(d))) || 26];
  for (const [fase, dias, notas] of [[1, -190, 'Periodontite generalizada, estádio II. Instruções de higiene; destartarização e alisamento radicular por quadrantes.'],
    [2, -8, 'Reavaliação após tratamento não cirúrgico: melhoria generalizada. Mantém bolsa de 6 mm no 37 distolingual — vigiar.']]) {
    run('INSERT INTO perio_exames (paciente_id, data, medico_id, dados, notas, criado_por) VALUES (?,?,?,?,?,?)', pid, iso(dias), medico, JSON.stringify(exame(fase, ausentes)), notas, admin);
  }

  // imagens: desenhos gerados aqui, para a grelha, o zoom e a comparação terem o que mostrar
  const imagens = [
    ['panoramica-inicial.png', 'RX panorâmica', null, -200, 'Ortopantomografia inicial', png(900, 440, 1, panoramica)],
    [`periapical-${dImp}-antes.png`, 'RX', dImp, -120, 'Antes da cirurgia: alvéolo cicatrizado', png(520, 640, 1, periapical(false))],
    [`periapical-${dImp}-depois.png`, 'RX', dImp, -20, 'Controlo: implante e coroa', png(520, 640, 1, periapical(true))],
    ['intraoral-antes.png', 'Antes', null, -200, 'Antes do tratamento periodontal', png(720, 480, 3, intraoral)],
    ['intraoral-depois.png', 'Depois', null, -8, 'Na reavaliação', png(720, 480, 3, (x, y) => intraoral(x, y).map((v, i) => lim(v + (i === 0 ? -8 : 10))))],
  ];
  imagens.forEach(([nome, categoria, dnt, dias, descricao, buf], i) => {
    const ficheiro = `${pid}/demo${String(i + 1).padStart(2, '0')}0000000000000000000000000000.png`;
    run('INSERT INTO ficheiros (caminho, conteudo, mime, tamanho, criado_em) VALUES (?,?,?,?,?) ON CONFLICT (caminho) DO NOTHING', 'anexos/' + ficheiro, buf, 'image/png', buf.length, iso(dias) + ' 10:00:00');
    run('INSERT INTO anexos (paciente_id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_por) VALUES (?,?,?,?,?,?,?,?,?,?)', pid, nome, ficheiro, 'image/png', buf.length, categoria, descricao, dnt, iso(dias), admin);
  });

  // ---------- o mesmo, mais leve, noutras fichas: periodontogramas em 12, imagens em 15, plano por fases e alternativas em 8 ----------
  const outros = all(`SELECT p.id, p.medico_id FROM pacientes p WHERE p.id > 92 AND p.ativo=1 AND p.data_nasc < ? AND p.id <> ? AND EXISTS (SELECT 1 FROM tratamentos t WHERE t.paciente_id=p.id AND t.estado='realizado')
    ORDER BY p.id % 7, p.id LIMIT 16`, iso(-365 * 25), pid);
  const NOTAS_P = [['Gengivite generalizada. Instruções de higiene e destartarização.', 'Reavaliação: sem hemorragia à sondagem na maioria dos locais.', 'Manutenção semestral: estável.'],
    ['Periodontite localizada nos molares, estádio II. Alisamento radicular nos quadrantes 1 e 3.', 'Reavaliação às 8 semanas: bolsas reduzidas; manter vigilância no 16 e no 46.', 'Controlo: estável. Reforçar o escovilhão.'],
    ['Exame periodontal de base antes da reabilitação com implantes.', 'Controlo após a cirurgia: tecidos saudáveis à volta do implante.', null]];
  const exames = [];
  outros.slice(0, 12).forEach((p, k) => {
    const aus = [18, 28, 38, 48, ...[[36], [46, 26], [], [16]][k % 4]], notas = NOTAS_P[k % 3];
    [[1, -(160 + k * 3)], [2, -(70 + k * 2)], [2, -(6 + k)]].slice(0, k % 3 === 2 ? 2 : 3).forEach(([fase, dias], j) => {
      const d = exame(fase, aus);
      if (j === 2) for (const x of Object.values(d)) if (!x.ausente) { x.ps = x.ps.map(v => (v > 3 ? v - 1 : v)); x.hem = x.hem.map((h, i) => (x.ps[i] >= 5 ? 1 : 0)); } // terceiro exame: mais uma melhoria
      exames.push([p.id, iso(dias), p.medico_id === 5 || k % 2 ? 5 : p.medico_id || 1, JSON.stringify(d), notas[j], admin]);
    });
  });
  for (let i = 0; i < exames.length; i += 12) { const l = exames.slice(i, i + 12);
    run(`INSERT INTO perio_exames (paciente_id, data, medico_id, dados, notas, criado_por) VALUES ${l.map(() => '(?,?,?,?,?,?)').join(',')}`, ...l.flat()); }
  // imagens: as mesmas cinco (são desenhos), copiadas na base de dados para cada ficha — três ou quatro por ficha, com datas diferentes
  const base = imagens.map((_, i) => `anexos/${pid}/demo${String(i + 1).padStart(2, '0')}0000000000000000000000000000.png`);
  const linhas = [];
  outros.slice(0, 15).forEach((p, k) => {
    const quais = [[0, 3, 4], [0, 1, 2], [0, 1, 2, 3], [0, 3, 4, 1]][k % 4], recuo = k * 4;
    quais.forEach(i => { const [nome, categoria, dnt, dias, descricao, buf] = imagens[i];
      linhas.push([p.id, nome, `${p.id}/demo${String(i + 1).padStart(2, '0')}0000000000000000000000000000.png`, 'image/png', buf.length, categoria, descricao, dnt, iso(Math.min(-2, dias + 60 - recuo)), admin, base[i]]); });
  });
  if (linhas.length) {
    run(`INSERT INTO ficheiros (caminho, conteudo, mime, tamanho, criado_em) SELECT 'anexos/' || v.f, o.conteudo, o.mime, o.tamanho, v.d || ' 10:00:00' FROM (VALUES ${linhas.map(() => '(?,?,?)').join(',')}) v(f, o, d)
      JOIN ficheiros o ON o.caminho=v.o ON CONFLICT (caminho) DO NOTHING`, ...linhas.flatMap(l => [l[2], l[10], l[8]]));
    run(`INSERT INTO anexos (paciente_id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_por) VALUES ${linhas.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',')}`, ...linhas.flatMap(l => l.slice(0, 10)));
  }
  // plano por fases e duas alternativas por decidir noutras oito fichas (reabilitar um dente em falta: implante ou ponte)
  const svP = Object.fromEntries(all("SELECT id, codigo, nome, preco, iva, iva_id FROM servicos WHERE codigo IN ('I001','I002','P001','P002','P003','H001','R002','E002','O002','O004')").map(s => [s.codigo, s]));
  const ALT = [[['A', 1, 'I001', '36'], ['A', 2, 'I002', '36'], ['B', 1, 'P001', '35'], ['B', 1, 'P001', '36'], ['B', 1, 'P001', '37']], [['A', 1, 'P003', null], ['B', 1, 'I001', '46'], ['B', 1, 'I001', '44'], ['B', 2, 'I002', '46'], ['B', 2, 'I002', '44']],
    [['A', 1, 'O002', null], ['B', 1, 'O004', null]], [['A', 1, 'E002', '26'], ['A', 2, 'P001', '26'], ['B', 1, 'I001', '26'], ['B', 2, 'I002', '26']]];
  const propostos = [];
  outros.slice(4, 12).forEach((p, k) => ALT[k % ALT.length].forEach(([alt, fase, cod, dnt]) => { const sv_ = svP[cod]; if (sv_) propostos.push([p.id, cod[0] === 'O' ? 3 : 'IP'.includes(cod[0]) ? 2 : 1, sv_.id, sv_.nome, dnt, 'proposto', iso(-(3 + k * 4)), sv_.preco, sv_.iva, sv_.iva_id, fase, alt]); }));
  if (propostos.length) run(`INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco, iva, iva_id, fase, alternativa) VALUES ${propostos.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`, ...propostos.flat());
  // e fases no que essas e outras fichas já têm por fazer (o que não veio de um orçamento): primeiro o urgente, depois a reabilitação
  run(`UPDATE tratamentos t SET fase = CASE WHEN s.codigo ~ '^(I|P|O|B)' THEN 2 ELSE 1 END FROM servicos s WHERE s.id=t.servico_id AND t.estado='planeado' AND t.fase IS NULL AND t.documento_id IS NULL AND t.cheque_id IS NULL
    AND t.paciente_id > 35 AND t.paciente_id % 2 = 0 AND t.paciente_id <> ?`, pid);

  // plano: fases no que já está por fazer e duas alternativas por decidir para o dente em falta
  all("SELECT id FROM tratamentos WHERE paciente_id=? AND estado='planeado' AND documento_id IS NULL ORDER BY id", pid).forEach((t, i) => run('UPDATE tratamentos SET fase=? WHERE id=?', i < 2 ? 1 : 2, t.id));
  const sv = Object.fromEntries(all("SELECT id, codigo, nome, preco, iva, iva_id FROM servicos WHERE codigo IN ('I001','I002','P001','P002','H002','H001')").map(s => [s.codigo, s]));
  const falta = String(ausentes[4]), viz = [String(ausentes[4] - 1), String(ausentes[4] + 1)];
  const propor = (alt, fase, cod, dnt) => { const s = sv[cod]; if (!s) return;
    run("INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, dente, estado, data, preco, iva, iva_id, fase, alternativa) VALUES (?,?,?,?,?,'proposto',?,?,?,?,?,?)", pid, medico, s.id, s.nome, dnt, iso(-8), s.preco, s.iva, s.iva_id, fase, alt); };
  propor('A', 1, 'I001', falta); propor('A', 2, 'I002', falta);
  propor('B', 1, 'P001', viz[0]); propor('B', 1, 'P001', falta); propor('B', 1, 'P001', viz[1]);
};
