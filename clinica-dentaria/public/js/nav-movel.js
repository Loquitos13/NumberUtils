'use strict';
/* Telemóvel (≤ 700 px): barra inferior com os 4 destinos do perfil + «Mais» (folha com o resto do menu),
   tabelas largas em fichas e filtros recolhidos num botão. Acima de 700 px este ficheiro não muda nada no ecrã:
   a barra e a folha existem no documento mas o CSS só as mostra em ecrã estreito. */
(() => {
  const MQ = Aparencia.media('(max-width: 700px)');
  // os 4 destinos da barra, por perfil (o resto do menu fica em «Mais», pela ordem do menu lateral)
  const BARRA = {
    admin: ['inicio', 'agenda', 'pacientes', 'comercial'],
    rececao: ['inicio', 'agenda', 'pacientes', 'comercial'],
    medico: ['inicio', 'agenda', 'pacientes', 'proteses'],
    assistente: ['inicio', 'agenda', 'pacientes', 'stocks'],
  };
  const IC_MENU = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  const nav = $('#nav'), app = $('#app');
  if (!nav || !app) return;

  const barra = document.createElement('nav');
  barra.id = 'nav-movel'; barra.setAttribute('aria-label', 'Menu principal');
  const folha = document.createElement('div');
  folha.id = 'nm-folha'; folha.hidden = true;
  folha.innerHTML = `<div class="nm-painel" role="dialog" aria-modal="true" aria-labelledby="nm-tit">
    <div class="nm-cab"><h2 id="nm-tit">Menu</h2><button type="button" class="ghost icon" id="nm-fechar" aria-label="Fechar o menu"><i data-ic="x"></i></button></div>
    <div class="nm-lista"></div>
    <div class="nm-conta"><div class="nm-quem"></div>
      <button type="button" data-nm="btn-new-pac"><i data-ic="plus"></i>Novo paciente</button>
      <button type="button" data-nm="btn-aparencia"><i data-ic="olho"></i>Acessibilidade</button>
      <button type="button" data-nm="btn-pass"><i data-ic="key"></i>Palavra-passe e dois passos</button>
      <button type="button" data-nm="btn-logout"><i data-ic="logout"></i>Sair</button></div></div>`;
  app.append(barra, folha); // dentro de #app: o último filho de <body> continua a ser o modal aberto (core.js conta com isso)

  // ---------- barra e folha: espelho do menu lateral ----------
  let assin = '';
  function desenhar() {
    const perfil = (App.user && App.user.perfil) || '';
    const itens = []; let grupo = 0;
    for (const el of nav.children) {
      if (!el.matches('a')) { grupo++; continue; }
      const svg = $('svg', el), n = $('.cm-n', el), lbl = $('.lbl', el);
      itens.push({ r: el.dataset.r, href: el.getAttribute('href'), rot: lbl ? lbl.textContent : el.textContent.trim(), ic: svg ? svg.outerHTML : '', ativo: el.classList.contains('active'), n: n && !n.hidden ? n.textContent.trim() : '', grupo });
    }
    const a = JSON.stringify([perfil, itens]);
    if (a === assin) return; assin = a;
    const quer = (BARRA[perfil] || BARRA.rececao).filter(r => itens.some(i => i.r === r));
    for (const i of itens) if (quer.length < 4 && !quer.includes(i.r)) quer.push(i.r); // perfil sem um dos destinos: entra o seguinte do menu
    const naBarra = quer.map(r => itens.find(i => i.r === r)), resto = itens.filter(i => !quer.includes(i.r));
    const conta = i => i.n ? `<b class="nm-n" aria-hidden="true">${esc(i.n)}</b><span class="sr-only"> (${esc(i.n)} por fazer)</span>` : '';
    const aberta = !folha.hidden;
    barra.innerHTML = naBarra.map(i => `<a href="${esc(i.href)}" data-r="${esc(i.r)}" class="${i.ativo ? 'active' : ''}"${i.ativo ? ' aria-current="page"' : ''}><span class="nm-ic">${i.ic}${conta(i)}</span><span class="nm-rot">${esc(i.rot)}</span></a>`).join('')
      + `<button type="button" id="nm-mais" class="${resto.some(i => i.ativo) ? 'active' : ''}" aria-haspopup="dialog" aria-expanded="${aberta}" aria-controls="nm-folha"><span class="nm-ic">${IC_MENU}</span><span class="nm-rot">Mais</span></button>`;
    $('.nm-lista', folha).innerHTML = resto.map((i, k) => `${k && resto[k - 1].grupo !== i.grupo ? '<div class="nm-sep" role="separator"></div>' : ''}<a href="${esc(i.href)}" data-r="${esc(i.r)}" class="${i.ativo ? 'active' : ''}"${i.ativo ? ' aria-current="page"' : ''}>${i.ic}<span>${esc(i.rot)}</span>${conta(i)}</a>`).join('');
    $('.nm-quem', folha).textContent = $('#user-name') ? $('#user-name').textContent : '';
  }
  let pend = 0;
  new MutationObserver(() => { if (!pend) pend = requestAnimationFrame(() => { pend = 0; desenhar(); }); })
    .observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'], characterData: true });

  // ---------- folha «Mais»: prende o foco, fecha com Esc, toque fora, ao navegar e ao alargar o ecrã ----------
  const focaveis = () => $$('a[href], button:not([disabled])', folha).filter(e => e.getClientRects().length);
  function tecla(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(); return; }
    if (e.key !== 'Tab') return;
    const f = focaveis(); if (!f.length) return;
    const a = document.activeElement, prim = f[0], ult = f[f.length - 1];
    if (!folha.contains(a)) { e.preventDefault(); prim.focus(); }
    else if (e.shiftKey && a === prim) { e.preventDefault(); ult.focus(); }
    else if (!e.shiftKey && a === ult) { e.preventDefault(); prim.focus(); }
  }
  function abrir() {
    if (!folha.hidden) return;
    folha.hidden = false; const b = $('#nm-mais'); if (b) b.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', tecla, true);
    (focaveis().find(e => e.matches('.active')) || $('.nm-lista a', folha) || $('#nm-fechar')).focus();
  }
  function fechar(devolveFoco = true) {
    if (folha.hidden) return;
    folha.hidden = true; document.removeEventListener('keydown', tecla, true);
    const b = $('#nm-mais'); if (b) { b.setAttribute('aria-expanded', 'false'); if (devolveFoco) b.focus(); }
  }
  barra.addEventListener('click', e => { if (e.target.closest('#nm-mais')) (folha.hidden ? abrir : fechar)(); });
  folha.addEventListener('click', e => {
    if (e.target === folha || e.target.closest('#nm-fechar')) return fechar();
    const b = e.target.closest('[data-nm]');
    if (b) { fechar(); const alvo = document.getElementById(b.dataset.nm); if (alvo) alvo.click(); return; } // os botões de sempre (topo e menu lateral) fazem o trabalho
    if (e.target.closest('a[href]')) fechar(false);
  });
  window.addEventListener('hashchange', () => fechar(false));
  MQ.addEventListener('change', () => { if (!MQ.matches) fechar(false); cartoes(); });

  // ---------- tabelas largas em fichas + filtros recolhidos (só em ecrã estreito) ----------
  // A tabela que não cabe passa a uma ficha por linha: o CSS mostra cada célula com o título da coluna (data-rot) à frente.
  const TITULAR = /^(paciente|cliente|nome|produto|artigo|contacto|entidade|descrição|designação|campanha|fornecedor|utilizador|tratamento|serviço|destinatário|para)$/i;
  const FORA = '.fichas-sm, #cm-res, .perio, .od-wrap, .cal, #print-area'; // já têm a sua própria disposição estreita
  function emFichas(t) {
    if (t.closest(FORA) || !t.tHead || !t.tHead.rows[0] || !t.tBodies[0] || !t.tBodies[0].rows.length) return;
    const caixa = t.parentElement, ths = [...t.tHead.rows[0].cells], modal = !!t.closest('.modal');
    if (!t.dataset.nm) {
      const rotulos = ths.filter(th => !$('.sr-only', th) && th.textContent.trim()).length;
      if (t.offsetWidth <= caixa.clientWidth + 1 && caixa.scrollWidth <= caixa.clientWidth + 1 && rotulos < (modal ? 7 : 6)) return; // cabe e tem poucas colunas: fica tabela
      if (ths.some(th => th.colSpan > 1) || [...t.tBodies[0].rows].some(r => r.cells.length !== ths.length && r.cells.length > 1)) return; // tabelas com células fundidas ficam como estão
      t.dataset.nm = '1'; t.classList.add('nm-fichas'); caixa.classList.add('nm-fichas-caixa');
    }
    const rot = ths.map(th => ($('.sr-only', th) ? '' : th.textContent.trim()));
    let tit = rot.findIndex(r => TITULAR.test(r)); if (tit < 0) tit = rot.findIndex(r => r); if (tit < 0) tit = 0;
    for (const sec of [...t.tBodies, ...(t.tFoot ? [t.tFoot] : [])]) for (const tr of sec.rows) {
      if (tr.dataset.nm || tr.cells.length !== ths.length) continue; // as linhas acrescentadas depois (editor de linhas) são marcadas na passagem seguinte
      tr.dataset.nm = '1';
      [...tr.cells].forEach((td, i) => {
        const campo = td.querySelector(':scope > input:not([type=checkbox]):not([type=radio]), :scope > select, :scope > textarea, :scope > .ac > input');
        if (i === tit && sec !== t.tFoot) td.classList.add('nm-tit');
        if (campo && rot[i]) { // campo editável: o título fica por cima; estreito se a coluna era estreita ou é um número
          const lw = parseInt(ths[i].style.width, 10), estreito = ths[i].style.width.endsWith('px') ? lw <= 90 : campo.type === 'number';
          td.classList.add('nm-campo'); if (estreito) td.classList.add('nm-curto'); td.dataset.rot = rot[i];
        } else if (i === tit && sec !== t.tFoot) { /* o titular não leva rótulo */ }
        else if (!rot[i]) td.classList.add(td.querySelector('button, a.btn, details, select') ? 'nm-acoes' : td.querySelector('input[type=checkbox]') ? 'nm-sel' : 'nm-solto');
        else td.dataset.rot = rot[i];
        if (!modal && !td.textContent.trim() && !td.querySelector('button, a, input, select, img, svg, details')) td.classList.add('nm-vazio'); // numa janela a célula pode encher-se depois (totais)
      });
    }
  }
  // Filtros: uma linha com dois ou mais campos de escolha antes de uma lista recolhe num botão «Filtros», que diz o que está escolhido.
  // A caixa de pesquisa não recolhe: fica à vista, ao lado do botão.
  const campoDe = c => c.matches('input, select') ? c : c.querySelector('input, select');
  const ePesquisa = c => { const e = campoDe(c); return !!e && e.matches('input') && ['text', 'search', ''].includes(e.getAttribute('type') || ''); };
  const dataCurta = v => v ? v.slice(8, 10) + '/' + v.slice(5, 7) + (v.slice(0, 4) === String(new Date().getFullYear()) ? '' : '/' + v.slice(2, 4)) : '';
  function resumo(campos) {
    const datas = [], outros = [];
    for (const c of campos) { const e = campoDe(c); if (!e) continue;
      if (e.type === 'date' || e.type === 'month') { if (e.value) datas.push(e.type === 'month' ? e.value.slice(5, 7) + '/' + e.value.slice(0, 4) : dataCurta(e.value)); }
      else if (e.matches('select')) { if (e.selectedIndex > 0) outros.push(e.options[e.selectedIndex].textContent.trim()); }
      else if (e.type === 'checkbox') { if (e.checked) outros.push((c.textContent || '').trim()); }
      else if (e.value) outros.push(e.value); }
    return [datas.join(' a '), ...outros].filter(Boolean).join(' · ');
  }
  function recolher(linha) {
    if (linha.dataset.nm || linha.closest('form, .modal, .nm-filtros, details, .nm-filtros-topo')) return;
    const filhos = [...linha.children].filter(c => c.matches('.field, input, select') && campoDe(c));
    const campos = filhos.filter(c => !ePesquisa(c));
    if (campos.length < 2 || linha.querySelector('textarea, button.primary')) return;
    linha.dataset.nm = '1';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'nm-filtros-b'; b.setAttribute('aria-expanded', 'false');
    const id = linha.id || (linha.id = 'nm-f' + Math.random().toString(36).slice(2, 7)); b.setAttribute('aria-controls', id);
    const rotulo = () => { const r = resumo(campos); b.innerHTML = `<span>Filtros</span>${r ? `<span class="nm-f-val">${esc(r)}</span>` : ''}`; };
    rotulo(); linha.addEventListener('change', rotulo);
    b.onclick = () => { const ab = linha.classList.toggle('nm-aberto'); b.setAttribute('aria-expanded', String(ab)); };
    linha.classList.add('nm-filtros');
    // o que não recolhe (pesquisa, Exportar, contagens) fica à vista, na linha do botão
    const cx = document.createElement('div'); cx.className = 'nm-filtros-topo'; linha.before(cx);
    cx.append(...filhos.filter(ePesquisa), b, ...[...linha.children].filter(c => !filhos.includes(c) && !c.matches('.spacer')));
  }
  // Grelhas que têm mesmo de deslizar para o lado (agenda com vários médicos, odontograma, periodontograma): diz-se por escrito.
  function dica(el) {
    const larga = el.scrollWidth > el.clientWidth + 8, ant = el.previousElementSibling, d = ant && ant.matches('.nm-dica') ? ant : null;
    if (larga && !d) { const n = document.createElement('div'); n.className = 'nm-dica'; n.setAttribute('aria-hidden', 'true'); n.textContent = 'Deslize para o lado para ver o resto'; el.before(n); }
    else if (!larga && d) d.remove();
  }
  const view = $('#view');
  function cartoes() {
    if (!MQ.matches || !view) return;
    for (const t of $$('#view table.t, .modal table.t')) emFichas(t);
    for (const l of $$('.row, .au-filtros, .lst-filtros', view)) recolher(l);
    for (const g of $$('.cal, .odonto, .tbl-wrap:has(> table.perio)', view)) dica(g);
  }
  let pend2 = 0;
  new MutationObserver(() => { if (MQ.matches && !pend2) pend2 = requestAnimationFrame(() => { pend2 = 0; cartoes(); }); }).observe(document.body, { childList: true, subtree: true }); // ecrãs e janelas
})();
