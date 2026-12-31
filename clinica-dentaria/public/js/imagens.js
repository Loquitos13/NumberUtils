'use strict';
/* Imagens da ficha: fotografias e radiografias (JPEG, PNG, WebP). Grelha de miniaturas, visualizador com zoom, comparação lado a lado
   e "Imagens deste dente" a partir do odontograma. O conteúdo guarda-se como os outros ficheiros da ficha (anexos). */

const imgUrl = a => `/api/anexos/${a.id}/ficheiro`;
const imgMini = a => a.mini ? `/api/clinico/imagens/${a.id}/miniatura` : imgUrl(a);
const imgMB = n => n >= 1048576 ? `${num(n / 1048576, 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const imgTipo = (a, tipos) => (tipos.find(t => t[0] === a.categoria) || [0, a.categoria || 'Outro'])[1];
const imgLegenda = (a, tipos) => `${imgTipo(a, tipos)}${a.dente ? ' · dente' + (a.dente.includes(',') ? 's ' : ' ') + a.dente.replace(/,/g, ', ') : ''} · ${fmtDate(a.data || a.criado_em)}`;
const imgLimites = r => `JPEG, PNG ou WebP · até ${imgMB(r.limite_ficheiro)} por imagem (as maiores são reduzidas antes de enviar) · ${imgMB(r.usado)} de ${imgMB(r.limite_total)} usados nesta ficha`;

async function tabImagens(el, p) {
  const st = el._im ||= { tipo: '', dente: (location.hash.split('/')[4] || '').match(/^[1-8][1-8]$/)?.[0] || '', sel: [] };
  const r = await GET(`pacientes/${p.id}/imagens${st.dente ? '?dente=' + st.dente : ''}`);
  const redo = () => tabImagens(el, p);
  const tipos = r.tipos, usados = tipos.filter(t => r.imagens.some(a => a.categoria === t[0]));
  if (st.tipo && !usados.some(t => t[0] === st.tipo)) st.tipo = '';
  const lista = r.imagens.filter(a => !st.tipo || a.categoria === st.tipo);
  st.sel = st.sel.filter(id => lista.some(a => a.id === id));
  el.innerHTML = `<div class="imagens">
    <div class="row between img-topo">
      <span class="row">${usados.length > 1 ? `<span class="seg" role="group" aria-label="Filtrar por tipo">${[['', 'Todas'], ...usados].map(([k, l]) => `<button type="button" data-tipo="${esc(k)}" class="${k === st.tipo ? 'on' : ''}" aria-pressed="${k === st.tipo}">${esc(l)}</button>`).join('')}</span>` : ''}
        ${st.dente ? `<span class="img-filtro">Dente <b class="num">${st.dente}</b> <button type="button" class="ghost sm icon" id="im-todos" aria-label="Ver as imagens de todos os dentes" title="Ver todas"><i data-ic="x"></i></button></span>` : ''}</span>
      <button class="primary" id="im-novo">Carregar imagens</button>
    </div>
    ${lista.length ? `<div class="img-grid">${lista.map((a, i) => imgCartao(a, i, tipos, st.sel.includes(a.id))).join('')}</div>`
      : `<div class="empty">${st.dente ? `Sem imagens do dente ${st.dente}.` : 'Ainda não há imagens nesta ficha.'} Carregue radiografias (periapicais, panorâmicas) e fotografias (intraorais, antes e depois) para as ter ao lado do odontograma.</div>`}
    <p class="muted small img-limites">${imgLimites(r)}${lista.length > 1 ? ' · Para comparar, assinale duas imagens.' : ''}</p>
    <div class="actionbar ${st.sel.length ? '' : 'hidden'}" role="region" aria-label="Comparação"><span data-n></span><div class="spacer"></div><button id="im-limpar">Limpar</button><button class="primary" id="im-comparar">Comparar lado a lado</button></div>
  </div>`;
  const bar = $('.actionbar', el);
  const sync = () => { bar.classList.toggle('hidden', !st.sel.length); $('[data-n]', bar).textContent = st.sel.length === 2 ? '2 imagens assinaladas' : '1 imagem assinalada: assinale outra para comparar'; $('#im-comparar', el).disabled = st.sel.length !== 2; };
  sync();
  $$('[data-tipo]', el).forEach(b => b.onclick = () => { st.tipo = b.dataset.tipo; redo(); });
  if ($('#im-todos', el)) $('#im-todos', el).onclick = () => { st.dente = ''; redo(); };
  $('#im-novo', el).onclick = () => imagemCarregarDlg(p, r, redo, { dente: st.dente });
  $$('.img-c', el).forEach(f => { const i = Number(f.dataset.i);
    $('.img-abrir', f).onclick = () => imagemVer(lista, i, tipos, redo);
    $('input', f).onchange = e => {
      if (e.target.checked) { if (st.sel.length === 2) { const fora = st.sel.shift(); const c = $(`.img-c[data-id="${fora}"] input`, el); if (c) c.checked = false; } st.sel.push(lista[i].id); }
      else st.sel = st.sel.filter(id => id !== lista[i].id);
      sync();
    }; });
  $('#im-limpar', el).onclick = () => { st.sel = []; $$('.img-c input', el).forEach(c => { c.checked = false; }); sync(); };
  $('#im-comparar', el).onclick = () => imagensComparar(st.sel.map(id => byId(lista, id)).sort((a, b) => (a.data || a.criado_em).localeCompare(b.data || b.criado_em)), tipos);
}
function imgCartao(a, i, tipos, sel) {
  return `<figure class="img-c" data-i="${i}" data-id="${a.id}">
    <button type="button" class="img-abrir" aria-label="Abrir ${esc(imgLegenda(a, tipos))}"><img src="${imgMini(a)}" alt="" loading="lazy"></button>
    <label class="img-sel" title="Assinalar para comparar"><input type="checkbox" ${sel ? 'checked' : ''} aria-label="Assinalar para comparar: ${esc(imgLegenda(a, tipos))}"></label>
    <figcaption><b>${esc(imgTipo(a, tipos))}</b>${a.dente ? ` <span class="num">${esc(a.dente.replace(/,/g, ', '))}</span>` : ''}<span class="muted small num"> · ${fmtDate(a.data || a.criado_em)}</span>${a.descricao ? `<br><span class="muted small">${esc(a.descricao)}</span>` : ''}</figcaption></figure>`;
}

// ---------- carregar ----------
const imgCampos = (a, tipos) => `<div class="form-grid">${fld('Tipo', sel('categoria', optsArr(tipos, a.categoria)), 's2')}${fld('Data', inp('data', a.data, 'type="date"'))}${fld('Dente(s)', inp('dente', a.dente, 'maxlength="50" placeholder="ex.: 16 ou 11,21" inputmode="numeric"'))}
  ${fld('Nota', inp('descricao', a.descricao, 'maxlength="500" placeholder="opcional"'), 's4')}</div>`;
const imgLer = ficheiro => new Promise((res, rej) => { const i = new Image(), u = URL.createObjectURL(ficheiro); i.onload = () => { URL.revokeObjectURL(u); res(i); }; i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('ilegível')); }; i.src = u; });
function imgTela(img, max) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
  return cv;
}
// o que vai para o servidor: o ficheiro tal como está (ou reduzido, se passar o limite) e uma miniatura para a grelha
async function imgPreparar(ficheiro, limite) {
  let img; try { img = await imgLer(ficheiro); } catch { return { corpo: ficheiro, mini: null, reduzida: false }; }
  const mini = imgTela(img, 360).toDataURL('image/jpeg', 0.8);
  if (ficheiro.size <= limite) return { corpo: ficheiro, mini, reduzida: false };
  for (const [lado, q] of [[2400, 0.88], [1800, 0.82], [1200, 0.78]]) {
    const b = await new Promise(r => imgTela(img, lado).toBlob(r, 'image/jpeg', q));
    if (b && b.size <= limite) return { corpo: b, mini, reduzida: true };
  }
  throw new Error(`«${ficheiro.name}» é demasiado grande, mesmo depois de reduzida`);
}
function imagemCarregarDlg(p, info, done, { dente = '' } = {}) {
  let ficheiros = [];
  const TIPOS = ['image/jpeg', 'image/png', 'image/webp'];
  modal({ title: 'Carregar imagens', body: `<div class="anx-drop" tabindex="0" role="button">Arraste as imagens para aqui ou <u>clique para escolher</u><div id="im-nomes" class="small" style="margin-top:6px"></div></div>
      <input type="file" id="im-file" accept="${TIPOS.join(',')}" multiple hidden>
      <p class="muted small" style="margin:6px 0 10px">${imgLimites(info)}</p>
      ${imgCampos({ categoria: 'RX', data: isoDate(), dente }, info.tipos)}
      <p class="muted small" style="margin:0">O tipo, a data, os dentes e a nota ficam em todas as imagens escolhidas; podem corrigir-se depois, uma a uma.</p>`,
  onOpen: c => {
    const drop = $('.anx-drop', c.body), input = $('#im-file', c.body);
    const escolher = l => { ficheiros = [...l].filter(f => TIPOS.includes(f.type));
      const fora = l.length - ficheiros.length;
      $('#im-nomes', c.body).innerHTML = ficheiros.map(f => `<div><b>${esc(f.name)}</b> <span class="muted num">${imgMB(f.size)}</span></div>`).join('') + (fora ? `<div class="danger">${pl(fora, 'ficheiro')} de fora: só JPEG, PNG ou WebP.</div>` : ''); };
    drop.onclick = () => input.click();
    drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
    input.onchange = () => escolher(input.files);
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('on'); };
    drop.ondragleave = () => drop.classList.remove('on');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('on'); escolher(e.dataTransfer.files); };
  },
  buttons: [{ label: 'Cancelar' }, { label: 'Carregar', cls: 'primary', onClick: async c => {
    if (!ficheiros.length) throw new Error('Escolha pelo menos uma imagem');
    const f = readForm(c.body);
    let feitas = 0, reduzidas = 0;
    try {
      for (const fich of ficheiros) {
        const prep = await imgPreparar(fich, info.limite_ficheiro);
        const qs = new URLSearchParams({ nome: fich.name });
        for (const k of ['categoria', 'dente', 'data', 'descricao']) if (f[k]) qs.set(k, f[k]);
        const r = await fetch(`/api/pacientes/${p.id}/anexos?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: prep.corpo });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || `Erro ${r.status}`);
        const a = await r.json();
        if (prep.mini) await PUT(`clinico/imagens/${a.id}/miniatura`, { data: prep.mini }).catch(() => {}); // sem miniatura a grelha mostra a própria imagem
        feitas++; if (prep.reduzida) reduzidas++;
      }
    } catch (e) { if (feitas) { toast(`${pl(feitas, 'imagem carregada', 'imagens carregadas')}; a seguinte falhou: ${e.message}`, true); done(); return; } throw e; }
    toast(`${pl(feitas, 'imagem carregada', 'imagens carregadas')}${reduzidas ? ` (${reduzidas} reduzida${reduzidas > 1 ? 's' : ''} para caber no limite)` : ''}`); done();
  } }] });
}

