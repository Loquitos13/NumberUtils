'use strict';
/* Odontograma interativo reutilizável (ficha do paciente e ecrã de consulta).
   Vermelho = necessário (planeado), azul = feito (realizado). */


// total da linha com o mesmo arredondamento do servidor (calcLinha)
const liqTrat = t => totLinha({ preco: t.preco || 0, desconto_pct: t.desconto_pct || 0, iva: t.iva || 0 });
// evita duplo envio: enquanto a gravação (e o redesenho) decorre, outros cliques são ignorados e o botão fica desativado
async function semDuplo(dono, b, fn) {
  if (dono.ocupado) return; dono.ocupado = true; if (b) b.disabled = true;
  try { return await fn(); } finally { dono.ocupado = false; if (b?.isConnected) b.disabled = false; }
}

// opts: { marcacao, onChange }
async function odontograma(el, p, opts = {}) {
  const st = el._od ||= { sel: new Set(), faces: new Set(), dec: false };
  const m = opts.marcacao;
  const [conds, trat, chqs] = await Promise.all([GET('t/dentes_condicoes?paciente_id=' + p.id), GET(`pacientes/${p.id}/tratamentos`), chequesAtivos(p)]);
  if (!byId(chqs, st.pago)) st.pago = null; // "Pago por": o paciente (por omissão) ou um cheque-dentista ativo, para os atos que se registam a seguir
  const lk = L();
  const filtro = st.filtro || 'tudo';
  const state = {};
  const S = n => (state[n] ||= { faces: {}, marcas: [], ausente: false, items: [], nec: false, feito: false });
  const CMAP = { carie: ['face', COR_NEC], restauracao: ['face', COR_FEITO], selante: ['selante', COR_FEITO], extrair: ['extracao', COR_NEC], endodontia: ['canal', COR_FEITO],
    coroa: ['coroa', COR_FEITO], implante: ['implante', COR_FEITO], fratura: ['fratura', COR_NEC], mobilidade: ['mobilidade', COR_NEC] };
  for (const c of conds) {
    const s = S(c.dente); s.items.push({ kind: 'c', ...c });
    if (c.condicao === 'ausente') { s.ausente = true; continue; }
    const [sym, cor] = CMAP[c.condicao] || ['', COR_NEC];
    const fs = (c.faces || '').split('').filter(f => FACES[f]);
    if (sym === 'face') (fs.length ? fs : ['O']).forEach(f => { s.faces[f] ||= cor; });
    else if (sym) s.marcas.push({ sym, cor });
  }
  for (const t of trat) {
    if (!t.dente) continue;
    const feito = t.estado === 'realizado';
    const mostra = filtro === 'tudo' || (filtro === 'nec' && !feito) || (filtro === 'feito' && feito) || (filtro === 'consulta' && m && t.marcacao_id === m.id);
    const sym = simboloServico(byId(lk.servicos, t.servico_id), t.descricao);
    const cor = feito ? COR_FEITO : COR_NEC;
    for (const d of String(t.dente).split(/[,\s]+/).filter(Boolean)) {
      const s = S(d); s.items.push({ kind: 't', ...t });
      if (!mostra) continue;
      feito ? (s.feito = true) : (s.nec = true);
      const fs = (t.faces || '').split('').filter(f => FACES[f]);
      if (sym === 'extracao' && feito) { s.ausente = true; continue; }
      if (sym === 'face' || (!sym && fs.length)) (fs.length ? fs : ['O']).forEach(f => { if (s.faces[f] !== COR_FEITO || feito) s.faces[f] = cor; });
      else if (sym) s.marcas.push({ sym, cor });
    }
  }
  // estado do dente por extenso (o leitor de ecrã não vê as cores)
  const rotulo = (n, d) => {
    const nome = i => nomeCurto(i.descricao || '') + (i.faces ? ' ' + i.faces : '');
    const tr = e => d.items.filter(i => i.kind === 't' && i.estado === e).map(nome);
    const nec = tr('planeado'), fei = tr('realizado');
    const partes = [d.ausente && 'ausente', nec.length && `necessário (${nec.join(', ')})`, fei.length && `feito (${fei.join(', ')})`,
      ...d.items.filter(i => i.kind === 'c' && i.condicao !== 'ausente').map(i => (COND[i.condicao]?.l || i.condicao).toLowerCase())].filter(Boolean);
    return `Dente ${n}: ${partes.length ? [...new Set(partes)].join('; ') : 'sem registos'}`;
  };
  const tooth = (n, lower) => { const d = S(String(n)); const on = st.sel.has(String(n));
    const num = `<span class="n ${d.nec ? 'is-nec' : d.feito ? 'is-feito' : ''}">${n}</span>`;
    return `<div class="tooth ${on ? 'sel' : ''}" data-n="${n}" role="button" tabindex="-1" aria-pressed="${on}" aria-label="${esc(rotulo(n, d))}">${lower ? '' : num}${desenhoDente(n, d)}${lower ? num : ''}</div>`; };
  const arc = (rows, lower) => `<div class="arc">${rows.map((q, i) => q.map(n => tooth(n, lower)).join('') + (i === 0 ? '<div class="gap"></div>' : '')).join('')}</div>`;
  const selList = () => [...st.sel].sort();
  // serviços agrupados por especialidade
  const grupos = {};
  for (const sv of ativos(lk.servicos)) (grupos[byId(lk.especialidades, sv.especialidade_id)?.nome || 'Outros'] ||= []).push(sv);
  const freq = await servicosFrequentes(m?.medico_id || App.user.medico_id); await convCarregar(p);
  const atalhos = [...ativos(lk.servicos).filter(x => x.atalho), ...freq.map(f => byId(lk.servicos, f.servico_id)).filter(x => x && x.ativo)]
    .filter((x, k, a) => a.findIndex(y => y.id === x.id) === k).slice(0, 12);
  const svSel = byId(lk.servicos, st.serv);
  const picker = `<div class="tp">
      <div class="tp-sel ${svSel ? '' : 'od-hint'}" id="tp-sel">${svSel ? `<b>${esc(svSel.nome)}</b><span class="num">${convPreco(p, svSel, true)}</span>` : '<span class="muted">Escolha o tratamento abaixo</span>'}</div>
      ${atalhos.length ? `<div class="tp-chips" aria-label="Atalhos">${atalhos.map(x => `<button type="button" class="chip ${st.serv === x.id ? 'on' : ''}" data-sv="${x.id}" title="${esc(x.nome)} — ${eur(x.preco)} · duplo clique: marcar necessário">${esc(nomeCurto(x.nome))}</button>`).join('')}</div>` : ''}
      <input id="od-q" type="search" placeholder="Procurar tratamento…" autocomplete="off">
      <div class="tp-list" id="tp-list">${Object.entries(grupos).map(([g, l]) => `<div class="tp-g" data-g>${esc(g)}</div>${l.map(x => `<button type="button" class="tp-i ${st.serv === x.id ? 'on' : ''}" data-sv="${x.id}" data-txt="${esc((x.nome + ' ' + (x.codigo || '')).toLowerCase())}"><span>${esc(x.nome)}</span><span class="num muted">${convPreco(p, x)}</span></button>`).join('')}`).join('')}</div>
    </div>`;
  // partes do painel que dependem da seleção (redesenhadas sem voltar ao servidor)
  const selHtml = () => { const s = selList();
    return `<div class="od-target">${s.length ? `<span class="muted">Dente${s.length > 1 ? 's' : ''}</span> <b class="num">${s.join(', ')}</b>` : '<span class="muted">Nenhum dente selecionado: o tratamento fica para a boca toda.</span><br><span class="small muted">Clique nos dentes para os selecionar; pode escolher vários.</span>'}</div>
      ${s.length ? `<div class="faces" role="group" aria-label="Faces">${Object.entries(FACES).map(([k, l]) => `<button type="button" class="face ${st.faces.has(k) ? 'on' : ''}" data-face="${k}" title="${l}" aria-pressed="${st.faces.has(k)}">${k}</button>`).join('')}<span class="small muted">faces</span></div>` : ''}${s.length === 1 ? `<button type="button" class="ghost sm" id="od-imgs">Imagens deste dente</button>` : ''}`; };
  const histHtml = () => { const s = selList(); if (!s.length) return '';
    const seen = new Set(); const hist = s.flatMap(n => S(n).items).filter(i => { const k = i.kind + i.id; if (seen.has(k)) return false; seen.add(k); return true; });
    return `<h3 style="margin:14px 0 4px">Histórico</h3>${hist.length ? `<ul class="od-hist">${hist.map(i => i.kind === 'c'
      ? `<li><span class="dot" style="background:${COND[i.condicao]?.c}"></span><span class="grow">${esc(COND[i.condicao]?.l || i.condicao)} <span class="muted">${esc(i.dente)}${i.faces ? ' ' + esc(i.faces) : ''}</span><br><span class="muted small">${fmtDate(i.data)}</span></span>
         <button class="ghost sm icon" data-dc="${i.id}" title="Eliminar" aria-label="Eliminar"><i data-ic="trash"></i></button></li>`
      : `<li class="${i.estado === 'planeado' ? 'is-nec' : 'is-feito'}"><span class="mark"></span><span class="grow">${esc(i.descricao)} <span class="muted">${esc(i.dente)}${i.faces ? ' ' + esc(i.faces) : ''}</span><br><span class="muted small">${fmtDate(i.data)}</span></span>
         ${chequeMarca(i, chqs)}${i.estado === 'planeado' ? `<button class="sm" data-done="${i.id}">Feito</button><button class="sm" data-ag="${i.id}" title="${i.marcacao_inicio ? 'Agendado ' + fmtDT(i.marcacao_inicio) : 'Agendar'}">${i.marcacao_inicio && i.marcacao_inicio >= isoDate() ? fmtDate(i.marcacao_inicio).slice(0, 5) : 'Agendar'}</button>` : ''}${i.documento_id || (i.estado === 'realizado' && App.user.perfil !== 'admin') ? '' : `<button class="ghost sm icon" data-dt="${i.id}" title="Eliminar" aria-label="Eliminar"><i data-ic="trash"></i></button>`}</li>`).join('')}</ul>` : '<p class="muted small">Sem registos.</p>'}`; };

  el.innerHTML = `<div class="od-wrap">
    <section class="card od-chart">
      <div class="row between"><h2 class="h-card" style="margin:0">Odontograma</h2>
        <span class="row"><span class="small muted" id="od-ver">Ver:</span><span class="seg" role="group" aria-labelledby="od-ver">${[['tudo', 'Tudo'], ['nec', 'Por fazer'], ['feito', 'Feitos'], ...(m ? [['consulta', 'Esta consulta']] : [])].map(([k, l]) => `<button type="button" data-filtro="${k}" class="${filtro === k ? 'on' : ''}" aria-pressed="${filtro === k}">${l}</button>`).join('')}</span>
        <label class="check small"><input type="checkbox" id="od-dec" ${st.dec ? 'checked' : ''}> Decídua</label>
        <button class="sm ghost" id="od-clear" ${st.sel.size ? '' : 'style="visibility:hidden"'}>Limpar seleção</button></span></div>
      <div class="odonto">${arc(Q_UP)}${st.dec ? arc(D_UP) + '<div class="midline"></div>' + arc(D_LO, true) : '<div class="midline"></div>'}${arc(Q_LO, true)}</div>
      <div class="odonto-legend"><span style="--c:${COR_NEC}">Necessário</span><span style="--c:${COR_FEITO}">Feito / existente</span>
        </div>
      <p class="muted small center" style="margin:4px 0 0">Clique no dente (ou Enter; setas mudam de dente) para o selecionar; clique numa face da vista oclusal para a marcar.</p>
      <p class="od-credito">Modelos dentários: <a href="img/dentes/LICENCA.txt" target="_blank" rel="noopener">BodyParts3D © DBCLS, CC BY 4.0</a></p>
    </section>
    <section class="card od-panel">
      <div id="od-selinfo">${selHtml()}</div>
      ${pagoPorHtml(chqs, st.pago)}
      <div class="od-actions">
        <button class="nec" id="od-nec">Marcar necessário</button>
        <button class="primary" id="od-feito">${m ? 'Feito nesta consulta' : 'Feito'}</button>
      </div>
      ${picker}
      <details class="od-more"><summary>Registar condição do dente</summary>
        <div class="row" style="margin-top:6px">${sel('cond', optsArr(CONDICOES.map(([k, l]) => [k, l])), 'id="od-cond" aria-label="Condição do dente" style="flex:1"')}<button id="od-addc" ${st.sel.size ? '' : 'disabled'}>Registar</button></div></details>
      <div id="od-histbox">${histHtml()}</div>
    </section></div>`;

  const redraw = async () => { await odontograma(el, p, opts); opts.onChange && opts.onChange(); };
  clinicoPendentes(el, p, m, trat, redraw);
  $('#od-dec', el).onchange = e => { st.dec = e.target.checked; odontograma(el, p, opts); };
  $$('[data-filtro]', el).forEach(b => b.onclick = () => { st.filtro = b.dataset.filtro; odontograma(el, p, opts); });
  $$('[data-pago]', el).forEach(b => b.onclick = () => { st.pago = Number(b.dataset.pago) || null;
    $$('[data-pago]', el).forEach(x => { const on = (Number(x.dataset.pago) || null) === st.pago; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); }); });
  const bindSel = () => {
    chequeMarcasLigar($('#od-histbox', el), trat, chqs, () => st.pago, redraw);
    if ($('#od-imgs', el)) $('#od-imgs', el).onclick = () => imagensDoDente(p, selList()[0]);
    $$('[data-face]', el).forEach(b => b.onclick = () => { const f = b.dataset.face; st.faces.has(f) ? st.faces.delete(f) : st.faces.add(f); b.classList.toggle('on'); b.setAttribute('aria-pressed', st.faces.has(f)); });
    $$('[data-dc]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar esta condição do dente?', 'Eliminar', true)) { await act(() => DEL('t/dentes_condicoes/' + b.dataset.dc)); redraw(); } });
    $$('[data-dt]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar este tratamento?', 'Eliminar', true)) { await act(() => DEL('t/tratamentos/' + b.dataset.dt)); redraw(); } });
    $$('[data-ag]', el).forEach(b => b.onclick = () => agendarTratamentos([trat.find(t => t.id === Number(b.dataset.ag))], p, redraw));
    $$('[data-done]', el).forEach(b => b.onclick = () => semDuplo(st, b, async () => {
      await act(() => PUT('t/tratamentos/' + b.dataset.done, { estado: 'realizado', data: isoDate(), ...(m ? { marcacao_id: m.id, medico_id: m.medico_id } : {}) }), 'Marcado como feito');
      clinicoRegistar(el, [b.dataset.done], byId(lk.servicos, byId(trat, b.dataset.done)?.servico_id));
      await redraw(); opts.onFeito && opts.onFeito();
    }));
  };
  // mudar a seleção só mexe nos dentes e no painel: o foco fica no dente e não há pedidos ao servidor
  const selMudou = () => {
    $$('.tooth', el).forEach(t => { const on = st.sel.has(t.dataset.n); t.classList.toggle('sel', on); t.setAttribute('aria-pressed', on); });
    $('#od-selinfo', el).innerHTML = selHtml(); $('#od-histbox', el).innerHTML = histHtml();
    $('#od-addc', el).disabled = !st.sel.size; $('#od-clear', el).style.visibility = st.sel.size ? '' : 'hidden';
    bindSel();
  };
  bindSel();
  $('#od-clear', el).onclick = () => { st.sel.clear(); st.faces.clear(); selMudou(); $('.tooth[tabindex="0"]', el).focus(); };
  const toque = (t, e) => {
    const n = t.dataset.n; const f = e && e.target.closest('[data-f]')?.dataset.f;
    if (f) { if (!st.sel.has(n)) { st.sel.add(n); st.faces = new Set([f]); } else st.faces.has(f) ? st.faces.delete(f) : st.faces.add(f); }
    else if (st.sel.has(n)) st.sel.delete(n); else st.sel.add(n);
    if (!st.sel.size) st.faces.clear();
    selMudou();
  };
  // um só ponto de paragem do Tab (roving tabindex): ←/→ no arco, ↑/↓ muda de arco, Home/End no arco
  const dentes = $$('.tooth', el), arcos = $$('.odonto .arc', el).map(a => $$('.tooth', a));
  (dentes.find(t => t.dataset.n === st.foco) || dentes.find(t => st.sel.has(t.dataset.n)) || dentes[0]).tabIndex = 0;
  const cx = t => { const r = t.getBoundingClientRect(); return r.left + r.width / 2; };
  dentes.forEach(t => { t.onclick = e => toque(t, e);
    t.onfocus = () => { if (t.tabIndex) { dentes.forEach(x => { x.tabIndex = -1; }); t.tabIndex = 0; } st.foco = t.dataset.n; };
    t.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toque(t); return; }
      const a = arcos.findIndex(l => l.includes(t)), l = arcos[a], i = l.indexOf(t);
      const outro = arcos[a + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] || 0)];
      const alvo = { ArrowRight: l[i + 1], ArrowLeft: l[i - 1], Home: l[0], End: l.at(-1) }[e.key]
        || (/^Arrow(Up|Down)$/.test(e.key) && outro && outro !== l && outro.reduce((b, c) => Math.abs(cx(c) - cx(t)) < Math.abs(cx(b) - cx(t)) ? c : b));
      if (/^(Arrow|Home$|End$)/.test(e.key)) e.preventDefault();
      if (alvo) alvo.focus();
    }; });
  const facesStr = () => [...st.faces].join('');
  const add = (estado, b) => semDuplo(st, b, async () => {
    const sv = byId(lk.servicos, st.serv);
    if (!sv) { toast('Escolha o tratamento na lista', true); $('#od-q', el)?.focus(); return; }
    const ent = byId(lk.entidades, p.entidade_id); const s = selList();
    const base = { paciente_id: p.id, medico_id: m?.medico_id || App.user.medico_id || p.medico_id || null, servico_id: sv.id, descricao: sv.nome,
      faces: facesStr(), estado, data: isoDate(), preco: sv.preco, iva: sv.iva, iva_id: sv.iva_id, desconto_pct: ent?.desconto_pct || 0, marcacao_id: estado === 'realizado' ? (m?.id || null) : null };
    const alvos = s.length ? (sv.por_dente ? s.map(d => [d]) : [s]) : [[]];
    // um registo leva no máximo 7 dentes (20 caracteres): com mais, a cobrança dessa consulta deixava de abrir
    if (alvos.some(d => d.join(',').length > 20)) { toast(`«${sv.nome}» fica num só registo, que leva no máximo 7 dentes. Escolha até 7 dentes, ou limpe a seleção para registar sem dentes.`, true); return; }
    const chq = byId(chqs, st.pago), ids = [];
    let recusa = '';
    await act(async () => {
      for (const d of alvos) ids.push((await POST('t/tratamentos', { ...base, dente: d.join(',') || null })).id);
      // pelo cheque: a ligação é a de sempre (cheques/:id/atos). Se for recusada, o ato fica registado, por conta do paciente, e diz-se porquê
      if (chq) await POST(`cheques/${chq.id}/atos`, { ligar: ids }).catch(e => { recusa = e.message; });
    });
    if (recusa) toast(`O ato ficou registado, mas não foi para o cheque: ${recusa}`, true);
    else toast(`${sv.nome}: ${estado === 'planeado' ? 'necessário (fica no plano do paciente)' : 'feito'}${s.length ? ' (' + s.join(', ') + ')' : ''}${chq ? ` · pelo cheque n.º ${chq.numero}` : ''}`);
    if (estado === 'realizado') clinicoRegistar(el, ids, sv);
    st.faces.clear(); await redraw();
    if (estado === 'realizado' && opts.onFeito) opts.onFeito();
  });
  $('#od-nec', el).onclick = e => add('planeado', e.currentTarget);
  $('#od-feito', el).onclick = e => add('realizado', e.currentTarget);
  $('#od-addc', el).onclick = e => semDuplo(st, e.currentTarget, async () => {
    await act(async () => { for (const d of selList()) await POST('t/dentes_condicoes', { paciente_id: p.id, dente: d, condicao: $('#od-cond', el).value, faces: facesStr(), data: isoDate() }); }, 'Condição registada');
    await redraw();
  });
  // seletor: escolher, pesquisar
  const marcar = id => { st.serv = id; const x = byId(lk.servicos, id);
    $$('[data-sv]', el).forEach(b => b.classList.toggle('on', Number(b.dataset.sv) === id));
    $('#tp-sel', el).classList.remove('od-hint'); $('#tp-sel', el).innerHTML = `<b>${esc(x.nome)}</b><span class="num">${convPreco(p, x, true)}</span>`; };
  $$('[data-sv]', el).forEach(b => { b.onclick = () => marcar(Number(b.dataset.sv)); b.ondblclick = () => { marcar(Number(b.dataset.sv)); add('planeado'); }; });
  const q = $('#od-q', el);
  q.oninput = () => {
    const t = q.value.trim().toLowerCase();
    $$('.tp-i', el).forEach(b => b.classList.toggle('hidden', !!t && !b.dataset.txt.includes(t)));
    $$('[data-g]', el).forEach(g => { let n = g.nextElementSibling, vis = false; while (n && !n.hasAttribute('data-g')) { if (!n.classList.contains('hidden')) vis = true; n = n.nextElementSibling; } g.classList.toggle('hidden', !vis); });
  };
  q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const f = $('.tp-i:not(.hidden)', el); if (f) marcar(Number(f.dataset.sv)); } };
}

