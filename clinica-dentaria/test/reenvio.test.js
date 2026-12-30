'use strict';
// Mensagens mais robustas, pela superfície HTTP, com SMTP e API de SMS falsos (locais) que falham quando o teste manda:
//  - uma falha transitória volta a tentar-se (15 min, 2 h, dia seguinte) e a mensagem chega UMA vez; uma falha definitiva não se repete;
//  - o que já não faz sentido não sai (consulta passada ou desmarcada, quem cancelou); a receção reenvia à mão com as mesmas regras;
//  - contactos do funil (sem ficha) recebem a ligação de cancelamento e deixam de entrar em campanhas;
//  - o SMS de marketing leva sempre a forma de sair, ou não sai.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-reenvio-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.CRON_SECRET = 'segredo-do-cron-com-32-caracteres';
const { server } = require('../server');
const D = require('../db');
const COM = require('../comunicacao');

let base;
const ck = {};
async function api(metodo, url, corpo, quem = 'admin', headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: ck[quem] || '', ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck[quem] = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const cron = () => ok('GET', 'cron/lembretes', null, 'ninguem', { Authorization: 'Bearer ' + process.env.CRON_SECRET });
async function pub(caminho, campos) {
  const r = await fetch(base + caminho, { method: campos ? 'POST' : 'GET', redirect: 'manual', headers: campos ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}, body: campos ? new URLSearchParams(campos).toString() : undefined });
  return { status: r.status, html: await r.text() };
}
const ate = async cond => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 15)); assert.ok(cond(), 'à espera do envio'); };

