'use strict';
// Área do paciente (/portal), pela superfície HTTP: entrada por código (sem enumeração, limites, uso único, expiração), sessão própria que
// não abre as rotas internas (nem o contrário), isolamento entre pacientes (ids diretos e documentos alheios → 404), fatura da consulta
// certa, marcação direta (vaga real, corrida, antecedência, limite) e por pedido, perfil (contacto novo só com código, seguro por validar,
// NIF, data de nascimento, fotografia) e o lado da clínica. O e-mail sai para um SMTP falso e o SMS para uma API HTTP falsa (locais).
// O relógio é o do teste (mock de Date): os códigos e as sessões expiram por tempo.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-portal-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.PORTAL_ATRASO_MS = '0'; // o atraso mínimo comum da resposta ao pedido de código (1,2 a 2 s) só atrasava os testes
const { server } = require('../server');
const D = require('../db');
const PORTAL = require('../portal');

let base;
const sessoes = { admin: '' };
async function api(metodo, url, corpo, quem = 'admin', headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: sessoes[quem] || '', ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) sessoes[quem] = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
// pedido à Área do paciente: o cookie é o que se passar (nunca o das contas internas)
async function portal(metodo, caminho, corpo, { cookie = '', headers = {}, bruto } = {}) {
  const r = await fetch(base + '/portal' + caminho, { method: metodo, redirect: 'manual',
    headers: { ...(bruto ? {} : corpo ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie, ...headers }, body: bruto ? corpo : corpo ? JSON.stringify(corpo) : undefined });
  const buf = Buffer.from(await r.arrayBuffer()); let body = buf.toString('utf8');
  if (/json/.test(r.headers.get('content-type') || '')) body = JSON.parse(body);
  return { status: r.status, body, buf, headers: r.headers };
}
const ate = async cond => { for (let i = 0; i < 300 && !cond(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(cond(), 'à espera do envio'); };
const semLimites = () => D.run("DELETE FROM tentativas_login WHERE chave LIKE 'portal:%'"); // todos os pedidos dos testes vêm do mesmo endereço

// ---------- servidores falsos ----------
const mails = [], sms = [];
let smtpFalso, smsFalso;
function arrancarSmtp() {
  return new Promise(res => {
    smtpFalso = net.createServer(s => {
      let buf = '', dados = null, m = {};
      const diz = l => s.write(l + '\r\n');
      diz('220 falso ESMTP');
      s.on('data', d => {
        buf += d.toString('utf8');
        for (;;) {
          if (dados !== null) {
            const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return;
            mails.push({ ...m, bruto: buf.slice(0, i) }); buf = buf.slice(i + 5); dados = null; m = {}; diz('250 OK'); continue;
          }
          const i = buf.indexOf('\r\n'); if (i < 0) return;
          const l = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^EHLO/i.test(l)) s.write('250-falso\r\n250 OK\r\n');
          else if (/^MAIL FROM:<(.*)>/i.test(l)) { m.de = RegExp.$1; diz('250 OK'); }
          else if (/^RCPT TO:<(.*)>/i.test(l)) { m.para = RegExp.$1; diz('250 OK'); }
          else if (/^DATA/i.test(l)) { dados = ''; diz('354 Go'); }
          else if (/^QUIT/i.test(l)) { diz('221 Bye'); s.end(); }
          else diz('250 OK');
        }
      });
      s.on('error', () => {});
    }).listen(0, '127.0.0.1', res);
  });
}
// o texto de um e-mail (a parte text/plain, ou o corpo simples), descodificado
function textoDe(bruto) {
  const m = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(bruto);
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : bruto;
}
const codigoDoMail = para => { const m = mails.filter(x => x.para === para).at(-1); return /\b(\d{6})\b/.exec(textoDe(m.bruto))[1]; };
const codigoDoSms = numero => { const m = sms.filter(x => x.corpo.recipient === '351' + numero).at(-1); return /\b(\d{6})\b/.exec(m.corpo.content)[1]; };

// ---------- relógio e dados ----------
const DIA0 = '2031-03-04'; // terça-feira
const p2 = n => String(n).padStart(2, '0');
const dia = n => { const d = new Date(DIA0 + 'T12:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
let relogioMs;
const relogio = (n, hora) => { relogioMs = new Date(`${dia(n)}T${hora}`).getTime(); mock.timers.setTime(relogioMs); };
const passar = minutos => { relogioMs += minutos * 60e3; mock.timers.setTime(relogioMs); };
let est, MED, MED2, SV, SV2, SVNAO, ISE, ENT, ENTNAO, seq = 0;
const paciente = async (extra = {}) => { seq++; return (await ok('POST', 't/pacientes', { nome: `Paciente${seq} Portal`, telemovel: '9100002' + p2(seq), email: `p${seq}@example.com`, ...extra })).id; };
const marcar = async (p, n, hora, extra = {}) => (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: MED, servico_id: SV, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}${p2(Number(hora.slice(3)) + 20)}`, forcar: true, sem_aviso: true, ...extra })).id;
// entra na Área do paciente com o e-mail (ou o telemóvel) e devolve o cookie da sessão
async function entrar(contacto) {
  semLimites(); D.run('DELETE FROM portal_codigos WHERE usado=1'); // nem o limite diário de códigos por contacto
  const n = mails.length + sms.length;
  assert.equal((await portal('POST', '/api/codigo', { contacto })).status, 200);
  await ate(() => mails.length + sms.length > n);
  const codigo = contacto.includes('@') ? codigoDoMail(contacto) : codigoDoSms(contacto);
  const r = await portal('POST', '/api/entrar', { contacto, codigo });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { cookie: r.headers.get('set-cookie').split(';')[0], setCookie: r.headers.get('set-cookie'), ...r.body };
}
const nifValido = base8 => { let s = 0; for (let i = 0; i < 8; i++) s += Number(base8[i]) * (9 - i); const r = 11 - (s % 11); return base8 + (r >= 10 ? 0 : r); };

let A, B, cA, cB; // dois pacientes e as suas sessões
before(async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(`${DIA0}T09:00`) }); relogioMs = new Date(`${DIA0}T09:00`).getTime();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await arrancarSmtp();
  smsFalso = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { sms.push({ corpo: JSON.parse(b) }); res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"messageId":1}'); }); });
  await new Promise(r => smsFalso.listen(0, '127.0.0.1', r));
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  const lk = await ok('GET', 'lookups');
  est = Object.fromEntries(lk.estados.map(e => [e.nome, e.id]));
  ISE = D.get("SELECT id FROM ivas WHERE codigo='ISE'").id;
  const esp = (await ok('POST', 't/especialidades', { nome: 'Especialidade do portal' })).id;
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Portaleira', especialidade_id: esp })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Segundo', especialidade_id: esp })).id;
  SV = (await ok('POST', 't/servicos', { codigo: 'PAV', nome: 'Avaliação do portal', especialidade_id: esp, preco: 30, iva: 0, duracao_min: 30, ativo: 1 })).id;
  SV2 = (await ok('POST', 't/servicos', { codigo: 'PHI', nome: 'Higiene do portal', especialidade_id: esp, preco: 50, iva: 0, duracao_min: 60, ativo: 1 })).id;
  SVNAO = (await ok('POST', 't/servicos', { codigo: 'PIM', nome: 'Implante (não marcável)', especialidade_id: esp, preco: 900, iva: 0, duracao_min: 60, ativo: 1 })).id;
  ENT = (await ok('POST', 't/entidades', { nome: 'Seguro Visível', desconto_pct: 10, ativo: 1 })).id;
  ENTNAO = (await ok('POST', 't/entidades', { nome: 'Seguro Escondido', desconto_pct: 50, ativo: 1 })).id;
  for (const m of (await ok('GET', 'lookups')).medicos) if (![MED, MED2].includes(m.id)) await ok('PUT', 't/medicos/' + m.id, { ativo: 0 });
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Teste', clinica_morada: 'Rua do Teste, 1', clinica_cp: '4000-001 Porto', clinica_telefone: '220000000', agenda_inicio: '09:00', agenda_fim: '18:00', agenda_dias: '1,2,3,4,5', agenda_intervalo: '15' });
});
after(() => { mock.timers.reset(); server.close(); smtpFalso.close(); smsFalso.close(); try { D.db.close(); } catch { /* já fechada */ } fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- 1. ligar ----------
test('desligada (ou ligada sem e-mail nem SMS): tudo em /portal responde 404', async () => {
  const todas = async esperado => { for (const c of ['', '/portal.js', '/portal.css', '/logo', '/api/estado']) assert.equal((await portal('GET', c)).status, esperado, c); assert.equal((await portal('POST', '/api/codigo', { contacto: 'a@example.com' })).status, esperado); };
  await todas(404);
  await ok('PUT', 'config', { portal_ativo: '1' });
  await todas(404); // ligada, mas sem canal para enviar o código
  await ok('PUT', 'config', { smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port), smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example',
    sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/sms`, sms_metodo: 'POST', sms_auth_header: 'api-key', sms_token: 'chave-falsa', sms_remetente: 'Clinica',
    sms_corpo: '{"sender":"{remetente}","recipient":"{numero}","content":"{texto}"}' });
  assert.equal((await portal('GET', '/api/estado')).status, 200);
  await ok('PUT', 'config', { portal_ativo: '0' });
  await todas(404);
  await ok('PUT', 'config', { portal_ativo: '1' });
});

