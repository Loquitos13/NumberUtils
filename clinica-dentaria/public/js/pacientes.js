'use strict';
/* Pacientes: lista, ficha, anamnese, odontograma, tratamentos, notas */

route('pacientes', async (view) => {
  view.innerHTML = `<div class="page-head"><h1>${App.user.perfil === 'medico' ? 'Os meus pacientes' : 'Pacientes'}</h1><div class="spacer"></div>
    <label class="check"><input type="checkbox" id="pl-inat"> Incluir inativos</label>
    <button id="pl-csv">Exportar</button></div>
    <div class="card"><input id="pl-q" placeholder="Pesquisar por nome, NIF, telemóvel, e-mail ou n.º de processo…"><div id="pl-res"></div></div>`;
  let rows = [], lim = 500;
  const cols = [
    // telemóvel (.fichas-sm): fica o n.º, o nome e o telemóvel numa linha por paciente; o resto está na ficha
    { h: 'N.º', cls: 'f-hora num', f: p => esc(p.numero) }, { h: 'Nome', cls: 'f-quem', f: p => `<b>${esc(p.nome)}</b>${p.ativo ? '' : ' <span class="badge">Inativo</span>'}` }, { h: 'Idade', cls: 'f-fora', f: p => esc(idade(p.data_nasc)) },
    { h: 'NIF', cls: 'f-fora num', f: p => esc(p.nif) }, { h: 'Telemóvel', cls: 'f-est num', f: p => esc(p.telemovel || p.telefone) }, { h: 'E-mail', cls: 'f-fora', f: p => esc(p.email) },
    { h: 'Médico', cls: 'f-fora', f: p => esc(p.medico_nome) }, { h: 'Entidade', cls: 'f-fora', f: p => esc(p.entidade_nome) },
  ];
  const load = async () => {
    rows = await ultima('pacientes', GET(`pacientes?limit=${lim}&ativos=${$('#pl-inat').checked ? 0 : 1}&q=${encodeURIComponent($('#pl-q').value)}`));
    const q = $('#pl-q').value.trim();
    $('#pl-res').innerHTML = !rows.length ? `<div class="empty">${q ? `Nenhum paciente com «${esc(q)}».` : 'Ainda não há pacientes.'}<div style="margin-top:8px"><button type="button" id="pl-novo">${q ? `Criar paciente «${esc(q)}»` : 'Novo paciente'}</button></div></div>`
      : `<div class="tbl-wrap fichas-sm">${table(rows, cols, { onClick: p => go('#/paciente/' + p.id), rowCls: p => p.ativo ? '' : 'off', caption: 'Pacientes' })}</div>
      <div class="row muted small" style="margin-top:6px">${pl(rows.length, 'paciente')}${rows.length >= lim ? (lim < 1000 ? ` (mostrando os primeiros ${lim}) <button class="sm" id="pl-mais">Mostrar mais</button>` : ' (máximo de 1000; use a pesquisa para encontrar os restantes)') : ''}</div>`;
    const mais = $('#pl-mais'); if (mais) mais.onclick = () => { lim = Math.min(lim + 500, 1000); load(); };
    const novo = $('#pl-novo'); if (novo) novo.onclick = () => editPaciente(null, p => go('#/paciente/' + p.id), /\d/.test(q) ? {} : { nome: q });
  };
  const reset = () => { lim = 500; load(); };
  $('#pl-q').oninput = debounce(reset); $('#pl-inat').onchange = reset;
  $('#pl-csv').onclick = () => downloadCSV('pacientes', rows, cols);
  $('#pl-q').focus();
  await load();
});

