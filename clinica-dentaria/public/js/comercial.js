'use strict';
/* Comercial (CRM): seguimento diário ("Hoje"), funil de contactos, histórico por pessoa, campanhas e indicadores. Só admin e receção. */

const podeComercial = () => ['admin', 'rececao'].includes(App.user?.perfil);
const CM = { filtro: '', estado: 'abertos', q: '', periodo: 'trimestre' };
const CM_TABS = [['hoje', 'Hoje'], ['contactos', 'Contactos'], ['campanhas', 'Campanhas'], ['indicadores', 'Indicadores'], ['mensagens', 'Mensagens']];
// vermelho = por fazer, azul = feito, cinzento = neutro
// tom do motivo na lista «Hoje»: alerta (está a perder-se: vermelho), por fazer hoje (ponto vermelho, texto escuro), à espera de resposta ou de prazo (âmbar), rotina (cinzento)
const cmTom = i => ['desmarcacao', 'falta', 'contacto_faltou'].includes(i.tipo) || /^Atrasado|fora de prazo|caduca hoje/.test(i.motivo) ? 'danger'
  : ['contacto_novo', 'contacto_acao'].includes(i.tipo) ? 'fazer' : ['revisao', 'contacto_parado'].includes(i.tipo) ? '' : 'espera';
const CM_ESTADOS = { novo: ['Novo', 'danger'], contactado: ['Contactado', ''], agendado: ['Agendado', 'info'], compareceu: ['Compareceu', 'ok'], perdido: ['Perdido', ''] };
const CM_TIPOS = { chamada: 'Chamada', sms: 'SMS', email: 'E-mail', presencial: 'Presencial', nota: 'Nota' };
const CM_RESULTADOS = ['Atendeu', 'Não atendeu', 'Deixou mensagem', 'Sem interesse'];
const CM_ACOES = { ligar: 'Já liguei', marcar: 'Marcar', mensagem: 'Enviar mensagem', confirmar: 'Já confirmou', abrir: 'Abrir marcação' };
const CM_FILTROS = [['contactos', 'Contactos'], ['agenda', 'Agenda'], ['faltas', 'Faltas'], ['orcamentos', 'Orçamentos'], ['revisao', 'Revisões']];

const cmTel = t => t ? `<a class="num nowrap" href="tel:${esc(String(t).replace(/\s/g, ''))}">${esc(t)}</a>` : '';
const cmMail = (e, curto) => e ? `<a href="mailto:${esc(e)}" title="${esc(e)}">${curto ? 'e-mail' : esc(e)}</a>` : '';
const cmVazio = (titulo, texto, botao = '') => `<div class="empty cm-vazio"><b>${esc(titulo)}</b><div>${esc(texto)}</div>${botao}</div>`;
// corre fn quando o modal que está por cima fechar (janelas de outros módulos que não avisam quando terminam)
function cmAoFechar(fn) {
  const bg = $$('.modal-bg').pop(); if (!bg) return fn();
  const o = new MutationObserver(() => { if (!bg.isConnected) { o.disconnect(); fn(); } });
  o.observe(document.body, { childList: true });
}
const cmRefresh = () => { if (App.current === 'comercial' || App.current === 'paciente') render(); else comercialContador(); };

// número de linhas por fazer, no item do menu
async function comercialContador(n) {
  const a = $('#nav a[data-r="comercial"]'); if (!a) return;
  if (n === undefined) { try { n = (await api('GET', 'comercial/contagem', undefined, { fica: true })).n; } catch { return; } } // fica: o número do menu não é de ecrã nenhum
  let b = $('.cm-n', a);
  if (!b) { b = document.createElement('span'); b.className = 'cm-n'; a.appendChild(b); }
  b.textContent = n > 99 ? '99+' : n; b.hidden = !n;
  a.title = n ? `Comercial — ${n} por fazer` : 'Comercial';
}

route('comercial', async (view, [sub = 'hoje', a = '', b = '']) => {
  if (!podeComercial()) { view.innerHTML = '<div class="card"><h1>Comercial</h1><p>Esta área é da receção e do administrador.</p></div>'; return; }
  if (!CM_TABS.some(([k]) => k === sub)) sub = 'hoje';
  view.innerHTML = `<div class="page-head"><h1>Comercial</h1><div class="spacer"></div>
      ${sub === 'campanhas' ? '<button class="primary" id="cm-nova-camp">Nova campanha</button>' : sub === 'indicadores' ? '<span id="cm-head-per"></span>' : sub === 'mensagens' ? '' : '<button class="primary" id="cm-novo">Novo contacto</button>'}</div>
    <div class="subnav">${CM_TABS.map(([k, l]) => `<button class="${k === sub ? 'active' : ''}" ${k === sub ? 'aria-current="page"' : ''} data-s="${k}">${l}${k === 'hoje' ? ' <span class="badge danger" id="cm-tab-n" hidden></span>' : ''}</button>`).join('')}</div>
    <div id="cm-body"></div>`;
  $$('.subnav button', view).forEach(b => b.onclick = () => go('#/comercial/' + b.dataset.s));
  if ($('#cm-novo')) $('#cm-novo').onclick = () => cmContacto(null);
  if ($('#cm-nova-camp')) $('#cm-nova-camp').onclick = () => cmNovaCampanha();
  // Mensagens: o histórico de tudo o que saiu (manual, automático, campanhas); os filtros vão no endereço
  await { hoje: cmHoje, contactos: cmContactos, campanhas: cmCampanhas, indicadores: cmIndicadores, mensagens: el => { el.className = 'card'; return mensagensHistorico(el, a, b, '#/comercial/mensagens'); } }[sub]($('#cm-body'));
  // #/comercial/campanhas/<segmento>: abre logo a campanha com esse segmento (o endereço volta ao da lista, para não reabrir ao redesenhar)
  if (sub === 'campanhas' && a) { history.replaceState(null, '', '#/comercial/campanhas'); lastHash = location.hash; const n = CM_PRESETS.findIndex(p => p[0] === a); if (n >= 0) cmNovaCampanha(n); }
  if (sub !== 'hoje') comercialContador().then(() => { const n = $('#nav .cm-n'), t = $('#cm-tab-n'); if (t && n && !n.hidden) { t.textContent = n.textContent; t.hidden = false; } });
});

