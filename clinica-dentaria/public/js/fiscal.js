'use strict';
/* Faturação certificada (Configuração) e SAF-T (Faturação): só administradores */
const FC_TIPOS = [['FT', 'Fatura'], ['FR', 'Fatura-recibo'], ['FS', 'Fatura simplificada'], ['NC', 'Nota de crédito'], ['ND', 'Nota de débito'], ['RG', 'Recibo'], ['OR', 'Orçamento'], ['PF', 'Pró-forma']];
// código SAF-T de cada meio de pagamento, só para mostrar (a lista dos meios é meiosPagamento(); o do MB WAY configura-se)
const FC_COD = { 'Numerário': 'NU', 'Multibanco': 'CD', 'Cartão de crédito': 'CC', 'Transferência': 'TB', 'Cheque': 'CH', 'Referência MB': 'MB' };
const FC_MBWAY = [['OU', 'OU — Outros meios'], ['MB', 'MB — Referência Multibanco'], ['TB', 'TB — Transferência bancária'], ['CD', 'CD — Cartão de débito']];

// prazo de envio do SAF-T de um mês: dia 5 do mês seguinte. dias < 0 = já passou
function saftPrazo(ano, mes, hoje = new Date()) {
  const limite = new Date(ano, mes, 5); // mes (1–12) como índice 0–11 já é o mês seguinte; dezembro passa a janeiro
  const dias = Math.round((limite - new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate())) / 864e5);
  return { dia: 5, mes: limite.getMonth() + 1, ano: limite.getFullYear(), dias, fechado: new Date(ano, mes, 1) <= hoje };
}
// Séries anuais de produção: a partir de 1 de dezembro pedem-se as do ano seguinte; de janeiro em diante, as do próprio ano enquanto só houver as do ano anterior.
// Só olha para as séries com o ano no identificador (quem usa outro esquema não é avisado). → { ano, atrasado, tipos } ou null
function seriesAnoNovo(series, hoje = new Date()) {
  const dez = hoje.getMonth() === 11, ano = hoje.getFullYear() + (dez ? 1 : 0);
  const prod = (series || []).filter(s => s.estado === 'A' && s.ambiente === 'producao');
  const tem = v => prod.some(s => s.tipo_doc === v.tipo_doc && s.tipo_serie === v.tipo_serie && String(s.identificador).includes(ano));
  const falta = prod.filter(s => String(s.identificador).includes(ano - 1) && !tem(s));
  return falta.length ? { ano, atrasado: !dez, tipos: [...new Set(falta.map(s => s.tipo_doc + (s.tipo_serie === 'F' ? ' (formação)' : '')))] } : null;
}
if (typeof module !== 'undefined') module.exports = { saftPrazo, seriesAnoNovo };

// o registo guarda nomes internos: troca-os pelos rótulos do ecrã
const FC_NOMES = { producao: 'produção', preparacao: 'preparação', fiscal_cert_numero: 'n.º do certificado', fiscal_produtor_nif: 'NIF do produtor', fiscal_produtor_nome: 'nome do produtor',
  fiscal_mbway: 'código do MB WAY', fiscal_fs_limite: 'limite da fatura simplificada', oferta_modo: 'ofertas', oferta_isencao: 'código de isenção das ofertas' };
const fcDetalhe = t => String(t || '').replace(/\b[a-z_]+\b/g, w => FC_NOMES[w] || w);
const fcDias = n => `${n} dia${n === 1 ? '' : 's'}`;
// grava ao sair do campo; o erro do servidor fica por baixo do campo, que mantém o foco
async function fcGravar(el, fn) {
  const box = el.closest('.field') || el.parentNode;
  let er = $('.fc-erro', box);
  if (!er) { er = document.createElement('div'); er.className = 'fc-erro'; er.id = 'fc-er-' + (++fldSeq); er.setAttribute('role', 'alert'); box.appendChild(er); }
  try {
    const r = await fn();
    er.textContent = ''; el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby');
    return r;
  } catch (e) {
    er.textContent = e.message; el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', er.id); el.focus();
    return null;
  }
}

