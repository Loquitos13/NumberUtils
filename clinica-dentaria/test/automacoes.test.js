'use strict';
// Mensagens que trabalham sozinhas (automacoes.js), pela superfície HTTP: chamadas de retorno (e-mail → SMS → lista de telefonemas do
// Comercial), vaga livre avisada à lista de espera (o primeiro que aceita fica com ela) e pedido de avaliação depois da consulta
// (1–5; 4–5 leva ao Google, 1–3 pede um comentário só para a clínica). O e-mail sai para um SMTP falso e o SMS para uma API HTTP falsa,
// ambos locais: nenhum envio real. O relógio é o do teste (mock de Date): o cron é diário e as regras contam dias e horas.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-auto-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.CRON_SECRET = 'segredo-do-cron-com-32-caracteres';
const { server } = require('../server');
const COM = require('../comunicacao');
const D = require('../db');

let base, cookie = '';
async function api(metodo, url, corpo, headers = {}) {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const cron = async () => ok('GET', 'cron/lembretes', null, { Authorization: 'Bearer ' + process.env.CRON_SECRET, Cookie: '' });
async function pub(caminho, campos) {
  const r = await fetch(base + caminho, { method: campos ? 'POST' : 'GET', redirect: 'manual', headers: campos ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}, body: campos ? new URLSearchParams(campos).toString() : undefined });
  return { status: r.status, html: await r.text(), headers: r.headers };
}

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
function ler(bruto) {
  const cab = bruto.slice(0, bruto.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
  const h = n => (new RegExp(`^${n}: (.*)$`, 'mi').exec(cab) || [])[1];
  const parte = tipo => { const m = new RegExp(`Content-Type: ${tipo}; charset=utf-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`).exec(bruto); return m ? Buffer.from(m[1], 'base64').toString('utf8') : null; };
  return { h, texto: parte('text/plain'), html: parte('text/html') };
}
const mailsDe = email => mails.filter(m => m.para === email).map(m => ler(m.bruto));
const smsDe = tel => sms.filter(s => s.corpo.recipient === '351' + tel).map(s => s.corpo.content);

// ---------- relógio e dados ----------
const DIA0 = '2031-03-04'; // terça-feira
const dia = n => { const d = new Date(DIA0 + 'T12:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const relogio = (n, hora) => mock.timers.setTime(new Date(`${dia(n)}T${hora}`).getTime());
let est, MED, MED2, seq = 0;
const paciente = async (extra = {}) => { seq++; const o = { data_nasc: '1980-05-20', nome: `Pessoa${seq} Teste`, telemovel: '9000002' + String(seq).padStart(2, '0'), email: `p${seq}@example.com`, sms_ok: 1, email_ok: 1, ...extra };
  return { id: (await ok('POST', 't/pacientes', o)).id, ...o }; };
const marcar = async (p, n, hora, extra = {}) => (await ok('POST', 'marcacoes', { paciente_id: p.id, medico_id: MED, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}${String(Number(hora.slice(3)) + 20).padStart(2, '0')}`, forcar: true, sem_aviso: true, ...extra })).id;
async function realizada(p, n, hora) {
  const c = await api('POST', 'marcacoes', { paciente_id: p.id, medico_id: MED, inicio: `${dia(n)}T${hora}`, fim: `${dia(n)}T${hora.slice(0, 3)}50`, forcar: true, sem_aviso: true, estado_id: est['Concluída'] });
  assert.equal(c.status, 409, JSON.stringify(c.body));
  await ok('POST', `consultas/${c.body.marcacao_id}/cobrar`, { sem_cobranca: 'Teste' });
  return c.body.marcacao_id;
}
const paraTelefonar = async () => (await ok('GET', 'comercial/hoje')).itens.filter(i => i.tipo === 'retorno');
const tokenR = (texto, tipo) => new RegExp(`/r/(${tipo}[\\w-]{22})`).exec(texto)[1];

before(async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(`${DIA0}T10:00`) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await arrancarSmtp();
  smsFalso = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { sms.push({ corpo: JSON.parse(b) }); res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"messageId":1}'); }); });
  await new Promise(r => smsFalso.listen(0, '127.0.0.1', r));
  await ok('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  est = Object.fromEntries((await ok('GET', 'lookups')).estados.map(e => [e.nome, e.id]));
  MED = (await ok('POST', 't/medicos', { nome: 'Dra. Automática' })).id;
  MED2 = (await ok('POST', 't/medicos', { nome: 'Dr. Outro' })).id;
  await ok('PUT', 'config', { clinica_nome: 'Clínica de Teste', clinica_email: 'geral@clinica.example', clinica_telefone: '220000000',
    smtp_host: '127.0.0.1', smtp_porta: String(smtpFalso.address().port), smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example',
    sms_fornecedor: 'http', sms_url: `http://127.0.0.1:${smsFalso.address().port}/sms`, sms_metodo: 'POST', sms_remetente: 'Clinica', sms_corpo: '{"recipient":"{numero}","content":"{texto}"}' });
});
after(() => { mock.timers.reset(); server.close(); smtpFalso.close(); smsFalso.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// =====================================================================================================================================
test('configuração: tudo desligado por omissão, com textos de fábrica; só o administrador a lê e pré-visualiza', async () => {
  const c = await ok('GET', 'automacoes');
  assert.equal(c.regras.retorno.ligado, false); assert.equal(c.regras.avaliacao.ligado, false);
  assert.equal(c.regras.retorno.meses, 6);
  assert.match(c.valores.vaga_texto, /\{link_vaga\}/); assert.match(c.valores.avaliacao_texto, /\{link_avaliacao\}/);
  const p = await ok('POST', 'automacoes/previa', { texto: c.valores.retorno_sms, marketing: true });
  assert.match(p.texto, /^Olá Maria, já passaram 6 meses desde a sua última consulta na Clínica de Teste/);
  assert.ok(p.sms.partes >= 1 && p.sms.sufixo);
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 }); // nada ligado: o cron não faz nada de novo
});

// ---------- chamadas de retorno ----------
let A, B, C;
test('chamadas de retorno, ensaio: diz quantas pessoas seriam abrangidas sem enviar nada', async () => {
  A = await paciente(); await realizada(A, -215, '10:30');                              // e-mail e SMS autorizados
  B = await paciente({ email: '', email_ok: 0 }); await realizada(B, -240, '10:30');    // só SMS
  C = await paciente({ sms_ok: 0, email_ok: 0 }); await realizada(C, -270, '10:30');    // sem autorização de mensagens: só telefone
  const Dd = await paciente(); await realizada(Dd, -220, '11:30');                      // cancelou as mensagens pela ligação
  assert.equal((await pub('/c/' + COM.token('p', Dd.id), {})).status, 200);
  const E = await paciente(); await realizada(E, -60, '10:30');                         // veio há 2 meses
  const F = await paciente(); await realizada(F, -230, '10:30'); await marcar(F, 100, '10:00'); // tem consulta marcada
  const e = await ok('GET', 'automacoes/retorno/ensaio');
  assert.deepEqual([e.meses, e.total, e.email, e.sms, e.telefone, e.cancelaram], [6, 3, 1, 1, 1, 1]);
  assert.deepEqual(e.exemplos.map(x => x.nome).sort(), [A.nome, B.nome, C.nome].sort());
  assert.equal((await ok('GET', 'automacoes/retorno/ensaio?meses=8')).total, 1); // só o C não vem há 8 meses
  assert.equal(mails.length + sms.length, 0);
  assert.deepEqual(await cron(), { ok: true, lembretes: 0 }); // desligada por omissão
  assert.equal(mails.length + sms.length, 0);
});

test('chamadas de retorno: e-mail → SMS ao fim de N dias → lista de telefonemas; quem marca sai; ninguém recebe duas vezes', async () => {
  await ok('PUT', 'config', { retorno_auto: '1', retorno_sms_dias: '7', retorno_tel_dias: '5', url_publica: 'https://clinica.example' });
  relogio(0, '10:05');
  const r = await cron();
  assert.equal(r.retorno, 2); assert.equal(r.retorno_telefone, 1);
  const [m] = mailsDe(A.email);
  assert.equal(mails.length, 1);
  assert.match(m.texto, /Olá Pessoa1,\s+Já passaram 7 meses desde a sua última consulta na Clínica de Teste/);
  assert.match(m.h('List-Unsubscribe'), /^<https:\/\/clinica\.example\/c\/p/); // é marketing: leva a ligação de cancelamento
  assert.equal(smsDe(A.telemovel).length, 0, 'quem recebe e-mail não recebe SMS no mesmo dia');
  assert.match(smsDe(B.telemovel)[0], /já passaram 7 meses.* Sair: https:\/\/clinica\.example\/c\/p/); // sem e-mail: começa no SMS
  assert.deepEqual((await paraTelefonar()).map(i => i.nome), [C.nome]); // sem autorização de mensagens: vai logo para o telefone
  assert.equal((await ok('GET', 'sms/historico?origem=retorno')).length, 2);
  // o cron repetido no mesmo dia e nos dias seguintes não repete nada
  await cron(); relogio(3, '10:05'); await cron();
  assert.equal(mails.length, 1); assert.equal(sms.length, 1);
  // 7 dias depois do e-mail: o SMS; 5 dias depois do SMS do B: a lista de telefonemas
  relogio(7, '10:05');
  const r7 = await cron();
  assert.equal(r7.retorno, 1); assert.equal(r7.retorno_telefone, 1);
  assert.equal(smsDe(A.telemovel).length, 1);
  assert.deepEqual((await paraTelefonar()).map(i => i.nome).sort(), [B.nome, C.nome].sort());
  relogio(12, '10:05'); await cron();
  const lista = await paraTelefonar();
  assert.deepEqual(lista.map(i => i.nome).sort(), [A.nome, B.nome, C.nome].sort());
  assert.match(lista.find(i => i.nome === A.nome).detalhe, /sem resposta ao e-mail nem ao SMS/);
  // o A marca consulta: sai da lista; a receção dá o B como tratado: sai também
  await marcar(A, 20, '11:00');
  await ok('POST', 'comercial/seguimento', { chave: lista.find(i => i.nome === B.nome).chave, estado: 'feito', titulo: B.nome });
  assert.deepEqual((await paraTelefonar()).map(i => i.nome), [C.nome]);
  // semanas depois: ninguém volta a entrar dentro do período
  relogio(13, '10:05'); await cron(); relogio(40, '10:05'); await cron(); relogio(90, '10:05'); await cron();
  assert.equal(mails.length, 1); assert.equal(sms.length, 2);
  assert.equal((await ok('GET', 'automacoes/retorno/ensaio')).marcaram, 1);
  await ok('PUT', 'config', { retorno_auto: '0' });
  relogio(0, '10:10');
});

// ---------- vaga livre → lista de espera ----------
test('vaga → lista de espera: avisa quem serve; «Quero esta vaga» é um pedido que a receção aceita ou recusa, por ordem de chegada', async () => {
  mails.length = 0; sms.length = 0;
  const W1 = await paciente(), W2 = await paciente(), W3 = await paciente(), W4 = await paciente({ sms_ok: 0, email_ok: 0 }), W5 = await paciente({ email: '', email_ok: 0 }), W6 = await paciente();
  const esp = {};
  for (const [w, extra] of [[W1, {}], [W2, { preferencia: 'Manhãs' }], [W3, { medico_id: MED2 }], [W4, {}], [W5, { medico_id: null }]]) esp[w.id] = (await ok('POST', 't/lista_espera', { paciente_id: w.id, medico_id: MED, ...extra })).id;
  await marcar(W6, 1, '16:00'); // essa hora está ocupada
  const vaga = { medico_id: MED, inicio: `${dia(1)}T15:00`, fim: `${dia(1)}T15:30` };
  const qs = o => new URLSearchParams(o).toString();
  // antes de avisar: quem recebe e quem fica de fora (e porquê)
  const pv = await ok('GET', 'automacoes/vaga?' + qs(vaga));
  assert.equal(pv.impedimento, null);
  assert.deepEqual(pv.avisar.map(p => p.nome), [W1.nome, W5.nome]);
  assert.deepEqual(pv.fora.map(p => [p.nome, p.motivo]), [[W2.nome, 'prefere Manhãs'], [W4.nome, 'sem SMS nem e-mail autorizado']]);
  assert.equal((await api('POST', 'automacoes/vaga', { ...vaga, inicio: `${dia(1)}T16:00`, fim: `${dia(1)}T16:30` })).status, 409, 'hora ocupada');
  assert.equal((await api('POST', 'automacoes/vaga', { ...vaga, inicio: `${dia(-1)}T15:00`, fim: `${dia(-1)}T15:30` })).status, 409, 'hora passada');
  // com a porta fechada ninguém é chamado: domingo e fora do horário da clínica
  assert.match((await ok('GET', 'automacoes/vaga?' + qs({ ...vaga, inicio: `${dia(5)}T15:00`, fim: `${dia(5)}T15:30` }))).impedimento, /não abre/);
  assert.equal((await api('POST', 'automacoes/vaga', { ...vaga, inicio: `${dia(5)}T15:00`, fim: `${dia(5)}T15:30` })).status, 409, 'domingo');
  assert.equal((await api('POST', 'automacoes/vaga', { ...vaga, inicio: `${dia(1)}T06:00`, fim: `${dia(1)}T06:30` })).status, 409, 'fora do horário');
  assert.equal((await api('POST', 'automacoes/vaga', { medico_id: MED, inicio: 'amanhã', fim: 'depois' })).status, 400);
  assert.equal(mails.length + sms.length, 0);

  const r = await ok('POST', 'automacoes/vaga', vaga);
  assert.equal(r.enviados, 2);
  assert.deepEqual(r.linhas.map(l => [l.nome, l.canais.sort().join('+')]), [[W1.nome, 'email+sms'], [W5.nome, 'sms']]);
  const s1 = smsDe(W1.telemovel)[0], s5 = smsDe(W5.telemovel)[0];
  assert.match(s1, /abriu uma vaga na Clínica de Teste: quarta-feira, 05\/03\/2031 às 15:00, com Dra\. Automática/);
  assert.doesNotMatch(s1, /Sair:/, 'é uma mensagem de serviço, pedida pelo paciente');
  const t1 = tokenR(s1, 'v'), t5 = tokenR(s5, 'v');
  assert.notEqual(t1, t5);
  assert.equal(tokenR(mailsDe(W1.email)[0].texto, 'v'), t1);
  assert.doesNotMatch(s1.split('/r/')[1], /Pessoa|900000/, 'sem dados pessoais na ligação');
  const [av] = await ok('GET', `automacoes/vagas?de=${dia(1)}&ate=${dia(1)}`);
  assert.deepEqual([av.medico_id, av.inicio, av.n, av.ocupada_por], [MED, vaga.inicio, 2, null]);
  // avisar a mesma vaga outra vez não repete as mesmas pessoas
  assert.equal((await api('POST', 'automacoes/vaga', vaga)).status, 409);
  assert.equal(sms.length, 2);

  // abrir a ligação não marca nada (os leitores de e-mail abrem-nas sozinhos)
  const g = await pub('/r/' + t1);
  assert.equal(g.status, 200); assert.match(g.html, /quer esta vaga\?[\s\S]*quarta-feira, 05\/03\/2031 às 15:00[\s\S]*Quero esta vaga/);
  assert.equal(g.headers.get('cache-control'), 'no-store');
  assert.equal((await pub('/r/' + t1, undefined)).status, 200);
  assert.equal((await ok('GET', `agenda?de=${dia(1)}&ate=${dia(1)}`)).filter(m => m.inicio === vaga.inicio).length, 0);
  // o W5 pede primeiro: fica o PEDIDO, não a marcação; o W1 pede depois e fica em fila
  assert.equal((await pub('/r/' + t5, {})).status, 303);
  const naHora = async () => (await ok('GET', `agenda?de=${dia(1)}&ate=${dia(1)}`)).filter(m => m.inicio === vaga.inicio);
  assert.equal((await naHora()).length, 0, 'pedir não marca');
  const p5 = (await pub('/r/' + t5)).html;
  assert.match(p5, /Pedido recebido[\s\S]*A clínica confirma em breve por SMS\/e-mail/); assert.doesNotMatch(p5, /à frente/);
  assert.equal((await pub('/r/' + t1, {})).status, 303);
  assert.match((await pub('/r/' + t1)).html, /Pedido recebido[\s\S]*há um pedido à frente do seu; avisamos se a vaga ficar disponível/);
  assert.equal((await pub('/r/' + t5, {})).status, 303, 'repetir o pedido não muda a ordem');
  let [fila] = await ok('GET', 'automacoes/vagas/pedidos');
  assert.deepEqual([fila.medico_id, fila.inicio, fila.impedimento], [MED, vaga.inicio, null]);
  assert.deepEqual(fila.pedidos.map(x => [x.paciente_id, x.posicao]), [[W5.id, 1], [W1.id, 2]]);
  assert.equal((await ok('GET', 'dashboard')).vagas_por_validar.length, 1);
  assert.equal((await ok('GET', `automacoes/vagas?de=${dia(1)}&ate=${dia(1)}`))[0].pedidos, 2);
  // recusar o primeiro (com motivo): o seguinte passa a primeiro; o recusado é avisado e continua na lista de espera
  sms.length = 0;
  const rec = await ok('POST', `automacoes/vaga-recusar/${fila.pedidos[0].id}`, { motivo: 'Precisa de consulta mais longa' });
  assert.equal(rec.seguinte, fila.pedidos[1].id);
  assert.match(smsDe(W5.telemovel)[0], /desta vez não conseguimos dar-lhe a vaga de quarta-feira, 05\/03\/2031 às 15:00/);
  assert.doesNotMatch(smsDe(W5.telemovel)[0], /consulta mais longa/, 'o motivo fica só para a clínica');
  assert.match((await pub('/r/' + t5)).html, /Desta vez não foi possível/);
  assert.equal((await ok('GET', 'espera')).some(e => e.paciente_id === W5.id), true, 'o recusado continua na lista de espera');
  assert.equal((await api('POST', `automacoes/vaga-recusar/${fila.pedidos[0].id}`, {})).status, 409, 'já decidido');
  assert.equal((await pub('/r/' + t5, {})).status, 303); // insistir depois de recusado não volta a pedir
  [fila] = await ok('GET', 'automacoes/vagas/pedidos');
  assert.deepEqual(fila.pedidos.map(x => [x.paciente_id, x.posicao]), [[W1.id, 1]]);
  assert.match((await pub('/r/' + t1)).html, /A clínica confirma em breve/);
  // aceitar: só agora existe a marcação, Confirmada; o paciente é avisado e sai da lista de espera; aceitar outra vez não cria outra
  sms.length = 0;
  const [ac, ac2] = await Promise.all([api('POST', `automacoes/vaga-aceitar/${fila.pedidos[0].id}`, {}), api('POST', `automacoes/vaga-aceitar/${fila.pedidos[0].id}`, {})]);
  assert.deepEqual([ac.status, ac2.status].sort(), [200, 409], JSON.stringify([ac.body, ac2.body]));
  const marc = await naHora();
  assert.equal(marc.length, 1);
  assert.deepEqual([marc[0].paciente_id, marc[0].medico_id, marc[0].fim, marc[0].estado_nome], [W1.id, MED, vaga.fim, 'Confirmada']);
  assert.equal([ac, ac2].find(r => r.status === 200).body.marcacao_id, marc[0].id);
  assert.match(smsDe(W1.telemovel)[0], /a vaga é sua: a consulta na Clínica de Teste ficou marcada para quarta-feira, 05\/03\/2031 às 15:00/);
  assert.match((await pub('/r/' + t1)).html, /A vaga é sua/);
  assert.equal((await ok('GET', 'espera')).some(e => e.paciente_id === W1.id), false, 'sai da lista de espera');
  assert.equal((await api('POST', `automacoes/vaga-aceitar/${fila.pedidos[0].id}`, {})).status, 409);
  assert.equal((await api('POST', 'automacoes/vaga-aceitar/999999', {})).status, 404);
  assert.deepEqual(await ok('GET', 'automacoes/vagas/pedidos'), []);
  assert.equal((await naHora()).length, 1);
  const [av2] = await ok('GET', `automacoes/vagas?de=${dia(1)}&ate=${dia(1)}`);
  assert.equal(av2.ocupada_por, W1.nome); assert.equal(av2.marcacao_id, marc[0].id);
  assert.equal((await api('POST', 'automacoes/vaga', vaga)).status, 409, 'a vaga já não está livre');
  await ok('POST', 't/lista_espera', { paciente_id: W1.id, medico_id: MED }); // volta à lista, para os avisos seguintes

  // no máximo 2 avisos por dia a cada pessoa
  const outra = h => ({ medico_id: MED, inicio: `${dia(2)}T${h}:00`, fim: `${dia(2)}T${h}:30` });
  assert.equal((await ok('POST', 'automacoes/vaga', outra(15))).enviados, 2); // W1 e W5 (2.º aviso de hoje)
  const pv3 = await ok('GET', 'automacoes/vaga?' + qs(outra(16)));
  assert.deepEqual(pv3.avisar, []);
  assert.ok(pv3.fora.some(p => p.nome === W1.nome && p.motivo === 'já recebeu 2 avisos hoje'));
  assert.equal((await api('POST', 'automacoes/vaga', outra(16))).status, 409);
  // ligação errada ou de uma vaga cuja hora já passou: a mesma página
  const mau = await pub('/r/v' + 'A'.repeat(22));
  assert.equal(mau.status, 404);
  const t1b = tokenR(smsDe(W1.telemovel).filter(x => x.includes('/r/v')).at(-1), 'v');
  assert.equal((await pub('/r/' + t1b)).status, 200);
  relogio(2, '15:01');
  const exp = await pub('/r/' + t1b);
  assert.equal(exp.status, 404); assert.equal(exp.html, mau.html);
  assert.equal((await pub('/r/' + t1b, {})).status, 404);
  relogio(0, '10:20');
});

test('pedidos de vaga em simultâneo: ficam em fila sem empates; aceitar um fecha os outros (avisados); hora entretanto ocupada → 409 claro', async () => {
  mails.length = 0; sms.length = 0;
  D.run("UPDATE lista_espera SET estado='cancelado' WHERE estado='aguarda'");
  const Q = [await paciente({ email: '', email_ok: 0 }), await paciente({ email: '', email_ok: 0 }), await paciente({ email: '', email_ok: 0 })];
  for (const q of Q) await ok('POST', 't/lista_espera', { paciente_id: q.id, medico_id: MED });
  const vaga = { medico_id: MED, inicio: `${dia(6)}T11:00`, fim: `${dia(6)}T11:30` };
  assert.equal((await ok('POST', 'automacoes/vaga', vaga)).enviados, 3);
  const tk = Q.map(q => tokenR(smsDe(q.telemovel)[0], 'v'));
  // três pedidos ao mesmo tempo: três posições diferentes
  await Promise.all(tk.map(t => pub('/r/' + t, {})));
  let [fila] = await ok('GET', 'automacoes/vagas/pedidos');
  assert.deepEqual(fila.pedidos.map(x => x.posicao), [1, 2, 3]);
  assert.deepEqual(fila.pedidos.map(x => x.paciente_id).sort(), Q.map(q => q.id).sort());
  // dois pedidos diferentes da mesma vaga aceites ao mesmo tempo: só um fica com ela
  sms.length = 0;
  const rs = await Promise.all(fila.pedidos.slice(0, 2).map(x => api('POST', `automacoes/vaga-aceitar/${x.id}`, {})));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409], JSON.stringify(rs.map(r => r.body)));
  const marc = (await ok('GET', `agenda?de=${dia(6)}&ate=${dia(6)}`)).filter(m => m.inicio === vaga.inicio);
  assert.equal(marc.length, 1);
  const ganhou = fila.pedidos[rs.findIndex(r => r.status === 200)], bom = rs.find(r => r.status === 200).body;
  assert.equal(marc[0].paciente_id, ganhou.paciente_id); assert.equal(bom.fechados, 2); assert.equal(bom.avisados, 3);
  for (const q of Q) {
    const [m] = smsDe(q.telemovel), pg = (await pub('/r/' + tk[Q.indexOf(q)])).html;
    if (q.id === ganhou.paciente_id) { assert.match(m, /a vaga é sua/); assert.match(pg, /A vaga é sua/); }
    else { assert.match(m, /acabou por ficar para outra pessoa\. Continua na nossa lista de espera/); assert.match(pg, /Esta vaga já foi ocupada/); }
  }
  assert.deepEqual(await ok('GET', 'automacoes/vagas/pedidos'), []);
  // outra vaga: alguém pede, mas a receção marca essa hora a outra pessoa antes de validar → aceitar é recusado com a razão; recusar funciona
  const outra = { medico_id: MED, inicio: `${dia(7)}T11:00`, fim: `${dia(7)}T11:30` };
  const perdeu = Q.find(q => q.id !== ganhou.paciente_id);
  sms.length = 0;
  assert.equal((await ok('POST', 'automacoes/vaga', outra)).enviados, 2);
  assert.equal((await pub('/r/' + tokenR(smsDe(perdeu.telemovel)[0], 'v'), {})).status, 303);
  await marcar(await paciente(), 7, '11:00');
  [fila] = await ok('GET', 'automacoes/vagas/pedidos');
  assert.match(fila.impedimento, /já está ocupada/);
  const nao = await api('POST', `automacoes/vaga-aceitar/${fila.pedidos[0].id}`, {});
  assert.equal(nao.status, 409); assert.match(nao.body.erro, /Não foi possível aceitar\. Esta hora já está ocupada/);
  assert.match((await pub('/r/' + tokenR(smsDe(perdeu.telemovel)[0], 'v'))).html, /Esta vaga já foi ocupada/);
  await ok('POST', `automacoes/vaga-recusar/${fila.pedidos[0].id}`, {});
  assert.deepEqual(await ok('GET', 'automacoes/vagas/pedidos'), []);
  // a hora da vaga passou com o pedido por validar: sai da lista e já não se aceita
  const t3 = { medico_id: MED, inicio: `${dia(8)}T11:00`, fim: `${dia(8)}T11:30` };
  relogio(1, '10:00'); sms.length = 0;
  assert.equal((await ok('POST', 'automacoes/vaga', t3)).enviados, 2);
  assert.equal((await pub('/r/' + tokenR(smsDe(perdeu.telemovel)[0], 'v'), {})).status, 303);
  const [f3] = await ok('GET', 'automacoes/vagas/pedidos');
  relogio(8, '11:01');
  assert.deepEqual(await ok('GET', 'automacoes/vagas/pedidos'), []);
  const tarde = await api('POST', `automacoes/vaga-aceitar/${f3.pedidos[0].id}`, {});
  assert.equal(tarde.status, 409); assert.match(tarde.body.erro, /Esta hora já passou/);
  relogio(0, '10:20');
});

// ---------- pedido de avaliação ----------
test('vaga: fila completa com a lista de espera do médico; aceitar outro que não o primeiro; atribuir a quem não pediu; voltar para pendente (recusado e aceite), com corridas', async () => {
  relogio(8, '12:00'); mails.length = 0; sms.length = 0;
  D.run("UPDATE lista_espera SET estado='cancelado' WHERE estado='aguarda'");
  const so = { email: '', email_ok: 0 };
  const A = await paciente(so), B = await paciente(so), C = await paciente(so), E = await paciente(so), F = await paciente(so), G = await paciente(so), H = await paciente(so);
  const esp = {};
  for (const [w, extra] of [[A, {}], [B, {}], [C, {}], [E, {}], [F, { preferencia: 'Manhãs' }], [G, { medico_id: MED2 }]]) esp[w.id] = (await ok('POST', 't/lista_espera', { paciente_id: w.id, medico_id: MED, ...extra })).id;
  const vaga = { medico_id: MED, inicio: `${dia(9)}T15:00`, fim: `${dia(9)}T15:30` };
  assert.equal((await ok('POST', 'automacoes/vaga', vaga)).enviados, 4); // A, B, C e E; F prefere manhãs; G é de outro médico
  esp[H.id] = (await ok('POST', 't/lista_espera', { paciente_id: H.id, medico_id: null })).id; // entrou na lista depois do aviso
  for (const q of [A, B, C]) assert.equal((await pub('/r/' + tokenR(smsDe(q.telemovel)[0], 'v'), {})).status, 303);
  const [{ aviso_id: AV }] = await ok('GET', 'automacoes/vagas/pedidos');
  const fila = () => ok('GET', `automacoes/vaga-fila/${AV}`);
  const naHora = async () => (await ok('GET', `agenda?de=${dia(9)}&ate=${dia(9)}`)).filter(m => m.inicio === vaga.inicio);
  const estados = f => f.pedidos.map(x => [x.paciente_id, x.estado, x.posicao]);
  // a fila completa e, por baixo, a lista de espera desse médico (quem não pediu): quem serve primeiro
  let f = await fila();
  assert.deepEqual([f.medico_id, f.inicio, f.impedimento, f.ocupada, f.avisados], [MED, vaga.inicio, null, null, 4]);
  assert.deepEqual(estados(f), [[A.id, 'pendente', 1], [B.id, 'pendente', 2], [C.id, 'pendente', 3]]);
  assert.deepEqual(f.espera.map(x => [x.paciente_id, x.serve, x.avisado]), [[E.id, true, true], [H.id, true, false], [F.id, false, false]]);
  assert.match(f.espera[2].motivo, /prefere Manhãs/);
  assert.equal((await api('GET', 'automacoes/vaga-fila/999999')).status, 404);
  // recusar o primeiro: a resposta diz quem é o seguinte; o recusado fica na fila, com o estado, quem decidiu e o motivo
  const rec = await ok('POST', `automacoes/vaga-recusar/${f.pedidos[0].id}`, { motivo: 'Precisa de mais tempo' });
  assert.equal(rec.seguinte, f.pedidos[1].id);
  f = await fila();
  assert.deepEqual(estados(f), [[A.id, 'recusado', 1], [B.id, 'pendente', 2], [C.id, 'pendente', 3]]);
  assert.deepEqual([f.pedidos[0].recusa_motivo, f.pedidos[0].decidido_por, f.pedidos[0].pode_voltar, f.pedidos[1].pode_voltar], ['Precisa de mais tempo', 'Administrador', true, false]);
  // voltar de «recusado»: volta ao seu lugar (1.º), sem mensagem ao paciente; repetir é 409
  sms.length = 0;
  const v1 = await ok('POST', `automacoes/vaga-pendente/${f.pedidos[0].id}`, {});
  assert.deepEqual([v1.desfeita, v1.avisados, v1.ligar], [false, 0, false]); assert.equal(sms.length, 0);
  assert.equal((await api('POST', `automacoes/vaga-pendente/${f.pedidos[0].id}`, {})).status, 409);
  assert.equal((await api('POST', 'automacoes/vaga-pendente/999999', {})).status, 404);
  f = await fila();
  assert.deepEqual(estados(f), [[A.id, 'pendente', 1], [B.id, 'pendente', 2], [C.id, 'pendente', 3]]);
  // aceitar o 3.º (a receção escolhe qualquer pessoa): os outros dois fecham, com uma mensagem que não fala em «quem pediu primeiro»
  const ac = await ok('POST', `automacoes/vaga-aceitar/${f.pedidos[2].id}`, {});
  assert.deepEqual([ac.fechados, ac.avisados, ac.avisado], [2, 3, true]);
  assert.deepEqual((await naHora()).map(m => [m.paciente_id, m.estado_nome]), [[C.id, 'Confirmada']]);
  assert.match(smsDe(A.telemovel).at(-1), /acabou por ficar para outra pessoa/); assert.match(smsDe(C.telemovel).at(-1), /a vaga é sua/);
  f = await fila();
  assert.deepEqual(estados(f), [[A.id, 'fechado', 1], [B.id, 'fechado', 2], [C.id, 'aceite', 3]]);
  assert.deepEqual([f.ocupada.paciente_id, f.ocupada.marcacao_id, f.impedimento], [C.id, ac.marcacao_id, null]);
  assert.deepEqual(f.pedidos.map(x => x.pode_voltar), [false, false, true]);
  assert.deepEqual(await ok('GET', 'automacoes/vagas/pedidos'), []);
  assert.deepEqual((await ok('GET', 'dashboard')).vagas_decididas.map(v => [v.aviso_id, v.ocupada_nome]), [[AV, C.nome]]);
  const fechado = await api('POST', `automacoes/vaga-pendente/${f.pedidos[0].id}`, {});
  assert.equal(fechado.status, 409); assert.match(fechado.body.erro, /ficou para outra pessoa/);
  assert.equal(D.get('SELECT estado FROM lista_espera WHERE id=?', esp[C.id]).estado, 'marcado');
  // voltar de «aceite», dois cliques ao mesmo tempo: uma só vez; a marcação desaparece, a vaga reabre, os fechados voltam pela ordem original,
  // quem já tinha recebido «a vaga é sua» é avisado de que a clínica volta a contactar
  sms.length = 0;
  const vs = await Promise.all([api('POST', `automacoes/vaga-pendente/${f.pedidos[2].id}`, {}), api('POST', `automacoes/vaga-pendente/${f.pedidos[2].id}`, {})]);
  assert.deepEqual(vs.map(r => r.status).sort(), [200, 409], JSON.stringify(vs.map(r => r.body)));
  const v2 = vs.find(r => r.status === 200).body;
  assert.deepEqual([v2.desfeita, v2.reabertos, v2.avisados, v2.ligar], [true, 2, 1, false]);
  assert.equal(sms.length, 1); assert.match(smsDe(C.telemovel)[0], /ainda não está confirmada: a consulta não ficou marcada\. Vamos voltar a contactar/);
  assert.deepEqual(await naHora(), []);
  assert.equal(D.get('SELECT 1 x FROM marcacoes WHERE id=?', ac.marcacao_id), undefined);
  assert.equal(D.get('SELECT estado FROM lista_espera WHERE id=?', esp[C.id]).estado, 'aguarda');
  f = await fila();
  assert.deepEqual(estados(f), [[A.id, 'pendente', 1], [B.id, 'pendente', 2], [C.id, 'pendente', 3]]); assert.equal(f.ocupada, null);
  assert.equal((await ok('GET', 'dashboard')).vagas_por_validar[0].pedidos.length, 3);
  assert.equal(D.get("SELECT COUNT(*) n FROM logs WHERE acao='lista de espera: vaga voltou a pendente'").n, 1);
  // atribuir a vaga a quem está na lista de espera e não pediu (nem foi avisado): cria a marcação, avisa-o e fecha os pedidos
  assert.equal((await api('POST', `automacoes/vaga-atribuir/${AV}`, { espera_id: esp[G.id] })).status, 409, 'lista de espera de outro médico');
  assert.equal((await api('POST', `automacoes/vaga-atribuir/${AV}`, {})).status, 400);
  assert.equal((await api('POST', 'automacoes/vaga-atribuir/999999', { espera_id: esp[H.id] })).status, 404);
  sms.length = 0;
  const at = await ok('POST', `automacoes/vaga-atribuir/${AV}`, { espera_id: esp[H.id] });
  assert.deepEqual([at.fechados, at.avisados], [3, 4]);
  assert.match(smsDe(H.telemovel)[0], /marcou-lhe a vaga que abriu: a consulta ficou marcada para quinta-feira, 13\/03\/2031 às 15:00/);
  assert.deepEqual((await naHora()).map(m => [m.paciente_id, m.estado_nome]), [[H.id, 'Confirmada']]);
  f = await fila();
  assert.deepEqual(f.pedidos.map(x => [x.paciente_id, x.estado, x.direto]), [[A.id, 'fechado', false], [B.id, 'fechado', false], [C.id, 'fechado', false], [H.id, 'aceite', true]]);
  assert.equal(f.espera.some(x => x.paciente_id === H.id), false);
  assert.equal((await ok('GET', `automacoes/vagas?de=${dia(9)}&ate=${dia(9)}`))[0].n, 4, 'quem recebeu a vaga sem aviso não conta como avisado');
  // voltar atrás: quem foi atribuído sem pedido volta só à lista de espera; os três pedidos voltam à fila
  const v3 = await ok('POST', `automacoes/vaga-pendente/${f.pedidos[3].id}`, {});
  assert.deepEqual([v3.desfeita, v3.reabertos, v3.avisados], [true, 3, 1]);
  f = await fila();
  assert.deepEqual(estados(f), [[A.id, 'pendente', 1], [B.id, 'pendente', 2], [C.id, 'pendente', 3]]);
  assert.ok(f.espera.some(x => x.paciente_id === H.id && !x.avisado)); assert.deepEqual(await naHora(), []);
  // corrida: atribuir a vaga a E (avisado, não pediu) e aceitar o pedido de A ao mesmo tempo → uma só marcação
  const rs = await Promise.all([api('POST', `automacoes/vaga-atribuir/${AV}`, { espera_id: esp[E.id] }), api('POST', `automacoes/vaga-aceitar/${f.pedidos[0].id}`, {})]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409], JSON.stringify(rs.map(r => r.body)));
  const marc = await naHora();
  assert.equal(marc.length, 1); assert.equal(marc[0].paciente_id, rs[0].status === 200 ? E.id : A.id);
  // a consulta já foi mexida (o paciente chegou): já não se desfaz daqui, e nada muda
  f = await fila();
  const ganhou = f.pedidos.find(x => x.estado === 'aceite');
  await ok('PUT', `marcacoes/${marc[0].id}`, { estado_id: est.Presente });
  const nao = await api('POST', `automacoes/vaga-pendente/${ganhou.id}`, {});
  assert.equal(nao.status, 409); assert.match(nao.body.erro, /já está «Presente»: já não se desfaz daqui/);
  assert.equal((await naHora()).length, 1); assert.equal((await fila()).ocupada.paciente_id, marc[0].paciente_id);
  // com um ato registado na consulta também não
  await ok('PUT', `marcacoes/${marc[0].id}`, { estado_id: est.Confirmada });
  const sv = (await ok('GET', 'lookups')).servicos[0];
  await ok('POST', 't/tratamentos', { paciente_id: marc[0].paciente_id, medico_id: MED, servico_id: sv.id, descricao: sv.nome, estado: 'realizado', data: dia(8), preco: 10, marcacao_id: marc[0].id });
  assert.match((await api('POST', `automacoes/vaga-pendente/${ganhou.id}`, {})).body.erro, /já tem atos ou cobrança: não se desfaz/);
  // a hora passou: já não há nada para voltar atrás
  relogio(9, '15:01');
  assert.equal((await api('POST', `automacoes/vaga-pendente/${ganhou.id}`, {})).status, 409);
  assert.equal((await fila()).pedidos.some(x => x.pode_voltar), false);
});