// ---------- Hoje: lista de seguimento ----------
async function cmHoje(body) {
  const r = await GET('comercial/hoje');
  comercialContador(r.n);
  const tn = $('#cm-tab-n'); if (tn) { tn.textContent = r.n; tn.hidden = !r.n; }
  const conta = f => r.itens.filter(i => i.filtro === f).length;
  if (CM.filtro && !conta(CM.filtro)) CM.filtro = '';
  const itens = r.itens.filter(i => !CM.filtro || i.filtro === CM.filtro);
  const quem = i => i.contacto_id && i.tipo.startsWith('contacto') ? `<button type="button" class="cm-link" data-contacto="${i.contacto_id}">${esc(i.nome)}</button>` : `<a class="cm-link" href="#/paciente/${i.paciente_id}">${esc(i.nome)}</a>`;
  const mais = i => {
    const pac = i.paciente_id && !i.tipo.startsWith('contacto');
    return [i.acao !== 'ligar' && ['ligar', 'Já liguei…'], ['adiar', 'Adiar…'], ['nota', 'Registar nota'], pac && i.acao !== 'mensagem' && ['mensagem', 'Enviar mensagem'],
      ['feito', 'Dar como resolvido'], !['confirmar', 'desmarcacao', 'espera'].includes(i.tipo) && ['perdido', 'Dar como perdido…']].filter(Boolean)
      .map(([k, l]) => `<button role="menuitem" data-mais="${k}">${l}</button>`).join('');
  };
  body.innerHTML = !r.itens.length
    ? `<div class="card">${cmVazio('Nada por fazer hoje', 'Quando alguém ligar, escrever ou passar na clínica sem marcar, registe-o: fica aqui até ter consulta marcada.', '<button class="primary" id="cm-vazio-novo">Novo contacto</button>')}</div>`
    : `<div class="cm-chips" role="group" aria-label="Filtrar por tipo">
        <button class="${CM.filtro ? '' : 'active'}" data-f="" aria-pressed="${!CM.filtro}">Tudo <b>${r.itens.length}</b></button>
        ${CM_FILTROS.filter(([k]) => conta(k)).map(([k, l]) => `<button class="${CM.filtro === k ? 'active' : ''}" data-f="${k}" aria-pressed="${CM.filtro === k}">${l} <b>${conta(k)}</b></button>`).join('')}</div>
      <div class="card cm-card"><ul class="cm-lista">${itens.map((i, n) => `<li data-i="${n}">
        <div class="cm-quem">${quem(i)} <span class="badge ${cmTom(i)}">${esc(i.motivo)}</span><div class="small muted">${esc(i.detalhe || '')}</div></div>
        <div class="cm-contacto">${cmTel(i.telemovel)} ${cmMail(i.email, true)}${!i.telemovel && !i.email ? '<span class="muted small">sem contacto na ficha</span>' : ''}</div>
        <div class="cm-acoes"><button class="sm cm-btn" data-acao="${i.acao}">${CM_ACOES[i.acao]}</button>
          <details class="mais"><summary class="btn sm" aria-label="Mais ações para ${esc(i.nome)}">Mais ⋯</summary><div class="mais-menu" role="menu">${mais(i)}</div></details></div>
      </li>`).join('')}</ul>
      ${r.revisoes_em_espera && (!CM.filtro || CM.filtro === 'revisao') ? `<div class="small muted cm-nota">Mais ${r.revisoes_em_espera} paciente(s) em revisão aparecem nos próximos dias (${itens.filter(i => i.tipo === 'revisao').length} por dia). Para avisar todos de uma vez, <a href="#/comercial/campanhas">faça uma campanha</a>.</div>` : ''}</div>`;
  if (r.feitos.length) body.insertAdjacentHTML('beforeend', `<details class="card cm-feitos" ${r.itens.length ? '' : 'open'}><summary>Tratado hoje <span class="badge ok">${r.feitos.length}</span></summary>
    <ul class="cm-lista">${r.feitos.map(f => `<li><div class="cm-quem">${esc(f.titulo)}${f.nota ? `<div class="small muted">${esc(f.nota)}</div>` : ''}</div>
      <div class="small muted nowrap">${fmtTime(f.data.replace(' ', 'T'))} · ${esc(f.user_nome || '')}</div>
      <div><span class="badge ${f.estado === 'adiado' ? 'espera' : f.estado === 'perdido' ? '' : 'ok'}">${f.estado === 'adiado' ? 'Adiado para ' + fmtDate(f.ate) : f.estado === 'perdido' ? 'Perdido' : 'Feito'}</span></div></li>`).join('')}</ul></details>`);
  if ($('#cm-vazio-novo')) $('#cm-vazio-novo').onclick = () => cmContacto(null);
  $$('.cm-chips button', body).forEach(b => b.onclick = () => { CM.filtro = b.dataset.f; render(); });
  $$('[data-contacto]', body).forEach(b => b.onclick = () => cmContacto(Number(b.dataset.contacto)));
  const item = el => itens[Number(el.closest('li').dataset.i)];
  $$('[data-acao]', body).forEach(b => b.onclick = () => cmAcao(item(b), b.dataset.acao));
  $$('[data-mais]', body).forEach(b => b.onclick = () => cmAcao(item(b), b.dataset.mais));
}

const cmTitulo = i => `${i.nome} — ${i.motivo}`;
const cmFeito = (i, extra = {}) => POST('comercial/seguimento', { chave: i.chave, estado: 'feito', titulo: cmTitulo(i), ...extra });
async function cmAcao(i, acao) {
  const alvo = i.contacto_id && i.tipo.startsWith('contacto') ? { contacto_id: i.contacto_id } : { paciente_id: i.paciente_id };
  try {
    if (acao === 'ligar' || acao === 'nota') return cmRegistar({ ...alvo, nome: i.nome, chave: acao === 'nota' ? undefined : i.chave, titulo: cmTitulo(i), tipo: acao === 'nota' ? 'nota' : 'chamada' });
    if (acao === 'adiar') return cmAdiar(i);
    if (acao === 'feito') { await cmFeito(i); toast('Dado como resolvido'); return render(); }
    if (acao === 'perdido') {
      const motivo = await promptDlg(`Dar como perdido — ${i.nome}`, 'Motivo (ex.: preço, foi a outra clínica, não atende)');
      if (motivo === null) return;
      await POST('comercial/seguimento', { chave: i.chave, estado: 'perdido', nota: motivo, titulo: cmTitulo(i) });
      toast('Dado como perdido'); return render();
    }
    if (acao === 'mensagem') { await enviarAviso({ paciente_ids: [i.paciente_id] }, `Mensagem para ${i.nome}`, i.modelo); return cmAoFechar(render); }
    if (acao === 'confirmar') {
      const est = ativos(L().estados).find(e => e.nome === 'Confirmada');
      if (!est) return openMarcacao({ id: i.marcacao_id, onSaved: render });
      await PUT('marcacoes/' + i.marcacao_id, { estado_id: est.id, forcar: true });
      await cmFeito(i); toast(`${i.nome}: consulta confirmada`); return render();
    }
    if (acao === 'abrir') return openMarcacao({ id: i.marcacao_id, onSaved: render });
    if (acao === 'marcar') {
      if (alvo.contacto_id) return cmMarcarContacto(await GET('comercial/contactos/' + i.contacto_id));
      return openMarcacao({ paciente: { id: i.paciente_id, nome: i.nome }, medico_id: i.medico_id, servico_id: i.servico_id, date: i.data, hora: i.hora, onSaved: async () => {
        await cmFeito(i);
        if (i.espera_id) await PUT('t/lista_espera/' + i.espera_id, { estado: 'marcado' });
        render();
      } });
    }
  } catch (e) { toast(e.message, true); }
}