async function fiscalSection(body) {
  const cfg = await GET('fiscal/config');
  let est, series;
  const emProd = () => est.ambiente === 'producao';
  body.innerHTML = `<div class="fc">
    <div id="fc-topo"></div>
    <section aria-labelledby="fc-h-cert"><h2 class="h-card" id="fc-h-cert">Certificação</h2>
      <p class="muted small" style="margin:0 0 6px">Nesta página não há botão Guardar: cada campo fica guardado quando sai dele.</p>
      <div class="form-grid">
        ${fld('N.º do certificado', inp('fiscal_cert_numero', cfg.fiscal_cert_numero, 'id="fc-cert" type="number" min="0" max="9999" inputmode="numeric"') + '<div class="muted small">Atribuído pela AT. 0 enquanto não houver.</div>')}
        ${fld('NIF do produtor do programa', inp('fiscal_produtor_nif', cfg.fiscal_produtor_nif, 'id="fc-pnif" maxlength="9" inputmode="numeric"'))}
        ${fld('Nome do produtor do programa', inp('fiscal_produtor_nome', cfg.fiscal_produtor_nome, 'id="fc-pnome" maxlength="100"'), 's2')}
      </div>
      <p><a class="btn" href="/api/fiscal/chave-publica" download="chave-publica.txt">Descarregar chave pública (.txt)</a>
        <span class="muted">Anexa-se à declaração Modelo 24, com que se pede a certificação à AT.</span></p>
      <p class="muted small">Guia de certificação: <code>docs/certificacao/guia.md</code>, na pasta da aplicação.</p>
    </section>
    <section aria-labelledby="fc-h-series" id="fc-series"></section>
    <section aria-labelledby="fc-h-regras"><h2 class="h-card" id="fc-h-regras">Regras</h2>
      <div class="form-grid">
        ${fld('Limite da fatura simplificada (€)', inp('fiscal_fs_limite', cfg.fiscal_fs_limite, 'type="number" min="1" max="100" step="any"') + '<div class="muted small">A lei permite até 100 € a particulares.</div>')}
        ${fld('Ofertas', sel('oferta_modo', optsArr([['registo', 'Só ficam registadas'], ['fatura', 'Saem sempre na fatura']], cfg.oferta_modo)) + '<div class="muted small">Quando a consulta é toda oferecida: sem fatura, ou fatura com 100 % de desconto.</div>', 's2')}
        ${fld('Código de isenção das ofertas', sel('oferta_isencao', optsArr(['M99', 'M07'], cfg.oferta_isencao)) + '<div class="muted small">Confirme com o seu contabilista.</div>')}
        ${fld('MB WAY: código no SAF-T', sel('fiscal_mbway', optsArr(FC_MBWAY.some(o => o[0] === cfg.fiscal_mbway) ? FC_MBWAY : [...FC_MBWAY, cfg.fiscal_mbway], cfg.fiscal_mbway)), 's2')}
        <div class="s2 muted small fc-meios">Os outros meios de pagamento têm código fixo: ${meiosPagamento().filter(n => n !== 'MB WAY').map(n => `${esc(n)} <b>${FC_COD[n] || 'OU'}</b>`).join(' · ')}</div>
      </div>
    </section>
    <section aria-labelledby="fc-h-form"><h2 class="h-card" id="fc-h-form">Modo de formação</h2>
      <label class="check"><input type="checkbox" role="switch" id="fc-formacao" ${App.user.formacao ? 'checked' : ''}> Estou a dar formação (só nesta sessão)</label>
      <p class="muted" style="margin:2px 0 0">Enquanto estiver ligado, os documentos que emitir são de treino: saem numa série própria, marcados como formação, e não contam para as contas dos pacientes nem para o SAF-T. Desliga-se ao sair.</p>
    </section>
    <section aria-labelledby="fc-h-reg"><h2 class="h-card" id="fc-h-reg">Registo fiscal</h2><div id="fc-registo"></div></section>
  </div>`;

  // ---------- estado e o que falta ----------
  const ONDE = [[/certificado/i, '#fc-cert'], [/produtor/i, '#fc-pnif'], [/cl[ií]nica/i, '#/config/clinica'], [/s[ée]ries/i, '#fc-novaserie']];
  const topo = async () => {
    [est, series] = await Promise.all([GET('fiscal/estado'), GET('fiscal/series')]);
    if (!body.isConnected) return; // saiu deste ecrã enquanto a resposta vinha: não há onde desenhar
    const novo = seriesAnoNovo(series), novoTxt = novo && `Crie e comunique as séries de ${novo.ano}`;
    // a faixa do topo acompanha o que este ecrã acabou de mudar (produção, bloqueio)
    Object.assign(L().config, { fiscal_ambiente: est.ambiente, fiscal_bloqueio: est.bloqueada ? '1' : '0' }); faixaFiscal();
    const i = est.integridade || {}, probs = i.problemas || [];
    const falta = est.checklist.filter(x => !x.ok).length;
    $('#fc-topo').innerHTML = `<section aria-labelledby="fc-h-estado"><h2 class="h-card" id="fc-h-estado">Estado</h2>
      ${emProd() ? `<div class="alert info"><strong>Em produção</strong> — certificado n.º ${esc(est.cert_numero)}</div>`
        : '<div class="alert"><strong>Em preparação</strong> — os documentos não têm validade fiscal</div>'}
      <div class="row"><span>${i.ok === false ? `<b class="danger">${probs.length} problema${probs.length === 1 ? '' : 's'} nos documentos</b>` : '<b class="ok">Sem problemas nos documentos</b>'}
        <span class="muted">— ${esc(i.verificados ?? 0)} verificados${i.quando ? ' em ' + fmtDT(i.quando) : ''}${est.reposicoes ? ` · ${est.reposicoes} reposiç${est.reposicoes === 1 ? 'ão' : 'ões'} de cópia de segurança` : ''}</span></span>
        <button class="sm" id="fc-verificar">Verificar agora</button></div>
      ${probs.length ? `<ul class="fc-probs">${probs.slice(0, 5).map(p => `<li>${esc([p.serie, p.numero, p.problema].filter(Boolean).join(' — '))}</li>`).join('')}${probs.length > 5 ? `<li class="muted">e mais ${probs.length - 5}</li>` : ''}</ul>` : ''}
      ${est.bloqueada ? `<div class="alert danger" style="margin-top:8px"><strong>A emissão de documentos está bloqueada.</strong> A verificação encontrou documentos alterados ou em falta. Para voltar a emitir, descreva o que aconteceu e o que foi feito; fica no registo fiscal.
        <div class="field" style="margin-top:6px"><label class="f" for="fc-relato">O que aconteceu e o que foi feito</label><textarea id="fc-relato" rows="2" minlength="20" required></textarea></div>
        <button class="primary" id="fc-relatar">Registar e desbloquear</button></div>` : ''}
      ${novo ? `<div class="alert danger" style="margin-top:8px" id="fc-anonovo"><strong>${novoTxt}.</strong> ${novo.atrasado
        ? `Enquanto não existirem, os documentos continuam a sair nas séries de ${novo.ano - 1}.` : `A partir de 1 de janeiro os documentos passam a sair nas séries de ${novo.ano}, se já existirem e tiverem o código da AT.`}
        Faltam: ${esc(novo.tipos.join(', '))}. <a href="#fc-novaserie" data-onde>Nova série</a></div>` : ''}
    </section>
    ${emProd() ? '' : `<section aria-labelledby="fc-h-falta"><h2 class="h-card" id="fc-h-falta">O que falta para entrar em produção</h2>
      <ul class="fc-check">${est.checklist.map(x => { const onde = x.ok ? null : ONDE.find(([re]) => re.test(x.item));
        return `<li><span class="badge ${x.ok ? 'ok' : 'danger'}">${x.ok ? 'Feito' : 'Falta'}</span><span>${esc(x.item)}${x.detalhe ? ` <span class="muted">(${esc(x.detalhe)})</span>` : ''}${onde ? ` <a href="${onde[1]}" data-onde>Resolver</a>` : ''}</span></li>`; }).join('')}
        ${novo ? `<li><span class="badge ${novo.atrasado ? 'danger">Falta' : 'warn">Em breve'}</span><span>${novoTxt} <span class="muted">(${esc(novo.tipos.join(', '))})</span> <a href="#fc-novaserie" data-onde>Resolver</a></span></li>` : ''}</ul>
      <div class="row"><button class="primary" id="fc-producao" ${est.pronto ? '' : 'disabled'} aria-describedby="fc-prod-nota">Entrar em produção</button>
        <span class="muted" id="fc-prod-nota">${est.pronto ? 'Está tudo pronto. Depois de entrar não há volta atrás.' : `Fica disponível quando ${falta === 1 ? 'o ponto em falta estiver feito' : `os ${falta} pontos em falta estiverem feitos`}.`}</span></div>
    </section>`}`;
    $('#fc-verificar').onclick = async () => {
      const r = await act(() => POST('fiscal/verificar'));
      await tudo(); toast(r.ok ? `${r.verificados} documentos verificados, sem problemas` : `${r.problemas.length} problema(s) de integridade`, !r.ok); $('#fc-verificar')?.focus();
    };
    if (est.bloqueada) $('#fc-relatar').onclick = async () => {
      await act(async () => { try { await POST('fiscal/verificar', { relato: $('#fc-relato').value }); } catch (e) { marcarInvalido($('#fc-topo'), e.message); throw e; } }, 'Registado. Já pode emitir documentos.');
      App.dirty = false; await tudo(); $('#fc-verificar').focus();
    };
    // ligações da lista: as desta página levam o foco ao campo; as outras são navegação normal
    for (const a of $$('[data-onde]', $('#fc-topo'))) if (!a.getAttribute('href').startsWith('#/')) a.onclick = e => { e.preventDefault(); const t = $(a.getAttribute('href')); t.scrollIntoView({ block: 'center' }); t.focus(); };
    if (!emProd()) $('#fc-producao').onclick = () => modal({ title: 'Entrar em produção', size: 'sm', semCtrlS: true, semAlteracoes: true,
      body: `<p>A partir de agora os documentos passam a ter validade fiscal e a contar para a AT.</p>
        <ul><li><b>Não há volta atrás</b>: a aplicação não regressa à preparação.</li><li>As séries de preparação fecham; os documentos de teste ficam guardados, mas fora do SAF-T.</li><li>Só se emite nas séries de produção com código de validação da AT.</li></ul>
        <label class="check"><input type="checkbox" id="fc-sei" required> Percebi que não há volta atrás</label>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Entrar em produção', cls: 'danger', onClick: async c => {
        if (!$('#fc-sei', c.body).checked) throw new Error('Confirme que percebeu que não há volta atrás');
        await POST('fiscal/producao'); toast('A aplicação está em produção'); await tudo();
      } }] });
  };

  // ---------- séries ----------
  const semDocs = s => s.ultimo === (s.num_inicial || 1) - 1;
  const nomeSerie = s => `${s.tipo_doc} ${s.identificador}`;
  const estadoSerie = s => s.estado !== 'A' ? '<span class="badge">Fechada</span>'
    : s.ambiente === 'producao' && !s.codigo_validacao ? '<span class="badge danger">Falta o código</span>'
    : /^AA/.test(s.codigo_validacao || '') ? '<span class="badge warn">Código de teste</span>' : '<span class="badge ok">Ativa</span>';
  const colsSerie = [
    { h: 'Documento', f: s => `<b>${esc((FC_TIPOS.find(t => t[0] === s.tipo_doc) || [])[1] || s.tipo_doc)}</b> <span class="muted">${esc(s.tipo_doc)}</span>` },
    { h: 'Série', f: s => esc(s.identificador) },
    { h: 'Ambiente', f: s => (s.ambiente === 'producao' ? 'Produção' : 'Preparação') + (s.tipo_serie === 'F' ? ' · formação' : '') },
    { h: 'Código de validação AT', f: s => s.estado === 'A' && semDocs(s)
      ? `<div><input class="fc-cod" data-cod="${s.id}" id="fc-cod-${s.id}" value="${esc(s.codigo_validacao || '')}" aria-label="Código de validação AT da série ${esc(nomeSerie(s))}" placeholder="${s.ambiente === 'producao' ? 'colar o código' : 'opcional'}" autocomplete="off" spellcheck="false"></div>`
      : s.codigo_validacao ? `<code>${esc(s.codigo_validacao)}</code>` : '<span class="muted">—</span>' },
    { h: 'Último n.º', cls: 'right', f: s => esc(s.ultimo) },
    { h: 'Estado', f: estadoSerie },
  ];
  const desenharSeries = async () => {
    series = await GET('fiscal/series');
    if (!body.isConnected) return;
    const ordem = s => FC_TIPOS.findIndex(t => t[0] === s.tipo_doc);
    const ativas = series.filter(s => s.estado === 'A'), fechadas = series.filter(s => s.estado !== 'A');
    const linhas = ativas.sort((a, b) => ordem(a) - ordem(b) || a.id - b.id);
    // tipos sem série de produção: em produção, os da lista de verificação são um bloqueio
    const sem = FC_TIPOS.filter(([t]) => !ativas.some(s => s.tipo_doc === t && s.ambiente === 'producao' && s.tipo_serie !== 'F'));
    const semObrig = sem.some(([t]) => !['FS', 'ND', 'PF'].includes(t));
    const pedir = ativas.filter(s => s.ambiente === 'producao' && !s.codigo_validacao);
    $('#fc-series').innerHTML = `<div class="row between"><h2 class="h-card" id="fc-h-series">Séries</h2><span class="row">${ativas.length ? '<button id="fc-fechar">Fechar série</button>' : ''}<button id="fc-novaserie">Nova série</button></span></div>
      ${linhas.length ? `<div class="tbl-wrap">${table(linhas, colsSerie, { caption: 'Séries ativas por tipo de documento' })}</div>` : ''}
      ${emProd() && sem.length ? `<p class="${semObrig ? 'danger' : 'muted'}" style="margin:6px 0 0">Sem série de produção, não se ${semObrig ? 'pode' : 'podem'} emitir: ${esc(sem.map(t => t[1]).join(', '))}.</p>` : ''}
      ${linhas.length ? '' : '<p class="muted" style="margin:0">Em preparação as séries criam-se sozinhas ao emitir. Para entrar em produção, crie aqui as séries de produção e cole o código de cada uma.</p>'}
      ${fechadas.length ? `<details class="legenda" style="margin-top:8px"><summary>Séries fechadas (${fechadas.length})</summary><div class="tbl-wrap">${table(fechadas, colsSerie, { caption: 'Séries fechadas' })}</div></details>` : ''}
      <div class="fc-ajuda"><b>Como obter o código.</b> No Portal das Finanças, em <b>Comunicação de Séries Documentais</b>, registe cada série e cole aqui o código que a AT devolve. Tipo de série: Normal (Formação, nas séries de formação). Meio de processamento: programa informático de faturação${est.cert_numero ? `, certificado n.º ${esc(est.cert_numero)}` : ''}.
        ${pedir.length ? `Valores a introduzir lá:${table(pedir, [
          { h: 'Série', f: s => `<code class="copia">${esc(s.identificador)}</code>` },
          { h: 'Tipo de documento', f: s => `<code class="copia">${esc(s.tipo_doc)}</code>` },
          { h: 'Tipo de série', f: s => s.tipo_serie === 'F' ? 'Formação' : 'Normal' },
          { h: 'Início da numeração', f: s => `<code class="copia">${esc(s.num_inicial || 1)}</code>` },
          { h: 'Data prevista de início', f: s => `<code class="copia">${esc(s.data_prevista || String(s.criado_em).slice(0, 10))}</code>` }], { caption: 'Séries por comunicar à AT' })}` : ''}</div>`;
    const sec = $('#fc-series');
    $$('[data-cod]', sec).forEach(i => i.onchange = async () => {
      i.value = i.value.trim().toUpperCase(); if (!i.value) return;
      const r = await fcGravar(i, () => PUT('fiscal/series/' + i.dataset.cod, { codigo_validacao: i.value }));
      if (!r) return;
      toast(r.aviso || 'Código guardado', !!r.aviso); await tudo(); $('#' + i.id)?.focus();
    });
    if (ativas.length) $('#fc-fechar').onclick = () => modal({ title: 'Fechar série', size: 'sm', semCtrlS: true, semAlteracoes: true,
      body: `${fld('Série a fechar', `<select id="fc-qual">${optsArr(linhas.map(s => [s.id, `${nomeSerie(s)}${s.ambiente === 'producao' ? '' : ' (preparação)'}`]))}</select>`)}
        <p>Uma série fechada não volta a abrir e o identificador não pode ser usado outra vez. Para continuar a emitir esse tipo de documento vai precisar de uma série nova.</p>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Fechar série', cls: 'danger', onClick: async c => { await PUT('fiscal/series/' + $('#fc-qual', c.body).value, { estado: 'F' }); toast('Série fechada'); await tudo(); } }] });
    $('#fc-novaserie').onclick = () => {
      const tem = t => ativas.some(s => s.tipo_doc === t && s.ambiente === 'producao' && s.tipo_serie !== 'F');
      const ano = seriesAnoNovo(series)?.ano || new Date().getFullYear(); // em dezembro, com as séries deste ano feitas, propõe as do ano seguinte
      modal({ title: 'Nova série de produção', size: 'sm', body: `<form onsubmit="return false">
        ${emProd() ? `<label class="check"><input type="checkbox" name="formacao" id="fc-serie-f" aria-describedby="fc-serie-f-nota"> Série de formação</label>
          <p class="muted small" id="fc-serie-f-nota" style="margin:0 0 8px">Para os documentos de treino do modo de formação. Comunica-se à AT como série de formação e também precisa de código.</p>` : ''}
        ${fld('Identificador *', inp('identificador', ano, 'required maxlength="35"') + '<div class="muted small">Normalmente o ano. Não pode repetir um identificador já usado.</div>')}
        <fieldset class="fc-tipos"><legend class="f">Tipos de documento</legend>${FC_TIPOS.map(([t, n]) => `<label class="check"><input type="checkbox" name="${t}" ${!tem(t) && !['ND', 'PF'].includes(t) ? 'checked' : ''}> ${n}</label>`).join('')}</fieldset>
        ${fld('Data prevista de início', inp('data_prevista', ano > new Date().getFullYear() ? `${ano}-01-01` : isoDate(), 'type="date"'))}</form>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Criar', cls: 'primary', onClick: async c => {
        const f = readForm(c.body), tipos = FC_TIPOS.map(t => t[0]).filter(t => f[t]);
        if (!String(f.identificador).trim()) throw new Error('Preencha: Identificador');
        if (!tipos.length) throw new Error('Escolha pelo menos um tipo de documento');
        const feitas = [];
        try { for (const t of tipos) { await POST('fiscal/series', { tipo_doc: t, identificador: String(f.identificador).trim(), ambiente: 'producao', tipo_serie: f.formacao ? 'F' : 'N', data_prevista: f.data_prevista || null }); feitas.push(t); } }
        catch (e) { if (feitas.length) { await tudo(); e.message = `Criadas: ${feitas.join(', ')}. ${e.message}`; } throw e; }
        toast(`${feitas.length} série${feitas.length === 1 ? '' : 's'} criada${feitas.length === 1 ? '' : 's'}: falta colar o código de cada uma`); await tudo();
      } }],
      // série de formação: propõe um identificador próprio (F + ano), porque o do ano já é o das séries normais
      onOpen: c => { const cb = $('#fc-serie-f', c.body), id = $('[name=identificador]', c.body); if (cb) cb.onchange = () => { if ([String(ano), 'F' + ano].includes(id.value.trim())) id.value = (cb.checked ? 'F' : '') + ano; }; } });
    };
  };

  const registo = async () => {
    const ev = await GET('fiscal/eventos');
    if (body.isConnected) $('#fc-registo').innerHTML = `<div class="tbl-wrap" style="max-height:260px">${table(ev.slice(0, 30), [{ h: 'Quando', cls: 'nowrap', f: e => fmtDT(e.quando) }, { h: 'Quem', f: e => esc(e.user_nome || 'Sistema') },
      { h: 'O quê', f: e => esc(e.tipo) }, { h: 'Detalhe', f: e => esc(fcDetalhe(e.detalhe)) }], { empty: 'Ainda sem eventos', caption: 'Últimos eventos fiscais' })}</div>`;
  };
  // topo primeiro: as séries usam o estado (ambiente, n.º do certificado)
  const tudo = async () => { await topo(); await Promise.all([desenharSeries(), registo()]); };

  // ---------- certificação e regras: gravam ao sair do campo ----------
  for (const i of $$('.fc [name]', body)) i.onchange = async () => {
    if (await fcGravar(i, () => PUT('fiscal/config', { [i.name]: i.value.trim() }))) { toast('Guardado'); await Promise.all([topo(), registo()]); }
  };
  $('#fc-formacao').onchange = async e => {
    const ativo = e.target.checked;
    try { await act(() => POST('fiscal/formacao', { ativo }), ativo ? 'Modo de formação ligado' : 'Modo de formação desligado'); App.user.formacao = ativo ? 1 : 0; faixaFiscal(); }
    catch { e.target.checked = !ativo; }
  };
  await tudo();
}

// ---------- SAF-T ----------
if (typeof route === 'function') route('saft', async view => {
  if (App.user.perfil !== 'admin') { view.innerHTML = `<div class="page-head"><h1>Faturação</h1></div>${secTabs(SEC_FAT, '#/saft')}<div class="card"><div class="empty">Só os administradores exportam o SAF-T.</div></div>`; return; }
  const h = new Date(), ant = new Date(h.getFullYear(), h.getMonth() - 1, 1); // por omissão, o mês anterior
  const anos = Array.from({ length: 6 }, (_, k) => String(h.getFullYear() - k));
  view.innerHTML = `<div class="page-head"><h1>Faturação</h1></div>${secTabs(SEC_FAT, '#/saft')}
    <div class="card">
      <div class="row" style="align-items:flex-end">
        ${fld('Mês', `<select id="sf-mes">${optsArr(MESES.map((m, k) => [k + 1, m]), ant.getMonth() + 1)}</select>`)}
        ${fld('Ano', `<select id="sf-ano">${optsArr(anos, ant.getFullYear())}</select>`)}
        <div class="field"><button id="sf-verificar">Verificar</button></div>
        <div class="field"><button class="primary" id="sf-exportar" disabled aria-describedby="sf-nota">Exportar SAF-T</button></div>
      </div>
      <p id="sf-prazo" style="margin:0 0 6px"></p>
      <div id="sf-res" role="status" aria-live="polite"><p class="muted" id="sf-nota" style="margin:0">Verifique o mês antes de exportar.</p></div>
      <p class="muted small" style="margin:10px 0 0">Onde se envia: Portal das Finanças → e-Fatura → Enviar ficheiro SAF-T.</p>
    </div>
    <div class="card"><h2 class="h-card">Exportações feitas</h2><div id="sf-hist" class="tbl-wrap"></div></div>`;
  const per = () => `ano=${$('#sf-ano').value}&mes=${$('#sf-mes').value}`;
  let enviados = await GET('saft/enviados'); // { 'AAAA-MM': { em, por } }: meses que o administrador marcou como entregues à AT
  const chaveMes = () => `${$('#sf-ano').value}-${pad($('#sf-mes').value)}`;
  const marcar = async enviado => {
    enviados = await act(() => POST('saft/enviado', { ano: Number($('#sf-ano').value), mes: Number($('#sf-mes').value), enviado }), enviado ? 'Mês marcado como enviado à AT' : 'O mês voltou a ficar por enviar');
    prazo(); await hist(); $('#sf-marcar')?.focus();
  };
  const nota = (html, cls = 'muted') => { $('#sf-res').innerHTML = `<p class="${cls}" id="sf-nota" style="margin:0">${html}</p>`; };
  const falha = (oque, e) => nota(`<b>Não foi possível ${oque}.</b> ${esc(e.message || 'Tente outra vez dentro de momentos.')}`, 'alert danger');
  const prazo = () => {
    const p = saftPrazo(Number($('#sf-ano').value), Number($('#sf-mes').value)), ate = `Enviar à AT até dia ${p.dia} de ${MESES[p.mes - 1]}${p.ano !== h.getFullYear() ? ' de ' + p.ano : ''}`;
    const env = enviados[chaveMes()];
    // vermelho só enquanto o mês estiver por enviar; depois de marcado fica azul (feito) e pode desfazer-se
    $('#sf-prazo').innerHTML = env ? `<b class="ok">Enviado à AT</b> <span class="muted">— marcado em ${fmtDT(env.em)}${env.por ? ' por ' + esc(env.por) : ''}.</span> <button class="sm" id="sf-marcar" data-enviado="0">Desfazer</button>`
      : !p.fechado ? `<span class="muted">${ate}. Este mês ainda não acabou: exporte depois do último dia.</span>`
      : `${p.dias < 0 ? `<b class="danger">${ate}: o prazo terminou há ${fcDias(-p.dias)}.</b>` : `<b>${ate}</b>; ${p.dias ? `faltam ${fcDias(p.dias)}` : 'termina hoje'}.`} <button class="sm" id="sf-marcar" data-enviado="1" title="Depois de entregar o ficheiro no Portal das Finanças">Marcar como enviado à AT</button>`;
    const b = $('#sf-marcar'); if (b) b.onclick = () => marcar(b.dataset.enviado === '1');
  };
  const mudou = () => { prazo(); $('#sf-exportar').disabled = true; nota('Verifique o mês antes de exportar.'); };
  $('#sf-ano').onchange = $('#sf-mes').onchange = mudou;
  const hist = async () => {
    const ev = (await GET('fiscal/eventos')).filter(e => /saf-?t/i.test(e.tipo + ' ' + (e.detalhe || '')));
    // estado de cada exportação mensal: enviado (azul), por enviar com o mês já acabado (vermelho) ou nada (mês a decorrer, exportação anual)
    const estado = e => { const m = /^exporta/.test(e.tipo) && /^(\d{4})-(\d\d)\b/.exec(e.detalhe || ''); if (!m) return '';
      const env = enviados[m[0]]; return env ? `<span class="badge ok">Enviado em ${fmtDate(env.em)}</span>` : saftPrazo(Number(m[1]), Number(m[2])).fechado ? '<span class="badge danger">Por enviar</span>' : '<span class="muted">Mês a decorrer</span>'; };
    if ($('#sf-hist')) $('#sf-hist').innerHTML = table(ev, [{ h: 'Quando', cls: 'nowrap', f: e => fmtDT(e.quando) }, { h: 'Quem', f: e => esc(e.user_nome || 'Sistema') },
      { h: 'Registo', f: e => /^exporta/.test(e.tipo) ? esc(fcDetalhe(e.detalhe) || e.tipo) : `${esc(e.tipo)}: ${esc(e.detalhe)}` }, { h: 'Envio à AT', cls: 'nowrap', f: estado }],
      { empty: 'Ainda não exportou nenhum SAF-T', caption: 'Exportações SAF-T e meses marcados como enviados' });
  };
  $('#sf-verificar').onclick = async () => {
    const b = $('#sf-exportar'), v = $('#sf-verificar'); b.disabled = v.disabled = true;
    let r; try { r = await GET('saft/verificar?' + per()); } catch (e) { return falha('verificar', e); } finally { v.disabled = false; v.focus(); }
    const ps = r.problemas || [], erros = ps.filter(p => p.nivel === 'erro'), s = r.resumo || {};
    const f = (l, v) => `<div class="fact"><div class="l">${l}</div><div class="v">${v}</div></div>`;
    $('#sf-res').innerHTML = `<div class="facts">${f('Faturas', esc(s.faturas ?? 0))}${f('Notas de crédito', esc(s.notas_credito ?? 0))}${f('Recibos', esc(s.recibos ?? 0))}${f('Orçamentos', esc(s.orcamentos ?? 0))}${f('Total a crédito', eur(s.total_credito))}${f('Total a débito', eur(s.total_debito))}</div>
      ${ps.length ? `<ul class="fc-probs">${ps.map(p => `<li><span class="badge ${p.nivel === 'erro' ? 'danger' : 'warn'}">${p.nivel === 'erro' ? 'Erro' : 'Aviso'}</span> ${esc(p.texto)}</li>`).join('')}</ul>` : ''}
      ${(s.faturas || 0) + (s.notas_credito || 0) === 0 && !erros.length ? '<div class="alert" style="margin:0 0 6px"><strong>Mês sem faturação.</strong> A lei manda comunicar à AT que não houve faturas neste mês. Isso faz-se no Portal das Finanças; a aplicação não o faz por si. Confirme com o seu contabilista onde.</div>' : ''}
      <p id="sf-nota" style="margin:0" class="${erros.length ? 'danger bold' : 'ok bold'}">${erros.length ? `Corrija ${erros.length === 1 ? 'o erro' : `os ${erros.length} erros`} para poder exportar.` : ps.length ? 'Pode exportar. Os avisos não impedem a exportação.' : 'Tudo certo: pode exportar.'}</p>`;
    b.disabled = erros.length > 0; if (!b.disabled) b.focus();
  };
  // descarrega por fetch (e não por ligação) para um erro do servidor aparecer no ecrã em vez de num ficheiro
  $('#sf-exportar').onclick = async () => {
    const b = $('#sf-exportar'); b.disabled = true;
    try {
      const r = await fetch('/api/saft?' + per());
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw Object.assign(new Error(d.erro || `Erro ${r.status}`), { status: r.status }); }
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob());
      a.download = (/filename="?([^";]+)/.exec(r.headers.get('content-disposition') || '') || [])[1] || `SAFT-PT_${$('#sf-ano').value}-${pad($('#sf-mes').value)}.xml`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('SAF-T exportado. Falta enviá-lo no Portal das Finanças.'); b.disabled = false; b.focus();
    } catch (e) { return falha('exportar', e.message === 'Failed to fetch' ? new Error('Sem ligação ao servidor') : e); }
    await hist();
  };
  prazo(); await hist();
});