// ---------- criar/editar paciente ----------
// prefill (só em novo): valores iniciais, ex. { nome } vindo da pesquisa global
async function editPaciente(id, onSaved, prefill = {}) {
  const lk = L();
  const p = id ? await GET('t/pacientes/' + id) : { sms_ok: 1, email_ok: 1, ativo: 1, ...prefill };
  const gereEnc = ['admin', 'rececao'].includes(App.user.perfil); // só a receção e o administrador ligam uma ficha a um encarregado
  // paciente novo ao balcão ou ao telefone: à vista só o que identifica e permite contactar; o resto abre em "Mais dados" (ao editar vem aberto)
  const body = `<form class="form-grid">
    ${fld('Nome completo *', inp('nome', p.nome, 'required'), 's3')}${fld('Data de nascimento *', inp('data_nasc', p.data_nasc, `type="date" max="${isoDate()}" ${id ? '' : 'required'}`) + (id && !p.data_nasc ? '<div class="small" style="color:var(--red)">Em falta: preencha-a.</div>' : ''))}
    ${fld('Telemóvel', inp('telemovel', p.telemovel, 'type="tel"'))}${fld('E-mail', inp('email', p.email, 'type="email"'), 's2')}${fld('NIF', inp('nif', p.nif, 'maxlength="9" inputmode="numeric"'))}
    <div class="s4">${chk('rgpd_consent', p.rgpd_consent, 'Consentimento RGPD assinado')} ${chk('sms_ok', p.sms_ok, 'Aceita SMS')} ${chk('email_ok', p.email_ok, 'Aceita e-mail')} ${id ? chk('ativo', p.ativo, 'Ativo') : ''}</div>
    <details class="s4 mais-dados" ${id ? 'open' : ''}><summary>Mais dados <span class="muted">morada, documentos, seguro, agregado, médico</span></summary><div class="form-grid">
    ${fld('Título', sel('titulo', optsArr(['', 'Sr.', 'Sra.', 'Dr.', 'Dra.', 'Eng.', 'Prof.', 'Criança'], p.titulo)))}${fld('Género', sel('genero', optsArr([['', 'Por escolher'], ['F', 'Feminino'], ['M', 'Masculino'], ['O', 'Outro']], p.genero)))}
    ${fld('N.º processo', inp('numero', p.numero, 'type="number" placeholder="automático"'))}${fld('ID externo', inp('id_externo', p.id_externo, 'placeholder="ex.: n.º no sistema antigo"'))}
    ${fld('Telefone', inp('telefone', p.telefone, 'type="tel"'))}${fld('N.º Utente SNS', inp('sns', p.sns))}${fld('Cartão de Cidadão', inp('cc', p.cc))}${fld('Profissão', inp('profissao', p.profissao))}
    ${fld('Morada', inp('morada', p.morada), 's2')}${fld('Código postal', inp('cod_postal', p.cod_postal, 'placeholder="0000-000"'))}${fld('Localidade', inp('localidade', p.localidade))}
    ${fld('Nacionalidade', inp('nacionalidade', p.nacionalidade ?? (id ? '' : 'Portuguesa'), 'list="dl-nac"'))}${fld('Idioma', sel('idioma', optsArr([['', 'Por escolher'], ['PT', 'Português'], ['EN', 'Inglês'], ['FR', 'Francês'], ['ES', 'Espanhol'], ['DE', 'Alemão'], ['IT', 'Italiano']], p.idioma)))}
    ${fld('Contacto de emergência (nome)', inp('contacto_emergencia', p.contacto_emergencia))}${fld('Telefone de emergência', inp('telefone_emergencia', p.telefone_emergencia, 'type="tel"'))}
    <div class="s2">${pacField('agregado_id', p.agregado_id, '', 'Agregado familiar: titular (deixe vazio se for o titular)')}</div>
    ${gereEnc ? `<div class="s2">${pacField('responsavel_id', p.responsavel_id, '', 'Encarregado (pai, mãe ou tutor): na Área do paciente, vê e marca por esta ficha')}</div>` : ''}
    <datalist id="dl-nac">${['Portuguesa', 'Brasileira', 'Angolana', 'Cabo-verdiana', 'Espanhola', 'Francesa', 'Inglesa', 'Ucraniana', 'Romena'].map(n => `<option value="${n}">`).join('')}</datalist>
    ${fld('Entidade / seguro', sel('entidade_id', opts(lk.entidades, p.entidade_id, { empty: 'Por escolher', only: x => x.ativo })))}${fld('N.º beneficiário', inp('num_beneficiario', p.num_beneficiario))}${fld('Validade do seguro', inp('seguro_validade', p.seguro_validade, 'type="date"'))}
    ${fld('Médico assistente', sel('medico_id', opts(lk.medicos, p.medico_id, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
    ${fld('Razão da 1.ª visita', sel('razao_visita_id', opts(lk.razoes, p.razao_visita_id, { empty: 'Por escolher', label: 'descricao', only: x => x.ativo })), 's2')}
    ${fld('Observações', txt('notas', p.notas), 's4')}
    </div></details>
  </form>`;
  modal({ title: id ? 'Editar paciente' : 'Novo paciente', size: 'lg', body, buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.nome.trim()) throw new Error('O nome é obrigatório');
    if (!id && !f.data_nasc) throw new Error('A data de nascimento é obrigatória');
    if (f.rgpd_consent && !p.rgpd_consent) f.rgpd_data = isoDate();
    for (const k of ['entidade_id', 'medico_id', 'razao_visita_id', 'agregado_id', ...(gereEnc ? ['responsavel_id'] : [])]) f[k] = f[k] ? Number(f[k]) : null;
    const r = id ? await PUT('t/pacientes/' + id, f) : await POST('t/pacientes', f);
    toast('Paciente guardado'); onSaved && onSaved(r);
  } }], onOpen: async c => {
    const form = $('form', c.body);
    bindPacField(form, 'agregado_id');
    for (const k of ['agregado_id', ...(gereEnc ? ['responsavel_id'] : [])]) {
      if (k !== 'agregado_id') bindPacField(form, k);
      if (p[k]) { const t = await GET('t/pacientes/' + p[k]).catch(() => null); if (t) $(`[data-pac="${k}"]`, form).value = t.nome; }
    }
  } });
}

// redimensiona a foto no browser (máx. 320 px) antes de guardar
function escolherFoto(pid) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
  i.onchange = () => {
    const file = i.files[0]; if (!file) return;
    const img = new Image();
    img.onload = async () => {
      const k = Math.min(1, 320 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      await act(() => PUT('t/pacientes/' + pid, { foto: cv.toDataURL('image/jpeg', 0.85) }), 'Foto atualizada');
      URL.revokeObjectURL(img.src); render();
    };
    img.src = URL.createObjectURL(file);
  };
  i.click();
}

// ---------- ficha do paciente ----------
const FICHA_TABS = [['resumo', 'Resumo'], ['odontograma', 'Odontograma'], ['perio', 'Periodontograma'], ['tratamentos', 'Tratamentos'], ['anamnese', 'Anamnese'],
  ['notas', 'Notas clínicas'], ['marcacoes', 'Marcações'], ['orcamentos', 'Orçamentos'], ['cc', 'Conta corrente'], ['cheques', 'Cheque-dentista'], ['proteses', 'Próteses'], ['anexos', 'Ficheiros'], ['contactos', 'Contactos'], ['plano', 'Plano por fases'], ['imagens', 'Imagens']];

// os separadores de todos os dias ficam à vista; os de uso raro vão para "Mais" (o que estiver aberto aparece no próprio botão)
const FICHA_RAROS = ['perio', 'plano', 'imagens', 'anamnese', 'proteses', 'anexos', 'contactos'];
function fichaTabs(id, tab, p) {
  if (!FICHA_TABS.some(([k]) => k === tab)) tab = 'resumo';
  const tabs = FICHA_TABS.filter(([k]) => (k !== 'contactos' || podeComercial()) && (k !== 'cheques' || tab === 'cheques' || p.cheques?.total || p.cheques?.elegivel));
  const a = ([k, l], menu) => `<a href="#/paciente/${id}/${k}" class="${k === tab ? 'active' : ''}" ${k === tab ? 'aria-current="page"' : ''} ${menu ? 'role="menuitem"' : ''}>${l}</a>`;
  const raros = tabs.filter(([k]) => FICHA_RAROS.includes(k)), aberto = raros.find(([k]) => k === tab);
  return `<nav class="tabs cfg-nav" aria-label="Secções da ficha">${tabs.filter(([k]) => !FICHA_RAROS.includes(k)).map(t => a(t)).join('')}
    ${raros.length ? `<details class="mais${aberto ? ' active' : ''}"><summary>${aberto ? esc(aberto[1]) : 'Mais'}</summary><div class="mais-menu" role="menu">${raros.map(t => a(t, true)).join('')}</div></details>` : ''}</nav>`;
}

