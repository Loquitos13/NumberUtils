'use strict';
// Documentos para assinar (consentimentos.js), pela superfície HTTP: modelos de fábrica e a sua gestão, pedido e assinatura na clínica,
// imutabilidade (interface e SQL direto), limites da imagem, anulação só por administradores, regra do médico, Área do paciente (só os
// documentos da própria conta e dos dependentes), anamnese preenchida pelo paciente (por validar) e orçamento aceite com assinatura.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-consent-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'segredo-de-teste';
process.env.PORTAL_ATRASO_MS = '0';
const { server } = require('../server');
const D = require('../db');
const C = require('../consentimentos');

let base;
const sessoes = {};
async function api(metodo, url, corpo, quem = 'admin') {
  const r = await fetch(base + '/api/' + url, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: sessoes[quem] || '' }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) sessoes[quem] = sc.split(';')[0];
  const txt = await r.text(); let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body, headers: r.headers };
}
const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
async function portal(metodo, caminho, corpo, { cookie = '', headers = {} } = {}) {
  const r = await fetch(base + '/portal' + caminho, { method: metodo, redirect: 'manual', headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie, ...headers }, body: corpo ? JSON.stringify(corpo) : undefined });
  let body = await r.text(); if (/json/.test(r.headers.get('content-type') || '')) body = JSON.parse(body);
  return { status: r.status, body, headers: r.headers };
}

// um PNG verdadeiro (w × h, transparente com um traço): é o que o ecrã de assinatura envia
function png(w = 300, h = 90, ruido = 0) {
  const linha = w * 4 + 1, bruto = Buffer.alloc(linha * h);
  for (let x = 10; x < w - 10; x++) { const y = Math.round(h / 2 + Math.sin(x / 9) * (h / 4)), i = y * linha + 1 + x * 4; bruto[i + 2] = 80; bruto[i + 3] = 255; }
  if (ruido) for (let i = 0; i < bruto.length; i++) if (i % linha) bruto[i] = (i * 7919 + ruido * 31 + (i >> 3) * 104729) & 255;
  const bloco = (t, d) => { const c = Buffer.alloc(12 + d.length); c.writeUInt32BE(d.length, 0); c.write(t, 4, 'latin1'); d.copy(c, 8); c.writeUInt32BE(zlib.crc32(c.subarray(4, 8 + d.length)), 8 + d.length); return c; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(bruto, { level: ruido ? 0 : 9 })), bloco('IEND', Buffer.alloc(0))]).toString('base64');
}
const ASS = png();

