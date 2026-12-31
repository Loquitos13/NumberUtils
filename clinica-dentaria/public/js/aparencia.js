'use strict';
/* Acessibilidade: tamanho e grossura do texto, espaço, cor de fundo, contraste e movimento. Cada pessoa tem as suas escolhas:
   ficam na conta (users.aparencia) e neste computador, para o ecrã de entrada também abrir assim.
   É carregado no <head>, antes da folha de estilos ser pintada, para a página não mudar de cor ao abrir. */
const Aparencia = (() => {
  const CHAVE = 'aparencia', raiz = document.documentElement;
  const PADRAO = { texto: 100, fundo: 'branco', negrito: 0, espaco: 0, contraste: 0, parado: 0 };
  const TEXTO = [[100, 'Normal'], [115, 'Grande'], [130, 'Maior'], [150, 'Máximo']];
  const FUNDO = [['branco', 'Branco', '#fff', '#1a1e26'], ['creme', 'Creme', '#fbf5e6', '#1a1e26'], ['azul', 'Azul claro', '#edf4fb', '#1a1e26'], ['cinza', 'Cinzento', '#e9ebee', '#1a1e26'], ['escuro', 'Escuro', '#14181f', '#e9ecf2']];
  const LIGAR = [['negrito', 'Texto a negrito', 'Letras mais grossas em toda a aplicação.'], ['espaco', 'Mais espaço', 'Afasta as linhas e as letras.'],
    ['contraste', 'Contraste alto', 'Texto e linhas mais carregados.'], ['parado', 'Sem animações', 'Janelas e botões mudam sem movimento.']];
  const limpa = o => {
    const r = { ...PADRAO }; if (!o || typeof o !== 'object') return r;
    if (TEXTO.some(t => t[0] === Number(o.texto))) r.texto = Number(o.texto);
    if (FUNDO.some(f => f[0] === o.fundo)) r.fundo = o.fundo;
    for (const [k] of LIGAR) r[k] = o[k] ? 1 : 0;
    return r;
  };
  const ler = () => { try { return limpa(JSON.parse(localStorage.getItem(CHAVE))); } catch { return { ...PADRAO }; } };
  let atual = ler(), mexido = false; // mexido: escolhas feitas antes de entrar, passam para a conta de quem entrar

  // com letra maior cabe menos no ecrã: os pontos em que a página se reorganiza sobem na mesma proporção (como no zoom do browser)
  const escala = q => q.replace(/((?:min|max)-width:\s*)([\d.]+)px/g, (m, p, n) => p + Math.round(n * atual.texto) / 100 + 'px');
  const regras = new Map(), vigias = new Set();
  function ajustarPontos() {
    const ver = lista => { for (const r of lista) if (r instanceof CSSMediaRule) { if (!regras.has(r)) regras.set(r, r.media.mediaText); const t = escala(regras.get(r)); if (r.media.mediaText !== t) r.media.mediaText = t; ver(r.cssRules); } };
    for (const s of document.styleSheets) { try { ver(s.cssRules); } catch { /* folha de outra origem */ } }
    for (const v of vigias) v.ligar();
  }
  // matchMedia que acompanha o tamanho do texto; mesma forma de usar (matches, addEventListener, removeEventListener)
  function media(q) {
    let mq = null; const ouv = new Set();
    const avisa = () => { for (const f of [...ouv]) f({ matches: mq.matches }); };
    const v = { ligar() { const antes = mq && mq.matches; if (mq) mq.removeEventListener('change', avisa); mq = matchMedia(escala(q)); mq.addEventListener('change', avisa); if (antes !== null && antes !== mq.matches) avisa(); } };
    const api = { get matches() { return matchMedia(escala(q)).matches; }, addEventListener(_, f) { ouv.add(f); if (!vigias.has(v)) { vigias.add(v); v.ligar(); } },
      removeEventListener(_, f) { ouv.delete(f); if (!ouv.size) { vigias.delete(v); if (mq) mq.removeEventListener('change', avisa); mq = null; } } };
    return api;
  }

  function aplicar() {
    const p = (n, v) => v ? raiz.setAttribute('data-' + n, v === true ? '' : v) : raiz.removeAttribute('data-' + n);
    p('tx', atual.texto !== 100 && String(atual.texto)); p('fundo', atual.fundo !== 'branco' && atual.fundo);
    for (const [k] of LIGAR) p(k, !!atual[k]);
    const cor = document.querySelector('meta[name=theme-color]'); if (cor) cor.content = FUNDO.find(f => f[0] === atual.fundo)[2];
    ajustarPontos();
  }
  const guardarAqui = () => { try { localStorage.setItem(CHAVE, JSON.stringify(atual)); } catch { /* sem armazenamento: vale até fechar */ } };
  let espera = 0;
  function mudar(novo) {
    const txt = atual.texto; atual = limpa(novo); guardarAqui(); aplicar();
    if (txt !== atual.texto) document.dispatchEvent(new CustomEvent('aparencia-texto'));
    if (!App.user || App.user.trocar_pw) { mexido = true; return; }
    clearTimeout(espera);
    espera = setTimeout(() => PUT('aparencia', atual).then(r => { if (App.user) App.user.aparencia = r.aparencia; }).catch(e => toast('As opções ficaram só neste computador: ' + e.message, true)), 400);
  }
  // ao entrar: valem as escolhas da conta; quem nunca escolheu fica com as de origem (não herda as de quem usou o computador antes)
  function entrou() {
    if (mexido) { mexido = false; mudar(atual); return; }
    let c = null; try { c = JSON.parse(App.user.aparencia); } catch { /* sem escolhas guardadas */ }
    atual = limpa(c); guardarAqui(); aplicar();
  }

  function abrir() {
    const corpo = `<form>
      <fieldset class="ap-grupo"><legend>Tamanho do texto</legend><div class="ap-ops">${TEXTO.map(([v, r]) => `<label class="ap-op"><input type="radio" name="texto" value="${v}"><span class="ap-a" aria-hidden="true" style="font-size:${Math.round(17 * v / 100)}px">Aa</span>${r}</label>`).join('')}</div></fieldset>
      <fieldset class="ap-grupo"><legend>Cor de fundo</legend><div class="ap-ops">${FUNDO.map(([v, r, f, t]) => `<label class="ap-op"><input type="radio" name="fundo" value="${v}"><span class="ap-cor" aria-hidden="true" style="background:${f};color:${t}">Aa</span>${r}</label>`).join('')}</div></fieldset>
      ${LIGAR.map(([k, r, d]) => `<label class="ap-liga"><input type="checkbox" name="${k}"><span>${r}<small>${d}</small></span></label>`).join('')}
      <p class="muted small">Muda logo e fica guardado só para si. Os documentos impressos não se alteram.</p></form>`;
    const pinta = f => { for (const i of f.elements) if (i.name) i.checked = i.type === 'radio' ? i.value === String(atual[i.name]) : !!atual[i.name]; };
    modal({ title: 'Acessibilidade', size: 'sm', semAlteracoes: true, semCtrlS: true, body: corpo,
      buttons: [{ label: 'Repor', left: true, onClick: c => { mudar(PADRAO); pinta(c.body.querySelector('form')); return false; } }, { label: 'Concluir', cls: 'primary', onClick: () => {} }],
      onOpen: c => { const f = c.body.querySelector('form'); pinta(f); f.addEventListener('submit', e => e.preventDefault());
        f.addEventListener('change', () => mudar({ texto: f.elements.texto.value, fundo: f.elements.fundo.value, ...Object.fromEntries(LIGAR.map(([k]) => [k, f.elements[k].checked])) })); } });
  }
  aplicar();
  document.addEventListener('DOMContentLoaded', () => { ajustarPontos(); for (const b of document.querySelectorAll('.ap-abrir')) b.onclick = abrir; });
  addEventListener('load', ajustarPontos);
  return { abrir, entrou, media, get fator() { return atual.texto / 100; }, get valores() { return { ...atual }; }, LIGAR, PADRAO };
})();
