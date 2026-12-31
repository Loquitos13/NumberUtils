'use strict';
/* Cheque-dentista (PNPSO): lista em Faturação › Cheques-dentista, separador na ficha do paciente e as janelas de registar, ligar atos e receber.
   Cores: vermelho = por fazer (por utilizar, a caducar, por faturar); cinzento = à espera do SNS; azul = pago. */
const CHQ_COR = { por_utilizar: 'danger', em_tratamento: 'danger', utilizado: 'danger', faturado: '', pago: 'ok', caducado: '', anulado: '' };
const CHQ_ORDEM = [['', 'Por escolher'], ['1', '1.º cheque'], ['2', '2.º cheque'], ['3', '3.º cheque'], ['4', '4.º cheque']];
const chqGere = () => ['admin', 'rececao'].includes(App.user?.perfil);
const chqPrazo = c => !c.ativo ? '' : c.dias < 0 ? 'validade ultrapassada' : c.dias === 0 ? 'caduca hoje' : c.alerta ? `caduca em ${c.dias} dia${c.dias > 1 ? 's' : ''}` : '';
function chequeChip(c) {
  const prazo = chqPrazo(c);
  return `<span class="badge ${CHQ_COR[c.estado] || ''}">${esc(c.estado_nome)}</span>${prazo ? ` <span class="danger small nowrap">${prazo}</span>` : ''}`;
}
// ação principal da linha, conforme o estado (uma só; o resto vai para "Mais ⋯")
function chqAcao(c) {
  if (!chqGere()) return ['por_utilizar', 'em_tratamento'].includes(c.estado) ? ['atos', 'Ligar atos'] : null;
  return { por_utilizar: ['marcar', 'Marcar consulta'], em_tratamento: ['faturar', 'Concluir e faturar'], utilizado: ['faturar', 'Faturar'], faturado: ['pago', 'Dar como pago'], pago: ['doc', 'Ver fatura'] }[c.estado] || null;
}
function chqMais(c) {
  if (!chqGere()) return [];
  const aberto = ['por_utilizar', 'em_tratamento', 'utilizado', 'caducado'].includes(c.estado);
  return [['por_utilizar', 'em_tratamento'].includes(c.estado) && ['atos', 'Ligar atos…'], c.estado === 'em_tratamento' && ['concluir', 'Concluir sem faturar'], c.estado === 'utilizado' && ['reabrir', 'Reabrir tratamento'],
    c.documento_id && c.estado !== 'pago' && ['doc', 'Ver fatura'], c.recibo_id && ['recibo', 'Ver recibo'], c.estado === 'pago' && (c.recibo_id ? ['anular-recibo', 'Anular recibo…'] : ['desfazer', 'Desfazer «pago»']), aberto && ['editar', 'Editar…'], aberto && ['anular', 'Anular cheque…']].filter(Boolean);
}
const chqAcoesHtml = c => {
  const a = chqAcao(c), mais = chqMais(c).filter(([k]) => !a || k !== a[0]);
  return `${a ? `<button class="sm ${['faturar', 'pago'].includes(a[0]) ? 'primary' : ''}" data-chq="${a[0]}" data-id="${c.id}">${a[1]}</button>` : ''}${mais.length ? ` <details class="mais"><summary class="btn sm" aria-label="Mais ações para o cheque ${esc(c.numero)}">Mais ⋯</summary>
    <div class="mais-menu" role="menu">${mais.map(([k, l]) => `<button role="menuitem" data-chq="${k}" data-id="${c.id}">${l}</button>`).join('')}</div></details>` : ''}`;
};

