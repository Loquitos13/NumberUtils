'use strict';
/* Registo clínico: modelos de nota (texto com escolhas), dados por especialidade no ato, implantes e dispositivos, e a secção da Configuração.
   Tudo o que os outros ecrãs usam daqui: notaModeloLigar, clinicoRegistar/clinicoPendentes, clinBotao/clinLigar, fichaImplantes, clinicoConfig. */

let _clinDefs = null, _clinModelos = null;
const clinDefs = async () => (_clinDefs ||= await GET('clinico/definicoes'));
const clinModelos = async (denovo) => { if (denovo || !_clinModelos) _clinModelos = await GET('clinico/modelos'); return _clinModelos; };

// o mesmo leitor do servidor (clinico-base.js): [a|b] = escolha, […] = campo livre
function modeloPartes(texto) {
  const out = []; let i = 0;
  for (const m of String(texto).matchAll(/\[([^\[\]\n]*)\]/g)) {
    const dentro = m[1].trim(), livre = dentro === '…' || dentro === '...';
    const opcoes = dentro.split('|').map(s => s.trim());
    if (!livre && (opcoes.length < 2 || opcoes.some(o => !o))) continue;
    if (m.index > i) out.push({ texto: texto.slice(i, m.index) });
    out.push(livre ? { livre: true } : { opcoes });
    i = m.index + m[0].length;
  }
  if (i < texto.length) out.push({ texto: texto.slice(i) });
  return out;
}

// formulário de um modelo: cada linha do texto com as suas escolhas (um clique) e campos livres. devolve { el, texto() }
function modeloForm(modelo, onChange) {
  const el = document.createElement('div'); el.className = 'nm-form';
  const linhas = modelo.texto.split('\n').map(l => modeloPartes(l));
  let n = 0;
  el.innerHTML = linhas.map(ps => `<div class="nm-linha">${ps.map(p => {
    if (p.texto != null) return `<span>${esc(p.texto)}</span>`;
    const k = n++;
    if (p.livre) return `<input data-campo="${k}" aria-label="Campo livre" autocomplete="off">`;
    return `<span class="nm-esc" role="group" data-campo="${k}">${p.opcoes.map(o => `<button type="button" class="chip" aria-pressed="false" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</span>`;
  }).join('')}</div>`).join('');
  const valor = k => { const c = $(`[data-campo="${k}"]`, el); return c.tagName === 'INPUT' ? c.value.trim() : ($('.chip.on', c)?.dataset.v || ''); };
  el.addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    const era = b.classList.contains('on');
    $$('.chip', b.parentNode).forEach(x => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
    if (!era) { b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); }
    onChange();
  });
  el.addEventListener('input', () => onChange());
  // texto final: as linhas sem nenhuma resposta não entram; numa linha a meio, o que falta fica "—"
  const texto = () => { let k = 0; return linhas.map(ps => {
    const campos = ps.filter(p => p.texto == null);
    const vals = campos.map(() => valor(k++));
    if (campos.length && vals.every(v => !v)) return null;
    let j = 0; return ps.map(p => p.texto != null ? p.texto : (vals[j++] || '—')).join('').trim();
  }).filter(l => l !== null).join('\n'); };
  return { el, texto };
}

// Liga a escolha de modelo a uma caixa de nota: o texto da nota é o resultado das escolhas, e continua a poder ser escrito à mão.
// sugerido: id do modelo a propor (o do tipo de tratamento); antes: texto que fica por cima (ex.: o nome do ato)
async function notaModeloLigar(ta, { sugerido = null, antes = '' } = {}) {
  if (!ta || ta._nm) return; ta._nm = true;
  const ms = ativos(await clinModelos());
  if (!ms.length || !ta.isConnected) return;
  const barra = document.createElement('div'); barra.className = 'nm-barra';
  const sid = 'nm-' + Math.random().toString(36).slice(2, 7);
  barra.innerHTML = `<label for="${sid}" class="muted">Modelo</label><select id="${sid}" class="nm-sel"><option value="">Texto livre</option>${opts(ms, null)}</select><span class="nm-aviso small muted" hidden>Editou o texto à mão: as escolhas já não o alteram. <button type="button" class="ghost sm">Refazer pelas escolhas</button></span>`;
  const caixa = document.createElement('div');
  ta.parentNode.insertBefore(barra, ta); ta.parentNode.insertBefore(caixa, ta);
  const selM = $('select', barra), aviso = $('.nm-aviso', barra);
  let form = null, base = '', ultimo = null;
  const compor = () => [base, form.texto()].filter(Boolean).join('\n');
  const escrever = () => { ultimo = compor(); ta.value = ultimo; aviso.hidden = true; };
  const mudou = () => { if (ta.value === ultimo || ta.value.trim() === '' || ultimo === null) escrever(); else aviso.hidden = false; };
  const escolher = id => {
    caixa.innerHTML = ''; form = null; aviso.hidden = true;
    const m = byId(ms, id); if (!m) return;
    base = ta.value === ultimo ? base : (ta.value.trim() || antes); ultimo = null;
    form = modeloForm(m, () => { mudou(); if (ta.closest('#view')) App.dirty = true; }); caixa.appendChild(form.el); escrever();
  };
  selM.onchange = () => escolher(selM.value);
  $('button', aviso).onclick = () => escrever();
  if (sugerido && byId(ms, sugerido)) { selM.value = String(sugerido); escolher(sugerido); }
  ta._nmLimpar = () => { selM.value = ''; caixa.innerHTML = ''; form = null; ultimo = null; base = ''; aviso.hidden = true; };
}

// ---------- dados por especialidade ----------
const clinCategoria = t => byId(L().servicos, t.servico_id)?.categoria_clinica || null;
const clinDados = t => { try { return t.dados_clinicos ? JSON.parse(t.dados_clinicos) : (t.dados || {}); } catch { return {}; } };
function clinCampos(def, dados, pre = '') {
  return def.campos.map(c => {
    const v = dados[c.k] ?? '', nome = pre + c.k, dl = 'dl-' + nome.replace(/\W/g, '') + '-' + (++fldSeq);
    const attrs = c.t === 'int' ? `inputmode="numeric" placeholder="${c.min}–${c.max}"` : c.t === 'num' ? 'inputmode="decimal" placeholder="ex.: 4,1"' : c.t === 'data' ? 'type="date"'
      : `maxlength="${c.max}"${c.ajuda ? ` placeholder="${esc(c.ajuda)}"` : ''}${c.opcoes ? ` list="${dl}"` : ''}`;
    return fld(c.l, inp(nome, c.t === 'num' ? String(v).replace('.', ',') : v, attrs) + (c.opcoes ? `<datalist id="${dl}">${c.opcoes.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : ''),
      ['texto', 'opcao'].includes(c.t) && c.max > 40 ? 's2' : '');
  }).join('');
}
const clinLer = (def, root, pre = '') => Object.fromEntries(def.campos.map(c => [c.k, $(`[name="${pre}${c.k}"]`, root).value.trim()]));
const atoRotulo = t => `${t.descricao || ''}${t.dente ? ` · ${t.dente}${t.faces ? ' ' + t.faces : ''}` : ''}`;

