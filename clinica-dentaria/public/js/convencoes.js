'use strict';
/* Convenções e seguradoras (frente ENTIDADES): Faturação › Convenções — entidades e as suas tabelas de preços, autorizações pendentes e
   valores a receber por entidade. E as costuras que as outras páginas usam: o preço convencionado no seletor de tratamentos (convPreco),
   «Paciente X · Entidade Y» em cada ato (convPartes) e no orçamento (convOrcamento, convOrcResumo).
   Cores: vermelho = por fazer (por pedir, por faturar); azul = feito (aprovada, recebido); cinzento = à espera. */
const CV = { pac: {}, aut: 'pendentes', rec: { entidade_id: '', mes: '', estado: '' }, sel: new Set() };
const cvAdmin = () => App.user?.perfil === 'admin';
const cvGere = () => ['admin', 'rececao'].includes(App.user?.perfil);
const CV_AUT_COR = { por_pedir: 'danger', pedida: '', aprovada: 'ok', recusada: '' };
const CV_REC_COR = { por_faturar: 'danger', faturado: '', recebido: 'ok' };
const CV_CSV = ['codigo', 'tratamento', 'preco', 'modo', 'parte_entidade', 'parte_paciente', 'codigo_ato', 'autorizacao'];
SEC_FAT.splice(SEC_FAT.findIndex(s => s[0] === '#/cheques') + 1, 0, ['#/convencoes', 'Convenções']); // separador em Faturação, a seguir aos cheques-dentista

// ---------- costuras ----------
// lê (e guarda) a convenção do paciente: chama-se ao abrir o odontograma e o orçamento
async function convCarregar(p) {
  if (!p?.id) return null;
  try { CV.pac[p.id] = await GET('convencoes/preco?paciente_id=' + p.id); } catch { CV.pac[p.id] = { entidade: null, precos: {} }; }
  return CV.pac[p.id];
}
const convRegra = (pid, sid) => CV.pac[pid]?.precos?.[sid] || null;
const convTexto = (paciente, entidade, nome) => `Paciente ${eur(paciente)} · ${esc(nome || 'Entidade')} ${eur(entidade)}`;
// preço a mostrar no seletor de tratamentos: o convencionado quando o paciente tem entidade com este ato na tabela; `comPartes` junta a repartição
function convPreco(p, sv, comPartes) {
  const r = convRegra(p?.id, sv?.id);
  if (!r) return eur(sv?.preco);
  return comPartes ? `${eur(r.preco)}<span class="conv-partes">${convTexto(r.paciente_eur, r.entidade_eur, CV.pac[p.id].entidade?.nome)}${r.autorizacao ? ' · exige autorização' : ''}</span>` : eur(r.preco);
}
// o que cabe a cada parte num ato já registado (colunas parte_paciente / parte_entidade do tratamento)
function convPartes(t) {
  if (!t || !t.conv_entidade_id || t.parte_entidade == null) return '';
  return ` <span class="conv-partes">${convTexto(t.parte_paciente, t.parte_entidade, byId(L().entidades, t.conv_entidade_id)?.nome)}</span>`;
}
// resumo de um orçamento gravado (o servidor devolve as partes em cada linha)
function convOrcResumo(o) {
  const ls = (o.linhas || []).filter(l => l.conv_entidade_id);
  if (!ls.length) return '';
  const ent = ls.reduce((s, l) => s + (l.parte_entidade || 0), 0);
  return `<p class="right conv-orc" id="orc-conv">${convTexto(o.total - ent, ent, byId(L().entidades, ls[0].conv_entidade_id)?.nome)}</p>`;
}
// editor de orçamento: ao escolher um serviço, o preço proposto passa a ser o convencionado; por baixo das linhas, o que cabe a cada parte
function convOrcamento(root, linhas, form) {
  if (!root || !form) return;
  const nota = document.createElement('div'); nota.className = 'conv-orc small s4'; nota.id = 'oe-conv'; root.after(nota);
  const pid = () => Number(form.paciente_id?.value) || null;
  let de = null; // paciente cuja tabela está carregada
  const resumo = () => {
    const c = CV.pac[pid()];
    if (!c || !c.entidade) { nota.textContent = ''; return; }
    if (!c.valida) { nota.innerHTML = `<span class="muted">${esc(c.entidade.nome)}: ${esc(c.motivo)} Aplicam-se os preços da clínica.</span>`; return; }
    let ent = 0, tot = 0, n = 0, aut = 0;
    for (const l of linhas) {
      const t = totLinha({ preco: Number(l.preco) || 0, qtd: Number(l.qtd) || 0, desconto_pct: Number(l.desconto_pct) || 0, iva: Number(l.iva) || 0 }), r = c.precos[l.servico_id];
      tot += t;
      if (r) { n++; aut += r.autorizacao ? 1 : 0; ent += r.modo === 'pct' ? Math.round(t * r.parte_entidade) / 100 : Math.min(t, r.parte_entidade); }
    }
    nota.innerHTML = n ? `<b>${convTexto(tot - ent, ent, c.entidade.nome)}</b> <span class="muted">· ${pl(n, 'linha')} pela tabela da entidade${aut ? `, ${aut} com autorização a pedir` : ''}. O preço pode ser alterado à mão.</span>`
      : `<span class="muted">${esc(c.entidade.nome)}: nenhuma linha deste orçamento está na tabela da entidade.</span>`;
  };
  const carregar = async () => { const id = pid(); if (id === de) return resumo(); de = id; if (id) await convCarregar({ id }); resumo(); };
  root.addEventListener('change', e => {
    if (e.target.name !== 'servico_id') return resumo();
    const i = Number(e.target.closest('tr')?.dataset.i), l = linhas[i], r = l && CV.pac[pid()]?.precos?.[l.servico_id];
    if (r) { l.preco = r.preco; l.desconto_pct = 0; linhasEditor(root, linhas); }
    resumo();
  });
  root.addEventListener('input', resumo); root.addEventListener('click', () => setTimeout(resumo));
  form.addEventListener('change', e => { if (e.target.name === 'paciente_id') carregar(); });
  // o seletor de paciente escreve o id num campo escondido, sem evento: confere-se enquanto a janela estiver aberta
  const t = setInterval(() => { if (!form.isConnected) return clearInterval(t); if (pid() !== de) carregar(); }, 400);
  carregar();
}

