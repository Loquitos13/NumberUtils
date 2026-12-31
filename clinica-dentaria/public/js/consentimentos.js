'use strict';
/* Documentos para assinar: separador "Documentos" da ficha, aviso no cabeçalho, pedido de assinatura, ecrã de página inteira para entregar
   ao paciente (tablet), anamnese preenchida pelo paciente, orçamento aceite com assinatura e os modelos na Configuração.
   O servidor é consentimentos.js; a caixa de assinatura é assinatura.js (a mesma da Área do paciente). */
CFG_SECTIONS.push(['documentos', 'Documentos para assinar']);
CFG_GRUPOS.find(g => g[0] === 'Consultas')[1].push('documentos');
{ const cfgBase = App.routes.config; route('config', async (view, args) => { await cfgBase(view, args); if (args[0] === 'documentos') await docsSection($('#cf-body'), App.user.perfil === 'admin'); }); }
FICHA_TABS.splice(FICHA_TABS.findIndex(t => t[0] === 'orcamentos') + 1, 0, ['documentos', 'Documentos']);

const docsDe = p => p._docs || (p._docs = GET(`consentimentos?paciente_id=${p.id}`));
const dtHora = s => s ? fmtDT(String(s).replace(' ', 'T')) : '';
// estado como ponto + texto: vermelho = por fazer, azul = feito, cinzento = sem efeito
function docEstado(d) {
  if (d.estado === 'pendente') return `<span class="st st-nec">${d.via === 'portal' ? 'Por assinar em casa' : 'Por assinar'}</span>`;
  if (d.estado === 'recusado') return '<span class="st st-cin">Recusado</span>';
  if (d.estado === 'anulado') return '<span class="st st-anul">Anulado</span>';
  if (d.tipo === 'anamnese' && !d.validacao) return '<span class="st st-nec">Por validar</span>';
  if (d.validacao === 'rejeitada') return '<span class="st st-cin">Não aceite</span>';
  return '<span class="st st-real">Assinado</span>';
}
const docQuem = d => d.estado === 'pendente' ? '' : d.estado === 'recusado' ? esc(d.recusa_motivo || '') : esc(d.encarregado_nome ? `${d.encarregado_nome} (encarregado)` : d.assinante_nome || '')
  + (d.via === 'portal' && d.assinante_nome ? ' <span class="muted">· em casa</span>' : '');

// ---------- cabeçalho da ficha: aviso discreto quando falta o RGPD ou há documentos por tratar ----------
async function docsNaFicha(p) {
  const el = $('#pf-docs'); if (!el) return;
  const r = await docsDe(p).catch(() => null);
  if (!r || !el.isConnected) return;
  const a = r.avisos, lig = (txt, cls = '') => `<a class="${cls}" href="#/paciente/${p.id}/documentos">${txt}</a>`;
  const partes = [a.pendentes && pl(a.pendentes, 'documento por assinar', 'documentos por assinar'), a.por_validar && 'anamnese do paciente por validar',
    (n => n === 1 ? `falta o consentimento de ${esc(a.em_falta.find(f => !f.pedido).servico)}` : n ? `${n} consentimentos de atos em falta` : '')(a.em_falta.filter(f => !f.pedido).length)].filter(Boolean);
  el.innerHTML = `${a.rgpd_falta ? `<div class="alert">Sem consentimento RGPD registado. ${lig('Pedir assinatura')}</div>` : ''}
    ${partes.length ? `<div class="alert">${partes.join(' · ').replace(/^./, c => c.toUpperCase())}. ${lig('Ver documentos')}</div>` : ''}
    ${a.anamnese.estado === 'antiga' && !a.anamnese.pedida && !a.anamnese.por_validar ? `<div class="alert info">Anamnese com mais de ${a.anamnese.meses} meses (${fmtDate(a.anamnese.atualizado_em)}). ${lig('Pedir atualização')}</div>` : ''}`;
}

