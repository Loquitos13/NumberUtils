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
process.env.TRUST_PROXY = '1'; // como na Vercel: o endereço de quem pede vem do proxy (X-Forwarded-For), o que deixa os testes fazer pedidos de vários endereços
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
async function portal(metodo, caminho, corpo, { cookie = '', headers = {}, bruto, ip } = {}) {
  const r = await fetch(base + '/portal' + caminho, { method: metodo, redirect: 'manual',
    headers: { ...(bruto ? {} : corpo ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie, ...(ip && { 'X-Forwarded-For': ip }), ...headers }, body: bruto ? corpo : corpo ? JSON.stringify(corpo) : undefined });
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
const paciente = async (extra = {}) => { seq++; return (await ok('POST', 't/pacientes', { nome: `Paciente${seq} Portal`, data_nasc: '1980-05-20', telemovel: '9100002' + p2(seq), email: `p${seq}@example.com`, ...extra })).id; };
const marcar = async (p, n, hora, extra = {}) => (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: MED, servico_id: SV, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}${p2(Number(hora.slice(3)) + 20)}`, forcar: true, sem_aviso: true, ...extra })).id;
// palavra-passe de teste (não é segredo de nada: as contas são de pacientes inventados nesta base temporária)
const PW = 'palavra-passe de teste';
let hashPW;
// entra na Área do paciente com o e-mail e a palavra-passe (a conta fica com a palavra-passe de teste se ainda não tiver nenhuma) → cookie da sessão
async function entrar(email, extra = {}) {
  semLimites();
  const conta = PORTAL.contaDe(email);
  if (conta && !D.get('SELECT 1 FROM portal_contas WHERE paciente_id=? AND pass_hash IS NOT NULL', conta.id))
    D.run('INSERT INTO portal_contas (paciente_id, pass_hash) VALUES (?,?) ON CONFLICT (paciente_id) DO UPDATE SET pass_hash=excluded.pass_hash', conta.id, hashPW ||= D.hashPassword(PW));
  const r = await portal('POST', '/api/entrar', { email, password: PW }, extra);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { cookie: r.headers.get('set-cookie').split(';')[0], setCookie: r.headers.get('set-cookie'), ...r.body };
}
// a ligação de definir a palavra-passe que o último e-mail para esse endereço trouxe
const ligacaoDoMail = para => { const m = mails.filter(x => x.para === para).at(-1), t = textoDe(m.bruto); return { texto: t, url: /(https?:\/\/\S+)#definir=/.exec(t)[1], token: /#definir=([\w-]{43})/.exec(t)[1] }; };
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
test('desligada, sem e-mail configurado ou sem endereço público: tudo em /portal responde 404', async () => {
  const todas = async esperado => { for (const c of ['', '/portal.js', '/portal.css', '/logo', '/api/estado']) assert.equal((await portal('GET', c)).status, esperado, c); assert.equal((await portal('POST', '/api/recuperar', { email: 'a@example.com' })).status, esperado); };
  await todas(404);
  await ok('PUT', 'config', { portal_ativo: '1', portal_url: 'https://clinica.example' });
  await todas(404); // ligada, mas sem e-mail para enviar a ligação da palavra-passe
  await ok('PUT', 'config', { sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/sms`, sms_metodo: 'POST', sms_auth_header: 'api-key', sms_token: 'chave-falsa', sms_remetente: 'Clinica',
    sms_corpo: '{"sender":"{remetente}","recipient":"{numero}","content":"{texto}"}' });
  await todas(404); // só o SMS não chega: a conta é o e-mail
  await ok('PUT', 'config', { smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port), smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example' });
  assert.equal((await portal('GET', '/api/estado')).status, 200);
  await ok('PUT', 'config', { portal_url: '' });
  await todas(404); // sem endereço público configurado não há ligação segura para pôr no e-mail (nunca se usa o Host do pedido)
  await ok('PUT', 'config', { portal_url: 'https://clinica.example', portal_ativo: '0' });
  await todas(404);
  await ok('PUT', 'config', { portal_ativo: '1' });
});

test('a página: CSP restrita, sem cache, sem indexação; sem sessão só se sabe o nome e os contactos da clínica', async () => {
  const p = await portal('GET', '');
  assert.equal(p.status, 200);
  assert.match(p.headers.get('content-type'), /text\/html/);
  const csp = p.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /unsafe/);
  assert.equal(p.headers.get('cache-control'), 'no-store');
  assert.match(p.headers.get('x-robots-tag'), /noindex/);
  assert.equal(p.headers.get('x-frame-options'), 'DENY');
  assert.equal(p.headers.get('referrer-policy'), 'no-referrer');
  assert.doesNotMatch(p.body, /<script(?![^>]*\ssrc=)|style=|onclick=/i, 'nada em linha: a CSP não o deixava correr');
  for (const [c, tipo] of [['/portal.js', /javascript/], ['/portal.css', /css/], ['/logo', /image\/png/]]) { const r = await portal('GET', c); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), tipo); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); }
  assert.doesNotMatch((await portal('GET', '/portal.js')).body, /localStorage|sessionStorage|innerHTML/, 'nada guardado no navegador e nenhum HTML montado com dados');
  const e = await portal('GET', '/api/estado');
  assert.deepEqual(e.body, { clinica: { nome: 'Clínica de Teste', morada: 'Rua do Teste, 1, 4000-001 Porto', telefone: '220000000', email: 'geral@clinica.pt' }, modo: 'pedido', pw_min: 10, sms: true, sessao: null });
  assert.equal(e.headers.get('cache-control'), 'no-store'); assert.match(e.headers.get('x-robots-tag'), /noindex/);
  for (const c of ['/api/consultas', '/api/perfil', '/api/marcar', '/api/documentos/1', '/api/perfil/foto', '/api/vagas']) assert.equal((await portal('GET', c)).status, 401, c);
  for (const c of ['/outra', '/pagina.html', '/index.html', '/portal.js.map']) assert.equal((await portal('GET', c)).status, 404, c);
  for (const c of ['/api/nada', '/api/codigo', '/api/%2e%2e/%2e%2e/api/me']) assert.ok([401, 404].includes((await portal('GET', c)).status), c);
});

// ---------- 2. conta: ligação para definir a palavra-passe, entrar ----------
let mailA;
test('pedir a ligação: resposta igual para um e-mail sem conta; só sai para a ficha dona da conta; na base fica o resumo do token; o endereço é o configurado', async () => {
  A = await paciente({ nome: 'Amélia Portal' }); mailA = `p${seq}@example.com`;
  await paciente({ nome: 'Inácio Inativo', ativo: 0 }); const mailInativo = `p${seq}@example.com`;
  semLimites();
  const n = mails.length;
  // o pedido chega com um Host forjado (atrás do proxy de confiança): a ligação do e-mail não o segue
  const sim = await portal('POST', '/api/recuperar', { email: mailA.toUpperCase() }, { headers: { 'X-Forwarded-Host': 'atacante.example', Origin: 'https://atacante.example' } });
  await ate(() => mails.length === n + 1);
  const nao = await portal('POST', '/api/recuperar', { email: 'ninguem@example.com' }), inat = await portal('POST', '/api/recuperar', { email: mailInativo });
  for (const r of [nao, inat]) { assert.equal(r.status, sim.status); assert.deepEqual(r.body, sim.body); assert.equal(r.headers.get('set-cookie'), null); }
  assert.deepEqual(sim.body, { ok: true });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(mails.length, n + 1, 'nem o e-mail sem ficha nem a ficha inativa recebem ligação');
  const l = ligacaoDoMail(mailA);
  assert.equal(l.url, 'https://clinica.example/portal', 'o endereço configurado, nunca o do pedido');
  assert.match(l.texto, /vale 1 hora e só serve uma vez/);
  assert.doesNotMatch(l.texto, /atacante/);
  const linhas = D.all("SELECT * FROM portal_codigos WHERE finalidade='pw'");
  assert.equal(linhas.length, 1);
  assert.match(linhas[0].codigo_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(linhas).includes(l.token), 'o token não fica em claro');
  for (const mau of ['', 'abc', '912345678', 'a@b', { x: 1 }]) assert.equal((await portal('POST', '/api/recuperar', { email: mau })).status, 400);
});