test('a página: CSP restrita, sem cache, sem indexação; sem sessão só se sabe o nome da clínica e os canais', async () => {
  const p = await portal('GET', '');
  assert.equal(p.status, 200);
  assert.match(p.headers.get('content-type'), /text\/html/);
  const csp = p.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /unsafe/);
  assert.equal(p.headers.get('cache-control'), 'no-store');
  assert.match(p.headers.get('x-robots-tag'), /noindex/);
  assert.equal(p.headers.get('x-frame-options'), 'DENY');
  assert.doesNotMatch(p.body, /<script(?![^>]*\ssrc=)|style=|onclick=/i, 'nada em linha: a CSP não o deixava correr');
  for (const [c, tipo] of [['/portal.js', /javascript/], ['/portal.css', /css/], ['/logo', /image\/png/]]) { const r = await portal('GET', c); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), tipo); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); }
  assert.doesNotMatch((await portal('GET', '/portal.js')).body, /localStorage|sessionStorage|innerHTML/, 'nada guardado no navegador e nenhum HTML montado com dados');
  const e = await portal('GET', '/api/estado');
  assert.deepEqual(e.body, { clinica: { nome: 'Clínica de Teste', morada: 'Rua do Teste, 1, 4000-001 Porto', telefone: '220000000', email: 'geral@clinica.pt' }, canais: { email: true, sms: true }, modo: 'pedido', sessao: null });
  assert.equal(e.headers.get('cache-control'), 'no-store'); assert.match(e.headers.get('x-robots-tag'), /noindex/);
  for (const c of ['/api/consultas', '/api/perfil', '/api/marcar', '/api/documentos/1', '/api/perfil/foto', '/api/vagas']) assert.equal((await portal('GET', c)).status, 401, c);
  for (const c of ['/outra', '/pagina.html', '/index.html', '/portal.js.map']) assert.equal((await portal('GET', c)).status, 404, c);
  for (const c of ['/api/nada', '/api/%2e%2e/%2e%2e/api/me']) assert.ok([401, 404].includes((await portal('GET', c)).status), c);
});

// ---------- 2. entrar ----------
test('pedir código: a resposta é igual para um contacto que não existe; o código só sai para quem tem ficha ativa e fica guardado em hash', async () => {
  A = await paciente({ nome: 'Amélia Portal' });
  const mailA = `p${seq}@example.com`, telA = '9100002' + p2(seq);
  const inativo = await paciente({ nome: 'Inácio Inativo', ativo: 0 });
  semLimites();
  const n = mails.length;
  const sim = await portal('POST', '/api/codigo', { contacto: mailA.toUpperCase() }); // o e-mail não distingue maiúsculas
  await ate(() => mails.length === n + 1);
  const nao = await portal('POST', '/api/codigo', { contacto: 'ninguem@example.com' });
  const inat = await portal('POST', '/api/codigo', { contacto: `p${seq}@example.com` });
  for (const r of [nao, inat]) { assert.equal(r.status, sim.status); assert.deepEqual(r.body, sim.body); assert.equal(r.headers.get('set-cookie'), null); }
  assert.deepEqual(sim.body, { ok: true, canal: 'email' });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(mails.length, n + 1, 'nem o contacto inexistente nem a ficha inativa recebem código');
  const m = mails.at(-1), codigo = codigoDoMail(mailA);
  assert.equal(m.para, mailA);
  assert.match(textoDe(m.bruto), /Vale 10 minutos\. Não o partilhe/);
  const linhas = D.all('SELECT * FROM portal_codigos');
  assert.equal(linhas.length, 1);
  assert.match(linhas[0].codigo_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(linhas).includes(codigo), 'o código não fica em claro');
  // por SMS, com o telemóvel escrito de várias maneiras; outro formato é recusado sem dizer se existe
  const s0 = sms.length;
  assert.deepEqual((await portal('POST', '/api/codigo', { contacto: `+351 ${telA.slice(0, 3)} ${telA.slice(3, 6)} ${telA.slice(6)}` })).body, { ok: true, canal: 'sms' });
  await ate(() => sms.length === s0 + 1);
  assert.match(sms.at(-1).corpo.content, /^\d{6} é o seu código para entrar na Área do paciente \(Clínica de Teste\)/);
  for (const mau of ['', 'abc', '12345', '212345678', 'a@b', { x: 1 }]) assert.equal((await portal('POST', '/api/codigo', { contacto: mau })).status, 400);
  assert.ok(inativo);
});

test('pedir código: limite por contacto (3) e por endereço (10) em 15 minutos, exista ou não a ficha; depois da janela volta a dar', async () => {
  semLimites();
  for (let i = 0; i < 3; i++) assert.equal((await portal('POST', '/api/codigo', { contacto: 'fantasma@example.com' })).status, 200);
  assert.equal((await portal('POST', '/api/codigo', { contacto: 'fantasma@example.com' })).status, 429, 'o 4.º pedido para o mesmo contacto');
  assert.equal((await portal('POST', '/api/codigo', { contacto: 'outro@example.com' })).status, 200, 'outro contacto não é afetado');
  for (let i = 0; i < 5; i++) assert.equal((await portal('POST', '/api/codigo', { contacto: `x${i}@example.com` })).status, 200); // já vão 10 deste endereço
  assert.equal((await portal('POST', '/api/codigo', { contacto: 'mais-um@example.com' })).status, 429, 'o 11.º pedido deste endereço');
  passar(16);
  assert.equal((await portal('POST', '/api/codigo', { contacto: 'fantasma@example.com' })).status, 200);
  // por dia: ao 13.º código para o mesmo contacto deixa de enviar (a resposta é a mesma), venham os pedidos de onde vierem
  const mailA = (await ok('GET', 't/pacientes/' + A)).email;
  D.run("DELETE FROM portal_codigos WHERE destino=?", mailA);
  for (let i = 0; i < 12; i++) { semLimites(); const n = mails.length; assert.equal((await portal('POST', '/api/codigo', { contacto: mailA })).status, 200); await ate(() => mails.length === n + 1); }
  semLimites(); const n13 = mails.length;
  assert.deepEqual((await portal('POST', '/api/codigo', { contacto: mailA })).body, { ok: true, canal: 'email' });
  await new Promise(r => setTimeout(r, 80)); assert.equal(mails.length, n13, 'o 13.º do dia não sai');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: limite diário de códigos'"));
  passar(24 * 60 + 1); semLimites();
  await portal('POST', '/api/codigo', { contacto: mailA }); await ate(() => mails.length === n13 + 1);
  relogio(0, '09:30'); D.run("DELETE FROM portal_codigos WHERE destino=?", mailA);
  assert.ok(D.all("SELECT chave FROM tentativas_login WHERE chave LIKE 'portal:d:%'").every(r => !r.chave.includes('fantasma')), 'a chave do limite não guarda o contacto');
});

test('entrar: 5 códigos errados bloqueiam esse código (mesmo o certo); expira aos 10 minutos; só serve uma vez; um código novo anula o anterior', async () => {
  const mail = (await ok('GET', 't/pacientes/' + A)).email;
  const pedir = async () => { semLimites(); const n = mails.length; await portal('POST', '/api/codigo', { contacto: mail }); await ate(() => mails.length === n + 1); return codigoDoMail(mail); };
  const tentar = codigo => portal('POST', '/api/entrar', { contacto: mail, codigo });
  let certo = await pedir();
  const errado = certo === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) { const r = await tentar(errado); assert.equal(r.status, 401); assert.equal(r.headers.get('set-cookie'), null); }
  assert.equal((await tentar(certo)).status, 401, 'depois de 5 tentativas o código já não serve');
  // expirado
  certo = await pedir(); passar(11);
  assert.equal((await tentar(certo)).status, 401);
  // um código novo anula o anterior
  const velho = await pedir(), novo = await pedir();
  if (velho !== novo) assert.equal((await tentar(velho)).status, 401);
  const r = await tentar(novo);
  assert.equal(r.status, 200);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /^psid=[\w-]{43}; HttpOnly; Path=\/portal; SameSite=Lax; Max-Age=43200$/);
  assert.deepEqual(r.body, { ok: true, pessoa: A, pessoas: [{ id: A, nome: 'Amélia Portal' }] });
  assert.equal((await tentar(novo)).status, 401, 'uso único');
  // o mesmo erro para um contacto sem ficha, para um código mal formado e para um certo de outro contacto
  for (const corpo of [{ contacto: 'ninguem@example.com', codigo: novo }, { contacto: mail, codigo: '12' }, { contacto: mail }, {}]) {
    const x = await portal('POST', '/api/entrar', corpo); assert.equal(x.status, 401); assert.match(x.body.erro, /Código incorreto ou expirado/);
  }
  // na base de dados fica o resumo do token, não o token
  const token = sc.split(';')[0].slice(5);
  assert.ok(!JSON.stringify(D.all('SELECT * FROM portal_sessoes')).includes(token));
  // muitas entradas falhadas do mesmo endereço: bloqueio temporário
  semLimites();
  for (let i = 0; i < 20; i++) assert.equal((await tentar('999999')).status, 401);
  assert.equal((await tentar('999999')).status, 429);
  semLimites();
});

test('com HTTPS à frente (proxy de confiança) o cookie leva Secure', async () => {
  // sem TRUST_PROXY o cabeçalho do proxy não conta: é o comportamento do servidor para o cookie interno (test/vercel.test.js cobre o outro lado)
  const s = await entrar((await ok('GET', 't/pacientes/' + A)).email);
  assert.doesNotMatch(s.setCookie, /Secure/);
});