// ---------- página ----------
function cvMoldura(view, sub, botoes = '') {
  view.innerHTML = `<div class="page-head"><h1>Faturação</h1><div class="spacer"></div>${botoes}</div>${secTabs(SEC_FAT, '#/convencoes')}
    <div class="subnav">${[['entidades', 'Entidades e tabelas'], ['autorizacoes', 'Autorizações'], cvGere() && ['receber', 'A receber das entidades']].filter(Boolean)
    .map(([k, l]) => `<button class="${k === sub ? 'active' : ''}" ${k === sub ? 'aria-current="page"' : ''} data-s="${k}">${l}</button>`).join('')}</div><div id="cv-body"></div>`;
  $$('.subnav button', view).forEach(b => b.onclick = () => go('#/convencoes' + (b.dataset.s === 'entidades' ? '' : '/' + b.dataset.s)));
  return $('#cv-body', view);
}
route('convencoes', async (view, [sub = 'entidades', id]) => {
  if (sub === 'entidade' && id) return cvEntidade(view, Number(id));
  if (sub === 'autorizacoes') return cvAutorizacoes(view);
  if (sub === 'receber' && cvGere()) return cvReceber(view);
  const r = await GET('convencoes');
  const body = cvMoldura(view, 'entidades', `<details class="mais"><summary class="btn" aria-label="Imprimir para afixar">Para afixar ⋯</summary><div class="mais-menu" role="menu">
    <button role="menuitem" id="cv-imp-precos">Tabela de preços da clínica</button><button role="menuitem" id="cv-imp-conv">Lista de convenções e acordos</button></div></details>
    ${cvAdmin() ? '<button class="primary" id="cv-nova">Nova entidade</button>' : ''}`);
  const cols = [{ h: 'Entidade', cls: 'f-quem', f: e => `<a href="#/convencoes/entidade/${e.id}">${esc(e.nome)}</a><div class="small muted">${esc(e.tipo_nome)}${e.nif ? ' · NIF <span class="num">' + esc(e.nif) + '</span>' : ''}</div>` },
    { h: 'Tabela', cls: 'nowrap f-meta', f: e => e.n_atos ? `<span class="num">${pl(e.n_atos, 'ato')}</span>` : '<span class="muted">sem tabela</span>' },
    { h: 'Pacientes', cls: 'right num f-meta', f: e => e.n_pacientes ? `<span class="f-rot">pacientes: </span>${e.n_pacientes}` : '' },
    { h: 'Contacto', cls: 'f-linha', f: e => [e.telefone && `<span class="num">${esc(e.telefone)}</span>`, e.email && esc(e.email)].filter(Boolean).join(' · ') },
    { h: 'Estado', cls: 'nowrap f-est', f: e => e.ativo ? '<span class="badge ok">Ativa</span>' : '<span class="badge">Inativa</span>' }];
  body.innerHTML = `<p class="muted cv-intro">Cada entidade tem a sua tabela: o preço convencionado de cada tratamento e o que cabe à entidade e ao paciente. Quando o paciente tem a entidade na ficha, é esse o preço proposto ao registar um ato ou ao fazer um orçamento.</p>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.entidades, cols, { onClick: e => go('#/convencoes/entidade/' + e.id), rowCls: e => e.ativo ? '' : 'off', empty: 'Ainda não há entidades. Crie a primeira em «Nova entidade».' })}</div>`;
  if ($('#cv-nova')) $('#cv-nova').onclick = () => cvEditarEntidade(null, r.tipos);
  $('#cv-imp-precos').onclick = () => afixarPrecos();
  $('#cv-imp-conv').onclick = () => afixarConvencoes();
});