// ---------- servidores falsos ----------
const mails = [], sms = []; // só o que foi ACEITE
let smtpFalso, smsFalso, smsEstado = 201, pedidosSms = 0, rcpt = '250 OK', pedidosRcpt = 0;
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
          if (/^EHLO/i.test(l)) s.write('250-falso\r\n250 SIZE 1000000\r\n');
          else if (/^MAIL FROM:<(.*)>/i.test(l)) { m.de = RegExp.$1; diz('250 OK'); }
          else if (/^RCPT TO:<(.*)>/i.test(l)) { m.para = RegExp.$1; pedidosRcpt++; diz(rcpt); }
          else if (/^DATA/i.test(l)) { dados = ''; diz('354 Go'); }
          else if (/^QUIT/i.test(l)) { diz('221 Bye'); s.end(); }
          else diz('250 OK');
        }
      });
      s.on('error', () => {});
    }).listen(0, '127.0.0.1', res);
  });
}
const texto = bruto => { const m = /Content-Type: text\/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(bruto); return Buffer.from(m[1], 'base64').toString('utf8'); };
const html = bruto => { const m = /Content-Type: text\/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(bruto); return Buffer.from(m[1], 'base64').toString('utf8'); };
const cab = (bruto, n) => (new RegExp(`^${n}: (.*)$`, 'mi').exec(bruto.slice(0, bruto.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ')) || [])[1];

// ---------- relógio e dados ----------
const DIA0 = '2031-03-04'; // terça-feira
const dia = n => { const d = new Date(DIA0 + 'T12:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const relogio = (n, hora) => mock.timers.setTime(new Date(`${dia(n)}T${hora}`).getTime());
let est, modelos, MED, seq = 0;
const paciente = async (extra = {}) => { seq++; return (await ok('POST', 't/pacientes', { data_nasc: '1980-05-20', nome: `Paciente${seq} Teste`, telemovel: '9000003' + String(seq).padStart(2, '0'), email: `r${seq}@example.com`, sms_ok: 1, email_ok: 1, ...extra })).id; };
const marcar = async (p, n, hora, extra = {}) => (await ok('POST', 'marcacoes', { paciente_id: p, medico_id: MED, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}${String(Number(hora.slice(3)) + 20).padStart(2, '0')}`, forcar: true, sem_aviso: true, ...extra })).id;
const AUTOS = ['confirmacao', 'lembrete', 'falta', 'aniversario', 'revisao', 'posconsulta'];
const soLigado = (k, canais = 'sms') => ok('PUT', 'config', { ...Object.fromEntries(AUTOS.map(a => [a + '_auto', a === k ? '1' : '0'])), ...(k ? { [k + '_canais']: canais } : {}) });
const linha = async id => (await ok('GET', 'sms/historico')).find(h => h.id === id);
const linhaBD = id => D.get('SELECT * FROM sms_historico WHERE id=?', id); // sem passar pelo histórico (que aproveita para reenviar)
const enviar = async (corpo, quem) => ok('POST', 'sms/enviar', corpo, quem);

before(async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(`${DIA0}T10:00`) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await arrancarSmtp();
  smsFalso = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    pedidosSms++;
    if (smsEstado >= 200 && smsEstado < 300) sms.push(JSON.parse(b).content);
    res.writeHead(smsEstado, { 'Content-Type': 'application/json' }).end('{}');
  }); });
  await new Promise(r => smsFalso.listen(0, '127.0.0.1', r));
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  const lk = await ok('GET', 'lookups');
  est = Object.fromEntries(lk.estados.map(e => [e.nome, e.id]));
  modelos = Object.fromEntries(lk.sms_modelos.map(m => [m.nome, m.id]));
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Insistente' })).id;
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Teste', clinica_telefone: '220000000', url_publica: base,
    smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port), smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example',
    sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/sms`, sms_metodo: 'POST', sms_remetente: 'Clinica', sms_corpo: '{"recipient":"{numero}","content":"{texto}"}' });
  await soLigado(null);
  modelos.simples = (await ok('POST', 't/sms_modelos', { nome: 'Aviso simples', texto: 'Ola {primeiro_nome}, a clinica fecha na sexta.', ativo: 1 })).id;
  for (const [login, perfil, medico_id] of [['rec', 'rececao', null], ['med', 'medico', MED], ['ass', 'assistente', null]]) {
    await ok('POST', 'users', { nome: login, login, password: 'provisoria1', perfil, medico_id });
    D.run('UPDATE users SET trocar_pw=0 WHERE login=?', login);
    await ok('POST', 'login', { login, password: 'provisoria1' }, login);
  }
});
after(() => { mock.timers.reset(); server.close(); smtpFalso.close(); smsFalso.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- 1. reenvio ----------
test('falha transitória (503 do fornecedor de SMS): entra na fila, sai 15 minutos depois e chega uma só vez', async () => {
  relogio(0, '10:00');
  const p = await paciente();
  smsEstado = 503;
  const [r] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] });
  assert.equal(r.estado, 'erro'); assert.equal(r.a_repetir, true); assert.match(r.erro, /HTTP 503.*indisponível/);
  let h = await linha(r.id);
  assert.deepEqual([h.estado, h.reenvios, h.proxima_em, h.max_reenvios], ['erro', 0, `${dia(0)}T10:15`, 3]);
  assert.equal(h.carga, undefined, 'a carga do reenvio não vai para o ecrã');
  smsEstado = 201;
  const n = sms.length, ped = pedidosSms;
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 }, 'ainda não venceu');
  assert.equal(pedidosSms, ped);
  relogio(0, '10:16');
  // dois crons ao mesmo tempo: só um fica com o envio
  const [a, b] = await Promise.all([cron(), cron()]);
  assert.equal((a.reenviadas || 0) + (b.reenviadas || 0), 1);
  assert.equal(sms.length, n + 1); assert.equal(sms[n], 'Ola Paciente1, a clinica fecha na sexta.');
  h = await linha(r.id);
  assert.deepEqual([h.estado, h.erro, h.proxima_em, h.reenvios], ['enviado', null, null, 1]);
  relogio(0, '13:00'); await cron(); relogio(1, '09:00'); await cron();
  assert.equal(sms.length, n + 1, 'entregue: nunca volta a sair');
});

