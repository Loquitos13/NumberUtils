'use strict';
/* Área do paciente, do lado da clínica: a secção da Configuração (ligar, modo de marcação, antecedências, tratamentos marcáveis e seguros
   visíveis), a linha "Área do paciente" na ficha e a marca das marcações feitas pelo paciente na agenda. O que o paciente vê é public/portal/. */
CFG_SECTIONS.push(['portal', 'Área do paciente']);
CFG_GRUPOS.find(g => g[0] === 'Mensagens')[1].push('portal');

// marcações feitas pelo paciente: informação na linha, sem botão
const portalTxt = m => m.portal ? 'marcada pelo paciente' : '';
const portalChip = m => m.portal ? ' <span class="badge" title="Marcada pelo paciente na Área do paciente">Pelo paciente</span>' : '';

// ficha do paciente: a conta da Área do paciente (quem entra, convite), o encarregado e os dependentes e, se houver, o seguro que o paciente
// indicou e a receção ainda não validou (vermelho = por fazer)
async function portalNaFicha(p) {
  if (!$('#pf-portal')) return;
  const e = await GET(`pacientes/${p.id}/portal`).catch(() => null);
  const el = $('#pf-portal');
  if (!e || !el) return;
  const pode = ['admin', 'rececao'].includes(App.user.perfil), ct = e.conta || {}, deps = e.dependentes || [];
  const lig = x => x ? `<a href="#/paciente/${x.id}">${esc(x.nome)}</a>` : 'outra ficha';
  const enc = e.encarregado, cp = e.conta_propria, propria = !!(enc && cp && cp.ativa && ['por_definir', 'ativa'].includes(ct.estado));
  const maior = pode && enc && p.data_nasc && idade(p.data_nasc) >= 18;
  const conta = propria ? `conta própria ${ct.estado === 'ativa' ? 'ativa' : 'por ativar (ainda não escolheu a palavra-passe)'} · o encarregado, ${lig(enc)}, também vê esta ficha` : { sem_email: 'sem conta (a ficha não tem e-mail)', dependente: `entra o encarregado, ${lig(ct.de)}`, outra: `o e-mail desta ficha é a conta de ${lig(ct.de)}`,
    por_definir: 'conta por ativar (ainda não escolheu a palavra-passe)', ativa: 'conta ativa' }[ct.estado] || '';
  // dependente: a receção pode dar-lhe conta própria (entra com o e-mail dele e vê só a sua ficha)
  const bPropria = pode && e.ligado && cp ? `<button type="button" class="sm ghost" id="pf-propria" data-v="${cp.ativa ? 0 : 1}" title="${esc(cp.ativa ? 'Volta a entrar só o encarregado; a palavra-passe do dependente deixa de servir' : cp.impedimento || 'O dependente passa a entrar com o seu e-mail e vê só a sua ficha; o encarregado continua a vê-la')}">${cp.ativa ? 'Retirar conta própria' : 'Permitir conta própria'}</button>` : '';
  const acesso = ['por_definir', 'ativa'].includes(ct.estado) ? (e.acesso_em ? ' · último acesso ' + fmtDT(e.acesso_em.replace(' ', 'T')) : ' · nunca entrou') : '';
  const convite = pode && e.ligado && ['por_definir', 'ativa'].includes(ct.estado);
  if (!e.ligado && !e.acesso_em && !e.seguro && !deps.length && ct.estado !== 'dependente' && !enc) return;
  el.innerHTML = `${e.ligado || e.acesso_em ? `<div class="muted small row" style="margin-top:8px;gap:8px"><span>Área do paciente: ${conta}${acesso}</span>
      ${convite ? `<button type="button" class="sm ghost" id="pf-convite" title="Envia para o e-mail da ficha uma ligação para escolher a palavra-passe (vale 24 horas)">${ct.estado === 'ativa' ? 'Enviar ligação para nova palavra-passe' : 'Enviar convite'}</button>` : ''}${bPropria}</div>` : ''}
    ${maior ? `<div class="muted small row" style="margin-top:4px;gap:8px"><span>Já é maior de idade: desligar do encarregado?</span><button type="button" class="sm ghost" id="pf-desligar" title="A ficha deixa de aparecer na Área do paciente do encarregado${propria ? '; a conta própria mantém-se' : ''}">Desligar</button></div>` : ''}
    ${!e.ligado && (enc || ct.estado === 'dependente') ? `<div class="muted small" style="margin-top:8px">Encarregado: ${lig(enc || ct.de)}</div>` : ''}
    ${deps.length ? `<div class="muted small" style="margin-top:4px">Dependentes (o encarregado vê e marca por eles): ${deps.map(d => `<a href="#/paciente/${d.id}">${esc(d.nome)}</a>${d.data_nasc ? ' (' + idade(d.data_nasc) + ' anos)' : ''}${d.ativo ? '' : ' (inativo)'}`).join(', ')}</div>` : ''}
    ${e.seguro ? `<div class="alert danger row" style="margin:8px 0 0"><span>Seguro indicado pelo paciente, <b>por validar</b>: ${esc(e.seguro.nome)}${e.seguro.beneficiario ? ' · n.º ' + esc(e.seguro.beneficiario) : ''}
      <span class="muted small">(${fmtDT(String(e.seguro.em || '').replace(' ', 'T'))})</span></span><span class="spacer"></span>
      ${pode ? '<button type="button" class="sm primary" data-seg="aceitar">Validar e pôr na ficha</button><button type="button" class="sm ghost" data-seg="rejeitar">Rejeitar</button>' : ''}</div>` : ''}`;
  $$('[data-seg]', el).forEach(b => b.onclick = () => act(async () => { await POST(`pacientes/${p.id}/portal`, { seguro: b.dataset.seg }); render(); }, b.dataset.seg === 'aceitar' ? 'Seguro validado' : 'Indicação rejeitada'));
  if ($('#pf-propria')) $('#pf-propria').onclick = () => act(async () => { await POST(`pacientes/${p.id}/portal`, { conta_propria: $('#pf-propria').dataset.v === '1' }); render(); }, cp.ativa ? 'Conta própria retirada' : 'Conta própria permitida: envie-lhe o convite');
  if ($('#pf-desligar')) $('#pf-desligar').onclick = () => act(async () => { await PUT('t/pacientes/' + p.id, { responsavel_id: null }); render(); }, 'Desligado do encarregado');
  if ($('#pf-convite')) $('#pf-convite').onclick = () => act(async () => { await POST(`pacientes/${p.id}/portal`, { convite: true }); }, 'Ligação enviada para o e-mail da ficha');
}

