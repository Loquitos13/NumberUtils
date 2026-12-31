'use strict';
// Mensagens automáticas de ponta a ponta, pela superfície HTTP: a confirmação e o lembrete levam a ligação para o paciente responder
// (/c/<token>, página pública sem sessão), os automatismos diários (falta, aniversário, revisão, pós-consulta) enviam uma única vez e
// respeitam o consentimento, o lembrete funciona com o cron a correr uma vez por dia, e as mensagens de marketing cancelam-se pela ligação.
// O e-mail sai para um servidor SMTP falso e o SMS para uma API HTTP falsa (ambos locais): o que se verifica é o que chegou lá.
// O relógio é o do teste (mock de Date): os automatismos dependem da hora do dia.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-msg-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.CRON_SECRET = 'segredo-do-cron-com-32-caracteres';
const { server } = require('../server');
const COM = require('../comunicacao');

let base, cookie = '';
async function api(metodo, url, corpo, headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const cron = async () => ok('GET', 'cron/lembretes', null, { Authorization: 'Bearer ' + process.env.CRON_SECRET, Cookie: '' });
// página pública: sem cookie, formulário simples (como o navegador do paciente)
async function pub(caminho, campos) {
  const r = await fetch(base + caminho, { method: campos ? 'POST' : 'GET', redirect: 'manual', headers: campos ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}, body: campos ? new URLSearchParams(campos).toString() : undefined });
  return { status: r.status, html: await r.text(), headers: r.headers };
}
const ate = async cond => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 15)); assert.ok(cond(), 'à espera do envio'); };

// ---------- servidores falsos ----------
const mails = [], sms = []; // o que chegou ao SMTP ({ de, para, bruto }) e à API de SMS ({ headers, corpo })
let smtpFalso, smsFalso, recusarAuth = false;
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
          if (/^EHLO/i.test(l)) s.write('250-falso\r\n250 AUTH LOGIN PLAIN\r\n');
          else if (/^AUTH LOGIN/i.test(l)) { m.auth = 1; diz('334 VXNlcm5hbWU6'); }
          else if (m.auth === 1) { m.auth = 2; diz('334 UGFzc3dvcmQ6'); }
          else if (m.auth === 2) { m.auth = 3; diz(recusarAuth ? '535 5.7.8 Authentication failed' : '235 OK'); }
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
// partes de um e-mail: cabeçalhos (desdobrados) e os corpos text/plain e text/html descodificados
function ler(bruto) {
  const cab = bruto.slice(0, bruto.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
  const h = n => (new RegExp(`^${n}: (.*)$`, 'mi').exec(cab) || [])[1];
  const parte = tipo => { const m = new RegExp(`Content-Type: ${tipo}; charset=utf-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`).exec(bruto); return m ? Buffer.from(m[1], 'base64').toString('utf8') : null; };
  return { h, texto: parte('text/plain'), html: parte('text/html') };
}

// ---------- relógio e dados ----------
const DIA0 = '2031-03-04'; // terça-feira
const dia = n => { const d = new Date(DIA0 + 'T12:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const relogio = (n, hora) => mock.timers.setTime(new Date(`${dia(n)}T${hora}`).getTime());
let est, modelos, MED, seq = 0;
const paciente = async (extra = {}) => { seq++; return (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: `Paciente${seq} Teste`, telemovel: '9000002' + String(seq).padStart(2, '0'), email: `p${seq}@example.com`, ...extra })).id; };
const marcar = async (p, n, hora, extra = {}) => (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: MED, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}${String(Number(hora.slice(3)) + 20).padStart(2, '0')}`, forcar: true, sem_aviso: true, ...extra })).id;
const marc = id => ok('GET', 'marcacoes/' + id);
// consulta realizada: criar "Concluída" pede a cobrança (409 por_cobrar); fecha-se sem cobrança
async function realizada(p, n, hora) {
  const c = await api('POST', 'marcacoes', { paciente_id: p, medico_id: MED, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}50`, forcar: true, sem_aviso: true, estado_id: est['Concluída'] });
  assert.equal(c.status, 409, JSON.stringify(c.body));
  await ok('POST', `consultas/${c.body.marcacao_id}/cobrar`, { sem_cobranca: 'Teste' });
  return c.body.marcacao_id;
}
const AUTOS = ['confirmacao', 'lembrete', 'falta', 'aniversario', 'revisao', 'posconsulta'];
const soLigado = (k, canais = 'sms') => ok('PUT', 'config', { ...Object.fromEntries(AUTOS.map(a => [a + '_auto', a === k ? '1' : '0'])), ...(k ? { [k + '_canais']: canais } : {}) });
const historico = (q = '') => ok('GET', 'sms/historico' + q);
const tokenDe = texto => /\/c\/([mpc][0-9a-z]+\.[\w-]{22})/.exec(texto)[1];