// Registo de um ou mais atos acabados de fazer (ou de um ato já registado): os dados da especialidade e, se o tipo de tratamento tiver modelo, a nota.
// atos: [{ id, servico_id, descricao, dente, faces, dados_clinicos }]; comNota: propõe a nota clínica
async function clinicoAtoDlg(atos, p, { marcacao = null, comNota = true, onDone } = {}) {
  const defs = await clinDefs();
  const sv = byId(L().servicos, atos[0].servico_id) || {};
  const def = defs.categorias[sv.categoria_clinica];
  const modelo = comNota ? byId(ativos(await clinModelos()), sv.modelo_nota_id) : null;
  const blocos = def ? atos.map((t, i) => `<div class="clin-bloco">${atos.length > 1 ? `<h3 class="h-card">${esc(atoRotulo(t))}</h3>` : ''}<div class="form-grid" data-ato="${t.id}">${clinCampos(def, clinDados(t), `a${i}_`)}</div></div>`).join('') : '';
  modal({ title: atos.length > 1 ? `Registo clínico — ${sv.nome || atos[0].descricao}` : `Registo clínico — ${atoRotulo(atos[0])}`, size: def && def.campos.length > 4 ? 'lg' : '',
    body: `${def ? `<h3 class="h-card clin-h">Dados de ${esc(def.nome.toLowerCase())}</h3>${blocos}` : ''}
      ${comNota ? `<h3 class="h-card clin-h">Nota clínica</h3><textarea id="clin-nota" placeholder="O que foi feito, observações, indicações ao paciente…" style="min-height:${modelo ? 150 : 80}px"></textarea>` : ''}`,
    onOpen: c => { if (comNota) notaModeloLigar($('#clin-nota', c.body), { sugerido: modelo?.id, antes: atos.map(atoRotulo).join('; ') }); },
    buttons: [{ label: comNota ? 'Agora não' : 'Cancelar' }, { label: 'Guardar registo', cls: 'primary', onClick: async c => {
      if (def) for (const [i, t] of atos.entries()) {
        const dados = clinLer(def, c.body, `a${i}_`);
        if (Object.values(dados).some(Boolean) || t.dados_clinicos) await PUT(`clinico/atos/${t.id}`, { dados });
      }
      const nota = comNota ? $('#clin-nota', c.body).value.trim() : '';
      if (nota) await POST('notas', { paciente_id: p.id, texto: nota, medico_id: marcacao?.medico_id || App.user.medico_id || atos[0].medico_id || p.medico_id || null, marcacao_id: marcacao?.id || null });
      toast('Registo clínico guardado'); onDone && onDone();
    } }] });
}