// ---------- separador Documentos ----------
async function tabDocumentos(el, p) {
  const r = await docsDe(p), a = r.avisos, an = a.anamnese;
  // o que ainda nem foi pedido: RGPD, consentimentos de atos e anamnese em falta ou antiga
  const falta = [
    a.rgpd_falta && !r.docs.some(d => d.tipo === 'rgpd' && d.estado === 'pendente') && { txt: '<b>Consentimento RGPD</b>: tratamento de dados pessoais', pre: { tipo: 'rgpd' } },
    ...a.em_falta.filter(f => !f.pedido).map(f => ({ txt: `<b>${esc(f.titulo)}</b>: ${f.realizado ? 'ato já registado' : 'ato planeado'}: ${esc(f.servico)}`, pre: { modelo_id: f.modelo_id, tratamento: f.servico, medico_id: f.medico_id } })),
    an.estado !== 'ok' && !an.pedida && !an.por_validar && { txt: `<b>Anamnese</b>: ${an.estado === 'antiga' ? `preenchida há mais de ${an.meses} meses (${fmtDate(an.atualizado_em)})` : 'por preencher'}`, pre: { anamnese: true }, rot: 'Pedir ao paciente' },
  ].filter(Boolean);
  el.innerHTML = `<div class="docs-topo"><p class="muted small">Consentimentos, RGPD, autorização de imagem, anamnese e orçamentos assinados pelo paciente. Depois de assinado, um documento não se altera nem se apaga.</p>
      <button class="primary" id="dc-novo">Pedir assinatura</button></div>
    ${falta.length ? `<section class="docs-sec"><h2 class="h-card">Em falta</h2><ul class="docs-falta">${falta.map((f, i) => `<li><span class="st st-nec">Em falta</span><span class="docs-txt">${f.txt}</span><button class="sm" data-falta="${i}">${f.rot || 'Pedir assinatura'}</button></li>`).join('')}</ul></section>` : ''}
    <section class="docs-sec"><h2 class="h-card">Documentos</h2>${r.docs.length ? `<ul class="docs-lista">${r.docs.map(d => `<li>
        <span class="docs-est">${docEstado(d)}</span>
        <button type="button" class="docs-abrir" data-ver="${d.id}"><span class="docs-tit">${esc(d.titulo)}</span>${d.tratamento ? `<span class="small muted"> · ${esc(d.tratamento)}</span>` : ''}</button>
        <span class="docs-quem small">${docQuem(d)}</span><span class="docs-data small muted">${dtHora(d.assinado_em || d.criado_em)}</span>
        <span class="docs-acao">${d.estado === 'pendente' ? `<button class="sm" data-assinar="${d.id}">Assinar agora</button>` : d.tipo === 'anamnese' && d.estado === 'assinado' && !d.validacao ? `<button class="sm" data-ver="${d.id}">Ver e validar</button>` : ''}</span></li>`).join('')}</ul>`
    : `<div class="empty">${falta.length ? 'Ainda não há documentos. Comece pelos que estão em falta, acima.' : 'Ainda não há documentos. «Pedir assinatura» abre um ecrã para entregar ao paciente, ou envia o documento para ele assinar em casa.'}</div>`}</section>`;
  $('#dc-novo', el).onclick = () => pedirAssinatura(p, {}, r);
  el.addEventListener('click', e => {
    const f = e.target.closest('[data-falta]'), s = e.target.closest('[data-assinar]'), v = e.target.closest('[data-ver]');
    if (f) pedirAssinatura(p, falta[Number(f.dataset.falta)].pre, r);
    if (s) ecraAssinar(Number(s.dataset.assinar), () => render());
    if (v) verDocAssinar(Number(v.dataset.ver));
  });
}