function cmAdiar(i) {
  const quando = [[1, 'Amanhã'], [3, '3 dias'], [7, '1 semana'], [30, '1 mês']];
  modal({ title: `Adiar — ${i.nome}`, size: 'sm', semCtrlS: true, body: `<form><p class="muted">${esc(i.motivo)}. Volta a aparecer na lista no dia escolhido.</p>
    <div class="row" style="margin-bottom:8px">${quando.map(([n, l]) => `<button type="button" class="sm" data-d="${n}">${l}</button>`).join('')}</div>
    ${fld('Adiar para', inp('ate', addDays(isoDate(), 1), `type="date" min="${addDays(isoDate(), 1)}" required`))}${fld('Nota (opcional)', inp('nota', ''))}</form>`,
  onOpen: c => $$('[data-d]', c.body).forEach(b => b.onclick = () => { $('[name=ate]', c.body).value = addDays(isoDate(), Number(b.dataset.d)); }),
  buttons: [{ label: 'Cancelar' }, { label: 'Adiar', cls: 'primary', onClick: async c => {
    const f = readForm(c.body);
    await POST('comercial/seguimento', { chave: i.chave, estado: 'adiado', ate: f.ate, nota: f.nota, titulo: cmTitulo(i) });
    toast('Adiado para ' + fmtDate(f.ate)); render();
  } }] });
}

// ---------- registar um contacto com a pessoa (chamada, SMS, e-mail, presencial, nota) ----------
function cmRegistar({ contacto_id, paciente_id, nome, chave, titulo, tipo = 'chamada' }, onDone = cmRefresh) {
  modal({ title: `${tipo === 'nota' ? 'Nota' : 'Registar contacto'} — ${nome}`, body: `<form class="form-grid">
      ${fld('Tipo', sel('tipo', optsArr(Object.entries(CM_TIPOS), tipo)), 's2')}
      <div class="s2" data-so="contacto">${fld('Quem contactou', sel('direcao', optsArr([['saida', 'Nós'], ['entrada', 'A pessoa']], 'saida')))}</div>
      <div class="s4" data-so="chamada"><label class="f">Resultado</label><div class="cm-seg" role="radiogroup" aria-label="Resultado">${CM_RESULTADOS.map((x, n) => `<label><input type="radio" name="resultado" value="${x}" ${n ? '' : 'checked'}><span>${x}</span></label>`).join('')}</div></div>
      ${fld('O que ficou combinado', txt('texto', '', 'rows="2" placeholder="ex.: quer pensar; ligar depois das 18h"'), 's4')}
      <div class="s4" data-so="contacto"><label class="f">Próximo passo (opcional)</label><div class="row">
        <input name="proxima_data" type="date" min="${isoDate()}" aria-label="Data do próximo passo" style="width:auto">
        ${[[1, 'Amanhã'], [3, '3 dias'], [7, '1 semana']].map(([n, l]) => `<button type="button" class="sm" data-d="${n}">${l}</button>`).join('')}
        <input name="proxima_acao" placeholder="O que fazer (ex.: enviar orçamento)" aria-label="O que fazer" class="grow" style="min-width:140px"></div>
        <div class="small muted" id="cm-reg-dica"></div></div>
    </form>`,
  onOpen: c => {
    const form = $('form', c.body);
    const sync = () => {
      const t = form.tipo.value, nao = t === 'chamada' && readForm(form).resultado === 'Não atendeu';
      $$('[data-so="chamada"]', form).forEach(e => { e.hidden = t !== 'chamada'; });
      $$('[data-so="contacto"]', form).forEach(e => { e.hidden = t === 'nota'; });
      $('#cm-reg-dica', form).textContent = nao && !form.proxima_data.value ? 'Não atendeu: volta à lista amanhã para tentar outra vez.' : '';
    };
    form.addEventListener('change', sync); sync();
    $$('[data-d]', form).forEach(b => b.onclick = () => { form.proxima_data.value = addDays(isoDate(), Number(b.dataset.d)); sync(); });
    setTimeout(() => form.texto.focus(), 40);
  },
  buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (f.tipo !== 'chamada') f.resultado = null;
    const r = await POST('comercial/interacoes', { ...f, contacto_id, paciente_id, chave, titulo });
    toast(r.proxima_data ? `Registado · próximo passo a ${fmtDate(r.proxima_data)}` : 'Registado');
    onDone();
  } }] });
}

function cmHistoricoHtml(rows) {
  if (!rows.length) return '<div class="muted cm-hist-vazio">Ainda sem contactos registados. As chamadas que registar e as mensagens enviadas aparecem aqui.</div>';
  const cls = r => /^(enviado|Atendeu)$/.test(r.resultado || '') ? 'ok' : /^(erro|Não atendeu|Sem interesse|sem )/.test(r.resultado || '') ? 'danger' : '';
  return `<ul class="cm-lista cm-hist">${rows.map(r => `<li><div class="small muted nowrap cm-hist-data">${fmtDT(String(r.data).replace(' ', 'T'))}</div>
    <div class="cm-quem"><b>${esc(CM_TIPOS[r.tipo] || r.tipo)}</b> <span class="muted small">${r.fonte === 'mensagem' ? 'enviado' + (r.destino ? ' para ' + esc(r.destino) : '') : r.tipo === 'nota' ? '' : r.direcao === 'entrada' ? 'contactou-nos' : 'contactámos'}${r.user_nome ? ' · ' + esc(r.user_nome) : ''}</span>
      ${r.resultado ? ` <span class="badge ${cls(r)}">${esc(r.resultado)}</span>` : ''}${r.texto ? `<div class="cm-hist-txt">${esc(r.texto).replace(/\n/g, '<br>')}</div>` : ''}</div></li>`).join('')}</ul>`;
}

// separador "Contactos" da ficha do paciente
async function tabContactosPac(el, p) {
  const rows = await GET('comercial/historico?paciente_id=' + p.id);
  el.innerHTML = `<div class="card"><div class="row between" style="margin-bottom:6px"><h2 class="h-card" style="margin:0">Histórico de contactos${p.origem ? ` <span class="muted small" style="font-weight:400">· chegou por ${esc(p.origem)}</span>` : ''}</h2>
    <button class="primary" id="cm-pac-reg">Registar contacto</button></div>${cmHistoricoHtml(rows)}</div>`;
  $('#cm-pac-reg').onclick = () => cmRegistar({ paciente_id: p.id, nome: p.nome });
}