test('definir a palavra-passe: mínimo 10 caracteres sem gastar a ligação; a ligação serve uma vez, expira numa hora e encerra as sessões antigas', async () => {
  semLimites();
  const { token } = ligacaoDoMail(mailA), definir = (t, password) => portal('POST', '/api/definir', { token: t, ...(password !== undefined && { password }) });
  // só conferir a ligação (a página mostra o formulário): não a gasta
  assert.deepEqual((await definir(token)).body, { ok: true, email: 'p…@example.com' });
  for (const [mau, porque] of [['curta', 'curta'], ['123456789', '9 caracteres'], [mailA, 'igual ao e-mail'], ['x'.repeat(201), 'longa demais'], [1234567890, 'não é texto']]) {
    const r = await definir(token, mau); assert.equal(r.status, 400, porque); assert.equal(r.body.codigo, 'pw'); assert.equal(r.headers.get('set-cookie'), null);
  }
  for (const mau of ['', 'x'.repeat(43), token.slice(0, 42), token + 'A', { a: 1 }]) { const r = await definir(mau, PW); assert.equal(r.status, 401); assert.equal(r.body.codigo, 'ligacao'); }
  semLimites();
  const r = await definir(token, PW);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.headers.get('set-cookie'), /^psid=[\w-]{43}; HttpOnly; Path=\/portal; SameSite=Lax; Max-Age=43200$/);
  assert.deepEqual(r.body, { ok: true, pessoa: A, pessoas: [{ id: A, nome: 'Amélia Portal' }] });
  const s1 = { cookie: r.headers.get('set-cookie').split(';')[0] };
  assert.equal((await portal('GET', '/api/perfil', null, s1)).status, 200);
  assert.equal((await definir(token, PW + '2')).status, 401, 'uso único');
  // na base: o scrypt das contas internas, nunca a palavra-passe; e o resumo do token da sessão, não o token
  const conta = D.get('SELECT * FROM portal_contas WHERE paciente_id=?', A);
  assert.match(conta.pass_hash, /^[0-9a-f]{32}:[0-9a-f]{64}$/); assert.ok(D.checkPassword(PW, conta.pass_hash));
  assert.ok(!JSON.stringify(D.all('SELECT * FROM portal_sessoes')).includes(s1.cookie.slice(5)));
  // expira: pedida agora, usada 61 minutos depois
  const pedir = async () => { semLimites(); D.run("DELETE FROM portal_codigos WHERE finalidade='pw'"); const n = mails.length; await portal('POST', '/api/recuperar', { email: mailA }); await ate(() => mails.length === n + 1); return ligacaoDoMail(mailA).token; };
  let t = await pedir(); passar(61);
  assert.equal((await definir(t, PW)).status, 401, 'expirada');
  // definir de novo encerra a sessão que estava aberta (quem a tinha deixa de entrar) e a palavra-passe antiga deixa de servir
  const s2 = await entrar(mailA);
  t = await pedir();
  assert.equal((await definir(t, 'outra palavra-passe')).status, 200);
  assert.equal((await portal('GET', '/api/perfil', null, s2)).status, 401);
  semLimites();
  assert.equal((await portal('POST', '/api/entrar', { email: mailA, password: PW })).status, 401);
  // a ficha deixa de ser a dona da conta (a receção mudou-lhe o e-mail) antes de a ligação ser usada: já não serve
  t = await pedir();
  await ok('PUT', 't/pacientes/' + A, { email: 'mudou@example.com' });
  assert.equal((await definir(t, PW)).status, 401);
  await ok('PUT', 't/pacientes/' + A, { email: mailA });
  t = await pedir();
  assert.equal((await definir(t, PW)).status, 200);
  relogio(0, '09:00'); semLimites();
});

test('entrar: e-mail e palavra-passe; a mesma resposta para palavra-passe errada, e-mail sem conta e conta sem palavra-passe; com HTTPS o cookie leva Secure', async () => {
  semLimites();
  const semPw = await paciente({ nome: 'Sem Palavra-Passe' }), mailSemPw = `p${seq}@example.com`;
  const respostas = [];
  for (const corpo of [{ email: mailA, password: 'errada errada' }, { email: 'ninguem@example.com', password: PW }, { email: mailSemPw, password: PW }, { email: mailSemPw, password: '' }, { email: mailA }, { password: PW }, {}]) {
    semLimites();
    const r = await portal('POST', '/api/entrar', corpo); assert.equal(r.status, 401, JSON.stringify(corpo)); assert.equal(r.headers.get('set-cookie'), null); respostas.push(r.body.erro);
  }
  assert.equal(new Set(respostas).size, 1, 'a mensagem não distingue os casos');
  semLimites();
  const r = await portal('POST', '/api/entrar', { email: ` ${mailA.toUpperCase()} `, password: PW }, { headers: { 'X-Forwarded-Proto': 'https' } }); // o e-mail não distingue maiúsculas
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /^psid=[\w-]{43}; HttpOnly; Path=\/portal; SameSite=Lax; Max-Age=43200; Secure$/);
  assert.deepEqual(r.body, { ok: true, pessoa: A, pessoas: [{ id: A, nome: 'Amélia Portal' }] });
  assert.deepEqual((await portal('GET', '/api/estado', null, { cookie: r.headers.get('set-cookie').split(';')[0] })).body.sessao, { pessoa: A, pessoas: [{ id: A, nome: 'Amélia Portal' }], conta: A, email: 'p…@example.com' });
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: entrada falhada'") && D.get("SELECT 1 FROM logs WHERE acao='portal: entrada' AND detalhe=?", `paciente=${A}`));
  assert.ok(!JSON.stringify(D.all("SELECT * FROM logs WHERE acao LIKE 'portal:%'")).includes(PW), 'a palavra-passe não vai para o registo');
  assert.ok(semPw);
});

// ---------- 3. as tentativas de terceiros não fecham a porta ao dono ----------
test('palavra-passe errada: espera crescente no par (conta, endereço) e limite por endereço; quem entra de outro endereço não é afetado; não há bloqueio da conta', async () => {
  semLimites();
  const atacante = { ip: '203.0.113.7' }, dono = { ip: '198.51.100.20' }, tentar = (quem, password = 'errada errada', email = mailA) => portal('POST', '/api/entrar', { email, password }, quem);
  // 3 falhas do atacante: a 4.ª tentativa dele tem de esperar (mesmo com a palavra-passe certa)
  for (let i = 0; i < 3; i++) assert.equal((await tentar(atacante)).status, 401);
  const esp = await tentar(atacante, PW);
  assert.equal(esp.status, 429); assert.match(esp.body.erro, /Aguarde 1 s/);
  // insiste, uma tentativa por minuto: a espera dele cresce até 5 minutos entre tentativas
  let n429 = 0;
  for (let i = 0; i < 40; i++) { passar(1); const r = await tentar(atacante); if (r.status === 429) n429++; else assert.equal(r.status, 401); }
  assert.ok(n429 > 0, 'o endereço do atacante acaba por ficar à espera');
  // de qualquer maneira, o dono entra à primeira do seu endereço
  const r = await tentar(dono, PW);
  assert.equal(r.status, 200, 'as falhas de um endereço não impedem a entrada correta de outro');
  // o limite por endereço: 20 falhas em 15 minutos, seja qual for a conta
  semLimites();
  for (let i = 0; i < 20; i++) assert.equal((await tentar(atacante, 'errada errada', `x${i}@example.com`)).status, 401);
  assert.equal((await tentar(atacante, PW)).status, 429, 'esse endereço espera 15 minutos');
  assert.equal((await tentar(dono, PW)).status, 200);
  passar(16);
  assert.equal((await tentar(atacante, PW)).status, 200, 'e depois volta a entrar');
  // a espera do par cresce: 1, 2, 4, 8 s…
  semLimites();
  for (let i = 0; i < 3; i++) await tentar(atacante);
  passar(0.02); assert.equal((await tentar(atacante)).status, 401); // 4.ª falha, depois de 1 s
  assert.match((await tentar(atacante, PW)).body.erro, /Aguarde 2 s/);
  passar(0.05); assert.equal((await tentar(atacante, PW)).status, 200, 'passada a espera, a palavra-passe certa entra e limpa o par');
  assert.equal((await tentar(atacante, PW)).status, 200);
  assert.equal(D.all("SELECT chave FROM tentativas_login WHERE chave LIKE 'portal:c:%'").filter(x => x.chave.includes('example')).length, 0, 'a chave do limite não guarda o e-mail');
  relogio(0, '09:00'); semLimites();
});