test('pedido de avaliação: sai N horas depois da consulta, uma vez por paciente em 6 meses; todos veem o Google, 1–3 podem comentar só para a clínica; o administrador revê e regista à mão', async () => {
  mails.length = 0; sms.length = 0;
  const X = await paciente(), Y = await paciente({ email: '', email_ok: 0 }), Z = await paciente({ sms_ok: 0, email_ok: 0 });
  relogio(0, '09:55');
  await realizada(X, 0, '09:00'); await realizada(Y, 0, '09:00'); await realizada(Z, 0, '09:00'); // acabaram às 09:50
  relogio(0, '10:30');
  await cron();
  assert.equal(mails.length + sms.length, 0, 'desligado por omissão');
  await ok('PUT', 'config', { avaliacao_auto: '1', avaliacao_horas: '2', avaliacao_canais: 'email,sms', avaliacao_google: 'https://g.page/r/clinica-de-teste/review' });
  await cron();
  assert.equal(mails.length + sms.length, 0, 'ainda não passaram 2 horas');
  relogio(0, '12:10');
  assert.equal((await cron()).avaliacoes, 2);
  for (let i = 0; i < 100 && mails.length + sms.length < 2; i++) await new Promise(r => setTimeout(r, 15));
  const mx = mailsDe(X.email), sy = smsDe(Y.telemovel);
  assert.equal(mx.length, 1); assert.equal(sy.length, 1); assert.equal(smsDe(X.telemovel).length, 0, 'um só canal por pessoa');
  assert.equal(mx[0].h('Subject'), 'Como correu a sua consulta?');
  const tx = tokenR(mx[0].texto, 'a'), ty = tokenR(sy[0], 'a');
  // repetir o cron, e uma nova consulta no dia seguinte: não há segundo pedido
  await cron(); relogio(1, '09:55'); await realizada(X, 1, '09:00'); relogio(1, '13:00'); await cron();
  assert.equal(mails.length, 1); assert.equal(sms.length, 1);

  // a página: 1 a 5; abrir não responde
  const g = await pub('/r/' + tx);
  assert.equal(g.status, 200); assert.match(g.html, /Pessoa\d+, como correu a sua consulta\?/); assert.equal((g.html.match(/name="nota"/g) || []).length, 5);
  assert.doesNotMatch(g.html, /g\.page/);
  assert.equal((await pub('/r/' + tx, { nota: '9' })).status, 303); // nota impossível: ignorada
  assert.match((await pub('/r/' + tx)).html, /como correu a sua consulta\?/);
  assert.equal((await pub('/r/' + tx, { nota: '5' })).status, 303);
  const bom = await pub('/r/' + tx);
  assert.match(bom.html, /Obrigado[\s\S]*href="https:\/\/g\.page\/r\/clinica-de-teste\/review"/);
  assert.equal((await pub('/r/' + tx, { nota: '1' })).status, 303); // responder outra vez não muda a nota
  assert.match((await pub('/r/' + tx)).html, /g\.page/);
  // nota baixa: pede o comentário (só para a clínica) e mostra a ligação do Google na mesma, como a todos os que respondem
  assert.equal((await pub('/r/' + ty, { nota: '2' })).status, 303);
  const mauHtml = (await pub('/r/' + ty)).html;
  assert.match(mauHtml, /name="comentario"[\s\S]*href="https:\/\/g\.page\/r\/clinica-de-teste\/review"/);
  assert.equal((await pub('/r/' + ty, { comentario: '=Esperei 40 minutos <b>sem aviso</b>' })).status, 303);
  const fim = (await pub('/r/' + ty)).html;
  assert.match(fim, /Recebemos o seu comentário[\s\S]*href="https:\/\/g\.page\/r\/clinica-de-teste\/review"/);

  // os resultados, para a clínica: média, distribuição e comentários
  const l = await ok('GET', 'automacoes/avaliacoes');
  assert.deepEqual([l.pedidos, l.respostas, l.media], [2, 2, 3.5]);
  assert.deepEqual(l.distribuicao, [0, 1, 0, 0, 1]);
  const ly = l.linhas.find(x => x.paciente_id === Y.id);
  assert.equal(ly.nota, 2); assert.equal(ly.comentario, 'Esperei 40 minutos <b>sem aviso</b>'); assert.equal(ly.medico_nome, 'Dra. Automática');
  assert.deepEqual(l.por_medico, [{ nome: 'Dra. Automática', n: 2, media: 3.5 }]);
  // todas as notas aparecem, por rever; a média diz quantas são todas e quantas as aceites
  assert.deepEqual(l.linhas.map(x => [x.paciente_id, x.nota, x.estado]).sort(), [[X.id, 5, 'por_rever'], [Y.id, 2, 'por_rever']].sort());
  assert.deepEqual([l.por_rever, l.aceites.n, l.aceites.media, l.total, l.pagina, l.paginas], [2, 0, null, 2, 1, 1]);
  // só o administrador aceita ou arquiva; fica quem e quando
  await ok('POST', 'users', { nome: 'Receção Teste', login: 'rec', password: 'provisoria1', perfil: 'rececao' });
  D.run("UPDATE users SET trocar_pw=0 WHERE login='rec'");
  const adminCk = cookie; cookie = '';
  await ok('POST', 'login', { login: 'rec', password: 'provisoria1' });
  assert.equal((await ok('GET', 'automacoes/avaliacoes')).respostas, 2, 'a receção vê a lista');
  assert.equal((await api('POST', `automacoes/avaliacoes/${ly.id}`, { estado: 'aceite' })).status, 403);
  assert.equal((await api('POST', 'automacoes/avaliacoes', { paciente_id: Z.id, nota: 4, origem: 'telefone' })).status, 403);
  cookie = adminCk;
  const ac = await ok('POST', `automacoes/avaliacoes/${ly.id}`, { estado: 'aceite' });
  assert.deepEqual([ac.estado, ac.revisto_por, ac.revisto_em.slice(0, 10)], ['aceite', 'Administrador', dia(1)]);
  assert.equal((await api('POST', `automacoes/avaliacoes/${ly.id}`, { estado: 'publicada' })).status, 400);
  assert.equal((await api('POST', 'automacoes/avaliacoes/999999', { estado: 'aceite' })).status, 404);
  let l2 = await ok('GET', 'automacoes/avaliacoes');
  assert.deepEqual([l2.media, l2.respostas, l2.aceites.media, l2.aceites.n, l2.por_rever], [3.5, 2, 2, 1, 1]);
  assert.deepEqual(l2.aceites.distribuicao, [0, 1, 0, 0, 0]);
  // registar à mão uma avaliação que chegou por telefone: sem consulta, marcada com quem a registou, já aceite
  for (const mau of [{ nota: 4, origem: 'telefone' }, { paciente_id: Z.id, nota: 6, origem: 'telefone' }, { paciente_id: Z.id, nota: 4, origem: 'pombo' }, { paciente_id: Z.id, nota: 4, origem: 'google', data: dia(30) },
    { paciente_id: Z.id, nota: 4, origem: 'google', medico_id: 999999 }, { paciente_id: Z.id, nota: 4, origem: 'google', marcacao_id: 999999 }])
    assert.equal((await api('POST', 'automacoes/avaliacoes', mau)).status, 400, JSON.stringify(mau));
  const man = await ok('POST', 'automacoes/avaliacoes', { paciente_id: Z.id, nota: 4, origem: 'telefone', comentario: '  =Gostou muito da higienista ', medico_id: MED2 });
  assert.deepEqual([man.nota, man.comentario, man.origem, man.registado_por, man.estado, man.medico_nome, man.consulta], [4, 'Gostou muito da higienista', 'telefone', 'Administrador', 'aceite', 'Dr. Outro', null]);
  assert.equal((await api('POST', 'automacoes/avaliacoes', { paciente_id: X.id, nota: 3, origem: 'presencial', marcacao_id: D.get('SELECT marcacao_id FROM avaliacoes WHERE paciente_id=? AND origem IS NULL', X.id).marcacao_id })).status, 409, 'essa consulta já tem avaliação');
  l2 = await ok('GET', 'automacoes/avaliacoes');
  assert.deepEqual([l2.pedidos, l2.respostas, l2.aceites.n, l2.aceites.media, l2.total], [2, 3, 2, 3, 3]);
  // filtros: nota, médico, estado e período; arquivar tira das aceites mas continua na lista
  const ids = async qs => (await ok('GET', 'automacoes/avaliacoes?' + qs)).linhas.map(x => x.id).sort();
  assert.deepEqual(await ids('nota=4'), [man.id]);
  assert.deepEqual(await ids('medico_id=' + MED2), [man.id]);
  assert.deepEqual(await ids('estado=por_rever'), [l.linhas.find(x => x.paciente_id === X.id).id]);
  assert.deepEqual(await ids('estado=aceite'), [ly.id, man.id].sort());
  assert.deepEqual(await ids(`de=${dia(1)}&ate=${dia(1)}`), [man.id]);
  assert.equal((await ok('GET', 'automacoes/avaliacoes?medico_id=' + MED2)).media, 4, 'o resumo acompanha o médico escolhido');
  await ok('POST', `automacoes/avaliacoes/${man.id}`, { estado: 'arquivada' });
  assert.deepEqual(await ids('estado=arquivada'), [man.id]);
  assert.equal((await ok('GET', 'automacoes/avaliacoes')).aceites.n, 1);
  await ok('POST', `automacoes/avaliacoes/${man.id}`, { estado: 'por_rever' });
  assert.equal((await ok('GET', 'automacoes/avaliacoes')).por_rever, 2);
  // páginas de 50
  for (let i = 0; i < 55; i++) D.run("INSERT INTO avaliacoes (paciente_id, token, pedido_em, respondeu_em, nota, origem) VALUES (?,?,?,?,5,'outro')", Z.id, 'pag' + i, `${dia(0)}T08:${String(i).padStart(2, '0')}`, `${dia(0)}T08:${String(i).padStart(2, '0')}`);
  const pg1 = await ok('GET', 'automacoes/avaliacoes'), pg2 = await ok('GET', 'automacoes/avaliacoes?pagina=2');
  assert.deepEqual([pg1.total, pg1.paginas, pg1.linhas.length, pg2.pagina, pg2.linhas.length], [58, 2, 50, 2, 8]);
  D.run("DELETE FROM avaliacoes WHERE token LIKE 'pag%'");
  // ligação errada: 404; o pedido expira ao fim de 30 dias
  assert.equal((await pub('/r/a' + 'B'.repeat(22))).status, 404);
  relogio(40, '10:00');
  assert.equal((await pub('/r/' + tx)).status, 404);
  await ok('PUT', 'config', { avaliacao_auto: '0' });
});

test('páginas /r/: muitos tokens errados bloqueiam o endereço (429), como nas páginas /c/', async () => {
  let ultimo = 0;
  for (let i = 0; i < 40 && ultimo !== 429; i++) ultimo = (await pub('/r/v' + 'C'.repeat(22))).status;
  assert.equal(ultimo, 429);
  D.run("DELETE FROM tentativas_login WHERE chave LIKE 'pub:%'");
  assert.equal((await pub('/r/x')).status, 404);
  assert.equal((await fetch(base + '/r/v' + 'C'.repeat(22), { method: 'DELETE' })).status, 405);
});
