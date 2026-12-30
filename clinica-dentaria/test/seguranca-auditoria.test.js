'use strict';
// Testes da auditoria de segurança: cada um reproduz, pela superfície HTTP, um ataque que funcionava antes da correção correspondente.
// (Os restantes controlos — CSRF, IDOR do médico, encarregados, uma só utilização das ligações, etc. — já têm testes nos ficheiros dos módulos.)
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-auditoria-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.TRUST_PROXY = '1'; // o endereço de quem pede vem do proxy (X-Forwarded-For): os testes fazem pedidos de vários endereços
process.env.PORTAL_ATRASO_MS = '150'; // o atraso mínimo comum de «recuperar» (em produção 1,2 a 2 s)
const { server } = require('../server');
const D = require('../db');
const PORTAL = require('../portal');
const COM = require('../comunicacao');
const http = require('node:http');
const crypto = require('node:crypto');

let base, smtp, smtpAtraso = 0, seq = 0;
const mails = [], sess = {};
async function api(metodo, url, corpo, quem = 'admin', headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: sess[quem] || '', ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) sess[quem] = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
async function portal(metodo, caminho, corpo, { cookie = '', headers = {}, ip } = {}) {
  const r = await fetch(base + '/portal' + caminho, { method: metodo, redirect: 'manual', headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie, ...(ip && { 'X-Forwarded-For': ip }), ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  let body = await r.text(); if (/json/.test(r.headers.get('content-type') || '')) body = JSON.parse(body);
  return { status: r.status, body, headers: r.headers };
}
const semLimites = () => D.run("DELETE FROM tentativas_login WHERE chave LIKE 'portal:%'");
const ate = async cond => { for (let i = 0; i < 400 && !cond(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(cond(), 'à espera do envio'); };
const textoDe = bruto => { const m = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(bruto); return m ? Buffer.from(m[1], 'base64').toString('utf8') : bruto.replace(/=\r\n/g, ''); };
const tokenDoMail = para => /#definir=([\w-]{43})/.exec(textoDe(mails.filter(x => x.para === para).at(-1).bruto))[1];
const paciente = async (extra = {}) => { seq++; return (await ok('POST', 't/pacientes', { nome: `Auditado${seq} Teste`, data_nasc: '1980-05-20', telemovel: '9100003' + String(seq).padStart(2, '0'), email: `aud${seq}@example.com`, ...extra })).id; };
const PW = 'palavra-passe de teste';
let hashPW;
const darPw = pid => D.run('INSERT INTO portal_contas (paciente_id, pass_hash) VALUES (?,?) ON CONFLICT (paciente_id) DO UPDATE SET pass_hash=excluded.pass_hash', pid, hashPW ||= D.hashPassword(PW));
const entrar = async (email, o = {}) => { const r = await portal('POST', '/api/entrar', { email, password: PW }, o); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.headers.get('set-cookie').split(';')[0]; };
async function utilizador(login, perfil, medico_id) {
  await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
  D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
  await ok('POST', 'login', { login, password: 'provisoria1' }, login);
}
let MED1, MED2;

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  smtp = net.createServer(s => { // SMTP falso; smtpAtraso atrasa a saudação (um servidor de e-mail lento)
    let buf = '', dados = null, m = {};
    const diz = l => s.write(l + '\r\n');
    setTimeout(() => { if (!s.destroyed) diz('220 falso ESMTP'); }, smtpAtraso);
    s.on('data', d => {
      buf += d.toString('utf8');
      for (;;) {
        if (dados !== null) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; mails.push({ ...m, bruto: buf.slice(0, i) }); buf = buf.slice(i + 5); dados = null; m = {}; diz('250 OK'); continue; }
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
  });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Teste', smtp_host: '127.0.0.1', smtp_porta: String(smtp.address().port), smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example',
    smtp_utilizador: 'utilizador-smtp', sms_fornecedor: 'http', sms_url: 'https://sms.example/enviar?chave=chave-falsa', sms_conta: 'conta-falsa', portal_ativo: '1', portal_url: 'https://clinica.example' });
  await ok('PUT', 'config', { smtp_utilizador: '' }); // o SMTP falso não tem autenticação
  const esp = (await ok('POST', 't/especialidades', { nome: 'Especialidade da auditoria' })).id;
  MED1 = (await ok('POST', 't/medicos', { nome: 'Dra. Primeira', especialidade_id: esp })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Segundo', especialidade_id: esp })).id;
  await utilizador('med1', 'medico', MED1); await utilizador('rec1', 'rececao'); await utilizador('ass1', 'assistente');
});
after(() => { mock.timers.reset(); server.close(); smtp.close(); smsFalso?.close(); try { D.db.close(); } catch { /* já fechada */ } fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- Área do paciente: enumeração de contas ----------
test('recuperar: com um servidor de e-mail lento a resposta demora o mesmo com e sem conta (e a ligação chega na mesma)', async () => {
  const A = await paciente(), email = D.get('SELECT email FROM pacientes WHERE id=?', A).email;
  const medir = async e => { const t = performance.now(); const r = await portal('POST', '/api/recuperar', { email: e }); assert.equal(r.status, 200); return performance.now() - t; };
  semLimites(); smtpAtraso = 900;
  try {
    const n = mails.length, semConta = await medir('ninguem@example.com'), comConta = await medir(email);
    assert.ok(comConta < 600, `com conta respondeu em ${Math.round(comConta)} ms: ficou à espera do SMTP (${smtpAtraso} ms)`);
    assert.ok(Math.abs(comConta - semConta) < 120, `com conta ${Math.round(comConta)} ms, sem conta ${Math.round(semConta)} ms`);
    await ate(() => mails.length === n + 1); // o envio continua depois da resposta
    assert.equal(mails.at(-1).para, email); assert.match(tokenDoMail(email), /^[\w-]{43}$/);
  } finally { smtpAtraso = 0; }
});

test('entrar: as mesmas idas à base de dados com conta e sem conta (palavra-passe errada)', async () => {
  const A = await paciente(), email = D.get('SELECT email FROM pacientes WHERE id=?', A).email; darPw(A);
  const contar = async e => { semLimites(); const n = D.db.instrucoes; assert.equal((await portal('POST', '/api/entrar', { email: e, password: 'palavra-passe errada' }, { ip: '198.51.100.7' })).status, 401); return D.db.instrucoes - n; };
  await contar(email); // a primeira aquece o que houver a aquecer
  assert.equal(await contar(email), await contar('ninguem2@example.com'));
});

// ---------- Área do paciente: limites ----------
test('endereços IPv6 da mesma rede /64 contam como um só (e ::ffff:a.b.c.d como o IPv4)', async () => {
  semLimites();
  const est = [];
  for (let i = 1; i <= 24; i++) est.push((await portal('POST', '/api/entrar', { email: `v6-${i}@example.com`, password: 'x'.repeat(12) }, { ip: `2001:db8:aa:bb:${i.toString(16)}::${i.toString(16)}` })).status);
  assert.deepEqual([...new Set(est.slice(0, 20))], [401]);
  assert.deepEqual([...new Set(est.slice(20))], [429], 'a 21.ª tentativa da mesma /64 já não passa');
  assert.equal((await portal('POST', '/api/entrar', { email: 'v6-x@example.com', password: 'x'.repeat(12) }, { ip: '2001:db8:aa:cc::1' })).status, 401, 'outra /64 não é afetada');
  semLimites();
  for (let i = 0; i < 20; i++) await portal('POST', '/api/entrar', { email: `v4-${i}@example.com`, password: 'x'.repeat(12) }, { ip: i % 2 ? '203.0.113.9' : '::ffff:203.0.113.9' });
  assert.equal((await portal('POST', '/api/entrar', { email: 'v4-x@example.com', password: 'x'.repeat(12) }, { ip: '203.0.113.9' })).status, 429);
  // contas internas: o mesmo endereço normalizado
  await api('POST', 'login', { login: 'ninguem', password: 'errada-errada' }, 'x', { 'X-Forwarded-For': '2001:db8:1:2:3:4:5:6' });
  assert.ok(D.get('SELECT 1 FROM tentativas_login WHERE chave=?', 'ip:2001:db8:1:2::/64'));
});

test('adivinhar a palavra-passe de UMA conta a partir de muitos endereços tem teto; o dono entra pela ligação do e-mail; quem tem sessão não é afetado', async () => {
  const A = await paciente(), email = D.get('SELECT email FROM pacientes WHERE id=?', A).email; darPw(A);
  semLimites();
  const sessao = await entrar(email, { ip: '192.0.2.200' });
  const tentar = async (e, n) => { const est = []; for (let i = 0; i < n; i++) est.push((await portal('POST', '/api/entrar', { email: e, password: `tentativa numero ${i}` }, { ip: `198.18.${i}.1` })).status); return est; };
  const est = await tentar(email, 40);
  assert.equal(est.filter(x => x === 401).length, 30, 'cada endereço fez uma só tentativa: sem o teto da conta passavam todas');
  assert.deepEqual([...new Set(est.slice(30))], [429]);
  const certa = await portal('POST', '/api/entrar', { email, password: PW }, { ip: '192.0.2.201' });
  assert.equal(certa.status, 429); assert.match(certa.body.erro, /ligação/, 'diz ao dono como entrar já');
  // um e-mail sem conta responde igual: o teto não diz quem é paciente
  const fora = await tentar('nao-e-paciente@example.com', 32);
  assert.equal(fora.filter(x => x === 401).length, 30); assert.equal(fora.at(-1), 429);
  // a sessão aberta continua, e trocar a palavra-passe dentro dela não esbarra no teto
  assert.equal((await portal('GET', '/api/perfil', null, { cookie: sessao })).status, 200);
  assert.equal((await portal('POST', '/api/perfil/password', { atual: PW, nova: 'outra palavra-passe boa' }, { cookie: sessao, ip: '192.0.2.200' })).status, 200);
  // o dono, sem sessão: pede a ligação e entra por ela
  const n = mails.length;
  assert.equal((await portal('POST', '/api/recuperar', { email }, { ip: '192.0.2.202' })).status, 200);
  await ate(() => mails.length === n + 1);
  const d = await portal('POST', '/api/definir', { token: tokenDoMail(email), password: 'a palavra-passe nova do dono' }, { ip: '192.0.2.202' });
  assert.equal(d.status, 200, JSON.stringify(d.body)); assert.match(d.headers.get('set-cookie'), /^psid=/);
  // passados 15 minutos o teto levanta
  D.run("UPDATE tentativas_login SET t = t - ? WHERE chave LIKE 'portal:a:%'", 16 * 60e3);
  assert.equal((await portal('POST', '/api/entrar', { email, password: 'a palavra-passe nova do dono' }, { ip: '192.0.2.203' })).status, 200);
});

test('teto diário de ligações: um estranho que o esgota não deixa o dono um dia sem recuperar a conta', async () => {
  const A = await paciente(), email = D.get('SELECT email FROM pacientes WHERE id=?', A).email;
  let agora = Date.now();
  mock.timers.enable({ apis: ['Date'], now: agora });
  try {
    const pedir = async () => { semLimites(); const n = mails.length; assert.equal((await portal('POST', '/api/recuperar', { email })).status, 200); await new Promise(r => setTimeout(r, 120)); return mails.length - n; };
    for (let i = 0; i < 5; i++) { assert.equal(await pedir(), 1, `pedido ${i + 1}`); agora += 6 * 60e3; mock.timers.setTime(agora); } // o estranho: cinco pedidos em meia hora
    assert.equal(await pedir(), 0, 'com ligações válidas na caixa de correio o teto trava');
    agora += 61 * 60e3; mock.timers.setTime(agora); // todas expiraram (valem 1 hora)
    assert.equal(await pedir(), 1, 'o dono pede e recebe');
    assert.equal(await pedir(), 0, 'e há outra vez uma válida: não sai mais nenhuma');
  } finally { mock.timers.reset(); }
});

// ---------- e-mail da ficha = conta da Área do paciente ----------
test('a clínica muda o e-mail da ficha: a palavra-passe e as sessões do e-mail antigo acabam', async () => {
  const A = await paciente(), antigo = D.get('SELECT email FROM pacientes WHERE id=?', A).email; darPw(A);
  semLimites();
  const s = await entrar(antigo);
  await ok('PUT', 't/pacientes/' + A, { nome: 'Outro Nome' }); // gravar a ficha sem mudar o e-mail não mexe na conta
  await ok('PUT', 't/pacientes/' + A, { email: antigo.toUpperCase() });
  assert.equal((await portal('GET', '/api/perfil', null, { cookie: s })).status, 200);
  await ok('PUT', 't/pacientes/' + A, { email: 'novo-dono@example.com' });
  assert.equal((await portal('GET', '/api/perfil', null, { cookie: s })).status, 401, 'a sessão de quem entrou com o e-mail antigo fecha');
  assert.equal((await portal('POST', '/api/entrar', { email: 'novo-dono@example.com', password: PW })).status, 401, 'a palavra-passe antiga não serve com o e-mail novo');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='Área do paciente: conta encerrada' AND detalhe LIKE ?", `paciente=${A}:%`));
});

test('o médico não muda o e-mail de um encarregado (era o caminho para as fichas dos dependentes que não lhe estão atribuídos)', async () => {
  const PAI = await paciente({ medico_id: MED1 }), FILHO = await paciente({ nome: 'Filho Reservado', data_nasc: '2015-01-01', email: null, medico_id: MED2, responsavel_id: PAI });
  assert.equal((await api('GET', 't/pacientes/' + FILHO, null, 'med1')).status, 403);
  const r = await api('PUT', 't/pacientes/' + PAI, { email: 'caixa-do-medico@example.com' }, 'med1');
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal((await api('PUT', 't/pacientes/' + PAI, { email: 'caixa@example.com' }, 'ass1')).status, 403);
  assert.equal(D.get('SELECT email FROM pacientes WHERE id=?', PAI).email, `aud${seq - 1}@example.com`);
  assert.equal((await api('PUT', 't/pacientes/' + PAI, { morada: 'Rua Nova, 2' }, 'med1')).status, 200, 'o resto da ficha continua a ser dele');
  assert.equal((await api('PUT', 't/pacientes/' + PAI, { email: 'pai-corrigido@example.com' }, 'rec1')).status, 200, 'a receção corrige o e-mail');
  const SEM = await paciente({ medico_id: MED1 });
  assert.equal((await api('PUT', 't/pacientes/' + SEM, { email: 'sem-dependentes@example.com' }, 'med1')).status, 200, 'sem dependentes, o médico muda o e-mail do seu paciente');
});

// ---------- contas internas ----------
test('médico: não lê nem mexe nas ausências dos colegas pelo CRUD genérico nem pela listagem', async () => {
  const dele = (await ok('POST', 't/bloqueios', { medico_id: MED2, inicio: '2031-05-05T09:00', fim: '2031-05-05T18:00', tipo: 'ausencia', motivo: 'Baixa médica reservada' })).id;
  const clinica = (await ok('POST', 't/bloqueios', { inicio: '2031-05-06T00:00', fim: '2031-05-06T23:59', tipo: 'fecho', motivo: 'Obras' })).id;
  const lista = (await ok('GET', 't/bloqueios', null, 'med1'));
  assert.ok(!JSON.stringify(lista).includes('Baixa médica reservada')); assert.ok(lista.some(b => b.id === clinica));
  assert.equal((await api('GET', 't/bloqueios/' + dele, null, 'med1')).status, 404);
  assert.ok(!JSON.stringify((await api('GET', 'listagens/ausencias?de=2031-01-01&ate=2031-12-31', null, 'med1')).body).includes('Baixa médica reservada'));
  assert.equal((await api('DELETE', 't/bloqueios/' + dele, null, 'med1')).status, 403);
  assert.equal((await api('PUT', 't/bloqueios/' + dele, { motivo: 'x' }, 'med1')).status, 403);
  assert.equal((await api('DELETE', 't/bloqueios/' + clinica, null, 'med1')).status, 403);
  assert.equal((await api('POST', 't/bloqueios', { medico_id: MED2, inicio: '2031-05-07T09:00', fim: '2031-05-07T10:00', tipo: 'ausencia' }, 'med1')).status, 403);
  assert.equal((await api('POST', 't/bloqueios', { medico_id: null, inicio: '2031-05-07T09:00', fim: '2031-05-07T10:00', tipo: 'fecho' }, 'med1')).status, 403);
  const meu = await ok('POST', 't/bloqueios', { medico_id: MED1, inicio: '2031-05-08T09:00', fim: '2031-05-08T10:00', tipo: 'ausencia' }, 'med1');
  assert.equal((await api('PUT', 't/bloqueios/' + meu.id, { medico_id: MED2 }, 'med1')).status, 403, 'não a passa para um colega');
  await ok('PUT', 't/bloqueios/' + meu.id, { motivo: 'Congresso' }, 'med1'); await ok('DELETE', 't/bloqueios/' + meu.id, null, 'med1');
  assert.ok((await ok('GET', 't/bloqueios', null, 'rec1')).some(b => b.id === dele), 'a receção continua a ver todas');
});

test('fotografia da ficha: só uma imagem em data: (nunca um endereço que o browser de quem abre a ficha iria pedir)', async () => {
  const A = await paciente();
  for (const foto of ['https://fora.example/pixel.gif', 'javascript:alert(1)', '//fora.example/x.png', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,' + 'A'.repeat(600e3)]) {
    assert.equal((await api('PUT', 't/pacientes/' + A, { foto })).status, 400, foto.slice(0, 40));
    assert.equal((await api('POST', 't/pacientes', { nome: 'Com Foto', data_nasc: '1980-05-20', foto })).status, 400, foto.slice(0, 40));
  }
  const boa = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  await ok('PUT', 't/pacientes/' + A, { foto: boa });
  await ok('PUT', 't/pacientes/' + A, { foto: boa, nome: 'Gravar outra vez' }); // o valor que já lá está passa
  await ok('PUT', 't/pacientes/' + A, { foto: null });
});

test('configuração de envio (utilizador SMTP, conta e URL da API de SMS) só chega ao administrador', async () => {
  await ok('PUT', 'config', { smtp_utilizador: 'utilizador-smtp' });
  try {
    for (const quem of ['med1', 'rec1', 'ass1']) {
      const cfg = await ok('GET', 'config', null, quem), lk = (await ok('GET', 'lookups', null, quem)).config;
      for (const c of [cfg, lk]) {
        assert.deepEqual(Object.keys(c).filter(k => /^(smtp_|sms_)/.test(k)).sort(), ['smtp_de', 'smtp_host'], quem);
        assert.doesNotMatch(JSON.stringify(c), /chave-falsa|conta-falsa|utilizador-smtp/);
        assert.equal(c.clinica_nome, 'Clínica de Teste');
      }
    }
    const adm = await ok('GET', 'config');
    assert.equal(adm.sms_conta, 'conta-falsa'); assert.equal(adm.smtp_utilizador, 'utilizador-smtp');
  } finally { await ok('PUT', 'config', { smtp_utilizador: '' }); }
});

test('cabeçalhos de base em todas as respostas da aplicação interna', async () => {
  for (const c of ['/', '/js/core.js', '/api/me', '/api/lookups', '/nao-existe']) {
    const r = await fetch(base + c, { headers: { Cookie: sess.admin } });
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', c);
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', c);
    assert.equal(r.headers.get('referrer-policy'), 'same-origin', c);
    await r.arrayBuffer();
  }
  const p = await portal('GET', ''); // a Área do paciente mantém os seus, mais apertados
  assert.equal(p.headers.get('x-frame-options'), 'DENY'); assert.equal(p.headers.get('referrer-policy'), 'no-referrer');
});

// =====================================================================================================================================
// Segunda ronda
// =====================================================================================================================================
// servidor HTTP falso para a API de SMS: guarda o que recebe e responde o que `smsResposta` disser
const smsRecebidos = [];
let smsFalso, smsResposta = { status: 201, corpo: '{"messageId":1}' };
const comSms = async () => {
  if (!smsFalso) {
    smsFalso = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { smsRecebidos.push({ headers: req.headers, corpo: b }); res.writeHead(smsResposta.status, { 'Content-Type': 'application/json', ...smsResposta.headers }).end(smsResposta.corpo); }); });
    await new Promise(r => smsFalso.listen(0, '127.0.0.1', r));
  }
  await ok('PUT', 'config', { sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/sms`, sms_metodo: 'POST', sms_auth_header: 'api-key', sms_token: 'chave-de-teste-123', sms_remetente: 'Clinica',
    sms_corpo: '{"sender":"{remetente}","recipient":"{numero}","content":"{texto}"}' });
};

test('sessões internas: na base de dados e na cópia de segurança não fica nenhum token utilizável', async () => {
  const token = sess.admin.split('=')[1];
  assert.equal(D.get('SELECT COUNT(*) n FROM sessions WHERE token=?', token).n, 0, 'o token do cookie não está na tabela');
  assert.equal(D.get('SELECT COUNT(*) n FROM sessions WHERE token=?', crypto.createHash('sha256').update(token).digest('hex')).n, 1, 'está o resumo SHA-256');
  const r = await fetch(base + '/api/backup', { headers: { Cookie: sess.admin } }), zip = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, 200);
  assert.ok(!zip.includes(token)); assert.ok(!zip.includes('INSERT INTO sessions'), 'as sessões não vão na cópia');
  assert.ok(zip.includes('INSERT INTO users'), 'o resto vai');
  // e continua a funcionar: sair, mudar o modo de formação
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' }, 'outro');
  await ok('POST', 'logout', {}, 'outro'); assert.equal((await api('GET', 'me', null, 'outro')).status, 401);
  assert.equal((await ok('GET', 'me')).login, 'admin');
});

test('palavra-passe do SMTP e token de SMS: cifrados na base de dados e na cópia, nunca devolvidos, e o envio continua a usá-los', async () => {
  await comSms(); await ok('PUT', 'config', { smtp_password: 'palavra-passe-smtp-de-teste' });
  try {
    const gravado = k => D.get('SELECT valor FROM config WHERE chave=?', k).valor;
    for (const k of ['sms_token', 'smtp_password']) assert.match(gravado(k), /^cif1:[\w-]{40,}$/, k);
    assert.notEqual(gravado('sms_token'), gravado('smtp_password'));
    for (const quem of ['admin', 'rec1']) assert.doesNotMatch(JSON.stringify([await ok('GET', 'config', null, quem), await ok('GET', 'lookups', null, quem)]), /chave-de-teste-123|palavra-passe-smtp-de-teste|cif1:/, quem);
    assert.equal((await ok('GET', 'config')).sms_token, '••••••••');
    const zip = Buffer.from(await (await fetch(base + '/api/backup', { headers: { Cookie: sess.admin } })).arrayBuffer());
    assert.ok(!zip.includes('chave-de-teste-123') && !zip.includes('palavra-passe-smtp-de-teste'), 'a cópia leva-os cifrados');
    assert.ok(zip.includes('cif1:'));
    // o envio decifra: o fornecedor recebe o token verdadeiro
    const n = smsRecebidos.length;
    await ok('POST', 'sms/teste', { canal: 'sms', para: '912345678' });
    assert.equal(smsRecebidos.length, n + 1); assert.equal(smsRecebidos.at(-1).headers['api-key'], 'chave-de-teste-123');
    // gravar o ecrã com a máscara não estraga o valor; o painel diz que estão cifrados (com a chave do ficheiro local, só legível pelo dono)
    await ok('PUT', 'config', { sms_token: '••••••••', clinica_nome: 'Clínica de Teste' });
    assert.equal(D.getConfig().sms_token, 'chave-de-teste-123');
    assert.deepEqual((await ok('GET', 'admin')).segredos, { cifrados: true, origem: 'ficheiro', em_claro: [], ilegiveis: [] });
    const f = path.join(dir, 'segredo-app.key'); assert.match(fs.readFileSync(f, 'utf8').trim(), /^[0-9a-f]{64}$/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    // um valor cifrado com outra chave (cópia reposta noutra máquina): lê-se vazio, nada rebenta, e o painel pede para o voltar a escrever
    const outro = gravado('smtp_password');
    D.run("UPDATE config SET valor=? WHERE chave='sms_token'", outro); // cifrado para outra chave de config: a etiqueta não confere
    assert.equal(D.getConfig().sms_token, '');
    assert.deepEqual((await ok('GET', 'admin')).segredos.ilegiveis, ['sms_token']);
    assert.equal((await api('GET', 'lookups')).status, 200);
    // um valor antigo, em claro, continua a ler-se (e cifra-se ao gravar)
    D.run("UPDATE config SET valor='token-antigo-em-claro' WHERE chave='sms_token'");
    assert.equal(D.getConfig().sms_token, 'token-antigo-em-claro'); assert.deepEqual((await ok('GET', 'admin')).segredos.em_claro, ['sms_token']);
  } finally { await ok('PUT', 'config', { smtp_password: '', sms_fornecedor: '', sms_token: '' }); }
});

test('convite para a Área do paciente a partir da ficha: 3 por hora e 10 por dia por ficha; não fecha as sessões abertas', async () => {
  const A = await paciente(), B = await paciente(), email = D.get('SELECT email FROM pacientes WHERE id=?', A).email; darPw(A);
  semLimites(); const s = await entrar(email);
  const n = mails.length;
  for (let i = 0; i < 3; i++) assert.equal((await api('POST', `pacientes/${A}/portal`, { convite: 1 }, 'rec1')).status, 200, String(i));
  const r = await api('POST', `pacientes/${A}/portal`, { convite: 1 }, 'rec1');
  assert.equal(r.status, 429); assert.match(r.body.erro, /3 convites.*última hora/);
  assert.equal(mails.length, n + 3);
  assert.equal((await api('POST', `pacientes/${B}/portal`, { convite: 1 }, 'rec1')).status, 200, 'o limite é por ficha');
  assert.equal((await portal('GET', '/api/perfil', null, { cookie: s })).status, 200, 'a sessão aberta continua');
  // passada a hora volta a poder; ao 10.º do dia pára
  D.run("UPDATE portal_codigos SET t = t - ? WHERE paciente_id=? AND finalidade='convite'", 61 * 60e3, A);
  assert.equal((await api('POST', `pacientes/${A}/portal`, { convite: 1 }, 'rec1')).status, 200);
  for (let i = 0; i < 6; i++) D.run("INSERT INTO portal_codigos (destino, canal, finalidade, codigo_hash, paciente_id, usado, t) VALUES (?,?,?,?,?,1,?)", email, 'email', 'convite', 'x' + i, A, Date.now() - 2 * 3600e3);
  const d = await api('POST', `pacientes/${A}/portal`, { convite: 1 }, 'rec1');
  assert.equal(d.status, 429); assert.match(d.body.erro, /10 convites.*24 horas/);
});

test('assistente: não anula documentos nem vê mensagens de campanhas; comissão e NIF dos médicos só para o administrador', async () => {
  const ISE = D.get("SELECT id FROM ivas WHERE codigo='ISE'").id, P = await paciente();
  await ok('PUT', 't/medicos/' + MED1, { comissao_pct: 35, nif: '503504564', cedula: 'C-1' });
  const doc = async () => (await ok('POST', 'documentos', { tipo: 'FT', paciente_id: P, linhas: [{ descricao: 'Consulta', preco: 10, iva_id: ISE }] })).id;
  const d1 = await doc();
  const r = await api('POST', `documentos/${d1}/anular`, { motivo: 'engano de teste' }, 'ass1');
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(D.get('SELECT estado FROM documentos WHERE id=?', d1).estado, 'emitido');
  assert.equal((await api('POST', `documentos/${d1}/anular`, { motivo: 'engano de teste' }, 'rec1')).status, 200);
  // histórico de mensagens
  for (const [origem, texto] of [['campanha', 'Promoção de branqueamento'], [null, 'Mensagem manual'], ['lembrete', 'Lembrete da consulta']])
    D.run("INSERT INTO sms_historico (paciente_id, telefone, texto, data, estado, canal, origem) VALUES (?,?,?,agora(),'enviado','sms',?)", P, '910000000', texto, origem);
  const textos = async quem => (await ok('GET', 'sms/historico', null, quem)).map(h => h.texto);
  assert.ok((await textos('rec1')).includes('Promoção de branqueamento'));
  const daAss = await textos('ass1');
  assert.ok(!daAss.includes('Promoção de branqueamento')); assert.ok(daAss.includes('Mensagem manual') && daAss.includes('Lembrete da consulta'));
  assert.deepEqual(await ok('GET', 'sms/historico?origem=campanha', null, 'ass1'), []);
  // médicos nos lookups e no CRUD
  for (const quem of ['rec1', 'ass1', 'med1']) {
    for (const md of [(await ok('GET', 'lookups', null, quem)).medicos.find(x => x.id === MED1), await ok('GET', 't/medicos/' + MED1, null, quem), (await ok('GET', 't/medicos', null, quem)).find(x => x.id === MED1)]) {
      assert.ok(!('comissao_pct' in md) && !('nif' in md), quem); assert.equal(md.nome, 'Dra. Primeira'); assert.equal(md.cedula, 'C-1');
    }
  }
  const adm = (await ok('GET', 'lookups')).medicos.find(x => x.id === MED1);
  assert.equal(adm.comissao_pct, 35); assert.equal(adm.nif, '503504564');
});

test('API de SMS e servidor SMTP: num alojamento recusam-se destinos de rede interna; a resposta do destino nunca volta para o ecrã', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '[::1]', 'nao-e-ip'])
    assert.equal(COM.ipInterno(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '169.253.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(COM.ipInterno(ip), false, ip);
  await comSms();
  try {
    // local: envia, mas o corpo da resposta do destino (aqui um erro com conteúdo interno) não é devolvido
    smsResposta = { status: 500, corpo: 'conteudo-interno-do-destino' };
    let r = await api('POST', 'sms/teste', { canal: 'sms', para: '912345678' });
    assert.equal(r.status, 502); assert.match(r.body.erro, /HTTP 500/); assert.doesNotMatch(JSON.stringify(r.body), /conteudo-interno/);
    smsResposta = { status: 302, corpo: '', headers: { Location: `http://127.0.0.1:${smsFalso.address().port}/outro` } };
    const n0 = smsRecebidos.length; r = await api('POST', 'sms/teste', { canal: 'sms', para: '912345678' });
    assert.equal(r.status, 502); assert.equal(smsRecebidos.length, n0 + 1, 'o redirecionamento não é seguido');
    smsResposta = { status: 201, corpo: '{"messageId":1}' };
    // alojado: nem chega a ligar
    process.env.VERCEL = '1';
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '169.254.169.254', '0x7f.0.0.1']) {
      await ok('PUT', 'config', { sms_url: `http://${host}:${smsFalso.address().port}/sms` });
      const n = smsRecebidos.length; r = await api('POST', 'sms/teste', { canal: 'sms', para: '912345678' });
      assert.equal(r.status, 502, host); assert.equal(smsRecebidos.length, n, host + ': o pedido não saiu');
    }
    const n = mails.length; r = await api('POST', 'sms/teste', { canal: 'email', para: 'teste@example.com' }); // o SMTP dos testes está em 127.0.0.1
    assert.equal(r.status, 502); assert.match(r.body.erro, /rede interna/); assert.equal(mails.length, n);
    await ok('PUT', 'config', { smtp_host: 'localhost' });
    r = await api('POST', 'sms/teste', { canal: 'email', para: 'teste@example.com' });
    assert.equal(r.status, 502); assert.match(r.body.erro, /rede interna/);
    delete process.env.VERCEL;
    await ok('PUT', 'config', { smtp_host: '127.0.0.1' });
    assert.equal((await api('POST', 'sms/teste', { canal: 'email', para: 'teste@example.com' })).status, 200, 'numa instalação local o SMTP pode estar na rede da clínica');
  } finally { delete process.env.VERCEL; await ok('PUT', 'config', { smtp_host: '127.0.0.1', sms_fornecedor: '', sms_token: '' }); }
});

test('encarregados: a estrutura confere-se dentro da transação que grava (dois pedidos ao mesmo tempo não deixam cadeia nem ciclo)', async () => {
  const A = await paciente(), B = await paciente(), C = await paciente();
  // o estado que o outro pedido gravou entre a validação e a escrita deste: B já é dependente de C
  D.run('UPDATE pacientes SET responsavel_id=? WHERE id=?', C, B);
  assert.throws(() => PORTAL.conferirCadeia(A, B), /dependente de outra pessoa/); // A → B → C seria uma cadeia
  assert.throws(() => PORTAL.conferirCadeia(C, A), /encarregado de outros/); // C já é encarregado: não passa a dependente
  assert.doesNotThrow(() => PORTAL.conferirCadeia(A, C)); assert.doesNotThrow(() => PORTAL.conferirCadeia(A, null));
  assert.equal((await api('PUT', 't/pacientes/' + A, { responsavel_id: B })).status, 409);
  assert.equal((await api('POST', 't/pacientes', { nome: 'Novo Dependente', data_nasc: '2016-01-01', responsavel_id: B })).status, 409);
  await ok('PUT', 't/pacientes/' + A, { responsavel_id: C });
});

test('conta própria de um dependente: só a receção e o administrador a dão; não serve para chegar ao encarregado nem para lhe tirar a conta; rotas novas com X-Pessoa alheio dão 404', async () => {
  const mae = await paciente(), mailMae = `aud${seq}@example.com`, filho = await paciente({ data_nasc: '2011-02-03' }), mailFilho = `aud${seq}@example.com`, irmao = await paciente({ data_nasc: '2013-02-03', email: null });
  for (const id of [filho, irmao]) await ok('PUT', 't/pacientes/' + id, { responsavel_id: mae });
  D.run('INSERT INTO pacientes_medicos (paciente_id, medico_id) VALUES (?,?) ON CONFLICT DO NOTHING', filho, MED1);
  for (const quem of ['med1', 'ass1']) assert.equal((await api('POST', `pacientes/${filho}/portal`, { conta_propria: true }, quem)).status, 403, quem);
  assert.equal((await api('POST', `pacientes/${filho}/portal`, { conta_propria: true }, 'rec1')).status, 200);
  // um e-mail que já é a conta de alguém não passa a ser a conta do dependente (nem o do encarregado)
  assert.equal((await api('POST', `pacientes/${irmao}/portal`, { conta_propria: true })).status, 409);
  D.run('UPDATE pacientes SET email=? WHERE id=?', mailMae, irmao);
  assert.equal((await api('POST', `pacientes/${irmao}/portal`, { conta_propria: true })).status, 409);
  D.run('UPDATE pacientes SET email=? WHERE id=?', mailFilho, irmao);
  assert.equal((await api('POST', `pacientes/${irmao}/portal`, { conta_propria: true })).status, 409);
  D.run('UPDATE pacientes SET email=NULL WHERE id=?', irmao);
  // mesmo com o e-mail repetido à força na base, a conta do encarregado nunca passa para o dependente
  D.run('UPDATE pacientes SET conta_propria=1, email=? WHERE id=?', mailMae, irmao);
  assert.equal(PORTAL.contaDe(mailMae).id, mae);
  D.run('UPDATE pacientes SET conta_propria=0, email=NULL WHERE id=?', irmao);
  darPw(filho); darPw(mae); semLimites();
  const sf = await entrar(mailFilho), sm = await entrar(mailMae);
  const amanha = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
  const marc = async pid => (await ok('POST', 'marcacoes', { paciente_id: pid, medico_id: MED1, inicio: `${amanha}T10:00`, fim: `${amanha}T10:30`, forcar: true, sem_aviso: true })).id;
  const cMae = await marc(mae), cIrmao = await marc(irmao), cFilho = await marc(filho);
  assert.deepEqual((await portal('GET', '/api/estado', null, { cookie: sf })).body.sessao.pessoas.map(p => p.id), [filho]);
  for (const [cookie, alheios, consulta] of [[sf, [mae, irmao], cMae], [sm, [999999, 'x'], cFilho]]) for (const id of alheios) {
    const o = { cookie, headers: { 'X-Pessoa': String(id) } };
    assert.equal((await portal('GET', `/api/vagas?remarcar=${consulta}`, null, o)).status, 404);
    for (const acao of ['desmarcar', 'remarcar', 'confirmar']) assert.equal((await portal('POST', `/api/consultas/${consulta}/${acao}`, {}, o)).status, 404, `${acao} como ${id}`);
  }
  for (const c of [cMae, cIrmao]) for (const acao of ['desmarcar', 'remarcar']) assert.equal((await portal('POST', `/api/consultas/${c}/${acao}`, {}, { cookie: sf })).status, 404);
  assert.equal(D.get('SELECT COUNT(*) n FROM marcacoes WHERE id IN (?,?,?) AND desmarcar_em IS NOT NULL', cMae, cIrmao, cFilho).n, 0);
  // o encarregado não muda o e-mail da conta do dependente (ficava com ela); o dependente desligado a meio deixa de estar ao alcance
  assert.equal((await portal('POST', '/api/perfil/contacto', { campo: 'email', valor: 'outro.qualquer@example.com' }, { cookie: sm, headers: { 'X-Pessoa': String(filho) } })).status, 409);
  await ok('PUT', 't/pacientes/' + filho, { responsavel_id: null });
  for (const acao of ['desmarcar', 'remarcar']) assert.equal((await portal('POST', `/api/consultas/${cFilho}/${acao}`, {}, { cookie: sm, headers: { 'X-Pessoa': String(filho) } })).status, 404);
  assert.equal((await portal('POST', `/api/consultas/${cFilho}/desmarcar`, {}, { cookie: sf })).status, 200, 'a conta própria mantém-se, e a consulta é dele');
});