test('pedidos de ligação em nome de outro: limite por endereço; por conta não se envia outra se há uma recente, há um teto diário, e a ligação já recebida continua a servir', async () => {
  semLimites(); D.run("DELETE FROM portal_codigos WHERE finalidade IN ('pw','convite')");
  const atacante = { ip: '203.0.113.7' }, dono = { ip: '198.51.100.20' }, pedir = (quem, email = mailA) => portal('POST', '/api/recuperar', { email }, quem);
  let n = mails.length;
  assert.equal((await pedir(dono)).status, 200); await ate(() => mails.length === n + 1);
  const doDono = ligacaoDoMail(mailA).token;
  // o atacante pede 10 vezes de seguida: a resposta é sempre a mesma, e não sai mais nenhum e-mail (há uma ligação recente)
  for (let i = 0; i < 10; i++) assert.deepEqual((await pedir(atacante)).body, { ok: true });
  assert.equal((await pedir(atacante)).status, 429, 'o 11.º pedido desse endereço em 15 minutos');
  assert.equal((await pedir(atacante, 'outro@example.com')).status, 429, 'seja para que e-mail for');
  assert.equal((await pedir(dono)).status, 200, 'outro endereço não é afetado');
  await new Promise(r => setTimeout(r, 80)); assert.equal(mails.length, n + 1);
  // de 6 em 6 minutos sai uma ligação nova, até 5 por dia e por conta; depois, mais nenhuma (e a resposta não muda)
  for (let i = 2; i <= 5; i++) { passar(6); semLimites(); n = mails.length; assert.equal((await pedir(atacante)).status, 200); await ate(() => mails.length === n + 1); }
  passar(6); semLimites(); n = mails.length;
  assert.deepEqual((await pedir(atacante)).body, { ok: true });
  await new Promise(r => setTimeout(r, 80)); assert.equal(mails.length, n, 'o teto diário só poupa a caixa de correio');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: limite diário de ligações'"));
  // a ligação que o dono recebeu primeiro (há 30 minutos) continua válida: ninguém lha tirou
  const r = await portal('POST', '/api/definir', { token: doDono, password: PW }, dono);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // e, esgotado o teto, a receção envia uma ligação a partir da ficha (sem os limites do portal)
  n = mails.length;
  assert.equal((await ok('POST', `pacientes/${A}/portal`, { convite: true })).conta.estado, 'ativa');
  await ate(() => mails.length === n + 1);
  const convite = ligacaoDoMail(mailA);
  assert.match(convite.texto, /convida-o a usar a Área do paciente/); assert.match(convite.texto, /vale 24 horas/);
  passar(23 * 60); semLimites();
  assert.equal((await portal('POST', '/api/definir', { token: convite.token, password: PW })).status, 200, 'o convite vale 24 horas');
  relogio(0, '09:00'); semLimites(); D.run("DELETE FROM portal_codigos WHERE finalidade IN ('pw','convite')");
});

test('trocar a palavra-passe: pede a atual e encerra as outras sessões', async () => {
  const s1 = await entrar(mailA), s2 = await entrar(mailA), nova = 'uma frase nova e comprida';
  assert.equal((await portal('POST', '/api/perfil/password', { atual: 'errada errada', nova }, s1)).status, 401);
  semLimites();
  assert.equal((await portal('POST', '/api/perfil/password', { atual: PW, nova: 'curta' }, s1)).status, 400);
  assert.equal((await portal('POST', '/api/perfil/password', { atual: PW, nova }, s1)).status, 200);
  assert.equal((await portal('GET', '/api/perfil', null, s1)).status, 200, 'a sessão que trocou continua');
  assert.equal((await portal('GET', '/api/perfil', null, s2)).status, 401, 'as outras terminam');
  semLimites();
  assert.equal((await portal('POST', '/api/entrar', { email: mailA, password: PW })).status, 401);
  assert.equal((await portal('POST', '/api/entrar', { email: mailA, password: nova })).status, 200);
  assert.equal((await portal('POST', '/api/perfil/password', { atual: nova, nova: PW }, s1)).status, 200);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: palavra-passe alterada' AND detalhe=?", `paciente=${A}`));
});

test('sessão: 30 minutos parada termina; ativa, dura no máximo 12 horas; sair apaga-a', async () => {
  let s = await entrar(mailA);
  passar(29); assert.equal((await portal('GET', '/api/consultas', null, s)).status, 200);
  passar(29); assert.equal((await portal('GET', '/api/consultas', null, s)).status, 200, 'cada pedido conta como atividade');
  passar(31);
  const fim = await portal('GET', '/api/consultas', null, s);
  assert.equal(fim.status, 401); assert.equal(fim.body.codigo, 'sessao');
  s = await entrar(mailA);
  for (let i = 0; i < 28; i++) { passar(25); assert.equal((await portal('GET', '/api/perfil', null, s)).status, 200, `aos ${(i + 1) * 25} min`); }
  passar(25); // 12 h e 5 min
  assert.equal((await portal('GET', '/api/perfil', null, s)).status, 401, 'máximo de 12 horas, mesmo sempre ativa');
  s = await entrar(mailA);
  const sair = await portal('POST', '/api/sair', null, s);
  assert.equal(sair.status, 200); assert.match(sair.headers.get('set-cookie'), /^psid=; .*Max-Age=0/);
  assert.equal((await portal('GET', '/api/perfil', null, s)).status, 401);
  relogio(0, '09:00');
});