// ---------- Contactos (funil) ----------
async function cmContactos(body) {
  body.innerHTML = `<div class="cm-chips" id="cm-funil" role="group" aria-label="Estado no funil"></div>
    <div class="card cm-card"><input id="cm-q" value="${esc(CM.q)}" placeholder="Pesquisar por nome, telemóvel, e-mail ou interesse…" aria-label="Pesquisar contactos" style="margin-bottom:10px"><div id="cm-res"></div></div>`;
  const load = async () => {
    const r = await ultima('contactos', GET(`comercial/contactos?estado=${CM.estado}&q=${encodeURIComponent(CM.q)}`));
    const k = r.contagens, abertos = k.novo + k.contactado + k.agendado, total = abertos + k.compareceu + k.perdido;
    $('#cm-funil').innerHTML = [['abertos', 'Em aberto', abertos], ...Object.entries(CM_ESTADOS).map(([e, [l]]) => [e, l, k[e]]), ['todos', 'Todos', total]]
      .map(([e, l, n]) => `<button class="${CM.estado === e ? 'active' : ''}" data-e="${e}" aria-pressed="${CM.estado === e}">${l} <b>${n}</b></button>`).join('');
    $$('#cm-funil button').forEach(b => b.onclick = () => { CM.estado = b.dataset.e; load(); });
    const h = isoDate();
    const prox = c => !c.proxima_data ? '' : `<span class="${c.proxima_data <= h ? 'badge danger' : 'num'}">${c.proxima_data === h ? 'Hoje' : fmtDate(c.proxima_data).slice(0, 5)}</span> <span class="small">${esc(c.proxima_acao || '')}</span>`;
    const faltou = c => c.estado === 'agendado' && ['FALTAS', 'INATIVAS'].includes(c.marcacao_categoria);
    const acao = c => ['novo', 'contactado'].includes(c.estado) || faltou(c) ? `<button class="sm cm-btn" data-marcar="${c.id}">Marcar consulta</button>`
      : c.estado === 'compareceu' && c.paciente_id ? `<a class="btn sm" href="#/paciente/${c.paciente_id}">Abrir ficha</a>` : '';
    const seguinte = c => c.estado === 'agendado' ? (c.marcacao_inicio ? `<span class="${faltou(c) ? 'badge danger' : 'num'}">${faltou(c) ? esc(c.marcacao_estado) + ' ' : 'Consulta '}${fmtDT(c.marcacao_inicio).slice(0, 5)} ${fmtTime(c.marcacao_inicio)}</span>` : '')
      : c.estado === 'perdido' ? `<span class="small muted">${esc(c.perdido_motivo || '')}</span>` : prox(c);
    $('#cm-res').innerHTML = !total ? cmVazio('Ainda não há contactos', 'Registe quem liga, escreve ou passa na clínica sem marcar. Nome e telemóvel bastam; a lista «Hoje» lembra-lhe de dar seguimento.', '<button class="primary" id="cm-vazio-novo">Novo contacto</button>')
      : table(r.rows, [
        { h: 'Nome', cls: 'cm-nome', f: c => `<button type="button" class="cm-link" data-contacto="${c.id}">${esc(c.nome)}</button><div class="small muted cm-so-sm">${esc(c.interesse || '')}</div>` },
        { h: 'Contacto', f: c => `${cmTel(c.telemovel)} ${cmMail(c.email, !!c.telemovel)}` },
        { h: 'Interesse', cls: 'cm-nao-sm', f: c => esc(c.interesse) },
        { h: 'Origem', cls: 'cm-nao-md', f: c => esc(c.origem) + (c.recomendado_nome ? `<div class="small muted">por ${esc(c.recomendado_nome)}</div>` : '') },
        { h: 'Estado', f: c => `<select class="cm-estado cm-e-${c.estado}" data-estado="${c.id}" aria-label="Estado de ${esc(c.nome)}">${optsArr(Object.entries(CM_ESTADOS).map(([e, [l]]) => [e, l]), c.estado)}</select>` },
        { h: 'Próximo passo', cls: 'cm-nao-sm', f: seguinte },
        { h: 'Responsável', cls: 'cm-nao-md', f: c => esc(c.responsavel_nome) },
        { h: '', cls: 'right nowrap', sr: 'Ações', f: c => `${acao(c)} <details class="mais"><summary class="btn sm" aria-label="Mais ações para ${esc(c.nome)}">Mais ⋯</summary><div class="mais-menu" role="menu">
          <button role="menuitem" data-reg="${c.id}">Registar contacto</button><button role="menuitem" data-contacto="${c.id}">Abrir / editar</button>
          ${c.estado === 'perdido' ? `<button role="menuitem" data-reabrir="${c.id}">Reabrir</button>` : `<button role="menuitem" data-perder="${c.id}">Dar como perdido…</button>`}</div></details>` },
      ], { empty: CM.q ? 'Nenhum contacto corresponde à pesquisa' : 'Nenhum contacto neste estado', caption: 'Contactos do funil' });
    const de = id => byId(r.rows, id);
    if ($('#cm-vazio-novo')) $('#cm-vazio-novo').onclick = () => cmContacto(null);
    $$('[data-contacto]', body).forEach(b => b.onclick = () => cmContacto(Number(b.dataset.contacto)));
    $$('[data-marcar]', body).forEach(b => b.onclick = () => cmMarcarContacto(de(b.dataset.marcar)));
    $$('[data-reg]', body).forEach(b => b.onclick = () => { const c = de(b.dataset.reg); cmRegistar({ contacto_id: c.id, nome: c.nome }); });
    const mudar = async (c, estado) => {
      const o = { estado };
      if (estado === 'perdido') { o.perdido_motivo = await promptDlg(`Dar como perdido — ${c.nome}`, 'Motivo (ex.: preço, foi a outra clínica, não atende)'); if (o.perdido_motivo === null) return load(); }
      try { await PUT('comercial/contactos/' + c.id, o); toast(`${c.nome}: ${CM_ESTADOS[estado][0]}`); } catch (e) { toast(e.message, true); }
      load(); comercialContador();
    };
    $$('[data-estado]', body).forEach(s => s.onchange = () => mudar(de(s.dataset.estado), s.value));
    $$('[data-perder]', body).forEach(b => b.onclick = () => mudar(de(b.dataset.perder), 'perdido'));
    $$('[data-reabrir]', body).forEach(b => b.onclick = () => mudar(de(b.dataset.reabrir), 'contactado'));
  };
  $('#cm-q').oninput = debounce(() => { CM.q = $('#cm-q').value.trim(); load(); });
  await load();
}

