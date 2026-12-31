'use strict';
/* Plano de tratamento da ficha: o que está decidido (por fases) e as alternativas por decidir (A, B…), cada uma com o seu total.
   Aceitar uma alternativa passa os atos dela ao plano e arquiva as outras. Os atos sem fase nem alternativa continuam como sempre. */

async function tabPlano(el, p) {
  const [plano, defs] = await Promise.all([GET(`pacientes/${p.id}/plano`), clinDefs()]);
  const redo = () => tabPlano(el, p);
  const soma = l => Math.round(l.reduce((s, t) => s + t.total, 0) * 100) / 100;
  const decididos = plano.atos.filter(t => t.estado === 'planeado');
  const propostas = plano.alternativas.filter(a => a.estado === 'proposta'), arquivadas = plano.alternativas.filter(a => a.estado === 'arquivada');
  const fasesOpts = v => optsArr([['', 'Sem fase'], ...Array.from({ length: defs.fases_max }, (_, i) => [String(i + 1), 'Fase ' + (i + 1)])], v ?? '');
  const altOpts = v => optsArr([['', 'No plano'], ...defs.alternativas.map(a => [a, 'Alternativa ' + a])], v ?? '');
  // uma linha por ato: dente, tratamento, fase e alternativa (mudam no lugar), valor
  const linha = (t, arq) => `<li class="plano-ato${arq ? ' arq' : ''}" data-id="${t.id}">
    <span class="plano-d num">${esc(t.dente || '')}${t.faces ? ` <span class="muted small">${esc(t.faces)}</span>` : ''}</span>
    <span class="plano-n">${esc(t.descricao)}${t.orcamento_numero ? ` <span class="muted small">· orçamento ${esc(t.orcamento_numero)}${t.orcamento_estado === 'aceite' ? ' aceite' : ''}</span>` : ''}${t.marcacao_inicio && t.marcacao_inicio >= isoDate() ? ` <span class="muted small">· agendado ${fmtDate(t.marcacao_inicio)}</span>` : ''}</span>
    ${arq ? '' : `<span class="plano-sel"><select data-fase aria-label="Fase de ${esc(t.descricao)}">${fasesOpts(t.fase)}</select><select data-alt aria-label="Alternativa de ${esc(t.descricao)}" ${t.documento_id ? 'disabled' : ''}>${altOpts(t.estado === 'proposto' ? t.alternativa : '')}</select></span>`}
    <span class="plano-v num">${eur(t.total)}</span>
    ${arq ? '' : `<span class="plano-x"><button class="ghost sm icon" data-ed aria-label="Editar ${esc(t.descricao)}" title="Editar"><i data-ic="edit"></i></button><button class="ghost sm icon" data-del aria-label="Eliminar ${esc(t.descricao)}" title="Eliminar"><i data-ic="trash"></i></button></span>`}</li>`;
  // os atos agrupados por fase; sem nenhuma fase em uso não há títulos de fase (o plano simples de sempre)
  const porFases = (atos, arq) => {
    if (!atos.some(t => t.fase)) return `<ul class="plano-lista">${atos.map(t => linha(t, arq)).join('')}</ul>`;
    const fases = [...new Set(atos.map(t => t.fase || 0))].sort((a, b) => (a || 99) - (b || 99));
    return fases.map(f => { const l = atos.filter(t => (t.fase || 0) === f);
      return `<div class="plano-fase"><div class="plano-fase-h"><span>${f ? 'Fase ' + f : 'Sem fase'}</span><span class="num">${eur(soma(l))}</span></div><ul class="plano-lista">${l.map(t => linha(t, arq)).join('')}</ul></div>`; }).join('');
  };
  const vazio = !plano.atos.length;
  el.innerHTML = `<div class="plano">
    <div class="row between plano-topo">
      <p class="plano-resumo">${decididos.length ? `Por fazer <b class="danger num">${eur(plano.total)}</b> <span class="muted">· ${pl(decididos.length, 'ato')}${plano.aceite ? ` · alternativa ${esc(plano.aceite)} aceite` : ''}</span>` : vazio ? '' : '<span class="muted">Nada decidido ainda: escolha uma das alternativas.</span>'}</p>
      <span class="row">${decididos.some(t => !t.orcamento_id) ? '<button id="pn-orc">Orçamento do plano</button>' : ''}<button class="primary" id="pn-novo">Acrescentar ato</button></span>
    </div>
    ${vazio ? `<div class="empty">Sem plano de tratamento. Marque no <a href="#/paciente/${p.id}/odontograma">odontograma</a> o que é necessário, ou acrescente aqui um ato.<br>
      <span class="small">Os atos podem agrupar-se em fases (Fase 1, 2…) e, quando há mais de uma solução, em alternativas (A, B) com o total de cada uma.</span></div>` : ''}
    ${decididos.length ? `<section><h2 class="h-card">Plano</h2>${porFases(decididos)}</section>` : ''}
    ${propostas.length ? `<section class="plano-alts"><h2 class="h-card">Alternativas por decidir</h2>
      <p class="muted small" style="margin:0 0 8px">O paciente escolhe uma. Ao aceitar, os atos dela passam ao plano e as outras ficam arquivadas.${decididos.length ? ` O total de cada uma não inclui os ${eur(plano.total)} do plano acima.` : ''}</p>
      <div class="plano-alt-grid">${propostas.map(a => { const l = plano.atos.filter(t => t.estado === 'proposto' && t.alternativa === a.letra);
        return `<div class="plano-alt" data-alt-bloco="${a.letra}"><div class="plano-alt-h"><h3>Alternativa ${a.letra}</h3><b class="num">${eur(a.total)}</b></div>
          ${porFases(l)}
          <div class="row end" style="margin-top:8px">${l.some(t => !t.orcamento_id) ? `<button class="sm" data-orc="${a.letra}">Orçamento</button>` : ''}<button class="sm" data-aceitar="${a.letra}">Aceitar a alternativa ${a.letra}</button></div></div>`; }).join('')}</div></section>` : ''}
    ${arquivadas.length ? `<details class="plano-arq"><summary>Alternativas arquivadas <span class="muted">(${arquivadas.map(a => `${a.letra}: ${eur(a.total)}`).join(' · ')})</span></summary>
      ${arquivadas.map(a => `<div class="plano-alt-h"><h3>Alternativa ${a.letra}</h3><span class="num muted">${eur(a.total)}</span></div>${porFases(plano.atos.filter(t => t.estado === 'arquivado' && t.alternativa === a.letra), true)}`).join('')}
      <div class="row" style="margin-top:8px"><button class="sm" id="pn-repor">Repor as alternativas</button><span class="muted small">Volta a pôr por decidir o que ainda não foi feito.</span></div></details>` : ''}
  </div>`;
  const ato = b => byId(plano.atos, b.closest('[data-id]').dataset.id);
  const linhasOrc = l => l.filter(t => !t.orcamento_id).map(t => ({ servico_id: t.servico_id, tratamento_id: t.id, descricao: t.descricao, dente: t.dente, qtd: 1, preco: t.preco, desconto_pct: t.desconto_pct, iva: t.iva, iva_id: t.iva_id }));
  $('#pn-novo', el).onclick = () => planoAtoDlg(null, p, defs, redo, { alternativa: propostas.length && !decididos.length ? propostas[0].letra : '' });
  if ($('#pn-orc', el)) $('#pn-orc', el).onclick = () => editOrcamento(null, { paciente: p, linhas: linhasOrc(decididos) });
  $$('[data-orc]', el).forEach(b => b.onclick = () => editOrcamento(null, { paciente: p, linhas: linhasOrc(plano.atos.filter(t => t.estado === 'proposto' && t.alternativa === b.dataset.orc)) }));
  $$('[data-fase]', el).forEach(s => s.onchange = async () => { await act(() => PUT(`clinico/atos/${ato(s).id}`, { fase: s.value || null })).catch(() => {}); redo(); });
  $$('[data-alt]', el).forEach(s => s.onchange = async () => { await act(() => PUT(`clinico/atos/${ato(s).id}`, { alternativa: s.value || null })).catch(() => {}); redo(); });
  $$('[data-ed]', el).forEach(b => b.onclick = () => planoAtoDlg(ato(b), p, defs, redo));
  $$('[data-del]', el).forEach(b => b.onclick = async () => { const t = ato(b); if (await confirmDlg(`Eliminar «${t.descricao}» do plano?`, 'Eliminar', true)) { await act(() => DEL('t/tratamentos/' + t.id)).catch(() => {}); redo(); } });
  $$('[data-aceitar]', el).forEach(b => b.onclick = async () => {
    const a = propostas.find(x => x.letra === b.dataset.aceitar), outras = propostas.filter(x => x.letra !== a.letra).map(x => x.letra);
    if (!await confirmDlg(`Aceitar a alternativa ${a.letra} (${eur(a.total)})?${outras.length ? ` ${outras.length > 1 ? 'As alternativas ' + outras.join(', ') + ' ficam arquivadas' : 'A alternativa ' + outras[0] + ' fica arquivada'}.` : ''}`, 'Aceitar')) return;
    await act(() => POST(`pacientes/${p.id}/plano/aceitar`, { alternativa: a.letra }), `Alternativa ${a.letra} aceite: os atos estão no plano`).catch(() => {}); redo();
  });
  if ($('#pn-repor', el)) $('#pn-repor', el).onclick = async () => { await act(() => POST(`pacientes/${p.id}/plano/repor`, {}), 'Alternativas repostas').catch(() => {}); redo(); };
}