route('paciente', async (view, [id, tab = 'resumo']) => {
  const p = await GET(`pacientes/${id}/resumo`);
  // cabeçalho da ficha: o nome é a coisa maior do ecrã; por baixo, uma linha de dados; a conta só ganha cor quando há dívida ou crédito
  const sd = p.saldo.saldo, conta = sd > 0 ? `<span class="muted small">Em dívida</span><span class="ficha-valor danger num">${eur(sd)}</span>` : sd < 0 ? `<span class="muted small">Crédito</span><span class="ficha-valor ok num">${eur(-sd)}</span>` : '<span class="muted small">Conta em dia</span>';
  view.innerHTML = `<header class="ficha-head">
    <div class="ficha-id">
      <button type="button" id="pf-foto" class="ghost" title="Alterar foto" aria-label="${p.foto ? '' : esc(iniciais(p.nome)) + ', '}Alterar foto de ${esc(p.nome)}">${p.foto ? `<img class="avatar" src="${esc(p.foto)}" alt="">`
        : `<span class="avatar">${esc(iniciais(p.nome))}</span>`}</button>
      <div class="ficha-quem"><h1>${p.titulo && p.titulo !== 'Criança' ? `<span class="muted" style="font-weight:400">${esc(p.titulo)}</span> ` : ''}${esc(p.nome)} ${p.ativo ? '' : '<span class="badge">Inativo</span>'}</h1>
        <div class="ficha-dados">Processo n.º <span class="cod">${esc(p.numero)}</span> · ${p.data_nasc ? `${idade(p.data_nasc)} anos <span class="muted">(${fmtDate(p.data_nasc)})</span>` : 'sem data de nascimento'}
        ${p.nif ? ' · NIF <span class="num">' + esc(p.nif) + '</span>' : ''}${p.telemovel ? ' · Tlm. <span class="num">' + esc(p.telemovel) + '</span>' : ''}${p.entidade_nome ? ' · ' + esc(p.entidade_nome) : ''}</div>
        <div class="ficha-medicos"><span class="muted">Médicos:</span> ${p.medicos.map(a => esc(a.nome) + (a.motivo ? ` <span class="muted">(${esc(a.motivo)})</span>` : '')).join(' · ') || '<span class="muted">nenhum atribuído</span>'}
          ${['admin', 'rececao'].includes(App.user.perfil) ? '<button type="button" class="ghost sm" id="pf-medicos">Atribuir…</button>' : ''}</div></div>
    </div>
    <div class="ficha-lado">
      ${sd > 0 ? `<button type="button" id="pf-saldo" class="ghost ficha-conta" title="Receber pagamento" aria-label="Saldo em dívida ${eur(sd)}: receber pagamento">${conta}</button>` : `<div class="ficha-conta">${conta}</div>`}
      <div class="row" style="flex-wrap:nowrap"><button id="pf-edit">Editar</button>
        <details class="mais"><summary class="btn" aria-label="Mais ações">Mais ⋯</summary><div class="mais-menu" role="menu">
          <button role="menuitem" id="pf-vaga">Procurar vaga</button><button role="menuitem" id="pf-esp">Lista de espera</button><button role="menuitem" id="pf-print">Imprimir ficha</button>${p.foto ? '<button role="menuitem" id="pf-foto-rm">Remover foto</button>' : ''}</div></details></div>
    </div>
    <div class="ficha-avisos">
    ${alertasHtml(p)}<div id="pf-portal"></div>
    ${(tab === 'cheques' ? [] : p.cheques?.ativos || []).map(c => `<div class="alert${c.alerta ? '' : ' info'}">Cheque-dentista n.º <b class="num">${esc(c.numero)}</b> ${c.estado === 'em_tratamento' ? 'em tratamento' : 'por utilizar'}, válido até ${fmtDate(c.validade)}${c.alerta ? ` (${c.dias > 0 ? `caduca em ${c.dias} dia${c.dias > 1 ? 's' : ''}` : 'caduca hoje'})` : ''}. <a href="#/paciente/${p.id}/cheques">Ver cheque</a></div>`).join('')}
    ${p.anamnese?.atualizado_em ? '' : `<div class="alert">Anamnese por preencher. <a href="#/paciente/${p.id}/anamnese">Preencher anamnese</a></div>`}
    <div id="pf-docs"></div>
    </div>
  </header>
  ${fichaTabs(id, tab, p)}
  <div id="pf-body"></div>`;
  $$('.mais-menu button', view).forEach(b => b.addEventListener('click', () => { b.closest('details').open = false; }));
  $('#pf-edit').onclick = () => editPaciente(p.id, () => render());
  if ($('#pf-saldo')) $('#pf-saldo').onclick = () => emitirRecibo({ paciente: p, onDone: () => render() });
  $('#pf-vaga').onclick = () => procurarVaga({ medico_id: p.medico_id, paciente: { id: p.id, nome: p.nome } });
  $('#pf-esp').onclick = () => editEspera(null, { id: p.id, nome: p.nome });
  $('#pf-foto').onclick = () => escolherFoto(p.id);
  $('#pf-print').onclick = () => imprimirFicha(p);
  if ($('#pf-foto-rm')) $('#pf-foto-rm').onclick = () => act(async () => { await PUT('t/pacientes/' + p.id, { foto: null }); render(); }, 'Foto removida');
  portalNaFicha(p);
  docsNaFicha(p); // RGPD em falta e documentos por assinar (consentimentos.js)
  if ($('#pf-medicos')) $('#pf-medicos').onclick = () => atribuirMedicos(p);
  const body = $('#pf-body');
  const fns = { resumo: tabResumo, odontograma: tabOdonto, perio: tabPerio, tratamentos: tabTratamentos, anamnese: tabAnamnese, notas: tabNotas,
    marcacoes: tabMarcacoes, orcamentos: tabOrcamentosPac, documentos: tabDocumentos, cc: tabContaCorrente, cheques: tabCheques, proteses: tabProtesesPac, anexos: tabAnexos, contactos: tabContactosPac, plano: tabPlano, imagens: tabImagens };
  await (fns[tab] || tabResumo)(body, p);
});