before(async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(`${DIA0}T10:00`) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await arrancarSmtp();
  smsFalso = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { sms.push({ headers: req.headers, corpo: JSON.parse(b) }); res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"messageId":1}'); }); });
  await new Promise(r => smsFalso.listen(0, '127.0.0.1', r));
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  const lk = await ok('GET', 'lookups');
  est = Object.fromEntries(lk.estados.map(e => [e.nome, e.id]));
  modelos = Object.fromEntries(lk.sms_modelos.map(m => [m.nome, m.id]));
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Mensageira' })).id;
  // SMTP falso (com autenticação) e SMS pela API HTTP genérica com a forma do Brevo: cabeçalho api-key e corpo JSON
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Teste', clinica_email: 'geral@clinica.example', clinica_telefone: '220000000',
    smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port), smtp_seguranca: 'nenhuma', smtp_utilizador: 'utilizador-smtp', smtp_password: 'palavra-passe-smtp', smtp_de: 'envios@clinica.example',
    sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/v3/transactionalSMS/send`, sms_metodo: 'POST', sms_auth_header: 'api-key', sms_auth_prefixo: '', sms_token: 'chave-falsa-de-teste',
    sms_remetente: 'Clinica', sms_corpo: '{"sender":"{remetente}","recipient":"{numero}","content":"{texto}","type":"transactional","unicodeEnabled":true}' });
});
after(() => { mock.timers.reset(); server.close(); smtpFalso.close(); smsFalso.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- 1. a mensagem leva a ligação e o paciente responde ----------
let P, M, TOK;
test('confirmação automática: SMS com a ligação curta e e-mail em HTML com botões e cabeçalhos corretos', async () => {
  await soLigado('confirmacao', 'sms,email');
  P = await paciente({ nome: 'Marília Teste' });
  M = await marcar(P, 3, '15:00', { sem_aviso: false, notas: 'NOTA-CLINICA-SECRETA' });
  await ate(() => sms.length === 1 && mails.length === 1);
  // SMS: chegou à API com a chave no cabeçalho e o corpo JSON; a ligação aponta para o endereço com que a receção trabalha (sem url_publica)
  assert.equal(sms[0].headers['api-key'], 'chave-falsa-de-teste');
  assert.deepEqual([sms[0].corpo.sender, sms[0].corpo.recipient, sms[0].corpo.type], ['Clinica', '351' + '9000002' + String(seq).padStart(2, '0'), 'transactional']);
  assert.match(sms[0].corpo.content, new RegExp(`^Olá Marília, a sua consulta na Clínica de Teste ficou marcada para sexta-feira, 07/03/2031 às 15:00, com Dra\\. Mensageira\\.\\nPara confirmar ou avisar que não pode vir: ${base}/c/m[0-9a-z]+\\.[\\w-]{22}\\nQualquer dúvida: 220000000\\.$`));
  TOK = tokenDe(sms[0].corpo.content);
  // e-mail
  const m = mails[0], e = ler(m.bruto);
  assert.deepEqual([m.de, m.para], ['envios@clinica.example', `p${seq}@example.com`]);
  assert.match(e.h('Date'), /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
  assert.match(e.h('Message-ID'), /^<[0-9a-f-]{36}@clinica\.example>$/);
  assert.equal(e.h('Reply-To'), '<geral@clinica.example>');
  assert.equal(e.h('Auto-Submitted'), 'auto-generated');
  assert.equal(e.h('List-Unsubscribe'), undefined, 'a confirmação não é marketing');
  assert.match(e.h('Subject'), /=\?UTF-8\?B\?/); // "Marcação confirmada — …": codificado
  assert.ok(m.bruto.split('\r\n').every(l => l.length <= 998));
  assert.match(e.texto, new RegExp(`Para confirmar ou avisar que não pode vir: ${base}/c/${TOK.replace('.', '\\.')}\\n`));
  assert.match(e.html, new RegExp(`<a href="${base}/c/${TOK.replace('.', '\\.')}\\?a=c"[^>]*>Confirmo a consulta</a>`));
  assert.match(e.html, new RegExp(`<a href="${base}/c/${TOK.replace('.', '\\.')}\\?a=d"[^>]*>Não posso ir</a>`));
  assert.ok(!e.html.includes('Para confirmar ou avisar'), 'no HTML a linha da ligação dá lugar aos botões');
  assert.match(e.html, /<img src="cid:logo"/); assert.match(m.bruto, /Content-ID: <logo>/);
  // a agenda fica a saber que a mensagem saiu, e o histórico de onde veio
  assert.ok((await marc(M)).aviso_em);
  assert.deepEqual((await historico('?origem=confirmacao')).map(h => [h.canal, h.estado, h.marcacao_id]).sort(), [['email', 'enviado', M], ['sms', 'enviado', M]]);
});

test('com url_publica definida, a ligação usa esse endereço e não o do pedido', async () => {
  await ok('PUT', 'config', { url_publica: 'https://clinica.example/' });
  const n = sms.length;
  const r = await ok('POST', 'sms/preparar', { modelo_id: modelos['Lembrete de consulta'], marcacao_ids: [M], canais: ['sms'] });
  assert.match(r[0].texto, /\nPara confirmar ou avisar que não pode vir: https:\/\/clinica\.example\/c\/m/);
  assert.equal(tokenDe(r[0].texto), TOK, 'a mesma marcação tem sempre a mesma ligação');
  assert.equal(sms.length, n, 'preparar não envia');
  await ok('PUT', 'config', { url_publica: '' });
  assert.equal((await ok('GET', 'config')).links_segredo, undefined, 'o segredo das ligações nunca sai pela API');
  assert.equal((await api('PUT', 'config', { links_segredo: 'x' })).status, 400);
});

test('abrir a ligação (GET, HEAD) não altera nada e não mostra dados clínicos', async () => {
  const antes = await marc(M);
  for (const u of [`/c/${TOK}`, `/c/${TOK}?a=c`, `/c/${TOK}?a=d`]) {
    const r = await pub(u);
    assert.equal(r.status, 200);
    assert.match(r.html, /sexta-feira, 07\/03\/2031 às 15:00/); assert.match(r.html, /Dra\. Mensageira/); assert.match(r.html, /Clínica de Teste/);
    assert.match(r.html, /<button class="p">(Confirmo|Não posso ir)<\/button>/);
    assert.ok(!r.html.includes('NOTA-CLINICA-SECRETA') && !r.html.includes('Marília Teste') && !r.html.includes('9000002'), 'sem notas, apelido nem contactos');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
  }
  assert.equal((await fetch(`${base}/c/${TOK}`, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(`${base}/c/${TOK}`, { method: 'DELETE' })).status, 405);
  assert.deepEqual(await marc(M), antes);
  assert.equal((await pub('/c/logo')).headers.get('content-type'), 'image/png');
});

test('«Confirmo» (POST) passa a marcação a Confirmada; repetir não muda nada', async () => {
  const r = await pub(`/c/${TOK}`, { acao: 'confirmar' });
  assert.equal(r.status, 303); assert.equal(r.headers.get('location'), `/c/${TOK}`);
  const m1 = await marc(M);
  assert.equal(m1.estado_nome, 'Confirmada'); assert.ok(m1.confirmada_em); assert.equal(m1.desmarcar_em, null);
  assert.match((await pub(`/c/${TOK}`)).html, /Consulta confirmada/);
  relogio(0, '10:07');
  assert.equal((await pub(`/c/${TOK}`, { acao: 'confirmar' })).status, 303);
  assert.deepEqual(await marc(M), m1);
  const logs = (await ok('GET', 'logs')).filter(l => l.acao === 'resposta do paciente');
  assert.deepEqual(logs.map(l => l.detalhe), [`marcação=${M} confirmou`]);
  assert.equal((await pub(`/c/${TOK}`, { acao: 'apagar' })).status, 404, 'ação desconhecida');
});

test('«Não posso ir» não apaga: fica o pedido (com motivo) na agenda, na lista da receção e no painel de hoje', async () => {
  assert.equal((await pub(`/c/${TOK}`, { acao: 'desmarcar', motivo: ' =+ Estou   com gripe <b> ' })).status, 303);
  const m1 = await marc(M);
  assert.ok(m1.desmarcar_em); assert.equal(m1.desmarcar_motivo, 'Estou com gripe <b>'); assert.equal(m1.confirmada_em, null);
  assert.equal(m1.estado_nome, 'A Confirmar', 'continua marcada (ocupa o horário) até a receção decidir');
  assert.match((await pub(`/c/${TOK}`)).html, /Pedido registado/);
  assert.equal((await pub(`/c/${TOK}`, { acao: 'desmarcar', motivo: 'Estou com gripe <b>' })).status, 303); // repetido
  assert.deepEqual(await marc(M), m1);
  const ag = (await ok('GET', `agenda?de=${dia(3)}&ate=${dia(3)}`)).find(x => x.id === M);
  assert.ok(ag.desmarcar_em && ag.aviso_em);
  const lst = await ok('GET', 'listagens/pedidos-desmarcacao');
  assert.deepEqual(lst.rows.map(x => [x.id, x.paciente_nome, x.desmarcar_motivo]), [[M, 'Marília Teste', 'Estou com gripe <b>']]);
  assert.deepEqual((await ok('GET', 'dashboard')).pedidos_desmarcacao.map(x => [x.id, x.motivo]), [[M, 'Estou com gripe <b>']]);
  // mudou de ideias: a última resposta é a que vale
  await pub(`/c/${TOK}`, { acao: 'confirmar' });
  const m2 = await marc(M);
  assert.equal(m2.estado_nome, 'Confirmada'); assert.equal(m2.desmarcar_em, null); assert.equal(m2.desmarcar_motivo, null);
  assert.deepEqual((await ok('GET', 'listagens/pedidos-desmarcacao')).rows, []);
});

test('remarcar para outra data limpa a resposta do paciente (era para a data antiga); a ligação continua a ser a mesma', async () => {
  await pub(`/c/${TOK}`, { acao: 'desmarcar' });
  await ok('PUT', 'marcacoes/' + M, { inicio: `${dia(5)}T11:00`, fim: `${dia(5)}T11:30`, forcar: true });
  const m = await marc(M);
  assert.deepEqual([m.confirmada_em, m.desmarcar_em, m.desmarcar_motivo], [null, null, null]);
  assert.match((await pub(`/c/${TOK}`)).html, /domingo, 09\/03\/2031 às 11:00/);
});

test('token errado, marcação inexistente, consulta já começada ou desmarcada pela clínica: a mesma página, e o POST não altera nada', async () => {
  const [id, ass] = TOK.split('.');
  const trocada = ass.slice(0, -1) + (ass.endsWith('A') ? 'B' : 'A');
  const erradas = [`${id}.${trocada}`, `mzzzz.${ass}`, `p${id.slice(1)}.${ass}`, 'm1', 'm1.curto', `${id}.${ass}x`, '%00', `${id}.${ass}/extra`];
  const paginas = [];
  for (const t of erradas) {
    const g = await pub('/c/' + t); assert.equal(g.status, 404, t); paginas.push(g.html);
    assert.equal((await pub('/c/' + t, { acao: 'confirmar' })).status, 404, t);
  }
  assert.equal(new Set(paginas).size, 1, 'não se distingue um token errado de uma marcação que não existe');
  assert.match(paginas[0], /já não é válida/);
  const antes = await marc(M);
  // expira no início da consulta
  relogio(5, '10:59');
  assert.equal((await pub(`/c/${TOK}`)).status, 200);
  relogio(5, '11:00');
  const exp = await pub(`/c/${TOK}`);
  assert.equal(exp.status, 404); assert.equal(exp.html, paginas[0]);
  assert.equal((await pub(`/c/${TOK}`, { acao: 'confirmar' })).status, 404);
  assert.deepEqual(await marc(M), antes);
  // desmarcada pela clínica: a ligação deixa de servir
  relogio(0, '10:10');
  const p2 = await paciente(), m2 = await marcar(p2, 2, '09:00');
  const t2 = COM.token('m', m2);
  assert.equal((await pub('/c/' + t2)).status, 200);
  await ok('PUT', 'marcacoes/' + m2, { estado_id: est.Desmarcada });
  assert.equal((await pub('/c/' + t2)).status, 404);
  assert.equal((await pub('/c/' + t2, { acao: 'confirmar' })).status, 404);
  assert.equal((await marc(m2)).confirmada_em, null);
});

// ---------- 2. lembrete com o cron a correr uma vez por dia ----------
test('lembrete com cron diário: cada marcação recebe um, uma só vez, nunca depois da consulta; quem marca já dentro da antecedência não recebe', async () => {
  await soLigado('lembrete', 'sms');
  await ok('PUT', 'config', { lembrete_horas: '24', url_publica: base }); // os envios agendados não têm pedido de onde tirar o endereço
  // marcadas com antecedência (há uma semana)
  relogio(-7, '10:00');
  const p = await paciente();
  const hojeTarde = await marcar(p, 10, '15:00'), hojeCedo = await marcar(p, 10, '08:10'), amanha = await marcar(p, 11, '17:30'), depois = await marcar(p, 12, '09:00');
  const faltou = await marcar(p, 11, '10:00', { estado_id: est.Faltou }), semSms = await marcar(await paciente({ sms_ok: 0 }), 11, '11:00');
  const inativo = await paciente(); const mInativo = await marcar(inativo, 11, '12:00'); await ok('PUT', 't/pacientes/' + inativo, { ativo: 0 });
  // de madrugada o cron não envia nada (horário de envio 08:00–21:00)
  relogio(10, '03:00');
  let n = sms.length, r = await cron();
  assert.equal(r.lembretes, 0); assert.match(r.aviso, /Fora do horário de envio/); assert.equal(sms.length, n);
  // cron da manhã: as de hoje que ainda não começaram e todas as de amanhã; a de depois de amanhã fica para o cron de amanhã
  relogio(10, '08:30');
  const dentro = await marcar(p, 11, '08:00'); // marcada agora para daqui a 23,5 h: já está dentro da antecedência
  const fora = await marcar(p, 11, '16:00');   // marcada agora para daqui a 31,5 h
  r = await cron();
  assert.equal(r.lembretes, 4); // hojeTarde, amanha, semSms (sem consentimento: tratado, não enviado), fora
  const lem = async id => !!(await marc(id)).lembrete_em;
  assert.deepEqual(await Promise.all([hojeTarde, amanha, semSms, fora, dentro].map(lem)), [true, true, true, true, true]);
  assert.deepEqual(await Promise.all([hojeCedo, depois, faltou, mInativo].map(lem)), [false, false, false, false]);
  const enviados = sms.slice(n).map(s => s.corpo.content);
  assert.equal(enviados.length, 3);
  assert.deepEqual(enviados.map(t => /dia (\S+) às (\S+)/.exec(t).slice(1).join(' ')).sort(), [`${dia(10).split('-').reverse().join('/')} 15:00`, `${dia(11).split('-').reverse().join('/')} 16:00`, `${dia(11).split('-').reverse().join('/')} 17:30`]);
  assert.ok(enviados.every(t => /\nPara confirmar ou avisar que não pode vir: http/.test(t)));
  assert.ok((await historico('?origem=lembrete&resultado=sem-consentimento')).some(h => h.marcacao_id === semSms));
  // o cron repetido (ou duas instâncias) não envia a dobrar
  n = sms.length;
  assert.equal((await cron()).lembretes, 0); assert.equal((await cron()).lembretes, 0);
  assert.equal(sms.length, n);
  // no dia seguinte: só a de depois de amanhã (a "dentro" começou às 08:00 sem lembrete, como previsto)
  relogio(11, '08:30');
  assert.equal((await cron()).lembretes, 1);
  assert.deepEqual(sms.slice(n).map(s => /dia (\S+) às (\S+)/.exec(s.corpo.content)[2]), ['09:00']);
  // remarcar para mais tarde volta a dar direito a lembrete da data nova
  await ok('PUT', 'marcacoes/' + amanha, { inicio: `${dia(14)}T10:00`, fim: `${dia(14)}T10:30`, forcar: true });
  assert.equal(await lem(amanha), false);
  await ok('PUT', 'config', { lembrete_horas: '24' });
});

// ---------- 3. os outros automatismos ----------
test('falta à consulta: no dia seguinte, uma vez, com consentimento, só a quem não remarcou', async () => {
  relogio(20, '09:00');
  await soLigado('falta', 'sms');
  const faltoso = await paciente(), semOk = await paciente({ sms_ok: 0 }), remarcou = await paciente(), inativo = await paciente(), antigo = await paciente();
  for (const p of [faltoso, semOk, remarcou, inativo]) await marcar(p, 19, '10:00', { estado_id: est.Faltou });
  await marcar(faltoso, 19, '16:00', { estado_id: est.Faltou }); // duas faltas no mesmo dia: uma mensagem
  await marcar(antigo, 15, '10:00', { estado_id: est.Faltou });  // falta de há 5 dias: já não se envia
  await marcar(remarcou, 25, '10:00');
  await ok('PUT', 't/pacientes/' + inativo, { ativo: 0 });
  const n = sms.length;
  const r = await cron();
  assert.equal(r.falta, 2); assert.equal(r.lembretes, 0);
  assert.deepEqual(sms.slice(n).map(s => s.corpo.recipient), ['351' + (await ok('GET', 't/pacientes/' + faltoso)).telemovel]); // um só SMS, a quem faltou
  assert.match(sms[n].corpo.content, new RegExp(`não compareceu à consulta de ${dia(19).split('-').reverse().join('/')}`));
  const h = await historico('?origem=falta');
  assert.deepEqual(h.map(x => [x.paciente_id, x.estado]).sort(), [[faltoso, 'enviado'], [semOk, 'sem consentimento']].sort());
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 }); // repetido: nada
  relogio(21, '09:00');
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 }); // no dia seguinte também não repete
  assert.equal(sms.length, n + 1);
});

let PANIV, CANCELAR;
test('aniversário: no dia, uma vez por ano; o e-mail (marketing) leva o cabeçalho e a ligação de cancelamento', async () => {
  relogio(30, '09:00');
  await soLigado('aniversario', 'sms,email');
  const md = dia(30).slice(5);
  PANIV = await paciente({ data_nasc: '1980-' + md });
  await paciente({ data_nasc: '1980-' + dia(31).slice(5) }); // faz anos amanhã
  const inativo = await paciente({ data_nasc: '1975-' + md }); await ok('PUT', 't/pacientes/' + inativo, { ativo: 0 });
  const n = sms.length, k = mails.length;
  assert.equal((await cron()).aniversario, 1);
  assert.equal(sms.length, n + 1); assert.equal(mails.length, k + 1);
  // o SMS de marketing leva no fim a ligação para deixar de receber (a mesma do e-mail)
  const fim = /^Parabéns Paciente\d+! A equipa da Clínica de Teste deseja-lhe um feliz aniversário\. Sair: (http:\/\/127\.0\.0\.1:\d+\/c\/p[0-9a-z]+\.[\w-]{22})$/.exec(sms[n].corpo.content);
  assert.ok(fim, sms[n].corpo.content);
  const e = ler(mails[k].bruto);
  CANCELAR = /^<(http:\/\/127\.0\.0\.1:\d+(\/c\/p[0-9a-z]+\.[\w-]{22}))>$/.exec(e.h('List-Unsubscribe'))[2];
  assert.equal(e.h('List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  assert.equal(fim[1], base + CANCELAR);
  assert.ok(e.html.includes(`${CANCELAR}" style="color:#6b7280">Não quero receber estas mensagens</a>`));
  assert.ok(e.texto.endsWith(`Não quero receber estas mensagens: ${base}${CANCELAR}`));
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 });
  assert.equal(sms.length, n + 1);
});

