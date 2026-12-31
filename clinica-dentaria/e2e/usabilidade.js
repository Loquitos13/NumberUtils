'use strict';
// Testes de usabilidade (Playwright, se estiver instalado — não é dependência do projeto).
// Arranca um servidor próprio (DEMO=1) numa pasta temporária, corre critérios mensuráveis e imprime uma tabela.
// Uso: npm run e2e
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let pw;
try { pw = require('playwright'); } catch {
  console.log('e2e/usabilidade: o Playwright não está instalado — testes de usabilidade ignorados (npm i -g playwright para os correr).');
  process.exit(0);
}

// Problemas conhecidos da aplicação: são verificados e reportados, mas não falham a execução.
// Quando um destes passar a "ok", retire-o daqui.
const CONHECIDOS = {
};

// ---------- servidor ----------
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
async function startServer() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-e2e-'));
  const proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, DEMO: '1', ADMIN_PASSWORD: 'admin' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i++) { // o primeiro arranque com DEMO=1 emite centenas de documentos de exemplo: leva uns 15 s
    if (proc.exitCode !== null) throw new Error('o servidor terminou:\n' + log);
    try { await fetch(base + '/api/me'); return { base, proc, dataDir }; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  proc.kill(); throw new Error('o servidor não arrancou:\n' + log);
}

// ---------- registo de resultados ----------
const resultados = [];
async function check(nome, fn) {
  const t = Date.now();
  try { const det = await fn(); resultados.push({ nome, ok: true, det: det || '', ms: Date.now() - t }); }
  catch (e) { resultados.push({ nome, ok: false, det: (e.message || String(e)).split('\n')[0].slice(0, 600), ms: Date.now() - t }); }
}

// ---------- utilitários de página ----------
const ROTAS = ['#/inicio', '#/agenda', '#/pacientes', '#/faturacao', '#/faturacao/devedores', '#/faturacao/caixa', '#/saft', '#/orcamentos',
  '#/proteses', '#/stocks', '#/listagens', '#/estatisticas', '#/config', '#/comercial', '#/comercial/contactos', '#/comercial/campanhas', '#/comercial/indicadores', '#/comercial/mensagens',
  '#/convencoes', '#/convencoes/autorizacoes', '#/convencoes/receber', '#/qualidade', '#/qualidade/equipamentos', '#/stocks/encomendas', '#/stocks/validades'];
const FICHA_TABS = ['resumo', 'odontograma', 'perio', 'tratamentos', 'anamnese', 'notas', 'marcacoes', 'orcamentos', 'documentos', 'cc', 'proteses', 'anexos', 'contactos', 'plano', 'imagens'];

async function main() {
  const { base, proc, dataDir } = await startServer();
  const browser = await pw.chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-PT' });
  // regista todos os toasts (desaparecem ao fim de 3–6 s)
  await ctx.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP: ${e.violatedDirective} bloqueou ${e.blockedURI || 'código em linha'} em ${e.sourceFile || location.hash}:${e.lineNumber || 0}`));
    window.__toasts = [];
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains('toast')) window.__toasts.push({ t: n.textContent, err: n.classList.contains('err') }); })
      .observe(document, { childList: true, subtree: true });
  });
  const page = await ctx.newPage();
  const erros = []; let rotaAtual = 'login', logado = false, aceita400 = false, aceita409 = false;
  page.on('pageerror', e => erros.push(`${rotaAtual}: pageerror ${e.message}${(e.stack || '').split('\n').slice(1, 3).map(l => ' ' + l.trim().replace(base, '')).join('')}`)); // com a origem: diz logo onde foi
  const csp = [];
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url || '';
    if (/^CSP: |Content Security Policy/.test(m.text())) csp.push(`${rotaAtual}: ${m.text().slice(0, 200)}`);
    if (!logado && /\/api\/me/.test(url) && /401/.test(m.text())) return; // 401 esperado antes do login
    if (aceita400 && /status of 400/.test(m.text())) return; // 400 provocado de propósito
    // as molduras dos documentos são sandbox sem scripts (M4): o que o browser bloqueia aí é o addInitScript deste teste, não a aplicação
    if (/Blocked script execution in 'about:srcdoc'/.test(m.text())) return;
    if (aceita409 && /status of 409/.test(m.text())) return; // 409 esperado: concluir uma consulta por cobrar
    erros.push(`${rotaAtual}: ${m.text()}${url ? ` [${url.replace(base, '')}]` : ''}`); // com o endereço do pedido: diz logo qual falhou
  });

  let pendentes = 0;
  page.on('request', () => pendentes++); page.on('requestfinished', () => pendentes--); page.on('requestfailed', () => pendentes--);
  const idle = async () => { for (let calmo = 0, i = 0; calmo < 3 && i < 100; i++) { await page.waitForTimeout(50); calmo = pendentes <= 0 ? calmo + 1 : 0; } };
  const nav = async h => { rotaAtual = h; await page.evaluate(h => { location.hash = h; }, h); await idle(); };
  const toasts = () => page.evaluate(() => window.__toasts.splice(0));
  const esperaToast = async (re, ms = 3000) => {
    const fim = Date.now() + ms; const vistos = [];
    while (Date.now() < fim) { vistos.push(...await toasts()); const t = vistos.find(x => re.test(x.t)); if (t) return t; await page.waitForTimeout(50); }
    throw new Error(`sem toast ${re} (vistos: ${JSON.stringify(vistos.map(x => x.t))})`);
  };
  const ativo = (pg = page) => pg.evaluate(() => { const a = document.activeElement; return { tag: a?.tagName, id: a?.id, name: a?.name || '', txt: (a?.textContent || '').trim().slice(0, 40), cls: a?.className || '', inModal: !!a?.closest('.modal-bg'), act: a?.dataset?.act || '', sel: a?.dataset?.sel || '' }; });
  // carrega Tab até pred(elemento ativo) ser verdadeiro; devolve n.º de Tabs
  const tabAte = async (pred, max = 80, tecla = 'Tab') => { for (let i = 1; i <= max; i++) { await page.keyboard.press(tecla); if (pred(await ativo())) return i; } throw new Error(`não alcançável com ${tecla} em ${max} toques (foco em ${JSON.stringify(await ativo())})`); };
  // espera primeiro que a aplicação acalme: um modal que ainda vem a caminho (ex.: o documento acabado de emitir, aberto depois do toast)
  // apareceria por cima do passo seguinte e tapava-lhe os botões
  const fecharModais = async () => { await idle(); await page.evaluate(() => document.querySelectorAll('.modal-bg').forEach(m => m.remove())); };
  const modalTopo = '.modal-bg:last-of-type';

  try {
    // ---------- login ----------
    await page.goto(base + '/');
    await page.fill('#login-form input[name=login]', 'admin');
    await page.fill('#login-form input[name=password]', 'admin');
    await page.press('#login-form input[name=password]', 'Enter');
    await page.waitForSelector('#app:not(.hidden)'); logado = true; await idle();
    // se hoje for feriado fixo (ex.: 1/12), desativa-o nesta base temporária: os fluxos marcam para hoje
    if (await page.evaluate(async () => { const md = isoDate().slice(5); const fs = (await GET('t/feriados')).filter(f => f.ativo && f.data === md);
      for (const f of fs) await PUT('t/feriados/' + f.id, { ativo: 0 }); return fs.length; })) { await page.reload(); await page.waitForSelector('#app:not(.hidden)'); await idle(); }

    // faixa global do estado da faturação: a base de demonstração está em preparação
    await check('Faixa global: em preparação aparece numa só linha, com role="status" e ligação para a configuração (admin)', async () => {
      const f = await page.evaluate(() => { const e = document.querySelector('#faixa'), b = e.getBoundingClientRect(), t = document.querySelector('#topbar').getBoundingClientRect();
        return { visivel: !e.hidden && b.height > 0, h: b.height, colada: Math.abs(t.top - b.bottom) < 1, txt: e.querySelector('[role=status]')?.textContent, href: e.querySelector('a')?.getAttribute('href') }; });
      assert.ok(f.visivel, 'a faixa não está visível');
      assert.equal(f.txt, 'Faturação em preparação: os documentos não têm validade fiscal');
      assert.ok(f.h <= 30, `a faixa tem ${f.h}px: mais de uma linha`); assert.ok(f.colada, 'a barra de topo não fica logo abaixo da faixa');
      assert.equal(f.href, '#/config/fiscal'); return `${f.h}px · "${f.txt}"`;
    });

    await check('Acessibilidade: html lang="pt"', async () => {
      const lang = await page.evaluate(() => document.documentElement.lang);
      assert.match(lang, /^pt(-PT)?$/i, `lang="${lang}"`); return `lang="${lang}"`;
    });

    // ---------- eficiência ----------
    await check('Eficiência: marcação a partir da agenda ≤ 5 ações', async () => {
      await nav('#/agenda'); await toasts(); let n = 0;
      await page.locator('.col').first().locator('.slot[data-t="19:00"]').click(); n++;
      await page.waitForSelector(`${modalTopo} [data-pac="paciente_id"]`);
      await page.locator(`${modalTopo} [data-pac="paciente_id"]`).fill('Clotilde'); n++;
      await page.waitForSelector(`${modalTopo} .ac-list b`);
      await page.keyboard.press('Enter'); n++;
      await page.locator(`${modalTopo} footer button.primary`).click(); n++;
      await idle();
      if (await page.locator('.modal-bg').count() > 1) { await page.locator(`${modalTopo} footer button.primary`).click(); n++; } // conflito → gravar mesmo assim
      await esperaToast(/Marcação guardada/);
      assert.ok(n <= 5, `${n} ações`); return `${n} ações`;
    });

    await check('Eficiência: Ctrl+K → ficha em ≤ 3 ações', async () => {
      await nav('#/inicio'); let n = 0;
      await page.keyboard.press('Control+k'); n++;
      assert.equal((await ativo()).id, 'global-search', 'Ctrl+K não pôs o foco na pesquisa');
      await page.keyboard.type('Belchior'); n++;
      await page.waitForSelector('#topbar .ac-list b');
      await page.keyboard.press('Enter'); n++;
      await page.waitForFunction(() => /^#\/paciente\/\d+/.test(location.hash)); await idle();
      assert.match(await page.locator('#view h1').first().innerText(), /Belchior/);
      assert.ok(n <= 3, `${n} ações`); return `${n} ações (Ctrl+K, escrever, Enter)`;
    });

    const tratLinha = d => page.locator(`#pf-body tr:has-text("${d}") [data-sel]`);
    await check('Feedback: erro de validação legível (FS > 100 €)', async () => {
      await nav('#/paciente/1/tratamentos'); await toasts();
      await tratLinha('Implante').check(); await idle();
      await page.click('[data-act="faturar"]'); await page.waitForSelector(modalTopo);
      await page.selectOption(`${modalTopo} select[name=tipo]`, 'FS');
      await page.locator(`${modalTopo} footer button.primary`).click();
      const t = await esperaToast(/./);
      assert.ok(t.err, 'o toast não é de erro');
      assert.match(t.t, /fatura simplificada|100/i); assert.doesNotMatch(t.t, /undefined|null|Error|Erro \d{3}|\[object/);
      await page.keyboard.press('Escape'); return `"${t.t.slice(0, 60)}…"`;
    });

    await check('Feedback: erro da API (400) mostra mensagem pt-PT', async () => {
      await fecharModais(); await toasts();
      await page.click('#btn-new-pac'); await page.waitForSelector(`${modalTopo} input[name=nome]`);
      await page.fill(`${modalTopo} input[name=nome]`, 'Teste NIF Errado');
      await page.fill(`${modalTopo} input[name=data_nasc]`, '1990-01-01');
      await page.fill(`${modalTopo} input[name=nif]`, '123456780');
      const resp = page.waitForResponse(r => r.url().includes('/api/t/pacientes') && r.request().method() === 'POST');
      // o 400 é provocado: aceita-se desde antes do clique até o erro estar no ecrã (a mensagem da consola pode chegar antes ou bem depois da resposta)
      aceita400 = true;
      let st, t;
      try { await page.locator(`${modalTopo} footer button.primary`).click(); st = (await resp).status(); t = await esperaToast(/./); await idle(); } finally { aceita400 = false; }
      assert.equal(st, 400, 'esperava 400 do servidor');
      assert.ok(t.err); assert.match(t.t, /NIF inválido/); assert.doesNotMatch(t.t, /undefined|Error|Erro \d{3}|Bad Request/);
      await page.keyboard.press('Escape'); return `"${t.t}"`;
    });

    await check('Eficiência: FR a partir de tratamentos ≤ 5 passos', async () => {
      await fecharModais(); await nav('#/paciente/1'); await toasts(); let n = 0;
      await page.click('.tabs a[href$="/tratamentos"]'); n++; await idle();
      await tratLinha('Restauração').check(); n++; await idle();
      await page.click('[data-act="faturar"]'); n++; await page.waitForSelector(modalTopo);
      await page.locator(`${modalTopo} footer button.primary`).click(); n++;
      await page.waitForFunction(() => document.querySelectorAll('.modal-bg').length >= 2);
      await page.locator(`${modalTopo} footer button.primary`).click(); n++; // confirmação
      await esperaToast(/Fatura-recibo .* emitid/i);
      assert.ok(n <= 5, `${n} passos`); return `${n} passos (separador, seleção, FR, Emitir, Confirmar)`;
    });

    // o documento emitido fica aberto: é o HTML do servidor (impressao.js), não um desenho do browser
    await check('Documento: pré-visualização do servidor (ATCUD, QR) e Imprimir → 2.ª via', async () => {
      const doc = page.frameLocator(`${modalTopo} iframe`);
      await doc.locator('h1').waitFor();
      assert.equal(await doc.locator('h1').textContent(), 'Fatura-recibo');
      assert.equal(await doc.locator('.via').textContent(), 'Original');
      assert.match(await doc.locator('.qr').innerText(), /^ATCUD:/); assert.equal(await doc.locator('.qr svg').count(), 1);
      assert.match(await doc.locator('footer').innerText(), /ATCUD:[^]*Página 1 de 1/);
      assert.match(await page.locator(`${modalTopo} dl`).innerText(), /ATCUD[^]*Assinatura[^]*Série[^]*Ambiente/);
      // a impressão corre numa moldura escondida: conta-se a chamada em vez de abrir o diálogo do sistema
      await page.evaluate(() => { window.__prints = 0; const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get() { const w = d.get.call(this); if (w && this.id === 'doc-print') w.print = () => { window.__prints++; }; return w; } }); });
      assert.equal(await page.locator(`${modalTopo} footer button.primary`).textContent(), 'Imprimir');
      await page.locator(`${modalTopo} footer button.primary`).click();
      await page.waitForFunction(() => window.__prints === 1);
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-child footer button.primary')?.textContent === '2.ª via');
      assert.equal(await page.frameLocator(`${modalTopo} iframe`).locator('.via').textContent(), '2.ª via');
      const botoes = await page.locator(`${modalTopo} footer button`).allTextContents();
      assert.deepEqual(botoes, ['Anular', 'Nota de crédito', 'Enviar por e-mail', '2.ª via']);
      await page.keyboard.press('Escape'); await fecharModais(); return botoes.join(' · ');
    });

    await check('Eficiência: perio só com teclado (o dígito avança, Enter salta)', async () => {
      await nav('#/paciente/3/perio'); await toasts();
      const ps = page.locator('#pe-grid input[data-k="ps"]:not([disabled])');
      await ps.first().focus();
      const vals = ['3', '2', '4', '5', '3', '2']; let teclas = 0;
      for (let i = 0; i < vals.length; i++) {
        await page.keyboard.type(vals[i]); teclas++;
        const a = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
        assert.equal(a, await ps.nth(i + 1).getAttribute('aria-label'), `o dígito no local ${i + 1} não avançou para o seguinte`);
      }
      await page.keyboard.press('Enter'); // Enter salta um local sem o preencher
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), await ps.nth(7).getAttribute('aria-label'), 'Enter não saltou o local');
      assert.ok(await ps.nth(2).evaluate(i => i.classList.contains('p4')), 'a profundidade de 4 mm não ficou a vermelho');
      const nSave = await tabAte(a => a.id === 'pe-save', 200, 'Shift+Tab'); // de volta ao botão Guardar
      await page.keyboard.press('Enter');
      await esperaToast(/Exame guardado/);
      const gravados = await page.locator('#pe-grid input[data-k="ps"]:not([disabled])').evaluateAll(l => l.slice(0, 6).map(i => i.value));
      assert.deepEqual(gravados, vals);
      return `6 locais em ${teclas} teclas; Guardar a ${nSave} Shift+Tab`;
    });

    // ---------- teclado ----------
    await check('Teclado: foco visível (outline/box-shadow)', async () => {
      await nav('#/inicio');
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
      const maus = [];
      for (let i = 0; i < 18; i++) {
        await page.keyboard.press('Tab');
        const r = await page.evaluate(() => {
          const a = document.activeElement; if (!a || a === document.body) return null;
          const s = getComputedStyle(a);
          const vis = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
          return vis ? null : (a.id || a.tagName + '.' + a.className);
        });
        if (r) maus.push(r);
      }
      assert.equal(maus.length, 0, 'sem indicador: ' + maus.join(', ')); return '18 paragens de Tab com indicador';
    });

    await check('Teclado: marcação só com teclado', async () => {
      await nav('#/inicio'); await toasts();
      await page.evaluate(() => document.activeElement?.blur());
      const n1 = await tabAte(a => a.id === 'btn-new-marc', 300); // o foco parte de onde o teste anterior o deixou e dá a volta: o Início da demonstração tem um dia de agenda cheio
      await page.keyboard.press('Enter'); await page.waitForSelector(`${modalTopo} [data-pac]`); await page.waitForTimeout(60);
      assert.ok((await ativo()).inModal, 'o foco não entrou no modal');
      await page.keyboard.type('Deolindo'); await page.waitForSelector(`${modalTopo} .ac-list b`); await page.keyboard.press('Enter');
      const n2 = await tabAte(a => a.name === 'hora', 30);
      await page.keyboard.type('1930');
      const n3 = await tabAte(a => a.inModal && a.tag === 'BUTTON' && a.txt === 'Guardar', 40);
      await page.keyboard.press('Enter'); await idle();
      if (await page.locator('.modal-bg').count() > 1) { await tabAte(a => a.txt === 'Gravar mesmo assim', 10); await page.keyboard.press('Enter'); }
      await esperaToast(/Marcação guardada/);
      return `Tabs: ${n1} até "Nova marcação", ${n2} até Hora, ${n3} até Guardar`;
    });

    await check('Teclado: modal prende o foco (Tab)', async () => {
      await fecharModais(); await nav('#/inicio');
      await page.focus('#btn-new-marc'); await page.keyboard.press('Enter'); await page.waitForSelector(modalTopo); await page.waitForTimeout(60);
      for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); const a = await ativo(); assert.ok(a.inModal, `ao ${i + 1}.º Tab o foco saiu do modal (${a.tag}#${a.id})`); }
      return '40 Tabs dentro do modal';
    });

    await check('Teclado: Escape fecha o modal', async () => {
      if (!await page.locator('.modal-bg').count()) { await page.focus('#btn-new-marc'); await page.keyboard.press('Enter'); await page.waitForSelector(modalTopo); }
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.modal-bg').count(), 0, 'o modal continua aberto');
    });

    await check('Teclado: foco volta ao botão que abriu o modal', async () => {
      await page.focus('#btn-new-marc'); await page.keyboard.press('Enter'); await page.waitForSelector(modalTopo); await page.waitForTimeout(60);
      await page.keyboard.press('Escape');
      const a = await ativo(); await fecharModais();
      assert.equal(a.id, 'btn-new-marc', `foco em ${a.tag}#${a.id}`);
    });

    await check('Teclado: FR a partir de tratamentos', async () => {
      await nav('#/paciente/1/tratamentos'); await toasts();
      await page.focus('#tr-new');
      // vai até à caixa do tratamento ainda por faturar (Destartarização)
      const alvo = await tratLinha('Destartarização').getAttribute('data-sel');
      await tabAte(a => a.sel === alvo, 30);
      await page.keyboard.press('Space'); await idle();
      const depois = await ativo();
      assert.notEqual(depois.tag, 'BODY', 'depois de marcar a caixa o foco foi para <body> (tabela redesenhada)');
      await tabAte(a => a.act === 'faturar', 60); await page.keyboard.press('Enter'); await page.waitForSelector(modalTopo);
      await tabAte(a => a.inModal && a.txt === 'Emitir', 60); await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelectorAll('.modal-bg').length >= 2);
      await tabAte(a => a.inModal && a.txt === 'Emitir', 10); await page.keyboard.press('Enter');
      await esperaToast(/emitid/);
    });
    await fecharModais();

    // ---------- feedback: cada gravação mostra toast ----------
    await check('Feedback: cada gravação mostra toast', async () => {
      const falhas = [];
      const tenta = async (nome, fn, re) => { try { await toasts(); await fn(); await esperaToast(re); } catch (e) { falhas.push(`${nome}: ${e.message.slice(0, 80)}`); } await fecharModais(); };
      await tenta('paciente', async () => {
        await page.click('#btn-new-pac'); await page.fill(`${modalTopo} input[name=nome]`, 'Paciente Toast'); await page.fill(`${modalTopo} input[name=data_nasc]`, '1990-01-01');
        await page.locator(`${modalTopo} footer button.primary`).click();
      }, /Paciente guardado/);
      await tenta('tratamento', async () => {
        await nav('#/paciente/2/tratamentos'); await page.click('#tr-new');
        await page.fill(`${modalTopo} input[name=descricao]`, 'Consulta de teste'); await page.fill(`${modalTopo} input[name=preco]`, '20');
        await page.locator(`${modalTopo} footer button.primary`).click();
      }, /Tratamento guardado/);
      await tenta('anamnese', async () => { await nav('#/paciente/2/anamnese'); await page.fill('textarea[name=alergias]', 'Látex'); await page.click('#an-save'); }, /Anamnese guardada/);
      await tenta('nota clínica', async () => { await nav('#/paciente/2/notas'); await page.fill('#nt-txt', 'Nota de teste'); await page.click('#nt-add'); }, /Nota adicionada/);
      await tenta('configuração', async () => { await nav('#/config'); await page.locator('#cf-body button.primary').first().click(); }, /guardad/i);
      assert.equal(falhas.length, 0, falhas.join(' | '));
      return 'marcação, FR, perio (acima) + paciente, tratamento, anamnese, nota, configuração';
    });

    // ---------- caminhos com guardas (duplo clique, prefill, Esc, feriado, menus, Ctrl+S) ----------
    // conta os pedidos método+URL até se chamar a função devolvida
    const conta = (metodo, re) => { let n = 0; const f = r => { if (r.method() === metodo && re.test(r.url())) n++; }; page.on('request', f); return () => { page.off('request', f); return n; }; };

    await check('Clínica: o modelo de nota escreve a nota pelas escolhas', async () => {
      await nav('#/paciente/2/notas'); await page.waitForSelector('.nm-sel');
      await page.selectOption('.nm-sel', { label: 'Restauração' });
      await page.locator('.nm-form .nm-esc').first().locator('.chip').first().click();
      const texto = await page.inputValue('#nt-txt');
      assert.match(texto, /^Anestesia: articaína/, 'a escolha não entrou na nota'); assert.ok(!/\[/.test(texto), 'ficaram parênteses do modelo na nota');
      await page.selectOption('.nm-sel', ''); await page.fill('#nt-txt', ''); await page.evaluate(() => { App.dirty = false; });
      return texto.split('\n')[0];
    });
    await check('Clínica: implante com lote e UDI na ficha, com documento para o paciente', async () => {
      const pid = await page.evaluate(async () => { for (let i = 3; i < 40; i++) if ((await GET(`pacientes/${i}/implantes`)).some(x => x.dados.lote)) return i; });
      assert.ok(pid, 'a demonstração não tem nenhum implante com lote');
      await nav(`#/paciente/${pid}/resumo`); await page.waitForSelector('#pf-implantes');
      assert.match(await page.locator('#pf-implantes').innerText(), /DM\d+/, 'o lote não aparece na lista');
      await page.locator('#pf-implantes [data-imp-doc]').first().click();
      const doc = page.frameLocator(`${modalTopo} iframe.clin-doc`);
      assert.match(await doc.locator('body').innerText(), /Informação do implante[\s\S]*Lote[\s\S]*Identificador UDI/);
      await fecharModais();
      return `ficha ${pid}`;
    });
    await check('Clínica: aceitar uma alternativa do plano arquiva a outra; duas imagens comparam-se lado a lado', async () => {
      const pid = await page.evaluate(async () => { for (let i = 3; i < 40; i++) if ((await GET(`pacientes/${i}/plano`)).alternativas.length > 1) return i; });
      assert.ok(pid, 'a demonstração não tem nenhuma ficha com alternativas');
      await nav(`#/paciente/${pid}/plano`); await page.click('[data-aceitar="A"]'); await page.click(`${modalTopo} footer button.primary`); await esperaToast(/Alternativa A aceite/);
      let pl = await page.evaluate(id => GET(`pacientes/${id}/plano`), pid);
      assert.equal(pl.aceite, 'A'); assert.ok(pl.alternativas.every(a => a.estado === 'arquivada'), 'a alternativa B não ficou arquivada');
      await page.evaluate(id => POST(`pacientes/${id}/plano/repor`, {}), pid); // a demonstração fica como estava
      pl = await page.evaluate(id => GET(`pacientes/${id}/plano`), pid);
      assert.equal(pl.alternativas.filter(a => a.estado === 'proposta').length, 2, 'repor não devolveu as duas alternativas');
      await nav(`#/paciente/${pid}/imagens`); await page.waitForSelector('.img-c');
      await page.locator('.img-c input').nth(0).check(); await page.locator('.img-c input').nth(1).check(); await page.click('#im-comparar');
      assert.equal(await page.locator(`${modalTopo} .img-par .img-palco img`).count(), 2);
      await fecharModais();
      return `ficha ${pid}`;
    });
    await check('Robustez: duplo clique em Guardar exame (perio) → 1 POST', async () => {
      await nav('#/paciente/3/perio'); await page.selectOption('#pe-sel', 'novo'); await idle();
      assert.match(await page.locator('#pe-save').innerText(), /Guardar exame/);
      await page.locator('#pe-grid input[data-k="ps"]').first().fill('4');
      const fim = conta('POST', /\/api\/pacientes\/3\/perio$/);
      await page.dblclick('#pe-save'); await esperaToast(/Exame guardado/); await idle();
      const n = fim(); assert.equal(n, 1, `${n} POST`); return '1 POST';
    });

    await check('Eficiência: Nova marcação na consulta já traz o paciente (botão e Alt+N)', async () => {
      const m = (await page.evaluate(() => GET(`agenda?de=${isoDate()}&ate=${addDays(isoDate(), 7)}`)))[0];
      assert.ok(m, 'sem marcações na semana'); await nav('#/consulta/' + m.id);
      const vistos = [];
      for (const [modo, abrir] of [['botão', () => page.click('#btn-new-marc')], ['Alt+N', () => page.keyboard.press('Alt+N')]]) {
        await fecharModais(); await abrir(); await page.waitForSelector(`${modalTopo} [data-pac="paciente_id"]`);
        const [nome, id] = await page.evaluate(s => [document.querySelector(s + ' [data-pac="paciente_id"]').value, document.querySelector(s + ' input[name="paciente_id"]').value], modalTopo);
        assert.equal(nome, m.paciente_nome, `${modo}: paciente "${nome}"`); assert.equal(Number(id), m.paciente_id, `${modo}: paciente_id ${id}`);
        vistos.push(modo); await page.keyboard.press('Escape');
      }
      await fecharModais(); return `${vistos.join(' e ')} com ${m.paciente_nome}`;
    });

    // ---------- consulta → cobrar (spec §7–8) ----------
    // uma consulta de hoje ainda sem atos, com n atos feitos agora; a impressão fica contada em window.__prints
    const consultaComAtos = (n = 1) => page.evaluate(async n => {
      window.__prints = 0; const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get() { const w = d.get.call(this); if (w && this.id === 'doc-print') w.print = () => { window.__prints++; }; return w; } });
      const m = (await GET('dashboard')).hoje.find(x => x.estado_categoria === 'OUTRAS' && x.cobranca?.estado === 'sem_atos');
      if (!m) return null;
      for (const s of L().servicos.filter(s => s.ativo && s.preco > 0 && !s.iva).slice(0, n)) await POST('t/tratamentos', { paciente_id: m.paciente_id, medico_id: m.medico_id, servico_id: s.id, descricao: s.nome,
        preco: s.preco, iva: s.iva, iva_id: s.iva_id, estado: 'realizado', data: isoDate(), marcacao_id: m.id });
      return m;
    }, n);
    const cobranca = mid => page.evaluate(mid => GET(`consultas/${mid}/cobranca`), mid);
    const tituloModal = () => page.locator(`${modalTopo} header h2`).innerText();
    await check('Eficiência: cobrar consulta paga em numerário ≤ 3 ações depois de abrir', async () => {
      await fecharModais(); const m = await consultaComAtos(2); assert.ok(m, 'sem consultas de hoje por atender');
      await nav('#/consulta/' + m.id);
      assert.match(await page.locator('#cs-fat').innerText(), /^Cobrar \d+,\d\d\s€$/, 'botão principal com o valor');
      await page.click('#cs-fat'); await page.waitForSelector(`${modalTopo} #cb`);
      assert.equal((await ativo()).txt, 'Numerário', 'foco inicial no 1.º meio de pagamento');
      let n = 0;
      await page.click(`${modalTopo} [data-meio="Numerário"]`); n++;
      assert.equal(await page.locator(`${modalTopo} footer button.primary`).innerText(), 'Emitir e imprimir');
      await page.keyboard.press('Enter'); n++;
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      const c = await cobranca(m.id);
      assert.equal(c.estado, 'cobrada'); assert.equal(c.documentos.length, 1); assert.equal(c.documentos[0].tipo, 'FR');
      await page.waitForFunction(() => window.__prints >= 1, null, { timeout: 5000 }).catch(() => {});
      assert.equal(await page.evaluate(() => window.__prints), 1, 'imprimiu 1 vez sem pedir');
      // a impressão leva o foco para a moldura escondida; tem de voltar ao modal, senão o Enter seguinte perde-se
      const foco = await ativo(); assert.ok(foco.inModal, `depois de imprimir o foco ficou fora do modal (${foco.tag}#${foco.id})`);
      await page.keyboard.press('Enter'); await idle(); // Feito
      assert.equal(await page.locator('.modal-bg').count(), 0, 'Enter em "Feito" fecha');
      assert.equal(await page.locator('.badge.est').innerText(), 'Concluída'); assert.equal(await page.locator('#cs-fat').count(), 0);
      await page.evaluate(() => { document.querySelector('#print-area').innerHTML = ''; });
      assert.ok(n <= 3, `${n} ações`); return `${n} ações (Numerário, Enter) → ${c.documentos[0].numero}, consulta Concluída`;
    });
    await check('Teclado: cobrar a partir do Início só com Enter (troco calculado)', async () => {
      await fecharModais(); const m = await consultaComAtos(1); assert.ok(m, 'sem consultas de hoje por atender');
      await nav('#/inicio');
      const linha = page.locator('#view tr', { hasText: m.paciente_nome }).first();
      assert.match(await linha.innerText(), /Por cobrar/, 'estado visível na lista de hoje');
      assert.match(await page.locator('#in-cobrar').innerText(), new RegExp(m.paciente_nome), 'cartão "Por cobrar"');
      await linha.locator('[data-cobrar]').focus(); await page.keyboard.press('Enter'); await page.waitForSelector(`${modalTopo} #cb`);
      await page.keyboard.press('Enter'); // Numerário: fica o valor em falta, selecionado
      const total = Number(await page.evaluate(() => document.activeElement.value));
      await page.keyboard.type(String(total + 20));
      assert.match(await page.locator(`${modalTopo} #cb-saldo`).innerText(), /Troco\s+20,00\s€/);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      const d = await page.evaluate(async mid => GET('documentos/' + (await GET(`consultas/${mid}/cobranca`)).documentos[0].id), m.id);
      assert.deepEqual(d.pagamentos.map(x => [x.mecanismo, x.valor]), [['NU', total]], 'o troco não entra no documento');
      await page.keyboard.press('Enter'); await idle();
      assert.match(await page.locator('#view tr', { hasText: m.paciente_nome }).first().innerText(), /Cobrada/);
      await page.evaluate(() => { document.querySelector('#print-area').innerHTML = ''; });
      return `Enter, Enter, valor, Enter, Enter → ${d.numero}`;
    });
    await check('Cobrar: oferta "Outro" sem nota → erro junto ao campo; campos com nome; regista sem documento', async () => {
      await fecharModais(); const m = await consultaComAtos(1); assert.ok(m, 'sem consultas de hoje por atender');
      await nav('#/agenda'); await page.evaluate(mid => cobrarConsulta(mid), m.id); await page.waitForSelector(`${modalTopo} #cb`);
      assert.match(await tituloModal(), new RegExp('^Cobrar: ' + m.paciente_nome));
      await page.locator(`${modalTopo} [data-of]`).first().check();
      assert.equal(await page.locator(`${modalTopo} footer button.primary`).innerText(), 'Registar oferta');
      assert.ok(await page.locator(`${modalTopo} #cb-pagar`).isHidden(), 'sem nada a pagar não se pedem pagamentos');
      await page.selectOption(`${modalTopo} [data-mot]`, 'outro');
      const semNome = await page.evaluate(s => [...document.querySelectorAll(s + ' input, ' + s + ' select, ' + s + ' button')].filter(e => e.getClientRects().length &&
        !(e.getAttribute('aria-label') || e.labels?.length || e.textContent.trim() || e.title)).map(e => e.outerHTML.slice(0, 60)), modalTopo);
      assert.deepEqual(semNome, [], 'campos sem nome acessível');
      await page.keyboard.press('Enter');
      const er = await page.evaluate(() => { const a = document.activeElement; return { inv: a.getAttribute('aria-invalid'), msg: document.getElementById(a.getAttribute('aria-describedby'))?.textContent, txt: 'txt' in a.dataset }; });
      assert.deepEqual(er, { inv: 'true', msg: 'Escreva o motivo da oferta', txt: true });
      await page.keyboard.type('paciente antigo'); await page.keyboard.press('Enter');
      await esperaToast(/Oferta registada/); await idle();
      const c = await cobranca(m.id);
      assert.equal(c.estado, 'oferta'); assert.equal(c.documentos.length, 0);
      await nav('#/listagens/ofertas'); await page.click('#ls-go'); await idle();
      assert.match(await page.locator('#ls-res').innerText(), new RegExp(m.paciente_nome));
      return '"Escreva o motivo da oferta" no campo; oferta no relatório';
    });
    await check('Consulta: "Concluída" por cobrar → diz o que falta e fica em Início › Por cobrar', async () => {
      await fecharModais(); const m = await consultaComAtos(1); assert.ok(m, 'sem consultas de hoje por atender');
      await nav('#/consulta/' + m.id); await toasts();
      aceita409 = true; await page.locator('.steps button', { hasText: 'Concluída' }).click();
      const t = await esperaToast(/Falta cobrar \d+,\d\d\s€/); await idle(); aceita409 = false;
      assert.notEqual(await page.locator('.badge.est').innerText(), 'Concluída');
      await nav('#/agenda');
      assert.match(await page.locator(`.ev[data-id="${m.id}"]`).innerText(), /por cobrar/, 'estado na marcação da agenda');
      await nav('#/inicio');
      assert.match(await page.locator('#in-cobrar').innerText(), new RegExp(m.paciente_nome));
      return `"${t.t.slice(0, 60)}…"`;
    });

    await check('Início › Por cobrar: ato feito fora de uma marcação tem "Cobrar" e cobra-se na mesma janela', async () => {
      await fecharModais();
      const p = await page.evaluate(async () => {
        const p = (await GET('pacientes?limit=2&ativos=1')).at(-1), s = L().servicos.find(s => s.ativo && s.preco > 0 && !s.iva);
        await POST('t/tratamentos', { paciente_id: p.id, medico_id: L().medicos.find(m => m.ativo).id, servico_id: s.id, descricao: s.nome, preco: s.preco, iva: 0, estado: 'realizado', data: isoDate() });
        return { id: p.id, nome: p.nome, preco: s.preco };
      });
      await nav('#/agenda'); await nav('#/inicio'); // o teste anterior acabou no Início: sem mudar de rota o cartão não se redesenha
      const semBotao = await page.locator('#in-cobrar li').evaluateAll(ls => ls.filter(l => !l.querySelector('[data-cobrar]')).length);
      assert.equal(semBotao, 0, 'todas as linhas do cartão têm "Cobrar"');
      const linha = page.locator('#in-cobrar li', { hasText: p.nome }).first();
      const bt = linha.locator(`[data-cobrar="p${p.id}:${await page.evaluate(() => isoDate())}"]`);
      assert.equal(await bt.count(), 1, 'botão do ato sem marcação');
      assert.match(await bt.getAttribute('aria-label'), new RegExp('^Cobrar ' + p.nome));
      await bt.focus(); await page.keyboard.press('Enter'); await page.waitForSelector(`${modalTopo} #cb`);
      assert.match(await tituloModal(), new RegExp('^Cobrar: ' + p.nome));
      assert.match(await page.locator(`${modalTopo} #cb p`).first().innerText(), /atos registados na ficha/);
      assert.equal(await page.locator(`${modalTopo} footer button`, { hasText: 'Sem cobrança' }).count(), 0, 'sem marcação não há "Sem cobrança…"');
      await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); // Numerário pelo total; emitir
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      await page.locator(`${modalTopo} footer button`, { hasText: 'Feito' }).click(); await idle();
      const c = await page.evaluate(pid => GET(`pacientes/${pid}/cobranca?data=${isoDate()}`), p.id);
      assert.equal(c.estado, 'cobrada'); assert.equal(c.documentos[0].tipo, 'FR'); assert.equal(c.documentos[0].total, p.preco);
      assert.equal(await page.locator(`#in-cobrar [data-cobrar^="p${p.id}:"]`).count(), 0, 'saiu do cartão');
      await page.evaluate(() => { document.querySelector('#print-area').innerHTML = ''; });
      return `Enter, Enter, Enter → ${c.documentos[0].numero}`;
    });
    await check('Terceiro pagador: "Cobrar" mostra as duas partes numa linha; "A faturar a entidades" emite uma fatura à entidade', async () => {
      await fecharModais(); const m = await consultaComAtos(1); assert.ok(m, 'sem consultas de hoje por atender');
      const ent = await page.evaluate(async pid => {
        const e = await POST('t/entidades', { nome: 'Seguradora e2e', nif: '500000000', morada: 'Av. da Liberdade, 1', cod_postal: '1250-001', localidade: 'Lisboa', comparticipacao_pct: 70, ativo: 1 });
        await PUT('t/pacientes/' + pid, { entidade_id: e.id }); await refreshLookups();
        return e;
      }, m.paciente_id);
      const c = await cobranca(m.id);
      assert.ok(c.comparticipacao > 0 && Math.abs(c.total + c.comparticipacao - c.linhas[0].preco) < 0.005, 'paciente + entidade = preço');
      const eur = v => v.toFixed(2).replace('.', ',');
      await nav('#/inicio'); await page.evaluate(mid => cobrarConsulta(mid), m.id); await page.waitForSelector(`${modalTopo} #cb`);
      const linhasAntes = await page.locator(`${modalTopo} #cb-totais > div`).count();
      assert.equal((await page.locator(`${modalTopo} #cb-partes`).innerText()).replace(/\s+/g, ' '), `Paciente ${eur(c.total)} € · Seguradora e2e ${eur(c.comparticipacao)} €`);
      assert.equal(linhasAntes, 2, 'a janela ganha uma só linha (as partes) além de "A pagar"');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sem scroll horizontal');
      await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      await page.locator(`${modalTopo} footer button`, { hasText: 'Feito' }).click(); await idle();
      await nav('#/listagens/faturar-entidade');
      await page.selectOption('#ls-f [name=entidade_id]', String(ent.id)); await page.click('#ls-go'); await idle();
      const txt = await page.locator('#ls-res').innerText();
      assert.match(txt, new RegExp(eur(c.comparticipacao))); assert.ok(!txt.includes(m.paciente_nome), 'paciente só pelo n.º de processo');
      await page.locator('#ls-faturar').focus(); await page.keyboard.press('Enter');
      await page.waitForSelector(`${modalTopo} footer button.primary`); await page.click(`${modalTopo} footer button.primary`);
      const t = await esperaToast(/Emitida a FT /); await idle();
      assert.match(await page.locator('#ls-res').innerText(), /Sem resultados/, 'os atos ficam faturados');
      const d = await page.evaluate(async n => (await GET('documentos')).find(x => x.numero === n), t.t.replace('Emitida a ', '').trim());
      await page.evaluate(() => { document.querySelector('#print-area').innerHTML = ''; });
      return `"Paciente ${eur(c.total)} € · Seguradora e2e ${eur(c.comparticipacao)} €" → ${d ? d.numero : t.t}`;
    });

    await check('Agenda: Esc durante o arrasto (foco fora da grelha) cancela', async () => {
      await nav('#/inicio'); await page.evaluate(() => { AG.mode = 'dia'; AG.date = isoDate(); }); await nav('#/agenda');
      const ev = page.locator('#ag-body .ev').first(); await ev.scrollIntoViewIfNeeded();
      const id = Number(await ev.getAttribute('data-id'));
      const antes = await page.evaluate(id => GET('marcacoes/' + id), id);
      const b = await ev.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + 5); await page.mouse.down();
      for (let i = 1; i <= 4; i++) await page.mouse.move(b.x + b.width / 2, b.y + 5 + i * 15);
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('Escape'); await page.mouse.up(); await idle();
      const modais = await page.locator('.modal-bg').count(); await fecharModais();
      const depois = await page.evaluate(id => GET('marcacoes/' + id), id);
      assert.equal(modais, 0, 'abriu a confirmação de remarcar depois do Esc');
      assert.equal(depois.inicio, antes.inicio, 'a marcação mudou de hora');
      return 'sem modal, marcação na mesma hora';
    });

    await check('Agenda: vaga num feriado avisa antes de abrir Nova marcação', async () => {
      const dia = await page.evaluate(() => addDays(isoDate(), 30));
      const { id } = await page.evaluate(d => POST('t/feriados', { nome: 'Feriado e2e', data: d, fixo: 0, ativo: 1 }), dia);
      try {
        await nav('#/inicio'); await page.evaluate(d => { AG.feriados = {}; AG.mode = 'dia'; AG.date = d; }, dia); await nav('#/agenda');
        await page.locator('.col').first().locator('.slot[data-t="10:00"]').click(); await page.waitForSelector(modalTopo); await idle();
        const txt = await page.locator(modalTopo).innerText();
        assert.match(txt, /feriado \(Feriado e2e\)/, 'o 1.º modal não é o aviso de feriado');
        assert.equal(await page.locator('[data-pac="paciente_id"]').count(), 0, 'o formulário abriu antes do aviso');
        await page.locator(`${modalTopo} footer button.primary`).click(); await page.waitForSelector(`${modalTopo} [data-pac="paciente_id"]`);
        return '"Marcar mesmo assim?" e só depois o formulário';
      } finally {
        await fecharModais(); await page.evaluate(async id => { await DEL('t/feriados/' + id); AG.feriados = {}; AG.date = isoDate(); }, id);
      }
    });

    await check('Teclado: menu "Mais ⋯" abre, Esc fecha e devolve o foco, clique fora fecha', async () => {
      await nav('#/agenda');
      const sum = page.locator('#view details.mais > summary'), aberto = () => page.evaluate(() => document.querySelector('#view details.mais').open);
      await sum.click(); assert.ok(await aberto(), 'não abriu');
      await page.keyboard.press('Escape'); assert.ok(!await aberto(), 'Esc não fechou');
      assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('#view details.mais > summary')), `foco em ${JSON.stringify(await ativo())}`);
      await sum.click(); assert.ok(await aberto(), 'não reabriu');
      await page.click('#ag-title'); assert.ok(!await aberto(), 'clique fora não fechou');
      return 'abre, Esc → summary, clique fora fecha';
    });

    await check('Teclado: Ctrl+S nas notas clínicas grava 1 nota', async () => {
      await nav('#/paciente/2/notas'); await toasts();
      const antes = (await page.evaluate(() => GET('pacientes/2/notas'))).length;
      await page.fill('#nt-txt', 'Nota por Ctrl+S');
      const fim = conta('POST', /\/api\/notas$/);
      await page.keyboard.press('Control+s'); await page.keyboard.press('Control+s');
      await esperaToast(/Nota adicionada/); await idle();
      const n = fim(), depois = (await page.evaluate(() => GET('pacientes/2/notas'))).length;
      assert.equal(n, 1, `${n} POST`); assert.equal(depois - antes, 1, `${depois - antes} notas novas`);
      return '1 POST, 1 nota';
    });
    await toasts();

    // ---------- faturação certificada e SAF-T (admin) ----------
    await check('Fiscal: erro do servidor fica por baixo do campo e o campo mantém o foco', async () => {
      await nav('#/config/fiscal'); await page.waitForSelector('#fc-novaserie'); await toasts();
      aceita400 = true;
      await page.fill('#fc-cert', '99999'); await page.keyboard.press('Tab'); await page.waitForSelector('.fc-erro:not(:empty)'); await idle();
      aceita400 = false;
      const r = await page.evaluate(() => ({ msg: document.querySelector('.fc-erro').textContent, foco: document.activeElement.id, inval: document.activeElement.getAttribute('aria-invalid') }));
      assert.match(r.msg, /certificado inválido/); assert.equal(r.foco, 'fc-cert'); assert.equal(r.inval, 'true');
      await page.fill('#fc-cert', '9999'); await page.keyboard.press('Tab'); await esperaToast(/Guardado/); await idle();
      assert.equal(await page.evaluate(() => document.querySelector('.fc-erro').textContent), '', 'o erro não saiu depois de corrigir');
      return r.msg.slice(0, 40);
    });
    await check('Fiscal: lista do que falta é viva; "Entrar em produção" só com tudo feito (só teclado)', async () => {
      const falta = () => page.$$eval('.fc-check .badge.danger', l => l.length);
      const antes = await falta();
      assert.ok(await page.isDisabled('#fc-producao'), 'botão ativo com pontos em falta');
      // "Resolver" leva o foco ao campo
      await page.focus('.fc-check a[href="#fc-pnif"]'); await page.keyboard.press('Enter');
      assert.equal((await ativo()).id, 'fc-pnif');
      await page.keyboard.type('123456789'); await page.keyboard.press('Tab'); await esperaToast(/Guardado/);
      await page.keyboard.type('Produtor de Teste, Lda.'); await page.keyboard.press('Tab'); await esperaToast(/Guardado/); await idle();
      // nova série: propõe o ano e os tipos em falta; Enter no botão cria
      await page.focus('#fc-novaserie'); await page.keyboard.press('Enter'); await page.waitForSelector(`${modalTopo} input[name=identificador]`);
      assert.equal(await page.inputValue(`${modalTopo} input[name=identificador]`), String(new Date().getFullYear()));
      await tabAte(a => a.inModal && a.txt === 'Criar', 20); await page.keyboard.press('Enter'); await esperaToast(/séries criadas/); await idle();
      const cods = await page.$$eval('[data-cod]', l => l.map(i => i.id));
      assert.ok(cods.length >= 5, `${cods.length} séries à espera de código`);
      // formato validado pelo servidor ao sair do campo; código de teste "AA" recusado em produção
      aceita400 = true;
      await page.fill('#' + cods[0], 'abc'); await page.keyboard.press('Tab'); await page.waitForSelector('#fc-series .fc-erro:not(:empty)'); await idle();
      assert.match(await page.innerText('#fc-series .fc-erro'), /Código de validação inválido/);
      await page.fill('#' + cods[0], 'AABCDFGH'); await page.keyboard.press('Tab'); await idle();
      assert.match(await page.innerText('#fc-series .fc-erro'), /Código de teste/);
      aceita400 = false;
      for (const [k, id] of cods.entries()) { await page.fill('#' + id, 'BCDFGHJ' + (k + 2)); await page.keyboard.press('Tab'); await esperaToast(/Código guardado/); await idle(); }
      assert.equal(await falta(), 0, 'ainda há pontos em falta'); assert.ok(!(await page.isDisabled('#fc-producao')), 'botão desativado com tudo feito');
      // confirmação séria: sem o visto não avança (não se entra em produção: os outros fluxos emitem em preparação)
      await page.click('#fc-producao'); await page.waitForSelector(`${modalTopo} #fc-sei`);
      assert.match(await page.innerText(modalTopo), /Não há volta atrás/i);
      await page.click(`${modalTopo} footer button.danger`); await esperaToast(/não há volta atrás/);
      await page.keyboard.press('Escape'); await page.waitForSelector('.modal-bg', { state: 'detached' });
      assert.equal(await page.evaluate(async () => (await GET('fiscal/estado')).ambiente), 'preparacao');
      const n = await page.evaluate(() => [...document.querySelectorAll('#cf-body button, #cf-body a, #cf-body input, #cf-body select, #cf-body textarea')].filter(e => e.getClientRects().length).length);
      assert.ok(n <= 25, `${n} controlos visíveis`);
      return `${antes} em falta → 0; ${n} controlos`;
    });
    await check('SAF-T: mês anterior por omissão; erro legível; erros bloqueiam "Exportar", avisos não; descarrega', async () => {
      // a rota é de outra faixa: aqui o servidor é simulado
      let resp = { status: 400, json: { erro: 'O mês pedido ainda não tem documentos' } };
      await page.route('**/api/saft/verificar*', r => r.fulfill(resp));
      await page.route(/\/api\/saft\?/, r => r.fulfill({ status: 200, contentType: 'application/xml', headers: { 'Content-Disposition': 'attachment; filename="SAFT-PT_teste.xml"' }, body: '<AuditFile/>' }));
      try {
        await nav('#/saft'); await page.waitForSelector('#sf-verificar'); await toasts();
        const ant = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
        assert.deepEqual([await page.inputValue('#sf-mes'), await page.inputValue('#sf-ano')], [String(ant.getMonth() + 1), String(ant.getFullYear())]);
        assert.match(await page.innerText('#sf-prazo'), /Enviar à AT até dia 5 de \p{L}+.*(faltam \d+ dias?|termina hoje|terminou há \d+ dias?)/u);
        assert.ok(await page.isDisabled('#sf-exportar'), 'exporta sem verificar');
        aceita400 = true; await page.click('#sf-verificar'); await page.waitForSelector('#sf-res .alert.danger'); aceita400 = false;
        assert.match(await page.innerText('#sf-res'), /Não foi possível verificar\. O mês pedido ainda não tem documentos/);
        const resumo = { faturas: 41, notas_credito: 2, recibos: 37, orcamentos: 5, total_credito: 4312.5, total_debito: 120 };
        resp = { json: { ok: false, resumo, problemas: [{ nivel: 'erro', texto: 'Falta o código postal da clínica.' }, { nivel: 'aviso', texto: '2 clientes sem país.' }] } };
        await page.click('#sf-verificar'); await page.waitForSelector('#sf-res .facts');
        assert.match(await page.innerText('#sf-res'), /Falta o código postal[\s\S]*Corrija o erro para poder exportar/); assert.ok(await page.isDisabled('#sf-exportar'), 'exporta com erros');
        resp = { json: { ok: true, resumo, problemas: [{ nivel: 'aviso', texto: '2 clientes sem país.' }] } };
        await page.focus('#sf-verificar'); await page.keyboard.press('Enter'); await page.waitForSelector('#sf-exportar:not([disabled])');
        assert.equal((await ativo()).id, 'sf-exportar', 'o foco não passou para Exportar');
        const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]); await esperaToast(/SAF-T exportado/);
        await page.selectOption('#sf-mes', String(new Date().getMonth() + 1));
        assert.ok(await page.isDisabled('#sf-exportar'), 'mudar o mês não obriga a verificar outra vez');
        return dl.suggestedFilename();
      } finally { aceita400 = false; await page.unroute('**/api/saft/verificar*'); await page.unroute(/\/api\/saft\?/); }
    });
    await toasts();

    // ---------- varrimento de rotas ----------
    // ---------- SAF-T enviado, cópias de segurança, logótipo e pedidos repetidos ----------
    await check('SAF-T: o prazo só fica a vermelho enquanto o mês estiver por enviar; marcar como enviado e desfazer (teclado)', async () => {
      await nav('#/inicio'); await nav('#/saft'); await page.waitForSelector('#sf-marcar'); await toasts(); // de novo: o fluxo anterior deixou outro mês escolhido
      assert.equal(await page.locator('#sf-prazo .danger').count() + await page.locator('#sf-prazo b').count() > 0, true);
      assert.equal(await page.innerText('#sf-marcar'), 'Marcar como enviado à AT');
      await page.focus('#sf-marcar'); await page.keyboard.press('Enter'); await esperaToast(/marcado como enviado/); await idle();
      assert.match(await page.innerText('#sf-prazo'), /^Enviado à AT marcado em \d\d\/\d\d\/\d{4} \d\d:\d\d por /);
      assert.equal(await page.locator('#sf-prazo .danger').count(), 0, 'mês enviado ainda a vermelho');
      assert.equal((await ativo()).id, 'sf-marcar', 'o foco fica no botão (agora "Desfazer")');
      assert.match(await page.innerText('#sf-hist'), /SAF-T marcado como enviado à AT: \d{4}-\d\d/);
      // outro mês não herda o estado; voltar ao mesmo mostra-o
      const mes = await page.inputValue('#sf-mes'), outro = mes === '1' ? '2' : String(Number(mes) - 1);
      await page.selectOption('#sf-mes', outro); assert.doesNotMatch(await page.innerText('#sf-prazo'), /Enviado à AT/);
      await page.selectOption('#sf-mes', mes); assert.match(await page.innerText('#sf-prazo'), /^Enviado à AT/);
      await page.focus('#sf-marcar'); await page.keyboard.press('Enter'); await esperaToast(/por enviar/); await idle();
      assert.equal(await page.innerText('#sf-marcar'), 'Marcar como enviado à AT');
      assert.deepEqual(await page.evaluate(() => GET('saft/enviados')), {});
      return 'marcar → azul, sem vermelho; desfazer → por enviar; fica no histórico';
    });
    await check('Cópia de segurança: mostra a última descarregada e as automáticas; a faixa vermelha aparece ao administrador com mais de 7 dias', async () => {
      await nav('#/config/backup'); await page.waitForSelector('#bk-estado');
      const t = await page.innerText('#bk-estado');
      assert.match(t, /Ainda não descarregou nenhuma cópia/); assert.match(t, /Cópia automática diária.*ficam as últimas 14.*mesmo disco/s);
      // faixa: com a última cópia há 8 dias fica vermelha e leva ao ecrã; com cópia de hoje desaparece (fica a da preparação)
      const faixa = dias => page.evaluate(dias => { const c = L().config, d = new Date(); d.setDate(d.getDate() - dias); c.backup_descarregado_em = isoDate(d) + ' 10:00'; faixaFiscal();
        return [document.querySelector('#faixa').className, document.querySelector('#faixa-txt').textContent, document.querySelector('#faixa-acao a')?.getAttribute('href')]; }, dias);
      assert.deepEqual(await faixa(8), ['danger', 'A última cópia de segurança guardada fora deste computador tem 8 dias', '#/config/backup']);
      assert.equal((await faixa(7))[0], '', 'aos 7 dias ainda não avisa');
      assert.match((await faixa(0))[1], /preparação/);
      await page.evaluate(() => refreshLookups()); await idle();
      return 'estado no ecrã; faixa aos 8 dias';
    });
    await check('Logótipo dos documentos: carregar PNG, pré-visualizar, recusa do que não é PNG com mensagem, remover', async () => {
      const zlib = require('node:zlib');
      const bloco = (tipo, dados) => { const b = Buffer.concat([Buffer.from(tipo, 'latin1'), dados]), c = Buffer.alloc(4), n = Buffer.alloc(4); n.writeUInt32BE(dados.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([n, b, c]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8;
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(Buffer.from([0, 128]))), bloco('IEND', Buffer.alloc(0))]);
      await nav('#/config'); await page.waitForSelector('#cf-logo-img:not([hidden])'); await toasts();
      assert.match(await page.innerText('#cf-logo-nota'), /logótipo que vem com a aplicação/);
      assert.ok(await page.isHidden('#cf-logo-rm'), '"Remover" sem logótipo próprio');
      await page.setInputFiles('#cf-logo-f', { name: 'logo.png', mimeType: 'image/png', buffer: png }); await esperaToast(/Logótipo guardado/); await idle();
      assert.match(await page.innerText('#cf-logo-nota'), /^Logótipo da clínica/); assert.ok(await page.isVisible('#cf-logo-rm'));
      assert.ok(await page.evaluate(() => document.querySelector('#cf-logo-img').naturalWidth === 1), 'pré-visualização com a imagem carregada');
      assert.ok((await page.evaluate(async () => (await fetch('/api/documentos/1/html')).text())).includes(png.toString('base64')), 'os documentos já saem com ele');
      aceita400 = true;
      try { await page.setInputFiles('#cf-logo-f', { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from('isto não é um PNG') }); const t = await esperaToast(/PNG/); assert.ok(t.err); await idle(); } finally { aceita400 = false; }
      assert.match(await page.innerText('#cf-logo-nota'), /^Logótipo da clínica/, 'o ficheiro recusado não substitui o logótipo');
      await page.click('#cf-logo-rm'); await page.click(`${modalTopo} footer button.primary`); await esperaToast(/Logótipo removido/); await idle();
      assert.ok(await page.isHidden('#cf-logo-rm')); assert.match(await page.innerText('#cf-logo-nota'), /vem com a aplicação/);
      return 'carregar, pré-visualizar, recusar, remover';
    });
    await check('Pedido repetido: o mesmo documento logo a seguir pede confirmação; "Cancelar" não emite, "Emitir outro" emite', async () => {
      await fecharModais(); await toasts();
      const emitir = () => page.evaluate(() => { window.__rep = POSTemitir('documentos', { tipo: 'PF', paciente_id: 2, linhas: [{ descricao: 'Pedido repetido (teste)', preco: 12.34, iva: 0 }] }).then(d => d.numero, e => 'ERRO ' + e.message); });
      const fim = () => page.evaluate(() => window.__rep);
      await emitir(); const n1 = await fim(); assert.match(n1, /^PF /);
      aceita409 = true;
      try {
        await emitir(); await page.waitForSelector(`${modalTopo} footer button.primary`);
        assert.match(await page.innerText(modalTopo), new RegExp(`Acabou de emitir um documento igual.*${n1.replace(/[/ ]/g, '.')}.*confirme`, 's'));
        await page.keyboard.press('Escape'); assert.match(await fim(), /^ERRO Acabou de emitir/, 'cancelar não emite');
        await emitir(); await page.waitForSelector(`${modalTopo} footer button.primary`);
        assert.equal(await page.innerText(`${modalTopo} footer button.primary`), 'Emitir outro');
        await page.click(`${modalTopo} footer button.primary`);
        const n2 = await fim(); assert.match(n2, /^PF /); assert.notEqual(n2, n1); await idle();
        return `${n1} → confirmação → ${n2}`;
      } finally { aceita409 = false; }
    });

    const extra = [];
    await nav('#/config'); extra.push(...(await page.$$eval('[data-s]', l => l.map(b => '#/config/' + b.dataset.s))).filter(h => h !== '#/config/clinica'));
    await nav('#/listagens'); extra.push(...(await page.$$eval('a[href^="#/listagens/"]', l => l.map(a => a.getAttribute('href')))));
    const marc = await page.evaluate(() => GET(`agenda?de=${isoDate()}&ate=${addDays(isoDate(), 7)}`));
    const consulta = marc[0] ? ['#/consulta/' + marc[0].id] : [];
    const fichas = FICHA_TABS.map(t => `#/paciente/1/${t}`);
    const todas = [...ROTAS, ...consulta, ...fichas, ...new Set(extra)];

    const sondas = { cru: [], ids: [], nomes: [], icones: [], imgs: [], contraste: [] };
    const sonda = () => page.evaluate(() => {
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const root = document.querySelector('#app');
      const texto = root.innerText + ' ' + [...document.querySelectorAll('.modal-bg')].map(m => m.innerText).join(' ')
        + ' ' + [...root.querySelectorAll('input:not([type=hidden]), textarea')].map(i => i.value).join(' ');
      const cru = (texto.match(/\b(undefined|null|NaN)\b|\[object Object\]/g) || []);
      const ids = {}; for (const e of document.querySelectorAll('[id]')) ids[e.id] = (ids[e.id] || 0) + 1;
      const dup = Object.entries(ids).filter(([, n]) => n > 1).map(([k]) => k);
      const desc = e => `${e.tagName.toLowerCase()}${e.name ? '[name=' + e.name + ']' : ''}${e.id ? '#' + e.id : ''}`;
      const nomes = [...document.querySelectorAll('#app input:not([type=hidden]), #app select, #app textarea, .modal-bg input:not([type=hidden]), .modal-bg select, .modal-bg textarea')]
        .filter(vis).filter(e => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || (e.labels && e.labels.length) || e.title || e.placeholder)).map(desc);
      const icones = [...document.querySelectorAll('button, a.btn')].filter(vis).filter(b => !b.textContent.trim() && b.querySelector('svg') && !b.getAttribute('aria-label') && !b.getAttribute('aria-labelledby')).map(b => b.outerHTML.slice(0, 60));
      const imgs = [...document.querySelectorAll('img')].filter(i => !i.hasAttribute('alt')).map(i => i.src.slice(0, 40));
      // contraste
      const parse = c => {
        let m = c.match(/^rgba?\(([^)]+)\)/); if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; }
        m = c.match(/^color\(srgb ([^)]+)\)/); if (m) { const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number); return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p[3] ?? 1 }; }
        return null;
      };
      const mix = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
      const fundo = el => { const cam = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { cam.push(c); if (c.a >= 1) break; } } return cam.reverse().reduce((b, c) => mix(c, b), { r: 255, g: 255, b: 255, a: 1 }); };
      const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const razao = el => { const bg = fundo(el); const fg = mix(parse(getComputedStyle(el).color) || { r: 0, g: 0, b: 0, a: 1 }, bg); const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
      const alvos = [document.body, ...[...document.querySelectorAll('#view td, #view p, button:not(:disabled), a.btn')].filter(vis).filter(e => e.innerText.trim()).slice(0, 300)];
      const contraste = alvos.map(e => ({ r: razao(e), d: (e === document.body ? 'body' : `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} "${e.innerText.trim().slice(0, 20)}"`) })).filter(x => x.r < 4.5).map(x => `${x.d} ${x.r.toFixed(2)}`);
      return { cru: cru.length ? [...new Set(cru)].join(',') : '', dup, nomes, icones, imgs, contraste };
    });

    const tempos = [], lentas = [];
    for (const h of todas) {
      await fecharModais(); rotaAtual = h;
      const t0 = Date.now(); await nav(h); const ms = Date.now() - t0;
      tempos.push(ms); if (ms >= 1000) lentas.push(`${h} ${ms}ms`);
      const s = await sonda();
      if (s.cru) sondas.cru.push(`${h}: ${s.cru}`);
      if (s.dup.length) sondas.ids.push(`${h}: ${s.dup.join(',')}`);
      if (s.nomes.length) sondas.nomes.push(`${h}: ${s.nomes.length} (${s.nomes.slice(0, 3).join(' ')})`);
      if (s.icones.length) sondas.icones.push(`${h}: ${s.icones[0]}`);
      if (s.imgs.length) sondas.imgs.push(`${h}: ${s.imgs.join(',')}`);
      for (const c of s.contraste) if (!sondas.contraste.some(x => x.split(' "')[0].endsWith(c.split(' "')[0]))) sondas.contraste.push(`${h}: ${c}`); // um exemplo por classe
    }
    // modais principais também
    for (const [nome, abrir] of [['modal Nova marcação', () => page.click('#btn-new-marc')], ['modal Novo paciente', () => page.click('#btn-new-pac')]]) {
      await fecharModais(); await nav('#/inicio'); await abrir(); await page.waitForSelector(modalTopo); await idle();
      const s = await sonda();
      if (s.cru) sondas.cru.push(`${nome}: ${s.cru}`);
      if (s.nomes.length) sondas.nomes.push(`${nome}: ${s.nomes.length} (${s.nomes.slice(0, 3).join(' ')})`);
      if (s.dup.length) sondas.ids.push(`${nome}: ${s.dup.join(',')}`);
    }
    await fecharModais();
    const n = todas.length;
    const totalNomes = sondas.nomes.reduce((s, x) => s + Number(x.split(': ')[1].split(' ')[0]), 0);
    await check(`Feedback: sem "undefined/null/NaN/[object Object]" (${n} ecrãs)`, () => { assert.equal(sondas.cru.length, 0, sondas.cru.join(' | ')); });
    await check('Acessibilidade: sem ids duplicados', () => { assert.equal(sondas.ids.length, 0, sondas.ids.join(' | ')); });
    await check('Acessibilidade: campos com nome acessível', () => { assert.equal(sondas.nomes.length, 0, `${totalNomes} campos sem nome em ${sondas.nomes.length} ecrãs: ${sondas.nomes.slice(0, 3).join(' | ')}`); });
    await check('Acessibilidade: botões só com ícone têm aria-label', () => { assert.equal(sondas.icones.length, 0, sondas.icones.slice(0, 3).join(' | ')); });
    await check('Acessibilidade: imagens com alt', () => { assert.equal(sondas.imgs.length, 0, sondas.imgs.join(' | ')); });
    await check('Acessibilidade: contraste ≥ 4,5:1', () => { assert.equal(sondas.contraste.length, 0, sondas.contraste.join(' | ')); });
    await check('Desempenho: cada rota principal < 1 s', () => { assert.equal(lentas.length, 0, lentas.join(', ')); return `máx. ${Math.max(...tempos)} ms em ${n} ecrãs`; });

    // ---------- responsivo ----------
    for (const [w, hh] of [[390, 800], [1024, 768], [1366, 768], [1400, 900]]) {
      await check(`Responsivo: sem scroll horizontal a ${w}×${hh}`, async () => {
        await page.setViewportSize({ width: w, height: hh }); const maus = [];
        for (const h of [...ROTAS, '#/paciente/1/resumo', '#/paciente/1/perio', '#/paciente/1/odontograma']) {
          await nav(h);
          const r = await page.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth]);
          if (Math.max(...r) > 1) maus.push(`${h} +${Math.max(...r)}px`);
        }
        assert.equal(maus.length, 0, maus.join(', '));
      });
    }
    await check('Responsivo: alvos de toque ≥ 32px (tablet)', async () => {
      // ecrã tátil (pointer: coarse), como num tablet: é aí que as regras de toque do app.css se aplicam
      const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'emulação de toque ativa');
      await page.setViewportSize({ width: 1024, height: 768 }); const maus = []; let total = 0;
      for (const h of ['#/inicio', '#/agenda', '#/pacientes', '#/paciente/1/tratamentos', '#/faturacao']) {
        await nav(h);
        const r = await page.evaluate(() => [...document.querySelectorAll('#app button, #app a, #app input:not([type=hidden]):not([type=checkbox]), #app select')]
          .map(e => [e, e.getBoundingClientRect()]).filter(([, b]) => b.width > 0 && b.height > 0)
          .map(([e, b]) => ({ ok: b.height >= 32 && b.width >= 32, d: `${e.tagName.toLowerCase()} "${(e.innerText || e.name || '').trim().slice(0, 14)}" ${Math.round(b.width)}×${Math.round(b.height)}` })));
        total += r.length; maus.push(...r.filter(x => !x.ok).map(x => `${h} ${x.d}`));
      }
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await cdp.detach();
      assert.equal(maus.length, 0, `${maus.length}/${total} alvos pequenos, ex.: ${maus.slice(0, 3).join(' | ')}`);
    });
    await check('Faixa global: a 1024×768 cabe numa linha, não cria scroll horizontal e fica presa ao topo', async () => {
      await page.setViewportSize({ width: 1024, height: 768 }); await nav('#/faturacao');
      const f = await page.evaluate(() => { const m = document.querySelector('#main'), e = document.querySelector('#faixa'), s = e.querySelector('[role=status]'); m.scrollTop = 200;
        const b = e.getBoundingClientRect(), t = document.querySelector('#topbar').getBoundingClientRect(); m.scrollTop = 0;
        return { extra: Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, m.scrollWidth - m.clientWidth), h: b.height, top: b.top, ttop: t.top, cortado: s.scrollWidth > s.clientWidth }; });
      assert.ok(f.extra <= 1, `scroll horizontal de ${f.extra}px`); assert.ok(f.h <= 30, `${f.h}px de altura`); assert.ok(!f.cortado, 'o texto fica cortado');
      assert.equal(f.top, 0, 'a faixa não fica presa ao topo ao deslocar'); assert.equal(f.ttop, f.h, 'a barra de topo fica por baixo da faixa');
      return `${f.h}px, sem scroll horizontal`;
    });
    // ---------- revisão de UX: Início sem botões cortados, Comunicação dentro do Comercial, separadores da ficha ----------
    await check('Início: uma ação por linha, nada cortado a 1400, 1024 e 390 px', async () => {
      const det = [];
      for (const [w, hh] of [[1400, 900], [1024, 768], [390, 800]]) {
        await page.setViewportSize({ width: w, height: hh }); await nav('#/agenda'); await nav('#/inicio');
        const r = await page.evaluate(() => {
          const caixa = document.querySelector('#in-hoje').getBoundingClientRect(), linhas = [...document.querySelectorAll('#in-hoje tbody tr')];
          const visiveis = tr => [...tr.querySelectorAll('.linha-acoes > button, .linha-acoes > a, .linha-acoes > details > summary')].filter(e => e.getClientRects().length);
          return { linhas: linhas.length, pagina: document.documentElement.scrollWidth - innerWidth, main: document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth,
            cortados: linhas.flatMap(tr => visiveis(tr)).filter(e => { const b = e.getBoundingClientRect(); return b.right > caixa.right + 1 || b.left < caixa.left - 1; }).length,
            demais: linhas.filter(tr => visiveis(tr).length > 2).length, desliza: [...document.querySelectorAll('#in-hoje, #in-hoje *:not(.sr-only)')].filter(e => e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible').length };
        });
        assert.ok(r.linhas > 0, 'a demonstração não tem consultas hoje');
        assert.ok(r.pagina <= 1 && r.main <= 1, `${w}px: a página desliza para o lado (${Math.max(r.pagina, r.main)}px)`);
        assert.equal(r.cortados, 0, `${w}px: ${r.cortados} botões de linha fora do cartão`); assert.equal(r.desliza, 0, `${w}px: a lista desliza para o lado`);
        assert.equal(r.demais, 0, `${w}px: linhas com mais do que ação principal + "Mais"`);
        det.push(`${w}px ok`);
      }
      await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/inicio');
      // o menu "Mais ⋯" da linha abre, tem "Faltou" e fecha com Esc devolvendo o foco
      const menus = await page.evaluate(() => [...document.querySelectorAll('#in-hoje details.mais .mais-menu')].map(m => m.textContent));
      const iF = menus.findIndex(t => t.includes('Faltou')); assert.ok(iF >= 0, 'nenhuma linha por acontecer tem "Faltou" no menu: ' + JSON.stringify(menus.slice(0, 4)));
      const mais = page.locator('#in-hoje details.mais > summary').nth(iF);
      await mais.focus(); await page.keyboard.press('ArrowDown');
      assert.ok(await page.evaluate(() => document.activeElement.closest('.mais-menu') !== null), '↓ no "Mais" não entrou no menu');
      assert.ok((await page.locator('#in-hoje details.mais[open] .mais-menu').innerText()).includes('Faltou'), 'o menu não tem "Faltou"');
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.tagName), 'SUMMARY', 'o Esc não devolveu o foco ao botão');
      return det.join(', ');
    });
    // ---------- frente ENTIDADES: convenções, qualidade e encomendas ----------
    await page.setViewportSize({ width: 1366, height: 768 });
    await check('Convenções: o paciente com entidade vê o preço convencionado no odontograma e o ato fica com «Paciente X · Entidade Y»', async () => {
      const d = await page.evaluate(async () => { const r = await GET('convencoes/receber'); const pid = r.rows[0].paciente_id; const c = await GET('convencoes/preco?paciente_id=' + pid);
        const sid = Number(Object.keys(c.precos).find(k => c.precos[k].entidade_eur > 0 && !c.precos[k].autorizacao)); return { pid, sid, regra: c.precos[sid], ent: c.entidade.nome, clinica: L().servicos.find(x => x.id === sid).preco }; });
      assert.notEqual(d.regra.preco, d.clinica, 'a tabela de demonstração devia ter um preço diferente do da clínica');
      await nav(`#/paciente/${d.pid}/odontograma`);
      await page.click(`.tp-i[data-sv="${d.sid}"]`);
      const sel = await page.$eval('#tp-sel', e => e.innerText.replace(/\s+/g, ' '));
      assert.ok(sel.includes('Paciente') && sel.includes(d.ent), `o seletor não mostra a repartição: ${sel}`);
      const antes = await page.evaluate(pid => GET(`pacientes/${pid}/tratamentos`).then(t => t.length), d.pid);
      await page.click('#od-nec'); await idle();
      const novo = await page.evaluate(pid => GET(`pacientes/${pid}/tratamentos`).then(t => t.sort((a, b) => b.id - a.id)[0]), d.pid);
      assert.equal(await page.evaluate(pid => GET(`pacientes/${pid}/tratamentos`).then(t => t.length), d.pid), antes + 1, 'o ato não foi registado');
      assert.equal(novo.preco, d.regra.preco, 'preço proposto ≠ convencionado');
      assert.equal(novo.parte_entidade, d.regra.entidade_eur); assert.equal(novo.parte_paciente, d.regra.paciente_eur);
      await nav(`#/paciente/${d.pid}/tratamentos`);
      assert.ok(await page.$$eval('#view .conv-partes', l => l.some(e => /Paciente .+€ · .+€/.test(e.textContent))), 'a ficha não mostra a repartição do ato');
      await page.evaluate(id => DEL('t/tratamentos/' + id), novo.id);
      return `${d.clinica} € → ${d.regra.preco} € (paciente ${d.regra.paciente_eur} € · entidade ${d.regra.entidade_eur} €)`;
    });
    await check('Qualidade: regista-se um ciclo de esterilização e anula-se com motivo (continua na lista, riscado)', async () => {
      await nav('#/qualidade');
      const n0 = await page.$$eval('#ql-body tbody tr', l => l.length);
      await page.click('#ql-novo'); await page.waitForSelector('.modal [name=numero_ciclo]');
      const num = await page.inputValue('.modal [name=numero_ciclo]');
      assert.ok(/^\d+$/.test(num), 'o n.º do ciclo seguinte não vem proposto');
      await page.click('.modal footer button.primary'); await idle();
      assert.equal(await page.$$eval('#ql-body tbody tr', l => l.length), n0 + 1, 'o ciclo não entrou na lista');
      await page.click('#ql-body [data-anular]'); await page.waitForSelector('.modal #pd');
      await page.fill('.modal #pd', 'Registo de teste'); await page.click('.modal footer button.primary'); await idle();
      const linha = await page.$eval('#ql-body tbody tr', e => e.innerText);
      assert.ok(/Anulado/.test(linha) && /Registo de teste/.test(linha), 'o ciclo anulado devia continuar na lista com o motivo');
      return `ciclo n.º ${num}`;
    });
    await check('Stocks: receber uma encomenda enviada dá entrada no stock com lote e validade', async () => {
      await nav('#/stocks/encomendas');
      const antes = await page.evaluate(() => GET('encomendas').then(r => r.sugestao.map(s => s.codigo)));
      await page.click('[data-en="receber"]'); await page.waitForSelector('.modal [name=lote]');
      await page.fill('.modal [name=lote]', 'E2E-1'); await page.fill('.modal [name=validade]', '2031-12-31');
      await page.click('.modal footer button.primary'); await idle();
      const r = await page.evaluate(async () => ({ enc: await GET('encomendas'), mov: (await GET('t/movimentos_stock')).filter(m => m.lote === 'E2E-1') }));
      assert.equal(r.mov.length, 1, 'a receção não criou a entrada'); assert.equal(r.mov[0].tipo, 'entrada'); assert.equal(r.mov[0].validade, '2031-12-31');
      assert.ok(!r.enc.encomendas.some(e => e.estado === 'enviada'), 'a encomenda devia ter ficado recebida');
      assert.ok(r.enc.sugestao.length < antes.length, 'o artigo recebido devia sair da lista «abaixo do mínimo»');
      return `entrada de ${r.mov[0].qtd} no lote E2E-1`;
    });

    await check('Menu: "Comunicação" saiu; #/comunicacao/* leva ao sítio novo no Comercial', async () => {
      await page.setViewportSize({ width: 1366, height: 768 });
      const menu = await page.locator('#nav a').allInnerTexts();
      assert.ok(!menu.some(t => /Comunica/.test(t)), 'o menu ainda tem Comunicação'); assert.ok(menu.some(t => /Comercial/.test(t)));
      await nav('#/comunicacao/historico/lembrete/enviado'); await idle();
      assert.equal(await page.evaluate(() => location.hash), '#/comercial/mensagens/lembrete/enviado');
      assert.equal(await page.locator('#hm-o').inputValue(), 'lembrete'); assert.equal(await page.locator('#hm-r').inputValue(), 'enviado');
      assert.equal(await page.locator('.subnav button.active').innerText(), 'Mensagens');
      await nav('#/comunicacao'); await idle(); assert.equal(await page.evaluate(() => location.hash), '#/comercial/campanhas');
      // as três listas são segmentos: um endereço abre a campanha com o segmento escolhido, com datas e caixas para tirar pessoas
      for (const [sub, campo] of [['aniversarios', 'aniversario_de'], ['revisao', 'sem_consulta_meses'], ['faltas', 'faltou']]) {
        await nav('#/comunicacao/' + sub); await page.waitForSelector(`${modalTopo} [name=${campo}]`); await idle();
        assert.equal(await page.evaluate(() => location.hash), '#/comercial/campanhas', sub);
        const v = await page.locator(`${modalTopo} [name=${campo}]`).evaluate(e => e.type === 'checkbox' ? String(e.checked) : e.value);
        assert.ok(v && v !== 'false', `${sub}: o segmento não vem escolhido`);
        await fecharModais();
      }
      // desmarcar uma pessoa na lista baixa a contagem sem voltar a pedir a previsão
      await nav('#/comercial/campanhas/revisao'); await page.waitForSelector(`${modalTopo} [data-fica]`); await idle();
      const n = async () => Number(await page.locator(`${modalTopo} #cm-prev-n b.num`).innerText());
      const antes = await n(); await page.locator(`${modalTopo} [data-fica]`).first().uncheck();
      assert.equal(await n(), antes - 1, 'desmarcar não baixou a contagem');
      assert.match(await page.locator(`${modalTopo} footer button.primary`).innerText(), new RegExp(`Enviar a ${antes - 1} `));
      await fecharModais();
      return 'histórico, campanhas e 3 segmentos';
    });
    await check('Ficha: separadores de uso raro em "Mais", sem perder nenhum', async () => {
      await nav('#/paciente/1/resumo');
      const visiveis = await page.locator('.tabs > a').allInnerTexts(), menu = await page.locator('.tabs details.mais .mais-menu a').evaluateAll(l => l.map(a => a.textContent));
      assert.equal(visiveis.length + menu.length, FICHA_TABS.length, 'há separadores em falta'); assert.ok(visiveis.length <= 8, `${visiveis.length} separadores à vista`);
      await nav('#/paciente/1/perio');
      assert.equal((await page.locator('.tabs details.mais.active > summary').innerText()).trim(), 'Periodontograma', 'o separador aberto não aparece no botão "Mais"');
      // da ficha: a próxima consulta abre a marcação
      await nav('#/paciente/1/resumo');
      if (await page.locator('#pf-prox').count()) { await page.click('#pf-prox'); await page.waitForSelector(`${modalTopo} [name=hora]`); await fecharModais(); }
      return `${visiveis.length} à vista + ${menu.length} em Mais`;
    });
    await page.setViewportSize({ width: 1366, height: 768 });

    // ---------- atribuição médico↔paciente (sessões próprias: a do admin fica intacta) ----------
    // sessão noutro contexto do browser; erros = consola/pageerror dessa sessão (os 403 ficam à parte)
    const sessao = async login => {
      const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-PT' });
      const pg = await c.newPage(); const s = { c, pg, erros: [], r403: [], logado: false };
      pg.on('pageerror', e => s.erros.push('pageerror ' + e.message));
      pg.on('console', m => {
        if (m.type() !== 'error') return;
        if (/status of 403/.test(m.text())) return s.r403.push(m.location()?.url || '');
        if (!s.logado && /401/.test(m.text())) return;
        s.erros.push(m.text());
      });
      let pend = 0; pg.on('request', () => pend++); pg.on('requestfinished', () => pend--); pg.on('requestfailed', () => pend--);
      s.idle = async () => { for (let calmo = 0, i = 0; calmo < 3 && i < 100; i++) { await pg.waitForTimeout(50); calmo = pend <= 0 ? calmo + 1 : 0; } };
      s.nav = async h => { await pg.evaluate(h => { location.hash = h; }, h); await s.idle(); };
      await pg.goto(base + '/');
      await pg.fill('#login-form input[name=login]', login); await pg.fill('#login-form input[name=password]', login);
      await pg.press('#login-form input[name=password]', 'Enter');
      await pg.waitForSelector('#app:not(.hidden)'); s.logado = true; await s.idle();
      return s;
    };
    const rec = await sessao('rececao'), ana = await sessao('ana');
    try {
      await check('Início: o administrador vê o bloco "Painel"; a receção e o médico não o veem nem pedem /api/admin', async () => {
        await fecharModais(); await page.setViewportSize({ width: 1400, height: 900 }); await nav('#/inicio'); await page.waitForSelector('#in-painel');
        assert.match(await page.textContent('#in-painel h3'), /^Painel/);
        assert.match(await page.textContent('#in-painel .pn-nums'), /Faturado este mês.*Marcações este mês.*Pacientes ativos/s);
        assert.equal(await page.getAttribute('#in-painel a.lnk', 'href'), '#/config/painel', '"Ver tudo" leva ao painel completo');
        assert.equal(await page.locator('#view .page-head a').count(), 0, 'o atalho antigo "Painel do administrador" saiu do cabeçalho');
        const avisos = await page.locator('#in-painel .pn-avisos li').count(), porFazer = await page.evaluate(async () => painelLinhas(await GET('admin')).filter(l => l.ok === false).length);
        assert.equal(avisos, porFazer, 'só o que está por tratar aparece como aviso');
        assert.equal(await page.locator('#in-painel details.mais-dados').getAttribute('open'), null, 'o que é técnico fica recolhido em "Sistema"');
        // a 390 px o painel fica por baixo das consultas de hoje e não alarga a página
        await page.setViewportSize({ width: 390, height: 844 }); await nav('#/inicio'); await page.waitForSelector('#in-painel');
        const pos = await page.evaluate(() => ({ painel: document.querySelector('#in-painel').getBoundingClientRect().top, hoje: document.querySelector('#in-hoje').getBoundingClientRect().bottom, sobra: document.documentElement.scrollWidth - innerWidth }));
        assert.ok(pos.painel >= pos.hoje, 'a 390 px o painel vem depois das consultas de hoje'); assert.ok(pos.sobra <= 0, 'sem deslize horizontal a 390 px');
        await page.setViewportSize({ width: 1366, height: 768 });
        for (const [nome, s] of [['receção', rec], ['médico', ana]]) {
          const pedidos = []; const ouve = r => { if (/\/api\/admin(\?|$)/.test(r.url())) pedidos.push(r.url()); }; s.pg.on('request', ouve);
          await s.nav('#/agenda'); await s.nav('#/inicio'); await s.pg.waitForSelector('#in-hoje');
          s.pg.off('request', ouve);
          assert.equal(await s.pg.locator('#in-painel').count(), 0, `${nome}: sem bloco "Painel"`);
          assert.deepEqual(pedidos, [], `${nome}: não pede /api/admin`);
        }
        return `${avisos} avisos por tratar no painel do administrador`;
      });
      const anaMed = await ana.pg.evaluate(() => App.user.medico_id);
      const daAna = await ana.pg.evaluate(() => GET('pacientes?limit=1000&ativos=0'));
      const idsAna = new Set(daAna.map(p => p.id));
      // paciente só de outros médicos (escolhido pela API do admin) e um da ana, cada um com uma marcação hoje no horário da ana
      const alheio = (await page.evaluate(() => GET('pacientes?limit=1000&ativos=1'))).find(p => !idsAna.has(p.id));
      const meu = daAna.find(p => p.ativo);
      assert.ok(alheio && meu, 'demo sem paciente alheio ou sem paciente da ana');
      const [mAlheia, mMinha] = await page.evaluate(async ([a, b, med]) => {
        const marca = (pid, h, f) => POST('marcacoes', { paciente_id: pid, medico_id: med, inicio: `${isoDate()}T${h}`, fim: `${isoDate()}T${f}`, forcar: true });
        const r = [await marca(a, '17:00', '17:20'), await marca(b, '17:30', '17:50')];
        await DEL(`pacientes/${a}/medicos/${med}`); // a marcação com a ana atribuiu-o: retira-se, a marcação fica na agenda dela
        return r.map(x => x.id);
      }, [alheio.id, meu.id, anaMed]);

      await check('Receção e médico: não veem "Faturação certificada" nem a tab SAF-T', async () => {
        for (const s of [rec, ana]) {
          await s.nav('#/config'); assert.ok(!(await s.pg.$$eval('.subnav button', l => l.map(b => b.dataset.s))).includes('fiscal'), 'secção visível');
          await s.nav('#/faturacao'); assert.ok(!(await s.pg.$$eval('.tabs a', l => l.map(a => a.getAttribute('href')))).includes('#/saft'), 'tab visível');
          await s.nav('#/config/fiscal'); assert.match(await s.pg.innerText('#cf-body'), /Sem permissão/);
          await s.nav('#/saft'); assert.match(await s.pg.innerText('#view'), /Só os administradores/);
          assert.equal(s.erros.length + s.r403.length, 0, 'pedidos recusados ou erros na consola');
        }
      });
      await check('Receção: atribuir 2.º médico com motivo e retirar (ficha)', async () => {
        const { pg } = rec; await rec.nav('#/paciente/' + meu.id);
        await pg.click('#pf-medicos'); await pg.waitForSelector(`${modalTopo} select[name=medico_id]`);
        const op = await pg.locator(`${modalTopo} select[name=medico_id] option:not([value=""]):not([value="${anaMed}"])`).first();
        const [mid, nome] = [await op.getAttribute('value'), (await op.innerText()).trim()]; assert.ok(mid, 'sem 2.º médico');
        await pg.selectOption(`${modalTopo} select[name=medico_id]`, mid);
        await pg.fill(`${modalTopo} input[name=motivo]`, 'Ortodontia e2e');
        await pg.locator(`${modalTopo} footer button.primary`).click(); await rec.idle();
        assert.match(await pg.locator('#am-lista').innerText(), /Ortodontia e2e/, 'não aparece na lista do modal');
        await pg.keyboard.press('Escape'); await rec.idle();
        const cab = await pg.locator('#view .ficha-head').first().innerText();
        assert.ok(cab.includes(nome) && cab.includes('Ortodontia e2e'), `cabeçalho sem "${nome} (Ortodontia e2e)": ${cab.slice(0, 200)}`);
        await pg.click('#pf-medicos'); await pg.waitForSelector('#am-lista');
        await pg.click(`#am-lista [data-ret="${mid}"]`); await rec.idle();
        assert.doesNotMatch(await pg.locator('#am-lista').innerText(), /Ortodontia e2e/, 'Retirar não tirou da lista');
        await pg.keyboard.press('Escape'); await rec.idle();
        assert.doesNotMatch(await pg.locator('#view .ficha-head').first().innerText(), /Ortodontia e2e/, 'cabeçalho ainda mostra o médico retirado');
        return `${nome} (Ortodontia e2e) atribuído e retirado`;
      });

      await check('Teclado: modal "Médicos do paciente" prende o foco, tem rótulos, Esc fecha', async () => {
        const { pg } = rec; await rec.nav('#/paciente/' + meu.id);
        await pg.focus('#pf-medicos'); await pg.keyboard.press('Enter'); await pg.waitForSelector(`${modalTopo} select[name=medico_id]`); await pg.waitForTimeout(60);
        for (let i = 0; i < 20; i++) { await pg.keyboard.press('Tab'); const a = await ativo(pg); assert.ok(a.inModal, `ao ${i + 1}.º Tab o foco saiu do modal (${a.tag}#${a.id})`); }
        const semRotulo = await pg.evaluate(s => [...document.querySelectorAll(`${s} input:not([type=hidden]), ${s} select, ${s} button`)]
          .filter(e => !(e.labels?.length || e.getAttribute('aria-label') || e.textContent.trim())).map(e => e.name || e.outerHTML.slice(0, 40)), modalTopo);
        assert.deepEqual(semRotulo, [], 'sem rótulo');
        assert.ok(await pg.evaluate(s => document.querySelector(s + ' [role=dialog]').getAttribute('aria-labelledby'), modalTopo), 'diálogo sem título acessível');
        await pg.keyboard.press('Escape');
        assert.equal(await pg.locator('.modal-bg').count(), 0, 'Esc não fechou');
        assert.equal((await ativo(pg)).id, 'pf-medicos', 'o foco não voltou a "Atribuir…"');
        return '20 Tabs no modal, campos com rótulo, Esc fecha e devolve o foco';
      });

      await check('Médico: "Os meus pacientes" lista só os atribuídos', async () => {
        const { pg } = ana; await ana.nav('#/pacientes');
        assert.equal(await pg.locator('#view h1').innerText(), 'Os meus pacientes');
        const api = (await pg.evaluate(() => GET('pacientes?limit=500&ativos=1'))).map(p => p.nome).sort();
        const ecra = (await pg.locator('#pl-res tbody tr td:nth-child(2) b').allInnerTexts()).sort();
        assert.deepEqual(ecra, api, 'a lista do ecrã difere da API');
        assert.ok(!ecra.includes(alheio.nome), `mostra ${alheio.nome}`);
        return `${ecra.length} pacientes (igual à API), sem ${alheio.nome}`;
      });

      await check('Médico: sem Comercial, mantém as mensagens e as listas em Relatórios › Mensagens', async () => {
        const { pg } = ana;
        assert.ok(!(await pg.locator('#nav a').allInnerTexts()).some(t => /Comercial|Comunica/.test(t)), 'menu do médico');
        await ana.nav('#/comunicacao'); await ana.idle(); assert.equal(await pg.evaluate(() => location.hash), '#/mensagens');
        assert.ok((await pg.locator('.tabs a').allInnerTexts()).includes('Mensagens'), 'separador Mensagens em Relatórios');
        assert.deepEqual(await pg.locator('.subnav button').allInnerTexts(), ['Enviadas', 'Aniversários', 'Faltas recentes', 'Sem consulta há 1 ano']);
        await pg.waitForSelector('#hm-o');
        for (const sub of ['aniversarios', 'faltas', 'revisao']) { await ana.nav('#/comunicacao/' + sub); await ana.idle(); assert.equal(await pg.evaluate(() => location.hash), '#/mensagens/' + sub); }
        await ana.nav('#/comercial/mensagens'); assert.equal(await pg.locator('#hm-o').count(), 0, 'o médico não entra no Comercial');
        return 'histórico + 3 listas';
      });

      await check('Médico: Ctrl+K não encontra paciente de outro médico', async () => {
        const { pg } = ana; await ana.nav('#/inicio');
        await pg.keyboard.press('Control+k');
        const resp = pg.waitForResponse(r => /\/api\/pacientes\?limit=15/.test(r.url()));
        await pg.keyboard.type(alheio.nome); const r = await (await resp).json(); await ana.idle();
        const nomes = await pg.locator('#topbar .ac-list b').allInnerTexts();
        await pg.keyboard.press('Escape'); await pg.evaluate(() => { document.querySelector('#global-search').value = ''; });
        assert.equal(r.length, 0, `a API devolveu ${r.map(p => p.nome).join(', ')}`);
        assert.ok(!nomes.includes(alheio.nome), 'aparece na lista');
        return `"${alheio.nome}": 0 resultados`;
      });

      const aviso = async () => {
        const { pg } = ana; await pg.waitForSelector('#view h1');
        const txt = await pg.locator('#view').innerText();
        assert.match(txt, /não lhe está atribuído/, 'sem aviso amigável: ' + txt.slice(0, 120));
        assert.doesNotMatch(txt, /Erro \d{3}|Forbidden|undefined|\[object/, 'erro técnico no ecrã');
        assert.equal(await pg.locator('#view .alert.danger').count(), 0, 'mostrado como erro');
      };
      await check('Médico: ficha de paciente não atribuído → aviso amigável (só o 403 esperado)', async () => {
        ana.r403.length = 0; ana.erros.length = 0;
        await ana.nav(`#/paciente/${alheio.id}`); await aviso();
        assert.ok(ana.r403.length >= 1 && ana.r403.every(u => u.includes(`/pacientes/${alheio.id}/`)), `403 inesperados: ${ana.r403.join(', ')}`);
        assert.deepEqual(ana.erros, [], 'erros na consola');
        return `"${await ana.pg.locator('#view h1').innerText()}"`;
      });

      const evAgenda = async id => { await ana.nav('#/inicio'); await ana.nav('#/agenda'); const ev = ana.pg.locator(`#ag-body .ev[data-id="${id}"]`); await ev.scrollIntoViewIfNeeded(); return ev; };
      await check('Médico: agenda — marcação de paciente não atribuído não abre a consulta', async () => {
        ana.r403.length = 0;
        const ev = await evAgenda(mAlheia); const antes = await ana.pg.evaluate(() => location.hash);
        await ev.click(); await ana.idle();
        // na agenda a marcação alheia está esbatida: o clique mostra um aviso com o nome do paciente, sem sair da agenda
        const t = await ana.pg.locator('#toasts, .toast').last().innerText().catch(() => '');
        assert.match(t, /não lhe está atribuído/, 'sem aviso: ' + t.slice(0, 120));
        assert.equal(await ana.pg.evaluate(() => location.hash), antes, 'saiu da agenda');
        assert.equal(await ana.pg.locator('#view #cs-body, #view .odonto').count(), 0, 'abriu a consulta');
        assert.deepEqual(ana.erros, [], 'erros na consola');
        return 'aviso com o nome, sem abrir a consulta';
      });
      await check('Médico: agenda esbate marcações de pacientes não atribuídos', async () => {
        const ev = await evAgenda(mAlheia);
        const r = await ev.evaluate(e => ({ op: Number(getComputedStyle(e).opacity), dis: e.getAttribute('aria-disabled') }));
        assert.ok(r.op < 1 || r.dis === 'true', `marcação com aspeto normal (opacity ${r.op})`);
      });
      await check('Médico: agenda — a sua consulta abre', async () => {
        await (await evAgenda(mMinha)).click(); await ana.idle();
        assert.equal(await ana.pg.evaluate(() => location.hash), '#/consulta/' + mMinha);
        assert.match(await ana.pg.locator('#view').innerText(), new RegExp(meu.nome), 'consulta sem o nome do paciente');
        assert.doesNotMatch(await ana.pg.locator('#view').innerText(), /não lhe está atribuído/);
        assert.deepEqual(ana.erros, [], 'erros na consola');
        return meu.nome;
      });

      await check('Médico: marcar com colega não atribuído → 409 legível no modal', async () => {
        const { pg } = ana;
        const colega = await pg.evaluate(async pid => { const p = await GET(`pacientes/${pid}/resumo`); const tem = new Set(p.medicos.map(m => m.medico_id));
          return L().medicos.find(m => m.ativo && !tem.has(m.id))?.id; }, meu.id);
        assert.ok(colega, 'sem colega livre');
        await ana.nav('#/agenda'); await pg.evaluate(([p, m]) => openMarcacao({ paciente: p, medico_id: m, hora: '21:00' }), [{ id: meu.id, nome: meu.nome }, colega]);
        await pg.waitForSelector(`${modalTopo} select[name=medico_id]`);
        assert.equal(await pg.inputValue(`${modalTopo} input[name=paciente_id]`), String(meu.id), 'paciente não pré-preenchido');
        const resp = pg.waitForResponse(r => /\/api\/marcacoes$/.test(r.url()) && r.request().method() === 'POST');
        await pg.locator(`${modalTopo} footer button.primary`).click();
        let st = (await resp).status(); await ana.idle();
        if (st === 409 && await pg.locator('.modal-bg').count() > 1 && /mesmo assim/.test(await pg.locator(`${modalTopo} footer`).innerText())) { // conflito de horário → forçar
          const r2 = pg.waitForResponse(r => /\/api\/marcacoes$/.test(r.url()) && r.request().method() === 'POST');
          await pg.locator(`${modalTopo} footer button.primary`).click(); st = (await r2).status(); await ana.idle();
        }
        const txt = (await pg.evaluate(() => [...document.querySelectorAll('.modal-bg, .toast')].map(e => e.innerText).join(' ')));
        await pg.evaluate(() => document.querySelectorAll('.modal-bg').forEach(m => m.remove()));
        assert.equal(st, 409, `estado ${st} (gravou a marcação com um médico sem o paciente)`);
        assert.match(txt, /não tem este paciente atribuído/, 'mensagem não visível');
        return '409 com a mensagem no ecrã';
      });
      // ---------- faturação: faixa para todos os perfis, quem corrige documentos e o recibo limitado à dívida ----------
      await check('Faixa global: receção e médico também a veem (sem ligação de administrador)', async () => {
        for (const s of [rec, ana]) {
          const f = await s.pg.evaluate(() => { const e = document.querySelector('#faixa'); return { visivel: !e.hidden && e.getBoundingClientRect().height > 0, txt: e.querySelector('[role=status]').textContent, acoes: e.querySelectorAll('a, button').length }; });
          assert.ok(f.visivel, 'faixa escondida'); assert.match(f.txt, /^Faturação em preparação/); assert.equal(f.acoes, 0, 'ligação de administrador visível');
        }
      });
      const ft = await page.evaluate(pid => POST('documentos', { tipo: 'FT', paciente_id: pid, data: isoDate(), linhas: [{ descricao: 'Consulta de avaliação', qtd: 1, preco: 50, desconto_pct: 0, iva: 0 }] }), meu.id);
      await check('Documento: o médico não tem "Anular" nem "Nota de crédito"; a receção tem', async () => {
        const botoes = async pg => { await pg.evaluate(id => verDocumento(id), ft.id); await pg.waitForSelector(`${modalTopo} iframe`);
          const b = await pg.locator(`${modalTopo} footer button`).allTextContents(); await pg.evaluate(() => document.querySelectorAll('.modal-bg').forEach(m => m.remove())); return b; };
        const med = await botoes(ana.pg), rc = await botoes(rec.pg);
        assert.ok(!med.includes('Anular') && !med.includes('Nota de crédito'), `médico: ${med.join(' · ')}`);
        assert.ok(rc.includes('Anular') && rc.includes('Nota de crédito'), `receção: ${rc.join(' · ')}`);
        assert.ok(med.includes('Receber pagamento'), 'o médico deixou de poder receber'); return `médico: ${med.join(' · ')}`;
      });
      await check('Receber pagamento: limitado ao que está em dívida; o excesso dá erro junto ao campo e aponta para "Receber adiantamento"', async () => {
        await fecharModais(); await toasts(); let posts = 0;
        const conta = r => { if (/\/api\/recibos$/.test(r.url()) && r.method() === 'POST') posts++; }; page.on('request', conta);
        await page.evaluate(id => verDocumento(id), ft.id);
        await page.locator(`${modalTopo} footer button`, { hasText: 'Receber pagamento' }).click();
        const valor = page.locator(`${modalTopo} input[name=valor]`); await page.waitForSelector(`${modalTopo} #rc-mais`);
        assert.equal(await valor.inputValue(), '50.00', 'o valor proposto não é a dívida'); assert.equal(await valor.getAttribute('max'), '50.00', 'o campo não está limitado à dívida');
        await valor.fill('80'); await page.locator(`${modalTopo} footer button.primary`).click(); await idle();
        assert.equal(posts, 0, 'o recibo acima da dívida foi enviado ao servidor');
        assert.equal(await valor.getAttribute('aria-invalid'), 'true');
        const erro = await page.locator(`${modalTopo} #${await valor.getAttribute('aria-describedby')}`).innerText();
        assert.match(erro, /em dívida[^]*Receber adiantamento/); assert.equal((await ativo()).name, 'valor', 'o foco não ficou no campo');
        // sem faturas escolhidas também não há recibo
        await page.locator(`${modalTopo} [data-rcd]`).uncheck(); await page.locator(`${modalTopo} footer button.primary`).click();
        assert.match((await esperaToast(/./)).t, /Escolha pelo menos uma fatura/); assert.equal(posts, 0);
        // dentro da dívida emite
        await page.locator(`${modalTopo} [data-rcd]`).check(); await valor.fill('20'); await page.locator(`${modalTopo} footer button.primary`).click();
        await esperaToast(/Recibo .* emitido/); page.off('request', conta); assert.equal(posts, 1);
        await page.waitForSelector(`${modalTopo} iframe`); await idle(); await fecharModais(); // o recibo emitido abre sozinho: espera por ele antes de fechar tudo
        // a ligação para o dinheiro a mais abre o adiantamento com o paciente
        await page.evaluate(d => emitirRecibo({ paciente: { id: d.paciente_id, nome: d.paciente_nome }, documento: d }), ft);
        await page.click(`${modalTopo} #rc-mais`); await page.waitForSelector(`${modalTopo} select[name=servico_id]`);
        assert.equal(await page.locator(`${modalTopo} h2`).innerText(), 'Receber adiantamento');
        assert.equal(await page.inputValue(`${modalTopo} input[name=paciente_id]`), String(meu.id)); await fecharModais();
        return `"${erro.slice(0, 70)}…"`;
      });
      // ---------- receção: sala de espera, lista de saída, tarefas (rececao.js) ----------
      await check('Sala de espera: a chegada fica com hora; Início e topo mostram a espera; a médica vê "À minha espera", chama e dá por terminada', async () => {
        const m = await rec.pg.evaluate(async ([pid, med]) => {
          const h = new Date(), p2 = n => String(n).padStart(2, '0'), t = `${isoDate()}T${p2(h.getHours())}:${p2(h.getMinutes())}`;
          const m = await POST('marcacoes', { paciente_id: pid, medico_id: med, inicio: t, fim: t.slice(0, 11) + '23:59', forcar: true, sem_aviso: 1 });
          await PUT('marcacoes/' + m.id, { estado_id: L().estados.find(e => e.nome === 'Presente').id, forcar: true });
          return GET('marcacoes/' + m.id);
        }, [meu.id, anaMed]);
        assert.equal(m.fase, 'chegou'); assert.match(m.chegou_em, /^\d{4}-\d\d-\d\d \d\d:\d\d/);
        await rec.nav('#/inicio');
        const linha = rec.pg.locator('#in-hoje tr', { hasText: meu.nome }).filter({ has: rec.pg.locator('.rc-esp') }).first();
        assert.match(await linha.locator('.rc-esp').innerText(), /chegou agora|espera há \d+ min/);
        assert.ok(/ambar|verde|vermelho/.test(await linha.locator('.rc-esp').getAttribute('class')), 'a espera tem cor');
        // o contador do topo refresca sozinho (ao mudar de ecrã e de minuto a minuto): pede-se o refrescamento e lê-se só depois de ele acabar, em vez de ler logo
        const topoEspera = async p => { await p.evaluate(() => rcTopo()); return p.locator('#rc-topo-espera').innerText(); };
        assert.match(await topoEspera(rec.pg), /Sala de espera:\s*[1-9]/);
        const { pg } = ana; await ana.nav('#/inicio');
        assert.match(await topoEspera(pg), /À minha espera:\s*[1-9]/);
        await pg.click('#rc-topo-espera'); await pg.waitForSelector(`${modalTopo} #rc-sala li`);
        const li = pg.locator(`${modalTopo} #rc-sala li`, { hasText: meu.nome }).last();
        assert.match(await li.innerText(), /chegou agora|espera há \d+ min/);
        await li.locator('[data-rc-chamar]').click(); await ana.idle();
        const gab = pg.locator(`${modalTopo} #rc-sala li`, { hasText: meu.nome }).last();
        assert.match(await gab.innerText(), /desde as \d\d:\d\d/, 'passou para "Em gabinete"');
        await gab.locator('[data-rc-sair]').click(); await ana.idle();
        const fim = await pg.evaluate(id => GET('marcacoes/' + id), m.id);
        assert.deepEqual([fim.fase, fim.estado_nome, !!fim.gabinete_em, !!fim.saida_em], ['a_sair', 'Em consulta', true, true]);
        await pg.keyboard.press('Escape'); await ana.idle();
        await rec.nav('#/agenda'); await rec.nav('#/inicio');
        assert.match((await rec.pg.locator('#in-hoje tr', { hasText: meu.nome }).allInnerTexts()).join(' | '), /a sair/);
        return `chegou ${m.chegou_em.slice(11)} → gabinete ${fim.gabinete_em.slice(11)} → a sair ${fim.saida_em.slice(11)}`;
      });

      await check('Lista de saída: abre ao fechar a consulta só com o que falta; o e-mail grava-se ali; o resto dispensa-se; cabe a 390 px', async () => {
        const { pg } = rec;
        const d = await pg.evaluate(async med => {
          const p = await POST('t/pacientes', { nome: 'Saída Semcontacto', data_nasc: '1985-02-03', telemovel: '900000193', medico_id: med });
          const m = await POST('marcacoes', { paciente_id: p.id, medico_id: med, inicio: isoDate() + 'T23:30', fim: isoDate() + 'T23:45', forcar: true, sem_aviso: 1 });
          return { pid: p.id, mid: m.id };
        }, anaMed);
        await pg.setViewportSize({ width: 390, height: 844 });
        await rec.nav('#/inicio');
        await pg.evaluate(mid => POST(`consultas/${mid}/cobrar`, { sem_cobranca: 'controlo' }), d.mid);
        await pg.waitForSelector('#rc-saida-painel #rc-saida li');
        assert.equal(await pg.locator('#rc-saida-painel h2').innerText(), 'Antes de Saída sair');
        assert.equal(await pg.locator('.modal-bg').count(), 0, 'é um painel ao canto, não uma janela por cima do que se está a fazer');
        const tipos = () => pg.evaluate(() => [...document.querySelectorAll('#rc-saida li')].map(li => li.dataset.linha));
        assert.deepEqual(await tipos(), ['proxima', 'contactos', 'nota'], 'só as linhas que se aplicam (não há nada por cobrar)');
        assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#rc-saida-painel button')].every(b => b.getBoundingClientRect().height >= 32 && b.getBoundingClientRect().right <= innerWidth)), 'a 390 px: sem scroll horizontal e botões com 32 px');
        await pg.fill('#rc-saida input[name=email]', 'saida@example.com');
        await pg.click('#rc-saida li[data-linha=contactos] [data-fazer]'); await rec.idle();
        assert.deepEqual(await tipos(), ['proxima', 'nota']);
        assert.equal((await pg.evaluate(id => GET('t/pacientes/' + id), d.pid)).email, 'saida@example.com');
        await pg.click('#rc-saida li[data-linha=proxima] [data-dispensar]'); await rec.idle();
        await pg.click('#rc-saida li[data-linha=nota] [data-fazer]'); await rec.idle(); // "Pedir ao médico": cria a tarefa e a linha sai
        assert.match(await pg.locator('#rc-saida').innerText(), /Tudo tratado/);
        const t = (await pg.evaluate(id => GET('rececao/tarefas?paciente_id=' + id), d.pid))[0];
        assert.ok(t && /nota clínica/.test(t.texto) && t.para_nome, 'tarefa para a médica da consulta');
        await pg.click('#rc-saida-painel [data-x]'); await rec.idle();
        assert.equal(await pg.locator('#rc-saida-painel').count(), 0);
        await pg.setViewportSize({ width: 1366, height: 768 });
        return `3 linhas → e-mail gravado, próxima dispensada, nota pedida a ${t.para_nome}`;
      });

      await check('Tarefas e "Ontem ficou por fazer": criar na ficha, contador no topo, dar por feita; o Início não mostra zeros nem alarga a 390 px', async () => {
        const { pg } = rec; await rec.nav('#/paciente/' + meu.id);
        const antes = Number((await pg.locator('#rc-topo-tarefas').innerText()).replace(/\D/g, ''));
        await pg.click('.ficha-lado details.mais summary'); await pg.click('#pf-tarefa');
        await pg.waitForSelector(`${modalTopo} textarea[name=texto]`);
        assert.equal(await pg.inputValue(`${modalTopo} [data-pac=paciente_id]`), meu.nome, 'a tarefa já vem com o paciente da ficha');
        await pg.fill(`${modalTopo} textarea[name=texto]`, 'Tarefa e2e: ligar ao laboratório');
        await pg.selectOption(`${modalTopo} select[name=para]`, 'perfil:rececao');
        await pg.locator(`${modalTopo} footer button.primary`).click(); await rec.idle();
        assert.match(await pg.locator('#pf-tarefas').innerText(), /Tarefa e2e: ligar ao laboratório/, 'aparece na ficha');
        assert.equal(Number((await pg.locator('#rc-topo-tarefas').innerText()).replace(/\D/g, '')), antes + 1, 'contador do topo');
        for (const w of [1366, 390]) {
          await pg.setViewportSize({ width: w, height: 800 }); await rec.nav('#/inicio');
          const r = await pg.evaluate(() => ({ sobra: document.documentElement.scrollWidth - innerWidth, tarefas: document.querySelector('#in-tarefas')?.innerText || '',
            ontem: [...document.querySelectorAll('#rc-ontem [data-rc-ontem] b')].map(b => Number(b.textContent)) }));
          assert.ok(r.sobra <= 0, `${w}px: scroll horizontal de ${r.sobra}px no Início`);
          assert.match(r.tarefas, /Tarefa e2e/); assert.ok(r.ontem.length && r.ontem.every(n => n > 0), `${w}px: "ontem ficou por fazer" com zeros ou vazio (${r.ontem})`);
        }
        await pg.setViewportSize({ width: 1366, height: 768 });
        await pg.click('#rc-ontem [data-rc-ontem]'); await pg.waitForSelector(`${modalTopo} #rc-ontem-lista li`);
        const n = await pg.locator(`${modalTopo} #rc-ontem-lista li`).count();
        await pg.keyboard.press('Escape'); await rec.idle();
        await rec.nav('#/tarefas');
        await pg.locator('.rc-tarefas li', { hasText: 'Tarefa e2e' }).locator('input[type=checkbox]').check(); await rec.idle();
        assert.equal(await pg.locator('.rc-tarefas li', { hasText: 'Tarefa e2e' }).count(), 0, 'feita: sai da lista "Por fazer"');
        assert.equal(Number((await pg.locator('#rc-topo-tarefas').innerText()).replace(/\D/g, '')), antes);
        // a médica não tem "ontem ficou por fazer" (é da receção e do administrador)
        await ana.nav('#/inicio');
        assert.equal(await ana.pg.locator('#rc-ontem').count(), 0); assert.equal(await ana.pg.locator('#in-tarefas').count(), 1);
        return `tarefa criada na ficha e dada por feita; lista de ontem com ${n} linhas`;
      });
    } finally { await rec.c.close(); await ana.c.close(); }

    // ---------- odontograma: registar um tratamento (dente → tratamento → «Por fazer» / «Feito hoje») ----------
    {
      const med = await sessao('ana'); const pg = med.pg;
      try {
        const pid = await pg.evaluate(async () => (await POST('t/pacientes', { nome: 'Ulrico Registo-Teste', data_nasc: '1984-05-06' })).id);
        const atos = () => pg.evaluate(pid => GET(`pacientes/${pid}/tratamentos`), pid);
        const ultimo = re => pg.waitForFunction(re => new RegExp(re).test(document.querySelector('#od-ultimo')?.textContent || ''), re, { timeout: 3000 });
        await check('Odontograma: dente → tratamento → «Feito hoje» em 3 toques; a frase diz o que vai ficar e o registo fecha a seleção', async () => {
          await med.nav(`#/paciente/${pid}/odontograma`); await pg.waitForSelector('#od-feito');
          // a ordem do ecrã é a do pensamento: os tratamentos vêm antes dos dois botões, e os dois estados têm um só nome
          assert.ok(await pg.evaluate(() => !!(document.querySelector('#tp-list').compareDocumentPosition(document.querySelector('#od-feito')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'os botões de registo deviam vir depois da escolha do tratamento');
          assert.deepEqual(await pg.$$eval('.od-actions button', l => l.map(b => b.textContent.trim())), ['Por fazer', 'Feito hoje']);
          const leg = await pg.locator('.odonto-legend').innerText(); assert.ok(/Por fazer/.test(leg) && !/Necess/.test(await pg.locator('#view').innerText()), `vocabulário antigo no ecrã: ${leg}`);
          assert.ok(await pg.locator('#od-actions.espera').count(), 'sem tratamento escolhido, os botões deviam estar em espera');
          let n = 0;
          await pg.click('.tooth[data-n="16"]'); n++;
          assert.match(await pg.locator('#tp-sel').innerText(), /Dente 16: escolha o tratamento/);
          await pg.click('.tp-chips .chip >> nth=0'); n++;
          const nome = await pg.evaluate(() => L().servicos.find(x => x.id === Number(document.querySelector('.tp-chips .chip.on').dataset.sv)).nome);
          const frase = (await pg.locator('#tp-sel').innerText()).replace(/\s+/g, ' ');
          assert.ok(frase.includes(`${nome} · dente 16`) && /\d,\d\d\s€/.test(frase), `frase: ${frase}`);
          await pg.click('#od-feito'); n++; await ultimo(' · dente 16 · feito hoje'); await med.idle();
          const t = await atos(); assert.deepEqual(t.map(x => [x.estado, x.dente, x.descricao]), [['realizado', '16', nome]]);
          assert.equal(await pg.locator('.tooth.sel, [data-sv].on').count(), 0, 'depois de registar começa-se do zero');
          assert.ok(await pg.locator('#od-actions.espera').count(), 'um segundo toque em «Feito hoje» não pode repetir o ato');
          assert.equal(await pg.locator('.toast').count(), 0, 'a confirmação fica no painel, não num aviso por cima dos botões');
          assert.equal(n, 3); return `${n} toques → ${nome} · dente 16 · feito hoje`;
        });
        await check('Odontograma: «Desfazer» logo a seguir a cada registo (feito, por fazer em vários dentes, e do plano para feito)', async () => {
          // a médica desfaz o ato que acabou de dar como feito
          assert.equal(await pg.locator('#od-undo').innerText(), 'Desfazer'); await pg.click('#od-undo'); await ultimo('^Desfeito: '); await med.idle();
          assert.equal((await atos()).length, 0, 'o ato feito por engano devia ter sido apagado');
          // vários dentes + faces: a frase diz quantos atos vão ficar
          const sid = await pg.evaluate(() => L().servicos.find(x => x.ativo && x.por_dente && /Restaura/.test(x.nome)).id);
          for (const d of [14, 15, 16]) await pg.click(`.tooth[data-n="${d}"] .n`);
          await pg.click('[data-face="O"]'); await pg.click('[data-face="M"]'); await pg.click(`.tp-i[data-sv="${sid}"]`);
          const frase = (await pg.locator('#tp-sel').innerText()).replace(/\s+/g, ' ');
          assert.ok(/· dentes 14, 15, 16 · OM/.test(frase) && /3 ×/.test(frase), `frase: ${frase}`);
          await pg.click('#od-nec'); await ultimo('dentes 14, 15, 16 · OM · por fazer'); await med.idle();
          assert.deepEqual((await atos()).map(x => [x.estado, x.dente, x.faces]).sort(), [['planeado', '14', 'OM'], ['planeado', '15', 'OM'], ['planeado', '16', 'OM']]);
          // ao tocar no dente aparece logo o que lá está por fazer, com «Feito hoje»; desfazer repõe-no no plano
          await pg.click('.tooth[data-n="15"] .n');
          assert.match((await pg.locator('#od-histbox').innerText()).replace(/\s+/g, ' '), /Neste dente .*15 OM Por fazer/);
          await pg.click('#od-histbox [data-done]'); await ultimo('dente 15 · OM · feito hoje'); await med.idle();
          assert.equal((await atos()).find(x => x.dente === '15').estado, 'realizado');
          await pg.click('#od-undo'); await ultimo('^Desfeito: '); await med.idle();
          assert.equal((await atos()).find(x => x.dente === '15').estado, 'planeado', 'desfazer devia repor o ato no plano');
          // e o último registo «por fazer» também se desfaz de uma vez
          await pg.click('.tooth[data-n="26"] .n'); await pg.click(`.tp-i[data-sv="${sid}"]`); await pg.click('#od-nec'); await ultimo('dente 26 · por fazer'); await med.idle();
          await pg.click('#od-undo'); await med.idle(); assert.equal((await atos()).length, 3);
          return '3 atos por fazer em 6 toques; feito do plano e desfeito';
        });
        await check('Odontograma: teclado — dente (Enter), letras procuram o tratamento, Enter escolhe, Enter regista', async () => {
          await pg.focus('.tooth[data-n="36"]'); await pg.keyboard.press('Enter'); await pg.keyboard.type('destart'); await pg.keyboard.press('Enter');
          assert.equal(await pg.evaluate(() => document.activeElement.id), 'od-feito', 'depois de escolher, o foco devia estar em «Feito hoje»');
          await pg.keyboard.press('Enter'); await ultimo(' · dente 36 · feito hoje'); await med.idle();
          assert.equal(await pg.evaluate(() => document.activeElement.dataset.n), '36', 'o foco devia voltar ao dente');
          await pg.click('#od-undo'); await med.idle(); return 'Enter, «destart», Enter, Enter';
        });
        for (const [w, h] of [[1024, 768], [390, 844]]) await check(`Odontograma a ${w} px: alvos de 40 px no painel de registo, sem scroll horizontal, «Feito hoje» à vista depois de escolher o tratamento`, async () => {
          await pg.setViewportSize({ width: w, height: h }); await med.nav('#/inicio'); await med.nav(`#/paciente/${pid}/odontograma`); await pg.waitForSelector('#od-feito');
          await pg.click('.tooth[data-n="46"] .n');
          const lado = await pg.evaluate(() => document.querySelector('.od-panel').getBoundingClientRect().left >= document.querySelector('.od-chart').getBoundingClientRect().right);
          if (w >= 1020) { // tablet deitado: painel ao lado do odontograma, tudo sem deslocar a página
            assert.ok(lado, 'a 1024 px o painel devia estar ao lado do odontograma');
            assert.ok(await pg.evaluate(() => { const r = document.querySelector('.tp-chips .chip').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'os tratamentos frequentes deviam estar à vista sem deslocar');
          }
          await pg.click('.tp-chips .chip >> nth=1');
          const m = await pg.evaluate(() => { const r = document.querySelector('#od-feito').getBoundingClientRect();
            return { visto: r.top >= 0 && r.bottom <= innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth, frase: document.querySelector('#tp-sel').getBoundingClientRect().bottom <= innerHeight,
              pequenos: [...document.querySelectorAll('.od-panel button, .od-panel input, .od-panel select, .od-panel summary')].filter(b => b.offsetParent && !b.closest('.clin-pend') && b.getBoundingClientRect().height < 39.5).map(b => `${b.id || b.className}:${Math.round(b.getBoundingClientRect().height)}`) }; });
          assert.ok(m.sw <= m.iw, `scroll horizontal: ${m.sw} > ${m.iw}`);
          assert.ok(m.visto && m.frase, '«Feito hoje» e a frase deviam estar à vista depois de escolher o tratamento');
          assert.deepEqual(m.pequenos, [], 'alvos com menos de 40 px');
          await pg.click('#od-feito'); await ultimo(' · dente 46 · feito hoje'); await med.idle();
          assert.ok(await pg.evaluate(() => { const r = document.querySelector('#od-undo').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height >= 39.5; }), '«Desfazer» devia estar à vista');
          await pg.click('#od-undo'); await med.idle(); return lado ? 'painel ao lado' : 'painel por baixo, rodapé preso';
        });
        await pg.setViewportSize({ width: 1366, height: 768 });
        await check('Consulta sem atos: o ecrã explica de onde vem o valor do botão «Cobrar»', async () => {
          const m = await pg.evaluate(async () => (await GET('dashboard')).hoje.find(x => x.estado_categoria === 'OUTRAS' && x.cobranca?.estado === 'sem_atos' && x.servico_nome));
          assert.ok(m, 'sem consultas de hoje por atender');
          await med.nav('#/consulta/' + m.id); await pg.waitForSelector('#cs-fat');
          const txt = (await pg.locator('#cs-resumo').innerText()).replace(/\s+/g, ' ');
          assert.ok(!/Total feito 0,00/.test(txt), 'um total a zero por cima de «Cobrar» com valor baralha');
          const valor = (await pg.locator('#cs-fat').innerText()).replace(/\s+/g, ' ').replace(/^Cobrar /, '');
          const exp = (await pg.locator('.cs-proposta').innerText()).replace(/\s+/g, ' ');
          assert.ok(exp.includes(m.servico_nome) && exp.includes(valor), `explicação: ${exp} · botão: ${valor}`);
          return exp;
        });
        assert.deepEqual(med.erros, [], 'erros na consola do odontograma');
      } finally { await med.c.close(); }
    }

    // ---------- importar pacientes (Configuração › Sistema › Importar) ----------
    await check('Importar: ficheiro → colunas → ensaio (não grava) → importar → desfazer, sem scroll horizontal a 390 e 1400 px', async () => {
      await page.setViewportSize({ width: 1400, height: 900 }); await nav('#/config/importar'); await page.waitForSelector('#imp-file');
      const q = () => page.evaluate(async () => (await GET('pacientes?q=Importalina')).map(p => p.nome).sort());
      // CSV como o Excel em português o grava: Windows-1252, separado por ponto e vírgula
      const csv = 'N.º Processo;Nome do Utente;Dt. Nasc.;Contribuinte;Telemóvel;Saldo\r\n;IMPORTALINA DA CONCEIÇÃO;03/04/1985;;+351 900 000 171;12,5\r\n;Importalina Segunda;;111111111;900000172;\r\n;;01/01/1990;;;\r\n';
      await page.setInputFiles('#imp-file', { name: 'utentes-antigo.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'latin1') });
      await page.waitForSelector('#imp-p2 select[data-col]'); await idle();
      assert.equal(await page.textContent('#imp-nome'), 'utentes-antigo.csv', 'o nome do ficheiro ao lado do botão');
      assert.equal(await page.textContent('label[for=imp-file]'), 'Escolher outro', 'botão próprio, em português (não o "Choose File" do browser)');
      assert.match(await page.textContent('#imp-fich'), /^3 linhas · CSV separado por ponto e vírgula · Windows-1252/);
      assert.deepEqual(await page.$$eval('#imp-p2 select[data-col]', ss => ss.map(x => x.value)), ['numero', 'nome', 'data_nasc', 'nif', 'telemovel', '']);
      await page.click('#imp-sim'); await page.waitForSelector('#imp-go'); await idle();
      assert.deepEqual(await page.$$eval('#imp-p3 .imp-contas b', bs => bs.map(b => b.textContent)), ['2', '0', '1', '1']);
      assert.match(await page.textContent('#imp-p3 .imp-previa'), /Importalina da Conceição\s*03\/04\/1985/);
      assert.match(await page.textContent('#imp-p3 .imp-motivos'), /NIF inválido: ficou vazio/);
      assert.deepEqual(await q(), [], 'o ensaio não grava');
      const largo = async w => { await page.setViewportSize({ width: w, height: 800 }); await idle();
        return page.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth)); };
      assert.ok(await largo(390) <= 1, 'scroll horizontal a 390 px'); assert.ok(await largo(1400) <= 1, 'scroll horizontal a 1400 px');
      // mudar uma coluna invalida o ensaio; volta-se a ensaiar e confirma-se
      await page.selectOption('#imp-p2 select[data-col="5"]', 'notas'); assert.equal(await page.locator('#imp-go').count(), 0, 'mudar o mapa esconde o ensaio');
      await page.click('#imp-sim'); await page.waitForSelector('#imp-go');
      assert.equal((await page.textContent('#imp-go')).trim(), 'Importar 2 fichas');
      await page.click('#imp-go'); await page.locator(`${modalTopo} footer button.primary`).click(); await esperaToast(/Importação concluída/); await idle();
      assert.deepEqual(await q(), ['Importalina Segunda', 'Importalina da Conceição']);
      assert.match(await page.textContent('#imp-ultima'), /Última importação.*utentes-antigo\.csv.*2 fichas criadas · 1 linha rejeitada/s);
      // as colunas escolhidas ficam para a próxima vez
      await page.setInputFiles('#imp-file', { name: 'utentes-antigo.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'latin1') });
      await page.waitForSelector('#imp-p2 select[data-col]');
      assert.equal(await page.$eval('#imp-p2 select[data-col="5"]', x => x.value), 'notas');
      await page.click('#imp-desfazer'); await page.locator(`${modalTopo} footer button.danger`).click(); await esperaToast(/Importação desfeita/); await idle();
      assert.deepEqual(await q(), [], 'desfazer apaga as fichas criadas');
      assert.equal(await page.locator('#imp-desfazer').count(), 0);
      await page.setViewportSize({ width: 1366, height: 768 });
      return '3 linhas: 2 criadas, 1 rejeitada, desfeitas';
    });

    // ---------- robustez ----------
    await check('Robustez: voltar/avançar funciona', async () => {
      await nav('#/agenda'); await nav('#/pacientes'); await nav('#/paciente/1/tratamentos');
      await page.goBack(); await idle();
      assert.equal(await page.evaluate(() => location.hash), '#/pacientes'); await page.waitForSelector('#pl-q', { timeout: 2000 });
      await page.goBack(); await idle();
      assert.equal(await page.evaluate(() => location.hash), '#/agenda'); await page.waitForSelector('#ag-body', { timeout: 2000 });
      await page.goForward(); await page.goForward(); await idle();
      assert.equal(await page.evaluate(() => location.hash), '#/paciente/1/tratamentos'); await page.waitForSelector('#tr-new', { timeout: 2000 });
    });
    await check('Robustez: navegar depressa entre ecrãs acaba sempre no último', async () => {
      await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 });
      const antes = erros.length, det = [];
      // as leituras do 1.º ecrã demoram mais do que as do último: sem proteção, o ecrã antigo acabava de desenhar por cima do novo
      let k = 0;
      const lento = async r => { if (r.request().method() !== 'GET') return r.continue(); const d = Math.max(0, 700 - 45 * k++); await new Promise(x => setTimeout(x, d)); r.continue().catch(() => {}); };
      await page.route('**/api/**', lento);
      const SO = { '#/agenda': '#ag-body', '#/inicio': '#in-atalhos', '#/pacientes': '#pl-q', '#/faturacao': '#fx-body', '#/stocks': '#view .page-head' };
      const alheios = ['#ag-body', '#in-atalhos', '#pl-q', '#fx-body', '.ficha-head, #pf-prox, #tr-new'];
      try {
        for (const seq of [['#/inicio', '#/pacientes', '#/paciente/1/tratamentos', '#/faturacao', '#/comercial', '#/agenda'],
          ['#/agenda', '#/paciente/1', '#/faturacao/caixa', '#/pacientes', '#/comercial/contactos', '#/inicio'],
          ['#/inicio', '#/agenda', '#/paciente/1/cc', '#/inicio', '#/agenda', '#/pacientes']]) {
          k = 0; rotaAtual = 'depressa ' + seq.join(' ');
          for (const h of seq) { await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(35); }
          await page.waitForTimeout(1500); await idle();
          const fim = seq[seq.length - 1];
          const r = await page.evaluate(([proprio, alheios]) => ({ hash: location.hash, busy: document.querySelector('#view').hasAttribute('aria-busy'), proprio: !!document.querySelector(proprio),
            alheios: alheios.filter(a => a !== proprio && document.querySelector(a)), nav: document.querySelector('#nav a.active')?.dataset.r }), [SO[fim], alheios]);
          assert.equal(r.hash, fim); assert.ok(!r.busy, `${fim}: o ecrã ficou "a carregar"`);
          assert.ok(r.proprio, `${fim}: o ecrã final não é o da última rota`);
          assert.deepEqual(r.alheios, [], `${fim}: ficou conteúdo de um ecrã anterior (${r.alheios})`);
          assert.equal('#/' + r.nav, fim, 'o menu marca outra secção');
          det.push(fim.slice(2));
        }
      } finally { await page.unroute('**/api/**', lento); }
      await idle();
      assert.equal(erros.length, antes, `erros de ecrãs abandonados: ${erros.slice(antes, antes + 2).join(' | ')}`);
      // depois da corrida a aplicação continua a responder: outra navegação normal
      await nav('#/pacientes'); await page.waitForSelector('#pl-q');
      return `3 sequências de 6 ecrãs, a acabar em ${det.join(', ')}`;
    });
    await check('Robustez: redesenhar depressa dentro do mesmo ecrã (dia seguinte, filtros, pesquisa) acaba sempre no último pedido', async () => {
      await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 });
      const antes = erros.length, det = [];
      // a 1.ª leitura de cada zona demora mais do que a 2.ª: sem proteção, a resposta mais antiga desenhava por cima da mais nova
      let k = 0, re = /./;
      const lento = async r => { if (r.request().method() !== 'GET' || !re.test(r.request().url())) return r.continue(); const d = k++ < 2 ? 600 : 0; await new Promise(x => setTimeout(x, d)); r.continue().catch(() => {}); };
      const pronto = async () => { await page.waitForTimeout(900); await idle(); assert.ok(!(await page.evaluate(() => document.querySelector('#view').hasAttribute('aria-busy') || document.querySelector('#busy').classList.contains('on'))), 'o ecrã ficou "a carregar"'); };
      await page.route('**/api/**', lento);
      try {
        // agenda (vista de lista: mostra as marcações do dia pedido): dois cliques seguidos em "dia seguinte"
        rotaAtual = 'depressa: agenda'; await nav('#/agenda'); await page.click('#ag-modes [data-m=lista]'); await idle(); await page.click('#ag-today'); await idle();
        const alvo = await page.evaluate(() => addDays(isoDate(), 2)), meio = await page.evaluate(() => addDays(isoDate(), 1));
        const doDia = d => page.evaluate(async d => (await api('GET', `agenda?de=${d}&ate=${d}`, undefined, { fica: true })).filter(m => AG.medicos.has(m.medico_id)).map(m => m.paciente_nome).sort().join('|'), d);
        const [nAlvo, nMeio] = [await doDia(alvo), await doDia(meio)];
        k = 0; re = /\/api\/(agenda|bloqueios)\?/; // as duas leituras do 1.º clique atrasam; as do 2.º respondem logo
        await page.click('#ag-next'); await page.click('#ag-next'); await pronto();
        const ag = await page.evaluate(() => ({ data: AG.date, nomes: [...document.querySelectorAll('#ag-body td.f-quem > b')].map(b => b.textContent).sort().join('|') }));
        assert.equal(ag.data, alvo); assert.equal(ag.nomes, nAlvo, `a agenda mostra as marcações de outro dia${ag.nomes === nMeio ? ' (as do dia anterior ao pedido)' : ''}`);
        det.push('agenda');
        await page.click('#ag-today'); await idle(); await page.click('#ag-modes [data-m=dia]'); await idle();
        // lista de pacientes: a pesquisa antiga não fica por cima da nova
        rotaAtual = 'depressa: pacientes'; await nav('#/pacientes'); await page.waitForSelector('#pl-q');
        k = 0; re = /\/api\/pacientes\?.*q=Bel$/;
        await page.fill('#pl-q', 'Bel'); await page.waitForTimeout(350); await page.fill('#pl-q', 'Clotilde'); await pronto();
        const nomes = await page.locator('#pl-res td.f-quem').allTextContents();
        assert.ok(nomes.length && nomes.every(n => /Clotilde/.test(n)), `a lista mostra a pesquisa antiga: ${nomes.slice(0, 3)}`);
        det.push('pacientes');
        // cheques-dentista: o filtro redesenha o ecrã inteiro (render) — a 1.ª resposta, mais lenta, não fica por cima
        rotaAtual = 'depressa: cheques'; await nav('#/cheques'); await page.waitForSelector('#chq-estado');
        k = 1; re = /\/api\/cheques\?estado=caducado/;
        await page.selectOption('#chq-estado', 'caducado'); await page.selectOption('#chq-estado', 'por_utilizar'); await pronto();
        const cq = await page.evaluate(() => ({ filtro: document.querySelector('#chq-estado').value, estados: [...new Set([...document.querySelectorAll('#view table.t tbody tr .badge')].map(b => b.textContent))] }));
        assert.equal(cq.filtro, 'por_utilizar'); assert.ok(!cq.estados.includes('Caducado'), `a lista mostra os cheques do filtro anterior: ${cq.estados}`);
        await page.selectOption('#chq-estado', ''); await idle();
        det.push('cheques');
      } finally { await page.unroute('**/api/**', lento); }
      await idle();
      assert.equal(erros.length, antes, `erros: ${erros.slice(antes, antes + 2).join(' | ')}`);
      return det.join(', ');
    });
    await check('Cheque-dentista: ato no odontograma pago pelo cheque → faturar → dar como pago → recibo emitido e fatura saldada', async () => {
      // paciente novo com um cheque por utilizar; a entidade pagadora com um NIF de teste (a aplicação nunca traz um preenchido)
      const { pid, cid } = await page.evaluate(async () => {
        await PUT('cheques/config', { entidade: { nome: 'SNS: cheque-dentista', nif: '501442600' } });
        const pid = (await POST('t/pacientes', { nome: 'Olívia Cheque-Teste', data_nasc: '2016-03-02' })).id;
        return { pid, cid: (await POST('cheques', { paciente_id: pid, numero: 'E2E-0001', validade: isoDate(new Date(Date.now() + 60 * 864e5)) })).id };
      });
      // sem cheque ativo a escolha não existe (zero ruído)
      await nav('#/paciente/1/odontograma'); await page.waitForSelector('#od-feito');
      assert.equal(await page.locator('.pago-por').count(), 0, 'a escolha "Pago por" aparece a quem não tem cheque');
      await nav(`#/paciente/${pid}/odontograma`); await page.waitForSelector('.pago-por', { timeout: 3000 });
      assert.equal(await page.locator('.pago-por [data-pago].on').textContent(), 'Paciente', 'por omissão paga o paciente');
      await page.click('.tooth[data-n="36"]'); await page.click('#tp-list .tp-i >> nth=0');
      await page.click('.pago-por [data-pago]:not([data-pago=""])'); await toasts();
      await page.click('#od-feito'); // a confirmação fica no painel, ao lado de "Desfazer"
      await page.waitForFunction(() => /feito hoje · pelo cheque n\.º E2E-0001/.test(document.querySelector('#od-ultimo')?.textContent || ''), null, { timeout: 3000 }); await idle();
      const ato = await page.evaluate(async pid => (await GET(`pacientes/${pid}/tratamentos`))[0], pid);
      assert.deepEqual([ato.cheque_id, ato.estado, ato.dente], [cid, 'realizado', '36']);
      // a marca "Cheque" no histórico do dente; carregar desliga, "+ Cheque" volta a ligar
      assert.equal(await page.locator('.tooth.sel').count(), 0, 'o registo devia fechar a seleção');
      await page.click('.tooth[data-n="36"]'); await page.waitForSelector('#od-histbox [data-chq-des]', { timeout: 3000 }); // ao tocar no dente vê-se logo o que lá está
      await page.click('#od-histbox [data-chq-des]'); await esperaToast(/volta a ser pago pelo paciente/); await idle();
      await page.click('#od-histbox [data-chq-lig]'); await esperaToast(/pago pelo cheque n\.º E2E-0001/); await idle();
      // faturar o cheque e dar como pago
      await nav(`#/paciente/${pid}/cheques`); await page.click('[data-chq="faturar"]'); await page.click(`${modalTopo} button.primary`); await esperaToast(/faturado: FT /); await fecharModais();
      await nav('#/cheques'); await page.click(`[data-chq="pago"][data-id="${cid}"]`);
      await page.waitForSelector(`${modalTopo} input[name=data]`, { timeout: 3000 });
      assert.equal(await page.inputValue(`${modalTopo} select[name=metodo]`), 'Transferência', 'o meio por omissão é a transferência');
      await page.click(`${modalTopo} button.primary`); const t = await esperaToast(/dado como pago: recibo RG /); await fecharModais();
      const r = await page.evaluate(async cid => { const c = await GET('cheques/' + cid), ft = await GET('documentos/' + c.documento_id), rg = await GET('documentos/' + c.recibo_id);
        return { estado: c.estado, divida: ft.em_divida, pago: ft.pago, rg: [rg.tipo, rg.total, rg.estado, rg.paciente_id], saldo: (await GET(`pacientes/${c.paciente_id}/contacorrente`)).saldo }; }, cid);
      assert.deepEqual(r, { estado: 'pago', divida: 0, pago: 45, rg: ['RG', 45, 'emitido', null], saldo: 0 });
      // na lista: "Pago", com o recibo; já não se desfaz sem anular o recibo
      await nav('#/cheques');
      const linha = page.locator('#view tr', { hasText: 'E2E-0001' });
      assert.match(await linha.textContent(), /Pago/); assert.match(await linha.textContent(), /RG /);
      await linha.locator('details.mais summary').click();
      assert.deepEqual(await linha.locator('.mais-menu button').allTextContents(), ['Ver recibo', 'Anular recibo…']);
      await linha.locator('details.mais summary').click();
      return t.t;
    });
    await check('Nota de crédito de um documento emitido a uma entidade (fatura do cheque-dentista): abre em nome da entidade, sem pedir paciente', async () => {
      await fecharModais();
      const ft = await page.evaluate(async () => { const c = (await GET('cheques')).rows.find(x => x.numero === 'E2E-0001'); return GET('documentos/' + c.documento_id); });
      assert.equal(ft.paciente_id, null, 'a fatura do cheque não tem paciente');
      await page.evaluate(id => verDocumento(id), ft.id); await page.waitForSelector('.modal'); await idle();
      await page.locator('.modal button', { hasText: 'Nota de crédito' }).first().click(); await page.waitForSelector('.modal-bg:last-of-type form'); await idle();
      const f = page.locator('.modal-bg:last-of-type .modal');
      assert.equal(await f.locator('input[disabled]').first().inputValue(), ft.cliente_nome, 'o cliente é a entidade da fatura de origem');
      assert.equal(await f.locator('[name=paciente_id]').count(), 0, 'não pede paciente');
      assert.match(await f.textContent(), /Total: 45,00/, 'traz as linhas da fatura de origem');
      await fecharModais();
      return `NC de ${ft.numero} em nome de ${ft.cliente_nome}`;
    });
    // ---------- mensagens que trabalham sozinhas (automacoes.js) ----------
    await check('Mensagens automáticas: retorno com ensaio, vaga e avaliação no ecrã dos lembretes, com pré-visualização; sem scroll horizontal a 390 e 1400 px', async () => {
      const sobra = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth));
      let n;
      for (const w of [1400, 390]) {
        await page.setViewportSize({ width: w, height: 900 }); await nav('#/config/mensagens'); await page.waitForSelector('#au-ret .au-ensaio-n', { state: 'attached' });
        assert.deepEqual(await page.$$eval('#cf-auto > details', ds => ds.map(d => d.id)), ['au-conf', 'au-ret', 'au-vaga', 'au-aval'], 'as quatro no mesmo sítio');
        await page.evaluate(() => document.querySelectorAll('#cf-auto > details').forEach(d => { d.open = true; }));
        assert.ok(await sobra() <= 0, `scroll horizontal a ${w} px`);
        n = Number(await page.textContent('#au-ret .au-ensaio-n b').then(t => t.replace(/\D/g, '')));
        assert.ok(n >= 1, 'o ensaio diz quantas pessoas seriam abrangidas');
      }
      assert.equal(await page.isChecked('#au-ret [name=retorno_auto]'), false, 'desligado por omissão'); assert.equal(await page.isChecked('#au-aval [name=avaliacao_auto]'), false);
      await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/config/mensagens'); await page.waitForSelector('#au-ret .au-ensaio-n', { state: 'attached' });
      await page.evaluate(() => { document.querySelector('#au-aval').open = true; }); await page.click('[data-au-previa="avaliacao"]');
      const m = page.locator('.modal-bg:last-of-type .modal'); await m.locator('.au-msg').first().waitFor();
      assert.match(await m.textContent(), /Olá Maria, obrigado pela sua visita/); assert.ok(!/\{[a-z_]+\}/.test(await m.locator('.au-msg').first().textContent()), 'sem variáveis por trocar');
      await fecharModais();
      return `ensaio: ${n} pessoas`;
    });
    await check('Vaga → lista de espera: a vaga com um pedido mostra «1 pedido por validar» na agenda e abre a fila; Relatórios › Avaliações com média e comentários', async () => {
      const v = await page.evaluate(async () => (await GET(`automacoes/vagas?de=${isoDate()}&ate=${addDays(isoDate(), 14)}`))[0]);
      assert.ok(v && v.n >= 1, 'a demonstração traz uma vaga avisada');
      for (const w of [1366, 390]) {
        await page.setViewportSize({ width: w, height: w < 500 ? 844 : 768 }); await nav('#/agenda/' + v.inicio.slice(0, 10)); await page.waitForSelector('.vaga-aviso');
        assert.equal(await page.textContent('.vaga-aviso'), '1 pedido por validar', 'a demonstração traz um pedido de vaga por validar');
        const cx = await page.$eval('.vaga-aviso', e => { const r = e.getBoundingClientRect(), c = e.parentElement.getBoundingClientRect(); return { dentro: r.left >= c.left - 1 && r.right <= c.right + 1, alt: r.height }; });
        assert.ok(cx.dentro, 'o aviso cabe na coluna do médico'); if (w < 500) assert.ok(cx.alt >= 32, `alvo de toque: ${cx.alt} px`);
      }
      await page.$eval('.vaga-aviso', e => e.click());
      const m = page.locator('.modal-bg:last-of-type .modal'); await m.waitFor();
      assert.match(await m.textContent(), /Validar vaga[\s\S]*Pediram esta vaga, por ordem de chegada \(1\)[\s\S]*Recusar[\s\S]*Aceitar/); await fecharModais();
      await nav('#/avaliacoes'); await page.waitForSelector('.au-media');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sem scroll horizontal a 390 px');
      assert.match(await page.textContent('.au-media'), /Média \d,\d em 5/); assert.ok(await page.locator('td.au-com:not(:empty)').count() >= 1, 'comentários das notas baixas');
      await page.setViewportSize({ width: 1366, height: 768 });
      // a página pública não diz se a ligação existiu: resposta igual para qualquer token errado, sem sessão e em português
      const r = await ctx.request.get(base + '/r/vAAAAAAAAAAAAAAAAAAAAAA'); assert.equal(r.status(), 404); assert.match(await r.text(), /já não é válida/);
      return `vaga de ${v.inicio.replace('T', ' ')} avisada a ${v.n}`;
    });
    // ---------- ronda 5: valor alterado ao cobrar, avaliações revistas, vagas por validar ----------
    await check('Cobrar: alterar o valor de uma linha (valor ou desconto) com motivo opcional; acima do preço de tabela avisa sem bloquear; o motivo aparece na ficha; 390 e 1366 px', async () => {
      await fecharModais(); await nav('#/inicio');
      const a = await page.evaluate(async () => {
        const lk = await GET('lookups'), sv = lk.servicos.find(x => x.ativo && x.preco >= 40 && !x.iva), med = lk.medicos.find(m => m.ativo).id;
        const pac = await POST('t/pacientes', { nome: 'Gaudêncio Valoralterado', data_nasc: '1979-03-09', telemovel: '900000184' });
        const t = await POST('t/tratamentos', { paciente_id: pac.id, medico_id: med, servico_id: sv.id, descricao: sv.nome, estado: 'realizado', data: isoDate(), preco: 50, iva: 0 });
        return { pid: pac.id, tid: t.id, data: isoDate() };
      });
      for (const w of [390, 1366]) {
        await page.setViewportSize({ width: w, height: w < 500 ? 844 : 768 });
        await page.evaluate(x => cobrarConsulta({ paciente_id: x.pid, data: x.data }), a); await page.waitForSelector(`${modalTopo} #cb`);
        assert.ok(await page.locator(`${modalTopo} [data-ajrow]`).first().isHidden(), 'fechado por omissão: a janela de todos os dias não muda');
        const bt = page.locator(`${modalTopo} [data-aj]`).first(); await bt.click();
        if (w < 500) assert.ok((await bt.boundingBox()).height >= 32, 'alvo de toque');
        await page.locator(`${modalTopo} [data-aj-v]`).first().fill('40');
        assert.equal(await page.locator(`${modalTopo} [data-aj-d]`).first().inputValue(), '20', 'o desconto acompanha o valor');
        assert.match(await page.locator(`${modalTopo} #cb-totais`).innerText(), /A pagar\s+40,00\s€/);
        await page.locator(`${modalTopo} [data-aj-u]`).first().selectOption('eur'); await page.locator(`${modalTopo} [data-aj-d]`).first().fill('15');
        assert.equal(await page.locator(`${modalTopo} [data-aj-v]`).first().inputValue(), '35.00', 'desconto em euros');
        assert.equal(await page.evaluate(() => { const m = document.querySelector('.modal-bg:last-of-type .modal'); return document.documentElement.scrollWidth <= innerWidth && m.getBoundingClientRect().right <= innerWidth + 1; }), true, `sem scroll horizontal a ${w} px`);
        await fecharModais();
      }
      await page.evaluate(x => cobrarConsulta({ paciente_id: x.pid, data: x.data }), a); await page.waitForSelector(`${modalTopo} #cb`);
      await page.locator(`${modalTopo} [data-aj]`).first().click();
      await page.locator(`${modalTopo} [data-aj-v]`).first().fill('60');
      assert.match(await page.locator(`${modalTopo} [data-aj-av]`).first().innerText(), /^Vai cobrar 10,00\s€ a mais do que o preço de tabela \(50,00\s€\)\.$/, 'aviso visível antes de emitir');
      assert.match(await page.locator(`${modalTopo} #cb-totais`).innerText(), /Inclui 10,00\s€ acima do preço de tabela[\s\S]*A pagar\s+60,00\s€/);
      assert.equal(await page.locator(`${modalTopo} footer button.primary`).isDisabled(), false, 'cobrar acima não bloqueia');
      await page.locator(`${modalTopo} [data-aj-v]`).first().fill('40'); await page.locator(`${modalTopo} [data-aj-m]`).first().fill('Desconto familiar');
      await page.click(`${modalTopo} [data-meio="Numerário"]`);
      assert.equal(await page.locator(`${modalTopo} #cb-pv-0`).inputValue(), '40.00', 'o meio de pagamento propõe o valor alterado');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      await page.locator(`${modalTopo} footer button`, { hasText: 'Feito' }).click(); await idle();
      const t = await page.evaluate(id => GET('t/tratamentos/' + id), a.tid);
      assert.deepEqual([t.preco, t.desconto_pct, t.ajuste_motivo, !!t.documento_id], [50, 20, 'Desconto familiar', true]);
      assert.equal((await page.evaluate(pid => GET(`pacientes/${pid}/contacorrente`), a.pid)).saldo, 0, 'conta corrente certa');
      await nav(`#/paciente/${a.pid}/tratamentos`); await page.waitForSelector('.cb-motivo');
      assert.equal(await page.textContent('.cb-motivo'), 'Valor alterado: Desconto familiar');
      return 'de 50,00 € para 40,00 € · motivo na ficha';
    });
    await check('Cobrar: ato de convenção com repartição oferece «Cobrar só a parte do paciente», que preenche o valor e o motivo (não é automático)', async () => {
      await fecharModais(); await nav('#/inicio');
      const a = await page.evaluate(async () => {
        const lk = await GET('lookups'), med = lk.medicos.find(m => m.ativo).id;
        for (const e of (await GET('convencoes')).entidades) {
          const regra = ((await GET('convencoes/' + e.id)).precos || []).find(r => r.paciente_eur > 0 && r.entidade_eur > 0);
          if (!regra) continue;
          const pac = await POST('t/pacientes', { nome: 'Florípedes Convencionada', data_nasc: '1968-10-11', telemovel: '900000185', entidade_id: e.id, num_beneficiario: 'E2E-0185' });
          const sv = lk.servicos.find(x => x.id === regra.servico_id);
          await POST('t/tratamentos', { paciente_id: pac.id, medico_id: med, servico_id: sv.id, descricao: sv.nome, estado: 'realizado', data: isoDate(), preco: sv.preco, iva: sv.iva, iva_id: sv.iva_id });
          const c = await GET(`pacientes/${pac.id}/cobranca?data=${isoDate()}`);
          return { pid: pac.id, data: isoDate(), nome: e.nome, total: c.total, conv: c.linhas[0].conv };
        }
        return null;
      });
      assert.ok(a && a.conv, 'a demonstração tem uma convenção com repartição');
      await page.evaluate(x => cobrarConsulta({ paciente_id: x.pid, data: x.data }), a); await page.waitForSelector(`${modalTopo} #cb`);
      const eur = v => v.toFixed(2).replace('.', ',');
      assert.match(await page.locator(`${modalTopo} #cb-totais`).innerText(), new RegExp(`A pagar\\s+${eur(a.total)}\\s€`), 'por omissão cobra-se o valor do ato');
      const bt = page.locator(`${modalTopo} [data-aj-conv]`);
      assert.match(await bt.innerText(), new RegExp(`^Cobrar só a parte do paciente \\(${eur(a.conv.paciente)}\\s€\\)$`));
      await bt.click();
      assert.match(await page.locator(`${modalTopo} #cb-totais`).innerText(), new RegExp(`A pagar\\s+${eur(a.conv.paciente)}\\s€`));
      assert.equal(await page.locator(`${modalTopo} [data-aj-m]`).first().inputValue(), `Parte do paciente: ${a.nome}`);
      await fecharModais();
      return `${a.nome}: ${eur(a.conv.paciente)} € do paciente de ${eur(a.total)} €`;
    });
    await check('Avaliações: todas as notas com estado; o administrador aceita, filtra por estado e regista uma à mão; 390 px sem scroll horizontal', async () => {
      await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/avaliacoes'); await page.waitForSelector('.au-media');
      const antes = await page.evaluate(() => GET('automacoes/avaliacoes'));
      assert.ok(antes.por_rever >= 1 && antes.aceites.n >= 1, 'a demonstração traz avaliações por rever e aceites');
      assert.ok(antes.linhas.some(l => l.nota <= 3) && antes.linhas.some(l => l.nota >= 4), 'aparecem as notas baixas e as altas');
      assert.match(await page.locator('.au-medias').innerText(), /todas as \d+ respostas[\s\S]*Só as aceites\s+\d,\d[\s\S]*por rever/);
      await page.locator('#view [data-av][data-para="aceite"]').first().click(); await idle();
      const depois = await page.evaluate(() => GET('automacoes/avaliacoes'));
      assert.deepEqual([depois.por_rever, depois.aceites.n], [antes.por_rever - 1, antes.aceites.n + 1]);
      await page.selectOption('#av-estado', 'por_rever'); await idle();
      const estados = await page.locator('#view table tbody tr td:nth-child(6) .st').allInnerTexts();
      assert.ok(estados.length === depois.por_rever && estados.every(e => e === 'Por rever'), `filtro por estado: ${estados.join(', ')}`);
      await page.selectOption('#av-estado', 'respondidas'); await idle();
      await page.click('#av-novo'); await page.waitForSelector(`${modalTopo} [data-pac="paciente_id"]`);
      await page.locator(`${modalTopo} [data-pac="paciente_id"]`).fill('Clotilde'); await page.waitForSelector(`${modalTopo} .ac-list b`); await page.keyboard.press('Enter');
      await page.selectOption(`${modalTopo} [name=nota]`, '4'); await page.selectOption(`${modalTopo} [name=origem]`, 'telefone');
      await page.fill(`${modalTopo} [name=comentario]`, 'Ligou a agradecer a rapidez.');
      await page.locator(`${modalTopo} footer button.primary`).click(); await idle();
      const linha = page.locator('#view table tbody tr', { hasText: 'Ligou a agradecer a rapidez.' });
      assert.match(await linha.innerText(), /Clotilde[\s\S]*Registada por Administrador · telefone[\s\S]*4 · Bem[\s\S]*Aceite/);
      await page.setViewportSize({ width: 390, height: 844 }); await nav('#/agenda'); await nav('#/avaliacoes'); await page.waitForSelector('.au-media');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sem scroll horizontal a 390 px');
      const baixos = await page.$$eval('#view .au-f select, #view .au-f input, #view [data-av], #av-novo', els => els.filter(e => e.offsetParent && e.getBoundingClientRect().height < 31.5).length);
      assert.equal(baixos, 0, 'alvos de 32 px');
      await page.setViewportSize({ width: 1366, height: 768 });
      return `${depois.respostas + 1} respostas · ${depois.aceites.n + 1} aceites`;
    });
    await check('Vagas por validar: o pedido aparece no Início; aceitar cria a marcação Confirmada e o cartão desaparece; 390 px', async () => {
      await fecharModais(); await page.setViewportSize({ width: 390, height: 844 }); await nav('#/agenda'); await nav('#/inicio'); await page.waitForSelector('#in-vagas');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sem scroll horizontal a 390 px');
      const todas = await page.evaluate(() => GET('automacoes/vagas/pedidos')), [v] = todas;
      assert.ok(todas.length >= 3 && todas.some(x => x.pedidos.length >= 3), 'a demonstração traz várias vagas por validar, uma delas com fila');
      assert.equal(v.pedidos.length, 1, 'a primeira (a de amanhã) tem um só pedido');
      assert.match(await page.locator('#in-vagas h3').innerText(), new RegExp(`^Vagas por validar\\s+${todas.length}$`));
      const antes = await page.evaluate(d => GET(`agenda?de=${d}&ate=${d}`), v.inicio.slice(0, 10));
      assert.equal(antes.some(m => m.inicio === v.inicio && m.medico_id === v.medico_id && m.estado_categoria !== 'INATIVAS'), false, 'pedir não marcou nada');
      await page.click('#in-vagas [data-vaga-validar]'); await page.waitForSelector(`${modalTopo} .au-fila`);
      assert.ok((await page.locator(`${modalTopo} [data-recusar]`).first().boundingBox()).height >= 31.5, 'alvo de toque');
      assert.equal(await page.evaluate(() => document.querySelector('.modal-bg:last-of-type .modal').getBoundingClientRect().right <= innerWidth + 1), true, 'a janela cabe a 390 px');
      await toasts();
      await page.locator(`${modalTopo} footer button.primary`).click(); await idle(); await idle();
      assert.ok((await toasts()).some(t => /^Consulta marcada para /.test(t.t) && !t.err), 'confirmação');
      const marc = (await page.evaluate(d => GET(`agenda?de=${d}&ate=${d}`), v.inicio.slice(0, 10))).filter(m => m.inicio === v.inicio && m.medico_id === v.medico_id);
      assert.deepEqual(marc.map(m => [m.paciente_id, m.estado_nome]), [[v.pedidos[0].paciente_id, 'Confirmada']]);
      // a vaga aceite sai do cartão; as outras continuam por validar
      assert.match(await page.locator('#in-vagas h3').innerText(), new RegExp(`^Vagas por validar\\s+${todas.length - 1}$`));
      assert.deepEqual((await page.evaluate(() => GET('automacoes/vagas/pedidos'))).map(x => x.aviso_id), todas.slice(1).map(x => x.aviso_id));
      await page.setViewportSize({ width: 1366, height: 768 });
      return `${v.pedidos[0].nome} → ${v.inicio.replace('T', ' ')}`;
    });
    // ---------- ronda 6: vaga (voltar para pendente, fila + lista de espera no mesmo modal) e Cobrar (acima da tabela, vários tratamentos) ----------
    await check('Vaga: «Ver fila» no Início → voltar para pendente desfaz a consulta; recusar na própria linha com motivo; dar a vaga a quem está na lista de espera; 390 px', async () => {
      await fecharModais(); await page.setViewportSize({ width: 390, height: 844 }); await nav('#/agenda'); await nav('#/inicio'); await page.waitForSelector('#in-vagas-dec');
      const [dec] = (await page.evaluate(() => GET('dashboard'))).vagas_decididas;
      assert.ok(dec && dec.ocupada_nome, 'a vaga aceite há pouco aparece em «Vagas decididas há pouco»');
      const antes = (await page.evaluate(() => GET('dashboard'))).vagas_por_validar.length; // os dados de demonstração trazem outras vagas por validar
      const naHora = async () => (await page.evaluate(d => GET(`agenda?de=${d}&ate=${d}`), dec.inicio.slice(0, 10))).filter(m => m.inicio === dec.inicio && m.medico_id === dec.medico_id && m.estado_categoria !== 'INATIVAS');
      assert.equal((await naHora()).length, 1);
      // mais gente na lista de espera desse médico, para a receção poder escolher
      const novos = await page.evaluate(async med => {
        const r = [];
        for (const [nome, tel, pref] of [['Balbina Esperante', '900000186', 'Tardes'], ['Gualter Aguardão', '900000187', '']]) {
          const p = await POST('t/pacientes', { nome, data_nasc: '1971-02-03', telemovel: tel });
          await POST('t/lista_espera', { paciente_id: p.id, medico_id: med, preferencia: pref }); r.push({ id: p.id, nome });
        }
        return r;
      }, dec.medico_id);
      await page.click('#in-vagas-dec [data-vaga-validar]'); await page.waitForSelector(`${modalTopo} #au-fila`);
      const cabe = () => page.evaluate(() => { const m = document.querySelector('.modal-bg:last-of-type .modal'); return document.documentElement.scrollWidth <= innerWidth && m.getBoundingClientRect().right <= innerWidth + 1 && m.querySelector('.body').scrollWidth <= m.querySelector('.body').clientWidth + 1; });
      assert.equal(await cabe(), true, 'a janela cabe a 390 px');
      assert.match(await page.locator(`${modalTopo} .modal`).innerText(), new RegExp(`Vaga dada a ${dec.ocupada_nome}[\\s\\S]*Aceite[\\s\\S]*Voltar para pendente[\\s\\S]*Lista de espera de `));
      assert.equal(await page.locator(`${modalTopo} [data-atribuir]`).count(), 0, 'com a vaga dada, ninguém mais a recebe');
      assert.ok((await page.locator(`${modalTopo} [data-voltar]`).boundingBox()).height >= 31.5, 'alvo de toque');
      // voltar para pendente: confirma, a consulta sai da agenda e o pedido volta ao Início
      await page.click(`${modalTopo} [data-voltar]`); await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Confirmação');
      await toasts(); await page.locator(`${modalTopo} footer button.primary`).click();
      const t1 = await esperaToast(/^Consulta de .* desfeita/, 5000); assert.match(t1.t, /Ligue ao paciente/, 'sem SMS configurado, a receção é avisada para ligar');
      await page.waitForSelector(`${modalTopo} #au-fila li.au-seg`); await idle();
      assert.equal((await naHora()).length, 0, 'a consulta foi desfeita');
      assert.match(await page.locator('#in-vagas h3').innerText(), new RegExp(`^Vagas por validar\\s+${antes + 1}$`));
      assert.ok(await page.locator(`${modalTopo} [data-atribuir]`).count() >= 2, 'a lista de espera do médico está no mesmo modal, com «Dar a vaga»');
      // deixar pendente antes de decidir: fecha sem aceitar nem recusar e o pedido continua por validar
      await toasts(); await page.locator(`${modalTopo} footer button`, { hasText: 'Deixar pendente' }).click(); await esperaToast(/fica por validar/, 5000);
      assert.match(await page.locator('#in-vagas h3').innerText(), new RegExp(`^Vagas por validar\\s+${antes + 1}$`)); assert.equal((await naHora()).length, 0);
      await page.click(`#in-vagas [data-vaga-validar="${dec.aviso_id}"]`); await page.waitForSelector(`${modalTopo} #au-fila li.au-seg`);
      // recusar sem sair da janela: o motivo escreve-se na própria linha
      await page.click(`${modalTopo} [data-recusar]`);
      const mot = page.locator(`${modalTopo} .au-rec input`); await mot.waitFor(); assert.equal(await cabe(), true, 'recusa em linha cabe a 390 px');
      await mot.fill('Precisa de consulta mais longa'); await page.keyboard.press('Enter');
      await page.waitForSelector(`${modalTopo} #au-fila li.au-dec [data-voltar]`); await idle();
      assert.match(await page.locator(`${modalTopo} #au-fila`).innerText(), /Recusado[\s\S]*motivo: Precisa de consulta mais longa[\s\S]*Voltar para pendente/);
      if (antes) assert.match(await page.locator('#in-vagas h3').innerText(), new RegExp(`^Vagas por validar\\s+${antes}$`)); else assert.equal(await page.locator('#in-vagas').count(), 0, 'sem pedidos por validar');
      // dar a vaga a quem não pediu
      const alvo = novos[1];
      await page.locator(`${modalTopo} #au-espera li`, { hasText: alvo.nome }).locator('[data-atribuir]').click();
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Confirmação');
      await page.locator(`${modalTopo} footer button.primary`).click(); await page.waitForSelector(`${modalTopo} .au-estado`); await idle();
      assert.deepEqual((await naHora()).map(m => [m.paciente_id, m.estado_nome]), [[alvo.id, 'Confirmada']]);
      assert.match(await page.locator(`${modalTopo} .modal`).innerText(), new RegExp(`Vaga dada a ${alvo.nome}[\\s\\S]*Dada pela receção`));
      const baixos = await page.$$eval('.modal-bg:last-of-type .au-fila button', els => els.filter(e => e.offsetParent && e.getBoundingClientRect().height < 31.5).length);
      assert.equal(baixos, 0, 'alvos de 32 px'); assert.equal(await cabe(), true);
      await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 });
      return `${dec.ocupada_nome} → pendente → recusado; vaga dada a ${alvo.nome}`;
    });
    await check('Início: «Vagas por validar» agrupa por médico quando há vagas de vários médicos', async () => {
      const html = await page.evaluate(() => { const li = (id, med, nome) => ({ aviso_id: id, medico_nome: med, inicio: '2031-03-05T10:00', fim: '2031-03-05T10:30', impedimento: null, pedidos: [{ id, nome, telemovel: '900000188', posicao: 1 }] });
        return [vagasInicio({ vagas_por_validar: [li(1, 'Dra. Um', 'A'), li(2, 'Dr. Dois', 'B'), li(3, 'Dra. Um', 'C')] }), vagasInicio({ vagas_por_validar: [li(1, 'Dra. Um', 'A'), li(3, 'Dra. Um', 'C')] })]; });
      const grupos = [...html[0].matchAll(/<h4 class="au-med">([^<]+)/g)].map(m => m[1].trim());
      assert.deepEqual(grupos, ['Dra. Um', 'Dr. Dois']); assert.match(html[0], /Dra\. Um <span class="muted num">· 2 vagas/);
      assert.doesNotMatch(html[1], /au-med/, 'um só médico: lista simples');
      return grupos.join(' · ');
    });
    await check('Cobrar: juntar um ato de outro dia, acrescentar um tratamento novo com dente, tirar uma linha (fica por cobrar) e cobrar acima da tabela com aviso; o documento sai com todas as linhas; 390 e 1366 px', async () => {
      await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/inicio');
      const a = await page.evaluate(async () => {
        const lk = await GET('lookups'), svs = lk.servicos.filter(x => x.ativo && x.preco >= 20 && !x.iva), med = lk.medicos.find(m => m.ativo).id;
        const pac = await POST('t/pacientes', { nome: 'Hermínia Váriaslinhas', data_nasc: '1982-07-21', telemovel: '900000189' });
        const ato = (descricao, preco, data) => POST('t/tratamentos', { paciente_id: pac.id, medico_id: med, servico_id: svs[0].id, descricao, estado: 'realizado', data, preco, iva: 0 });
        const t1 = await ato('Ato de hoje A', 50, isoDate()), t2 = await ato('Ato de hoje B', 30, isoDate()), t3 = await ato('Ato de ontem', 25, addDays(isoDate(), -1));
        return { pid: pac.id, data: isoDate(), ts: [t1.id, t2.id, t3.id], sv: { id: svs[1].id, nome: svs[1].nome, preco: svs[1].preco } };
      });
      const cabe = () => page.evaluate(() => { const m = document.querySelector('.modal-bg:last-of-type .modal'); return document.documentElement.scrollWidth <= innerWidth && m.getBoundingClientRect().right <= innerWidth + 1; });
      const eur = v => v.toFixed(2).replace('.', ',');
      const pagar = async v => assert.match(await page.locator(`${modalTopo} #cb-totais`).innerText(), new RegExp(`A pagar\\s+${eur(v).replace(/(\d)(?=(\d{3})+,)/g, '$1.?\\s?')}\\s€`));
      for (const w of [390, 1366]) {
        await page.setViewportSize({ width: w, height: w < 500 ? 844 : 768 });
        await page.evaluate(x => cobrarConsulta({ paciente_id: x.pid, data: x.data }), a); await page.waitForSelector(`${modalTopo} #cb`);
        await pagar(80);
        assert.match(await page.locator(`${modalTopo} #cb-fora`).innerText(), /Por cobrar, fora desta cobrança[\s\S]*Ato de ontem/);
        await page.click(`${modalTopo} [data-juntar]`); await pagar(105); // o ato de ontem, com um clique
        await page.locator(`${modalTopo} #cb-l tr`, { hasText: 'Ato de hoje B' }).locator('[data-tirar]').click(); await pagar(75);
        assert.match(await page.locator(`${modalTopo} #cb-fora`).innerText(), /Ato de hoje B/, 'a linha tirada não desaparece: fica por cobrar');
        await page.click(`${modalTopo} #cb-novo-b`); await page.selectOption(`${modalTopo} #cb-novo-sv`, String(a.sv.id)); await page.fill(`${modalTopo} #cb-novo-d`, '36');
        await page.keyboard.press('Enter'); // Enter no dente acrescenta, não emite
        await page.waitForSelector(`${modalTopo} #cb-l tr[data-l="x0"]`); await pagar(75 + a.sv.preco);
        assert.equal(await page.locator(`${modalTopo} #cb`).count(), 1, 'Enter na linha «+ Tratamento» não emitiu');
        assert.match(await page.locator(`${modalTopo} #cb-l tr[data-l="x0"]`).innerText(), new RegExp(`${a.sv.nome}[\\s\\S]*acrescentado agora[\\s\\S]*36`));
        assert.equal(await cabe(), true, `sem scroll horizontal a ${w} px`);
        if (w < 500) { const baixos = await page.$$eval('.modal-bg:last-of-type #cb .cb-ops button, .modal-bg:last-of-type .cb-novo button, .modal-bg:last-of-type .cb-novo select, .modal-bg:last-of-type .cb-novo input', els => els.filter(e => e.offsetParent && e.getBoundingClientRect().height < 31.5).length); assert.equal(baixos, 0, 'alvos de 32 px'); }
        if (w < 500) await fecharModais();
      }
      assert.equal((await page.evaluate(pid => GET(`pacientes/${pid}/tratamentos`), a.pid)).length, 3, 'o tratamento novo só passa a ato quando se emite');
      // acima da tabela no 1.º ato: aviso, sem bloquear
      await page.locator(`${modalTopo} #cb-l [data-aj]`).first().click(); await page.locator(`${modalTopo} #cb-l [data-aj-v]`).first().fill('65');
      assert.match(await page.locator(`${modalTopo} #cb-l [data-aj-av]`).first().innerText(), /Vai cobrar 15,00\s€ a mais do que o preço de tabela \(50,00\s€\)/);
      const total = 65 + 25 + a.sv.preco; await pagar(total);
      await page.click(`${modalTopo} [data-meio="Multibanco"]`); await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.modal-bg:last-of-type header h2')?.textContent === 'Emitido'); await idle();
      await page.locator(`${modalTopo} footer button`, { hasText: 'Feito' }).click(); await idle();
      await page.evaluate(() => { document.querySelector('#print-area').innerHTML = ''; });
      const atos = await page.evaluate(pid => GET(`pacientes/${pid}/tratamentos`), a.pid);
      assert.equal(atos.length, 4);
      const doc = await page.evaluate(id => GET('documentos/' + id), atos.find(t => t.id === a.ts[0]).documento_id);
      assert.deepEqual(doc.linhas.map(l => [l.descricao, l.dente || '', l.total]), [['Ato de hoje A', '', 65], ['Ato de ontem', '', 25], [a.sv.nome, '36', a.sv.preco]]);
      assert.equal(doc.total, total);
      assert.deepEqual(atos.filter(t => !t.documento_id).map(t => t.id), [a.ts[1]], 'a linha tirada continua por cobrar');
      assert.deepEqual((({ preco, preco_original }) => [preco, preco_original])(atos.find(t => t.id === a.ts[0])), [65, 50]);
      assert.equal((await page.evaluate(pid => GET(`pacientes/${pid}/contacorrente`), a.pid)).saldo, 0, 'conta corrente certa');
      return `${doc.numero}: 3 linhas, ${eur(total)} € · 1 ato ficou por cobrar`;
    });
    await check('Segurança: Content-Security-Policy na aplicação interna, sem código em linha', async () => {
      const cab = async u => (await page.request.get(base + u)).headers()['content-security-policy'] || '';
      const pol = await cab('/');
      for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) assert.ok(pol.split(/;\s*/).includes(d), `falta «${d}» em: ${pol}`);
      assert.ok(!/script-src[^;]*unsafe/.test(pol), 'script-src com unsafe-*');
      assert.ok((await cab('/js/core.js')).includes("script-src 'self'"), 'os ficheiros estáticos sem a política');
      const html = await (await page.request.get(base + '/')).text();
      assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'index.html com <script> em linha');
      assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/<meta[^>]*>/g, '')), 'index.html com handlers em linha');
      // nenhum ecrã nem modal principal deixa atributos on…="" no HTML nem viola a política
      const emLinha = () => page.evaluate(() => [...document.querySelectorAll('body *')].flatMap(e => [...e.attributes].filter(a => /^on/i.test(a.name)).map(a => `${e.tagName.toLowerCase()}[${a.name}]`)).slice(0, 5));
      const maus = [];
      for (const h of [...ROTAS, '#/paciente/1', '#/paciente/1/tratamentos', '#/paciente/1/cc', '#/config/mensagens', '#/config/backup', '#/config/portal', '#/config/cheque', '#/cheques']) {
        await nav(h); const m = await emLinha(); if (m.length) maus.push(`${h}: ${m.join(', ')}`);
      }
      const modais = [['#/inicio', '#btn-new-marc, #btn-new'], ['#/inicio', '#btn-new-pac'], ['#/inicio', '#in-atalhos [data-acao="receber-pagamento"]'], ['#/inicio', '#in-atalhos [data-acao="novo-documento"]'],
        ['#/agenda', '#ag-vagas'], ['#/agenda', '#ag-esp'], ['#/config/gabinetes', '#cr-new'], ['#/config/utilizadores', '#us-new'], ['#/comercial/contactos', '#view .page-head button.primary']];
      let abertos = 0;
      for (const [h, sel] of modais) {
        await nav(h); const b = page.locator(sel).first(); if (!await b.count()) continue;
        await b.click(); await idle(); if (await page.locator('.modal').count()) abertos++;
        const m = await emLinha(); if (m.length) maus.push(`${h} ${sel}: ${m.join(', ')}`);
        aceita400 = true; await page.keyboard.press('Enter'); await idle(); aceita400 = false; // Enter num formulário não o envia nem recarrega a página (o que o servidor recusar por estar vazio não conta)
        assert.ok(await page.evaluate(() => !document.querySelector('#app').classList.contains('hidden')), `${sel}: Enter recarregou a página`);
        await fecharModais();
      }
      await fecharModais(); await toasts();
      assert.deepEqual(maus, [], 'atributos de evento em linha');
      assert.ok(abertos >= 6, `só abriram ${abertos} modais`);
      assert.deepEqual(csp, [], 'violações da política');
      return `${ROTAS.length + 8} ecrãs, ${abertos} modais, 0 violações`;
    });
    // ---------- Área do paciente em marcação direta, no navegador (390 e 1280 px) ----------
    // O e-mail com a ligação para escolher a palavra-passe vai para um SMTP falso, local, como nos testes HTTP (test/portal.test.js).
    await check('Área do paciente, marcação direta: escolher tratamento, dia e hora; vaga ocupada entretanto; duplo clique; lista; agenda «pelo paciente»; mudar a data e desmarcar', async () => {
      const mails = [];
      const smtp = net.createServer(sk => {
        let buf = '', dados = null, m = {}; const diz = l => sk.write(l + '\r\n'); diz('220 falso ESMTP');
        sk.on('data', d => {
          buf += d.toString('utf8');
          for (;;) {
            if (dados !== null) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; mails.push({ ...m, bruto: buf.slice(0, i) }); buf = buf.slice(i + 5); dados = null; m = {}; diz('250 OK'); continue; }
            const i = buf.indexOf('\r\n'); if (i < 0) return;
            const l = buf.slice(0, i); buf = buf.slice(i + 2);
            if (/^EHLO/i.test(l)) sk.write('250-falso\r\n250 OK\r\n');
            else if (/^RCPT TO:<(.*)>/i.test(l)) { m.para = RegExp.$1; diz('250 OK'); }
            else if (/^DATA/i.test(l)) { dados = ''; diz('354 Go'); }
            else if (/^QUIT/i.test(l)) { diz('221 Bye'); sk.end(); }
            else diz('250 OK');
          }
        });
        sk.on('error', () => {});
      });
      await new Promise(r => smtp.listen(0, '127.0.0.1', r));
      const PW = 'palavra-passe de demonstracao', MAIL = 'portalina.direta@example.com';
      const antes = await page.evaluate(async () => { const c = await GET('config'); return { smtp_host: c.smtp_host || '', smtp_porta: c.smtp_porta || '', smtp_seguranca: c.smtp_seguranca || '', smtp_de: c.smtp_de || '', portal_url: c.portal_url || '', portal_modo: c.portal_modo || 'pedido' }; });
      const ctxs = [], errosP = [];
      try {
        const pid = await page.evaluate(async ([porta, base, mail]) => {
          await PUT('config', { smtp_host: '127.0.0.1', smtp_porta: String(porta), smtp_seguranca: 'nenhuma', smtp_de: 'envios@example.com', portal_ativo: '1', portal_url: base, portal_modo: 'direta' });
          const p = await POST('t/pacientes', { nome: 'Portalina Direta', data_nasc: '1988-08-08', telemovel: '900000188', email: mail });
          await POST(`pacientes/${p.id}/portal`, { convite: true });
          return p.id;
        }, [smtp.address().port, base, MAIL]);
        const corpo = mails.filter(x => x.para === MAIL).at(-1).bruto, b64 = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(corpo);
        const token = /#definir=([\w-]{43})/.exec(b64 ? Buffer.from(b64[1], 'base64').toString('utf8') : corpo)[1];
        const abrir = async largura => {
          const c = await browser.newContext({ viewport: { width: largura, height: largura < 500 ? 844 : 800 }, locale: 'pt-PT' }); ctxs.push(c);
          const pg = await c.newPage();
          pg.on('pageerror', e => errosP.push(`${largura}: pageerror ${e.message}`));
          pg.on('console', m => { if (m.type() === 'error' && !/status of 409/.test(m.text())) errosP.push(`${largura}: ${m.text()}`); }); // o 409 da vaga ocupada é provocado
          return pg;
        };
        const semScroll = async (pg, onde) => assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${onde}: scroll horizontal`);
        const avisoP = (pg, re) => pg.waitForFunction(f => { const a = document.getElementById('aviso'); return !a.hidden && new RegExp(f).test(a.textContent); }, re.source, { timeout: 5000 })
          .catch(async () => { throw new Error(`sem o aviso ${re} (à vista: «${await pg.textContent('#aviso')}»)`); });
        const proximas = pg => pg.$$eval('article.consulta .quando', qs => qs.map(q => q.innerText.replace(/\s+/g, ' ')));

        // --- 390 px: primeiro acesso pela ligação do e-mail, e marcar ---
        let pg = await abrir(390);
        await pg.goto(`${base}/portal#definir=${token}`);
        await pg.fill('input[type=password]', PW); await pg.click('button[type=submit]');
        await pg.waitForSelector('h1:has-text("As minhas consultas")');
        assert.ok(!pg.url().includes(token), 'o token ficou no endereço');
        assert.equal((await proximas(pg)).length, 0); assert.ok(await pg.locator('.vazio:has-text("Não tem consultas marcadas")').count(), 'estado vazio das consultas');
        await semScroll(pg, '390 consultas');
        await pg.click('.vazio button:has-text("Marcar consulta")');
        await pg.waitForSelector('.dias button');
        const selS = pg.locator('select').nth(0), selM = pg.locator('select').nth(1), servs = await selS.locator('option').allTextContents();
        assert.ok(servs.length >= 2, 'tratamentos marcáveis');
        await selS.selectOption({ index: 1 }); await pg.waitForSelector('.dias button, .vazio'); // muda de tratamento: os médicos e as vagas acompanham
        await selS.selectOption({ index: 0 });
        if (await selM.locator('option').count() > 1) await selM.selectOption({ index: 1 }); // um médico em concreto (com «Qualquer médico», a hora ocupada de um ainda podia servir com outro)
        await pg.waitForSelector('.dias button');
        // só dias de trabalho e nunca feriados: confere-se com a lista de feriados da própria aplicação
        const diasVistos = await pg.$$eval('.dias button', bs => bs.map(b => b.getAttribute('aria-label')));
        const fer = await page.evaluate(async () => { const a = new Date().getFullYear(); return [...await GET('feriados?ano=' + a), ...await GET('feriados?ano=' + (a + 1))].map(f => f.data); });
        const MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
        for (const f of fer) { const [, mm, dd] = f.split('-').map(Number); assert.ok(!diasVistos.some(d => new RegExp(`, ${dd} de ${MES[mm - 1]}( |$)`).test(d)), `oferece o feriado ${f}`); }
        assert.ok(!diasVistos.some(d => /^domingo/.test(d)), 'oferece domingos');
        await semScroll(pg, '390 marcar');
        await pg.locator('.dias button').nth(1).click();
        const h1 = (await pg.locator('.horas button').nth(1).textContent()).trim(), h2 = (await pg.locator('.horas button').nth(3).textContent()).trim();
        await pg.locator('.horas button').nth(1).click();
        await pg.waitForSelector('button:has-text("Marcar consulta")');
        const cartao = await pg.locator('.consulta:has(button:has-text("Marcar consulta"))').innerText();
        assert.ok(cartao.includes(h1) && /Tratamento/.test(cartao) && /Com\s+\S/.test(cartao) && /Onde/.test(cartao), 'o resumo antes de confirmar');
        // a vaga é ocupada entretanto (a receção marcou outro paciente nesse horário): mensagem, e volta à escolha
        const diaIso = await pg.evaluate(() => { const b = document.querySelector('.dias button[aria-pressed="true"]'); return b.getAttribute('aria-label'); });
        const ocupada = await page.evaluate(async ([rotulo, hora, medNome]) => {
          const MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
          const m = /, (\d+) de (\S+?)(?: de (\d{4}))?$/.exec(rotulo), ano = m[3] ? Number(m[3]) : new Date().getFullYear();
          const dia = `${ano}-${String(MES.indexOf(m[2]) + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
          const med = (await GET('lookups')).medicos.find(x => x.nome === medNome);
          const fim = new Date(new Date(`${dia}T${hora}`).getTime() + 30 * 60e3), p2 = n => String(n).padStart(2, '0');
          const r = await POST('marcacoes', { paciente_id: 2, medico_id: med.id, inicio: `${dia}T${hora}`, fim: `${dia}T${p2(fim.getHours())}:${p2(fim.getMinutes())}`, sem_aviso: true });
          return { id: r.id, dia };
        }, [diaIso, h1, /Com\s+([^\n]+)/.exec(cartao)[1].trim()]);
        await pg.click('button:has-text("Marcar consulta")');
        await avisoP(pg, /já não está disponível/);
        await pg.waitForFunction(() => !document.querySelector('.consulta .b.p.bloco') && document.querySelector('.dias button'), null, { timeout: 4000 })
          .catch(() => { throw new Error('depois da vaga ocupada não voltou à escolha do dia e da hora'); });
        // escolhe outra hora e carrega duas vezes seguidas: fica uma só marcação
        await pg.locator('.dias button').nth(1).click();
        assert.ok(!(await pg.$$eval('.horas button', bs => bs.map(b => b.textContent.trim()))).includes(h1), 'a hora ocupada continua na lista');
        await pg.locator(`.horas button:text-is("${h2}")`).click();
        await pg.locator('button:has-text("Marcar consulta")').dblclick();
        await pg.waitForSelector('h1:has-text("As minhas consultas")');
        await pg.waitForSelector('article.consulta');
        const lista = await proximas(pg);
        assert.equal(lista.length, 1, `consultas na lista: ${lista.join(' | ')}`); assert.ok(lista[0].includes('às ' + h2), `a lista mostra ${lista[0]}, marcou-se ${h2}`);
        await semScroll(pg, '390 lista');
        const minhas = await page.evaluate(async ([pid, dia]) => (await GET(`agenda?de=${dia}&ate=${dia}`)).filter(m => m.paciente_id === pid), [pid, ocupada.dia]);
        assert.equal(minhas.length, 1, 'o duplo clique criou mais do que uma marcação'); assert.ok(minhas[0].portal, 'sem a marca «pelo paciente»'); assert.equal(minhas[0].inicio, `${ocupada.dia}T${h2}`);
        // na agenda interna: a marcação está lá, com a indicação de que foi o paciente a marcar
        await nav('#/agenda/' + ocupada.dia); await page.waitForSelector(`.ev[data-id="${minhas[0].id}"]`, { timeout: 4000 });
        assert.match(await page.getAttribute(`.ev[data-id="${minhas[0].id}"]`, 'aria-label'), /Portalina Direta.*marcada pelo paciente/);
        assert.match(await page.textContent(`.ev[data-id="${minhas[0].id}"]`), /pelo paciente/, 'a marca «pelo paciente» não está à vista na agenda');

        // --- 1280 px: entrar com a palavra-passe, mudar a data e desmarcar ---
        pg = await abrir(1280);
        await pg.goto(`${base}/portal`);
        await pg.fill('input[type=email]', MAIL); await pg.fill('input[type=password]', PW); await pg.click('button[type=submit]');
        await pg.waitForSelector('article.consulta'); await semScroll(pg, '1280 consultas');
        await pg.click('article.consulta button:has-text("Mudar a data")');
        await pg.waitForSelector('h1:has-text("Mudar a data da consulta")'); await pg.waitForSelector('.dias button');
        await semScroll(pg, '1280 mudar');
        await pg.locator('.dias button').nth(2).click();
        const h3 = (await pg.locator('.horas button').nth(2).textContent()).trim();
        await pg.locator('.horas button').nth(2).click();
        await pg.click('button:has-text("Mudar para esta data")');
        await pg.waitForSelector('h1:has-text("As minhas consultas")'); await pg.waitForSelector('article.consulta');
        const mudada = await page.evaluate(async id => { const m = await GET('marcacoes/' + id); return { inicio: m.inicio, cat: m.estado_categoria, rem: m.remarcacoes }; }, minhas[0].id);
        assert.ok(mudada.inicio.endsWith('T' + h3) && mudada.inicio.slice(0, 10) > ocupada.dia && mudada.rem === 1, `a mesma marcação devia ter mudado de data: ${JSON.stringify(mudada)}`);
        assert.equal((await proximas(pg)).length, 1);
        await pg.click('article.consulta button:has-text("Desmarcar")');
        await pg.fill('article.consulta input[type=text] >> nth=0', 'Teste de desmarcação');
        await pg.click('button:has-text("Desmarcar a consulta")');
        await pg.waitForSelector('.vazio:has-text("Não tem consultas marcadas")');
        const fim = await page.evaluate(async id => { const m = await GET('marcacoes/' + id); return [m.estado_categoria, m.desmarcar_motivo]; }, minhas[0].id);
        assert.deepEqual(fim, ['INATIVAS', 'Teste de desmarcação']);
        assert.deepEqual(errosP, [], 'erros na consola da Área do paciente');
        await page.evaluate(id => DEL('marcacoes/' + id), ocupada.id);
        return `390 e 1280 px · ${servs.length} tratamentos · ${diasVistos.length} dias com vagas (sem feriados nem domingos) · ${h1} ocupada → ${h2} → ${h3} → desmarcada`;
      } finally {
        for (const c of ctxs) await c.close().catch(() => {});
        await page.evaluate(c => PUT('config', c), antes).catch(() => {});
        smtp.close();
      }
    });
    // ---------- documentos para assinar (consentimentos) ----------
    await check('Documentos: ficha sem RGPD avisa no cabeçalho e leva ao separador; «Em falta» propõe o pedido', async () => {
      await page.setViewportSize({ width: 1366, height: 768 }); await fecharModais(); await nav('#/paciente/5');
      await page.waitForSelector('#pf-docs .alert:has-text("Sem consentimento RGPD")', { timeout: 3000 });
      await page.click('#pf-docs .alert a'); await page.waitForSelector('#dc-novo', { timeout: 3000 });
      assert.equal(await page.evaluate(() => location.hash), '#/paciente/5/documentos');
      assert.ok(await page.locator('.docs-falta li', { hasText: 'Consentimento RGPD' }).count(), 'o RGPD devia aparecer em falta');
      assert.equal(await page.locator('#dc-novo.primary').count(), 1, 'um botão principal no separador');
      return 'aviso → separador Documentos';
    });
    await check('Documentos: pedir assinatura abre um ecrã de página inteira; sem assinatura não grava; assinado fica imutável (1366 e 390 px)', async () => {
      const det = [];
      for (const [w, hh, ficha] of [[1366, 768, 5], [390, 844, 6]]) {
        await page.setViewportSize({ width: w, height: hh }); await fecharModais(); await nav(`#/paciente/${ficha}/documentos`); await page.waitForSelector('#dc-novo');
        await page.click('#dc-novo'); await page.waitForSelector('.modal select[name=doc]');
        await page.selectOption('.modal select[name=doc]', await page.evaluate(() => [...document.querySelectorAll('.modal select[name=doc] option')].find(o => /RGPD/.test(o.textContent)).value));
        await page.click('.modal footer button.primary'); await page.waitForSelector('.assinar-ecra .ass-tela');
        // o ecrã tapa a aplicação toda: no canto de cima e no de baixo o que se vê é o ecrã de assinatura
        assert.ok(await page.evaluate(() => [[5, 5], [innerWidth - 5, innerHeight - 5], [innerWidth / 2, 40]].every(([x, y]) => document.elementFromPoint(x, y).closest('.assinar-ecra'))), 'a aplicação não devia ficar à vista');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.assinar-ecra').scrollWidth <= innerWidth), `scroll horizontal a ${w} px`);
        assert.match(await page.textContent('.assinar-nota'), /Não é uma assinatura eletrónica qualificada/);
        await page.click('.assinar-acoes button.primary');
        assert.match(await page.textContent('#as-erro'), /Falta a assinatura/);
        const c = page.locator('.assinar-ecra .ass-tela'); await c.scrollIntoViewIfNeeded(); const b = await c.boundingBox();
        await page.mouse.move(b.x + 20, b.y + b.height / 2); await page.mouse.down();
        for (let i = 1; i <= 20; i++) await page.mouse.move(b.x + 20 + i * (b.width - 40) / 20, b.y + b.height / 2 + Math.sin(i / 2) * b.height / 4);
        await page.mouse.up();
        await page.click('.assinar-acoes button.primary'); await page.waitForSelector('.assinar-ecra h1:has-text("Assinado")', { timeout: 4000 });
        await page.click('.assinar-acoes button.primary'); await page.waitForSelector('.assinar-ecra', { state: 'detached' }); await idle();
        const d = await page.evaluate(async id => { const r = await GET('consentimentos?paciente_id=' + id), x = r.docs.find(y => y.tipo === 'rgpd' && y.estado === 'assinado'), v = x && await GET('consentimentos/' + x.id); return { rgpd: r.avisos.rgpd_falta, id: x && x.id, integro: v && v.integro, img: v && v.assinatura.length }; }, ficha);
        assert.ok(d.id && d.integro === true && d.rgpd === false, `devia ficar assinado e o RGPD deixar de faltar: ${JSON.stringify(d)}`);
        assert.ok(d.img > 500 && d.img < 280e3, `imagem da assinatura com ${d.img} caracteres`);
        aceita409 = true;
        const apagar = await page.evaluate(id => fetch('/api/consentimentos/' + id, { method: 'DELETE' }).then(r => r.status), d.id); aceita409 = false;
        assert.equal(apagar, 409, 'um documento assinado não se apaga');
        assert.equal(await page.locator('#pf-docs .alert:has-text("Sem consentimento RGPD")').count(), 0, 'o aviso do cabeçalho devia sair');
        await page.locator('.docs-lista .docs-abrir').first().click(); await page.waitForSelector('.modal .doc-assinaturas img');
        assert.equal(await page.locator('.modal footer button:has-text("Retirar"), .modal footer button:has-text("Eliminar"), .modal footer button:has-text("Editar")').count(), 0, 'assinado: sem editar nem apagar');
        await fecharModais(); det.push(`${w} px: ${Math.round(d.img / 1024)} KB`);
      }
      await page.setViewportSize({ width: 1366, height: 768 });
      return det.join(' · ');
    });
    await check('Documentos: os modelos de fábrica estão assinalados «a rever pela clínica» e abrem com os campos e a estrutura da norma', async () => {
      await fecharModais(); await nav('#/config/documentos'); await page.waitForSelector('#dm-cfg');
      const n = await page.locator('#cf-body table tbody tr').count(), rever = await page.locator('#cf-body .dm-rever').count();
      assert.ok(n >= 7 && rever >= 7, `${n} modelos, ${rever} assinalados`);
      await page.locator('#cf-body table tbody tr', { hasText: 'implante' }).click(); await page.waitForSelector('.modal .dm-texto');
      const t = await page.inputValue('.modal .dm-texto');
      for (const parte of ['{paciente}', '{tratamento}', '# Riscos e complicações possíveis', '# Alternativas', '# Declaração do utente']) assert.ok(t.includes(parte), parte);
      await fecharModais();
      return `${n} modelos`;
    });
    // ---------- telemóvel: barra inferior, folha «Mais», janelas em folha, fichas e filtros (ronda 7) ----------
    {
      const barraDe = pg => pg.evaluate(() => { const b = document.querySelector('#nav-movel'), s = document.querySelector('#side'), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        return { barra: vis(b), lateral: vis(s), itens: [...b.children].map(e => { const r = e.getBoundingClientRect(); return { r: e.dataset.r || e.id, t: e.querySelector('.nm-rot').textContent, w: r.width, h: r.height, fundo: r.bottom, atual: e.getAttribute('aria-current') }; }), vh: innerHeight,
          sobra: Math.max(document.documentElement.scrollWidth - innerWidth, document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth) }; });
      const DEST = { admin: ['inicio', 'agenda', 'pacientes', 'comercial'], rececao: ['inicio', 'agenda', 'pacientes', 'comercial'], ana: ['inicio', 'agenda', 'pacientes', 'proteses'] };
      await check('Telemóvel: a 390 e 360 px há barra inferior (4 destinos do perfil + «Mais», alvos ≥ 44 px, item atual assinalado) e não há menu lateral; no computador é ao contrário', async () => {
        await fecharModais(); const det = [];
        for (const login of ['admin', 'rececao', 'ana']) {
          const s = login === 'admin' ? { pg: page, nav, c: null } : await sessao(login);
          try {
            for (const [w, h] of [[390, 844], [360, 740]]) {
              await s.pg.setViewportSize({ width: w, height: h }); await s.nav('#/agenda'); await s.nav('#/inicio');
              const b = await barraDe(s.pg);
              assert.ok(b.barra, `${login} ${w}: sem barra inferior`); assert.ok(!b.lateral, `${login} ${w}: o menu lateral continua à vista`);
              assert.deepEqual(b.itens.map(i => i.r), [...DEST[login], 'nm-mais'], `${login} ${w}: destinos da barra`);
              for (const i of b.itens) { assert.ok(i.w >= 44 && i.h >= 44, `${login} ${w}: «${i.t}» tem ${Math.round(i.w)}×${Math.round(i.h)} px`); assert.ok(i.fundo <= b.vh + 1, `${login} ${w}: «${i.t}» sai do ecrã`); }
              assert.deepEqual(b.itens.filter(i => i.atual === 'page').map(i => i.r), ['inicio'], `${login} ${w}: item atual`);
              assert.ok(b.sobra <= 0, `${login} ${w}: deslize horizontal`);
            }
            await s.pg.setViewportSize({ width: 1366, height: 768 }); await s.nav('#/inicio');
            const d = await barraDe(s.pg); assert.ok(!d.barra, `${login} 1366: a barra inferior aparece no computador`); assert.ok(d.lateral, `${login} 1366: sem menu lateral`);
            det.push(`${login}: ${DEST[login].join(', ')}`);
          } finally { if (s.c) await s.c.close(); }
        }
        return det.join(' · ');
      });
      await check('Telemóvel: «Mais» abre a folha com o resto do menu pela ordem do menu lateral, prende o foco, fecha com Esc e ao tocar fora, navega e fica assinalado', async () => {
        await fecharModais(); await page.setViewportSize({ width: 390, height: 844 }); await nav('#/inicio');
        const lateral = await page.evaluate(() => [...document.querySelectorAll('#nav > a')].map(a => a.dataset.r));
        assert.equal(await page.locator('#nm-folha').isHidden(), true, 'a folha começa fechada');
        await page.click('#nm-mais'); await page.waitForSelector('#nm-folha .nm-painel');
        await page.evaluate(() => Promise.all(document.querySelector('#nm-folha .nm-painel').getAnimations().map(a => a.finished))); // a folha sobe 24 px ao abrir: mede-se parada
        const f = await page.evaluate(() => ({ itens: [...document.querySelectorAll('#nm-folha .nm-lista > a')].map(a => a.dataset.r), sep: document.querySelectorAll('#nm-folha .nm-sep').length, exp: document.querySelector('#nm-mais').getAttribute('aria-expanded'),
          modal: document.querySelector('#nm-folha .nm-painel').getAttribute('aria-modal'), dentro: !!document.activeElement.closest('#nm-folha'), baixos: [...document.querySelectorAll('#nm-folha a, #nm-folha button')].filter(e => e.getBoundingClientRect().height < 44).length,
          conta: [...document.querySelectorAll('#nm-folha .nm-conta button')].map(b => b.textContent.trim()), fundo: document.querySelector('#nm-folha .nm-painel').getBoundingClientRect().bottom <= innerHeight + 1 }));
        assert.deepEqual(f.itens, lateral.filter(r => !['inicio', 'agenda', 'pacientes', 'comercial'].includes(r)), 'o resto do menu, pela mesma ordem');
        assert.equal(f.sep, 1, 'o separador antes de Configuração'); assert.equal(f.exp, 'true'); assert.equal(f.modal, 'true'); assert.ok(f.dentro, 'o foco não entrou na folha'); assert.equal(f.baixos, 0, 'alvos da folha com menos de 44 px');
        assert.deepEqual(f.conta, ['Novo paciente', 'Acessibilidade', 'Palavra-passe e dois passos', 'Sair']); assert.ok(f.fundo, 'a folha sai do ecrã');
        for (let i = 0; i < 14; i++) { await page.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab'); assert.ok(await page.evaluate(() => !!document.activeElement.closest('#nm-folha')), `o foco saiu da folha ao ${i + 1}.º Tab`); }
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#nm-folha').isHidden(), true, 'Esc não fechou'); assert.equal(await page.evaluate(() => document.activeElement.id), 'nm-mais', 'o foco não voltou ao botão');
        assert.equal(await page.getAttribute('#nm-mais', 'aria-expanded'), 'false');
        await page.click('#nm-mais'); await page.waitForSelector('#nm-folha .nm-painel'); await page.mouse.click(195, 40);
        assert.equal(await page.locator('#nm-folha').isHidden(), true, 'tocar fora não fechou');
        await page.click('#nm-mais'); await page.click('#nm-folha .nm-lista a[data-r="stocks"]'); await idle();
        assert.equal(await page.evaluate(() => location.hash), '#/stocks'); assert.equal(await page.locator('#nm-folha').isHidden(), true, 'a folha ficou aberta depois de navegar');
        assert.ok(await page.evaluate(() => document.querySelector('#nm-mais').classList.contains('active') && !document.querySelector('#nav-movel [aria-current]')), '«Mais» não ficou assinalado');
        await page.click('#nm-mais'); assert.equal(await page.getAttribute('#nm-folha .nm-lista a[data-r="stocks"]', 'aria-current'), 'page');
        // Novo paciente saiu da barra de topo no telemóvel: abre-se daqui
        await page.click('#nm-folha [data-nm="btn-new-pac"]'); await page.waitForSelector(`${modalTopo} input[name=nome]`);
        assert.equal(await page.locator('#nm-folha').isHidden(), true); await fecharModais();
        await page.click('#nav-movel a[data-r="agenda"]'); await idle(); assert.match(await page.evaluate(() => location.hash), /^#\/agenda/);
        assert.equal(await page.getAttribute('#nav-movel a[data-r="agenda"]', 'aria-current'), 'page');
        await page.setViewportSize({ width: 1366, height: 768 });
        return `${f.itens.length} destinos em «Mais»`;
      });
      await check('Telemóvel: nenhum ecrã nem separador da ficha desliza para o lado a 390 e 360 px', async () => {
        await fecharModais(); const maus = []; const rotas = [...ROTAS, '#/tarefas', '#/mensagens', '#/avaliacoes', '#/cheques', '#/stocks/movimentos', '#/stocks/produtos', '#/config/servicos', '#/config/utilizadores', '#/config/mensagens', ...FICHA_TABS.map(t => '#/paciente/1/' + t)];
        for (const [w, h] of [[390, 844], [360, 740]]) {
          await page.setViewportSize({ width: w, height: h });
          for (const r of rotas) {
            await nav(r); await page.evaluate(() => new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f)))); // as fichas das tabelas largas marcam-se no quadro seguinte
            const m = await page.evaluate(() => { const mn = document.querySelector('#main'), vw = innerWidth; const fora = [...document.querySelectorAll('#view *')].find(e => { const q = e.getBoundingClientRect(); return q.width > 0 && q.right > vw + 1 && !e.closest('.cal, .odonto, .tbl-wrap, .tabs, .subnav, .cfg-nav, .mais-menu, .sr-only, [hidden]') && getComputedStyle(e).visibility !== 'hidden' && !['auto', 'scroll', 'hidden'].some(v => { for (let p = e.parentElement; p && p.id !== 'main'; p = p.parentElement) if (getComputedStyle(p).overflowX === v) return true; return false; }); });
              return { sobra: Math.max(document.documentElement.scrollWidth - vw, mn.scrollWidth - mn.clientWidth), fora: fora ? fora.tagName.toLowerCase() + '.' + String(fora.className).slice(0, 30) : '', barra: document.querySelector('#nav-movel').getBoundingClientRect().bottom <= innerHeight + 1 }; });
            if (m.sobra > 0 || m.fora || !m.barra) maus.push(`${w} ${r}: +${m.sobra}px ${m.fora}${m.barra ? '' : ' barra fora do ecrã'}`);
          }
        }
        await page.setViewportSize({ width: 1366, height: 768 });
        assert.deepEqual(maus.slice(0, 6), [], `${maus.length} ecrãs com deslize horizontal`);
        return `${rotas.length} ecrãs × 2 larguras`;
      });
      await check('Telemóvel: a janela é uma folha de ecrã inteiro com título e botões presos; a tabela larga vira fichas com o título da coluna; os filtros recolhem num botão; no computador nada disto muda', async () => {
        await fecharModais(); await page.setViewportSize({ width: 390, height: 844 }); await nav('#/faturacao'); await page.waitForSelector('#fx-body table.t.nm-fichas');
        const t = await page.evaluate(() => { const tb = document.querySelector('#fx-body table.t'), tr = tb.tBodies[0].rows[0], cx = tb.parentElement, f = document.querySelector('.nm-filtros'), b = document.querySelector('.nm-filtros-b');
          return { cabe: cx.scrollWidth <= cx.clientWidth + 1, rot: [...tr.cells].map(td => td.dataset.rot || (td.classList.contains('nm-tit') ? '*' : '')), cab: tb.tHead.getBoundingClientRect().width <= 2, filtrosEscondidos: !f.getClientRects().length, botao: b.getBoundingClientRect().height, exp: b.getAttribute('aria-expanded'), txt: b.textContent }; });
        assert.ok(t.cabe, 'a lista de documentos desliza para o lado'); assert.ok(t.rot.includes('*') && t.rot.includes('Total') && t.rot.includes('Data'), `células sem título: ${t.rot}`); assert.ok(t.cab, 'o cabeçalho da tabela continua a ocupar espaço');
        assert.ok(t.filtrosEscondidos, 'os filtros não recolheram'); assert.ok(t.botao >= 40, 'botão Filtros baixo'); assert.equal(t.exp, 'false'); assert.match(t.txt, /^Filtros\d\d\/\d\d/, 'o botão diz o período escolhido');
        await page.click('.nm-filtros-b'); assert.ok(await page.locator('#fx-de').isVisible() && await page.locator('#fx-tipo').isVisible(), 'os filtros não abriram'); assert.equal(await page.getAttribute('.nm-filtros-b', 'aria-expanded'), 'true');
        await page.selectOption('#fx-tipo', { index: 1 }); await idle(); assert.ok(await page.locator('#fx-body').count(), 'filtrar partiu o ecrã');
        await page.click('#fx-new'); await page.waitForSelector(`${modalTopo} .modal`); await page.click(`${modalTopo} [data-add]`).catch(() => {}); await page.evaluate(() => new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f))));
        const m = await page.evaluate(() => { const md = [...document.querySelectorAll('.modal-bg')].pop(), mo = md.querySelector('.modal'), r = mo.getBoundingClientRect(), h = mo.querySelector('header').getBoundingClientRect(), f = mo.querySelector('footer').getBoundingClientRect(); md.scrollTop = 400;
          const h2 = mo.querySelector('header').getBoundingClientRect(), f2 = mo.querySelector('footer').getBoundingClientRect(), le = mo.querySelector('table.t');
          return { larg: r.width, alt: r.height, vw: innerWidth, vh: innerHeight, cab: h.top, rod: f.bottom, cab2: h2.top, rod2: f2.bottom, linhas: le ? le.parentElement.scrollWidth - le.parentElement.clientWidth : 0, desc: le ? [...le.querySelectorAll('input[name=descricao]')].every(i => i.getBoundingClientRect().width > 200) : true,
            peq: [...mo.querySelectorAll('button, select, input:not([type=checkbox]):not([type=hidden])')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 40).length, zoom: [...mo.querySelectorAll('input:not([type=checkbox]):not([type=hidden]), select, textarea')].filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length }; });
        assert.equal(m.larg, m.vw, 'a janela não ocupa a largura toda'); assert.ok(m.alt >= m.vh, 'a janela não ocupa a altura toda');
        assert.ok(m.cab <= 1 && m.cab2 <= 1, 'o título não fica preso ao topo'); assert.ok(Math.abs(m.rod - m.vh) <= 1 && Math.abs(m.rod2 - m.vh) <= 1, `os botões não ficam presos ao fundo (${m.rod} e ${m.rod2} de ${m.vh})`);
        assert.ok(m.linhas <= 1, 'as linhas do documento deslizam para o lado'); assert.ok(m.desc, 'a descrição da linha fica espremida'); assert.equal(m.peq, 0, 'campos ou botões com menos de 40 px'); assert.equal(m.zoom, 0, 'campos com letra abaixo de 16 px (o iOS amplia a página)');
        await fecharModais();
        // computador: a mesma lista é uma tabela, os filtros estão à vista e a janela é uma caixa
        await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/agenda'); await nav('#/faturacao'); await page.waitForSelector('#fx-body table.t');
        const d = await page.evaluate(() => ({ tabela: getComputedStyle(document.querySelector('#fx-body table.t')).display, filtros: !!document.querySelector('#fx-de').getClientRects().length, botao: [...document.querySelectorAll('.nm-filtros-b, .nm-dica')].some(e => e.getClientRects().length) }));
        assert.equal(d.tabela, 'table'); assert.ok(d.filtros, 'filtros escondidos no computador'); assert.ok(!d.botao, 'botão Filtros ou aviso de deslize visível no computador');
        await page.click('#fx-new'); await page.waitForSelector(`${modalTopo} .modal`);
        assert.ok(await page.evaluate(() => { const r = [...document.querySelectorAll('.modal-bg')].pop().querySelector('.modal').getBoundingClientRect(); return r.width < innerWidth - 100 && r.top > 10; }), 'no computador a janela deixou de ser uma caixa');
        await fecharModais();
        return 'Faturação e Emitir documento a 390 px; tabela e caixa a 1366 px';
      });
      await check('Comercial › Hoje: os motivos têm tons diferentes (alerta, por fazer, à espera, rotina) e nenhum é só cinzento quando pede ação', async () => {
        await fecharModais(); await page.setViewportSize({ width: 1366, height: 768 }); await nav('#/comercial'); await page.waitForSelector('.cm-lista .badge');
        const tons = await page.evaluate(() => { const o = {}; for (const b of document.querySelectorAll('.cm-card .cm-lista .badge')) { const k = b.textContent.replace(/ ·.*$/, '').replace(/\d+ dias?/, 'N dias').trim(); (o[k] = o[k] || new Set()).add(getComputedStyle(b).color + '|' + getComputedStyle(b, '::before').backgroundColor); } return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v]])); });
        const cor = k => { const e = Object.entries(tons).find(([n]) => n.startsWith(k)); assert.ok(e, `não há «${k}» na lista de hoje: ${Object.keys(tons)}`); assert.equal(e[1].length, 1, `«${k}» aparece com tons diferentes`); return e[1][0]; };
        const desm = cor('Pediu para desmarcar'), novo = cor('Novo contacto'), rev = cor('Revisão em atraso'), orc = cor('Orçamento sem resposta');
        assert.equal(new Set([desm, novo, rev, orc]).size, 4, `tons repetidos: ${JSON.stringify({ desm, novo, rev, orc })}`);
        const vermelho = 'rgb(184, 32, 45)'; assert.ok(desm.endsWith(vermelho), 'pediu para desmarcar sem ponto vermelho'); assert.ok(novo.endsWith(vermelho), 'novo contacto sem ponto vermelho (pede ação)');
        return Object.keys(tons).length + ' motivos, ' + new Set(Object.values(tons).flat()).size + ' tons';
      });
    }
    await check('Acessibilidade: aplica-se logo, fica na conta depois de recarregar, a agenda cresce e não transborda; «Repor» volta ao normal', async () => {
      await nav('#/agenda'); await page.waitForSelector('#ag-modes'); await page.waitForSelector('.cal .slot');
      const alt = () => page.$eval('.cal .slot', e => e.getBoundingClientRect().height), antes = await alt();
      await page.click('#btn-aparencia'); await page.locator('.ap-op', { hasText: 'Máximo' }).click(); await page.locator('.ap-op', { hasText: 'Escuro' }).click(); await page.locator('.ap-liga', { hasText: 'negrito' }).click();
      await page.waitForTimeout(900);
      const est = () => page.evaluate(() => { const c = getComputedStyle(document.body), m = document.querySelector('#main'); return { peso: c.fontWeight, fundo: c.backgroundColor, raiz: getComputedStyle(document.documentElement).fontSize, sobra: m.scrollWidth - m.clientWidth }; });
      const esp = { peso: '600', fundo: 'rgb(20, 24, 31)', raiz: '19.5px', sobra: 0 };
      assert.deepEqual(await est(), esp); await page.locator('.modal footer button.primary').click();
      assert.ok(await alt() > antes * 1.4, 'as linhas da agenda não cresceram');
      await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector('.cal .slot'); assert.deepEqual(await est(), esp);
      await page.click('#btn-aparencia'); await page.locator('.modal footer button', { hasText: 'Repor' }).click(); await page.waitForTimeout(700);
      assert.deepEqual(await est(), { peso: '400', fundo: 'rgb(255, 255, 255)', raiz: '13px', sobra: 0 }); await page.locator('.modal footer button.primary').click();
    });
    await check('Robustez: recarregar mantém a rota', async () => {
      await nav('#/paciente/1/perio'); await page.reload(); await page.waitForSelector('#pe-grid', { timeout: 3000 });
      assert.equal(await page.evaluate(() => location.hash), '#/paciente/1/perio');
    });
    await check('Robustez: sem erros na consola nem pageerror', () => { assert.equal(erros.length, 0, `${erros.length}: ${erros.slice(0, 3).join(' | ')}`); return `${todas.length} ecrãs + fluxos`; });
  } finally {
    await browser.close(); proc.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // ---------- tabela ----------
  const linhas = resultados.map(r => {
    const conhecido = !r.ok && CONHECIDOS[r.nome];
    return { estado: r.ok ? (CONHECIDOS[r.nome] ? 'ok (retirar dos conhecidos)' : 'ok') : conhecido ? 'conhecido' : 'FALHA', nome: r.nome, det: r.det };
  });
  const w = Math.max(...linhas.map(l => l.nome.length));
  console.log('\nTestes de usabilidade\n' + '-'.repeat(w + 40));
  for (const l of linhas) console.log(`${l.estado.padEnd(10)} ${l.nome.padEnd(w)}  ${l.det}`);
  const conh = linhas.filter(l => l.estado === 'conhecido');
  if (conh.length) { console.log('\nProblemas conhecidos (não falham a execução):'); for (const l of conh) console.log(`- ${l.nome}: ${CONHECIDOS[l.nome]}`); }
  const falhas = linhas.filter(l => l.estado === 'FALHA').length;
  console.log(`\n${linhas.filter(l => l.estado.startsWith('ok')).length} ok · ${conh.length} conhecidos · ${falhas} falhas`);
  process.exitCode = falhas ? 1 : 0;
}

main().catch(e => { console.error(e); process.exitCode = 1; });