// liga os botões [data-chq] de um contentor às ações; `rows` são os cheques visíveis, `redo` redesenha
function chqLigar(root, rows, redo, paciente) {
  $$('[data-chq]', root).forEach(b => b.onclick = async () => {
    const c = byId(rows, b.dataset.id), a = b.dataset.chq, det = b.closest('details'); if (det) det.open = false;
    const p = paciente || { id: c.paciente_id, nome: c.paciente_nome };
    try {
      if (a === 'marcar') return openMarcacao({ paciente: { id: p.id, nome: p.nome }, medico_id: c.medico_id, onSaved: redo });
      if (a === 'atos') return chequeAtos(c, redo);
      if (a === 'editar') return chequeForm(c, p, redo);
      if (a === 'doc') return verDocumento(c.documento_id);
      if (a === 'recibo') return verDocumento(c.recibo_id);
      // desfazer o "pago" é anular o recibo, pelo caminho de sempre (documentos/:id/anular): o cheque volta a faturado, por receber
      if (a === 'anular-recibo') return anularDlg(c.recibo_numero, `documentos/${c.recibo_id}/anular`, () => { toast(`O cheque n.º ${c.numero} voltou a faturado, por receber`); redo(); });
      if (a === 'pago') return chequePago(c, redo);
      if (a === 'faturar') return await chequeFaturar(c, redo);
      if (a === 'concluir' || a === 'reabrir' || a === 'desfazer') {
        await POST(`cheques/${c.id}/estado`, { estado: { concluir: 'utilizado', reabrir: 'em_tratamento', desfazer: 'faturado' }[a] });
        toast({ concluir: 'Tratamento concluído: falta faturar o cheque', reabrir: 'Tratamento reaberto', desfazer: 'O cheque voltou a faturado, por receber' }[a]); return redo();
      }
      if (a === 'anular') {
        const motivo = await promptDlg(`Anular o cheque n.º ${c.numero}`, 'Motivo (ex.: registado por engano, devolvido)');
        if (motivo === null) return;
        await POST(`cheques/${c.id}/estado`, { estado: 'anulado', motivo });
        toast(c.n_atos ? 'Cheque anulado: os atos dele voltaram a ficar por cobrar ao paciente' : 'Cheque anulado'); return redo();
      }
    } catch (e) { chqErro(e); }
  });
}
// a entidade pagadora por preencher é o erro que mais vai aparecer no princípio: leva direto ao sítio
function chqErro(e) {
  if (e.codigo === 'cheque_entidade' && App.user.perfil === 'admin') return confirmDlg(e.message, 'Abrir a configuração').then(ok => ok && go('#/config/cheque'));
  toast(e.message, true);
}
async function chequeFaturar(c, redo, extra = {}) {
  if (!extra.confirmar_relogio && !await confirmDlg(`Emitir a fatura do cheque n.º ${c.numero} (${eur(c.valor)}) à entidade pagadora? ${c.estado === 'em_tratamento' ? 'O tratamento fica dado como concluído.' : ''}`, 'Emitir fatura')) return;
  let r;
  try { r = await POST(`cheques/${c.id}/faturar`, extra); } catch (e) {
    if (e.codigo === 'relogio' && !extra.confirmar_relogio && await confirmDlg(e.message, 'Emitir assim mesmo')) return chequeFaturar(c, redo, { confirmar_relogio: true });
    return chqErro(e);
  }
  toast(`Cheque n.º ${c.numero} faturado: ${r.documento.numero}`); redo();
  verDocumento(r.documento.id);
}
function chequePago(c, redo) {
  modal({ title: `Recebido do SNS: cheque n.º ${c.numero}`, size: 'sm', semCtrlS: true, body: `<form class="form-grid">
      <div class="s4 small muted">${esc(c.documento_numero || '')} · ${eur(c.valor)} · ${esc(c.paciente_nome || '')}</div>
      ${fld('Data do pagamento', inp('data', isoDate(), `type="date" max="${isoDate()}" required autofocus`), 's2')}${fld('Meio', sel('metodo', optsArr(meiosPagamento(), 'Transferência')), 's2')}
      <div class="s4 small muted">É emitido o recibo da fatura, em nome da entidade pagadora e com esta data. A fatura fica saldada.</div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Dar como pago', cls: 'primary', onClick: async x => {
    const f = readForm($('form', x.body));
    if (!f.data) throw new Error('Indique a data do pagamento');
    let r;
    try { r = await POST(`cheques/${c.id}/estado`, { estado: 'pago', ...f }); } catch (e) {
      if (e.codigo !== 'relogio' || !await confirmDlg(e.message, 'Emitir assim mesmo')) throw e;
      r = await POST(`cheques/${c.id}/estado`, { estado: 'pago', ...f, confirmar_relogio: true });
    }
    toast(r.recibo_numero ? `Cheque n.º ${c.numero} dado como pago: recibo ${r.recibo_numero}` : 'Cheque dado como pago'); redo();
    if (r.recibo_id) verDocumento(r.recibo_id);
  } }] });
}

// registar / editar um cheque: o número e a validade bastam; o resto vem por omissão
async function chequeForm(c, p, onSaved) {
  const cfg = (await GET('cheques/config')).config; // tipos ativos e valores por omissão
  const novo = !c; c = c || { tipo: cfg.tipos[0][0], medico_id: p?.medico_id };
  const omissao = ordem => cfg.inicial_desde && String(ordem) === '1' && isoDate() >= cfg.inicial_desde ? cfg.valor_inicial : cfg.valor;
  modal({ title: novo ? 'Registar cheque-dentista' : `Cheque-dentista n.º ${c.numero}`, body: `<form class="form-grid">
      ${p ? '' : `<div class="s4">${pacField('paciente_id', '', '', 'Paciente', true)}</div>`}
      ${fld('Número do cheque *', inp('numero', c.numero, `required maxlength="40" autocomplete="off" placeholder="como vem no cheque" ${p ? 'autofocus' : ''}`), 's2')}
      ${fld('Válido até *', inp('validade', c.validade, `type="date" required ${novo ? `min="${isoDate()}"` : ''}`), 's2')}
      ${cfg.tipos.length > 1 ? fld('Tipo', sel('tipo', optsArr(cfg.tipos, c.tipo)), 's2') : ''}
      ${fld('Ordem', sel('ordem', optsArr(CHQ_ORDEM, String(c.ordem ?? ''))), cfg.tipos.length > 1 ? 's2' : '')}${fld('Valor (€)', inp('valor', c.valor ?? '', `type="number" step="0.01" min="0.01" placeholder="${num(omissao(c.ordem))}"`))}
      ${fld('Data de emissão', inp('data_emissao', c.data_emissao, `type="date" max="${isoDate()}"`), cfg.tipos.length > 1 ? 's2' : 's2')}
      ${fld('Médico', sel('medico_id', opts(L().medicos, c.medico_id, { empty: 'Por escolher', only: x => x.ativo || x.id === c.medico_id })), 's2')}${fld('Notas', inp('notas', c.notas, 'maxlength="300"'), 's2')}
    </form>`, buttons: [{ label: 'Cancelar' }, { label: novo ? 'Registar' : 'Guardar', cls: 'primary', onClick: async x => {
    const f = readForm($('form', x.body));
    const pid = p?.id || Number(f.paciente_id);
    if (!pid) throw new Error('Escolha o paciente');
    if (!f.numero.trim()) throw new Error('Escreva o número do cheque');
    if (!f.validade) throw new Error('Indique a validade (a data que vem no cheque)');
    const corpo = { numero: f.numero, validade: f.validade, ordem: f.ordem, data_emissao: f.data_emissao, medico_id: f.medico_id ? Number(f.medico_id) : null, notas: f.notas, ...(f.tipo ? { tipo: f.tipo } : {}), ...(f.valor ? { valor: f.valor } : {}) }; // vazio (null): fica o valor por omissão, que o servidor conhece
    novo ? await POST('cheques', { ...corpo, paciente_id: pid }) : await PUT('cheques/' + c.id, corpo);
    toast(novo ? 'Cheque-dentista registado' : 'Cheque guardado'); onSaved && onSaved();
  } }], onOpen: x => {
    const form = $('form', x.body);
    if (!p) { bindPacField(form, 'paciente_id', () => form.numero.focus()); $('[data-pac="paciente_id"]', form).focus(); }
    form.ordem.onchange = () => { form.valor.placeholder = num(omissao(form.ordem.value)); };
  } });
}

// escolher os atos do paciente que vão pelo cheque (feitos ou planeados, ainda sem fatura nem oferta)
async function chequeAtos(c, redo) {
  const trat = (await GET(`pacientes/${c.paciente_id}/tratamentos`)).filter(t => t.cheque_id === c.id || (!t.cheque_id && !t.documento_id && !t.oferta_motivo));
  const antes = new Set(trat.filter(t => t.cheque_id === c.id).map(t => t.id));
  modal({ title: `Atos pelo cheque n.º ${c.numero}`, semCtrlS: true, body: trat.length ? `<p class="muted small" style="margin:0 0 8px">Os atos marcados são pagos pelo SNS (${eur(c.valor)} pelo cheque): não ficam por cobrar ao paciente.</p>
      <div class="tbl-wrap">${table(trat, [
    { h: '', f: t => `<input type="checkbox" data-t="${t.id}" ${antes.has(t.id) ? 'checked' : ''} aria-label="Pelo cheque: ${esc(t.descricao)}">` },
    { h: 'Data', cls: 'nowrap num', f: t => fmtDate(t.data) }, { h: 'Dente', cls: 'num', f: t => esc(t.dente || '') }, { h: 'Ato', f: t => esc(t.descricao) },
    { h: 'Estado', cls: 'nowrap', f: t => t.estado === 'realizado' ? '<span class="badge ok">Feito</span>' : '<span class="badge danger">Por fazer</span>' }, { h: 'Tabela', cls: 'right nowrap', f: t => eur(liqTrat(t)) }])}</div>`
    : '<div class="empty">Este paciente não tem atos por faturar. Registe o tratamento (odontograma ou separador Tratamentos) e volte aqui.</div>',
  buttons: [{ label: 'Cancelar' }, ...(trat.length ? [{ label: 'Guardar', cls: 'primary', onClick: async x => {
    const agora = new Set($$('[data-t]', x.body).filter(i => i.checked).map(i => Number(i.dataset.t)));
    const ligar = [...agora].filter(id => !antes.has(id)), desligar = [...antes].filter(id => !agora.has(id));
    if (ligar.length || desligar.length) { await POST(`cheques/${c.id}/atos`, { ligar, desligar }); toast('Atos do cheque guardados'); }
    redo && redo();
  } }] : [])] });
}

// ---------- "Pago por" no odontograma e na consulta ----------
// cheques que o paciente pode usar agora (por utilizar ou em tratamento, dentro da validade); sem cheques na ficha nem se pergunta ao servidor
const chequesAtivos = async p => p.cheques?.total ? (await GET(`cheques?paciente_id=${p.id}&estado=ativos`)).rows.filter(c => !c.fora_de_prazo) : [];
// escolha compacta para os atos que se registam a seguir; sem cheque ativo não aparece nada
const pagoPorHtml = (chqs, escolhido) => !chqs.length ? '' : `<div class="pago-por"><span class="small muted" id="pago-por-l">Pago por</span><span class="seg" role="group" aria-labelledby="pago-por-l">
    <button type="button" data-pago="" class="${escolhido ? '' : 'on'}" aria-pressed="${!escolhido}">Paciente</button>${chqs.map(c => `<button type="button" data-pago="${c.id}" class="${escolhido === c.id ? 'on' : ''}" aria-pressed="${escolhido === c.id}"
      title="Cheque-dentista n.º ${esc(c.numero)} · ${eur(c.valor)} · válido até ${fmtDate(c.validade)}: paga o SNS, o paciente não paga">Cheque n.º ${esc(c.numero)}</button>`).join('')}</span></div>`;
// marca de um ato numa lista: "Cheque" (carregar desliga, enquanto o cheque não estiver faturado) ou, havendo cheque ativo, "+ Cheque" para o ligar
function chequeMarca(t, chqs) {
  if (t.cheque_id) {
    return ['faturado', 'pago'].includes(t.cheque_estado) ? `<span class="badge chq-m" title="Faturado ao SNS pelo cheque-dentista n.º ${esc(t.cheque_numero)}">Cheque</span>`
      : `<button type="button" class="badge chq-m" data-chq-des="${t.id}" title="Pago pelo cheque-dentista n.º ${esc(t.cheque_numero)}. Carregue para voltar a ser pago pelo paciente." aria-label="Cheque n.º ${esc(t.cheque_numero)}: retirar ${esc(t.descricao)} do cheque">Cheque</button>`;
  }
  return chqs.length && !t.documento_id && !t.oferta_motivo ? `<button type="button" class="badge chq-m nao" data-chq-lig="${t.id}" title="Passar para o cheque-dentista: paga o SNS, o paciente não paga" aria-label="Passar ${esc(t.descricao)} para o cheque-dentista">+ Cheque</button>` : '';
}
// liga as marcas de um contentor: usa a rota de sempre (cheques/:id/atos), que valida paciente, validade, fatura e perfil
function chequeMarcasLigar(root, trat, chqs, escolhido, redo) {
  const mudar = (b, fn, msg) => { b.onclick = async () => { b.disabled = true; try { await fn(); toast(msg()); } catch (e) { toast(e.message, true); } redo(); }; };
  $$('[data-chq-des]', root).forEach(b => { const t = byId(trat, b.dataset.chqDes); mudar(b, () => POST(`cheques/${t.cheque_id}/atos`, { desligar: [t.id] }), () => `${t.descricao}: volta a ser pago pelo paciente`); });
  $$('[data-chq-lig]', root).forEach(b => { const t = byId(trat, b.dataset.chqLig), c = byId(chqs, escolhido()) || chqs[0];
    mudar(b, () => POST(`cheques/${c.id}/atos`, { ligar: [t.id] }), () => `${t.descricao}: pago pelo cheque n.º ${c.numero}`); });
}

// ---------- ficha do paciente: separador "Cheque-dentista" ----------
async function tabCheques(el, p) {
  const r = await GET(`cheques?paciente_id=${p.id}`), redo = () => render();
  const atos = c => c.atos.length ? c.atos.map(t => `<div class="small">${t.estado === 'realizado' ? '' : '<span class="badge danger">por fazer</span> '}${t.dente ? `<b class="num">${esc(t.dente)}</b> ` : ''}${esc(t.descricao)} <span class="muted num">${fmtDate(t.data)}</span></div>`).join('')
    : '<span class="muted small">Sem atos ligados</span>';
  el.innerHTML = `<div class="card"><div class="row" style="margin-bottom:10px"><h2 class="h-card" style="margin:0">Cheque-dentista</h2><div class="spacer"></div>
      ${chqGere() ? '<button class="primary" id="chq-novo">Registar cheque</button>' : ''}</div>
    ${chqGere() && r.entidade && !r.entidade.configurada && r.rows.length ? `<div class="alert" style="margin-bottom:10px">Falta o NIF da entidade que paga os cheques: sem ele não se emite a fatura. ${App.user.perfil === 'admin' ? '<a href="#/config/cheque">Preencher</a>' : 'Peça ao administrador para o preencher em Configuração › Cheque-dentista.'}</div>` : ''}
    <div class="tbl-wrap fichas-sm fichas-linhas chq-l">${table(r.rows, [
    { h: 'N.º', cls: 'nowrap f-quem', f: c => `<span class="f-rot">Cheque </span><b class="num">${esc(c.numero)}</b>${c.ordem ? ` <span class="muted small">${c.ordem}.º</span>` : ''}` },
    { h: 'Válido até', cls: 'nowrap num f-meta', f: c => `<span class="f-rot">até </span>${fmtDate(c.validade)}` }, { h: 'Estado', cls: 'f-est', f: chequeChip },
    { h: 'Atos pelo cheque', cls: 'f-linha', f: atos }, { h: 'Valor', cls: 'right nowrap f-val', f: c => eur(c.valor) },
    { h: 'Fatura', cls: 'nowrap f-linha', f: c => c.documento_id ? `<a href="#" data-chq="doc" data-id="${c.id}" class="num">${esc(c.documento_numero)}</a>${c.pago_em ? `<div class="small muted">pago ${fmtDate(c.pago_em)}${c.recibo_id ? ` · <a href="#" data-chq="recibo" data-id="${c.id}" class="num">${esc(c.recibo_numero)}</a>` : ''}</div>` : ''}` : '' },
    { h: '', cls: 'right nowrap f-fim', f: chqAcoesHtml },
  ], { empty: 'Sem cheques-dentista registados. Quando o paciente trouxer um, registe o número e a validade.', rowCls: c => ['caducado', 'anulado'].includes(c.estado) ? 'off' : '' })}</div></div>`;
  if ($('#chq-novo')) $('#chq-novo').onclick = () => chequeForm(null, p, redo);
  chqLigar(el, r.rows, redo, p);
}

// ---------- Faturação › Cheques-dentista: a lista para conferir com o SISO ----------
const CHQ = { estado: '', mes: '' };
route('cheques', async view => {
  const r = await GET(`cheques?estado=${CHQ.estado}&mes=${CHQ.mes}`), t = r.totais, redo = () => render();
  const cols = [
    { h: 'N.º do cheque', cls: 'nowrap', f: c => `<b class="num">${esc(c.numero)}</b>` },
    { h: 'Paciente', f: c => `<a href="#/paciente/${c.paciente_id}/cheques">${esc(c.paciente_nome)}</a>` }, { h: 'Utente SNS', cls: 'num', f: c => esc(c.paciente_sns || '') },
    { h: 'Médico', f: c => esc(c.medico_nome || '') }, { h: 'Válido até', cls: 'nowrap num', f: c => fmtDate(c.validade) },
    { h: 'Estado', f: chequeChip, csv: c => c.estado_nome }, { h: 'Atos', cls: 'right num', f: c => c.n_feitos + (c.n_atos > c.n_feitos ? ` <span class="muted">+${c.n_atos - c.n_feitos}</span>` : ''), csv: c => c.n_feitos },
    { h: 'Valor', cls: 'right nowrap', f: c => eur(c.valor), csv: c => String(c.valor).replace('.', ',') },
    { h: 'Fatura', cls: 'nowrap', f: c => c.documento_id ? `<a href="#" data-chq="doc" data-id="${c.id}" class="num">${esc(c.documento_numero)}</a>` : '', csv: c => c.documento_numero || '' },
    { h: 'Faturado em', cls: 'nowrap num', f: c => fmtDate(c.documento_data) }, { h: 'Recebido em', cls: 'nowrap num', f: c => fmtDate(c.pago_em) },
    { h: 'Recibo', cls: 'nowrap', f: c => c.recibo_id ? `<a href="#" data-chq="recibo" data-id="${c.id}" class="num">${esc(c.recibo_numero)}</a>` : '', csv: c => c.recibo_numero || '' },
  ];
  // no ecrã: menos colunas (o utente SNS vai por baixo do nome; a data vai com a fatura e com o recibo). O ficheiro exportado leva as colunas todas (cols).
  const vis = [{ ...cols[0], cls: 'nowrap f-meta', f: c => `<span class="f-rot">Cheque </span><b class="num">${esc(c.numero)}</b>` },
    { h: 'Paciente', cls: 'f-quem', f: c => `<a href="#/paciente/${c.paciente_id}/cheques">${esc(c.paciente_nome)}</a>${c.paciente_sns ? `<div class="small muted num">SNS ${esc(c.paciente_sns)}</div>` : ''}` },
    { ...cols[3], cls: 'f-fora' }, { ...cols[4], cls: 'nowrap num f-meta', f: c => `<span class="f-rot">até </span>${fmtDate(c.validade)}` }, { ...cols[5], cls: 'f-est' }, { ...cols[6], cls: 'right num f-fora' }, { ...cols[7], cls: 'right nowrap f-val' },
    { h: 'Fatura', cls: 'nowrap f-linha', f: c => c.documento_id ? `${cols[8].f(c)}<div class="small muted num">${fmtDate(c.documento_data)}</div>` : '' },
    { h: 'Recebido', cls: 'nowrap f-fora', f: c => c.pago_em ? `<span class="num">${fmtDate(c.pago_em)}</span>${c.recibo_id ? `<div class="small">${cols[11].f(c)}</div>` : ''}` : '' },
    { h: '', cls: 'right nowrap f-fim', f: chqAcoesHtml }];
  view.innerHTML = `<div class="page-head"><h1>Faturação</h1><div class="spacer"></div>${chqGere() ? '<button class="primary" id="chq-novo">Registar cheque</button>' : ''}</div>
    ${secTabs(SEC_FAT, '#/cheques')}
    ${chqGere() && r.entidade && !r.entidade.configurada ? `<div class="alert" id="chq-ent">Falta o NIF da entidade que paga os cheques-dentista (a ULS da área da clínica): sem ele não se emite a fatura. ${App.user.perfil === 'admin' ? '<a href="#/config/cheque">Preencher em Configuração › Cheque-dentista</a>' : 'Peça ao administrador para o preencher em Configuração › Cheque-dentista.'}</div>` : ''}
    <div class="facts"><div class="fact"><div class="l">Por faturar</div><div class="v ${t.por_faturar ? 'danger' : ''}">${eur(t.por_faturar)}</div><div class="small muted">em tratamento ou concluídos</div></div>
      <div class="fact"><div class="l">Faturado por receber</div><div class="v">${eur(t.por_receber)}</div><div class="small muted">à espera do SNS</div></div>
      <div class="fact"><div class="l">Recebido</div><div class="v ok">${eur(t.recebido)}</div><div class="small muted">${CHQ.mes ? 'no mês escolhido' : 'desde sempre'}</div></div></div>
    <div class="card"><div class="row" style="margin-bottom:10px">
      <select id="chq-estado" aria-label="Estado" style="width:auto">${optsArr([['', 'Todos os estados'], ['ativos', 'Por utilizar e em tratamento'], ...r.estados], CHQ.estado)}</select>
      <input type="month" id="chq-mes" aria-label="Mês" value="${esc(CHQ.mes)}" style="width:auto"> ${CHQ.mes ? '<button class="sm ghost" id="chq-mes-x">Todos os meses</button>' : ''}
      <div class="spacer"></div><span class="muted small">${pl(r.rows.length, 'cheque')}</span><button class="sm" id="chq-csv">Exportar</button></div>
      <div class="tbl-wrap fichas-sm fichas-linhas chq-l">${table(r.rows, vis, { empty: CHQ.estado || CHQ.mes ? 'Nenhum cheque com este filtro.' : 'Ainda não há cheques-dentista. Quando um paciente trouxer um, registe o número e a validade em «Registar cheque».', rowCls: c => ['caducado', 'anulado'].includes(c.estado) ? 'off' : '' })}</div>
      <div class="small muted" style="margin-top:6px">O mês é o da validade (cheques por usar), o da fatura (faturados) ou o do recebimento (pagos).</div></div>`;
  $('#chq-estado').onchange = e => { CHQ.estado = e.target.value; render(); };
  $('#chq-mes').onchange = e => { CHQ.mes = e.target.value; render(); };
  if ($('#chq-mes-x')) $('#chq-mes-x').onclick = () => { CHQ.mes = ''; render(); };
  $('#chq-csv').onclick = () => downloadCSV('cheques-dentista' + (CHQ.mes ? '-' + CHQ.mes : ''), r.rows, cols);
  if ($('#chq-novo')) $('#chq-novo').onclick = () => chequeForm(null, null, redo);
  chqLigar(view, r.rows, redo);
});

// ---------- Configuração › Cheque-dentista ----------
async function chequeConfig(body, admin) {
  const r = await GET('cheques/config'), e = r.entidade, cf = r.config, TODOS = r.tipos;
  const ativos = cf.tipos.map(t => t[0]);
  body.innerHTML = `<form class="form-grid">
      <div class="s4"><h2 class="h-card">Entidade que paga os cheques ${e.configurada ? '<span class="badge ok">Feito</span>' : '<span class="badge danger">Por preencher</span>'}</h2>
        <p class="muted small" style="margin:0">A fatura de cada cheque sai em nome desta entidade. Pela Portaria n.º 123/2026/1 (art. 23.º) é a ULS da área da clínica: confirme com a ULS ou com o contabilista o nome, o NIF e a morada exatos.</p></div>
      ${fld('Nome', inp('ent_nome', e.nome, 'required'), 's2')}${fld('NIF *', inp('ent_nif', e.nif, 'maxlength="9" inputmode="numeric" placeholder="por preencher"'))}<div></div>
      ${fld('Morada', inp('ent_morada', e.morada), 's2')}${fld('Código postal', inp('ent_cod_postal', e.cod_postal, 'placeholder="0000-000"'))}${fld('Localidade', inp('ent_localidade', e.localidade))}
      <div class="s4"><h2 class="h-card" style="margin-top:8px">Valores e prazos</h2>
        <p class="muted small" style="margin:0">Valores do Diário da República à data desta versão; mudam por portaria. O valor de cada cheque pode ser corrigido ao registá-lo.</p></div>
      ${fld('Valor do cheque (€)', inp('cheque_valor', cf.valor, 'type="number" step="0.01" min="0.01"'))}${fld('Valor do cheque inicial (€)', inp('cheque_valor_inicial', cf.valor_inicial, 'type="number" step="0.01" min="0.01"'))}
      ${fld('Cheque inicial a partir de', inp('cheque_inicial_desde', cf.inicial_desde, 'type="date"'))}<div class="small muted" style="align-self:end">O 1.º cheque emitido a partir desta data leva o valor do cheque inicial.</div>
      ${fld('Avisar quando faltarem (dias) para caducar', inp('cheque_alerta_dias', cf.alerta_dias, 'type="number" min="0" max="365"'), 's2')}
      ${fld('Mostrar o separador na ficha até aos (anos)', inp('cheque_idade_max', cf.idade_max, 'type="number" min="0" max="120"'), 's2')}
      <div class="s4"><h2 class="h-card" style="margin-top:8px">Tipos de cheque que a clínica regista</h2>
        ${TODOS.map(([k, l]) => `<label class="check"><input type="checkbox" data-tipo="${k}" ${ativos.includes(k) ? 'checked' : ''}> ${l}</label>`).join(' ')}</div>
      <div class="s4 row end"><button class="primary" id="cf-save" ${admin ? '' : 'disabled'}>Guardar</button></div></form>`;
  $('#cf-save').onclick = async () => {
    const f = readForm($('form', body)), tipos = $$('[data-tipo]', body).filter(i => i.checked).map(i => i.dataset.tipo);
    await act(() => PUT('cheques/config', { entidade: { nome: f.ent_nome, nif: f.ent_nif, morada: f.ent_morada, cod_postal: f.ent_cod_postal, localidade: f.ent_localidade },
      cheque_valor: f.cheque_valor, cheque_valor_inicial: f.cheque_valor_inicial, cheque_inicial_desde: f.cheque_inicial_desde, cheque_alerta_dias: Number(f.cheque_alerta_dias), cheque_idade_max: Number(f.cheque_idade_max), cheque_tipos: tipos }), 'Configuração guardada');
    render();
  };
}