test('a sessão do portal não abre /api/* e a sessão interna não abre o portal', async () => {
  const s = await entrar(mailA), token = s.cookie.slice(5);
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
  const s = await entrar(mailA);
  const corpo = { morada: 'Rua do Atacante' };
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { Origin: 'https://atacante.example' } })).status, 403);
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403, 'um subdomínio vizinho também não');
  assert.equal((await portal('DELETE', '/api/perfil/foto', null, { ...s, headers: { Origin: 'https://atacante.example' } })).status, 403);
  for (const c of ['recuperar', 'entrar', 'definir']) assert.equal((await portal('POST', '/api/' + c, { email: mailA, password: PW }, { headers: { Origin: 'https://atacante.example' } })).status, 403, c);
  assert.equal((await portal('POST', '/api/perfil', 'morada=Rua+do+Atacante', { ...s, bruto: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await portal('POST', '/api/perfil', 'morada=x', { ...s, bruto: true, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await portal('POST', '/api/perfil', '[1]', { ...s, bruto: true, headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.morada, '', 'nada mudou');
  assert.equal((await portal('POST', '/api/perfil', corpo, { ...s, headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' } })).status, 200, 'da própria página passa');
  for (const metodo of ['PUT', 'PATCH']) assert.equal((await portal(metodo, '/api/perfil', corpo, s)).status, 405);
});

// ---------- 4. encarregado e dependentes ----------
test('encarregado: só a receção e o administrador ligam; sem cadeias nem ciclos; a conta do encarregado vê a sua ficha e as dos dependentes, e só essas', async () => {
  const mae = await paciente({ nome: 'Mãe Encarregada' }), mailMae = `p${seq}@example.com`;
  const filho = await paciente({ nome: 'Filho Um', data_nasc: '2021-02-03', email: mailMae }); // o filho tem o e-mail da mãe na ficha
  const filha = await paciente({ nome: 'Filha Dois', data_nasc: '2019-06-07', email: null });
  const estranho = await paciente({ nome: 'Estranho Total' });
  // o mesmo e-mail em duas fichas sem ligação: a conta é da adulta mais antiga (a mãe); o filho não entra por si
  assert.equal(PORTAL.contaDe(mailMae).id, mae);
  // regras da ligação
  assert.equal((await api('PUT', 't/pacientes/' + mae, { responsavel_id: mae })).status, 400, 'de si próprio');
  assert.equal((await api('PUT', 't/pacientes/' + filho, { responsavel_id: 999999 })).status, 400, 'inexistente');
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: mae });
  await ok('PUT', 't/pacientes/' + filha, { responsavel_id: mae });
  assert.equal((await api('PUT', 't/pacientes/' + estranho, { responsavel_id: filho })).status, 409, 'um dependente não é encarregado de ninguém (sem cadeias)');
  assert.equal((await api('PUT', 't/pacientes/' + mae, { responsavel_id: estranho })).status, 409, 'quem tem dependentes não passa a dependente');
  assert.equal((await api('PUT', 't/pacientes/' + mae, { responsavel_id: filho })).status, 409, 'nem ciclos');
  assert.equal((await api('POST', 't/pacientes', { nome: 'Novo Dependente', data_nasc: '2020-01-01', responsavel_id: filho })).status, 409);
  await ok('POST', 'users', { nome: 'Médica Portal', login: 'medportal', password: 'provisoria1', perfil: 'medico', medico_id: MED });
  D.run("UPDATE users SET trocar_pw=0 WHERE login='medportal'");
  await ok('POST', 'login', { login: 'medportal', password: 'provisoria1' }, 'medp');
  D.run('INSERT INTO pacientes_medicos (paciente_id, medico_id) VALUES (?,?) ON CONFLICT DO NOTHING', estranho, MED);
  assert.equal((await api('PUT', 't/pacientes/' + estranho, { responsavel_id: mae }, 'medp')).status, 403, 'o médico não liga dependentes');
  assert.equal((await api('PUT', 't/pacientes/' + estranho, { notas: 'x', responsavel_id: null }, 'medp')).status, 200, 'gravar a ficha sem mexer na ligação não é recusado');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='encarregado do paciente' AND detalhe=?", `paciente=${filho}: - → ${mae}`));
  // a ficha interna: o encarregado vê os dependentes; o dependente diz de quem é; a conta é do encarregado
  const fm = await ok('GET', `pacientes/${mae}/portal`);
  assert.deepEqual(fm.dependentes.map(d => [d.id, d.nome]), [[filha, 'Filha Dois'], [filho, 'Filho Um']]);
  assert.equal(fm.conta.estado, 'por_definir');
  assert.deepEqual((await ok('GET', `pacientes/${filho}/portal`)).conta, { estado: 'dependente', pw_em: null, de: { id: mae, nome: 'Mãe Encarregada' } });
  assert.equal((await api('POST', `pacientes/${filho}/portal`, { convite: true })).status, 409, 'o convite vai da ficha do encarregado');
  assert.equal((await api('POST', `pacientes/${filha}/portal`, { convite: true })).status, 409);
  assert.equal((await api('POST', `pacientes/${mae}/portal`, { convite: true }, 'medp')).status, 403);
  // o dependente não tem conta: pedir a ligação com um e-mail só dele não envia nada
  await ok('PUT', 't/pacientes/' + filha, { email: 'filha.dois@example.com' });
  semLimites(); let n = mails.length;
  assert.deepEqual((await portal('POST', '/api/recuperar', { email: 'filha.dois@example.com' })).body, { ok: true });
  await new Promise(r => setTimeout(r, 80)); assert.equal(mails.length, n);
  // a mãe entra: vê as três fichas, começa na sua
  await marcar(filho, 25, '10:00'); await marcar(filha, 26, '10:00'); await marcar(estranho, 27, '10:00');
  const s = await entrar(mailMae);
  assert.deepEqual([s.pessoa, s.pessoas], [mae, [{ id: mae, nome: 'Mãe Encarregada' }, { id: filha, nome: 'Filha Dois' }, { id: filho, nome: 'Filho Um' }]]);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.nome, 'Mãe Encarregada');
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.length, 0);
  // escolhe um filho (fica na sessão) ou diz a pessoa em cada pedido (cabeçalho X-Pessoa; em ligações, ?p=)
  for (const id of [estranho, A, 0, 'x']) assert.equal((await portal('POST', '/api/pessoa', { id }, s)).status, 404, 'só as pessoas da conta: ' + id);
  assert.equal((await portal('POST', '/api/pessoa', { id: filho }, s)).status, 200);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.nome, 'Filho Um');
  const doFilho = (await portal('GET', '/api/consultas', null, s)).body.proximas;
  assert.equal(doFilho.length, 1);
  const pe = id => ({ ...s, headers: { 'X-Pessoa': String(id) } });
  assert.equal((await portal('GET', '/api/perfil', null, pe(filha))).body.nome, 'Filha Dois');
  assert.equal((await portal('GET', '/api/perfil', null, pe(mae))).body.nome, 'Mãe Encarregada');
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.nome, 'Filho Um', 'o cabeçalho vale só para esse pedido');
  for (const id of [estranho, A, 999999, 'x', '']) assert.equal((await portal('GET', '/api/perfil', null, pe(id))).status, 404, 'X-Pessoa alheio: ' + id);
  assert.equal((await portal('GET', `/api/consultas/${doFilho[0].id}/ics?p=${filho}`, null, s)).status, 200);
  assert.equal((await portal('GET', `/api/consultas/${doFilho[0].id}/ics?p=${filha}`, null, s)).status, 404, 'a consulta é do irmão');
  assert.equal((await portal('GET', `/api/consultas/${doFilho[0].id}/ics?p=${estranho}`, null, s)).status, 404);
  // age pelo filho: confirma a consulta dele, edita-lhe a morada, pede uma marcação para a filha
  assert.equal((await portal('POST', `/api/consultas/${doFilho[0].id}/confirmar`, null, pe(filho))).status, 200);
  assert.equal((await portal('POST', `/api/consultas/${doFilho[0].id}/confirmar`, null, pe(filha))).status, 404);
  assert.equal((await portal('POST', '/api/perfil', { morada: 'Rua dos Filhos, 3' }, pe(filho))).status, 200);
  assert.deepEqual([(await ok('GET', 't/pacientes/' + filho)).morada, (await ok('GET', 't/pacientes/' + mae)).morada, (await ok('GET', 't/pacientes/' + filha)).morada], ['Rua dos Filhos, 3', null, null]);
  await ok('PUT', 't/servicos/' + SV, { portal: 1 });
  assert.equal((await portal('POST', '/api/pedido', { servico_id: SV }, pe(filha))).status, 200);
  assert.equal(D.get("SELECT paciente_id FROM contactos WHERE origem='Área do paciente' ORDER BY id DESC LIMIT 1").paciente_id, filha);
  D.run("DELETE FROM contactos WHERE origem='Área do paciente'"); await ok('PUT', 't/servicos/' + SV, { portal: 0 });
  // a receção desliga o filho: efeito no pedido seguinte (a sessão volta à própria ficha)
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: null, email: 'filho.um@example.com' });
  assert.equal((await portal('GET', '/api/perfil', null, pe(filho))).status, 404);
  assert.equal((await portal('GET', '/api/perfil', null, s)).body.nome, 'Mãe Encarregada');
  assert.deepEqual((await portal('GET', '/api/estado', null, s)).body.sessao.pessoas.map(p => p.id), [mae, filha]);
  // desativar um dependente também o tira; e uma conta que passa a dependente deixa de entrar (e a sessão aberta acaba)
  await ok('PUT', 't/pacientes/' + filha, { ativo: 0 });
  assert.deepEqual((await portal('GET', '/api/estado', null, s)).body.sessao.pessoas.map(p => p.id), [mae]);
  const sFilho = await entrar('filho.um@example.com');
  assert.equal(sFilho.pessoa, filho);
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: mae });
  assert.equal((await portal('GET', '/api/perfil', null, sFilho)).status, 401, 'a ficha passou a dependente: a conta dela acabou');
  semLimites();
  assert.equal((await portal('POST', '/api/entrar', { email: 'filho.um@example.com', password: PW })).status, 401);
  assert.deepEqual((await portal('GET', '/api/estado', null, s)).body.sessao.pessoas.map(p => p.id), [mae, filho]);
  // o e-mail em várias fichas não ligadas: a que tem dependentes é a dona; a receção vê na outra ficha de quem é a conta
  const gemea = await paciente({ nome: 'Outra Com O Mesmo Mail', data_nasc: '1950-01-01', email: mailMae });
  assert.equal(PORTAL.contaDe(mailMae).id, mae);
  assert.deepEqual((await ok('GET', `pacientes/${gemea}/portal`)).conta, { estado: 'outra', pw_em: null, de: { id: mae, nome: 'Mãe Encarregada' } });
  assert.equal((await api('POST', `pacientes/${gemea}/portal`, { convite: true })).status, 409);
  assert.equal((await portal('GET', '/api/perfil', null, pe(gemea))).status, 404, 'o mesmo e-mail não dá acesso à ficha: só a ligação feita pela receção');
  // o médico não recebe nomes de outras fichas por esta rota
  D.run('INSERT INTO pacientes_medicos (paciente_id, medico_id) VALUES (?,?) ON CONFLICT DO NOTHING', mae, MED);
  const vm = await ok('GET', `pacientes/${mae}/portal`, null, 'medp');
  assert.deepEqual([vm.dependentes, vm.conta.de], [[], null]);
  await ok('PUT', 't/pacientes/' + gemea, { ativo: 0 });
});

test('telemóveis: formato internacional (E.164); 9 dígitos sem indicativo são de Portugal', () => {
  const t = PORTAL.telemovelDe;
  assert.deepEqual(['912345678', '912 345 678', '+351 912 345 678', '00351912345678', '(+351) 912-345-678'].map(t), Array(5).fill('912345678'));
  assert.deepEqual(['+34 612 345 678', '0034612345678', '+44 7911 123456', '+55 (11) 91234-5678', '+1 415 555 2671'].map(t), ['+34612345678', '+34612345678', '+447911123456', '+5511912345678', '+14155552671']);
  for (const mau of ['', '212345678', '12345', '34612345678', '+351212345678', '+3519123', '+0123456789', '+1234567890123456', '912345678x', 'abc', '+', null, undefined, {}, '9'.repeat(41)]) assert.equal(t(mau), null, String(mau));
  assert.deepEqual(PORTAL.destinoDe(' Ana@Example.COM '), { canal: 'email', destino: 'ana@example.com' });
  assert.deepEqual(PORTAL.destinoDe('+34 612 345 678'), { canal: 'sms', destino: '+34612345678' });
});

