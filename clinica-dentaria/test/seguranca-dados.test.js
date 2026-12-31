'use strict';
// Cifra em repouso, regras por linha na base de dados, acesso só pela rede da clínica/VPN, dois passos, registo de acessos às fichas.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const tmp = n => fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-' + n + '-'));
const dir = tmp('segdados');
delete process.env.SEGREDO_APP; delete process.env.SEGREDO_APP_ANTERIOR; delete process.env.REDE_PERMITIDA; delete process.env.REDE_LIVRE;
process.env.DATA_DIR = dir; process.env.ADMIN_PASSWORD = 'x-teste-segdados'; process.env.TRUST_PROXY = '1';
const { server } = require('../server');
const D = require('../db'), SEG = require('../seguranca'), CIFRA = require('../cifra');
let base, adm, med, P1, P2;
const pede = async (m, url, corpo, cookie, ip = '203.0.113.7') => {
  const r = await fetch(base + (url.startsWith('/') ? url : '/api/' + url), { method: m, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(cookie && { cookie }) }, body: corpo ? JSON.stringify(corpo) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, corpo: j, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
before(async () => {
  server.keepAliveTimeout = 60000; // há testes síncronos com mais de 5 s: a ligação parada fechava-se a meio
  await new Promise(r => server.listen(0, r)); base = 'http://127.0.0.1:' + server.address().port;
  adm = (await pede('POST', 'login', { login: 'admin', password: 'x-teste-segdados' })).cookie;
  const m1 = (await pede('POST', 't/medicos', { nome: 'Médica Um' }, adm)).corpo.id;
  D.run("INSERT INTO users (nome, login, pass_hash, perfil, medico_id) VALUES ('Médica','medica',?,'medico',?)", D.hashPassword('x-teste-medica'), m1);
  med = (await pede('POST', 'login', { login: 'medica', password: 'x-teste-medica' })).cookie;
  P1 = (await pede('POST', 't/pacientes', { nome: 'Paciente Um', data_nasc: '1980-01-02', medico_id: m1, morada: 'Rua Secreta 1', sns: '123456789', notas: 'segredo-notas' }, adm)).corpo.id;
  P2 = (await pede('POST', 't/pacientes', { nome: 'Paciente Dois', data_nasc: '1981-01-02', morada: 'Rua Secreta 2' }, adm)).corpo.id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('cifra: o que se escreve pela aplicação fica ilegível na base de dados e lê-se igual', async () => {
  await pede('PUT', 'anamnese/' + P1, { alergias: 'penicilina-xyz', observacoes: '' }, adm);
  await pede('POST', 'notas', { paciente_id: P1, texto: 'nota-secreta ✓ ção' }, adm);
  const r = (await pede('GET', `pacientes/${P1}/resumo`, null, adm)).corpo;
  assert.deepEqual([r.morada, r.sns, r.notas, r.anamnese.alergias, r.anamnese.observacoes], ['Rua Secreta 1', '123456789', 'segredo-notas', 'penicilina-xyz', null]);
  assert.equal(D.get('SELECT texto FROM notas_clinicas WHERE paciente_id=?', P1).texto, 'nota-secreta ✓ ção');
  for (const [t, c] of [['pacientes', 'morada'], ['pacientes', 'sns'], ['pacientes', 'notas'], ['anamnese', 'alergias'], ['notas_clinicas', 'texto']]) {
    for (const l of D.cru(`SELECT ${c} v FROM ${t} WHERE ${c}<>''`)) assert.match(l.v, /^cif2:[0-9a-f]{6}:/, `${t}.${c}`);
  }
  const sql = path.join(dir, 'x.sql'); D.exportar(sql); const txt = fs.readFileSync(sql, 'utf8'); fs.rmSync(sql);
  for (const s of ['Rua Secreta', 'nota-secreta', 'penicilina-xyz', 'segredo-notas']) assert.ok(!txt.includes(s), 'na cópia: ' + s);
});

test('cifra: escritas por posição, várias linhas, expressões e SET; as outras colunas não se tocam', () => {
  const c = CIFRA.criar({ DATA_DIR: dir, remoto: false });
  assert.deepEqual(c.indices("INSERT INTO anamnese (paciente_id, alergias, doencas) VALUES (?, ?, lower(?)), (?,'a,?(',?) ON CONFLICT (paciente_id) DO UPDATE SET medicacao=?, fumador=?"), [1, 4, 5]);
  assert.deepEqual(c.indices('UPDATE pacientes p SET nome=?, morada=?, notas = ? WHERE id=? AND (sns=?)'), [1, 2]);
  assert.deepEqual(c.indices('UPDATE marcacoes SET notas=? WHERE id=?'), []);
  assert.deepEqual(c.indices('INSERT INTO notas_clinicas (paciente_id, texto) SELECT id, ? FROM pacientes'), []);
  assert.equal(c.decifrar('cif2: isto é só texto'), 'cif2: isto é só texto');
  const v = c.cifrar('abc'); assert.notEqual(v, c.cifrar('abc'), 'o mesmo valor nunca fica igual duas vezes');
  assert.throws(() => c.decifrar(v.slice(0, -2) + (v.endsWith('AA') ? 'BB' : 'AA')), /ilegíveis/, 'um valor mexido não se lê');
});

test('cifra: o que estava em claro cifra-se, incluindo consentimentos assinados, que continuam protegidos', () => {
  D.db.exec(`INSERT INTO notas_clinicas (paciente_id, texto) SELECT ${P1}, 'em claro ' || g FROM generate_series(1, 450) g;
    INSERT INTO consent_docs (paciente_id, tipo, titulo, texto, estado) VALUES (${P1}, 'consentimento', 't', 'texto assinado', 'assinado');
    INSERT INTO ficheiros (caminho, conteudo, tamanho) VALUES ('anexos/velho.png', '\\x89504e470d0a', 6), ('logo.png', '\\x8950', 2)`);
  assert.equal(D.estadoCifra().por_cifrar, 452);
  assert.equal(D.cifrarPendentes(), 452); assert.equal(D.estadoCifra().por_cifrar, 0); assert.equal(D.cifrarPendentes(), 0);
  assert.equal(D.get("SELECT COUNT(*) n FROM notas_clinicas WHERE texto LIKE 'em claro%'").n, 0);
  assert.equal(D.all('SELECT texto FROM notas_clinicas').filter(l => l.texto.startsWith('em claro')).length, 450);
  assert.equal(D.lerFicheiro('anexos/velho.png').conteudo.toString('hex'), '89504e470d0a'); assert.ok(CIFRA.eCifrado(D.lerFicheiroCru('anexos/velho.png')));
  assert.equal(D.lerFicheiroCru('logo.png').toString('hex'), '8950');
  assert.throws(() => D.run("UPDATE consent_docs SET texto='outro' WHERE estado='assinado'"), /não pode ser alterado/);
});

test('cifra: sem a chave certa não abre nem mexe em nada; trocar de chave com a anterior funciona', () => {
  const d = tmp('chave'), A = 'a'.repeat(40), B = 'b'.repeat(40);
  const corre = (env, js) => execFileSync(process.execPath, ['-e', `const D=require('./db'); console.log(JSON.stringify((() => { ${js} })()))`], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: d, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop();
  try {
    corre({ SEGREDO_APP: A }, "D.run(\"INSERT INTO pacientes (nome, notas) VALUES ('X','segredo')\"); D.run('UPDATE pacientes SET notas=?', 'segredo'); return 1");
    const ver = "return [D.chaveErrada, D.faltaAdmin, D.cru('SELECT notas FROM pacientes')[0].notas.slice(0, 5)]";
    assert.equal(corre({ SEGREDO_APP: B }, ver), '[true,true,"cif2:"]');
    assert.equal(corre({}, ver), '[true,true,"cif2:"]', 'sem chave nenhuma também não');
    assert.equal(corre({ SEGREDO_APP: B, SEGREDO_APP_ANTERIOR: A }, "const n = D.cifrarPendentes(); return [D.chaveErrada, n > 0, D.get('SELECT notas FROM pacientes').notas]"), '[false,true,"segredo"]');
    assert.equal(corre({ SEGREDO_APP: B }, "return [D.chaveErrada, D.get('SELECT notas FROM pacientes').notas]"), '[false,"segredo"]', 'depois de recifrar, a anterior já não é precisa');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('RLS: ligado em todas as tabelas; o papel restrito só lê os pacientes do médico ou da conta', () => {
  assert.deepEqual(D.estadoRls(), { ativo: true, motivo: null });
  assert.deepEqual(D.all("SELECT relname FROM pg_class c WHERE relkind='r' AND relnamespace='public'::regnamespace AND NOT relrowsecurity"), []);
  D.pedido(() => {
    const ids = () => D.all('SELECT id FROM pacientes ORDER BY id').map(p => p.id);
    assert.ok(ids().includes(P2));
    D.restringir({ medico: D.get("SELECT medico_id FROM users WHERE login='medica'").medico_id });
    assert.deepEqual(ids(), [P1]); assert.equal(D.get('SELECT COUNT(*) n FROM anamnese WHERE paciente_id<>?', P1).n, 0);
    assert.throws(() => D.all('SELECT * FROM sessions'), /permission denied/);
    assert.ok(D.semRestricao(ids).includes(P2), 'o trabalho de fundo vê tudo');
    D.restringir({ pacientes: [P2] }); assert.deepEqual(ids(), [P2]);
    D.restringir({ medico: -1 }); assert.deepEqual(ids(), []);
  });
  assert.ok(D.get('SELECT 1 FROM pacientes WHERE id=?', P2), 'fora do pedido não fica nada restrito');
  assert.throws(() => D.pedido(() => D.restringir({ medico: "1'; DROP TABLE x" })), /inválido/);
});

test('ficha: fica registado quem a abriu; só o administrador vê o registo', async () => {
  assert.equal((await pede('GET', `pacientes/${P1}/resumo`, null, med)).status, 200); await pede('GET', `pacientes/${P1}/resumo`, null, med);
  assert.equal((await pede('GET', `pacientes/${P2}/resumo`, null, med)).status, 403);
  const l = (await pede('GET', 'seguranca/acessos?paciente=' + P1, null, adm)).corpo.find(a => a.user_nome === 'Médica');
  assert.equal(l.vezes, 2);
  assert.ok(!(await pede('GET', 'seguranca/acessos', null, adm)).corpo.some(a => a.user_nome === 'Médica' && a.paciente_id === P2));
  assert.equal((await pede('GET', 'seguranca/acessos', null, med)).status, 403); assert.equal((await pede('GET', 'seguranca', null, med)).status, 403);
});

test('rede: só entra quem está na lista; não se grava uma lista que exclua o próprio; o portal fica aberto', async () => {
  for (const [l, ip, ok] of [['10.8.0.0/24', '10.8.0.9', 1], ['10.8.0.0/24', '10.8.1.9', 0], ['203.0.113.7', '::ffff:203.0.113.7', 1], ['2001:db8:1:2::/64', '2001:db8:1:2:3::4', 1], ['2001:db8:1:2::/64', '2001:db8:1:3::4', 0], ['203.0.113.7', '', 0]]) assert.equal(SEG.dentro(SEG.lerLista(l), ip), !!ok, `${l} ${ip}`);
  for (const mau of ['300.1.1.1', '10.0.0.0/33', '0.0.0.0/0', 'clinica.pt', '10.0.0.1/8/8', '10.0.0.1/']) assert.throws(() => SEG.lerLista(mau), mau);
  assert.equal((await pede('PUT', 'seguranca/rede', { ativa: true, lista: '' }, adm)).status, 400);
  assert.equal((await pede('PUT', 'seguranca/rede', { ativa: true, lista: '198.51.100.1' }, adm)).status, 409);
  assert.equal((await pede('PUT', 'config', { rede_ativa: '0' }, adm)).status, 400);
  assert.equal((await pede('PUT', 'seguranca/rede', { ativa: true, lista: '203.0.113.7 # clínica\n10.8.0.0/24 # VPN' }, adm)).status, 200);
  try {
    const f = await pede('GET', 'me', null, adm, '198.51.100.1'); assert.deepEqual([f.status, f.corpo.codigo], [403, 'rede']);
    assert.equal((await pede('POST', 'login', { login: 'admin', password: 'x-teste-segdados' }, null, '198.51.100.1')).status, 403, 'nem se tenta a palavra-passe');
    assert.equal((await pede('GET', 'me', null, adm, '198.51.100.1, 10.8.0.3')).status, 200, 'conta o endereço que o proxy acrescentou');
    assert.equal((await pede('GET', 'me', null, adm, '10.8.0.3, 198.51.100.1')).status, 403, 'o que o cliente escreve no cabeçalho não conta');
    assert.equal((await pede('GET', 'me', null, adm, '127.0.0.1')).status, 403, 'atrás de um proxy, 127.0.0.1 não é o servidor');
    assert.notEqual((await pede('GET', '/portal/api/estado', null, null, '198.51.100.1')).corpo.codigo, 'rede');
    assert.notEqual((await pede('GET', 'cron/diario', null, null, '198.51.100.1')).corpo.codigo, 'rede');
    assert.ok(!JSON.stringify((await pede('GET', 'config', null, med)).corpo).includes('10.8.0'), 'a lista não sai para os outros');
    process.env.REDE_LIVRE = '1'; assert.equal((await pede('GET', 'me', null, adm, '198.51.100.1')).status, 200);
  } finally { delete process.env.REDE_LIVRE; await pede('PUT', 'seguranca/rede', { ativa: false, lista: '' }, adm); }
  assert.equal((await pede('GET', 'me', null, adm, '198.51.100.1')).status, 200);
});

test('dois passos: vetor do RFC 6238; liga com código, a entrada pede-o, cada código serve uma vez, recuperação e saída', async () => {
  const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; assert.equal(SEG.codigoDe(RFC, Math.floor(59 / 30)), '287082'); assert.equal(SEG.codigoDe(RFC, Math.floor(1111111109 / 30)), '081804');
  const pw = 'x-teste-medica', entrar = codigo => pede('POST', 'login', { login: 'medica', password: pw, ...(codigo && { codigo }) }), passo = () => Math.floor(Date.now() / 30e3);
  assert.equal((await pede('POST', 'dois-passos/iniciar', { password: 'errada' }, med)).status, 400);
  const { chave, qr } = (await pede('POST', 'dois-passos/iniciar', { password: pw }, med)).corpo; assert.match(qr, /<svg/);
  assert.match(D.cru("SELECT totp FROM users WHERE login='medica'")[0].totp, /^cif2:/);
  assert.equal((await entrar()).status, 200, 'enquanto não se confirma, não pede código');
  assert.equal((await pede('POST', 'dois-passos/confirmar', { codigo: '000000' }, med)).status, 400);
  const c0 = SEG.codigoDe(chave, passo()), { codigos } = (await pede('POST', 'dois-passos/confirmar', { codigo: c0 }, med)).corpo; assert.equal(codigos.length, 8);
  const sem = await entrar(); assert.deepEqual([sem.status, sem.corpo.codigo, sem.cookie], [401, 'dois_passos', '']);
  assert.equal((await entrar(c0)).status, 401, 'código já usado');
  assert.equal((await entrar(SEG.codigoDe(chave, passo() + 1))).status, 200);
  assert.equal((await entrar(codigos[0].toLowerCase())).status, 200); assert.equal((await entrar(codigos[0])).status, 401, 'recuperação: uma vez');
  assert.ok(!JSON.stringify((await pede('GET', 'users', null, adm)).corpo).includes('totp'));
  const u = D.get("SELECT id, nome, login, perfil, medico_id FROM users WHERE login='medica'");
  assert.equal((await pede('PUT', 'users/' + u.id, { nome: u.nome, login: u.login, perfil: u.perfil, medico_id: u.medico_id, ativo: 1, tirar_dois_passos: true }, adm)).status, 200);
  assert.equal((await entrar()).status, 200, 'o administrador desligou');
});

test('inatividade: 30 minutos de origem; só os tempos da lista', async () => {
  assert.equal((await pede('GET', 'config', null, med)).corpo.sessao_inativa_min, '30');
  assert.equal((await pede('PUT', 'seguranca/inatividade', { minutos: 7 }, adm)).status, 400);
  assert.equal((await pede('PUT', 'seguranca/inatividade', { minutos: 0 }, adm)).status, 200);
  assert.equal((await pede('GET', 'config', null, med)).corpo.sessao_inativa_min, '0');
});
