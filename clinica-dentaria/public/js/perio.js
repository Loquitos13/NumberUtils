'use strict';
/* Periodontograma: 6 locais por dente (MV, V, DV, ML, L, DL) — profundidade de sondagem e margem gengival (o nível de inserção é a soma),
   hemorragia e placa por local, mobilidade e furca por dente. Entrada pelo teclado (o dígito avança para o local seguinte),
   tabela densa com as profundidades ≥ 4 mm a vermelho, gráfico e comparação com um exame anterior. No telemóvel, um quadrante de cada vez. */
const PERIO_ARCOS = [['Maxilar', [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28], 'Palatino'],
  ['Mandíbula', [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38], 'Lingual']];
const PERIO_QUADS = [['1.º', [18, 17, 16, 15, 14, 13, 12, 11]], ['2.º', [21, 22, 23, 24, 25, 26, 27, 28]], ['3.º', [31, 32, 33, 34, 35, 36, 37, 38]], ['4.º', [48, 47, 46, 45, 44, 43, 42, 41]]];
const PERIO_SITIOS = ['MV', 'V', 'DV', 'ML', 'L', 'DL'];
const PERIO_NOME = { ps: 'profundidade de sondagem', rec: 'margem gengival', hem: 'hemorragia', pla: 'placa', mob: 'mobilidade', furca: 'furca' };
// índices no array de 6 locais, pela ordem em que aparecem no ecrã (da esquerda para a direita)
const perioLocais = (d, face) => {
  const dir = [1, 4].includes(Math.floor(d / 10)); // lado direito do paciente: distal à esquerda
  const l = face === 'V' ? [0, 1, 2] : [3, 4, 5];
  return dir ? l.reverse() : l;
};
const perioVazio = () => ({ ps: Array(6).fill(null), rec: Array(6).fill(null), hem: Array(6).fill(0), pla: Array(6).fill(0), mob: 0, furca: 0, ausente: 0 });
const perioCor = ps => ps >= 6 ? 'p6' : ps >= 4 ? 'p4' : '';
const perioEstreito = () => Aparencia.media('(max-width: 700px)').matches;
// as mesmas contas do servidor (perio.js), para os índices acompanharem o que se escreve
function perioIndices(dados) {
  let locais = 0, placa = 0, hem = 0, soma = 0, n = 0, fundos = 0;
  for (const d of Object.values(dados)) {
    if (d.ausente) continue;
    locais += 6; placa += d.pla.filter(Boolean).length; hem += d.hem.filter(Boolean).length;
    for (const ps of d.ps) if (ps != null) { soma += ps; n++; if (ps >= 4) fundos++; }
  }
  const a = (v, c) => Math.round(v * 10 ** c) / 10 ** c;
  return { placa_pct: locais ? a(placa / locais * 100, 1) : 0, hemorragia_pct: locais ? a(hem / locais * 100, 1) : 0, ps_media: n ? a(soma / n, 2) : 0, locais_4mm: fundos, medidos: n };
}
// dentes que o odontograma dá como ausentes (condição "ausente" ou extração feita): um exame novo parte daí
async function perioAusentes(p) {
  const [conds, trat] = await Promise.all([GET('t/dentes_condicoes?paciente_id=' + p.id), GET(`pacientes/${p.id}/tratamentos`)]);
  const fora = new Set(conds.filter(c => c.condicao === 'ausente').map(c => String(c.dente)));
  for (const t of trat) if (t.dente && t.estado === 'realizado' && simboloServico(byId(L().servicos, t.servico_id), t.descricao) === 'extracao') String(t.dente).split(/[,\s]+/).filter(Boolean).forEach(d => fora.add(d));
  return fora;
}
// ordem de registo: vestibular 18→28, palatino 28→18, vestibular 38→48, lingual 48→38 (no telemóvel: dente a dente, vestibular e depois lingual)
function perioOrdem(dados, quad) {
  const seq = [], vivo = d => !dados[d].ausente;
  if (quad != null) { for (const d of PERIO_QUADS[quad][1].filter(vivo)) for (const f of ['V', 'L']) for (const i of perioLocais(d, f)) seq.push([d, i]); return seq; }
  const [sup, inf] = [PERIO_ARCOS[0][1], PERIO_ARCOS[1][1]];
  for (const d of sup.filter(vivo)) for (const i of perioLocais(d, 'V')) seq.push([d, i]);
  for (const d of [...sup].reverse().filter(vivo)) for (const i of perioLocais(d, 'L').reverse()) seq.push([d, i]);
  for (const d of [...inf].reverse().filter(vivo)) for (const i of perioLocais(d, 'V').reverse()) seq.push([d, i]);
  for (const d of inf.filter(vivo)) for (const i of perioLocais(d, 'L')) seq.push([d, i]);
  return seq;
}

