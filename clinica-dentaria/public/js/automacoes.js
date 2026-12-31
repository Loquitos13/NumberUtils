'use strict';
/* Mensagens que trabalham sozinhas (servidor: automacoes.js): chamadas de retorno, vaga livre → lista de espera, pedido de avaliação.
   Aqui: a configuração (dentro de Configuração › E-mail e SMS, gravada pelo mesmo «Guardar»), o aviso de vaga na Agenda e a lista de avaliações.
   Cores: vermelho = por fazer / correu mal; azul = feito / correu bem; cinzento = desligado. */

// origens novas no histórico de mensagens (modulos.js)
Object.assign(MSG_ORIG, { retorno: 'Chamada de retorno', vaga: 'Vaga (lista de espera)', avaliacao: 'Pedido de avaliação' });
// a lista de avaliações fica nos Relatórios, para quem a pode ver (administrador e receção)
SEC_REL.push(['#/avaliacoes', 'Avaliações', () => podeComercial()]);

const AU_CANAIS = { sms: 'SMS', email: 'e-mail' };
const auLista = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' e ' + l.at(-1) : l.join('');
const auEstado = (ligado, sim = 'Ligado', nao = 'Desligado') => `<span class="st ${ligado ? 'st-real' : 'au-off'}">${ligado ? sim : nao}</span>`;

