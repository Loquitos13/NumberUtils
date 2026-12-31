'use strict';
/* Área do paciente. Sem bibliotecas; o DOM constrói-se com h() (texto sempre como texto, nunca HTML) e nada se guarda no navegador:
   a sessão é um cookie HttpOnly e os dados vivem só na memória desta página. */
(function () {
  var app = document.getElementById('app'), abas = document.getElementById('abas');
  var E = { estado: null, aba: 'consultas' };
  var DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  var DIAS_C = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

  // ---------- utilitários ----------
  function h(tag, attrs, filhos) {
    var el = document.createElement(tag), k;
    for (k in attrs || {}) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'cls') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'required' || k === 'selected') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    [].concat(filhos == null ? [] : filhos).forEach(function (f) { if (f != null && f !== false) el.appendChild(typeof f === 'object' ? f : document.createTextNode(String(f))); });
    return el;
  }
  function mostrar(nos) { app.textContent = ''; var sp = seletorPessoa(); if (sp) app.appendChild(sp); [].concat(nos).forEach(function (n) { if (n) app.appendChild(n); }); }
  // quem tem dependentes (filhos) escolhe de quem são as consultas, as marcações e o perfil que está a ver
  function seletorPessoa() {
    var s = E.estado && E.estado.sessao;
    if (!s || s.pessoas.length < 2 || definirToken) return null;
    var sel = h('select', { id: 'pessoa' }, s.pessoas.map(function (p) { return h('option', { value: String(p.id), selected: p.id === s.pessoa }, p.nome + (p.id === s.conta ? ' (eu)' : '')); }));
    sel.addEventListener('change', async function () {
      var id = Number(sel.value);
      try { await api('POST', 'pessoa', { id: id }); s.pessoa = id; } catch (e) { aviso(e.message, true); }
      E.mudar = null; desenhar();
    });
    return h('div', { cls: 'c pessoa' }, [h('label', { cls: 'f', for: 'pessoa' }, 'A ver'), sel]);
  }
  function eConta() { var s = E.estado.sessao; return s.pessoa === s.conta; }
  function primeiroNome() { var s = E.estado.sessao, p = s.pessoas.filter(function (x) { return x.id === s.pessoa; })[0]; return p ? p.nome.split(/\s+/)[0] : ''; }
  function comPessoa(url) { return url + (url.indexOf('?') < 0 ? '?' : '&') + 'p=' + E.estado.sessao.pessoa; }
  function dataDe(iso) { var p = iso.slice(0, 10).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
  function dataLonga(iso) { var d = dataDe(iso); return DIAS[d.getDay()] + ', ' + d.getDate() + ' de ' + MESES[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' de ' + d.getFullYear() : ''); }
  function dataCurta(iso) { return iso.slice(0, 10).split('-').reverse().join('/'); }
  function euros(v) { return (Number(v) || 0).toFixed(2).replace('.', ',') + ' €'; }
  function maiuscula(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function iniciais(nome) { var p = String(nome || '').trim().split(/\s+/); return ((p[0] || '').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase(); }

  var tAviso;
  function aviso(txt, erro) {
    var a = document.getElementById('aviso');
    a.textContent = txt; a.className = 'aviso' + (erro ? ' erro' : ''); a.hidden = false;
    clearTimeout(tAviso); tAviso = setTimeout(function () { a.hidden = true; }, erro ? 7000 : 4000);
  }
  // pedido à API do portal: devolve o JSON ou lança um erro com a mensagem do servidor; sessão terminada → volta à entrada
  async function api(metodo, caminho, corpo, binario) {
    var o = { method: metodo, credentials: 'same-origin', headers: {} }, ses = E.estado && E.estado.sessao;
    if (ses && ses.pessoa) o.headers['X-Pessoa'] = String(ses.pessoa); // a pessoa que esta janela está a ver (a conta ou um dependente)
    if (binario) { o.body = corpo; o.headers['Content-Type'] = 'application/octet-stream'; }
    else if (corpo) { o.body = JSON.stringify(corpo); o.headers['Content-Type'] = 'application/json'; }
    var r;
    try { r = await fetch('/portal/api/' + caminho, o); } catch (e) { throw new Error('Sem ligação. Verifique a Internet e tente outra vez.'); }
    var j = {};
    try { j = await r.json(); } catch (e) { /* resposta sem corpo */ }
    if (r.ok) return j;
    var err = new Error(j.erro || 'Não foi possível concluir. Tente outra vez.'); err.status = r.status; err.codigo = j.codigo;
    if (r.status === 401 && j.codigo === 'sessao') { E.estado.sessao = null; desenhar(); aviso('A sessão terminou. Entre de novo.', true); }
    throw err;
  }
  // botão que faz um pedido: fica desativado enquanto corre e mostra o erro num aviso
  function acao(botao, fn) {
    return async function (ev) {
      if (ev) ev.preventDefault();
      if (botao.disabled) return;
      botao.disabled = true;
      try { await fn(); } catch (e) { if (!(e.status === 401 && e.codigo === 'sessao')) aviso(e.message, true); }
      botao.disabled = false;
    };
  }
  function campo(rotulo, input, dica) {
    var id = input.id || (input.id = 'c' + Math.random().toString(36).slice(2, 8));
    return h('div', null, [h('label', { cls: 'f', for: id }, [rotulo, dica ? h('span', { cls: 'dica' }, dica) : null]), input]);
  }
  function formulario(filhos, aoEnviar) {
    var f = h('form', { novalidate: true }, filhos), b = f.querySelector('button[type="submit"]');
    f.addEventListener('submit', acao(b, aoEnviar));
    return f;
  }

  // ---------- moldura ----------
  function moldura() {
    var est = E.estado, s = est.sessao, c = est.clinica;
    document.getElementById('clinica').textContent = c.nome;
    document.title = 'Área do paciente — ' + c.nome;
    var rod = document.getElementById('rodape'); rod.textContent = '';
    rod.appendChild(document.createTextNode([c.nome, c.morada].filter(Boolean).join(' · ')));
    if (c.telefone) { rod.appendChild(document.createTextNode(' · ')); rod.appendChild(h('a', { href: 'tel:' + c.telefone.replace(/[^\d+]/g, '') }, c.telefone)); }
    var pessoa = s && !definirToken ? s.pessoas.filter(function (p) { return p.id === s.conta; })[0] : null;
    var quem = document.getElementById('quem'); quem.hidden = !pessoa; quem.textContent = pessoa ? pessoa.nome : '';
    document.getElementById('sair').hidden = !s || !!definirToken;
    abas.hidden = !pessoa; abas.textContent = '';
    if (pessoa) ABAS.forEach(function (a) {
      abas.appendChild(h('button', { type: 'button', 'aria-current': E.aba === a[0] ? 'page' : null, onclick: function () { E.mudar = null; ir(a[0]); } }, typeof a[1] === 'function' ? a[1]() : a[1]));
    });
  }
  function ir(aba) { E.aba = aba; desenhar(); app.focus(); window.scrollTo(0, 0); }
  function desenhar() {
    moldura();
    var s = E.estado.sessao;
    if (definirToken) return ecraDefinir();
    if (!s) return ecraEntrar();
    return (ECRAS[E.aba] || ecraConsultas)();
  }
  document.getElementById('sair').addEventListener('click', async function () {
    try { await api('POST', 'sair'); } catch (e) { /* sai na mesma */ }
    E.estado.sessao = null; E.aba = 'consultas'; E.mudar = null; desenhar();
  });
  async function recarregarEstado() { E.estado = await api('GET', 'estado'); }

  // ---------- entrar ----------
  function inEmail(valor) { return h('input', { type: 'email', inputmode: 'email', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 200, value: valor || '' }); }
  // palavra-passe com "mostrar": quem escreve num telemóvel vê o que escreveu, sem ter de a repetir
  function inPw(auto) {
    var i = h('input', { type: 'password', autocomplete: auto, required: true, maxlength: 200 }), ver = h('input', { type: 'checkbox' });
    ver.addEventListener('change', function () { i.type = ver.checked ? 'text' : 'password'; });
    return { input: i, mostrar: h('label', { cls: 'caixa peq' }, [ver, h('span', null, 'Mostrar a palavra-passe')]) };
  }
  function ecraEntrar(email) {
    var c = E.estado.clinica, inE = inEmail(email), pw = inPw('current-password');
    var f = formulario([
      h('h1', null, 'Área do paciente'),
      h('p', null, 'Veja as suas consultas e faturas, marque consultas e mantenha os seus dados em dia.'),
      campo('E-mail', inE, 'O que deu à clínica e está na sua ficha.'),
      campo('Palavra-passe', pw.input), pw.mostrar,
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b p bloco' }, 'Entrar')),
      h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b ghost bloco', onclick: function () { ecraRecuperar(inE.value.trim()); } }, 'Primeiro acesso ou esqueci-me da palavra-passe')),
    ], async function () {
      if (!inE.value.trim() || !pw.input.value) throw new Error('Escreva o e-mail e a palavra-passe.');
      await api('POST', 'entrar', { email: inE.value.trim(), password: pw.input.value });
      await recarregarEstado(); E.aba = 'consultas'; desenhar();
    });
    var novo = h('details', { cls: 'c estreito' }, [h('summary', null, 'Ainda não é paciente?'), formNovo(c)]);
    mostrar([h('div', { cls: 'c estreito' }, f), novo]);
  }
  // primeiro acesso e esquecimento são o mesmo caminho: uma ligação enviada para o e-mail da ficha
  function ecraRecuperar(email) {
    var c = E.estado.clinica, inE = inEmail(email), caixa = h('div', { cls: 'c estreito' });
    caixa.appendChild(formulario([
      h('h1', null, 'Definir a palavra-passe'),
      h('p', null, 'Escreva o e-mail que deu à clínica. Enviamos-lhe uma ligação para escolher a palavra-passe (na primeira vez, ou se se esqueceu dela).'),
      campo('E-mail', inE),
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b p bloco' }, 'Enviar ligação')),
      h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b ghost bloco', onclick: function () { ecraEntrar(inE.value.trim()); } }, 'Voltar à entrada')),
    ], async function () {
      var v = inE.value.trim();
      if (!v) throw new Error('Escreva o seu e-mail.');
      await api('POST', 'recuperar', { email: v });
      caixa.textContent = '';
      caixa.appendChild(h('h1', null, 'Veja o seu e-mail'));
      caixa.appendChild(h('p', null, ['Se ', h('b', null, v), ' for o e-mail da sua ficha, vai receber dentro de momentos uma ligação para escolher a palavra-passe. Vale 1 hora.']));
      caixa.appendChild(h('p', { cls: 'muted peq' }, ['Não chegou? Veja a pasta de spam e confirme o e-mail. Se continuar sem chegar, ligue para a clínica', c.telefone ? ' (' + c.telefone + ')' : '', ': a receção confirma o e-mail da ficha e envia-lhe a ligação.']));
      caixa.appendChild(h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b bloco', onclick: function () { ecraEntrar(v); } }, 'Voltar à entrada')));
    }));
    mostrar(caixa); inE.focus();
  }
  // a ligação do e-mail traz o token depois do # (não vai ao servidor nem fica no histórico: tira-se do endereço logo ao abrir)
  var definirToken = null;
  (function () {
    var m = /^#definir=([\w-]{43})$/.exec(location.hash);
    if (m) { definirToken = m[1]; try { history.replaceState(null, '', location.pathname); } catch (e) { location.hash = ''; } }
  })();
  async function ecraDefinir() {
    var token = definirToken, min = E.estado.pw_min || 10, caixa = h('div', { cls: 'c estreito' });
    mostrar(h('p', { cls: 'carregar' }, 'A carregar…'));
    var info;
    try { info = await api('POST', 'definir', { token: token }); }
    catch (e) {
      definirToken = null;
      caixa.appendChild(h('h1', null, 'Esta ligação já não serve')); caixa.appendChild(h('p', { cls: 'msg erro' }, e.message));
      caixa.appendChild(h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b p bloco', onclick: function () { ecraRecuperar(''); } }, 'Pedir outra ligação')));
      return mostrar(caixa);
    }
    var pw = inPw('new-password');
    pw.input.minLength = min;
    caixa.appendChild(formulario([
      h('h1', null, 'Escolha a palavra-passe'),
      h('p', null, ['Para a conta ', h('b', null, info.email), '.']),
      campo('Palavra-passe nova', pw.input, 'Pelo menos ' + min + ' caracteres. Uma frase de que se lembre serve bem.'), pw.mostrar,
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b p bloco' }, 'Guardar e entrar')),
    ], async function () {
      if (pw.input.value.length < min) throw new Error('A palavra-passe tem de ter pelo menos ' + min + ' caracteres.');
      await api('POST', 'definir', { token: token, password: pw.input.value });
      definirToken = null;
      await recarregarEstado(); E.aba = 'consultas'; desenhar(); aviso('Palavra-passe guardada.');
    }));
    mostrar(caixa); pw.input.focus();
  }
  function formNovo(c) {
    var n = h('input', { type: 'text', autocomplete: 'name', maxlength: 120, required: true }), t = h('input', { type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 20, required: true });
    var m = h('input', { type: 'email', autocomplete: 'email', maxlength: 200 }), ok = h('input', { type: 'checkbox' });
    var caixa = h('div');
    caixa.appendChild(formulario([
      h('p', null, 'Deixe o seu contacto e a clínica liga-lhe para marcar a primeira consulta.'),
      campo('Nome', n), campo('Telemóvel', t), campo('E-mail', m, 'Opcional.'),
      h('label', { cls: 'caixa' }, [ok, h('span', null, 'Autorizo a ' + c.nome + ' a contactar-me por telefone, SMS e e-mail para marcar a consulta.')]),
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b bloco' }, 'Quero ser paciente')),
    ], async function () {
      await api('POST', 'novo', { nome: n.value, telemovel: t.value, email: m.value, consentimento: ok.checked });
      caixa.textContent = ''; caixa.appendChild(h('p', { cls: 'msg' }, 'Recebemos o seu pedido. A clínica vai contactá-lo em breve.'));
    }));
    return caixa;
  }
  // ---------- consultas ----------
  function local() { var c = E.estado.clinica; return [c.nome, c.morada].filter(Boolean).join(', '); }
  function etiqueta(m) {
    if (m.pediu_desmarcar) return h('span', { cls: 'etq alerta' }, 'Pediu para desmarcar');
    var cls = m.estado === 'Confirmada' || m.estado === 'Realizada' ? ' feito' : m.estado === 'Faltou' ? ' alerta' : '';
    return h('span', { cls: 'etq' + cls }, m.estado);
  }
  function telClinica() { var t = E.estado.clinica.telefone; return t ? h('a', { href: 'tel:' + t.replace(/[^\d+]/g, '') }, t) : null; }
  function horasTxt(n) { return n >= 48 && n % 24 === 0 ? (n / 24) + ' dias' : n === 1 ? '1 hora' : n + ' horas'; }
  // regras: { horas, desmarcar: 'direta' | 'pedido' } — o que a clínica deixa fazer aqui (o servidor volta a conferir tudo)
  function cartaoProxima(m, regras, recarregar) {
    var bConf = h('button', { type: 'button', cls: 'b p' }, 'Confirmar'), bDesm = h('button', { type: 'button', cls: 'b' }, 'Desmarcar');
    var bMudar = h('button', { type: 'button', cls: 'b' }, m.mudar === 'direta' ? 'Mudar a data' : 'Pedir outra data');
    var direta = regras.desmarcar === 'direta', tel = telClinica();
    var motivo = h('input', { type: 'text', maxlength: 300 }), bEnviar = h('button', { type: 'button', cls: 'b perigo bloco' }, direta ? 'Desmarcar a consulta' : 'Pedir para desmarcar');
    var pDesm = h('div', { hidden: true }, [campo('Motivo', motivo, direta ? 'Opcional. A consulta fica desmarcada e a vaga livre para outra pessoa.' : 'Opcional. A consulta não é apagada: a clínica recebe o pedido e liga-lhe para remarcar.'), h('div', { cls: 'acoes' }, bEnviar)]);
    var quando = h('input', { type: 'text', maxlength: 200 }), bPedir = h('button', { type: 'button', cls: 'b p bloco' }, 'Enviar pedido');
    var pMudar = h('div', { hidden: true }, [campo('Quando lhe dá jeito?', quando, 'Opcional. A clínica liga-lhe para combinar a nova data; até lá a consulta mantém-se.'), h('div', { cls: 'acoes' }, bPedir)]);
    function abrir(painel, outro, foco) { outro.hidden = true; painel.hidden = !painel.hidden; if (!painel.hidden) foco.focus(); }
    bConf.addEventListener('click', acao(bConf, async function () { await api('POST', 'consultas/' + m.id + '/confirmar'); aviso('Consulta confirmada. Obrigado!'); await recarregar(); }));
    bDesm.addEventListener('click', function () { abrir(pDesm, pMudar, motivo); });
    bEnviar.addEventListener('click', acao(bEnviar, async function () {
      var r = await api('POST', 'consultas/' + m.id + '/desmarcar', { motivo: motivo.value });
      aviso(r.desmarcada ? 'Consulta desmarcada.' : 'Avisámos a clínica. Vão contactá-lo para remarcar.'); await recarregar();
    }));
    bMudar.addEventListener('click', function () {
      if (m.mudar === 'direta') { E.mudar = m; ir('marcar'); } else abrir(pMudar, pDesm, quando);
    });
    bPedir.addEventListener('click', acao(bPedir, async function () { await api('POST', 'consultas/' + m.id + '/remarcar', { motivo: quando.value }); aviso('Pedido enviado. A clínica vai contactá-lo.'); await recarregar(); }));
    var ac = [], nota = null;
    if (m.pediu_desmarcar) { bConf.textContent = 'Afinal posso ir'; bConf.className = 'b'; ac = [bConf]; }
    else {
      if (!m.confirmada) ac.push(bConf);
      if (m.pode_alterar) { ac.push(bDesm); if (m.mudar !== 'limite') ac.push(bMudar); }
      if (!m.pode_alterar) nota = ['Faltam menos de ' + horasTxt(regras.horas) + ': para desmarcar ou mudar a data, ligue para a clínica', tel ? ': ' : '', tel, '.'];
      else if (m.mudar === 'limite') nota = ['Já mudou a data desta consulta várias vezes: para a mudar outra vez, ligue para a clínica', tel ? ': ' : '', tel, '.'];
    }
    return h('article', { cls: 'c consulta' }, [
      h('div', { cls: 'cab' }, [h('div', { cls: 'quando' }, [maiuscula(dataLonga(m.inicio)), h('br'), h('span', { cls: 'hora' }, 'às ' + m.inicio.slice(11, 16)), h('span', { cls: 'muted peq' }, ' · ' + m.duracao + ' min')]), etiqueta(m)]),
      h('dl', null, [h('dt', null, 'Tratamento'), h('dd', null, m.tratamento), m.medico ? h('dt', null, 'Com') : null, m.medico ? h('dd', null, m.medico) : null, h('dt', null, 'Onde'), h('dd', null, local())]),
      m.pediu_desmarcar ? h('p', { cls: 'msg erro' }, 'A clínica já recebeu o seu pedido e vai contactá-lo para remarcar.') : null,
      ac.length ? h('div', { cls: 'acoes' }, ac) : null, pDesm, pMudar, nota ? h('p', { cls: 'muted peq' }, nota) : null,
      h('div', { cls: 'acoes' }, h('a', { cls: 'b ghost', href: comPessoa('/portal/api/consultas/' + m.id + '/ics'), download: 'consulta.ics' }, 'Adicionar ao calendário')),
    ]);
  }
  function linkDoc(d) { return h('a', { cls: 'b', href: comPessoa('/portal/api/documentos/' + d.id), target: '_blank', rel: 'noopener' }, 'Ver ' + d.tipo + ' ' + d.numero); }
  async function ecraConsultas() {
    mostrar(h('p', { cls: 'carregar' }, 'A carregar as suas consultas…'));
    var d;
    try { d = await api('GET', 'consultas'); } catch (e) { if (E.estado.sessao) mostrar(h('p', { cls: 'msg erro' }, e.message)); return; }
    if (E.aba !== 'consultas') return;
    var nos = [h('h1', null, eConta() ? 'As minhas consultas' : 'Consultas de ' + primeiroNome()), h('h2', null, 'Próximas')];
    if (d.proximas.length) d.proximas.forEach(function (m) { nos.push(cartaoProxima(m, d.alterar, ecraConsultas)); });
    else nos.push(h('div', { cls: 'c vazio' }, [h('p', null, 'Não tem consultas marcadas.'), h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b p', onclick: function () { ir('marcar'); } }, 'Marcar consulta'))]));
    nos.push(h('h2', null, 'Anteriores'));
    if (d.passadas.length) nos.push(h('ul', { cls: 'lista' }, d.passadas.map(function (m) {
      return h('li', null, [h('div', { cls: 'cab' }, [h('div', null, [h('div', { cls: 't' }, dataCurta(m.inicio) + ' às ' + m.inicio.slice(11, 16)), h('div', { cls: 'muted peq' }, [m.tratamento, m.medico].filter(Boolean).join(' · '))]), etiqueta(m)]),
        m.documentos.length ? h('ul', { cls: 'docs' }, m.documentos.map(function (x) { return h('li', null, linkDoc(x)); })) : null]);
    })));
    else nos.push(h('div', { cls: 'c vazio' }, h('p', null, 'Ainda não tem consultas anteriores.')));
    nos.push(h('h2', null, 'Faturas'));
    if (d.faturas.length) nos.push(h('ul', { cls: 'lista' }, d.faturas.map(function (x) {
      return h('li', { cls: 'fatura' }, [h('div', null, [h('div', { cls: 't' }, x.tipo + ' ' + x.numero), h('div', { cls: 'muted peq' }, [dataCurta(x.data), ' · ', h('span', { cls: 'v' }, euros(x.total))])]),
        h('a', { cls: 'b', href: comPessoa('/portal/api/documentos/' + x.id), target: '_blank', rel: 'noopener', 'aria-label': 'Ver ou descarregar ' + x.tipo + ' ' + x.numero }, 'Ver / descarregar')]);
    })));
    else nos.push(h('div', { cls: 'c vazio' }, h('p', null, 'Ainda não há faturas em seu nome. Aparecem aqui depois de cada consulta paga.')));
    nos.push(h('p', { cls: 'muted peq' }, 'As faturas abrem numa página nova, prontas a imprimir ou guardar como PDF (2.ª via).'));
    mostrar(nos);
  }

  // ---------- marcar ----------
  function opcoes(lista, vazio) { return (vazio ? [h('option', { value: '' }, vazio)] : []).concat(lista.map(function (o) { return h('option', { value: o.id }, o.nome); })); }
  async function ecraMarcar() {
    mostrar(h('p', { cls: 'carregar' }, 'A carregar…'));
    var d;
    try { d = await api('GET', 'marcar'); } catch (e) { if (E.estado.sessao) mostrar(h('p', { cls: 'msg erro' }, e.message)); return; }
    if (E.aba !== 'marcar') return;
    var tel = E.estado.clinica.telefone, mud = E.mudar, nos = [h('h1', null, mud ? 'Mudar a data da consulta' : eConta() ? 'Marcar consulta' : 'Marcar consulta para ' + primeiroNome())];
    if (mud) { // escolher outra vaga para uma consulta que já existe: o tratamento é o dela; a data atual só se perde quando a nova ficar marcada
      var sv = mud.medicos ? { id: 0, nome: mud.tratamento, duracao: mud.duracao, medicos: mud.medicos } : null;
      nos.push(h('div', { cls: 'c consulta' }, [h('div', { cls: 'quando' }, ['Data atual: ' + dataLonga(mud.inicio), h('span', { cls: 'hora' }, ' às ' + mud.inicio.slice(11, 16))]),
        h('p', { cls: 'muted peq' }, [mud.tratamento, mud.medico].filter(Boolean).join(' · ') + '. A consulta só muda quando escolher e confirmar a nova data.'),
        h('div', { cls: 'acoes' }, h('button', { type: 'button', cls: 'b', onclick: function () { E.mudar = null; ir('consultas'); } }, 'Manter a data atual'))]));
      if (d.modo !== 'direta' || !sv) { nos.push(h('div', { cls: 'c vazio' }, h('p', null, ['Não é possível mudar a data desta consulta por aqui. Ligue para a clínica', tel ? ': ' : '', telClinica(), '.']))); return mostrar(nos); }
      var selMm = h('select', null, opcoes(sv.medicos, sv.medicos.length > 1 ? 'Qualquer médico' : null)), atual = sv.medicos.filter(function (x) { return x.nome === mud.medico; })[0];
      if (atual) selMm.value = String(atual.id);
      nos.push(h('div', { cls: 'c' }, campo('Médico', selMm)));
      var zonaM = h('div'); nos.push(zonaM);
      marcarDireta(d, zonaM, { value: String(sv.id), addEventListener: function () {} }, selMm, function () { return sv; }, function () {}, mud);
      return mostrar(nos);
    }
    if (!d.servicos.length) {
      nos.push(h('div', { cls: 'c vazio' }, [h('p', null, 'De momento não há tratamentos para marcar por aqui.'), tel ? h('p', null, ['Ligue para a clínica: ', h('a', { href: 'tel:' + tel.replace(/[^\d+]/g, '') }, tel), '.']) : null]));
      return mostrar(nos);
    }
    d.pedidos.forEach(function (p) { nos.push(h('p', { cls: 'msg' }, ['Pedido enviado a ' + dataCurta(p.quando) + ', à espera de resposta da clínica: ', h('b', null, p.texto.replace(/^Pedido de marcação: /, ''))])); });
    var selS = h('select', null, opcoes(d.servicos)), selM = h('select', null, []);
    function servico() { return d.servicos.filter(function (s) { return String(s.id) === selS.value; })[0]; }
    function medicos() { var s = servico(); selM.textContent = ''; opcoes(s.medicos, s.medicos.length > 1 ? 'Qualquer médico' : null).forEach(function (o) { selM.appendChild(o); }); }
    medicos();
    var topo = h('div', { cls: 'c' }, [h('div', { cls: 'linha2' }, [campo('Tratamento', selS), campo('Médico', selM)])]);
    nos.push(topo);
    var zona = h('div'); nos.push(zona);
    if (d.modo === 'direta') marcarDireta(d, zona, selS, selM, servico, medicos);
    else marcarPedido(zona, selS, selM, medicos);
    mostrar(nos);
  }
  function marcarPedido(zona, selS, selM, medicos) {
    selS.addEventListener('change', medicos);
    var alturas = [['manha', 'Manhã'], ['tarde', 'Tarde'], ['fim', 'Fim do dia']].map(function (a) { return { k: a[0], el: h('input', { type: 'checkbox' }), t: a[1] }; });
    var dias = [[1, 'Seg'], [2, 'Ter'], [3, 'Qua'], [4, 'Qui'], [5, 'Sex'], [6, 'Sáb']].map(function (a) { return { k: a[0], el: h('input', { type: 'checkbox' }), t: a[1] }; });
    var nota = h('textarea', { maxlength: 300, rows: 2 });
    var grupo = function (titulo, itens) { return h('fieldset', { cls: 'grupo' }, [h('legend', { cls: 'f' }, titulo), h('div', { cls: 'escolhas' }, itens.map(function (i) { return h('label', null, [i.el, i.t]); }))]); };
    zona.appendChild(h('div', { cls: 'c' }, formulario([
      h('p', null, 'Diga-nos quando lhe dá mais jeito. A clínica contacta-o para combinar o dia e a hora.'),
      grupo('Altura do dia', alturas), grupo('Dias da semana', dias), campo('Mais alguma indicação', nota, 'Opcional. Não escreva aqui informação de saúde.'),
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b p bloco' }, 'Enviar pedido')),
    ], async function () {
      var sel = function (l) { return l.filter(function (i) { return i.el.checked; }).map(function (i) { return i.k; }); };
      await api('POST', 'pedido', { servico_id: Number(selS.value), medico_id: Number(selM.value) || 0, alturas: sel(alturas), dias: sel(dias), nota: nota.value });
      aviso('Pedido enviado. A clínica vai contactá-lo.'); ecraMarcar();
    })));
  }
  // mud: a consulta cuja data se está a mudar (ou nada, numa marcação nova)
  function marcarDireta(d, zona, selS, selM, servico, medicos, mud) {
    var escolha = null, de = null, pedido = 0;
    if (!mud && d.futuras >= d.max_futuras) {
      zona.appendChild(h('div', { cls: 'c vazio' }, h('p', null, 'Já tem ' + d.futuras + (d.futuras === 1 ? ' consulta marcada' : ' consultas marcadas') + ' por si. Para marcar mais, ligue para a clínica.')));
      selS.disabled = selM.disabled = true; return;
    }
    async function carregar() {
      escolha = null; zona.textContent = ''; zona.appendChild(h('p', { cls: 'carregar' }, 'A procurar horários livres…'));
      var v, meu = ++pedido; // quem muda de tratamento ou de médico depressa só vê a resposta do último pedido
      try { v = await api('GET', 'vagas?' + (mud ? 'remarcar=' + mud.id : 'servico_id=' + encodeURIComponent(selS.value)) + '&medico_id=' + encodeURIComponent(selM.value || 0) + (de ? '&de=' + de : '')); }
      catch (e) { if (meu === pedido) { zona.textContent = ''; zona.appendChild(h('p', { cls: 'msg erro' }, e.message)); } return; }
      if (meu !== pedido) return;
      zona.textContent = '';
      var caixaHoras = h('div'), caixaConf = h('div');
      var mais = v.seguinte ? h('button', { type: 'button', cls: 'b ghost', onclick: function () { de = v.seguinte; carregar(); } }, 'Ver dias seguintes') : null;
      var antes = de ? h('button', { type: 'button', cls: 'b ghost', onclick: function () { de = null; carregar(); } }, 'Voltar aos primeiros dias') : null;
      if (!v.dias.length) {
        zona.appendChild(h('div', { cls: 'c vazio' }, [h('p', null, 'Não há horários livres nestes dias' + (selM.value && selM.options.length > 1 ? ' com este médico' : '') + '.'),
          h('p', null, [mais ? 'Veja os dias seguintes' + (selM.value && selM.options.length > 1 ? ', escolha «Qualquer médico»' : '') + ' ou ligue para a clínica' : 'Para marcar, ligue para a clínica', telClinica() ? ': ' : '', telClinica(), '.']),
          mais || antes ? h('div', { cls: 'acoes' }, [mais, antes]) : null]));
        return;
      }
      var botoesDia = v.dias.map(function (dia) {
        var dt = dataDe(dia.dia);
        return h('button', { type: 'button', 'aria-pressed': 'false', 'aria-label': dataLonga(dia.dia), onclick: function () { escolherDia(dia, this); } }, [DIAS_C[dt.getDay()], h('b', null, dt.getDate()), MESES[dt.getMonth()].slice(0, 3)]);
      });
      function escolherDia(dia, botao) {
        botoesDia.forEach(function (b) { b.setAttribute('aria-pressed', b === botao ? 'true' : 'false'); });
        caixaConf.textContent = ''; caixaHoras.textContent = '';
        caixaHoras.appendChild(h('h3', null, maiuscula(dataLonga(dia.dia))));
        var bs = dia.horas.map(function (hr) {
          return h('button', { type: 'button', 'aria-pressed': 'false', onclick: function () {
            var eu = this; bs.forEach(function (b) { b.setAttribute('aria-pressed', b === eu ? 'true' : 'false'); });
            confirmar(dia.dia, hr);
          } }, hr.hora);
        });
        caixaHoras.appendChild(h('div', { cls: 'horas' }, bs));
      }
      function confirmar(dia, hr) {
        var s = servico(), b = h('button', { type: 'button', cls: 'b p bloco' }, mud ? 'Mudar para esta data' : 'Marcar consulta');
        b.addEventListener('click', acao(b, async function () {
          try {
            if (mud) await api('POST', 'consultas/' + mud.id + '/remarcar', { medico_id: Number(selM.value) || 0, inicio: dia + 'T' + hr.hora });
            else await api('POST', 'marcar', { servico_id: s.id, medico_id: Number(selM.value) || 0, inicio: dia + 'T' + hr.hora });
          } catch (e) { if (e.codigo === 'indisponivel') { aviso(e.message, true); carregar(); return; } throw e; }
          E.mudar = null; aviso(mud ? 'Data mudada. Até breve!' : 'Consulta marcada. Até breve!'); ir('consultas');
        }));
        caixaConf.textContent = '';
        caixaConf.appendChild(h('div', { cls: 'c consulta' }, [h('div', { cls: 'quando' }, maiuscula(dataLonga(dia)) + ' às ' + hr.hora),
          h('dl', null, [h('dt', null, 'Tratamento'), h('dd', null, s.nome + ' (' + s.duracao + ' min)'), h('dt', null, 'Com'), h('dd', null, hr.medico || ''), h('dt', null, 'Onde'), h('dd', null, local())]),
          h('div', { cls: 'acoes' }, b)]));
        b.scrollIntoView({ block: 'nearest' });
      }
      zona.appendChild(h('div', { cls: 'c' }, [h('h2', null, 'Escolha o dia'), h('div', { cls: 'dias' }, botoesDia), caixaHoras, h('div', { cls: 'acoes' }, [antes, mais])]));
      zona.appendChild(caixaConf);
      zona.appendChild(h('p', { cls: 'muted peq' }, 'Pode marcar com pelo menos ' + (d.min_horas >= 48 ? Math.round(d.min_horas / 24) + ' dias' : d.min_horas + ' horas') + ' de antecedência e até ' + d.max_dias + ' dias. Para outros horários, ligue para a clínica.'));
      escolherDia(v.dias[0], botoesDia[0]);
    }
    selS.addEventListener('change', function () { medicos(); de = null; carregar(); });
    selM.addEventListener('change', function () { de = null; carregar(); });
    carregar();
  }

  // ---------- perfil ----------
  async function ecraPerfil() {
    mostrar(h('p', { cls: 'carregar' }, 'A carregar…'));
    var p;
    try { p = await api('GET', 'perfil'); } catch (e) { if (E.estado.sessao) mostrar(h('p', { cls: 'msg erro' }, e.message)); return; }
    if (E.aba !== 'perfil') return;
    desenharPerfil(p);
  }
  function desenharPerfil(p) {
    var nos = [h('h1', null, eConta() ? 'O meu perfil' : 'Perfil de ' + primeiroNome())];

    // fotografia
    var ficheiro = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'Escolher fotografia' });
    var bFoto = h('button', { type: 'button', cls: 'b' }, p.foto ? 'Trocar fotografia' : 'Pôr fotografia'), bTirar = h('button', { type: 'button', cls: 'b ghost' }, 'Remover');
    bFoto.addEventListener('click', function () { ficheiro.click(); });
    ficheiro.addEventListener('change', acao(bFoto, async function () {
      var f = ficheiro.files[0]; if (!f) return;
      if (f.size > 2 * 1024 * 1024) throw new Error('A fotografia é demasiado grande: o limite é 2 MB.');
      await api('POST', 'perfil/foto', f, true); aviso('Fotografia guardada.'); ecraPerfil();
    }));
    bTirar.addEventListener('click', acao(bTirar, async function () { await api('DELETE', 'perfil/foto'); aviso('Fotografia removida.'); ecraPerfil(); }));
    var av = p.foto ? h('img', { cls: 'avatar', src: comPessoa('/portal/api/perfil/foto?' + Date.now()), alt: 'Fotografia', width: 84, height: 84 }) : h('div', { cls: 'avatar', 'aria-hidden': 'true' }, iniciais(p.nome));
    nos.push(h('div', { cls: 'c foto' }, [av, h('div', null, [h('div', { cls: 'acoes' }, [bFoto, p.foto ? bTirar : null]), ficheiro, h('p', { cls: 'muted peq' }, 'Opcional. JPEG, PNG ou WebP até 2 MB. Só a clínica a vê.')])]));

    // dados
    var nome = h('input', { type: 'text', value: p.nome, autocomplete: 'name', maxlength: 200, required: true }), nasc = h('input', { type: 'date', value: p.data_nasc, autocomplete: 'bday', max: new Date().toISOString().slice(0, 10), disabled: p.data_nasc_fixa });
    var nif = h('input', { type: 'text', value: p.nif, inputmode: 'numeric', maxlength: 9, autocomplete: 'off', disabled: p.nif_fixo }), morada = h('input', { type: 'text', value: p.morada, autocomplete: 'street-address', maxlength: 200 });
    var cp = h('input', { type: 'text', value: p.cod_postal, inputmode: 'numeric', autocomplete: 'postal-code', maxlength: 8, placeholder: '0000-000' }), loc = h('input', { type: 'text', value: p.localidade, autocomplete: 'address-level2', maxlength: 80 });
    var sms = h('input', { type: 'checkbox', checked: p.sms_ok }), mail = h('input', { type: 'checkbox', checked: p.email_ok });
    nos.push(h('h2', null, 'Dados pessoais'));
    nos.push(h('div', { cls: 'c' }, formulario([
      campo('Nome completo', nome), h('div', { cls: 'linha2' }, [campo('Data de nascimento', nasc, p.data_nasc_fixa ? 'Se estiver errada, fale com a receção.' : 'Confirme antes de guardar: depois só a receção a corrige.'), campo('NIF', nif, p.nif_fixo ? 'A fatura já emitida não muda; se o NIF estiver errado, a receção anula-a e emite outra.' : 'Usado nas faturas a partir de agora; as já emitidas não mudam.')]),
      campo('Morada', morada), h('div', { cls: 'linha2' }, [campo('Código postal', cp), campo('Localidade', loc)]),
      h('fieldset', { cls: 'grupo' }, [h('legend', { cls: 'f' }, 'Como prefere ser contactado'),
        h('label', { cls: 'caixa' }, [sms, h('span', null, 'Aceito receber SMS da clínica (lembretes e avisos)')]), h('label', { cls: 'caixa' }, [mail, h('span', null, 'Aceito receber e-mails da clínica (lembretes e avisos)')])]),
      h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b p bloco' }, 'Guardar')),
    ], async function () {
      var r = await api('POST', 'perfil', { nome: nome.value, data_nasc: nasc.value, nif: nif.value, morada: morada.value, cod_postal: cp.value, localidade: loc.value, sms_ok: sms.checked, email_ok: mail.checked });
      var s = E.estado.sessao; s.pessoas.forEach(function (x) { if (x.id === s.pessoa) x.nome = r.nome; });
      aviso('Dados guardados.'); moldura(); desenharPerfil(r);
    })));

    // contactos: o novo só vale depois de confirmado com um código
    nos.push(h('h2', null, 'Contactos'));
    var cont = h('div', { cls: 'c' });
    function linhaContacto(campoNome, rotulo, valor, tipo) {
      var caixa = h('div'), b = h('button', { type: 'button', cls: 'b ghost' }, valor ? 'Alterar' : 'Indicar');
      b.addEventListener('click', function () {
        var novo = h('input', { type: tipo, inputmode: tipo, maxlength: 200, autocomplete: 'off', required: true });
        var daConta = campoNome === 'email' && eConta(), atual = daConta ? inPw('current-password') : null; // o e-mail com que se entra só muda com a palavra-passe
        caixa.textContent = '';
        caixa.appendChild(formulario([campo('Novo ' + rotulo.toLowerCase(), novo, campoNome === 'telemovel' ? 'Fora de Portugal, escreva o indicativo (por exemplo +34 612 345 678). Enviamos um código por SMS; só muda depois de o escrever aqui.'
            : daConta ? 'Passa a ser o e-mail com que entra. Enviamos-lhe um código; só muda depois de o escrever aqui.' : 'Enviamos um código para o novo e-mail. Só muda depois de o escrever aqui.'),
          atual ? campo('Palavra-passe atual', atual.input) : null,
          h('div', { cls: 'acoes' }, [h('button', { type: 'submit', cls: 'b p' }, 'Enviar código'), h('button', { type: 'button', cls: 'b ghost', onclick: function () { caixa.textContent = ''; } }, 'Cancelar')])],
        async function () {
          var v = novo.value.trim();
          await api('POST', 'perfil/contacto', { campo: campoNome, valor: v, atual: atual ? atual.input.value : undefined });
          var cod = h('input', { type: 'text', cls: 'codigo', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, required: true });
          caixa.textContent = '';
          caixa.appendChild(formulario([h('p', null, ['Enviámos um código para ', h('b', null, v), '. Vale 10 minutos.']), campo('Código de 6 dígitos', cod),
            h('div', { cls: 'acoes' }, [h('button', { type: 'submit', cls: 'b p' }, 'Confirmar'), h('button', { type: 'button', cls: 'b ghost', onclick: function () { caixa.textContent = ''; } }, 'Cancelar')])],
          async function () {
            var r = await api('POST', 'perfil/contacto/confirmar', { campo: campoNome, valor: v, codigo: cod.value.replace(/\D/g, '') });
            aviso(rotulo + ' alterado.'); await recarregarEstado(); moldura(); desenharPerfil(r);
          }));
          cod.focus();
        }));
        novo.focus();
      });
      return h('div', null, [h('div', { cls: 'par' }, [h('div', { cls: 'v' }, [h('span', { cls: 'r' }, rotulo), valor || 'Por indicar']), b]), caixa]);
    }
    cont.appendChild(linhaContacto('email', 'E-mail', p.email, 'email'));
    if (E.estado.sms) cont.appendChild(linhaContacto('telemovel', 'Telemóvel', p.telemovel, 'tel'));
    else { cont.appendChild(h('div', { cls: 'par' }, h('div', { cls: 'v' }, [h('span', { cls: 'r' }, 'Telemóvel'), p.telemovel || 'Por indicar']))); cont.appendChild(h('p', { cls: 'muted peq' }, 'Para alterar o telemóvel, fale com a receção.')); }
    nos.push(cont);

    // seguro: fica por validar pela receção
    nos.push(h('h2', null, 'Seguro ou subsistema de saúde'));
    var seg = p.seguro, caixaS = h('div', { cls: 'c' });
    caixaS.appendChild(h('div', { cls: 'par' }, h('div', { cls: 'v' }, [h('span', { cls: 'r' }, 'Na sua ficha'), seg.atual ? seg.atual + (seg.beneficiario ? ' · n.º ' + seg.beneficiario : '') : 'Sem seguro indicado'])));
    if (seg.pendente) caixaS.appendChild(h('p', { cls: 'msg erro' }, ['Indicou ', h('b', null, seg.pendente.nome + (seg.pendente.beneficiario ? ' · n.º ' + seg.pendente.beneficiario : '')), '. Está por validar: a receção confirma-o na próxima visita (leve o cartão).']));
    if (p.entidades.length) {
      var selE = h('select', null, opcoes(p.entidades, 'Escolha…')), ben = h('input', { type: 'text', maxlength: 40, autocomplete: 'off', value: seg.pendente ? seg.pendente.beneficiario : '' });
      if (seg.pendente) selE.value = String(seg.pendente.entidade_id);
      caixaS.appendChild(formulario([h('div', { cls: 'linha2' }, [campo(seg.atual || seg.pendente ? 'Mudar para' : 'O meu seguro', selE), campo('N.º de beneficiário', ben)]),
        h('div', { cls: 'acoes' }, [h('button', { type: 'submit', cls: 'b' }, 'Indicar seguro'),
          seg.pendente ? h('button', { type: 'button', cls: 'b ghost', onclick: async function () { try { desenharPerfil(await api('POST', 'perfil/seguro', { entidade_id: 0 })); aviso('Indicação retirada.'); } catch (e) { aviso(e.message, true); } } }, 'Retirar indicação') : null])],
      async function () {
        if (!selE.value) throw new Error('Escolha o seguro.');
        var r = await api('POST', 'perfil/seguro', { entidade_id: Number(selE.value), beneficiario: ben.value });
        aviso('Indicação registada. A receção vai validá-la.'); desenharPerfil(r);
      }));
      caixaS.appendChild(h('p', { cls: 'muted peq' }, 'Não encontra o seu? Diga-o na receção.'));
    } else caixaS.appendChild(h('p', { cls: 'muted peq' }, 'Para indicar ou mudar o seguro, fale com a receção.'));
    nos.push(caixaS);
    // palavra-passe: só na ficha da própria conta
    if (eConta()) {
      var pwA = inPw('current-password'), pwN = inPw('new-password'), min = E.estado.pw_min || 10;
      nos.push(h('h2', null, 'Palavra-passe'));
      nos.push(h('div', { cls: 'c' }, formulario([campo('Palavra-passe atual', pwA.input), campo('Palavra-passe nova', pwN.input, 'Pelo menos ' + min + ' caracteres. As outras sessões abertas terminam.'), pwN.mostrar,
        h('div', { cls: 'acoes' }, h('button', { type: 'submit', cls: 'b' }, 'Trocar a palavra-passe'))],
      async function () {
        if (pwN.input.value.length < min) throw new Error('A palavra-passe nova tem de ter pelo menos ' + min + ' caracteres.');
        await api('POST', 'perfil/password', { atual: pwA.input.value, nova: pwN.input.value });
        pwA.input.value = ''; pwN.input.value = ''; aviso('Palavra-passe trocada.');
      })));
    }
    mostrar(nos);
  }

  // ---------- secções ----------
  // as abas e os ecrãs são listas abertas: docs.js (documentos para assinar) acrescenta a sua secção antes do primeiro desenho
  var ABAS = [['consultas', 'Consultas'], ['marcar', 'Marcar'], ['perfil', 'Perfil']];
  var ECRAS = { consultas: ecraConsultas, marcar: ecraMarcar, perfil: ecraPerfil };
  window.Portal = { E: E, ABAS: ABAS, ECRAS: ECRAS, h: h, api: api, mostrar: mostrar, aviso: aviso, acao: acao, campo: campo, ir: ir, moldura: moldura, eConta: eConta, primeiroNome: primeiroNome, comPessoa: comPessoa, dataCurta: dataCurta };

  // ---------- arranque ----------
  recarregarEstado().then(desenhar, function (e) { mostrar(h('p', { cls: 'msg erro' }, e.message)); });
})();