// Configuração › Área do paciente
async function portalSection(body, admin) {
  const c = L().config, lk = L(), canal = !!(c.smtp_host && c.smtp_de);
  const base = (c.url_publica || location.origin).replace(/\/+$/, '');
  const marcas = (lista, rotulo) => lista.filter(x => x.ativo).map(x => `<label class="check" style="display:flex"><input type="checkbox" data-id="${x.id}" ${x.portal ? 'checked' : ''} ${admin ? '' : 'disabled'}> ${esc(rotulo(x))}</label>`).join('') || '<div class="muted">Nenhum registo ativo</div>';
  body.innerHTML = `<form class="form-grid" id="cf-portal">
    <div class="s4"><h2 class="h-card">Área do paciente</h2>
      <p class="small muted" style="margin:0 0 6px">O paciente entra com o e-mail da ficha e uma palavra-passe que ele escolhe; vê consultas e faturas, marca consultas e mantém os seus dados. O encarregado vê também os dependentes.
      Endereço: <a href="${esc(base)}/portal" target="_blank" rel="noopener">${esc(base)}/portal</a> <span class="nowrap">· nos modelos de mensagem: <code>{link_area}</code></span></p>
      ${canal ? '' : '<div class="alert danger">Falta configurar o e-mail: sem ele não se envia a ligação para o paciente escolher a palavra-passe, e a Área do paciente fica fechada. <a href="#/config/mensagens">Configurar o e-mail</a></div>'}</div>
    <div class="s4">${chk('portal_ativo', c.portal_ativo === '1', 'Área do paciente ligada')}</div>
    ${fld('Marcação de consultas', sel('portal_modo', optsArr([['pedido', 'Por pedido: o paciente diz quando prefere e a receção marca'], ['direta', 'Direta: o paciente escolhe o dia e a hora entre as vagas livres']], c.portal_modo === 'direta' ? 'direta' : 'pedido')), 's4')}
    ${fld('Antecedência mínima (horas)', inp('portal_antecedencia_h', c.portal_antecedencia_h || 24, 'type="number" min="0" max="720"'))}
    ${fld('Marcar até (dias)', inp('portal_max_dias', c.portal_max_dias || 60, 'type="number" min="1" max="365"'))}
    ${fld('Máx. de marcações futuras por paciente', inp('portal_max_futuras', c.portal_max_futuras || 2, 'type="number" min="1" max="10"'), 's2')}
    ${fld('Desmarcar ou mudar a data até (horas antes)', inp('portal_alterar_h', c.portal_alterar_h || 24, 'type="number" min="0" max="720"'), 's2')}
    ${fld('Mudanças de data por consulta', inp('portal_max_remarcacoes', c.portal_max_remarcacoes || 3, 'type="number" min="0" max="20"'))}
    ${fld('Desmarcações por paciente em 30 dias', inp('portal_max_desmarcacoes', c.portal_max_desmarcacoes || 3, 'type="number" min="0" max="50"'))}
    <div class="s4 small muted">Desmarcar e mudar a data: por pedido, fica o pedido em <a href="#/listagens/pedidos-desmarcacao">Pedidos de desmarcação</a> e a consulta mantém-se; em marcação direta, a consulta é desmarcada ou muda logo de vaga.
      Dentro da antecedência, ou acima dos limites, o paciente vê «Ligue para a clínica» com o telefone.</div>
    <div class="s4 small muted">A marcação direta só oferece vagas livres (horário, feriados, bloqueios e gabinetes) e fica na agenda como «Pelo paciente». Os pedidos aparecem em <a href="#/comercial">Comercial › Hoje</a>.</div>
    <div class="s4 row"><div class="spacer"></div><button class="primary" id="cf-portal-g" ${admin ? '' : 'disabled'}>Guardar</button></div>
  </form>
  <div class="grid g2" style="margin-top:14px">
    <div id="cf-portal-s"><h2 class="h-card">Tratamentos que o paciente pode marcar <span class="badge ${lk.servicos.some(s => s.ativo && s.portal) ? '' : 'danger'}">${lk.servicos.filter(s => s.ativo && s.portal).length} de ${lk.servicos.filter(s => s.ativo).length}</span></h2><div class="small muted" style="margin-bottom:6px">Fica guardado ao marcar. Sem nenhum, o paciente não consegue marcar.</div><div class="cf-marcas">${marcas(lk.servicos, s => `${s.nome} (${s.duracao_min || 30} min)`)}</div></div>
    <div id="cf-portal-e"><h2 class="h-card">Seguros que o paciente pode indicar</h2><div class="small muted" style="margin-bottom:6px">Fica guardado ao marcar. O que o paciente indicar fica por validar na ficha; não mexe em descontos.</div><div class="cf-marcas">${marcas(lk.entidades, e => e.nome)}</div></div>
  </div>`;
  $('#cf-portal-g').onclick = () => act(async () => {
    const f = readForm($('#cf-portal'));
    await PUT('config', { portal_url: location.origin, portal_ativo: f.portal_ativo ? '1' : '0', portal_modo: f.portal_modo, portal_antecedencia_h: f.portal_antecedencia_h, portal_max_dias: f.portal_max_dias, portal_max_futuras: f.portal_max_futuras,
      portal_alterar_h: f.portal_alterar_h, portal_max_remarcacoes: f.portal_max_remarcacoes, portal_max_desmarcacoes: f.portal_max_desmarcacoes });
    await refreshLookups(); render();
  }, 'Configuração guardada');
  for (const [zona, tabela] of [['#cf-portal-s', 'servicos'], ['#cf-portal-e', 'entidades']]) $(zona).addEventListener('change', e => {
    const i = e.target.closest('input[data-id]'); if (!i) return;
    act(async () => { await PUT(`t/${tabela}/${i.dataset.id}`, { portal: i.checked ? 1 : 0 }); await refreshLookups(); }, i.checked ? 'Visível na Área do paciente' : 'Retirado da Área do paciente');
  });
}
// a rota da Configuração desenha a moldura e deixa o corpo vazio para uma secção que não conhece: preenche-se aqui
{
  const cfgBase = App.routes.config;
  route('config', async (view, args) => { await cfgBase(view, args); if (args[0] === 'portal') await portalSection($('#cf-body'), App.user.perfil === 'admin'); });
}