// ---------- configuração (Configuração › E-mail e SMS) ----------
// os campos têm o nome da chave de config: o «Guardar» da página grava-os com o resto; autoGuardar acerta os tipos antes
const AU_NUM = ['retorno_meses', 'retorno_sms_dias', 'retorno_tel_dias', 'retorno_max_dia', 'avaliacao_horas'];
const AU_TXT = ['retorno_assunto', 'retorno_email', 'retorno_sms', 'vaga_assunto', 'vaga_texto', 'avaliacao_assunto', 'avaliacao_texto', 'avaliacao_google'];
function autoGuardar(f) {
  if (!('retorno_meses' in f)) return f; // a secção não chegou a ser desenhada (sem permissão ou ainda a carregar): não se grava nada dela
  for (const k of ['vaga_canais', 'avaliacao_canais']) { f[k] = ['sms', 'email'].filter(c => f[`${k}_${c}`]).join(','); delete f[k + '_sms']; delete f[k + '_email']; }
  for (const k of ['retorno_auto', 'avaliacao_auto']) f[k] = f[k] ? '1' : '0';
  for (const k of AU_NUM) f[k] = f[k] == null ? '' : String(f[k]);
  for (const k of AU_TXT) f[k] = String(f[k] || '').trim();
  if (f.avaliacao_google && !/^https:\/\/\S+$/.test(f.avaliacao_google)) throw new Error('A ligação do Google tem de começar por https://');
  return f;
}
function auEnsaioHtml(e) {
  const partes = [e.email && `${pl(e.email, 'recebe', 'recebem')} e-mail`, e.sms && `${e.sms} só SMS`, e.telefone && `${pl(e.telefone, 'vai', 'vão')} logo para a lista de telefonemas (sem e-mail nem SMS autorizados)`].filter(Boolean);
  const curso = e.em_curso.email + e.em_curso.sms + e.em_curso.telefone;
  return `<p class="au-ensaio-n">${e.total ? `Hoje abrangia <b>${pl(e.total, 'pessoa')}</b> sem consulta há ${pl(e.meses, 'mês', 'meses')} ou mais e sem marcação: ${auLista(partes)}.` : `Hoje não abrangia ninguém: não há pacientes sem consulta há ${pl(e.meses, 'mês', 'meses')} e sem marcação.`}</p>
    ${e.total ? `<p class="small muted">Entram no máximo ${e.por_dia} por dia: ${e.dias > 1 ? `demora ${e.dias} dias a chegar a todos` : 'ficam todos avisados no primeiro dia'}.${e.cancelaram ? ` ${pl(e.cancelaram, 'pessoa cancelou', 'pessoas cancelaram')} as mensagens e ${e.cancelaram === 1 ? 'fica' : 'ficam'} de fora.` : ''}
      Por exemplo: ${e.exemplos.map(x => `<a href="#/paciente/${x.id}">${esc(x.nome)}</a> <span class="num">(${fmtDate(x.ultima)})</span>`).join(', ')}${e.total > e.exemplos.length ? '…' : ''}</p>` : ''}
    ${curso || e.marcaram ? `<p class="small">Em curso: ${[e.em_curso.email && `${e.em_curso.email} à espera do SMS`, e.em_curso.sms && `${e.em_curso.sms} à espera do telefonema`, e.em_curso.telefone && `<a href="#/comercial">${e.em_curso.telefone} na lista de telefonemas</a>`].filter(Boolean).join(' · ') || 'ninguém'}${e.marcaram ? ` · <span class="st st-real">${pl(e.marcaram, 'já marcou', 'já marcaram')} consulta</span>` : ''}</p>` : ''}
    ${!e.fornecedor.email && !e.fornecedor.sms ? '<p class="alert danger">Falta configurar o e-mail ou o SMS (acima): sem eles nada é enviado.</p>' : !e.fornecedor.endereco ? '<p class="alert danger">Falta o Endereço público (acima): os SMS não saem sem a ligação para deixar de receber.</p>' : ''}
    ${e.revisao_ligada ? '<p class="small muted">A «Revisão» da tabela de cima também está ligada: quem a recebeu não entra nas chamadas de retorno. O mais simples é usar só uma.</p>' : ''}`;
}
async function autoConfig(el, c) {
  if (!el || App.user.perfil !== 'admin') return;
  let a;
  try { a = await GET('automacoes'); } catch { return; }
  if (!el.isConnected) return;
  const v = a.valores, r = a.regras;
  const n = (k, min, max, rot) => `<input name="${k}" type="number" min="${min}" max="${max}" value="${esc(v[k])}" class="au-num" aria-label="${rot}">`;
  const canais = (k, atual) => `<span class="nowrap">${chk(k + '_sms', atual.includes('sms'), 'SMS')} ${chk(k + '_email', atual.includes('email'), 'E-mail')}</span>`;
  const lembrete = c.lembrete_auto === '1' && !!c.lembrete_modelo_id, endereco = !!String(c.url_publica || '').trim();
  const dobra = (id, titulo, estado, corpo, aberto) => `<details class="mais-dados cf-dobra au-dobra" id="${id}" ${aberto ? 'open' : ''}><summary>${titulo} <span class="au-sum">${estado}</span></summary><div class="form-grid">${corpo}</div></details>`;
  const previa = k => `<button type="button" class="sm" data-au-previa="${k}">Pré-visualizar</button>`;
  el.innerHTML = `<h2 class="h-card" style="margin-top:14px">Mensagens que trabalham sozinhas</h2>
    <p class="small muted" style="margin:0 0 6px">Quatro ajudas para encher a agenda sem trabalho da receção. Só recebe quem autorizou SMS ou e-mail na ficha; quem cancela pela ligação da mensagem deixa de receber. Gravam-se com o «Guardar» desta página.</p>
    ${dobra('au-conf', 'Confirmação com um clique', auEstado(lembrete && endereco, 'A funcionar', !lembrete ? 'Lembrete desligado' : 'Falta o endereço público'), `
      <p class="s4" style="margin:0">O lembrete e a confirmação levam uma ligação própria de cada consulta, sem dados pessoais, que deixa de servir quando a consulta começa. O paciente abre-a e carrega em <b>Confirmo</b> (a marcação passa a «Confirmada») ou em <b>Não posso ir</b> (a consulta não é desmarcada: fica o pedido em <a href="#/inicio">Início › Pediram para desmarcar</a> e na lista «Hoje» do Comercial, para a receção ligar).</p>
      <p class="s4 small muted" style="margin:0">${lembrete ? '' : 'Ligue o «Lembrete» na tabela de cima. '}${endereco ? '' : 'Preencha o Endereço público, acima: sem ele as mensagens saem sem a ligação. '}O texto é o do modelo «Lembrete de consulta», em <a href="#/config/sms">Modelos de mensagem</a>: a linha com {link} é a da ligação.</p>`)}
    ${dobra('au-ret', 'Chamadas de retorno', auEstado(r.retorno.ligado), `
      <div class="s4 au-regra">${chk('retorno_auto', r.retorno.ligado, 'Ligado')}
        <span>A quem não tem consulta há ${n('retorno_meses', 1, 60, 'Meses sem consulta')} meses e não tem nenhuma marcada: primeiro um e-mail; sem marcar, um SMS ${n('retorno_sms_dias', 1, 90, 'Dias até ao SMS')} dias depois;
        sem marcar, entra na lista <a href="#/comercial">Comercial › Hoje</a> para telefonar ${n('retorno_tel_dias', 1, 90, 'Dias até ao telefonema')} dias depois do SMS. No máximo ${n('retorno_max_dia', 1, 200, 'Pessoas novas por dia')} pessoas novas por dia.</span></div>
      <div class="s4 au-ensaio" id="au-ensaio" aria-live="polite"><p class="muted small">A contar quem seria abrangido…</p></div>
      <div class="s4 row"><button type="button" class="sm" id="au-ensaiar">Repetir o ensaio</button><span class="small muted">O ensaio só conta: não envia nem grava nada. Ninguém recebe duas chamadas de retorno dentro do mesmo período.</span></div>
      ${fld('Assunto do e-mail', inp('retorno_assunto', v.retorno_assunto, 'maxlength="150"'), 's4')}
      ${fld('E-mail (1.º passo)', txt('retorno_email', v.retorno_email, 'rows="6" maxlength="2000"'), 's2')}${fld('SMS (2.º passo)', txt('retorno_sms', v.retorno_sms, 'rows="6" maxlength="600"'), 's2')}
      <div class="s4 row"><span class="small muted">Pode usar {primeiro_nome} {nome} {meses} {clinica} {telefone_clinica}.</span><div class="spacer"></div>${previa('retorno')}</div>`, r.retorno.ligado)}
    ${dobra('au-vaga', 'Vaga livre → lista de espera', `<span class="muted">Na Agenda: hora livre › Mais ⋯ › Avisar lista de espera</span>`, `
      <p class="s4" style="margin:0">Quando abre uma vaga (uma hora livre ou uma desmarcação), a receção avisa quem está na lista de espera e serve para esse médico e esse dia. A mensagem leva a ligação <b>Quero esta vaga</b>: quem a quer faz o pedido e fica em fila por ordem de chegada. A marcação só é criada depois de a receção ou o administrador aceitarem o pedido, em <a href="#/inicio">Início › Vagas por validar</a> ou na própria vaga da Agenda; o paciente é avisado da decisão. Cada pessoa recebe no máximo 2 avisos por dia.</p>
      <div class="s4"><span class="f">Enviar por</span> ${canais('vaga_canais', r.vaga.canais)}</div>
      ${fld('Assunto do e-mail', inp('vaga_assunto', v.vaga_assunto, 'maxlength="150"'), 's4')}
      ${fld('Mensagem (SMS e e-mail)', txt('vaga_texto', v.vaga_texto, 'rows="4" maxlength="600"'), 's4')}
      <div class="s4 row"><span class="small muted">Pode usar {primeiro_nome} {dia_semana} {data} {hora} {medico} {clinica}. A linha com {link_vaga} é obrigatória: é a ligação para pedir a vaga.</span><div class="spacer"></div>${previa('vaga')}</div>`)}
    ${dobra('au-aval', 'Pedido de avaliação', auEstado(r.avaliacao.ligado), `
      <div class="s4 au-regra">${chk('avaliacao_auto', r.avaliacao.ligado, 'Ligado')}
        <span>${n('avaliacao_horas', 0, 72, 'Horas depois da consulta')} horas depois de uma consulta concluída, pergunta «Como correu?» de 1 a 5. Todos os que respondem veem a ligação do Google da clínica, seja qual for a nota (é o que as regras do Google pedem); com 1 a 3 pode ainda deixar um comentário que fica só para a clínica.
        Cada paciente recebe no máximo um pedido a cada 6 meses. As respostas estão em <a href="#/avaliacoes">Relatórios › Avaliações</a>.</span></div>
      <div class="s2"><span class="f">Enviar por (o primeiro que a pessoa autorizar)</span> ${canais('avaliacao_canais', r.avaliacao.canais)}</div>
      ${fld('Ligação do Google para deixar opinião', inp('avaliacao_google', v.avaliacao_google, 'type="url" placeholder="https://g.page/r/…/review"'), 's2')}
      ${fld('Assunto do e-mail', inp('avaliacao_assunto', v.avaliacao_assunto, 'maxlength="150"'), 's4')}
      ${fld('Mensagem (SMS e e-mail)', txt('avaliacao_texto', v.avaliacao_texto, 'rows="4" maxlength="600"'), 's4')}
      <div class="s4 row"><span class="small muted">A linha com {link_avaliacao} é obrigatória. Sem a ligação do Google, quem responde só recebe o agradecimento. No alojamento sem processo permanente, o pedido sai quando alguém está a usar a aplicação ou, o mais tardar, na manhã seguinte.</span><div class="spacer"></div>${previa('avaliacao')}</div>`, r.avaliacao.ligado)}
    <p class="small muted" style="margin:8px 0 0">WhatsApp: não está disponível. Precisava de uma conta WhatsApp Business ligada à API da Meta (ou de um parceiro), do número da clínica verificado e de cada modelo de mensagem aprovado pela Meta.</p>`;
  const form = el.closest('form');
  const ensaiar = async () => {
    const alvo = $('#au-ensaio', el); if (!alvo) return;
    try { alvo.innerHTML = auEnsaioHtml(await GET('automacoes/retorno/ensaio?meses=' + encodeURIComponent(form.retorno_meses.value || ''))); }
    catch (e) { alvo.innerHTML = `<p class="alert danger">${esc(e.message)}</p>`; }
  };
  $('#au-ensaiar', el).onclick = ensaiar;
  form.retorno_meses.addEventListener('change', ensaiar);
  ensaiar();
  // pré-visualização: o que o paciente lê, com dados de exemplo, e quantos SMS ocupa
  const PREVIAS = { retorno: [['E-mail', 'retorno_email', 'retorno_assunto', false, true], ['SMS', 'retorno_sms', null, true, true]], vaga: [['SMS e e-mail', 'vaga_texto', 'vaga_assunto', true, false]], avaliacao: [['SMS e e-mail', 'avaliacao_texto', 'avaliacao_assunto', true, true]] };
  $$('[data-au-previa]', el).forEach(b => b.onclick = async () => {
    const partes = await act(() => Promise.all(PREVIAS[b.dataset.auPrevia].map(async ([rot, kt, ka, sms, marketing]) => ({ rot, sms, ...(await POST('automacoes/previa', { texto: form[kt].value, assunto: ka ? form[ka].value : '', marketing })), ...(sms ? {} : { sms: null }) }))));
    if (!partes) return;
    modal({ title: 'Pré-visualização', semAlteracoes: true, body: partes.map(p => `<div class="au-previa"><div class="f">${p.rot}${p.assunto ? ` · assunto: <b>${esc(p.assunto)}</b>` : ''}</div>
      <div class="au-msg">${esc(p.rot === 'SMS' ? p.sms.texto : p.texto).replace(/\n/g, '<br>')}</div>
      ${p.sms ? `<div class="small muted">Em SMS: ${p.sms.caracteres} caracteres, ${pl(p.sms.partes, 'mensagem', 'mensagens')}${p.sms.sufixo ? ' (com o fim «Sair: …» para deixar de receber)' : ''}${p.sms.unicode ? ': os acentos encurtam cada SMS para 70 caracteres' : ''}.</div>` : ''}</div>`).join('')
      + '<p class="small muted" style="margin:10px 0 0">Com os dados de exemplo «Maria Exemplo». As ligações verdadeiras são diferentes para cada pessoa.</p>', buttons: [{ label: 'Fechar' }] });
  });
}

