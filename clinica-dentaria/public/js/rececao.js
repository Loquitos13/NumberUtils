'use strict';
/* Receção: sala de espera (há quanto tempo cada pessoa espera), lista de saída ao concluir/cobrar, "ontem ficou por fazer",
   tarefas da equipa e o sinal de nota clínica em falta. Servidor: rececao.js (/api/rececao/…). */

const RC = { resumo: null, vistas: new Set() };
const rcGestao = () => ['admin', 'rececao'].includes(App.user?.perfil);
const rcMedico = () => App.user?.perfil === 'medico';
const rcPerfis = { rececao: 'Receção', medico: 'Médicos', assistente: 'Assistentes', admin: 'Administração' };
const rcHoraDe = s => String(s || '').slice(11, 16);
const rcData = s => new Date(String(s).replace(' ', 'T'));
const rcRefresh = () => { if (['agenda', 'inicio', 'paciente', 'tarefas'].includes(App.current)) render(); rcTopo(); };

// ---------- espera: minutos e cor ----------
// verde: ainda não chegou a hora marcada; âmbar: até 5 minutos depois da hora; vermelho: passou mais
function rcEspera(m, agora = new Date()) {
  const min = Math.max(0, Math.floor((agora - rcData(m.chegou_em)) / 60000)), atraso = (agora - rcData(m.inicio)) / 60000;
  return { min, cls: atraso < 0 ? 'verde' : atraso <= 5 ? 'ambar' : 'vermelho', txt: min < 1 ? 'chegou agora' : `espera há ${min} min` };
}
const rcEsperaHtml = m => { const e = rcEspera(m); return `<span class="rc-esp ${e.cls}" data-rc-chegou="${esc(m.chegou_em)}" data-rc-inicio="${esc(m.inicio)}" title="Chegou às ${rcHoraDe(m.chegou_em)} · marcada para as ${fmtTime(m.inicio)}">${e.txt}</span>`; };
const rcSemNota = '<span class="rc-semnota" title="Consulta concluída sem nota clínica">sem nota</span>';
// junto ao estado, nas listas (Início, agenda em lista)
function rcChip(m) {
  if (m.nao_atribuido) return '';
  if (m.fase === 'chegou' && m.chegou_em) return ' ' + rcEsperaHtml(m);
  if (m.fase === 'gabinete' && m.gabinete_em) return ` <span class="rc-fase" title="Chegou às ${rcHoraDe(m.chegou_em)} · entrou em gabinete às ${rcHoraDe(m.gabinete_em)}">entrou às ${rcHoraDe(m.gabinete_em)}</span>`;
  if (m.fase === 'a_sair') return ` <span class="rc-fase sair">a sair${m.saida_em ? ' · ' + rcHoraDe(m.saida_em) : ''}</span>`;
  if (m.sem_nota) return ' ' + rcSemNota;
  return '';
}
// dentro do bloco da marcação, na grelha da agenda
function rcEv(m) {
  if (m.nao_atribuido) return '';
  if (m.fase === 'chegou' && m.chegou_em) return ' · ' + rcEsperaHtml(m);
  if (m.fase === 'a_sair') return ' · <b>a sair</b>';
  if (m.sem_nota) return ` <span class="rc-ponto" title="Sem nota clínica"></span><span class="sr-only">sem nota clínica</span>`;
  return '';
}
// "Mais ⋯" de cada linha: dar a consulta por terminada (o paciente vai para a receção) e abrir a lista de saída
function rcAcoes(m) {
  if (m.nao_atribuido) return '';
  const hoje = String(m.inicio).slice(0, 10) === isoDate();
  return (m.fase === 'gabinete' ? `<button role="menuitem" data-rc-sair="${m.id}">Terminou: a sair</button>` : '')
    + (hoje && ['a_sair', 'concluida'].includes(m.fase) ? `<button role="menuitem" data-rc-saida="${m.id}">Lista de saída</button>` : '');
}
// os minutos andam sozinhos, sem redesenhar o ecrã
setInterval(() => {
  const agora = new Date();
  for (const el of $$('[data-rc-chegou]')) { const e = rcEspera({ chegou_em: el.dataset.rcChegou, inicio: el.dataset.rcInicio }, agora); el.textContent = e.txt; el.className = 'rc-esp ' + e.cls; }
}, 20000);

