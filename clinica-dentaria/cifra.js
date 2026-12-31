'use strict';
// Cifra dos dados sensíveis em repouso (AES-256-GCM). db.js usa-a por baixo de all/get/run: o resto da aplicação lê e escreve texto normal.
// - Valor cifrado: "cif2:<id da chave>:" + iv, etiqueta e texto cifrado em base64url. Ficheiro cifrado: MAGIA + id da chave + iv + etiqueta + bytes.
// - A chave vem de SEGREDO_APP (32 caracteres ou mais) ou, numa instalação local sem ela, de DATA_DIR/segredo-app.key (criado no arranque,
//   só legível pelo dono). No modo remoto sem SEGREDO_APP não há onde guardar uma chave: os dados ficam em claro e o painel avisa.
// - Trocar de chave: SEGREDO_APP passa a ser a nova e SEGREDO_APP_ANTERIOR a que estava. O que está com a anterior lê-se e volta a gravar-se com a nova.
// - Sem a chave os dados NÃO se recuperam: com a chave em falta ou errada a aplicação não abre (db.js), em vez de mostrar fichas vazias que alguém gravasse por cima.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// O que se cifra. Ficam de fora, e em claro: o que se pesquisa ou ordena em SQL (nome, NIF, telemóvel, e-mail, data de nascimento), o que é número
// ou opção (sim/não da anamnese base, dente, estado do ato) e os documentos fiscais, que a lei obriga a manter como foram emitidos.
const COLUNAS = {
  pacientes: ['sns', 'cc', 'morada', 'num_beneficiario', 'notas', 'contacto_emergencia', 'telefone_emergencia'],
  anamnese: ['alergias', 'doencas', 'medicacao', 'observacoes'],
  anamnese_respostas: ['valor'],
  notas_clinicas: ['texto'],
  tratamentos: ['notas', 'dados_clinicos'],
  dentes_condicoes: ['notas'],
  perio_exames: ['dados', 'notas'],
  anexos: ['descricao'],
  consent_docs: ['texto', 'dados', 'assinatura', 'assinatura_prof'],
  users: ['totp'],
};
const PREF = 'cif2:', MAGIA = Buffer.from('CIF2\0', 'latin1'), CABECA = MAGIA.length + 3 + 12 + 16;
const eCifrado = b => b.length >= CABECA && b.subarray(0, MAGIA.length).equals(MAGIA);