function cvEditarEntidade(e, tipos) {
  e = e || { tipo: 'seguradora', ativo: 1 };
  modal({ title: e.id ? 'Editar entidade' : 'Nova entidade', body: `<form class="form-grid">
    ${fld('Nome *', inp('nome', e.nome, 'required'), 's2')}${fld('Tipo', sel('tipo', optsArr(tipos, e.tipo || 'seguradora')))}${fld('NIF', inp('nif', e.nif, 'maxlength="9" inputmode="numeric"'))}
    ${fld('Telefone', inp('telefone', e.telefone, 'type="tel"'))}${fld('E-mail', inp('email', e.email, 'type="email"'), 's2')}<div style="padding-top:22px">${chk('ativo', e.ativo, 'Ativa')}</div>
    ${fld('Observações (como pedir autorizações, prazos, portal)', txt('observacoes', e.observacoes), 's4')}
    <div class="s4 small muted">O desconto e a comparticipação gerais desta entidade, usados na cobrança, continuam em Configuração › Entidades / seguros.</div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body)); if (!f.nome.trim()) throw new Error('Indique o nome da entidade');
    const r = e.id ? await PUT('t/entidades/' + e.id, f) : await POST('t/entidades', f);
    await refreshLookups(); toast('Entidade guardada'); e.id ? render() : go('#/convencoes/entidade/' + r.id);
  } }] });
}

// ---------- uma entidade e a sua tabela ----------
async function cvEntidade(view, id) {
  const [r, lista] = await Promise.all([GET('convencoes/' + id), GET('convencoes')]), e = r.entidade, adm = cvAdmin(), svs = L().servicos;
  const body = cvMoldura(view, 'entidades', adm ? `<details class="mais"><summary class="btn" aria-label="Mais ações">Mais ⋯</summary><div class="mais-menu" role="menu">
    <button role="menuitem" id="cv-ed">Editar entidade…</button><button role="menuitem" id="cv-imp">Importar tabela (CSV)…</button><button role="menuitem" id="cv-exp">Exportar tabela (CSV)</button><button role="menuitem" id="cv-mod">Descarregar modelo (CSV)</button></div></details>
    <button class="primary" id="cv-add">Adicionar ato</button>` : '<button id="cv-exp">Exportar tabela (CSV)</button>');
  const cols = [{ h: 'Tratamento', cls: 'f-quem', f: p => `${p.servico_codigo ? `<span class="cod muted">${esc(p.servico_codigo)}</span> ` : ''}${esc(p.servico_nome)}` },
    { h: 'Preço da clínica', cls: 'right nowrap muted f-fora', f: p => eur(p.preco_clinica) },
    { h: 'Convencionado', cls: 'right nowrap f-val', f: p => `<b>${eur(p.preco)}</b>` },
    { h: 'Entidade paga', cls: 'right nowrap f-meta', f: p => `<span class="f-rot">entidade </span>${eur(p.entidade_eur)}${p.modo === 'pct' ? ` <span class="muted small">${num(p.parte_entidade)} %</span>` : ''}` },
    { h: 'Paciente paga', cls: 'right nowrap f-meta', f: p => `<span class="f-rot">paciente </span>${eur(p.paciente_eur)}` },
    { h: 'Código na entidade', cls: 'nowrap f-meta', f: p => p.codigo ? `<span class="cod">${esc(p.codigo)}</span>` : '' },
    { h: 'Autorização', cls: 'nowrap f-est', f: p => p.autorizacao ? '<span class="badge danger">Exige</span>' : '' }];
  const meta = [e.tipo && (lista.tipos.find(t => t[0] === e.tipo) || [])[1], e.nif && `NIF <span class="num">${esc(e.nif)}</span>`, e.telefone && `<span class="num">${esc(e.telefone)}</span>`, e.email && esc(e.email)].filter(Boolean).join(' · ');
  body.innerHTML = `<div class="cv-ent"><a class="lnk small" href="#/convencoes">‹ Todas as entidades</a>
      <h2>${esc(e.nome)} ${e.ativo ? '' : '<span class="badge">Inativa</span>'}</h2><div class="muted">${meta}</div>${e.observacoes ? `<p class="cv-obs">${esc(e.observacoes).replace(/\n/g, '<br>')}</p>` : ''}</div>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.precos, cols, { onClick: adm ? p => cvLinha(e, p, r.precos) : null,
    empty: adm ? 'Esta entidade ainda não tem tabela: os atos dos pacientes dela saem ao preço da clínica. Adicione os atos um a um, ou importe a tabela de um ficheiro CSV (em «Mais ⋯»).' : 'Esta entidade ainda não tem tabela: os atos saem ao preço da clínica.' })}</div>
    ${r.precos.length ? `<div class="small muted" style="margin-top:6px">${pl(r.precos.length, 'ato')} de ${svs.filter(s => s.ativo).length} tratamentos da clínica. Os que não estão na tabela saem ao preço da clínica.</div>` : ''}`;
  const linhasCsv = r.precos.map(p => ({ codigo: p.servico_codigo || '', tratamento: p.servico_nome, preco: String(p.preco).replace('.', ','), modo: p.modo === 'pct' ? 'percentagem' : 'valor',
    parte_entidade: String(p.parte_entidade).replace('.', ','), parte_paciente: p.modo === 'pct' ? String(100 - p.parte_entidade).replace('.', ',') : String(p.paciente_eur).replace('.', ','), codigo_ato: p.codigo || '', autorizacao: p.autorizacao ? 'sim' : 'não' }));
  const csvCols = CV_CSV.map(k => ({ h: k, f: l => l[k], csv: l => l[k] }));
  $('#cv-exp').onclick = () => downloadCSV('tabela-' + e.nome.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), linhasCsv, csvCols);
  if (!adm) return;
  $('#cv-add').onclick = () => cvLinha(e, null, r.precos);
  $('#cv-ed').onclick = () => cvEditarEntidade(e, lista.tipos);
  $('#cv-mod').onclick = () => downloadCSV('modelo-tabela-convencao', svs.filter(s => s.ativo).slice(0, 3).map(s => ({ codigo: s.codigo || '', tratamento: s.nome, preco: String(s.preco).replace('.', ','), modo: 'valor', parte_entidade: '0', parte_paciente: String(s.preco).replace('.', ','), codigo_ato: '', autorizacao: 'não' })), csvCols);
  $('#cv-imp').onclick = () => cvImportar(e);
}
// uma linha da tabela: preço convencionado, parte da entidade (valor ou %), código do ato na entidade, autorização
function cvLinha(e, p, precos) {
  const novo = !p, usados = new Set(precos.map(x => x.servico_id)), livres = ativos(L().servicos).filter(s => !usados.has(s.id));
  if (novo && !livres.length) return toast('Todos os tratamentos da clínica já estão na tabela desta entidade');
  p = p || { modo: 'valor', parte_entidade: 0, preco: livres[0].preco, servico_id: livres[0].id };
  const ctx = modal({ title: novo ? `Adicionar ato: ${e.nome}` : p.servico_nome, body: `<form class="form-grid">
    ${novo ? fld('Tratamento', sel('servico_id', opts(livres, p.servico_id, { label: s => `${s.codigo || ''} ${s.nome}`.trim() })), 's4') : ''}
    ${fld('Preço convencionado (€)', inp('preco', p.preco, 'type="number" step="0.01" min="0" required'), 's2')}<div class="s2 small muted" id="cvl-clin" style="align-self:center"></div>
    ${fld('A entidade paga', inp('parte_entidade', p.parte_entidade, 'type="number" step="0.01" min="0"'), 's2')}${fld('Em', sel('modo', optsArr([['valor', 'euros'], ['pct', 'percentagem do preço']], p.modo)), 's2')}
    <div class="s4 conv-orc" id="cvl-partes"></div>
    ${fld('Código do ato na entidade', inp('codigo', p.codigo, 'maxlength="40"'), 's2')}<div class="s2" style="padding-top:22px">${chk('autorizacao', p.autorizacao, 'Exige autorização da entidade')}</div></form>`,
  buttons: [...(novo ? [] : [{ label: 'Retirar da tabela', cls: 'danger', left: true, onClick: async () => {
    if (!await confirmDlg(`Retirar «${p.servico_nome}» da tabela de ${e.nome}? Os atos já registados não mudam.`, 'Retirar', true)) return false;
    await PUT(`convencoes/${e.id}/precos`, { remover: [p.servico_id] }); toast('Ato retirado da tabela'); render();
  } }]), { label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    await PUT(`convencoes/${e.id}/precos`, { linhas: [{ servico_id: novo ? Number(f.servico_id) : p.servico_id, preco: f.preco, modo: f.modo, parte_entidade: f.parte_entidade, codigo: f.codigo, autorizacao: f.autorizacao ? 1 : 0 }] });
    toast('Tabela guardada'); render();
  } }],
  onOpen: c => {
    const form = $('form', c.body);
    const calc = () => {
      const f = readForm(form), preco = Number(f.preco) || 0, pe = Number(f.parte_entidade) || 0, ent = f.modo === 'pct' ? Math.round(preco * pe) / 100 : Math.min(preco, pe);
      const sv = byId(L().servicos, novo ? f.servico_id : p.servico_id);
      $('#cvl-clin', form).textContent = sv ? `Preço da clínica: ${eur(sv.preco)}` : '';
      $('#cvl-partes', form).innerHTML = `<b>${convTexto(preco - ent, ent, e.nome)}</b>`;
    };
    form.addEventListener('input', calc);
    if (novo) form.servico_id.addEventListener('change', () => { form.preco.value = byId(L().servicos, form.servico_id.value)?.preco ?? 0; calc(); });
    calc();
  } });
  return ctx;
}
// importar a tabela de um CSV: primeiro mostra-se o que vai entrar e o que fica de fora; só depois se grava
function cvImportar(e) {
  let linhas = null;
  modal({ title: `Importar tabela: ${e.nome}`, body: `<form><p class="muted" style="margin-top:0">Ficheiro CSV com as colunas <span class="cod">${CV_CSV.join('; ')}</span>. O tratamento é reconhecido pelo código da clínica ou, sem ele, pelo nome. «Descarregar modelo» dá um ficheiro de exemplo.</p>
    <div class="field"><label class="f" for="cvi-f">Ficheiro</label><input type="file" id="cvi-f" accept=".csv,text/csv"></div>
    <label class="check"><input type="checkbox" name="substituir"> Substituir a tabela atual (sem isto, só acrescenta e atualiza)</label>
    <div id="cvi-res" role="status" style="margin-top:10px"></div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Importar', cls: 'primary', onClick: async c => {
    if (!linhas) throw new Error('Escolha o ficheiro');
    const r = await POST(`convencoes/${e.id}/importar`, { linhas, substituir: $('[name=substituir]', c.body).checked });
    toast(`${pl(r.importadas, 'linha importada', 'linhas importadas')}${r.rejeitadas.length ? `, ${r.rejeitadas.length} de fora` : ''}`); render();
  } }],
  onOpen: c => {
    $('#cvi-f', c.body).addEventListener('change', async ev => {
      const res = $('#cvi-res', c.body), f = ev.target.files[0]; linhas = null; res.textContent = '';
      if (!f) return;
      try {
        if (f.size > 1e6) throw new Error('O ficheiro tem mais de 1 MB');
        const tab = parseCsv(await f.text()).filter(l => l.some(x => String(x).trim()));
        const chave = s => String(s).trim().toLowerCase().normalize('NFD').replace(/[^a-z_ ]/g, '').replace(/ /g, '_');
        const cab = (tab.shift() || []).map(chave).map(k => ({ preco_convencionado: 'preco', codigo_do_ato: 'codigo_ato', codigo_entidade: 'codigo_ato' })[k] || k);
        if (!cab.includes('preco') || !(cab.includes('codigo') || cab.includes('tratamento'))) throw new Error('A 1.ª linha tem de ter os nomes das colunas: pelo menos «codigo» ou «tratamento», e «preco»');
        linhas = tab.map(l => Object.fromEntries(cab.map((k, i) => [k, l[i] ?? ''])));
        const s = await POST(`convencoes/${e.id}/importar`, { linhas, simular: true });
        res.innerHTML = `<div class="alert ${s.importadas ? 'info' : 'danger'}">${pl(s.importadas, 'linha reconhecida', 'linhas reconhecidas')}${s.rejeitadas.length ? `; ${pl(s.rejeitadas.length, 'fica', 'ficam')} de fora` : ''}.</div>
          ${s.rejeitadas.length ? `<div class="tbl-wrap" style="max-height:30vh">${table(s.rejeitadas, [{ h: 'Linha', cls: 'num', f: x => x.linha }, { h: 'Tratamento', f: x => esc(x.tratamento || '') }, { h: 'Porquê', f: x => esc(x.motivo) }])}</div>` : ''}`;
        if (!s.importadas) linhas = null;
      } catch (x) { linhas = null; res.innerHTML = `<div class="alert danger">${esc(x.message)}</div>`; }
    });
  } });
}