const PW = 'uma frase bem comprida';
let MA, MB, P1, P2, MENOR, MAE, ISE, SV, mod = {};
const entrarPortal = async email => { const r = await portal('POST', '/api/entrar', { email, password: PW }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.headers.get('set-cookie').split(';')[0]; };
const conta = pid => D.run('INSERT INTO portal_contas (paciente_id, pass_hash, pw_em) VALUES (?,?,agora()) ON CONFLICT (paciente_id) DO UPDATE SET pass_hash=excluded.pass_hash', pid, D.hashPassword(PW));

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await api('POST', 'login', { login: 'admin', password: 'segredo-de-teste' });
  MA = (await ok('POST', 't/medicos', { nome: 'Dra. Alfa' })).id; MB = (await ok('POST', 't/medicos', { nome: 'Dr. Beta' })).id;
  for (const [quem, perfil, medico_id] of [['rec', 'rececao'], ['ass', 'assistente'], ['medA', 'medico', MA], ['medB', 'medico', MB]]) {
    await ok('POST', 'users', { nome: quem, login: quem, password: 'provisoria-1', perfil, medico_id });
    await api('POST', 'login', { login: quem, password: 'provisoria-1' }, quem);
    await ok('POST', 'password', { atual: 'provisoria-1', nova: 'definitiva-' + quem }, quem);
  }
  P1 = (await ok('POST', 't/pacientes', { nome: 'Paciente Visível', data_nasc: '1980-05-20', medico_id: MA, email: 'visivel@example.com' })).id;
  P2 = (await ok('POST', 't/pacientes', { nome: 'Paciente Segredo', data_nasc: '1975-01-02', medico_id: MB, email: 'segredo@example.com' })).id;
  MAE = (await ok('POST', 't/pacientes', { nome: 'Mãe Encarregada', data_nasc: '1985-03-03', medico_id: MA, email: 'mae@example.com' })).id;
  const ano = new Date().getFullYear() - 9;
  MENOR = (await ok('POST', 't/pacientes', { nome: 'Filho Menor', data_nasc: `${ano}-02-02`, medico_id: MA, responsavel_id: MAE })).id;
  ISE = (await ok('GET', 'lookups')).ivas.find(i => i.codigo === 'ISE').id;
  const ms = (await ok('GET', 'consentimentos/modelos')).modelos;
  for (const m of ms) mod[m.base] = m;
  SV = (await ok('POST', 't/servicos', { nome: 'Exodontia simples de teste', preco: 40, duracao_min: 30, ativo: 1, consent_modelo_id: mod.exodontia.id })).id;
});
after(() => { server.close(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('modelos de fábrica em pt-PT: cirurgia (estrutura da norma), exodontia, implante, endodontia, branqueamento, RGPD e imagem', () => {
  assert.deepEqual(Object.keys(mod).sort(), ['branqueamento', 'cirurgia', 'endodontia', 'exodontia', 'imagem', 'implante', 'rgpd']);
  for (const k of ['cirurgia', 'exodontia', 'implante', 'endodontia', 'branqueamento']) {
    for (const parte of ['# O que é', '# Benefícios esperados', '# Riscos e complicações possíveis', '# Alternativas', '# Declaração do profissional de saúde', '# Declaração do utente', '{paciente}', '{medico}', '{tratamento}'])
      assert.ok(mod[k].texto.includes(parte), `${k}: ${parte}`);
    assert.equal(mod[k].assina_profissional, 1); assert.equal(mod[k].tipo, 'consentimento');
  }
  assert.equal(mod.rgpd.tipo, 'rgpd'); assert.equal(mod.imagem.tipo, 'imagem'); assert.equal(mod.rgpd.assina_profissional, 0);
});

test('modelos: só o administrador os cria, altera e remove; um modelo já usado fica desativado em vez de apagado', async () => {
  for (const quem of ['rec', 'ass', 'medA']) {
    assert.equal((await api('POST', 'consentimentos/modelos', { titulo: 'X', tipo: 'outro', texto: 'Texto com mais de vinte letras.' }, quem)).status, 403, quem);
    assert.equal((await api('PUT', `consentimentos/modelos/${mod.rgpd.id}`, { titulo: 'Y' }, quem)).status, 403, quem);
    assert.equal((await api('DELETE', `consentimentos/modelos/${mod.rgpd.id}`, undefined, quem)).status, 403, quem);
    assert.equal((await api('GET', 'consentimentos/modelos', undefined, quem)).status, 200, quem);
  }
  assert.equal((await api('POST', 'consentimentos/modelos', { titulo: '', tipo: 'outro', texto: 'Texto com mais de vinte letras.' })).status, 400);
  assert.equal((await api('POST', 'consentimentos/modelos', { titulo: 'A', tipo: 'inventado', texto: 'Texto com mais de vinte letras.' })).status, 400);
  const r = await ok('POST', 'consentimentos/modelos', { titulo: 'Declaração de presença', tipo: 'outro', texto: 'Declara-se que {paciente} esteve na consulta em {data}.' });
  const novo = r.modelos.find(m => m.id === r.id);
  assert.equal(novo.titulo, 'Declaração de presença');
  await ok('PUT', `consentimentos/modelos/${novo.id}`, { titulo: 'Declaração de presença na consulta' });
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: novo.id });
  assert.equal(d.texto, `Declara-se que Paciente Visível esteve na consulta em ${new Date().toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric' })}.`);
  await ok('DELETE', `consentimentos/modelos/${novo.id}`);
  assert.equal(D.get('SELECT ativo FROM consent_modelos WHERE id=?', novo.id).ativo, 0, 'usado: desativado');
  assert.equal((await api('POST', 'consentimentos', { paciente_id: P1, modelo_id: novo.id })).status, 400, 'modelo desativado não se usa');
  await ok('DELETE', `consentimentos/${d.id}`);
  const outro = await ok('POST', 'consentimentos/modelos', { titulo: 'Nunca usado', tipo: 'outro', texto: 'Texto com mais de vinte letras.' });
  await ok('DELETE', `consentimentos/modelos/${outro.id}`);
  assert.equal(D.get('SELECT 1 FROM consent_modelos WHERE id=?', outro.id), undefined, 'nunca usado: apagado');
});

test('assinar na clínica: o documento guarda o texto preenchido, as assinaturas, a hora, o utilizador e o resumo SHA-256', async () => {
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.exodontia.id, medico_id: MA, tratamento: 'Extração do dente 38' }, 'rec');
  assert.equal(d.estado, 'pendente'); assert.equal(d.pede_profissional, 1);
  assert.match(d.texto, /Paciente: Paciente Visível\n.*\nMédico dentista: Dra\. Alfa\nTratamento proposto: Extração do dente 38/);
  // pedir outra vez o mesmo não duplica
  const d2 = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.exodontia.id, medico_id: MA, tratamento: 'Extração do dente 38' }, 'rec');
  assert.equal((await ok('GET', `consentimentos?paciente_id=${P1}`)).docs.filter(x => x.modelo_id === mod.exodontia.id && x.estado === 'pendente').length, 1);
  const id = d2.id;
  assert.equal((await api('POST', `consentimentos/${id}/assinar`, { nome: 'Paciente Visível' }, 'medA')).status, 400, 'sem assinatura');
  assert.equal((await api('POST', `consentimentos/${id}/assinar`, { nome: '', assinatura: ASS, assinatura_prof: ASS }, 'medA')).status, 400, 'sem nome');
  const semProf = await api('POST', `consentimentos/${id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS }, 'medA');
  assert.equal(semProf.status, 400); assert.equal(semProf.body.codigo, 'profissional');
  const s = await ok('POST', `consentimentos/${id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS, assinatura_prof: png(320, 100) }, 'medA');
  assert.equal(s.estado, 'assinado'); assert.equal(s.assinante_nome, 'Paciente Visível'); assert.equal(s.prof_nome, 'medA'); assert.equal(s.assinado_por_nome, 'medA');
  assert.match(s.assinado_em, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/); assert.match(s.hash, /^[0-9a-f]{64}$/); assert.equal(s.integro, true);
  assert.equal(s.assinatura, ASS); assert.equal(s.texto, d2.texto);
  assert.match(s.nota_assinatura, /manuscrita digitalizada/); assert.match(s.nota_assinatura, /Não é uma assinatura eletrónica qualificada/);
  assert.equal(s.hash, C.resumoDe(D.get('SELECT * FROM consent_docs WHERE id=?', id)), 'o resumo cobre o que está guardado');
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='documento assinado' AND detalhe LIKE ?", `%documento=${id} %`));
  // impressão: HTML próprio, sem scripts, com o texto, a nota e o resumo
  const h = await api('GET', `consentimentos/${id}/html`);
  assert.equal(h.status, 200); assert.match(h.headers.get('content-type'), /text\/html/); assert.match(h.headers.get('content-security-policy'), /default-src 'none'/);
  assert.ok(h.body.includes('Riscos e complicações possíveis') && h.body.includes(s.hash) && h.body.includes('Assinatura manuscrita digitalizada') && !/<script/i.test(h.body));
  mod.assinado = id;
});

