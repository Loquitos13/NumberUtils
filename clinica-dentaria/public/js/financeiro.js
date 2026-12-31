'use strict';
/* Faturação, recibos, conta corrente e orçamentos */
// meios de pagamento e motivos da nota de crédito: meiosPagamento() e motivosNC() em core.js (vêm dos lookups)
const AJUDA_NC = 'A nota de crédito devolve valor (total ou parte). Erros no NIF, no nome ou na descrição corrigem-se com “Anular” e um documento novo.';
const TIPO_NOME = { FT: 'Fatura', FS: 'Fatura simplificada', FR: 'Fatura-recibo', ND: 'Nota de débito', NC: 'Nota de crédito', RC: 'Recibo', RG: 'Recibo', PF: 'Fatura pró-forma', OR: 'Orçamento' };
const TIPOS_EMITIR = [['FR', 'Fatura-recibo · pago no ato'], ['FT', 'Fatura · paga depois'], ['FS', 'Fatura simplificada · até 100 €'], ['PF', 'Fatura pró-forma · sem valor fiscal']];
const DEBITO = ['FT', 'FS', 'FR', 'ND'];
function docChip(tipo) { return `<span class="dt dt-${esc(tipo)}" title="${esc(TIPO_NOME[tipo] || tipo)}">${esc(tipo)}</span>`; }

// estado de um tratamento ao longo do circuito: por fazer → orçamentado → feito → faturado → pago
const ESTADOS_TRAT = [['nec', 'Por fazer'], ['orc', 'Orçamentado'], ['real', 'Feito · por faturar'], ['fat', 'Faturado · por pagar'], ['pago', 'Pago']];
function estadoTrat(t) {
  if (t.cheque_id && t.estado === 'realizado') { // pelo cheque-dentista: quem paga é o SNS, nunca fica "por pagar" do paciente
    const d = 'cheque ' + t.cheque_numero;
    return t.cheque_estado === 'pago' ? { k: 'pago', l: 'Pago', d } : t.cheque_estado === 'faturado' ? { k: 'fat', l: 'Faturado ao SNS', d } : { k: 'real', l: 'Feito', d: 'pelo ' + d };
  }
  if (t.documento_id) return (t.documento_pago || 0) >= (t.documento_total || 0) - 0.005 ? { k: 'pago', l: 'Pago', d: t.documento_numero } : { k: 'fat', l: 'Por pagar', d: t.documento_numero };
  if (t.estado === 'realizado') return { k: 'real', l: 'Feito', d: 'por faturar' };
  if (t.orcamento_id && t.orcamento_estado !== 'recusado') return { k: 'orc', l: 'Orçamentado', d: t.orcamento_numero };
  return { k: 'nec', l: 'Por fazer', d: t.cheque_id ? 'pelo cheque ' + t.cheque_numero : t.marcacao_inicio && t.marcacao_inicio >= isoDate() ? 'agendado ' + fmtDT(t.marcacao_inicio) : '' };
}
function estadoChip(t) { const e = estadoTrat(t); return `<span class="st st-${e.k}">${e.l}</span>${e.d ? ` <span class="muted small num">${esc(e.d)}</span>` : ''}`; }

// ---------- editor de linhas (documentos e orçamentos) ----------
function linhasEditor(root, linhas, onChange) {
  const lk = L();
  const draw = () => {
    // table-layout fixed: as larguras são respeitadas e a Descrição fica com o espaço que sobra
    const al = (c, i) => `aria-label="${c}, linha ${i + 1}"`;
    root.innerHTML = `<div class="tbl-wrap" style="max-height:none"><table class="t" style="table-layout:fixed"><thead><tr><th style="width:18%">Serviço</th><th>Descrição</th><th style="width:58px">Dente</th>
      <th style="width:56px">Qtd</th><th style="width:78px">Preço</th><th style="width:60px">Desc.%</th><th style="width:138px">IVA</th><th class="right" style="width:86px">Total</th><th style="width:56px"><span class="sr-only">Remover</span></th></tr></thead>
      <tbody>${linhas.map((l, i) => `<tr data-i="${i}">
        <td>${sel('servico_id', opts(ativos(lk.servicos), l.servico_id, { empty: 'Por escolher', label: s => `${s.codigo || ''} ${s.nome}` }), al('Serviço', i))}</td>
        <td>${inp('descricao', l.descricao, al('Descrição', i))}</td><td>${inp('dente', l.dente, al('Dente', i))}</td>
        <td>${inp('qtd', l.qtd ?? 1, 'type="number" step="1" min="0" ' + al('Quantidade', i))}</td><td>${inp('preco', l.preco ?? 0, 'type="number" step="0.01" ' + al('Preço', i))}</td>
        <td>${inp('desconto_pct', l.desconto_pct ?? 0, 'type="number" step="0.01" ' + al('Desconto %', i))}</td><td>${sel('iva_id', ivaOpts(ivaFix(l).iva_id), al('IVA', i))}</td>
        <td class="right bold" data-tot></td><td>${l.tratamento_id ? '<span title="Tratamento associado" class="muted"><i data-ic="tooth"></i></span>' : ''}<button type="button" class="ghost sm icon" data-rm aria-label="Remover linha ${i + 1}"><i data-ic="x"></i></button></td></tr>`).join('')}</tbody></table></div>
      <div class="row between" style="margin-top:8px"><button type="button" class="sm" data-add>Adicionar linha</button>
      <div id="le-tot" class="right"></div></div>`;
    $$('tr[data-i]', root).forEach(tr => {
      const i = Number(tr.dataset.i);
      $$('input, select', tr).forEach(inpEl => inpEl.addEventListener(inpEl.tagName === 'SELECT' ? 'change' : 'input', () => {
        const l = linhas[i];
        l[inpEl.name] = inpEl.type === 'number' ? Number(inpEl.value) : inpEl.value;
        if (inpEl.name === 'servico_id') {
          const s = byId(lk.servicos, inpEl.value);
          if (s) { l.servico_id = s.id; l.descricao = s.nome; l.preco = s.preco; l.iva_id = s.iva_id; l.iva = s.iva; ivaFix(l); draw(); return; }
        }
        if (inpEl.name === 'iva_id') { l.iva_id = Number(inpEl.value); l.iva = byId(lk.ivas, l.iva_id)?.taxa ?? 0; }
        totals();
      }));
      $('[data-rm]', tr).onclick = () => { linhas.splice(i, 1); draw(); };
    });
    $('[data-add]', root).onclick = () => { linhas.push(ivaFix({ qtd: 1, preco: 0, desconto_pct: 0 })); draw(); };
    totals();
  };
  const totals = () => {
    let base = 0, iva = 0;
    $$('tr[data-i]', root).forEach(tr => {
      const l = linhas[Number(tr.dataset.i)];
      const n = { preco: Number(l.preco) || 0, qtd: Number(l.qtd) || 0, desconto_pct: Number(l.desconto_pct) || 0 };
      const b = totLinha(n), t = totLinha({ ...n, iva: Number(l.iva) || 0 });
      base += b; iva += t - b; $('[data-tot]', tr).textContent = eur(t);
    });
    $('#le-tot', root).innerHTML = `Base: ${eur(base)} · IVA: ${eur(iva)} · <b style="font-size:1.15rem">Total: ${eur(base + iva)}</b>`;
    onChange && onChange(Math.round((base + iva) * 100) / 100);
  };
  draw();
}