test('data de nascimento obrigatória ao criar a ficha (API e conversão de contacto); as fichas antigas sem data continuam a poder ser editadas', async () => {
  for (const [corpo, msg] of [[{ nome: 'Sem Data' }, /data de nascimento é obrigatória/], [{ nome: 'Sem Data', data_nasc: '' }, /obrigatória/], [{ nome: 'Data Má', data_nasc: '1990-02-30' }, /não é uma data válida/],
    [{ nome: 'Data Má', data_nasc: '20/05/1990' }, /não é uma data válida/], [{ nome: 'Do Futuro', data_nasc: dia(1) }, /não pode ser no futuro/], [{ nome: 'Antigo', data_nasc: '1890-01-01' }, /120 anos/]]) {
    const r = await api('POST', 't/pacientes', corpo); assert.equal(r.status, 400, JSON.stringify(corpo)); assert.match(r.body.erro, msg);
  }
  const id = (await ok('POST', 't/pacientes', { nome: 'Com Data', data_nasc: DIA0 })).id; // nasceu hoje
  assert.equal((await api('PUT', 't/pacientes/' + id, { data_nasc: dia(2) })).status, 400);
  assert.equal((await api('PUT', 't/pacientes/' + id, { data_nasc: '2030-13-01' })).status, 400);
  // ficha antiga (importada) sem data: editar outros campos não é bloqueado
  D.run('UPDATE pacientes SET data_nasc=NULL WHERE id=?', id);
  assert.equal((await ok('PUT', 't/pacientes/' + id, { notas: 'ficha importada', data_nasc: '' })).data_nasc, null);
  assert.equal((await ok('PUT', 't/pacientes/' + id, { data_nasc: '1975-03-09' })).data_nasc, '1975-03-09');
  // contacto do Comercial → paciente: sem data não cria (o cliente pergunta-a); com data inválida, 400
  const c = (await ok('POST', 'comercial/contactos', { nome: 'Contacto Sem Data', telemovel: '910000777' })).id;
  assert.deepEqual(await ok('POST', `comercial/contactos/${c}/paciente`, { criar: true }), { falta: 'data_nasc' });
  assert.equal((await api('POST', `comercial/contactos/${c}/paciente`, { criar: true, data_nasc: dia(3) })).status, 400);
  const r = await ok('POST', `comercial/contactos/${c}/paciente`, { criar: true, data_nasc: '1991-04-05' });
  assert.equal(r.criado, true);
  assert.equal((await ok('GET', 't/pacientes/' + r.paciente.id)).data_nasc, '1991-04-05');
});

// ---------- 5. consultas, faturas e isolamento ----------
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
  assert.deepEqual(Object.keys(p).sort(), ['cod_postal', 'data_nasc', 'data_nasc_fixa', 'email', 'nif_fixo', 'email_ok', 'entidades', 'foto', 'localidade', 'morada', 'nif', 'nome', 'seguro', 'sms_ok', 'telemovel'].sort());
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

test('data de nascimento: depois de preenchida só a receção a muda; numa ficha antiga sem data o paciente preenche-a uma vez', async () => {
  const r = await portal('POST', '/api/perfil', { data_nasc: '1984-07-09', morada: 'Rua Nova, 7' }, cA);
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'data_nasc'); assert.match(r.body.erro, /só pode ser corrigida pela receção/);
  const p = (await portal('GET', '/api/perfil', null, cA)).body;
  assert.deepEqual([p.data_nasc, p.data_nasc_fixa, p.morada], ['1980-05-20', true, 'Rua Nova, 6'], 'nada mudou');
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: '1980-05-20', morada: 'Rua Nova, 7' }, cA)).status, 200, 'a mesma data (o formulário reenvia-a) não é recusada');
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: '' }, cA)).status, 409, 'nem apagar');
  // ficha antiga, sem data
  D.run('UPDATE pacientes SET data_nasc=NULL WHERE id=?', A);
  assert.equal((await portal('GET', '/api/perfil', null, cA)).body.data_nasc_fixa, false);
  for (const [mau, porque] of [[dia(1), 'amanhã'], ['2099-01-01', 'futuro'], ['1900-01-01', 'mais de 120 anos'], ['1990-02-30', 'dia que não existe'], ['1990-13-01', 'mês'], ['01/02/1990', 'formato'], ['ontem', 'texto']]) {
    assert.equal((await portal('POST', '/api/perfil', { data_nasc: mau }, cA)).status, 400, porque);
  }
  assert.equal((await ok('GET', 't/pacientes/' + A)).data_nasc, null);
  assert.deepEqual((({ data_nasc, data_nasc_fixa }) => [data_nasc, data_nasc_fixa])((await portal('POST', '/api/perfil', { data_nasc: '1984-07-09' }, cA)).body), ['1984-07-09', true]);
  assert.equal((await portal('POST', '/api/perfil', { data_nasc: '1984-07-10' }, cA)).status, 409, 'só uma vez');
  assert.equal((await ok('GET', 't/pacientes/' + A)).data_nasc, '1984-07-09');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: dados alterados pelo paciente' AND detalhe LIKE ?", `paciente=${A} data_nasc: «» → «1984-07-09»`));
});

test('mudar o e-mail da conta: pede a palavra-passe atual e um código enviado ao NOVO e-mail; o antigo é avisado e deixa de entrar; um e-mail de outra ficha é recusado sem dizer que existe', async () => {
  const antigo = (await ok('GET', 't/pacientes/' + A)).email, novo = 'amelia.nova@example.com', mailB = (await ok('GET', 't/pacientes/' + B)).email;
  semLimites();
  for (const mau of [{ campo: 'email', valor: 'x' }, { campo: 'email', valor: '910000000' }, { campo: 'nif', valor: novo }, { campo: 'telemovel', valor: novo }]) assert.equal((await portal('POST', '/api/perfil/contacto', { ...mau, atual: PW }, cA)).status, 400);
  let n = mails.length;
  // sem a palavra-passe atual (uma sessão esquecida aberta) não se muda o e-mail com que se entra
  for (const atual of [undefined, '', 'errada errada']) { semLimites(); const r = await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: novo, atual }, cA); assert.equal(r.status, 401); assert.equal(r.body.codigo, 'pw'); }
  semLimites();
  const alheio = await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: mailB.toUpperCase(), atual: PW }, cA);
  assert.equal(alheio.status, 409); assert.equal(alheio.body.erro, 'Não foi possível usar este e-mail. Fale com a receção.');
  await new Promise(r2 => setTimeout(r2, 80)); assert.equal(mails.length, n, 'nenhum código saiu');
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: novo, atual: PW }, cA)).status, 200);
  await ate(() => mails.length === n + 1);
  assert.equal(mails.at(-1).para, novo, 'o código vai para o contacto NOVO');
  assert.match(textoDe(mails.at(-1).bruto), /código para confirmar o novo e-mail/);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, antigo, 'ainda não mudou');
  const codigo = codigoDoMail(novo);
  // o código é da sessão e do paciente que o pediram: B não o usa, nem serve para outro endereço
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cB)).status, 401);
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: 'outro@example.com', codigo }, cA)).status, 401);
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo: codigo === '111111' ? '222222' : '111111' }, cA)).status, 401);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, antigo);
  // uma ligação de palavra-passe pedida para o e-mail antigo deixa de servir depois da mudança; e a outra sessão aberta termina
  D.run("DELETE FROM portal_codigos WHERE finalidade='pw'"); n = mails.length;
  await portal('POST', '/api/recuperar', { email: antigo }); await ate(() => mails.length === n + 1);
  const ligAntiga = ligacaoDoMail(antigo).token, outra = await entrar(antigo);
  const r = await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cA);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.email, novo);
  assert.equal((await ok('GET', 't/pacientes/' + A)).email, novo);
  await ate(() => mails.at(-1).para === antigo);
  assert.match(textoDe(mails.at(-1).bruto), /O e-mail da sua ficha na Clínica de Teste foi alterado na Área do paciente\. Se não foi você, ligue já para a clínica: 220000000/);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: contacto alterado pelo paciente' AND detalhe=?", `paciente=${A} email: «${antigo}» → «${novo}»`));
  assert.equal((await portal('GET', '/api/perfil', null, cA)).status, 200, 'a sessão que mudou continua');
  assert.equal((await portal('GET', '/api/perfil', null, outra)).status, 401, 'as outras terminam');
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'email', valor: novo, codigo }, cA)).status, 401, 'uso único');
  semLimites();
  assert.equal((await portal('POST', '/api/definir', { token: ligAntiga, password: 'tomada pelo antigo' })).status, 401);
  assert.equal((await portal('POST', '/api/entrar', { email: antigo, password: PW })).status, 401, 'o e-mail antigo já não entra');
  assert.equal((await entrar(novo)).pessoa, A, 'o novo entra, com a mesma palavra-passe');
  mailA = novo;
});