// ---------- ver (zoom, arrastar, anterior/seguinte) ----------
// palco: uma imagem numa caixa que desliza; devolve { zoom(n), z() } — n > 0 amplia, n < 0 reduz, 0 ajusta à caixa
function imgPalco(box, onZoom) {
  const img = $('img', box); let z = 1, base = 0;
  const aplicar = (novo, cx = 0.5, cy = 0.5) => {
    if (!base) base = img.clientWidth; if (!base) return;
    const fx = (box.scrollLeft + box.clientWidth * cx) / (box.scrollWidth || 1), fy = (box.scrollTop + box.clientHeight * cy) / (box.scrollHeight || 1);
    z = Math.min(8, Math.max(1, novo));
    if (z === 1) { img.style.width = ''; img.style.maxWidth = ''; img.style.maxHeight = ''; box.classList.remove('amp'); }
    else { img.style.maxWidth = 'none'; img.style.maxHeight = 'none'; img.style.width = Math.round(base * z) + 'px'; box.classList.add('amp'); }
    box.scrollLeft = fx * box.scrollWidth - box.clientWidth * cx; box.scrollTop = fy * box.scrollHeight - box.clientHeight * cy;
    onZoom && onZoom(z);
  };
  box.addEventListener('wheel', e => { e.preventDefault(); const r = box.getBoundingClientRect(); aplicar(z * (e.deltaY < 0 ? 1.2 : 1 / 1.2), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); }, { passive: false });
  box.addEventListener('dblclick', () => aplicar(z > 1 ? 1 : 2.5));
  let arr = null;
  box.addEventListener('pointerdown', e => { if (z === 1 || e.button) return; arr = { x: e.clientX, y: e.clientY, l: box.scrollLeft, t: box.scrollTop }; box.setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', e => { if (!arr) return; box.scrollLeft = arr.l - (e.clientX - arr.x); box.scrollTop = arr.t - (e.clientY - arr.y); });
  for (const ev of ['pointerup', 'pointercancel']) box.addEventListener(ev, () => { arr = null; });
  img.addEventListener('dragstart', e => e.preventDefault());
  return { zoom: n => aplicar(n ? z * (n > 0 ? 1.4 : 1 / 1.4) : 1), por: v => aplicar(v), z: () => z, repor: () => { base = 0; aplicar(1); } };
}
const imgBarra = `<div class="row img-barra"><button type="button" data-z="-1" class="icon" aria-label="Reduzir" title="Reduzir (−)">−</button><button type="button" data-z="0" title="Ajustar ao ecrã (0)">Ajustar</button><button type="button" data-z="1" class="icon" aria-label="Ampliar" title="Ampliar (+)">+</button><span class="muted small num" data-zv>100%</span><span class="spacer"></span>`;

function imagemVer(lista, i, tipos, done) {
  let mudou = false;
  const c = modal({ title: 'Imagem', size: 'lg img-modal', semAlteracoes: true, semCtrlS: true, onClose: () => { document.removeEventListener('keydown', tecla); if (mudou) done && done(); },
    body: `${imgBarra}<button type="button" data-ir="-1" class="icon" aria-label="Imagem anterior" title="Anterior (←)"><i data-ic="chevron-left"></i></button><span class="muted small num" data-pos></span><button type="button" data-ir="1" class="icon" aria-label="Imagem seguinte" title="Seguinte (→)"><i data-ic="chevron-right"></i></button></div>
      <div class="img-palco" tabindex="0"><img alt=""></div>
      <div class="row between img-rodape"><span data-leg></span><span class="row"><button type="button" class="sm" data-ed>Editar dados</button><a class="btn sm" data-dl>Descarregar</a>${App.user.perfil === 'admin' ? '<button type="button" class="sm danger" data-del>Eliminar</button>' : ''}</span></div>` });
  hydrateIcons(c.body);
  const box = $('.img-palco', c.body), img = $('img', box), palco = imgPalco(box, z => { $('[data-zv]', c.body).textContent = Math.round(z * 100) + '%'; });
  const mostrar = () => { const a = lista[i];
    palco.repor(); img.src = imgUrl(a); img.alt = a.descricao || imgLegenda(a, tipos);
    $('h2', c.el).textContent = imgLegenda(a, tipos);
    $('[data-leg]', c.body).innerHTML = a.descricao ? esc(a.descricao) : `<span class="muted">${esc(a.nome_original || '')}</span>`;
    $('[data-pos]', c.body).textContent = `${i + 1} de ${lista.length}`;
    const dl = $('[data-dl]', c.body); dl.href = imgUrl(a); dl.download = a.nome_original || 'imagem';
    $$('[data-ir]', c.body).forEach(b => { b.disabled = lista.length < 2; }); };
  img.addEventListener('load', () => palco.repor());
  const ir = d => { i = (i + d + lista.length) % lista.length; mostrar(); };
  $$('[data-z]', c.body).forEach(b => b.onclick = () => palco.zoom(Number(b.dataset.z)));
  $$('[data-ir]', c.body).forEach(b => b.onclick = () => ir(Number(b.dataset.ir)));
  const tecla = e => { if (document.body.lastElementChild !== c.el || e.target.matches('input, select, textarea')) return;
    if (e.key === 'ArrowRight') ir(1); else if (e.key === 'ArrowLeft') ir(-1); else if (e.key === '+' || e.key === '=') palco.zoom(1); else if (e.key === '-') palco.zoom(-1); else if (e.key === '0') palco.zoom(0); };
  document.addEventListener('keydown', tecla);
  $('[data-ed]', c.body).onclick = () => { const a = lista[i];
    modal({ title: 'Dados da imagem', body: imgCampos(a, tipos.some(t => t[0] === a.categoria) ? tipos : [...tipos, [a.categoria, a.categoria]]),
      buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async m => {
        const f = readForm(m.body); for (const k of ['dente', 'data', 'descricao']) if (f[k] === '') f[k] = null;
        Object.assign(a, await PUT('t/anexos/' + a.id, f)); mudou = true; toast('Dados guardados'); mostrar();
      } }] }); };
  if ($('[data-del]', c.body)) $('[data-del]', c.body).onclick = async () => {
    if (!await confirmDlg('Eliminar esta imagem? Não é possível recuperá-la.', 'Eliminar', true)) return;
    await act(() => DEL('t/anexos/' + lista[i].id), 'Imagem eliminada'); mudou = true; c.close();
  };
  mostrar();
}