// médicos atribuídos ao paciente (só receção e admin): o perfil médico só vê os pacientes que lhe estão atribuídos
function atribuirMedicos(p) {
  let mudou = false;
  const lista = c => { $('#am-lista', c.body).innerHTML = p.medicos.length ? p.medicos.map(a => `<li class="row between"><span><b>${esc(a.nome)}</b>${a.motivo ? ` <span class="muted">${esc(a.motivo)}</span>` : ''}</span>
      <button type="button" class="ghost sm" data-ret="${a.medico_id}" aria-label="Retirar ${esc(a.nome)}">Retirar</button></li>`).join('') : '<li class="muted">Nenhum médico atribuído</li>'; };
  modal({ title: 'Médicos do paciente', size: 'sm', semAlteracoes: true, semCtrlS: true, onClose: () => { if (mudou && location.hash.startsWith('#/paciente/' + p.id)) render(); }, // já saiu da ficha: não redesenhar
    body: `<ul id="am-lista" class="plain" style="list-style:none;padding:0;margin:0 0 12px"></ul>
      <form class="form-grid">${fld('Médico', sel('medico_id', opts(L().medicos, null, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
      ${fld('Motivo (opcional)', inp('motivo', '', 'maxlength="100" placeholder="ex.: Ortodontia, Implante 36"'), 's2')}</form>`,
    buttons: [{ label: 'Fechar' }, { label: 'Atribuir', cls: 'primary', onClick: async c => {
      const f = readForm($('form', c.body));
      if (!f.medico_id) throw new Error('Escolha o médico');
      p.medicos = await POST(`pacientes/${p.id}/medicos`, { medico_id: Number(f.medico_id), motivo: f.motivo });
      mudou = true; $('form', c.body).reset(); lista(c); toast('Médico atribuído'); return false;
    } }],
    onOpen: c => {
      lista(c);
      $('#am-lista', c.body).addEventListener('click', e => {
        const b = e.target.closest('[data-ret]'); if (!b) return;
        act(async () => { p.medicos = await DEL(`pacientes/${p.id}/medicos/${b.dataset.ret}`); mudou = true; lista(c); }, 'Atribuição retirada');
      });
    } });
}

async function tabResumo(el, p) {
  const [trat, notas] = await Promise.all([GET(`pacientes/${p.id}/tratamentos`), GET(`pacientes/${p.id}/notas`)]);
  const plan = trat.filter(t => t.estado === 'planeado');
  const morada = [p.morada, [p.cod_postal, p.localidade].filter(Boolean).join(' ')].filter(Boolean).map(esc).join('<br>');
  // folha de rosto: duas colunas de rótulo à esquerda e valor à direita, como um formulário preenchido; o que não existe não ocupa espaço
  const kv = (l, v, cls = '') => v ? `<dt>${l}</dt><dd class="${cls}">${v}</dd>` : '';
  const st = p.stats, sd = p.saldo;
  const assid = [st.realizadas && pl(st.realizadas, 'realizada'), st.futuras && pl(st.futuras, 'futura'), st.faltas ? `<span class="danger">${pl(st.faltas, 'falta')}</span>` : (st.total ? 'sem faltas' : ''), st.inativas && pl(st.inativas, 'desmarcada')].filter(Boolean).join(' · ');
  const conta = sd.faturado || sd.pago || sd.saldo ? [`faturado ${eur(sd.faturado)}`, `pago ${eur(sd.pago)}`, sd.saldo > 0 ? `<b class="danger">em dívida ${eur(sd.saldo)}</b>` : sd.saldo < 0 ? `<span class="ok">crédito ${eur(-sd.saldo)}</span>` : 'nada em dívida'].join(' · ').replace(/^f/, 'F') : 'Sem movimentos';
  el.innerHTML = `<div class="ficha-rosto">
    <section><h2 class="h-card">Contactos</h2>
      <dl class="kv">${kv('Telemóvel', esc(p.telemovel || ''), 'num')}${kv('Telefone', esc(p.telefone || ''), 'num')}${kv('E-mail', esc(p.email || ''))}${kv('Morada', morada)}
        ${p.contacto_emergencia || p.telefone_emergencia ? kv('<span class="danger">Emergência</span>', `${esc(p.contacto_emergencia || '')} <span class="num">${esc(p.telefone_emergencia || '')}</span>`) : ''}
        ${kv('SNS', esc(p.sns || ''), 'num')}${kv('Cartão de Cidadão', esc(p.cc || ''), 'num')}${kv('Profissão', esc(p.profissao || ''))}${kv('Nacionalidade', esc(p.nacionalidade || ''))}${kv('Idioma', esc(p.idioma || ''))}
        ${kv('Médico assistente', esc(p.medico_nome || ''))}${kv('1.ª visita', esc(p.razao_nome || ''))}${kv('Chegou por', esc(p.origem || ''))}
        ${kv('Ficha criada', fmtDate(p.criado_em))}${p.alterado_em ? kv('Alterada', `${fmtDT(p.alterado_em)} <span class="muted">por ${esc(p.alterado_por_nome || '-')}</span>`) : ''}</dl>
      ${!p.telemovel && !p.telefone && !p.email ? '<div class="muted">Sem contactos. <button type="button" class="ghost sm" id="pf-edit2">Preencher</button></div>' : ''}
      ${p.agregado.length || p.titular_nome ? `<h2 class="h-card">Agregado familiar</h2>${p.titular_nome ? '' : '<div class="muted small">Titular do agregado</div>'}
        ${p.agregado.map(m => `<div><a href="#/paciente/${m.id}">${esc(m.nome)}</a> <span class="muted small">${m.id === p.agregado_id ? '(titular)' : ''}${m.data_nasc ? ' ' + idade(m.data_nasc) + ' anos' : ''}</span></div>`).join('')}` : ''}
      ${p.notas ? `<h2 class="h-card">Observações</h2><div class="ficha-obs">${esc(p.notas)}</div>` : ''}</section>
    <section><h2 class="h-card">Consultas e conta</h2>
      <dl class="kv">
        <dt>Próxima consulta</dt><dd>${p.proxima ? `<a href="#" id="pf-prox" title="Abrir a marcação"><b class="num">${fmtDT(p.proxima.inicio)}</b></a> · ${esc(p.proxima.medico_nome)}${p.proxima.nao_atribuido ? '' : ' <button type="button" class="sm" id="pf-remarcar">Remarcar</button>'}
          <div class="small muted">${[p.proxima.servico_nome, p.proxima.estado_nome].filter(Boolean).map(esc).join(' · ')}</div>`
          : '<span class="muted">sem consulta marcada</span> <button type="button" class="sm" id="pf-marcar">Marcar</button>'}</dd>
        ${kv('Última consulta', p.ultima ? `<span class="num">${fmtDT(p.ultima.inicio)}</span> · ${esc(p.ultima.medico_nome)} <span class="muted">· ${esc(p.ultima.estado_nome)}</span>` : '')}
        ${kv('Assiduidade', assid)}
        <dt>Conta</dt><dd>${conta}${p.por_realizar > 0 ? `<div class="small muted">Por realizar: ${eur(p.por_realizar)}</div>` : ''}</dd>
        ${plan.length ? '' : `<dt>Plano de tratamento</dt><dd><span class="muted">Sem plano de tratamento</span> · <a href="#/paciente/${p.id}/odontograma">Criar</a></dd>`}
        ${notas.length ? '' : `<dt>Notas clínicas</dt><dd><span class="muted">Sem notas</span> · <a href="#/paciente/${p.id}/notas">Escrever</a></dd>`}</dl>
      ${plan.length ? `<h2 class="h-card">Plano de tratamento <span class="muted" style="font-weight:400">(${plan.length})</span></h2>
        <div class="ficha-plano">${plan.slice(0, 8).map(t => `<div class="row between"><span>${t.dente ? `<b class="num">${esc(t.dente)}</b> ` : ''}${esc(t.descricao)}</span><span class="num">${eur(liqTrat(t))}</span></div>`).join('')}
        <div class="row between ficha-plano-tot"><span>Por fazer${plan.length > 8 ? ` · <a href="#/paciente/${p.id}/tratamentos">ver todos (${plan.length})</a>` : ''}</span><b class="danger num">${eur(plan.reduce((s, t) => s + liqTrat(t), 0))}</b></div></div>` : ''}
    </section></div>
    ${notas.length ? `<section class="ficha-notas"><h2 class="h-card">Últimas notas clínicas</h2>${notas.slice(0, 5).map(n => `<div class="nota"><div class="muted small">${fmtDT(n.data.replace(' ', 'T'))} · ${esc(n.medico_nome || n.user_nome || '')}</div>${esc(n.texto).replace(/\n/g, '<br>')}</div>`).join('')}</section>` : ''}`;
  if ($('#pf-edit2')) $('#pf-edit2').onclick = () => $('#pf-edit').click();
  // telefone a tocar: da ficha vê-se a próxima consulta e remarca-se sem passar por outro ecrã
  if ($('#pf-prox')) $('#pf-prox').onclick = e => { e.preventDefault(); openMarcacao({ id: p.proxima.id }); };
  if ($('#pf-remarcar')) $('#pf-remarcar').onclick = () => remarcarNaGrelha(p.proxima);
  if ($('#pf-marcar')) $('#pf-marcar').onclick = () => novaMarcacao();
  fichaImplantes(el, p);
}