// criar (rápido: nome + telemóvel) ou abrir um contacto, com o histórico
async function cmContacto(id, prefill = {}) {
  const c = id ? await GET('comercial/contactos/' + id) : { origens: await GET('comercial/origens'), estado: 'novo', responsavel_id: App.user.id, ...prefill };
  const origens = [...new Set([...(c.origens || []), c.origem].filter(Boolean))];
  const aberto = ['novo', 'contactado', 'agendado'].includes(c.estado);
  const body = `<form class="form-grid">
    ${fld('Nome *', inp('nome', c.nome, 'required autocomplete="off"'), 's2')}${fld('Telemóvel', inp('telemovel', c.telemovel, 'type="tel" autocomplete="off"'))}${fld('E-mail', inp('email', c.email, 'type="email" autocomplete="off"'))}
    ${fld('Interesse', inp('interesse', c.interesse, 'list="cm-dl-int" placeholder="ex.: implantes, aparelho, branqueamento"'), 's2')}
    ${fld('Como chegou', sel('origem', `<option value="">—</option>${optsArr(origens, c.origem)}`))}
    <div data-recomendou>${pacField('recomendado_por', c.recomendado_por, c.recomendado_nome, 'Recomendado por')}</div>
    <datalist id="cm-dl-int">${ativos(L().especialidades).map(e => `<option value="${esc(e.nome)}">`).join('')}</datalist>
    ${fld('Notas', txt('notas', c.notas, 'rows="2"'), 's4')}
    ${fld('Próximo passo — data', inp('proxima_data', c.proxima_data, 'type="date"'))}${fld('O que fazer', inp('proxima_acao', c.proxima_acao, 'placeholder="ex.: ligar com o orçamento"'), 's2')}
    ${fld('Responsável', sel('responsavel_id', opts(L().utilizadores, c.responsavel_id, { empty: '—' })))}
    ${id ? `${fld('Estado', sel('estado', optsArr(Object.entries(CM_ESTADOS).map(([e, [l]]) => [e, l]), c.estado)))}<div class="s3" data-motivo>${fld('Motivo da perda *', inp('perdido_motivo', c.perdido_motivo, 'placeholder="ex.: preço, foi a outra clínica"'))}</div>` : ''}
    <div class="s4">${chk('consentimento', c.consent_data, 'Autoriza contacto por telefone, SMS e e-mail (RGPD)')}
      <span class="small muted">${c.consent_data ? `registado em ${fmtDate(c.consent_data)}` : c.cancelou_em ? `cancelou pela ligação da mensagem em ${fmtDate(c.cancelou_em)}: não entra em campanhas` : 'sem autorização, não entra em campanhas'}</span></div>
  </form>
  ${id ? `<div class="row between cm-hist-head"><h3 style="margin:0">Histórico</h3><button type="button" class="sm" id="cm-c-reg">Registar contacto</button></div>${cmHistoricoHtml(c.historico)}` : ''}`;
  const guardar = async (ctx, forcar) => {
    const f = readForm($('form', ctx.body));
    for (const k of ['recomendado_por', 'responsavel_id']) f[k] = f[k] ? Number(f[k]) : null;
    if (!/recomenda/i.test(f.origem)) f.recomendado_por = null;
    if (id) return PUT('comercial/contactos/' + id, f);
    try { return await POST('comercial/contactos', { ...f, forcar }); }
    catch (e) {
      if (e.codigo !== 'duplicado' || !await confirmDlg(`${e.message}. Criar este contacto mesmo assim?`, 'Criar mesmo assim')) throw e.codigo === 'duplicado' ? new Error(e.message + ' — não foi criado') : e;
      return POST('comercial/contactos', { ...f, forcar: true });
    }
  };
  const buttons = [];
  if (id && App.user.perfil === 'admin') buttons.push({ label: 'Eliminar', cls: 'danger', left: true, onClick: async () => {
    if (!await confirmDlg(`Eliminar definitivamente o contacto ${c.nome} e o seu histórico?`, 'Eliminar', true)) return false;
    await DEL('comercial/contactos/' + id); toast('Contacto eliminado'); cmRefresh();
  } });
  if (id && aberto) buttons.push({ label: 'Marcar consulta', onClick: async ctx => { const g = await guardar(ctx); cmMarcarContacto(g); } });
  buttons.push({ label: 'Cancelar' }, { label: id ? 'Guardar' : 'Guardar contacto', cls: 'primary', onClick: async ctx => { await guardar(ctx); toast(id ? 'Contacto guardado' : 'Contacto criado: fica na lista «Hoje» até ter seguimento'); cmRefresh(); } });
  modal({ title: id ? c.nome : 'Novo contacto', size: 'lg', body, buttons, onOpen: ctx => {
    const form = $('form', ctx.body);
    bindPacField(form, 'recomendado_por');
    const sync = () => {
      $('[data-recomendou]', form).style.visibility = /recomenda/i.test(form.origem.value) ? '' : 'hidden';
      const m = $('[data-motivo]', form); if (m) m.hidden = form.estado.value !== 'perdido';
    };
    form.addEventListener('change', sync); sync();
    // Enter num campo de uma linha guarda (criar um contacto ao telefone tem de ser rápido)
    form.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input:not([data-pac])') && !e.defaultPrevented) { e.preventDefault(); $('footer button.primary', ctx.el).click(); } });
    if ($('#cm-c-reg', ctx.body)) $('#cm-c-reg', ctx.body).onclick = () => { ctx.close(); cmRegistar({ contacto_id: id, nome: c.nome }, () => { cmRefresh(); cmContacto(id); }); };
  } });
}

// "Marcar consulta" a partir de um contacto: cria ou liga o paciente (avisa de fichas parecidas), abre a marcação e passa o contacto a Agendado
async function cmMarcarContacto(c) {
  try {
    const extra = {};
    if (!c.paciente_id && !c.consent_data) {
      const r = await new Promise(res => modal({ title: 'Autorização de contacto', size: 'sm', semCtrlS: true, onClose: () => res(null),
        body: `<p><b>${esc(c.nome)}</b> autoriza receber lembretes e informações da clínica por SMS e e-mail?</p><p class="small muted">Fica registado com a data de hoje (RGPD). Sem autorização não recebe lembretes nem campanhas; pode mudar depois na ficha.</p>`,
        buttons: [{ label: 'Cancelar', onClick: () => res(null) }, { label: 'Não autoriza', onClick: () => res(false) }, { label: 'Autoriza', cls: 'primary', onClick: () => res(true) }] }));
      if (r === null) return;
      extra.consentimento = r;
    }
    let r = await POST(`comercial/contactos/${c.id}/paciente`, extra);
    if (r.duplicados) {
      const escolha = await new Promise(res => modal({ title: 'Já existe uma ficha parecida', semCtrlS: true, onClose: () => res(null),
        body: `<p>Antes de criar a ficha de <b>${esc(c.nome)}</b>, confirme se não é uma destas pessoas (mesmo nome, telemóvel ou e-mail):</p>
          <ul class="cm-lista">${r.duplicados.map(d => `<li><div class="cm-quem"><b>${esc(d.nome)}</b><div class="small muted">Processo n.º ${esc(d.numero)}${d.telemovel ? ' · ' + esc(d.telemovel) : ''}${d.email ? ' · ' + esc(d.email) : ''}</div></div>
            <div><button type="button" class="sm" data-usar="${d.id}">É esta pessoa</button></div></li>`).join('')}</ul>`,
        onOpen: ctx => $$('[data-usar]', ctx.body).forEach(b => b.onclick = () => { res({ paciente_id: Number(b.dataset.usar) }); ctx.close(); }),
        buttons: [{ label: 'Cancelar', onClick: () => res(null) }, { label: 'É outra pessoa: criar ficha nova', cls: 'primary', onClick: () => res({ criar: true }) }] }));
      if (!escolha) return;
      Object.assign(extra, escolha);
      r = await POST(`comercial/contactos/${c.id}/paciente`, extra);
    }
    if (r.falta === 'data_nasc') { // ficha nova: a data de nascimento é obrigatória
      const nasc = await new Promise(res => modal({ title: 'Data de nascimento', size: 'sm', semCtrlS: true, onClose: () => res(null),
        body: `<form class="form-grid">${fld(`Data de nascimento de ${esc(c.nome)} *`, inp('data_nasc', '', `type="date" required max="${isoDate()}"`), 's4')}</form><p class="small muted">É obrigatória ao criar a ficha de paciente.</p>`,
        buttons: [{ label: 'Cancelar', onClick: () => res(null) }, { label: 'Criar ficha', cls: 'primary', onClick: ctx => { const v = $('[name=data_nasc]', ctx.body).value; if (!v) throw new Error('Indique a data de nascimento'); res(v); } }] }));
      if (!nasc) return;
      r = await POST(`comercial/contactos/${c.id}/paciente`, { ...extra, data_nasc: nasc });
    }
    if (r.criado) toast(`Ficha de paciente criada para ${r.paciente.nome}`);
    await openMarcacao({ paciente: r.paciente, notas: c.interesse || '', onSaved: async m => {
      await POST(`comercial/contactos/${c.id}/agendar`, { marcacao_id: m.id });
      toast(`${c.nome}: consulta marcada`); cmRefresh();
    } });
    const pri = $$('.modal-bg').pop()?.querySelector('[name=primeira]'); if (pri && r.criado) pri.checked = true;
  } catch (e) { toast(e.message, true); }
}