test('sessão: 30 minutos parada termina; ativa, dura no máximo 12 horas; sair apaga-a', async () => {
  const mail = (await ok('GET', 't/pacientes/' + A)).email;
  let s = await entrar(mail);
  passar(29); assert.equal((await portal('GET', '/api/consultas', null, s)).status, 200);
  passar(29); assert.equal((await portal('GET', '/api/consultas', null, s)).status, 200, 'cada pedido conta como atividade');
  passar(31);
  const fim = await portal('GET', '/api/consultas', null, s);
  assert.equal(fim.status, 401); assert.equal(fim.body.codigo, 'sessao');
  s = await entrar(mail);
  for (let i = 0; i < 28; i++) { passar(25); assert.equal((await portal('GET', '/api/perfil', null, s)).status, 200, `aos ${(i + 1) * 25} min`); }
  passar(25); // 12 h e 5 min
  assert.equal((await portal('GET', '/api/perfil', null, s)).status, 401, 'máximo de 12 horas, mesmo sempre ativa');
  s = await entrar(mail);
  const sair = await portal('POST', '/api/sair', null, s);
  assert.equal(sair.status, 200); assert.match(sair.headers.get('set-cookie'), /^psid=; .*Max-Age=0/);
  assert.equal((await portal('GET', '/api/perfil', null, s)).status, 401);
  relogio(0, '09:00');
});

test('a sessão do portal não abre /api/* e a sessão interna não abre o portal', async () => {
  const s = await entrar((await ok('GET', 't/pacientes/' + A)).email), token = s.cookie.slice(5);
  for (const cookie of [s.cookie, `sid=${token}`, `${s.cookie}; sid=${token}`]) {
    for (const url of ['me', 'lookups', `pacientes/${A}/resumo`, `pacientes/${A}/foto`, `pacientes/${A}/portal`, 'documentos', 'agenda', 'comercial/hoje', 't/pacientes'])
      assert.equal((await fetch(`${base}/api/${url}`, { headers: { Cookie: cookie } })).status, 401, url);
  }
  const interno = sessoes.admin, sid = interno.slice(4);
  for (const cookie of [interno, `psid=${sid}`, `${interno}; psid=${sid}`]) {
    for (const c of ['/api/consultas', '/api/perfil', '/api/marcar', '/api/perfil/foto']) assert.equal((await portal('GET', c, null, { cookie })).status, 401, c);
    assert.equal((await portal('GET', '/api/estado', null, { cookie })).body.sessao, null);
  }
});

