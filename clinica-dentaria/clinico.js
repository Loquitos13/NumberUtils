'use strict';
// Registo clínico: modelos de nota, dados por especialidade no ato (JSON validado), implantes e dispositivos, plano com fases e alternativas,
// e as imagens da ficha (lista, limites e miniaturas; o carregamento é o dos anexos).
// Rotas: /api/clinico/... (api) e /api/pacientes/:id/{plano,implantes,imagens} (doPaciente). O médico só chega aos seus pacientes.
const D = require('./db');
const ANX = require('./anexos');
const B = require('./clinico-base');
const DOC = require('./clinico-doc');
const { all, get, run, tx } = D;
const { erro } = B;

let S = { exigirPaciente() {}, restrito: () => false, calcLinha: t => ({ base: Number(t.preco) || 0, iva: 0 }) }; // o server.js liga os seus (ligar)
const SUB = ['plano', 'implantes', 'imagens'];
const ALTERNATIVAS = ['A', 'B', 'C', 'D'];
const FASES_MAX = 9;
const MINI = 'miniaturas/'; // ficheiros: miniaturas/<anexos.ficheiro>
const MINI_MAX = 120e3; // caracteres do data: (≈ 90 KB de imagem)

const soAdmin = u => { if (u.perfil !== 'admin') throw erro(403, 'Apenas administradores podem efetuar esta operação'); };
const acesso = (u, pid) => { if (S.restrito(u)) S.exigirPaciente(u, pid); };
const r2 = n => Math.round(n * 100) / 100;

// base nova ou anterior a este módulo: modelos de raiz e categorias dos tratamentos de raiz (uma só vez)
if (!get("SELECT 1 FROM config WHERE chave='clinico_semeado'")) tx(() => B.semearBase({ run, all }));

const definicoes = () => ({ categorias: B.CATEGORIAS, alternativas: ALTERNATIVAS, fases_max: FASES_MAX, imagem_tipos: ANX.TIPOS_IMAGEM });

// ---------- modelos de nota ----------
const modelos = () => all('SELECT * FROM notas_modelos ORDER BY ordem, nome');
function guardarModelo(id, body, user) {
  soAdmin(user);
  const atual = id ? get('SELECT * FROM notas_modelos WHERE id=?', id) : null;
  if (id && !atual) throw erro(404, 'Modelo não encontrado');
  const o = B.validarModelo(body, atual || {});
  if (get('SELECT 1 FROM notas_modelos WHERE minusc(nome)=minusc(?) AND id<>?', o.nome, id || 0)) throw erro(409, 'Já existe um modelo com esse nome');
  if (id) run('UPDATE notas_modelos SET nome=?, texto=?, ordem=?, ativo=? WHERE id=?', o.nome, o.texto, o.ordem, o.ativo, id);
  else id = Number(run('INSERT INTO notas_modelos (nome, texto, ordem, ativo) VALUES (?,?,?,?)', o.nome, o.texto, o.ordem, o.ativo).lastInsertRowid);
  D.log(user.id, 'guardar modelo de nota', `id=${id}`);
  return get('SELECT * FROM notas_modelos WHERE id=?', id);
}
function apagarModelo(id, user) {
  soAdmin(user);
  if (!get('SELECT 1 FROM notas_modelos WHERE id=?', id)) throw erro(404, 'Modelo não encontrado');
  tx(() => { run('UPDATE servicos SET modelo_nota_id=NULL WHERE modelo_nota_id=?', id); run('DELETE FROM notas_modelos WHERE id=?', id); });
  D.log(user.id, 'eliminar modelo de nota', `id=${id}`);
  return { ok: true };
}

// categoria de dados e modelo de nota de um tipo de tratamento
function guardarServico(id, body, user) {
  soAdmin(user);
  if (!get('SELECT 1 FROM servicos WHERE id=?', id)) throw erro(404, 'Tratamento não encontrado');
  if ('categoria_clinica' in body) {
    const c = body.categoria_clinica || null;
    if (c && !Object.hasOwn(B.CATEGORIAS, c)) throw erro(400, 'Categoria de dados desconhecida');
    run('UPDATE servicos SET categoria_clinica=? WHERE id=?', c, id);
  }
  if ('modelo_nota_id' in body) {
    const mid = body.modelo_nota_id ? Number(body.modelo_nota_id) : null;
    if (mid && !get('SELECT 1 FROM notas_modelos WHERE id=?', mid)) throw erro(400, 'Modelo de nota inexistente');
    run('UPDATE servicos SET modelo_nota_id=? WHERE id=?', mid, id);
  }
  D.log(user.id, 'editar servicos', `id=${id} (registo clínico)`);
  return get('SELECT id, categoria_clinica, modelo_nota_id FROM servicos WHERE id=?', id);
}