// ---------- depois de "Feito": propor o registo, sem interromper ----------
// o odontograma guarda os atos por registar (el._clin) e mostra-os numa linha por cima do painel, com "Preencher"
function clinicoRegistar(el, ids, servico) {
  if (!el || !servico || !(servico.categoria_clinica || servico.modelo_nota_id)) return;
  (el._clin ||= []).push({ ids: ids.map(Number), servico_id: servico.id });
}
async function clinicoPendentes(el, p, m, trat, refrescar) {
  const pend = el._clin; if (!pend?.length) return;
  const painel = $('.od-pend', el) || $('.od-panel', el); if (!painel) return; // .od-pend: junto aos botões de registo, sem empurrar o painel
  const caixa = document.createElement('div'); caixa.className = 'clin-pend'; caixa.setAttribute('role', 'status');
  const grupos = pend.map(g => ({ ...g, atos: g.ids.map(id => byId(trat, id)).filter(t => t && t.estado === 'realizado') })).filter(g => g.atos.length);
  el._clin = grupos.map(({ ids, servico_id }) => ({ ids, servico_id }));
  if (!grupos.length) return;
  caixa.innerHTML = grupos.map((g, i) => `<div class="row"><span class="grow"><b>Registo clínico</b> <span class="muted">por preencher:</span> ${esc(g.atos.map(atoRotulo).join('; '))}</span>
    <button type="button" class="sm" data-clin="${i}">Preencher</button><button type="button" class="ghost sm icon" data-clin-x="${i}" aria-label="Dispensar o registo clínico" title="Dispensar"><i data-ic="x"></i></button></div>`).join('');
  painel.prepend(caixa); hydrateIcons(caixa);
  const tirar = i => { el._clin.splice(i, 1); caixa.remove(); clinicoPendentes(el, p, m, trat, refrescar); };
  $$('[data-clin]', caixa).forEach(b => b.onclick = () => { const i = Number(b.dataset.clin); clinicoAtoDlg(grupos[i].atos, p, { marcacao: m, onDone: () => { tirar(i); refrescar && refrescar(); } }); });
  $$('[data-clin-x]', caixa).forEach(b => b.onclick = () => tirar(Number(b.dataset.clinX)));
}

// ---------- lista de tratamentos da ficha: botão "Dados clínicos" nos atos que os pedem ----------
const clinBotao = t => clinCategoria(t) ? `<button class="ghost sm icon${t.dados_clinicos ? '' : ' clin-falta'}" data-clin-ato="${t.id}" aria-label="Dados clínicos${t.dados_clinicos ? '' : ' por preencher'}" title="Dados clínicos${t.dados_clinicos ? '' : ' por preencher'}"><i data-ic="file"></i></button>` : '';
function clinLigar(el, trat, p, redo) {
  $$('[data-clin-ato]', el).forEach(b => b.onclick = () => clinicoAtoDlg([byId(trat, b.dataset.clinAto)], p, { comNota: false, onDone: redo }));
}