// ---------- topo: sala de espera e tarefas ----------
async function rcTopo() {
  const el = $('#rc-topo'); if (!el || !App.user || $('#app').classList.contains('hidden')) return;
  let r; try { r = await api('GET', 'rececao/resumo', undefined, { fica: true }); } catch { return; }
  if (!App.user) return;
  RC.resumo = r;
  const n = r.espera.length, pior = r.espera.map(m => rcEspera(m).cls), cls = pior.includes('vermelho') ? 'vermelho' : pior.includes('ambar') ? 'ambar' : n ? 'verde' : '';
  const t = r.tarefas, rot = rcMedico() ? 'À minha espera' : 'Sala de espera';
  el.innerHTML = `<button type="button" class="ghost rc-topo-b" id="rc-topo-espera" aria-label="${rot}: ${n}. Ver a lista">${rcMedico() ? '<span class="so-largo">À minha espera:</span><span class="so-estreito" aria-hidden="true">À espera:</span>' : '<span class="so-largo">Sala de espera:</span><span class="so-estreito" aria-hidden="true">Espera:</span>'} <b class="num rc-n ${cls}">${n}</b></button>
    <a class="btn ghost rc-topo-b" id="rc-topo-tarefas" href="#/tarefas" aria-label="Tarefas por fazer: ${t.abertas}${t.atrasadas ? `, ${t.atrasadas} atrasadas` : ''}">Tarefas: <b class="num rc-n ${t.atrasadas ? 'vermelho' : ''}">${t.abertas}</b></a>`;
  $('#rc-topo-espera').onclick = rcSala;
}
setInterval(() => { if (!document.hidden) rcTopo(); }, 60000);
// entrar na aplicação (ou voltar a ela) atualiza o topo; mudar o estado de uma marcação também
new MutationObserver(() => rcTopo()).observe($('#app'), { attributes: true, attributeFilter: ['class'] });
window.addEventListener('hashchange', () => setTimeout(rcTopo, 400));

// janela "Sala de espera": quem espera (e há quanto tempo), quem está em gabinete e quem vai a sair
function rcSala() {
  const est = n => L().estados.find(e => e.nome === n);
  const m = modal({ title: rcMedico() ? 'À minha espera' : 'Sala de espera', size: 'sm', semAlteracoes: true, body: '<div id="rc-sala"></div>', buttons: [{ label: 'Fechar' }] });
  const desenhar = async () => {
    let r; try { r = await api('GET', 'rececao/resumo', undefined, { fica: true }); } catch (e) { return toast(e.message, true); }
    RC.resumo = r;
    const box = $('#rc-sala', m.el); if (!box) return;
    const quem = x => `<span class="grow"><a href="#/paciente/${x.paciente_id}">${esc(x.paciente_nome)}</a><br><span class="muted small"><span class="num">${fmtTime(x.inicio)}</span>${rcMedico() ? (x.servico_nome ? ' · ' + esc(x.servico_nome) : '') : ' · ' + esc(x.medico_nome || '')}</span></span>`;
    const sec = (titulo, lista, f) => lista.length ? `<h3 class="rc-sec">${titulo} <span class="num muted">${lista.length}</span></h3><ul class="od-hist rc-lista">${lista.map(x => `<li>${quem(x)}${f(x)}</li>`).join('')}</ul>` : '';
    box.innerHTML = (sec('À espera', r.espera, x => `${rcEsperaHtml(x)} ${est('Em consulta') ? `<button class="sm" data-rc-chamar="${x.id}" aria-label="Chamar ${esc(x.paciente_nome)}">Chamar</button>` : ''}`)
      + sec('Em gabinete', r.gabinete, x => `<span class="muted small nowrap">desde as ${rcHoraDe(x.gabinete_em)}</span> <button class="sm" data-rc-sair="${x.id}" aria-label="${esc(x.paciente_nome)}: terminou, a sair">A sair</button>`)
      + sec('A sair', r.a_sair, x => `<span class="muted small nowrap">${x.saida_em ? 'desde as ' + rcHoraDe(x.saida_em) : ''}</span> <button class="sm" data-rc-saida="${x.id}">Lista de saída</button>`))
      || `<p class="muted">${rcMedico() ? 'Ninguém à sua espera.' : 'Ninguém na sala de espera.'} Quando a receção marca a chegada de um paciente, ele aparece aqui com o tempo de espera.</p>`;
    $$('[data-rc-chamar]', box).forEach(b => b.onclick = async () => {
      await act(() => PUT('marcacoes/' + b.dataset.rcChamar, { estado_id: est('Em consulta').id, forcar: true }), 'Em gabinete');
      desenhar(); rcRefresh();
    });
  };
  m.el.addEventListener('rc-mudou', desenhar);
  desenhar();
}
document.addEventListener('click', async e => {
  const s = e.target.closest?.('[data-rc-sair]'), l = e.target.closest?.('[data-rc-saida]');
  if (s) {
    try { await POST(`rececao/marcacoes/${s.dataset.rcSair}/sair`); toast('A sair: a receção já vê'); } catch (x) { return toast(x.message, true); }
    $$('.modal-bg').forEach(b => b.dispatchEvent(new Event('rc-mudou'))); rcRefresh();
  } else if (l) { e.preventDefault(); rcSaida(Number(l.dataset.rcSaida), { sempre: true }); }
});