// ---------- autorizações ----------
const cvAutChip = a => a.anulada_em ? '<span class="badge">Anulada</span>'
  : `<span class="badge ${CV_AUT_COR[a.estado] || ''}">${esc(a.estado_nome)}</span>${a.estado === 'pedida' && a.pedida_em ? ` <span class="muted small nowrap">desde ${fmtDate(a.pedida_em)}</span>` : ''}${a.estado === 'aprovada' && a.numero ? ` <span class="cod small">${esc(a.numero)}</span>` : ''}`;
async function cvAutorizacoes(view) {
  const r = await GET('autorizacoes?estado=' + CV.aut);
  const body = cvMoldura(view, 'autorizacoes', '<button class="primary" id="cva-novo">Novo pedido</button>');
  const acao = a => a.anulada_em ? '' : a.estado === 'por_pedir' ? ['pedida', 'Marcar como pedida'] : a.estado === 'pedida' ? ['resposta', 'Registar resposta'] : null;
  const cols = [{ h: 'Paciente', cls: 'f-quem', f: a => `<a href="#/paciente/${a.paciente_id}/tratamentos">${esc(a.paciente_nome)}</a>${a.num_beneficiario ? `<div class="small muted">Benef. <span class="num">${esc(a.num_beneficiario)}</span></div>` : ''}`, csv: a => a.paciente_nome },
    { h: 'Entidade', cls: 'f-meta', f: a => esc(a.entidade_nome || '') },
    { h: 'Para', cls: 'f-linha', f: a => `${esc(a.descricao || '')}${a.dente ? ` <span class="muted num">dente ${esc(a.dente)}</span>` : ''}${a.orcamento_numero ? ` <span class="muted small">· orçamento ${esc(a.orcamento_numero)}</span>` : ''}${a.notas ? `<div class="small muted">${esc(a.notas)}</div>` : ''}`, csv: a => a.descricao },
    { h: 'Parte da entidade', cls: 'right nowrap f-val', f: a => a.valor != null ? eur(a.valor) : '', csv: a => a.valor ?? '' },
    { h: 'Estado', cls: 'f-est', f: cvAutChip, csv: a => a.estado_nome },
    { h: '', cls: 'right nowrap f-fim', f: a => { const x = acao(a); return a.anulada_em ? '' : `${x ? `<button class="sm" data-aut="${x[0]}" data-id="${a.id}">${x[1]}</button> ` : ''}<details class="mais"><summary class="btn sm" aria-label="Mais ações">Mais ⋯</summary><div class="mais-menu" role="menu">
      <button role="menuitem" data-aut="editar" data-id="${a.id}">Editar…</button><button role="menuitem" data-aut="anular" data-id="${a.id}">Anular…</button></div></details>`; } }];
  body.innerHTML = `<div class="row" style="margin-bottom:10px"><select id="cva-est" aria-label="Estado" style="width:auto">${optsArr([['pendentes', 'Pendentes (por pedir e pedidas)'], ...r.estados, ['todas', 'Todas'], ['anuladas', 'Anuladas']], CV.aut)}</select>
    <div class="spacer"></div><span class="muted small">${pl(r.rows.length, 'pedido')}</span><button class="sm" id="cva-csv">Exportar</button></div>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.rows, cols, { rowCls: a => a.anulada_em ? 'off' : '',
    empty: CV.aut === 'pendentes' ? 'Nenhuma autorização pendente. Quando se regista um ato ou um orçamento que a entidade exige autorizar, o pedido aparece aqui «por pedir».' : 'Nenhum pedido com este filtro.' })}</div>`;
  $('#cva-est').onchange = ev => { CV.aut = ev.target.value; render(); };
  $('#cva-csv').onclick = () => downloadCSV('autorizacoes', r.rows, cols.slice(0, 5).concat([{ h: 'N.º', csv: a => a.numero || '' }, { h: 'Pedida em', csv: a => a.pedida_em || '' }, { h: 'Respondida em', csv: a => a.respondida_em || '' }]));
  $('#cva-novo').onclick = () => cvAutForm(null);
  $$('[data-aut]', body).forEach(b => b.onclick = async () => {
    const a = byId(r.rows, b.dataset.id), k = b.dataset.aut, det = b.closest('details'); if (det) det.open = false;
    if (k === 'pedida') { await act(() => PUT('autorizacoes/' + a.id, { estado: 'pedida' }), 'Pedido marcado como feito à entidade'); return render(); }
    if (k === 'resposta' || k === 'editar') return cvAutForm(a, k === 'resposta');
    if (k === 'anular') {
      const motivo = await promptDlg('Anular o pedido de autorização', 'Motivo (ex.: pedido em duplicado, tratamento cancelado)');
      if (motivo === null) return;
      await act(() => POST(`autorizacoes/${a.id}/anular`, { motivo }), 'Pedido anulado'); render();
    }
  });
}
function cvAutForm(a, resposta) {
  const novo = !a; a = a || { estado: 'por_pedir' };
  modal({ title: novo ? 'Novo pedido de autorização' : resposta ? 'Resposta da entidade' : 'Pedido de autorização', body: `<form class="form-grid">
    ${novo ? `<div class="s4">${pacField('paciente_id', '', '', 'Paciente', true)}</div>${fld('Para que tratamento *', inp('descricao', '', 'required placeholder="ex.: Coroa cerâmica no dente 26"'), 's3')}${fld('Parte da entidade (€)', inp('valor', '', 'type="number" step="0.01" min="0"'))}
      ${fld('Entidade', sel('entidade_id', opts(ativos(L().entidades), '', { empty: 'A da ficha do paciente' })), 's2')}`
    : `<div class="s4"><b>${esc(a.paciente_nome)}</b> · ${esc(a.entidade_nome || '')}<div class="muted">${esc(a.descricao || '')}${a.valor != null ? ' · ' + eur(a.valor) : ''}</div></div>`}
    ${fld('Estado', sel('estado', optsArr(resposta ? [['aprovada', 'Aprovada'], ['recusada', 'Recusada']] : [['por_pedir', 'Por pedir'], ['pedida', 'Pedida'], ['aprovada', 'Aprovada'], ['recusada', 'Recusada']], resposta ? 'aprovada' : a.estado)), novo ? 's2' : '')}
    ${novo ? '' : `${fld('N.º da autorização', inp('numero', a.numero, 'maxlength="60"'))}${fld('Pedida em', inp('pedida_em', a.pedida_em, 'type="date"'))}${fld('Resposta em', inp('respondida_em', a.respondida_em || (resposta ? isoDate() : ''), 'type="date"'))}
      ${fld('Válida até', inp('validade', a.validade, 'type="date"'))}`}
    ${fld('Notas', txt('notas', a.notas), 's4')}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (novo) { if (!f.paciente_id) throw new Error('Escolha o paciente'); await POST('autorizacoes', { ...f, paciente_id: Number(f.paciente_id) }); }
    else await PUT('autorizacoes/' + a.id, f);
    toast('Pedido guardado'); render();
  } }], onOpen: c => { if (novo) bindPacField($('form', c.body), 'paciente_id'); } });
}

// ---------- valores a receber das entidades ----------
async function cvReceber(view) {
  const f = CV.rec, qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const r = await GET('convencoes/receber' + (qs ? '?' + qs : '')), ents = L().entidades;
  for (const id of [...CV.sel]) if (!byId(r.rows, id)) CV.sel.delete(id);
  const body = cvMoldura(view, 'receber', '<button class="primary" id="cvr-csv">Exportar CSV</button>');
  const tot = k => r.resumo.reduce((s, x) => s + x[k], 0);
  const cols = [{ h: '', cls: 'f-sel', f: t => `<input type="checkbox" data-sel="${t.id}" ${CV.sel.has(t.id) ? 'checked' : ''} aria-label="Selecionar ${esc(t.descricao)} de ${esc(t.paciente_nome)}">`, csv: () => '' },
    { h: 'Data', cls: 'nowrap num f-meta f-ini', f: t => fmtDate(t.data), csv: t => t.data },
    { h: 'Paciente', cls: 'f-quem', f: t => `<a href="#/paciente/${t.paciente_id}/tratamentos">${esc(t.paciente_nome)}</a><div class="small muted">Proc. <span class="num">${esc(t.paciente_numero)}</span>${t.num_beneficiario ? ` · benef. <span class="num">${esc(t.num_beneficiario)}</span>` : ''}</div>`, csv: t => t.paciente_nome },
    { h: 'Entidade', cls: 'f-meta', f: t => esc(t.entidade_nome) },
    { h: 'Ato', cls: 'f-linha', f: t => `${t.codigo ? `<span class="cod muted">${esc(t.codigo)}</span> ` : ''}${esc(t.descricao)}${t.dente ? ` <span class="muted num">${esc(t.dente)}</span>` : ''}${t.autorizacao ? `<div class="small muted">Autorização <span class="cod">${esc(t.autorizacao)}</span></div>` : ''}`, csv: t => t.descricao },
    { h: 'Entidade paga', cls: 'right nowrap f-val', f: t => eur(t.parte_entidade), csv: t => String(t.parte_entidade).replace('.', ',') },
    { h: 'Estado', cls: 'f-est', f: t => `<span class="badge ${CV_REC_COR[t.estado]}">${esc(t.estado_nome)}</span>${t.ref ? ` <span class="small muted">${esc(t.ref)}</span>` : ''}`, csv: t => t.estado_nome }];
  const csv = [cols[1], cols[3], { h: 'Paciente', csv: t => t.paciente_nome }, { h: 'N.º processo', csv: t => t.paciente_numero }, { h: 'N.º beneficiário', csv: t => t.num_beneficiario || '' }, { h: 'Código do ato', csv: t => t.codigo || '' },
    { h: 'Ato', csv: t => t.descricao }, { h: 'Dente', csv: t => t.dente || '' }, { h: 'Médico', csv: t => t.medico_nome || '' }, { h: 'Autorização', csv: t => t.autorizacao || '' }, cols[5],
    { h: 'Paciente paga', csv: t => String(t.parte_paciente ?? '').replace('.', ',') }, cols[6], { h: 'Referência', csv: t => t.ref || '' }];
  body.innerHTML = `<p class="muted cv-intro">O que cabe a cada entidade nos atos já realizados, para submeter no portal dela. É uma lista de controlo marcada à mão: não emite faturas.</p>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l cv-res">${table(r.resumo, [{ h: 'Mês', cls: 'nowrap f-meta f-ini', f: x => `${MESES[Number(x.mes.slice(5)) - 1]} ${x.mes.slice(0, 4)}` }, { h: 'Entidade', cls: 'f-quem', f: x => esc(x.entidade_nome) },
    { h: 'Atos', cls: 'right num f-meta', f: x => `${x.atos}<span class="f-rot"> ${x.atos === 1 ? 'ato' : 'atos'}</span>` },
    { h: 'Por faturar', cls: 'right nowrap f-meta', f: x => x.por_faturar ? `<span class="f-rot">por faturar </span><b class="danger">${eur(x.por_faturar)}</b>` : '<span class="muted cv-tr">-</span>' },
    { h: 'Faturado', cls: 'right nowrap f-meta', f: x => x.faturado ? `<span class="f-rot">faturado </span>${eur(x.faturado)}` : '<span class="muted cv-tr">-</span>' },
    { h: 'Recebido', cls: 'right nowrap f-meta', f: x => x.recebido ? `<span class="f-rot">recebido </span><span class="ok">${eur(x.recebido)}</span>` : '<span class="muted cv-tr">-</span>' }],
  { onClick: x => { CV.rec = { entidade_id: String(x.entidade_id), mes: x.mes, estado: '' }; render(); }, caption: 'Resumo por entidade e mês',
    empty: 'Ainda não há atos realizados ao abrigo de uma convenção. Aparecem aqui quando um paciente com entidade na ficha faz um ato que está na tabela dela.',
    foot: r.resumo.length > 1 ? `<td colspan="3">Total</td><td class="right">${eur(tot('por_faturar'))}</td><td class="right">${eur(tot('faturado'))}</td><td class="right">${eur(tot('recebido'))}</td>` : '' })}</div>
    ${r.resumo.length ? `<h2 class="cv-h">Atos</h2><div class="row" style="margin-bottom:10px">
      <select id="cvr-ent" aria-label="Entidade" style="width:auto">${opts(ents.filter(e => r.resumo.some(x => x.entidade_id === e.id) || String(e.id) === f.entidade_id), f.entidade_id, { empty: 'Todas as entidades' })}</select>
      <input type="month" id="cvr-mes" aria-label="Mês" value="${esc(f.mes)}" style="width:auto">
      <select id="cvr-est" aria-label="Estado" style="width:auto">${optsArr([['', 'Todos os estados'], ...r.estados], f.estado)}</select>
      ${qs ? '<button class="sm ghost" id="cvr-x">Limpar filtros</button>' : ''}<div class="spacer"></div>
      <span class="muted small" id="cvr-n"></span>
      <details class="mais"><summary class="btn sm" id="cvr-marcar">Marcar como ⋯</summary><div class="mais-menu" role="menu">${r.estados.map(([k, l]) => `<button role="menuitem" data-marcar="${k}">${l}</button>`).join('')}</div></details></div>
    <div class="tbl-wrap fichas-sm fichas-linhas cv-l">${table(r.rows, cols, { empty: 'Nenhum ato com este filtro.' })}</div>` : ''}`;
  $('#cvr-csv').onclick = () => r.rows.length ? downloadCSV(['a-receber', byId(ents, f.entidade_id)?.nome, f.mes].filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-'), CV.sel.size ? r.rows.filter(t => CV.sel.has(t.id)) : r.rows, csv) : toast('Não há atos para exportar', true);
  if (!r.resumo.length) return;
  const conta = () => { const n = CV.sel.size; $('#cvr-n').textContent = n ? `${pl(n, 'selecionado')} · ${eur(r.rows.filter(t => CV.sel.has(t.id)).reduce((s, t) => s + t.parte_entidade, 0))}` : `${pl(r.rows.length, 'ato')} · ${eur(r.rows.reduce((s, t) => s + t.parte_entidade, 0))}`; };
  conta();
  for (const [id, k] of [['#cvr-ent', 'entidade_id'], ['#cvr-mes', 'mes'], ['#cvr-est', 'estado']]) $(id).onchange = ev => { CV.rec[k] = ev.target.value; render(); };
  if ($('#cvr-x')) $('#cvr-x').onclick = () => { CV.rec = { entidade_id: '', mes: '', estado: '' }; render(); };
  $$('[data-sel]', body).forEach(c => c.onchange = () => { c.checked ? CV.sel.add(Number(c.dataset.sel)) : CV.sel.delete(Number(c.dataset.sel)); conta(); });
  $$('[data-marcar]', body).forEach(b => b.onclick = async () => {
    b.closest('details').open = false;
    const ids = CV.sel.size ? [...CV.sel] : r.rows.map(t => t.id), estado = b.dataset.marcar, nome = b.textContent.toLowerCase();
    if (!ids.length) return toast('Não há atos para marcar', true);
    let ref;
    if (estado === 'faturado') { ref = await promptDlg(`Marcar ${pl(ids.length, 'ato')} como faturado`, 'Referência (n.º da fatura ou do lote no portal; opcional)'); if (ref === null) return; }
    else if (!await confirmDlg(`Marcar ${CV.sel.size ? pl(ids.length, 'ato selecionado', 'atos selecionados') : `os ${ids.length} atos da lista`} como «${nome}»?`, 'Marcar')) return;
    await act(() => POST('convencoes/receber/estado', { ids, estado, ref: ref || undefined }), `${pl(ids.length, 'ato marcado', 'atos marcados')} como ${nome}`);
    CV.sel.clear(); render();
  });
}