// ---------- Campanhas ----------
// segmentos de partida: [chave no endereço, rótulo, filtros, modelo de mensagem sugerido]
const CM_PRESETS = [['revisao', 'Sem consulta há 1 ano', { sem_consulta_meses: 12 }, 'Revisão anual'],
  ['aniversarios', 'Aniversários dos próximos 7 dias', () => ({ aniversario_de: isoDate(), aniversario_ate: addDays(isoDate(), 7) }), 'Aniversário'],
  ['faltas', 'Faltaram e não remarcaram', { faltou: 1 }, 'Falta à consulta'], ['orcamentos', 'Com orçamento em aberto', { orcamento_aberto: 1 }], ['contactos', 'Contactos do funil', { publico: 'contactos' }]];
function cmSegTxt(s) {
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = {}; } }
  s = s || {};
  if (s.publico === 'contactos') return ['Contactos do funil', s.estado && CM_ESTADOS[s.estado]?.[0], s.origem].filter(Boolean).join(' · ');
  return [s.sem_consulta_meses && `sem consulta há ${s.sem_consulta_meses} meses`, s.aniversario_mes && `aniversário em ${MESES[s.aniversario_mes - 1]?.toLowerCase()}`, s.aniversario_de && `aniversário de ${fmtDate(s.aniversario_de).slice(0, 5)} a ${fmtDate(s.aniversario_ate || s.aniversario_de).slice(0, 5)}`, s.orcamento_aberto && 'com orçamento em aberto',
    s.faltou && 'faltaram e não remarcaram', s.servico_id && `fizeram ${byId(L().servicos, s.servico_id)?.nome || 'tratamento'}`, s.medico_id && byId(L().medicos, s.medico_id)?.nome,
    (s.idade_min != null && s.idade_min !== '' || s.idade_max != null && s.idade_max !== '') && `idade ${s.idade_min || 0}–${s.idade_max || '…'}`].filter(Boolean).join(' · ') || 'Todos os pacientes ativos';
}
const cmCanais = c => String(c || '').split(',').map(x => x === 'email' ? 'E-mail' : 'SMS').join(' + ');
async function cmCampanhas(body) {
  const rows = await GET('comercial/campanhas');
  const presets = `<div class="row cm-presets">${CM_PRESETS.map(([, l], n) => `<button type="button" data-preset="${n}">${l}</button>`).join('')}</div>`;
  body.innerHTML = !rows.length ? `<div class="card">${cmVazio('Ainda não enviou campanhas', 'Escolha a quem quer falar; vê a lista e a contagem antes de enviar, e depois quantos marcaram consulta.', presets)}</div>`
    : `<div class="card cm-card"><div class="small muted" style="margin-bottom:6px">Comece por um segmento:</div>${presets}</div>
      <div class="card cm-card">${table(rows, [
    { h: 'Data', cls: 'nowrap', f: k => fmtDate(k.criado_em) }, { h: 'Campanha', f: k => `<b>${esc(k.nome)}</b><div class="small muted">${esc(cmSegTxt(k.segmento))}</div>` },
    { h: 'Canal', cls: 'cm-nao-sm', f: k => cmCanais(k.canais) }, { h: 'Destinatários', cls: 'right cm-nao-sm', f: k => k.destinatarios },
    { h: 'Enviadas', cls: 'right', f: k => k.enviados + (k.preparados ? ` <span class="muted small">+${k.preparados} por enviar</span>` : '') },
    { h: 'Falhadas', cls: 'right', f: k => k.falhados ? `<span class="danger">${k.falhados}</span>` : '0' },
    { h: 'Marcaram em 30 dias', cls: 'right', f: k => `<span class="badge ${k.marcaram ? 'ok' : ''}">${k.marcaram}</span>` },
  ], { onClick: k => cmVerCampanha(k.id), caption: 'Campanhas enviadas' })}</div>`;
  $$('[data-preset]', body).forEach(b => b.onclick = () => cmNovaCampanha(Number(b.dataset.preset)));
}
async function cmVerCampanha(id) {
  const k = await GET('comercial/campanhas/' + id);
  modal({ title: k.nome, size: 'lg', semAlteracoes: true, body: `<p class="muted">${fmtDT(k.criado_em.replace(' ', 'T'))} · ${esc(cmSegTxt(k.segmento))} · ${cmCanais(k.canais)} · modelo «${esc(k.modelo_nome || '—')}»${k.user_nome ? ' · ' + esc(k.user_nome) : ''}</p>
    <div class="facts"><div class="fact"><div class="l">Enviadas</div><div class="v">${k.enviados}</div>${k.preparados ? `<div class="small">${k.preparados} preparadas, por enviar</div>` : ''}</div>
      <div class="fact"><div class="l">Falhadas</div><div class="v ${k.falhados ? 'danger' : ''}">${k.falhados}</div></div>
      <div class="fact"><div class="l">Ficaram de fora</div><div class="v">${k.excluidos || 0}</div><div class="small">sem consentimento ou contacto</div></div>
      <div class="fact"><div class="l">Marcaram em 30 dias</div><div class="v ok">${k.marcaram}</div><div class="small">de ${pl(k.destinatarios, 'pessoa')}</div></div></div>
    <div class="tbl-wrap" style="max-height:44vh">${table(k.lista, [{ h: 'Pessoa', f: d => d.paciente_id ? `<a href="#/paciente/${d.paciente_id}">${esc(d.nome)}</a>` : esc(d.nome) }, { h: 'Canal', f: d => d.canal === 'email' ? 'E-mail' : 'SMS' },
    { h: 'Destino', f: d => `<span class="num">${esc(d.destino)}</span>` }, { h: 'Estado', f: d => `<span class="st ${EST_MSG[d.estado] || ''}">${esc(d.estado)}</span>` },
    { h: 'Marcou consulta', f: d => d.marcou ? '<span class="badge ok">marcou</span>' : '' }], { empty: 'Sem destinatários' })}</div>`, buttons: [{ label: 'Fechar' }] });
}
async function cmNovaCampanha(preset) {
  const lk = L(), modelos = ativos(lk.sms_modelos);
  const [est, origens] = await Promise.all([GET('sms/estado').catch(() => ({ email: false, sms: false })), GET('comercial/origens')]);
  const p = preset == null ? null : CM_PRESETS[preset], s0 = p ? (typeof p[2] === 'function' ? p[2]() : p[2]) : {};
  const mdef = modelos.find(m => m.nome === (p?.[3] || 'Revisão anual')) || modelos[0];
  const hoje = new Date(), fora = new Set(); // fora: pessoas desmarcadas à mão na lista ("p12", "c3")
  let prev = null;
  modal({ title: 'Nova campanha', size: 'lg', semCtrlS: true, body: `<form class="form-grid">
      <div class="s4"><label class="f">1. A quem</label><div class="cm-seg" role="radiogroup" aria-label="Público">
        <label><input type="radio" name="publico" value="pacientes" ${s0.publico === 'contactos' ? '' : 'checked'}><span>Pacientes</span></label>
        <label><input type="radio" name="publico" value="contactos" ${s0.publico === 'contactos' ? 'checked' : ''}><span>Contactos do funil</span></label></div></div>
      <div class="s4 form-grid" data-pub="pacientes">
        ${fld('Sem consulta há (meses)', inp('sem_consulta_meses', s0.sem_consulta_meses, 'type="number" min="1" max="120" placeholder="—"'))}
        ${fld('Fizeram o tratamento', sel('servico_id', opts(lk.servicos, s0.servico_id, { empty: '—', only: x => x.ativo })))}
        ${fld('Médico', sel('medico_id', opts(lk.medicos, s0.medico_id, { empty: '—', only: x => x.ativo })), 's2')}
        ${fld('Aniversário — de', inp('aniversario_de', s0.aniversario_de, 'type="date"'))}${fld('até', inp('aniversario_ate', s0.aniversario_ate, 'type="date" aria-label="Aniversário até"'))}
        ${fld('Idade — de', inp('idade_min', '', 'type="number" min="0" max="120" placeholder="—"'))}${fld('até', inp('idade_max', '', 'type="number" min="0" max="120" placeholder="—" aria-label="Idade até"'))}
        <div class="s4">${chk('orcamento_aberto', s0.orcamento_aberto, 'Com orçamento em aberto')} ${chk('faltou', s0.faltou, 'Faltaram e não remarcaram')}</div>
      </div>
      <div class="s4 form-grid" data-pub="contactos">
        ${fld('Estado no funil', sel('estado', `<option value="">Em aberto</option>${optsArr(Object.entries(CM_ESTADOS).map(([e, [l]]) => [e, l]), s0.estado)}`), 's2')}
        ${fld('Como chegou', sel('origem', `<option value="">Qualquer origem</option>${optsArr(origens, s0.origem)}`), 's2')}
      </div>
      <div class="s4" id="cm-prev" aria-live="polite"></div>
      ${fld('2. Mensagem (modelo)', sel('modelo_id', opts(modelos, mdef?.id)), 's2')}
      <div class="s2"><label class="f">Enviar por</label><div style="padding-top:5px">${chk('c_sms', 1, 'SMS')} ${chk('c_email', 0, 'E-mail')}</div></div>
      <div class="s4 small" id="cm-sms-n" aria-live="polite"></div>
      ${fld('3. Nome da campanha', inp('nome', `${p ? p[1] : 'Campanha'} — ${MESES[hoje.getMonth()].toLowerCase()} ${hoje.getFullYear()}`, 'required maxlength="120"'), 's4')}
      <div class="s4 small muted">${est.sms ? 'SMS: envio ativo.' : 'SMS: sem fornecedor configurado — as mensagens ficam preparadas no histórico, não saem sozinhas.'} ${est.email ? 'E-mail: envio ativo.' : 'E-mail: não configurado.'}
        Os modelos editam-se em Configuração.</div>
    </form>`,
  onOpen: ctx => {
    const form = $('form', ctx.body), btn = $('footer button.primary', ctx.el);
    const ler = () => { const f = readForm(form); const { nome, modelo_id, c_sms, c_email, ...seg } = f;
      if (seg.publico === 'contactos') return { nome, modelo_id, canais: [c_sms && 'sms', c_email && 'email'].filter(Boolean), segmento: { publico: 'contactos', estado: seg.estado, origem: seg.origem } };
      delete seg.estado; delete seg.origem;
      return { nome, modelo_id: Number(modelo_id), canais: [c_sms && 'sms', c_email && 'email'].filter(Boolean), segmento: seg }; };
    form._ler = ler;
    let seq = 0;
    const atualizar = async () => {
      const my = ++seq, f = ler(), el = $('#cm-prev', form);
      $$('[data-pub]', form).forEach(e => { e.hidden = e.dataset.pub !== f.segmento.publico; });
      btn.disabled = true; prev = null;
      if (!f.canais.length) { el.innerHTML = '<div class="alert">Escolha SMS e/ou e-mail.</div>'; btn.textContent = 'Enviar'; return; }
      let r; try { r = await POST('comercial/campanhas/previsao', f); } catch (e) { if (my === seq) el.innerHTML = `<div class="alert danger">${esc(e.message)}</div>`; return; }
      if (my !== seq) return;
      prev = r;
      // tamanho do SMS, já com a ligação para deixar de receber que as campanhas levam no fim
      const t = r.sms;
      $('#cm-sms-n', form).innerHTML = !t ? '' : t.sem_endereco && t.envia ? '<div class="alert danger">Falta o Endereço público (Configuração › E-mail e SMS). Sem ele o SMS não levava a ligação para deixar de receber, por isso não é enviado.</div>'
        : `<span class="muted">SMS: <b class="num">${t.caracteres}</b> caracteres = <b class="num">${t.partes}</b> SMS por pessoa${t.sufixo ? ', já com a ligação «Sair» no fim' : ''}.${t.unicode ? ' Com acentos cada SMS leva 70 caracteres.' : ''}</span>`;
      el.innerHTML = `<div class="cm-prev-n" id="cm-prev-n"></div>
        ${r.total ? `<div class="tbl-wrap cm-prev-lista">${table(r.lista, [{ h: '', sr: 'Enviar', f: x => x.fora ? '' : `<input type="checkbox" data-fica="${x.tipo}${x.id}" ${fora.has(x.tipo + x.id) ? '' : 'checked'} aria-label="Enviar a ${esc(x.nome)}">` },
    { h: 'Pessoa', f: x => esc(x.nome) }, { h: 'Porquê', f: x => `<span class="small">${esc(x.info)}</span>` },
    { h: 'Recebe em', f: x => x.fora ? `<span class="badge">${esc(x.fora)} — fica de fora</span>` : `<span class="num">${esc(x.destino)}</span>` }], { rowCls: x => x.fora ? 'off' : '' })}</div>` : '<div class="empty">Ninguém corresponde a estes filtros. Alargue as datas ou tire um filtro.</div>'}`;
      contar();
    };
    // quantas pessoas recebem, depois de tirar as desmarcadas à mão
    const contar = () => {
      const r = prev; if (!r) return;
      const tiradas = r.lista.filter(x => !x.fora && fora.has(x.tipo + x.id)).length, n = r.enviaveis - tiradas;
      prev.n = n; prev.excluir = r.lista.filter(x => !x.fora && fora.has(x.tipo + x.id)).map(x => x.tipo + x.id);
      btn.disabled = !n || n > r.limite || !!(r.sms && r.sms.sem_endereco && r.sms.envia); btn.textContent = n ? `Enviar a ${n} pessoa${n > 1 ? 's' : ''}…` : 'Enviar';
      $('#cm-prev-n', form).innerHTML = `<b class="num">${n}</b> ${n === 1 ? 'pessoa vai receber' : 'pessoas vão receber'}
        ${tiradas ? `<span class="badge">${tiradas} desmarcada${tiradas > 1 ? 's' : ''}</span>` : ''}${r.sem_consentimento ? ` <span class="badge">${r.sem_consentimento} sem consentimento</span>` : ''}${r.sem_contacto ? ` <span class="badge">${r.sem_contacto} sem contacto</span>` : ''}
        ${n > r.limite ? `<div class="alert danger">O máximo por envio é ${r.limite}. Aperte os filtros e envie por partes.</div>` : ''}`;
    };
    form.addEventListener('change', e => { const k = e.target.dataset.fica; if (!k) return; e.stopImmediatePropagation(); fora[e.target.checked ? 'delete' : 'add'](k); contar(); });
    form.addEventListener('change', atualizar); form.addEventListener('input', debounce(e => { if (e.target.type === 'number') atualizar(); }, 350));
    atualizar();
  },
  buttons: [{ label: 'Cancelar' }, { label: 'Enviar', cls: 'primary', onClick: async ctx => {
    const f = $('form', ctx.body)._ler();
    if (!prev || !prev.n) throw new Error('Ninguém neste segmento pode receber a mensagem');
    if (!f.nome.trim()) throw new Error('Dê um nome à campanha');
    const n = prev.n;
    const escrito = await promptDlg('Confirmar envio', `Vai enviar ${cmCanais(f.canais.join(','))} a ${n} pessoa${n > 1 ? 's' : ''}. Para confirmar, escreva o número ${n}:`);
    if (escrito === null) return false;
    if (String(escrito).trim() !== String(n)) throw new Error(`Envio não confirmado: tinha de escrever ${n}`);
    const k = await POST('comercial/campanhas', { ...f, excluir: prev.excluir, confirmar: n });
    toast(`Campanha: ${pl(k.enviados, 'mensagem enviada', 'mensagens enviadas')}${k.preparados ? `, ${pl(k.preparados, 'preparada')}` : ''}${k.falhados ? `, ${pl(k.falhados, 'falhada')}` : ''}`);
    if (App.current === 'comercial') render();
    cmVerCampanha(k.id);
  } }] });
}

