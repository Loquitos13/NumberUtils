'use strict';
/* Registos de qualidade (frente ENTIDADES; Portaria n.º 99/2024/1): ciclos de esterilização e equipamentos com manutenções, calibrações e
   testes (inclui o registo da prática de radiologia). Nada se apaga: anula-se com motivo e fica riscado na lista.
   Vermelho = vencido ou a vencer / não conforme; azul = conforme. */
const QL = { de: '', ate: '', eq: '' };
const QL_IND = { conforme: 'conforme', nao_conforme: 'não conforme', na: '—' };
const QL_CICLOS = ['B 134 °C', 'B 121 °C', 'Priões 134 °C', 'Teste Bowie-Dick', 'Teste Helix', 'Teste de vácuo'];
const qlPrazo = p => p.falta ? 'por preencher' : p.dias < 0 ? `venceu há ${pl(-p.dias, 'dia')}` : p.dias === 0 ? 'vence hoje' : `faltam ${pl(p.dias, 'dia')}`;
const qlAlertas = al => al.length ? `<ul class="ql-avisos" aria-label="Datas a vencer">${al.map(a => `<li><span class="grow"><b>${esc(a.equipamento)}</b> · ${esc(a.que)}: <span class="danger">${qlPrazo(a)}</span>${a.data ? ` <span class="muted num">(${fmtDate(a.data)})</span>` : ''}</span>
  <a class="lnk" href="#/qualidade/equipamento/${a.equipamento_id}">Abrir</a></li>`).join('')}</ul>` : '';

// linhas para o Painel do administrador (config.js › painelLinhas): datas de equipamentos a vencer, ciclos não conformes e autorizações pendentes
function entidadesPainel(p) {
  const q = p.qualidade, c = p.convencoes, out = [];
  const lin = (ok, titulo, texto, href, acao) => out.push({ ok, titulo, texto, href, acao });
  if (q && q.equipamentos) lin(!(q.vencidos || q.a_vencer), 'Equipamentos: manutenções, calibrações e testes',
    q.alertas.length ? q.alertas.map(a => `${esc(a.equipamento)} — ${esc(a.que.toLowerCase())}: ${qlPrazo(a)}`).join('; ') + '.' : 'Nenhuma data a vencer nos próximos 30 dias.', '#/qualidade/equipamentos', 'Abrir');
  if (q && q.nao_conformes_30d) lin(null, 'Ciclos de esterilização não conformes', `${q.nao_conformes_30d} nos últimos 30 dias.`, '#/qualidade', 'Ver');
  if (c && c.autorizacoes) lin(false, 'Autorizações de entidades pendentes', `${pl(c.autorizacoes, 'pedido')} por fazer ou à espera de resposta.`, '#/convencoes/autorizacoes', 'Abrir');
  return out;
}