// ---------- implantes e dispositivos (Resumo da ficha): só aparece quando há algum ----------
async function fichaImplantes(el, p) {
  const lista = await GET(`pacientes/${p.id}/implantes`).catch(() => []);
  if (!lista.length || !el.isConnected) return;
  const s = document.createElement('section'); s.className = 'ficha-implantes'; s.id = 'pf-implantes';
  const medidas = d => d.diametro && d.comprimento ? `${num(d.diametro)} × ${num(d.comprimento)} mm` : '';
  s.innerHTML = `<h2 class="h-card">Implantes e dispositivos</h2><div class="tbl-wrap fichas-sm">${table(lista, [
    { h: 'Dente', cls: 'f-hora num', f: i => `<b>${esc(i.dente || '—')}</b>` },
    { h: 'Implante', cls: 'f-quem', f: i => [i.dados.marca, i.dados.modelo].filter(Boolean).map(esc).join(' ') || esc(i.descricao) },
    { h: 'Medidas', cls: 'f-meta nowrap num', f: i => medidas(i.dados) },
    { h: 'Lote', cls: 'f-meta', f: i => i.dados.lote ? `<span class="f-rot">lote </span><span class="cod">${esc(i.dados.lote)}</span>` : '<span class="danger">lote por registar</span>' },
    { h: 'UDI', cls: 'f-meta imp-udi', f: i => i.dados.udi ? `<span class="f-rot">UDI </span><span class="cod">${esc(i.dados.udi)}</span>` : '<span class="danger">UDI por registar</span>' },
    { h: 'Colocado', cls: 'f-meta nowrap num', f: i => fmtDate(i.dados.data_colocacao || (i.estado === 'realizado' ? i.data : '')) || '<span class="muted">por colocar</span>' },
    { h: '', cls: 'right nowrap f-fim', f: i => `<button class="sm" data-imp-doc="${i.id}">Documento</button><button class="ghost sm icon" data-imp-ed="${i.id}" aria-label="Editar dados do implante" title="Editar dados do implante"><i data-ic="edit"></i></button>` },
  ], { caption: 'Implantes e dispositivos' })}</div>`;
  const ref = $('.ficha-notas', el); ref ? ref.before(s) : el.appendChild(s);
  hydrateIcons(s);
  const refazer = () => { s.remove(); fichaImplantes(el, p); };
  $$('[data-imp-ed]', s).forEach(b => b.onclick = () => { const i = byId(lista, b.dataset.impEd); clinicoAtoDlg([{ ...i, dados_clinicos: JSON.stringify(i.dados) }], p, { comNota: false, onDone: refazer }); });
  $$('[data-imp-doc]', s).forEach(b => b.onclick = () => implanteDoc(b.dataset.impDoc));
}
// o documento para o paciente: vê-se na moldura tal como vai para o papel; "Imprimir" manda essa moldura para a impressora
async function implanteDoc(id) {
  const r = await fetch(`/api/clinico/atos/${id}/implante`);
  if (!r.ok) return toast((await r.json().catch(() => ({}))).erro || 'Não foi possível obter o documento', true);
  const f = document.createElement('iframe');
  f.title = 'Informação do implante'; f.tabIndex = 0; f.setAttribute('sandbox', 'allow-same-origin allow-modals'); f.srcdoc = await r.text(); f.className = 'clin-doc';
  modal({ title: 'Informação do implante', size: 'lg', semAlteracoes: true, semCtrlS: true, body: f,
    buttons: [{ label: 'Fechar' }, { label: 'Imprimir', cls: 'primary', onClick: () => { f.contentWindow.focus(); f.contentWindow.print(); return false; } }] });
}