// ---------- ecrã de consulta (uma marcação) ----------
route('consulta', async (view, [id]) => {
  const m = await GET('marcacoes/' + id);
  const p = await GET(`pacientes/${m.paciente_id}/resumo`);
  const est = n => L().estados.find(e => e.nome === n);
  const concl = est('Concluída') || L().estados.find(e => e.categoria === 'REALIZADAS');
  const emCons = est('Em consulta');
  const fluxo = [est('Presente'), emCons, concl].filter(Boolean);
  const cat = id => L().estados.find(e => e.id === id)?.categoria || 'OUTRAS';
  // estado automático (a equipa pode sempre mudá-lo): 1.º "Feito" ou nota → Em consulta; só se ainda estiver pendente.
  // "Concluída" é o servidor que a põe, quando a consulta fica cobrada, oferecida ou sem cobrança com motivo.
  const mostrarEstado = alvo => {
    const bd = $('.badge.est', view); if (!bd) return; // já se saiu da consulta
    m.estado_id = alvo.id;
    bd.textContent = alvo.nome; bd.style.setProperty('--st', alvo.cor); bd.hidden = fluxo.some(e => e.id === alvo.id);
    $$('.steps [data-est]', view).forEach(b => { const on = Number(b.dataset.est) === alvo.id; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current'); });
  };
  const avancar = async alvo => {
    if (!alvo || alvo.id === m.estado_id || cat(m.estado_id) !== 'OUTRAS') return;
    try { await PUT('marcacoes/' + m.id, { estado_id: alvo.id, forcar: true }); } catch (e) { return toast(e.message, true); }
    mostrarEstado(alvo);
    toast(`Consulta passou a "${alvo.nome}"`);
  };
  const ocup = {};
  view.innerHTML = `<div class="consulta-head card">
      <div class="row">
        <a class="back btn ghost icon" href="#/agenda/${m.inicio.slice(0, 10)}" title="Voltar à agenda" aria-label="Voltar à agenda"><i data-ic="chevron-left"></i></a>
        ${p.foto ? `<img class="avatar" src="${esc(p.foto)}" alt="">` : `<div class="avatar">${esc(iniciais(p.nome))}</div>`}
        <div class="grow"><h1 style="margin:0"><a href="#/paciente/${p.id}" class="plain">${esc(p.nome)}</a></h1>
          <div class="muted small">Proc. <span class="num">${esc(p.numero)}</span>${p.data_nasc ? ` · ${idade(p.data_nasc)} anos` : ''}${p.telemovel ? ` · <span class="num">${esc(p.telemovel)}</span>` : ''}${p.entidade_nome ? ' · ' + esc(p.entidade_nome) : ''}</div></div>
        <div class="consulta-when"><div class="num bold">${fmtDate(m.inicio)} · ${fmtTime(m.inicio)}–${fmtTime(m.fim)}</div><div class="muted small">${esc(m.medico_nome)}${m.gabinete_nome ? ' · ' + esc(m.gabinete_nome) : ''}${m.servico_nome ? ' · ' + esc(m.servico_nome) : ''}</div></div>
      </div>
      <div class="row" style="margin-top:10px">
        <div class="steps">${fluxo.map(e => `<button class="${e.id === m.estado_id ? 'on' : ''}" data-est="${e.id}"${e.id === m.estado_id ? ' aria-current="step"' : ''}>${esc(e.nome)}</button>`).join('')}</div>
        <span class="badge est" style="--st:${esc(m.estado_cor)}" ${fluxo.some(e => e.id === m.estado_id) ? 'hidden' : ''}>${esc(m.estado_nome)}</span><!-- só quando o estado não é um dos três passos (senão repetia o passo aceso) -->
        <div class="spacer"></div>
        <button id="cs-edit">Editar marcação</button>
        <button id="cs-next">Marcar próxima</button>
      </div>
      ${alertasHtml(p)}
    </div>
    <div class="consulta-grid">
      <div class="consulta-main" id="cs-odonto"></div>
      <div class="consulta-side">
        <section class="card" id="cs-resumo"></section>
        <section class="card"><h2 class="h-card">Notas da consulta</h2><div id="cs-notas"></div>
          <textarea id="cs-nota" placeholder="O que foi feito, observações, indicações ao paciente…"></textarea>
          <div class="row end" style="margin-top:6px"><button id="cs-nota-add" data-save>Guardar nota</button></div></section>
      </div>
    </div>`;
  $$('.steps [data-est]', view).forEach(b => b.onclick = async () => {
    try { await PUT('marcacoes/' + m.id, { estado_id: Number(b.dataset.est), forcar: true }); } catch (e) {
      // por cobrar: o médico fecha a parte clínica e segue; a pendência fica visível na receção (Início › Por cobrar)
      if (e.codigo !== 'por_cobrar') return toast(e.message, true);
      toast(e.message); return resumo();
    }
    toast('Estado atualizado'); mostrarEstado(L().estados.find(e => e.id === Number(b.dataset.est)));
  });
  $('#cs-edit').onclick = () => openMarcacao({ id: m.id });
  const resumo = async () => {
    const [trat, cob, chqs] = await Promise.all([GET(`pacientes/${p.id}/tratamentos`), GET(`consultas/${m.id}/cobranca`), chequesAtivos(p)]);
    const porCobrar = ['por_cobrar', 'sem_atos'].includes(cob.estado);
    const nesta = trat.filter(t => t.marcacao_id === m.id);
    const feito = nesta.filter(t => t.estado === 'realizado'), nec = trat.filter(t => t.estado === 'planeado');
    const hoje = nec.filter(t => t.marcacao_id === m.id), plano = nec.filter(t => t.marcacao_id !== m.id);
    const linha = (t, act2, oculta) => `<li class="${t.estado === 'planeado' ? 'is-nec' : 'is-feito'}${oculta ? ' hidden' : ''}"><span class="mark"></span><span class="grow">${esc(t.descricao)}${t.dente ? ` <span class="muted num">${esc(t.dente)}${t.faces ? ' ' + esc(t.faces) : ''}</span>` : ''} ${chequeMarca(t, chqs)}</span>
      ${t.estado !== 'realizado' ? '' : t.oferta_motivo && !t.documento_id ? '<span class="badge">Oferta</span>' : t.cheque_id ? `<span class="st st-${estadoTrat(t).k}">${estadoTrat(t).l}</span>` : estadoChip(t)}<span class="num">${eur(liqTrat(t))}${convPartes(t)}</span>${act2 || ''}</li>`;
    $('#cs-resumo').innerHTML = `${hoje.length ? `<h2 class="h-card">Previsto para esta consulta</h2><ul class="od-hist">${hoje.map(t => linha(t, ` <button class="sm" data-fazer="${t.id}">Feito</button>`)).join('')}</ul><div style="height:12px"></div>` : ''}
      <h2 class="h-card">Feito nesta consulta</h2>
      ${feito.length ? `<ul class="od-hist">${feito.map(t => linha(t, t.documento_id ? ` <a href="#" data-doc="${t.documento_id}" class="small" title="Ver documento">ver</a>` : '')).join('')}</ul>` : '<p class="muted small">Nada registado ainda. Selecione dentes no odontograma e carregue em "Feito".</p>'}
      <div class="row between" style="margin-top:8px"><span class="muted">Total feito</span><b class="ok num">${eur(feito.reduce((s, t) => s + liqTrat(t), 0))}</b></div>
      ${porCobrar ? `<button class="primary" id="cs-fat" style="width:100%;justify-content:center;margin-top:8px">Cobrar${cob.total ? ' ' + eur(cob.total) : ' a consulta'}</button>${cob.abate ? `<div class="small muted right">adiantamento abatido ${eur(cob.abate)} · a pagar ${eur(cob.a_pagar)}</div>` : ''}`
        : `<div class="row between" style="margin-top:8px"><span class="muted">Cobrança</span><span>${cobrancaChip({ cobranca: cob })}${cob.sem_cobranca ? ` <span class="muted small">${esc(cob.sem_cobranca)}</span>` : ''}${cob.documentos.map(d => ` <a href="#" data-doc="${d.id}" class="small num">${esc(d.numero)}</a>`).join('')}</span></div>`}
      <h2 class="h-card" style="margin-top:16px">Plano do paciente · por fazer</h2>
      ${plano.length ? `<ul class="od-hist" id="cs-plano">${plano.map((t, k) => linha(t, ` <button class="sm" data-fazer="${t.id}" title="Fazer nesta consulta">Feito</button><button class="sm" data-agc="${t.id}" title="${t.marcacao_inicio ? 'Agendado ' + fmtDT(t.marcacao_inicio) : 'Agendar consulta'}">${t.marcacao_inicio && t.marcacao_inicio >= isoDate() ? fmtDate(t.marcacao_inicio).slice(0, 5) : 'Agendar'}</button>`, k >= 5)).join('')}</ul>
        ${plano.length > 5 ? `<button class="sm ghost" id="cs-mais" aria-controls="cs-plano">Ver mais (${plano.length - 5})</button>` : ''}
        <div class="row between" style="margin-top:8px"><span class="muted">Por fazer</span><b class="danger num">${eur(plano.reduce((s, t) => s + liqTrat(t), 0))}</b></div>` : '<p class="muted small">Sem tratamentos por fazer.</p>'}
      <div class="row" style="margin-top:8px"><button class="sm" id="cs-orc" ${plano.length ? '' : 'disabled'}>Orçamento do plano</button>
        <button class="sm" id="cs-agtodos" ${plano.filter(t => !t.marcacao_inicio || t.marcacao_inicio < isoDate()).length ? '' : 'disabled'}>Agendar o que falta</button></div>`;
    const mais = $('#cs-mais'); if (mais) mais.onclick = () => { const ocultas = $$('#cs-plano li.hidden'); ocultas.forEach(l => l.classList.remove('hidden')); mais.remove(); $('button', ocultas[0])?.focus(); };
    const fat = $('#cs-fat');
    if (fat) fat.onclick = () => cobrarConsulta(m.id, { onDone: async () => { const n = await GET('marcacoes/' + m.id); mostrarEstado({ id: n.estado_id, nome: n.estado_nome, cor: n.estado_cor }); if ($('#cs-resumo')) refrescar(); } });
    $$('[data-doc]', view).forEach(x => x.onclick = e => { e.preventDefault(); verDocumento(Number(x.dataset.doc)); });
    const refrescar = () => Promise.all([odontograma($('#cs-odonto'), p, odOpts), resumo()]);
    chequeMarcasLigar($('#cs-resumo'), trat, chqs, () => $('#cs-odonto')._od?.pago, refrescar);
    $$('[data-fazer]', view).forEach(b => b.onclick = () => semDuplo(ocup, b, async () => {
      await act(() => PUT('t/tratamentos/' + b.dataset.fazer, { estado: 'realizado', data: isoDate(), marcacao_id: m.id, medico_id: m.medico_id }), 'Marcado como feito');
      clinicoRegistar($('#cs-odonto'), [b.dataset.fazer], byId(L().servicos, byId(trat, b.dataset.fazer)?.servico_id));
      await refrescar(); avancar(emCons);
    }));
    $$('[data-agc]', view).forEach(b => b.onclick = () => agendarTratamentos([plano.find(t => t.id === Number(b.dataset.agc))], p, refrescar));
    $('#cs-agtodos').onclick = () => agendarTratamentos(plano.filter(t => !t.marcacao_inicio || t.marcacao_inicio < isoDate()), p, refrescar);
    $('#cs-orc').onclick = () => editOrcamento(null, { paciente: p, linhas: plano.filter(t => !t.orcamento_id).map(t => ({ servico_id: t.servico_id, tratamento_id: t.id, descricao: t.descricao, dente: t.dente, qtd: 1, preco: t.preco, desconto_pct: t.desconto_pct, iva: t.iva, iva_id: t.iva_id })) });
    $('#cs-next').onclick = () => openMarcacao({ paciente: { id: p.id, nome: p.nome }, medico_id: meuMedico() || m.medico_id, servico_id: nec[0]?.servico_id });
  };
  const notas = async () => {
    const ns = (await GET(`pacientes/${p.id}/notas`)).filter(n => n.marcacao_id === m.id);
    $('#cs-notas').innerHTML = ns.map(n => `<div class="nota"><div class="muted small">${fmtDT(n.data)} · ${esc(n.medico_nome || n.user_nome || '')}</div>${esc(n.texto).replace(/\n/g, '<br>')}</div>`).join('');
  };
  notaModeloLigar($('#cs-nota'));
  $('#cs-nota-add').onclick = e => semDuplo(ocup, e.currentTarget, async () => {
    const texto = $('#cs-nota').value.trim(); if (!texto) return toast('Escreva a nota', true);
    await act(() => POST('notas', { paciente_id: p.id, texto, medico_id: m.medico_id, marcacao_id: m.id }), 'Nota guardada');
    $('#cs-nota').value = ''; $('#cs-nota')._nmLimpar?.(); App.dirty = false; await notas(); avancar(emCons);
  });
  const odOpts = { marcacao: m, onChange: resumo, onFeito: () => avancar(emCons) };
  await Promise.all([odontograma($('#cs-odonto'), p, odOpts), resumo(), notas()]);
});

// atalhos: tratamentos mais usados (cache por sessão)
const _freq = {};
async function servicosFrequentes(medicoId) {
  const k = medicoId || 0;
  if (!_freq[k]) _freq[k] = await GET('servicos-frequentes' + (medicoId ? '?medico_id=' + medicoId : '')).catch(() => []);
  return _freq[k];
}
function nomeCurto(n) {
  return String(n).replace(/\s*\([^)]*\)/g, '').replace(/^Restauração compósito/, 'Restauração').replace(/^Consulta de /, 'Consulta ').replace(/^Endodontia /, 'Endo ').trim();
}

// o médico marca por omissão para si próprio (só a receção marca com colegas que ainda não têm o paciente)
const meuMedico = () => App.user.perfil === 'medico' ? App.user.medico_id : null;

// agenda uma consulta para um ou mais tratamentos do plano e liga-os a essa marcação
function agendarTratamentos(lista, p, onDone) {
  lista = (lista || []).filter(Boolean);
  if (!lista.length) return toast('Nada para agendar', true);
  const lk = L();
  const dur = Math.max(15, lista.reduce((s, t) => s + (byId(lk.servicos, t.servico_id)?.duracao_min || 30), 0));
  const nota = lista.map(t => `${t.descricao}${t.dente ? ' (' + t.dente + ')' : ''}`).join('; ');
  openMarcacao({ paciente: { id: p.id, nome: p.nome }, medico_id: meuMedico() || lista[0].medico_id || p.medico_id, servico_id: lista[0].servico_id, duracao: Math.min(dur, 240), notas: nota,
    onSaved: async mk => {
      for (const t of lista) await PUT('t/tratamentos/' + t.id, { marcacao_id: mk.id });
      toast(`Agendado para ${fmtDT(mk.inicio)}`); onDone && onDone();
    } });
}
