'use strict';
// Dados de demonstração (DEMO=1): o que entra numa base nova, as regras que têm de cumprir e a faturação emitida pelo núcleo fiscal num segundo passo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB = JSON.stringify(path.join(__dirname, '..', 'db.js')), FISCAL = JSON.stringify(path.join(__dirname, '..', 'fiscal.js'));
const pastas = [];
const pasta = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-demo-')); pastas.push(d); return d; };
test.after(() => { for (const d of pastas) fs.rmSync(d, { recursive: true, force: true }); });
// corre `js` num processo próprio sobre a pasta de dados (cada execução é um arranque da aplicação); o que imprimir em JSON é o resultado
const corre = (dir, js, env = {}) => JSON.parse(execFileSync(process.execPath, ['-e', `const D = require(${DB}); const r = (() => { ${js} })(); D.db.close(); console.log(JSON.stringify(r ?? null));`],
  { env: { ...process.env, DATA_DIR: dir, ADMIN_PASSWORD: 'x', DEMO: '1', DATABASE_URL: '', MODO_REMOTO: '', ...env }, encoding: 'utf8' }).trim().split('\n').pop());
const n = (dir, sql) => corre(dir, `return D.get(${JSON.stringify('SELECT COUNT(*)::int c FROM ' + sql)}).c`);

const dir = pasta();
let instrucoes;
const LOTE = require('../demo-faturacao').LOTE;

test('base nova com DEMO=1: os 5 médicos e os 24 pacientes de sempre, e muito mais a seguir a eles', () => {
  instrucoes = corre(dir, 'return D.instrucoesArranque');
  const r = corre(dir, `return { medicos: D.all('SELECT id, nome FROM medicos ORDER BY id'), p: D.all('SELECT id, numero, nome FROM pacientes WHERE id IN (1, 2, 3, 22, 24) ORDER BY id'),
    total: D.get('SELECT COUNT(*)::int c FROM pacientes').c }`);
  assert.deepEqual(r.medicos.map(m => m.nome), ['Dra. Anacleta Vilarinho', 'Dr. Belarmino Taveira', 'Dra. Crisálida Montesinho', 'Dr. Deodato Quintanilha', 'Hig. Eufrásia Barbalho']);
  assert.deepEqual(r.p.map(p => `${p.id}/${p.numero} ${p.nome}`), ['1/1 Aldegundes Vilarelho', '2/2 Belchior Taboada', '3/3 Clotilde Sarmento-Vaz', '22/22 Zeferino Castelo-Branco', '24/24 Casimiro Noronha']);
  assert.ok(r.total >= 220 && r.total <= 270, `${r.total} pacientes`);
  for (const [t, min] of [['marcacoes', 1500], ['tratamentos', 900], ['notas_clinicas', 800], ['dentes_condicoes', 200], ['orcamentos', 35], ['proteses', 20], ['movimentos_stock', 800],
    ['contactos', 70], ['campanhas', 8], ['sms_historico', 400], ['documentos', 600], ['pagamentos', 500], ['cheques_dentista', 20], ['perio_exames', 25], ['anexos', 40],
    ['esterilizacao_ciclos', 120], ['encomendas', 8], ['autorizacoes', 12], ['avaliacoes', 50], ['tarefas', 12], ['logs', 400], ['users', 5]]) assert.ok(n(dir, t) >= min, `${t}: ${n(dir, t)} (mínimo ${min})`);
});

test('arranque a frio: o passo 1 (tudo menos a faturação) custa menos de 800 idas à base de dados (limite de 30 s num alojamento)', () => {
  assert.ok(instrucoes < 800, `${instrucoes} instruções no primeiro arranque`);
});

