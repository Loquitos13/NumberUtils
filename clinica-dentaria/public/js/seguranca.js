'use strict';
/* Segurança: Configuração › Segurança (rede da clínica/VPN, cifra, fecho por inatividade, quem abriu cada ficha) e verificação em dois passos */
const SG_TEMPOS = [[0, 'Nunca'], [5, '5 minutos'], [10, '10 minutos'], [15, '15 minutos'], [30, '30 minutos'], [60, '1 hora']];

async function segurancaConfig(body) {
  if (App.user.perfil !== 'admin') { body.innerHTML = '<div class="empty">Sem permissão</div>'; return; }
  const s = await GET('seguranca'), r = s.rede, c = s.cifra, est = (ok, sim, nao) => `<span class="badge ${ok ? 'info' : 'danger'}">${ok ? sim : nao}</span>`;
  const cifra = !c.ativa ? ['Dados dos pacientes por cifrar', 'Falta a chave: defina a variável <code>SEGREDO_APP</code> no alojamento, com 32 ou mais caracteres aleatórios, e volte a instalar. Guarde uma cópia da chave fora da aplicação: sem ela os dados não se recuperam.']
    : c.por_cifrar ? ['Dados dos pacientes por cifrar', `Há ${pl(c.por_cifrar, 'registo antigo', 'registos antigos')} por cifrar. Fica feito durante a noite, ou agora.`]
      : ['Dados dos pacientes cifrados', `Notas, anamnese, morada, n.º de utente, consentimentos, RX e fotografias. ${c.origem === 'ficheiro' ? 'A chave está neste computador, no ficheiro <code>segredo-app.key</code> da pasta de dados, e vai dentro da cópia de segurança.' : 'A chave é a variável <code>SEGREDO_APP</code> do alojamento. Não vai na cópia de segurança: guarde-a à parte.'}`];
  const linhas = [
    [c.ativa && !c.por_cifrar, ...cifra, c.ativa && c.por_cifrar ? '<button class="sm" id="sg-cifrar">Cifrar agora</button>' : ''],
    [s.rls.ativo, 'Regras de acesso na base de dados (RLS)', s.rls.ativo ? 'Ligadas em todas as tabelas. Um médico só lê os seus pacientes e uma conta da Área do paciente só lê a sua família, também na base de dados.' : `Só em parte: ${esc(s.rls.motivo || 'motivo desconhecido')}. As regras da aplicação continuam a valer.`, ''],
    [s.https, 'Ligação cifrada (HTTPS)', s.https ? 'O que passa entre este aparelho e a aplicação vai cifrado.' : 'Esta ligação não está cifrada. Na rede da clínica, instale um certificado (o README explica como).', ''],
    [!s.utilizadores.admins_sem, 'Verificação em dois passos', `${s.utilizadores.com} de ${pl(s.utilizadores.total, 'utilizador', 'utilizadores')} com ela ligada.${s.utilizadores.admins_sem ? ` ${s.utilizadores.admins_sem === 1 ? 'Falta 1 administrador.' : `Faltam ${s.utilizadores.admins_sem} administradores.`}` : ''}`, App.user.dois_passos ? '' : '<button class="sm" id="sg-2p">Ligar na minha conta</button>'],
  ];
  body.innerHTML = `<h2 class="h-card">Estado</h2>
    <div class="sg-est">${linhas.map(([ok, t, d, b]) => `<div class="sg-lin"><div class="sg-b">${est(ok, 'Feito', 'Por fazer')}</div><div><b>${t}</b><div class="muted">${d}</div></div><div>${b}</div></div>`).join('')}</div>
    <h2 class="h-card" style="margin-top:26px">Acesso só pela rede da clínica ou VPN</h2>
    ${r.livre ? '<div class="alert danger">A restrição está suspensa pelo alojamento (REDE_LIVRE=1).</div>' : ''}
    ${r.fixa ? '<div class="alert">A lista está fixada pelo alojamento (REDE_PERMITIDA) e só se muda lá.</div>' : ''}
    <form id="sg-rede" class="sg-rede">${chk('ativa', r.ativa, 'Só aceitar entradas dos endereços desta lista')}
      ${fld('Endereços autorizados, um por linha', `<textarea name="lista" rows="5" spellcheck="false" ${r.fixa ? 'readonly' : ''} placeholder="203.0.113.7 # clínica&#10;10.8.0.0/24 # VPN">${esc(r.lista)}</textarea>`)}
      <p>Este aparelho entra pelo endereço <b>${esc(r.meu_ip)}</b>${r.local ? ' (é o próprio servidor, que entra sempre)' : ''}. ${r.fixa || r.local ? '' : '<button type="button" class="sm" id="sg-meu">Acrescentar este</button>'}</p>
      <p class="muted small">${r.alojado ? 'A aplicação está na internet: vê o endereço público da clínica ou o de saída da VPN, e não os endereços internos (192.168…). Peça ao operador um IP fixo; se o endereço mudar, deixam todos de entrar.' : 'A aplicação está na rede da clínica: use a gama da rede (por exemplo 192.168.1.0/24) e a da VPN.'}
        A Área do paciente e as ligações das mensagens continuam abertas aos pacientes. Se ficar sem acesso, defina <code>REDE_LIVRE=1</code> no alojamento.</p>
      ${r.fixa ? '' : '<button class="primary">Guardar acesso por rede</button>'}</form>
    <h2 class="h-card" style="margin-top:26px">Fecho por inatividade</h2>
    <div class="row" style="align-items:end">${fld('Fechar a sessão ao fim de', sel('minutos', SG_TEMPOS.map(([v, t]) => `<option value="${v}" ${v === s.inatividade ? 'selected' : ''}>${t}</option>`).join(''), 'id="sg-min"'))}<span class="muted small" style="padding-bottom:9px">sem ninguém mexer. Um minuto antes, avisa.</span></div>
    <h2 class="h-card" style="margin-top:26px">Quem abriu cada ficha</h2>
    <div id="sg-ac"><button id="sg-ver">Ver os últimos acessos</button></div>`;
  const de = (id, ev, f) => { const e = $(id, body); if (e) e.addEventListener(ev, f); };
  de('#sg-cifrar', 'click', () => act(async () => { await POST('seguranca/cifrar'); render(); }));
  de('#sg-2p', 'click', () => doisPassosModal());
  de('#sg-meu', 'click', () => { const t = $('[name=lista]', body), ip = r.meu_ip.includes(':') ? r.meu_ip.split(':').slice(0, 4).join(':') + '::/64' : r.meu_ip; if (!t.value.includes(ip)) t.value = (t.value.trim() ? t.value.trim() + '\n' : '') + ip + ' # '; t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  de('#sg-rede', 'submit', e => { e.preventDefault(); const f = e.target.elements; act(async () => { await PUT('seguranca/rede', { ativa: f.ativa.checked, lista: f.lista.value }); render(); }, 'Acesso por rede guardado'); });
  de('#sg-min', 'change', e => act(async () => { await PUT('seguranca/inatividade', { minutos: Number(e.target.value) }); await refreshLookups(); }, 'Guardado'));
  de('#sg-ver', 'click', () => act(async () => {
    const l = await GET('seguranca/acessos');
    $('#sg-ac', body).innerHTML = l.length ? `<div class="tbl-wrap">${table(l, [{ h: 'Último acesso', f: a => fmtDT(a.ultima) }, { h: 'Utilizador', f: a => esc(a.user_nome || '-') },
      { h: 'Ficha', f: a => `<a class="lnk" href="#/paciente/${a.paciente_id}">${esc(a.paciente_nome)}</a> <span class="muted">n.º ${a.paciente_numero ?? '-'}</span>` }, { h: 'Vezes nesse dia', num: 1, f: a => a.vezes }])}</div>` : '<div class="empty">Ainda ninguém abriu fichas desde que este registo existe.</div>';
  }));
}

// ---------- verificação em dois passos (na conta de cada um) ----------
function doisPassosModal() {
  const ligado = !!App.user.dois_passos;
  modal({ title: 'Verificação em dois passos', size: 'sm', body: `<form><p>${ligado ? 'Está ligada nesta conta. Para a desligar, escreva a sua palavra-passe.' : 'Além da palavra-passe, a entrada passa a pedir um código do seu telemóvel. Precisa de uma aplicação de autenticação (Google Authenticator, Microsoft Authenticator ou outra).'}</p>
    ${fld('A sua palavra-passe', inp('password', '', 'type="password" autocomplete="current-password" required'))}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: ligado ? 'Desligar' : 'Continuar', cls: ligado ? 'danger' : 'primary', onClick: async c => {
    const password = $('[name=password]', c.body).value;
    if (ligado) { await POST('dois-passos/desligar', { password }); App.user.dois_passos = 0; toast('Verificação em dois passos desligada'); render(); return; }
    const d = await POST('dois-passos/iniciar', { password });
    setTimeout(() => dpLigar(d));
  } }] });
}
function dpLigar(d) {
  modal({ title: 'Ligar a aplicação', size: 'sm', semAlteracoes: true, body: `<form><p>Leia este código com a aplicação de autenticação.</p><div class="sg-qr">${d.qr}</div>
    <p class="muted small">Sem câmara, escreva esta chave na aplicação: <code class="sg-chave">${esc(d.chave.match(/.{1,4}/g).join(' '))}</code></p>
    ${fld('Código de 6 algarismos que aparece na aplicação', inp('codigo', '', 'inputmode="numeric" autocomplete="one-time-code" maxlength="7" required'))}</form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Ligar', cls: 'primary', onClick: async c => {
    const r = await POST('dois-passos/confirmar', { codigo: $('[name=codigo]', c.body).value });
    App.user.dois_passos = 1; setTimeout(() => dpCodigos(r.codigos));
  } }] });
}
function dpCodigos(l) {
  modal({ title: 'Guarde estes códigos', size: 'sm', semAlteracoes: true, body: `<p>Se perder o telemóvel, entra com um destes códigos no lugar do outro. Cada um serve uma vez e não voltam a ser mostrados.</p><pre class="sg-cod">${l.map(esc).join('\n')}</pre>`,
    buttons: [{ label: 'Copiar', left: true, onClick: async () => { await navigator.clipboard.writeText(l.join('\n')).then(() => toast('Códigos copiados'), () => toast('Não foi possível copiar: escreva-os', true)); return false; } }, { label: 'Já os guardei', cls: 'primary', onClick: () => { render(); } }] });
}