// ---------- peças: iguais na tabela larga e na ficha por dente do telemóvel ----------
function perioPecas({ dados, ant, ro }) {
  const x = d => dados[d] || perioVazio(), off = d => x(d).ausente ? 'disabled' : '';
  return {
    medida(d, k, i) { const v = x(d)[k][i], cor = k === 'ps' ? perioCor(v) : '';
      if (ro) return `<span class="${cor}">${v ?? ''}</span>`;
      return `<input class="perio-num ${cor}" data-d="${d}" data-k="${k}" data-i="${i}" value="${v ?? ''}" inputmode="${k === 'rec' ? 'text' : 'numeric'}" maxlength="${k === 'rec' ? 3 : 2}" autocomplete="off" aria-label="${d} ${PERIO_NOME[k]} ${PERIO_SITIOS[i]}" ${off(d)}>`; },
    marca(d, k, i) { return ro ? `<span class="perio-m ${k}">${x(d)[k][i] ? '●' : ''}</span>`
      : `<input type="checkbox" class="perio-chk ${k}" data-d="${d}" data-k="${k}" data-i="${i}" ${x(d)[k][i] ? 'checked' : ''} aria-label="${d} ${PERIO_NOME[k]} ${PERIO_SITIOS[i]}" ${off(d)}>`; },
    ni(d, i) { const t = x(d); return `<span data-ni="${d}-${i}">${t.ps[i] != null && t.rec[i] != null ? t.ps[i] + t.rec[i] : ''}</span>`; },
    // diferença para o exame anterior: mais fundo a vermelho, menos fundo a azul
    dif(d, i) { const a = ant?.[d]?.ps?.[i], v = x(d).ps[i]; if (a == null || v == null || a === v || x(d).ausente) return `<span data-dif="${d}-${i}"></span>`;
      return `<span data-dif="${d}-${i}" class="${v > a ? 'pior' : 'melhor'}">${v > a ? '+' : '−'}${Math.abs(v - a)}</span>`; },
    grau(d, k) { return ro ? `<span>${x(d)[k] || ''}</span>` : `<input class="perio-num" data-d="${d}" data-k="${k}" value="${x(d)[k] || ''}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="${d} ${PERIO_NOME[k]} (0 a 3)" ${off(d)}>`; },
    dente(d) { return ro ? `<span class="${x(d).ausente ? 'aus' : ''}">${d}</span>` : `<button type="button" class="perio-dente${x(d).ausente ? ' aus' : ''}" data-aus="${d}" aria-pressed="${!!x(d).ausente}" aria-label="Dente ${d}${x(d).ausente ? ', ausente' : ''}: marcar como ${x(d).ausente ? 'presente' : 'ausente'}" title="${x(d).ausente ? 'Ausente. Clique para o repor' : 'Clique se o dente estiver ausente'}">${d}</button>`; },
    aus: d => !!x(d).ausente,
  };
}