// ---------- anamnese ----------
async function tabAnamnese(el, p) {
  const a = p.anamnese || {};
  el.innerHTML = `<div class="card"><form class="form-grid">
    ${fld('Alergias', txt('alergias', a.alergias, 'placeholder="Ex.: penicilina, látex, anestésicos…"'), 's2')}
    ${fld('Doenças / antecedentes', txt('doencas', a.doencas), 's2')}
    ${fld('Medicação habitual', txt('medicacao', a.medicacao), 's2')}
    ${fld('Observações', txt('observacoes', a.observacoes), 's2')}
    ${fld('Fumador', sel('fumador', optsArr(['', 'Não', 'Sim', 'Ex-fumador'], a.fumador)))}
    <div class="s3" style="padding-top:20px">${chk('hipertensao', a.hipertensao, 'Hipertensão')}${chk('diabetes', a.diabetes, 'Diabetes')}${chk('cardiaco', a.cardiaco, 'Doença cardíaca')}
      ${chk('anticoagulantes', a.anticoagulantes, 'Anticoagulantes')}${chk('hepatite', a.hepatite, 'Hepatite')}${chk('gravidez', a.gravidez, 'Gravidez')}</div>
    <div class="s4" id="an-extra"></div>
    <div class="s4 row between"><span class="muted small">${a.atualizado_em ? 'Atualizado em ' + fmtDT(a.atualizado_em) : ''}</span><button class="primary" id="an-save">Guardar anamnese</button></div>
  </form></div>`;
  const guardarExtra = await anamneseExtra($('#an-extra', el), p.id);
  $('#an-save').onclick = async () => { await act(async () => { await PUT('anamnese/' + p.id, readForm($('form', el))); await guardarExtra(); }, 'Anamnese guardada'); render(); };
}

// ---------- notas clínicas ----------
async function tabNotas(el, p) {
  const notas = await GET(`pacientes/${p.id}/notas`);
  el.innerHTML = `<div class="card"><h2 class="h-card">Nova nota</h2><textarea id="nt-txt" placeholder="Descrição clínica, observações, procedimentos efetuados…" style="min-height:90px"></textarea>
    <div class="row end" style="margin-top:8px">${fld('Médico', sel('nt-med', opts(ativos(L().medicos), App.user.medico_id || p.medico_id, { empty: 'Por escolher' }), 'id="nt-med"'))}<button class="primary" id="nt-add" data-save>Guardar nota</button></div></div>
    <div class="card">${notas.map(n => `<div style="padding:10px 0;border-bottom:1px solid var(--line2)"><div class="row between"><span class="muted small">${fmtDT(n.data)} · ${esc(n.medico_nome || '')} ${n.user_nome ? '(registado por ' + esc(n.user_nome) + ')' : ''}</span>
      <button class="ghost sm icon" data-del="${n.id}" aria-label="Eliminar" title="Eliminar"><i data-ic="trash"></i></button></div>${esc(n.texto).replace(/\n/g, '<br>')}</div>`).join('') || '<div class="empty">Sem notas clínicas</div>'}</div>`;
  notaModeloLigar($('#nt-txt'));
  $('#nt-add').onclick = async e => {
    const b = e.currentTarget, texto = $('#nt-txt').value.trim(); if (!texto) return toast('Escreva a nota', true);
    if (b.disabled) return; b.disabled = true; // duplo clique / Ctrl+S não cria duas notas
    const ok = await act(() => POST('notas', { paciente_id: p.id, texto, medico_id: Number($('#nt-med').value) || null }), 'Nota adicionada').then(() => true, () => false);
    // sucesso: o botão fica desativado até o render o substituir (um 2.º Ctrl+S não grava outra vez)
    if (ok) { $('#nt-txt').value = ''; render(); } else b.disabled = false;
  };
  $$('[data-del]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar esta nota?', 'Eliminar', true)) { await DEL('notas/' + b.dataset.del); render(); } });
}