// ---------- lista de saída ----------
// aparece sozinha quando uma consulta fica concluída ou cobrada (se houver alguma coisa por tratar) e à mão pelo "Mais ⋯" da linha.
// É um painel ao canto, não uma janela: não interrompe quem está a cobrar (o Enter seguinte não vai parar aqui) e fecha-se ao mudar de ecrã.
function rcFecharSaida() { const p = $('#rc-saida-painel'); if (p) p.remove(); }
window.addEventListener('hashchange', rcFecharSaida);
async function rcSaida(mid, { sempre = false } = {}) {
  let s; try { s = await api('GET', 'rececao/saida/' + mid, undefined, { fica: true }); } catch (e) { if (sempre) toast(e.message, true); return; }
  if (!s.linhas.length && !sempre) return;
  const pac = { id: s.paciente_id, nome: s.paciente_nome };
  rcFecharSaida();
  const el = document.createElement('section');
  el.id = 'rc-saida-painel'; el.className = 'rc-painel'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Lista de saída');
  el.innerHTML = `<header><h2 role="status">Antes de ${esc(s.paciente_nome.split(' ')[0])} sair</h2><button type="button" class="ghost icon" data-x aria-label="Fechar a lista de saída"><i data-ic="x"></i></button></header>
    <div id="rc-saida"></div><footer><a class="lnk" href="#/paciente/${s.paciente_id}">Abrir a ficha</a><button type="button" class="sm ghost" id="rc-saida-tarefa">Criar tarefa</button></footer>`;
  document.body.appendChild(el);
  const m = { el, close: () => { rcFecharSaida(); rcRefresh(); } };
  $('[data-x]', el).onclick = m.close;
  $('#rc-saida-tarefa', el).onclick = () => rcTarefa({ paciente: pac, marcacao_id: mid });
  el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); m.close(); } });
  const reler = async () => { try { s = await api('GET', 'rececao/saida/' + mid, undefined, { fica: true }); desenhar(); rcRefresh(); } catch (e) { toast(e.message, true); } };
  const TXT = {
    proxima: () => ['Não tem próxima consulta marcada', 'Marcar'],
    cobrar: l => [`Falta cobrar${l.valor ? ' ' + eur(l.valor) : ' a consulta'}`, 'Cobrar'],
    contactos: l => [`Falta ${l.falta.map(k => k === 'email' ? 'o e-mail' : 'o telemóvel').join(' e ')}`, 'Guardar'],
    nota: () => ['Falta a nota clínica', rcMedico() ? 'Escrever' : 'Pedir ao médico'],
  };
  function desenhar() {
    const box = $('#rc-saida', m.el); if (!box) return;
    box.innerHTML = s.linhas.length ? `<ul class="rc-saida">${s.linhas.map(l => { const [t, acao] = TXT[l.tipo](l); return `<li data-linha="${l.tipo}"><span class="rc-saida-t">${esc(t)}</span>
        ${l.tipo === 'contactos' ? `<span class="rc-saida-campos">${l.falta.includes('telemovel') ? '<input name="telemovel" inputmode="tel" autocomplete="off" placeholder="Telemóvel" aria-label="Telemóvel">' : ''}${l.falta.includes('email') ? '<input name="email" type="email" autocomplete="off" placeholder="E-mail" aria-label="E-mail">' : ''}</span>` : ''}
        <span class="rc-saida-b"><button class="sm" data-fazer>${acao}</button><button class="sm ghost" data-dispensar aria-label="Dispensar: ${esc(t)}">Dispensar</button></span></li>`; }).join('')}</ul>`
      : '<p class="rc-tudo">Tudo tratado. Pode sair.</p>';
    if (!s.linhas.length && !sempre) setTimeout(() => { if (el.isConnected && !s.linhas.length) m.close(); }, 4000); // a que abriu sozinha fecha-se sozinha
    $$('[data-dispensar]', box).forEach(b => b.onclick = async () => {
      try { s = await POST(`rececao/saida/${mid}/dispensar`, { linha: b.closest('li').dataset.linha }); desenhar(); } catch (e) { toast(e.message, true); }
    });
    $$('[data-fazer]', box).forEach(b => b.onclick = async () => {
      const li = b.closest('li'), tipo = li.dataset.linha;
      if (tipo === 'proxima') openMarcacao({ paciente: pac, medico_id: s.medico_id, onSaved: reler });
      else if (tipo === 'cobrar') cobrarConsulta(mid, { onDone: reler });
      else if (tipo === 'contactos') {
        const o = {}; for (const i of $$('input', li)) if (i.value.trim()) o[i.name] = i.value.trim();
        if (!Object.keys(o).length) { $('input', li).focus(); return toast('Escreva o contacto, ou dispense a linha', true); }
        if (o.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)) { $('input[name=email]', li).focus(); return toast('E-mail inválido', true); }
        if (o.telemovel && !/^\+?[\d ]{9,16}$/.test(o.telemovel)) { $('input[name=telemovel]', li).focus(); return toast('Telemóvel inválido', true); }
        try { await PUT('t/pacientes/' + s.paciente_id, o); toast('Contactos guardados'); reler(); } catch (e) { toast(e.message, true); }
      } else if (tipo === 'nota') {
        if (rcMedico()) { m.close(); go('#/consulta/' + mid); return; }
        // tarefa para o médico da consulta (para a pessoa, se tiver utilizador; senão para o perfil)
        try {
          const eq = await api('GET', 'rececao/equipa', undefined, { fica: true }), u = eq.find(x => x.perfil === 'medico' && x.medico_id === s.medico_id);
          await POST('rececao/tarefas', { texto: `Escrever a nota clínica da consulta de ${fmtDate(s.inicio)}`, para: u ? 'user:' + u.id : 'perfil:medico', marcacao_id: mid, paciente_id: s.paciente_id, limite: isoDate() });
          s = await POST(`rececao/saida/${mid}/dispensar`, { linha: 'nota' }); desenhar(); toast('Tarefa criada para o médico'); rcTopo();
        } catch (e) { toast(e.message, true); }
      }
    });
  }
  desenhar();
}
// uma consulta acabou de ficar concluída ou cobrada: espera que as janelas da cobrança fechem e mostra a lista (uma vez por consulta)
document.addEventListener('rc-api', e => {
  const { metodo, url, corpo, res } = e.detail;
  const cobrou = metodo === 'POST' && url.match(/^consultas\/(\d+)\/cobrar$/);
  const concluiu = metodo === 'PUT' && corpo && corpo.estado_id && res && res.estado_categoria === 'REALIZADAS' && url.match(/^marcacoes\/(\d+)$/);
  if (metodo !== 'GET' && /^(marcacoes|consultas)\//.test(url)) setTimeout(rcTopo, 300);
  const mid = Number((cobrou || concluiu || [])[1]);
  if (!mid || RC.vistas.has(mid)) return;
  RC.vistas.add(mid);
  let n = 0; const t = setInterval(() => {
    if ($('.modal-bg') && ++n < 240) return;
    clearInterval(t); if (n < 240 && App.user) rcSaida(mid);
  }, 250);
});

// ---------- tarefas ----------
const rcPara = t => t.para_nome || rcPerfis[t.para_perfil] || 'toda a equipa';
const rcAtrasada = t => !t.feita_em && t.limite && t.limite < isoDate();
const rcLimite = t => !t.limite ? '' : `<span class="num ${rcAtrasada(t) ? 'danger' : 'muted'}">${rcAtrasada(t) ? 'atrasada · ' : t.limite === isoDate() ? 'hoje · ' : ''}${fmtDate(t.limite)}</span>`;
// uma linha de tarefa: caixa para a dar por feita, o texto, para quem, até quando e o paciente
function rcTarefaLi(t, { curta = false } = {}) {
  const sub = [curta ? '' : `para ${esc(rcPara(t))}`, rcLimite(t), t.paciente_id ? `<a href="#/paciente/${t.paciente_id}">${esc(t.paciente_nome)}</a>` : '', curta || !t.criado_nome ? '' : `<span class="muted">de ${esc(t.criado_nome)}</span>`].filter(Boolean).join(' · ');
  return `<li class="${t.feita_em ? 'feita' : ''}" data-tarefa="${t.id}"><label class="rc-t-ok" title="${t.feita_em ? 'Voltar a pôr por fazer' : 'Marcar como feita'}"><input type="checkbox" ${t.feita_em ? 'checked' : ''} aria-label="${t.feita_em ? 'Feita' : 'Marcar como feita'}: ${esc(t.texto)}"></label>
    <span class="grow"><span class="rc-t-txt">${esc(t.texto)}</span>${sub ? `<br><span class="small muted">${sub}</span>` : ''}</span>
    ${curta ? '' : `<details class="mais"><summary class="btn sm" aria-label="Mais ações: ${esc(t.texto)}">Mais ⋯</summary><div class="mais-menu" role="menu"><button role="menuitem" data-t-editar>Editar</button><button role="menuitem" data-t-apagar>Apagar</button></div></details>`}</li>`;
}
function rcBindTarefas(root, lista, depois) {
  $$('[data-tarefa]', root).forEach(li => {
    const t = lista.find(x => x.id === Number(li.dataset.tarefa));
    $('input[type=checkbox]', li).onchange = async ev => {
      try { await PUT('rececao/tarefas/' + t.id, { feita: ev.target.checked }); toast(ev.target.checked ? 'Tarefa feita' : 'Tarefa por fazer'); depois(); rcTopo(); }
      catch (x) { ev.target.checked = !ev.target.checked; toast(x.message, true); }
    };
    const ed = $('[data-t-editar]', li), ap = $('[data-t-apagar]', li);
    if (ed) ed.onclick = () => rcTarefa({ tarefa: t, depois });
    if (ap) ap.onclick = async () => {
      if (!(await confirmDlg(`Apagar a tarefa "${t.texto}"?`, 'Apagar', true))) return;
      try { await DEL('rececao/tarefas/' + t.id); toast('Tarefa apagada'); depois(); rcTopo(); } catch (x) { toast(x.message, true); }
    };
  });
}
// criar ou editar uma tarefa: texto, para quem (pessoa, perfil ou toda a equipa), data-limite e paciente (os dois últimos são opcionais)
async function rcTarefa({ tarefa = null, paciente = null, marcacao_id = null, texto = '', para = '', depois = rcRefresh } = {}) {
  let eq = []; try { eq = await api('GET', 'rececao/equipa', undefined, { fica: true }); } catch { /* fica só com os perfis */ }
  const t = tarefa || {}, pac = tarefa ? (t.paciente_id ? { id: t.paciente_id, nome: t.paciente_nome } : null) : paciente;
  const atual = tarefa ? (t.para_user_id ? 'user:' + t.para_user_id : t.para_perfil ? 'perfil:' + t.para_perfil : '') : para;
  const opcoes = `<option value="">Toda a equipa</option><optgroup label="Um perfil">${optsArr(Object.entries(rcPerfis).map(([k, v]) => ['perfil:' + k, v]), atual)}</optgroup>
    <optgroup label="Uma pessoa">${optsArr(eq.map(u => ['user:' + u.id, u.nome]), atual)}</optgroup>`;
  modal({ title: tarefa ? 'Editar tarefa' : 'Nova tarefa', size: 'sm', body: `<form class="rc-tarefa-form">
      ${fld('O que é para fazer *', txt('texto', tarefa ? t.texto : texto, 'rows="3" maxlength="500" required autofocus'))}
      ${fld('Para quem', sel('para', opcoes))}
      ${fld('Data-limite (opcional)', inp('limite', t.limite || '', 'type="date"'))}
      ${pacField('paciente_id', pac?.id, pac?.nome, 'Paciente (opcional)')}</form>`,
  onOpen: c => bindPacField(c.body, 'paciente_id'),
  buttons: [{ label: 'Cancelar' }, { label: tarefa ? 'Guardar' : 'Criar tarefa', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.texto.trim()) throw new Error('Escreva o que é para fazer');
    const corpo = { texto: f.texto, para: f.para, limite: f.limite || null, paciente_id: Number(f.paciente_id) || null };
    if (tarefa) await PUT('rececao/tarefas/' + t.id, corpo); else await POST('rececao/tarefas', { ...corpo, marcacao_id });
    toast(tarefa ? 'Tarefa guardada' : 'Tarefa criada'); depois(); rcTopo();
  } }] });
}