// ---------- pedir assinatura: escolher o documento e como se assina ----------
async function pedirAssinatura(p, pre = {}, ficha) {
  const [{ modelos, tipos }, orcs] = await Promise.all([GET('consentimentos/modelos'), GET(`orcamentos?paciente_id=${p.id}&estado=aberto`)]);
  ficha = ficha || await docsDe(p);
  const ativos = modelos.filter(m => m.ativo), abertos = orcs.filter(o => o.documento_id);
  const escolhido = pre.anamnese ? 'anamnese' : pre.orcamento_id ? 'o' + pre.orcamento_id : 'm' + (pre.modelo_id || ativos.find(m => m.tipo === (pre.tipo || (ficha.avisos.rgpd_falta ? 'rgpd' : 'consentimento')))?.id || ativos[0]?.id || '');
  const opt = (v, l) => `<option value="${esc(v)}" ${v === escolhido ? 'selected' : ''}>${esc(l)}</option>`;
  const lista = Object.entries(tipos).map(([t, nome]) => { const ms = ativos.filter(m => m.tipo === t); return ms.length ? `<optgroup label="${esc(nome)}">${ms.map(m => opt('m' + m.id, m.titulo)).join('')}</optgroup>` : ''; }).join('')
    + `<optgroup label="Anamnese">${opt('anamnese', 'Questionário de saúde, preenchido pelo paciente')}</optgroup>`
    + (abertos.length ? `<optgroup label="Orçamentos por aceitar">${abertos.map(o => opt('o' + o.id, `Orçamento ${o.numero}: ${eur(o.total)}`)).join('')}</optgroup>` : '');
  const portal = ficha.portal, semPortal = !portal.ligado ? 'A Área do paciente está desligada: o documento assina-se na clínica.' : !portal.conta ? 'Este paciente não tem conta na Área do paciente (falta o e-mail na ficha).' : '';
  const lerPedido = c => {
    const f = readForm($('form', c.body)), v = f.doc || '';
    if (!v || v === 'm') throw new Error('Escolha o documento');
    const o = { paciente_id: p.id };
    if (v === 'anamnese') o.tipo = 'anamnese'; else if (v[0] === 'o') o.orcamento_id = Number(v.slice(1));
    else { o.modelo_id = Number(v.slice(1)); o.medico_id = f.medico_id ? Number(f.medico_id) : null; o.tratamento = f.tratamento; }
    return o;
  };
  modal({ title: 'Pedir assinatura', semCtrlS: true, semAlteracoes: true, body: `<form class="form-grid">
      ${fld('Documento', sel('doc', lista), 's4')}
      <div class="s4 form-grid" id="pa-ato" style="padding:0">${fld('Tratamento a que se refere', inp('tratamento', pre.tratamento, 'maxlength="300" placeholder="ex.: Extração do dente 38"'), 's2')}
        ${fld('Médico dentista', sel('medico_id', opts(L().medicos, pre.medico_id || App.user.medico_id || p.medico_id, { empty: 'Por escolher', only: x => x.ativo })), 's2')}</div>
      <p class="s4 small muted" id="pa-nota" style="margin:0"></p></form>`,
  buttons: [{ label: 'Cancelar' },
    ...(portal.ligado ? [{ label: 'Enviar ao paciente', onClick: async c => {
      if (semPortal) throw new Error(semPortal);
      const o = { ...lerPedido(c), via: 'portal' }, m = o.modelo_id && byId(modelos, o.modelo_id);
      if (m && m.assina_profissional) { // o profissional assina a sua declaração antes de enviar; o documento fecha quando o paciente assinar
        const a = await assinaturaProfissional(byId(L().medicos, o.medico_id)?.nome || App.user.nome);
        if (!a) return false;
        o.assinatura_prof = a.png; o.prof_nome = a.nome;
      }
      await POST('consentimentos', o); toast('Enviado: aparece em «Por assinar» na Área do paciente'); render();
    } }] : []),
    { label: 'Assinar agora', cls: 'primary', onClick: async c => { const d = await POST('consentimentos', lerPedido(c)); ecraAssinar(d.id, () => render()); } }],
  onOpen: c => {
    const form = $('form', c.body), nota = $('#pa-nota', c.body);
    const ver = () => {
      const v = form.doc.value, m = v[0] === 'm' ? byId(modelos, v.slice(1)) : null;
      $('#pa-ato', c.body).hidden = !(m && m.tipo === 'consentimento');
      nota.textContent = [v === 'anamnese' ? 'O paciente responde ao questionário e assina. As respostas ficam por validar: só entram na ficha depois de alguém da clínica as aceitar.'
        : v[0] === 'o' ? 'O paciente assina a versão atual do orçamento. Ao assinar, o orçamento fica aceite e os tratamentos entram no plano.'
          : m && m.assina_profissional ? 'Assina o paciente e, a seguir, o profissional de saúde.' : 'Assina só o paciente.',
      ficha.menor ? 'O paciente é menor: assina o encarregado de educação.' : '', semPortal].filter(Boolean).join(' ');
    };
    form.doc.onchange = ver; ver();
  } });
}
// caixa de assinatura do profissional num modal → { png, nome } ou null (cancelou)
function assinaturaProfissional(nome) {
  return new Promise(res => {
    const pad = criarAssinatura({ rotulo: 'Assinatura do profissional de saúde' });
    let dado = null;
    modal({ title: 'Assinatura do profissional', size: 'sm', semCtrlS: true, semAlteracoes: true, onClose: () => res(dado),
      body: `<form>${fld('Nome do profissional', inp('nome', nome, 'maxlength="120"'))}<p class="small muted" style="margin:8px 0 4px">Confirma que explicou o ato, os riscos e as alternativas ao paciente.</p><div id="ap-pad"></div></form>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Assinar e enviar', cls: 'primary', onClick: c => {
        if (pad.vazia()) throw new Error('Falta a assinatura do profissional');
        dado = { png: pad.png(), nome: $('input[name=nome]', c.body).value.trim() };
      } }], onOpen: c => $('#ap-pad', c.body).appendChild(pad.el) });
  });
}

// ---------- ver um documento ----------
async function consHtml(id) {
  const r = await fetch(`/api/consentimentos/${id}/html`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'Não foi possível obter o documento');
  return r.text();
}
// imprime numa moldura escondida, como os documentos de faturação (o HTML não corre scripts)
async function consImprimir(id) {
  const html = await consHtml(id);
  $('#doc-print')?.remove();
  const f = document.createElement('iframe');
  f.id = 'doc-print'; f.title = 'Impressão do documento'; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;left:-9999px;top:0;width:210mm;height:297mm;border:0';
  f.onload = () => { const w = f.contentWindow, foco = document.activeElement; w.focus(); w.print(); window.focus(); if (foco?.isConnected && foco !== f) foco.focus(); };
  f.setAttribute('sandbox', 'allow-same-origin allow-modals'); f.srcdoc = html; document.body.prepend(f);
}
async function verDocAssinar(id) {
  const d = await GET('consentimentos/' + id), pend = d.estado === 'pendente', admin = App.user.perfil === 'admin';
  const corpo = document.createElement('div');
  const img = (src, rot, nome) => src ? `<figure class="doc-ass"><figcaption class="muted small">${rot}</figcaption><img src="${esc(src)}" alt="Assinatura de ${esc(nome || '')}"><div>${esc(nome || '')}</div></figure>` : '';
  corpo.innerHTML = `<p class="doc-meta">${docEstado(d)} <span class="muted">· ${esc(d.paciente_nome)} · proc. ${esc(d.paciente_numero)}</span></p>
    ${d.estado === 'anulado' ? `<div class="alert danger">Anulado em ${dtHora(d.anulado_em)}: ${esc(d.anulado_motivo)}</div>` : ''}
    ${d.estado === 'recusado' ? `<div class="alert">Recusado pelo paciente em ${dtHora(d.assinado_em)}${d.recusa_motivo ? ': ' + esc(d.recusa_motivo) : ''}</div>` : ''}
    ${d.integro === false ? '<div class="alert danger">O conteúdo deste documento não corresponde ao resumo guardado quando foi assinado.</div>' : ''}
    ${pend && d.via === 'portal' ? '<div class="alert info">Enviado para a Área do paciente: aparece-lhe em «Por assinar». Também pode ser assinado aqui.</div>' : ''}
    <div id="vd-texto"></div>
    ${d.assinatura ? `<div class="doc-assinaturas">${img(d.assinatura, d.encarregado_nome ? 'O representante legal' : 'O utente', d.encarregado_nome || d.assinante_nome)}${img(d.assinatura_prof, 'O profissional de saúde', d.prof_nome)}</div>
      <p class="small muted doc-rodape">${esc(d.nota_assinatura)} Assinado em ${dtHora(d.assinado_em)}${d.via === 'portal' ? ' na Área do paciente' : d.assinado_por_nome ? `, na sessão de ${esc(d.assinado_por_nome)}` : ''}${d.encarregado_nome ? `, por ${esc(d.encarregado_nome)} em nome de ${esc(d.assinante_nome)}` : ''}.
      <br>SHA-256: <span class="cod">${esc(d.hash)}</span></p>` : ''}
    ${d.validacao ? `<p class="small muted">Anamnese ${d.validacao === 'aceite' ? 'aceite e passada para a ficha' : 'não aceite'} em ${dtHora(d.validado_em)}.</p>` : ''}`;
  $('#vd-texto', corpo).appendChild(textoDocumento(d.texto));
  const reabrir = () => { render(); verDocAssinar(id); };
  const buttons = [];
  if (pend) {
    buttons.push({ label: 'Retirar pedido', cls: 'danger', left: true, onClick: async () => {
      if (!await confirmDlg('Retirar este pedido de assinatura? O documento ainda não foi assinado.', 'Retirar', true)) return false;
      await DEL('consentimentos/' + id); toast('Pedido retirado'); render();
    } });
    buttons.push({ label: 'Fechar' });
    buttons.push({ label: 'Assinar agora', cls: 'primary', onClick: () => { ecraAssinar(id, () => render()); } });
  } else {
    if (admin && d.estado !== 'anulado') buttons.push({ label: 'Anular', cls: 'danger', mais: true, onClick: () => {
      modal({ title: 'Anular documento assinado', size: 'sm', semCtrlS: true, body: `<form>${fld('Motivo da anulação *', inp('motivo', '', 'required maxlength="300" autofocus'))}
        <p class="small muted" style="margin:8px 0 0">O documento não é apagado: fica marcado como anulado, com o motivo e quem anulou.${d.tipo === 'orcamento' ? ' O orçamento continua aceite.' : ''}</p></form>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Anular documento', cls: 'danger', onClick: async c => {
        const motivo = $('input[name=motivo]', c.body).value.trim();
        if (!motivo) throw new Error('Indique o motivo da anulação');
        await POST(`consentimentos/${id}/anular`, { motivo }); toast('Documento anulado'); render();
      } }] });
    } });
    buttons.push({ label: 'Imprimir', cls: d.tipo === 'anamnese' && !d.validacao ? '' : 'primary', onClick: async () => { await consImprimir(id); return false; } });
    if (d.tipo === 'anamnese' && d.estado === 'assinado' && !d.validacao) {
      buttons.push({ label: 'Não aceitar', onClick: async () => { await POST(`consentimentos/${id}/validar`, { aceitar: false }); toast('Anamnese não aceite: a ficha fica como estava'); reabrir(); } });
      buttons.push({ label: 'Aceitar e atualizar a ficha', cls: 'primary', onClick: async () => { await POST(`consentimentos/${id}/validar`, { aceitar: true }); toast('Anamnese aceite: a ficha foi atualizada'); reabrir(); } });
    }
  }
  modal({ title: d.titulo, size: 'lg', semCtrlS: true, semAlteracoes: true, body: corpo, buttons });
}