// ---------- marcações do paciente ----------
async function tabMarcacoes(el, p) {
  const vazio = '<div class="empty">Ainda não tem marcações.<div style="margin-top:8px"><button type="button" data-acao="nova-marcacao">Nova marcação</button></div></div>';
  const ms = await GET(`pacientes/${p.id}/marcacoes`);
  const faltas = ms.filter(m => m.estado_categoria === 'FALTAS').length;
  if (!ms.length) { el.innerHTML = `<div class="card">${vazio}</div>`; return; }
  el.innerHTML = `<div class="card"><div class="muted" style="margin-bottom:10px">${pl(ms.length, 'marcação', 'marcações')} · ${pl(faltas, 'falta')}</div>${table(ms, [
    { h: 'Data', f: m => `<b>${fmtDT(m.inicio)}</b>` }, { h: 'Médico', f: m => esc(m.medico_nome) }, { h: 'Serviço', f: m => esc(m.servico_nome) },
    { h: 'Gabinete', f: m => esc(m.gabinete_nome) }, { h: 'Estado', f: m => `<span class="dot" style="background:${esc(m.estado_cor)}"></span>${esc(m.estado_nome)}` }, { h: 'Notas', f: m => esc(m.notas) },
    { h: '', cls: 'right', f: m => `<a class="btn sm" href="#/consulta/${m.id}">Abrir consulta</a>` },
  ], { onClick: m => openMarcacao({ id: m.id }) })}</div>`;
}

// ---------- odontograma ----------
const Q_UP = [[18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28]];
const Q_LO = [[48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38]];
const D_UP = [[55, 54, 53, 52, 51], [61, 62, 63, 64, 65]];
const D_LO = [[85, 84, 83, 82, 81], [71, 72, 73, 74, 75]];
const CONDICOES = [['carie', 'Cárie', '#ef4444'], ['restauracao', 'Restauração', '#3b82f6'], ['ausente', 'Ausente', '#9ca3af'], ['extrair', 'Extração indicada', '#dc2626'],
  ['endodontia', 'Endodontia', '#a855f7'], ['coroa', 'Coroa', '#eab308'], ['implante', 'Implante', '#16a34a'], ['fratura', 'Fratura', '#f97316'],
  ['selante', 'Selante', '#14b8a6'], ['mobilidade', 'Mobilidade', '#78716c']];
const COND = Object.fromEntries(CONDICOES.map(([k, l, c]) => [k, { l, c }]));
const FACES = { O: 'Oclusal/Incisal', V: 'Vestibular', L: 'Lingual/Palatina', M: 'Mesial', D: 'Distal' };

function tabOdonto(el, p) { return odontograma(el, p); }