// ---------- Agenda: avisar a lista de espera de uma vaga ----------
const auPodeVaga = () => ['admin', 'rececao'].includes(App.user.perfil);
const auQs = v => `medico_id=${v.medico_id}&inicio=${encodeURIComponent(v.inicio)}&fim=${encodeURIComponent(v.fim)}`;
async function avisarVaga(v) {
  const p = await act(() => GET('automacoes/vaga?' + auQs(v)));
  if (!p) return;
  const quando = `${DIAS[new Date(v.inicio).getDay()]}, ${fmtDate(v.inicio)}, ${fmtTime(v.inicio)}-${fmtTime(v.fim)}, com ${esc(p.medico)}`;
  const n = p.impedimento ? 0 : p.avisar.length;
  modal({ title: 'Avisar lista de espera', semAlteracoes: true, body: `<p style="margin:0 0 10px"><b>Vaga:</b> ${quando}.</p>
    ${p.impedimento ? `<p class="alert danger">${esc(p.impedimento)}</p>` : ''}
    ${p.avisar.length ? `<h3 class="au-h">Recebem o aviso (${p.avisar.length})</h3><ul class="au-quem">${p.avisar.map(x => `<li><b>${esc(x.nome)}</b> <span class="muted">por ${auLista(x.canais.map(c => AU_CANAIS[c]))}${x.preferencia ? ` · prefere ${esc(x.preferencia)}` : ''}</span></li>`).join('')}</ul>`
      : `<p class="empty" style="padding:4px 0 10px">Ninguém na lista de espera serve para esta vaga${p.fora.length ? '' : ': a lista está vazia para este médico'}.</p>`}
    ${p.fora.length ? `<h3 class="au-h">Ficam de fora (${p.fora.length})</h3><ul class="au-quem">${p.fora.map(x => `<li>${esc(x.nome)} <span class="muted">${esc(x.motivo)}</span></li>`).join('')}</ul>` : ''}
    <p class="small muted" style="margin:10px 0 0">A mensagem leva a ligação «Quero esta vaga». Quem a quiser faz o pedido; a marcação só fica feita depois de a receção ou o administrador o aceitarem (Início › Vagas por validar).</p>`,
  buttons: [{ label: 'Cancelar' }, ...(n ? [{ label: `Avisar ${pl(n, 'pessoa')}`, cls: 'primary', onClick: async () => {
    const r = await POST('automacoes/vaga', v);
    toast(r.enviados ? `Aviso enviado a ${r.enviados}` : 'O aviso não saiu: veja o histórico de mensagens', !r.enviados);
    refreshCurrent();
  } }] : [])] });
}
// botão «Avisar lista de espera» no modal da marcação: numa marcação nova (hora livre) ou numa desmarcada que ainda não passou
function vagaBotao(m) {
  if (!auPodeVaga() || (m && !(m.estado_categoria === 'INATIVAS' && m.inicio > isoDate() + 'T' + new Date().toTimeString().slice(0, 5)))) return null;
  return { label: 'Avisar lista de espera', mais: true, onClick: c => {
    let v = m && { medico_id: m.medico_id, inicio: m.inicio.slice(0, 16), fim: m.fim.slice(0, 16) };
    if (!m) {
      const f = readForm($('form', c.body)), s = toMin(f.hora || '00:00'), e = s + (Number(f.duracao) || 30);
      if (!f.medico_id || !f.data || !f.hora || e >= 1440) throw new Error('Escolha o médico, a data e a hora da vaga');
      v = { medico_id: Number(f.medico_id), inicio: `${f.data}T${f.hora}`, fim: `${f.data}T${minToHHMM(e)}` };
    }
    c.close(); avisarVaga(v);
  } };
}
// depois de desmarcar na agenda: se alguém da lista de espera serve para a hora que ficou livre, pergunta logo
async function vagaAoDesmarcar(antes, depois) {
  if (!auPodeVaga() || !antes || !depois || depois.estado_categoria !== 'INATIVAS' || antes.estado_categoria === 'INATIVAS' || depois.inicio <= isoDate() + 'T' + new Date().toTimeString().slice(0, 5)) return;
  const v = { medico_id: depois.medico_id, inicio: depois.inicio.slice(0, 16), fim: depois.fim.slice(0, 16) };
  try { const p = await GET('automacoes/vaga?' + auQs(v)); if (!p.impedimento && p.avisar.length) avisarVaga(v); } catch { /* sem lista de espera para avisar */ }
}
// «aviso enviado a N» em cima da vaga, nas vistas por médico (dia e semana)
async function vagasPintar(corpo, cols, de, ate, t0, pxMin) {
  if (!auPodeVaga() || !cols.some(c => c.medico_id)) return;
  let avisos;
  try { avisos = await GET(`automacoes/vagas?de=${de}&ate=${ate}`); } catch { return; }
  if (!corpo.isConnected) return;
  for (const a of avisos) {
    if (a.marcacao_id) continue; // já é uma marcação normal na grelha
    const c = cols.find(x => x.medico_id === a.medico_id && x.date === a.inicio.slice(0, 10)), col = c && $(`[data-col="${c.key}"]`, corpo);
    if (!col || $(`.vaga-aviso[data-vaga="${a.id}"]`, col)) continue;
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'vaga-aviso'; el.dataset.vaga = a.id; el.tabIndex = -1;
    el.style.top = `${(toMin(fmtTime(a.inicio)) - t0) * pxMin}px`;
    el.textContent = a.pedidos ? `${pl(a.pedidos, 'pedido')} por validar` : `Aviso enviado a ${a.n}`;
    el.classList.toggle('tem-pedidos', !!a.pedidos);
    el.title = a.pedidos ? `${pl(a.pedidos, 'pessoa pediu', 'pessoas pediram')} esta vaga (${fmtTime(a.inicio)}-${fmtTime(a.fim)}): aceite ou recuse.` : `Lista de espera avisada desta vaga (${fmtTime(a.inicio)}-${fmtTime(a.fim)}): ${a.nomes || ''}. Ainda ninguém a pediu.`;
    el.addEventListener('click', e => { e.stopPropagation(); vagaValidar(a.id); }); // a fila da vaga: pedidos, lista de espera do médico e «Avisar mais pessoas»
    col.appendChild(el);
  }
}