route('tarefas', async (view, [sub = 'abertas']) => {
  if (!['abertas', 'feitas'].includes(sub)) sub = 'abertas';
  const lista = await GET('rececao/tarefas?estado=' + sub);
  const atras = lista.filter(rcAtrasada).length;
  view.innerHTML = `<div class="page-head"><h1>Tarefas</h1><span class="muted">${sub === 'abertas' ? (lista.length ? `${pl(lista.length, 'por fazer', 'por fazer')}${atras ? ` · <span class="danger">${pl(atras, 'atrasada')}</span>` : ''}` : '') : 'as últimas feitas'}</span>
      <div class="spacer"></div><button class="primary" id="rc-t-nova">Nova tarefa</button></div>
    <div class="subnav">${[['abertas', 'Por fazer'], ['feitas', 'Feitas']].map(([k, l]) => `<button class="${k === sub ? 'active' : ''}" ${k === sub ? 'aria-current="page"' : ''} data-s="${k}">${l}</button>`).join('')}</div>
    ${lista.length ? `<ul class="rc-tarefas">${lista.map(t => rcTarefaLi(t)).join('')}</ul>`
    : `<p class="muted rc-vazio">${sub === 'abertas' ? 'Não há tarefas por fazer. Uma tarefa é um recado para si, para um colega ou para a receção: "ligar ao laboratório", "pedir exame ao paciente". Pode criá-las aqui, na ficha do paciente ou na lista de saída da consulta.' : 'Ainda não há tarefas feitas.'}</p>`}`;
  $$('.subnav button', view).forEach(b => b.onclick = () => go('#/tarefas/' + b.dataset.s));
  $('#rc-t-nova').onclick = () => rcTarefa();
  rcBindTarefas(view, lista, render);
});