test('imutável: depois de assinado não se assina de novo, não se edita, não se apaga — nem por SQL direto', async () => {
  const id = mod.assinado, antes = D.get('SELECT * FROM consent_docs WHERE id=?', id);
  assert.equal((await api('POST', `consentimentos/${id}/assinar`, { nome: 'Outra Pessoa', assinatura: ASS, assinatura_prof: ASS })).status, 409);
  assert.equal((await api('POST', `consentimentos/${id}/recusar`, { motivo: 'x' })).status, 409);
  assert.equal((await api('DELETE', `consentimentos/${id}`)).status, 409);
  assert.equal((await api('PUT', `consentimentos/${id}`, { texto: 'outro' })).status, 404, 'não há rota para editar');
  assert.equal((await api('PUT', `t/consent_docs/${id}`, { texto: 'outro' })).status, 404, 'nem pelo CRUD genérico');
  assert.equal((await api('DELETE', `t/consent_docs/${id}`)).status, 404);
  for (const sql of ["UPDATE consent_docs SET texto='outro' WHERE id=?", "UPDATE consent_docs SET assinatura='x' WHERE id=?", "UPDATE consent_docs SET assinante_nome='Outro' WHERE id=?",
    "UPDATE consent_docs SET estado='pendente' WHERE id=?", "UPDATE consent_docs SET hash='0' WHERE id=?", 'DELETE FROM consent_docs WHERE id=?'])
    assert.throws(() => D.run(sql, id), /não pode ser alterado nem apagado/, sql);
  assert.deepEqual(D.get('SELECT * FROM consent_docs WHERE id=?', id), antes);
  // mudar o modelo depois não muda o documento assinado
  await ok('PUT', `consentimentos/modelos/${mod.exodontia.id}`, { texto: mod.exodontia.texto + '\nParágrafo novo.' });
  assert.equal((await ok('GET', `consentimentos/${id}`)).texto, antes.texto);
});

test('anular: só administrador, com motivo; o documento fica, marcado como anulado', async () => {
  const id = mod.assinado;
  for (const quem of ['rec', 'ass', 'medA']) assert.equal((await api('POST', `consentimentos/${id}/anular`, { motivo: 'engano' }, quem)).status, 403, quem);
  assert.equal((await api('POST', `consentimentos/${id}/anular`, { motivo: '  ' })).status, 400);
  const a = await ok('POST', `consentimentos/${id}/anular`, { motivo: 'Assinado na ficha errada' });
  assert.equal(a.estado, 'anulado'); assert.equal(a.anulado_motivo, 'Assinado na ficha errada'); assert.equal(a.integro, true); assert.equal(a.assinatura, ASS);
  assert.equal((await api('POST', `consentimentos/${id}/anular`, { motivo: 'outra vez' })).status, 409);
  assert.throws(() => D.run("UPDATE consent_docs SET estado='assinado' WHERE id=?", id), /não pode ser alterado/);
  const p = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.imagem.id });
  assert.equal((await api('POST', `consentimentos/${p.id}/anular`, { motivo: 'x' })).status, 409, 'por assinar: retira-se, não se anula');
  await ok('DELETE', `consentimentos/${p.id}`, undefined, 'rec');
});

