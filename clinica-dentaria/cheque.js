'use strict';
// Cheque-dentista (PNPSO, SNS): o SNS paga o valor do cheque, o utente não paga nada. Ver docs/cheque-dentista.md (fontes e o que falta confirmar).
// Assenta no que já existe para terceiros pagadores: a fatura é uma FT em nome de uma entidade da tabela `entidades` (FISCAL.emitir com
// faturar_entidade), uma por cheque. Aqui não há regra fiscal nenhuma: numeração, assinatura e isenção são do núcleo fiscal e do serviço do ato.
const D = require('./db');
const FISCAL = require('./fiscal');
const { all, get, run } = D;
const { r2 } = FISCAL;

let S; // costuras do server.js: linhaFiscal, docComLinhas, soMeus
const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status, codigo });
const dec = n => (Number(n) || 0).toFixed(2).replace('.', ',');
const dataPt = d => String(d || '').slice(0, 10).split('-').reverse().join('/');
const hoje = () => FISCAL.hoje();

// Tipos previstos na Portaria n.º 123/2026/1 (art. 3.º). Só os ativos (config cheque_tipos, separados por vírgula) se podem registar.
const TIPOS = { crianca_jovem: 'Crianças e jovens', gravida: 'Grávida', idoso_csi: 'Idoso (CSI)', vih: 'Pessoa com VIH', pipco: 'Cancro oral (PIPCO)' };
const ESTADOS = { por_utilizar: 'Por utilizar', em_tratamento: 'Em tratamento', utilizado: 'Tratamento concluído', faturado: 'Faturado', pago: 'Pago', caducado: 'Caducado', anulado: 'Anulado' };
const ATIVOS = ['por_utilizar', 'em_tratamento'];
// Valores por omissão: os do Diário da República (ver docs). Tudo editável em Configuração › Cheque-dentista.
const OMISSAO = { cheque_tipos: 'crianca_jovem', cheque_valor: '45', cheque_valor_inicial: '40', cheque_inicial_desde: '2027-01-01', cheque_alerta_dias: '30', cheque_idade_max: '18' };
const ENTIDADE = 'SNS — cheque-dentista';