function chaves({ DATA_DIR, remoto }) {
  const F = path.join(DATA_DIR, 'segredo-app.key'), l = [];
  const de = (seg, origem) => {
    const dados = Buffer.from(crypto.hkdfSync('sha256', seg, '', 'clinica-dados-v1', 32));
    return { origem, dados, config: Buffer.isBuffer(seg) ? seg : Buffer.from(crypto.hkdfSync('sha256', seg, '', 'clinica-config-v1', 32)),
      id: crypto.createHmac('sha256', dados).update('id').digest('hex').slice(0, 6) };
  };
  for (const v of ['SEGREDO_APP', 'SEGREDO_APP_ANTERIOR']) {
    const s = process.env[v] || '';
    if (s.length >= 32) l.push(de(s, v)); else if (s) console.error(`${v} ignorada: tem de ter pelo menos 32 caracteres.`);
  }
  const temEnv = l[0]?.origem === 'SEGREDO_APP';
  if (!remoto && (!temEnv || fs.existsSync(F))) try {
    if (!fs.existsSync(F)) try { fs.writeFileSync(F, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const k = Buffer.from(fs.readFileSync(F, 'utf8').trim(), 'hex');
    if (k.length !== 32) throw new Error('conteúdo inválido');
    l.push(de(k, 'ficheiro'));
  } catch (e) { console.error(`Chave dos dados (${F}): ${e.message}`); }
  // a primeira é a que cifra; uma SEGREDO_APP_ANTERIOR sozinha não serve para cifrar
  const atual = temEnv ? l[0] : l.find(k => k.origem === 'ficheiro') || null;
  return { atual, todas: l, ficheiro: F };
}

function criar(opcoes) {
  const { atual, todas, ficheiro } = chaves(opcoes), porId = new Map(todas.map(k => [k.id, k]));
  const fechar = (k, dados) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k.dados, iv), ct = Buffer.concat([c.update(dados), c.final()]); return [iv, c.getAuthTag(), ct]; };
  const abrir = (k, b) => { const d = crypto.createDecipheriv('aes-256-gcm', k.dados, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]); };
  const ilegivel = () => Object.assign(new Error('Dados cifrados ilegíveis: a chave (SEGREDO_APP) não é a que os cifrou'), { status: 503 });

  const cifrar = v => (!atual || v == null || v === '' || (typeof v !== 'string' && typeof v !== 'number') ? v : `${PREF}${atual.id}:${Buffer.concat(fechar(atual, Buffer.from(String(v), 'utf8'))).toString('base64url')}`);
  const RE = /^cif2:([0-9a-f]{6}):([\w-]{38,})$/;
  // o que não é (ou só parece) um valor cifrado sai como está
  function decifrar(v) {
    const m = v.startsWith(PREF) && RE.exec(v); if (!m) return v;
    const k = porId.get(m[1]); if (!k) throw ilegivel();
    try { return abrir(k, Buffer.from(m[2], 'base64url')).toString('utf8'); } catch { throw ilegivel(); }
  }
  function linhas(rows) {
    for (const r of rows) for (const c in r) { const v = r[c]; if (typeof v === 'string' && v.length > 40 && v.charCodeAt(0) === 99 && v.startsWith(PREF)) r[c] = decifrar(v); }
    return rows;
  }
  const cifrarBytes = b => (!atual || eCifrado(b) ? b : Buffer.concat([MAGIA, Buffer.from(atual.id, 'hex'), ...fechar(atual, b)]));
  function decifrarBytes(b) {
    if (!eCifrado(b)) return b;
    const k = porId.get(b.subarray(MAGIA.length, MAGIA.length + 3).toString('hex')); if (!k) throw ilegivel();
    try { return abrir(k, b.subarray(MAGIA.length + 3)); } catch { throw ilegivel(); }
  }

  // Parâmetros (?) de um INSERT ou de um UPDATE: os que vão para colunas cifradas: → [índices]. Só o caso direto (coluna = ?); o que se escreve por expressão
  // ou INSERT … SELECT apanha-o cifrarPendentes() (db.js), que varre as tabelas.
  const memo = new Map();
  function indices(sql) {
    let r = memo.get(sql); if (r) return r;
    r = [];
    const ins = /^\s*INSERT\s+INTO\s+(\w+)(?:\s+AS\s+\w+)?\s*\(([^)]*)\)\s*VALUES\b/i.exec(sql), upd = !ins && /^\s*UPDATE\s+(\w+)(?:\s+(?:AS\s+)?(?!SET\b)\w+)?\s+SET\b/i.exec(sql);
    const cols = COLUNAS[(ins || upd)?.[1]];
    if (cols) {
      const nomes = ins ? ins[2].split(',').map(s => s.trim()) : null;
      let n = 0, aspas = false, prof = 0, col = 0, valores = !!ins, ini = (ins || upd)[0].length;
      for (let i = 0; i < ini; i++) if (sql[i] === '?') n++;
      for (let i = ini; i < sql.length; i++) {
        const c = sql[i];
        if (c === "'") aspas = !aspas;
        if (aspas) continue;
        if (c === '(') { if (prof++ === 0) col = 0; } else if (c === ')') prof--;
        else if (c === ',' && prof === 1) col++;
        else if (valores && prof === 0 && /[A-Za-z]/.test(c)) valores = false; // acabaram os VALUES: ON CONFLICT … SET coluna=?
        else if (c === '?') {
          if (valores ? prof === 1 && cols.includes(nomes[col]) : prof === 0 && cols.includes(/(\w+)\s*=\s*$/.exec(sql.slice(Math.max(0, i - 60), i))?.[1])) r.push(n);
          n++;
        }
      }
    }
    if (memo.size > 500) memo.clear();
    memo.set(sql, r);
    return r;
  }
  function parametros(sql, p) {
    if (!atual) return p;
    const l = indices(sql); if (!l.length) return p;
    p = [...p]; for (const i of l) p[i] = cifrar(p[i]);
    return p;
  }
  return { atual, todas, ficheiro, cifrar, decifrar, linhas, cifrarBytes, decifrarBytes, indices, parametros };
}
module.exports = { criar, COLUNAS, PREF, MAGIA, CABECA, eCifrado };