test('o fornecedor continua em baixo: 15 minutos, 2 horas, dia seguinte à abertura, e desiste (3 tentativas); a receção pode reenviar à mão', async () => {
  relogio(2, '19:30');
  const p = await paciente();
  smsEstado = 503;
  const [r] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] });
  const ped = pedidosSms;
  assert.equal(linhaBD(r.id).proxima_em, `${dia(2)}T19:45`);
  relogio(2, '19:46'); await cron();
  assert.deepEqual([pedidosSms - ped, linhaBD(r.id).reenvios, linhaBD(r.id).proxima_em], [1, 1, `${dia(3)}T08:00`], '2 horas depois já era fora do horário de envio: passa para a abertura');
  relogio(2, '23:00'); await cron();
  assert.equal(pedidosSms - ped, 1, 'fora do horário de envio não se tenta');
  relogio(3, '08:01'); await cron();
  assert.deepEqual([pedidosSms - ped, linhaBD(r.id).reenvios, linhaBD(r.id).proxima_em], [2, 2, `${dia(4)}T08:00`]);
  relogio(4, '08:01'); await cron();
  let h = linhaBD(r.id);
  assert.deepEqual([pedidosSms - ped, h.reenvios, h.proxima_em, h.estado], [3, 3, null, 'erro']);
  relogio(5, '09:00'); await cron();
  assert.equal(pedidosSms - ped, 3, 'desistiu');
  // reenvio manual: médico e assistente não; a receção sim
  for (const quem of ['med', 'ass']) assert.equal((await api('POST', 'sms/reenviar', { id: r.id }, quem)).status, 403, quem);
  smsEstado = 201;
  const n = sms.length;
  const m = await ok('POST', 'sms/reenviar', { id: r.id }, 'rec');
  assert.equal(m.estado, 'enviado'); assert.equal(sms.length, n + 1);
  const de_novo = await api('POST', 'sms/reenviar', { id: r.id }, 'rec');
  assert.equal(de_novo.status, 409); assert.match(de_novo.body.erro, /já foi enviada/);
  assert.equal(sms.length, n + 1);
  assert.equal((await api('POST', 'sms/reenviar', { id: 999999 })).status, 404);
});

test('com o cron diário, a atividade normal (qualquer pedido com sessão) faz sair as tentativas vencidas', async () => {
  relogio(6, '10:00');
  const p = await paciente();
  smsEstado = 503;
  const [r] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] });
  smsEstado = 201;
  const n = sms.length;
  relogio(6, '10:20');
  await ok('GET', 'me', null, 'med');
  await ate(() => sms.length === n + 1);
  await ate(() => linhaBD(r.id).estado === 'enviado');
});

test('falha definitiva (número recusado, HTTP 400; endereço de e-mail que não existe, 550): não se repete e fica com o motivo', async () => {
  relogio(7, '10:00');
  const p = await paciente();
  smsEstado = 400; rcpt = '550 5.1.1 User unknown';
  const r = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms', 'email'] });
  smsEstado = 201; rcpt = '250 OK';
  assert.deepEqual(r.map(x => [x.estado, !!x.a_repetir]), [['erro', false], ['erro', false]]);
  const s = r.find(x => x.canal === 'sms'), e = r.find(x => x.canal === 'email');
  assert.match(s.erro, /SMS recusado pelo fornecedor \(HTTP 400\): o número ou o texto não foi aceite/);
  assert.match(e.erro, /^O servidor recusou o remetente ou o destinatário.*550 5\.1\.1 User unknown/);
  const ped = pedidosSms, pr = pedidosRcpt;
  relogio(7, '10:20'); await cron(); relogio(8, '09:00'); await cron();
  assert.deepEqual([pedidosSms - ped, pedidosRcpt - pr], [0, 0]);
  assert.deepEqual([linhaBD(s.id).proxima_em, linhaBD(e.id).estado], [null, 'erro']);
  // um número que nem chega ao fornecedor
  const q = await paciente({ telemovel: '12' });
  const [x] = await enviar({ modelo_id: modelos.simples, paciente_ids: [q], canais: ['sms'] });
  assert.deepEqual([x.estado, x.erro, !!x.a_repetir], ['erro', 'Número de telemóvel inválido', false]);
});