test('limites da imagem da assinatura: só PNG, com dimensões de assinatura e até 200 KB', async () => {
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.imagem.id });
  const tentar = assinatura => api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Visível', assinatura });
  for (const [mau, st] of [['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 400], ['data:image/png;base64,' + Buffer.from('não é um PNG, é só texto com tamanho suficiente para passar o mínimo de bytes exigido pela validação da imagem, e mais um pouco de texto ainda').toString('base64'), 400],
    ['javascript:alert(1)', 400], [{ a: 1 }, 400], [png(20, 20), 400], [png(3000, 60), 400], [png(1200, 400, 3), 413], ['data:image/png;base64,' + 'A'.repeat(400000), 413]]) {
    const r = await tentar(mau); assert.equal(r.status, st, `${String(mau).slice(0, 40)}: ${JSON.stringify(r.body)}`);
  }
  assert.equal(D.get('SELECT estado FROM consent_docs WHERE id=?', d.id).estado, 'pendente');
  assert.equal((await tentar(ASS)).status, 200);
});

test('RGPD: falta → aviso; assinado → a ficha fica com o consentimento; anulado → volta a faltar', async () => {
  assert.equal((await ok('GET', `consentimentos?paciente_id=${P1}`)).avisos.rgpd_falta, true);
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.rgpd.id });
  let f = await ok('GET', `consentimentos?paciente_id=${P1}`);
  assert.equal(f.avisos.pendentes, 1); assert.equal(f.avisos.rgpd_falta, true);
  await ok('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS }, 'rec');
  f = await ok('GET', `consentimentos?paciente_id=${P1}`);
  assert.equal(f.avisos.rgpd_falta, false); assert.equal(f.avisos.pendentes, 0);
  assert.equal(f.docs.find(x => x.id === d.id).assinatura, undefined, 'a lista não leva as imagens');
  assert.equal((await ok('GET', `pacientes/${P1}/resumo`)).rgpd_consent, 1);
  await ok('POST', `consentimentos/${d.id}/anular`, { motivo: 'teste' });
  assert.equal((await ok('GET', `pacientes/${P1}/resumo`)).rgpd_consent, 0);
  assert.equal((await ok('GET', `consentimentos?paciente_id=${P1}`)).avisos.rgpd_falta, true);
});

test('menor: assina o encarregado (obrigatório) e fica registado quem assinou por quem', async () => {
  const d = await ok('POST', 'consentimentos', { paciente_id: MENOR, modelo_id: mod.rgpd.id });
  assert.equal(d.menor, true);
  const r = await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Filho Menor', assinatura: ASS });
  assert.equal(r.status, 400); assert.equal(r.body.codigo, 'encarregado');
  const s = await ok('POST', `consentimentos/${d.id}/assinar`, { nome: 'Filho Menor', encarregado: 'Mãe Encarregada', assinatura: ASS });
  assert.equal(s.encarregado_nome, 'Mãe Encarregada');
  assert.match((await api('GET', `consentimentos/${d.id}/html`)).body, /Mãe Encarregada, encarregado de educação ou representante legal de Filho Menor/);
});

test('recusar: fica registado com o motivo e já não se assina', async () => {
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.imagem.id });
  const r = await ok('POST', `consentimentos/${d.id}/recusar`, { motivo: 'Não quer fotografias' }, 'rec');
  assert.equal(r.estado, 'recusado'); assert.equal(r.recusa_motivo, 'Não quer fotografias');
  assert.equal((await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS })).status, 409);
  assert.equal((await api('DELETE', `consentimentos/${d.id}`)).status, 409);
  assert.throws(() => D.run('DELETE FROM consent_docs WHERE id=?', d.id), /não pode ser alterado nem apagado/);
});

