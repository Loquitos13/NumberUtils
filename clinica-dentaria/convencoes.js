'use strict';
// Convenções e seguradoras (frente ENTIDADES, ronda 4): tabela de preços por entidade, a repartição de cada ato entre o paciente e a entidade,
// pedidos de autorização e os valores a receber de cada entidade.
// Aqui NÃO há documentos fiscais: a fatura à entidade continua a ser a de sempre (cobranca.js, «A faturar a entidades»). O que esta lista faz é
// dizer à clínica o que tem de submeter no portal de cada entidade e deixar marcar, à mão, o que já foi faturado e recebido.
// O preço do ato (tratamentos.preco, desconto_pct) continua a ser o preço do ato; o que cabe a cada parte fica em colunas próprias
// (conv_entidade_id, conv_codigo, parte_entidade, parte_paciente).
const D = require('./db');
const { all, get, run, tx } = D;

const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status, codigo });
const r2 = n => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
const p2 = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const dataOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
const txt = (v, max = 300) => String(v ?? '').trim().slice(0, max) || null;
const numero = v => { const n = Number(String(v ?? '').replace(/\s|€|%/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const gere = u => ['admin', 'rececao'].includes(u.perfil);
const soAdmin = u => { if (u.perfil !== 'admin') throw erro(403, 'Apenas administradores podem alterar as tabelas das convenções'); };
const soGestao = u => { if (!gere(u)) throw erro(403, 'Só a receção e os administradores veem os valores a receber das entidades'); };

const TIPOS = { seguradora: 'Seguradora', subsistema: 'Subsistema de saúde', plano: 'Plano de saúde', outro: 'Outra entidade' };
const ESTADOS_AUT = { por_pedir: 'Por pedir', pedida: 'Pedida', aprovada: 'Aprovada', recusada: 'Recusada' };
const ESTADOS_REC = { por_faturar: 'Por faturar', faturado: 'Faturado', recebido: 'Recebido' };

// ---------- tabela de preços ----------
// o que cabe a cada parte num valor (o total da linha do ato): em percentagem, ou um valor fixo que nunca passa do valor do ato
function partes(regra, valor) {
  const v = r2(valor);
  const e = regra.modo === 'pct' ? r2(v * Number(regra.parte_entidade) / 100) : Math.min(v, r2(regra.parte_entidade));
  return { parte_entidade: Math.max(0, e), parte_paciente: r2(v - Math.max(0, e)) };
}
const vistaRegra = r => ({ ...r, ...(({ parte_entidade, parte_paciente }) => ({ entidade_eur: parte_entidade, paciente_eur: parte_paciente }))(partes(r, r.preco)) });
const regraDe = (eid, sid) => eid && sid ? get('SELECT * FROM convencao_precos WHERE entidade_id=? AND servico_id=?', eid, sid) : null;
const tabela = eid => all(`SELECT c.*, s.codigo servico_codigo, s.nome servico_nome, s.preco preco_clinica FROM convencao_precos c JOIN servicos s ON s.id=c.servico_id
  WHERE c.entidade_id=? ORDER BY s.codigo, s.nome`, eid).map(vistaRegra);

function entidadeDe(id) {
  const e = get('SELECT * FROM entidades WHERE id=?', id);
  if (!e) throw erro(404, 'Entidade não encontrada');
  return e;
}
// uma linha da tabela, validada (vem do formulário ou do CSV)
function linhaValida(l, sid) {
  const preco = numero(l.preco), modo = /^(pct|percentagem|%)$/i.test(String(l.modo ?? '').trim()) ? 'pct' : 'valor';
  if (!(preco >= 0 && preco <= 100000)) throw erro(400, 'Preço convencionado inválido');
  let pe = l.parte_entidade === '' || l.parte_entidade == null ? NaN : numero(l.parte_entidade);
  // só veio a parte do paciente: a da entidade é o resto
  if (Number.isNaN(pe) && l.parte_paciente !== '' && l.parte_paciente != null) { const pp = numero(l.parte_paciente); if (!Number.isNaN(pp)) pe = modo === 'pct' ? 100 - pp : r2(preco - pp); }
  if (Number.isNaN(pe)) pe = 0;
  if (modo === 'pct' ? !(pe >= 0 && pe <= 100) : !(pe >= 0 && pe <= preco + 0.004)) throw erro(400, modo === 'pct' ? 'A percentagem da entidade tem de estar entre 0 e 100' : 'A parte da entidade não pode passar do preço convencionado');
  return { servico_id: sid, preco: r2(preco), modo, parte_entidade: r2(pe), codigo: txt(l.codigo, 40), autorizacao: /^(1|true|sim|s|x)$/i.test(String(l.autorizacao ?? '').trim()) ? 1 : 0 };
}
const gravarLinha = (eid, l) => run(`INSERT INTO convencao_precos (entidade_id, servico_id, preco, modo, parte_entidade, codigo, autorizacao) VALUES (?,?,?,?,?,?,?)
  ON CONFLICT (entidade_id, servico_id) DO UPDATE SET preco=excluded.preco, modo=excluded.modo, parte_entidade=excluded.parte_entidade, codigo=excluded.codigo, autorizacao=excluded.autorizacao`,
eid, l.servico_id, l.preco, l.modo, l.parte_entidade, l.codigo, l.autorizacao);

// PUT convencoes/:id/precos { linhas: [{ servico_id, preco, modo, parte_entidade, codigo, autorizacao }], remover: [servico_id] }
function guardarPrecos(eid, body, user) {
  soAdmin(user); entidadeDe(eid);
  const linhas = Array.isArray(body.linhas) ? body.linhas : [], remover = Array.isArray(body.remover) ? body.remover : [];
  if (linhas.length > 2000) throw erro(413, 'Demasiadas linhas de uma vez');
  tx(() => {
    for (const l of linhas) {
      const sid = Number(l.servico_id);
      if (!get('SELECT 1 FROM servicos WHERE id=?', sid)) throw erro(400, 'Tratamento desconhecido na tabela');
      gravarLinha(eid, linhaValida(l, sid));
    }
    for (const sid of remover) run('DELETE FROM convencao_precos WHERE entidade_id=? AND servico_id=?', eid, Number(sid));
    D.log(user.id, 'tabela de convenção', `entidade=${eid} linhas=${linhas.length} removidas=${remover.length}`);
  });
  return { entidade: entidadeDe(eid), precos: tabela(eid) };
}
// POST convencoes/:id/importar { linhas: [{ codigo, tratamento, preco, modo, parte_entidade, parte_paciente, codigo_ato, autorizacao }], substituir }
// Cada linha procura o tratamento pelo código da clínica e, sem ele, pelo nome exato. As que não se reconhecem ficam de fora e são devolvidas, com o motivo.
function importar(eid, body, user) {
  soAdmin(user); entidadeDe(eid);
  const linhas = Array.isArray(body.linhas) ? body.linhas : [];
  if (!linhas.length) throw erro(400, 'O ficheiro não tem linhas');
  if (linhas.length > 2000) throw erro(413, 'O ficheiro tem mais de 2000 linhas');
  const svs = all('SELECT id, codigo, nome FROM servicos'), chave = s => String(s ?? '').trim().toLowerCase();
  const porCod = new Map(svs.filter(s => s.codigo).map(s => [chave(s.codigo), s.id])), porNome = new Map(svs.map(s => [chave(s.nome), s.id]));
  const boas = [], rejeitadas = [];
  linhas.forEach((l, i) => {
    const sid = porCod.get(chave(l.codigo)) || porNome.get(chave(l.tratamento));
    try {
      if (!sid) throw erro(400, 'Tratamento não encontrado na tabela da clínica (código ou nome)');
      boas.push(linhaValida({ ...l, codigo: l.codigo_ato }, sid)); // no ficheiro, «codigo» é o do tratamento na clínica; o da entidade vem em «codigo_ato»
    } catch (e) { rejeitadas.push({ linha: i + 2, tratamento: txt(l.tratamento || l.codigo, 80), motivo: e.message }); }
  });
  if (body.simular) return { importadas: boas.length, rejeitadas, simulacao: true };
  tx(() => {
    if (body.substituir) run('DELETE FROM convencao_precos WHERE entidade_id=?', eid);
    for (const l of boas) gravarLinha(eid, l);
    D.log(user.id, 'importar tabela de convenção', `entidade=${eid} linhas=${boas.length} rejeitadas=${rejeitadas.length}`);
  });
  return { importadas: boas.length, rejeitadas, precos: tabela(eid) };
}

// ---------- aplicação ao paciente ----------
// a convenção do paciente numa data: a entidade da ficha, ativa, com o seguro dentro da validade
function convencaoDoPaciente(pid, data = hoje()) {
  const p = get(`SELECT p.entidade_id, p.num_beneficiario, p.seguro_validade, e.nome, e.ativo, e.desconto_pct FROM pacientes p JOIN entidades e ON e.id=p.entidade_id WHERE p.id=?`, pid);
  if (!p) return null;
  const caducado = !!p.seguro_validade && p.seguro_validade < String(data).slice(0, 10);
  return { entidade_id: p.entidade_id, nome: p.nome, num_beneficiario: p.num_beneficiario, validade: p.seguro_validade, desconto_pct: p.desconto_pct || 0,
    valida: !!p.ativo && !caducado, motivo: !p.ativo ? 'entidade desativada' : caducado ? 'seguro fora da validade' : '' };
}
// GET convencoes/preco?paciente_id= → o que a interface precisa para propor o preço: { entidade, valida, precos: { servico_id: { preco, entidade_eur, paciente_eur, codigo, autorizacao } } }
function precosDoPaciente(pid) {
  const c = convencaoDoPaciente(pid);
  if (!c) return { entidade: null, precos: {} };
  const precos = {};
  if (c.valida) for (const r of tabela(c.entidade_id)) precos[r.servico_id] = { preco: r.preco, entidade_eur: r.entidade_eur, paciente_eur: r.paciente_eur, codigo: r.codigo, autorizacao: r.autorizacao, modo: r.modo, parte_entidade: r.parte_entidade };
  return { entidade: { id: c.entidade_id, nome: c.nome, num_beneficiario: c.num_beneficiario, validade: c.validade }, valida: c.valida, motivo: c.motivo, precos };
}
const totalLinha = l => r2(r2((Number(l.qtd ?? 1) || 0) * (Number(l.preco) || 0) * (1 - (Number(l.desconto_pct) || 0) / 100)) * (1 + (Number(l.iva) || 0) / 100));

// Costura do CRUD de tratamentos (server.js), ANTES de inserir: `o` é o registo a gravar. Se o paciente tem entidade com este ato na tabela,
// o preço proposto é o convencionado (quando quem regista não escreveu outro: vem vazio, o preço de tabela da clínica ou já o convencionado),
// sem o desconto geral da entidade, e fica guardado o que cabe a cada parte. Devolve o que há a fazer DEPOIS de inserir (a autorização por pedir).
function aoCriarAto(o) {
  if (!o || !o.paciente_id || !o.servico_id) return null;
  const c = convencaoDoPaciente(o.paciente_id, o.data || hoje());
  if (!c || !c.valida) return null;
  const regra = regraDe(c.entidade_id, o.servico_id);
  if (!regra) return null;
  const sv = get('SELECT preco FROM servicos WHERE id=?', o.servico_id);
  const preco = o.preco == null ? null : Number(o.preco), desc = Number(o.desconto_pct) || 0;
  const porOmissao = (preco == null || Math.abs(preco - (sv?.preco || 0)) < 0.005 || Math.abs(preco - regra.preco) < 0.005) && (desc === 0 || Math.abs(desc - c.desconto_pct) < 0.005);
  if (porOmissao) { o.preco = regra.preco; o.desconto_pct = 0; }
  Object.assign(o, partes(regra, totalLinha(o)), { conv_entidade_id: c.entidade_id, conv_codigo: regra.codigo });
  o.conv_estado = o.parte_entidade > 0 ? 'por_faturar' : null;
  return (tid, user) => { if (regra.autorizacao) pedirPorOmissao({ paciente_id: o.paciente_id, entidade_id: c.entidade_id, tratamento_id: tid, descricao: o.descricao, valor: o.parte_entidade }, user); };
}
// DEPOIS de alterar um ato com convenção: o preço pode ter mudado à mão, a repartição acompanha-o (enquanto a parte da entidade estiver por faturar)
function aoAlterarAto(tid) {
  const t = get('SELECT * FROM tratamentos WHERE id=?', tid);
  if (!t || !t.conv_entidade_id || (t.conv_estado && t.conv_estado !== 'por_faturar')) return;
  const regra = regraDe(t.conv_entidade_id, t.servico_id);
  if (!regra) return;
  const p = partes(regra, totalLinha(t));
  if (p.parte_entidade !== t.parte_entidade || p.parte_paciente !== t.parte_paciente)
    run('UPDATE tratamentos SET parte_entidade=?, parte_paciente=?, conv_estado=? WHERE id=?', p.parte_entidade, p.parte_paciente, p.parte_entidade > 0 ? 'por_faturar' : null, tid);
}
// Costura dos orçamentos (guardar, aceitar): reparte cada linha e os atos planeados que o orçamento criou, e deixa por pedir a autorização das linhas que a exigem.
// Recebe e devolve o orçamento completo (com as partes nas linhas).
function orcamento(o, user) {
  if (!o || !o.id) return o;
  const c = convencaoDoPaciente(o.paciente_id, o.data || hoje());
  const exigem = [];
  tx(() => {
    for (const l of o.linhas || []) {
      const regra = c && c.valida ? regraDe(c.entidade_id, l.servico_id) : null;
      const p = regra ? partes(regra, totalLinha(l)) : { parte_entidade: null, parte_paciente: null };
      const eid = regra ? c.entidade_id : null;
      if (l.parte_entidade !== p.parte_entidade || l.parte_paciente !== p.parte_paciente || (l.conv_entidade_id || null) !== eid)
        run('UPDATE orcamento_linhas SET conv_entidade_id=?, parte_entidade=?, parte_paciente=? WHERE id=?', eid, p.parte_entidade, p.parte_paciente, l.id);
      Object.assign(l, p, { conv_entidade_id: eid });
      if (regra?.autorizacao) exigem.push(l);
    }
    // os atos que o orçamento aceite pôs no plano
    if (c && c.valida) for (const t of all('SELECT * FROM tratamentos WHERE orcamento_id=? AND conv_entidade_id IS NULL AND documento_id IS NULL', o.id)) {
      const regra = regraDe(c.entidade_id, t.servico_id);
      if (!regra) continue;
      const p = partes(regra, totalLinha(t));
      run('UPDATE tratamentos SET conv_entidade_id=?, conv_codigo=?, parte_entidade=?, parte_paciente=?, conv_estado=? WHERE id=?', c.entidade_id, regra.codigo, p.parte_entidade, p.parte_paciente, p.parte_entidade > 0 ? 'por_faturar' : null, t.id);
    }
    if (exigem.length && o.estado === 'aberto') pedirPorOmissao({ paciente_id: o.paciente_id, entidade_id: c.entidade_id, orcamento_id: o.id,
      descricao: exigem.map(l => l.descricao).join('; ').slice(0, 300), valor: r2(exigem.reduce((s, l) => s + (l.parte_entidade || 0), 0)) }, user);
  });
  o.convencao = c && c.valida && (o.linhas || []).some(l => l.conv_entidade_id) ? { entidade_id: c.entidade_id, nome: c.nome,
    entidade: r2(o.linhas.reduce((s, l) => s + (l.parte_entidade || 0), 0)), paciente: r2(o.linhas.reduce((s, l) => s + (l.conv_entidade_id ? l.parte_paciente || 0 : totalLinha(l)), 0)) } : null;
  return o;
}

// ---------- autorizações ----------
const SQL_AUT = `SELECT a.*, p.nome paciente_nome, p.numero paciente_numero, p.num_beneficiario, e.nome entidade_nome, o.numero orcamento_numero, t.dente, t.estado ato_estado, u.nome criado_por_nome
  FROM autorizacoes a JOIN pacientes p ON p.id=a.paciente_id LEFT JOIN entidades e ON e.id=a.entidade_id LEFT JOIN orcamentos o ON o.id=a.orcamento_id
  LEFT JOIN tratamentos t ON t.id=a.tratamento_id LEFT JOIN users u ON u.id=a.criado_por`;
// só as que ainda dizem respeito a alguma coisa: o ato planeado que foi apagado, ou o rascunho de orçamento eliminado, levam o pedido com eles
const VIVA = '(a.tratamento_id IS NULL OR t.id IS NOT NULL) AND (a.orcamento_id IS NULL OR o.id IS NOT NULL)';
const vistaAut = a => ({ ...a, estado_nome: a.anulada_em ? 'Anulada' : ESTADOS_AUT[a.estado] || a.estado, pendente: !a.anulada_em && ['por_pedir', 'pedida'].includes(a.estado) });
function umaAut(id) {
  const a = get(`${SQL_AUT} WHERE a.id=?`, id);
  if (!a) throw erro(404, 'Pedido de autorização não encontrado');
  return a;
}
// criada sozinha pelo ato ou pelo orçamento que a exige: uma só por ato/orçamento (enquanto não for anulada)
function pedirPorOmissao(a, user) {
  const ja = a.tratamento_id ? get('SELECT 1 FROM autorizacoes WHERE tratamento_id=? AND anulada_em IS NULL', a.tratamento_id) : get('SELECT 1 FROM autorizacoes WHERE orcamento_id=? AND anulada_em IS NULL', a.orcamento_id);
  if (ja) return;
  run('INSERT INTO autorizacoes (paciente_id, entidade_id, tratamento_id, orcamento_id, descricao, valor, criado_por) VALUES (?,?,?,?,?,?,?)',
    a.paciente_id, a.entidade_id, a.tratamento_id || null, a.orcamento_id || null, txt(a.descricao), a.valor ?? null, user?.id ?? null);
}
function listarAut(q, user, S) {
  const where = [VIVA], params = [];
  const estado = q.get('estado') || 'pendentes';
  if (estado === 'pendentes') where.push("a.anulada_em IS NULL AND a.estado IN ('por_pedir','pedida')");
  else if (ESTADOS_AUT[estado]) { where.push('a.anulada_em IS NULL AND a.estado=?'); params.push(estado); }
  else if (estado === 'anuladas') where.push('a.anulada_em IS NOT NULL');
  if (q.get('paciente_id')) { where.push('a.paciente_id=?'); params.push(Number(q.get('paciente_id'))); }
  if (q.get('entidade_id')) { where.push('a.entidade_id=?'); params.push(Number(q.get('entidade_id'))); }
  S.soMeus(user, 'a.paciente_id', where, params);
  return { rows: all(`${SQL_AUT} WHERE ${where.join(' AND ')} ORDER BY CASE a.estado WHEN 'por_pedir' THEN 0 WHEN 'pedida' THEN 1 ELSE 2 END, a.criado_em DESC, a.id DESC LIMIT 500`, ...params).map(vistaAut),
    estados: Object.entries(ESTADOS_AUT) };
}
function criarAut(b, user) {
  const pid = Number(b.paciente_id);
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(400, 'Escolha o paciente');
  const eid = Number(b.entidade_id) || get('SELECT entidade_id FROM pacientes WHERE id=?', pid).entidade_id;
  if (!eid || !get('SELECT 1 FROM entidades WHERE id=?', eid)) throw erro(400, 'O paciente não tem entidade na ficha: indique a entidade a quem se pede a autorização');
  const tid = Number(b.tratamento_id) || null, oid = Number(b.orcamento_id) || null;
  if (tid && !get('SELECT 1 FROM tratamentos WHERE id=? AND paciente_id=?', tid, pid)) throw erro(400, 'O ato não é deste paciente');
  if (oid && !get('SELECT 1 FROM orcamentos WHERE id=? AND paciente_id=?', oid, pid)) throw erro(400, 'O orçamento não é deste paciente');
  const desc = txt(b.descricao) || (tid && get('SELECT descricao FROM tratamentos WHERE id=?', tid).descricao) || (oid && 'Orçamento ' + get('SELECT numero FROM orcamentos WHERE id=?', oid).numero);
  if (!desc) throw erro(400, 'Diga para que é a autorização (o ato ou o orçamento)');
  const valor = b.valor === '' || b.valor == null ? null : numero(b.valor);
  if (valor != null && !(valor >= 0)) throw erro(400, 'Valor inválido');
  const id = Number(run('INSERT INTO autorizacoes (paciente_id, entidade_id, tratamento_id, orcamento_id, descricao, valor, notas, criado_por) VALUES (?,?,?,?,?,?,?,?)',
    pid, eid, tid, oid, desc, valor, txt(b.notas, 1000), user.id).lastInsertRowid);
  D.log(user.id, 'autorização', `id=${id} criada`);
  return b.estado && b.estado !== 'por_pedir' ? alterarAut(id, b, user) : vistaAut(umaAut(id));
}
// PUT autorizacoes/:id { estado, numero, pedida_em, respondida_em, validade, notas }
function alterarAut(id, b, user) {
  const a = umaAut(id);
  if (a.anulada_em) throw erro(409, 'Este pedido foi anulado');
  const novo = {};
  for (const k of ['pedida_em', 'respondida_em', 'validade']) if (k in b) { if (b[k] && !dataOk(b[k])) throw erro(400, 'Data inválida'); novo[k] = b[k] || null; }
  if ('numero' in b) novo.numero = txt(b.numero, 60);
  if ('notas' in b) novo.notas = txt(b.notas, 1000);
  if ('estado' in b && b.estado !== a.estado) {
    if (!ESTADOS_AUT[b.estado]) throw erro(400, 'Estado desconhecido');
    novo.estado = b.estado;
    if (b.estado !== 'por_pedir' && !(novo.pedida_em ?? a.pedida_em)) novo.pedida_em = hoje();
    if (['aprovada', 'recusada'].includes(b.estado) && !(novo.respondida_em ?? a.respondida_em)) novo.respondida_em = hoje();
    if (b.estado === 'por_pedir') { novo.pedida_em = null; novo.respondida_em = null; }
    if (b.estado === 'pedida') novo.respondida_em = null;
  }
  const fim = { ...a, ...novo };
  if (fim.estado === 'aprovada' && !fim.numero) throw erro(400, 'Indique o n.º da autorização dado pela entidade');
  const ks = Object.keys(novo);
  if (ks.length) run(`UPDATE autorizacoes SET ${ks.map(k => k + '=?').join(',')} WHERE id=?`, ...ks.map(k => novo[k]), id);
  if (novo.estado) D.log(user.id, 'autorização', `id=${id}: ${ESTADOS_AUT[a.estado]} → ${ESTADOS_AUT[novo.estado]}`);
  return vistaAut(umaAut(id));
}
function anularAut(id, b, user) {
  const a = umaAut(id), motivo = txt(b.motivo);
  if (a.anulada_em) throw erro(409, 'Este pedido já estava anulado');
  if (!motivo) throw erro(400, 'Indique o motivo da anulação');
  run("UPDATE autorizacoes SET anulada_em=substr(agora(),1,16), anulada_por=?, anulada_motivo=? WHERE id=?", user.id, motivo, id);
  D.log(user.id, 'autorização', `id=${id} anulada: ${motivo}`);
  return vistaAut(umaAut(id));
}

// ---------- valores a receber por entidade ----------
const SQL_REC = `FROM tratamentos t JOIN pacientes p ON p.id=t.paciente_id JOIN entidades e ON e.id=t.conv_entidade_id LEFT JOIN medicos md ON md.id=t.medico_id
  WHERE t.estado='realizado' AND t.conv_entidade_id IS NOT NULL AND t.parte_entidade > 0`;
// GET convencoes/receber?entidade_id=&mes=AAAA-MM&estado= → { resumo: por entidade e mês, rows: os atos do filtro }
function receber(q, user) {
  soGestao(user);
  const where = [], params = [];
  const eid = Number(q.get('entidade_id')) || null, mes = /^\d{4}-\d{2}$/.test(q.get('mes') || '') ? q.get('mes') : null, estado = ESTADOS_REC[q.get('estado')] ? q.get('estado') : null;
  if (eid) { where.push('t.conv_entidade_id=?'); params.push(eid); }
  if (mes) { where.push('substr(t.data,1,7)=?'); params.push(mes); }
  if (estado) { where.push("COALESCE(t.conv_estado,'por_faturar')=?"); params.push(estado); }
  const e = where.length ? ' AND ' + where.join(' AND ') : '';
  const resumo = all(`SELECT t.conv_entidade_id entidade_id, e.nome entidade_nome, substr(t.data,1,7) mes, COUNT(*) atos,
      SUM(CASE WHEN COALESCE(t.conv_estado,'por_faturar')='por_faturar' THEN t.parte_entidade ELSE 0 END) por_faturar,
      SUM(CASE WHEN t.conv_estado='faturado' THEN t.parte_entidade ELSE 0 END) faturado, SUM(CASE WHEN t.conv_estado='recebido' THEN t.parte_entidade ELSE 0 END) recebido
    ${SQL_REC} GROUP BY t.conv_entidade_id, e.nome, substr(t.data,1,7) ORDER BY substr(t.data,1,7) DESC, e.nome LIMIT 200`)
    .map(r => ({ ...r, atos: Number(r.atos), por_faturar: r2(r.por_faturar), faturado: r2(r.faturado), recebido: r2(r.recebido) }));
  const rows = all(`SELECT t.id, t.data, t.descricao, t.dente, t.conv_codigo codigo, t.conv_entidade_id entidade_id, e.nome entidade_nome, t.paciente_id, p.nome paciente_nome, p.numero paciente_numero,
      p.num_beneficiario, md.nome medico_nome, t.parte_entidade, t.parte_paciente, COALESCE(t.conv_estado,'por_faturar') estado, t.conv_estado_em estado_em, t.conv_ref ref,
      (SELECT a.numero FROM autorizacoes a WHERE a.tratamento_id=t.id AND a.anulada_em IS NULL AND a.estado='aprovada' ORDER BY a.id DESC LIMIT 1) autorizacao
    ${SQL_REC}${e} ORDER BY t.data, t.id LIMIT 2000`, ...params).map(r => ({ ...r, estado_nome: ESTADOS_REC[r.estado] }));
  return { resumo, rows, estados: Object.entries(ESTADOS_REC), filtro: { entidade_id: eid, mes, estado } };
}
// POST convencoes/receber/estado { ids: [tratamento], estado, ref } — marcado à mão; não emite nada
function marcarReceber(b, user) {
  soGestao(user);
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger);
  if (!ids.length) throw erro(400, 'Escolha pelo menos um ato');
  if (!ESTADOS_REC[b.estado]) throw erro(400, 'Estado desconhecido');
  if (ids.length > 2000) throw erro(413, 'Demasiados atos de uma vez');
  const n = tx(() => {
    let k = 0;
    for (const id of ids) k += run(`UPDATE tratamentos SET conv_estado=?, conv_estado_em=substr(agora(),1,16), conv_ref=COALESCE(?, conv_ref) WHERE id=? AND estado='realizado' AND conv_entidade_id IS NOT NULL AND parte_entidade > 0`,
      b.estado, txt(b.ref, 80), id).changes;
    D.log(user.id, 'valores a receber', `${k} ato(s) → ${ESTADOS_REC[b.estado]}${b.ref ? ' ref=' + txt(b.ref, 80) : ''}`);
    return k;
  });
  return { ok: true, alterados: n };
}

// ---------- entidades (lista para o ecrã das convenções; criar e editar é pelo CRUD genérico, t/entidades) ----------
function listar() {
  return { tipos: Object.entries(TIPOS), entidades: all(`SELECT e.*, (SELECT COUNT(*) FROM convencao_precos c WHERE c.entidade_id=e.id) n_atos,
    (SELECT COUNT(*) FROM pacientes p WHERE p.entidade_id=e.id AND p.ativo=1) n_pacientes FROM entidades e ORDER BY e.ativo DESC, e.nome`)
    .map(e => ({ ...e, n_atos: Number(e.n_atos), n_pacientes: Number(e.n_pacientes), tipo_nome: TIPOS[e.tipo] || TIPOS.seguradora })) };
}
// para o Início/painel: o que está por tratar
function painel() {
  const n = sql => Number(get(sql).n);
  return { autorizacoes: n(`SELECT COUNT(*) n FROM autorizacoes a LEFT JOIN tratamentos t ON t.id=a.tratamento_id LEFT JOIN orcamentos o ON o.id=a.orcamento_id WHERE ${VIVA} AND a.anulada_em IS NULL AND a.estado IN ('por_pedir','pedida')`),
    por_faturar: r2(get(`SELECT COALESCE(SUM(t.parte_entidade),0) n ${SQL_REC} AND COALESCE(t.conv_estado,'por_faturar')='por_faturar'`).n) };
}

// router: /api/convencoes/… e /api/autorizacoes/… (a regra "o médico só vê os seus pacientes" já foi aplicada ao paciente_id do pedido e ao dono da autorização)
function rota(m, [r0, r1, r2_, r3], q, body, user, S) {
  const id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  if (r0 === 'autorizacoes') {
    if (m === 'GET' && !r1) return listarAut(q, user, S);
    if (m === 'GET' && id && !r2_) return vistaAut(umaAut(id));
    if (m === 'POST' && !r1) return criarAut(body, user);
    if (m === 'PUT' && id && !r2_) return alterarAut(id, body, user);
    if (m === 'POST' && id && r2_ === 'anular') return anularAut(id, body, user);
    throw erro(404, 'Rota não encontrada');
  }
  if (m === 'GET' && !r1) return listar();
  if (m === 'GET' && r1 === 'preco') { if (!q.get('paciente_id')) throw erro(400, 'Falta o paciente'); return precosDoPaciente(Number(q.get('paciente_id'))); }
  if (r1 === 'receber' && m === 'GET' && !r2_) return receber(q, user);
  if (r1 === 'receber' && m === 'POST' && r2_ === 'estado') return marcarReceber(body, user);
  if (m === 'GET' && id && !r2_) return { entidade: entidadeDe(id), precos: tabela(id) };
  if (m === 'PUT' && id && r2_ === 'precos' && !r3) return guardarPrecos(id, body, user);
  if (m === 'POST' && id && r2_ === 'importar') return importar(id, body, user);
  throw erro(404, 'Rota não encontrada');
}

module.exports = { rota, aoCriarAto, aoAlterarAto, orcamento, painel, partes, convencaoDoPaciente, TIPOS, ESTADOS_AUT, ESTADOS_REC };