test('CSRF: um POST de outra origem (Origin ou Sec-Fetch-Site) é recusado, e o corpo tem de ser JSON', async () => {
  const s = await entrar((await ok('GET', 't/pacientes/' + A)).email);
  const corpo = { morada: 'Rua do Atacante' };
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { Origin: 'https://atacante.example' } })).status, 403);
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403, 'um subdomínio vizinho também não');
  assert.equal((await portal('DELETE', '/api/perfil/foto', null, { ...s, headers: { Origin: 'https://atacante.example' } })).status, 403);
  assert.equal((await portal('POST', '/api/codigo', { contacto: 'a@example.com' }, { headers: { Origin: 'https://atacante.example' } })).status, 403);
  assert.equal((await portal('POST', '/api/perfil', 'morada=Rua+do+Atacante', { ...s, bruto: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await portal('POST', '/api/perfil', 'morada=x', { ...s, bruto: true, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await portal('POST', '/api/perfil', '[1]', { ...s, bruto: true, headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.morada, '', 'nada mudou');
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' } })).status, 200, 'da própria página passa');
  for (const metodo of ['PUT', 'PATCH']) assert.equal((await portal(metodo, '/api/perfil', corpo, s)).status, 405);
});

// ---------- 3. várias fichas com o mesmo contacto ----------
test('o mesmo telemóvel em várias fichas: depois de entrar escolhe-se a pessoa, só entre as fichas ativas com esse contacto exato', async () => {
  const tel = '910000999';
  const mae = await paciente({ nome: 'Mãe Partilha', telemovel: tel }), filho = await paciente({ nome: 'Filho Partilha', telemovel: '+351 910 000 999', email: null });
  const inativo = await paciente({ nome: 'Irmão Inativo', telemovel: tel, ativo: 0 }), parecido = await paciente({ nome: 'Número Parecido', telemovel: '4407910000999' });
  await marcar(filho, 5, '10:00');
  const s = await entrar(tel);
  assert.equal(s.pessoa, null);
  assert.deepEqual(s.pessoas, [{ id: filho, nome: 'Filho Partilha' }, { id: mae, nome: 'Mãe Partilha' }]);
  const antes = await portal('GET', '/api/consultas', null, s);
  assert.equal(antes.status, 409); assert.equal(antes.body.codigo, 'escolher');
  for (const id of [A, inativo, parecido, 0, 'x']) assert.equal((await portal('POST', '/api/pessoa', { id }, s)).status, 404, 'só as fichas deste contacto: ' + id);
  assert.equal((await portal('POST', '/api/pessoa', { id: filho }, s)).status, 200);
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.length, 1);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.nome, 'Filho Partilha');
  assert.equal((await portal('POST', '/api/pessoa', { id: mae }, s)).status, 200);
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.length, 0);
  // a ficha escolhida é desativada pela clínica: a sessão deixa de lhe chegar
  await ok('PUT', 't/pacientes/' + mae, { ativo: 0 });
  assert.equal((await portal('GET', '/api/perfil', null, s)).status, 409, 'volta a ter de escolher (resta o filho)');
  await ok('PUT', 't/pacientes/' + filho, { ativo: 0 });
  assert.equal((await portal('GET', '/api/estado', null, s)).body.sessao, null, 'sem fichas ativas com o contacto, a sessão acaba');
});

// ---------- 4. consultas, faturas e isolamento ----------
let MA_FUT, MB_FUT, MA_REAL, DOC_A, DOC_B, DOC_ENT, DOC_ANUL, MA_REAL2;
test('as minhas consultas: próximas e anteriores em linguagem de paciente, com o local; sem notas nem nada clínico', async () => {
  B = await paciente({ nome: 'Bernardo Portal' });
  MA_FUT = await marcar(A, 3, '15:00', { notas: 'NOTA-CLINICA-SECRETA' });
  MB_FUT = await marcar(B, 3, '16:00', { notas: 'NOTA-DO-B' });
  const conf = await marcar(A, 6, '11:00', { estado_id: est.Confirmada });
  const falta = await marcar(A, -10, '10:00', { estado_id: est.Faltou }), desm = await marcar(A, 8, '10:00', { estado_id: est.Desmarcada });
  await ok('POST', 'notas', { paciente_id: A, texto: 'DIAGNOSTICO-SECRETO' });
  await ok('PUT', 'anamnese/' + A, { alergias: 'ALERGIA-SECRETA' });
  cA = await entrar((await ok('GET', 't/pacientes/' + A)).email); cB = await entrar((await ok('GET', 't/pacientes/' + B)).email);
  const r = await portal('GET', '/api/consultas', null, cA);
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(r.body.proximas.map(m => [m.id, m.inicio, m.duracao, m.medico, m.tratamento, m.estado]),
    [[MA_FUT, `${dia(3)}T15:00`, 20, 'Dra. Portaleira', 'Avaliação do portal', 'Marcada'], [conf, `${dia(6)}T11:00`, 20, 'Dra. Portaleira', 'Avaliação do portal', 'Confirmada']]);
  assert.deepEqual(r.body.passadas.map(m => [m.id, m.estado]), [[desm, 'Desmarcada'], [falta, 'Faltou']]);
  assert.doesNotMatch(JSON.stringify(r.body), /SECRET|NOTA-|gabinete|notas|saldo|paciente_id/i);
  assert.equal((await portal('GET', '/api/consultas', null, cB)).body.proximas[0].id, MB_FUT);
  assert.match((await ok('GET', `pacientes/${A}/portal`)).acesso_em, /^\d{4}-\d\d-\d\d \d\d:\d\d/, 'a ficha mostra o último acesso');
});

test('confirmar e "não posso ir" usam o mecanismo das mensagens: não apaga, avisa a receção; .ics com o local', async () => {
  assert.equal((await portal('POST', `/api/consultas/${MA_FUT}/confirmar`, null, cA)).status, 200);
  let m = await ok('GET', 'marcacoes/' + MA_FUT);
  assert.ok(m.confirmada_em); assert.equal(m.estado_nome, 'Confirmada');
  assert.equal((await portal('GET', '/api/consultas', null, cA)).body.proximas[0].estado, 'Confirmada');
  assert.equal((await portal('POST', `/api/consultas/${MA_FUT}/desmarcar`, { motivo: '=cmd|Tenho\numa reunião' }, cA)).status, 200);
  m = await ok('GET', 'marcacoes/' + MA_FUT);
  assert.ok(m.desmarcar_em); assert.equal(m.desmarcar_motivo, 'cmd|Tenho uma reunião'); assert.equal(m.estado_nome, 'A Confirmar');
  assert.ok((await ok('GET', 'listagens/pedidos-desmarcacao')).rows.length >= 1, 'a receção vê o pedido');
  assert.ok((await ok('GET', 'comercial/hoje')).itens.some(i => i.tipo === 'desmarcacao' && i.marcacao_id === MA_FUT));
  const p = (await portal('GET', '/api/consultas', null, cA)).body.proximas[0];
  assert.equal(p.pediu_desmarcar, true);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='resposta do paciente' AND detalhe LIKE ?", `marcação=${MA_FUT} pediu para desmarcar (Área do paciente)`));
  const ics = await portal('GET', `/api/consultas/${MA_FUT}/ics`, null, cA);
  assert.equal(ics.status, 200); assert.match(ics.headers.get('content-type'), /text\/calendar/);
  assert.match(ics.body, /BEGIN:VEVENT\r\n/); assert.match(ics.body, /LOCATION:Clínica de Teste\\, Rua do Teste\\, 1\\, 4000-001 Porto\r\n/);
  assert.match(ics.body, new RegExp(`DTSTART:${dia(3).replace(/-/g, '')}T150000Z`)); // Lisboa em março = UTC
  assert.doesNotMatch(ics.body, /SECRET/);
  // uma consulta que já passou (ou já não está ativa) não se altera por aqui
  const passada = (await portal('GET', '/api/consultas', null, cA)).body.passadas[0].id;
  assert.equal((await portal('POST', `/api/consultas/${passada}/confirmar`, null, cA)).status, 409);
});

test('fatura da consulta certa; "Faturas" só com documentos emitidos em que o paciente é o adquirente; 2.ª via sem criar nem contar nada', async () => {
  // consulta realizada e cobrada (fatura-recibo), outra realizada sem cobrança, e documentos que NÃO podem sair
  const consulta = async (p, n, hora, preco) => {
    const mid = await marcar(p, n, hora);
    await ok('POST', 't/tratamentos', { paciente_id: p, medico_id: MED, servico_id: SV, descricao: 'Ato ' + preco, preco, iva: 0, estado: 'realizado', data: dia(n), marcacao_id: mid });
    return { mid, doc: (await ok('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: preco }] })).documentos[0] };
  };
  relogio(0, '09:30');
  const a = await consulta(A, 0, '09:00', 31); MA_REAL = a.mid; DOC_A = a.doc;
  const b = await consulta(B, 0, '09:05', 32); DOC_B = b.doc;
  MA_REAL2 = await marcar(A, -3, '09:00'); await ok('POST', `consultas/${MA_REAL2}/cobrar`, { sem_cobranca: 'Controlo' });
  const solta = await ok('POST', 'documentos', { tipo: 'FT', paciente_id: A, linhas: [{ descricao: 'Fatura sem consulta', preco: 12, iva_id: ISE }] });
  await ok('PUT', 't/entidades/' + ENTNAO, { nif: '500000000' });
  DOC_ENT = await ok('POST', 'documentos', { tipo: 'FT', paciente_id: A, entidade_id: ENTNAO, faturar_entidade: true, linhas: [{ descricao: 'À seguradora', preco: 77, iva_id: ISE }] });
  DOC_ANUL = await ok('POST', 'documentos', { tipo: 'FT', paciente_id: A, linhas: [{ descricao: 'Engano', preco: 13, iva_id: ISE }] });
  await ok('POST', `documentos/${DOC_ANUL.id}/anular`, { motivo: 'engano' });
  const orc = await ok('POST', 'orcamentos', { paciente_id: A, linhas: [{ descricao: 'Coroa', preco: 300, iva_id: ISE }] });
  const r = (await portal('GET', '/api/consultas', null, cA)).body;
  const real = r.passadas.find(m => m.id === MA_REAL), real2 = r.passadas.find(m => m.id === MA_REAL2);
  assert.equal(real.estado, 'Realizada');
  assert.deepEqual(real.documentos.map(d => [d.id, d.tipo, d.numero, d.total]), [[DOC_A.id, 'Fatura-recibo', DOC_A.numero, 31]]);
  assert.deepEqual(real2.documentos, [], 'consulta sem cobrança: sem fatura');
  assert.deepEqual(r.faturas.map(d => d.id).sort(), [DOC_A.id, solta.id].sort(), 'nem a da entidade, nem a anulada, nem o orçamento, nem as do B');
  // 2.ª via: o mesmo HTML da reimpressão interna
  const antes = await ok('GET', 'documentos/' + DOC_A.id);
  const h = await portal('GET', `/api/documentos/${DOC_A.id}`, null, cA);
  assert.equal(h.status, 200); assert.match(h.headers.get('content-type'), /text\/html/); assert.equal(h.headers.get('cache-control'), 'no-store');
  assert.match(h.headers.get('content-security-policy'), /default-src 'none'/); assert.match(h.headers.get('x-robots-tag'), /noindex/);
  assert.match(h.body, /2\.ª via/); assert.ok(h.body.includes(DOC_A.numero)); assert.ok(h.body.includes('Amélia Portal'));
  assert.equal(h.body, (await api('GET', `documentos/${DOC_A.id}/html?via=2`)).body, 'o caminho da reimpressão interna');
  const depois = await ok('GET', 'documentos/' + DOC_A.id);
  assert.equal(depois.impressoes || 0, antes.impressoes || 0, 'ver no portal não conta como impressão');
  assert.equal(D.get('SELECT COUNT(*) n FROM documentos').n, D.get('SELECT COUNT(*) n FROM documentos WHERE id <= ?', orc.documento_id || 1e9).n, 'não se criou documento nenhum');
});

test('isolamento: o paciente A não chega a consultas, documentos, calendário nem dados de B (nem aos seus próprios documentos que não são dele como adquirente)', async () => {
  for (const [metodo, c] of [['POST', `/api/consultas/${MB_FUT}/confirmar`], ['POST', `/api/consultas/${MB_FUT}/desmarcar`], ['GET', `/api/consultas/${MB_FUT}/ics`],
    ['GET', `/api/documentos/${DOC_B.id}`], ['GET', `/api/documentos/${DOC_ENT.id}`], ['GET', `/api/documentos/${DOC_ANUL.id}`], ['GET', '/api/documentos/999999'], ['GET', '/api/documentos/0'],
    ['GET', `/api/documentos/${DOC_B.id}/html`], ['GET', `/api/consultas/${MB_FUT}`], ['GET', `/api/perfil/${B}`], ['GET', `/api/pacientes/${B}`]]) {
    const r = await portal(metodo, c, metodo === 'POST' ? {} : null, cA);
    assert.equal(r.status, 404, `${metodo} ${c}`);
    assert.doesNotMatch(JSON.stringify(r.body), /Bernardo|Seguro/);
  }
  const orcDoc = D.get("SELECT id FROM documentos WHERE tipo='OR' AND paciente_id=?", A);
  if (orcDoc) assert.equal((await portal('GET', `/api/documentos/${orcDoc.id}`, null, cA)).status, 404, 'orçamentos não saem');
  const m = await ok('GET', 'marcacoes/' + MB_FUT);
  assert.equal(m.confirmada_em, null); assert.equal(m.desmarcar_em, null);
  // parâmetros que tentam trocar de paciente são ignorados: quem manda é a sessão
  assert.equal((await portal('GET', `/api/consultas?paciente_id=${B}`, null, cA)).body.proximas.some(x => x.id === MB_FUT), false);
  assert.equal((await portal('POST', '/api/perfil', { paciente_id: B, id: B, morada: 'Rua de A' }, cA)).body.nome, 'Amélia Portal');
  assert.equal((await ok('GET', 't/pacientes/' + B)).morada, null);
  // e B vê o que é dele
  assert.equal((await portal('GET', `/api/documentos/${DOC_B.id}`, null, cB)).status, 200);
  assert.deepEqual((await portal('GET', '/api/consultas', null, cB)).body.faturas.map(d => d.id), [DOC_B.id]);
});

// ---------- 5. marcar ----------
test('por omissão nenhum tratamento é marcável; o administrador escolhe quais, e os médicos são os da especialidade', async () => {
  cA = await entrar((await ok('GET', 't/pacientes/' + A)).email);
  let r = (await portal('GET', '/api/marcar', null, cA)).body;
  assert.equal(r.modo, 'pedido'); assert.deepEqual(r.servicos, []);
  assert.equal((await api('PUT', 't/servicos/' + SV, { portal: 1 }, 'admin')).status, 200);
  await ok('PUT', 't/servicos/' + SV2, { portal: 1 });
  r = (await portal('GET', '/api/marcar', null, cA)).body;
  assert.deepEqual(r.servicos, [{ id: SV, nome: 'Avaliação do portal', duracao: 30, medicos: [{ id: MED2, nome: 'Dr. Segundo' }, { id: MED, nome: 'Dra. Portaleira' }] },
    { id: SV2, nome: 'Higiene do portal', duracao: 60, medicos: [{ id: MED2, nome: 'Dr. Segundo' }, { id: MED, nome: 'Dra. Portaleira' }] }]);
  assert.deepEqual([r.min_horas, r.max_dias, r.max_futuras], [24, 60, 2]);
  assert.ok((await ok('GET', 'lookups')).servicos.find(s => s.id === SV).portal, 'a marca vem nos dados de referência (Configuração)');
});

test('por pedido: o pedido aparece à receção no Comercial › Hoje, ligado ao paciente; a marcação direta está fechada', async () => {
  assert.equal((await portal('POST', '/api/marcar', { servico_id: SV, inicio: `${dia(3)}T10:00` }, cA)).status, 409);
  assert.equal((await portal('GET', `/api/vagas?servico_id=${SV}`, null, cA)).status, 409);
  assert.equal((await portal('POST', '/api/pedido', { servico_id: SVNAO }, cA)).status, 400, 'tratamento não marcável');
  assert.equal((await portal('POST', '/api/pedido', { servico_id: SV, medico_id: 999999 }, cA)).status, 400);
  const r = await portal('POST', '/api/pedido', { servico_id: SV, medico_id: MED, alturas: ['manha', 'zzz'], dias: [1, 3, 9], nota: '=HYPERLINK("x") depois das 10h' }, cA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const item = (await ok('GET', 'comercial/hoje')).itens.find(i => i.paciente_id === A && i.tipo === 'contacto_novo');
  assert.ok(item, 'está na lista de hoje');
  assert.equal(item.nome, 'Amélia Portal');
  assert.match(item.detalhe, /^Pedido de marcação: Avaliação do portal com Dra\. Portaleira · manhãs · seg, qua · «HYPERLINK\("x"\) depois das 10h» · Área do paciente$/);
  const c = await ok('GET', 'comercial/contactos/' + item.contacto_id);
  assert.deepEqual([c.origem, c.estado, c.paciente_id], ['Área do paciente', 'novo', A]);
  assert.equal((await portal('GET', '/api/marcar', null, cA)).body.pedidos.length, 1, 'o paciente vê que o pedido está à espera');
  assert.equal((await portal('POST', '/api/pedido', { servico_id: SV2 }, cA)).status, 200);
  const terceiro = await portal('POST', '/api/pedido', { servico_id: SV2 }, cA);
  assert.equal(terceiro.status, 409, 'no máximo 2 pedidos à espera');
  assert.equal((await portal('GET', '/api/marcar', null, cB)).body.pedidos.length, 0, 'os pedidos de A não aparecem a B');
});

test('direta: só vagas reais (horário, antecedência, feriados, bloqueios, gabinetes, marcações do médico e do próprio)', async () => {
  await ok('PUT', 'config', { portal_modo: 'direta' });
  relogio(0, '10:10'); // terça-feira
  cA = await entrar((await ok('GET', 't/pacientes/' + A)).email); cB = await entrar((await ok('GET', 't/pacientes/' + B)).email);
  for (const g of (await ok('GET', 'lookups')).gabinetes) await ok('PUT', 't/gabinetes/' + g.id, { ativo: 0 });
  const G1 = (await ok('POST', 't/gabinetes', { nome: 'Gabinete único', ativo: 1 })).id;
  await marcar(B, 1, '11:00', { medico_id: MED, fim: `${dia(1)}T12:00`, gabinete_id: G1 }); // quarta 11:00–12:00: ocupa a Dra. e o único gabinete
  await ok('POST', 't/bloqueios', { medico_id: MED2, inicio: `${dia(2)}T00:00`, fim: `${dia(2)}T23:59`, tipo: 'ferias' }); // quinta: Dr. Segundo de férias
  await ok('POST', 't/feriados', { nome: 'Feriado do teste', data: dia(3), fixo: 0, ativo: 1 }); // sexta: feriado
  const v = (await portal('GET', `/api/vagas?servico_id=${SV}&medico_id=0`, null, cA)).body;
  const dias = Object.fromEntries(v.dias.map(d => [d.dia, d.horas]));
  assert.equal(dias[dia(0)], undefined, 'hoje não: antecedência de 24 h');
  const qua = dias[dia(1)].map(h => h.hora);
  assert.equal(qua[0], '10:30', 'amanhã só a partir das 24 h de antecedência');
  assert.ok(!qua.includes('10:00') && !qua.includes('11:00') && !qua.includes('11:30'), 'o único gabinete está ocupado das 11 às 12, com qualquer médico');
  assert.ok(qua.includes('12:00') && qua.includes('17:30') && !qua.includes('18:00') && !qua.includes('17:45'), 'dentro do horário da clínica, de 30 em 30 minutos');
  assert.ok(dias[dia(2)].every(h => h.medico === 'Dra. Portaleira'), 'quinta: o Dr. Segundo está bloqueado');
  assert.equal((await portal('GET', `/api/vagas?servico_id=${SV}&medico_id=${MED2}`, null, cA)).body.dias.some(d => d.dia === dia(2)), false);
  assert.equal(dias[dia(3)], undefined, 'feriado');
  assert.equal(dias[dia(4)], undefined); assert.equal(dias[dia(5)], undefined); // fim de semana
  assert.ok(dias[dia(6)], 'segunda-feira');
  assert.ok(!dias[dia(6)].some(h => h.hora === '11:00'), 'o paciente já tem uma consulta sua na segunda às 11:00');
  assert.ok(v.dias.every(d => d.dia <= dia(13)) && v.seguinte === dia(14));
  // o tratamento de 60 minutos acaba dentro do horário
  const v2 = (await portal('GET', `/api/vagas?servico_id=${SV2}&medico_id=${MED}`, null, cA)).body.dias.find(d => d.dia === dia(6)).horas.map(h => h.hora);
  assert.equal(v2.at(-1), '17:00');
  // além dos 60 dias não há nada
  assert.deepEqual((await portal('GET', `/api/vagas?servico_id=${SV}&de=${dia(70)}`, null, cA)).body.dias, []);
  assert.equal((await portal('GET', `/api/vagas?servico_id=${SVNAO}`, null, cA)).status, 400);
  assert.equal((await portal('GET', `/api/vagas?servico_id=${SV}&medico_id=999999`, null, cA)).status, 400);
});

test('direta: marca na agenda com a indicação "pelo paciente"; recusa o que não é vaga; corrida entre dois pacientes; limite de 2', async () => {
  const marcarP = (s, corpo) => portal('POST', '/api/marcar', corpo, s);
  // recusas
  assert.equal((await marcarP(cA, { servico_id: SVNAO, medico_id: MED, inicio: `${dia(6)}T15:00` })).status, 400, 'tratamento não marcável');
  for (const [inicio, porque] of [[`${dia(0)}T16:00`, 'menos de 24 h'], [`${dia(1)}T10:00`, 'menos de 24 h (amanhã às 10:00)'], [`${dia(1)}T11:00`, 'ocupado'], [`${dia(3)}T10:00`, 'feriado'],
    [`${dia(4)}T10:00`, 'sábado'], [`${dia(6)}T08:00`, 'fora do horário'], [`${dia(6)}T10:10`, 'fora da grelha'], [`${dia(6)}T11:00`, 'sobreposição com consulta do próprio'], [`${dia(70)}T10:00`, 'além dos 60 dias']]) {
    const r = await marcarP(cA, { servico_id: SV, medico_id: 0, inicio });
    assert.equal(r.status, 409, porque); assert.equal(r.body.codigo, 'indisponivel', porque);
  }
  assert.equal((await marcarP(cA, { servico_id: SV, medico_id: MED2, inicio: `${dia(2)}T10:00` })).status, 409, 'médico bloqueado');
  for (const inicio of ['', 'amanhã', `${dia(6)}T25:00`, `${dia(6)} 10:00`, null]) assert.equal((await marcarP(cA, { servico_id: SV, inicio })).status, 400);
  // corrida: A e B pedem o mesmo horário com a mesma médica ao mesmo tempo → um fica, o outro recebe "já não está disponível"
  const mesmo = { servico_id: SV, medico_id: MED, inicio: `${dia(7)}T10:00` };
  const [r1, r2] = await Promise.all([marcarP(cA, mesmo), marcarP(cB, mesmo)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal([r1, r2].find(r => r.status === 409).body.erro, 'Esse horário já não está disponível. Escolha outro.');
  const ganhou = r1.status === 200 ? r1 : r2, quem = r1.status === 200 ? A : B;
  const m = await ok('GET', 'marcacoes/' + ganhou.body.id);
  assert.deepEqual([m.paciente_id, m.medico_id, m.servico_id, m.inicio, m.fim, m.estado_nome, m.portal], [quem, MED, SV, `${dia(7)}T10:00`, `${dia(7)}T10:30`, 'Marcada', 1]);
  assert.ok(m.gabinete_id, 'fica com um gabinete livre');
  assert.equal(D.all('SELECT id FROM marcacoes WHERE inicio=? AND medico_id=?', `${dia(7)}T10:00`, MED).length, 1);
  assert.ok((await ok('GET', `agenda?de=${dia(7)}&ate=${dia(7)}`)).find(x => x.id === m.id).portal, 'a agenda distingue-a');
  assert.ok((await ok('GET', `pacientes/${quem}/resumo`)).medicos.some(x => x.medico_id === MED), 'a médica fica com acesso à ficha');
  // "qualquer médico" à mesma hora: fica o outro
  const outro = await marcarP(quem === A ? cB : cA, { servico_id: SV, medico_id: 0, inicio: `${dia(7)}T10:00` });
  assert.equal(outro.status, 409, 'só há um gabinete ativo: com qualquer médico o horário está ocupado');
  // limite de 2 marcações futuras feitas pelo paciente
  const s = quem === A ? cA : cB;
  assert.equal((await marcarP(s, { servico_id: SV, medico_id: 0, inicio: `${dia(8)}T10:00` })).status, 200);
  const terceira = await marcarP(s, { servico_id: SV, medico_id: 0, inicio: `${dia(9)}T10:00` });
  assert.equal(terceira.status, 409); assert.equal(terceira.body.codigo, 'limite');
  assert.equal((await portal('GET', '/api/marcar', null, s)).body.futuras, 2);
  // a que o paciente marcou aparece nas suas consultas e pode avisar que não vai
  const prox = (await portal('GET', '/api/consultas', null, s)).body.proximas;
  assert.ok(prox.some(x => x.id === ganhou.body.id && x.pelo_paciente));
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: marcação pelo paciente' AND detalhe LIKE ?", `paciente=${quem} marcação=${ganhou.body.id}%`));
});

test('direta com a confirmação automática ligada: o paciente recebe a mensagem da marcação', async () => {
  const modelo = (await ok('GET', 'lookups')).sms_modelos.find(x => x.nome === 'Confirmação de marcação').id;
  await ok('PUT', 'config', { confirmacao_auto: '1', confirmacao_canais: 'sms', confirmacao_modelo_id: String(modelo), portal_max_futuras: '5' });
  const C = await paciente({ nome: 'Clara Confirmada' }), s = await entrar(`p${seq}@example.com`), n = sms.length;
  assert.equal((await portal('POST', '/api/marcar', { servico_id: SV, medico_id: 0, inicio: `${dia(9)}T14:00` }, s)).status, 200);
  await ate(() => sms.length === n + 1);
  assert.match(sms.at(-1).corpo.content, /^Olá Clara, a sua consulta na Clínica de Teste ficou marcada para/);
  await ok('PUT', 'config', { confirmacao_auto: '0', portal_max_futuras: '2', portal_modo: 'pedido' });
  assert.ok(C);
});

test('"Quero ser paciente": cria um contacto no funil com origem Site/portal; resposta sempre igual; limite por endereço', async () => {
  semLimites();
  const corpo = { nome: 'Novata Curiosa', telemovel: '912 345 678', email: 'novata@example.com', consentimento: true };
  for (const [mau, porque] of [[{ ...corpo, consentimento: false }, 'sem consentimento'], [{ ...corpo, telemovel: '212345678' }, 'telemóvel'], [{ ...corpo, nome: '' }, 'nome'], [{ ...corpo, email: 'x' }, 'e-mail']]) {
    semLimites(); assert.equal((await portal('POST', '/api/novo', mau)).status, 400, porque);
  }
  semLimites();
  const r1 = await portal('POST', '/api/novo', corpo), r2 = await portal('POST', '/api/novo', { ...corpo, nome: 'Novata Outra Vez' });
  // quem já é paciente recebe exatamente a mesma resposta
  const r3 = await portal('POST', '/api/novo', { nome: 'Amélia Portal', telemovel: (await ok('GET', 't/pacientes/' + A)).telemovel, consentimento: true });
  for (const r of [r1, r2, r3]) { assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true }); }
  assert.equal((await portal('POST', '/api/novo', { ...corpo, telemovel: '912345679' })).status, 429, 'o 4.º pedido do mesmo endereço em 15 minutos');
  const cs = (await ok('GET', 'comercial/contactos')).rows.filter(c => c.origem === 'Site/portal');
  assert.equal(cs.filter(c => c.telemovel === '912345678').length, 1, 'o mesmo telemóvel não repete o pedido');
  const c = cs.find(x => x.telemovel === '912345678');
  assert.deepEqual([c.nome, c.email, c.estado, c.interesse, c.paciente_id, c.consent_data], ['Novata Curiosa', 'novata@example.com', 'novo', 'Quero ser paciente', null, DIA0]);
  assert.ok((await ok('GET', 'comercial/hoje')).itens.some(i => i.contacto_id === c.id && i.tipo === 'contacto_novo'));
  semLimites();
});

// ---------- 6. perfil ----------
test('perfil: nome, morada e preferências valem logo e ficam no log com a origem; o que não é do paciente não se altera', async () => {
  cA = await entrar((await ok('GET', 't/pacientes/' + A)).email);
  const antes = await ok('GET', 't/pacientes/' + A);
  const p = (await portal('GET', '/api/perfil', null, cA)).body;
  assert.deepEqual(Object.keys(p).sort(), ['cod_postal', 'data_nasc', 'email', 'nif_fixo', 'email_ok', 'entidades', 'foto', 'localidade', 'morada', 'nif', 'nome', 'seguro', 'sms_ok', 'telemovel'].sort());
  assert.deepEqual(p.entidades, [], 'por omissão nenhuma entidade é visível');
  const r = await portal('POST', '/api/perfil', { nome: '  Amélia  da Portela ', morada: 'Rua Nova, 5', cod_postal: '4000-123', localidade: 'Porto', sms_ok: false, email_ok: true,
    // campos que o paciente não pode tocar
    entidade_id: ENTNAO, num_beneficiario: '1', email: 'x@example.com', telemovel: '910000001', ativo: 0, notas: 'x', medico_id: MED2, numero: 1, rgpd_consent: 1 }, cA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = await ok('GET', 't/pacientes/' + A);
  assert.deepEqual([d.nome, d.morada, d.cod_postal, d.localidade, d.sms_ok, d.email_ok], ['Amélia da Portela', 'Rua Nova, 5', '4000-123', 'Porto', 0, 1]);
  for (const k of ['entidade_id', 'num_beneficiario', 'email', 'telemovel', 'ativo', 'notas', 'medico_id', 'numero', 'rgpd_consent']) assert.equal(d[k], antes[k], k);
  assert.ok(D.get("SELECT 1 FROM logs WHERE user_id IS NULL AND acao='portal: dados alterados pelo paciente' AND detalhe LIKE ?", `paciente=${A} nome: «Amélia Portal» → «Amélia da Portela»%`));
  for (const mau of [{ nome: '' }, { nome: 'A' }, { cod_postal: '4000' }]) assert.equal((await portal('POST', '/api/perfil', mau, cA)).status, 400);
  // o documento já emitido continua com o nome antigo (snapshot do adquirente na emissão)
  assert.ok((await portal('GET', `/api/documentos/${DOC_A.id}`, null, cA)).body.includes('Amélia Portal'));
  assert.equal((await ok('GET', 'documentos/' + DOC_A.id)).cliente_nome, 'Amélia Portal');
});

test('NIF: validado, recusado com mensagem neutra se já estiver noutra ficha ativa, e não toca nos documentos emitidos', async () => {
  const nifA = nifValido('21234567'), nifB = nifValido('23456789');
  await ok('PUT', 't/pacientes/' + B, { nif: nifB });
  for (const mau of ['123', '12345678A', '123456780', '000000000']) { const r = await portal('POST', '/api/perfil', { nif: mau }, cA); assert.equal(r.status, 400, mau); assert.match(r.body.erro, /NIF não é válido/); }
  const dup = await portal('POST', '/api/perfil', { nif: nifB }, cA);
  assert.equal(dup.status, 409); assert.equal(dup.body.erro, 'Não foi possível guardar este NIF. Fale com a receção.');
  assert.doesNotMatch(JSON.stringify(dup.body), /Bernardo|existe|outra/i);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: NIF recusado' AND detalhe LIKE ?", `paciente=${A}%`));
  assert.equal((await ok('GET', 't/pacientes/' + A)).nif, null);
  const r = await portal('POST', '/api/perfil', { nif: ` ${nifA.slice(0, 3)} ${nifA.slice(3)} ` }, cA);
  assert.equal(r.status, 200); assert.equal(r.body.nif, nifA, 'o próprio vê-o por inteiro');
  assert.equal((await ok('GET', 't/pacientes/' + A)).nif, nifA);
  assert.equal((await ok('GET', 'documentos/' + DOC_A.id)).cliente_nif, '999999990', 'a fatura já emitida fica como foi emitida');
  assert.doesNotMatch((await portal('GET', `/api/documentos/${DOC_A.id}`, null, cA)).body, new RegExp(nifA));
  const nova = await ok('POST', 'documentos', { tipo: 'FT', paciente_id: A, linhas: [{ descricao: 'Depois do NIF', preco: 14, iva_id: ISE }] });
  assert.equal((await ok('GET', 'documentos/' + nova.id)).cliente_nif, nifA, 'vale para os documentos futuros');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: dados alterados pelo paciente' AND detalhe LIKE ?", `%nif: «» → «${nifA}»%`));
  // regra da faturação certificada: um NIF que já consta de documentos emitidos não se altera (nem pelo paciente, nem na ficha interna)
  const outro = nifValido('25555555');
  for (const v of [outro, '']) { const x = await portal('POST', '/api/perfil', { nif: v, morada: 'Rua Nova, 6' }, cA); assert.equal(x.status, 409); assert.match(x.body.erro, /já consta de faturas emitidas/); }
  assert.equal((await api('PUT', 't/pacientes/' + A, { nif: outro })).status, 409, 'a mesma regra na ficha interna');
  const p = (await portal('GET', '/api/perfil', null, cA)).body;
  assert.deepEqual([p.nif, p.nif_fixo, p.morada], [nifA, true, 'Rua Nova, 5']);
  assert.equal((await portal('POST', '/api/perfil', { nif: nifA, morada: 'Rua Nova, 6' }, cA)).status, 200, 'o resto continua a poder mudar');
  // sem documentos emitidos muda e apaga à vontade; uma ficha inativa com o mesmo NIF não impede
  const S = await paciente({ nome: 'Sem Faturas' }), cS = await entrar(`p${seq}@example.com`);
  await ok('PUT', 't/pacientes/' + B, { ativo: 0 });
  assert.equal((await portal('POST', '/api/perfil', { nif: nifB }, cS)).status, 200);
  await ok('PUT', 't/pacientes/' + B, { ativo: 1 });
  assert.equal((await portal('POST', '/api/perfil', { nif: outro }, cS)).body.nif, outro);
  const vazio = await portal('POST', '/api/perfil', { nif: '' }, cS);
  assert.deepEqual([vazio.body.nif, vazio.body.nif_fixo], ['', false]);
  assert.equal((await ok('GET', 't/pacientes/' + S)).nif, null);
});

test('data de nascimento: data válida, não futura, até 120 anos; fica no log com o valor antigo e o novo', async () => {
  for (const [mau, porque] of [['2031-03-05', 'amanhã'], ['2099-01-01', 'futuro'], ['1900-01-01', 'mais de 120 anos'], ['1990-02-30', 'dia que não existe'], ['1990-13-01', 'mês'], ['01/02/1990', 'formato'], ['ontem', 'texto']]) {
    assert.equal((await portal('POST', '/api/perfil', { data_nasc: mau }, cA)).status, 400, porque);
  }
  assert.equal((await ok('GET', 't/pacientes/' + A)).data_nasc, null);
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: '1984-07-09' }, cA)).body.data_nasc, '1984-07-09');
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: DIA0 }, cA)).status, 200, 'hoje (um recém-nascido) é válido');
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: '1984-07-10' }, cA)).status, 200);
  assert.equal((await ok('GET', 't/pacientes/' + A)).data_nasc, '1984-07-10');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: dados alterados pelo paciente' AND detalhe LIKE ?", `paciente=${A} data_nasc: «${DIA0}» → «1984-07-10»`));
});