test('o médico só chega aos documentos dos seus pacientes; receção e assistente a todos', async () => {
  const d2 = await ok('POST', 'consentimentos', { paciente_id: P2, modelo_id: mod.rgpd.id });
  const d1 = await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.branqueamento.id });
  const negado = async (m, url, corpo) => { const r = await api(m, url, corpo, 'medA'); assert.equal(r.status, 403, `${m} ${url}: ${r.status}`); assert.equal(r.body.codigo, 'nao_atribuido'); };
  await negado('GET', `consentimentos?paciente_id=${P2}`);
  await negado('POST', 'consentimentos', { paciente_id: P2, modelo_id: mod.imagem.id });
  await negado('GET', `consentimentos/${d2.id}`); await negado('GET', `consentimentos/${d2.id}/html`);
  await negado('POST', `consentimentos/${d2.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS });
  await negado('POST', `consentimentos/${d2.id}/recusar`, {}); await negado('POST', `consentimentos/${d2.id}/validar`, {}); await negado('DELETE', `consentimentos/${d2.id}`);
  assert.equal((await api('GET', `consentimentos/${d1.id}`, undefined, 'medA')).status, 200);
  // a lista do que está por tratar: o médico só vê os seus
  const meus = await ok('GET', 'consentimentos', undefined, 'medA');
  assert.ok(meus.some(x => x.id === d1.id) && !meus.some(x => x.paciente_id === P2));
  for (const quem of ['rec', 'ass', 'medB']) assert.equal((await api('GET', `consentimentos/${d2.id}`, undefined, quem)).status, 200, quem);
  assert.ok((await ok('GET', 'consentimentos', undefined, 'rec')).some(x => x.id === d2.id));
  assert.equal((await api('GET', 'consentimentos/999999')).status, 404);
  await ok('DELETE', `consentimentos/${d1.id}`); await ok('DELETE', `consentimentos/${d2.id}`);
});

test('ato com consentimento associado e por assinar: aparece em falta na ficha (sem bloquear o registo)', async () => {
  const t = await ok('POST', 't/tratamentos', { paciente_id: P2, medico_id: MB, servico_id: SV, descricao: 'Exodontia simples de teste', estado: 'realizado', data: new Date().toISOString().slice(0, 10), preco: 40 }, 'medB');
  assert.ok(t.id, 'o ato regista-se na mesma');
  let f = await ok('GET', `consentimentos?paciente_id=${P2}`, undefined, 'medB');
  assert.deepEqual(f.avisos.em_falta.map(x => [x.modelo_id, x.servico_ids, x.realizado]), [[mod.exodontia.id, [SV], 1]]);
  const d = await ok('POST', 'consentimentos', { paciente_id: P2, modelo_id: mod.exodontia.id, medico_id: MB, tratamento: 'Exodontia' }, 'medB');
  f = await ok('GET', `consentimentos?paciente_id=${P2}`);
  assert.equal(f.avisos.em_falta[0].pedido, d.id);
  await ok('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS, assinatura_prof: ASS }, 'medB');
  assert.deepEqual((await ok('GET', `consentimentos?paciente_id=${P2}`)).avisos.em_falta, []);
});

// ---------- Área do paciente ----------
let ckP1, ckP2, ckMae;
test('enviar para a Área do paciente: só com a área ligada e com conta', async () => {
  const r = await api('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.imagem.id, via: 'portal' });
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'portal');
  await ok('PUT', 'config', { portal_ativo: '1', portal_url: 'https://clinica.example', smtp_host: '127.0.0.1', smtp_porta: '9', smtp_seguranca: 'nenhuma', smtp_de: 'envios@clinica.example' });
  const semEmail = (await ok('POST', 't/pacientes', { nome: 'Sem Correio', data_nasc: '1990-01-01' })).id;
  assert.equal((await api('POST', 'consentimentos', { paciente_id: semEmail, modelo_id: mod.imagem.id, via: 'portal' })).status, 409);
  for (const p of [P1, P2, MAE]) conta(p);
  ckP1 = await entrarPortal('visivel@example.com'); ckP2 = await entrarPortal('segredo@example.com'); ckMae = await entrarPortal('mae@example.com');
  // um modelo que pede o profissional: assina-o antes de enviar
  const falta = await api('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.implante.id, via: 'portal' }, 'medA');
  assert.equal(falta.status, 400); assert.equal(falta.body.codigo, 'profissional');
  mod.remotoImplante = (await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.implante.id, via: 'portal', assinatura_prof: ASS, tratamento: 'Implante 36', medico_id: MA }, 'medA')).id;
  mod.remotoImagem = (await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.imagem.id, via: 'portal' }, 'rec')).id;
  mod.naClinica = (await ok('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.branqueamento.id }, 'rec')).id; // este não vai para a Área do paciente
});

test('Área do paciente: «Por assinar» mostra só os documentos enviados à própria pessoa; ids alheios dão 404', async () => {
  const l = (await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).body;
  assert.deepEqual(l.por_assinar.map(d => d.id).sort(), [mod.remotoImplante, mod.remotoImagem].sort());
  assert.ok(!JSON.stringify(l).includes('Branqueamento'), 'o pedido para assinar na clínica não aparece');
  const d = (await portal('GET', `/api/assinar/${mod.remotoImagem}`, undefined, { cookie: ckP1 })).body;
  assert.equal(d.titulo, mod.imagem.titulo); assert.ok(d.texto.includes('Paciente: Paciente Visível')); assert.equal(d.assinatura, undefined);
  // sem sessão, com a sessão de outro paciente, e documentos que não foram enviados
  assert.equal((await portal('GET', '/api/assinar')).status, 401);
  assert.equal((await portal('GET', `/api/assinar/${mod.remotoImagem}`)).status, 401);
  for (const [m, url, corpo] of [['GET', `/api/assinar/${mod.remotoImagem}`], ['GET', `/api/assinar/${mod.remotoImagem}/html`], ['POST', `/api/assinar/${mod.remotoImagem}`, { nome: 'Paciente Segredo', assinatura: ASS }],
    ['POST', `/api/assinar/${mod.remotoImagem}/recusar`, {}]]) assert.equal((await portal(m, url, corpo, { cookie: ckP2 })).status, 404, `${m} ${url}`);
  assert.equal((await portal('GET', `/api/assinar/${mod.naClinica}`, undefined, { cookie: ckP1 })).status, 404);
  assert.equal((await portal('POST', `/api/assinar/${mod.naClinica}`, { nome: 'Paciente Visível', assinatura: ASS }, { cookie: ckP1 })).status, 404);
  assert.equal((await portal('GET', `/api/assinar/${mod.remotoImagem}`, undefined, { cookie: ckP2, headers: { 'X-Pessoa': String(P1) } })).status, 404, 'X-Pessoa alheio');
  assert.equal(D.get('SELECT estado FROM consent_docs WHERE id=?', mod.remotoImagem).estado, 'pendente');
  // a sessão interna não vale na Área do paciente
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: sessoes.admin })).status, 401);
});

test('Área do paciente: assinar em casa fecha o documento (com a assinatura do profissional dada ao enviar) e recusar fica registado', async () => {
  assert.equal((await portal('POST', `/api/assinar/${mod.remotoImplante}`, { nome: 'Paciente Visível' }, { cookie: ckP1 })).status, 400);
  assert.equal((await portal('POST', `/api/assinar/${mod.remotoImplante}`, { nome: 'Paciente Visível', assinatura: png(1200, 400, 5) }, { cookie: ckP1 })).status, 413);
  const s = await portal('POST', `/api/assinar/${mod.remotoImplante}`, { nome: 'Paciente Visível', assinatura: ASS }, { cookie: ckP1 });
  assert.equal(s.status, 200, JSON.stringify(s.body)); assert.equal(s.body.estado, 'assinado');
  const g = D.get('SELECT * FROM consent_docs WHERE id=?', mod.remotoImplante);
  assert.equal(g.via, 'portal'); assert.equal(g.assinado_por, null); assert.equal(g.assinatura_prof, ASS); assert.equal(g.prof_nome, 'medA'); assert.ok(g.ip); assert.equal(g.hash, C.resumoDe(g));
  assert.ok(D.get("SELECT 1 FROM logs WHERE acao='portal: documento assinado' AND detalhe LIKE ?", `%documento=${mod.remotoImplante} %`));
  assert.equal((await portal('POST', `/api/assinar/${mod.remotoImplante}`, { nome: 'Paciente Visível', assinatura: ASS }, { cookie: ckP1 })).status, 409);
  const h = await portal('GET', `/api/assinar/${mod.remotoImplante}/html`, undefined, { cookie: ckP1 });
  assert.equal(h.status, 200); assert.ok(h.body.includes(g.hash) && h.body.includes('na Área do paciente'));
  assert.equal((await portal('POST', `/api/assinar/${mod.remotoImagem}/recusar`, { motivo: 'Prefiro não' }, { cookie: ckP1 })).status, 200);
  assert.equal(D.get('SELECT estado FROM consent_docs WHERE id=?', mod.remotoImagem).estado, 'recusado');
  const l = (await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).body;
  assert.deepEqual(l.por_assinar, []); assert.ok(l.assinados.some(d => d.id === mod.remotoImplante));
  // na ficha, a clínica vê o estado
  const f = await ok('GET', `consentimentos?paciente_id=${P1}`);
  assert.equal(f.docs.find(d => d.id === mod.remotoImplante).estado, 'assinado'); assert.equal(f.docs.find(d => d.id === mod.remotoImagem).estado, 'recusado');
});

test('Área do paciente: o encarregado assina pelos dependentes; a conta de outra pessoa não', async () => {
  const d = await ok('POST', 'consentimentos', { paciente_id: MENOR, modelo_id: mod.imagem.id, via: 'portal' });
  assert.deepEqual((await portal('GET', '/api/assinar', undefined, { cookie: ckMae, headers: { 'X-Pessoa': String(MENOR) } })).body.por_assinar.map(x => x.id), [d.id]);
  assert.deepEqual((await portal('GET', '/api/assinar', undefined, { cookie: ckMae })).body.por_assinar, [], 'na ficha da mãe não aparece o do filho');
  assert.equal((await portal('GET', `/api/assinar/${d.id}`, undefined, { cookie: ckMae })).status, 404);
  assert.equal((await portal('POST', `/api/assinar/${d.id}`, { nome: 'x x x', assinatura: ASS }, { cookie: ckP1, headers: { 'X-Pessoa': String(MENOR) } })).status, 404);
  const s = await portal('POST', `/api/assinar/${d.id}`, { nome: 'Mãe Encarregada', assinatura: ASS }, { cookie: ckMae, headers: { 'X-Pessoa': String(MENOR) } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const g = D.get('SELECT assinante_nome, encarregado_nome FROM consent_docs WHERE id=?', d.id);
  assert.deepEqual([g.assinante_nome, g.encarregado_nome], ['Filho Menor', 'Mãe Encarregada']);
});

// ---------- anamnese preenchida pelo paciente ----------
const RESP = { fixos: { alergias: 'Penicilina', doencas: '', medicacao: 'Varfarina', observacoes: '', fumador: 'Sim', hipertensao: true, diabetes: false, cardiaco: false, anticoagulantes: true, hepatite: false, gravidez: false }, extra: {} };
test('anamnese no tablet da clínica: fica por validar e só depois de aceite muda a ficha', async () => {
  const bif = D.get("SELECT id FROM anamnese_perguntas WHERE texto='Bifosfonatos'").id;
  let f = await ok('GET', `consentimentos?paciente_id=${P2}`);
  assert.equal(f.avisos.anamnese.estado, 'em_falta'); assert.equal(f.avisos.anamnese.meses, 12);
  const d = await ok('POST', 'consentimentos', { paciente_id: P2, tipo: 'anamnese' }, 'rec');
  assert.ok(d.form.extra.some(p => p.id === bif) && d.form.sn.length === 6);
  assert.equal((await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS }, 'rec')).status, 400, 'sem respostas');
  assert.equal((await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS, respostas: { fixos: { ...RESP.fixos, diabetes: undefined } } }, 'rec')).status, 400, 'sim/não por responder');
  assert.equal((await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS, respostas: { ...RESP, extra: { [bif]: 'talvez' } } }, 'rec')).status, 400);
  const s = await ok('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Segredo', assinatura: ASS, respostas: { ...RESP, extra: { [bif]: 'sim' } } }, 'rec');
  assert.ok(s.texto.includes('Alergias (medicamentos, látex, anestésicos…): Penicilina') && s.texto.includes('Toma anticoagulantes: Sim') && s.texto.includes('Bifosfonatos: Sim'));
  f = await ok('GET', `consentimentos?paciente_id=${P2}`);
  assert.equal(f.avisos.por_validar, 1); assert.equal(f.avisos.anamnese.por_validar, d.id);
  assert.equal((await ok('GET', `pacientes/${P2}/resumo`)).anamnese.alergias, undefined, 'a ficha ainda não mudou');
  assert.equal((await api('POST', `consentimentos/${mod.assinado}/validar`, {})).status, 409, 'só anamneses');
  const v = await ok('POST', `consentimentos/${d.id}/validar`, { aceitar: true }, 'medB');
  assert.equal(v.validacao, 'aceite'); assert.equal(v.integro, true, 'validar não mexe no que foi assinado');
  const r = await ok('GET', `pacientes/${P2}/resumo`);
  assert.deepEqual([r.anamnese.alergias, r.anamnese.medicacao, r.anamnese.fumador, r.anamnese.anticoagulantes, r.anamnese.hipertensao, r.anamnese.diabetes], ['Penicilina', 'Varfarina', 'Sim', 1, 1, 0]);
  assert.ok(r.anamnese.atualizado_em); assert.deepEqual(r.alertas_extra, ['Bifosfonatos']);
  assert.equal((await api('POST', `consentimentos/${d.id}/validar`, { aceitar: true })).status, 409);
  assert.equal((await ok('GET', `consentimentos?paciente_id=${P2}`)).avisos.anamnese.estado, 'ok');
});

test('anamnese pela Área do paciente: aparece quando falta ou tem mais de N meses (configurável); rejeitada, a ficha não muda', async () => {
  // P2 está em dia: nada por preencher
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: ckP2 })).body.anamnese, null);
  assert.equal((await portal('POST', '/api/assinar/anamnese', { nome: 'Paciente Segredo', assinatura: ASS, respostas: RESP }, { cookie: ckP2 })).status, 409);
  // com 13 meses passa a pedir atualização; com o prazo em 24 meses, não
  D.run("UPDATE anamnese SET atualizado_em=agora('-13 months') WHERE paciente_id=?", P2);
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: ckP2 })).body.anamnese.motivo, 'antiga');
  assert.equal((await ok('GET', `consentimentos?paciente_id=${P2}`)).avisos.anamnese.estado, 'antiga');
  await ok('PUT', 'config', { anamnese_meses: '24' });
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: ckP2 })).body.anamnese, null);
  await ok('PUT', 'config', { anamnese_meses: '12' });
  // P1 nunca preencheu: preenche em casa
  const l = (await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).body;
  assert.equal(l.anamnese.motivo, 'em_falta'); assert.equal(l.anamnese.form.texto[0].k, 'alergias');
  assert.equal(JSON.stringify(l).includes('Penicilina'), false, 'o formulário não traz respostas de ninguém');
  assert.equal((await portal('POST', '/api/assinar/anamnese', { nome: 'Paciente Visível', assinatura: ASS, respostas: {} }, { cookie: ckP1 })).status, 400);
  const s = await portal('POST', '/api/assinar/anamnese', { nome: 'Paciente Visível', assinatura: ASS, respostas: { ...RESP, fixos: { ...RESP.fixos, alergias: 'Látex' } } }, { cookie: ckP1 });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).body.anamnese, null, 'enviado: não volta a pedir');
  assert.equal((await portal('POST', '/api/assinar/anamnese', { nome: 'Paciente Visível', assinatura: ASS, respostas: RESP }, { cookie: ckP1 })).status, 409);
  const f = await ok('GET', `consentimentos?paciente_id=${P1}`, undefined, 'medA');
  assert.equal(f.avisos.por_validar, 1);
  const v = await ok('POST', `consentimentos/${s.body.id}/validar`, { aceitar: false }, 'rec');
  assert.equal(v.validacao, 'rejeitada');
  assert.equal((await ok('GET', `pacientes/${P1}/resumo`)).anamnese.alergias, undefined);
  // pedido da clínica enviado para a Área do paciente: o paciente responde a esse pedido
  const ped = await ok('POST', 'consentimentos', { paciente_id: P1, tipo: 'anamnese', via: 'portal' }, 'rec');
  assert.ok((await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).body.por_assinar.some(d => d.id === ped.id));
  const s2 = await portal('POST', `/api/assinar/${ped.id}`, { nome: 'Paciente Visível', assinatura: ASS, respostas: RESP }, { cookie: ckP1 });
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  await ok('POST', `consentimentos/${ped.id}/validar`, {}, 'ass');
  assert.equal((await ok('GET', `pacientes/${P1}/resumo`)).anamnese.alergias, 'Penicilina');
});

// ---------- orçamento aceite com assinatura ----------
const orcamento = async (p, preco = 300) => (await ok('POST', 'orcamentos', { paciente_id: p, medico_id: MA, notas: 'Pagamento por fases.', linhas: [{ descricao: 'Coroa cerâmica', dente: '16', preco, iva_id: ISE }] })).id;
test('orçamento aceite com assinatura no tablet: guarda a versão exata e aceita o orçamento; se mudou entretanto, recusa', async () => {
  const o = await orcamento(P1);
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, orcamento_id: o }, 'rec');
  assert.equal(d.tipo, 'orcamento'); assert.ok(d.texto.includes('- Coroa cerâmica (dente 16): 300,00 €') && d.texto.includes('Total: 300,00 €') && d.texto.includes('Pagamento por fases.'));
  assert.equal((await api('POST', 'consentimentos', { paciente_id: P2, orcamento_id: o })).status, 400, 'orçamento de outro paciente');
  // o orçamento muda depois do pedido: a assinatura do texto antigo não vale
  await ok('PUT', `orcamentos/${o}`, { paciente_id: P1, medico_id: MA, linhas: [{ descricao: 'Coroa cerâmica', dente: '16', preco: 350, iva_id: ISE }] });
  const r = await api('POST', `consentimentos/${d.id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS }, 'rec');
  assert.equal(r.status, 409); assert.equal(r.body.codigo, 'orcamento_mudou');
  assert.equal((await ok('GET', `orcamentos/${o}`)).estado, 'aberto');
  const d2 = await ok('POST', 'consentimentos', { paciente_id: P1, orcamento_id: o }, 'rec');
  assert.equal(D.get('SELECT 1 FROM consent_docs WHERE id=?', d.id), undefined, 'o pedido antigo é substituído');
  const s = await ok('POST', `consentimentos/${d2.id}/assinar`, { nome: 'Paciente Visível', assinatura: ASS }, 'rec');
  assert.ok(s.texto.includes('350,00 €')); assert.equal(JSON.parse(s.dados).linhas[0].preco, 350); assert.equal(JSON.parse(s.dados).total, 350);
  assert.equal((await ok('GET', `orcamentos/${o}`)).estado, 'aceite');
  assert.equal((await ok('GET', `pacientes/${P1}/tratamentos`)).filter(t => t.orcamento_id === o && t.estado === 'planeado').length, 1, 'o plano de tratamento recebe os atos');
  assert.equal((await api('POST', 'consentimentos', { paciente_id: P1, orcamento_id: o })).status, 409, 'já aceite');
});

test('orçamento aceite pela Área do paciente', async () => {
  const o = await orcamento(P1, 120);
  const d = await ok('POST', 'consentimentos', { paciente_id: P1, orcamento_id: o, via: 'portal' }, 'medA');
  assert.equal((await portal('POST', `/api/assinar/${d.id}`, { nome: 'Paciente Segredo', assinatura: ASS }, { cookie: ckP2 })).status, 404);
  const s = await portal('POST', `/api/assinar/${d.id}`, { nome: 'Paciente Visível', assinatura: ASS }, { cookie: ckP1 });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await ok('GET', `orcamentos/${o}`)).estado, 'aceite');
  assert.ok((await ok('GET', `consentimentos/${d.id}`)).texto.includes('120,00 €'));
});

test('com a Área do paciente desligada as rotas de assinatura respondem 404', async () => {
  await ok('PUT', 'config', { portal_ativo: '0' });
  assert.equal((await portal('GET', '/api/assinar', undefined, { cookie: ckP1 })).status, 404);
  assert.equal((await api('POST', 'consentimentos', { paciente_id: P1, modelo_id: mod.branqueamento.id, via: 'portal' })).status, 409);
});