test('num alojamento a faturação faz-se aos lotes: o arranque faz um, cada pedido seguinte outro, sem repetir nada, e o progresso fica à vista', () => {
  const r = corre(pasta(), `const F = require(${JSON.stringify(path.join(__dirname, '..', 'demo-faturacao.js'))}), docs = () => D.get('SELECT COUNT(*)::int c FROM documentos').c;
    const marca = () => D.get("SELECT valor FROM config WHERE chave='demo_faturacao'").valor;
    const o = { passo1: D.instrucoesArranque, noArranque: D.db.instrucoes - D.instrucoesArranque, docs0: docs(), marca0: marca(), e0: F.estado(), lotes: [] };
    for (let g = 0; F.estado() && g < 200; g++) { const a = D.db.instrucoes, d = docs(); F.continuar(60000); o.lotes.push([D.db.instrucoes - a, docs() - d, F.estado()?.total ?? 0]); }
    const a = D.db.instrucoes; F.continuar(); o.depois = D.db.instrucoes - a;
    const FI = require(${FISCAL}); FI.arranque(); const v = FI.verificar({ completo: true });
    return { ...o, docs: docs(), marca: marca(), ok: v.ok, verificados: v.verificados, pacientes: D.get('SELECT COUNT(*)::int c FROM pacientes').c }`, { MODO_REMOTO: '1' });
  assert.ok(r.passo1 < 800, `${r.passo1} instruções no passo 1`);
  assert.ok(r.noArranque < 1000, `${r.noArranque} instruções de faturação no arranque`);
  assert.equal(r.marca0, 'pendente'); assert.ok(r.docs0 > 0 && r.docs0 <= LOTE + 1, `${r.docs0} documentos no arranque`);
  assert.ok(r.e0.feitos > 0 && r.e0.feitos < r.e0.total, JSON.stringify(r.e0));
  assert.ok(r.lotes.length >= 10 && r.lotes.every(l => l[1] <= LOTE + 1 && l[0] < 1000), JSON.stringify(r.lotes.slice(0, 3)));
  assert.equal(new Set(r.lotes.slice(0, -1).map(l => l[2])).size, 1, 'o plano é o mesmo em todos os lotes');
  assert.equal(r.marca, 'feita'); assert.equal(r.depois, 0, 'acabado, não custa nada');
  assert.equal(r.ok, true); assert.equal(r.verificados, r.docs);
  assert.equal(r.docs, n(dir, 'documentos'), 'os mesmos documentos que numa instalação local');
});

test('pessoas que não existem: sem NIF, telemóveis 90000xxxx, e-mails em example.com, Vila Nova de Gaia, data de nascimento nas fichas novas', () => {
  assert.equal(n(dir, "pacientes WHERE nif IS NOT NULL AND nif <> ''"), 0);
  assert.equal(n(dir, "pacientes WHERE telemovel IS NOT NULL AND telemovel !~ '^90000[0-9]{4}$'"), 0);
  assert.equal(n(dir, "contactos WHERE telemovel IS NOT NULL AND telemovel !~ '^90000[0-9]{4}$'"), 0);
  assert.equal(n(dir, "pacientes WHERE email IS NOT NULL AND email NOT LIKE '%@example.com'"), 0);
  assert.equal(n(dir, "contactos WHERE email IS NOT NULL AND email NOT LIKE '%@example.com'"), 0);
  assert.equal(n(dir, "sms_historico WHERE telefone !~ '^90000[0-9]{4}$' AND telefone NOT LIKE '%@example.com'"), 0);
  assert.equal(n(dir, "pacientes WHERE id > 35 AND (data_nasc IS NULL OR localidade <> 'Vila Nova de Gaia')"), 0);
  assert.equal(n(dir, 'pacientes p WHERE EXISTS (SELECT 1 FROM pacientes q WHERE q.id < p.id AND q.nome = p.nome)'), 0, 'nomes repetidos');
  assert.equal(n(dir, 'pacientes p WHERE EXISTS (SELECT 1 FROM pacientes q WHERE q.id < p.id AND q.telemovel = p.telemovel)'), 0, 'telemóveis repetidos');
  assert.ok(n(dir, 'pacientes WHERE id > 35 AND email IS NULL') >= 5, 'alguns sem e-mail');
  assert.ok(n(dir, 'pacientes WHERE id > 35 AND entidade_id > 1') >= 8, 'alguns com seguro');
  assert.ok(n(dir, 'pacientes WHERE agregado_id IS NOT NULL AND responsavel_id IS NOT NULL') >= 4, 'menores ligados ao encarregado');
  assert.ok(n(dir, "pacientes WHERE data_nasc > to_char(now() - interval '14 years', 'YYYY-MM-DD')") >= 6, 'crianças');
  assert.ok(n(dir, "pacientes WHERE data_nasc < to_char(now() - interval '70 years', 'YYYY-MM-DD')") >= 6, 'idosos');
});