function cfg() {
  const c = D.getConfig(), v = k => c[k] ?? OMISSAO[k], n = (k, min) => { const x = Number(String(v(k)).replace(',', '.')); return Number.isFinite(x) && x >= min ? x : Number(OMISSAO[k]); };
  const tipos = String(v('cheque_tipos')).split(',').map(s => s.trim()).filter(t => TIPOS[t]);
  return { tipos: tipos.length ? tipos : ['crianca_jovem'], valor: n('cheque_valor', 0.01), valor_inicial: n('cheque_valor_inicial', 0.01),
    inicial_desde: FISCAL.dataValida(v('cheque_inicial_desde')) ? v('cheque_inicial_desde') : '', alerta_dias: Math.round(n('cheque_alerta_dias', 0)),
    idade_max: Math.round(n('cheque_idade_max', 0)), entidade_id: Number(c.cheque_entidade_id) || null };
}
// valor por omissão de um cheque: o da configuração; o 1.º cheque (inicial) emitido a partir de cheque_inicial_desde leva o valor do cheque inicial
function valorOmissao(c, emissao, ordem) {
  return c.inicial_desde && Number(ordem) === 1 && (emissao || hoje()) >= c.inicial_desde ? c.valor_inicial : c.valor;
}
// entidade pagadora: existe sempre (criada sem NIF no 1.º arranque, e outra vez se alguém a apagar); "configurada" quando tem NIF válido
function criarEntidade() {
  return D.tx(() => {
    const id = Number(run('INSERT INTO entidades (nome, nif, desconto_pct, ativo) VALUES (?, NULL, 0, 1)', ENTIDADE).lastInsertRowid);
    run('INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT (chave) DO UPDATE SET valor=excluded.valor', 'cheque_entidade_id', String(id));
    return get('SELECT * FROM entidades WHERE id=?', id);
  });
}
function entidade(c = cfg()) {
  const e = (c.entidade_id && get('SELECT * FROM entidades WHERE id=?', c.entidade_id)) || criarEntidade();
  const nif = String(e?.nif || '').replace(/\s/g, '');
  let ok = !!nif && nif !== '999999990';
  if (ok) try { D.validarNif(nif); } catch { ok = false; }
  return { id: e.id, nome: e.nome, nif: e.nif || '', morada: e.morada || '', cod_postal: e.cod_postal || '', localidade: e.localidade || '', configurada: ok };
}
const vistaCfg = (conf = cfg()) => ({ ...conf, tipos: conf.tipos.map(t => [t, TIPOS[t]]) });
// PUT /api/cheques/config { entidade: { nome, nif, morada, cod_postal, localidade }, cheque_valor, … } — só o administrador; o NIF é validado aqui
function configurar(b, user) {
  if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores podem alterar a configuração do cheque-dentista');
  return D.tx(() => {
    const e = b.entidade;
    if (e) {
      const nome = String(e.nome ?? '').trim().slice(0, 100), nif = String(e.nif ?? '').replace(/\s/g, '');
      if (!nome) throw erro(400, 'A entidade tem de ter nome');
      if (nif === '999999990') throw erro(400, 'A entidade pagadora tem de ter o NIF dela (não «consumidor final»)');
      D.validarNif(nif);
      const t = v => String(v ?? '').trim().slice(0, 200) || null;
      run('UPDATE entidades SET nome=?, nif=?, morada=?, cod_postal=?, localidade=? WHERE id=?', nome, nif || null, t(e.morada), t(e.cod_postal), t(e.localidade), entidade().id);
    }
    const eur_ = k => { const v = Number(String(b[k]).replace(',', '.')); if (!(v > 0 && v <= 1000)) throw erro(400, 'Valor do cheque inválido'); return String(r2(v)); };
    const int = (k, max, o) => { const v = Number(b[k]); if (!(Number.isInteger(v) && v >= 0 && v <= max)) throw erro(400, `${o} inválido (0 a ${max})`); return String(v); };
    const novo = {};
    if ('cheque_valor' in b) novo.cheque_valor = eur_('cheque_valor');
    if ('cheque_valor_inicial' in b) novo.cheque_valor_inicial = eur_('cheque_valor_inicial');
    if ('cheque_inicial_desde' in b) { if (b.cheque_inicial_desde && !FISCAL.dataValida(b.cheque_inicial_desde)) throw erro(400, 'Data do cheque inicial inválida'); novo.cheque_inicial_desde = b.cheque_inicial_desde || ''; }
    if ('cheque_alerta_dias' in b) novo.cheque_alerta_dias = int('cheque_alerta_dias', 365, 'Aviso de caducidade');
    if ('cheque_idade_max' in b) novo.cheque_idade_max = int('cheque_idade_max', 120, 'Idade');
    if ('cheque_tipos' in b) {
      const ts = (Array.isArray(b.cheque_tipos) ? b.cheque_tipos : String(b.cheque_tipos).split(',')).map(x => String(x).trim()).filter(Boolean);
      if (!ts.length || ts.some(x => !TIPOS[x])) throw erro(400, 'Escolha pelo menos um tipo de cheque da lista');
      novo.cheque_tipos = ts.join(',');
    }
    for (const [k, v] of Object.entries(novo)) run('INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT (chave) DO UPDATE SET valor=excluded.valor', k, v);
    D.log(user.id, 'alterar configuração', ['cheque-dentista', e && 'entidade', ...Object.keys(novo)].filter(Boolean).join(','));
    return true;
  });
}
const ONDE = 'Configuração › Cheque-dentista';

const soRececao = (user, acao) => { if (!['admin', 'rececao'].includes(user.perfil)) throw erro(403, `Só a receção e os administradores podem ${acao}.`); };
const log = (user, c, txt) => D.log(user?.id ?? null, 'cheque-dentista', `n.º ${c.numero}: ${txt}`.slice(0, 300));
const mudar = (c, estado, user, extra = '', ...params) => {
  run(`UPDATE cheques_dentista SET estado=?, alterado_por=?, alterado_em=substr(agora(),1,16) ${extra} WHERE id=?`, estado, user?.id ?? null, ...params, c.id);
  log(user, c, `${ESTADOS[c.estado]} → ${ESTADOS[estado]}`);
};
const desligarAtos = c => run('UPDATE tratamentos SET cheque_id=NULL WHERE cheque_id=?', c.id).changes;
const temFeitos = "EXISTS (SELECT 1 FROM tratamentos t WHERE t.cheque_id=c.id AND t.estado='realizado')";