// ---------- Início: "ontem ficou por fazer" e as minhas tarefas ----------
const RC_ONTEM = {
  sem_proxima: ['sem próxima marcação', 'Atendidos sem próxima marcação'], sem_nota: ['sem nota clínica', 'Consultas sem nota clínica'],
  por_cobrar: ['por cobrar', 'Consultas por cobrar'], orcamentos: ['orçamento aceite sem marcação', 'Orçamentos aceites sem marcação', 'orçamentos aceites sem marcação'],
};
async function rcInicio(view) {
  const grid = $('.inicio-grid', view); if (!grid) return;
  const [o, tarefas] = await Promise.all([rcGestao() ? GET('rececao/ontem').catch(() => null) : null, GET('rececao/tarefas').catch(() => [])]);
  if (o) {
    const com = Object.keys(RC_ONTEM).filter(k => o[k].length);
    if (com.length) {
      const quando = !o.dia || o.ontem ? 'Ontem' : `${dataLonga(o.dia).split(',')[0]} (${fmtDate(o.dia).slice(0, 5)})`;
      const el = document.createElement('section');
      el.className = 'rc-ontem'; el.id = 'rc-ontem';
      el.innerHTML = `<h2 class="h-card">${quando} ficou por fazer</h2><div class="rc-ontem-l">${com.map(k => `<button type="button" class="ghost" data-rc-ontem="${k}"><b class="num">${o[k].length}</b> ${o[k].length === 1 ? RC_ONTEM[k][0] : RC_ONTEM[k][2] || RC_ONTEM[k][0]}</button>`).join('')}</div>`;
      grid.before(el);
      $$('[data-rc-ontem]', el).forEach(b => b.onclick = () => rcOntemLista(b.dataset.rcOntem, o));
    }
  }
  const lado = $('.in-lado', view);
  if (lado) {
    const el = document.createElement('div');
    el.className = 'card'; el.id = 'in-tarefas';
    const atras = tarefas.filter(rcAtrasada).length;
    el.innerHTML = `<div class="row between"><h3>Tarefas${tarefas.length ? ` <span class="badge n ${atras ? 'danger' : ''}">${tarefas.length}</span>` : ''}</h3><button type="button" class="ghost sm" id="rc-in-nova">Nova tarefa</button></div>
      ${tarefas.length ? `<ul class="rc-tarefas curta">${tarefas.slice(0, 5).map(t => rcTarefaLi(t, { curta: true })).join('')}</ul>${tarefas.length > 5 ? `<div style="margin-top:6px"><a class="lnk" href="#/tarefas">Ver todas (${tarefas.length})</a></div>` : ''}`
      : '<div class="muted">Sem tarefas por fazer. Deixe aqui recados para si ou para a equipa.</div>'}`;
    const cobrar = $('#in-cobrar', lado); cobrar ? cobrar.after(el) : lado.prepend(el);
    $('#rc-in-nova', el).onclick = () => rcTarefa();
    rcBindTarefas(el, tarefas, render);
  }
}
// a lista por trás de cada número: o paciente, o que falta e a ação que o resolve (ou uma tarefa para alguém)
function rcOntemLista(k, o) {
  const m = modal({ title: RC_ONTEM[k][1], semAlteracoes: true, body: '<div id="rc-ontem-lista"></div>', buttons: [{ label: 'Fechar' }], onClose: () => { if (App.current === 'inicio') render(); } });
  let rows = o[k].slice();
  const desenhar = () => {
    const box = $('#rc-ontem-lista', m.el); if (!box) return;
    box.innerHTML = rows.length ? `<ul class="od-hist rc-lista">${rows.map((x, i) => `<li data-i="${i}"><span class="grow"><a href="#/paciente/${x.paciente_id}">${esc(x.paciente_nome)}</a>${x.telemovel ? ` <span class="num muted">${esc(x.telemovel)}</span>` : ''}<br>
        <span class="muted small">${k === 'orcamentos' ? `${esc(x.numero || 'Orçamento')} de ${fmtDate(x.data)} · ${eur(x.total)}` : `${fmtTime(x.inicio)} · ${esc(x.medico_nome || '')}${k === 'por_cobrar' && x.valor ? ' · ' + eur(x.valor) : ''}`}</span></span>
        <span class="rc-lista-b">${k === 'por_cobrar' ? `<button class="sm" data-fazer>Cobrar</button>` : k === 'sem_nota' ? `<a class="btn sm" href="#/consulta/${x.marcacao_id}">Abrir consulta</a>` : '<button class="sm" data-fazer>Marcar</button>'}
          <button class="sm ghost" data-tarefa-nova>Criar tarefa</button>${k === 'sem_proxima' || k === 'sem_nota' ? '<button class="sm ghost" data-dispensar>Dispensar</button>' : ''}</span></li>`).join('')}</ul>` : '<p class="rc-tudo">Tudo tratado.</p>';
    $$('li', box).forEach(li => {
      const x = rows[Number(li.dataset.i)], pac = { id: x.paciente_id, nome: x.paciente_nome }, feito = () => { rows = rows.filter(r => r !== x); desenhar(); };
      const f = $('[data-fazer]', li), d = $('[data-dispensar]', li);
      if (f) f.onclick = () => k === 'por_cobrar' ? cobrarConsulta(x.marcacao_id, { onDone: feito }) : openMarcacao({ paciente: pac, medico_id: x.medico_id, onSaved: feito });
      if (d) d.onclick = async () => { try { await POST(`rececao/saida/${x.marcacao_id}/dispensar`, { linha: k === 'sem_nota' ? 'nota' : 'proxima' }); feito(); } catch (e) { toast(e.message, true); } };
      $('[data-tarefa-nova]', li).onclick = () => rcTarefa({ paciente: pac, marcacao_id: x.marcacao_id || null, depois: rcTopo,
        texto: { sem_proxima: 'Ligar para marcar a próxima consulta', sem_nota: `Escrever a nota clínica da consulta de ${fmtDate(o.dia)}`, por_cobrar: `Cobrar a consulta de ${fmtDate(o.dia)}`, orcamentos: 'Ligar para marcar o início do tratamento do orçamento aceite' }[k],
        para: k === 'sem_nota' ? 'perfil:medico' : 'perfil:rececao' });
    });
  };
  desenhar();
}