test('agenda: sem sobreposições no mesmo médico ou gabinete, sem domingos nem feriados, histórico de seis meses e as três semanas seguintes', () => {
  const ativa = "estado_id NOT IN (SELECT id FROM estados WHERE categoria IN ('INATIVAS','FALTAS'))";
  for (const col of ['medico_id', 'gabinete_id']) {
    assert.equal(n(dir, `marcacoes a JOIN marcacoes b ON a.id < b.id AND a.${col} = b.${col} AND a.inicio < b.fim AND a.fim > b.inicio WHERE a.${ativa} AND b.${ativa}`), 0, `sobreposições por ${col}`);
  }
  assert.equal(n(dir, 'marcacoes WHERE EXTRACT(dow FROM substr(inicio, 1, 10)::date) = 0'), 0, 'domingos');
  assert.equal(n(dir, 'marcacoes m JOIN feriados f ON f.fixo = 1 AND f.ativo = 1 AND substr(m.inicio, 6, 5) = f.data'), 0, 'feriados');
  assert.equal(n(dir, 'marcacoes WHERE fim <= inicio OR substr(inicio, 12) < \'08:30\' OR substr(fim, 12) > \'20:00\''), 0, 'fora do horário');
  assert.ok(n(dir, "marcacoes WHERE inicio < to_char(now() - interval '150 days', 'YYYY-MM-DD')") >= 100, 'histórico de seis meses');
  assert.ok(n(dir, "marcacoes m JOIN estados e ON e.id = m.estado_id WHERE e.categoria = 'FALTAS'") >= 10, 'faltas');
  assert.ok(n(dir, "marcacoes m JOIN estados e ON e.id = m.estado_id WHERE e.categoria = 'INATIVAS'") >= 10, 'desmarcações');
  const futuros = corre(dir, `return D.all("SELECT substr(inicio, 1, 10) d, COUNT(*)::int c FROM marcacoes WHERE inicio > to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD') || 'U' GROUP BY 1 ORDER BY 1")`);
  assert.ok(futuros.length >= 15, `${futuros.length} dias futuros com marcações`);
  assert.ok(futuros.slice(0, 5).every(f => f.c >= 5), 'os próximos dias têm a agenda composta: ' + JSON.stringify(futuros.slice(0, 5)));
  for (const e of ['Marcada', 'Confirmada', 'A Confirmar']) assert.ok(n(dir, `marcacoes m JOIN estados e ON e.id = m.estado_id WHERE e.nome = '${e}'`) >= 10, e);
  // os casos que o Comercial mostra continuam como estavam: o paciente 22 (cheque-dentista a caducar) sem consulta marcada
  assert.equal(n(dir, "marcacoes WHERE paciente_id = 22 AND inicio > to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD') || 'U'"), 0);
});

test('stocks: os alertas da demonstração (cinco artigos abaixo do mínimo, lotes a caducar e um caducado) e nenhuma existência negativa', () => {
  const sinal = "CASE WHEN tipo = 'saida' THEN -qtd ELSE qtd END";
  const r = corre(dir, `return D.all("SELECT p.codigo, p.stock_min, COALESCE((SELECT SUM(${sinal}) FROM movimentos_stock m WHERE m.produto_id = p.id), 0) qtd FROM produtos p ORDER BY p.id")`);
  assert.deepEqual(r.filter(p => p.qtd < p.stock_min).map(p => p.codigo), ['COMP-A2', 'GUTA', 'LUV-S', 'HIPO', 'BOLS']);
  assert.equal(r.filter(p => p.qtd < 0).length, 0);
  assert.equal(n(dir, `(SELECT produto_id, lote, validade FROM movimentos_stock GROUP BY 1, 2, 3 HAVING SUM(${sinal}) > 0 AND validade <= to_char(now() + interval '60 days', 'YYYY-MM-DD')) x`), 5);
});

