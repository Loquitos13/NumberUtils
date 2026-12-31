'use strict';
/* Odontograma interativo reutilizável (ficha do paciente e ecrã de consulta).
   Vermelho = por fazer (planeado), azul = feito (realizado). Na interface os dois estados chamam-se sempre «Por fazer» e «Feito». */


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
    const partes = [d.ausente && 'ausente', nec.length && `por fazer (${nec.join(', ')})`, fei.length && `feito (${fei.join(', ')})`,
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
    .filter((x, k, a) => a.findIndex(y => y.id === x.id) === k).slice(0, 8);
  const svSel = byId(lk.servicos, st.serv);
  // ---- painel de registo, pela ordem em que se pensa: dente(s) → tratamento → fica por fazer ou foi feito hoje ----
  const facesStr = () => [...st.faces].join('');
  const alvoTxt = () => { const s = selList(); return s.length ? `dente${s.length > 1 ? 's' : ''} ${s.join(', ')}${st.faces.size ? ' · ' + facesStr() : ''}` : 'boca toda'; };
  // um ato feito só se desfaz por quem o deu como feito, no próprio dia (o servidor confirma); o administrador desfaz sempre
  const desfazivel = i => !i.documento_id && (i.estado === 'planeado' || App.user.perfil === 'admin' || (i.feito_por === App.user.id && String(i.feito_em || '').slice(0, 10) === isoDate()));
  const picker = `<div class="tp">
      ${atalhos.length ? `<div class="tp-chips" role="group" aria-label="Tratamentos mais usados">${atalhos.map(x => `<button type="button" class="chip ${st.serv === x.id ? 'on' : ''}" data-sv="${x.id}" aria-pressed="${st.serv === x.id}">${esc(nomeCurto(x.nome))}</button>`).join('')}</div>` : ''}
      <input id="od-q" type="search" placeholder="Procurar tratamento…" aria-label="Procurar tratamento" autocomplete="off">
      <div class="tp-list" id="tp-list">${Object.entries(grupos).map(([g, l]) => `<div class="tp-g" data-g>${esc(g)}</div>${l.map(x => `<button type="button" class="tp-i ${st.serv === x.id ? 'on' : ''}" data-sv="${x.id}" aria-pressed="${st.serv === x.id}" data-txt="${esc((x.nome + ' ' + (x.codigo || '')).toLowerCase())}"><span>${esc(x.nome)}</span><span class="num muted">${convPreco(p, x)}</span></button>`).join('')}`).join('')}</div>
    </div>`;
  // partes do painel que dependem da seleção (redesenhadas sem voltar ao servidor)
  const selHtml = () => { const s = selList();
    return s.length ? `<div class="od-target"><span><span class="muted">Dente${s.length > 1 ? 's' : ''}</span> <b class="num">${s.join(', ')}</b></span>
        <span class="faces" role="group" aria-label="Faces do dente"><span class="small muted">Faces</span>${Object.entries(FACES).map(([k, l]) => `<button type="button" class="face ${st.faces.has(k) ? 'on' : ''}" data-face="${k}" title="${l}" aria-label="${l}" aria-pressed="${st.faces.has(k)}">${k}</button>`).join('')}</span></div>${s.length === 1 ? `<button type="button" class="ghost sm" id="od-imgs">Imagens deste dente</button>` : ''}`
      : '<div class="od-target od-vazio"><span><b>Boca toda</b> <span class="muted">· nenhum dente selecionado</span></span><span class="small muted">Toque nos dentes para os escolher (um ou vários). Sem dente, o tratamento fica para a boca toda.</span></div>'; };
  // o que já existe nos dentes selecionados aparece logo: o que está por fazer pode passar a feito aqui mesmo
  const histHtml = () => { const s = selList(); if (!s.length) return '';
    const seen = new Set(); const hist = s.flatMap(n => S(n).items).filter(i => { const k = i.kind + i.id; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => (a.kind === 't' && a.estado === 'planeado' ? 0 : 1) - (b.kind === 't' && b.estado === 'planeado' ? 0 : 1));
    return !hist.length ? '' : `<h3 class="od-passo">${s.length > 1 ? 'Nestes dentes' : 'Neste dente'}</h3>${`<ul class="od-hist">${hist.map(i => i.kind === 'c'
      ? `<li><span class="dot" style="background:${COND[i.condicao]?.c}"></span><span class="grow">${esc(COND[i.condicao]?.l || i.condicao)} <span class="muted">${esc(i.dente)}${i.faces ? ' ' + esc(i.faces) : ''}</span><br><span class="muted small">${fmtDate(i.data)}</span></span>
         <button class="ghost sm icon" data-dc="${i.id}" title="Eliminar" aria-label="Eliminar"><i data-ic="trash"></i></button></li>`
      : `<li class="${i.estado === 'planeado' ? 'is-nec' : 'is-feito'}"><span class="mark"></span><span class="grow">${esc(i.descricao)} <span class="muted">${esc(i.dente)}${i.faces ? ' ' + esc(i.faces) : ''}</span><br><span class="muted small">${i.estado === 'planeado' ? 'Por fazer' : 'Feito'} · ${fmtDate(i.data)}</span></span>
         ${chequeMarca(i, chqs)}${i.estado === 'planeado' ? `<button class="sm" data-done="${i.id}">Feito hoje</button><button class="sm" data-ag="${i.id}" aria-label="${i.marcacao_inicio ? 'Agendado ' + fmtDT(i.marcacao_inicio) : 'Agendar'}">${i.marcacao_inicio && i.marcacao_inicio >= isoDate() ? fmtDate(i.marcacao_inicio).slice(0, 5) : 'Agendar'}</button>` : ''}${desfazivel(i) ? `<button class="ghost sm icon" data-dt="${i.id}" title="Eliminar" aria-label="Eliminar"><i data-ic="trash"></i></button>` : ''}</li>`).join('')}</ul>`}`; };
  // a frase do que vai ser registado: está sempre à vista, por cima dos dois botões
  const fraseHtml = () => { const sv = byId(lk.servicos, st.serv), s = selList();
    if (!sv) return `<span class="muted">${s.length ? `${alvoTxt().replace(/^d/, 'D')}: escolha o tratamento` : 'Escolha o dente e o tratamento'}</span>`;
    const n = sv.por_dente && s.length > 1 ? s.length : 1;
    return `<span class="od-frase"><b>${esc(sv.nome)}</b> · ${esc(alvoTxt())}</span><span class="num">${n > 1 ? `<span class="muted">${n} ×</span> ` : ''}${convPreco(p, sv, true)}</span>`; };
  const ultimoHtml = () => { const u = st.ultimo; if (!u) return '';
    return u.desfeito ? `<span class="grow muted">Desfeito: ${esc(u.txt)}</span>`
      : `<span class="mark ${u.estado === 'planeado' ? 'is-nec' : 'is-feito'}"></span><span class="grow">${esc(u.txt)}${u.aviso ? `<br><span class="danger small">${esc(u.aviso)}</span>` : ''}</span><button type="button" class="sm" id="od-undo">Desfazer</button>`; };

  el.innerHTML = `<div class="od-wrap">
    <section class="card od-chart">
      <div class="row between"><h2 class="h-card" style="margin:0">Odontograma</h2>
        <span class="row"><span class="small muted" id="od-ver">Ver:</span><span class="seg" role="group" aria-labelledby="od-ver">${[['tudo', 'Tudo'], ['nec', 'Por fazer'], ['feito', 'Feitos'], ...(m ? [['consulta', 'Esta consulta']] : [])].map(([k, l]) => `<button type="button" data-filtro="${k}" class="${filtro === k ? 'on' : ''}" aria-pressed="${filtro === k}">${l}</button>`).join('')}</span>
        <label class="check small"><input type="checkbox" id="od-dec" ${st.dec ? 'checked' : ''}> Decídua</label>
        <button class="sm ghost" id="od-clear" ${st.sel.size ? '' : 'style="visibility:hidden"'}>Limpar seleção</button></span></div>
      <div class="odonto">${arc(Q_UP)}${st.dec ? arc(D_UP) + '<div class="midline"></div>' + arc(D_LO, true) : '<div class="midline"></div>'}${arc(Q_LO, true)}</div>
      <div class="odonto-legend"><span style="--c:${COR_NEC}">Por fazer</span><span style="--c:${COR_FEITO}">Feito ou já existente</span>
        </div>
      <p class="muted small center" style="margin:4px 0 0">Toque nos dentes para os escolher; toque numa face da vista de cima para a marcar. No teclado: setas e Enter.</p>
      <p class="od-credito">Modelos dentários: <a href="img/dentes/LICENCA.txt" target="_blank" rel="noopener">BodyParts3D © DBCLS, CC BY 4.0</a></p>
    </section>
    <section class="card od-panel" aria-label="Registar tratamento">
      <div id="od-selinfo">${selHtml()}</div>
      <div id="od-histbox">${histHtml()}</div>
      <h3 class="od-passo" id="od-passo-t">Tratamento</h3>
      ${picker}
      <details class="od-more"><summary>Registar condição do dente</summary>
        <div class="row" style="margin-top:6px">${sel('cond', optsArr(CONDICOES.map(([k, l]) => [k, l])), 'id="od-cond" aria-label="Condição do dente" style="flex:1"')}<button id="od-addc" ${st.sel.size ? '' : 'disabled'}>Registar</button></div></details>
      <div class="od-foot">
        <div class="od-pend"></div>
        <div class="od-ultimo" id="od-ultimo" role="status" ${st.ultimo ? '' : 'hidden'}>${ultimoHtml()}</div>
        ${pagoPorHtml(chqs, st.pago)}
        <div class="tp-sel" id="tp-sel" aria-live="polite">${fraseHtml()}</div>
        <div class="od-actions${svSel ? '' : ' espera'}" id="od-actions">
          <button class="nec" id="od-nec">Por fazer</button>
          <button class="primary" id="od-feito">Feito hoje</button>
        </div>
      </div>
    </section></div>`;

  const redraw = async () => { await odontograma(el, p, opts); opts.onChange && opts.onChange(); };
  clinicoPendentes(el, p, m, trat, redraw);
  $('#od-dec', el).onchange = e => { st.dec = e.target.checked; odontograma(el, p, opts); };
  $$('[data-filtro]', el).forEach(b => b.onclick = () => { st.filtro = b.dataset.filtro; odontograma(el, p, opts); });
  $$('[data-pago]', el).forEach(b => b.onclick = () => { st.pago = Number(b.dataset.pago) || null;
    $$('[data-pago]', el).forEach(x => { const on = (Number(x.dataset.pago) || null) === st.pago; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); }); });
  // desfazer o último registo: o que se criou apaga-se; o que veio do plano volta a ficar por fazer, como estava
  const undo = $('#od-undo', el);
  if (undo) undo.onclick = () => semDuplo(st, undo, async () => { const u = st.ultimo; let falhou = false;
    await act(async () => { for (const id of u.ids) u.repor ? await PUT('t/tratamentos/' + id, u.repor[id]) : await DEL('t/tratamentos/' + id); }).catch(() => { falhou = true; });
    if (!falhou) st.ultimo = { txt: u.txt.replace(/ · (por fazer|feito hoje)( · pelo cheque.*)?$/, ''), desfeito: true };
    await redraw();
  });
  const frase = () => { $('#tp-sel', el).innerHTML = fraseHtml(); $('#od-actions', el).classList.toggle('espera', !byId(lk.servicos, st.serv)); };
  const bindSel = () => {
    chequeMarcasLigar($('#od-histbox', el), trat, chqs, () => st.pago, redraw);
    if ($('#od-imgs', el)) $('#od-imgs', el).onclick = () => imagensDoDente(p, selList()[0]);
    $$('[data-face]', el).forEach(b => b.onclick = () => { const f = b.dataset.face; st.faces.has(f) ? st.faces.delete(f) : st.faces.add(f); b.classList.toggle('on'); b.setAttribute('aria-pressed', st.faces.has(f)); frase(); });
    $$('[data-dc]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar esta condição do dente?', 'Eliminar', true)) { await act(() => DEL('t/dentes_condicoes/' + b.dataset.dc)); redraw(); } });
    $$('[data-dt]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar este tratamento?', 'Eliminar', true)) { await act(() => DEL('t/tratamentos/' + b.dataset.dt)); redraw(); } });
    $$('[data-ag]', el).forEach(b => b.onclick = () => agendarTratamentos([trat.find(t => t.id === Number(b.dataset.ag))], p, redraw));
    $$('[data-done]', el).forEach(b => b.onclick = () => semDuplo(st, b, async () => {
      const t = byId(trat, b.dataset.done);
      await act(() => PUT('t/tratamentos/' + t.id, { estado: 'realizado', data: isoDate(), ...(m ? { marcacao_id: m.id, medico_id: m.medico_id } : {}) }));
      await odontoFeitoDoPlano(el, t); st.sel.clear(); st.faces.clear();
      await redraw(); opts.onFeito && opts.onFeito();
    }));
  };
  // mudar a seleção só mexe nos dentes e no painel: o foco fica no dente e não há pedidos ao servidor
  const selMudou = () => {
    $$('.tooth', el).forEach(t => { const on = st.sel.has(t.dataset.n); t.classList.toggle('sel', on); t.setAttribute('aria-pressed', on); });
    $('#od-selinfo', el).innerHTML = selHtml(); $('#od-histbox', el).innerHTML = histHtml(); hydrateIcons($('#od-histbox', el)); frase();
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
  // um só ponto de paragem do Tab (roving tabindex): ←/→ no arco, ↑/↓ muda de arco, Home/End no arco; uma letra começa logo a procurar o tratamento
  const dentes = $$('.tooth', el), arcos = $$('.odonto .arc', el).map(a => $$('.tooth', a));
  (dentes.find(t => t.dataset.n === st.foco) || dentes.find(t => st.sel.has(t.dataset.n)) || dentes[0]).tabIndex = 0;
  const cx = t => { const r = t.getBoundingClientRect(); return r.left + r.width / 2; };
  dentes.forEach(t => { t.onclick = e => toque(t, e);
    t.onfocus = () => { if (t.tabIndex) { dentes.forEach(x => { x.tabIndex = -1; }); t.tabIndex = 0; } st.foco = t.dataset.n; };
    t.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toque(t); return; }
      if (e.key.length === 1 && /\p{L}/u.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { $('#od-q', el).focus(); return; } // a letra já cai na pesquisa
      const a = arcos.findIndex(l => l.includes(t)), l = arcos[a], i = l.indexOf(t);
      const outro = arcos[a + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] || 0)];
      const alvo = { ArrowRight: l[i + 1], ArrowLeft: l[i - 1], Home: l[0], End: l.at(-1) }[e.key]
        || (/^Arrow(Up|Down)$/.test(e.key) && outro && outro !== l && outro.reduce((b, c) => Math.abs(cx(c) - cx(t)) < Math.abs(cx(b) - cx(t)) ? c : b));
      if (/^(Arrow|Home$|End$)/.test(e.key)) e.preventDefault();
      if (alvo) alvo.focus();
    }; });
  const add = (estado, b, teclado) => semDuplo(st, b, async () => {
    const sv = byId(lk.servicos, st.serv);
    if (!sv) { toast('Falta escolher o tratamento', true); $('#od-q', el)?.focus(); return; }
    const ent = byId(lk.entidades, p.entidade_id); const s = selList();
    const base = { paciente_id: p.id, medico_id: m?.medico_id || App.user.medico_id || p.medico_id || null, servico_id: sv.id, descricao: sv.nome,
      faces: s.length ? facesStr() : '', estado, data: isoDate(), preco: sv.preco, iva: sv.iva, iva_id: sv.iva_id, desconto_pct: ent?.desconto_pct || 0, marcacao_id: estado === 'realizado' ? (m?.id || null) : null };
    const alvos = s.length ? (sv.por_dente ? s.map(d => [d]) : [s]) : [[]];
    // um registo leva no máximo 7 dentes (20 caracteres): com mais, a cobrança dessa consulta deixava de abrir
    if (alvos.some(d => d.join(',').length > 20)) { toast(`«${sv.nome}» fica num só registo, que leva no máximo 7 dentes. Escolha até 7 dentes, ou limpe a seleção para registar sem dentes.`, true); return; }
    const chq = byId(chqs, st.pago), ids = [];
    let recusa = '', falhou = false;
    await act(async () => {
      for (const d of alvos) ids.push((await POST('t/tratamentos', { ...base, dente: d.join(',') || null })).id);
      // pelo cheque: a ligação é a de sempre (cheques/:id/atos). Se for recusada, o ato fica registado, por conta do paciente, e diz-se porquê
      if (chq) await POST(`cheques/${chq.id}/atos`, { ligar: ids }).catch(e => { recusa = e.message; });
    }).catch(() => { falhou = true; });
    if (recusa) toast(`O ato ficou registado, mas não foi para o cheque: ${recusa}`, true);
    // a confirmação fica no painel, com "Desfazer" ao lado (o aviso que desaparece sozinho tapava a lista)
    if (ids.length) st.ultimo = { ids, estado, txt: `${sv.nome} · ${alvoTxt()} · ${estado === 'planeado' ? 'por fazer' : 'feito hoje'}${chq && !recusa ? ` · pelo cheque n.º ${chq.numero}` : ''}` };
    if (!falhou && estado === 'realizado') { clinicoRegistar(el, ids, sv); st.ultimo.aviso = await odontoConsentimento(p.id, sv.id); }
    // o registo fecha a frase: a seguir começa-se do zero (senão o toque seguinte juntava o dente novo ao anterior)
    if (!falhou) { st.sel.clear(); st.faces.clear(); st.serv = null; }
    await redraw();
    if (teclado) $('.tooth[tabindex="0"]', el)?.focus();
    if (!falhou && estado === 'realizado' && opts.onFeito) opts.onFeito();
  });
  $('#od-nec', el).onclick = e => add('planeado', e.currentTarget, e.detail === 0);
  $('#od-feito', el).onclick = e => add('realizado', e.currentTarget, e.detail === 0);
  $('#od-addc', el).onclick = e => semDuplo(st, e.currentTarget, async () => {
    await act(async () => { for (const d of selList()) await POST('t/dentes_condicoes', { paciente_id: p.id, dente: d, condicao: $('#od-cond', el).value, faces: facesStr(), data: isoDate() }); }, 'Condição registada');
    await redraw();
  });
  // tratamento: escolher (voltar a tocar no mesmo tira-o), pesquisar
  const marcar = id => { st.serv = st.serv === id ? null : id;
    $$('[data-sv]', el).forEach(b => { const on = Number(b.dataset.sv) === st.serv; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    frase(); };
  $$('[data-sv]', el).forEach(b => { b.onclick = () => marcar(Number(b.dataset.sv)); });
  const q = $('#od-q', el);
  q.oninput = () => {
    const t = q.value.trim().toLowerCase();
    $$('.tp-i', el).forEach(b => b.classList.toggle('hidden', !!t && !b.dataset.txt.includes(t)));
    $$('[data-g]', el).forEach(g => { let n = g.nextElementSibling, vis = false; while (n && !n.hasAttribute('data-g')) { if (!n.classList.contains('hidden')) vis = true; n = n.nextElementSibling; } g.classList.toggle('hidden', !vis); });
  };
  // Enter na pesquisa escolhe o primeiro e leva o foco a "Feito hoje": dente, letras, Enter, Enter
  q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const f = $('.tp-i:not(.hidden)', el); if (f) { if (st.serv !== Number(f.dataset.sv)) marcar(Number(f.dataset.sv)); $('#od-feito', el).focus(); } } };
}
// um ato do plano dado como feito (no painel ou na lista da consulta): fica como último registo, e "Desfazer" repõe-no como estava
// consentimento que o tipo de tratamento pede e o paciente ainda não assinou: avisa na linha do último registo, sem bloquear
async function odontoConsentimento(pid, servicoId) {
  const r = servicoId ? await GET(`consentimentos?paciente_id=${pid}`).catch(() => null) : null;
  const f = r?.avisos?.em_falta?.find(x => x.servico_ids.includes(Number(servicoId)));
  return f ? `Falta assinar «${f.titulo}». Peça a assinatura em Documentos.` : '';
}
async function odontoFeitoDoPlano(el, t) {
  if (!el?._od || !t) return;
  el._od.ultimo = { ids: [t.id], estado: 'realizado', txt: `${t.descricao}${t.dente ? ` · dente${/[, ]/.test(t.dente) ? 's' : ''} ${t.dente}${t.faces ? ' · ' + t.faces : ''}` : ''} · feito hoje`,
    repor: { [t.id]: { estado: 'planeado', data: t.data, marcacao_id: t.marcacao_id, medico_id: t.medico_id } } };
  clinicoRegistar(el, [t.id], byId(L().servicos, t.servico_id));
  el._od.ultimo.aviso = await odontoConsentimento(t.paciente_id, t.servico_id);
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
    const proposta = (cob.linhas || []).find(l => l.proposta); // consulta ainda sem atos: o valor do botão "Cobrar" é o do serviço marcado
    const nesta = trat.filter(t => t.marcacao_id === m.id);
    const feito = nesta.filter(t => t.estado === 'realizado'), nec = trat.filter(t => t.estado === 'planeado');
    const hoje = nec.filter(t => t.marcacao_id === m.id), plano = nec.filter(t => t.marcacao_id !== m.id);
    const linha = (t, act2, oculta) => `<li class="${t.estado === 'planeado' ? 'is-nec' : 'is-feito'}${oculta ? ' hidden' : ''}"><span class="mark"></span><span class="grow">${esc(t.descricao)}${t.dente ? ` <span class="muted num">${esc(t.dente)}${t.faces ? ' ' + esc(t.faces) : ''}</span>` : ''} ${chequeMarca(t, chqs)}</span>
      ${t.estado !== 'realizado' ? '' : t.oferta_motivo && !t.documento_id ? '<span class="badge">Oferta</span>' : t.cheque_id ? `<span class="st st-${estadoTrat(t).k}">${estadoTrat(t).l}</span>` : estadoChip(t)}<span class="num">${eur(liqTrat(t))}${convPartes(t)}</span>${act2 || ''}</li>`;
    $('#cs-resumo').innerHTML = `${hoje.length ? `<h2 class="h-card">Previsto para esta consulta</h2><ul class="od-hist">${hoje.map(t => linha(t, ` <button class="sm" data-fazer="${t.id}">Feito hoje</button>`)).join('')}</ul><div style="height:12px"></div>` : ''}
      <h2 class="h-card">Feito nesta consulta</h2>
      ${feito.length ? `<ul class="od-hist">${feito.map(t => linha(t, t.documento_id ? ` <a href="#" data-doc="${t.documento_id}" class="small" title="Ver documento">ver</a>` : '')).join('')}</ul>
        <div class="row between" style="margin-top:8px"><span class="muted">Total feito</span><b class="ok num">${eur(feito.reduce((s, t) => s + liqTrat(t), 0))}</b></div>`
        : `<p class="muted small" style="margin:0">Ainda nada. No odontograma: dente, tratamento, «Feito hoje».</p>${porCobrar && proposta ? `<p class="small cs-proposta">Sem atos registados, a cobrança propõe o que estava marcado: <b>${esc(proposta.descricao)}</b> <span class="num">${eur(proposta.total)}</span>.</p>` : ''}`}
      ${porCobrar ? `<button class="primary" id="cs-fat" style="width:100%;justify-content:center;margin-top:8px">Cobrar${cob.total ? ' ' + eur(cob.total) : ' a consulta'}</button>${cob.abate ? `<div class="small muted right">adiantamento abatido ${eur(cob.abate)} · a pagar ${eur(cob.a_pagar)}</div>` : ''}`
        : `<div class="row between" style="margin-top:8px"><span class="muted">Cobrança</span><span>${cobrancaChip({ cobranca: cob })}${cob.sem_cobranca ? ` <span class="muted small">${esc(cob.sem_cobranca)}</span>` : ''}${cob.documentos.map(d => ` <a href="#" data-doc="${d.id}" class="small num">${esc(d.numero)}</a>`).join('')}</span></div>`}
      <h2 class="h-card" style="margin-top:16px">Plano do paciente · por fazer</h2>
      ${plano.length ? `<ul class="od-hist" id="cs-plano">${plano.map((t, k) => linha(t, ` <button class="sm" data-fazer="${t.id}">Feito hoje</button><button class="sm" data-agc="${t.id}" aria-label="${t.marcacao_inicio ? 'Agendado ' + fmtDT(t.marcacao_inicio) : 'Agendar consulta'}">${t.marcacao_inicio && t.marcacao_inicio >= isoDate() ? fmtDate(t.marcacao_inicio).slice(0, 5) : 'Agendar'}</button>`, k >= 5)).join('')}</ul>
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
      await act(() => PUT('t/tratamentos/' + b.dataset.fazer, { estado: 'realizado', data: isoDate(), marcacao_id: m.id, medico_id: m.medico_id }));
      await odontoFeitoDoPlano($('#cs-odonto'), byId(trat, b.dataset.fazer)); // fica como último registo no painel, com "Desfazer"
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
