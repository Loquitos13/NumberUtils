'use strict';
/* Cobrar a consulta: uma só janela (atos, ofertas, NIF, meios de pagamento) → Emitir e imprimir.
   Usada dezenas de vezes por dia: abrir → meio de pagamento → Enter. Sem animações próprias. */

const COB_ESTADOS = { por_cobrar: ['Por cobrar', 'danger'], parcial: ['Em dívida', 'warn'], cobrada: ['Cobrada', 'ok'], cheque: ['Cheque-dentista', 'ok'], oferta: ['Oferta', ''], sem_cobranca: ['Sem cobrança', ''] };
// os meios com botão próprio na janela (escolha do ecrã); os restantes da lista única ficam em "+ outro"
const COB_ATALHOS = ['Numerário', 'Multibanco', 'MB WAY', 'Transferência'];
const cobMeios = () => { const m = meiosPagamento(), a = COB_ATALHOS.filter(n => m.includes(n)); return [a, m.filter(n => !a.includes(n))]; };
// valor do botão "Cobrar": o que o paciente vai pagar depois de abatido o adiantamento, quando o servidor o manda (a_pagar); senão, o valor dos atos
const cobValor = c => c.a_pagar ?? c.valor;
const COB_MOTIVOS = [['promocao', 'Promoção'], ['cortesia', 'Cortesia'], ['garantia', 'Garantia'], ['outro', 'Outro']];

// estado da cobrança de uma marcação (vem do servidor em m.cobranca): chip, texto e ação "Cobrar"
const cobrancaTxt = m => COB_ESTADOS[m.cobranca?.estado]?.[0].toLowerCase() || '';
function cobrancaChip(m) { const e = COB_ESTADOS[m.cobranca?.estado]; return e ? ` <span class="badge ${e[1]}">${e[0]}</span>` : ''; }
// cobrável: por cobrar, ou a decorrer sem atos (a janela propõe o serviço da marcação)
function cobravel(m) {
  const c = m.cobranca;
  if (!c || m.nao_atribuido) return false;
  return c.estado === 'por_cobrar' || (c.estado === 'sem_atos' && m.estado_categoria === 'OUTRAS' && ['Presente', 'Em consulta'].includes(m.estado_nome));
}
// nas listas (Início, agenda) só as consultas por cobrar têm o botão: com o valor, é a ação principal da linha
function cobrancaAcao(m) {
  if (m.nao_atribuido || m.cobranca?.estado !== 'por_cobrar') return '';
  return `<button class="sm primary" data-cobrar="${m.id}">Cobrar${cobValor(m.cobranca) ? ' ' + eur(cobValor(m.cobranca)) : ''}</button> `;
}
// qualquer [data-cobrar] da página abre a janela (listas do Início, agenda, pendentes): o id da marcação ou,
// para atos feitos fora de uma marcação, "p<paciente>:<dia>"
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-cobrar]');
  if (!b) return;
  e.preventDefault();
  const [, pid, data] = b.dataset.cobrar.match(/^p(\d+):(.+)$/) || [];
  cobrarConsulta(pid ? { paciente_id: Number(pid), data } : Number(b.dataset.cobrar));
});

// erro junto ao campo (3.3.1): mensagem por baixo, aria-invalid e foco; limpa ao editar
function cobErro(campo, msg) {
  const box = campo.closest('.field') || campo.parentNode;
  let er = $('.field-erro', box);
  if (!er) { er = document.createElement('div'); er.className = 'field-erro'; er.id = 'cb-erro-' + Math.random().toString(36).slice(2, 8); er.style.whiteSpace = 'normal'; box.appendChild(er); }
  er.textContent = msg; er.classList.remove('limpo');
  campo.setAttribute('aria-invalid', 'true'); campo.setAttribute('aria-describedby', er.id);
  campo.addEventListener('input', () => { campo.removeAttribute('aria-invalid'); er.classList.add('limpo'); }, { once: true });
  campo.focus();
}

// imprime com o layout do servidor (conta como impressão; a seguinte sai "2.ª via")
const cobImprimir = id => imprimirDoc(`documentos/${id}/html`).catch(e => toast(e.message, true));

