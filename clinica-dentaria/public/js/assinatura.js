'use strict';
/* Caixa de assinatura à mão (rato, dedo ou caneta), partilhada pela aplicação interna e pela Área do paciente. Sem bibliotecas.
   criarAssinatura({ rotulo }) → { el, vazia(), limpar(), png() }. O PNG sai com fundo transparente e no máximo 900 px de largura
   (uma assinatura fica com poucas dezenas de KB; o servidor recusa acima de 200 KB). Os estilos (.ass-pad…) estão em app.css e portal.css. */
function criarAssinatura(opcoes) {
  var o = opcoes || {}, el = document.createElement('div'), canvas = document.createElement('canvas'), limpar = document.createElement('button');
  var dica = document.createElement('span'), barra = document.createElement('div');
  el.className = 'ass-pad';
  canvas.className = 'ass-tela'; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', o.rotulo || 'Caixa de assinatura: assine com o dedo, a caneta ou o rato');
  canvas.tabIndex = 0;
  dica.className = 'ass-dica'; dica.textContent = 'Assine aqui, com o dedo ou o rato';
  limpar.type = 'button'; limpar.className = 'ass-limpar'; limpar.textContent = 'Limpar';
  barra.className = 'ass-barra'; barra.appendChild(dica); barra.appendChild(limpar);
  el.appendChild(canvas); el.appendChild(barra);
  var ctx = canvas.getContext('2d'), tracos = 0, pontos = 0, ativo = null, ultimo = null, escala = 1;
  function ajustar() {
    var r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var antiga = pontos ? canvas.toDataURL('image/png') : null;
    escala = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(r.width * escala); canvas.height = Math.round(r.height * escala);
    estilo();
    if (antiga) { var img = new Image(); img.onload = function () { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); }; img.src = antiga; } // rodar o tablet não apaga o que já se assinou
  }
  function estilo() { ctx.lineWidth = 2.2 * escala; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#14213d'; ctx.fillStyle = '#14213d'; }
  function ponto(e) { var r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) }; }
  canvas.addEventListener('pointerdown', function (e) {
    if (e.button > 0) return;
    e.preventDefault();
    if (!canvas.width || canvas.width < 10) ajustar();
    try { canvas.setPointerCapture(e.pointerId); } catch (x) { /* ponteiro sintético */ }
    ativo = e.pointerId; ultimo = ponto(e); tracos++;
    ctx.beginPath(); ctx.arc(ultimo.x, ultimo.y, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); // um toque simples deixa um ponto
    el.classList.add('com-traco');
  });
  canvas.addEventListener('pointermove', function (e) {
    if (ativo !== e.pointerId || !ultimo) return;
    e.preventDefault();
    var p = ponto(e);
    ctx.beginPath(); ctx.moveTo(ultimo.x, ultimo.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    pontos += Math.abs(p.x - ultimo.x) + Math.abs(p.y - ultimo.y); ultimo = p;
  });
  function fim(e) { if (ativo === e.pointerId) { ativo = null; ultimo = null; } }
  canvas.addEventListener('pointerup', fim); canvas.addEventListener('pointercancel', fim);
  function apagar() { ctx.clearRect(0, 0, canvas.width, canvas.height); tracos = 0; pontos = 0; el.classList.remove('com-traco'); }
  limpar.addEventListener('click', apagar);
  if (window.ResizeObserver) new ResizeObserver(ajustar).observe(canvas); else window.addEventListener('resize', ajustar);
  setTimeout(ajustar, 0);
  return {
    el: el, canvas: canvas, limpar: apagar,
    // um ponto solto não é uma assinatura: pede-se um traço com algum comprimento
    vazia: function () { return pontos < 40 * escala; },
    png: function () {
      var max = 900, f = Math.min(1, max / canvas.width), c = document.createElement('canvas');
      c.width = Math.max(40, Math.round(canvas.width * f)); c.height = Math.max(40, Math.round(canvas.height * f));
      c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    },
  };
}
// texto de um documento ("# Título", "- item", parágrafos) → nós do DOM (nunca HTML: o texto fica sempre como texto)
function textoDocumento(texto) {
  var caixa = document.createElement('div'), lista = null;
  caixa.className = 'doc-texto';
  String(texto || '').split(/\r?\n/).forEach(function (l) {
    var item = /^- (.*)$/.exec(l), n;
    if (!item) lista = null;
    if (/^# /.test(l)) { n = document.createElement('h2'); n.textContent = l.slice(2); caixa.appendChild(n); }
    else if (item) { if (!lista) { lista = document.createElement('ul'); caixa.appendChild(lista); } n = document.createElement('li'); n.textContent = item[1]; lista.appendChild(n); }
    else if (l.trim()) { n = document.createElement('p'); n.textContent = l; caixa.appendChild(n); }
  });
  return caixa;
}
// formulário da anamnese preenchida pelo paciente (form: o que o servidor devolve) → { el, ler() }; ler() lança um erro se faltar um sim/não
function formularioAnamnese(form) {
  var el = document.createElement('div'), campos = { fixos: {}, extra: {} }, seq = 0;
  el.className = 'an-form';
  function rotulo(t, para) { var l = document.createElement('label'); l.className = 'an-rot'; l.textContent = t; if (para) l.htmlFor = para; return l; }
  function texto(t) { var id = 'anf' + (++seq) + Math.random().toString(36).slice(2, 6), a = document.createElement('textarea'); a.id = id; a.rows = 2; a.maxLength = 1000; el.appendChild(rotulo(t, id)); el.appendChild(a); return a; }
  function escolha(t, ops) {
    var g = document.createElement('fieldset'), lg = document.createElement('legend'), nome = 'anf' + (++seq) + Math.random().toString(36).slice(2, 6);
    var linha = document.createElement('div');
    g.className = 'an-sn'; lg.textContent = t; g.appendChild(lg); linha.className = 'an-ops'; g.appendChild(linha);
    ops.forEach(function (op) {
      var l = document.createElement('label'), i = document.createElement('input');
      i.type = 'radio'; i.name = nome; i.value = op[0]; l.appendChild(i); l.appendChild(document.createTextNode(' ' + op[1])); linha.appendChild(l);
    });
    el.appendChild(g);
    return function () { var c = g.querySelector('input:checked'); return c ? c.value : null; };
  }
  form.texto.slice(0, 3).forEach(function (c) { campos.fixos[c.k] = texto(c.t); });
  var fum = escolha('Fuma?', form.fumador.map(function (f) { return [f, f]; }));
  var sn = form.sn.map(function (c) { return [c, escolha(c.t, [['sim', 'Sim'], ['nao', 'Não']])]; });
  var extra = form.extra.map(function (p) {
    if (p.tipo === 'sn') return [p, escolha(p.texto, [['sim', 'Sim'], ['não', 'Não']])];
    if (p.tipo === 'escolha') return [p, escolha(p.texto, p.opcoes.map(function (x) { return [x, x]; }))];
    var a = texto(p.texto); return [p, function () { return a.value.trim(); }];
  });
  form.texto.slice(3).forEach(function (c) { campos.fixos[c.k] = texto(c.t); });
  return { el: el, ler: function () {
    var r = { fixos: { fumador: fum() }, extra: {} }, k;
    for (k in campos.fixos) r.fixos[k] = campos.fixos[k].value.trim();
    sn.forEach(function (x) { var v = x[1](); if (!v) throw new Error('Responda sim ou não: ' + x[0].t + '.'); r.fixos[x[0].k] = v === 'sim'; });
    extra.forEach(function (x) { var v = x[1](); if (v) r.extra[x[0].id] = v; });
    return r;
  } };
}