// ---------- emitir fatura / fatura-recibo / nota de crédito ----------
// meios de pagamento de um documento pago no ato: uma linha por meio; com um só meio, o valor acompanha o total
function pagamentosEditor(root, total) {
  const METODOS = meiosPagamento();
  let pags = [{ metodo: METODOS[0], valor: null }]; // valor null = "o total"
  const valor = p => p.valor ?? total();
  const draw = foco => {
    root.innerHTML = `<fieldset style="border:0;padding:0;margin:0"><legend class="f">Meios de pagamento</legend>
      ${pags.map((p, i) => `<div class="row" data-pg="${i}" style="margin-bottom:4px"><select name="pg_metodo" aria-label="Meio de pagamento ${i + 1}" style="width:190px">${optsArr(METODOS, p.metodo)}</select>
        <input name="pg_valor" type="number" step="0.01" min="0" value="${valor(p).toFixed(2)}" aria-label="Valor do pagamento ${i + 1} (€)" style="width:110px;text-align:right">
        ${pags.length > 1 ? `<button type="button" class="ghost sm icon" data-rm aria-label="Remover pagamento ${i + 1}"><i data-ic="x"></i></button>` : ''}</div>`).join('')}
      <div class="row"><button type="button" class="sm" data-add>Outro meio</button><span id="pg-falta" class="small" role="status"></span></div></fieldset>`;
    $$('[data-pg]', root).forEach(el => {
      const p = pags[Number(el.dataset.pg)];
      $('select', el).onchange = e => { p.metodo = e.target.value; };
      $('input', el).oninput = e => { p.valor = Number(e.target.value) || 0; falta(); };
      const rm = $('[data-rm]', el); if (rm) rm.onclick = () => { pags.splice(pags.indexOf(p), 1); if (pags.length === 1) pags[0].valor = null; draw('add'); };
    });
    $('[data-add]', root).onclick = () => { pags.forEach(p => { p.valor = valor(p); }); pags.push({ metodo: METODOS[1], valor: Math.max(0, r2(total() - soma())) }); draw('novo'); };
    if (foco === 'novo') $$('select', root).at(-1).focus(); else if (foco === 'add') $('[data-add]', root).focus();
    falta();
  };
  const soma = () => r2(pags.reduce((a, p) => a + valor(p), 0));
  const falta = () => {
    const d = r2(total() - soma()), el = $('#pg-falta', root); if (!el) return;
    el.className = 'small ' + (Math.abs(d) < 0.005 ? 'muted' : 'danger');
    el.textContent = Math.abs(d) < 0.005 ? '' : d > 0 ? `Falta ${eur(d)}` : `Excede o total em ${eur(-d)}`;
  };
  draw();
  return {
    // quando o total muda: um só meio por tocar acompanha-o
    total: () => { if (pags.length === 1 && pags[0].valor === null) { const i = $('input', root); if (i) i.value = total().toFixed(2); } falta(); },
    ler: () => pags.map(p => ({ metodo: p.metodo, valor: r2(valor(p)) })).filter(p => p.valor > 0), soma,
  };
}
// cliente: nome da entidade de um documento de origem sem paciente (fatura do cheque-dentista, fatura a uma seguradora) — a nota de crédito sai para a mesma entidade
async function emitirDocumento({ paciente, cliente, tratamentos = [], linhas, tipo = 'FR', ref, onDone } = {}) {
  const lk = L();
  const ent = paciente ? byId(lk.entidades, paciente.entidade_id) : null;
  linhas = linhas || tratamentos.map(t => ({ servico_id: t.servico_id, tratamento_id: t.id, descricao: t.descricao, dente: t.dente, qtd: 1, preco: t.preco,
    desconto_pct: t.desconto_pct ?? ent?.desconto_pct ?? 0, iva: t.iva ?? 0, iva_id: t.iva_id }));
  if (!linhas.length) linhas.push(ivaFix({ qtd: 1, preco: 0, desconto_pct: ent?.desconto_pct || 0 }));
  let total = 0, pg;
  const medDefault = tratamentos[0]?.medico_id || paciente?.medico_id || App.user.medico_id;
  const nc = tipo === 'NC';
  modal({ title: nc ? `Nota de crédito: ref. ${ref.numero}` : 'Emitir documento', size: 'lg', semCtrlS: true, body: `<form class="form-grid">
    <div class="s2">${cliente ? fld('Cliente', `<input value="${esc(cliente)}" disabled>`) : pacField('paciente_id', paciente?.id, paciente?.nome, 'Paciente', true)}</div>
    ${fld('Tipo de documento', sel('tipo', nc ? optsArr([[tipo, TIPO_NOME[tipo]]]) : optsArr(TIPOS_EMITIR, tipo), paciente ? 'autofocus' : ''))}
    ${fld('Data *', inp('data', isoDate(), `type="date" required max="${isoDate()}"`))}
    ${nc ? fld('Motivo *', sel('ref_motivo', optsArr(motivosNC())), 's2') + `<p class="s4 small muted" style="margin:0">${esc(AJUDA_NC)}</p>`
    : fld('NIF do cliente', inp('nif', paciente?.nif, 'inputmode="numeric" maxlength="9" placeholder="Consumidor final"'))}
    ${fld('Médico', sel('medico_id', opts(lk.medicos, medDefault, { empty: 'Por escolher', only: x => x.ativo })), nc ? 's2' : '')}
    <div class="s4" id="ed-linhas"></div>
    <div class="s4" id="ed-pag"></div>
    ${fld('Observações', inp('notas', ''), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Emitir', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!cliente && !f.paciente_id) throw new Error('Escolha o paciente');
    const ls = linhas.filter(l => l.descricao);
    if (!ls.length) throw new Error('Adicione pelo menos uma linha com descrição');
    if (!(total > 0)) throw new Error('O total do documento deve ser superior a zero');
    if (f.tipo === 'FS' && total > 100) throw new Error('A fatura simplificada só pode ser usada até 100 € em prestações de serviços (art. 40.º do CIVA). Use fatura-recibo.');
    const pago = ['FR', 'FS'].includes(f.tipo), pagamentos = pago ? pg.ler() : undefined;
    if (f.tipo === 'FR' && Math.abs(pg.soma() - total) > 0.004) throw new Error(`Os pagamentos (${eur(pg.soma())}) têm de somar o total da fatura-recibo (${eur(total)}). Se o paciente paga só uma parte, emita uma fatura e depois o recibo.`);
    if (pago && pg.soma() > total + 0.004) throw new Error(`Os pagamentos (${eur(pg.soma())}) excedem o total (${eur(total)})`);
    if (!await confirmDlg(`Emitir ${TIPO_NOME[f.tipo]} no valor de ${eur(total)}? Depois de emitido só pode ser anulado.`, 'Emitir')) return false;
    const { pg_metodo, pg_valor, ...campos } = f;
    const d = await POSTemitir('documentos', { ...campos, paciente_id: cliente ? null : Number(f.paciente_id), medico_id: f.medico_id ? Number(f.medico_id) : null, linhas: ls, ref_documento_id: ref?.id,
      entidade_id: paciente?.entidade_id || null, pagamentos });
    toast(`${d.tipo_nome} ${d.numero} emitido(a)`);
    onDone && onDone(d); verDocumento(d.id);
  } }],
  onOpen: c => {
    const form = $('form', c.body);
    bindPacField(form, 'paciente_id', p => { paciente = p; if (form.nif) form.nif.value = p.nif || ''; });
    pg = pagamentosEditor($('#ed-pag', c.body), () => total);
    linhasEditor($('#ed-linhas', c.body), linhas, t => { total = t; pg.total(); });
    const met = () => $('#ed-pag', c.body).classList.toggle('hidden', !['FR', 'FS'].includes(form.tipo.value));
    form.tipo.onchange = met; met();
  } });
}

// ---------- recibo (liquida uma ou várias faturas, nunca mais do que elas têm em dívida) ----------
const AJUDA_ADIANT = 'Para receber dinheiro sem fatura, ou a mais do que está em dívida, use «Receber adiantamento».';
async function emitirRecibo({ paciente, documento, documentos: preSel, onDone } = {}) {
  const sel0 = new Set((preSel || (documento ? [documento.id] : null) || []).map(Number));
  let max = 0; // em dívida nas faturas escolhidas
  modal({ title: 'Receber pagamento', size: 'lg', semCtrlS: true, body: `<form class="form-grid">
    <div class="s4">${pacField('paciente_id', paciente?.id, paciente?.nome, 'Paciente', true)}</div>
    <div class="s4" id="rc-docs"></div>
    ${fld('Valor recebido (€) *', inp('valor', '', `required type="number" step="0.01" min="0.01" ${paciente ? 'autofocus' : ''}`))}
    ${fld('Meio de pagamento', sel('metodo', optsArr(meiosPagamento())))}${fld('Data', inp('data', isoDate(), 'type="date"'))}<div></div>
    <div class="s4 small muted" id="rc-max"></div>
    ${fld('Notas', inp('notas', ''), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Emitir recibo', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha o paciente');
    const ids = $$('[data-rcd]:checked', c.body).map(x => Number(x.dataset.rcd));
    if (!ids.length) throw new Error('Escolha pelo menos uma fatura. ' + AJUDA_ADIANT);
    const campo = $('form', c.body).valor;
    if (Number(f.valor) > max + 0.004) { cobErro(campo, `O valor passa o que está em dívida nas faturas escolhidas (${eur(max)}). O resto recebe-se em «Receber adiantamento».`); return false; }
    let d;
    try { d = await POSTemitir('recibos', { ...f, paciente_id: Number(f.paciente_id), documento_ids: ids }); }
    catch (e) { if (e.status !== 400) throw e; cobErro(campo, e.message); return false; } // o erro do servidor fica junto ao campo
    toast(`Recibo ${d.numero} emitido`); onDone && onDone(d); verDocumento(d.id);
  } }],
  onOpen: c => {
    const form = $('form', c.body);
    const adiant = pid => { c.close(); receberAdiantamento({ paciente: { id: pid, nome: $('[data-pac]', form).value }, onDone }); };
    const carregar = async pid => {
      const docs = await GET(`pacientes/${pid}/em-aberto`);
      const box = $('#rc-docs', c.body);
      if (!sel0.size) docs.forEach(d => sel0.add(d.id));
      box.innerHTML = docs.length ? `<label class="f">Documentos em aberto</label><div class="tbl-wrap" style="max-height:220px">${table(docs, [
        { h: '', f: d => `<input type="checkbox" data-rcd="${d.id}" ${sel0.has(d.id) ? 'checked' : ''}>` }, { h: 'Documento', f: d => `${docChip(d.tipo)} <span class="cod">${esc(d.numero)}</span>` },
        { h: 'Data', f: d => fmtDate(d.data) }, { h: 'Total', cls: 'right', f: d => eur(d.total) }, { h: 'Em dívida', cls: 'right', f: d => `<b class="danger">${eur(d.em_divida)}</b>` }])}</div>`
        : '<div class="alert info">Sem faturas em aberto. Para receber dinheiro antes do tratamento, emita uma fatura-recibo de adiantamento. <button type="button" class="sm" id="rc-adiant">Receber adiantamento</button></div>';
      const ad = $('#rc-adiant', box); if (ad) ad.onclick = () => adiant(pid);
      // o valor proposto é o que está em dívida nas faturas escolhidas, e é também o máximo do campo
      const soma = () => {
        max = r2(docs.filter(d => $(`[data-rcd="${d.id}"]`, box)?.checked).reduce((s, d) => s + d.em_divida, 0));
        form.valor.value = form.valor.max = max.toFixed(2);
      };
      $$('[data-rcd]', box).forEach(x => x.onchange = soma); soma();
      $('#rc-max', c.body).innerHTML = docs.length ? 'O recibo não pode passar o que está em dívida nas faturas escolhidas. Dinheiro a mais? <button type="button" class="sm" id="rc-mais">Receber adiantamento</button>' : '';
      const mais = $('#rc-mais', c.body); if (mais) mais.onclick = () => adiant(pid);
    };
    bindPacField(form, 'paciente_id', p => { sel0.clear(); carregar(p.id); });
    if (paciente) carregar(paciente.id);
  } });
}