// alvo: o id da marcação, ou { paciente_id, data } para os atos registados na ficha fora de uma marcação (mesma janela, mesmas regras)
async function cobrarConsulta(alvo, { onDone = refreshCurrent } = {}) {
  const mid = typeof alvo === 'object' ? null : alvo;
  const url = acao => mid ? `consultas/${mid}/${acao}` : `pacientes/${alvo.paciente_id}/${acao}?data=${encodeURIComponent(alvo.data)}`;
  let c;
  try { c = await GET(url('cobranca')); } catch (e) { return toast(e.message, true); }
  if (!c.linhas.length && (c.n_atos || !mid)) { // nada por cobrar: mostra o que já existe
    toast(c.n_atos ? `${mid ? 'Esta consulta já está tratada' : 'Estes atos já estão tratados'}: ${(COB_ESTADOS[c.estado]?.[0] || c.estado).toLowerCase()}` : 'Nada por cobrar nesse dia');
    if (c.documentos[0]) verDocumento(c.documentos[0].id);
    return;
  }
  const p = c.paciente;
  for (const l of [...c.linhas, ...c.outros]) { l._of = !!l.oferta_motivo; l._mot = l.oferta_chave || 'cortesia'; l._txt = l.oferta_texto || ''; }
  const st = { outros: false, pags: [], cheque: null, concluir: true }; // pags: [{ metodo, valor }]; cheque: o cheque-dentista escolhido em "Quem paga" (o paciente não paga nada)
  const sel = () => [...c.linhas, ...(st.outros ? c.outros : [])];
  // contas iguais às do servidor: total dos atos pagos, adiantamentos abatidos por taxa de IVA, pago, em falta e troco (só o numerário dá troco)
  const contas = () => {
    const pagas = sel().filter(l => !l._of);
    const total = r2(pagas.reduce((a, l) => a + l.total, 0));
    let abate = 0;
    for (const iva of new Set(c.adiantamentos.map(a => a.iva))) {
      abate += Math.min(c.adiantamentos.filter(a => a.iva === iva).reduce((a, x) => a + x.saldo, 0), pagas.filter(l => l.iva === iva).reduce((a, l) => a + l.total, 0));
    }
    const comp = r2(pagas.reduce((a, l) => a + (l.comparticipacao || 0), 0)); // parte da entidade (terceiro pagador): não entra no que o paciente paga
    const apagar = r2(total - abate), pago = r2(st.pags.reduce((a, x) => a + (Number(x.valor) || 0), 0));
    const num = r2(st.pags.filter(x => x.metodo === 'Numerário').reduce((a, x) => a + (Number(x.valor) || 0), 0));
    const troco = Math.max(0, r2(pago - apagar));
    return { total, comp, abate: r2(abate), apagar, pago, falta: Math.max(0, r2(apagar - pago)), troco, excesso: troco > num + 0.004, ofertas: sel().filter(l => l._of).length };
  };
  const linhaHtml = (l, i, g) => `<tr><td>${esc(l.descricao)}${l.proposta ? ' <span class="badge">serviço da marcação</span>' : ''}${g === 'o' ? ` <span class="muted small">${fmtDate(l.data)}</span>` : ''}</td>
      <td class="num">${esc(l.dente || '')}</td><td class="right num">${eur(l.preco)}</td><td class="right num">${l.desconto_pct ? num(l.desconto_pct) + ' %' : ''}</td>
      <td class="right num" data-tot="${g}${i}">${eur(l.total)}</td>
      <td class="nowrap"><label class="check" style="margin:0"><input type="checkbox" role="switch" data-of="${g}${i}" ${l._of ? 'checked' : ''} aria-label="Oferta: ${esc(l.descricao)}${l.dente ? ' dente ' + esc(l.dente) : ''}"> Oferta</label></td></tr>
    <tr data-ofrow="${g}${i}" ${l._of ? '' : 'hidden'}><td colspan="6" style="background:var(--paper)"><div class="row"><label for="cb-mot-${g}${i}" class="small">Motivo da oferta</label>
      <select id="cb-mot-${g}${i}" data-mot="${g}${i}" style="width:auto">${optsArr(COB_MOTIVOS, l._mot)}</select>
      <span class="field grow" style="margin:0"><input data-txt="${g}${i}" value="${esc(l._txt)}" maxlength="60" placeholder="Nota curta (obrigatória em «Outro»)" aria-label="Nota da oferta: ${esc(l.descricao)}"></span></div></td></tr>`;
  const vOutros = r2(c.outros.reduce((a, l) => a + l.total, 0));
  const body = `<form id="cb" onsubmit="return false" novalidate>
    <p class="muted small" style="margin:0 0 8px">${mid ? fmtDT(c.marcacao.inicio) : `${fmtDate(c.marcacao.inicio)} · atos registados na ficha`}${c.marcacao.medico_nome ? ' · ' + esc(c.marcacao.medico_nome) : ''}${c.marcacao.servico_nome ? ' · ' + esc(c.marcacao.servico_nome) : ''}${p.entidade_nome ? ` · ${esc(p.entidade_nome)}${p.entidade_desconto || p.entidade_comparticipacao ? ` (${[p.entidade_desconto && `desconto ${num(p.entidade_desconto)} %`, p.entidade_comparticipacao && `comparticipação ${num(p.entidade_comparticipacao)} %`].filter(Boolean).join(' · ')})` : ''}` : ''}</p>
    ${c.linhas.length || c.outros.length ? `<div class="tbl-wrap"><table class="t"><caption class="sr-only">Atos a cobrar</caption>
      <thead><tr><th>Ato</th><th>Dente</th><th class="right">Preço de tabela</th><th class="right">Desc.</th><th class="right">Total</th><th>Oferta</th></tr></thead>
      <tbody>${c.linhas.map((l, i) => linhaHtml(l, i, 'n')).join('')}</tbody>
      <tbody id="cb-outros-l" hidden>${c.outros.map((l, i) => linhaHtml(l, i, 'o')).join('')}</tbody></table></div>` : ''}
    ${c.linhas.length || !mid ? '' : `<div class="alert info">Esta consulta não tem atos registados nem serviço na marcação. Registe o ato na consulta${c.outros.length ? ', junte os atos por cobrar de outros dias' : ''} ou conclua-a sem cobrança (com o motivo).</div>`}
    ${c.outros.length ? `<label class="check" style="margin:6px 0 0"><input type="checkbox" id="cb-outros"> Juntar ${c.outros.length} ato(s) de outros dias ainda por cobrar · <span class="num">${eur(vOutros)}</span></label>` : ''}
    ${c.cheques?.length ? `<div class="row" style="margin-top:10px"><label for="cb-quem" class="small muted">Quem paga</label>
      <select id="cb-quem" style="width:auto;max-width:100%"><option value="">Paciente</option>${c.cheques.map(q => `<option value="${q.id}">Cheque-dentista n.º ${esc(q.numero)} · válido até ${fmtDate(q.validade)}</option>`).join('')}</select>
      <label class="check" id="cb-chq-fim-l" style="margin:0" hidden><input type="checkbox" id="cb-chq-fim" checked> Tratamento do cheque concluído: emitir já a fatura ao SNS</label></div>` : ''}
    <div class="row between" style="align-items:flex-start;margin-top:10px;gap:16px">
      <div style="flex:1;max-width:340px" id="cb-nif-box">${fld('NIF do paciente', inp('nif', p.nif || '', 'inputmode="numeric" maxlength="9" autocomplete="off" placeholder="Consumidor final" aria-describedby="cb-nif-aviso"'))}
        <div class="small" id="cb-nif-aviso"></div></div>
      <div class="right" id="cb-totais" style="min-width:230px"></div>
    </div>
    <div class="field-erro" id="cb-chq-erro" role="alert" style="white-space:normal" hidden></div>
    <div id="cb-pagar" style="margin-top:10px;border-top:1px solid var(--rule-2);padding-top:10px">
      <div class="row" role="group" aria-label="Meio de pagamento"><span class="muted small">Pagamento</span>
        ${cobMeios()[0].map(n => `<button type="button" data-meio="${esc(n)}">${esc(n)}</button>`).join('')}
        <select id="cb-outro-meio" aria-label="Outro meio de pagamento" style="width:auto"><option value="">+ outro</option>${optsArr(cobMeios()[1], '')}</select></div>
      <div id="cb-pags" style="margin-top:6px"></div>
      <div class="row between" style="margin-top:4px"><div class="field-erro limpo" id="cb-pag-erro" role="alert" style="white-space:normal"></div><div id="cb-saldo" role="status" aria-live="polite" class="num"></div></div>
    </div></form>`;
  const semCobranca = async ctx => {
    const motivo = await promptDlg('Concluir sem cobrança', 'Motivo (ex.: controlo incluído no tratamento)');
    if (motivo === null) return false;
    await POST(url('cobrar'), { sem_cobranca: motivo });
    toast('Consulta concluída sem cobrança'); ctx.close(); onDone && onDone();
    return false;
  };
  let el, form;
  const principal = () => $('footer button.primary', el);
  const atualiza = () => {
    const t = contas();
    sel().forEach(l => { const k = (c.linhas.includes(l) ? 'n' + c.linhas.indexOf(l) : 'o' + c.outros.indexOf(l)); const td = $(`[data-tot="${k}"]`, el); td.innerHTML = l._of ? `<s class="muted">${eur(l.total)}</s> ${eur(0)}` : eur(l.total); });
    // com terceiro pagador, uma só linha diz quem paga o quê (a parte do paciente é o total dos atos desta fatura)
    $('#cb-totais', el).innerHTML = `${t.comp ? `<div class="muted" id="cb-partes">Paciente <span class="num">${eur(t.total)}</span> · ${esc(p.entidade_nome)} <span class="num">${eur(t.comp)}</span></div>`
      : t.abate || t.ofertas ? `<div class="muted">Total dos atos <span class="num">${eur(t.total)}</span></div>` : ''}
      ${t.abate ? `<div class="muted">Adiantamento abatido <span class="num">− ${eur(t.abate)}</span></div>` : ''}
      <div><span class="muted">A pagar</span> <b class="num" style="font-size:1.5rem">${eur(t.apagar)}</b></div>`;
    $('#cb-nif-box', el).style.visibility = st.cheque ? 'hidden' : '';
    if (st.cheque) { // pelo cheque-dentista: o SNS paga o valor do cheque, o paciente nada
      const pelos = sel().filter(l => !l._of).length, b = principal();
      $('#cb-totais', el).innerHTML = `<div class="muted" id="cb-partes">SNS, cheque n.º ${esc(st.cheque.numero)} <span class="num">${eur(st.cheque.valor)}</span></div>
        <div><span class="muted">A pagar pelo paciente</span> <b class="num" style="font-size:1.5rem">${eur(0)}</b></div>`;
      $('#cb-pagar', el).hidden = true;
      b.textContent = !pelos ? 'Nada para o cheque' : st.concluir ? `Emitir fatura ao SNS · ${eur(st.cheque.valor)}` : 'Registar pelo cheque';
      b.disabled = !pelos;
      return t;
    }
    const nif = form.nif.value.trim();
    $('#cb-nif-aviso', el).innerHTML = nif ? '' : '<span class="muted">Sem NIF a fatura sai a «Consumidor final» e <b>não conta para o IRS</b> do paciente.</span>';
    $('#cb-pagar', el).hidden = !(t.apagar > 0);
    $('#cb-saldo', el).innerHTML = !st.pags.length ? '' : t.excesso ? '' : t.troco > 0 ? `Troco <b style="font-size:1.15rem">${eur(t.troco)}</b>` : t.falta > 0 ? `<span class="danger">Em falta <b>${eur(t.falta)}</b></span>` : '<span class="ok">Pago na totalidade</span>';
    const er = $('#cb-pag-erro', el);
    er.textContent = t.excesso ? `Os pagamentos passam o total em ${eur(t.troco)}: só o numerário dá troco. Corrija os valores.` : ''; er.classList.toggle('limpo', !t.excesso);
    const b = principal();
    b.textContent = !sel().length ? 'Nada para cobrar' : t.apagar > 0 ? (t.falta > 0.004 ? (t.pago > 0 ? `Emitir fatura e recibo · ${eur(t.falta)} em dívida` : 'Emitir fatura sem pagamento') : 'Emitir e imprimir')
      : t.total > 0 ? 'Emitir fatura · coberta pelo adiantamento' : c.oferta_modo === 'fatura' ? 'Emitir fatura da oferta' : 'Registar oferta';
    b.disabled = !sel().length;
    return t;
  };
  const desenhaPags = foco => {
    $('#cb-pags', el).innerHTML = st.pags.map((x, k) => `<div class="row" style="margin-bottom:4px"><label for="cb-pv-${k}" style="min-width:130px">${esc(x.metodo)}${x.metodo === 'Numerário' ? ' <span class="muted small">(entregue)</span>' : ''}</label>
      <input id="cb-pv-${k}" data-pv="${k}" type="number" step="0.01" min="0" value="${esc(x.valor)}" class="right num" style="width:120px"> <span aria-hidden="true">€</span>
      <button type="button" class="ghost sm icon" data-pdel="${k}" aria-label="Retirar ${esc(x.metodo)}" title="Retirar"><i data-ic="x"></i></button></div>`).join('');
    $$('[data-pv]', el).forEach(i => i.oninput = () => { st.pags[i.dataset.pv].valor = i.value; atualiza(); });
    $$('[data-pdel]', el).forEach(b => b.onclick = () => { st.pags.splice(Number(b.dataset.pdel), 1); desenhaPags(); ($('[data-pv]', el) || $('[data-meio]', el)).focus(); });
    atualiza();
    if (foco != null) { const i = $(`#cb-pv-${foco}`, el); i.focus(); i.select(); }
  };
  // atalho de meio: põe o que falta nesse meio; com tudo pago num só meio, troca-o (enganei-me no meio)
  const meio = nome => {
    const t = contas(), ja = st.pags.findIndex(x => x.metodo === nome);
    if (t.falta <= 0.004 && st.pags.length === 1 && ja < 0) { st.pags[0].metodo = nome; return desenhaPags(0); }
    if (ja >= 0) { st.pags[ja].valor = r2((Number(st.pags[ja].valor) || 0) + t.falta).toFixed(2); return desenhaPags(ja); }
    st.pags.push({ metodo: nome, valor: t.falta.toFixed(2) }); desenhaPags(st.pags.length - 1);
  };
  const emitir = async (ctx, extra = {}) => {
    for (const l of sel()) if (l._of && l._mot === 'outro' && !l._txt.trim()) {
      const k = c.linhas.includes(l) ? 'n' + c.linhas.indexOf(l) : 'o' + c.outros.indexOf(l);
      cobErro($(`[data-txt="${k}"]`, el), 'Escreva o motivo da oferta'); return false;
    }
    if (st.cheque) {
      let r;
      try {
        r = await POST(url('cobrar'), { linhas: sel().map(l => ({ tratamento_id: l.tratamento_id || undefined, servico_id: l.tratamento_id ? undefined : l.servico_id,
          oferta_motivo: l._of ? l._mot : undefined, oferta_texto: l._of ? l._txt.trim() : undefined })), cheque_id: st.cheque.id, cheque_concluir: st.concluir, ...extra });
      } catch (e) {
        if (e.codigo === 'relogio' && !extra.confirmar_relogio) return await confirmDlg(e.message, 'Emitir assim mesmo') ? emitir(ctx, { confirmar_relogio: true }) : false;
        if (e.codigo === 'cheque_entidade' && App.user.perfil === 'admin') { ctx.close(); chqErro(e); return false; }
        const er = $('#cb-chq-erro', el); er.textContent = e.message; er.hidden = false;
        return false;
      }
      ctx.close();
      toast(r.documentos[0] ? `Fatura ${r.documentos[0].numero} emitida ao SNS pelo cheque n.º ${st.cheque.numero}: o paciente não paga nada` : `Atos registados pelo cheque n.º ${st.cheque.numero}: o paciente não paga nada`);
      onDone && onDone();
      return false;
    }
    const t = contas();
    if (t.apagar > 0 && t.excesso) { $('[data-pv]', el)?.focus(); return false; }
    if (t.apagar > 0 && t.falta > 0.004 && !extra.confirmar_relogio && !await confirmDlg(t.pago > 0 ? `Recebidos ${eur(t.pago)} de ${eur(t.apagar)}. Emitir fatura e recibo, ficando ${eur(t.falta)} em dívida?`
      : `Sem pagamento: emitir a fatura e deixar ${eur(t.apagar)} em dívida?`, 'Emitir')) return false;
    // o troco sai do numerário: no documento fica o valor que entrou em caixa
    let troco = t.apagar > 0 ? t.troco : 0;
    const pagamentos = t.apagar > 0 ? st.pags.map(x => { let v = r2(x.valor); if (x.metodo === 'Numerário' && troco > 0) { const d = Math.min(v, troco); v = r2(v - d); troco = r2(troco - d); } return { metodo: x.metodo, valor: v }; }).filter(x => x.valor > 0) : [];
    let r;
    try {
      r = await POST(url('cobrar'), { linhas: sel().map(l => ({ tratamento_id: l.tratamento_id || undefined, servico_id: l.tratamento_id ? undefined : l.servico_id,
        oferta_motivo: l._of ? l._mot : undefined, oferta_texto: l._of ? l._txt.trim() : undefined })), nif: form.nif.value.trim(), pagamentos, parcial: t.pago > 0 && t.falta > 0.004, ...extra });
    } catch (e) {
      if (e.codigo === 'relogio' && !extra.confirmar_relogio) return await confirmDlg(e.message, 'Emitir assim mesmo') ? emitir(ctx, { confirmar_relogio: true }) : false;
      if (/NIF/i.test(e.message)) cobErro(form.nif, e.message);
      else { const er = $('#cb-pag-erro', el); er.textContent = e.message; er.classList.remove('limpo'); toast(e.message, true); }
      return false;
    }
    ctx.close();
    cobResultado(r, p, onDone);
    return false;
  };
  ({ el } = modal({ title: `Cobrar — ${p.nome}`, size: 'lg', semCtrlS: true, body,
    buttons: [...(c.n_atos || !mid ? [] : [{ label: 'Sem cobrança…', left: true, onClick: semCobranca }]), { label: 'Cancelar' }, { label: 'Emitir e imprimir', cls: 'primary', onClick: emitir }],
    onOpen: ctx => {
      el = ctx.el; form = $('#cb', el);
      $$('[data-of]', el).forEach(x => x.onchange = () => {
        const k = x.dataset.of, l = k[0] === 'n' ? c.linhas[k.slice(1)] : c.outros[k.slice(1)];
        l._of = x.checked; $(`[data-ofrow="${k}"]`, el).hidden = !x.checked;
        if (x.checked) $(`[data-mot="${k}"]`, el).focus();
        atualiza();
      });
      const linha = k => k[0] === 'n' ? c.linhas[k.slice(1)] : c.outros[k.slice(1)];
      $$('[data-mot]', el).forEach(x => x.onchange = () => { linha(x.dataset.mot)._mot = x.value; if (x.value === 'outro') $(`[data-txt="${x.dataset.mot}"]`, el).focus(); });
      $$('[data-txt]', el).forEach(x => x.oninput = () => { linha(x.dataset.txt)._txt = x.value; });
      const co = $('#cb-outros', el);
      if (co) co.onchange = () => { st.outros = co.checked; $('#cb-outros-l', el).hidden = !co.checked; atualiza(); };
      form.nif.oninput = atualiza;
      const quem = $('#cb-quem', el);
      if (quem) {
        quem.onchange = () => { st.cheque = c.cheques.find(q => String(q.id) === quem.value) || null; $('#cb-chq-fim-l', el).hidden = !st.cheque; $('#cb-chq-erro', el).hidden = true; atualiza(); };
        $('#cb-chq-fim', el).onchange = e => { st.concluir = e.target.checked; atualiza(); };
      }
      $$('[data-meio]', el).forEach(b => b.onclick = () => meio(b.dataset.meio));
      $('#cb-outro-meio', el).onchange = e => { if (e.target.value) meio(e.target.value); e.target.value = ''; };
      // Enter em qualquer campo emite (nos botões faz o que o botão faz)
      form.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.target.closest('button') && !e.isComposing) { e.preventDefault(); principal().click(); } });
      desenhaPags();
    } }));
  // foco no sítio certo: o 1.º atalho de pagamento (Enter → Numerário); sem nada a pagar, o botão principal
  const foco = contas().apagar > 0 ? $('[data-meio]', el) : principal();
  foco.setAttribute('autofocus', ''); foco.focus();
}