test('faturação: emitida pelo núcleo fiscal, em preparação, com a cadeia e a numeração válidas; saldos em dívida e vários meios de pagamento', () => {
  const v = corre(dir, `const F = require(${FISCAL}); F.arranque(); return F.verificar({ completo: true })`);
  assert.equal(v.ok, true, JSON.stringify(v.problemas)); assert.equal(v.verificados, n(dir, 'documentos'));
  assert.equal(n(dir, "documentos WHERE ambiente <> 'preparacao' OR legado <> 0 OR serie_id IS NULL OR system_entry_date IS NULL OR (tipo <> 'RG' AND hash IS NULL)"), 0);
  assert.equal(n(dir, "series_fiscais WHERE ambiente <> 'preparacao' OR identificador !~ '^P[0-9]{4}$'"), 0, 'só séries P de preparação');
  assert.equal(n(dir, "documentos WHERE cliente_nif <> '999999990'"), 0, 'tudo a consumidor final: não se inventam NIF');
  assert.equal(n(dir, 'documentos d JOIN documentos a ON a.serie_id = d.serie_id AND a.seq = d.seq - 1 WHERE a.data > d.data'), 0, 'datas por ordem em cada série');
  assert.equal(n(dir, "documentos WHERE data > to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD')"), 0);
  const tipos = corre(dir, 'return Object.fromEntries(D.all("SELECT tipo || CASE WHEN estado = \'anulado\' THEN \'*\' ELSE \'\' END t, COUNT(*)::int c FROM documentos GROUP BY 1").map(r => [r.t, r.c]))');
  assert.ok(tipos.FR >= 400 && tipos.FT >= 30 && tipos.RG >= 15 && tipos.NC >= 5 && tipos['FR*'] >= 3 && tipos.OR >= 20, JSON.stringify(tipos));
  assert.ok(n(dir, '(SELECT substr(data, 1, 7) FROM documentos GROUP BY 1) m') >= 6, 'seis meses com documentos');
  assert.ok(n(dir, "(SELECT metodo FROM pagamentos WHERE estado = 'ativo' GROUP BY 1) m") >= 4, 'vários meios de pagamento');
  const SALDO = "SUM(CASE WHEN d.tipo = 'NC' THEN -d.total WHEN d.tipo IN ('FT','FR') THEN d.total ELSE 0 END) - COALESCE((SELECT SUM(valor) FROM pagamentos g WHERE g.paciente_id = d.paciente_id AND g.estado = 'ativo'), 0)";
  const devedores = corre(dir, `return D.all("SELECT d.paciente_id, ${SALDO} saldo FROM documentos d WHERE d.estado = 'emitido' GROUP BY 1 HAVING ABS(${SALDO}) > 0.004")`);
  assert.ok(devedores.filter(d => d.saldo > 0).length >= 15 && devedores.some(d => d.saldo < 0), 'saldos em dívida e alguns a favor do paciente: ' + JSON.stringify(devedores));
  // como na cobrança da aplicação: os atos faturados ficam ligados ao documento
  assert.equal(n(dir, "documento_linhas l JOIN documentos d ON d.id = l.documento_id AND d.estado = 'emitido' AND d.tipo IN ('FT','FR') JOIN tratamentos t ON t.id = l.tratamento_id WHERE t.documento_id IS DISTINCT FROM d.id"), 0);
});

test('reabrir a base não repete nada (nem pacientes, nem marcações, nem documentos)', () => {
  const antes = ['pacientes', 'marcacoes', 'documentos', 'pagamentos', 'series_fiscais'].map(t => n(dir, t));
  assert.equal(corre(dir, `return D.get("SELECT valor FROM config WHERE chave='demo_faturacao'").valor`), 'feita');
  assert.deepEqual(['pacientes', 'marcacoes', 'documentos', 'pagamentos', 'series_fiscais'].map(t => n(dir, t)), antes);
});

