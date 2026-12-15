'use strict';
// Quantas idas à base de dados custa cada um dos pedidos mais usados (com o Neon, cada uma é uma ida à rede: 2 a 5 ms na mesma região).
//   node scripts/medir-queries.js            (Postgres embutido, numa pasta temporária com os dados de demonstração)
//   DATABASE_URL=… node scripts/medir-queries.js   (a base indicada, que deve estar vazia ou ser de demonstração: o script cria registos)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-medir-'));
Object.assign(process.env, { DATA_DIR: dir, DEMO: '1', ADMIN_PASSWORD: 'medir-queries', DB_CONTAR: '1' });
const { server } = require('../server');
const D = require('../db');

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  let cookie = '';
  const linhas = [];
  async function pedir(metodo, caminho, corpo, nome) {
    const t0 = performance.now();
    const r = await fetch(base + caminho, { method: metodo, headers: { cookie, ...(corpo && { 'content-type': 'application/json' }) }, body: corpo && JSON.stringify(corpo) });
    const txt = await r.text(); let json; try { json = JSON.parse(txt); } catch { /* HTML */ }
    if (r.status !== 200) throw new Error(`${metodo} ${caminho}: ${r.status} ${txt.slice(0, 200)}`);
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    if (nome) linhas.push([nome, Number(r.headers.get('x-db-queries')), Math.round(performance.now() - t0)]);
    return json ?? txt;
  }
  const hoje = new Date().toLocaleDateString('sv'), d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const seg = d.toLocaleDateString('sv'); d.setDate(d.getDate() + 6); const dom = d.toLocaleDateString('sv');
  await pedir('POST', 'login', { login: 'admin', password: 'medir-queries' }, 'POST login');
  await pedir('GET', 'me', null, 'GET me');
  await pedir('GET', 'lookups', null, 'GET lookups');
  await pedir('GET', 'dashboard', null, 'GET dashboard');
  await pedir('GET', `agenda?de=${hoje}&ate=${hoje}`, null, 'GET agenda (dia)');
  await pedir('GET', `agenda?de=${seg}&ate=${dom}`, null, 'GET agenda (semana)');
  await pedir('GET', `bloqueios?de=${seg}&ate=${dom}`, null, 'GET bloqueios (semana)');
  await pedir('GET', 'pacientes?q=maria', null, 'GET pacientes?q=');
  for (const c of ['resumo', 'tratamentos', 'notas', 'anamnese-extra', 'marcacoes', 'contacorrente', 'perio', 'em-aberto']) await pedir('GET', `pacientes/1/${c}`, null, `GET pacientes/1/${c}`);
  for (let i = 0; i < 30; i++) await pedir('POST', 'documentos', { tipo: 'FR', paciente_id: 1 + i % 12, linhas: [{ descricao: 'Consulta', preco: 40, iva: 0 }], pagamentos: [{ metodo: 'Numerário', valor: 40 }] });
  const doc = await pedir('POST', 'documentos', { tipo: 'FR', paciente_id: 2, linhas: [{ descricao: 'Consulta', preco: 40, iva: 0 }, { descricao: 'Destartarização', preco: 50, iva: 0 }], pagamentos: [{ metodo: 'Numerário', valor: 90 }] }, 'POST documentos (FR, 2 linhas)');
  // uma consulta de hoje com dois atos feitos, cobrada com dois pagamentos
  const mid = (await pedir('POST', 'marcacoes', { paciente_id: 3, medico_id: 1, inicio: `${hoje}T07:00`, fim: `${hoje}T07:20`, forcar: true }, 'POST marcacoes')).id;
  for (const preco of [50, 35]) await pedir('POST', 't/tratamentos', { paciente_id: 3, medico_id: 1, servico_id: 1, descricao: 'Ato ' + preco, preco, iva: 0, estado: 'realizado', data: hoje, marcacao_id: mid }, preco === 50 && 'POST t/tratamentos');
  await pedir('GET', `consultas/${mid}/cobranca`, null, 'GET consultas/:id/cobranca');
  const cob = await pedir('POST', `consultas/${mid}/cobrar`, { pagamentos: [{ mecanismo: 'NU', valor: 20 }, { mecanismo: 'MB', valor: 65 }] }, 'POST consultas/:id/cobrar (2 atos, 2 pagamentos)');
  await pedir('GET', 'documentos', null, 'GET documentos (lista, 32)');
  await pedir('GET', `documentos/${doc.id ?? cob.documento_id}/html`, null, 'GET documentos/:id/html');
  await pedir('GET', 'cobranca/pendentes', null, 'GET cobranca/pendentes');
  await pedir('GET', `estatisticas?de=${hoje.slice(0, 8)}01&ate=${hoje}`, null, 'GET estatisticas (mês)');
  await pedir('GET', `saft/verificar?ano=${hoje.slice(0, 4)}&mes=${Number(hoje.slice(5, 7))}`, null, 'GET saft/verificar (mês, 32 docs)');
  await pedir('POST', 'fiscal/verificar', {}, 'POST fiscal/verificar (32 docs)');
  const w = Math.max(...linhas.map(l => l[0].length));
  console.log(`\n${'pedido'.padEnd(w)}  queries     ms`);
  for (const [n, q, ms] of linhas) console.log(`${n.padEnd(w)}  ${String(q).padStart(7)}  ${String(ms).padStart(5)}`);
  if (process.env.MEDIR_JSON) fs.writeFileSync(process.env.MEDIR_JSON, JSON.stringify(Object.fromEntries(linhas.map(l => [l[0], l[1]]))));
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => { server.close(); try { D.db.close(); } catch { /* já fechada */ } fs.rmSync(dir, { recursive: true, force: true }); });