test('cancelamento de marketing: abrir a ligação não cancela; o POST (botão ou «um clique» do leitor de e-mail) tira o consentimento e fica registado', async () => {
  const g = await pub(CANCELAR);
  assert.equal(g.status, 200); assert.match(g.html, /Deixar de receber mensagens\?/);
  assert.ok(!/Paciente\d+/.test(g.html), 'a página não diz de quem é');
  let p = await ok('GET', 't/pacientes/' + PANIV);
  assert.deepEqual([p.email_ok, p.sms_ok], [1, 1]);
  assert.equal((await pub(CANCELAR, { 'List-Unsubscribe': 'One-Click' })).status, 200);
  p = await ok('GET', 't/pacientes/' + PANIV);
  assert.deepEqual([p.email_ok, p.sms_ok], [0, 0]);
  assert.equal((await pub(CANCELAR, {})).status, 200); // repetido
  const logs = (await ok('GET', 'logs')).filter(l => l.acao === 'cancelar mensagens');
  assert.deepEqual(logs.map(l => l.detalhe), [`paciente=${PANIV} (pela ligação da mensagem)`]);
  // daí em diante nada lhe é enviado
  const r = await ok('POST', 'sms/enviar', { modelo_id: modelos['Aniversário'], paciente_ids: [PANIV], canais: ['sms', 'email'] });
  assert.deepEqual(r.map(x => x.estado), ['sem consentimento', 'sem consentimento']);
  assert.equal((await pub(CANCELAR.replace(/.$/, c => c === 'A' ? 'B' : 'A'), {})).status, 404);
});