function qlMoldura(view, sub, botoes = '') {
  view.innerHTML = `<div class="page-head"><h1>Qualidade</h1><div class="spacer"></div>${botoes}</div>
    <div class="subnav">${[['ciclos', 'Esterilização'], ['equipamentos', 'Equipamentos']].map(([k, l]) => `<button class="${k === sub ? 'active' : ''}" ${k === sub ? 'aria-current="page"' : ''} data-s="${k}">${l}</button>`).join('')}</div><div id="ql-body"></div>`;
  $$('.subnav button', view).forEach(b => b.onclick = () => go('#/qualidade' + (b.dataset.s === 'ciclos' ? '' : '/' + b.dataset.s)));
  return $('#ql-body', view);
}
route('qualidade', async (view, [sub = 'ciclos', id]) => {
  if (sub === 'equipamento' && id) return qlEquipamento(view, Number(id));
  if (sub === 'equipamentos') return qlEquipamentos(view);
  const qs = new URLSearchParams(Object.entries({ de: QL.de, ate: QL.ate, equipamento_id: QL.eq }).filter(([, v]) => v)).toString();
  const [r, g] = await Promise.all([GET('qualidade/ciclos' + (qs ? '?' + qs : '')), GET('qualidade')]);
  const body = qlMoldura(view, 'ciclos', '<button class="primary" id="ql-novo">Registar ciclo</button>');
  const ind = c => [['Fís.', c.ind_fisico], ['Quím.', c.ind_quimico], ['Biol.', c.ind_biologico]].filter(([, v]) => v && v !== 'na')
    .map(([l, v]) => `<span class="${v === 'nao_conforme' ? 'danger' : ''}">${l} ${QL_IND[v]}</span>`).join(' · ');
  const cols = [{ h: 'Data e hora', cls: 'nowrap num f-meta f-ini', f: c => fmtDT(c.data), csv: c => c.data },
    { h: 'Autoclave', cls: 'f-quem', f: c => `${esc(c.equipamento_nome || '')} <span class="muted num">ciclo ${esc(c.numero_ciclo || '')}</span>`, csv: c => c.equipamento_nome },
    { h: 'Tipo', cls: 'f-meta', f: c => esc(c.tipo || '') }, { h: 'Indicadores', cls: 'f-linha small', f: ind, csv: c => [c.ind_fisico, c.ind_quimico, c.ind_biologico].join(' / ') },
    { h: 'Resultado', cls: 'nowrap f-est', f: c => c.anulado_em ? '<span class="st st-anul">Anulado</span>' : c.resultado === 'conforme' ? '<span class="badge ok">Conforme</span>' : '<span class="badge danger">Não conforme</span>', csv: c => c.anulado_em ? 'anulado' : c.resultado },
    { h: 'Operador', cls: 'f-meta', f: c => esc(c.operador || '') },
    { h: 'Observações', cls: 'f-linha small', f: c => esc(c.observacoes || '') + (c.anulado_em ? `<div class="muted">Anulado em ${fmtDT(c.anulado_em)}${c.anulado_por_nome ? ' por ' + esc(c.anulado_por_nome) : ''}: ${esc(c.anulado_motivo || '')}</div>` : ''), csv: c => c.observacoes || '' },
    { h: '', cls: 'right nowrap f-fim', f: c => c.anulado_em || !(App.user.perfil === 'admin' || c.user_id === App.user.id) ? '' : `<button class="ghost sm" data-anular="${c.id}">Anular</button>`, csv: () => '' }];
  body.innerHTML = `${qlAlertas(g.alertas)}<div class="row" style="margin-bottom:10px">
      <select id="ql-eq" aria-label="Autoclave" style="width:auto">${opts(r.autoclaves, QL.eq, { empty: 'Todos os autoclaves' })}</select>
      <label class="sr-only" for="ql-de">De</label><input type="date" id="ql-de" value="${esc(QL.de)}" style="width:auto"><label class="sr-only" for="ql-ate">Até</label><input type="date" id="ql-ate" value="${esc(QL.ate)}" style="width:auto">
      <div class="spacer"></div><span class="muted small">${pl(r.rows.length, 'ciclo')}</span><button class="sm" id="ql-csv">Exportar</button></div>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.rows, cols, { rowCls: c => c.anulado_em ? 'off' : '',
    empty: qs ? 'Nenhum ciclo com este filtro.' : r.autoclaves.length ? 'Ainda não há ciclos registados. Depois de cada ciclo do autoclave, registe aqui o número, os indicadores e quem o fez.' : 'Ainda não há ciclos. Comece por criar o autoclave em «Equipamentos»; depois registe aqui cada ciclo.' })}</div>
    <div class="small muted" style="margin-top:6px">Um registo errado não se apaga: anula-se, com o motivo, e continua na lista.</div>`;
  $('#ql-eq').onchange = e => { QL.eq = e.target.value; render(); };
  $('#ql-de').onchange = e => { QL.de = e.target.value; render(); }; $('#ql-ate').onchange = e => { QL.ate = e.target.value; render(); };
  $('#ql-csv').onclick = () => downloadCSV('ciclos-esterilizacao', r.rows, cols.slice(0, 7).concat([{ h: 'N.º do ciclo', csv: c => c.numero_ciclo || '' }]));
  $('#ql-novo').onclick = () => qlCiclo(r);
  $$('[data-anular]', body).forEach(b => b.onclick = () => qlAnular(`qualidade/ciclos/${b.dataset.anular}/anular`, 'Anular o ciclo'));
});
async function qlAnular(url, titulo) {
  const motivo = await promptDlg(titulo, 'Motivo (obrigatório; o registo fica na lista, riscado)');
  if (motivo === null) return;
  await act(() => POST(url, { motivo }), 'Registo anulado'); render();
}
function qlCiclo(r) {
  if (!r.autoclaves.length) return confirmDlg('Ainda não há nenhum autoclave. Crie-o em Equipamentos (tipo «Autoclave») e volte a registar o ciclo.', 'Abrir Equipamentos').then(ok => ok && go('#/qualidade/equipamentos'));
  const agora = new Date(), eq0 = QL.eq || r.autoclaves[0].id;
  const selInd = (n, v) => sel(n, optsArr([['conforme', 'Conforme'], ['nao_conforme', 'Não conforme'], ['na', 'Não aplicável']], v));
  modal({ title: 'Registar ciclo de esterilização', body: `<form class="form-grid">
    ${fld('Data e hora', inp('data', `${isoDate()}T${pad(agora.getHours())}:${pad(agora.getMinutes())}`, `type="datetime-local" max="${isoDate()}T23:59" required`), 's2')}${fld('Autoclave', sel('equipamento_id', opts(r.autoclaves, eq0)), 's2')}
    ${fld('N.º do ciclo *', inp('numero_ciclo', r.seguinte[eq0] || '', 'required inputmode="numeric"'))}${fld('Tipo de ciclo', inp('tipo', QL_CICLOS[0], 'list="ql-tipos"'), 's2')}${fld('Operador', inp('operador', App.user.nome))}
    <datalist id="ql-tipos">${QL_CICLOS.map(t => `<option value="${t}">`).join('')}</datalist>
    <div class="s4"><h3 class="h-card">Resultado dos indicadores</h3></div>
    ${fld('Físico (registo do aparelho)', selInd('ind_fisico', 'conforme'), 's2')}${fld('Químico (integrador na carga)', selInd('ind_quimico', 'conforme'))}${fld('Biológico (esporos)', selInd('ind_biologico', 'na'))}
    ${fld('Observações', txt('observacoes', '', 'placeholder="Num ciclo não conforme: o que foi feito com a carga"'), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Registar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body)); f.equipamento_id = Number(f.equipamento_id);
    const x = await POST('qualidade/ciclos', f); toast(x.resultado === 'conforme' ? `Ciclo n.º ${x.numero_ciclo} registado: conforme` : `Ciclo n.º ${x.numero_ciclo} registado como não conforme`, x.resultado !== 'conforme'); render();
  } }], onOpen: c => { const form = $('form', c.body); form.equipamento_id.addEventListener('change', () => { form.numero_ciclo.value = r.seguinte[form.equipamento_id.value] || ''; }); } });
}

// ---------- equipamentos ----------
async function qlEquipamentos(view) {
  const g = await GET('qualidade'), adm = App.user.perfil === 'admin';
  const body = qlMoldura(view, 'equipamentos', adm ? '<button class="primary" id="ql-eq-novo">Novo equipamento</button>' : '');
  const cols = [{ h: 'Equipamento', cls: 'f-quem', f: e => `<a href="#/qualidade/equipamento/${e.id}">${esc(e.nome)}</a><div class="small muted">${[e.marca, e.modelo, e.n_serie && 'n.º série ' + e.n_serie].filter(Boolean).map(esc).join(' · ')}</div>` },
    { h: 'Tipo', cls: 'f-meta', f: e => esc(e.tipo_nome) }, { h: 'Local', cls: 'f-meta', f: e => esc(e.local || '') },
    { h: 'Último registo', cls: 'nowrap f-meta', f: e => e.ultimo ? `<span class="f-rot">último: </span>${esc((g.tipos_registo.find(t => t[0] === e.ultimo.tipo) || [])[1] || '')} <span class="num muted">${fmtDate(e.ultimo.data)}</span>` : '<span class="muted">sem registos</span>' },
    { h: 'Próximas datas', cls: 'f-linha', f: e => e.prazos.map(p => `<div class="${p.alerta ? 'danger' : ''}">${esc(p.que)}: ${p.data ? `<span class="num">${fmtDate(p.data)}</span> ` : ''}<span class="small">${p.alerta ? qlPrazo(p) : ''}</span></div>`).join('') || (e.ativo ? '<span class="muted">nenhuma marcada</span>' : '') },
    { h: 'Estado', cls: 'nowrap f-est', f: e => !e.ativo ? '<span class="badge">Inativo</span>' : e.prazos.some(p => p.alerta) ? '<span class="badge danger">A tratar</span>' : '<span class="badge ok">Em dia</span>' }];
  body.innerHTML = `${qlAlertas(g.alertas)}<div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(g.equipamentos, cols, { onClick: e => go('#/qualidade/equipamento/' + e.id), rowCls: e => e.ativo ? '' : 'off',
    empty: adm ? 'Ainda não há equipamentos. Crie o autoclave, os aparelhos de RX e os outros que têm manutenção, calibração ou testes com data marcada.' : 'Ainda não há equipamentos. A lista é criada pelo administrador.' })}</div>
    <div class="small muted" style="margin-top:6px">Avisa ${g.aviso_dias} dias antes de cada data. As datas a vencer aparecem também no Painel do administrador.</div>`;
  if (adm) $('#ql-eq-novo').onclick = () => qlEquipForm(null, g.tipos_equipamento);
}
function qlEquipForm(e, tipos) {
  const novo = !e; e = e || { tipo: 'autoclave', ativo: 1 };
  modal({ title: novo ? 'Novo equipamento' : 'Editar equipamento', body: `<form class="form-grid">
    ${fld('Nome *', inp('nome', e.nome, 'required'), 's2')}${fld('Tipo', sel('tipo', optsArr(tipos, e.tipo)))}${fld('Local', inp('local', e.local))}
    ${fld('Marca', inp('marca', e.marca))}${fld('Modelo', inp('modelo', e.modelo))}${fld('N.º de série', inp('n_serie', e.n_serie))}<div style="padding-top:22px">${chk('ativo', e.ativo, 'Em uso')}</div>
    <div class="s4" id="qle-rx"><div class="form-grid">${fld('Registo da prática de radiologia: data', inp('rx_registo_data', e.rx_registo_data, 'type="date"'), 's2')}${fld('Válido até', inp('rx_registo_validade', e.rx_registo_validade, 'type="date"'), 's2')}</div></div>
    ${fld('Observações', txt('observacoes', e.observacoes), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body)); if (!f.nome.trim()) throw new Error('Indique o nome do equipamento');
    f.ativo = f.ativo ? 1 : 0;
    const r = novo ? await POST('qualidade/equipamentos', f) : await PUT('qualidade/equipamentos/' + e.id, f);
    toast('Equipamento guardado'); novo ? go('#/qualidade/equipamento/' + r.id) : render();
  } }], onOpen: c => { const form = $('form', c.body), rx = () => { $('#qle-rx', form).hidden = form.tipo.value !== 'rx'; }; form.tipo.addEventListener('change', rx); rx(); } });
}
async function qlEquipamento(view, id) {
  const [r, g] = await Promise.all([GET(`qualidade/equipamentos/${id}/registos`), GET('qualidade')]), e = byId(g.equipamentos, id) || r.equipamento, adm = App.user.perfil === 'admin';
  const body = qlMoldura(view, 'equipamentos', `${adm ? '<button id="ql-ed">Editar</button>' : ''}<button class="primary" id="ql-reg">Registar intervenção</button>`);
  const cols = [{ h: 'Data', cls: 'nowrap num f-meta f-ini', f: x => fmtDate(x.data) }, { h: 'Tipo', cls: 'f-quem', f: x => esc(x.tipo_nome) },
    { h: 'O que foi feito', cls: 'f-linha', f: x => esc(x.descricao || '') + (x.anulado_em ? `<div class="small muted">Anulado em ${fmtDT(x.anulado_em)}${x.anulado_por_nome ? ' por ' + esc(x.anulado_por_nome) : ''}: ${esc(x.anulado_motivo || '')}</div>` : '') },
    { h: 'Resultado', cls: 'f-est', f: x => x.anulado_em ? '<span class="st st-anul">Anulado</span>' : esc(x.resultado || '') }, { h: 'Quem fez', cls: 'f-meta', f: x => esc(x.executante || x.user_nome || '') },
    { h: 'Próxima', cls: 'nowrap num f-meta', f: x => x.proxima ? `<span class="f-rot">próxima </span>${fmtDate(x.proxima)}` : '' },
    { h: '', cls: 'right nowrap f-fim', f: x => x.anulado_em || !(adm || x.user_id === App.user.id) ? '' : `<button class="ghost sm" data-anular="${x.id}">Anular</button>` }];
  body.innerHTML = `<div class="cv-ent"><a class="lnk small" href="#/qualidade/equipamentos">‹ Todos os equipamentos</a>
      <h2>${esc(e.nome)} ${e.ativo ? '' : '<span class="badge">Inativo</span>'}</h2>
      <div class="muted">${[e.tipo_nome || (g.tipos_equipamento.find(t => t[0] === e.tipo) || [])[1], e.marca, e.modelo, e.n_serie && 'n.º série ' + e.n_serie, e.local].filter(Boolean).map(esc).join(' · ')}</div>
      ${e.tipo === 'rx' ? `<div>Registo da prática de radiologia: ${e.rx_registo_data ? `<span class="num">${fmtDate(e.rx_registo_data)}</span>` : '<span class="danger">por preencher</span>'}${e.rx_registo_validade ? `, válido até <span class="num">${fmtDate(e.rx_registo_validade)}</span>` : ''}</div>` : ''}
      ${e.observacoes ? `<p class="cv-obs">${esc(e.observacoes).replace(/\n/g, '<br>')}</p>` : ''}</div>
    ${qlAlertas(g.alertas.filter(a => a.equipamento_id === id))}
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.registos, cols, { rowCls: x => x.anulado_em ? 'off' : '', empty: 'Ainda não há manutenções, calibrações nem testes registados para este equipamento. Registe a última e a data da próxima: o aviso aparece 30 dias antes.' })}</div>`;
  if (adm) $('#ql-ed').onclick = () => qlEquipForm(e, g.tipos_equipamento);
  $$('[data-anular]', body).forEach(b => b.onclick = () => qlAnular(`qualidade/registos/${b.dataset.anular}/anular`, 'Anular o registo'));
  $('#ql-reg').onclick = () => modal({ title: `Registar intervenção — ${e.nome}`, body: `<form class="form-grid">
    ${fld('Tipo', sel('tipo', optsArr(g.tipos_registo, 'manutencao')), 's2')}${fld('Data', inp('data', isoDate(), `type="date" max="${isoDate()}" required`))}${fld('Próxima em', inp('proxima', '', `type="date" min="${addDays(isoDate(), 1)}"`))}
    ${fld('O que foi feito', inp('descricao', ''), 's4')}${fld('Resultado', inp('resultado', '', 'placeholder="ex.: Conforme"'), 's2')}${fld('Quem fez (empresa ou pessoa)', inp('executante', ''), 's2')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Registar', cls: 'primary', onClick: async c => { await POST(`qualidade/equipamentos/${id}/registos`, readForm($('form', c.body))); toast('Intervenção registada'); render(); } }] });
}