// ---------- comparar duas imagens lado a lado (o zoom e o deslocamento andam juntos) ----------
function imagensComparar(par, tipos) {
  if (par.length !== 2) return;
  const c = modal({ title: 'Comparar imagens', size: 'lg img-modal img-comp', semAlteracoes: true, semCtrlS: true,
    body: `${imgBarra}<label class="check small" style="margin:0"><input type="checkbox" data-junto checked> Mover as duas em conjunto</label></div>
      <div class="img-par">${par.map(a => `<figure><figcaption><b>${esc(imgLegenda(a, tipos))}</b>${a.descricao ? ` <span class="muted small">${esc(a.descricao)}</span>` : ''}</figcaption><div class="img-palco" tabindex="0"><img src="${imgUrl(a)}" alt="${esc(a.descricao || imgLegenda(a, tipos))}"></div></figure>`).join('')}</div>` });
  const caixas = $$('.img-palco', c.body); let aMexer = null;
  const junto = () => $('[data-junto]', c.body).checked;
  const palcos = caixas.map((b, k) => imgPalco(b, z => { $('[data-zv]', c.body).textContent = Math.round(z * 100) + '%';
    if (junto() && aMexer === null) { aMexer = k; const o = palcos[1 - k]; if (o && Math.abs(o.z() - z) > 0.001) o.por(z); aMexer = null; } }));
  caixas.forEach((b, k) => { $('img', b).addEventListener('load', () => palcos[k].repor());
    b.addEventListener('scroll', () => { if (!junto() || aMexer !== null) return; aMexer = k; const o = caixas[1 - k];
      o.scrollLeft = b.scrollLeft / Math.max(1, b.scrollWidth - b.clientWidth) * (o.scrollWidth - o.clientWidth); o.scrollTop = b.scrollTop / Math.max(1, b.scrollHeight - b.clientHeight) * (o.scrollHeight - o.clientHeight);
      requestAnimationFrame(() => { aMexer = null; }); }); });
  $$('[data-z]', c.body).forEach(bt => bt.onclick = () => { const n = Number(bt.dataset.z); palcos[0].zoom(n); if (!junto()) palcos[1].zoom(n); });
}