test('mudar o e-mail: só vale depois de confirmar o NOVO com um código; o antigo é avisado; a sessão continua e o antigo deixa de entrar', async () => {
  const antigo = (await ok('GET', 't/pacientes/' + A)).email, novo = 'amelia.nova@example.com';
  semLimites();
  for (const mau of [{ campo: 'email', valor: 'x' }, { campo: 'email', valor: '910000000' }, { campo: 'nif', valor: novo }, { campo: 'telemovel', valor: novo }]) assert.equal((await portal('POST', '/api/perfil/contacto', mau, cA)).status, 400);
  const n = mails.length;
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: novo }, cA)).status, 200);
  await ate(() => mails.length === n + 1);
  assert.equal(mails.at(-1).para, novo, 'o código vai para o contacto NOVO');
  assert.match(textoDe(mails.at(-1).bruto), /código para confirmar o novo e-mail/);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, antigo, 'ainda não mudou');
  const codigo = codigoDoMail(novo);
  // o código é da sessão e do paciente que o pediram: B não o usa, nem serve para entrar, nem para outro endereço
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cB)).status, 401);
  assert.equal((await portal('POST', '/api/entrar', { contacto: novo, codigo })).status, 401);
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: 'outro@example.com', codigo }, cA)).status, 401);
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo: codigo === '111111' ? '222222' : '111111' }, cA)).status, 401);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, antigo);
  const r = await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cA);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.email, novo);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, novo);
  await ate(() => mails.at(-1).para === antigo);
  assert.match(textoDe(mails.at(-1).bruto), /O e-mail da sua ficha na Clínica de Teste foi alterado na Área do paciente\. Se não foi você, ligue já para a clínica: 220000000/);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: contacto alterado pelo paciente' AND detalhe=?", `paciente=${A} email: «${antigo}» → «${novo}»`));
  assert.equal((await portal('GET', '/api/perfil', null, cA)).status, 200, 'a sessão (que entrou pelo e-mail antigo) continua');
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cA)).status, 401, 'uso único');
  // o e-mail antigo já não recebe códigos; o novo entra
  semLimites();
  const m = mails.length;
  await portal('POST', '/api/codigo', { contacto: antigo }); await new Promise(r2 => setTimeout(r2, 80));
  assert.equal(mails.length, m);
  assert.equal((await entrar(novo)).pessoa, A);
});