// ---------- visualizar / imprimir documento ----------
// O documento é sempre o HTML feito no servidor (impressao.js) a partir do que ficou gravado.
async function docHtml(url) {
  const r = await fetch('/api/' + url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'Não foi possível obter o documento');
  return r.text();
}
// imprime numa moldura escondida; o POST …/impressao devolve o HTML e conta a impressão (a seguinte já sai "2.ª via"). url: 'documentos/<id>/html' ou 'orcamentos/<id>/html'
async function imprimirDoc(url) {
  const r = await fetch('/api/' + url.replace(/\/html.*$/, '/impressao'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'Não foi possível obter o documento');
  const html = await r.text();
  $('#doc-print')?.remove();
  const f = document.createElement('iframe');
  f.id = 'doc-print'; f.title = 'Impressão do documento'; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;left:-9999px;top:0;width:210mm;height:297mm;border:0';
  // w.focus() leva o foco do teclado para a moldura: depois de imprimir devolve-se a quem o tinha (senão o Enter em «Feito» perdia-se)
  f.onload = () => { const w = f.contentWindow; (w.document.fonts?.ready || Promise.resolve()).then(() => {
    const foco = document.activeElement; w.focus(); w.print();
    window.focus(); if (foco?.isConnected && foco !== f) foco.focus();
  }); };
  f.setAttribute('sandbox', SANDBOX_DOC); f.srcdoc = html; document.body.prepend(f); // no início: o último filho de <body> tem de continuar a ser o modal aberto (Esc, Tab)
}
// o HTML do documento nunca corre scripts (M4): same-origin para a página lhe chegar, modals para poder imprimir
const SANDBOX_DOC = 'allow-same-origin allow-modals';
// moldura com o documento tal como vai para o papel
function docMoldura(html, titulo) {
  const f = document.createElement('iframe');
  f.title = titulo; f.tabIndex = 0; f.setAttribute('sandbox', SANDBOX_DOC); f.srcdoc = html; // com foco, as setas percorrem o documento
  // Esc com o foco dentro da moldura também fecha a janela (o teclado não fica preso no documento)
  f.onload = () => f.contentDocument.addEventListener('keydown', e => { if (e.key === 'Escape') { f.focus(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); } });
  f.style.cssText = 'display:block;width:100%;height:62vh;min-height:320px;border:1px solid var(--rule);border-radius:var(--r);background:#e4e5e7';
  return f;
}
function docSituacao(d) {
  if (d.estado === 'anulado') return '<span class="st st-anul">Anulado</span>';
  if (!DEBITO.includes(d.tipo)) return '<span class="st st-real">Emitido</span>';
  const pago = d.pago ?? r2((d.total || 0) - (d.em_divida || 0));
  return pago >= d.total - 0.005 ? '<span class="st st-pago">Pago</span>' : `<span class="st st-fat">Por pagar</span> <span class="small danger num">${eur(d.total - pago)}</span>`;
}
const docMarcas = d => (d.formacao ? ' <span class="badge">Formação</span>' : '') + (d.legado ? ' <span class="badge" title="Documento anterior à faturação certificada">Anterior</span>' : '');
// anular documentos e orçamentos: só administrador e receção (o servidor responde 403 aos outros perfis)
const podeAnular = () => ['admin', 'rececao'].includes(App.user.perfil);
// pede o motivo da anulação e anula (url: documentos/:id/anular ou orcamentos/:id/anular)
function anularDlg(numero, url, onDone) {
  modal({ title: `Anular ${numero}`, size: 'sm', semCtrlS: true, body: `<form>
    ${fld('Motivo da anulação *', inp('motivo', '', 'required maxlength="200" autofocus'))}
    <p class="small muted" style="margin:8px 0 0">O documento não é apagado: fica marcado como anulado, com o motivo. Use “Anular” para erros nos dados (NIF, nome, descrição) e emita um documento novo; para devolver valor, use a nota de crédito.</p></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Anular documento', cls: 'danger', onClick: async c => {
    const motivo = $('input[name=motivo]', c.body).value.trim();
    if (!motivo) throw new Error('Indique o motivo da anulação');
    await POST(url, { motivo }); toast(`${numero} anulado`); onDone();
  } }] });
}
async function verDocumento(id) {
  const d = await GET('documentos/' + id);
  const html = await docHtml(`documentos/${id}/html`);
  const emitido = d.estado === 'emitido', titulo = `${d.tipo_nome} ${d.numero}`;
  const body = document.createElement('div');
  const serie = d.legado ? '' : (String(d.numero).match(/^\S+ (.+)\/\d+$/) || [])[1] || '';
  const h4 = d.hash ? d.hash[0] + d.hash[10] + d.hash[20] + d.hash[30] : '';
  const facto = (l, v) => `<div><dt class="muted small">${l}</dt><dd style="margin:0">${v}</dd></div>`;
  body.innerHTML = `<dl class="row" style="gap:6px 22px;margin:0 0 10px;align-items:flex-start">
    ${facto('Situação', docSituacao(d) + docMarcas(d))}
    ${d.legado ? facto('Faturação certificada', 'Documento anterior: sem validade fiscal') : `${facto('ATCUD', `<span class="cod">${esc(d.atcud || '-')}</span>`)}
    ${facto('Assinatura', h4 ? `<span class="num" title="1.º, 11.º, 21.º e 31.º caracteres da assinatura">${esc(h4)}</span>` : '<span class="muted">os recibos não são assinados</span>')}
    ${facto('Série', `<span class="num">${esc(serie)}</span>`)}
    ${facto('Ambiente', d.ambiente === 'producao' ? 'Produção' : 'Preparação <span class="muted small">(sem validade fiscal)</span>')}`}
    ${facto('Impressões', d.impressoes ? `<span class="num">${d.impressoes}</span>` : '<span class="muted">ainda não impresso</span>')}
    ${d.estado === 'anulado' && d.estado_motivo ? facto('Motivo da anulação', esc(d.estado_motivo)) : ''}</dl>`;
  body.appendChild(docMoldura(html, `Pré-visualização de ${titulo}`));
  const reabrir = () => { render(); verDocumento(id); };
  const buttons = [], corrige = App.user.perfil !== 'medico'; // o médico não anula nem emite notas de crédito (o servidor responde 403)
  if (podeAnular() && emitido && !d.legado) buttons.push({ label: 'Anular', cls: 'danger', left: true, onClick: () => { anularDlg(d.numero, `documentos/${d.id}/anular`, reabrir); } });
  if (corrige && emitido && DEBITO.includes(d.tipo) && !d.legado) buttons.push({ label: 'Nota de crédito', onClick: async () => {
    // documento a uma entidade (sem paciente): a nota de crédito vai para a mesma entidade
    const p = d.paciente_id ? await GET('t/pacientes/' + d.paciente_id) : null;
    emitirDocumento({ paciente: p, cliente: p ? null : d.cliente_nome || d.entidade_nome || 'Entidade do documento de origem', tipo: 'NC', ref: d, linhas: d.linhas.map(l => ({ servico_id: l.servico_id, tratamento_id: l.tratamento_id, descricao: l.descricao, dente: l.dente, qtd: l.qtd, preco: l.preco, desconto_pct: l.desconto_pct, iva: l.iva, iva_id: l.iva_id })), onDone: () => render() });
  } });
  if (d.em_divida > 0 && d.paciente_id) buttons.push({ label: 'Receber pagamento', onClick: () => emitirRecibo({ paciente: { id: d.paciente_id, nome: d.paciente_nome }, documento: d, onDone: () => render() }) });
  if (d.paciente_id) buttons.push({ label: 'Enviar por e-mail', onClick: async () => {
    const p = await GET('t/pacientes/' + d.paciente_id);
    const para = await promptDlg(`Enviar ${titulo}`, 'E-mail do destinatário', p.email || '');
    if (!para) return false;
    await act(() => POST(`documentos/${d.id}/email`, { ...(para !== p.email ? { para } : {}), mensagem: `Exmo(a). Sr(a). ${p.nome},\n\nSegue o documento ${d.numero}.\n\nCom os melhores cumprimentos,\n${L().config.clinica_nome || ''}` }), 'Documento enviado para ' + para);
    return false;
  } });
  buttons.push({ label: d.impressoes ? '2.ª via' : 'Imprimir', cls: 'primary', onClick: async () => { await imprimirDoc(`documentos/${id}/html`); reabrir(); } });
  modal({ title: titulo, size: 'lg', semAlteracoes: true, body, buttons });
}

// ---------- conta corrente (ficha do paciente) ----------
async function tabContaCorrente(el, p) {
  const cc = await GET(`pacientes/${p.id}/contacorrente`);
  // a conta numa frase: o saldo é o único número grande, e só a vermelho quando há dívida
  el.innerHTML = `<div class="row between cc-topo"><p class="cc-resumo">${cc.movimentos.length ? `<span class="cc-saldo"><span class="muted">${cc.saldo > 0 ? 'Em dívida' : cc.saldo < 0 ? 'Crédito' : 'Saldo'}</span> <b class="num ${cc.saldo > 0 ? 'danger' : cc.saldo < 0 ? 'ok' : ''}">${eur(Math.abs(cc.saldo))}</b></span>
      <span class="muted">Faturado <span class="num">${eur(cc.faturado)}</span> · pago <span class="num">${eur(cc.pago)}</span>${cc.creditos ? ` · notas de crédito <span class="num">${eur(cc.creditos)}</span>` : ''}</span>` : ''}</p>
    <div class="row"><button id="cc-print">Extrato</button><button id="cc-rc">Receber pagamento</button><button class="primary" id="cc-fr">Novo documento</button></div></div>
    <div class="card">
    <div class="fichas-sm fichas-linhas">${table(cc.movimentos, [
      { h: 'Data', cls: 'f-meta f-data', f: m => fmtDate(m.data) }, { h: 'Documento', cls: 'f-quem', f: m => `<a href="#" class="cod" data-doc="${m.documento_id}">${esc(m.numero)}</a>` },
      { h: 'Descrição', cls: 'f-linha', f: m => esc(m.descricao) + (m.anulado ? ' <span class="badge danger">anulado</span>' : '') },
      { h: 'Débito', cls: 'right f-meta', f: m => m.debito ? '<span class="f-rot">Débito </span>' + eur(m.debito) : '' }, { h: 'Crédito', cls: 'right f-meta', f: m => m.credito ? '<span class="f-rot">Crédito </span>' + eur(m.credito) : '' },
      { h: 'Saldo', cls: 'right bold f-val', f: m => '<span class="f-rot">Saldo </span>' + eur(m.saldo) },
    ], { rowCls: m => m.anulado ? 'off' : '', empty: 'Sem movimentos' })}</div></div>`;
  $$('[data-doc]', el).forEach(a => a.onclick = e => { e.preventDefault(); verDocumento(Number(a.dataset.doc)); });
  $('#cc-fr').onclick = () => emitirDocumento({ paciente: p, onDone: () => render() });
  $('#cc-rc').onclick = () => emitirRecibo({ paciente: p, onDone: () => render() });
  $('#cc-print').onclick = () => printHTML(`<div class="doc"><div class="dh">${cabecalhoClinica()}<div><h2>Extrato de conta corrente</h2>${fmtDate(isoDate())}</div></div>
    <p><b>${esc(p.nome)}</b> · Processo ${esc(p.numero)} · NIF ${esc(p.nif || '')}</p><table><tr><th>Data</th><th>Documento</th><th>Descrição</th><th class="right">Débito</th><th class="right">Crédito</th><th class="right">Saldo</th></tr>
    ${cc.movimentos.filter(m => !m.anulado).map(m => `<tr><td>${fmtDate(m.data)}</td><td>${esc(m.numero)}</td><td>${esc(m.descricao)}</td><td class="right">${m.debito ? eur(m.debito) : ''}</td><td class="right">${m.credito ? eur(m.credito) : ''}</td><td class="right">${eur(m.saldo)}</td></tr>`).join('')}</table>
    <p class="right"><b>Saldo: ${eur(cc.saldo)}</b></p></div>`);
}

// ---------- página de faturação ----------
route('faturacao', async (view, [sub = 'documentos', dia]) => {
  view.innerHTML = `<div class="page-head"><h1>Faturação</h1><div class="spacer"></div>
    <button id="fx-rc">Receber pagamento</button><button class="primary" id="fx-new">Novo documento</button></div>
    ${secTabs(SEC_FAT, sub === 'documentos' ? '#/faturacao' : '#/faturacao/' + sub)}
    <div id="fx-body"></div>`;
  $('#fx-new').onclick = () => emitirDocumento({ onDone: () => render() });
  $('#fx-rc').onclick = () => emitirRecibo({ onDone: () => render() });
  const body = $('#fx-body');
  if (sub === 'devedores') {
    const rows = await GET('devedores');
    const cols = [{ h: 'N.º', f: r => esc(r.numero) }, { h: 'Paciente', f: r => `<b>${esc(r.nome)}</b>` }, { h: 'Telemóvel', f: r => esc(r.telemovel) },
      { h: 'Faturado', cls: 'right', f: r => eur(r.faturado) }, { h: 'Pago', cls: 'right', f: r => eur(r.pago) },
      { h: 'Saldo', cls: 'right', f: r => `<b class="${r.saldo > 0 ? 'danger' : 'ok'}">${eur(r.saldo)}</b>` }];
    body.innerHTML = `<div class="card"><div class="row end" style="margin-bottom:8px"><span class="muted">Total em dívida: <b class="danger">${eur(rows.filter(r => r.saldo > 0).reduce((s, r) => s + r.saldo, 0))}</b></span><button class="sm" id="dv-csv">Exportar</button></div>
      ${table(rows, cols, { onClick: r => go(`#/paciente/${r.id}/cc`), empty: 'Ninguém deve nada: não há saldos por pagar.' })}</div>`;
    $('#dv-csv').onclick = () => downloadCSV('saldos-pacientes', rows, cols);
    return;
  }
  if (sub === 'caixa') {
    const de = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : isoDate();
    const docs = await GET(`documentos?de=${de}&ate=${de}`);
    const st = await GET(`estatisticas?de=${de}&ate=${de}&sem_divida=1`);
    body.innerHTML = `<div class="card"><div class="row">${fld('Dia', `<input type="date" id="cx-d" value="${de}">`)}<div class="spacer"></div><button id="cx-print">Imprimir fecho</button></div>
      <div class="facts">${st.kpi.faturado == null ? '' : `<div class="fact"><div class="l">${st.ambito === 'medico' ? 'Os meus atos faturados' : 'Faturado'}</div><div class="v">${eur(st.kpi.faturado)}</div></div>`}
      ${st.kpi.recebido == null ? '' : `<div class="fact"><div class="l">Recebido</div><div class="v ok">${eur(st.kpi.recebido)}</div></div>`}
      <div class="fact"><div class="l">${st.ambito === 'clinica' ? 'Documentos' : 'Documentos dos meus pacientes'}</div><div class="v">${docs.length}</div></div></div>
      ${st.ambito === 'clinica' ? `<h2 class="h-card">Recebimentos por método</h2>${st.recebMetodo.length ? hbars(st.recebMetodo, { label: 'metodo', value: 'total', fmt: eur }) : '<div class="muted">Ainda não entrou nenhum pagamento neste dia.</div>'}` : ''}
      <h2 class="h-card" style="margin-top:16px">Documentos do dia</h2>${docs.length ? docsTable(docs) : '<div class="muted">Sem documentos emitidos neste dia.</div>'}</div>`;
    $('#cx-d').onchange = e => { if (e.target.value) go('#/faturacao/caixa/' + e.target.value); };
    bindDocsTable(body);
    $('#cx-print').onclick = () => printHTML(`<div class="doc"><div class="dh">${cabecalhoClinica()}<div><h2>Fecho de caixa</h2>${fmtDate(de)}</div></div>
      <p>Faturado: <b>${eur(st.kpi.faturado)}</b> · Recebido: <b>${eur(st.kpi.recebido)}</b></p>
      <table><tr><th>Método</th><th class="right">Valor</th></tr>${st.recebMetodo.map(r => `<tr><td>${esc(r.metodo)}</td><td class="right">${eur(r.total)}</td></tr>`).join('')}</table>
      <table><tr><th>Documento</th><th>Paciente</th><th class="right">Total</th><th>Estado</th></tr>${docs.map(d => `<tr><td>${esc(d.numero)}</td><td>${esc(d.paciente_nome)}</td><td class="right">${eur(d.total)}</td><td>${esc(d.estado)}</td></tr>`).join('')}</table></div>`);
    return;
  }
  const f = JSON.parse(body.dataset.f || 'null') || { de: isoDate().slice(0, 8) + '01', ate: isoDate(), tipo: '' };
  body.innerHTML = `<div class="card"><div class="row" style="margin-bottom:10px">${fld('De', `<input type="date" id="fx-de" value="${f.de}">`)}${fld('Até', `<input type="date" id="fx-ate" value="${f.ate}">`)}
    ${fld('Tipo', `<select id="fx-tipo">${optsArr([['', 'Todos'], ...Object.entries(TIPO_NOME)], f.tipo)}</select>`)}<div class="spacer"></div><button id="fx-csv">Exportar</button></div><div id="fx-list"></div></div>`;
  const load = async () => {
    const q = { de: $('#fx-de').value, ate: $('#fx-ate').value, tipo: $('#fx-tipo').value };
    body.dataset.f = JSON.stringify(q);
    const docs = await ultima('documentos', GET(`documentos?de=${q.de}&ate=${q.ate}&tipo=${q.tipo}`));
    const ativos = docs.filter(d => d.estado === 'emitido');
    const tot = ativos.reduce((s, d) => s + (DEBITO.includes(d.tipo) ? d.total : d.tipo === 'NC' ? -d.total : 0), 0);
    $('#fx-list').innerHTML = docs.length ? docsTable(docs) + `<div class="row end" style="margin-top:8px"><span>${pl(docs.length, 'documento')} · Total faturado (líq. NC): <b>${eur(tot)}</b></span></div>`
      : `<div class="empty">Sem documentos entre ${fmtDate(q.de)} e ${fmtDate(q.ate)}${q.tipo ? ' deste tipo' : ''}. Alargue as datas ou emita um documento novo.</div>`;
    bindDocsTable($('#fx-list'));
    $('#fx-csv').onclick = () => downloadCSV('documentos', docs, DOC_COLS);
  };
  ['#fx-de', '#fx-ate', '#fx-tipo'].forEach(s => $(s).onchange = load);
  await load();
});
const DOC_COLS = [
  { h: 'Data', f: d => fmtDate(d.data) }, { h: 'Documento', f: d => `${docChip(d.tipo)} <span class="cod">${esc(d.numero)}</span>${docMarcas(d)}`, csv: d => d.numero }, { h: 'Tipo', f: d => esc(TIPO_NOME[d.tipo]) },
  { h: 'Cliente', f: d => esc(d.cliente_nome || d.paciente_nome), csv: d => d.cliente_nome || d.paciente_nome },
  { h: 'NIF', f: d => d.legado ? esc(d.paciente_nif) : d.cliente_nif === '999999990' ? '<span class="muted">Consumidor final</span>' : esc(d.cliente_nif), csv: d => d.legado ? d.paciente_nif : d.cliente_nif },
  { h: 'Total', cls: 'right', f: d => eur(d.total), csv: d => String(d.total).replace('.', ',') },
  { h: 'Situação', f: docSituacao, csv: d => d.estado === 'anulado' ? 'anulado' : !DEBITO.includes(d.tipo) ? 'emitido' : (d.pago || 0) >= d.total - 0.005 ? 'pago' : 'por pagar' },
];
function docsTable(docs) { return `<div class="tbl-wrap">${table(docs, DOC_COLS, { rowCls: d => d.estado === 'anulado' ? 'off' : '', onClick: () => {} }).replace('<table', `<table data-docs='${esc(JSON.stringify(docs.map(d => d.id)))}'`)}</div>`; }
function bindDocsTable(root) {
  $$('table[data-docs]', root).forEach(t => {
    const ids = JSON.parse(t.dataset.docs);
    t.addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) verDocumento(ids[Number(tr.dataset.i)]); });
  });
}

// ---------- orçamentos ----------
const ORC_EST = { aberto: ['Em aberto', 'warn'], aceite: ['Aceite', 'ok'], recusado: ['Recusado', 'danger'], anulado: ['Anulado', ''] };
const orcRascunho = o => !o.documento_id && o.estado === 'aberto';
const ORC_COLS = [
  { h: 'Número', f: o => `<b>${esc(o.numero)}</b>` }, { h: 'Data', f: o => fmtDate(o.data) }, { h: 'Paciente', f: o => esc(o.paciente_nome) },
  { h: 'Médico', f: o => esc(o.medico_nome) }, { h: 'Validade', f: o => `${fmtDate(o.validade)}${o.estado === 'aberto' && o.validade < isoDate() ? ' <span class="badge danger">expirado</span>' : ''}` },
  { h: 'Total', cls: 'right', f: o => eur(o.total) }, { h: 'Estado', f: o => orcRascunho(o) ? '<span class="badge">Rascunho</span>' : `<span class="badge ${ORC_EST[o.estado]?.[1]}">${ORC_EST[o.estado]?.[0] || esc(o.estado)}</span>` },
];
route('orcamentos', async (view) => {
  view.innerHTML = `<div class="page-head"><h1>Faturação</h1><div class="spacer"></div>
    <select id="or-est" aria-label="Estado do orçamento" style="width:auto">${optsArr([['', 'Todos'], ['aberto', 'Em aberto'], ['aceite', 'Aceites'], ['recusado', 'Recusados'], ['anulado', 'Anulados']], 'aberto')}</select>
    <button class="primary" id="or-new">Novo orçamento</button></div>${secTabs(SEC_FAT, '#/orcamentos')}<div class="card" id="or-list"></div>`;
  const load = async () => {
    const rows = await ultima('orcamentos', GET('orcamentos?estado=' + $('#or-est').value));
    $('#or-list').innerHTML = table(rows, ORC_COLS, { onClick: o => verOrcamento(o.id), empty: 'Sem orçamentos' });
  };
  $('#or-est').onchange = load;
  $('#or-new').onclick = () => editOrcamento(null, {});
  await load();
});
async function tabOrcamentosPac(el, p) {
  const rows = await GET('orcamentos?paciente_id=' + p.id);
  el.innerHTML = `<div class="card"><div class="row end" style="margin-bottom:10px"><button class="primary" id="op-new">Novo orçamento</button></div>${table(rows, ORC_COLS, { onClick: o => verOrcamento(o.id), empty: 'Sem orçamentos' })}</div>`;
  $('#op-new', el).onclick = () => editOrcamento(null, { paciente: p });
}
async function editOrcamento(id, { paciente, linhas } = {}) {
  const lk = L();
  const o = id ? await GET('orcamentos/' + id) : { data: isoDate(), medico_id: paciente?.medico_id || App.user.medico_id, linhas: linhas || [] };
  const ls = o.linhas.map(l => ({ ...l }));
  if (!ls.length) ls.push(ivaFix({ qtd: 1, preco: 0, desconto_pct: byId(lk.entidades, paciente?.entidade_id)?.desconto_pct || 0 }));
  modal({ title: id ? `Orçamento ${o.numero}` : 'Novo orçamento', size: 'lg', body: `<form class="form-grid">
    <div class="s2">${pacField('paciente_id', o.paciente_id ?? paciente?.id, o.paciente_nome ?? paciente?.nome, 'Paciente', true)}</div>
    ${fld('Médico', sel('medico_id', opts(lk.medicos, o.medico_id, { empty: 'Por escolher', only: x => x.ativo })))}${fld('Data', inp('data', o.data, 'type="date"'))}
    <div class="s4" id="oe-linhas"></div>${fld('Observações / condições', txt('notas', o.notas), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha o paciente');
    const payload = { ...f, paciente_id: Number(f.paciente_id), medico_id: f.medico_id ? Number(f.medico_id) : null, linhas: ls.filter(l => l.descricao) };
    if (!payload.linhas.length) throw new Error('Adicione pelo menos uma linha');
    const r = id ? await PUT('orcamentos/' + id, { ...payload, estado: o.estado }) : await POST('orcamentos', payload);
    toast('Orçamento guardado'); verOrcamento(r.id); if (['orcamentos', 'paciente'].includes(App.current)) render();
  } }],
  onOpen: c => { bindPacField($('form', c.body), 'paciente_id'); linhasEditor($('#oe-linhas', c.body), ls); convOrcamento($('#oe-linhas', c.body), ls, $('form', c.body)); } });
}
// resumo no ecrã de um rascunho (o rascunho não se imprime: só o orçamento emitido é um documento)
function orcResumo(o) {
  return `<p style="margin-top:0"><b>${esc(o.paciente_nome)}</b> <span class="muted">(proc. ${esc(o.paciente_numero)})</span>${o.medico_nome ? ' · ' + esc(o.medico_nome) : ''} · ${fmtDate(o.data)} · válido até ${fmtDate(o.validade)}</p>
    ${table(o.linhas, [{ h: 'Tratamento', f: l => esc(l.descricao) }, { h: 'Dente', f: l => esc(l.dente) }, { h: 'Qtd', cls: 'right', f: l => num(l.qtd) }, { h: 'Preço', cls: 'right', f: l => eur(l.preco) },
      { h: 'Desc.', cls: 'right', f: l => l.desconto_pct ? num(l.desconto_pct) + '%' : '' }, { h: 'Total', cls: 'right', f: l => eur(totLinha(l)) }])}
    <p class="right" style="font-size:1.15rem"><b>Total: ${eur(o.total)}</b></p>${convOrcResumo(o)}${o.notas ? `<p>${esc(o.notas).replace(/\n/g, '<br>')}</p>` : ''}
    <p class="small muted" style="margin-bottom:0">Rascunho: pode editar à vontade. “Emitir” dá-lhe número e assinatura para o entregar ao paciente; depois disso só se imprime ou anula.</p>`;
}
async function verOrcamento(id) {
  const o = await GET('orcamentos/' + id);
  const rasc = orcRascunho(o), reabrir = () => { render(); verOrcamento(id); };
  const linhasDoc = () => o.linhas.map(l => ({ servico_id: l.servico_id, tratamento_id: l.tratamento_id, descricao: l.descricao, dente: l.dente, qtd: l.qtd, preco: l.preco, desconto_pct: l.desconto_pct, iva: l.iva, iva_id: l.iva_id }));
  const buttons = [];
  let body = orcResumo(o);
  if (rasc) {
    buttons.push({ label: 'Eliminar', cls: 'danger', left: true, onClick: async () => {
      if (!await confirmDlg('Eliminar este rascunho de orçamento?', 'Eliminar', true)) return false;
      await DEL('orcamentos/' + id); toast('Orçamento eliminado'); render();
    } });
    buttons.push({ label: 'Editar', onClick: () => editOrcamento(id) });
    buttons.push({ label: 'Pró-forma', onClick: async () => {
      if (!await confirmDlg(`Emitir uma fatura pró-forma de ${eur(o.total)} com estas linhas? Não serve de fatura nem regista pagamento.`, 'Emitir pró-forma')) return false;
      const d = await POSTemitir('documentos', { tipo: 'PF', paciente_id: o.paciente_id, medico_id: o.medico_id, notas: o.notas, linhas: linhasDoc().map(l => ({ ...l, tratamento_id: null })) });
      toast(`${d.tipo_nome} ${d.numero} emitida`); verDocumento(d.id);
    } });
    buttons.push({ label: 'Emitir', cls: 'primary', onClick: async () => {
      if (!await confirmDlg(`Emitir o orçamento de ${eur(o.total)}? Fica com número e assinatura; depois já não se edita (só se imprime ou anula).`, 'Emitir')) return false;
      const e = await POST(`orcamentos/${id}/emitir`); toast(`Orçamento ${e.numero} emitido`); reabrir();
    } });
  } else {
    if (o.documento_id) {
      const d = await GET('documentos/' + o.documento_id);
      body = document.createElement('div');
      body.appendChild(docMoldura(await docHtml(`orcamentos/${id}/html`), `Pré-visualização do orçamento ${o.numero}`));
      if (o.estado !== 'anulado' && podeAnular()) buttons.push({ label: 'Anular', cls: 'danger', left: true, onClick: () => { anularDlg(o.numero, `orcamentos/${id}/anular`, reabrir); } });
      buttons.push({ label: d.impressoes ? '2.ª via' : 'Imprimir', cls: o.estado === 'aberto' ? '' : 'primary', onClick: async () => { await imprimirDoc(`orcamentos/${id}/html`); reabrir(); } });
    } else buttons.push({ label: 'Eliminar', cls: 'danger', left: true, onClick: async () => { // orçamentos antigos, aceites ou recusados sem nunca terem sido emitidos
      if (!await confirmDlg('Eliminar este orçamento?', 'Eliminar', true)) return false;
      await DEL('orcamentos/' + id); toast('Orçamento eliminado'); render();
    } });
    if (o.estado === 'aberto') {
      buttons.push({ label: 'Recusado pelo paciente', onClick: async () => { await POST(`orcamentos/${id}/recusar`); toast('Orçamento recusado'); render(); } });
      if (o.documento_id) buttons.push(orcAssinarBtn(o)); // o paciente assina a aceitação (consentimentos.js)
      buttons.push({ label: 'Aceite (criar plano)', cls: 'primary', onClick: async () => {
        await POST(`orcamentos/${id}/aceitar`); toast('Orçamento aceite: tratamentos adicionados ao plano'); go(`#/paciente/${o.paciente_id}/tratamentos`);
      } });
    }
  }
  modal({ title: `Orçamento ${o.numero}: ${rasc ? 'Rascunho' : ORC_EST[o.estado]?.[0] || o.estado}`, size: 'lg', semAlteracoes: true, body, buttons });
}