test('revisão: aos N meses sem consulta e sem marcação futura, uma vez; não dispara para os pacientes antigos todos', async () => {
  relogio(40, '09:00');
  await soLigado('revisao', 'email');
  await ok('PUT', 'config', { revisao_meses: '6' });
  const mesesAtras = (meses, dias) => { const d = new Date(`${dia(40)}T12:00`); d.setMonth(d.getMonth() - meses); d.setDate(d.getDate() - dias); return Math.round((d - new Date(`${DIA0}T12:00`)) / 864e5); };
  const devido = await paciente(), antigo = await paciente(), recente = await paciente(), comFutura = await paciente(), semOk = await paciente({ email_ok: 0 });
  await realizada(devido, mesesAtras(6, 3), '10:00'); await realizada(devido, mesesAtras(9, 0), '10:00');
  await realizada(antigo, mesesAtras(30, 0), '10:00');
  await realizada(recente, mesesAtras(5, 0), '10:00');
  await realizada(comFutura, mesesAtras(6, 3), '11:00'); await marcar(comFutura, 50, '10:00');
  await realizada(semOk, mesesAtras(6, 3), '12:00');
  const k = mails.length;
  assert.equal((await cron()).revisao, 2); // devido e semOk (tratado, não enviado)
  assert.equal(mails.length, k + 1);
  assert.equal(mails[k].para, (await ok('GET', 't/pacientes/' + devido)).email);
  assert.ok(ler(mails[k].bruto).h('List-Unsubscribe'), 'a revisão é marketing');
  assert.deepEqual((await historico('?origem=revisao')).map(h => [h.paciente_id, h.estado]).sort(), [[devido, 'enviado'], [semOk, 'sem consentimento']].sort());
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 });
  relogio(45, '09:00');
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 });
  assert.equal(mails.length, k + 1);
});

