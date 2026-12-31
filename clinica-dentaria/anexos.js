'use strict';
// Ficheiros do paciente (RX, fotos, documentos): o conteúdo fica na base de dados (tabela ficheiros, caminho anexos/<paciente>/<aleatório>.<ext>)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./db');

const PREFIXO = 'anexos/';
// No modo remoto o alojamento (Vercel) corta os pedidos acima de ~4,5 MB antes de chegarem aqui: o limite baixa para 4 MB, com uma mensagem que o diz.
const LIMITE = D.remoto ? 4 * 1024 * 1024 : 20 * 1024 * 1024;
const MSG_LIMITE = D.remoto ? 'Ficheiro demasiado grande: neste alojamento o limite é 4 MB por ficheiro' : null; // local: a mensagem de sempre do servidor
// total por paciente (todos os ficheiros da ficha): a base de dados guarda o conteúdo, e uma ficha não deve ocupar mais do que isto
const LIMITES = { ficheiro: LIMITE, total: D.remoto ? 150 * 1024 * 1024 : 500 * 1024 * 1024 };
const CATEGORIAS = ['RX', 'RX panorâmica', 'Foto intraoral', 'Antes', 'Depois', 'Consentimento', 'Relatório', 'Outro'];
// as categorias do separador Imagens (rótulo no ecrã); as outras são documentos
const TIPOS_IMAGEM = [['RX', 'RX periapical'], ['RX panorâmica', 'RX panorâmica'], ['Foto intraoral', 'Fotografia intraoral'], ['Antes', 'Antes'], ['Depois', 'Depois'], ['Outro', 'Outro']];
const usado = pid => Number(D.get('SELECT COALESCE(SUM(tamanho),0) n FROM anexos WHERE paciente_id=?', pid).n);
const MB = n => `${Math.round(n / 1048576)} MB`;
// o tipo vem dos primeiros bytes, nunca da extensão
const TIPOS = [
  { mime: 'image/jpeg', ext: 'jpg', ok: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', ok: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', ok: b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', ok: b => b.toString('latin1', 0, 5) === '%PDF-' },
];
const erro = (status, msg) => Object.assign(new Error(msg), { status });

function validar(o) {
  if ('categoria' in o && !CATEGORIAS.includes(o.categoria)) throw erro(400, 'Categoria inválida');
  if (o.dente != null) { // um dente ou vários (uma panorâmica, um antes/depois de vários dentes): "16" ou "16,17"
    o.dente = String(o.dente).split(/[,;\s]+/).filter(Boolean).join(',');
    if (!/^[1-8][1-8](,[1-8][1-8]){0,15}$/.test(o.dente)) throw erro(400, 'Dente inválido (numeração FDI, ex.: 16 ou 16,17)');
  }
  if (o.data != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(o.data))) throw erro(400, 'Data inválida');
  if (o.descricao != null) o.descricao = String(o.descricao).slice(0, 500);
}

