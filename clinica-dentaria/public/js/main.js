'use strict';
/* Arranque, menu, login e atalhos globais */
const NAV = [
  ['inicio', 'home', 'Início'], ['agenda', 'calendar', 'Agenda'], ['pacientes', 'users', 'Pacientes'], ['comercial', 'funnel', 'Comercial', ['admin', 'rececao']], ['faturacao', 'receipt', 'Faturação'],
  ['proteses', 'tooth', 'Próteses'], ['stocks', 'box', 'Stocks'], ['qualidade', 'list', 'Qualidade'], ['listagens', 'chart', 'Relatórios'],
  'sep', ['config', 'settings', 'Configuração'],
];

async function startApp() {
  Aparencia.entrou();
  if (App.user.trocar_pw) {
    $('#login').classList.add('hidden'); $('#app').classList.add('hidden'); $('#trocar').classList.remove('hidden');
    $('#trocar-pw input[name=atual]').focus(); return;
  }
  $('#trocar').classList.add('hidden');
  await refreshLookups();
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#user-name').textContent = `${App.user.nome} (${{ admin: 'Admin', medico: 'Médico', rececao: 'Receção', assistente: 'Assistente' }[App.user.perfil] || App.user.perfil})`;
  $('#side-clinica').textContent = 'Gestão clínica';
  document.title = `${L().config.clinica_nome || 'Clínica'}: Gestão`;
  // 4.º elemento: perfis que veem a entrada
  $('#nav').innerHTML = NAV.filter(n => n === 'sep' || !n[3] || n[3].includes(App.user.perfil)).map(n => n === 'sep' ? '<div class="sep"></div>' : `<a href="#/${n[0]}" data-r="${n[0]}" title="${n[2]}"><span class="ico"><i data-ic="${n[1]}"></i></span><span class="lbl">${n[2]}</span></a>`).join('');
  comercialContador(); // n.º de seguimentos por fazer, no item Comercial
  render();
}

function showLoginScreen() { showLogin(); $('#login-form input[name=login]').focus(); }

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = readForm(e.target);
  $('#login-err').classList.add('hidden');
  try {
    App.user = await api('POST', 'login', { login: f.login, password: f.password, ...(f.codigo && { codigo: f.codigo }) });
    e.target.reset(); $('#lg-2p').classList.add('hidden'); sgEntrou();
    await startApp();
  } catch (err) {
    if (err.codigo === 'dois_passos') { const c = $('#lg-2p'), nova = c.classList.contains('hidden'); c.classList.remove('hidden'); $('input', c).value = ''; $('input', c).focus(); if (nova) return; }
    $('#login-err').textContent = err.message; $('#login-err').classList.remove('hidden'); }
});
$('#trocar-pw').addEventListener('submit', async e => {
  e.preventDefault();
  const f = readForm(e.target); const err = $('#trocar-err'); err.classList.add('hidden');
  try {
    if (f.nova !== f.nova2) throw new Error('As palavras-passe não coincidem');
    await POST('password', f); e.target.reset();
    App.user = await GET('me'); await startApp(); toast('Palavra-passe definida');
  } catch (x) { err.textContent = x.message; err.classList.remove('hidden'); }
});
$('#btn-logout').onclick = async () => { await POST('logout').catch(() => {}); App.user = null; showLoginScreen(); };
$('#btn-pass').onclick = () => modal({ title: 'Palavra-passe e dois passos', size: 'sm', body: `<form>
    ${fld('Palavra-passe atual', inp('atual', '', 'type="password"'))}${fld('Nova palavra-passe', inp('nova', '', 'type="password"'))}${fld('Repetir nova', inp('nova2', '', 'type="password"'))}
    <p class="muted" style="margin-top:14px">Verificação em dois passos: ${App.user.dois_passos ? 'ligada' : 'desligada'}. <button type="button" class="sm" id="ps-2p">${App.user.dois_passos ? 'Desligar' : 'Ligar'}</button></p></form>`,
  onOpen: c => { $('#ps-2p', c.body).onclick = () => { c.close(); doisPassosModal(); }; },
  buttons: [{ label: 'Cancelar' }, { label: 'Alterar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body)); if (f.nova !== f.nova2) throw new Error('As palavras-passe não coincidem');
    await POST('password', f); toast('Palavra-passe alterada');
  } }] });
// Nova marcação (barra de topo e Alt+N): na ficha ou na consulta já vem com o paciente aberto
// (sem act(): desativar o botão tirava-lhe o foco e o modal não o devolvia ao fechar)
let abrindoMarc = false;
async function novaMarcacao() {
  if (abrindoMarc) return; abrindoMarc = true; // duplo clique / Alt+N repetido não abre dois modais
  try {
    const [r, id] = location.hash.replace(/^#\/?/, '').split('/');
    let paciente;
    try {
      if (r === 'paciente' && id) { const p = await GET(`pacientes/${id}/resumo`); paciente = { id: p.id, nome: p.nome }; }
      else if (r === 'consulta' && id) { const m = await GET('marcacoes/' + id); paciente = { id: m.paciente_id, nome: m.paciente_nome }; }
    } catch { /* sem paciente: abre em branco */ }
    await openMarcacao({ paciente });
  } catch (x) { toast(x.message, true); }
  finally { abrindoMarc = false; }
}
$('#btn-new-marc').onclick = novaMarcacao;
$('#btn-new-pac').onclick = () => editPaciente(null, p => go('#/paciente/' + p.id));
// ecrã estreito: o texto de exemplo cabe na caixa (e não há Ctrl+K num telemóvel)
{ const mq = Aparencia.media('(max-width: 600px)'), ph = () => { $('#global-search').placeholder = mq.matches ? 'Pesquisar…' : 'Pesquisar paciente… (Ctrl+K)'; }; mq.addEventListener('change', ph); ph(); }
patientPicker($('#global-search'), p => { $('#global-search').value = ''; go('#/paciente/' + p.id); });
const visivel = el => el && el.getClientRects().length && !el.disabled && !el.matches('.danger'); // Ctrl+S nunca carrega num botão de apagar
// botão de guardar: o principal do modal de cima, ou o [data-save] / "Guardar…" principal da página
function botaoGuardar() {
  const m = $$('.modal-bg').pop();
  if (m) return 'semCtrlS' in m.dataset ? null : [...$$('[data-save]', m), ...$$('footer button.primary', m).reverse()].find(visivel);
  const view = $('#view'), form = document.activeElement && document.activeElement.closest('#view form');
  return [...$$('[data-save]', view), ...(form ? $$('button.primary', form) : []),
    ...$$('button.primary', view).filter(b => /^guardar/i.test(b.textContent.trim()))].find(visivel);
}
document.addEventListener('keydown', e => {
  if ($('#app').classList.contains('hidden')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#global-search').focus(); }
  else if (e.altKey && !mod && e.code === 'KeyN') { e.preventDefault(); if (!$('.modal-bg')) novaMarcacao(); }
  else if (mod && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    const b = botaoGuardar(); if (!b) return;
    const a = document.activeElement;
    if (a && a.matches('input, select, textarea')) a.blur(); // dispara o change do campo que está a ser editado
    b.click();
    // modal ainda aberto (erro): o foco volta ao campo onde estava, salvo se foi para um campo inválido
    if (b._p && a) b._p.then(() => { const f = document.activeElement; if (a.isConnected && (!f || f === b || f === document.body)) a.focus(); });
  }
});

(async () => {
  try { App.user = await GET('me'); await startApp(); }
  catch { showLoginScreen(); }
})();