test('pós-consulta: no dia seguinte a uma consulta realizada, uma vez', async () => {
  relogio(60, '09:00');
  await soLigado('posconsulta', 'sms');
  const veio = await paciente(), marcado = await paciente();
  await realizada(veio, 59, '10:00'); await marcar(marcado, 59, '11:00');
  const n = sms.length;
  assert.equal((await cron()).posconsulta, 1);
  assert.match(sms[n].corpo.content, /obrigado pela sua visita à Clínica de Teste/);
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 });
  assert.equal(sms.length, n + 1);
  await soLigado(null);
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 });
});

// ---------- 4. a função para os outros módulos, o histórico e os erros do SMTP ----------
test('enviarA com contactos (campanhas): consentimento explícito, origem no histórico, cancelamento pela ligação', async () => {
  const contactos = [{ contacto_id: 7, nome: 'Belmira Contacto', email: 'belmira@example.com', telemovel: '900000301', email_ok: 1, sms_ok: 1 },
    { contacto_id: 8, nome: 'Sem Consentimento', email: 'sem@example.com' }];
  const k = mails.length;
  const r = await COM.enviarA({ contactos, texto: 'Olá {primeiro_nome}, este mês há rastreios na {clinica}.', assunto: 'Rastreios', canais: ['email'], origem: 'campanha', base });
  assert.deepEqual(r.map(x => [x.contacto_id, x.paciente_id, x.estado]).sort(), [[7, null, 'enviado'], [8, null, 'sem consentimento']]);
  const e = ler(mails[k].bruto);
  assert.match(e.texto, /^Olá Belmira, este mês há rastreios na Clínica de Teste\./);
  assert.equal(e.h('Subject'), 'Rastreios'); assert.equal(e.h('Auto-Submitted'), undefined);
  const sair = /^<http:\/\/127\.0\.0\.1:\d+(\/c\/c7\.[\w-]{22})>$/.exec(e.h('List-Unsubscribe'))[1];
  assert.deepEqual((await historico('?origem=campanha')).map(h => [h.contacto_id, h.estado]).sort(), [[7, 'enviado'], [8, 'sem consentimento']]);
  assert.equal((await pub(sair, {})).status, 200);
  assert.deepEqual((await COM.enviarA({ contactos, texto: 'Outra', canais: ['email', 'sms'], origem: 'campanha', base })).map(x => x.estado).sort(), ['sem consentimento', 'sem consentimento', 'sem consentimento', 'sem número']);
  await assert.rejects(COM.enviarA({ paciente_ids: [P], canais: ['sms'] }), /Escolha um modelo/);
});