// ---------- fecho por inatividade ----------
// A última atividade é comum aos separadores do mesmo browser: trabalhar num não fecha o outro.
(() => {
  const CH = 'atividade'; let ult = Date.now(), aviso = null;
  const ler = () => { try { return Math.max(ult, Number(localStorage.getItem(CH)) || 0); } catch { return ult; } };
  const mexeu = () => { const t = Date.now(); if (t - ult < 5000 && !aviso) return; if (vencida()) return ver(); ult = t; try { localStorage.setItem(CH, String(t)); } catch { /* sem armazenamento */ } if (aviso) { aviso.remove(); aviso = null; } };
  const minutos = () => (App.user && App.L ? Number(App.L.config.sessao_inativa_min) || 0 : 0);
  const vencida = () => { const m = minutos(); return m > 0 && Date.now() - ler() >= m * 60e3; };
  function ver() {
    const m = minutos(); if (!m) return;
    const falta = m * 60e3 - (Date.now() - ler());
    if (falta <= 0) {
      POST('logout').catch(() => {}); App.user = null; aviso?.remove(); aviso = null;
      $$('.modal-bg').forEach(x => (x._close ? x._close() : x.remove())); $('#view').innerHTML = ''; // nada do paciente fica por baixo do ecrã de entrada
      showLoginScreen(); const e = $('#login-err'); e.textContent = `A sessão fechou: ninguém mexeu na aplicação durante ${m} minutos.`; e.classList.remove('hidden');
    } else if (falta <= 60e3 && !aviso) {
      aviso = document.createElement('div'); aviso.className = 'sg-aviso'; aviso.setAttribute('role', 'alert');
      aviso.innerHTML = '<span>A sessão fecha dentro de um minuto por falta de uso.</span><button class="primary sm">Continuar</button>'; document.body.prepend(aviso);
    } else if (falta > 60e3 && aviso) { aviso.remove(); aviso = null; }
  }
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, mexeu, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ver(); }); // o computador acordou: confere logo
  setInterval(ver, 10e3);
  window.sgEntrou = () => { ult = Date.now(); try { localStorage.setItem(CH, String(ult)); } catch { /* sem armazenamento */ } };
})();