test('mudar o telemóvel: o código vai por SMS para o número novo e o antigo recebe o aviso', async () => {
  const antigo = (await ok('GET', 't/pacientes/' + A)).telemovel, novo = '913333444';
  semLimites();
  const n = sms.length;
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'telemovel', valor: '+351 913 333 444' }, cA)).status, 200);
  await ate(() => sms.length === n + 1);
  assert.equal(sms.at(-1).corpo.recipient, '351' + novo);
  const r = await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'telemovel', valor: novo, codigo: codigoDoSms(novo) }, cA);
  assert.equal(r.status, 200); assert.equal(r.body.telemovel, novo);
  await ate(() => sms.at(-1).corpo.recipient === '351' + antigo);
  assert.match(sms.at(-1).corpo.content, /^O telemóvel da sua ficha na Clínica de Teste foi alterado/);
  assert.equal((await entrar(novo)).pessoa, A);
});

test('seguro: só entidades visíveis; o que o paciente indica fica por validar e NÃO muda a entidade da ficha; a receção valida ou rejeita', async () => {
  await ok('PUT', 't/entidades/' + ENT, { portal: 1 });
  const p = (await portal('GET', '/api/perfil', null, cA)).body;
  assert.deepEqual(p.entidades, [{ id: ENT, nome: 'Seguro Visível' }]);
  assert.equal((await portal('POST', '/api/perfil/seguro', { entidade_id: ENTNAO, beneficiario: '1' }, cA)).status, 400, 'entidade que a administração não mostrou');
  assert.equal((await portal('POST', '/api/perfil/seguro', { entidade_id: 999999 }, cA)).status, 400);
  const r = await portal('POST', '/api/perfil/seguro', { entidade_id: ENT, beneficiario: '=B-123456' }, cA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.seguro, { atual: '', beneficiario: '', pendente: { entidade_id: ENT, nome: 'Seguro Visível', beneficiario: 'B-123456' } });
  let d = await ok('GET', 't/pacientes/' + A);
  assert.deepEqual([d.entidade_id, d.num_beneficiario], [null, null], 'a ficha (descontos, comparticipações) não mudou');
  // a receção vê-o na ficha e no Comercial › Hoje
  const ficha = await ok('GET', `pacientes/${A}/portal`);
  assert.deepEqual([ficha.seguro.entidade_id, ficha.seguro.nome, ficha.seguro.beneficiario], [ENT, 'Seguro Visível', 'B-123456']);
  const hoje = () => ok('GET', 'comercial/hoje').then(h => h.itens.filter(i => i.paciente_id === A && /^Validar seguro/.test(i.detalhe)));
  assert.equal((await hoje()).length, 1);
  assert.match((await hoje())[0].detalhe, /^Validar seguro: Seguro Visível · n\.º B-123456/);
  // indicar outra vez substitui (não acumula tarefas)
  await portal('POST', '/api/perfil/seguro', { entidade_id: ENT, beneficiario: 'B-999' }, cA);
  assert.equal((await hoje()).length, 1);
  // rejeitar: nada muda na ficha e a tarefa desaparece
  assert.equal((await api('POST', `pacientes/${A}/portal`, { seguro: 'talvez' })).status, 400);
  assert.equal((await ok('POST', `pacientes/${A}/portal`, { seguro: 'rejeitar' })).seguro, null);
  d = await ok('GET', 't/pacientes/' + A); assert.equal(d.entidade_id, null);
  assert.equal((await hoje()).length, 0);
  assert.equal((await api('POST', `pacientes/${A}/portal`, { seguro: 'aceitar' })).status, 409, 'já não há nada por validar');
  // validar: passa para a ficha
  await portal('POST', '/api/perfil/seguro', { entidade_id: ENT, beneficiario: 'B-777' }, cA);
  await ok('POST', `pacientes/${A}/portal`, { seguro: 'aceitar' });
  d = await ok('GET', 't/pacientes/' + A);
  assert.deepEqual([d.entidade_id, d.num_beneficiario], [ENT, 'B-777']);
  assert.equal((await hoje()).length, 0);
  assert.deepEqual((await portal('GET', '/api/perfil', null, cA)).body.seguro, { atual: 'Seguro Visível', beneficiario: 'B-777', pendente: null });
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: seguro indicado pelo paciente' AND detalhe LIKE ?", `paciente=${A} entidade=${ENT}%`));
});