test('histórico: filtra por origem e por resultado', async () => {
  const todos = await historico();
  assert.ok(new Set(todos.map(h => h.origem)).size >= 6);
  for (const [q, f] of [['?origem=lembrete', h => h.origem === 'lembrete'], ['?resultado=enviado', h => h.estado === 'enviado'], ['?resultado=sem-consentimento', h => h.estado === 'sem consentimento'],
    ['?origem=falta&resultado=enviado', h => h.origem === 'falta' && h.estado === 'enviado'], ['?origem=manual', h => h.origem === 'manual']]) {
    const linhas = await historico(q);
    assert.ok(linhas.length > 0, q); assert.ok(linhas.every(f), q);
    assert.equal(linhas.length, todos.filter(f).length, q);
  }
  assert.deepEqual(await historico('?origem=nao-existe'), []);
});

test('«Testar e-mail»: o erro do servidor SMTP chega legível e sem a palavra-passe', async () => {
  const k = mails.length;
  await ok('POST', 'sms/teste', { canal: 'email', para: 'admin@example.com' });
  assert.match(ler(mails[k].bruto).html, /o envio de e-mail da clínica está a funcionar/);
  recusarAuth = true;
  let r = await api('POST', 'sms/teste', { canal: 'email', para: 'admin@example.com' });
  recusarAuth = false;
  assert.equal(r.status, 502);
  assert.match(r.body.erro, /recusou o utilizador ou a palavra-passe.*535 5\.7\.8 Authentication failed/);
  assert.ok(!r.body.erro.includes(Buffer.from('palavra-passe-smtp').toString('base64')) && !r.body.erro.includes('palavra-passe-smtp'));
  const porta = smtpFalso.address().port;
  await new Promise(res => smtpFalso.close(res));
  r = await api('POST', 'sms/teste', { canal: 'email', para: 'admin@example.com' });
  assert.equal(r.status, 502); assert.match(r.body.erro, new RegExp(`recusou a ligação na porta ${porta}`));
  await ok('PUT', 'config', { smtp_host: 'servidor.que.nao.existe.invalid' });
  r = await api('POST', 'sms/teste', { canal: 'email', para: 'admin@example.com' });
  assert.equal(r.status, 502); assert.match(r.body.erro, /não encontrado: confirme o nome do servidor SMTP/);
  await arrancarSmtp();
  await ok('PUT', 'config', { smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port) });
});