// ---------- Configuração › Notas e dados clínicos ----------
async function clinicoConfig(body, admin) {
  const [defs, ms] = await Promise.all([clinDefs(), clinModelos(true)]);
  const svs = ativos(L().servicos);
  const usos = m => svs.filter(s => s.modelo_nota_id === m.id);
  const off = admin ? '' : 'disabled';
  body.innerHTML = `<div class="row between"><h2 class="h-card" style="margin:0">Modelos de nota</h2>${admin ? '<button class="primary" id="cl-novo">Novo modelo</button>' : ''}</div>
    <p class="muted small" style="margin:4px 0 10px">Ao escrever uma nota clínica escolhe-se o modelo e responde-se com um clique a cada escolha. O texto final pode sempre ser corrigido à mão.</p>
    <div class="tbl-wrap fichas-sm">${table(ms, [
      { h: 'Modelo', cls: 'f-quem', f: m => `<b>${esc(m.nome)}</b>${m.ativo ? '' : ' <span class="badge">Inativo</span>'}` },
      { h: 'Escolhas', cls: 'f-meta num', f: m => { const n = modeloPartes(m.texto).filter(x => x.texto == null).length; return n ? `${n}<span class="f-rot"> escolhas</span>` : '<span class="muted">só texto</span>'; } },
      { h: 'Proposto em', cls: 'f-meta', f: m => usos(m).map(s => esc(s.nome)).join(', ') || '<span class="muted">nenhum tratamento</span>' },
    ], { onClick: admin ? m => clinModeloDlg(m, () => clinicoConfig(body, admin)) : null, rowCls: m => m.ativo ? '' : 'off', empty: 'Ainda não há modelos de nota.', caption: 'Modelos de nota' })}</div>
    <h2 class="h-card" style="margin-top:26px">Tratamentos: dados da especialidade e modelo de nota</h2>
    <p class="muted small" style="margin:4px 0 10px">Um tratamento com dados da especialidade pede-os quando o ato é dado como feito (por exemplo, o lote e o UDI de um implante). O modelo escolhido é o que se propõe para a nota desse ato.</p>
    <input id="cl-q" type="search" placeholder="Procurar tratamento…" aria-label="Procurar tratamento" style="max-width:320px;margin-bottom:8px">
    <div class="clin-svs" role="table" aria-label="Tratamentos">${svs.map(s => `<div class="clin-sv" role="row" data-txt="${esc(((s.codigo || '') + ' ' + s.nome).toLowerCase())}">
      <span role="cell" class="clin-sv-n"><span class="cod muted">${esc(s.codigo || '')}</span> ${esc(s.nome)}</span>
      <span role="cell"><select data-sv="${s.id}" data-k="categoria_clinica" aria-label="Dados da especialidade de ${esc(s.nome)}" ${off}>${optsArr([['', 'Sem dados da especialidade'], ...Object.entries(defs.categorias).map(([k, c]) => [k, 'Dados de ' + c.nome.toLowerCase()])], s.categoria_clinica || '')}</select></span>
      <span role="cell"><select data-sv="${s.id}" data-k="modelo_nota_id" aria-label="Modelo de nota de ${esc(s.nome)}" ${off}>${opts(ms, s.modelo_nota_id, { empty: 'Sem modelo de nota', only: m => m.ativo })}</select></span></div>`).join('')}</div>`;
  if (admin) $('#cl-novo', body).onclick = () => clinModeloDlg(null, () => clinicoConfig(body, admin));
  $('#cl-q', body).oninput = e => { const t = e.target.value.trim().toLowerCase(); $$('.clin-sv', body).forEach(r => r.classList.toggle('hidden', !!t && !r.dataset.txt.includes(t))); };
  $$('.clin-svs select', body).forEach(sl => sl.onchange = async () => {
    await act(() => PUT(`clinico/servicos/${sl.dataset.sv}`, { [sl.dataset.k]: sl.value || null }), 'Guardado').catch(() => {});
    await refreshLookups();
  });
}
function clinModeloDlg(m, done) {
  const novo = !m; m = m || { ativo: 1, ordem: 0, texto: '' };
  modal({ title: novo ? 'Novo modelo de nota' : `Modelo — ${m.nome}`, size: 'lg', body: `<form class="form-grid">
      ${fld('Nome *', inp('nome', m.nome, 'required maxlength="80"'), 's2')}${fld('Ordem na lista', inp('ordem', m.ordem, 'type="number" min="0" max="9999"'))}<div style="padding-top:22px">${chk('ativo', m.ativo, 'Ativo')}</div>
      ${fld('Texto *', txt('texto', m.texto, 'required maxlength="4000" style="min-height:190px" spellcheck="true"'), 's4')}
      <div class="s4 muted small">Entre parênteses retos, as escolhas separadas por uma barra: <span class="cod">Anestesia: [articaína|lidocaína|sem]</span>. Para um campo de escrita livre: <span class="cod">[…]</span>. As linhas sem resposta não entram na nota.</div>
      <div class="s4"><h3 class="h-card">Como fica ao escrever a nota</h3><div id="cl-prev"></div></div></form>`,
    onOpen: c => { const ta = $('[name=texto]', c.body), prev = $('#cl-prev', c.body);
      const ver = () => { prev.innerHTML = ''; if (ta.value.trim()) prev.appendChild(modeloForm({ texto: ta.value }, () => {}).el); else prev.innerHTML = '<span class="muted">Escreva o texto para ver as escolhas.</span>'; };
      ta.addEventListener('input', ver); ver(); },
    buttons: [...(novo ? [] : [{ label: 'Eliminar', cls: 'danger', left: true, onClick: async () => {
      if (!await confirmDlg(`Eliminar o modelo «${m.nome}»? As notas já escritas com ele não mudam.`, 'Eliminar', true)) return false;
      await DEL('clinico/modelos/' + m.id); toast('Modelo eliminado'); await refreshLookups(); done();
    } }]), { label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
      const f = readForm($('form', c.body));
      novo ? await POST('clinico/modelos', f) : await PUT('clinico/modelos/' + m.id, f);
      toast('Modelo guardado'); done();
    } }] });
}