// ---------- Indicadores ----------
async function cmIndicadores(body) {
  const t = new Date(), ini = { mes: new Date(t.getFullYear(), t.getMonth(), 1), trimestre: new Date(t.getFullYear(), t.getMonth() - 2, 1), ano: new Date(t.getFullYear(), 0, 1) }[CM.periodo];
  const s = await GET(`comercial/indicadores?de=${isoDate(ini)}&ate=${isoDate()}`);
  const pc = v => v == null ? '—' : num(v, 1) + '%';
  const horas = h => h == null ? '—' : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${num(h, 1)} h` : `${num(h / 24, 1)} dias`;
  const max = Math.max(...s.funil.map(f => f.n), 1);
  $('#cm-head-per').innerHTML = `<div class="row"><span class="muted small cm-nao-sm">${fmtDate(s.de)} a ${fmtDate(s.ate)}</span><div class="cm-seg" role="radiogroup" aria-label="Período">${[['mes', 'Este mês'], ['trimestre', '3 meses'], ['ano', 'Este ano']].map(([k, l]) =>
    `<label><input type="radio" name="cm-per" value="${k}" ${CM.periodo === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></div>`;
  body.innerHTML = `<div class="facts">
      <div class="fact"><div class="l">Novos contactos</div><div class="v">${s.funil[0].n}</div><div class="small">${s.perdidos} perdido(s)</div></div>
      <div class="fact"><div class="l">Viraram pacientes</div><div class="v ok">${pc(s.conversao)}</div><div class="small">${s.funil[3].n} compareceram à consulta</div></div>
      <div class="fact"><div class="l">Tempo até à 1.ª resposta</div><div class="v">${horas(s.resposta_horas)}</div><div class="small ${s.sem_resposta ? 'danger' : ''}">${s.sem_resposta} ainda sem resposta</div></div>
      <div class="fact"><div class="l">Faltas</div><div class="v ${s.faltas.taxa > 10 ? 'danger' : ''}">${pc(s.faltas.taxa)}</div><div class="small">${s.faltas.faltas} em ${s.faltas.total} marcações</div></div>
      <div class="fact"><div class="l">Orçamentos aceites</div><div class="v">${pc(s.orcamentos.taxa)}</div><div class="small">${s.orcamentos.aceites} de ${s.orcamentos.total} · <span class="${s.orcamentos.em_aberto ? 'danger' : ''}">${eur(s.orcamentos.valor_aberto)} em aberto</span></div></div>
      <a class="fact" href="#/comercial/campanhas"><div class="l">Recuperados por campanhas</div><div class="v ok">${s.recuperados}</div><div class="small">${s.campanhas} campanha(s) no período</div></a>
    </div>
    <div class="grid g3">
      <div class="card"><h2 class="h-card">Funil: do contacto à consulta</h2>${s.funil[0].n ? `<div class="bars cm-bars">${s.funil.map(f => `<div class="bar"><div class="lbl">${esc(f.nome)}</div>
        <div class="track"><div class="fill" style="width:${(f.n / max) * 100}%"></div></div><div class="right"><b>${f.n}</b>${f.taxa == null ? '' : ` <span class="muted small">${pc(f.taxa)}</span>`}</div></div>`).join('')}</div>
        <div class="small muted" style="margin-top:6px">A percentagem é a passagem da etapa anterior.</div>` : '<div class="empty">Sem contactos novos no período</div>'}</div>
      <div class="card"><h2 class="h-card">De onde vêm os contactos</h2>${hbars(s.por_origem)}</div>
      <div class="card"><h2 class="h-card">Novos pacientes por mês</h2>${hbars(s.novos_pacientes.map(m => ({ nome: `${MESES[Number(m.mes.slice(5)) - 1]} ${m.mes.slice(0, 4)}`, n: m.n })))}</div>
    </div>`;
  $$('[name="cm-per"]').forEach(r => r.onchange = () => { CM.periodo = r.value; render(); });
}