// lerCorpo: lê o corpo binário até LIMITE (o servidor responde 413 acima disso)
async function carregar(pid, q, user, lerCorpo) {
  if (!D.get('SELECT id FROM pacientes WHERE id=?', pid)) throw erro(404, 'Paciente não encontrado');
  const o = { categoria: q.get('categoria') || 'Outro', descricao: q.get('descricao') || null, dente: q.get('dente') || null, data: q.get('data') || null };
  validar(o);
  let buf; try { buf = await lerCorpo(); } catch (e) { if (e.status === 413 && MSG_LIMITE) e.message = MSG_LIMITE; throw e; }
  if (!buf.length) throw erro(400, 'Ficheiro vazio');
  if (usado(pid) + buf.length > LIMITES.total) throw erro(413, `Esta ficha já tem ${MB(usado(pid))} de ficheiros: o limite por paciente é ${MB(LIMITES.total)}. Elimine ficheiros que já não façam falta ou reduza a imagem.`);
  const tipo = TIPOS.find(t => t.ok(buf));
  if (!tipo) throw erro(415, 'Tipo de ficheiro não aceite (JPG, PNG, WebP ou PDF)');
  const ficheiro = `${pid}/${crypto.randomBytes(16).toString('hex')}.${tipo.ext}`;
  const nome = String(q.get('nome') || `ficheiro.${tipo.ext}`).replace(/[\\/\0-\x1f]/g, '_').slice(0, 200);
  // conteúdo e registo na mesma transação: ou ficam os dois ou nenhum
  const id = D.tx(() => {
    D.gravarFicheiro(PREFIXO + ficheiro, buf, tipo.mime);
    return Number(D.run(`INSERT INTO anexos (paciente_id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_por)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, pid, nome, ficheiro, tipo.mime, buf.length, o.categoria, o.descricao, o.dente, o.data, user.id).lastInsertRowid);
  });
  D.log(user.id, 'carregar anexo', `id=${id} paciente=${pid}`);
  return D.get('SELECT * FROM anexos WHERE id=?', id);
}

function servir(res, id) {
  const a = D.get('SELECT * FROM anexos WHERE id=?', id);
  if (!a) throw erro(404, 'Ficheiro não encontrado');
  // o caminho é uma chave, não um caminho de disco: "../" não leva a lado nenhum, só deixa de corresponder a uma linha
  const f = D.lerFicheiro(PREFIXO + a.ficheiro);
  if (!f) throw erro(404, 'Ficheiro em falta');
  const ascii = a.nome_original.replace(/[^\x20-\x7e]|["\\]/g, '_');
  // o caminho é aleatório e nunca é reescrito: o conteúdo de um id não muda
  res.writeHead(200, { 'Content-Type': a.mime, 'Content-Length': f.conteudo.length, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Disposition': `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.nome_original)}` });
  res.end(f.conteudo);
}

// ligação ao CRUD genérico: não se cria por aí; o PUT é normalizado aqui; o DELETE (só administrador)
// é feito aqui e devolve a resposta: apaga o registo e o conteúdo
function antesCrud(method, id, o, user) {
  if (method === 'POST') throw erro(405, 'Use o carregamento de ficheiros');
  if (method === 'PUT') validar(o);
  if (method === 'DELETE' && id) {
    if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores podem eliminar ficheiros');
    const a = D.get('SELECT * FROM anexos WHERE id=?', id);
    if (!a) throw erro(404, 'Não encontrado');
    D.tx(() => { D.run('DELETE FROM anexos WHERE id=?', id); D.apagarFicheiro(PREFIXO + a.ficheiro); D.apagarFicheiro('miniaturas/' + a.ficheiro); });
    D.log(user.id, 'eliminar anexos', `id=${id}`);
    return { ok: true };
  }
}

// Instalação local com anexos ainda em disco (versão anterior, ou cópia de segurança reposta na pasta de dados): passam para a base de dados
// e saem do disco (só depois de gravados). Só os que têm registo: um ficheiro sem registo é lixo de um carregamento antigo que falhou.
function migrarDoDisco() {
  if (D.remoto) return 0;
  const DIR = path.join(D.DATA_DIR, 'anexos');
  if (!fs.existsSync(DIR)) return 0;
  const ja = new Set(D.listarFicheiros(PREFIXO).map(f => f.caminho));
  let n = 0;
  for (const a of D.all('SELECT ficheiro, mime FROM anexos ORDER BY id')) {
    const f = path.resolve(DIR, a.ficheiro);
    if (ja.has(PREFIXO + a.ficheiro) || !f.startsWith(DIR + path.sep)) continue;
    let dados; try { dados = fs.readFileSync(f); } catch { continue; } // em falta no disco: fica como estava (404 ao abrir)
    D.gravarFicheiro(PREFIXO + a.ficheiro, dados, a.mime);
    fs.rmSync(f, { force: true }); n++;
  }
  if (n) D.log(null, 'anexos passados para a base de dados', `${n} ficheiro(s)`);
  return n;
}
migrarDoDisco();

module.exports = { carregar, servir, antesCrud, migrarDoDisco, CATEGORIAS, LIMITE, LIMITES, TIPOS_IMAGEM, usado };