// ---------- pedidos de vaga («Quero esta vaga»): a receção ou o administrador decidem ----------
// cartões do Início, junto de «Pediram para desmarcar» (modulos.js); d.vagas_por_validar e d.vagas_decididas vêm do painel.
// Com vagas de vários médicos, agrupam-se por médico.
function vagasInicio(d) {
  const v = d.vagas_por_validar || [], dec = d.vagas_decididas || [];
  if (!auPodeVaga() || (!v.length && !dec.length)) return '';
  const medicos = [...new Set(v.map(x => x.medico_nome || ''))];
  const li = (x, comMedico) => `<li><span class="grow"><b class="num">${fmtDT(x.inicio)}</b>${comMedico ? ` <span class="muted">· ${esc(x.medico_nome || '')}</span>` : ''}<br>
      <span class="small">${esc(x.pedidos[0].nome)} <span class="num muted">${esc(x.pedidos[0].telemovel || '')}</span>${x.pedidos.length > 1 ? ` <span class="muted">· mais ${x.pedidos.length - 1} em fila</span>` : ''}${x.impedimento ? `<br><span class="danger">${esc(x.impedimento)}</span>` : ''}</span></span>
      <button class="sm" data-vaga-validar="${x.aviso_id}" aria-label="Validar a vaga de ${fmtDT(x.inicio)}${x.medico_nome ? ', ' + esc(x.medico_nome) : ''}">Validar</button></li>`;
  const ver = v.slice(0, 8);
  return `${v.length ? `<div class="card" id="in-vagas"><div class="row between"><h3>Vagas por validar <span class="badge danger n">${v.length}</span></h3></div>
    ${medicos.length > 1 ? medicos.map(md => { const l = ver.filter(x => (x.medico_nome || '') === md), n = v.filter(x => (x.medico_nome || '') === md).length; return l.length ? `<h4 class="au-med">${esc(md || 'Sem médico')} <span class="muted num">· ${pl(n, 'vaga')}</span></h4><ul class="od-hist">${l.map(x => li(x, false)).join('')}</ul>` : ''; }).join('')
      : `<ul class="od-hist">${ver.map(x => li(x, true)).join('')}</ul>`}
    ${v.length > ver.length ? `<div class="small muted" style="margin-top:6px">Mais ${v.length - ver.length} na Agenda, em cima de cada vaga.</div>` : ''}</div>` : ''}
  ${dec.length ? `<div class="card" id="in-vagas-dec"><div class="row between"><h3>Vagas decididas há pouco</h3></div>
    <ul class="od-hist">${dec.map(x => `<li><span class="grow"><b class="num">${fmtDT(x.inicio)}</b> <span class="muted">· ${esc(x.medico_nome || '')}</span><br>
      <span class="small">${x.ocupada_nome ? `<span class="st st-real">Dada a ${esc(x.ocupada_nome)}</span>` : `<span class="st st-cin">${pl(x.recusados, 'pedido recusado', 'pedidos recusados')}, vaga por dar</span>`}</span></span>
      <button class="sm" data-vaga-validar="${x.aviso_id}" aria-label="Ver a fila da vaga de ${fmtDT(x.inicio)}">Ver fila</button></li>`).join('')}</ul>
    <div class="small muted" style="margin-top:6px">Enganou-se? Em «Ver fila» pode voltar o pedido para pendente.</div></div>` : ''}`;
}
document.addEventListener('click', e => { const b = e.target.closest?.('[data-vaga-validar]'); if (b) { e.preventDefault(); vagaValidar(Number(b.dataset.vagaValidar)); } });
// A vaga por inteiro numa janela: a FILA COMPLETA (todos os pedidos, por ordem de chegada, com o estado) e, por baixo, a LISTA DE ESPERA do médico.
// A receção aceita qualquer pedido, recusa (com motivo opcional, na própria linha), dá a vaga a alguém da lista de espera que não pediu, ou
// volta um pedido já decidido para pendente. Depois de cada decisão a janela volta a abrir com a fila atualizada e o seguinte em destaque.
const AU_PEDIDO = { pendente: ['Pendente', 'st-nec'], aceite: ['Aceite', 'st-real'], recusado: ['Recusado', 'st-cin'], fechado: ['Fechado', 'st-cin'] };
async function vagaValidar(avisoId) {
  const v = await act(() => GET(`automacoes/vaga-fila/${avisoId}`));
  if (!v) return;
  const livre = !v.ocupada && !v.passou && !v.impedimento;
  const pend = v.pedidos.filter(x => x.estado === 'pendente'), primeiro = pend[0];
  const depois = (c, msg, erro) => { toast(msg, erro); c.close(); refreshCurrent(); vagaValidar(avisoId); return false; };
  const aviso = r => r.avisado ? ' · paciente avisado' : ' · sem SMS nem e-mail: avise por telefone';
  const aceitar = async (c, x) => { const r = await POST(`automacoes/vaga-aceitar/${x.id}`, {}); return depois(c, `Consulta marcada para ${x.nome}${aviso(r)}`); };
  const recusar = async (c, x, motivo) => { const r = await POST(`automacoes/vaga-recusar/${x.id}`, { motivo }); return depois(c, `Pedido de ${x.nome} recusado${r.avisado ? ' · paciente avisado' : ''}`); };
  const atribuir = async (c, x) => {
    if (!await confirmDlg(`Dar esta vaga a ${x.nome}? A consulta fica marcada e confirmada${x.motivo ? ` (atenção: ${x.motivo})` : ''}${pend.length ? `; ${pl(pend.length, 'pedido é fechado', 'pedidos são fechados')} com uma mensagem a dizer que a vaga foi ocupada` : ''}.`, 'Dar a vaga')) return false;
    const r = await POST(`automacoes/vaga-atribuir/${avisoId}`, { espera_id: x.espera_id }); return depois(c, `Consulta marcada para ${x.nome}${aviso(r)}`);
  };
  const voltar = async (c, x) => {
    if (x.estado === 'aceite' && !await confirmDlg(`Voltar para pendente? A consulta de ${x.nome} é apagada da agenda, a vaga volta a ficar livre e os pedidos fechados voltam à fila pela ordem em que chegaram.`, 'Voltar para pendente')) return false;
    const r = await POST(`automacoes/vaga-pendente/${x.id}`, {});
    return depois(c, !r.desfeita ? `O pedido de ${x.nome} voltou à fila` : r.ligar ? `Consulta de ${x.nome} desfeita. Ligue ao paciente: não foi avisado por mensagem.` : `Consulta de ${x.nome} desfeita · paciente avisado de que a clínica volta a contactar`, !!r.ligar);
  };
  const pedidoLi = x => { const e = AU_PEDIDO[x.estado] || [x.estado, 'st-cin'], seg = x === primeiro;
    return `<li class="${seg ? 'au-seg' : ''}${x.estado === 'pendente' ? '' : ' au-dec'}" data-pedido="${x.id}"><span class="grow"><b class="num">${x.direto ? '-' : x.posicao + '.º'}</b> <a href="#/paciente/${x.paciente_id}">${esc(x.nome)}</a> <span class="num muted">${esc(x.telemovel || '')}</span>
        <span class="st ${e[1]}">${x.direto ? 'Dada pela receção' : e[0]}</span>${seg && pend.length > 1 ? ' <span class="badge">seguinte</span>' : ''}
        <br><span class="muted small">${x.direto ? 'não pediu: estava na lista de espera' : `pediu ${fmtDT(x.pedido_em)}`}${x.preferencia ? ` · prefere ${esc(x.preferencia)}` : ''}${x.decidido_em ? ` · ${e[0].toLowerCase()} ${x.decidido_por ? `por ${esc(x.decidido_por)}, ` : ''}${fmtDT(x.decidido_em)}` : ''}${x.recusa_motivo ? ` · motivo: ${esc(x.recusa_motivo)}` : ''}</span></span>
      <span class="au-ac">${x.estado === 'pendente' ? `${livre && !seg ? `<button type="button" class="sm" data-aceitar="${x.id}" aria-label="Aceitar o pedido de ${esc(x.nome)}">Aceitar</button>` : ''}<button type="button" class="sm" data-recusar="${x.id}" aria-expanded="false" aria-label="Recusar o pedido de ${esc(x.nome)}">Recusar</button>`
        : x.pode_voltar ? `<button type="button" class="sm" data-voltar="${x.id}" aria-label="Voltar para pendente o pedido de ${esc(x.nome)}">Voltar para pendente</button>` : ''}</span>
      ${x.estado === 'pendente' ? `<div class="row au-rec" data-rec="${x.id}" hidden><input maxlength="200" placeholder="Motivo (opcional; fica só para a clínica)" aria-label="Motivo da recusa do pedido de ${esc(x.nome)} (opcional)">
        <button type="button" class="sm" data-rec-ok="${x.id}">Confirmar recusa</button><button type="button" class="sm ghost" data-rec-nao="${x.id}">Cancelar</button></div>` : ''}</li>`; };
  const esperaLi = x => `<li class="${x.serve ? '' : 'au-dec'}"><span class="grow"><a href="#/paciente/${x.paciente_id}">${esc(x.nome)}</a> <span class="num muted">${esc(x.telemovel || '')}</span>
      <br><span class="muted small">à espera desde ${fmtDate(x.desde)}${x.servico_nome ? ` · ${esc(x.servico_nome)}` : ''}${x.preferencia && !/^prefere/.test(x.motivo || '') ? ` · prefere ${esc(x.preferencia)}` : ''}${x.qualquer_medico ? ' · qualquer médico' : ''} · ${x.avisado ? 'avisado, não pediu' : 'não foi avisado desta vaga'}${x.motivo ? ` · <span class="danger">${esc(x.motivo)}</span>` : ''}</span></span>
      <span class="au-ac">${livre && !/consulta a essa hora|inativa/.test(x.motivo || '') ? `<button type="button" class="sm" data-atribuir="${x.espera_id}" aria-label="Dar a vaga a ${esc(x.nome)}">Dar a vaga</button>` : ''}</span></li>`;
  modal({ title: pend.length ? 'Validar vaga' : 'Vaga da lista de espera', semAlteracoes: true, body: `<p style="margin:0 0 10px"><b>${DIAS[new Date(v.inicio).getDay()]}, ${fmtDate(v.inicio)}, ${fmtTime(v.inicio)}-${fmtTime(v.fim)}</b> · ${esc(v.medico_nome || '')} <span class="muted small">· aviso enviado a ${v.avisados}</span></p>
    ${v.ocupada ? `<p class="au-estado"><span class="st st-real">Vaga dada a ${esc(v.ocupada.nome || '')}</span> <span class="muted small">consulta marcada e confirmada</span></p>`
      : v.passou ? '<p class="au-estado"><span class="st st-cin">A hora desta vaga já passou</span></p>'
      : v.impedimento ? `<p class="alert danger">${esc(v.impedimento)} Já não é possível aceitar${pend.length ? `: recuse ${pend.length > 1 ? 'os pedidos' : 'o pedido'} para avisar ${pend.length > 1 ? 'os pacientes' : 'o paciente'}` : ''}.</p>` : ''}
    <h3 class="au-h">${pend.length === v.pedidos.length ? `Pediram esta vaga, por ordem de chegada (${v.pedidos.length})` : `Fila desta vaga (${v.pedidos.length}${pend.length ? ` · ${pend.length} por validar` : ''})`}</h3>
    ${v.pedidos.length ? `<ul class="au-quem au-fila" id="au-fila">${v.pedidos.map(pedidoLi).join('')}</ul>` : '<p class="empty" style="padding:4px 0">Ainda ninguém pediu esta vaga.</p>'}
    <h3 class="au-h">Lista de espera de ${esc(v.medico_nome || 'este médico')} (${v.espera.length})</h3>
    ${v.espera.length ? `<ul class="au-quem au-fila" id="au-espera">${v.espera.map(esperaLi).join('')}</ul>` : '<p class="empty" style="padding:4px 0">Mais ninguém à espera deste médico.</p>'}
    <p class="small muted" style="margin:10px 0 0">${v.ocupada ? '«Voltar para pendente» apaga a consulta marcada (se ninguém lhe mexeu), reabre a vaga e devolve os pedidos fechados à fila; o paciente recebe uma mensagem a dizer que a clínica volta a contactar.'
      : 'Aceitar ou dar a vaga cria a marcação, já confirmada, e avisa o paciente por SMS/e-mail; os outros pedidos são fechados com uma mensagem a dizer que a vaga foi ocupada. Recusar avisa o paciente e passa ao seguinte. «Deixar pendente» não decide nada nem avisa ninguém: o pedido continua na fila.'}</p>`,
  buttons: [pend.length ? { label: 'Deixar pendente', onClick: () => { toast(`${pl(pend.length, 'pedido fica', 'pedidos ficam')} por validar: continua em «Vagas por validar»`); } } : { label: 'Fechar' }, ...(livre ? [{ label: 'Avisar mais pessoas', onClick: () => { avisarVaga({ medico_id: v.medico_id, inicio: v.inicio, fim: v.fim }); } }] : []),
    ...(livre && primeiro ? [{ label: `Aceitar ${primeiro.nome.split(' ')[0]}`, cls: 'primary', onClick: c => aceitar(c, primeiro) }] : [])],
  onOpen: c => {
    const de = (sel, lista, k, fn) => $$(`[data-${sel}]`, c.body).forEach(b => b.onclick = () => act(() => fn(c, lista.find(x => x[k] === Number(b.dataset[sel])), b)));
    de('aceitar', v.pedidos, 'id', aceitar); de('voltar', v.pedidos, 'id', voltar); de('atribuir', v.espera, 'espera_id', atribuir);
    // recusar na própria linha: o motivo é opcional e não abre outra janela
    const rec = (id, abre) => { const l = $(`[data-rec="${id}"]`, c.body), b = $(`[data-recusar="${id}"]`, c.body); l.hidden = !abre; b.setAttribute('aria-expanded', abre); if (abre) $('input', l).focus(); else b.focus(); };
    $$('[data-recusar]', c.body).forEach(b => b.onclick = () => rec(b.dataset.recusar, $(`[data-rec="${b.dataset.recusar}"]`, c.body).hidden));
    $$('[data-rec-nao]', c.body).forEach(b => b.onclick = () => rec(b.dataset.recNao, false));
    $$('[data-rec-ok]', c.body).forEach(b => b.onclick = () => act(() => recusar(c, v.pedidos.find(x => x.id === Number(b.dataset.recOk)), $(`[data-rec="${b.dataset.recOk}"] input`, c.body).value.trim() || null)));
    $$('.au-rec input', c.body).forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('[data-rec-ok]', i.parentNode).click(); } }));
  } });
}