// gráfico de um conjunto de dentes: barras de profundidade (vestibular para cima, lingual para baixo), ≥ 4 mm a vermelho,
// ponto vermelho onde há hemorragia e um traço no valor do exame anterior
function perioGrafico(dentes, dados, ant, comNumeros) {
  const W = 63, L = 21, MM = 5, MEIO = 52, H = 104, lim = v => Math.min(10, v) * MM;
  let s = '';
  dentes.forEach((d, n) => {
    const t = dados[d] || perioVazio(), x0 = n * W;
    if (n) s += `<line x1="${x0}" y1="0" x2="${x0}" y2="${H}" class="pg-sep${[11, 41].includes(dentes[n - 1]) || [21, 31].includes(d) ? ' meio' : ''}"/>`;
    if (comNumeros) s += `<text x="${x0 + W / 2}" y="${MEIO + 3.5}" class="pg-n${t.ausente ? ' aus' : ''}">${d}</text>`;
    if (t.ausente) { s += `<rect x="${x0 + 1}" y="0" width="${W - 2}" height="${H}" class="pg-aus"/>`; return; }
    for (const [face, dir] of [['V', -1], ['L', 1]]) perioLocais(d, face).forEach((i, k) => {
      const ps = t.ps[i], x = x0 + k * L + 5, fora = comNumeros ? 8 : 1, y0 = MEIO + dir * fora;
      if (ps != null && ps > 0) { const h = lim(ps); s += `<rect x="${x}" y="${dir < 0 ? y0 - h : y0}" width="11" height="${h}" class="pg-b${ps >= 4 ? ' fundo' : ''}"/>`; }
      const a = ant?.[d]?.ps?.[i]; if (a != null) { const y = y0 + dir * lim(a); s += `<line x1="${x - 2}" y1="${y}" x2="${x + 13}" y2="${y}" class="pg-ant"/>`; }
      if (t.hem[i]) s += `<circle cx="${x + 5.5}" cy="${y0 + dir * -0.5}" r="2.6" class="pg-hem"/>`;
    });
  });
  const larg = dentes.length * W, fora = comNumeros ? 8 : 1;
  const guia = dir => `<line x1="0" y1="${MEIO + dir * (fora + 4 * MM)}" x2="${larg}" y2="${MEIO + dir * (fora + 4 * MM)}" class="pg-guia"/>`;
  return `<svg class="perio-graf" viewBox="0 0 ${larg} ${H}" preserveAspectRatio="none" role="img" aria-label="Gráfico das profundidades de sondagem: vestibular para cima, lingual para baixo; a linha tracejada marca os 4 mm">
    ${guia(-1)}${guia(1)}${comNumeros ? '' : `<line x1="0" y1="${MEIO}" x2="${larg}" y2="${MEIO}" class="pg-meio"/>`}${s}</svg>`;
}

// tabela larga de um arco: uma coluna por dente
function perioArco([nome, dentes, lingual], ctx) {
  const P = perioPecas(ctx), comp = !!ctx.ant;
  const td = (d, html, cls = '') => `<td class="${P.aus(d) ? 'aus ' : ''}${[21, 31].includes(d) ? 'meio ' : ''}${cls}">${html}</td>`;
  const linha = (rot, f, cls = '') => `<tr class="${cls}"><th scope="row">${rot}</th>${dentes.map(d => td(d, f(d))).join('')}</tr>`;
  const sitios = (face, f) => d => `<div class="perio-locais">${perioLocais(d, face).map(i => f(d, i)).join('')}</div>`;
  const bloco = (rot, face) => [
    linha(`<span class="perio-face">${rot}</span> Profundidade`, sitios(face, (d, i) => P.medida(d, 'ps', i)), 'ps'),
    comp ? linha('Diferença', sitios(face, (d, i) => P.dif(d, i)), 'dif') : '',
    linha('Margem', sitios(face, (d, i) => P.medida(d, 'rec', i))),
    linha('Nível de inserção', sitios(face, (d, i) => P.ni(d, i)), 'ni'),
    linha('Hemorragia', sitios(face, (d, i) => P.marca(d, 'hem', i))),
    linha('Placa', sitios(face, (d, i) => P.marca(d, 'pla', i))),
  ].join('');
  return `<div class="tbl-wrap perio-wrap"><table class="perio perio-t"><caption class="sr-only">${nome}</caption>
    <thead><tr><th scope="col" class="perio-arco">${nome}</th>${dentes.map(d => `<th scope="col" class="${[21, 31].includes(d) ? 'meio' : ''}">${P.dente(d)}</th>`).join('')}</tr></thead>
    <tbody>${linha('Mobilidade', d => P.grau(d, 'mob'))}${linha('Furca', d => P.grau(d, 'furca'))}
      ${bloco('Vestibular', 'V')}
      <tr class="graf"><th scope="row"><span class="small muted">vestibular ↑<br>${lingual.toLowerCase()} ↓</span></th><td colspan="${dentes.length}">${perioGrafico(dentes, ctx.dados, ctx.ant)}</td></tr>
      ${bloco(lingual, 'L')}</tbody></table></div>`;
}