test('os mesmos dados em duas bases criadas no mesmo dia (gerador com semente fixa)', () => {
  const d2 = pasta(), impressao = d => corre(d, `return require('node:crypto').createHash('sha1').update(JSON.stringify([
    D.all('SELECT id, nome, data_nasc, telemovel, email, medico_id, entidade_id FROM pacientes ORDER BY id'),
    D.all("SELECT paciente_id, medico_id, gabinete_id, servico_id, inicio, fim FROM marcacoes WHERE inicio < to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD') ORDER BY id"),
    D.all("SELECT paciente_id, servico_id, dente, data, preco FROM tratamentos WHERE data < to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD') ORDER BY id"),
    D.all("SELECT tipo, numero, data, total, paciente_id FROM documentos WHERE data < to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD') ORDER BY id")])).digest('hex')`);
  assert.equal(impressao(d2), impressao(dir));
});

test('a faturação de demonstração só entra numa base acabada de semear por esta versão; um erro nela não impede o arranque', () => {
  // base de demonstração anterior a esta versão: sem a marca, sem documentos → fica como está
  const antiga = pasta();
  corre(antiga, 'return 1', { DEMO: '' });
  corre(antiga, `D.run("INSERT INTO config VALUES ('demo','1') ON CONFLICT(chave) DO UPDATE SET valor='1'"); D.run("INSERT INTO medicos (nome) VALUES ('M')"); D.run("INSERT INTO pacientes (nome) VALUES ('P')")`, { DEMO: '' });
  assert.equal(corre(antiga, 'return D.get("SELECT COUNT(*)::int c FROM documentos").c'), 0);
  assert.equal(corre(antiga, `return D.get("SELECT valor FROM config WHERE chave='demo_faturacao'") ?? null`), null);
  // marca pendente numa base que entretanto já tem documentos: não se mistura nada com eles
  const comDocs = pasta();
  corre(comDocs, 'return 1');
  const docs = n(comDocs, 'documentos');
  corre(comDocs, `D.run("UPDATE config SET valor='pendente' WHERE chave='demo_faturacao'"); D.run("DELETE FROM config WHERE chave='demo_faturacao_passo'")`, { DEMO: '' });
  assert.equal(n(comDocs, 'documentos'), docs);
  assert.equal(corre(comDocs, `return D.get("SELECT valor FROM config WHERE chave='demo_faturacao'").valor`), 'ignorada');
  // erro a meio (emissão bloqueada): nada fica gravado, o arranque continua e não se volta a tentar a cada arranque
  const falha = pasta();
  corre(falha, 'return 1', { DEMO: '' });
  corre(falha, `D.run("INSERT INTO config VALUES ('demo_faturacao','pendente'), ('fiscal_bloqueio','1')"); D.run("INSERT INTO medicos (nome) VALUES ('M')"); const p = D.run("INSERT INTO pacientes (nome) VALUES ('P')").lastInsertRowid;
    const m = D.run("INSERT INTO marcacoes (paciente_id, medico_id, inicio, fim) VALUES (?, 1, '2020-01-02T09:00', '2020-01-02T09:30')", p).lastInsertRowid;
    for (let i = 0; i < 40; i++) D.run("INSERT INTO tratamentos (paciente_id, medico_id, servico_id, descricao, estado, data, preco, marcacao_id) VALUES (?, 1, 1, 'Consulta', 'realizado', '2020-01-02', 30, ?)", p, m)`, { DEMO: '' });
  const r = corre(falha, `return { docs: D.get('SELECT COUNT(*)::int c FROM documentos').c, marca: D.get("SELECT valor FROM config WHERE chave='demo_faturacao'").valor, series: D.get('SELECT COUNT(*)::int c FROM series_fiscais').c }`);
  assert.deepEqual(r, { docs: 0, marca: 'falhou', series: 0 });
});