// ---------- ecrã de página inteira para entregar ao paciente (tablet) ----------
async function ecraAssinar(id, aoFechar) {
  const d = await GET('consentimentos/' + id);
  if (d.estado !== 'pendente') { toast('Este documento já não está por assinar', true); return; }
  fecharModais();
  const clinica = L().config.clinica_nome || 'Clínica';
  const ecra = document.createElement('div');
  ecra.className = 'assinar-ecra'; ecra.setAttribute('role', 'dialog'); ecra.setAttribute('aria-modal', 'true'); ecra.setAttribute('aria-label', d.titulo);
  const fechar = () => { ecra.remove(); document.body.classList.remove('a-assinar'); document.removeEventListener('keydown', tab, true); if (aoFechar) aoFechar(); };
  // o teclado fica dentro do ecrã (o que está por trás é a aplicação da clínica)
  const tab = e => {
    if (e.key !== 'Tab' || document.body.lastElementChild !== ecra) return;
    const f = $$(FOCAVEIS, ecra).filter(x => x.getClientRects().length); if (!f.length) return;
    const a = document.activeElement, pri = f[0], ult = f[f.length - 1];
    if (!ecra.contains(a)) { e.preventDefault(); pri.focus(); } else if (e.shiftKey && a === pri) { e.preventDefault(); ult.focus(); } else if (!e.shiftKey && a === ult) { e.preventDefault(); pri.focus(); }
  };
  document.addEventListener('keydown', tab, true);
  const folha = (titulo, sub) => {
    ecra.innerHTML = `<div class="assinar-folha"><header class="assinar-topo"><span class="assinar-clinica">${esc(clinica)}</span><button type="button" class="ghost sm" id="as-sair">Sair sem assinar</button></header>
      <h1 tabindex="-1">${esc(titulo)}</h1>${sub ? `<p class="assinar-sub">${esc(sub)}</p>` : ''}<div id="as-corpo"></div><p class="assinar-erro" id="as-erro" role="alert" hidden></p><div class="assinar-acoes" id="as-acoes"></div></div>`;
    $('#as-sair', ecra).onclick = fechar;
    ecra.scrollTop = 0; setTimeout(() => $('h1', ecra)?.focus(), 30);
    return $('#as-corpo', ecra);
  };
  const erro = msg => { const e = $('#as-erro', ecra); e.textContent = msg; e.hidden = !msg; if (msg) e.scrollIntoView({ block: 'nearest' }); };
  const botao = (txt, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = txt; b.onclick = async () => { b.disabled = true; erro(''); try { await fn(); } catch (e) { erro(e.message); } b.disabled = false; }; $('#as-acoes', ecra).appendChild(b); return b; };
  const campo = (rot, valor, id) => { const w = document.createElement('div'); w.className = 'assinar-campo'; w.innerHTML = `<label for="${id}">${esc(rot)}</label><input id="${id}" maxlength="120" value="${esc(valor || '')}" autocomplete="off">`; return w; };
  const pedido = {};

  // passo 1: o paciente lê (ou responde) e assina
  const passoPaciente = () => {
    const corpo = folha(d.titulo, d.tipo === 'anamnese' ? 'Responda às perguntas e assine no fim. As suas respostas são confidenciais.' : 'Leia com atenção. Se tiver dúvidas, pergunte antes de assinar.');
    let an = null;
    if (d.tipo === 'anamnese') { an = formularioAnamnese(d.form); corpo.appendChild(an.el); } else corpo.appendChild(textoDocumento(d.texto));
    const quem = document.createElement('div'); quem.className = 'assinar-quem';
    quem.appendChild(campo(d.menor ? 'Nome do paciente' : 'Nome de quem assina', d.paciente_nome, 'as-nome'));
    if (d.menor) quem.appendChild(campo('Encarregado de educação (quem assina)', '', 'as-enc'));
    corpo.appendChild(quem);
    const pad = criarAssinatura({ rotulo: 'Assinatura do paciente' });
    const cx = document.createElement('div'); cx.className = 'assinar-caixa'; cx.innerHTML = `<div class="assinar-rot">${d.menor ? 'Assinatura do encarregado de educação' : 'Assinatura'}</div>`; cx.appendChild(pad.el);
    corpo.appendChild(cx);
    const nota = document.createElement('p'); nota.className = 'assinar-nota'; nota.textContent = d.nota_assinatura; corpo.appendChild(nota);
    botao('Não quero assinar', 'ghost', async () => {
      const motivo = await promptDlg('Não assinar', 'Motivo (opcional)');
      if (motivo === null || motivo === undefined) return;
      await POST(`consentimentos/${id}/recusar`, { motivo }); fim('Ficou registado que não assinou.', 'Pode devolver o tablet.');
    });
    botao(d.pede_profissional ? 'Assinar e continuar' : 'Assinar', 'primary', async () => {
      const nome = $('#as-nome', ecra).value.trim(), enc = d.menor ? $('#as-enc', ecra).value.trim() : '';
      if (an) pedido.respostas = an.ler();
      if (nome.length < 3) throw new Error('Escreva o nome completo.');
      if (d.menor && enc.length < 3) throw new Error('Escreva o nome do encarregado de educação que assina.');
      if (pad.vazia()) throw new Error('Falta a assinatura: assine na caixa com o dedo ou o rato.');
      Object.assign(pedido, { nome, encarregado: enc, assinatura: pad.png() });
      if (d.pede_profissional) return passoProfissional();
      await POST(`consentimentos/${id}/assinar`, pedido); fim('Assinado. Obrigado.', 'Pode devolver o tablet.');
    });
  };
  // passo 2: o profissional assina a sua declaração
  const passoProfissional = () => {
    const corpo = folha('Declaração do profissional de saúde', 'O paciente já assinou. Entregue o tablet ao profissional.');
    const p = document.createElement('p'); p.textContent = 'Confirmo que expliquei ao utente, ou ao seu representante legal, de forma adequada e compreensível, o ato proposto, os benefícios, os riscos e as alternativas, e que respondi a todas as perguntas que me foram feitas.'; corpo.appendChild(p);
    const quem = document.createElement('div'); quem.className = 'assinar-quem';
    quem.appendChild(campo('Nome do profissional', d.prof_nome || byId(L().medicos, d.medico_id)?.nome || App.user.nome, 'as-prof')); corpo.appendChild(quem);
    const pad = criarAssinatura({ rotulo: 'Assinatura do profissional de saúde' });
    const cx = document.createElement('div'); cx.className = 'assinar-caixa'; cx.innerHTML = '<div class="assinar-rot">Assinatura do profissional</div>'; cx.appendChild(pad.el); corpo.appendChild(cx);
    botao('Voltar ao paciente', 'ghost', async () => passoPaciente());
    botao('Concluir', 'primary', async () => {
      if (pad.vazia()) throw new Error('Falta a assinatura do profissional.');
      await POST(`consentimentos/${id}/assinar`, { ...pedido, assinatura_prof: pad.png(), prof_nome: $('#as-prof', ecra).value.trim() });
      fim('Documento assinado.', 'Fica guardado na ficha do paciente, em Documentos.');
    });
  };
  const fim = (titulo, sub) => { folha(titulo, sub); $('#as-sair', ecra).remove(); botao('Concluir', 'primary', async () => fechar()).focus(); };
  document.body.appendChild(ecra); document.body.classList.add('a-assinar');
  passoPaciente();
}

