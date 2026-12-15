'use strict';
/* Área do paciente, do lado da clínica: a secção da Configuração (ligar, modo de marcação, antecedências, tratamentos marcáveis e seguros
   visíveis), a linha "Área do paciente" na ficha e a marca das marcações feitas pelo paciente na agenda. O que o paciente vê é public/portal/. */
CFG_SECTIONS.push(['portal', 'Área do paciente']);
CFG_GRUPOS.find(g => g[0] === 'Mensagens')[1].push('portal');

// marcações feitas pelo paciente: informação na linha, sem botão
const portalTxt = m => m.portal ? 'marcada pelo paciente' : '';
const portalChip = m => m.portal ? ' <span class="badge" title="Marcada pelo paciente na Área do paciente">Pelo paciente</span>' : '';

// ficha do paciente: último acesso e, se houver, o seguro que o paciente indicou e a receção ainda não validou (vermelho = por fazer)
async function portalNaFicha(p) {
  if (!$('#pf-portal')) return;
  const e = await GET(`pacientes/${p.id}/portal`).catch(() => null);
  const el = $('#pf-portal');
  if (!e || !el || (!e.ligado && !e.acesso_em && !e.seguro)) return;
  const pode = ['admin', 'rececao'].includes(App.user.perfil);
  el.innerHTML = `<div class="muted small" style="margin-top:8px">Área do paciente: ${e.acesso_em ? 'último acesso ' + fmtDT(e.acesso_em.replace(' ', 'T')) : 'nunca entrou'}</div>
    ${e.seguro ? `<div class="alert danger row" style="margin:8px 0 0"><span>Seguro indicado pelo paciente, <b>por validar</b>: ${esc(e.seguro.nome)}${e.seguro.beneficiario ? ' · n.º ' + esc(e.seguro.beneficiario) : ''}
      <span class="muted small">(${fmtDT(String(e.seguro.em || '').replace(' ', 'T'))})</span></span><span class="spacer"></span>
      ${pode ? '<button type="button" class="sm primary" data-seg="aceitar">Validar e pôr na ficha</button><button type="button" class="sm ghost" data-seg="rejeitar">Rejeitar</button>' : ''}</div>` : ''}`;
  $$('[data-seg]', el).forEach(b => b.onclick = () => act(async () => { await POST(`pacientes/${p.id}/portal`, { seguro: b.dataset.seg }); render(); }, b.dataset.seg === 'aceitar' ? 'Seguro validado' : 'Indicação rejeitada'));
}

// Configuração › Área do paciente
async function portalSection(body, admin) {
  const c = L().config, lk = L(), canal = !!(c.smtp_host && c.smtp_de) || !!c.sms_fornecedor;
  const base = (c.url_publica || location.origin).replace(/\/+$/, '');
  const marcas = (lista, rotulo) => lista.filter(x => x.ativo).map(x => `<label class="check" style="display:flex"><input type="checkbox" data-id="${x.id}" ${x.portal ? 'checked' : ''} ${admin ? '' : 'disabled'}> ${esc(rotulo(x))}</label>`).join('') || '<div class="muted">Nenhum registo ativo</div>';
  body.innerHTML = `<form class="form-grid" id="cf-portal" onsubmit="return false">
    <div class="s4"><h2 class="h-card">Área do paciente</h2>
      <p class="small muted" style="margin:0 0 6px">Página própria onde o paciente entra com um código enviado para o e-mail ou telemóvel da ficha (sem palavra-passe) e vê as suas consultas e faturas, marca consultas e mantém os seus dados.
      Endereço: <a href="${esc(base)}/portal" target="_blank" rel="noopener">${esc(base)}/portal</a> · variável dos modelos de mensagem: <code>{link_area}</code>.</p>
      ${canal ? '' : '<div class="alert danger">Falta configurar o e-mail ou o SMS (Configuração › E-mail e SMS): sem um deles não há como enviar o código de entrada e a Área do paciente fica fechada.</div>'}</div>
    <div class="s4">${chk('portal_ativo', c.portal_ativo === '1', 'Área do paciente ligada')}</div>
    ${fld('Marcação de consultas', sel('portal_modo', optsArr([['pedido', 'Por pedido: o paciente diz quando prefere e a receção marca'], ['direta', 'Direta: o paciente escolhe o dia e a hora entre as vagas livres']], c.portal_modo === 'direta' ? 'direta' : 'pedido')), 's4')}
    ${fld('Antecedência mínima (horas)', inp('portal_antecedencia_h', c.portal_antecedencia_h || 24, 'type="number" min="0" max="720"'))}
    ${fld('Marcar até (dias)', inp('portal_max_dias', c.portal_max_dias || 60, 'type="number" min="1" max="365"'))}
    ${fld('Máx. de marcações futuras por paciente', inp('portal_max_futuras', c.portal_max_futuras || 2, 'type="number" min="1" max="10"'), 's2')}
    <div class="s4 small muted">A marcação direta respeita o horário da clínica, os feriados, os bloqueios, os gabinetes e as marcações existentes; na agenda fica com a indicação «Pelo paciente».
      Os pedidos aparecem no Comercial › Hoje.</div>
    <div class="s4 row"><div class="spacer"></div><button class="primary" id="cf-portal-g" ${admin ? '' : 'disabled'}>Guardar</button></div>
  </form>
  <div class="grid g2" style="margin-top:14px">
    <div id="cf-portal-s"><h2 class="h-card">Tratamentos que o paciente pode marcar</h2><div class="small muted" style="margin-bottom:6px">Por omissão, nenhum.</div>${marcas(lk.servicos, s => `${s.nome} (${s.duracao_min || 30} min)`)}</div>
    <div id="cf-portal-e"><h2 class="h-card">Seguros que o paciente pode indicar</h2><div class="small muted" style="margin-bottom:6px">O que o paciente indicar fica por validar na ficha; não altera descontos nem comparticipações.</div>${marcas(lk.entidades, e => e.nome)}</div>
  </div>`;
  $('#cf-portal-g').onclick = () => act(async () => {
    const f = readForm($('#cf-portal'));
    await PUT('config', { portal_ativo: f.portal_ativo ? '1' : '0', portal_modo: f.portal_modo, portal_antecedencia_h: f.portal_antecedencia_h, portal_max_dias: f.portal_max_dias, portal_max_futuras: f.portal_max_futuras });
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
