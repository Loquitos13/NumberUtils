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
// sugestões para o motivo (opcional) de um valor alterado ao cobrar; escreve-se outro à vontade
const COB_AJUSTES = ['Desconto familiar', 'Cortesia', 'Acerto de convenção', 'Preço combinado', 'Colaborador da clínica'];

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
// ato de convenção com repartição: a parte do paciente, se for menos do que a linha custa hoje (atalho «Cobrar só a parte do paciente»)
const convAtalho = l => l.conv && l.conv.paciente > 0 && l.conv.paciente < l.total - 0.004 ? l.conv : null;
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
  // _v: valor escrito por quem cobra (null = o do ato); _m: motivo, opcional; _aj: a linha «Alterar valor» está aberta
  // _in: a linha entra nesta cobrança (as desta consulta entram; as de outros dias juntam-se com um clique; tirar uma linha não a apaga: fica por cobrar)
  // _k: chave da linha no ecrã (n = desta consulta, o = de outros dias, x = tratamento acrescentado aqui, que só passa a ato quando se emite)
  const prepara = (l, k, dentro) => Object.assign(l, { _k: k, _in: dentro, _of: !!l.oferta_motivo, _mot: l.oferta_chave || 'cortesia', _txt: l.oferta_texto || '', _v: null, _u: 'pct', _m: l.ajuste_motivo || '',
    _aj: !!(l.ajuste_motivo || convAtalho(l) || l.total > l.maximo + 0.004) });
  c.linhas.forEach((l, i) => prepara(l, 'n' + i, true)); c.outros.forEach((l, i) => prepara(l, 'o' + i, false));
  const vl = l => l._v == null || !Number.isFinite(l._v) ? l.total : l._v; // o que a linha vai custar ao paciente
  const acima = l => l._of ? 0 : Math.max(0, r2(vl(l) - l.maximo)); // quanto a linha passa o preço de tabela (pode cobrar-se, com aviso)
  const st = { novos: [], seq: 0, pags: [], cheque: null, concluir: true }; // pags: [{ metodo, valor }]; cheque: o cheque-dentista escolhido em "Quem paga" (o paciente não paga nada)
  const todas = () => [...c.linhas, ...c.outros, ...st.novos];
  const sel = () => todas().filter(l => l._in);
  const linha = k => todas().find(l => l._k === k);
  const rotulo = l => `${esc(l.descricao)}${l.dente ? ' dente ' + esc(l.dente) : ''}`;
  // contas iguais às do servidor: total dos atos pagos, adiantamentos abatidos por taxa de IVA, pago, em falta e troco (só o numerário dá troco)
  const contas = () => {
    const pagas = sel().filter(l => !l._of);
    const total = r2(pagas.reduce((a, l) => a + vl(l), 0));
    let abate = 0;
    for (const iva of new Set(c.adiantamentos.map(a => a.iva))) {
      abate += Math.min(c.adiantamentos.filter(a => a.iva === iva).reduce((a, x) => a + x.saldo, 0), pagas.filter(l => l.iva === iva).reduce((a, l) => a + vl(l), 0));
    }
    const comp = r2(pagas.reduce((a, l) => a + (l.comparticipacao || 0) * (l.total ? vl(l) / l.total : 1), 0)); // parte da entidade (terceiro pagador): não entra no que o paciente paga
    const apagar = r2(total - abate), pago = r2(st.pags.reduce((a, x) => a + (Number(x.valor) || 0), 0));
    const num = r2(st.pags.filter(x => x.metodo === 'Numerário').reduce((a, x) => a + (Number(x.valor) || 0), 0));
    const troco = Math.max(0, r2(pago - apagar));
    return { total, comp, abate: r2(abate), apagar, pago, falta: Math.max(0, r2(apagar - pago)), troco, excesso: troco > num + 0.004, ofertas: sel().filter(l => l._of).length };
  };
  const linhaHtml = l => { const k = l._k; return `<tr data-l="${k}"><td>${esc(l.descricao)}${l.proposta ? ' <span class="badge">serviço da marcação</span>' : ''}${l.nova ? ' <span class="badge">acrescentado agora</span>' : ''}${k[0] === 'o' ? ` <span class="muted small">${fmtDate(l.data)}</span>` : ''}${l.nova && l.medico_nome && l.medico_id !== c.marcacao.medico_id ? ` <span class="muted small">${esc(l.medico_nome)}</span>` : ''}</td>
      <td class="num">${esc(l.dente || '')}</td><td class="right num">${eur(l.preco_original || l.preco)}</td><td class="right num" data-desc="${k}">${l.desconto_pct ? num(l.desconto_pct) + ' %' : ''}</td>
      <td class="right num" data-tot="${k}">${eur(l.total)}</td>
      <td class="cb-ops"><label class="check" style="margin:0"><input type="checkbox" role="switch" data-of="${k}" ${l._of ? 'checked' : ''} aria-label="Oferta: ${rotulo(l)}"> Oferta</label>
        <button type="button" class="sm" data-aj="${k}" aria-expanded="${l._aj}" ${l._of ? 'disabled' : ''} aria-label="Alterar o valor: ${rotulo(l)}">Alterar valor</button>
        <button type="button" class="sm" data-tirar="${k}" aria-label="Tirar desta cobrança: ${rotulo(l)}" title="${l.nova ? 'Tirar desta cobrança' : 'Tirar desta cobrança: o ato não é apagado, fica por cobrar'}">Tirar</button></td></tr>
    <tr data-ajrow="${k}" ${l._aj && !l._of ? '' : 'hidden'}><td colspan="6" class="cb-aj-td" style="background:var(--paper)"><div class="row cb-aj">
      <label for="cb-ajv-${k}" class="small">Valor a cobrar</label><input id="cb-ajv-${k}" data-aj-v="${k}" type="number" step="0.01" min="0" value="${Number.isFinite(l._v) || l._v == null ? vl(l).toFixed(2) : ''}" class="right num"> <span aria-hidden="true">€</span>
      <label for="cb-ajd-${k}" class="small">ou desconto</label><input id="cb-ajd-${k}" data-aj-d="${k}" type="number" step="0.01" min="0" class="right num" placeholder="0">
      <select data-aj-u="${k}" aria-label="Desconto em percentagem ou em euros" style="width:auto">${optsArr([['pct', '%'], ['eur', '€']], l._u)}</select>
      <span class="field grow" style="margin:0"><input data-aj-m="${k}" value="${esc(l._m)}" maxlength="120" list="cb-ajustes" placeholder="Motivo (opcional)" aria-label="Motivo do valor alterado (opcional): ${esc(l.descricao)}"></span>
</div>
      ${convAtalho(l) ? `<div class="row cb-aj cb-aj-conv"><button type="button" class="sm" data-aj-conv="${k}">Cobrar só a parte do paciente (${eur(l.conv.paciente)})</button>
        <span class="small muted">Convenção ${esc(l.conv.nome || '')}: ${eur(l.conv.paciente)} do paciente, ${eur(l.conv.entidade)} da entidade.</span></div>` : ''}
      <div class="cb-acima" data-aj-av="${k}" role="status" hidden></div>
      <div class="small muted cb-aj-nota">Preço de tabela: ${eur(l.maximo)}. O motivo fica na ficha e no registo de auditoria; não sai na fatura.</div></td></tr>
    <tr data-ofrow="${k}" ${l._of ? '' : 'hidden'}><td colspan="6" style="background:var(--paper)"><div class="row"><label for="cb-mot-${k}" class="small">Motivo da oferta</label>
      <select id="cb-mot-${k}" data-mot="${k}" style="width:auto">${optsArr(COB_MOTIVOS, l._mot)}</select>
      <span class="field grow" style="margin:0"><input data-txt="${k}" value="${esc(l._txt)}" maxlength="60" placeholder="Nota curta (obrigatória em «Outro»)" aria-label="Nota da oferta: ${esc(l.descricao)}"></span></div></td></tr>`; };
  // fora desta cobrança: os atos por cobrar de outros dias (juntam-se com um clique) e as linhas tiradas daqui (continuam por cobrar)
  const foraHtml = l => `<tr data-l="${l._k}" class="cb-fora"><td>${esc(l.descricao)}${l.proposta ? ' <span class="badge">serviço da marcação</span>' : ''}${l._k[0] === 'o' ? ` <span class="muted small">${fmtDate(l.data)}</span>` : ''}</td>
      <td class="num">${esc(l.dente || '')}</td><td class="right num">${eur(l.preco_original || l.preco)}</td><td class="right num">${l.desconto_pct ? num(l.desconto_pct) + ' %' : ''}</td><td class="right num">${eur(l.total)}</td>
      <td class="cb-ops"><button type="button" class="sm" data-juntar="${l._k}" aria-label="Juntar a esta cobrança: ${rotulo(l)}">Juntar</button></td></tr>`;
  const medicos = L().medicos.filter(x => x.ativo || x.id === c.marcacao.medico_id);
  const body = `<form id="cb" novalidate>
    <p class="muted small" style="margin:0 0 8px">${mid ? fmtDT(c.marcacao.inicio) : `${fmtDate(c.marcacao.inicio)} · atos registados na ficha`}${c.marcacao.medico_nome ? ' · ' + esc(c.marcacao.medico_nome) : ''}${c.marcacao.servico_nome ? ' · ' + esc(c.marcacao.servico_nome) : ''}${p.entidade_nome ? ` · ${esc(p.entidade_nome)}${p.entidade_desconto || p.entidade_comparticipacao ? ` (${[p.entidade_desconto && `desconto ${num(p.entidade_desconto)} %`, p.entidade_comparticipacao && `comparticipação ${num(p.entidade_comparticipacao)} %`].filter(Boolean).join(' · ')})` : ''}` : ''}</p>
    <div class="tbl-wrap"><table class="t"><caption class="sr-only">Atos a cobrar</caption>
      <thead><tr><th>Ato</th><th>Dente</th><th class="right">Preço de tabela</th><th class="right">Desc.</th><th class="right">Total</th><th>Oferta</th></tr></thead>
      <tbody id="cb-l"></tbody><tbody id="cb-fora"></tbody></table></div>
      <datalist id="cb-ajustes">${COB_AJUSTES.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <div class="row cb-novo"><button type="button" class="sm" id="cb-novo-b" aria-expanded="false" aria-controls="cb-novo-f">+ Tratamento</button>
      <span class="row cb-novo-f" id="cb-novo-f" hidden>
        <select id="cb-novo-sv" aria-label="Tratamento a acrescentar"><option value="">Escolher o tratamento…</option>${L().servicos.filter(x => x.ativo).map(x => `<option value="${x.id}">${esc(x.nome)} · ${eur(x.preco)}</option>`).join('')}</select>
        <input id="cb-novo-d" maxlength="20" placeholder="Dente (opcional)" aria-label="Dente (opcional)" autocomplete="off">
        <select id="cb-novo-m" aria-label="Médico do tratamento">${c.marcacao.medico_id ? '' : '<option value="">Médico…</option>'}${opts(medicos, c.marcacao.medico_id)}</select>
        <button type="button" class="sm" id="cb-novo-ok">Acrescentar</button></span></div>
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
  let el, form, desenhaLinhas;
  const principal = () => $('footer button.primary', el);
  const atualiza = () => {
    const t = contas();
    sel().forEach(l => { const k = l._k, td = $(`[data-tot="${k}"]`, el), mudou = !l._of && Math.abs(vl(l) - l.total) > 0.004;
      td.innerHTML = l._of ? `<s class="muted">${eur(l.total)}</s> ${eur(0)}` : mudou ? `<s class="muted">${eur(l.total)}</s> <b>${eur(vl(l))}</b>` : eur(l.total);
      const pct = l.maximo > 0 ? (1 - vl(l) / l.maximo) * 100 : 0;
      $(`[data-desc="${k}"]`, el).textContent = mudou ? (pct > 0.004 ? num(Math.round(pct * 100) / 100) + ' %' : '') : l.desconto_pct ? num(l.desconto_pct) + ' %' : '';
      // acima do preço de tabela: não bloqueia, mas avisa antes de emitir
      const av = $(`[data-aj-av="${k}"]`, el), a = acima(l);
      av.hidden = !(a > 0.004); av.textContent = a > 0.004 ? `Vai cobrar ${eur(a)} a mais do que o preço de tabela (${eur(l.maximo)}).` : '';
      if (a > 0.004) $(`[data-ajrow="${k}"]`, el).hidden = false; });
    const mais = r2(sel().reduce((a, l) => a + acima(l), 0));
    // com terceiro pagador, uma só linha diz quem paga o quê (a parte do paciente é o total dos atos desta fatura)
    $('#cb-totais', el).innerHTML = `${t.comp ? `<div class="muted" id="cb-partes">Paciente <span class="num">${eur(t.total)}</span> · ${esc(p.entidade_nome)} <span class="num">${eur(t.comp)}</span></div>`
      : t.abate || t.ofertas ? `<div class="muted">Total dos atos <span class="num">${eur(t.total)}</span></div>` : ''}
      ${t.abate ? `<div class="muted">Adiantamento abatido <span class="num">− ${eur(t.abate)}</span></div>` : ''}
      ${mais > 0.004 ? `<div class="cb-acima" id="cb-acima-t">Inclui <span class="num">${eur(mais)}</span> acima do preço de tabela</div>` : ''}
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
  // o que vai no pedido por um valor alterado: só nas linhas em que alguém mexeu (valor ou motivo)
  const ajuste = l => l._of || (l._v == null && l._m.trim() === (l.ajuste_motivo || '')) ? {} : { valor: vl(l), motivo: l._m.trim() };
  const emitir = async (ctx, extra = {}) => {
    for (const l of sel()) if (l._of && l._mot === 'outro' && !l._txt.trim()) {
      cobErro($(`[data-txt="${l._k}"]`, el), 'Escreva o motivo da oferta'); return false;
    }
    for (const l of sel()) if (!l._of && l._v != null) { // valor alterado: positivo (o servidor confirma); acima do preço de tabela passa, com aviso
      const k = l._k, campo = $(`[data-aj-v="${k}"]`, el);
      const msg = !Number.isFinite(l._v) ? 'Escreva o valor a cobrar' : l._v < 0 ? 'O valor não pode ser negativo' : l._v === 0 ? 'Para não cobrar nada, marque «Oferta»' : '';
      if (msg) { $(`[data-ajrow="${k}"]`, el).hidden = false; cobErro(campo, msg); return false; }
    }
    // mais do dobro do preço de tabela: só com confirmação expressa (um zero a mais é o engano típico)
    const dobro = sel().filter(l => !l._of && l.maximo > 0 && vl(l) > 2 * l.maximo + 0.004);
    if (dobro.length && !extra.confirmar_acima) {
      if (!await confirmDlg(`${dobro.map(l => `Vai cobrar ${eur(vl(l))} por «${l.descricao}»: mais do dobro do preço de tabela (${eur(l.maximo)}).`).join(' ')} Emitir assim mesmo?`, 'Emitir com este valor')) return false;
      extra = { ...extra, confirmar_acima: true };
    }
    const pedido = l => ({ ...(l.nova ? { novo: true, servico_id: l.servico_id, dente: l.dente || undefined, medico_id: l.medico_id || undefined } : { tratamento_id: l.tratamento_id || undefined, servico_id: l.tratamento_id ? undefined : l.servico_id }),
      oferta_motivo: l._of ? l._mot : undefined, oferta_texto: l._of ? l._txt.trim() : undefined, ...ajuste(l) });
    if (st.cheque) {
      let r;
      try {
        r = await POST(url('cobrar'), { linhas: sel().map(pedido), cheque_id: st.cheque.id, cheque_concluir: st.concluir, ...extra });
      } catch (e) {
        if (e.codigo === 'relogio' && !extra.confirmar_relogio) return await confirmDlg(e.message, 'Emitir assim mesmo') ? emitir(ctx, { ...extra, confirmar_relogio: true }) : false;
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
      r = await POST(url('cobrar'), { linhas: sel().map(pedido), nif: form.nif.value.trim(), pagamentos, parcial: t.pago > 0 && t.falta > 0.004, ...extra });
    } catch (e) {
      if (e.codigo === 'relogio' && !extra.confirmar_relogio) return await confirmDlg(e.message, 'Emitir assim mesmo') ? emitir(ctx, { ...extra, confirmar_relogio: true }) : false;
      if (e.codigo === 'valor_acima' && !extra.confirmar_acima) return await confirmDlg(e.message, 'Emitir com este valor') ? emitir(ctx, { ...extra, confirmar_acima: true }) : false;
      if (/NIF/i.test(e.message)) cobErro(form.nif, e.message);
      else { const er = $('#cb-pag-erro', el); er.textContent = e.message; er.classList.remove('limpo'); toast(e.message, true); }
      return false;
    }
    ctx.close();
    cobResultado(r, p, onDone);
    return false;
  };
  ({ el } = modal({ title: `Cobrar: ${p.nome}`, size: 'lg', semCtrlS: true, body,
    buttons: [...(c.n_atos || !mid ? [] : [{ label: 'Sem cobrança…', left: true, onClick: semCobranca }]), { label: 'Cancelar' }, { label: 'Emitir e imprimir', cls: 'primary', onClick: emitir }],
    onOpen: ctx => {
      el = ctx.el; form = $('#cb', el);
      const mudouTotal = () => { if (st.pags.length) { st.pags = []; desenhaPags(); } else atualiza(); }; // os valores já postos nos meios de pagamento deixaram de servir
      // valor alterado: o valor final e o desconto (% ou €, sobre o preço de tabela) são o mesmo número visto de dois lados
      const ajV = (k, v, de) => { // de: 'v' escrito no valor, 'd' escrito no desconto, nada = atalho ou redesenho
        const l = linha(k), iv = $(`[data-aj-v="${k}"]`, el), id = $(`[data-aj-d="${k}"]`, el);
        if (de !== undefined || v !== undefined) l._v = !Number.isFinite(v) ? NaN : Math.abs(r2(v) - l.total) < 0.005 ? null : r2(v); // NaN: campo vazio (o «Emitir» pede o valor)
        if (de !== 'v' && !Number.isNaN(l._v)) iv.value = vl(l).toFixed(2);
        if (de !== 'd') { const d = r2(l._u === 'pct' ? (l.maximo > 0 ? (1 - vl(l) / l.maximo) * 100 : 0) : l.maximo - vl(l)); id.value = d > 0 ? d : ''; }
      };
      const doDesc = k => { const l = linha(k), d = Number($(`[data-aj-d="${k}"]`, el).value) || 0; ajV(k, l._u === 'pct' ? l.maximo * (1 - d / 100) : l.maximo - d, 'd'); mudouTotal(); };
      // (re)desenha as linhas a partir do estado: as que entram nesta cobrança e, por baixo, as que ficam de fora
      desenhaLinhas = foco => {
        const dentro = sel(), fora = todas().filter(l => !l._in), vFora = r2(fora.reduce((a, l) => a + l.total, 0));
        $('#cb-l', el).innerHTML = dentro.map(linhaHtml).join('') || `<tr><td colspan="6" class="muted">Sem atos nesta cobrança. ${fora.length ? 'Junte os que estão por cobrar ou acrescente' : 'Acrescente'} um tratamento${mid && !c.n_atos ? ', ou conclua a consulta sem cobrança (com o motivo)' : ''}.</td></tr>`;
        $('#cb-fora', el).innerHTML = fora.length ? `<tr class="cb-sec"><th colspan="5" scope="colgroup">Por cobrar, fora desta cobrança <span class="muted">· ${fora.length} · <span class="num">${eur(vFora)}</span></span></th>
          <td class="cb-ops">${fora.length > 1 ? `<button type="button" class="sm" id="cb-juntar-todos">Juntar todos</button>` : ''}</td></tr>${fora.map(foraHtml).join('')}` : '';
        $$('[data-of]', el).forEach(x => x.onchange = () => {
          const k = x.dataset.of, l = linha(k);
          l._of = x.checked; $(`[data-ofrow="${k}"]`, el).hidden = !x.checked; $(`[data-ajrow="${k}"]`, el).hidden = x.checked || !l._aj; $(`[data-aj="${k}"]`, el).disabled = x.checked;
          if (x.checked) $(`[data-mot="${k}"]`, el).focus();
          atualiza();
        });
        $$('[data-mot]', el).forEach(x => x.onchange = () => { linha(x.dataset.mot)._mot = x.value; if (x.value === 'outro') $(`[data-txt="${x.dataset.mot}"]`, el).focus(); });
        $$('[data-txt]', el).forEach(x => x.oninput = () => { linha(x.dataset.txt)._txt = x.value; });
        $$('[data-aj]', el).forEach(b => b.onclick = () => { const k = b.dataset.aj, l = linha(k); l._aj = !l._aj; b.setAttribute('aria-expanded', l._aj); $(`[data-ajrow="${k}"]`, el).hidden = !l._aj && !(acima(l) > 0.004); if (l._aj) { const i = $(`[data-aj-v="${k}"]`, el); i.focus(); i.select(); } });
        $$('[data-aj-v]', el).forEach(i => i.oninput = () => { ajV(i.dataset.ajV, i.value === '' ? NaN : Number(i.value), 'v'); mudouTotal(); });
        $$('[data-aj-d]', el).forEach(i => i.oninput = () => doDesc(i.dataset.ajD));
        $$('[data-aj-u]', el).forEach(i => i.onchange = () => { const k = i.dataset.ajU; linha(k)._u = i.value; if ($(`[data-aj-d="${k}"]`, el).value) doDesc(k); });
        $$('[data-aj-m]', el).forEach(i => i.oninput = () => { linha(i.dataset.ajM)._m = i.value; });
        $$('[data-aj-conv]', el).forEach(b => b.onclick = () => { const k = b.dataset.ajConv, l = linha(k), m = $(`[data-aj-m="${k}"]`, el); ajV(k, l.conv.paciente, ''); m.value = l._m = `Parte do paciente: ${l.conv.nome || 'entidade'}`; mudouTotal(); });
        $$('[data-tirar]', el).forEach(b => b.onclick = () => { const l = linha(b.dataset.tirar); if (l.nova) st.novos.splice(st.novos.indexOf(l), 1); else l._in = false; desenhaLinhas(l.nova ? null : l._k); });
        $$('[data-juntar]', el).forEach(b => b.onclick = () => { linha(b.dataset.juntar)._in = true; desenhaLinhas(b.dataset.juntar); });
        const jt = $('#cb-juntar-todos', el); if (jt) jt.onclick = () => { for (const l of todas()) l._in = true; desenhaLinhas(); };
        dentro.forEach(l => ajV(l._k)); // o desconto de cada linha acompanha o valor que ela já tinha
        mudouTotal();
        if (foco) ($(`[data-tirar="${foco}"]`, el) || $(`[data-juntar="${foco}"]`, el))?.focus();
      };
      // acrescentar um tratamento sem sair da janela: o servidor diz o preço (tabela, entidade do paciente); o ato só é criado ao emitir
      const nb = $('#cb-novo-b', el), nf = $('#cb-novo-f', el), nsv = $('#cb-novo-sv', el);
      nb.onclick = () => { nf.hidden = !nf.hidden; nb.setAttribute('aria-expanded', !nf.hidden); if (!nf.hidden) nsv.focus(); };
      $('#cb-novo-ok', el).onclick = () => act(async () => {
        if (!nsv.value) { nsv.focus(); throw new Error('Escolha o tratamento a acrescentar'); }
        const qs = new URLSearchParams({ servico_id: nsv.value, dente: $('#cb-novo-d', el).value.trim(), medico_id: $('#cb-novo-m', el).value });
        const { linha: l } = await GET(`pacientes/${p.id}/cobranca?${qs}`);
        st.novos.push(prepara(l, 'x' + (st.seq++), true));
        nsv.value = ''; $('#cb-novo-d', el).value = '';
        desenhaLinhas(l._k); nsv.focus();
      });
      form.nif.oninput = atualiza;
      const quem = $('#cb-quem', el);
      if (quem) {
        quem.onchange = () => { st.cheque = c.cheques.find(q => String(q.id) === quem.value) || null; $('#cb-chq-fim-l', el).hidden = !st.cheque; $('#cb-chq-erro', el).hidden = true; atualiza(); };
        $('#cb-chq-fim', el).onchange = e => { st.concluir = e.target.checked; atualiza(); };
      }
      $$('[data-meio]', el).forEach(b => b.onclick = () => meio(b.dataset.meio));
      $('#cb-outro-meio', el).onchange = e => { if (e.target.value) meio(e.target.value); e.target.value = ''; };
      // Enter em qualquer campo emite (nos botões faz o que o botão faz; na linha «+ Tratamento», acrescenta)
      form.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.target.closest('button') && !e.isComposing) { e.preventDefault(); (e.target.closest('#cb-novo-f') ? $('#cb-novo-ok', el) : principal()).click(); } });
      desenhaLinhas();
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
  modal({ title: 'Receber adiantamento', semCtrlS: true, body: `<form class="form-grid">
      <div class="s4">${pacField('paciente_id', paciente?.id, paciente?.nome, 'Paciente', true)}</div>
      ${fld('Valor recebido (€) *', inp('valor', '', `required type="number" step="0.01" min="0.01" ${paciente ? 'autofocus' : ''}`), 's2')}
      ${fld('Meio de pagamento', sel('metodo', optsArr(cobMeios().flat())), 's2')}
      ${fld('Tratamento previsto', sel('servico_id', opts(L().servicos, null, { empty: 'Nenhum (ato de saúde isento de IVA)', only: x => x.ativo })), 's4')}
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