// depois de emitir: imprime logo o 1.º documento e deixa Imprimir / Enviar por e-mail / Feito
function cobResultado(r, p, onDone) {
  const docs = r.documentos;
  const fim = () => { onDone && onDone(); };
  if (!docs.length) { toast(r.estado === 'oferta' ? 'Oferta registada (sem documento fiscal)' : r.estado === 'cobrada' ? 'Consulta cobrada: coberta pelo adiantamento' : 'Cobrança registada'); return fim(); }
  cobImprimir(docs[0].id);
  modal({ title: 'Emitido', size: 'sm', semCtrlS: true, semAlteracoes: true, onClose: fim,
    body: `<ul class="od-hist">${docs.map(d => `<li><span class="grow"><b>${esc(d.tipo_nome)}</b> <span class="num">${esc(d.numero)}</span>${d.em_divida > 0 ? `<br><span class="danger small">Em dívida ${eur(d.em_divida)}</span>` : ''}</span>
      <b class="num">${eur(d.total)}</b>${docs.length > 1 ? ` <button type="button" class="sm" data-imp="${d.id}" aria-label="Imprimir ${esc(d.numero)}">Imprimir</button>` : ''}</li>`).join('')}</ul>
      <p class="muted small" style="margin:8px 0 0">${esc(p.nome)}${docs[0].pagamentos?.length ? ' · ' + docs.at(-1).pagamentos.map(x => `${esc(x.metodo)} ${eur(x.valor)}`).join(', ') : ''}</p>`,
    buttons: [{ label: 'Enviar por e-mail', onClick: async () => {
      if (!p.email) throw new Error('O paciente não tem e-mail na ficha');
      for (const d of docs) await POST(`documentos/${d.id}/email`, { mensagem: `Exmo(a). Sr(a). ${p.nome},\n\nSegue o documento ${d.numero}.\n\nCom os melhores cumprimentos,\n${L().config.clinica_nome || ''}` });
      toast('Enviado para ' + p.email); return false;
    } }, { label: 'Imprimir', onClick: () => { cobImprimir(docs[0].id); return false; } }, { label: 'Feito', cls: 'primary', onClick: () => {} }],
    onOpen: ctx => $$('[data-imp]', ctx.body).forEach(b => b.onclick = () => cobImprimir(Number(b.dataset.imp))) });
}