// o que a fatura do cheque (d) já tem recebido: recibos ativos
const SQL_PAGO = "COALESCE((SELECT SUM(pg.valor) FROM pagamentos pg WHERE pg.documento_id=d.id AND pg.estado='ativo'),0)";
// Põe os estados em dia sem temporizador (corre na leitura e na tarefa diária; é idempotente):
// - o cheque passa a "em tratamento" quando um ato ligado fica feito;
// - a fatura do cheque foi anulada (ou creditada por inteiro): volta a "tratamento concluído", por faturar;
// - o recibo do cheque foi anulado: o cheque "pago" volta a "faturado", por receber;
// - validade ultrapassada: caduca o cheque por utilizar ou em tratamento sem atos feitos (os atos planeados deixam de estar ligados).
//   Com atos já feitos não caduca sozinho — o trabalho foi feito dentro da validade e falta concluir e faturar; a lista assinala-o.
function atualizar() {
  const h = hoje();
  for (const c of all(`SELECT c.* FROM cheques_dentista c WHERE c.estado='por_utilizar' AND ${temFeitos}`)) mudar(c, 'em_tratamento', null);
  const semFatura = all(`SELECT c.* FROM cheques_dentista c LEFT JOIN documentos d ON d.id=c.documento_id WHERE c.estado IN ('faturado','pago') AND (d.id IS NULL OR d.estado<>'emitido'
    OR COALESCE((SELECT SUM(n.total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) >= d.total - 0.004)`);
  for (const c of semFatura) { mudar(c, 'utilizado', null, ', documento_id=NULL, pago_em=NULL, pago_metodo=NULL'); log(null, c, 'a fatura foi anulada ou creditada: volta a ficar por faturar'); }
  // o recibo do cheque foi anulado (Faturação › Anular, receção ou administrador): a fatura volta a estar por receber
  const semRecibo = all(`SELECT c.* FROM cheques_dentista c JOIN documentos d ON d.id=c.documento_id AND d.estado='emitido' WHERE c.estado='pago'
    AND EXISTS (SELECT 1 FROM pagamentos pg WHERE pg.documento_id=d.id) AND ${SQL_PAGO} < d.total - 0.004`);
  for (const c of semRecibo) { mudar(c, 'faturado', null, ', pago_em=NULL, pago_metodo=NULL'); log(null, c, 'o recibo foi anulado: a fatura volta a ficar por receber'); }
  const caducados = all(`SELECT c.* FROM cheques_dentista c WHERE c.estado IN ('por_utilizar','em_tratamento') AND c.validade < ? AND NOT ${temFeitos}`, h);
  for (const c of caducados) { desligarAtos(c); mudar(c, 'caducado', null); }
  return { caducados: caducados.length, por_faturar_de_novo: semFatura.length, por_receber_de_novo: semRecibo.length };
}

const SQL = `SELECT c.*, p.nome paciente_nome, p.numero paciente_numero, p.sns paciente_sns, p.telemovel, md.nome medico_nome, d.numero documento_numero, d.data documento_data, u.nome criado_por_nome,
  (SELECT COUNT(*) FROM tratamentos t WHERE t.cheque_id=c.id) n_atos,
  (SELECT COUNT(*) FROM tratamentos t WHERE t.cheque_id=c.id AND t.estado='realizado') n_feitos,
  (SELECT MAX(pg.recibo_id) FROM pagamentos pg WHERE pg.documento_id=c.documento_id AND pg.estado='ativo') recibo_id,
  (SELECT r.numero FROM documentos r WHERE r.id=(SELECT MAX(pg.recibo_id) FROM pagamentos pg WHERE pg.documento_id=c.documento_id AND pg.estado='ativo')) recibo_numero
  FROM cheques_dentista c JOIN pacientes p ON p.id=c.paciente_id LEFT JOIN medicos md ON md.id=c.medico_id LEFT JOIN documentos d ON d.id=c.documento_id LEFT JOIN users u ON u.id=c.criado_por`;
// o que a interface precisa para pintar a linha: dias até caducar e se está em alerta
function vista(c, conf = cfg()) {
  const dias = Math.round((new Date(c.validade + 'T12:00:00Z') - new Date(hoje() + 'T12:00:00Z')) / 864e5);
  const ativo = ATIVOS.includes(c.estado);
  return { ...c, estado_nome: ESTADOS[c.estado], tipo_nome: TIPOS[c.tipo] || c.tipo, dias, ativo, alerta: ativo && dias <= conf.alerta_dias, fora_de_prazo: ativo && dias < 0 };
}
function um(id) {
  const c = get(`${SQL} WHERE c.id=?`, id);
  if (!c) throw erro(404, 'Cheque-dentista não encontrado');
  return c;
}
const atosDe = id => all(`SELECT t.id, t.data, t.descricao, t.dente, t.faces, t.estado, t.medico_id, md.nome medico_nome, CASE WHEN t.preco > 0 THEN t.preco ELSE COALESCE(s.preco,0) END preco
  FROM tratamentos t LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN servicos s ON s.id=t.servico_id WHERE t.cheque_id=? ORDER BY t.data, t.id`, id);