// ---------- ganchos nos ecrãs que já existem (sem mexer neles) ----------
{
  const inicio = App.routes.inicio;
  route('inicio', async (view, p) => { await inicio(view, p); await rcInicio(view); });
  // ficha do paciente: "Criar tarefa" no "Mais ⋯" e as tarefas por fazer desse paciente por baixo dos avisos
  const ficha = App.routes.paciente;
  route('paciente', async (view, p) => {
    await ficha(view, p);
    const menu = $('.ficha-lado .mais-menu', view), nome = $('.ficha-quem h1', view), id = Number(p[0]);
    if (!menu || !id) return;
    const pac = { id, nome: nome ? [...nome.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() : '' };
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem'); b.id = 'pf-tarefa'; b.textContent = 'Criar tarefa';
    b.onclick = () => rcTarefa({ paciente: pac });
    menu.prepend(b);
    const avisos = $('.ficha-avisos', view); if (!avisos) return;
    const lista = await GET('rececao/tarefas?paciente_id=' + id).catch(() => []);
    if (!lista.length || !avisos.isConnected) return;
    const el = document.createElement('div');
    el.className = 'rc-ficha-tarefas'; el.id = 'pf-tarefas';
    el.innerHTML = `<span class="muted">${lista.length === 1 ? 'Tarefa por fazer' : 'Tarefas por fazer'}</span><ul class="rc-tarefas curta">${lista.slice(0, 3).map(t => rcTarefaLi({ ...t, paciente_id: null }, { curta: true })).join('')}</ul>${lista.length > 3 ? `<a class="lnk" href="#/tarefas">Ver todas (${lista.length})</a>` : ''}`;
    avisos.append(el);
    rcBindTarefas(el, lista, render);
  });
}