// ---------- adiantamento: dinheiro recebido sem ato feito → fatura-recibo de adiantamento (substitui o "recibo por conta") ----------
function receberAdiantamento({ paciente, onDone = refreshCurrent } = {}) {
  modal({ title: 'Receber adiantamento', semCtrlS: true, body: `<form class="form-grid" onsubmit="return false">
      <div class="s4">${pacField('paciente_id', paciente?.id, paciente?.nome, 'Paciente', true)}</div>
      ${fld('Valor recebido (€) *', inp('valor', '', `required type="number" step="0.01" min="0.01" ${paciente ? 'autofocus' : ''}`), 's2')}
      ${fld('Meio de pagamento', sel('metodo', optsArr(cobMeios().flat())), 's2')}
      ${fld('Tratamento previsto', sel('servico_id', opts(L().servicos, null, { empty: '— (ato de saúde isento de IVA)', only: x => x.ativo })), 's4')}
      <div class="s4 small muted">Sai uma fatura-recibo de adiantamento; a cobrança seguinte abate-a automaticamente.</div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Emitir e imprimir', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha o paciente');
    if (!(Number(f.valor) > 0)) throw new Error('Indique o valor recebido');
    const corpo = { valor: Number(f.valor), pagamentos: [{ metodo: f.metodo, valor: Number(f.valor) }], servico_id: f.servico_id ? Number(f.servico_id) : null };
    const d = await POST(`pacientes/${f.paciente_id}/adiantamento`, corpo).catch(async e => { // repetido em menos de 30 s: o servidor pergunta
      if (e.codigo === 'adiantamento_repetido' && await confirmDlg(e.message, 'Emitir outro')) return POST(`pacientes/${f.paciente_id}/adiantamento`, { ...corpo, confirmar: true });
      throw e; });
    c.close();
    cobResultado({ documentos: [d] }, { nome: d.paciente_nome, email: (await GET('t/pacientes/' + d.paciente_id).catch(() => ({}))).email }, onDone);
    return false;
  } }],
  onOpen: c => bindPacField($('form', c.body), 'paciente_id', () => $('[name=valor]', c.body).focus()) });
}