// GET /api/cheques?estado=&mes=AAAA-MM&paciente_id= → { rows, totais, entidade, config }. O mês é o da validade para os cheques por usar e o do
// documento/recebimento para os faturados e pagos (é com isso que se confere o SISO); `estado=ativos` junta por utilizar e em tratamento.
function listar(q, user) {
  atualizar();
  const conf = cfg(), where = [], params = [];
  const pid = Number(q.get('paciente_id')) || null, estado = q.get('estado') || '', mes = q.get('mes') || '';
  if (pid) { where.push('c.paciente_id=?'); params.push(pid); }
  if (estado === 'ativos') where.push("c.estado IN ('por_utilizar','em_tratamento')");
  else if (estado) { if (!ESTADOS[estado]) throw erro(400, 'Estado desconhecido'); where.push('c.estado=?'); params.push(estado); }
  if (mes) {
    if (!/^\d{4}-\d\d$/.test(mes)) throw erro(400, 'Mês inválido (AAAA-MM)');
    where.push("substr(CASE c.estado WHEN 'pago' THEN c.pago_em WHEN 'faturado' THEN d.data ELSE c.validade END,1,7)=?"); params.push(mes);
  }
  S.soMeus(user, 'c.paciente_id', where, params);
  const rows = all(`${SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY CASE c.estado WHEN 'por_utilizar' THEN 0 WHEN 'em_tratamento' THEN 1 WHEN 'utilizado' THEN 2 WHEN 'faturado' THEN 3 ELSE 4 END, c.validade, c.id`, ...params)
    .map(c => vista(c, conf));
  if (pid) for (const c of rows) c.atos = atosDe(c.id);
  const soma = es => r2(rows.filter(c => es.includes(c.estado)).reduce((a, c) => a + c.valor, 0));
  return { rows, totais: { por_faturar: soma(['em_tratamento', 'utilizado']), por_receber: soma(['faturado']), recebido: soma(['pago']) },
    entidade: entidade(conf), config: vistaCfg(conf), estados: Object.entries(ESTADOS) };
}