// ---------- Relatórios › Avaliações ----------
// Todas as avaliações recebidas, de qualquer nota. Cada uma começa «por rever»; só o administrador a aceita ou arquiva, e só ele regista à mão
// as que chegam por outra via (telefone, ao balcão, Google). A receção vê a lista.
const AU_NOTAS = ['', 'Muito mal', 'Mal', 'Assim-assim', 'Bem', 'Muito bem'];
const AU_ESTADOS = { por_rever: ['Por rever', 'st-nec'], aceite: ['Aceite', 'st-real'], arquivada: ['Arquivada', 'st-cin'] };
const AU_FILTRO = [['respondidas', 'Todas as respostas'], ['por_rever', 'Por rever'], ['aceite', 'Aceites'], ['arquivada', 'Arquivadas'], ['sem_resposta', 'Pedidos sem resposta']];
const AV = { estado: 'respondidas', nota: '', medico_id: '', de: '', ate: '', pagina: 1 };
function avaliacaoRegistar() {
  modal({ title: 'Registar avaliação', body: `<form class="form-grid">
      <div class="s4">${pacField('paciente_id', null, '', 'Paciente', true)}</div>
      ${fld('Nota *', sel('nota', optsArr([5, 4, 3, 2, 1].map(n => [n, `${n} · ${AU_NOTAS[n]}`]), 5)), 's2')}
      ${fld('Como chegou *', sel('origem', optsArr([['telefone', 'Telefone'], ['presencial', 'Presencial'], ['google', 'Google'], ['outro', 'Outro']], 'telefone')), 's2')}
      ${fld('Médico', sel('medico_id', opts(L().medicos, null, { empty: 'Por escolher', only: x => x.ativo })), 's2')}
      ${fld('Data', inp('data', isoDate(), `type="date" max="${isoDate()}"`), 's2')}
      ${fld('Comentário', txt('comentario', '', 'rows="3" maxlength="1000"'), 's4')}
      <div class="s4 small muted">Fica marcada como registada por si e entra já como aceite.</div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Registar', cls: 'primary', onClick: async c => {
    const f = readForm($('form', c.body));
    if (!f.paciente_id) throw new Error('Escolha o paciente');
    await POST('automacoes/avaliacoes', { paciente_id: Number(f.paciente_id), nota: Number(f.nota), origem: f.origem, medico_id: f.medico_id ? Number(f.medico_id) : null, data: f.data || '', comentario: f.comentario || '' });
    toast('Avaliação registada'); render();
  } }],
  onOpen: c => bindPacField($('form', c.body), 'paciente_id', () => $('[name=nota]', c.body).focus()) });
}
route('avaliacoes', async view => {
  if (!podeComercial()) { view.innerHTML = '<div class="page-head"><h1>Relatórios</h1></div><div class="empty">As avaliações dos pacientes só estão à vista do administrador e da receção.</div>'; return; }
  const admin = App.user.perfil === 'admin';
  const a = await ultima('avaliacoes', GET('automacoes/avaliacoes?' + new URLSearchParams(Object.entries(AV).filter(([, v]) => v !== '' && v != null))));
  const max = Math.max(1, ...a.distribuicao), vazio = !a.pedidos && !a.respostas && !AV.de && !AV.ate && !AV.medico_id;
  const nota = l => l.nota == null ? '<span class="muted">Sem resposta</span>' : `<span class="st ${l.nota >= 4 ? 'st-real' : 'st-nec'}"><b class="num">${l.nota}</b> · ${AU_NOTAS[l.nota]}</span>`;
  const estado = l => { const e = AU_ESTADOS[l.estado]; return e ? `<span class="st ${e[1]}"${l.revisto_por ? ` title="${esc(`${e[0]} por ${l.revisto_por}, ${fmtDT(l.revisto_em)}`)}"` : ''}>${e[0]}</span>${l.revisto_por ? `<div class="small muted nowrap">${esc(l.revisto_por)} · <span class="num">${fmtDate(l.revisto_em)}</span></div>` : ''}` : ''; };
  const acoes = l => !admin || l.nota == null ? '' : `${l.estado === 'aceite' ? '' : `<button class="sm" data-av="${l.id}" data-para="aceite" aria-label="Aceitar a avaliação de ${esc(l.paciente_nome)}">Aceitar</button> `}<details class="mais"><summary class="btn sm" aria-label="Mais opções: avaliação de ${esc(l.paciente_nome)}">Mais ⋯</summary><div class="mais-menu" role="menu">
      ${l.estado === 'arquivada' ? '' : `<button role="menuitem" data-av="${l.id}" data-para="arquivada">Arquivar</button>`}${l.estado === 'por_rever' ? '' : `<button role="menuitem" data-av="${l.id}" data-para="por_rever">Voltar a «por rever»</button>`}</div></details>`;
  view.innerHTML = `<div class="page-head"><h1>Relatórios</h1><div class="spacer"></div>${admin ? '<button class="primary" id="av-novo">Registar avaliação</button>' : ''}</div>${secTabs(SEC_REL, '#/avaliacoes')}
    ${vazio ? `<div class="empty au-vazio"><p><b>Ainda não há avaliações.</b></p><p>Depois de cada consulta concluída, a aplicação pode perguntar ao paciente «Como correu?», de 1 a 5. As notas e os comentários aparecem aqui, todas, para o administrador rever.${admin ? ' As que chegam por telefone, ao balcão ou pelo Google registam-se em «Registar avaliação».' : ''}</p>
        <p>${a.ligado ? 'O pedido está ligado: o primeiro sai depois da próxima consulta concluída.' : `O pedido está desligado. ${admin ? '<a href="#/config/mensagens">Ligar em Configuração › E-mail e SMS</a>' : 'O administrador liga-o em Configuração › E-mail e SMS.'}`}</p></div>`
    : `<div class="au-resumo"><div class="au-medias"><p class="au-media">${a.respostas ? `Média <b class="num">${num(a.media, 1)}</b> em 5` : 'Ainda sem respostas'}<span class="muted"> · todas as ${pl(a.respostas, 'resposta')}</span></p>
          <p class="au-media au-media2">${a.aceites.n ? `Só as aceites <b class="num">${num(a.aceites.media, 1)}</b>` : 'Ainda nenhuma aceite'}<span class="muted">${a.aceites.n ? ` · ${pl(a.aceites.n, 'aceite')}` : ''}${a.por_rever ? ` · <span class="st st-nec">${a.por_rever} por rever</span>` : ''}${a.arquivadas ? ` · ${pl(a.arquivadas, 'arquivada')}` : ''}</span></p></div>
        ${a.respostas ? `<div class="au-dist" role="img" aria-label="Todas as respostas por nota: ${a.distribuicao.map((n, i) => `${i + 1}: ${n}, das quais ${a.aceites.distribuicao[i]} aceites`).join('; ')}"><div class="au-dist-h small muted"><span></span><span>Todas as respostas, por nota</span><span>aceites</span></div>
          ${[5, 4, 3, 2, 1].map(i => `<div><span class="num">${i}</span><span class="au-barra"><i class="${i >= 4 ? 'bom' : 'mau'}" style="width:${a.distribuicao[i - 1] / max * 100}%"></i></span><span class="num">${a.distribuicao[i - 1]} <span class="muted">· ${a.aceites.distribuicao[i - 1]}</span></span></div>`).join('')}</div>` : ''}
        <p class="small muted" style="margin:0">${a.por_medico.length > 1 ? `Por médico (todas): ${a.por_medico.map(m => `${esc(m.nome)} <b class="num">${num(m.media, 1)}</b> (${m.n})`).join(' · ')}. ` : ''}${pl(a.pedidos, 'pedido enviado', 'pedidos enviados')}${a.sem_resposta ? `, ${a.sem_resposta} sem resposta` : ''}${a.ligado ? '' : ' · pedido automático desligado'}${a.google ? '' : ' · sem ligação do Google configurada'}.</p></div>
      <div class="row au-filtros" role="group" aria-label="Filtrar avaliações">
        <label class="au-f"><span class="small muted">Estado</span><select id="av-estado" data-avf="estado">${optsArr(AU_FILTRO, AV.estado)}</select></label>
        <label class="au-f"><span class="small muted">Nota</span><select id="av-nota" data-avf="nota"><option value="">Todas</option>${optsArr([5, 4, 3, 2, 1].map(n => [n, `${n} · ${AU_NOTAS[n]}`]), AV.nota)}</select></label>
        ${a.medicos.length > 1 || AV.medico_id ? `<label class="au-f"><span class="small muted">Médico</span><select id="av-med" data-avf="medico_id"><option value="">Todos</option>${opts(a.medicos, AV.medico_id)}</select></label>` : ''}
        <label class="au-f"><span class="small muted">De</span><input id="av-de" data-avf="de" type="date" value="${esc(AV.de)}"></label>
        <label class="au-f"><span class="small muted">até</span><input id="av-ate" data-avf="ate" type="date" value="${esc(AV.ate)}"></label></div>
      <div class="fichas-sm fichas-linhas">${table(a.linhas, [
        { h: 'Data', cls: 'nowrap f-meta', f: l => `<span class="num">${fmtDate(l.respondeu_em || l.pedido_em)}</span>` },
        { h: 'Paciente', cls: 'f-quem', f: l => `<a href="#/paciente/${l.paciente_id}">${esc(l.paciente_nome)}</a>` },
        { h: 'Consulta', cls: 'f-linha f-meta', f: l => `${l.consulta ? `<span class="num">${fmtDate(l.consulta)}</span> · ` : ''}${esc(l.medico_nome || '')}${l.origem ? `<div class="small muted">Registada por ${esc(l.registado_por || '-')} · ${esc((a.origens[l.origem] || l.origem).toLowerCase())}</div>` : ''}` },
        { h: 'Nota', cls: 'nowrap f-est', f: nota },
        { h: 'Comentário (só para a clínica)', cls: 'f-linha au-com', f: l => esc(l.comentario || '') },
        { h: 'Estado', cls: 'f-meta', f: estado },
        ...(admin ? [{ h: '', cls: 'right nowrap f-acoes', f: acoes }] : []),
      ], { empty: 'Nenhuma avaliação com estes filtros.', caption: 'Avaliações dos pacientes' })}</div>
      ${a.paginas > 1 ? `<nav class="row au-pag" aria-label="Páginas"><button class="sm" data-avp="${a.pagina - 1}" ${a.pagina <= 1 ? 'disabled' : ''}>Anterior</button><span class="small muted">Página <b class="num">${a.pagina}</b> de <span class="num">${a.paginas}</span> · ${a.total} avaliações</span><button class="sm" data-avp="${a.pagina + 1}" ${a.pagina >= a.paginas ? 'disabled' : ''}>Seguinte</button></nav>`
        : `<p class="small muted" style="margin:8px 0 0">${pl(a.total, 'avaliação', 'avaliações')}${admin ? '' : ' · só o administrador aceita, arquiva ou regista avaliações'}.</p>`}`}`;
  const novo = $('#av-novo', view); if (novo) novo.onclick = avaliacaoRegistar;
  $$('[data-avf]', view).forEach(x => x.onchange = () => { AV[x.dataset.avf] = x.value; AV.pagina = 1; render(); });
  $$('[data-avp]', view).forEach(x => x.onclick = () => { AV.pagina = Number(x.dataset.avp); render(); });
  $$('[data-av]', view).forEach(x => x.onclick = () => act(async () => { await POST(`automacoes/avaliacoes/${x.dataset.av}`, { estado: x.dataset.para }); render(); }, { aceite: 'Avaliação aceite', arquivada: 'Avaliação arquivada', por_rever: 'Voltou a «por rever»' }[x.dataset.para]));
});