// telemóvel: os 8 dentes de um quadrante, uma ficha por dente (vestibular à esquerda, lingual à direita)
function perioQuadrante(q, ctx) {
  const P = perioPecas(ctx), dentes = PERIO_QUADS[q][1], lingual = q < 2 ? 'Palatino' : 'Lingual', comp = !!ctx.ant;
  const linha = (rot, d, f, cls = '') => `<tr class="${cls}"><th scope="row">${rot}</th>${perioLocais(d, 'V').map(i => `<td>${f(d, i)}</td>`).join('')}<td class="sep"></td>${perioLocais(d, 'L').map(i => `<td>${f(d, i)}</td>`).join('')}</tr>`;
  const cab = d => `<tr><td></td>${['V', 'L'].map((f, k) => `<th scope="col" colspan="3" class="perio-face">${k ? lingual : 'Vestibular'}</th>${k ? '' : '<td class="sep"></td>'}`).join('')}</tr>
    <tr class="sit"><td></td>${perioLocais(d, 'V').map(i => `<th scope="col">${PERIO_SITIOS[i]}</th>`).join('')}<td class="sep"></td>${perioLocais(d, 'L').map(i => `<th scope="col">${PERIO_SITIOS[i]}</th>`).join('')}</tr>`;
  return `<div class="perio-graf-m">${perioGrafico(dentes, ctx.dados, ctx.ant, true)}</div>
    ${dentes.map(d => `<section class="perio-d${P.aus(d) ? ' aus' : ''}" aria-label="Dente ${d}"><div class="row perio-d-h">${P.dente(d)}${P.aus(d) ? '<span class="muted">ausente</span>' : `<label>Mob. ${P.grau(d, 'mob')}</label><label>Furca ${P.grau(d, 'furca')}</label>`}</div>
      ${P.aus(d) ? '' : `<table class="perio perio-q"><thead>${cab(d)}</thead><tbody>
        ${linha('PS', d, (a, i) => P.medida(a, 'ps', i), 'ps')}${comp ? linha('Dif.', d, (a, i) => P.dif(a, i), 'dif') : ''}${linha('MG', d, (a, i) => P.medida(a, 'rec', i))}${linha('NI', d, (a, i) => P.ni(a, i), 'ni')}
        ${linha('Hem.', d, (a, i) => P.marca(a, 'hem', i))}${linha('Placa', d, (a, i) => P.marca(a, 'pla', i))}</tbody></table>`}</section>`).join('')}`;
}