// número: o que vem impresso no cheque, sem espaços (o formato não está publicado: texto livre de 3 a 40 letras, algarismos, . / -)
function numeroDe(v) {
  const n = String(v ?? '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9./-]{3,40}$/.test(n)) throw erro(400, 'Número do cheque inválido: escreva-o como vem no cheque, sem espaços (3 a 40 letras e algarismos)');
  return n;
}
function campos(b, atual, conf) {
  const o = {};
  if ('numero' in b || !atual) o.numero = numeroDe(b.numero);
  if ('validade' in b || !atual) {
    if (!FISCAL.dataValida(b.validade)) throw erro(400, 'Indique a validade do cheque (a data que vem no cheque)');
    o.validade = b.validade;
  }
  if ('tipo' in b || !atual) {
    o.tipo = b.tipo || atual?.tipo || conf.tipos[0];
    if (!conf.tipos.includes(o.tipo) && o.tipo !== atual?.tipo) throw erro(400, `Tipo de cheque não ativo. Tipos ativos: ${conf.tipos.map(t => TIPOS[t]).join(', ')} (${ONDE}).`);
  }
  if ('ordem' in b) {
    o.ordem = b.ordem === '' || b.ordem == null ? null : Number(b.ordem);
    if (o.ordem !== null && !(Number.isInteger(o.ordem) && o.ordem >= 1 && o.ordem <= 9)) throw erro(400, 'Ordem do cheque inválida (1.º, 2.º, 3.º…)');
  }
  if ('data_emissao' in b) {
    if (b.data_emissao && !FISCAL.dataValida(b.data_emissao)) throw erro(400, 'Data de emissão inválida');
    o.data_emissao = b.data_emissao || null;
  }
  const emissao = o.data_emissao ?? atual?.data_emissao, validade = o.validade ?? atual?.validade;
  if (emissao && validade < emissao) throw erro(400, 'A validade não pode ser anterior à data de emissão');
  if ('medico_id' in b) {
    o.medico_id = b.medico_id ? Number(b.medico_id) : null;
    if (o.medico_id && !get('SELECT 1 FROM medicos WHERE id=?', o.medico_id)) throw erro(400, 'Médico inválido: escolha-o na lista');
  }
  if ('valor' in b && b.valor !== '' && b.valor != null) {
    o.valor = r2(b.valor);
    if (!(o.valor > 0 && o.valor <= 1000)) throw erro(400, 'Valor do cheque inválido');
  } else if (!atual) o.valor = valorOmissao(conf, o.data_emissao, o.ordem);
  if ('notas' in b) o.notas = String(b.notas ?? '').trim().slice(0, 300) || null;
  return o;
}
const repetido = (numero, id) => {
  const r = get('SELECT c.id, p.nome FROM cheques_dentista c JOIN pacientes p ON p.id=c.paciente_id WHERE c.numero=? AND c.id IS DISTINCT FROM ?', numero, id ?? null);
  if (r) throw erro(409, `Já existe um cheque-dentista com o n.º ${numero} (${r.nome}). Cada cheque regista-se uma só vez.`, 'cheque_repetido');
};

// POST /api/cheques { paciente_id, numero, validade, tipo?, ordem?, data_emissao?, valor?, medico_id?, notas? }
function registar(b, user) {
  soRececao(user, 'registar cheques-dentista');
  const p = get('SELECT id, medico_id FROM pacientes WHERE id=?', Number(b.paciente_id) || 0);
  if (!p) throw erro(400, 'Escolha o paciente');
  const conf = cfg(), o = campos(b, null, conf);
  if (o.validade < hoje()) throw erro(400, `Este cheque já caducou (validade ${dataPt(o.validade)}): não pode ser utilizado.`);
  repetido(o.numero);
  if (!('medico_id' in o)) o.medico_id = p.medico_id || null;
  return D.tx(() => {
    const id = Number(run(`INSERT INTO cheques_dentista (paciente_id, numero, tipo, ordem, data_emissao, validade, valor, medico_id, notas, estado, criado_por)
      VALUES (?,?,?,?,?,?,?,?,?,'por_utilizar',?)`, p.id, o.numero, o.tipo, o.ordem ?? null, o.data_emissao ?? null, o.validade, o.valor, o.medico_id, o.notas ?? null, user.id).lastInsertRowid);
    log(user, o, `registado · validade ${dataPt(o.validade)} · ${dec(o.valor)} €`);
    return vista(um(id), conf);
  });
}
// PUT /api/cheques/:id — corrige os dados enquanto não houver fatura; alargar a validade de um cheque caducado volta a pô-lo por utilizar
function editar(id, b, user) {
  soRececao(user, 'alterar cheques-dentista');
  return D.tx(() => {
    const c = um(id), conf = cfg();
    if (['faturado', 'pago', 'anulado'].includes(c.estado)) throw erro(409, `Cheque ${ESTADOS[c.estado].toLowerCase()}: já não se altera${c.documento_numero ? ` (${c.documento_numero})` : ''}.`);
    const o = campos(b, c, conf);
    if (o.numero && o.numero !== c.numero) repetido(o.numero, id);
    const ks = Object.keys(o).filter(k => o[k] !== c[k] && !(o[k] == null && c[k] == null));
    if (ks.length) {
      run(`UPDATE cheques_dentista SET ${ks.map(k => k + '=?').join(', ')}, alterado_por=?, alterado_em=substr(agora(),1,16) WHERE id=?`, ...ks.map(k => o[k]), user.id, id);
      log(user, c, `alterado (${ks.map(k => `${k}: ${c[k] ?? '—'} → ${o[k] ?? '—'}`).join('; ')})`);
    }
    if (c.estado === 'caducado' && (o.validade ?? c.validade) >= hoje()) mudar({ ...c, numero: o.numero || c.numero }, 'por_utilizar', user);
    atualizar();
    return vista(um(id), conf);
  });
}

// POST /api/cheques/:id/atos { ligar?: [tratamento_id], desligar?: [tratamento_id] } — receção, admin e o médico do paciente
function atos(id, b, user) {
  const lista = v => (Array.isArray(v) ? v : []).map(Number).filter(Number.isInteger);
  return D.tx(() => {
    const c = um(id), ligar = lista(b.ligar), desligar = lista(b.desligar);
    if (!ligar.length && !desligar.length) throw erro(400, 'Indique os atos');
    if (!['por_utilizar', 'em_tratamento', 'utilizado'].includes(c.estado)) throw erro(409, `Cheque ${ESTADOS[c.estado].toLowerCase()}: já não se mexe nos atos dele.`);
    if (ligar.length && c.estado === 'utilizado') throw erro(409, 'O tratamento deste cheque está concluído. Reabra-o para lhe juntar atos.');
    if (ligar.length && c.validade < hoje()) throw erro(409, `O cheque caducou em ${dataPt(c.validade)}: não se lhe podem juntar atos.`);
    for (const tid of ligar) {
      const t = get(`SELECT t.id, t.paciente_id, t.descricao, t.cheque_id, t.oferta_motivo, d.numero doc FROM tratamentos t LEFT JOIN documentos d ON d.id=t.documento_id AND d.estado='emitido' WHERE t.id=?`, tid);
      if (t && user.perfil === 'medico') S.exigirPaciente(user, t.paciente_id); // um ato de um paciente que o médico não tem: 403, como em toda a parte
      if (!t || t.paciente_id !== c.paciente_id) throw erro(400, 'O ato não é deste paciente');
      if (t.doc) throw erro(409, `"${t.descricao}" já está faturado ao paciente (${t.doc}): não pode ir pelo cheque.`);
      if (t.oferta_motivo) throw erro(409, `"${t.descricao}" está registado como oferta: desfaça a oferta antes de o passar para o cheque.`);
      if (t.cheque_id && t.cheque_id !== c.id) throw erro(409, `"${t.descricao}" já está ligado a outro cheque-dentista.`);
      run('UPDATE tratamentos SET cheque_id=? WHERE id=?', c.id, tid);
    }
    for (const tid of desligar) run('UPDATE tratamentos SET cheque_id=NULL WHERE id=? AND cheque_id=?', tid, c.id);
    log(user, c, [ligar.length && `${ligar.length} ato(s) ligado(s)`, desligar.length && `${desligar.length} ato(s) desligado(s)`].filter(Boolean).join('; '));
    atualizar();
    const depois = um(id);
    // sem atos feitos, um cheque "em tratamento"/"concluído" volta ao princípio
    if (['em_tratamento', 'utilizado'].includes(depois.estado) && !depois.n_feitos) mudar(depois, 'por_utilizar', user);
    return { ...vista(um(id)), atos: atosDe(id) };
  });
}

// atos feitos do cheque, com o IVA do ato ou do serviço (como na fatura à entidade)
const feitosDe = id => all(`SELECT t.id, t.data, t.descricao, t.dente, t.servico_id, t.medico_id, t.iva, t.iva_id, s.iva sv_iva, s.iva_id sv_iva_id,
  CASE WHEN t.preco > 0 THEN t.preco ELSE COALESCE(s.preco,0) END * (1 - COALESCE(t.desconto_pct,0)/100.0) tabela
  FROM tratamentos t LEFT JOIN servicos s ON s.id=t.servico_id WHERE t.cheque_id=? AND t.estado='realizado' ORDER BY t.data, t.id`, id);
// Reparte o valor do cheque pelos atos, na proporção do preço de tabela (com um ato sem preço, em partes iguais); o último leva o acerto
// de cêntimos. É sempre o valor do cheque que se fatura: a diferença para a tabela não se cobra a ninguém.
function repartir(valor, feitos) {
  const pesos = feitos.some(t => !(t.tabela > 0)) ? feitos.map(() => 1) : feitos.map(t => t.tabela), soma = pesos.reduce((a, x) => a + x, 0);
  let resto = r2(valor);
  return feitos.map((t, i) => { const v = i === feitos.length - 1 ? resto : r2(valor * pesos[i] / soma); resto = r2(resto - v); return v; });
}

// POST /api/cheques/:id/faturar → UMA fatura (FT) à entidade pagadora, pelo valor do cheque, com uma linha por ato feito
function faturar(id, b, user) {
  soRececao(user, 'faturar cheques-dentista');
  if (user.formacao) throw erro(409, 'A fatura do cheque-dentista não se emite em modo de formação (marcaria o cheque como faturado).');
  return D.tx(() => {
    atualizar();
    const c = um(id), conf = cfg(), ent = entidade(conf);
    if (!['em_tratamento', 'utilizado'].includes(c.estado)) {
      throw erro(409, c.estado === 'por_utilizar' ? 'Este cheque ainda não tem atos feitos: ligue-lhe os atos realizados antes de o faturar.'
        : `Cheque ${ESTADOS[c.estado].toLowerCase()}${c.documento_numero ? ` (${c.documento_numero})` : ''}: não há nada a faturar. Atualize a página.`);
    }
    if (!ent.configurada) throw erro(409, `Falta o NIF da entidade que paga os cheques-dentista (${ent.nome}). Preencha-o em ${ONDE} e volte a faturar.`, 'cheque_entidade');
    const feitos = feitosDe(id);
    if (!feitos.length) throw erro(409, 'Este cheque não tem atos feitos: ligue-lhe os atos realizados antes de o faturar.');
    const porFazer = get("SELECT COUNT(*) n FROM tratamentos WHERE cheque_id=? AND estado<>'realizado'", id).n;
    if (porFazer) throw erro(409, `Há ${porFazer} ato(s) deste cheque ainda por fazer: marque-os como feitos ou retire-os do cheque antes de faturar.`, 'cheque_por_fazer');
    const partes = repartir(c.valor, feitos);
    const linhas = feitos.map((t, i) => {
      const doServico = t.servico_id && !t.iva_id && !(t.iva > 0), iva = Number(doServico ? t.sv_iva : t.iva) || 0;
      // o valor do cheque tem o IVA incluído: a linha leva a base (os atos de saúde são isentos, art. 9.º do CIVA)
      return { ...S.linhaFiscal({ descricao: `${t.descricao} · ${dataPt(t.data)}`.slice(0, 200), dente: t.dente, servico_id: t.servico_id, qtd: 1,
        preco: r2(partes[i] / (1 + iva / 100)), iva, iva_id: doServico ? t.sv_iva_id : t.iva_id }), tratamento_id: t.id };
    }).filter(l => l.preco > 0);
    const meds = [...new Set(feitos.map(t => t.medico_id).filter(Boolean))], ultima = feitos.at(-1).data || hoje();
    const ft = FISCAL.emitir({ tipo: 'FT', faturar_entidade: true, entidade_id: ent.id, medico_id: c.medico_id || (meds.length === 1 ? meds[0] : null), linhas,
      data_prestacao: ultima <= hoje() ? ultima : hoje(),
      notas: `Cheque-dentista n.º ${c.numero} (PNPSO) · processo n.º ${c.paciente_numero ?? '—'} · ${feitos.length} ato${feitos.length > 1 ? 's' : ''}`, confirmar_relogio: b?.confirmar_relogio }, user);
    mudar(c, 'faturado', user, ', documento_id=?', Number(ft));
    return { cheque: vista(um(id), conf), documento: S.docComLinhas(ft) };
  });
}

// POST /api/cheques/:id/estado { estado, motivo?, data?, metodo?, confirmar_relogio? } — concluir / reabrir / pago (emite o recibo) / anular
function estado(id, b, user) {
  soRececao(user, 'mudar o estado de um cheque-dentista');
  return D.tx(() => {
    atualizar();
    const c = um(id), para = b.estado;
    const recusa = () => erro(409, `Um cheque ${ESTADOS[c.estado].toLowerCase()} não passa a ${(ESTADOS[para] || String(para)).toLowerCase()}. Atualize a página.`);
    if (para === 'utilizado') { // tratamento concluído
      if (c.estado !== 'em_tratamento') throw c.estado === 'por_utilizar' ? erro(409, 'Este cheque ainda não tem atos feitos.') : recusa();
      mudar(c, 'utilizado', user);
    } else if (para === 'em_tratamento') { // reabrir
      if (c.estado !== 'utilizado') throw recusa();
      mudar(c, 'em_tratamento', user);
    } else if (para === 'pago') { // a entidade pagou: sai o recibo (RG) da fatura do cheque, pelo núcleo fiscal, como em qualquer recebimento
      if (c.estado !== 'faturado') throw c.estado === 'pago' ? erro(409, 'Este cheque já está dado como pago. Atualize a página.') : erro(409, 'Só um cheque faturado se pode dar como pago.');
      if (user.formacao) throw erro(409, 'O recebimento do cheque-dentista não se regista em modo de formação.');
      const data = b.data || hoje();
      if (!FISCAL.dataValida(data) || data > hoje()) throw erro(400, 'Data de recebimento inválida (não pode ser futura)');
      if (data < c.documento_data) throw erro(400, `A data de recebimento não pode ser anterior à da fatura (${dataPt(c.documento_data)})`);
      const metodo = String(b.metodo || 'Transferência').trim().slice(0, 40) || 'Transferência';
      // a linha do cheque só muda uma vez de "faturado" para "pago": um segundo pedido (duplo clique, duas pessoas) não chega ao recibo
      if (!run("UPDATE cheques_dentista SET pago_em=?, pago_metodo=? WHERE id=? AND estado='faturado'", data, metodo, id).changes) throw erro(409, 'Este cheque já está dado como pago. Atualize a página.');
      const d = get(`SELECT d.id, d.numero, d.data, d.entidade_id, d.total - ${SQL_PAGO}
        - COALESCE((SELECT SUM(n.total) FROM documentos n WHERE n.ref_documento_id=d.id AND n.tipo='NC' AND n.estado='emitido'),0) em_divida FROM documentos d WHERE d.id=?`, c.documento_id);
      const v = r2(d.em_divida);
      const rg = v > 0.004 ? FISCAL.emitir({ tipo: 'RG', faturar_entidade: true, entidade_id: d.entidade_id, data, ref_documento_id: d.id, notas: `Cheque-dentista n.º ${c.numero} (PNPSO)`,
        linhas: [{ descricao: `Liquidação ${d.numero} de ${dataPt(d.data)}`, preco: v, ref_documento: d.numero }],
        pagamentos: [{ metodo, valor: v, documento_id: d.id }], confirmar_relogio: b.confirmar_relogio }, user) : null;
      mudar(c, 'pago', user);
      log(user, c, `recebido em ${dataPt(data)} por ${metodo} (${c.documento_numero})${rg ? ` · recibo ${get('SELECT numero FROM documentos WHERE id=?', rg).numero}` : ''}`);
    } else if (para === 'faturado') { // desfazer o "pago": só anulando o recibo (o cheque acompanha, em atualizar)
      if (c.estado !== 'pago') throw recusa();
      if (c.recibo_id) throw erro(409, `Este cheque foi dado como pago com o recibo ${c.recibo_numero}. Para desfazer, anule esse recibo (receção ou administrador): o cheque volta a ficar faturado, por receber.`, 'cheque_recibo');
      mudar(c, 'faturado', user, ', pago_em=NULL, pago_metodo=NULL'); // "pago" de uma versão anterior, sem recibo
    } else if (para === 'anulado') {
      if (['faturado', 'pago'].includes(c.estado)) throw erro(409, `Este cheque está faturado (${c.documento_numero}). Anule primeiro o documento, em Faturação; o cheque volta a ficar por faturar e já pode ser anulado.`, 'cheque_faturado');
      if (c.estado === 'anulado') throw recusa();
      const motivo = String(b.motivo ?? '').trim().slice(0, 200);
      if (!motivo) throw erro(400, 'Indique o motivo da anulação');
      const n = desligarAtos(c);
      mudar(c, 'anulado', user, ', notas=?', [c.notas, `Anulado: ${motivo}`].filter(Boolean).join(' · ').slice(0, 500));
      log(user, c, `motivo: ${motivo}${n ? ` · ${n} ato(s) voltaram a ficar por cobrar ao paciente` : ''}`);
    } else throw erro(400, 'Estado desconhecido');
    return vista(um(id));
  });
}

// ---------- o que os outros módulos perguntam ----------
// cheques que o paciente pode usar hoje (janela Cobrar, editor de tratamentos, cabeçalho da ficha)
function ativosDe(pid) {
  atualizar();
  const conf = cfg();
  return all(`${SQL} WHERE c.paciente_id=? AND c.estado IN ('por_utilizar','em_tratamento') AND c.validade >= ? ORDER BY c.validade, c.id`, pid, hoje()).map(c => vista(c, conf));
}
// resumo para a ficha: quantos cheques tem e os que estão ativos; `elegivel` pela idade (não polui as fichas dos adultos)
function resumoDe(p) {
  const conf = cfg(), total = get('SELECT COUNT(*) n FROM cheques_dentista WHERE paciente_id=?', p.id).n;
  const anos = p.data_nasc ? Math.floor((new Date(hoje()) - new Date(p.data_nasc)) / (365.25 * 864e5)) : null;
  return { total, ativos: total ? ativosDe(p.id).map(({ id, numero, validade, valor, estado: e, estado_nome, dias, alerta }) => ({ id, numero, validade, valor, estado: e, estado_nome, dias, alerta })) : [],
    elegivel: anos !== null && anos <= conf.idade_max };
}
// a caducar: por utilizar ou em tratamento, com validade até daqui a cheque_alerta_dias (Comercial › Hoje e painel do administrador)
function aCaducar() {
  atualizar();
  const conf = cfg();
  return all(`${SQL} WHERE c.estado IN ('por_utilizar','em_tratamento') AND c.validade <= ? AND p.ativo=1 ORDER BY c.validade, c.id`, D.addDays(hoje(), conf.alerta_dias)).map(c => vista(c, conf));
}
// painel do administrador: uma leitura
function painel() {
  const n = e => Number(get(`SELECT COUNT(*) n FROM cheques_dentista WHERE estado IN (${e})`).n);
  const total = Number(get('SELECT COUNT(*) n FROM cheques_dentista').n);
  return { total, a_caducar: total ? aCaducar().length : 0, por_faturar: n("'utilizado'"), por_receber: n("'faturado'"), entidade_ok: !!entidade().configurada };
}
// Cobrar com cheque (chamado por cobranca.js dentro da transação dele): liga os atos ao cheque e, com o tratamento concluído, fatura-o
function cobrar(chequeId, tratamentoIds, concluir, b, user) {
  soRececao(user, 'cobrar com cheque-dentista');
  const c = um(chequeId);
  if (!ATIVOS.includes(c.estado) || c.validade < hoje()) throw erro(409, `O cheque n.º ${c.numero} já não está ativo (${ESTADOS[c.estado].toLowerCase()}). Atualize a página.`);
  // antes de mexer em nada: sem a entidade configurada não se fatura (e o cheque não fica a meio)
  if (concluir && !entidade().configurada) throw erro(409, `Falta o NIF da entidade que paga os cheques-dentista. Preencha-o em ${ONDE} e volte a cobrar.`, 'cheque_entidade');
  atos(chequeId, { ligar: tratamentoIds }, user);
  return concluir ? faturar(chequeId, b, user) : { cheque: vista(um(chequeId)), documento: null };
}

// router: /api/cheques, /api/cheques/:id, /api/cheques/:id/atos | faturar | estado
function api(m, [, r1, r2_], body, user, q) {
  const id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  if (r1 === 'config' && !r2_ && m === 'GET') return { config: vistaCfg(), entidade: entidade(), tipos: Object.entries(TIPOS) };
  if (r1 === 'config' && !r2_ && m === 'PUT') { configurar(body, user); return { config: vistaCfg(), entidade: entidade(), tipos: Object.entries(TIPOS) }; }
  if (!r1 && m === 'GET') return listar(q, user);
  if (!r1 && m === 'POST') return registar(body, user);
  if (id && !r2_ && m === 'GET') { atualizar(); return { ...vista(um(id)), atos: atosDe(id) }; }
  if (id && !r2_ && m === 'PUT') return editar(id, body, user);
  if (id && m === 'POST' && r2_ === 'atos') return atos(id, body, user);
  if (id && m === 'POST' && r2_ === 'faturar') return faturar(id, body, user);
  if (id && m === 'POST' && r2_ === 'estado') return estado(id, body, user);
  throw erro(404, 'Rota não encontrada');
}

// liga as costuras do server.js; no 1.º arranque cria a entidade pagadora, sem NIF (por preencher em Configuração › Cheque-dentista)
function ligar(s) {
  S = s;
  entidade();
  return module.exports;
}

module.exports = { ligar, api, atualizar, ativosDe, resumoDe, aCaducar, painel, cobrar, cfg, entidade, repartir, valorOmissao, TIPOS, ESTADOS, OMISSAO };