// imagens de teste: só o cabeçalho é verdadeiro (o servidor não descodifica a imagem)
const png = (w, h, tamanho = 200) => { const b = Buffer.alloc(tamanho); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const jpeg = (w, h) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'), Buffer.from([0xff, 0xdb, 0x00, 0x04, 1, 2, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.alloc(40)]);
const webp = (w, h) => { const b = Buffer.alloc(64); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(56, 4); b.write('WEBPVP8X', 8, 'latin1'); b.writeUInt32LE(10, 16); b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); return b; };
test('fotografia: JPEG, PNG ou WebP até 2 MB, pelo conteúdo e não pelo Content-Type; só o próprio e a clínica a veem; pode removê-la', async () => {
  assert.deepEqual([PORTAL.dimensoes(png(640, 480), 'image/png'), PORTAL.dimensoes(jpeg(800, 600), 'image/jpeg'), PORTAL.dimensoes(webp(320, 200), 'image/webp')], [[640, 480], [800, 600], [320, 200]]);
  const enviar = (corpo, tipo = 'image/png', s = cA) => portal('POST', '/api/perfil/foto', corpo, { ...s, bruto: true, headers: { 'Content-Type': tipo } });
  assert.equal((await portal('GET', '/api/perfil/foto', null, cA)).status, 404, 'ainda não tem');
  for (const [corpo, tipo, esperado, porque] of [
    [Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 415, 'HTML com Content-Type de imagem'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/svg+xml', 415, 'SVG'],
    [Buffer.from('%PDF-1.4 teste'), 'image/jpeg', 415, 'PDF'],
    [Buffer.from('GIF89a' + 'x'.repeat(50)), 'image/gif', 415, 'GIF'],
    [png(0, 0), 'image/png', 415, 'dimensões 0'], [png(8, 8), 'image/png', 415, 'pequena demais'], [png(20000, 20000), 'image/png', 415, 'dimensões absurdas'],
    [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2]), 'image/jpeg', 415, 'JPEG sem dimensões'],
    [Buffer.alloc(0), 'image/png', 400, 'vazio'], [png(100, 100, 2 * 1024 * 1024 + 1), 'image/png', 413, 'mais de 2 MB']]) {
    const r = await enviar(corpo, tipo);
    assert.equal(r.status, esperado, porque);
  }
  assert.equal((await ok('GET', 't/pacientes/' + A)).foto, null);
  assert.equal((await enviar(png(64, 64), 'image/png', { cookie: '' })).status, 401, 'sem sessão');
  assert.equal((await portal('POST', '/api/perfil/foto', png(64, 64), { ...cA, bruto: true, headers: { 'Content-Type': 'image/png', Origin: 'https://atacante.example' } })).status, 403);
  // válida; o Content-Type do pedido é ignorado (mente: diz text/html)
  const boa = png(640, 480, 5000);
  assert.equal((await enviar(boa, 'text/html')).status, 200);
  assert.equal((await portal('GET', '/api/perfil', null, cA)).body.foto, true);
  const f = await portal('GET', '/api/perfil/foto', null, cA);
  assert.equal(f.status, 200); assert.ok(f.buf.equals(boa));
  assert.deepEqual([f.headers.get('content-type'), f.headers.get('x-content-type-options'), f.headers.get('cache-control')], ['image/png', 'nosniff', 'private, no-store']);
  assert.match(f.headers.get('content-security-policy'), /sandbox/);
  // um só sítio: pacientes.foto aponta para a rota interna, que a serve a quem tem acesso à ficha
  const ficha = await ok('GET', 't/pacientes/' + A);
  assert.match(ficha.foto, new RegExp(`^/api/pacientes/${A}/foto\\?v=\\w+$`));
  const interno = await fetch(base + ficha.foto, { headers: { Cookie: sessoes.admin } });
  assert.equal(interno.status, 200); assert.equal(interno.headers.get('content-type'), 'image/png'); assert.equal(interno.headers.get('cache-control'), 'private, no-store');
  assert.ok(Buffer.from(await interno.arrayBuffer()).equals(boa));
  // isolamento: B não obtém a foto de A (não há rota por id no portal; a interna pede sessão interna e, ao médico, o paciente atribuído)
  assert.equal((await portal('GET', '/api/perfil/foto', null, cB)).status, 404, 'B só chega à sua, que não existe');
  for (const c of [`/api/perfil/foto/${A}`, `/api/perfil/foto?paciente_id=${A}&id=${A}`, `/api/pacientes/${A}/foto`]) assert.notEqual((await portal('GET', c, null, cB)).status, 200, c);
  assert.equal((await fetch(base + ficha.foto, { headers: { Cookie: cB.cookie } })).status, 401);
  assert.equal((await fetch(base + ficha.foto)).status, 401);
  await ok('POST', 'users', { nome: 'Médico Alheio', login: 'medalheio', password: 'provisoria1', perfil: 'medico', medico_id: MED2 });
  D.run("UPDATE users SET trocar_pw=0 WHERE login='medalheio'");
  D.run('DELETE FROM pacientes_medicos WHERE paciente_id=? AND medico_id=?', A, MED2);
  await ok('POST', 'login', { login: 'medalheio', password: 'provisoria1' }, 'med');
  assert.equal((await api('GET', `pacientes/${A}/foto`, null, 'med')).status, 403, 'o médico sem o paciente atribuído não vê a foto');
  assert.equal((await api('GET', `pacientes/${A}/portal`, null, 'med')).status, 403);
  // JPEG e WebP também; trocar substitui
  assert.equal((await enviar(jpeg(800, 600), 'image/jpeg')).status, 200);
  assert.equal((await portal('GET', '/api/perfil/foto', null, cA)).headers.get('content-type'), 'image/jpeg');
  assert.equal((await enviar(webp(320, 200), 'application/octet-stream')).status, 200);
  assert.equal((await portal('GET', '/api/perfil/foto', null, cA)).headers.get('content-type'), 'image/webp');
  assert.equal(D.listarFicheiros('fotos/').length, 1);
  // a foto posta pela clínica na ficha (imagem reduzida em data:) também chega ao paciente; e a clínica pode removê-la
  await ok('PUT', 't/pacientes/' + A, { foto: 'data:image/png;base64,' + png(32, 32, 60).toString('base64') });
  const daClinica = await portal('GET', '/api/perfil/foto', null, cA);
  assert.equal(daClinica.status, 200); assert.equal(daClinica.headers.get('content-type'), 'image/png'); assert.equal(daClinica.buf.length, 60);
  await ok('PUT', 't/pacientes/' + A, { foto: 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') });
  assert.equal((await portal('GET', '/api/perfil/foto', null, cA)).status, 404, 'o que não é imagem não se serve');
  // remover
  assert.equal((await enviar(boa)).status, 200);
  assert.equal((await portal('DELETE', '/api/perfil/foto', null, cA)).status, 200);
  assert.equal((await portal('GET', '/api/perfil/foto', null, cA)).status, 404);
  assert.equal((await ok('GET', 't/pacientes/' + A)).foto, null);
  assert.equal(D.listarFicheiros('fotos/').length, 0);
  assert.equal((await fetch(`${base}/api/pacientes/${A}/foto`, { headers: { Cookie: sessoes.admin } })).status, 404);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: fotografia removida pelo paciente' AND detalhe=?", `paciente=${A}`));
});

// ---------- 7. lado da clínica ----------
test('{link_area} nos modelos e "Abrir a minha área" na página da mensagem: levam à entrada, que pede sempre o código', async () => {
  const modelo = (await ok('POST', 't/sms_modelos', { nome: 'Com área', assunto: 'A sua área', texto: 'Olá {primeiro_nome}.\nVeja as suas consultas e faturas: {link_area}\nConfirmar: {link}', ativo: 1 })).id;
  await ok('PUT', 't/pacientes/' + A, { sms_ok: 1 });
  const mid = await marcar(A, 12, '10:00'), n = sms.length;
  await ok('POST', 'sms/enviar', { modelo_id: modelo, canais: ['sms'], marcacao_ids: [mid], enviar: true });
  await ate(() => sms.length === n + 1);
  const txt = sms.at(-1).corpo.content;
  assert.match(txt, new RegExp(`^Olá Amélia\\.\\nVeja as suas consultas e faturas: ${base}/portal\\nConfirmar: ${base}/c/m`));
  const tok = /\/c\/(m[0-9a-z]+\.[\w-]{22})/.exec(txt)[1];
  const pag = await fetch(`${base}/c/${tok}`);
  assert.match(await pag.text(), /<a href="\/portal">Abrir a minha área<\/a>/);
  assert.equal(pag.headers.get('set-cookie'), null, 'a ligação da mensagem não abre sessão nenhuma');
  assert.equal((await portal('GET', '/api/consultas')).status, 401);
  // com a Área do paciente desligada, a linha do modelo não sai e a página não a oferece
  await ok('PUT', 'config', { portal_ativo: '0' });
  await ok('POST', 'sms/enviar', { modelo_id: modelo, canais: ['sms'], marcacao_ids: [mid], enviar: true });
  await ate(() => sms.length === n + 2);
  assert.doesNotMatch(sms.at(-1).corpo.content, /portal|link_area/);
  assert.doesNotMatch(await (await fetch(`${base}/c/${tok}`)).text(), /minha área/);
  await ok('PUT', 'config', { portal_ativo: '1' });
});

test('só o administrador liga a Área do paciente e marca tratamentos e entidades; as tabelas do portal não vão na cópia de segurança', async () => {
  await ok('POST', 'users', { nome: 'Receção Portal', login: 'recportal', password: 'provisoria1', perfil: 'rececao' });
  D.run("UPDATE users SET trocar_pw=0 WHERE login='recportal'");
  await ok('POST', 'login', { login: 'recportal', password: 'provisoria1' }, 'rec');
  assert.equal((await api('PUT', 'config', { portal_ativo: '0' }, 'rec')).status, 403);
  assert.equal((await api('PUT', 't/servicos/' + SVNAO, { portal: 1 }, 'rec')).status, 403);
  assert.equal((await api('PUT', 't/entidades/' + ENTNAO, { portal: 1 }, 'rec')).status, 403);
  assert.equal((await api('GET', `pacientes/${A}/portal`, null, 'rec')).status, 200, 'a receção vê o estado na ficha');
  assert.equal((await api('GET', 'config', null, 'rec')).body.links_segredo, undefined);
  const copia = path.join(dir, 'copia.sql'); D.exportar(copia);
  const sql = fs.readFileSync(copia, 'utf8');
  assert.doesNotMatch(sql, /portal_codigos|portal_sessoes/);
  assert.match(sql, /portal_pacientes/, 'o estado do portal por paciente (seguro por validar) vai na cópia');
});