test('sem endereço público conhecido (envio agendado sem url_publica), a mensagem sai sem a linha da ligação e o cron avisa', async () => {
  relogio(70, '09:00');
  await soLigado('lembrete', 'sms');
  await ok('PUT', 'config', { url_publica: '' });
  const p = await paciente();
  relogio(60, '09:00'); const m = await marcar(p, 71, '10:00'); relogio(70, '09:00');
  const n = sms.length;
  const r = await cron();
  assert.equal(r.lembretes, 1); assert.match(r.aviso, /Falta o endereço público/);
  assert.match(sms[n].corpo.content, /^Olá Paciente\d+, lembramos a sua consulta na Clínica de Teste no dia \S+ às 10:00 com Dra\. Mensageira\.$/);
  assert.ok((await marc(m)).lembrete_em);
  await soLigado(null);
});

// ---------- 5. limite de pedidos às páginas públicas (fica para o fim: bloqueia o endereço dos testes) ----------
test('páginas públicas: 30 tokens errados em 10 minutos bloqueiam o endereço (429), também para ligações válidas', async () => {
  relogio(0, '12:00');
  const p = await paciente(), m = await marcar(p, 3, '09:00'), t = COM.token('m', m);
  let ultimo;
  for (let i = 0; i < 40 && ultimo !== 429; i++) ultimo = (await pub('/c/m1.' + 'A'.repeat(22))).status;
  assert.equal(ultimo, 429);
  assert.equal((await pub('/c/' + t)).status, 429);
  assert.equal((await pub('/c/' + t, { acao: 'confirmar' })).status, 429);
  assert.equal((await marc(m)).confirmada_em, null);
  mock.timers.setTime(Date.now() + 11 * 60e3); // passados 10 minutos volta a responder
  assert.equal((await pub('/c/' + t)).status, 200);
});