test('e-mail: recusa temporária do servidor (450) volta a tentar e chega igual ao que ia sair (botões da confirmação)', async () => {
  relogio(9, '10:00');
  await soLigado('confirmacao', 'email');
  const p = await paciente();
  rcpt = '450 4.2.1 Mailbox busy';
  const hid = () => D.get("SELECT id FROM sms_historico WHERE paciente_id=? AND canal='email'", p)?.id;
  await marcar(p, 12, '15:00', { sem_aviso: false });
  await ate(() => hid());
  const h = linhaBD(hid());
  assert.deepEqual([h.estado, h.origem, h.proxima_em], ['erro', 'confirmacao', `${dia(9)}T10:15`]);
  assert.match(h.erro, /recusa temporária.*450 4\.2\.1/);
  rcpt = '250 OK';
  const k = mails.length;
  relogio(9, '10:16');
  assert.equal((await cron()).reenviadas, 1);
  assert.equal(mails.length, k + 1);
  assert.match(html(mails[k].bruto), /\/c\/m[0-9a-z]+\.[\w-]{22}\?a=c"[^>]*>Confirmo a consulta<\/a>/);
  assert.match(texto(mails[k].bruto), /ficou marcada para/);
  assert.equal(linhaBD(h.id).carga, null, 'entregue: a carga já não é precisa');
  await soLigado(null);
});

// ---------- 2. o que já não faz sentido não sai ----------
test('lembrete que falhou e cuja consulta entretanto começou não é reenviado', async () => {
  relogio(20, '09:00');
  await soLigado('lembrete', 'sms');
  const p = await paciente();
  relogio(15, '09:00'); const m = await marcar(p, 20, '09:10'); relogio(20, '09:00');
  smsEstado = 503;
  assert.equal((await cron()).lembretes, 1);
  smsEstado = 201;
  const h = D.get("SELECT * FROM sms_historico WHERE marcacao_id=? AND origem='lembrete'", m);
  assert.deepEqual([h.estado, h.proxima_em], ['erro', `${dia(20)}T09:15`]);
  const n = sms.length;
  relogio(20, '09:16'); await cron();
  assert.equal(sms.length, n);
  assert.deepEqual([linhaBD(h.id).estado, linhaBD(h.id).erro, linhaBD(h.id).proxima_em], ['erro', 'Não reenviada: a consulta já passou.', null]);
  const manual = await api('POST', 'sms/reenviar', { id: h.id }, 'rec');
  assert.equal(manual.status, 409); assert.match(manual.body.erro, /a consulta já passou/);
  assert.equal(sms.length, n);
  await soLigado(null);
});

test('confirmação de consulta desmarcada ou remarcada, e mensagem a quem entretanto cancelou: não são reenviadas', async () => {
  relogio(30, '10:00');
  await soLigado('confirmacao', 'sms');
  const p1 = await paciente(), p2 = await paciente(), p3 = await paciente();
  smsEstado = 503;
  const m1 = await marcar(p1, 33, '15:00', { sem_aviso: false }), m2 = await marcar(p2, 33, '16:00', { sem_aviso: false });
  const [r3] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p3], canais: ['sms'] });
  const de = m => D.get("SELECT * FROM sms_historico WHERE marcacao_id=? AND origem='confirmacao'", m);
  await ate(() => de(m1) && de(m2));
  smsEstado = 201;
  await soLigado(null);
  await ok('PUT', 'marcacoes/' + m1, { estado_id: est.Desmarcada });
  await ok('PUT', 'marcacoes/' + m2, { inicio: `${dia(34)}T11:00`, fim: `${dia(34)}T11:20`, forcar: true, sem_aviso: true });
  assert.equal((await pub('/c/' + COM.token('p', p3), {})).status, 200); // cancelou pela ligação
  const n = sms.length;
  relogio(30, '10:16'); await cron();
  assert.equal(sms.length, n);
  assert.deepEqual([de(m1).erro, de(m2).erro, linhaBD(r3.id).erro], ['Não reenviada: a consulta foi desmarcada.', 'Não reenviada: a consulta mudou de data.', 'Não reenviada: a pessoa deixou de autorizar mensagens.']);
  assert.ok([de(m1), de(m2), linhaBD(r3.id)].every(h => h.estado === 'erro' && h.proxima_em === null));
});