// ---------- tratamentos ----------
async function tabTratamentos(el, p) {
  const trat = await GET(`pacientes/${p.id}/tratamentos`);
  const st = el._tr ||= { filtro: 'todos', sel: new Set() };
  for (const t of trat) t._e = estadoTrat(t).k;
  st.sel = new Set([...st.sel].filter(id => trat.some(t => t.id === id)));
  const cont = k => trat.filter(t => t._e === k);
  const vis = st.filtro === 'todos' ? trat : cont(st.filtro);
  const soma = l => l.reduce((s, t) => s + liqTrat(t), 0);
  const sels = () => trat.filter(t => st.sel.has(t.id));
  const selecionados = sels();
  const todosSel = () => vis.length && vis.every(t => st.sel.has(t.id));
  el.innerHTML = `<div class="card">
    <div class="row" style="margin-bottom:10px">
      <span class="seg st-filtros" role="group" aria-label="Filtrar por estado">
        <button type="button" data-f="todos" class="${st.filtro === 'todos' ? 'on' : ''}" aria-pressed="${st.filtro === 'todos'}">Todos <span class="muted num">${trat.length}</span></button>
        ${ESTADOS_TRAT.map(([k, l]) => `<button type="button" data-f="${k}" class="${st.filtro === k ? 'on' : ''}" aria-pressed="${st.filtro === k}"><span class="st-dot st-${k}"></span>${l} <span class="muted num">${cont(k).length}</span></button>`).join('')}
      </span>
      <div class="spacer"></div><button class="primary" id="tr-new">Novo tratamento</button>
    </div>
    <div class="tbl-wrap fichas-sm fichas-linhas">${table(vis, [
      { h: '', cls: 'f-sel', f: t => `<input type="checkbox" data-sel="${t.id}" ${st.sel.has(t.id) ? 'checked' : ''} aria-label="Selecionar ${esc(t.descricao)}">` },
      { h: 'Data', cls: 'nowrap f-meta f-ini', f: t => `<span class="num">${fmtDate(t.data)}</span>` }, { h: 'Dente', cls: 'nowrap f-meta', f: t => `${t.dente ? '<span class="f-rot">dente </span>' : ''}<b class="num">${esc(t.dente || '')}</b>${t.faces ? ' <span class="muted small">' + esc(t.faces) + '</span>' : ''}` },
      { h: 'Tratamento', cls: 'f-quem', f: t => esc(t.descricao) }, { h: 'Médico', cls: 'nowrap f-meta', f: t => esc(t.medico_nome) },
      { h: 'Estado', cls: 'nowrap f-est', f: t => t.documento_id ? `<a href="#" data-doc="${t.documento_id}" class="plain">${estadoChip(t)}</a>` : estadoChip(t) },
      { h: 'Valor', cls: 'right nowrap f-val', f: t => eur(liqTrat(t)) + (t.desconto_pct ? ` <span class="muted small">-${num(t.desconto_pct)}%</span>` : '') + convPartes(t) + (t.ajuste_motivo ? `<div class="small muted cb-motivo" title="Motivo do valor alterado ao cobrar">Valor alterado: ${esc(t.ajuste_motivo)}</div>` : '') },
      { h: '', cls: 'right nowrap f-fim', f: t => `<button class="ghost sm icon" data-ed="${t.id}" aria-label="Editar" title="Editar"><i data-ic="edit"></i></button>${clinBotao(t)}${t.documento_id || (t.estado === 'realizado' && App.user.perfil !== 'admin') ? '' : `<button class="ghost sm icon" data-del="${t.id}" aria-label="Eliminar" title="Eliminar"><i data-ic="trash"></i></button>`}` },
    ], { empty: st.filtro === 'todos' ? 'Sem tratamentos registados' : 'Nenhum tratamento neste estado', rowCls: t => 'row-' + t._e })}</div>
    <div class="row" style="margin-top:8px">
      <button class="sm ghost" id="tr-all">${todosSel() ? 'Desmarcar todos' : 'Selecionar todos'}</button>
      <div class="spacer"></div>
      ${ESTADOS_TRAT.filter(([k]) => cont(k).length).map(([k, l]) => `<span class="small"><span class="st-dot st-${k}"></span>${l.split(' · ')[0]} <b class="num">${eur(soma(cont(k)))}</b></span>`).join('<span class="muted">·</span>')}
    </div>
  </div>
  <div class="actionbar ${selecionados.length ? '' : 'hidden'}" role="region" aria-label="Ações sobre a seleção">
    <span><b class="num" data-n>${selecionados.length}</b> selecionado(s) · <b class="num" data-v>${eur(soma(selecionados))}</b></span>
    <div class="spacer"></div>
    <button data-act="orc">Orçamento</button>
    <button data-act="agendar">Agendar</button>
    <button data-act="feito">Marcar feito</button>
    <button data-act="faturar" class="primary">Faturar</button>
    <button data-act="receber">Receber pagamento</button>
  </div>`;
  const redo = () => tabTratamentos(el, p);
  $$('.st-filtros [data-f]', el).forEach(b => b.onclick = () => { st.filtro = b.dataset.f; redo(); });
  // seleção atualizada no lugar: sem novo pedido nem redesenho, o foco fica na checkbox
  const sync = () => {
    const s = sels(), bar = $('.actionbar', el);
    bar.classList.toggle('hidden', !s.length);
    $('[data-n]', bar).textContent = s.length; $('[data-v]', bar).textContent = eur(soma(s));
    $('#tr-all', el).textContent = todosSel() ? 'Desmarcar todos' : 'Selecionar todos';
  };
  $$('[data-sel]', el).forEach(c => c.onchange = () => { c.checked ? st.sel.add(Number(c.dataset.sel)) : st.sel.delete(Number(c.dataset.sel)); sync(); });
  $('#tr-all', el).onclick = () => {
    const all = todosSel(); vis.forEach(t => all ? st.sel.delete(t.id) : st.sel.add(t.id));
    $$('[data-sel]', el).forEach(c => { c.checked = st.sel.has(Number(c.dataset.sel)); }); sync();
  };
  $('#tr-new', el).onclick = () => editTratamento(null, p, redo); clinLigar(el, trat, p, redo);
  $$('[data-ed]', el).forEach(b => b.onclick = () => editTratamento(byId(trat, b.dataset.ed), p, redo));
  $$('[data-del]', el).forEach(b => b.onclick = async () => { if (await confirmDlg('Eliminar este tratamento?', 'Eliminar', true)) { await act(() => DEL('t/tratamentos/' + b.dataset.del)); redo(); } });
  $$('[data-doc]', el).forEach(a => a.onclick = e => { e.preventDefault(); verDocumento(Number(a.dataset.doc)); });
  const done = () => { st.sel.clear(); redo(); };
  $$('[data-act]', el).forEach(b => b.onclick = async () => {
    const a = b.dataset.act, selecionados = sels();
    if (a === 'feito') {
      const l = selecionados.filter(t => t.estado === 'planeado'); if (!l.length) return toast('Nenhum dos selecionados está por fazer', true);
      let n = 0; b.disabled = true;
      await act(async () => { for (const t of l) { await PUT('t/tratamentos/' + t.id, { estado: 'realizado', data: isoDate() }); n++; } }, `${l.length} tratamento(s) marcado(s) como feito`)
        .catch(() => toast(`Só ${n} de ${l.length} tratamento(s) ficaram marcados como feito`, true));
      return done();
    }
    if (a === 'agendar') {
      const l = selecionados.filter(t => t.estado === 'planeado'); if (!l.length) return toast('Selecione tratamentos por fazer', true);
      return agendarTratamentos(l, p, done);
    }
    if (a === 'orc') {
      const l = selecionados.filter(t => !t.documento_id); if (!l.length) return toast('Os selecionados já estão faturados', true);
      return editOrcamento(null, { paciente: p, linhas: l.map(t => ({ servico_id: t.servico_id, tratamento_id: t.id, descricao: t.descricao, dente: t.dente, qtd: 1, preco: t.preco, desconto_pct: t.desconto_pct, iva: t.iva, iva_id: t.iva_id })) });
    }
    if (a === 'receber') {
      const docs = [...new Set(selecionados.filter(t => t._e === 'fat').map(t => t.documento_id))];
      return emitirRecibo({ paciente: p, documentos: docs.length ? docs : null, onDone: done });
    }
    const l = selecionados.filter(t => !t.documento_id);
    if (!l.length) return toast('Os selecionados já estão faturados. Para pagar, use "Receber pagamento".', true);
    if (l.length < selecionados.length) toast(`${selecionados.length - l.length} já faturado(s) ficaram de fora`);
    emitirDocumento({ paciente: p, tratamentos: l, onDone: done }); // o tipo escolhe-se no modal (FR por omissão)
  });
}