// ---------- o ato: dados por especialidade, fase e alternativa ----------
const ATO_SQL = `SELECT t.*, s.categoria_clinica, md.nome medico_nome, o.numero orcamento_numero, o.estado orcamento_estado, mk.inicio marcacao_inicio FROM tratamentos t
  LEFT JOIN servicos s ON s.id=t.servico_id LEFT JOIN medicos md ON md.id=t.medico_id LEFT JOIN orcamentos o ON o.id=t.orcamento_id LEFT JOIN marcacoes mk ON mk.id=t.marcacao_id`;
const lerDados = t => { try { return t.dados_clinicos ? JSON.parse(t.dados_clinicos) : null; } catch { return null; } };
function ato(id, user) {
  const t = D.semRestricao(() => get(`${ATO_SQL} WHERE t.id=?`, id)); // sem as regras por linha: o ato de outro médico é "sem permissão", não "não existe"
  if (!t) throw erro(404, 'Tratamento não encontrado');
  acesso(user, t.paciente_id);
  return t;
}
function guardarAto(id, body, user) {
  const t = ato(id, user), set = {};
  if ('dados' in body) {
    const d = B.validarDados(t.categoria_clinica, body.dados);
    set.dados_clinicos = Object.keys(d).length ? JSON.stringify(d) : null;
  }
  if ('fase' in body) {
    const f = body.fase == null || body.fase === '' ? null : Number(body.fase);
    if (f !== null && (!Number.isInteger(f) || f < 1 || f > FASES_MAX)) throw erro(400, `Fase inválida: de 1 a ${FASES_MAX}`);
    set.fase = f;
  }
  if ('alternativa' in body) {
    const a = body.alternativa == null || body.alternativa === '' ? null : String(body.alternativa).toUpperCase();
    if (a !== null && !ALTERNATIVAS.includes(a)) throw erro(400, `Alternativa inválida: ${ALTERNATIVAS.join(', ')}`);
    if (a !== (t.alternativa || null)) {
      if (!['planeado', 'proposto'].includes(t.estado)) throw erro(409, t.estado === 'arquivado' ? 'Este ato está arquivado: reponha as alternativas para o mudar' : 'Só um ato por fazer muda de alternativa');
      if (t.documento_id) throw erro(409, 'Ato já faturado: não muda de alternativa');
      set.alternativa = a;
      // numa alternativa por decidir o ato é uma proposta (não conta no plano nem aparece a vermelho no odontograma); fora dela volta ao plano
      set.estado = a ? 'proposto' : 'planeado';
    }
  }
  const ks = Object.keys(set);
  if (!ks.length) throw erro(400, 'Sem dados');
  run(`UPDATE tratamentos SET ${ks.map(k => `${k}=?`).join(',')} WHERE id=?`, ...ks.map(k => set[k]), id);
  D.log(user.id, 'registo clínico do ato', `id=${id} paciente=${t.paciente_id} (${ks.join(',')})`);
  const n = get(`${ATO_SQL} WHERE t.id=?`, id);
  return { id: n.id, estado: n.estado, fase: n.fase, alternativa: n.alternativa, categoria_clinica: n.categoria_clinica, dados: lerDados(n) };
}

// ---------- implantes e dispositivos ----------
// os atos de categoria "implante" já feitos, e os que já têm dados (mesmo por fazer: a etiqueta regista-se no dia)
function implantes(pid) {
  return all(`${ATO_SQL} WHERE t.paciente_id=? AND s.categoria_clinica='implante' AND (t.estado='realizado' OR t.dados_clinicos IS NOT NULL) AND t.estado IN ('planeado','realizado')
    ORDER BY t.data DESC, t.id DESC`, pid).map(t => {
    const dados = lerDados(t) || {};
    return { id: t.id, servico_id: t.servico_id, medico_id: t.medico_id, data: t.data, dente: t.dente, faces: t.faces, descricao: t.descricao, estado: t.estado, medico_nome: t.medico_nome, dados, completo: !!(dados.lote && dados.udi) };
  });
}