// resumo numa linha de números: hemorragia e placa em percentagem, com a diferença para o exame de comparação
function perioFactos(ix, ant) {
  const f = (l, k, suf, d, mauSobe = true) => {
    const dif = ant ? Math.round((ix[k] - ant[k]) * 100) / 100 : 0;
    return `<div class="fact"><div class="l">${l}</div><div class="v${k === 'locais_4mm' && ix[k] ? ' danger' : ''}" data-ix="${k}">${num(ix[k], d)}${suf}</div>${ant ? `<div class="small ${dif && mauSobe ? (dif > 0 ? 'danger' : 'ok') : ''}" data-ixd="${k}">${dif > 0 ? '+' : dif < 0 ? '−' : ''}${num(Math.abs(dif), d)} do que no anterior</div>` : ''}</div>`;
  };
  return `<div class="facts perio-ix">${f('Hemorragia à sondagem', 'hemorragia_pct', ' %', 1)}${f('Placa', 'placa_pct', ' %', 1)}${f('Profundidade média', 'ps_media', ' mm', 2)}${f('Locais ≥ 4 mm', 'locais_4mm', '', 0)}</div>`;
}
// o que mudou desde o exame de comparação, por local medido nos dois
function perioDiferencas(dados, ant) {
  let melhor = 0, pior = 0, igual = 0;
  for (const [d, t] of Object.entries(dados)) { if (t.ausente || !ant[d] || ant[d].ausente) continue;
    t.ps.forEach((v, i) => { const a = ant[d].ps[i]; if (v == null || a == null) return; v < a ? melhor++ : v > a ? pior++ : igual++; }); }
  return { melhor, pior, igual };
}