function editTratamento(t, p, onSaved) {
  const lk = L(); t = t || { estado: 'planeado', data: isoDate(), medico_id: App.user.medico_id || p.medico_id };
  const ent = byId(lk.entidades, p.entidade_id);
  const noSns = ['faturado', 'pago'].includes(t.cheque_estado); // cheque-dentista já faturado: o ato fica como está
  const faturado = !!t.documento_id || noSns; // o servidor só aceita alterar as notas de um tratamento faturado
  // "Pago por": o paciente ou um cheque-dentista ativo dele (o ato deixa de ficar por cobrar ao paciente)
  const chqs = t.documento_id || t.oferta_motivo ? [] : (p.cheques?.ativos || []).map(c => [String(c.id), `Cheque-dentista n.º ${c.numero}`]);
  if (t.cheque_id && !chqs.some(c => c[0] === String(t.cheque_id))) chqs.push([String(t.cheque_id), `Cheque-dentista n.º ${t.cheque_numero}`]);
  modal({ title: t.id ? 'Editar tratamento' : 'Novo tratamento', body: `<form class="form-grid">
    ${fld('Tratamento', sel('servico_id', opts(lk.servicos, t.servico_id, { empty: 'Por escolher', only: x => x.ativo, label: x => `${x.codigo || ''} ${x.nome}` })), 's4')}
    ${fld('Descrição', inp('descricao', t.descricao), 's4')}
    ${fld('Dente(s)', inp('dente', t.dente, 'maxlength="20" placeholder="ex.: 16 ou 11,21"'))}${fld('Faces', inp('faces', t.faces, 'placeholder="O M D V L"'))}
    ${fld('Estado', sel('estado', optsArr([['planeado', 'Por fazer'], ['realizado', 'Feito']], t.estado)))}${fld('Data', inp('data', t.data, 'type="date"'))}
    ${fld('Médico', sel('medico_id', opts(lk.medicos, t.medico_id, { only: x => x.ativo })), 's2')}
    ${fld('Preço (€)', inp('preco', t.preco ?? '', 'type="number" step="0.01"'))}${fld('Desconto %', inp('desconto_pct', t.desconto_pct ?? ent?.desconto_pct ?? 0, 'type="number" step="0.01"'))}
    ${fld('IVA', sel('iva_id', ivaOpts(ivaFix({ ...t }).iva_id)))}${fld('Notas', inp('notas', t.notas), 's3')}
    ${chqs.length ? fld('Pago por', sel('cheque_id', optsArr([['', 'Paciente'], ...chqs], String(t.cheque_id || ''))), 's2') : ''}
    ${faturado ? `<div class="s4 muted small">${noSns ? `Faturado ao SNS pelo cheque-dentista n.º ${esc(t.cheque_numero)}` : `Faturado${t.documento_numero ? ' em ' + esc(t.documento_numero) : ''}`}: só as notas podem ser alteradas.</div>` : ''}
  </form>`, buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (faturado) { await PUT('t/tratamentos/' + t.id, { notas: f.notas }); toast('Tratamento guardado'); return onSaved(); }
    if (!f.descricao) throw new Error('Indique a descrição');
    f.paciente_id = p.id; f.servico_id = f.servico_id ? Number(f.servico_id) : null; f.medico_id = Number(f.medico_id);
    f.iva_id = Number(f.iva_id); f.iva = byId(L().ivas, f.iva_id)?.taxa ?? 0;
    f.faces = (f.faces || '').toUpperCase().replace(/[^OVLMDP]/g, '').replace(/P/g, 'L');
    const novoChq = f.cheque_id ? Number(f.cheque_id) : null, antes = t.cheque_id || null; delete f.cheque_id;
    const tid = t.id ? (await PUT('t/tratamentos/' + t.id, f), t.id) : (await POST('t/tratamentos', f)).id;
    if (chqs.length && novoChq !== antes) { // primeiro sai do cheque antigo, depois entra no novo
      if (antes) await POST(`cheques/${antes}/atos`, { desligar: [tid] });
      if (novoChq) await POST(`cheques/${novoChq}/atos`, { ligar: [tid] });
    }
    toast('Tratamento guardado'); onSaved(); avisoConsentimento(p.id, f.servico_id, f.estado);
  } }], onOpen: c => {
    const form = $('form', c.body);
    if (faturado) $$('input, select', form).forEach(x => { if (x.name !== 'notas') x.disabled = true; });
    form.servico_id.onchange = () => { const s = byId(lk.servicos, form.servico_id.value); if (s) { form.descricao.value = s.nome; form.preco.value = s.preco; if (s.iva_id) form.iva_id.value = s.iva_id; } };
  } });
}

// ---------- impressão da ficha ----------
async function imprimirFicha(p) {
  const [trat, notas] = await Promise.all([GET(`pacientes/${p.id}/tratamentos`), GET(`pacientes/${p.id}/notas`)]);
  const a = p.anamnese || {};
  // só os campos preenchidos: "Rótulo: valor · Rótulo: valor"
  const kv = (pares, sep = ' · ') => pares.filter(([, v]) => v).map(([l, v]) => `${l}: ${esc(v)}`).join(sep);
  const COND_AN = { hipertensao: 'Hipertensão', diabetes: 'Diabetes', cardiaco: 'Doença cardíaca', anticoagulantes: 'Anticoagulantes', hepatite: 'Hepatite', gravidez: 'Gravidez' };
  const ident = [kv([['Data nasc.', fmtDate(p.data_nasc)], ['NIF', p.nif], ['SNS', p.sns]]),
    esc([p.morada, [p.cod_postal, p.localidade].filter(Boolean).join(' ')].filter(Boolean).join(', ')),
    kv([['Tel.', [p.telemovel, p.telefone].filter(Boolean).join(' / ')], ['E-mail', p.email]]), 'Entidade: ' + esc(p.entidade_nome || 'Particular')].filter(Boolean).join('<br>');
  const anam = [kv([['Alergias', a.alergias], ['Doenças', a.doencas], ['Medicação', a.medicacao], ['Fumador', a.fumador], ['Observações', a.observacoes]], '<br>'),
    Object.keys(COND_AN).filter(k => a[k]).map(k => COND_AN[k]).join(' · ')].filter(Boolean).join('<br>');
  const estadoLbl = t => { const k = estadoTrat(t).k; return ESTADOS_TRAT.find(e => e[0] === k)[1]; };
  printHTML(`<div class="doc"><div class="dh">${cabecalhoClinica()}<div><h2>Ficha clínica</h2>Processo n.º ${esc(p.numero)}<br>${fmtDate(isoDate())}</div></div>
    <h3>${esc(p.nome)}</h3><p>${ident}</p>
    <h3>Anamnese</h3><p>${anam || 'Sem registo'}</p>
    <h3>Tratamentos</h3>${trat.length ? `<table><tr><th>Data</th><th>Dente</th><th>Tratamento</th><th>Médico</th><th>Estado</th></tr>${trat.map(t => `<tr><td>${fmtDate(t.data)}</td><td>${esc([t.dente, t.faces].filter(Boolean).join(' '))}</td><td>${esc(t.descricao)}</td><td>${esc(t.medico_nome)}</td><td>${esc(estadoLbl(t))}</td></tr>`).join('')}</table>` : '<p>Sem tratamentos</p>'}
    <h3>Notas clínicas</h3>${notas.map(n => `<p><b>${fmtDT(n.data)}</b> ${esc(n.medico_nome || '')}<br>${esc(n.texto).replace(/\n/g, '<br>')}</p>`).join('') || '<p>Sem notas</p>'}</div>`);
}