// ---------- plano: fases e alternativas ----------
function plano(pid) {
  const atos = all(`${ATO_SQL} WHERE t.paciente_id=? AND t.estado IN ('planeado','proposto','arquivado')
    ORDER BY COALESCE(t.alternativa,''), COALESCE(t.fase, 99), t.id`, pid).map(t => {
    const c = S.calcLinha({ descricao: t.descricao, preco: t.preco, desconto_pct: t.desconto_pct, iva: t.iva, iva_id: t.iva_id });
    return { id: t.id, descricao: t.descricao, dente: t.dente, faces: t.faces, estado: t.estado, fase: t.fase, alternativa: t.alternativa, servico_id: t.servico_id, medico_id: t.medico_id,
      medico_nome: t.medico_nome, notas: t.notas, preco: t.preco, desconto_pct: t.desconto_pct, iva: t.iva, iva_id: t.iva_id, total: r2(c.base + c.iva), data: t.data,
      orcamento_id: t.orcamento_id, orcamento_numero: t.orcamento_numero, orcamento_estado: t.orcamento_estado, marcacao_inicio: t.marcacao_inicio, documento_id: t.documento_id };
  });
  const soma = l => r2(l.reduce((s, t) => s + t.total, 0));
  const alternativas = ALTERNATIVAS.map(letra => {
    const l = atos.filter(t => t.alternativa === letra && t.estado !== 'planeado');
    return l.length ? { letra, estado: l.some(t => t.estado === 'proposto') ? 'proposta' : 'arquivada', n: l.length, total: soma(l) } : null;
  }).filter(Boolean);
  const aceite = [...new Set(atos.filter(t => t.estado === 'planeado' && t.alternativa).map(t => t.alternativa))];
  return { atos, alternativas, aceite: aceite.length === 1 ? aceite[0] : null, total: soma(atos.filter(t => t.estado === 'planeado')) };
}
// aceitar uma alternativa: os atos dela passam ao plano; os das outras ficam arquivados (não se apagam: é o que foi proposto ao paciente)
function aceitar(pid, letra, user) {
  letra = String(letra || '').toUpperCase();
  if (!ALTERNATIVAS.includes(letra)) throw erro(400, 'Indique a alternativa a aceitar');
  return tx(() => {
    const n = run("UPDATE tratamentos SET estado='planeado' WHERE paciente_id=? AND estado='proposto' AND alternativa=?", pid, letra).changes;
    if (!n) throw erro(409, `A alternativa ${letra} não tem atos por decidir`);
    const arq = run("UPDATE tratamentos SET estado='arquivado' WHERE paciente_id=? AND estado='proposto'", pid).changes;
    D.log(user.id, 'aceitar alternativa do plano', `paciente=${pid} alternativa=${letra} atos=${n} arquivados=${arq}`);
    return plano(pid);
  });
}
// voltar atrás (engano ou o paciente mudou de ideias): tudo o que está em alternativas e ainda não foi feito nem faturado volta a ser proposta
function repor(pid, user) {
  const n = run("UPDATE tratamentos SET estado='proposto' WHERE paciente_id=? AND alternativa IS NOT NULL AND estado IN ('planeado','arquivado') AND documento_id IS NULL", pid).changes;
  if (!n) throw erro(409, 'Não há alternativas para repor');
  D.log(user.id, 'repor alternativas do plano', `paciente=${pid} atos=${n}`);
  return plano(pid);
}
// chamado dentro da transação de "aceitar orçamento": se o orçamento foi feito a partir de uma alternativa, aceitá-lo é aceitá-la
function orcamentoAceite(orcamentoId, pid, user) {
  const letras = all("SELECT DISTINCT alternativa FROM tratamentos WHERE orcamento_id=? AND paciente_id=? AND estado='proposto' AND alternativa IS NOT NULL", orcamentoId, pid).map(r => r.alternativa);
  if (letras.length === 1) aceitar(pid, letras[0], user);
  else if (letras.length) run("UPDATE tratamentos SET estado='planeado' WHERE orcamento_id=? AND paciente_id=? AND estado='proposto'", orcamentoId, pid);
}