// ---------- a partir do odontograma: as imagens de um dente ----------
async function imagensDoDente(p, dente) {
  const c = modal({ title: `Imagens do dente ${dente}`, size: 'lg', semAlteracoes: true, semCtrlS: true, body: '<div class="imagens" id="im-dente"></div>',
    buttons: [{ label: 'Fechar' }] });
  const el = $('#im-dente', c.body);
  const desenhar = async () => {
    const r = await GET(`pacientes/${p.id}/imagens?dente=${dente}`);
    if (!el.isConnected) return;
    el.innerHTML = `${r.imagens.length ? `<div class="img-grid">${r.imagens.map((a, i) => imgCartao(a, i, r.tipos, false)).join('')}</div>` : `<div class="empty">Sem imagens do dente ${esc(dente)}.</div>`}
      <div class="row between" style="margin-top:10px"><a href="#/paciente/${p.id}/imagens" class="small">Todas as imagens da ficha</a><span class="row">${r.imagens.length === 2 ? '<button type="button" id="imd-comp">Comparar as duas</button>' : ''}<button type="button" id="imd-novo">Carregar imagem deste dente</button></span></div>`;
    $$('.img-sel', el).forEach(x => x.remove());
    $$('.img-c', el).forEach(f => { $('.img-abrir', f).onclick = () => imagemVer(r.imagens, Number(f.dataset.i), r.tipos, desenhar); });
    $('#imd-novo', el).onclick = () => imagemCarregarDlg(p, r, desenhar, { dente });
    if ($('#imd-comp', el)) $('#imd-comp', el).onclick = () => imagensComparar([...r.imagens].reverse(), r.tipos);
    $('a', el).addEventListener('click', () => c.close());
  };
  await desenhar();
}