test('mudar o telemóvel: o código vai por SMS para o número novo (também estrangeiro) e o antigo recebe o aviso', async () => {
  const antigo = (await ok('GET', 't/pacientes/' + A)).telemovel, novo = '913333444';
  semLimites();
  for (const mau of ['212345678', '34612345678', '+12', 'abc']) assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'telemovel', valor: mau }, cA)).status, 400, mau);
  let n = sms.length;
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'telemovel', valor: '+351 913 333 444' }, cA)).status, 200, 'o telemóvel não pede a palavra-passe');
  await ate(() => sms.length === n + 1);
  assert.equal(sms.at(-1).corpo.recipient, '351' + novo);
  const r = await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'telemovel', valor: novo, codigo: codigoDoSms(novo) }, cA);
  assert.equal(r.status, 200); assert.equal(r.body.telemovel, novo);
  await ate(() => sms.at(-1).corpo.recipient === '351' + antigo);
  assert.match(sms.at(-1).corpo.content, /^O telemóvel da sua ficha na Clínica de Teste foi alterado/);
  // número espanhol: guardado em formato internacional e enviado ao fornecedor de SMS com o indicativo certo
  semLimites(); n = sms.length;
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'telemovel', valor: '0034 612 345 678' }, cA)).status, 200);
  await ate(() => sms.length === n + 1);
  assert.equal(sms.at(-1).corpo.recipient, '34612345678');
  const cod = /\b(\d{6})\b/.exec(sms.at(-1).corpo.content)[1];
  assert.equal((await portal('POST', '/api/perfil/contacto/confirmar', { campo: 'telemovel', valor: '+34612345678', codigo: cod }, cA)).body.telemovel, '+34612345678');
  assert.equal((await ok('GET', 't/pacientes/' + A)).telemovel, '+34612345678');
  await ate(() => sms.at(-1).corpo.recipient === '351' + novo); // o aviso ao número anterior
  // e as mensagens da clínica chegam-lhe: um aviso manual sai para o número estrangeiro
  await ok('PUT', 't/pacientes/' + A, { sms_ok: 1 });
  const modelo = (await ok('POST', 't/sms_modelos', { nome: 'Olá estrangeiro', texto: 'Olá {primeiro_nome}', ativo: 1 })).id; n = sms.length;
  await ok('POST', 'sms/enviar', { modelo_id: modelo, canais: ['sms'], paciente_ids: [A], enviar: true });
  await ate(() => sms.length === n + 1);
  assert.equal(sms.at(-1).corpo.recipient, '34612345678');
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
  assert.equal((await api('PUT', 't/pacientes/' + A, { foto: 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') })).status, 400, 'a ficha só aceita uma imagem');
  D.run('UPDATE pacientes SET foto=? WHERE id=?', 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64'), A); // um valor antigo, de antes da validação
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

// ---------- 9. desmarcar e mudar a data; conta própria do dependente ----------
const marcacao = id => ok('GET', 'marcacoes/' + id);
test('por pedido: desmarcar e pedir outra data são o pedido de desmarcação das mensagens; antecedência mínima e limites levam a "ligue para a clínica"', async () => {
  relogio(42, '09:00'); // terça-feira
  await ok('PUT', 'config', { portal_modo: 'pedido' }); await ok('PUT', 't/servicos/' + SV, { portal: 1 });
  const P = await paciente({ nome: 'Paula Pedido' }), s = await entrar(`p${seq}@example.com`);
  const perto = await marcar(P, 42, '15:00'), m1 = await marcar(P, 44, '10:00');
  let r = (await portal('GET', '/api/consultas', null, s)).body;
  assert.deepEqual(r.alterar, { horas: 24, desmarcar: 'pedido' });
  assert.deepEqual(r.proximas.map(m => [m.id, m.pode_alterar, m.mudar]), [[perto, false, 'pedido'], [m1, true, 'pedido']]);
  assert.ok(r.passadas.every(m => m.mudar === null && m.pode_alterar === false));
  // dentro das 24 h: nem desmarcar nem mudar; confirmar continua a poder
  for (const acao of ['desmarcar', 'remarcar']) {
    const x = await portal('POST', `/api/consultas/${perto}/${acao}`, { motivo: 'x' }, s);
    assert.equal(x.status, 409, acao); assert.equal(x.body.codigo, 'prazo'); assert.match(x.body.erro, /menos de 24 horas.*Ligue para a clínica: 220000000\./);
  }
  assert.equal((await marcacao(perto)).desmarcar_em, null);
  assert.equal((await portal('POST', `/api/consultas/${perto}/confirmar`, null, s)).status, 200);
  await ok('PUT', 'config', { portal_alterar_h: '2' });
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas[0].pode_alterar, true, 'a antecedência é a que a administração configurar');
  await ok('PUT', 'config', { portal_alterar_h: '24' });
  // pedir outra data: fica o pedido na marcação (não se apaga nem liberta o horário) e a receção vê-o onde vê os pedidos de desmarcação
  r = await portal('POST', `/api/consultas/${m1}/remarcar`, { motivo: '=De tarde,\nse der' }, s);
  assert.deepEqual([r.status, r.body], [200, { ok: true, pedido: true }]);
  let m = await marcacao(m1);
  assert.ok(m.desmarcar_em); assert.equal(m.desmarcar_motivo, 'Pede outra data: De tarde, se der'); assert.equal(m.inicio, `${dia(44)}T10:00`);
  assert.ok((await ok('GET', 'listagens/pedidos-desmarcacao')).rows.some(x => x.id === m1));
  assert.ok((await ok('GET', 'comercial/hoje')).itens.some(i => i.tipo === 'desmarcacao' && i.marcacao_id === m1));
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.find(x => x.id === m1).pediu_desmarcar, true);
  // limite de pedidos de outra data por consulta (3): o 4.º manda ligar
  for (let i = 0; i < 2; i++) {
    assert.equal((await portal('POST', `/api/consultas/${m1}/confirmar`, null, s)).status, 200); // "afinal posso ir"
    assert.equal((await portal('POST', `/api/consultas/${m1}/remarcar`, {}, s)).status, 200);
  }
  assert.equal((await marcacao(m1)).desmarcar_motivo, 'Pede outra data');
  assert.equal((await portal('POST', `/api/consultas/${m1}/confirmar`, null, s)).status, 200);
  r = await portal('POST', `/api/consultas/${m1}/remarcar`, {}, s);
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'limite'); assert.match(r.body.erro, /3 vezes.*ligue para a clínica: 220000000/);
  assert.equal((await marcacao(m1)).desmarcar_em, null);
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.find(x => x.id === m1).mudar, 'limite');
  // desmarcar: o mesmo pedido; 3 em 30 dias, a 4.ª manda ligar; passados os 30 dias volta a poder
  const ms = []; for (const h of ['11:00', '12:00', '13:00', '14:00']) ms.push(await marcar(P, 45, h));
  for (const id of ms.slice(0, 3)) assert.deepEqual((await portal('POST', `/api/consultas/${id}/desmarcar`, { motivo: 'Não posso' }, s)).body, { ok: true, desmarcada: false });
  m = await marcacao(ms[0]);
  assert.ok(m.desmarcar_em); assert.equal(m.desmarcar_motivo, 'Não posso'); assert.notEqual(m.estado_categoria, 'INATIVAS');
  assert.equal((await portal('POST', `/api/consultas/${ms[0]}/desmarcar`, { motivo: 'Outro motivo' }, s)).status, 200, 'mudar o motivo de um pedido feito não conta');
  r = await portal('POST', `/api/consultas/${ms[3]}/desmarcar`, {}, s);
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'limite'); assert.match(r.body.erro, /3 consultas nos últimos 30 dias.*ligue para a clínica/);
  await ok('PUT', 'config', { portal_max_desmarcacoes: '4' });
  assert.equal((await portal('POST', `/api/consultas/${ms[3]}/desmarcar`, {}, s)).status, 200);
  await ok('PUT', 'config', { portal_max_desmarcacoes: '3' });
  // isolamento: outra conta, X-Pessoa alheio, ids que não existem e pedidos de outra origem
  const O = await paciente({ nome: 'Outro Qualquer' }), so = await entrar(`p${seq}@example.com`), mo = await marcar(O, 46, '10:00');
  for (const acao of ['desmarcar', 'remarcar']) {
    assert.equal((await portal('POST', `/api/consultas/${mo}/${acao}`, {}, s)).status, 404, acao + ' de consulta alheia');
    assert.equal((await portal('POST', `/api/consultas/999999/${acao}`, {}, s)).status, 404);
    assert.equal((await portal('POST', `/api/consultas/${mo}/${acao}`, {}, { ...s, headers: { 'X-Pessoa': String(O) } })).status, 404, 'X-Pessoa alheio');
    assert.equal((await portal('POST', `/api/consultas/${mo}/${acao}`, {}, { ...so, headers: { Origin: 'https://atacante.example' } })).status, 403);
    assert.equal((await portal('POST', `/api/consultas/${mo}/${acao}`, {})).status, 401);
  }
  assert.equal((await marcacao(mo)).desmarcar_em, null);
});