// ---------- ganchos noutros ecrãs ----------
// orçamento emitido e por aceitar: botão no modal do orçamento (financeiro.js verOrcamento)
const orcAssinarBtn = o => ({ label: 'Aceitar com assinatura', onClick: () => { pedirAssinatura({ id: o.paciente_id, medico_id: o.medico_id }, { orcamento_id: o.id }); } });
// depois de registar um ato: avisa (sem bloquear) se o tipo de tratamento tem um consentimento associado que o paciente ainda não assinou
async function avisoConsentimento(pid, servicoId, estado) {
  if (!servicoId || estado !== 'realizado') return;
  const r = await GET(`consentimentos?paciente_id=${pid}`).catch(() => null);
  const f = r && r.avisos.em_falta.find(x => x.servico_ids.includes(Number(servicoId)));
  if (f) toast(`Atenção: falta assinar «${f.titulo}». O ato ficou registado; peça a assinatura em Documentos.`, true);
}

// ---------- Configuração › Documentos para assinar ----------
async function docsSection(body, admin) {
  const { modelos, tipos, campos, anamnese_meses } = await GET('consentimentos/modelos'), servicos = L().servicos.filter(s => s.ativo);
  const dos = m => servicos.filter(s => s.consent_modelo_id === m.id);
  body.innerHTML = `<div class="row between" style="margin-bottom:8px"><h2 class="h-card" style="margin:0">Modelos de documentos</h2>${admin ? '<button class="primary" id="dm-novo">Novo modelo</button>' : ''}</div>
    <div class="alert">Os modelos que vêm com a aplicação são textos genéricos: têm de ser revistos pela direção clínica antes de serem usados. A assinatura recolhida é manuscrita e digitalizada, não é uma assinatura eletrónica qualificada.</div>
    ${table(modelos, [{ h: 'Modelo', f: m => esc(m.titulo) + (m.rever ? '<div class="small dm-rever">Modelo genérico: a rever pela clínica</div>' : '') }, { h: 'Tipo', f: m => esc(tipos[m.tipo] || m.tipo) }, { h: 'Assina', f: m => m.assina_profissional ? 'Paciente e profissional' : 'Paciente' },
      { h: 'Tratamentos que o pedem', f: m => { const s = dos(m); return s.length ? esc(s.slice(0, 3).map(x => x.nome).join(', ')) + (s.length > 3 ? ` e mais ${s.length - 3}` : '') : '<span class="muted">-</span>'; } },
      { h: 'Estado', f: m => m.ativo ? '<span class="st st-real">Em uso</span>' : '<span class="st st-cin">Desativado</span>' }], { onClick: m => editar(m), empty: 'Sem modelos', caption: 'Modelos de documentos para assinar' })}
    <form class="form-grid" id="dm-cfg" style="margin-top:18px"><div class="s4"><h2 class="h-card">Anamnese preenchida pelo paciente</h2>
      <p class="small muted" style="margin:0">O paciente responde ao questionário no tablet da clínica ou na Área do paciente e assina. As respostas ficam por validar; a ficha só muda quando alguém da clínica as aceita.</p></div>
      ${fld('Pedir atualização ao fim de (meses)', inp('anamnese_meses', anamnese_meses, `type="number" min="1" max="120" ${admin ? '' : 'disabled'}`))}
      <div class="s3 row" style="align-items:flex-end"><button id="dm-cfg-g" ${admin ? '' : 'disabled'}>Guardar</button></div></form>`;
  $('#dm-cfg-g').onclick = () => act(async () => { await PUT('config', { anamnese_meses: String(Math.min(120, Math.max(1, Math.trunc(Number($('#dm-cfg').anamnese_meses.value)) || 12))) }); await refreshLookups(); render(); }, 'Configuração guardada');
  if ($('#dm-novo')) $('#dm-novo').onclick = () => editar({ tipo: 'consentimento', ativo: 1, assina_profissional: 1, texto: 'Paciente: {paciente}\nData: {data}\n\n# O que é\n\n# Benefícios esperados\n\n# Riscos e complicações possíveis\n\n# Alternativas\n\n# Declaração do utente\n' });
  function editar(m) {
    const meus = new Set(m.id ? dos(m).map(s => s.id) : []);
    modal({ title: m.id ? 'Modelo de documento' : 'Novo modelo de documento', size: 'lg', body: `<form class="form-grid">
        ${m.rever ? `<div class="s4 alert" style="margin:0">${esc(m.rever)} Ao guardar com o texto alterado, este aviso desaparece.</div>` : ''}
        ${fld('Título', inp('titulo', m.titulo, 'maxlength="200" required'), 's3')}${fld('Tipo', sel('tipo', optsArr(Object.entries(tipos), m.tipo)))}
        ${fld('Texto', txt('texto', m.texto, 'rows="16" class="dm-texto" spellcheck="true"'), 's4')}
        <p class="s4 small muted" style="margin:0">Campos preenchidos ao pedir a assinatura: ${campos.map(c => `<code>{${c}}</code>`).join(' ')}. Uma linha começada por <code>#</code> é um título; por <code>-</code>, um item de lista.</p>
        <div class="s4">${chk('assina_profissional', m.assina_profissional, 'O profissional de saúde também assina')} ${chk('ativo', m.ativo, 'Em uso')}</div>
        ${m.id ? `<div class="s4"><h3 class="h-card">Tratamentos que pedem este documento</h3><p class="small muted" style="margin:0 0 6px">Ao registar um destes atos sem o documento assinado, a ficha avisa (não impede o registo). Fica guardado ao marcar.</p>
          <div class="cf-marcas" id="dm-serv">${servicos.map(s => `<label class="check" style="display:flex"><input type="checkbox" data-id="${s.id}" ${meus.has(s.id) ? 'checked' : ''} ${admin ? '' : 'disabled'}> ${esc(`${s.codigo || ''} ${s.nome}`.trim())}${s.consent_modelo_id && !meus.has(s.id) ? ' <span class="muted small">(tem outro)</span>' : ''}</label>`).join('')}</div></div>` : ''}
      </form>`,
    buttons: admin ? [...(m.id ? [{ label: m.usos ? 'Desativar' : 'Remover', cls: 'danger', left: true, onClick: async () => {
      if (!await confirmDlg(m.usos ? 'Desativar este modelo? Os documentos já assinados ficam como estão.' : 'Remover este modelo?', m.usos ? 'Desativar' : 'Remover', true)) return false;
      await DEL('consentimentos/modelos/' + m.id); await refreshLookups(); toast('Modelo removido'); render();
    } }] : []), { label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
      const f = readForm($('form', c.body)), o = { titulo: f.titulo, tipo: f.tipo, texto: f.texto, assina_profissional: f.assina_profissional ? 1 : 0, ativo: f.ativo ? 1 : 0 };
      if (m.id) await PUT('consentimentos/modelos/' + m.id, o); else await POST('consentimentos/modelos', o);
      toast('Modelo guardado'); render();
    } }] : [{ label: 'Fechar' }],
    onOpen: c => {
      if (!admin) $$('input, select, textarea', c.body).forEach(x => { x.disabled = true; });
      $('#dm-serv', c.body)?.addEventListener('change', e => {
        const i = e.target.closest('input[data-id]'); if (!i) return;
        e.stopPropagation();
        act(async () => { await PUT(`t/servicos/${i.dataset.id}`, { consent_modelo_id: i.checked ? m.id : null }); await refreshLookups(); }, i.checked ? 'Tratamento associado' : 'Tratamento desassociado');
      });
    } });
  }
}