test('a receção volta a enviar à mão antes da nova tentativa: a mensagem igual que estava na fila já não sai', async () => {
  relogio(40, '10:00');
  const p = await paciente();
  smsEstado = 503;
  const [r] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] });
  smsEstado = 201;
  const n = sms.length;
  const [r2] = await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] }, 'rec');
  assert.equal(r2.estado, 'enviado');
  relogio(40, '10:16'); await cron();
  assert.equal(sms.length, n + 1);
  assert.deepEqual([linhaBD(r.id).estado, linhaBD(r.id).proxima_em], ['erro', null]);
});

// ---------- 3. SMS de marketing: leva sempre a forma de sair ----------
test('SMS de campanha: leva « Sair: <ligação>» no fim e a previsão conta os caracteres e os SMS já com ele; a mensagem de serviço não leva', async () => {
  relogio(50, '10:00');
  const p = await paciente({ nome: 'Marcolina Campanha', data_nasc: '1977-09-09' });
  const seg = { aniversario_de: '09-09', aniversario_ate: '09-09' };
  const pv = await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms'], modelo_id: modelos.simples }, 'rec');
  const n = sms.length;
  const k = await ok('POST', 'comercial/campanhas', { nome: 'Fecho', segmento: seg, canais: ['sms'], modelo_id: modelos.simples, confirmar: 1 }, 'rec');
  assert.equal(k.enviados, 1);
  const m = new RegExp(`^Ola Marcolina, a clinica fecha na sexta\\. Sair: ${base}(/c/p[0-9a-z]+\\.[\\w-]{22})$`).exec(sms[n]);
  assert.ok(m, sms[n]);
  assert.equal(m[1], '/c/' + COM.token('p', p));
  assert.deepEqual([pv.sms.caracteres, pv.sms.partes, pv.sms.sufixo, pv.sms.sem_endereco, pv.sms.unicode], [sms[n].length, 1, true, false, false]);
  // com acentos cada SMS leva 70 caracteres: a previsão diz quantos SMS são
  const pa = (await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms'], modelo_id: modelos['Revisão anual'] })).sms;
  assert.equal(pa.unicode, true); assert.equal(pa.partes, Math.ceil(pa.caracteres / 67)); assert.ok(pa.partes >= 3);
  assert.deepEqual(COM.contarSms('a'.repeat(160)), { caracteres: 160, partes: 1, unicode: false });
  assert.deepEqual(COM.contarSms('a'.repeat(161)), { caracteres: 161, partes: 2, unicode: false });
  assert.deepEqual(COM.contarSms('ã'.repeat(71)), { caracteres: 71, partes: 2, unicode: true });
  // modelo que já traz {link_cancelar}: não leva a ligação duas vezes
  const com = (await ok('POST', 't/sms_modelos', { nome: 'Com saida', texto: 'Novidades na clinica.\nPara sair: {link_cancelar}', ativo: 1 })).id;
  await ok('POST', 'comercial/campanhas', { nome: 'Novidades', segmento: seg, canais: ['sms'], modelo_id: com, confirmar: 1 });
  assert.equal(sms.at(-1), `Novidades na clinica.\nPara sair: ${base}${m[1]}`);
  // serviço (envio manual, confirmação…): sem sufixo
  await enviar({ modelo_id: modelos.simples, paciente_ids: [p], canais: ['sms'] });
  assert.equal(sms.at(-1), 'Ola Marcolina, a clinica fecha na sexta.');
});

test('sem «Endereço público»: a campanha por SMS é recusada com uma mensagem clara e o aniversário por SMS não sai (nem gasta a vez)', async () => {
  relogio(51, '10:00');
  await ok('PUT', 'config', { url_publica: '' });
  const p = await paciente({ nome: 'Sidónio Semlink', data_nasc: '1970-' + dia(51).slice(5) });
  const seg = { aniversario_de: dia(51).slice(5), aniversario_ate: dia(51).slice(5) };
  const pv = await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms'], modelo_id: modelos.simples });
  assert.deepEqual([pv.sms.sem_endereco, pv.sms.sufixo, pv.sms.envia], [true, false, true]);
  const antes = (await ok('GET', 'comercial/campanhas')).length, n = sms.length, ped = pedidosSms;
  const r = await api('POST', 'comercial/campanhas', { nome: 'Sem saída', segmento: seg, canais: ['sms'], modelo_id: modelos.simples, confirmar: 1 });
  assert.equal(r.status, 400); assert.match(r.body.erro, /falta o Endereço público/);
  assert.equal((await ok('GET', 'comercial/campanhas')).length, antes);
  // automatismo de marketing
  await soLigado('aniversario', 'sms');
  const c = await cron();
  assert.match(c.aviso, /SMS de marketing não enviado: falta o Endereço público/); assert.equal(c.aniversario, undefined);
  assert.deepEqual([sms.length, pedidosSms], [n, ped]);
  await ok('PUT', 'config', { url_publica: base });
  assert.equal((await cron()).aniversario, 1);
  assert.match(sms.at(-1), new RegExp(`^Parabéns Sidónio!.* Sair: ${base}/c/${COM.token('p', p).replace('.', '\\.')}$`));
  await soLigado(null);
});

// ---------- 4. contactos do funil (sem ficha) ----------
test('campanha a contactos sem ficha: leva a ligação de cancelamento do contacto; cancelar fica registado e a campanha seguinte já não lhe chega', async () => {
  relogio(60, '10:00');
  const c = await ok('POST', 'comercial/contactos', { nome: 'Leocádia Funil', telemovel: '900000390', email: 'leocadia@example.com', origem: 'Feira de Gaia', consentimento: true });
  const outro = await ok('POST', 'comercial/contactos', { nome: 'Outro Funil', telemovel: '900000391', origem: 'Feira de Gaia', consentimento: true });
  const seg = { publico: 'contactos', origem: 'Feira de Gaia' }, corpo = { nome: 'Feira', segmento: seg, canais: ['sms', 'email'], modelo_id: modelos.simples };
  const n = sms.length, k = mails.length;
  const camp = await ok('POST', 'comercial/campanhas', { ...corpo, confirmar: 2 }, 'rec');
  assert.deepEqual(camp.lista.map(x => [x.contacto_id, x.canal, x.estado]).sort(), [[c.id, 'email', 'enviado'], [c.id, 'sms', 'enviado'], [outro.id, 'sms', 'enviado']].sort());
  const meu = sms.slice(n).find(t => t.startsWith('Ola Leocádia'));
  const sair = new RegExp(`^Ola Leocádia, a clinica fecha na sexta\\. Sair: ${base}(/c/c[0-9a-z]+\\.[\\w-]{22})$`).exec(meu)[1];
  assert.equal(sair, '/c/' + COM.token('c', c.id));
  assert.equal(cab(mails[k].bruto, 'List-Unsubscribe'), `<${base}${sair}>`);
  assert.ok(texto(mails[k].bruto).endsWith(`Não quero receber estas mensagens: ${base}${sair}`));
  // fica no histórico de mensagens (com o nome do contacto) e no histórico do contacto
  const hist = (await ok('GET', 'sms/historico?origem=campanha')).filter(h => h.contacto_id === c.id);
  assert.deepEqual(hist.map(h => [h.paciente_id, h.paciente_nome, h.estado]), [[null, 'Leocádia Funil', 'enviado'], [null, 'Leocádia Funil', 'enviado']]);
  assert.equal((await ok('GET', `comercial/contactos/${c.id}`)).historico.length, 2);
  assert.ok(!(await ok('GET', 'sms/historico', null, 'med')).some(h => h.contacto_id), 'o médico não vê mensagens a contactos comerciais');

  // a página pública não diz de quem é; o token de contacto não serve como token de paciente (nem ao contrário)
  const g = await pub(sair);
  assert.equal(g.status, 200); assert.match(g.html, /Deixar de receber mensagens\?/);
  for (const dado of ['Leocádia', 'Funil', '900000390', 'leocadia@', 'Feira']) assert.ok(!g.html.includes(dado), dado);
  assert.ok((await ok('GET', `comercial/contactos/${c.id}`)).consent_data, 'abrir (GET) não cancela');
  const pid = await paciente();
  assert.equal((await pub(sair.replace('/c/c', '/c/p'), {})).status, 404);
  assert.equal((await pub('/c/c' + COM.token('p', pid).slice(1), {})).status, 404);
  assert.equal((await pub(`/c/c${(c.id + 1).toString(36)}.${sair.split('.')[1]}`, {})).status, 404, 'a assinatura é do contacto, não serve para o vizinho');
  assert.deepEqual((({ sms_ok, email_ok }) => [sms_ok, email_ok])(await ok('GET', 't/pacientes/' + pid)), [1, 1]);

  // cancelar (POST): registado no contacto; deixa de entrar em campanhas
  assert.equal((await pub(sair, { 'List-Unsubscribe': 'One-Click' })).status, 200);
  assert.equal((await pub(sair, {})).status, 200); // repetido
  const depois = await ok('GET', `comercial/contactos/${c.id}`);
  assert.equal(depois.consent_data, null); assert.ok(depois.cancelou_em);
  assert.deepEqual((await ok('GET', 'logs')).filter(l => l.acao === 'cancelar mensagens' && l.detalhe.startsWith('contacto=')).map(l => l.detalhe), [`contacto=${c.id} (pela ligação da mensagem)`]);
  const pv = await ok('POST', 'comercial/campanhas/previsao', { segmento: seg, canais: ['sms', 'email'] });
  assert.deepEqual([pv.total, pv.enviaveis, pv.sem_consentimento], [2, 1, 1]);
  const n2 = sms.length, k2 = mails.length;
  const camp2 = await ok('POST', 'comercial/campanhas', { ...corpo, nome: 'Feira 2', confirmar: 1 });
  assert.deepEqual(camp2.lista.map(x => x.contacto_id), [outro.id]);
  assert.equal(sms.length, n2 + 1); assert.equal(mails.length, k2); assert.ok(sms.at(-1).startsWith('Ola Outro'));
  // nem diretamente pelo envio, nem quando o contacto passa a paciente
  assert.deepEqual((await COM.enviarA({ contactos: [{ contacto_id: c.id, nome: 'Leocádia Funil', telemovel: '900000390', sms_ok: 1 }], modelo_id: modelos.simples, origem: 'campanha' })).map(x => x.estado), ['sem consentimento']);
  const conv = await ok('POST', `comercial/contactos/${c.id}/paciente`, { criar: true, data_nasc: '1990-01-01' });
  assert.deepEqual((({ sms_ok, email_ok }) => [sms_ok, email_ok])(await ok('GET', 't/pacientes/' + conv.paciente.id)), [0, 0]);
});

test('reenvio a um contacto sem ficha: sai se ainda autoriza; não sai se entretanto cancelou', async () => {
  relogio(61, '10:00');
  const a = await ok('POST', 'comercial/contactos', { nome: 'Anacleto Fila', telemovel: '900000392', origem: 'Rádio', consentimento: true });
  const b = await ok('POST', 'comercial/contactos', { nome: 'Balbina Fila', telemovel: '900000393', origem: 'Rádio', consentimento: true });
  smsEstado = 503;
  const camp = await ok('POST', 'comercial/campanhas', { nome: 'Rádio', segmento: { publico: 'contactos', origem: 'Rádio' }, canais: ['sms'], modelo_id: modelos.simples, confirmar: 2 });
  assert.equal(camp.falhados, 2);
  smsEstado = 201;
  assert.equal((await pub('/c/' + COM.token('c', b.id), {})).status, 200);
  const n = sms.length;
  relogio(61, '10:16');
  assert.equal((await cron()).reenviadas, 1);
  assert.equal(sms.length, n + 1); assert.ok(sms[n].startsWith('Ola Anacleto'));
  const k = await ok('GET', `comercial/campanhas/${camp.id}`);
  assert.deepEqual([k.enviados, k.falhados], [1, 1], 'o resultado da campanha acompanha o reenvio');
  assert.equal(D.get("SELECT erro FROM sms_historico WHERE contacto_id=? AND estado='erro'", b.id).erro, 'Não reenviada: a pessoa cancelou as mensagens ou o contacto já não existe.');
});