test('direta: desmarcar liberta mesmo a vaga; mudar a data move a mesma consulta numa só transação (se a vaga nova falhar, fica a antiga)', async () => {
  relogio(42, '09:00');
  await ok('PUT', 'config', { portal_modo: 'direta', portal_max_futuras: '5' });
  const P = await paciente({ nome: 'Dora Direta' }), s = await entrar(`p${seq}@example.com`);
  const O = await paciente({ nome: 'Olavo Ocupa' }), so = await entrar(`p${seq}@example.com`);
  const gab = D.get('SELECT id FROM gabinetes WHERE ativo=1').id; // só há um gabinete ativo: a consulta do Olavo ocupa-o na sexta às 14:00
  const ocupa = await marcar(O, 45, '14:00', { fim: `${dia(45)}T14:30`, gabinete_id: gab });
  const md = await marcar(P, 44, '10:00', { fim: `${dia(44)}T10:30`, gabinete_id: gab });
  const impl = await marcar(P, 48, '10:00', { servico_id: SVNAO, fim: `${dia(48)}T11:00` });
  let r = (await portal('GET', '/api/consultas', null, s)).body;
  assert.deepEqual(r.alterar, { horas: 24, desmarcar: 'direta' });
  assert.deepEqual(r.proximas.map(m => [m.id, m.mudar]), [[md, 'direta'], [impl, 'pedido']], 'um tratamento que o paciente não pode marcar muda-se por pedido');
  // vagas para mudar: a própria consulta não ocupa o seu lugar; o que está ocupado por outros não aparece
  const vg = async (q, ses = s) => portal('GET', `/api/vagas?${q}`, null, ses);
  r = (await vg(`remarcar=${md}&medico_id=0`)).body;
  const horas = d => (r.dias.find(x => x.dia === d) || { horas: [] }).horas.map(h => h.hora);
  assert.ok(horas(dia(44)).includes('10:00') && horas(dia(44)).includes('10:30'));
  assert.ok(!horas(dia(45)).includes('14:00') && horas(dia(45)).includes('15:00'));
  assert.ok(!(await vg(`servico_id=${SV}&medico_id=0`, so)).body.dias.find(x => x.dia === dia(44)).horas.some(h => h.hora === '10:00'), 'para os outros, o lugar está ocupado');
  assert.equal((await vg(`remarcar=${impl}`)).status, 409);
  for (const q of [`remarcar=${ocupa}`, 'remarcar=999999', 'remarcar=x', 'remarcar=']) assert.equal((await vg(q)).status, 404, q);
  // a vaga nova já não existe (outro ocupou-a entretanto): mensagem, e a consulta fica exatamente como estava
  const mudar = (id, corpo, ses = s) => portal('POST', `/api/consultas/${id}/remarcar`, corpo, ses);
  const antes = await marcacao(md);
  r = await mudar(md, { inicio: `${dia(45)}T14:00`, medico_id: 0 });
  assert.equal(r.status, 409); assert.deepEqual(r.body, { erro: 'Esse horário já não está disponível. Escolha outro.', codigo: 'indisponivel' });
  for (const inicio of [`${dia(42)}T16:00`, `${dia(46)}T10:00`, `${dia(45)}T08:00`]) assert.equal((await mudar(md, { inicio })).body.codigo, 'indisponivel', inicio);
  for (const inicio of ['', 'amanhã', null]) assert.equal((await mudar(md, { inicio })).status, 400);
  assert.equal((await mudar(md, { inicio: `${dia(45)}T15:00`, medico_id: 999999 })).status, 400);
  assert.deepEqual(await marcacao(md), antes);
  assert.equal(D.get('SELECT COUNT(*) n FROM portal_alteracoes WHERE marcacao_id=?', md).n, 0, 'uma tentativa falhada não conta para o limite');
  // muda: a mesma marcação, na vaga nova, com o médico escolhido; a antiga fica livre; uma consulta confirmada volta a "Marcada"
  assert.equal((await portal('POST', `/api/consultas/${md}/confirmar`, null, s)).status, 200);
  assert.equal((await marcacao(md)).estado_nome, 'Confirmada');
  r = await mudar(md, { inicio: `${dia(45)}T15:00`, medico_id: MED2, motivo: 'Tenho um exame' });
  assert.deepEqual([r.status, r.body], [200, { ok: true, id: md }]);
  let m = await marcacao(md);
  assert.deepEqual([m.inicio, m.fim, m.medico_id, m.servico_id, m.estado_nome, m.confirmada_em, m.remarcacoes, m.paciente_id], [`${dia(45)}T15:00`, `${dia(45)}T15:30`, MED2, SV, 'Marcada', null, 1, P]);
  assert.equal(D.get('SELECT COUNT(*) n FROM marcacoes WHERE paciente_id=?', P).n, 2, 'não se criou outra marcação');
  assert.ok((await vg(`servico_id=${SV}&medico_id=0`, so)).body.dias.find(x => x.dia === dia(44)).horas.some(h => h.hora === '10:00'), 'a vaga antiga ficou livre');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: data mudada pelo paciente' AND detalhe=?", `paciente=${P} marcação=${md} ${dia(44)}T10:00 → ${dia(45)}T15:00 «Tenho um exame»`));
  assert.ok((await ok('GET', `pacientes/${P}/resumo`)).medicos.some(x => x.medico_id === MED2), 'o médico novo fica com acesso à ficha');
  // limite: 3 mudanças por consulta
  assert.equal((await mudar(md, { inicio: `${dia(45)}T16:00` })).status, 200);
  assert.equal((await mudar(md, { inicio: `${dia(45)}T16:30` })).status, 200);
  r = await mudar(md, { inicio: `${dia(45)}T17:00` });
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'limite');
  assert.equal((await marcacao(md)).inicio, `${dia(45)}T16:30`);
  assert.equal((await portal('GET', '/api/consultas', null, s)).body.proximas.find(x => x.id === md).mudar, 'limite');
  // tratamento não marcável: em direta, mudar a data é o pedido à receção
  assert.deepEqual((await mudar(impl, { motivo: 'Mais tarde' })).body, { ok: true, pedido: true });
  assert.equal((await marcacao(impl)).desmarcar_motivo, 'Pede outra data: Mais tarde');
  // dupla submissão de "desmarcar": a primeira desmarca, a segunda já não encontra uma consulta ativa
  const [d1, d2] = await Promise.all([1, 2].map(() => portal('POST', `/api/consultas/${md}/desmarcar`, { motivo: '@Afinal não preciso' }, s)));
  assert.deepEqual([d1.status, d2.status].sort(), [200, 409]);
  assert.deepEqual([d1, d2].find(x => x.status === 200).body, { ok: true, desmarcada: true });
  m = await marcacao(md);
  assert.deepEqual([m.estado_nome, m.estado_categoria, m.desmarcar_motivo, m.inicio], ['Desmarcada', 'INATIVAS', 'Afinal não preciso', `${dia(45)}T16:30`]);
  assert.ok(!(await ok('GET', 'listagens/pedidos-desmarcacao')).rows.some(x => x.id === md), 'não é um pedido por tratar: já está desmarcada');
  r = (await portal('GET', '/api/consultas', null, s)).body;
  assert.ok(!r.proximas.some(x => x.id === md)); assert.equal(r.passadas.find(x => x.id === md).estado, 'Desmarcada');
  assert.ok((await vg(`servico_id=${SV}&medico_id=0`, so)).body.dias.find(x => x.dia === dia(45)).horas.some(h => h.hora === '16:30'), 'a vaga ficou livre');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: consulta desmarcada pelo paciente' AND detalhe LIKE ?", `paciente=${P} marcação=${md}%`));
  assert.equal((await mudar(md, { inicio: `${dia(45)}T17:00` })).status, 409, 'uma consulta desmarcada já não muda');
  // isolamento
  for (const ses of [so, { ...s, headers: { 'X-Pessoa': String(O) } }]) {
    assert.equal((await mudar(impl, { inicio: `${dia(45)}T17:00` }, ses)).status, 404);
    assert.equal((await portal('POST', `/api/consultas/${impl}/desmarcar`, {}, ses)).status, 404);
    assert.equal((await vg(`remarcar=${impl}`, ses)).status, 404);
  }
  await ok('PUT', 'config', { portal_modo: 'pedido', portal_max_futuras: '2' });
});

