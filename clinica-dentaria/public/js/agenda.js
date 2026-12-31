'use strict';
/* Agenda: vista diária por médico/gabinete, semanal, lista; marcações */
const AG = { date: isoDate(), mode: 'dia', medicos: null, medicoSemana: null, calMonth: null, feriados: {}, remarcar: null };
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sem armazenamento: só não se lembra */ } };
let SLOT_BASE = lsGet('agenda.compacto') === '1' ? 14 : 22; // px por intervalo (compacto mostra o dia inteiro a 1366×768)
const slotH = () => Math.round(SLOT_BASE * Aparencia.fator); // as linhas crescem com o tamanho do texto (acessibilidade)
document.addEventListener('aparencia-texto', () => { if (location.hash.startsWith('#/agenda') && $('#ag-modes')) drawAgenda(); });

function toMin(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }
function minToHHMM(m) { return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; }

async function loadFeriados(ano) {
  if (AG.feriados[ano]) return AG.feriados[ano];
  const l = await GET('feriados?ano=' + ano);
  AG.feriados[ano] = Object.fromEntries(l.map(f => [f.data, f.nome]));
  return AG.feriados[ano];
}
async function feriadoDe(iso) { return (await loadFeriados(Number(iso.slice(0, 4))))[iso]; }

route('agenda', async (view, params) => {
  if (params[0] && /^\d{4}-\d{2}-\d{2}$/.test(params[0])) AG.date = params[0];
  // o médico só vê as suas consultas: a agenda dele tem só a sua coluna
  const souMedico = App.user.perfil === 'medico', meds = ativos(L().medicos).filter(m => !souMedico || m.id === App.user.medico_id);
  if (!AG.medicos) {
    AG.medicos = new Set(App.user.medico_id && App.user.perfil === 'medico' ? [App.user.medico_id] : meds.map(m => m.id));
  }
  if (!AG.medicoSemana) AG.medicoSemana = App.user.medico_id || meds[0]?.id;
  view.innerHTML = `<div class="agenda-wrap">
    <div class="agenda-side">
      ${L().config.agenda_mensagem ? `<div class="alert info" style="white-space:pre-wrap">${esc(L().config.agenda_mensagem)}</div>` : ''}
      <div class="card ag-cal"><div id="minical" class="mini-cal"></div></div>
      <div class="card ag-vista">
        <h2 id="ag-vista-h">Vista</h2>
        <div class="subnav" id="ag-modes" role="group" aria-labelledby="ag-vista-h">
          ${[['dia', 'Dia'], ['semana', 'Semana'], ['gabinetes', 'Gabinetes'], ['lista', 'Lista']].map(([k, l]) => `<button class="sm ${AG.mode === k ? 'active' : ''}" aria-pressed="${AG.mode === k}" data-m="${k}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="card" id="ag-filter"></div>
      <div class="card"><div class="row between"><h2 style="margin:0">Lista de espera</h2><span class="badge warn n" id="ag-esp-n">…</span></div>
        <div class="row" style="margin-top:8px"><button class="sm" id="ag-esp">Ver lista</button><button class="sm" id="ag-esp-add">Adicionar</button></div></div>
      <div class="card" id="ag-cores"></div>
      <div class="card"><details><summary>Legenda dos estados</summary><div class="legend" style="margin-top:8px">${ativos(L().estados).map(e => `<span><span class="dot" style="background:${esc(e.cor)}"></span>${esc(e.nome)}</span>`).join('')}</div></details></div>
    </div>
    <div class="agenda-main">
      <div class="page-head">
        <button id="ag-prev" class="icon" aria-label="Anterior" title="Anterior"><i data-ic="chevron-left"></i></button><button id="ag-today">Hoje</button><button id="ag-next" class="icon" aria-label="Seguinte" title="Seguinte"><i data-ic="chevron-right"></i></button>
        <h1 id="ag-title"></h1>
        <span id="ag-hol" class="badge danger hidden"></span>
        <div class="spacer"></div>
        <button id="ag-compacto" aria-pressed="${SLOT_BASE < 22}" title="Linhas mais baixas para ver o dia inteiro">Compacto</button>
        <button id="ag-vagas">Procurar vaga</button>
        <button id="ag-sms">Lembretes</button>
        <details class="mais"><summary class="btn" aria-label="Mais ações">Mais ⋯</summary><div class="mais-menu" role="menu">
          <button role="menuitem" class="ag-tel" data-clica="ag-vagas">Procurar vaga</button>
          <button role="menuitem" class="ag-tel" data-clica="ag-sms" id="ag-sms-m">Lembretes</button>
          <button role="menuitem" class="ag-tel" data-clica="ag-compacto">Linhas compactas</button>
          <button role="menuitem" id="ag-bloq" title="Férias, congressos, ausências">Bloquear agenda…</button>
          <button role="menuitem" id="ag-print">Imprimir agenda</button></div></details>
      </div>
      <div id="ag-body"></div>
    </div></div>`;

  $$('#ag-modes button', view).forEach(b => b.onclick = () => { AG.mode = b.dataset.m; render(); });
  const step = AG.mode === 'semana' ? 7 : 1;
  $('#ag-prev', view).onclick = () => { AG.date = addDays(AG.date, -step); drawAgenda(); };
  $('#ag-next', view).onclick = () => { AG.date = addDays(AG.date, step); drawAgenda(); };
  $('#ag-today', view).onclick = () => { AG.date = isoDate(); drawAgenda(); };
  const bComp = $('#ag-compacto', view);
  const pintaComp = () => { const on = SLOT_BASE < 22; bComp.setAttribute('aria-pressed', on); bComp.style.background = on ? 'var(--blue-wash)' : ''; bComp.style.color = on ? 'var(--blue-ink)' : ''; };
  bComp.onclick = () => { SLOT_BASE = SLOT_BASE < 22 ? 22 : 14; lsSet('agenda.compacto', SLOT_BASE < 22 ? '1' : '0'); pintaComp(); drawAgenda(); };
  pintaComp();
  $('#ag-vagas', view).onclick = () => procurarVaga();
  $('#ag-bloq', view).onclick = () => editBloqueio(null, { date: AG.date, medico_id: AG.mode === 'semana' ? AG.medicoSemana : null });
  $('#ag-esp', view).onclick = listaEspera;
  $('#ag-esp-add', view).onclick = () => editEspera(null);
  GET('espera').then(l => { const b = $('#ag-esp-n'); if (b) b.textContent = l.length; });
  $('#ag-sms', view).onclick = lembretesDia;
  $('#ag-print', view).onclick = imprimirAgenda;
  // telemóvel: as ações secundárias da barra estão no "Mais" (os botões de origem ficam escondidos por CSS)
  $$('[data-clica]', view).forEach(b => b.onclick = () => $('#' + b.dataset.clica, view).click());
  $$('.mais-menu button', view).forEach(b => b.addEventListener('click', () => { b.closest('details').open = false; }));

  // filtros
  const f = $('#ag-filter', view);
  if (AG.mode === 'semana') {
    f.innerHTML = fld('Médico', sel('ms', opts(meds, AG.medicoSemana)));
    $('select', f).onchange = e => { AG.medicoSemana = Number(e.target.value); drawAgenda(); };
  } else if (AG.mode !== 'gabinetes') {
    f.innerHTML = `<label class="f">Médicos</label>` + meds.map(m => `<label class="check" style="display:flex;margin:4px 0">
      <input type="checkbox" value="${m.id}" ${AG.medicos.has(m.id) ? 'checked' : ''}>${esc(m.nome)}</label>`).join('') +
      `<div class="row" style="margin-top:6px"><button class="sm" data-all>Todos</button><button class="sm" data-none>Nenhum</button></div>`;
    $$('input', f).forEach(c => c.onchange = () => { c.checked ? AG.medicos.add(Number(c.value)) : AG.medicos.delete(Number(c.value)); drawAgenda(); });
    $('[data-all]', f).onclick = () => { AG.medicos = new Set(meds.map(m => m.id)); render(); };
    $('[data-none]', f).onclick = () => { AG.medicos = new Set(); render(); };
  } else f.innerHTML = '<p class="muted small" style="margin:0">Ocupação por gabinete.</p>';

  await drawAgenda();
});

async function drawMiniCal() {
  const el = $('#minical'); if (!el) return;
  const ref = AG.calMonth || AG.date.slice(0, 7);
  const [y, m] = ref.split('-').map(Number);
  const fer = await ultima('minical', loadFeriados(y));
  const first = new Date(y, m - 1, 1);
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
  let h = `<div class="hd"><button class="ghost sm icon" data-p aria-label="Mês anterior"><i data-ic="chevron-left"></i></button><span>${MESES[m - 1]} ${y}</span><button class="ghost sm icon" data-n aria-label="Mês seguinte"><i data-ic="chevron-right"></i></button></div>
    <table><tr>${['S', 'T', 'Q', 'Q', 'S', 'S', 'D'].map(d => `<th>${d}</th>`).join('')}</tr>`;
  const d = new Date(start); const hoje = isoDate();
  for (let w = 0; w < 6; w++) {
    h += '<tr>';
    for (let i = 0; i < 7; i++) {
      const iso = isoDate(d);
      const cls = [d.getMonth() !== m - 1 ? 'other' : '', iso === hoje ? 'today' : '', iso === AG.date ? 'sel' : '', fer[iso] ? 'hol' : ''].join(' ');
      h += `<td class="${cls}" data-d="${iso}" title="${esc(fer[iso] || '')}">${d.getDate()}</td>`;
      d.setDate(d.getDate() + 1);
    }
    h += '</tr>';
  }
  el.innerHTML = h + '</table>';
  $$('td[data-d]', el).forEach(td => td.onclick = () => { AG.date = td.dataset.d; AG.calMonth = null; drawAgenda(); });
  const mv = n => { const dd = new Date(y, m - 1 + n, 1); AG.calMonth = `${dd.getFullYear()}-${pad(dd.getMonth() + 1)}`; drawMiniCal(); };
  $('[data-p]', el).onclick = () => mv(-1); $('[data-n]', el).onclick = () => mv(1);
}

function weekStart(iso) { const d = new Date(iso + 'T12:00:00'); return addDays(iso, -((d.getDay() + 6) % 7)); }

// legenda: só as cores das marcações que estão à vista
function legendaCores(marc) {
  const el = $('#ag-cores'); if (!el) return;
  const m = new Map(marc.map(x => { const t = corTratamento(x.servico_id); return [t.nome, t]; }));
  const l = [...m.values()].sort((a, b) => !a.cor - !b.cor || a.nome.localeCompare(b.nome, 'pt'));
  el.hidden = !l.length;
  el.innerHTML = `<h2>Cores dos tratamentos</h2><div class="legend cores">${l.map(t => `<span><span class="dot" style="background:${esc(t.cor || 'var(--graphite)')}"></span>${esc(t.nome)}</span>`).join('')}</div>
    ${App.user.perfil === 'admin' ? '<a class="lnk small" href="#/config/especialidades">Alterar cores</a>' : ''}`;
}

async function drawAgenda() {
  const body = $('#ag-body'); if (!body) return;
  drawMiniCal();
  const cfg = L().config;
  const t0 = toMin(cfg.agenda_inicio || '08:00'), t1 = toMin(cfg.agenda_fim || '20:00'), step = Number(cfg.agenda_intervalo) || 15;
  const diasAbertos = (cfg.agenda_dias || '1,2,3,4,5').split(',').map(Number);
  const meds = ativos(L().medicos);
  let cols = [], de = AG.date, ate = AG.date;
  const sms = $('#ag-sms'); if (sms) { sms.textContent = 'Lembretes para ' + fmtDate(diaLembretes()).slice(0, 5); const m = $('#ag-sms-m'); if (m) m.textContent = sms.textContent; }
  $('#ag-title').title = '';
  // telemóvel: a data cabe ao lado das setas em forma curta (o texto completo continua a ser o do título, para leitores de ecrã)
  $('#ag-title').dataset.curto = `${DIAS_C[new Date(AG.date + 'T12:00:00').getDay()]}, ${fmtDate(AG.date).slice(0, 5)}`;

  if (AG.mode === 'semana') {
    de = weekStart(AG.date); ate = addDays(de, 6);
    const dm = d => fmtDate(d).slice(0, 5);
    $('#ag-title').textContent = `${de.slice(5, 7) === ate.slice(5, 7) ? de.slice(8) : dm(de)}-${dm(ate)} · ${byId(meds, AG.medicoSemana)?.nome || ''}`;
    $('#ag-title').title = `Semana de ${fmtDate(de)} a ${fmtDate(ate)}`;
    $('#ag-title').dataset.curto = `${dm(de)}-${dm(ate)}`;
    for (let i = 0; i < 7; i++) {
      const iso = addDays(de, i); const dow = new Date(iso + 'T12:00:00').getDay();
      if (!diasAbertos.includes(dow) && i >= 5) continue;
      cols.push({ key: iso, title: `${DIAS_C[dow]} ${dm(iso)}`, date: iso, medico_id: AG.medicoSemana, filter: m => m.inicio.startsWith(iso) && m.medico_id === AG.medicoSemana, closed: !diasAbertos.includes(dow) });
    }
  } else if (AG.mode === 'gabinetes') {
    $('#ag-title').textContent = dataLonga(AG.date);
    cols = ativos(L().gabinetes).map(g => ({ key: 'g' + g.id, title: g.nome, date: AG.date, gabinete_id: g.id, filter: m => m.gabinete_id === g.id }));
  } else {
    $('#ag-title').textContent = dataLonga(AG.date);
    cols = meds.filter(m => AG.medicos.has(m.id)).map(m => ({ key: 'm' + m.id, title: m.nome, date: AG.date, medico_id: m.id, filter: x => x.medico_id === m.id }));
  }

  await ultima('agenda', Promise.all([...new Set([de, ate].map(d => Number(d.slice(0, 4))))].map(loadFeriados)));
  const ferDe = d => AG.feriados[d.slice(0, 4)][d];
  const hol = AG.mode !== 'semana' ? ferDe(AG.date) : null;
  $('#ag-hol').classList.toggle('hidden', !hol); $('#ag-hol').textContent = hol ? 'Feriado: ' + hol : '';
  for (const c of cols) { c.hol = ferDe(c.date); if (c.hol) c.closed = true; }

  const [marc, bloqs] = await ultima('agenda', Promise.all([GET(`agenda?de=${de}&ate=${ate}`), GET(`bloqueios?de=${de}&ate=${ate}`)])); // dois cliques seguidos em "dia seguinte": só o último desenha

  if (AG.mode === 'lista') {
    const rows = marc.filter(m => AG.medicos.has(m.medico_id));
    legendaCores(rows);
    body.innerHTML = `<div class="card fichas-sm">${table(rows, [
      { h: 'Hora', cls: 'nowrap f-hora', f: m => `<b>${fmtTime(m.inicio)}</b>-${fmtTime(m.fim)}` },
      { h: 'Paciente', cls: 'f-quem', f: m => `<b>${esc(m.paciente_nome)}</b><div class="small muted num">n.º ${esc(m.paciente_numero)}${m.paciente_telemovel ? ' · ' + esc(m.paciente_telemovel) : ''}</div>` },
      { h: 'Médico', cls: 'f-sub', f: m => `${esc(m.medico_nome)}${m.gabinete_nome ? `<div class="small muted">${esc(m.gabinete_nome)}</div>` : ''}` },
      { h: 'Serviço', cls: 'f-sub', f: m => { const { cor } = corTratamento(m.servico_id); return cor ? `<span class="com-cor"><span class="dot" style="background:${esc(cor)}"></span>${esc(m.servico_nome)}</span>` : esc(m.servico_nome); } },
      { h: 'Estado', cls: 'f-est', f: estadoBadge },
      { h: '', cls: 'right f-acoes', f: m => estadoRapido(m) },
    ], { onClick: abrirMarcacao, rowCls: m => m.nao_atribuido ? 'alheia' : '', empty: 'Sem marcações neste dia.', caption: 'Marcações do dia' })}</div>
    ${bloqs.length ? `<div class="card"><h2 style="font-size:.92rem">Bloqueios / ausências</h2>${bloqs.map(b => `<div class="row" style="padding:4px 0"><span class="badge danger">${esc(b.tipo_nome)}</span> ${esc(b.medico_nome || 'Todos os médicos')} · ${fmtDT(b.inicio)} → ${fmtDT(b.fim)} ${esc(b.motivo || '')}<button class="ghost sm icon" data-bl="${b.id}" aria-label="Editar" title="Editar"><i data-ic="edit"></i></button></div>`).join('')}</div>` : ''}`;
    $$('[data-bl]', body).forEach(x => x.onclick = () => editBloqueio(byId(bloqs, x.dataset.bl)));
    bindEstadoRapido(body);
    return;
  }
  legendaCores(marc.filter(m => cols.some(c => c.filter(m))));
  if (!cols.length) { body.innerHTML = '<div class="empty card">Selecione pelo menos um médico.</div>'; return; }

  const nSlots = Math.ceil((t1 - t0) / step);
  const SLOT_H = slotH();
  const H = nSlots * SLOT_H;
  const pxMin = SLOT_H / step;
  // eventos com sobreposição lado a lado: cada faixa tem ≥110px (a coluna alarga e a grelha rola na horizontal)
  for (const c of cols) {
    c.evs = marc.filter(c.filter).sort((a, b) => a.inicio.localeCompare(b.inicio));
    const lanes = [];
    for (const e of c.evs) {
      let lane = lanes.findIndex(end => end <= e.inicio);
      if (lane < 0) { lane = lanes.length; lanes.push(e.fim); } else lanes[lane] = e.fim;
      e._lane = lane;
    }
    c.nLanes = lanes.length;
  }
  const rm = AG.remarcar;
  let h = (rm ? `<div class="alert info row between" role="status" style="margin-bottom:8px"><span>A remarcar <b>${esc(rm.paciente_nome)}</b> (${fmtDT(rm.inicio)}). Clique numa hora livre, ou escolha-a com as setas e Enter. Esc cancela.</span><button class="sm" data-rm-x>Cancelar remarcação</button></div>` : '') +
    `<div class="cal" style="grid-template-columns:56px ${cols.map(c => `minmax(${Math.max(AG.mode === 'semana' ? 110 : 150, c.nLanes * 110)}px,1fr)`).join(' ')}">
    <div class="colh corner"></div>${cols.map(c => { const t = c.title + (c.hol && AG.mode === 'semana' ? ' · ' + c.hol : ''); return `<div class="colh${c.date === isoDate() && AG.mode === 'semana' ? ' hoje' : ''}" title="${esc(c.hol ? `${c.title}, feriado: ${c.hol}` : c.title)}">${esc(t)}</div>`; }).join('')}
    <div class="times" style="height:${H}px">`;
  for (let i = 0; i < nSlots; i++) {
    const t = t0 + i * step;
    h += `<div class="tlabel" style="height:${SLOT_H}px">${t % 60 === 0 || step >= 30 ? minToHHMM(t) : ''}</div>`;
  }
  h += '</div>';
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes(), hoje = isoDate();
  for (const c of cols) {
    // bloqueios (férias, congressos, ausências) deste dia/coluna: [início, fim] em minutos
    const blks = AG.mode === 'gabinetes' ? [] : bloqs.filter(b => !b.medico_id || b.medico_id === c.medico_id).map(b => {
      const s0 = b.inicio.slice(0, 10) < c.date ? t0 : Math.max(t0, toMin(fmtTime(b.inicio)));
      const e0 = b.fim.slice(0, 10) > c.date ? t1 : Math.min(t1, toMin(fmtTime(b.fim)));
      return b.inicio.slice(0, 10) > c.date || b.fim.slice(0, 10) < c.date || e0 <= s0 ? null : { b, s0, e0 };
    }).filter(Boolean);
    h += `<div class="col ${c.closed ? 'closed' : ''}" data-col="${esc(c.key)}" style="height:${H}px">`;
    for (let i = 0; i < nSlots; i++) {
      const t = t0 + i * step;
      const past = c.date < hoje || (c.date === hoje && t + step <= nowMin);
      const fech = c.closed || blks.some(x => x.s0 <= t && t < x.e0);
      h += `<div class="slot ${(t + step) % 60 === 0 ? 'hour' : ''}${past ? ' past' : ''}${fech ? ' closed' : ''}" style="height:${SLOT_H}px" data-t="${minToHHMM(t)}" tabindex="-1" role="button" aria-label="${esc(`${c.title}, ${minToHHMM(t)}${c.hol ? `, feriado (${c.hol})` : fech ? ', fechado' : ''}`)}"></div>`;
    }
    const evs = c.evs;
    for (const e of evs) {
      const s = toMin(fmtTime(e.inicio)), f = toMin(fmtTime(e.fim));
      const top = (s - t0) * pxMin, hh = Math.max((f - s) * pxMin - 2, 16);
      const nL = Math.max(1, ...evs.filter(o => o.inicio < e.fim && o.fim > e.inicio).map(o => o._lane + 1));
      const w = 100 / nL;
      const inact = ['INATIVAS', 'FALTAS'].includes(e.estado_categoria);
      const sub = AG.mode === 'gabinetes' ? e.medico_nome : (e.servico_nome || '');
      const estreito = nL >= 3; // faixa estreita: o nome vai primeiro, a hora passa para a 2.ª linha
      h += `<div class="ev ${inact ? 'inact' : ''}${hh < 30 ? ' curta' : ''}${e.nao_atribuido ? ' alheia' : ''}" data-id="${e.id}" data-s="${s}" data-f="${f}" tabindex="-1" role="button" aria-label="${esc(`${estreito ? `${e.paciente_nome}, ${fmtTime(e.inicio)}` : `${fmtTime(e.inicio)} ${e.paciente_nome}`}, ${[e.estado_nome, !inact && respostaTxt(e), portalTxt(e), cobrancaTxt(e), sub, e.notas && 'notas', e.primeira && '1.ª consulta'].filter(Boolean).join(', ')}, até ${fmtTime(e.fim)}`)}"
        style="top:${top}px;height:${hh}px;left:calc(${e._lane * w}% + 3px);width:calc(${w}% - 6px);right:auto;--st:${esc(e.estado_cor)};${corTratamento(e.servico_id).cor ? `--md:${esc(corTratamento(e.servico_id).cor)};` : ''}${rm ? 'pointer-events:none;opacity:.55;' : ''}"
        title="${esc(`${fmtTime(e.inicio)}-${fmtTime(e.fim)} ${e.paciente_nome}\n${e.servico_nome || ''}\n${e.estado_nome}${!inact && respostaTxt(e) ? ' · ' + respostaTxt(e) + (e.desmarcar_motivo ? ': ' + e.desmarcar_motivo : '') : ''}${cobrancaTxt(e) ? ' · ' + cobrancaTxt(e) : ''}${e.notas ? '\n' + e.notas : ''}`)}">
        <div class="h"><span class="dot"></span>${estreito ? '' : `<span class="num">${fmtTime(e.inicio)}</span> `}${esc(e.paciente_nome)} </div><div class="small">${estreito ? `<span class="num">${fmtTime(e.inicio)}</span> ` : ''}${!inact && respostaTxt(e) ? (e.desmarcar_em ? '<b class="danger">Pediu desmarcação</b> · ' : `<span class="${respostaCls(e)}" aria-hidden="true">${e.confirmada_em ? '✓' : '✉'}</span> `) : ''}${esc(e.estado_nome)}${rcEv(e)}${cobrancaTxt(e) ? ` · <b class="${e.cobranca.estado === 'por_cobrar' || e.cobranca.estado === 'parcial' ? 'danger' : ''}">${cobrancaTxt(e)}</b>` : ''}${sub ? ' · ' + esc(sub) : ''}${e.notas ? ' · notas' : ''}${e.primeira ? ' · 1.ª consulta' : ''}${e.portal ? ' · pelo paciente' : ''}</div></div>`;
    }
    for (const { b, s0, e0 } of blks) {
      h += `<div class="blk" data-bl="${b.id}" style="top:${(s0 - t0) * pxMin}px;height:${(e0 - s0) * pxMin}px" title="${esc(b.tipo_nome + (b.motivo ? ': ' + b.motivo : ''))}"><span>${esc(b.tipo_nome)}${b.motivo ? ': ' + esc(b.motivo) : ''}</span></div>`;
    }
    if (c.date === isoDate() && nowMin >= t0 && nowMin <= t1) h += `<div class="now-line" style="top:${(nowMin - t0) * pxMin}px"></div>`;
    h += '</div>';
  }
  body.innerHTML = h + '</div>';
  vagasPintar(body, cols, de, ate, t0, pxMin); // «aviso enviado a N» nas vagas avisadas à lista de espera (automacoes.js)

  const colMap = Object.fromEntries(cols.map(c => [c.key, c]));
  const cal = $('.cal', body);
  const ativar = el => {
    const blk = el.closest('.blk');
    if (blk) return editBloqueio(byId(bloqs, blk.dataset.bl));
    const ev = el.closest('.ev');
    if (ev && ev.classList.contains('alheia')) return avisoAlheia(byId(marc, ev.dataset.id));
    if (ev) return AG.remarcar ? null : App.user.perfil === 'medico' ? go('#/consulta/' + ev.dataset.id) : openMarcacao({ id: Number(ev.dataset.id) });
    const slot = el.closest('.slot'); if (!slot) return;
    const c = colMap[slot.closest('.col').dataset.col];
    if (AG.remarcar) return moverMarcacao(AG.remarcar, c, slot.dataset.t);
    openMarcacao({ date: c.date, hora: slot.dataset.t, medico_id: c.medico_id, gabinete_id: c.gabinete_id });
  };
  // teclado: um só ponto de Tab na grelha (roving tabindex); setas entre horas/colunas, Home → 1.ª marcação, Enter abre
  const colEls = $$('.col', cal);
  const tempo = x => x.classList.contains('ev') ? Number(x.dataset.s) : toMin(x.dataset.t);
  const itens = col => { // marcações e horas livres da coluna, por ordem; as horas tapadas por uma marcação saltam-se
    const evs = rm ? [] : $$('.ev', col), out = []; let k = 0;
    for (const s of $$('.slot', col)) {
      const t = toMin(s.dataset.t);
      while (k < evs.length && Number(evs[k].dataset.s) <= t) out.push(evs[k++]);
      if (!evs.some(e => Number(e.dataset.s) <= t && t < Number(e.dataset.f))) out.push(s);
    }
    return out.concat(evs.slice(k));
  };
  cal.addEventListener('focusin', e => {
    const it = e.target.closest('.ev, .slot'); if (!it || it.tabIndex === 0) return;
    $$('.ev[tabindex="0"], .slot[tabindex="0"]', cal).forEach(x => { x.tabIndex = -1; }); it.tabIndex = 0;
  });
  const ini = rm ? $('.slot', cal) : $('.ev', cal) || $('.slot:not(.past)', cal) || $('.slot', cal);
  if (ini) ini.tabIndex = 0;
  let arrastou = false, drag = null, cancelado = false;
  cal.addEventListener('click', e => { if (!arrastou) ativar(e.target); });
  cal.addEventListener('keydown', e => {
    const it = e.target.closest('.ev, .slot'); if (!it) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ativar(it); return; }
    const col = it.closest('.col'), ci = colEls.indexOf(col);
    let alvo;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const l = itens(col); alvo = l[l.indexOf(it) + (e.key === 'ArrowDown' ? 1 : -1)]; }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const nc = colEls[ci + (e.key === 'ArrowRight' ? 1 : -1)];
      if (nc) { const t = tempo(it), l = itens(nc); alvo = l.findLast(x => tempo(x) <= t) || l[0]; }
    } else if (e.key === 'Home') alvo = rm ? $('.slot', col) : $('.ev', col) || $('.ev', cal);
    else return;
    e.preventDefault(); alvo?.focus();
  });
  // arrastar uma marcação para outra hora/coluna (rato/caneta; no tablet usa-se "Remarcar" no modal)
  // realça a duração toda no destino e escreve a hora nova no 1.º intervalo
  const pinta = (d, slot) => {
    if (d.alvo === slot) return;
    for (const s of d.marcados || []) { s.style.removeProperty('background'); s.textContent = ''; }
    d.alvo = slot; d.marcados = [];
    if (!slot) return;
    const ss = $$('.slot', slot.closest('.col')), i = ss.indexOf(slot);
    d.marcados = ss.slice(i, i + Math.max(1, Math.ceil(d.dur / step)));
    for (const s of d.marcados) s.style.background = 'var(--blue-wash)';
    slot.innerHTML = `<span class="num" style="display:block;padding-left:4px;font-size:.8rem;line-height:${Math.max(slotH(), 14)}px;font-weight:600;color:var(--blue-ink);pointer-events:none;white-space:nowrap">${slot.dataset.t}-${minToHHMM(toMin(slot.dataset.t) + d.dur)}</span>`;
  };
  const alvoEm = (x, y) => {
    const s = document.elementsFromPoint(x, y).find(el => el.classList.contains('slot') && cal.contains(el)); if (!s) return null;
    const ss = $$('.slot', s.closest('.col')); return ss[Math.max(0, ss.indexOf(s) - drag.off)];
  };
  // perto das margens da grelha, rola sozinha (~10px por frame) e volta a calcular o destino
  const autoScroll = () => {
    if (!drag?.on) return;
    const r = cal.getBoundingClientRect(), V = 10;
    const dy = drag.cy < r.top + 70 ? -V : drag.cy > r.bottom - 40 ? V : 0, dx = drag.cx < r.left + 96 ? -V : drag.cx > r.right - 40 ? V : 0;
    const t = cal.scrollTop, l = cal.scrollLeft;
    cal.scrollTop += dy; cal.scrollLeft += dx;
    if (cal.scrollTop !== t || cal.scrollLeft !== l) pinta(drag, alvoEm(drag.cx, drag.cy));
    drag.raf = requestAnimationFrame(autoScroll);
  };
  // Esc cancela o arrasto onde quer que esteja o foco (captura: antes dos outros Esc da página)
  const escDrag = e => { if (e.key === 'Escape' && drag?.on) { e.preventDefault(); e.stopPropagation(); fimDrag(); cancelado = true; } };
  const fimDrag = () => { const d = drag, alvo = d?.alvo; drag = null; if (d?.on) { document.removeEventListener('keydown', escDrag, true); cancelAnimationFrame(d.raf); d.ev.style.opacity = ''; d.ev.style.cursor = ''; pinta(d, null); } return d && { ...d, alvo }; };
  cal.addEventListener('pointerdown', e => {
    const ev = e.target.closest('.ev');
    if (ev && !ev.classList.contains('alheia') && e.button === 0 && e.pointerType !== 'touch' && !AG.remarcar) drag = { ev, x: e.clientX, y: e.clientY, id: e.pointerId, dur: ev.dataset.f - ev.dataset.s, off: Math.floor((e.clientY - ev.getBoundingClientRect().top) / SLOT_H) }; // off: slots entre o topo e o ponto agarrado
  });
  cal.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.on = true; drag.ev.setPointerCapture(drag.id); drag.ev.style.opacity = '.5'; drag.ev.style.cursor = 'grabbing';
      drag.raf = requestAnimationFrame(autoScroll);
      document.addEventListener('keydown', escDrag, true);
    }
    document.getSelection()?.removeAllRanges();
    drag.cx = e.clientX; drag.cy = e.clientY;
    pinta(drag, alvoEm(e.clientX, e.clientY));
  });
  cal.addEventListener('pointerup', () => {
    const d = fimDrag();
    if (!d?.on && !cancelado) return;
    cancelado = false; arrastou = true; setTimeout(() => { arrastou = false; }); // o click que se segue não abre a marcação
    if (d?.alvo) moverMarcacao(byId(marc, d.ev.dataset.id), colMap[d.alvo.closest('.col').dataset.col], d.alvo.dataset.t);
  });
  cal.addEventListener('pointercancel', () => { fimDrag(); cancelado = false; });
  if (rm) {
    $('[data-rm-x]', body).onclick = () => { AG.remarcar = null; drawAgenda(); };
    const c = cols.find(c => c.filter(rm)) || cols[0];
    ($(`[data-col="${c.key}"] .slot[data-t="${fmtTime(rm.inicio)}"]`, cal) || $('.slot', cal))?.focus();
  } else if (AG.date === isoDate() && nowMin >= t0 && nowMin <= t1) cal.scrollTop = Math.max(0, (nowMin - t0) * pxMin - cal.clientHeight / 3); // a hora atual fica no terço de cima
  // fora do horário (ou noutro dia): a grelha abre na 1.ª marcação, com uma hora de folga por cima, e não numa tarde vazia
  else { const p = Math.min(...cols.flatMap(c => c.evs.map(e => toMin(fmtTime(e.inicio))))); if (Number.isFinite(p)) cal.scrollTop = Math.max(0, (p - t0 - 60) * pxMin); }
}
const diaLembretes = () => addDays(AG.date, AG.date === isoDate() ? 1 : 0); // hoje → lembretes de amanhã
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && AG.remarcar && !$('.modal-bg')) { AG.remarcar = null; if (App.current === 'agenda') drawAgenda(); }
});

// remarca (arrastar ou modo "Remarcar") para a coluna c às hh:mm, com confirmação e o mesmo fluxo de conflitos do modal
async function moverMarcacao(m, c, hora) {
  const dur = toMin(fmtTime(m.fim)) - toMin(fmtTime(m.inicio)), fim = toMin(hora) + dur;
  if (fim >= 1440) return toast('A marcação não pode passar da meia-noite', true);
  const p = { inicio: `${c.date}T${hora}`, fim: `${c.date}T${minToHHMM(fim)}` };
  if (c.medico_id && c.medico_id !== m.medico_id) p.medico_id = c.medico_id;
  if (c.gabinete_id && c.gabinete_id !== m.gabinete_id) p.gabinete_id = c.gabinete_id;
  if (p.inicio === m.inicio.slice(0, 16) && !p.medico_id && !p.gabinete_id) return;
  const com = [p.medico_id && byId(L().medicos, p.medico_id)?.nome, p.gabinete_id && byId(L().gabinetes, p.gabinete_id)?.nome].filter(Boolean).join(', ');
  const fecho = L().config.agenda_fim || '20:00', agora = new Date();
  const avisos = [p.inicio < `${isoDate()}T${minToHHMM(agora.getHours() * 60 + agora.getMinutes())}` && 'a nova hora já passou',
    fim > toMin(fecho) && `termina às ${minToHHMM(fim)}, depois do fecho (${fecho})`].filter(Boolean);
  if (!await confirmDlg(`Remarcar ${m.paciente_nome} de ${fmtDT(m.inicio)} para ${fmtDT(p.inicio)}${com ? ` (${com})` : ''}?${avisos.length ? ` Atenção: ${avisos.join('; ')}.` : ''}`, 'Remarcar', avisos.length > 0)) return;
  AG.remarcar = null;
  try {
    const g = await gravarComConflito(forcar => PUT('marcacoes/' + m.id, { ...p, forcar }),
      { id: m.id, medico_id: p.medico_id || m.medico_id, paciente: { id: m.paciente_id, nome: m.paciente_nome }, duracao: dur });
    if (g) toast('Marcação remarcada');
  } catch (e) { toast(e.message, true); }
  refreshCurrent();
}

// grava; num conflito (409) pergunta — Cancelar é o botão principal e fica com o foco; forçar fica à parte, como perigo
async function gravarComConflito(save, vaga, antesVaga) {
  try { return await save(false); }
  catch (err) {
    if (err.status !== 409 || err.codigo === 'medico_nao_atribuido') throw err; // médico sem o paciente: não é um conflito de horário
    const r = await new Promise(res => modal({ title: 'Conflito na agenda', size: 'sm', body: `<p>${esc(err.message)}</p>`, buttons: [
      { label: 'Gravar mesmo assim', cls: 'danger', left: true, onClick: () => res('forcar') },
      { label: 'Procurar vaga', onClick: () => res('vaga') },
      { label: 'Cancelar', cls: 'primary', onClick: () => res(null) }],
    onOpen: c => {
      setTimeout(() => $('footer button.primary', c.el).focus(), 40);
      const mo = new MutationObserver(() => { if (!c.el.isConnected) { mo.disconnect(); res(null); } }); // fechado com Esc/×
      mo.observe(document.body, { childList: true });
    } }));
    if (r === 'forcar') return save(true);
    if (r === 'vaga') { antesVaga?.(); procurarVaga(vaga); }
    return null;
  }
}

// resposta do paciente à mensagem da marcação (ligação {link}): pediu para desmarcar (vermelho: a receção tem de ligar), confirmou (azul),
// ou só "mensagem enviada" (cinzento). Sem botões: é informação na linha.
const respostaTxt = m => m.desmarcar_em ? 'pediu desmarcação' : m.confirmada_em ? 'confirmou pela mensagem' : m.aviso_em ? 'mensagem enviada' : '';
const respostaCls = m => m.desmarcar_em ? 'danger' : m.confirmada_em ? 'ok' : '';
const respostaChip = m => respostaTxt(m) && !['INATIVAS', 'FALTAS', 'REALIZADAS'].includes(m.estado_categoria)
  ? ` <span class="badge ${respostaCls(m)}" title="${esc(m.desmarcar_em ? `Pedido a ${fmtDT(m.desmarcar_em.replace(' ', 'T'))}${m.desmarcar_motivo ? ': ' + m.desmarcar_motivo : ''}` : fmtDT((m.confirmada_em || m.aviso_em).replace(' ', 'T')))}">${m.desmarcar_em ? 'Pediu desmarcação' : m.confirmada_em ? '✓ Confirmou' : '✉ Enviada'}</span>` : '';
const estadoBadge = m => `<span class="badge est" style="--st:${esc(m.estado_cor)}">${esc(m.estado_nome)}</span>${respostaChip(m)}${portalChip(m)}${cobrancaChip(m)}${rcChip(m)}`;
function estadoRapido(m, { consulta = true } = {}) {
  const pres = L().estados.find(e => e.nome === 'Presente'), falt = L().estados.find(e => e.categoria === 'FALTAS');
  // Presente/Faltou só enquanto a marcação está por acontecer (não depois de presente, em consulta, concluída, faltou ou desmarcada)
  if (m.nao_atribuido) return '';
  const porVir = m.estado_categoria === 'OUTRAS' && m.estado_id !== pres?.id && m.estado_nome !== 'Em consulta' && m.cobranca?.estado !== 'por_cobrar';
  const bPres = porVir && pres ? `<button class="sm" data-est="${pres.id}" data-mid="${m.id}" title="Marcar presente">Presente</button>` : '';
  const bFalt = porVir && falt ? `<button class="sm" data-est="${falt.id}" data-mid="${m.id}" title="Marcar falta">Faltou</button>` : '';
  if (!consulta) return `<span class="nowrap">${bPres} ${bFalt}</span>`; // janela da marcação: os dois lado a lado
  // listas (Início, agenda em lista): UMA ação principal por linha, o resto em "Mais ⋯".
  // Receção: enquanto o paciente não chegou, a ação é marcar a chegada; depois (e sempre para o médico) é abrir a consulta; por cobrar, é cobrar.
  const abrir = (cls = '') => `<a class="btn sm ${cls}" ${cls ? '' : 'role="menuitem"'} href="#/consulta/${m.id}">Abrir consulta</a>`;
  const cobrar = cobrancaAcao(m), medico = App.user.perfil === 'medico';
  const principal = cobrar || (bPres && !medico ? bPres.replace('class="sm"', 'class="sm acao"').replace('>Presente<', '>Marcar presente<') : abrir('acao'));
  const resto = [cobrar || (bPres && !medico) ? abrir() : '', medico ? bPres : '', bFalt].filter(Boolean).map(b => b.replace('<button class="sm"', '<button role="menuitem"')).join('') + rcAcoes(m);
  return `<span class="linha-acoes">${principal}${resto ? `<details class="mais"><summary class="btn sm" aria-label="Mais ações para ${esc(m.paciente_nome)}">Mais ⋯</summary><div class="mais-menu" role="menu">${resto}</div></details>` : ''}</span>`;
}
function bindEstadoRapido(root, after = drawAgenda) {
  $$('[data-est]', root).forEach(b => b.onclick = async () => {
    await act(() => PUT('marcacoes/' + b.dataset.mid, { estado_id: Number(b.dataset.est), forcar: true }), 'Estado atualizado');
    after();
  });
}

// marcação de um paciente que não está atribuído ao médico: vê-se na agenda (esbatida, sem notas), mas não abre
const avisoAlheia = m => toast(`${m.paciente_nome}: este paciente não lhe está atribuído. Peça à receção para o atribuir.`, true);
const abrirMarcacao = m => m.nao_atribuido ? avisoAlheia(m) : openMarcacao({ id: m.id });

// remarcar: escolher a nova hora diretamente na grelha da agenda (rato, teclado ou tablet)
function remarcarNaGrelha(m) {
  AG.remarcar = m; AG.date = m.inicio.slice(0, 10);
  if (AG.mode === 'lista') AG.mode = 'dia';
  if (AG.mode === 'semana') AG.medicoSemana = m.medico_id; else AG.medicos?.add(m.medico_id);
  go('#/agenda/' + AG.date);
}

// ---------- modal de marcação ----------
async function openMarcacao({ id, date, hora, medico_id, gabinete_id, paciente, duracao, servico_id, notas, onSaved } = {}) {
  const lk = L(); const cfg = lk.config;
  let m = id ? await GET('marcacoes/' + id) : null;
  const durDefault = duracao || byId(lk.servicos, servico_id)?.duracao_min || 30;
  // com id + data/hora (vaga escolhida para uma marcação existente): abre-a já com o novo horário/médico
  const ini = m && !date ? m.inicio : `${date || AG.date || isoDate()}T${hora || '09:00'}`;
  const dur = m ? toMin(fmtTime(m.fim)) - toMin(fmtTime(m.inicio)) + (m.fim.slice(0, 10) !== m.inicio.slice(0, 10) ? 1440 : 0) : durDefault;
  const medId = (m && !date ? m.medico_id : medico_id) || m?.medico_id || App.user.medico_id || ativos(lk.medicos)[0]?.id;
  const estados = ativos(lk.estados);
  if (!m) { // nova marcação num feriado: avisa antes de abrir o formulário
    const hol = await feriadoDe(ini.slice(0, 10));
    if (hol && !await confirmDlg(`${fmtDate(ini)} é feriado (${hol}). Marcar mesmo assim?`, 'Marcar mesmo assim')) return;
  }
  const rapido = m ? estadoRapido(m, { consulta: false }) : '';
  const body = `<form class="form-grid">
    ${rapido.includes('data-est') ? `<div class="s4 row" id="mk-rapido" style="margin-bottom:4px"><span class="muted small">Chegada:</span> ${rapido}</div>` : ''}
    ${m && cobrancaChip(m) ? `<div class="s4" style="margin-bottom:4px"><span class="muted small">Cobrança:</span>${cobrancaChip(m)}</div>` : ''}
    ${m ? `<div class="s4">${pacField('paciente_id', m.paciente_id, m.paciente_nome, 'Paciente', true)}</div>` : `<div class="s3">${pacField('paciente_id', paciente?.id, paciente?.nome, 'Paciente', true)}</div>
    <div class="field"><label class="f">&nbsp;</label><button type="button" id="mk-newpac" style="width:100%">Novo paciente</button></div>`}
    <div class="s4" id="mk-alert" hidden></div>
    ${fld('Médico *', sel('medico_id', opts(lk.medicos, medId, { only: x => x.ativo }), 'required'), 's2')}
    ${fld('Gabinete', sel('gabinete_id', opts(lk.gabinetes, m?.gabinete_id ?? gabinete_id, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
    ${fld('Serviço / motivo', sel('servico_id', opts(lk.servicos, m?.servico_id ?? servico_id, { empty: 'Por escolher', only: x => x.ativo, label: s => `${s.codigo ? s.codigo + ' · ' : ''}${s.nome} (${s.duracao_min} min)` })), 's4')}
    ${fld('Data *', inp('data', ini.slice(0, 10), 'type="date" required'))}
    ${fld('Hora *', inp('hora', fmtTime(ini), `required type="time" step="${(Number(cfg.agenda_intervalo) || 15) * 60}"`))}
    ${fld('Duração (min)', inp('duracao', dur, 'type="number" min="5" step="5"'))}
    ${fld('Estado', sel('estado_id', opts(estados, m?.estado_id ?? estados[0]?.id)))}
    <div class="s4">${chk('primeira', m?.primeira, 'Primeira consulta')}</div>
    ${fld('Notas', txt('notas', m?.notas ?? notas), 's4')}
    <div class="s4 small muted" id="mk-info"></div>
  </form>`;
  const buttons = [];
  if (m) buttons.push({ label: 'Eliminar marcação', cls: 'danger', mais: true, onClick: async () => {
    if (!await confirmDlg('Eliminar definitivamente esta marcação? (Para manter histórico, altere o estado para Desmarcada.)', 'Eliminar', true)) return false;
    await DEL('marcacoes/' + m.id); toast('Marcação eliminada'); refreshCurrent();
  } });
  if (m && cobravel(m)) buttons.push({ label: cobValor(m.cobranca) ? `Cobrar ${eur(cobValor(m.cobranca))}` : 'Cobrar', onClick: () => { cobrarConsulta(m.id); } });
  if (m) buttons.push({ label: 'Abrir consulta', onClick: () => go('#/consulta/' + m.id) });
  if (m) buttons.push({ label: 'Avisar paciente', mais: true, onClick: async () => { await smsMarcacoes([m.id], `Avisar ${m.paciente_nome}`, 'Confirmação de marcação'); return false; } });
  if (m) buttons.push({ label: 'Remarcar', onClick: () => remarcarNaGrelha(m) });
  { const bv = vagaBotao(m); if (bv) buttons.push(bv); } // hora livre ou desmarcada: avisar a lista de espera (automacoes.js)
  buttons.push({ label: 'Cancelar' });
  buttons.push({ label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha um paciente da lista (ou crie um novo).');
    const s = toMin(f.hora); const e = s + (Number(f.duracao) || 30);
    if (e >= 1440) throw new Error('A marcação não pode passar da meia-noite');
    const payload = { paciente_id: Number(f.paciente_id), medico_id: Number(f.medico_id), gabinete_id: f.gabinete_id ? Number(f.gabinete_id) : null,
      servico_id: f.servico_id ? Number(f.servico_id) : null, estado_id: Number(f.estado_id), notas: f.notas, primeira: f.primeira,
      inicio: `${f.data}T${f.hora}`, fim: `${f.data}T${minToHHMM(e)}` };
    const save = forcar => m ? PUT('marcacoes/' + m.id, { ...payload, forcar }) : POST('marcacoes', { ...payload, forcar });
    const gravada = await gravarComConflito(save, { id: m?.id, medico_id: payload.medico_id, duracao: e - s, servico_id: payload.servico_id, notas: f.notas,
      paciente: { id: payload.paciente_id, nome: $('[data-pac]', c.body).value } }, c.close).catch(err => {
      if (err.codigo === 'medico_nao_atribuido') { // a mensagem fica junto ao campo Médico (o modal marca o campo inválido)
        const sm = $('[name=medico_id]', c.body); sm.setCustomValidity(err.message);
        sm.addEventListener('change', () => sm.setCustomValidity(''), { once: true });
      }
      throw err;
    });
    if (!gravada) return false;
    toast('Marcação guardada');
    if (onSaved) await onSaved(gravada); else refreshCurrent();
    vagaAoDesmarcar(m, gravada);
  } });
  modal({ title: m ? `Marcação: ${m.paciente_nome}` : 'Nova marcação', size: 'lg', body, buttons, onOpen: c => {
    const form = $('form', c.body);
    const info = async pid => {
      const alEl = $('#mk-alert', c.body);
      if (!pid) { $('#mk-info', c.body).textContent = ''; alEl.hidden = true; return; }
      const p = await GET(`pacientes/${pid}/resumo`);
      alEl.innerHTML = alertasHtml({ ...p, alertas_extra: [...(p.alertas_extra || []), p.saldo.saldo > 0 && `Saldo em dívida: ${eur(p.saldo.saldo)}`] });
      alEl.hidden = !alEl.innerHTML; $('.alert', alEl)?.style.setProperty('margin', '0');
      const al = [p.telemovel && `Tel.: ${p.telemovel}`, p.ultima && `Última: ${fmtDT(p.ultima.inicio)} (${p.ultima.estado_nome})`].filter(Boolean);
      $('#mk-info', c.body).innerHTML = al.map(esc).join(' · ');
    };
    bindPacField(form, 'paciente_id', p => { info(p.id); form.servico_id.focus(); });
    if (m || paciente) info(m?.paciente_id ?? paciente.id);
    form.servico_id.onchange = () => { const s = byId(lk.servicos, form.servico_id.value); if (s) form.duracao.value = s.duracao_min; };
    if (!m) { $('#mk-newpac', c.body).onclick = () => editPaciente(null, p => { form.paciente_id.value = p.id; $('[data-pac]', form).value = p.nome; info(p.id); form.servico_id.focus(); }); return; }
    // marcação existente: nome do paciente no título leva à ficha; o foco vai para o Estado
    $('header h2', c.el).innerHTML = `Marcação: <a href="#/paciente/${m.paciente_id}" title="Abrir a ficha do paciente">${esc(m.paciente_nome)}</a>`;
    form.estado_id.focus();
    // Presente/Faltou: grava só o estado; com outras alterações por guardar, grava tudo (Guardar)
    $$('[data-est]', c.body).forEach(b => b.onclick = async () => {
      form.estado_id.value = b.dataset.est;
      if (c.el._dirty()) return $('footer button.primary', c.el).click();
      await act(() => PUT('marcacoes/' + m.id, { estado_id: Number(b.dataset.est), forcar: true }), 'Estado atualizado');
      c.close(); refreshCurrent();
    });
  } });
}

function refreshCurrent() { if (['agenda', 'inicio', 'paciente', 'listagens'].includes(App.current)) render(); }

// ---------- procurar vaga ----------
function procurarVaga(preset = {}) {
  const lk = L(); const meds = ativos(lk.medicos); const cfg = lk.config;
  const diasAb = (cfg.agenda_dias || '1,2,3,4,5').split(',');
  modal({ title: 'Pesquisa de vagas', size: 'lg', semAlteracoes: true, body: `<form class="form-grid">
      ${fld('Médico', sel('medico_id', opts(meds, preset.medico_id || (AG.medicos && [...AG.medicos][0]))), 's2')}
      ${fld('2.º médico (opcional, ambos livres)', sel('medico2_id', opts(meds, null, { empty: 'Por escolher' })), 's2')}
      ${fld('Duração (min)', inp('duracao', preset.duracao || 30, 'type="number" step="5" min="5"'))}${fld('A partir de', inp('de', isoDate(), 'type="date"'))}
      ${fld('Hora mínima', inp('hora_min', cfg.agenda_inicio || '09:00', 'type="time"'))}${fld('Hora máxima', inp('hora_max', cfg.agenda_fim || '19:30', 'type="time"'))}
      <div class="s4">${chk('manha', 1, 'Manhã')}${chk('tarde', 1, 'Tarde')}${chk('noite', 0, 'Noite (após 20h)')}${chk('feriados', 0, 'Incluir feriados')}</div>
      <div class="s4"><label class="f">Dias da semana</label>${[1, 2, 3, 4, 5, 6, 0].map(d => `<label class="check"><input type="checkbox" data-dia="${d}" ${diasAb.includes(String(d)) ? 'checked' : ''}> ${DIAS_C[d]}</label>`).join('')}</div>
    </form><div id="vg-res"></div>`,
  buttons: [{ label: 'Fechar' }, { label: 'Pesquisar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    const dias = $$('[data-dia]:checked', c.body).map(x => x.dataset.dia).join(',');
    if (!dias) throw new Error('Escolha pelo menos um dia da semana');
    const qs = new URLSearchParams({ medico_id: f.medico_id, medico2_id: f.medico2_id || '', duracao: f.duracao, de: f.de, hora_min: f.hora_min, hora_max: f.hora_max,
      manha: f.manha, tarde: f.tarde, noite: f.noite, feriados: f.feriados, dias, limite: 30 });
    const r = await GET('pesquisa-vagas?' + qs);
    $('#vg-res', c.body).innerHTML = r.length ? `<p class="muted small">Clique numa vaga para marcar.</p>${table(r, [
      { h: 'Dia', f: v => `${DIAS[new Date(v.inicio).getDay()]}, ${fmtDate(v.inicio)}` }, { h: 'Hora', f: v => `<b>${fmtTime(v.inicio)}</b> a ${fmtTime(v.fim)}` },
      { h: 'Médico(s)', f: v => v.medicos.map(id => esc(byId(lk.medicos, id)?.nome)).join(' + ') }], { onClick: v => {
        c.close(); openMarcacao({ id: preset.id, date: v.inicio.slice(0, 10), hora: fmtTime(v.inicio), medico_id: Number(f.medico_id), duracao: Number(f.duracao),
          paciente: preset.paciente, servico_id: preset.servico_id, notas: preset.notas });
      } })}` : '<div class="empty">Sem vagas com estes critérios nos próximos 4 meses</div>';
    return false;
  } }] });
}

// ---------- bloqueios da agenda ----------
function editBloqueio(b, { date, medico_id } = {}) {
  const lk = L(); const isNew = !b;
  b = b || { tipo: 'ferias', medico_id, inicio: `${date || isoDate()}T00:00`, fim: `${date || isoDate()}T23:59` };
  const tipos = Object.entries(lk.tipos_bloqueio);
  const buttons = [];
  if (!isNew) buttons.push({ label: 'Remover', cls: 'danger', left: true, onClick: async () => {
    if (!await confirmDlg(`Remover este bloqueio (${lk.tipos_bloqueio[b.tipo] || b.tipo}, ${fmtDT(b.inicio)} → ${fmtDT(b.fim)})? A agenda volta a ficar livre nesse período.`, 'Remover', true)) return false;
    await DEL('t/bloqueios/' + b.id); toast('Bloqueio removido'); refreshCurrent();
  } });
  buttons.push({ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    const inicio = `${f.d1}T${f.dia_todo ? '00:00' : f.h1}`, fim = `${f.d2}T${f.dia_todo ? '23:59' : f.h2}`;
    if (fim <= inicio) throw new Error('O fim tem de ser depois do início');
    const ate = [f.d2, addDays(f.d1, 365)].sort()[0]; // o servidor limita o intervalo da agenda
    const ocup = (await GET(`agenda?de=${f.d1}&ate=${ate}`)).filter(m => (!f.medico_id || String(m.medico_id) === f.medico_id) && m.inicio < fim && m.fim > inicio && !['INATIVAS', 'FALTAS'].includes(m.estado_categoria));
    if (ocup.length && !await confirmDlg(`Existem ${ocup.length} marcação(ões) neste período (ex.: ${ocup[0].paciente_nome} a ${fmtDT(ocup[0].inicio)}). Bloquear mesmo assim? As marcações não são alteradas.`, 'Bloquear')) return false;
    const payload = { medico_id: f.medico_id ? Number(f.medico_id) : null, tipo: f.tipo, motivo: f.motivo, inicio, fim };
    isNew ? await POST('t/bloqueios', payload) : await PUT('t/bloqueios/' + b.id, payload);
    toast('Agenda bloqueada'); refreshCurrent();
  } });
  const diaTodo = fmtTime(b.inicio) === '00:00' && fmtTime(b.fim) === '23:59';
  modal({ title: isNew ? 'Bloquear agenda' : 'Bloqueio da agenda', body: `<form class="form-grid">
    ${fld('Médico', sel('medico_id', opts(lk.medicos, b.medico_id, { empty: 'Todos (clínica fechada)', only: x => x.ativo })), 's2')}
    ${fld('Tipo', sel('tipo', optsArr(tipos, b.tipo)), 's2')}
    ${fld('De', inp('d1', b.inicio.slice(0, 10), 'type="date"'))}${fld('Hora', inp('h1', diaTodo ? '09:00' : fmtTime(b.inicio), 'type="time"'))}
    ${fld('Até', inp('d2', b.fim.slice(0, 10), 'type="date"'))}${fld('Hora', inp('h2', diaTodo ? '13:00' : fmtTime(b.fim), 'type="time"'))}
    <div class="s4">${chk('dia_todo', diaTodo, 'Dia(s) inteiro(s)')}</div>
    ${fld('Motivo / notas', inp('motivo', b.motivo), 's4')}</form>`, buttons,
  onOpen: c => {
    const form = $('form', c.body);
    const upd = () => { form.h1.disabled = form.h2.disabled = form.dia_todo.checked; };
    form.dia_todo.onchange = upd; upd();
    form.d1.onchange = () => { if (form.d2.value < form.d1.value) form.d2.value = form.d1.value; };
  } });
}

// ---------- lista de espera ----------
async function listaEspera() {
  const rows = await GET('espera');
  const m = modal({ title: `Lista de espera (${rows.length})`, size: 'lg', body: table(rows, [
    { h: 'Desde', f: r => fmtDate(r.criado_em) }, { h: 'Paciente', f: r => `<b>${esc(r.paciente_nome)}</b><br><span class="small muted">${esc(r.telemovel)}</span>` },
    { h: 'Médico', f: r => esc(r.medico_nome) }, { h: 'Serviço', f: r => esc(r.servico_nome) }, { h: 'Preferência', f: r => esc(r.preferencia) }, { h: 'Notas', f: r => esc(r.notas) },
    { h: '', cls: 'right', f: r => `<span class="nowrap"><button class="sm primary" data-mk="${r.id}">Marcar</button> <button class="sm" data-vg="${r.id}">Vagas</button> <button class="ghost sm icon" data-ed="${r.id}" aria-label="Editar" title="Editar"><i data-ic="edit"></i></button></span>` },
  ], { empty: 'Ninguém em lista de espera' }),
  buttons: [{ label: 'Adicionar', left: true, onClick: () => editEspera(null) }, { label: 'Fechar' }] });
  const pac = r => ({ id: r.paciente_id, nome: r.paciente_nome });
  $$('[data-mk]', m.body).forEach(b => b.onclick = async () => {
    const r = byId(rows, b.dataset.mk);
    m.close(); // só sai da lista de espera quando a marcação fica gravada
    openMarcacao({ paciente: pac(r), medico_id: r.medico_id, servico_id: r.servico_id, onSaved: async () => { await PUT('t/lista_espera/' + r.id, { estado: 'marcado' }); refreshCurrent(); } });
  });
  $$('[data-vg]', m.body).forEach(b => b.onclick = () => { const r = byId(rows, b.dataset.vg); m.close(); procurarVaga({ medico_id: r.medico_id, paciente: pac(r) }); });
  $$('[data-ed]', m.body).forEach(b => b.onclick = () => { m.close(); editEspera(byId(rows, b.dataset.ed)); });
}
function editEspera(r, paciente) {
  const lk = L(); const isNew = !r; r = r || { paciente_id: paciente?.id, paciente_nome: paciente?.nome };
  const buttons = [];
  if (!isNew) buttons.push({ label: 'Retirar da lista', cls: 'danger', left: true, onClick: async () => { await PUT('t/lista_espera/' + r.id, { estado: 'cancelado' }); toast('Retirado da lista de espera'); refreshCurrent(); } });
  buttons.push({ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha o paciente');
    for (const k of ['paciente_id', 'medico_id', 'servico_id']) f[k] = f[k] ? Number(f[k]) : null;
    isNew ? await POST('t/lista_espera', f) : await PUT('t/lista_espera/' + r.id, f);
    toast('Lista de espera atualizada'); refreshCurrent();
  } });
  modal({ title: isNew ? 'Adicionar à lista de espera' : 'Lista de espera', body: `<form class="form-grid">
    <div class="s4">${pacField('paciente_id', r.paciente_id, r.paciente_nome, 'Paciente', true)}</div>
    ${fld('Médico', sel('medico_id', opts(lk.medicos, r.medico_id, { empty: 'Qualquer', only: x => x.ativo })), 's2')}
    ${fld('Serviço', sel('servico_id', opts(lk.servicos, r.servico_id, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
    ${fld('Preferência de horário', inp('preferencia', r.preferencia, 'placeholder="ex.: manhãs, 2.ª e 4.ª"'), 's4')}${fld('Notas', txt('notas', r.notas), 's4')}</form>`,
  buttons, onOpen: c => bindPacField($('form', c.body), 'paciente_id') });
}

// ---------- lembretes SMS ----------
async function lembretesDia() {
  const dia = addDays(AG.date, AG.date === isoDate() ? 1 : 0);
  const marc = (await GET(`agenda?de=${dia}&ate=${dia}`)).filter(m => !['INATIVAS', 'FALTAS', 'REALIZADAS'].includes(m.estado_categoria));
  if (!marc.length) return toast('Sem marcações ativas em ' + fmtDate(dia));
  await smsMarcacoes(marc.map(m => m.id), `Lembretes para ${fmtDate(dia)} (${marc.length})`, 'Lembrete de consulta');
}
async function smsMarcacoes(ids, titulo = 'Avisar paciente', modeloNome) { return enviarAviso({ marcacao_ids: ids }, titulo, modeloNome); }

// Janela única de mensagens (SMS e/ou e-mail) para marcações ou pacientes
async function enviarAviso(alvo, titulo = 'Enviar mensagem', modeloNome) {
  const modelos = ativos(L().sms_modelos);
  const est = await GET('sms/estado').catch(() => ({ email: false, sms: false }));
  const mdef = modelos.find(m => m.nome === modeloNome) || modelos[0];
  modal({ title: titulo, size: 'lg', semAlteracoes: true, semCtrlS: true, body: `<form class="form-grid">
      ${fld('Modelo', sel('modelo_id', opts(modelos, mdef?.id)), 's2')}
      <div class="s2"><label class="f">Enviar por</label><div style="padding-top:5px">${chk('c_sms', 1, 'SMS')}${chk('c_email', 0, 'E-mail')}</div></div>
      <div class="s4 small muted">${est.sms ? 'SMS: envio automático ativo.' : 'SMS: sem fornecedor configurado. As mensagens ficam preparadas para copiar ou abrir no telemóvel.'}
        ${est.email ? ' E-mail: envio ativo.' : ' E-mail: não configurado (Configuração → E-mail e SMS).'}</div>
    </form><div id="sms-res"></div>`,
  buttons: [{ label: 'Fechar' }, { label: 'Pré-visualizar', onClick: c => go_(c, false) }, { label: 'Enviar', cls: 'primary', onClick: c => go_(c, true) }] });
  async function go_(c, enviar) {
    const f = readForm($('form', c.body));
    const canais = [f.c_sms && 'sms', f.c_email && 'email'].filter(Boolean);
    if (!canais.length) throw new Error('Escolha SMS e/ou e-mail');
    if (enviar && !await confirmDlg(`Enviar ${canais.join(' e ').replace('email', 'e-mail').toUpperCase()} para ${pl((alvo.marcacao_ids || alvo.paciente_ids || []).length, 'destinatário')}?`, 'Enviar')) return false;
    const r = await POST(enviar ? 'sms/enviar' : 'sms/preparar', { ...alvo, modelo_id: Number(f.modelo_id), canais });
    $('#sms-res', c.body).innerHTML = smsResultado(r); bindSmsResultado(c.body);
    if (enviar) { const ok = r.filter(x => x.estado === 'enviado').length; toast(`${pl(ok, 'enviada')}${r.length - ok ? ` · ${r.length - ok} por enviar` : ''}`); }
    return false;
  }
}
const EST_MSG = { enviado: 'st-pago', preparado: 'st-real', erro: 'st-nec', 'sem consentimento': 'st-orc', 'sem número': 'st-orc', 'sem e-mail': 'st-orc' };
function smsResultado(r) {
  return table(r, [{ h: 'Paciente', f: x => esc(x.nome) }, { h: 'Canal', f: x => x.canal === 'email' ? 'E-mail' : 'SMS' }, { h: 'Destino', f: x => `<span class="num">${esc(x.destino || '')}</span>` },
    { h: 'Mensagem', f: x => `<span class="small">${x.canal === 'email' ? `<b>${esc(x.assunto)}</b><br>` : ''}${esc(x.texto)}</span>` },
    { h: 'Estado', f: x => `<span class="st ${EST_MSG[x.estado] || ''}">${esc(x.estado)}</span>${x.erro ? `<div class="small danger">${esc(x.erro)}</div>` : ''}${x.a_repetir ? '<div class="small muted">Vai ser tentada de novo sozinha.</div>' : ''}` },
    { h: '', f: x => x.estado === 'preparado' && x.canal === 'sms' && x.destino ? `<span class="nowrap"><button class="sm" data-copy="${esc(x.texto)}">Copiar</button> <a class="btn sm" href="sms:${esc(x.destino)}?body=${encodeURIComponent(x.texto)}">Abrir</a></span>`
      : x.estado === 'preparado' && x.canal === 'email' && x.destino ? `<a class="btn sm" href="mailto:${esc(x.destino)}?subject=${encodeURIComponent(x.assunto)}&body=${encodeURIComponent(x.texto)}">Abrir</a>` : '' }]);
}
function bindSmsResultado(root) { $$('[data-copy]', root).forEach(b => b.onclick = () => { navigator.clipboard?.writeText(b.dataset.copy); toast('Copiado'); }); }

async function imprimirAgenda() {
  const de = AG.mode === 'semana' ? weekStart(AG.date) : AG.date, ate = AG.mode === 'semana' ? addDays(de, 6) : AG.date;
  let marc = await GET(`agenda?de=${de}&ate=${ate}`);
  if (AG.mode === 'semana') marc = marc.filter(m => m.medico_id === AG.medicoSemana);
  else if (AG.mode !== 'gabinetes') marc = marc.filter(m => AG.medicos.has(m.medico_id));
  const grupos = {};
  for (const m of marc) (grupos[AG.mode === 'semana' ? fmtDate(m.inicio) : m.medico_nome] ||= []).push(m);
  printHTML(`<div class="doc"><div class="dh">${cabecalhoClinica()}<div><h2>Agenda</h2>${de === ate ? dataLonga(de) : fmtDate(de) + ' a ' + fmtDate(ate)}</div></div>
    ${Object.entries(grupos).map(([g, l]) => `<h3>${esc(g)}</h3><table><tr><th>Hora</th><th>Paciente</th><th>Telemóvel</th><th>Serviço</th><th>Estado</th><th>Notas</th></tr>
    ${l.map(m => `<tr><td>${fmtTime(m.inicio)}-${fmtTime(m.fim)}</td><td>${esc(m.paciente_nome)}</td><td>${esc(m.paciente_telemovel)}</td><td>${esc(m.servico_nome)}</td><td>${esc(m.estado_nome)}</td><td>${esc(m.notas)}</td></tr>`).join('')}</table>`).join('') || '<p>Sem marcações.</p>'}</div>`);
}