// acrescentar ou editar um ato do plano (por fazer ou proposto numa alternativa): não mexe no estado nem na cobrança
function planoAtoDlg(t, p, defs, onSaved, pre = {}) {
  const lk = L(), novo = !t; t = t || { medico_id: App.user.medico_id || p.medico_id, alternativa: pre.alternativa || '', fase: '' };
  const ent = byId(lk.entidades, p.entidade_id);
  modal({ title: novo ? 'Acrescentar ao plano' : 'Editar ato do plano', body: `<form class="form-grid">
    ${fld('Tratamento', sel('servico_id', opts(lk.servicos, t.servico_id, { empty: 'Por escolher', only: x => x.ativo, label: x => `${x.codigo || ''} ${x.nome}` })), 's4')}
    ${fld('Descrição *', inp('descricao', t.descricao, 'required maxlength="200"'), 's4')}
    ${fld('Dente(s)', inp('dente', t.dente, 'maxlength="20" placeholder="ex.: 16 ou 11,21"'))}${fld('Faces', inp('faces', t.faces, 'placeholder="O M D V L"'))}
    ${fld('Médico', sel('medico_id', opts(lk.medicos, t.medico_id, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
    ${fld('Preço (€)', inp('preco', t.preco ?? '', 'type="number" step="0.01" min="0"'))}${fld('Desconto %', inp('desconto_pct', t.desconto_pct ?? ent?.desconto_pct ?? 0, 'type="number" step="0.01" min="0" max="100"'))}
    ${fld('Fase', sel('fase', optsArr([['', 'Sem fase'], ...Array.from({ length: defs.fases_max }, (_, i) => [String(i + 1), 'Fase ' + (i + 1)])], t.fase ?? '')))}
    ${fld('Alternativa', sel('alternativa', optsArr([['', 'No plano'], ...defs.alternativas.map(a => [a, 'Alternativa ' + a])], t.estado === 'planeado' ? '' : t.alternativa ?? ''), t.documento_id ? 'disabled' : ''))}
    <div class="s4 muted small">Numa alternativa, o ato é uma proposta: só passa a «por fazer» (e a vermelho no odontograma) quando a alternativa for aceite.</div>
  </form>`, buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const form = $('form', c.body), f = readForm(form);
    if (!f.descricao.trim()) throw new Error('Indique a descrição');
    const sv = byId(lk.servicos, f.servico_id);
    const o = { descricao: f.descricao.trim(), dente: f.dente.replace(/\s+/g, '') || null, faces: (f.faces || '').toUpperCase().replace(/[^OVLMDP]/g, '').replace(/P/g, 'L'), servico_id: f.servico_id ? Number(f.servico_id) : null,
      medico_id: f.medico_id ? Number(f.medico_id) : null, preco: f.preco ?? 0, desconto_pct: f.desconto_pct ?? 0 };
    if (novo || Number(t.servico_id) !== o.servico_id) { o.iva = sv?.iva ?? t.iva ?? 0; o.iva_id = sv?.iva_id ?? t.iva_id ?? ivaDefault()?.id; }
    const id = novo ? (await POST('t/tratamentos', { ...o, paciente_id: p.id, estado: 'planeado', data: isoDate() })).id : (await PUT('t/tratamentos/' + t.id, o), t.id);
    const extra = { fase: f.fase || null };
    if (!form.alternativa.disabled) extra.alternativa = f.alternativa || null;
    await PUT(`clinico/atos/${id}`, extra);
    toast(novo ? 'Ato acrescentado ao plano' : 'Ato guardado'); onSaved();
  } }], onOpen: c => {
    const form = $('form', c.body);
    form.servico_id.onchange = () => { const s = byId(lk.servicos, form.servico_id.value); if (s) { form.descricao.value = s.nome; form.preco.value = s.preco; } };
  } });
}