// ---------- imagens da ficha ----------
function imagens(pid, q) {
  const dente = q.get('dente');
  if (dente && !/^[1-8][1-8]$/.test(dente)) throw erro(400, 'Dente inválido (numeração FDI)');
  const minis = new Set(D.listarFicheiros(`${MINI}${pid}/`).map(f => f.caminho));
  const lista = all("SELECT id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_em FROM anexos WHERE paciente_id=? AND mime LIKE 'image/%' ORDER BY COALESCE(data, substr(criado_em,1,10)) DESC, id DESC", pid)
    .filter(a => !dente || String(a.dente || '').split(',').includes(dente))
    .map(({ ficheiro, ...a }) => ({ ...a, mini: minis.has(MINI + ficheiro) }));
  return { imagens: lista, usado: ANX.usado(pid), limite_ficheiro: ANX.LIMITES.ficheiro, limite_total: ANX.LIMITES.total, tipos: ANX.TIPOS_IMAGEM };
}
function anexoImagem(id, user) {
  const a = D.semRestricao(() => get('SELECT * FROM anexos WHERE id=?', id));
  if (!a) throw erro(404, 'Imagem não encontrada');
  acesso(user, a.paciente_id);
  if (!String(a.mime).startsWith('image/')) throw erro(400, 'Este ficheiro não é uma imagem');
  return a;
}
function guardarMiniatura(id, body, user) {
  const a = anexoImagem(id, user), d = body.data;
  if (typeof d !== 'string' || d.length > MINI_MAX || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(d)) throw erro(400, 'Miniatura inválida: uma imagem pequena (JPEG, PNG ou WebP)');
  D.gravarFicheiro(MINI + a.ficheiro, Buffer.from(d.slice(d.indexOf(',') + 1), 'base64'), d.slice(5, d.indexOf(';')));
  return { ok: true };
}
function servirMiniatura(res, id, user) {
  const a = anexoImagem(id, user), f = D.lerFicheiro(MINI + a.ficheiro);
  if (!f) throw erro(404, 'Sem miniatura');
  res.writeHead(200, { 'Content-Type': f.mime || 'image/jpeg', 'Content-Length': f.conteudo.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.end(f.conteudo);
}

// ---------- rotas ----------
// /api/pacientes/:id/<plano|implantes|imagens>[/...] — o router já confirmou que o médico tem este paciente
function doPaciente(m, pid, parts, q, body, user) {
  if (!get('SELECT 1 FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  const [, , sub, acao] = parts;
  if (sub === 'implantes' && m === 'GET') return implantes(pid);
  if (sub === 'imagens' && m === 'GET') return imagens(pid, q);
  if (sub === 'plano') {
    if (m === 'GET' && !acao) return plano(pid);
    if (m === 'POST' && acao === 'aceitar') return aceitar(pid, body.alternativa, user);
    if (m === 'POST' && acao === 'repor') return repor(pid, user);
  }
  throw erro(405, 'Método não suportado');
}
// /api/clinico/...
function api(m, parts, q, body, user, res) {
  const [, r1, r2_, r3] = parts, id = /^\d+$/.test(r2_ || '') ? Number(r2_) : null;
  if (r1 === 'definicoes' && m === 'GET') return definicoes();
  if (r1 === 'modelos') {
    if (m === 'GET' && !r2_) return modelos();
    if (m === 'POST' && !r2_) return guardarModelo(null, body, user);
    if (m === 'PUT' && id) return guardarModelo(id, body, user);
    if (m === 'DELETE' && id) return apagarModelo(id, user);
  }
  if (r1 === 'servicos' && m === 'PUT' && id) return guardarServico(id, body, user);
  if (r1 === 'atos' && id) {
    if (m === 'PUT' && !r3) return guardarAto(id, body, user);
    if (m === 'GET' && r3 === 'implante') {
      const t = ato(id, user);
      if (t.categoria_clinica !== 'implante') throw erro(404, 'Este ato não é um implante');
      const p = get('SELECT nome, numero, data_nasc FROM pacientes WHERE id=?', t.paciente_id);
      res.writeHead(200, DOC.CABECALHOS);
      res.end(DOC.implante({ clinica: D.getConfig(), paciente: p, ato: t, dados: lerDados(t) || {} }));
      return undefined;
    }
  }
  if (r1 === 'imagens' && id && r3 === 'miniatura') {
    if (m === 'PUT') return guardarMiniatura(id, body, user);
    if (m === 'GET') { servirMiniatura(res, id, user); return undefined; }
  }
  throw erro(404, 'Recurso desconhecido');
}

const ligar = dep => { S = { ...S, ...dep }; return module.exports; };
module.exports = { ligar, api, doPaciente, orcamentoAceite, SUB };
