'use strict';
/* Encomendas a fornecedores e validades (frente ENTIDADES): dois separadores a mais em Stocks. Dos artigos abaixo do mínimo faz-se a encomenda;
   a receção da encomenda dá entrada no stock, com lote e validade por linha. */
const EN_SUBS = [['encomendas', 'Encomendas'], ['validades', 'Validades']];
const EN_COR = { rascunho: 'danger', enviada: '', recebida: 'ok', anulada: '' };
{
  // a rota de Stocks desenha os seus três separadores; aqui juntam-se os dois novos e desenham-se quando são eles os pedidos
  const stocksBase = App.routes.stocks;
  const botoes = (view, sub) => { const nav = $('.subnav', view); if (!nav) return;
    for (const [k, l] of EN_SUBS) { const b = document.createElement('button'); b.textContent = l; b.dataset.s = k; if (k === sub) { b.className = 'active'; b.setAttribute('aria-current', 'page'); } b.onclick = () => go('#/stocks/' + k); nav.appendChild(b); } };
  route('stocks', async (view, args) => {
    const sub = args[0];
    if (!EN_SUBS.some(s => s[0] === sub)) { await stocksBase(view, args); return botoes(view, sub); }
    view.innerHTML = `<div class="page-head"><h1>Stocks</h1><div class="spacer"></div>${sub === 'encomendas' ? '<button class="primary" id="en-nova">Nova encomenda</button>' : ''}</div>
      <div class="subnav">${[['existencias', 'Existências'], ['movimentos', 'Movimentos'], ['produtos', 'Produtos']].map(([k, l]) => `<button data-s="${k}">${l}</button>`).join('')}</div><div id="en-body"></div>`;
    $$('.subnav button', view).forEach(b => b.onclick = () => go('#/stocks/' + b.dataset.s));
    botoes(view, sub);
    return sub === 'validades' ? enValidades($('#en-body', view)) : enLista($('#en-body', view));
  });
}
async function enValidades(body) {
  const r = await GET('encomendas/validades');
  body.innerHTML = `<div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.rows, [{ h: 'Artigo', cls: 'f-quem', f: l => esc(l.nome) }, { h: 'Lote', cls: 'nowrap f-meta', f: l => l.lote ? `<span class="f-rot">lote </span><span class="cod">${esc(l.lote)}</span>` : '' },
    { h: 'Armazém', cls: 'f-meta', f: l => esc(l.armazem || '') }, { h: 'Validade', cls: 'nowrap num f-meta', f: l => fmtDate(l.validade) },
    { h: 'Prazo', cls: 'nowrap f-est', f: l => `<span class="badge danger">${l.dias < 0 ? `caducou há ${pl(-l.dias, 'dia')}` : l.dias === 0 ? 'caduca hoje' : `faltam ${pl(l.dias, 'dia')}`}</span>` },
    { h: 'Em stock', cls: 'right nowrap f-val', f: l => `${num(l.qtd)} ${esc(l.unidade || '')}` }],
  { empty: `Nenhum lote em stock caduca nos próximos ${r.dias} dias.` })}</div>
    <div class="small muted" style="margin-top:6px">Lotes com existência cuja validade acaba em ${r.dias} dias ou menos. O lote e a validade escrevem-se em cada entrada de stock e na receção das encomendas.</div>`;
}
async function enLista(body) {
  const r = await GET('encomendas'), grupos = new Map();
  for (const s of r.sugestao) { const k = s.fornecedor || ''; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(s); }
  const acao = e => ({ rascunho: ['enviar', 'Marcar como enviada'], enviada: ['receber', 'Receber'] })[e.estado];
  body.innerHTML = `<div class="card"><h2>Abaixo do mínimo</h2>
    ${r.sugestao.length ? `<div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.sugestao, [{ h: 'Artigo', cls: 'f-quem', f: s => esc(s.nome) }, { h: 'Fornecedor', cls: 'f-meta', f: s => esc(s.fornecedor || '') },
      { h: 'Em stock', cls: 'right nowrap f-meta', f: s => `<span class="f-rot">em stock </span><b class="danger">${num(s.qtd)}</b> ${esc(s.unidade || '')}` }, { h: 'Mín. / ideal', cls: 'right nowrap num f-fora', f: s => `${num(s.stock_min)} / ${num(s.stock_ideal)}` },
      { h: 'A caminho', cls: 'right nowrap num f-meta', f: s => s.a_caminho ? `<span class="f-rot">a caminho </span>${num(s.a_caminho)}` : '' }, { h: 'A pedir', cls: 'right nowrap f-val', f: s => s.pedir ? num(s.pedir) : '<span class="muted">já pedido</span>' }])}</div>
      <div class="row en-forn">${[...grupos].filter(([, l]) => l.some(s => s.pedir)).map(([f, l]) => `<button class="sm" data-forn="${esc(f)}">Encomendar ${pl(l.filter(s => s.pedir).length, 'artigo')}${f ? ' a ' + esc(f) : ''}</button>`).join('')}</div>`
    : '<p class="muted" style="margin:0">Nenhum artigo abaixo do stock mínimo. O mínimo e o fornecedor de cada artigo definem-se em «Produtos».</p>'}</div>
    <div class="card"><h2>Encomendas</h2><div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.encomendas, [{ h: 'N.º', cls: 'nowrap f-meta', f: e => `<span class="cod">${esc(e.numero)}</span>` }, { h: 'Data', cls: 'nowrap num f-meta', f: e => fmtDate(e.data) },
      { h: 'Fornecedor', cls: 'f-quem', f: e => esc(e.fornecedor || 'Fornecedor por indicar') }, { h: 'Artigos', cls: 'right num f-meta', f: e => `${e.n_linhas}<span class="f-rot"> artigos</span>` }, { h: 'Valor (custo)', cls: 'right nowrap f-val', f: e => eur(e.valor) },
      { h: 'Estado', cls: 'nowrap f-est', f: e => `<span class="badge ${EN_COR[e.estado]}">${esc(e.estado_nome)}</span>${e.recebida_em ? ` <span class="muted small num">${fmtDate(e.recebida_em)}</span>` : ''}` },
      { h: '', cls: 'right nowrap f-fim', f: e => { const a = acao(e); return a ? `<button class="sm ${a[0] === 'receber' ? 'primary' : ''}" data-en="${a[0]}" data-id="${e.id}">${a[1]}</button>` : ''; } }],
    { onClick: e => enVer(e.id), rowCls: e => e.estado === 'anulada' ? 'off' : '', empty: 'Ainda não há encomendas. Crie uma em «Nova encomenda» ou a partir dos artigos abaixo do mínimo.' })}</div></div>`;
  const nova = $('#en-nova'); if (nova) nova.onclick = () => enForm(null, { linhas: [] });
  $$('[data-forn]', body).forEach(b => b.onclick = () => enForm(null, { fornecedor: b.dataset.forn, linhas: grupos.get(b.dataset.forn).filter(s => s.pedir).map(s => ({ produto_id: s.produto_id, qtd: s.pedir })) }));
  $$('[data-en]', body).forEach(b => b.onclick = async () => {
    if (b.dataset.en === 'receber') return enReceber(await GET('encomendas/' + b.dataset.id));
    if (!await confirmDlg('Marcar a encomenda como enviada ao fornecedor? Depois já não se altera; quando chegar, carregue em «Receber».', 'Marcar como enviada')) return;
    await act(() => POST(`encomendas/${b.dataset.id}/enviar`), 'Encomenda enviada: fica à espera de receção'); render();
  });
}
// criar ou alterar um rascunho: fornecedor e linhas (artigo + quantidade)
async function enForm(e, base) {
  const prods = await GET('t/produtos?ativo=1'), ls = (e ? e.linhas.map(l => ({ produto_id: l.produto_id, qtd: l.qtd })) : base.linhas).slice();
  if (!prods.length) return toast('Crie primeiro os produtos em Stocks › Produtos', true);
  if (!ls.length) ls.push({ produto_id: prods[0].id, qtd: 1 });
  const forn = [...new Set(prods.map(p => p.fornecedor).filter(Boolean))].sort();
  modal({ title: e ? `Encomenda ${e.numero}` : 'Nova encomenda', size: 'lg', body: `<form class="form-grid">
    ${fld('Fornecedor', inp('fornecedor', e ? e.fornecedor : base.fornecedor, 'list="en-forn-l"'), 's2')}${fld('Notas para o fornecedor', inp('notas', e?.notas), 's2')}
    <datalist id="en-forn-l">${forn.map(f => `<option value="${esc(f)}">`).join('')}</datalist><div class="s4" id="en-linhas"></div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar rascunho', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body)), linhas = ls.filter(l => l.produto_id && Number(l.qtd) > 0);
    if (!linhas.length) throw new Error('Adicione pelo menos um artigo com quantidade');
    const r = e ? await PUT('encomendas/' + e.id, { fornecedor: f.fornecedor, notas: f.notas, linhas }) : await POST('encomendas', { fornecedor: f.fornecedor, notas: f.notas, linhas });
    toast(`Encomenda ${r.numero} guardada`); if (App.current === 'stocks') go('#/stocks/encomendas');
  } }],
  onOpen: c => {
    const root = $('#en-linhas', c.body);
    const draw = () => {
      root.innerHTML = `<div class="tbl-wrap" style="max-height:none"><table class="t"><thead><tr><th>Artigo</th><th style="width:110px">Quantidade</th><th style="width:44px"><span class="sr-only">Remover</span></th></tr></thead><tbody>${ls.map((l, i) => `<tr data-i="${i}">
        <td>${sel('produto_id', opts(prods, l.produto_id, { label: p => `${p.nome}${p.unidade ? ' (' + p.unidade + ')' : ''}` }), `aria-label="Artigo, linha ${i + 1}"`)}</td>
        <td>${inp('qtd', l.qtd, `type="number" step="any" min="0" aria-label="Quantidade, linha ${i + 1}"`)}</td>
        <td><button type="button" class="ghost sm icon" data-rm aria-label="Remover linha ${i + 1}"><i data-ic="x"></i></button></td></tr>`).join('')}</tbody></table></div>
        <button type="button" class="sm" data-add style="margin-top:8px">Adicionar artigo</button>`;
      hydrateIcons(root);
      $$('tr[data-i]', root).forEach(tr => { const l = ls[Number(tr.dataset.i)];
        $('[name=produto_id]', tr).onchange = ev => { l.produto_id = Number(ev.target.value); }; $('[name=qtd]', tr).oninput = ev => { l.qtd = Number(ev.target.value); };
        $('[data-rm]', tr).onclick = () => { ls.splice(Number(tr.dataset.i), 1); draw(); }; });
      $('[data-add]', root).onclick = () => { ls.push({ produto_id: (prods.find(p => !ls.some(l => l.produto_id === p.id)) || prods[0]).id, qtd: 1 }); draw(); };
    };
    draw();
  } });
}
async function enVer(id) {
  const e = await GET('encomendas/' + id), rec = e.estado === 'recebida';
  const corpo = `<p style="margin-top:0"><b>${esc(e.fornecedor || 'Fornecedor por indicar')}</b> · ${fmtDate(e.data)} · <span class="badge ${EN_COR[e.estado]}">${esc(e.estado_nome)}</span>${e.user_nome ? ` <span class="muted">· criada por ${esc(e.user_nome)}</span>` : ''}</p>
    ${e.notas ? `<p>${esc(e.notas)}</p>` : ''}${e.anulada_motivo ? `<p class="muted">Anulada: ${esc(e.anulada_motivo)}</p>` : ''}
    ${table(e.linhas, [{ h: 'Artigo', f: l => `${l.codigo ? `<span class="cod muted">${esc(l.codigo)}</span> ` : ''}${esc(l.produto_nome)}` }, { h: 'Pedida', cls: 'right nowrap', f: l => `${num(l.qtd)} ${esc(l.unidade || '')}` },
      ...(rec ? [{ h: 'Recebida', cls: 'right num', f: l => num(l.qtd_recebida) }, { h: 'Lote', f: l => l.lote ? `<span class="cod">${esc(l.lote)}</span>` : '' }, { h: 'Validade', cls: 'num', f: l => fmtDate(l.validade) }] : [])])}
    ${rec ? `<p class="small muted" style="margin-bottom:0">Recebida em ${fmtDate(e.recebida_em)}${e.armazem_nome ? ', no armazém ' + esc(e.armazem_nome) : ''}: as entradas estão em Stocks › Movimentos.</p>` : ''}`;
  const b = [];
  if (['rascunho', 'enviada'].includes(e.estado)) b.push({ label: 'Anular', cls: 'danger', left: true, onClick: async () => {
    const motivo = await promptDlg(`Anular a encomenda ${e.numero}`, 'Motivo'); if (motivo === null) return false;
    await POST(`encomendas/${id}/anular`, { motivo }); toast('Encomenda anulada'); render();
  } });
  b.push({ label: 'Imprimir', onClick: () => { enImprimir(e); return false; } });
  if (e.estado === 'rascunho') b.push({ label: 'Alterar', onClick: () => { enForm(e); } }, { label: 'Marcar como enviada', cls: 'primary', onClick: async () => { await POST(`encomendas/${id}/enviar`); toast('Encomenda enviada: fica à espera de receção'); render(); } });
  else if (e.estado === 'enviada') b.push({ label: 'Receber', cls: 'primary', onClick: () => { enReceber(e); } });
  else b.push({ label: 'Fechar', cls: 'primary' });
  modal({ title: `Encomenda ${e.numero}`, size: 'lg', semAlteracoes: true, body: corpo, buttons: b });
}
// receção: o que chegou de cada artigo, com lote e validade; cada linha dá uma entrada no stock
function enReceber(e) {
  const lk = L();
  modal({ title: `Receber a encomenda ${e.numero}`, size: 'lg', body: `<form><div class="form-grid">${fld('Armazém', sel('armazem_id', opts(ativos(lk.armazens), lk.armazens[0]?.id)), 's2')}${fld('Data de receção', inp('data', isoDate(), `type="date" max="${isoDate()}"`), 's2')}</div>
    <div class="tbl-wrap en-rec" style="max-height:none"><table class="t"><thead><tr><th>Artigo</th><th class="right">Pedida</th><th style="width:96px">Recebida</th><th style="width:130px">Lote</th><th style="width:150px">Validade</th></tr></thead>
      <tbody>${e.linhas.map((l, i) => `<tr data-id="${l.id}"><td>${esc(l.produto_nome)}</td><td class="right nowrap num">${num(l.qtd)} ${esc(l.unidade || '')}</td>
        <td>${inp('qtd_recebida', l.qtd, `type="number" step="any" min="0" aria-label="Quantidade recebida, linha ${i + 1}"`)}</td><td>${inp('lote', '', `aria-label="Lote, linha ${i + 1}"`)}</td>
        <td>${inp('validade', '', `type="date" aria-label="Validade, linha ${i + 1}"`)}</td></tr>`).join('')}</tbody></table></div>
    <p class="small muted" style="margin-bottom:0">Cada linha recebida dá uma entrada no stock, com o lote e a validade que escrever. Se veio menos do que o pedido, corrija a quantidade.</p></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Dar entrada no stock', cls: 'primary', onClick: async c => {
    const f = readForm($('.form-grid', c.body));
    const linhas = $$('tr[data-id]', c.body).map(tr => ({ id: Number(tr.dataset.id), qtd_recebida: $('[name=qtd_recebida]', tr).value, lote: $('[name=lote]', tr).value, validade: $('[name=validade]', tr).value }));
    await POST(`encomendas/${e.id}/receber`, { armazem_id: Number(f.armazem_id), data: f.data, linhas });
    toast(`Encomenda ${e.numero} recebida: o stock foi atualizado`); render();
  } }] });
}
function enImprimir(e) {
  printHTML(`<div class="doc"><div class="dh">${cabecalhoClinica()}<div style="text-align:right"><div style="font-size:16px;font-weight:700">Encomenda ${esc(e.numero)}</div><div>${fmtDate(e.data)}</div></div></div>
    <p><b>Fornecedor:</b> ${esc(e.fornecedor || '')}</p>${e.notas ? `<p>${esc(e.notas)}</p>` : ''}
    <table><thead><tr><th>Código</th><th>Artigo</th><th style="text-align:right">Quantidade</th><th>Unidade</th></tr></thead>
    <tbody>${e.linhas.map(l => `<tr><td>${esc(l.codigo || '')}</td><td>${esc(l.produto_nome)}</td><td style="text-align:right">${num(l.qtd)}</td><td>${esc(l.unidade || '')}</td></tr>`).join('')}</tbody></table>
    <div class="foot">Pedido de encomenda. Não é um documento fiscal.</div></div>`);
}