async function tabPerio(el, p, st = {}) {
  const [exames, fora] = await Promise.all([GET(`pacientes/${p.id}/perio`), perioAusentes(p)]);
  const cur = st.id === 'novo' ? null : byId(exames, st.id) || exames[0] || null;
  const outros = exames.filter(e => e !== cur);
  const comp = st.comp === '' ? null : byId(outros, st.comp) || (cur ? outros.find(e => e.data <= cur.data && e.id !== cur.id) : outros[0]) || null;
  // modelo do exame no ecrã: os 32 dentes; um exame novo parte dos dentes ausentes do odontograma (e dos do último exame)
  const dados = {};
  for (const [, ds] of PERIO_ARCOS) for (const d of ds) {
    const g = cur?.dados?.[d];
    dados[d] = g ? { ...perioVazio(), ...g, ps: [...g.ps], rec: [...g.rec], hem: [...g.hem], pla: [...g.pla] } : { ...perioVazio(), ausente: !cur && (fora.has(String(d)) || exames[0]?.dados?.[d]?.ausente) ? 1 : 0 };
  }
  const ctx = { dados, ant: comp && comp.dados };
  const ui = el._pe ||= { quad: 0, auto: true };
  const rotulo = e => `${fmtDate(e.data)}${e.medico_nome ? ' · ' + e.medico_nome : ''}`;
  const ausentes = Object.keys(dados).filter(d => dados[d].ausente);
  el.innerHTML = `<div class="perio-topo row end">
      ${fld('Exame', sel('pe-sel', `<option value="novo" ${cur ? '' : 'selected'}>Novo exame</option>${opts(exames, cur?.id, { label: rotulo })}`, 'id="pe-sel"'))}
      ${outros.length ? fld('Comparar com', sel('pe-comp', opts(outros, comp?.id, { label: rotulo, empty: 'Sem comparação' }), 'id="pe-comp"')) : ''}
      ${fld('Data', inp('pe-data', cur ? cur.data : isoDate(), 'type="date" id="pe-data"'))}
      ${fld('Médico', sel('pe-med', opts(ativos(L().medicos), cur ? cur.medico_id : App.user.medico_id || p.medico_id, { empty: 'Por escolher' }), 'id="pe-med"'))}
      <div class="spacer"></div>
      ${cur ? `${App.user.perfil === 'admin' ? '<button id="pe-del" class="icon" title="Eliminar exame" aria-label="Eliminar exame"><i data-ic="trash"></i></button>' : ''}<button id="pe-print" class="icon" title="Imprimir exame" aria-label="Imprimir exame"><i data-ic="printer"></i></button>` : ''}
      <button class="primary" id="pe-save">${cur ? 'Guardar alterações' : 'Guardar exame'}</button>
    </div>
    <p class="muted small perio-autor">${cur ? `Exame de ${fmtDate(cur.data)}${cur.autor_nome ? `, registado por ${esc(cur.autor_nome)}` : ''}${cur.criado_em ? ` em ${fmtDT(cur.criado_em)}` : ''}.` : `Exame novo${exames.length ? '' : ': é o primeiro desta ficha'}.${ausentes.length ? ` Dentes ausentes segundo o odontograma: ${ausentes.join(', ')} (clique no número do dente para corrigir).` : ''}`}</p>
    <div id="pe-ix"></div>
    <div class="row perio-ctl"><label class="check"><input type="checkbox" id="pe-auto" ${ui.auto ? 'checked' : ''}> Avançar ao escrever o dígito</label>
      <span class="seg perio-quads" role="group" aria-label="Quadrante">${PERIO_QUADS.map(([n, ds], q) => `<button type="button" data-quad="${q}" class="${q === ui.quad ? 'on' : ''}" aria-pressed="${q === ui.quad}">${n} <span class="muted num">${ds[0]}-${ds[7]}</span></button>`).join('')}</span></div>
    <div id="pe-grid" data-dirty></div>
    <p class="muted small perio-leg">Profundidade de sondagem e margem gengival em mm (margem: positivo = recessão). Nível de inserção = profundidade + margem. <span class="p4">≥ 4 mm</span> · <span class="p6">≥ 6 mm</span>${comp ? ' · Diferença: <span class="pior">+ mais fundo</span>, <span class="melhor">− menos fundo</span>; no gráfico, o traço é o valor anterior' : ''}.
      <span class="perio-leg-pc">Ordem: vestibular 18→28, palatino 28→18, vestibular 38→48, lingual 48→38. Enter salta o local; ← apaga e recua.</span></p>
    ${fld('Notas do exame', txt('pe-notas', cur ? cur.notas : '', 'id="pe-notas"'))}`;
  const grid = $('#pe-grid', el), ix = $('#pe-ix', el);
  let estreito = perioEstreito();
  const indices = () => { const i = perioIndices(dados), dif = comp && perioDiferencas(dados, comp.dados);
    ix.innerHTML = i.medidos || cur ? perioFactos(i, comp && comp.indices) + (dif ? `<p class="perio-dif">Desde ${fmtDate(comp.data)}: ${dif.melhor || dif.pior ? `<b class="ok">${pl(dif.melhor, 'local melhorou', 'locais melhoraram')}</b> · <b class="${dif.pior ? 'danger' : ''}">${pl(dif.pior, 'piorou', 'pioraram')}</b> · ${dif.igual} sem alteração` : 'sem diferenças nas profundidades medidas nos dois exames'}.</p>` : '')
      : '<p class="muted perio-vazio">Comece no 18 vestibular: escreva a profundidade de cada local e o cursor avança sozinho. Os índices aparecem aqui à medida que regista.</p>'; };
  const desenhar = (foco) => {
    estreito = perioEstreito(); el.classList.toggle('perio-estreito', estreito);
    grid.innerHTML = estreito ? perioQuadrante(ui.quad, ctx) : PERIO_ARCOS.map(a => perioArco(a, ctx)).join('');
    if (foco) $(foco, grid)?.focus();
  };
  indices(); desenhar();
  const redo = s => tabPerio(el, p, s);
  const sujo = () => { App.dirty = true; };
  const mq = Aparencia.media('(max-width: 700px)'), aoRedimensionar = () => { if (!grid.isConnected) return mq.removeEventListener('change', aoRedimensionar); desenhar(); };
  mq.addEventListener('change', aoRedimensionar);
  $('#pe-sel', el).onchange = e => redo({ id: e.target.value });
  if ($('#pe-comp', el)) $('#pe-comp', el).onchange = e => redo({ id: cur ? cur.id : 'novo', comp: e.target.value });
  $('#pe-auto', el).onchange = e => { ui.auto = e.target.checked; };
  $$('[data-quad]', el).forEach(b => b.onclick = () => { ui.quad = Number(b.dataset.quad); $$('[data-quad]', el).forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); }); desenhar(); });

  // ---- teclado: o dígito grava e avança; Enter salta; retrocesso num campo vazio recua ----
  const campo = (k, d, i) => $(`input[data-k="${k}"][data-d="${d}"]${i == null ? ':not([data-i])' : `[data-i="${i}"]`}`, grid);
  const vizinho = (inp, passo) => {
    const k = inp.dataset.k, d = Number(inp.dataset.d);
    if (inp.dataset.i == null) { // mobilidade e furca: de dente em dente
      const ds = (estreito ? PERIO_QUADS[ui.quad][1] : PERIO_ARCOS.flatMap(a => a[1])).filter(x => !dados[x].ausente);
      const alvo = ds[ds.indexOf(d) + passo]; return alvo == null ? null : campo(k, alvo);
    }
    const seq = perioOrdem(dados, estreito ? ui.quad : null), pos = seq.findIndex(([a, b]) => a === d && b === Number(inp.dataset.i));
    const alvo = seq[pos + passo]; return alvo ? campo(k, alvo[0], alvo[1]) : null;
  };
  const ir = (inp, passo) => { const n = vizinho(inp, passo); if (n) { n.focus(); n.select(); } return n; };
  grid.addEventListener('focusin', e => { if (e.target.matches('input.perio-num')) e.target.select(); });
  grid.addEventListener('keydown', e => {
    const i = e.target; if (!i.matches('input.perio-num, input.perio-chk')) return;
    if (e.key === 'Enter') { e.preventDefault(); if (i.matches('.perio-num')) ir(i, 1); else { const todos = $$('input.perio-chk:not(:disabled)', grid).filter(x => x.dataset.k === i.dataset.k); todos[todos.indexOf(i) + 1]?.focus(); } }
    else if (e.key === 'Backspace' && i.matches('.perio-num') && i.value === '') { e.preventDefault(); ir(i, -1); }
  });
  grid.addEventListener('input', e => {
    const i = e.target; if (!i.classList.contains('perio-num')) return;
    const k = i.dataset.k, d = i.dataset.d, t = dados[d], porLocal = i.dataset.i != null;
    // só algarismos (a margem aceita um sinal menos à frente); o que não for é retirado ao escrever
    let v = i.value.replace(k === 'rec' ? /[^\d-]/g : /\D/g, ''); if (k === 'rec') v = v.replace(/(?!^)-/g, '');
    const lim = { ps: [0, 15], rec: [-5, 15], mob: [0, 3], furca: [0, 3] }[k];
    let n = v === '' || v === '-' ? null : Number(v);
    const mau = n != null && (n < lim[0] || n > lim[1]);
    if (mau && !porLocal) { v = ''; n = null; }
    if (i.value !== v) i.value = v;
    i.classList.toggle('invalido', mau && porLocal);
    if (mau && porLocal) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
    if (porLocal) t[k][i.dataset.i] = mau ? null : n; else t[k] = n || 0;
    if (k === 'ps') { i.classList.remove('p4', 'p6'); if (!mau && perioCor(n)) i.classList.add(perioCor(n)); }
    if (porLocal) {
      const ni = $(`[data-ni="${d}-${i.dataset.i}"]`, grid), ps = t.ps[i.dataset.i], rec = t.rec[i.dataset.i];
      if (ni) ni.textContent = ps != null && rec != null ? ps + rec : '';
      const dif = $(`[data-dif="${d}-${i.dataset.i}"]`, grid), a = ctx.ant?.[d]?.ps?.[i.dataset.i];
      if (dif && k === 'ps') { dif.className = ps == null || a == null || ps === a ? '' : ps > a ? 'pior' : 'melhor'; dif.textContent = dif.className ? `${ps > a ? '+' : '−'}${Math.abs(ps - a)}` : ''; }
    }
    if (k === 'ps') { indices(); $$('.perio-graf', grid).forEach(g => { const tr = g.closest('tr.graf'), arco = tr ? PERIO_ARCOS[$$('tr.graf', grid).indexOf(tr)] : null;
      g.outerHTML = arco ? perioGrafico(arco[1], dados, ctx.ant) : perioGrafico(PERIO_QUADS[ui.quad][1], dados, ctx.ant, true); }); }
    // um dígito chega para um local (0 a 9 mm): avança; com o avanço desligado escrevem-se dois dígitos e Enter
    if (ui.auto && n != null && !mau && e.inputType !== 'deleteContentBackward' && (porLocal ? /^-?\d$/.test(v) : true)) ir(i, 1);
  });
  grid.addEventListener('change', e => {
    const i = e.target; if (!i.classList.contains('perio-chk')) return;
    dados[i.dataset.d][i.dataset.k][i.dataset.i] = i.checked ? 1 : 0; sujo(); indices();
    if (i.dataset.k === 'hem') $$('.perio-graf', grid).forEach(g => { const tr = g.closest('tr.graf'), arco = tr ? PERIO_ARCOS[$$('tr.graf', grid).indexOf(tr)] : null;
      g.outerHTML = arco ? perioGrafico(arco[1], dados, ctx.ant) : perioGrafico(PERIO_QUADS[ui.quad][1], dados, ctx.ant, true); });
  });
  grid.addEventListener('click', e => {
    const b = e.target.closest('[data-aus]'); if (!b) return;
    const d = b.dataset.aus; dados[d].ausente = dados[d].ausente ? 0 : 1; sujo(); indices(); desenhar(`[data-aus="${d}"]`);
  });

  $('#pe-save', el).onclick = async ev => {
    const btn = ev.currentTarget; if (btn.disabled) return; // duplo clique não cria dois exames
    const mau = $('.perio-num.invalido', grid);
    if (mau) { mau.focus(); return toast(`Valor fora dos limites em ${mau.getAttribute('aria-label')}`, true); }
    const body = { data: $('#pe-data', el).value, medico_id: Number($('#pe-med', el).value) || null, notas: $('#pe-notas', el).value, dados };
    btn.disabled = true;
    const e = await act(() => cur ? PUT(`perio/${cur.id}`, body) : POST(`pacientes/${p.id}/perio`, body), 'Exame guardado').catch(() => null);
    // sucesso: fica desativado até o redo redesenhar (senão um 2.º clique cria outro exame)
    if (e) { App.dirty = false; redo({ id: e.id, comp: $('#pe-comp', el)?.value }); } else btn.disabled = false;
  };
  if (!cur) return;
  if ($('#pe-del', el)) $('#pe-del', el).onclick = async () => {
    if (!await confirmDlg(`Eliminar o exame de ${fmtDate(cur.data)}?`, 'Eliminar', true)) return;
    await act(() => DEL(`perio/${cur.id}`), 'Exame eliminado'); redo({});
  };
  $('#pe-print', el).onclick = () => { const ro = { dados: cur.dados, ant: comp && comp.dados, ro: true };
    for (const [, ds] of PERIO_ARCOS) for (const d of ds) ro.dados[d] ||= perioVazio();
    printHTML(`<div class="doc perio-doc"><div class="dh">${cabecalhoClinica()}<div><h2>Periodontograma</h2>${esc(p.nome)} · processo n.º ${esc(p.numero)}<br>${esc(rotulo(cur))}${comp ? `<br>comparado com ${esc(fmtDate(comp.data))}` : ''}</div></div>
    ${perioFactos(cur.indices, comp && comp.indices)}${PERIO_ARCOS.map(a => perioArco(a, ro)).join('')}
    ${cur.notas ? `<p>${esc(cur.notas).replace(/\n/g, '<br>')}</p>` : ''}</div>`); };
}