test('dependente desligado a meio da sessão: o encarregado deixa de poder desmarcar, mudar a data ou ver vagas por ele', async () => {
  relogio(42, '09:00');
  await ok('PUT', 'config', { portal_modo: 'direta' });
  const mae = await paciente({ nome: 'Marta Mãe' }), mailMae = `p${seq}@example.com`;
  const filho = await paciente({ nome: 'Fausto Filho', data_nasc: '2020-01-02', email: null });
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: mae });
  const gab = D.get('SELECT id FROM gabinetes WHERE ativo=1').id;
  const c1 = await marcar(filho, 49, '10:00', { fim: `${dia(49)}T10:30`, gabinete_id: gab }), c2 = await marcar(filho, 49, '12:00', { fim: `${dia(49)}T12:30`, gabinete_id: gab });
  const s = await entrar(mailMae), pe = { ...s, headers: { 'X-Pessoa': String(filho) } };
  assert.equal((await portal('POST', `/api/consultas/${c1}/remarcar`, { inicio: `${dia(49)}T15:00` }, s)).status, 404, 'sem dizer a pessoa, a consulta do filho não é da mãe');
  assert.equal((await portal('GET', `/api/vagas?remarcar=${c1}`, null, pe)).status, 200);
  assert.equal((await portal('POST', `/api/consultas/${c1}/remarcar`, { inicio: `${dia(49)}T15:00` }, pe)).status, 200, 'a mãe muda a data pelo filho');
  assert.equal((await portal('POST', '/api/pessoa', { id: filho }, s)).status, 200); // e fica com o filho escolhido na sessão
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: null });
  for (const ses of [pe, s]) {
    assert.equal((await portal('GET', `/api/vagas?remarcar=${c2}`, null, ses)).status, 404);
    assert.equal((await portal('POST', `/api/consultas/${c2}/remarcar`, { inicio: `${dia(49)}T16:00` }, ses)).status, 404);
    assert.equal((await portal('POST', `/api/consultas/${c2}/desmarcar`, {}, ses)).status, 404);
    assert.equal((await portal('POST', `/api/consultas/${c1}/desmarcar`, {}, ses)).status, 404);
  }
  const m = await marcacao(c2);
  assert.deepEqual([m.inicio, m.estado_categoria, m.desmarcar_em], [`${dia(49)}T12:00`, 'OUTRAS', null]);
  await ok('PUT', 'config', { portal_modo: 'pedido' });
});

test('conta própria do dependente: só com e-mail só dele; entra e vê só a sua ficha; o encarregado continua a vê-la; desligado, a conta mantém-se', async () => {
  const mae = await paciente({ nome: 'Elsa Encarregada' }), mailMae = `p${seq}@example.com`;
  const filho = await paciente({ nome: 'Duarte Dependente', data_nasc: '2012-03-04', email: mailMae }), irma = await paciente({ nome: 'Irene Irmã', data_nasc: '2014-05-06', email: null });
  const outro = await paciente({ nome: 'Xavier Estranho' }), mailOutro = `p${seq}@example.com`;
  const permitir = (id, v, quem) => api('POST', `pacientes/${id}/portal`, { conta_propria: v }, quem);
  assert.equal((await permitir(outro, true)).status, 409, 'só para dependentes');
  for (const id of [filho, irma]) await ok('PUT', 't/pacientes/' + id, { responsavel_id: mae });
  let f = await ok('GET', `pacientes/${filho}/portal`);
  assert.deepEqual([f.conta.estado, f.encarregado, f.conta_propria.ativa], ['dependente', { id: mae, nome: 'Elsa Encarregada' }, false]);
  assert.match(f.conta_propria.impedimento, /mesmo do encarregado/);
  assert.deepEqual([(await ok('GET', `pacientes/${mae}/portal`)).encarregado, (await ok('GET', `pacientes/${mae}/portal`)).conta_propria], [null, null]);
  // o que impede: e-mail do encarregado, sem e-mail, e-mail que está noutra ficha ativa; e só a receção e o administrador
  let r = await permitir(filho, true); assert.equal(r.status, 409); assert.match(r.body.erro, /mesmo do encarregado/);
  r = await permitir(irma, true); assert.equal(r.status, 409); assert.match(r.body.erro, /Falta um e-mail/);
  await ok('PUT', 't/pacientes/' + filho, { email: mailOutro });
  r = await permitir(filho, true); assert.equal(r.status, 409); assert.match(r.body.erro, /noutra ficha ativa/);
  await ok('PUT', 't/pacientes/' + filho, { email: 'Duarte.D@example.com' });
  assert.equal((await permitir(filho, true, 'medp')).status, 403);
  assert.equal(PORTAL.contaDe('duarte.d@example.com'), null, 'sem a permissão, o dependente não tem conta');
  assert.equal((await api('PUT', 't/pacientes/' + filho, { conta_propria: 1 })).body.conta_propria, 0, 'não se liga pelo CRUD genérico');
  // permitida: a conta está por ativar, o convite sai para o e-mail dele
  f = (await permitir(filho, true)).body;
  assert.deepEqual([f.conta.estado, f.conta_propria, f.encarregado.id], ['por_definir', { ativa: true, impedimento: null }, mae]);
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='Área do paciente: conta própria do dependente' AND detalhe=?", `paciente=${filho}: permitida`));
  const n = mails.length;
  assert.equal((await api('POST', `pacientes/${filho}/portal`, { convite: true })).status, 200);
  await ate(() => mails.length === n + 1); assert.equal(mails.at(-1).para, 'duarte.d@example.com');
  semLimites();
  r = await portal('POST', '/api/definir', { token: ligacaoDoMail('duarte.d@example.com').token, password: PW });
  assert.equal(r.status, 200);
  const sf = { cookie: r.headers.get('set-cookie').split(';')[0] };
  // o dependente vê SÓ a sua ficha
  assert.deepEqual([r.body.pessoa, r.body.pessoas], [filho, [{ id: filho, nome: 'Duarte Dependente' }]]);
  assert.equal((await portal('GET', '/api/perfil', null, sf)).body.nome, 'Duarte Dependente');
  const cIrma = await marcar(irma, 60, '10:00'), cMae = await marcar(mae, 60, '11:00'), cFilho = await marcar(filho, 60, '12:00');
  for (const id of [mae, irma, outro]) {
    const pe = { ...sf, headers: { 'X-Pessoa': String(id) } };
    for (const c of ['/api/perfil', '/api/consultas', '/api/marcar', `/api/consultas/${cIrma}/ics`, `/api/vagas?remarcar=${cIrma}`]) assert.equal((await portal('GET', c, null, pe)).status, 404, `${c} como ${id}`);
    assert.equal((await portal('POST', '/api/pessoa', { id }, sf)).status, 404);
  }
  for (const c of [cIrma, cMae]) for (const acao of ['confirmar', 'desmarcar', 'remarcar']) assert.equal((await portal('POST', `/api/consultas/${c}/${acao}`, {}, sf)).status, 404);
  assert.deepEqual((await portal('GET', '/api/consultas', null, sf)).body.proximas.map(x => x.id), [cFilho]);
  // o encarregado continua a ver a ficha dele, mas não lhe muda o e-mail (é a conta do dependente) nem fica com ele
  const sm = await entrar(mailMae), pf = { ...sm, headers: { 'X-Pessoa': String(filho) } };
  assert.deepEqual(sm.pessoas.map(p => p.id), [mae, filho, irma]);
  assert.equal((await portal('GET', '/api/perfil', null, pf)).body.email, 'Duarte.D@example.com');
  r = await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: 'mae.outro@example.com' }, pf);
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'conta_propria');
  r = await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: 'duarte.d@example.com', atual: PW }, sm);
  assert.equal(r.status, 409); assert.equal(r.body.erro, 'Não foi possível usar este e-mail. Fale com a receção.');
  r = await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: 'duarte.d@example.com' }, { ...sm, headers: { 'X-Pessoa': String(irma) } });
  assert.equal(r.status, 409, 'nem o põe na ficha de outro dependente');
  // desligado do encarregado (fez 18 anos): a conta própria mantém-se, com a mesma sessão; a mãe deixa de o ver
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: null });
  assert.equal((await portal('GET', '/api/perfil', null, sf)).status, 200);
  assert.equal((await portal('GET', '/api/perfil', null, pf)).status, 404);
  assert.equal((await ok('GET', `pacientes/${filho}/portal`)).conta.estado, 'ativa');
  // ligado outra vez e retirada a permissão: a conta dele acaba (sessão e palavra-passe); volta a entrar só o encarregado
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: mae });
  assert.equal((await portal('GET', '/api/perfil', null, sf)).status, 200, 'a permissão continua na ficha');
  f = (await permitir(filho, false)).body;
  assert.deepEqual([f.conta.estado, f.conta_propria.ativa], ['dependente', false]);
  assert.equal((await portal('GET', '/api/perfil', null, sf)).status, 401);
  semLimites();
  assert.equal((await portal('POST', '/api/entrar', { email: 'duarte.d@example.com', password: PW })).status, 401);
  assert.equal((await portal('GET', '/api/perfil', null, pf)).status, 200);
  // a receção muda-lhe o e-mail para um que não é só dele: a permissão cai
  assert.equal((await permitir(filho, true)).status, 200);
  await ok('PUT', 't/pacientes/' + filho, { email: mailMae });
  f = await ok('GET', `pacientes/${filho}/portal`);
  assert.deepEqual([f.conta.estado, f.conta_propria.ativa], ['dependente', false]);
  assert.equal(PORTAL.contaDe(mailMae).id, mae, 'o e-mail em várias fichas: a conta continua a ser do encarregado');
  // o médico não recebe o nome do encarregado por esta rota
  D.run('INSERT INTO pacientes_medicos (paciente_id, medico_id) VALUES (?,?) ON CONFLICT DO NOTHING', filho, MED);
  const vm = await ok('GET', `pacientes/${filho}/portal`, null, 'medp');
  assert.deepEqual([vm.encarregado, vm.conta_propria, vm.conta.de], [null, null, null]);
});
