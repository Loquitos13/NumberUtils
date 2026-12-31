'use strict';
/* Área do paciente › Documentos: o que a clínica enviou para assinar em casa (consentimentos, RGPD, autorização de imagem, orçamentos),
   o questionário de saúde (anamnese) quando falta ou está antigo, e os documentos já assinados. O encarregado assina pelos dependentes
   escolhendo a pessoa em «A ver». Usa as peças de portal.js (window.Portal) e a caixa de assinatura de assinatura.js. */
(function () {
  var P = window.Portal, h = P.h, E = P.E;
  var porAssinar = {}; // pessoa → n.º de documentos por assinar (para a aba)
  function pessoa() { return E.estado && E.estado.sessao ? E.estado.sessao.pessoa : 0; }
  function rotuloAba() { var n = porAssinar[pessoa()]; return n ? 'Documentos (' + n + ')' : 'Documentos'; }
  P.ABAS.splice(2, 0, ['documentos', rotuloAba]);
  P.ECRAS.documentos = ecraDocumentos;
  function contar(l) { var n = l.por_assinar.length + (l.anamnese ? 1 : 0), p = pessoa(), mudou = porAssinar[p] !== n; porAssinar[p] = n; if (mudou) P.moldura(); }
  // ao entrar (e ao mudar de pessoa) vê-se logo na aba se há algo por assinar
  var visto = {};
  setInterval(function () {
    var p = pessoa();
    if (!p || visto[p] || E.aba === 'documentos') return;
    visto[p] = true;
    P.api('GET', 'assinar').then(contar, function () { /* sem a secção (versão antiga do servidor): a aba fica sem contagem */ });
  }, 800);

  function dataHora(s) { return s ? P.dataCurta(s) + ' às ' + s.slice(11, 16) : ''; }
  async function ecraDocumentos() {
    P.mostrar(h('p', { cls: 'carregar' }, 'A carregar os documentos…'));
    var l;
    try { l = await P.api('GET', 'assinar'); } catch (e) { if (E.estado.sessao) P.mostrar(h('p', { cls: 'msg erro' }, e.message)); return; }
    if (E.aba !== 'documentos') return;
    contar(l);
    var nos = [h('h1', null, P.eConta() ? 'Os meus documentos' : 'Documentos de ' + P.primeiroNome()), h('h2', null, 'Por assinar')];
    var pend = l.por_assinar.map(function (d) {
      return h('div', { cls: 'c porassinar' }, [h('div', { cls: 'cab' }, [h('div', null, [h('div', { cls: 't' }, d.titulo), h('div', { cls: 'muted peq' }, d.tipo_nome + ' · enviado em ' + P.dataCurta(d.criado_em))]), h('span', { cls: 'etq alerta' }, 'Por assinar')]),
        h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b p', onclick: function () { abrir(d.id); } }, d.tipo === 'anamnese' ? 'Responder e assinar' : 'Ler e assinar'))]);
    });
    if (l.anamnese) pend.push(h('div', { cls: 'c porassinar' }, [h('div', { cls: 'cab' }, [h('div', null, [h('div', { cls: 't' }, 'Questionário de saúde'),
      h('div', { cls: 'muted peq' }, l.anamnese.motivo === 'antiga' ? 'Preencheu-o há mais de ' + l.anamnese.meses + ' meses. Confirme se alguma coisa mudou.' : 'Alergias, doenças e medicação: ajuda o médico a tratá-lo em segurança.')]), h('span', { cls: 'etq alerta' }, 'Por preencher')]),
    h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b p', onclick: function () { assinarEcra({ tipo: 'anamnese', titulo: 'Questionário de saúde', form: l.anamnese.form, menor: l.anamnese.menor }, 'assinar/anamnese'); } }, 'Responder e assinar'))]));
    if (pend.length) nos = nos.concat(pend);
    else nos.push(h('div', { cls: 'c vazio' }, h('p', null, 'Não tem documentos por assinar. Quando a clínica lhe enviar um consentimento ou um orçamento, aparece aqui.')));
    nos.push(h('h2', null, 'Assinados'));
    if (l.assinados.length) nos.push(h('ul', { cls: 'lista' }, l.assinados.map(function (d) {
      return h('li', { cls: 'fatura' }, [h('div', null, [h('div', { cls: 't' }, d.titulo), h('div', { cls: 'muted peq' }, 'Assinado em ' + dataHora(d.assinado_em) + (d.tipo === 'anamnese' && !d.validacao ? ' · a clínica ainda vai confirmar' : ''))]),
        h('a', { cls: 'b', href: P.comPessoa('/portal/api/assinar/' + d.id + '/html'), target: '_blank', rel: 'noopener', 'aria-label': 'Ver ou imprimir ' + d.titulo }, 'Ver / imprimir')]);
    })));
    else nos.push(h('div', { cls: 'c vazio' }, h('p', null, 'Ainda não assinou nenhum documento.')));
    P.mostrar(nos);
  }
  async function abrir(id) {
    var d;
    try { d = await P.api('GET', 'assinar/' + id); } catch (e) { P.aviso(e.message, true); return; }
    assinarEcra(d, 'assinar/' + id);
  }
  // ler (ou responder), escrever o nome e assinar com o dedo
  function assinarEcra(d, destino) {
    var s = E.estado.sessao, conta = s.pessoas.filter(function (p) { return p.id === s.conta; })[0], porOutro = s.pessoa !== s.conta;
    var an = d.tipo === 'anamnese' ? formularioAnamnese(d.form) : null;
    var nome = h('input', { type: 'text', maxlength: 120, autocomplete: 'name', value: conta ? conta.nome : '' });
    var pad = criarAssinatura({ rotulo: 'Caixa de assinatura' });
    var erro = h('p', { cls: 'msg erro', role: 'alert', hidden: true });
    var assinar = h('button', { type: 'button', cls: 'b p' }, 'Assinar');
    var recusar = d.id ? h('button', { type: 'button', cls: 'b' }, 'Não quero assinar') : null;
    function falha(m) { erro.textContent = m; erro.hidden = !m; if (m) erro.scrollIntoView({ block: 'nearest' }); }
    assinar.addEventListener('click', async function () {
      if (assinar.disabled) return;
      falha('');
      var corpo = { nome: nome.value.trim() };
      try {
        if (an) corpo.respostas = an.ler();
        if (corpo.nome.length < 3) throw new Error('Escreva o seu nome completo.');
        if (pad.vazia()) throw new Error('Falta a assinatura: assine na caixa com o dedo.');
        corpo.assinatura = pad.png();
        assinar.disabled = true;
        await P.api('POST', destino, corpo);
      } catch (e) { assinar.disabled = false; if (!(e.status === 401 && e.codigo === 'sessao')) falha(e.message); return; }
      P.aviso(d.tipo === 'anamnese' ? 'Enviado. Obrigado.' : 'Documento assinado. Obrigado.'); P.ir('documentos');
    });
    if (recusar) recusar.addEventListener('click', P.acao(recusar, async function () {
      if (!recusar.dataset.certo) { recusar.dataset.certo = '1'; recusar.textContent = 'Confirmar: não assino'; return; }
      await P.api('POST', destino + '/recusar', {}); P.aviso('Ficou registado que não assinou.'); P.ir('documentos');
    }));
    P.mostrar([h('p', null, h('button', { type: 'button', cls: 'b ghost', onclick: function () { P.ir('documentos'); } }, '← Voltar aos documentos')),
      h('h1', null, d.titulo),
      porOutro ? h('p', { cls: 'msg' }, 'Está a assinar em nome de ' + P.primeiroNome() + ', como encarregado de educação ou representante legal.') : null,
      h('div', { cls: 'c doc-folha' }, an ? [h('p', { cls: 'muted' }, 'Responda às perguntas. As respostas são confidenciais e só a clínica as vê.'), an.el] : textoDocumento(d.texto)),
      h('div', { cls: 'c' }, [P.campo(porOutro ? 'O seu nome (quem assina)' : 'Nome de quem assina', nome), h('div', { cls: 'f-ass' }, 'Assinatura'), pad.el,
        h('p', { cls: 'muted peq' }, d.nota_assinatura || 'Assinatura manuscrita digitalizada: fica guardada com a data, a hora e um resumo do documento.'),
        erro, h('div', { cls: 'acoes' }, [recusar, assinar])])]);
    window.scrollTo(0, 0);
  }
})();