// ---------- 6. migração dos modelos de fábrica ----------
test('migração: um modelo ainda igual ao texto de fábrica antigo ganha a ligação; um que a clínica alterou fica como está', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-modelos-'));
  const correr = codigo => execFileSync(process.execPath, ['-e', codigo], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, DATA_DIR: d, ADMIN_PASSWORD: 'segredo-de-teste' }, encoding: 'utf8' });
  try {
    // uma base "antiga": o lembrete com o texto de fábrica anterior, a confirmação alterada pela clínica, e a versão do esquema por atualizar
    correr(`const D = require('./db');
      D.run("UPDATE sms_modelos SET texto=? WHERE nome='Lembrete de consulta'", 'Olá {primeiro_nome}, lembramos a sua consulta na {clinica} no dia {data} às {hora} com {medico}. Responda SIM para confirmar. Obrigado!');
      D.run("UPDATE sms_modelos SET texto='Texto da clínica' WHERE nome='Confirmação de marcação'");
      D.run("DELETE FROM sms_modelos WHERE nome='Pós-consulta'"); D.run("DELETE FROM config WHERE chave LIKE 'posconsulta%'");
      D.run("UPDATE config SET valor='antiga' WHERE chave='esquema_versao'"); D.db.close();`);
    const r = JSON.parse(correr(`const D = require('./db');
      process.stdout.write(JSON.stringify({ m: Object.fromEntries(D.all('SELECT nome, texto FROM sms_modelos').map(x => [x.nome, x.texto])), c: D.getConfig() })); D.db.close();`).split('\n').pop());
    assert.equal(r.m['Lembrete de consulta'], 'Olá {primeiro_nome}, lembramos a sua consulta na {clinica} no dia {data} às {hora} com {medico}.\nPara confirmar ou avisar que não pode vir: {link}');
    assert.equal(r.m['Confirmação de marcação'], 'Texto da clínica');
    assert.ok(r.m['Pós-consulta']);
    assert.equal(r.c.posconsulta_auto, '0'); assert.ok(r.c.posconsulta_modelo_id); assert.equal(r.c.revisao_meses, '12');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
