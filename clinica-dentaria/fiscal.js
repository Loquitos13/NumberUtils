'use strict';
// Núcleo fiscal (docs/spec-faturacao-certificada.md §1–3; requisitos em docs/fiscal/R1, R3 e R4).
// Tudo o que a certificação da AT exige de um documento passa por aqui: séries, numeração, assinatura RSA-SHA1 encadeada,
// ATCUD, string do QR, anulação, verificação de integridade e deteção de reposição de cópias.
// O server.js só chama emitir/anular (e a administração por api()); a imutabilidade está nos triggers de db.js.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./db');
const { all, get, run } = D;

const DIR = path.join(D.DATA_DIR, 'fiscal');
const F_CHAVE = path.join(DIR, 'chave-privada.pem'), F_ESTADO = path.join(DIR, 'estado.json');

// tipos internos = tipos SAF-T; classe: SI SalesInvoices, WD WorkingDocuments (assinados), PY Payments (sem assinatura)
const TIPOS = { FT: 'Fatura', FS: 'Fatura simplificada', FR: 'Fatura-recibo', ND: 'Nota de débito', NC: 'Nota de crédito', RG: 'Recibo', OR: 'Orçamento', PF: 'Fatura pró-forma' };
const CLASSES = { FT: 'SI', FS: 'SI', FR: 'SI', NC: 'SI', ND: 'SI', OR: 'WD', PF: 'WD', RG: 'PY' };
const DEBITO = ['FT', 'FS', 'FR', 'ND'];
// meio de pagamento → PaymentMechanism do SAF-T (o do MB WAY vem da configuração fiscal_mbway)
const MECANISMOS = { 'Numerário': 'NU', 'Multibanco': 'CD', 'Cartão de crédito': 'CC', 'Transferência': 'TB', 'Cheque': 'CH', 'Referência MB': 'MB', 'MB WAY': 'OU', 'Cheque-dentista': 'OU', 'Outro': 'OU' };
const COD_SAFT = ['CC', 'CD', 'CH', 'CI', 'CO', 'CS', 'DE', 'LC', 'MB', 'NU', 'OU', 'PR', 'TB', 'TR'];
const MOTIVOS_NC = ['devolucao', 'desconto', 'rescisao', 'outro'];
const CFG = { fiscal_cert_numero: '0', fiscal_ambiente: 'preparacao', fiscal_produtor_nif: '', fiscal_produtor_nome: '', fiscal_mbway: 'OU', fiscal_fs_limite: '100', oferta_modo: 'registo', oferta_isencao: 'M99' };

const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status, codigo });
// arredonda ao cêntimo, meio cêntimo para longe do zero; toPrecision(15) desfaz o erro binário (1.005*100 = 100.49999999999999)
const r2 = n => { const v = Number(n) || 0; return Math.sign(v) * Math.round(Number((Math.abs(v) * 100).toPrecision(15))) / 100 || 0; };
const dec2 = n => (Number(n) || 0).toFixed(2);
const p2 = n => String(n).padStart(2, '0');
const hoje = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const agoraLocal = (d = new Date()) => `${hoje(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; // SystemEntryDate: hora local, sem zona
const dataPt = iso => iso.split('-').reverse().join('/');
const cfg = () => D.getConfig();
const setCfg = (k, v) => run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', k, String(v));
const ambiente = () => cfg().fiscal_ambiente === 'producao' ? 'producao' : 'preparacao';
const evento = (userId, tipo, detalhe) => run('INSERT INTO fiscal_eventos (user_id, tipo, detalhe) VALUES (?,?,?)', userId || null, tipo, detalhe || '');
const emTx = fn => D.db.isTransaction ? fn() : D.tx(fn); // emitir tanto corre sozinho como dentro da transação de quem chama
function ins(tabela, o) {
  const k = Object.keys(o);
  return Number(run(`INSERT INTO ${tabela} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map(c => o[c] ?? null)).lastInsertRowid);
}

// ---------- chave ----------
let chave; // KeyObject da chave privada: nunca sai deste módulo (nem para respostas, nem para o log)
function chavePrivada() {
  if (chave) return chave;
  if (!fs.existsSync(F_CHAVE)) {
    // com documentos já assinados, gerar outra chave tornava-os inverificáveis: fica em falta até se repor a pasta fiscal/
    if (get('SELECT 1 FROM documentos WHERE hash IS NOT NULL AND legado IS NOT 1 LIMIT 1')) return null;
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }); // 1024 bits: Despacho 8632/2014
    fs.writeFileSync(F_CHAVE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    const v = (Number(cfg().fiscal_chave_versao) || 0) + 1;
    setCfg('fiscal_chave_versao', v); evento(null, 'chave gerada', `versão ${v} (RSA 1024)`);
  }
  try { fs.chmodSync(F_CHAVE, 0o600); } catch { /* Windows: as permissões são as da pasta */ }
  return (chave = crypto.createPrivateKey(fs.readFileSync(F_CHAVE)));
}
const chavePublica = () => { const k = chavePrivada(); return k && crypto.createPublicKey(k); };
function chavePublicaPem() {
  const k = chavePublica();
  if (!k) throw erro(409, 'Chave privada em falta: reponha a pasta fiscal/ da cópia de segurança');
  return k.export({ type: 'spki', format: 'pem' });
}

// ---------- funções puras (R1, R3) ----------
// InvoiceDate;SystemEntryDate;InvoiceNo;GrossTotal;Hash do documento anterior da mesma série (vazio no 1.º → termina em ";")
function mensagemAssinar(d) { return [d.data, d.system_entry_date, d.numero, dec2(d.total), d.hash_anterior || ''].join(';'); }
function atcud(codigo, seq) { return codigo ? `${codigo}-${seq}` : '0'; }

const GRUPO_QR = { PT: 'I', 'PT-AC': 'J', 'PT-MA': 'K' }, CAMPO_QR = { ISE: 2, RED: 3, INT: 5, NOR: 7 };
// String do QR (Especificações Técnicas v1.1): campos pela ordem da tabela, opcionais sem valor omitidos, N e O sempre.
// d: { emitente_nif, cliente_nif, cliente_pais, tipo, data, numero, atcud, total_iva, total, hash, cert, info?,
//      linhas: [{ iva_codigo, regiao?, base, imposto }] } — também aceita as linhas como estão gravadas (qtd, preco, desconto_pct, total).
function stringQR(d) {
  const c = d.emitente_nif == null || d.cert == null ? cfg() : {};
  const campos = [['A', d.emitente_nif ?? String(c.clinica_nif || '').replace(/\D/g, '')], ['B', d.cliente_nif || '999999990'], ['C', d.cliente_pais || 'PT'], ['D', d.tipo], ['E', 'N'],
    ['F', d.data.replace(/-/g, '')], ['G', d.numero], ['H', d.atcud]];
  const regioes = {};
  for (const l of d.linhas || []) {
    const i = CAMPO_QR[l.iva_codigo];
    if (!i) continue; // linha sem indicação de taxa (recibos)
    const base = l.base ?? r2(l.qtd * l.preco * (1 - (l.desconto_pct || 0) / 100)), imposto = l.imposto ?? r2(l.total - base);
    const t = (regioes[GRUPO_QR[l.regiao] ? l.regiao : 'PT'] ||= {});
    t[i] = r2((t[i] || 0) + base);
    if (i > 2) t[i + 1] = r2((t[i + 1] || 0) + imposto);
  }
  for (const [reg, letra] of Object.entries(GRUPO_QR)) if (regioes[reg]) {
    campos.push([letra + 1, reg]);
    for (let i = 2; i <= 8; i++) if (regioes[reg][i] != null) campos.push([letra + i, dec2(regioes[reg][i])]);
  }
  if (!Object.keys(regioes).length) campos.push(['I1', '0']);
  // Q: 1.º, 11.º, 21.º e 31.º caracteres do hash; os recibos não são assinados → "0" (R3: sem regra da AT para RG)
  campos.push(['N', dec2(d.total_iva)], ['O', dec2(d.total)], ['Q', d.hash ? d.hash[0] + d.hash[10] + d.hash[20] + d.hash[30] : '0'], ['R', String(d.cert ?? c.fiscal_cert_numero ?? 0)]);
  if (d.info) campos.push(['S', String(d.info).replace(/\*/g, ' ').slice(0, 65)]);
  return campos.map(([k, v]) => `${k}:${v}`).join('*');
}

function validarIdentificador(s) {
  if (typeof s !== 'string' || !s || s.length > 35 || !/^[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$/.test(s)) {
    throw erro(400, 'Identificador de série inválido: até 35 letras ou algarismos (sem acentos), podendo ter ".", "_" ou "-" no meio');
  }
  if (/^AT/i.test(s)) throw erro(400, 'O identificador da série não pode começar por "AT"');
}
// devolve um aviso (ou null); lança 400 se o código não puder ser um código de validação da AT
function validarCodigo(s) {
  if (typeof s === 'string' && /^AA[BCDFGHJKLMNPQRSTVWXYZ2-9]{6,}$/.test(s)) return 'Código de teste da AT (começa por "AA"): não vale para documentos reais';
  if (typeof s !== 'string' || !/^[BCDFGHJKLMNPQRSTVWXYZ2-9]{8,}$/.test(s)) {
    throw erro(400, 'Código de validação inválido: pelo menos 8 caracteres, só consoantes maiúsculas e algarismos de 2 a 9. Copie-o do Portal das Finanças.');
  }
  return null;
}

// ---------- séries ----------
function seriesAtivas(tipo) {
  return all(`SELECT * FROM series_fiscais WHERE estado='A' AND ambiente=? ${tipo ? 'AND tipo_doc=?' : ''} ORDER BY tipo_doc, id`, ...[ambiente(), tipo].filter(Boolean));
}
function criarSerie(b, user) {
  const amb = b.ambiente || ambiente(), ts = b.tipo_serie || 'N', ident = String(b.identificador ?? '').trim(), cod = b.codigo_validacao || null;
  if (!CLASSES[b.tipo_doc]) throw erro(400, 'Tipo de documento inválido');
  validarIdentificador(ident);
  if (!['preparacao', 'producao'].includes(amb) || (ambiente() === 'producao' && amb !== 'producao')) throw erro(400, 'Ambiente inválido: em produção só se criam séries de produção');
  if (!['N', 'F'].includes(ts)) throw erro(400, 'Tipo de série inválido (N normal, F formação)');
  const aviso = cod ? validarCodigoDe(cod, amb) : null;
  const ini = b.num_inicial == null || b.num_inicial === '' ? 1 : Number(b.num_inicial);
  if (!Number.isInteger(ini) || ini < 1) throw erro(400, 'Número inicial inválido');
  if (b.data_prevista && !/^\d{4}-\d{2}-\d{2}$/.test(b.data_prevista)) throw erro(400, 'Data prevista inválida');
  let id;
  try {
    id = ins('series_fiscais', { tipo_doc: b.tipo_doc, identificador: ident, ambiente: amb, tipo_serie: ts, classe: CLASSES[b.tipo_doc], codigo_validacao: cod,
      num_inicial: ini, ultimo: ini - 1, data_prevista: b.data_prevista || null, criado_por: user?.id });
  } catch { throw erro(409, `Já existe (ou existiu) uma série ${b.tipo_doc} com o identificador "${ident}": os identificadores não se reutilizam`); }
  evento(user?.id, 'série criada', `${b.tipo_doc} ${ident} (${amb}${ts === 'F' ? ', formação' : ''})`);
  return { ...get('SELECT * FROM series_fiscais WHERE id=?', id), aviso };
}
function validarCodigoDe(cod, amb) {
  const aviso = validarCodigo(cod);
  if (aviso && amb === 'producao') throw erro(400, aviso);
  return aviso;
}
function alterarSerie(id, b, user) {
  const s = get('SELECT * FROM series_fiscais WHERE id=?', id);
  if (!s) throw erro(404, 'Série não encontrada');
  const nome = `${s.tipo_doc} ${s.identificador}`;
  let aviso = null;
  if ('codigo_validacao' in b) {
    if (s.estado !== 'A') throw erro(409, 'A série está fechada');
    if (get('SELECT 1 FROM documentos WHERE serie_id=? LIMIT 1', id)) throw erro(409, 'O código de validação não se altera depois do primeiro documento da série. Feche esta série e crie outra.');
    aviso = validarCodigoDe(b.codigo_validacao, s.ambiente);
    run('UPDATE series_fiscais SET codigo_validacao=? WHERE id=?', b.codigo_validacao, id);
    evento(user?.id, 'código de validação', nome);
  }
  if ('estado' in b && b.estado !== s.estado) {
    if (b.estado !== 'F') throw erro(409, 'Uma série fechada não se reabre: crie outra com um identificador novo');
    run("UPDATE series_fiscais SET estado='F' WHERE id=?", id);
    evento(user?.id, 'série fechada', nome);
  }
  return { ...get('SELECT * FROM series_fiscais WHERE id=?', id), aviso };
}
// identificador por omissão ainda livre: base, base.R1, base.R2… (os identificadores nunca se reutilizam)
function identificadorLivre(tipo, base) {
  for (let n = 0; ; n++) {
    const ident = n ? `${base}.R${n}` : base;
    if (!get('SELECT 1 FROM series_fiscais WHERE tipo_doc=? AND identificador=?', tipo, ident)) return ident;
  }
}
function serieParaEmitir(tipo, data, formacao, user) {
  const amb = ambiente(), ts = formacao ? 'F' : 'N', ano = data.slice(0, 4);
  const ativas = all("SELECT * FROM series_fiscais WHERE tipo_doc=? AND ambiente=? AND tipo_serie=? AND estado='A' ORDER BY id DESC", tipo, amb, ts);
  // a do ano do documento; senão, em produção qualquer ativa, em preparação só uma criada pelo administrador (as automáticas são uma por ano)
  const s = ativas.find(x => x.identificador.includes(ano)) || ativas.find(x => amb === 'producao' || !/^[PF]\d{4}(\.R\d+)?$/.test(x.identificador));
  if (amb === 'producao') {
    const onde = 'Configuração › Faturação certificada › Séries';
    if (!s) throw erro(409, `Não há série ativa${formacao ? ' de formação' : ''} para ${TIPOS[tipo]} (${tipo}). Comunique-a no Portal das Finanças e crie-a em ${onde}.`);
    if (!s.codigo_validacao) throw erro(409, `A série ${tipo} ${s.identificador} ainda não tem código de validação da AT: sem ele não se pode emitir. Cole-o em ${onde}.`);
    return s;
  }
  if (s) return s;
  // preparação: uma série por ano criada quando faz falta (P<ANO>; formação F<ANO>), sem código de validação (ATCUD "0")
  const id = ins('series_fiscais', { tipo_doc: tipo, identificador: identificadorLivre(tipo, (formacao ? 'F' : 'P') + ano), ambiente: amb, tipo_serie: ts, classe: CLASSES[tipo], criado_por: user?.id });
  const nova = get('SELECT * FROM series_fiscais WHERE id=?', id);
  evento(user?.id, 'série criada', `${tipo} ${nova.identificador} (${amb}${formacao ? ', formação' : ''}, automática)`);
  return nova;
}

// ---------- emissão ----------
function meio(p, c) {
  if (p.mecanismo) {
    if (!COD_SAFT.includes(p.mecanismo)) throw erro(400, 'Meio de pagamento inválido');
    return { mecanismo: p.mecanismo, metodo: p.metodo || Object.keys(MECANISMOS).find(n => MECANISMOS[n] === p.mecanismo) || p.mecanismo };
  }
  const metodo = String(p.metodo || 'Numerário').slice(0, 40);
  const k = Object.keys(MECANISMOS).find(n => n.toLowerCase() === metodo.toLowerCase());
  return { metodo, mecanismo: /^mb ?way$/i.test(metodo) ? (COD_SAFT.includes(c.fiscal_mbway) ? c.fiscal_mbway : 'OU') : k ? MECANISMOS[k] : 'OU' };
}
// snapshot do adquirente à data da emissão (a 2.ª via sai igual mesmo que a ficha mude)
function adquirente(e) {
  if (e.faturar_entidade) {
    const ent = get('SELECT * FROM entidades WHERE id=?', e.entidade_id);
    if (!ent) throw erro(400, 'Escolha a entidade a faturar');
    const nif = String(ent.nif || '').replace(/\s/g, '');
    if (!nif || nif === '999999990') throw erro(400, `Para faturar à entidade "${ent.nome}" é obrigatório o NIF dela (preencha-o na tabela de entidades)`);
    D.validarNif(nif);
    return { cliente_nome: ent.nome, cliente_nif: nif, cliente_pais: 'PT' };
  }
  const p = get('SELECT nome, nif, morada, cod_postal, localidade FROM pacientes WHERE id=?', e.paciente_id);
  if (!p) throw erro(400, 'Escolha o paciente');
  const nif = String(e.nif ?? p.nif ?? '').replace(/\s/g, '');
  if (nif && nif !== '999999990') D.validarNif(nif);
  // sem NIF: consumidor final (999999990); o nome fica para a ficha e para a 2.ª via
  return { cliente_nome: p.nome, cliente_nif: nif || '999999990', cliente_morada: p.morada, cliente_cp: p.cod_postal, cliente_localidade: p.localidade, cliente_pais: 'PT' };
}

// Emite um documento numa só transação e devolve o id. e: { tipo, paciente_id, linhas: [{ descricao, qtd?, preco, desconto_pct?, iva (taxa),
//   iva_id?, iva_codigo?, regiao?, isencao_cod?, isencao_motivo?, servico_id?, tratamento_id?, dente?, produto_codigo?, unidade?, oferta_motivo?, ref_documento? }],
//   data?, data_prestacao?, nif?, entidade_id?, faturar_entidade?, medico_id?, notas?, origem?, ref_documento_id?, ref_motivo?,
//   pagamentos?: [{ valor, mecanismo | metodo, documento_id?, notas? }], formacao?, confirmar_relogio? }
function emitir(e, user) {
  const tipo = e.tipo, classe = CLASSES[tipo];
  if (!classe) throw erro(400, 'Tipo de documento inválido');
  const c = cfg(), formacao = e.formacao ? 1 : 0, fiscal = classe !== 'PY';
  if (c.fiscal_bloqueio === '1') throw erro(409, 'Emissão bloqueada: a verificação de integridade encontrou problemas na faturação. O administrador tem de os analisar e registar um relato em Configuração › Faturação certificada.', 'integridade');

  let origem = null;
  if (tipo === 'NC' || tipo === 'ND') {
    if (!e.ref_documento_id) throw erro(400, `A ${TIPOS[tipo]} tem de referir o documento de origem`);
    origem = get('SELECT * FROM documentos WHERE id=?', e.ref_documento_id);
    if (!origem || origem.estado !== 'emitido' || !DEBITO.includes(origem.tipo)) throw erro(400, 'Documento de origem inválido ou anulado');
    if (Number(origem.paciente_id) !== Number(e.paciente_id)) throw erro(400, 'O documento de origem é de outro paciente');
    if ((origem.formacao || 0) !== formacao) throw erro(400, 'Documentos de formação só se referem a documentos de formação');
  }
  if (!e.paciente_id) throw erro(400, 'Escolha o paciente');
  // motivo da NC (R4, Ofício-Circulado 25120/2026): altera valor ou imposto; erros formais corrigem-se anulando
  const refMotivo = tipo === 'NC' ? e.ref_motivo || 'outro' : null;
  if (refMotivo === 'erro') throw erro(400, 'Uma nota de crédito não serve para corrigir erros nos dados (NIF, nome, descrição): anule o documento e emita um novo com os dados certos.');
  if (refMotivo && !MOTIVOS_NC.includes(refMotivo)) throw erro(400, 'Motivo da nota de crédito inválido (devolução, desconto posterior, rescisão ou outro)');

  const data = e.data || hoje();
  const dt = new Date(String(data) + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data)) || isNaN(dt) || dt.toISOString().slice(0, 10) !== data) throw erro(400, 'Data inválida');
  if (data > hoje()) throw erro(400, 'A data do documento não pode ser futura');

  let tb = 0, ti = 0;
  const linhas = (Array.isArray(e.linhas) ? e.linhas : []).filter(l => l && l.descricao).map(l => {
    const nome = String(l.descricao).slice(0, 60);
    const qtd = l.qtd == null || l.qtd === '' ? 1 : Number(l.qtd), preco = Number(l.preco) || 0, desc = Number(l.desconto_pct) || 0, taxa = fiscal ? Number(l.iva) || 0 : 0;
    if (!(qtd > 0 && Number.isFinite(qtd))) throw erro(400, `Quantidade inválida em "${nome}"`);
    if (!(preco >= 0 && Number.isFinite(preco))) throw erro(400, `Preço inválido em "${nome}": não há valores negativos`);
    if (!(desc >= 0 && desc <= 100)) throw erro(400, `Desconto inválido em "${nome}" (0 a 100 %)`);
    if (!(taxa >= 0 && taxa < 100)) throw erro(400, `Taxa de IVA inválida em "${nome}"`);
    const cod = fiscal && l.isencao_cod || null, mot = fiscal && l.isencao_motivo || null;
    if (fiscal && taxa === 0 && !(/^M\d\d$/.test(cod || '') && mot && mot.length >= 6 && mot.length <= 60)) {
      throw erro(400, `Linha com IVA a 0% sem motivo de isenção válido em "${nome}" (código e texto de 6 a 60 caracteres). Configure-o na tabela de IVA.`);
    }
    if (taxa > 0 && (cod || mot)) throw erro(400, `"${nome}" tem taxa de IVA e motivo de isenção: só as linhas a 0 % levam motivo`);
    const base = r2(qtd * preco * (1 - desc / 100)), imposto = r2(base * taxa / 100);
    tb += base; ti += imposto;
    return { servico_id: l.servico_id || null, tratamento_id: l.tratamento_id || null, descricao: l.descricao, dente: l.dente || null, qtd, preco, desconto_pct: desc, iva: taxa,
      total: r2(base + imposto), iva_id: l.iva_id || null, isencao_cod: cod, isencao_motivo: mot, unidade: l.unidade || 'UN',
      produto_codigo: l.produto_codigo || (l.servico_id && (get('SELECT codigo FROM servicos WHERE id=?', l.servico_id)?.codigo || 'S' + l.servico_id)) || null,
      iva_codigo: fiscal ? l.iva_codigo || (taxa === 0 ? 'ISE' : 'NOR') : null, desconto_valor: r2(qtd * preco - base), oferta_motivo: l.oferta_motivo || null,
      ref_documento: l.ref_documento || origem?.numero || null, ref_motivo: refMotivo, base, imposto, regiao: l.regiao };
  });
  if (!linhas.length) throw erro(400, 'O documento não tem linhas');
  tb = r2(tb); ti = r2(ti);
  const total = r2(tb + ti);
  const limFS = Math.min(Number(c.fiscal_fs_limite) || 100, 100);
  if (tipo === 'FS' && total > limFS) throw erro(400, `A fatura simplificada só pode ser usada até ${limFS} € em prestações de serviços (art. 40.º do CIVA). Use fatura-recibo.`);
  // total zero só numa fatura em que tudo é oferta (desconto de 100 % com motivo)
  if (!(total > 0) && !(fiscal && linhas.every(l => l.oferta_motivo))) throw erro(400, 'O total do documento deve ser superior a zero');

  const pags = (Array.isArray(e.pagamentos) ? e.pagamentos : []).map(p => {
    const valor = r2(p.valor);
    if (!(valor > 0)) throw erro(400, 'Valor de pagamento inválido');
    return { ...meio(p, c), valor, documento_id: p.documento_id || null, notas: p.notas || null };
  });
  const recebido = r2(pags.reduce((a, p) => a + p.valor, 0));
  if (pags.length && !['FR', 'FS', 'RG'].includes(tipo)) throw erro(400, 'Este tipo de documento não regista pagamentos: emita um recibo');
  if ((tipo === 'FR' || tipo === 'RG') && Math.abs(recebido - total) > 0.004) {
    throw erro(400, `Os pagamentos (${dec2(recebido)} €) têm de somar o total do documento (${dec2(total)} €). Se o pagamento for parcial, emita fatura e depois recibo.`);
  }
  if (recebido > total + 0.004) throw erro(400, 'Os pagamentos excedem o total do documento');

  if (tipo === 'NC') {
    const creditado = tid => get(`SELECT COALESCE(SUM(l.total),0) v FROM documento_linhas l JOIN documentos d ON d.id=l.documento_id
      WHERE d.ref_documento_id=? AND d.tipo='NC' AND d.estado='emitido' AND (? IS NULL OR l.tratamento_id=?)`, origem.id, tid, tid).v;
    const resta = r2(origem.total - creditado(null));
    if (total > resta + 0.004) throw erro(400, `A nota de crédito não pode exceder o valor por creditar do documento de origem (${dec2(resta)} €)`);
    // por linha: o que se credita num tratamento não passa do que a linha dele vale na origem (menos o já creditado)
    const porTrat = new Map();
    for (const l of linhas) if (Number.isInteger(Number(l.tratamento_id)) && l.tratamento_id) porTrat.set(Number(l.tratamento_id), r2((porTrat.get(Number(l.tratamento_id)) || 0) + l.total));
    for (const [tid, v] of porTrat) {
      const lo = get('SELECT COUNT(*) n, COALESCE(SUM(total),0) v, MAX(descricao) descricao FROM documento_linhas WHERE documento_id=? AND tratamento_id=?', origem.id, tid);
      const restaLinha = r2(lo.v - creditado(tid));
      if (lo.n && v > restaLinha + 0.004) throw erro(400, `A nota de crédito excede o valor por creditar da linha "${lo.descricao}" (${dec2(restaLinha)} €)`);
    }
  }

  // relógio atrasado em relação ao último documento (de qualquer série): só com confirmação (R1)
  const sed = agoraLocal();
  const ultimoGlobal = get('SELECT MAX(ultimo_system_entry) m FROM series_fiscais').m;
  if (ultimoGlobal && sed < ultimoGlobal && !e.confirmar_relogio) {
    throw erro(409, `O relógio do servidor (${sed.replace('T', ' ')}) está atrasado em relação ao último documento emitido (${ultimoGlobal.replace('T', ' ')}). Acerte a data e a hora, ou confirme para emitir assim mesmo.`, 'relogio');
  }

  const id = emTx(() => {
    const cli = adquirente(e);
    const serie = serieParaEmitir(tipo, data, formacao, user);
    const ult = get('SELECT data FROM documentos WHERE serie_id=? AND seq=?', serie.id, serie.ultimo);
    if (ult && data < ult.data) throw erro(400, `A data não pode ser anterior à do último documento desta série (${dataPt(ult.data)})`);
    const seq = serie.ultimo + 1, numero = `${tipo} ${serie.identificador}/${seq}`;
    let hash = null, hash_control = null;
    if (fiscal) { // os recibos (Payments) não são assinados
      const k = chavePrivada();
      if (!k) throw erro(409, 'Chave privada de assinatura em falta: reponha a pasta fiscal/ da cópia de segurança');
      hash = crypto.sign('RSA-SHA1', Buffer.from(mensagemAssinar({ data, system_entry_date: sed, numero, total, hash_anterior: serie.ultimo_hash })), k).toString('base64');
      hash_control = String(c.fiscal_chave_versao || 1);
    }
    const at = atcud(serie.codigo_validacao, seq);
    if (serie.ambiente === 'producao' && at === '0') throw erro(409, 'Série sem código de validação da AT: não se pode emitir'); // nunca ATCUD:0 em produção
    const cab = { tipo, numero, data, total_iva: ti, total, hash, atcud: at, ...cli };
    const qr = stringQR({ ...cab, linhas, emitente_nif: String(c.clinica_nif || '').replace(/\D/g, ''), cert: serie.ambiente === 'producao' ? Number(c.fiscal_cert_numero) || 0 : 0 });
    const docId = ins('documentos', { ...cab, paciente_id: e.paciente_id, entidade_id: e.entidade_id, medico_id: e.medico_id, total_base: tb, estado: 'emissao',
      ref_documento_id: origem?.id || e.ref_documento_id, notas: e.notas, user_id: user?.id, serie_id: serie.id, seq, hash_control, system_entry_date: sed, qr,
      ambiente: serie.ambiente, legado: 0, data_prestacao: e.data_prestacao || data, origem: e.origem, impressoes: 0, formacao });
    for (const { base, imposto, regiao, ...l } of linhas) ins('documento_linhas', { documento_id: docId, ...l });
    run("UPDATE documentos SET estado='emitido' WHERE id=?", docId); // daqui em diante os triggers não deixam mexer
    run('UPDATE series_fiscais SET ultimo=?, ultimo_hash=?, ultimo_system_entry=? WHERE id=?', seq, hash, sed, serie.id);
    // formação: não mexe na caixa nem nos saldos
    if (!formacao) for (const p of pags) ins('pagamentos', { paciente_id: e.paciente_id, documento_id: tipo === 'RG' ? p.documento_id : docId, recibo_id: docId, data, valor: p.valor, metodo: p.metodo, mecanismo: p.mecanismo, notas: p.notas });
    D.aposCommit.push(guardarEstado);
    D.log(user?.id, `emitir ${tipo}`, numero);
    return docId;
  });
  return id;
}

// Anula: estado + data/utilizador/motivo; o documento mantém número, hash e linhas. Proibido com NC/ND ou recibo ativos.
function anular(id, motivo, user) {
  const d = get('SELECT * FROM documentos WHERE id=?', id);
  if (!d) throw erro(404, 'Documento não encontrado');
  if (d.legado === 1) throw erro(409, 'Documento anterior à faturação certificada: fica como está, só para consulta');
  if (d.estado !== 'emitido') throw erro(400, 'Documento já anulado');
  motivo = String(motivo || '').trim().slice(0, 200);
  if (!motivo) throw erro(400, 'Indique o motivo da anulação');
  const dep = get("SELECT numero FROM documentos WHERE ref_documento_id=? AND estado='emitido' AND tipo NOT IN ('RC','RG')", id)
    || get("SELECT d.numero FROM pagamentos pg JOIN documentos d ON d.id=pg.recibo_id WHERE pg.documento_id=? AND pg.recibo_id<>? AND pg.estado='ativo'", id, id);
  if (dep) throw erro(409, `Anule primeiro o documento ${dep.numero}, que depende deste`);
  emTx(() => {
    run("UPDATE documentos SET estado='anulado', estado_em=?, estado_por=?, estado_motivo=? WHERE id=?", agoraLocal(), user?.id ?? null, motivo, id);
    run("UPDATE pagamentos SET estado='anulado' WHERE recibo_id=?", id);
  });
  D.log(user?.id, 'anular documento', d.numero);
}

// ---------- integridade ----------
// Percorre as séries: sequência sem falhas, número certo, total = linhas, assinatura válida e encadeada.
// completo=false (arranque): só os últimos 50 de cada série, mais as contagens.
function verificar({ completo = true } = {}, user) {
  const problemas = [], pub = chavePublica();
  let verificados = 0;
  if (!pub) problemas.push({ serie: null, numero: null, problema: 'Chave privada de assinatura em falta (reponha a pasta fiscal/ da cópia de segurança)' });
  for (const s of all('SELECT * FROM series_fiscais ORDER BY id')) {
    const serie = `${s.tipo_doc} ${s.identificador}`, p = (numero, problema) => problemas.push({ serie, numero, problema });
    const ini = s.num_inicial || 1;
    const r = get('SELECT COUNT(*) n, MIN(seq) mi, MAX(seq) ma FROM documentos WHERE serie_id=?', s.id);
    if (r.n !== s.ultimo - ini + 1 || (r.n && (r.mi !== ini || r.ma !== s.ultimo))) p(null, 'Sequência com falhas: faltam documentos na série');
    const desde = completo ? ini : Math.max(ini, s.ultimo - 49);
    let anterior = desde > ini ? get('SELECT hash FROM documentos WHERE serie_id=? AND seq=?', s.id, desde - 1)?.hash : null, esperado = desde;
    for (const d of all('SELECT d.*, (SELECT COALESCE(SUM(total),0) FROM documento_linhas WHERE documento_id=d.id) soma FROM documentos d WHERE serie_id=? AND seq>=? ORDER BY seq', s.id, desde)) {
      verificados++;
      if (d.seq !== esperado) p(d.numero, `Falta o documento n.º ${esperado} antes deste`);
      esperado = d.seq + 1;
      if (d.numero !== `${serie}/${d.seq}` || d.tipo !== s.tipo_doc) p(d.numero, 'O número não corresponde à série');
      if (Math.abs(d.soma - d.total) > 0.005) p(d.numero, 'O total não corresponde às linhas');
      if (s.classe === 'PY') continue;
      const valida = pub && typeof d.hash === 'string' && d.hash.length === 172
        && crypto.verify('RSA-SHA1', Buffer.from(mensagemAssinar({ ...d, hash_anterior: anterior })), pub, Buffer.from(d.hash, 'base64'));
      if (!valida) p(d.numero, 'Assinatura inválida: documento alterado por fora da aplicação ou cadeia quebrada');
      anterior = d.hash;
      if (d.seq === s.ultimo && d.hash !== s.ultimo_hash) p(d.numero, 'O último hash da série não corresponde ao último documento');
    }
  }
  if (get('SELECT 1 FROM documentos WHERE legado IS NOT 1 AND serie_id IS NULL LIMIT 1')) problemas.push({ serie: null, numero: null, problema: 'Há documentos fora de qualquer série' });

  const c = cfg(), ok = !problemas.length;
  let aceites = []; try { aceites = JSON.parse(c.fiscal_integridade_aceites || '[]'); } catch { /* fica vazio */ }
  const novos = problemas.filter(x => !aceites.includes(chaveProblema(x)));
  const bloqueada = novos.length > 0;
  if (bloqueada && c.fiscal_bloqueio !== '1') evento(user?.id, 'falha de integridade', novos.slice(0, 10).map(x => [x.serie, x.numero, x.problema].filter(Boolean).join(' — ')).join('; ').slice(0, 1000));
  setCfg('fiscal_bloqueio', bloqueada ? '1' : '0');
  setCfg('fiscal_integridade', JSON.stringify({ quando: agoraLocal(), ok, completo, verificados, problemas: problemas.slice(0, 100) }));
  return { ok, completo, verificados, problemas, bloqueada };
}
const chaveProblema = x => `${x.serie}|${x.numero}|${x.problema}`;
// Relato do administrador (art. 11.º): os problemas conhecidos ficam registados e deixam de bloquear; um problema novo volta a bloquear.
function relatar(texto, user) {
  texto = String(texto || '').trim();
  if (texto.length < 20) throw erro(400, 'Descreva o que aconteceu e o que foi feito (pelo menos 20 caracteres)');
  const v = verificar({}, user);
  setCfg('fiscal_integridade_aceites', JSON.stringify(v.problemas.map(chaveProblema)));
  setCfg('fiscal_bloqueio', '0');
  evento(user?.id, 'relato de integridade', texto.slice(0, 2000));
  return { ...v, bloqueada: false };
}

// ---------- reposição de cópias ----------
// estado.json guarda, fora da BD, o último número de cada série. Só se escreve depois do COMMIT (D.aposCommit).
function guardarEstado() {
  try {
    const series = {};
    for (const s of all('SELECT id, ultimo FROM series_fiscais')) series[s.id] = s.ultimo;
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(F_ESTADO + '.tmp', JSON.stringify({ series }), { mode: 0o600 });
    fs.renameSync(F_ESTADO + '.tmp', F_ESTADO);
  } catch (e) { console.error('fiscal: não foi possível gravar estado.json:', e.message); }
}
// BD atrás do estado.json = foi reposta uma cópia antiga: conta, fecha as séries afetadas e abre outras (R1 2.5)
function detetarReposicao() {
  let est; try { est = JSON.parse(fs.readFileSync(F_ESTADO, 'utf8')); } catch { return; }
  const afetadas = Object.entries(est.series || {}).map(([id, ultimo]) => ({ ultimo, id: Number(id), s: get('SELECT * FROM series_fiscais WHERE id=?', Number(id)) }))
    .filter(x => !x.s || x.s.ultimo < x.ultimo);
  if (!afetadas.length) return;
  D.tx(() => {
    setCfg('fiscal_reposicoes', (Number(cfg().fiscal_reposicoes) || 0) + 1);
    evento(null, 'reposição detetada', afetadas.map(x => x.s ? `${x.s.tipo_doc} ${x.s.identificador}: a base de dados vai em ${x.s.ultimo}, já tinha sido emitido o ${x.ultimo}` : `série ${x.id} em falta`).join('; ').slice(0, 1000));
    for (const { s } of afetadas) if (s && s.estado === 'A') {
      run("UPDATE series_fiscais SET estado='F' WHERE id=?", s.id);
      // a nova série fica sem código de validação: em produção só emite depois de comunicada à AT
      ins('series_fiscais', { tipo_doc: s.tipo_doc, identificador: identificadorLivre(s.tipo_doc, s.identificador.replace(/\.R\d+$/, '')), ambiente: s.ambiente, tipo_serie: s.tipo_serie, classe: s.classe });
    }
  });
}

// ---------- ambientes e configuração ----------
function checklist(c = cfg()) {
  const nifOk = n => { try { D.validarNif(n); return !!n; } catch { return false; } };
  const cp = String(c.clinica_cp || ''), localidade = c.clinica_localidade || cp.replace(/^\d{4}-\d{3}\s*/, '');
  const faltam = ['FT', 'FR', 'NC', 'RG', 'OR'].filter(t => !get("SELECT 1 FROM series_fiscais WHERE tipo_doc=? AND ambiente='producao' AND tipo_serie='N' AND estado='A' AND codigo_validacao IS NOT NULL", t));
  return [
    { item: 'N.º de certificado do programa atribuído pela AT', ok: Number(c.fiscal_cert_numero) > 0 },
    { item: 'NIF e nome do produtor do programa', ok: nifOk(c.fiscal_produtor_nif) && !!c.fiscal_produtor_nome },
    { item: 'Dados da clínica: nome, NIF válido, morada, código postal (NNNN-NNN) e localidade', ok: !!c.clinica_nome && nifOk(String(c.clinica_nif || '').replace(/\s/g, '')) && !!c.clinica_morada && /^\d{4}-\d{3}\b/.test(cp) && !!localidade.trim() },
    { item: 'Chave privada de assinatura', ok: !!chavePrivada() },
    { item: 'Séries de produção FT, FR, NC, RG e OR com código de validação da AT', ok: !faltam.length, detalhe: faltam.length ? 'Faltam: ' + faltam.join(', ') : '' },
  ];
}
function estado() {
  const c = cfg(), chk = checklist(c);
  let integridade; try { integridade = JSON.parse(c.fiscal_integridade); } catch { integridade = verificar({ completo: false }); }
  return { ambiente: ambiente(), cert_numero: Number(c.fiscal_cert_numero) || 0, chave_versao: Number(c.fiscal_chave_versao) || 0, chave_presente: !!chavePrivada(),
    checklist: chk, pronto: chk.every(x => x.ok), integridade, bloqueada: cfg().fiscal_bloqueio === '1', reposicoes: Number(c.fiscal_reposicoes) || 0 };
}
// sem caminho de volta: fecha as séries de preparação e passa a emitir só nas de produção
function entrarProducao(user) {
  if (ambiente() === 'producao') throw erro(409, 'A aplicação já está em produção');
  const falta = checklist().filter(x => !x.ok);
  if (falta.length) throw erro(409, 'Ainda não é possível entrar em produção. Falta: ' + falta.map(x => x.item + (x.detalhe ? ` (${x.detalhe})` : '')).join('; '));
  D.tx(() => {
    run("UPDATE series_fiscais SET estado='F' WHERE ambiente='preparacao'");
    setCfg('fiscal_ambiente', 'producao');
    evento(user?.id, 'entrada em produção', `certificado n.º ${cfg().fiscal_cert_numero}`);
  });
  return estado();
}
const config = () => { const c = cfg(); return Object.fromEntries(Object.keys(CFG).map(k => [k, c[k] ?? CFG[k]])); };
// o ambiente não se muda aqui (só por entrarProducao)
function guardarConfig(b, user) {
  const novo = {}, tem = k => k in b;
  if (tem('fiscal_cert_numero')) {
    const n = Number(b.fiscal_cert_numero);
    if (!Number.isInteger(n) || n < 0 || n > 9999 || (n === 0 && ambiente() === 'producao')) throw erro(400, 'N.º de certificado inválido (1 a 9999; 0 enquanto não houver certificado)');
    novo.fiscal_cert_numero = n;
  }
  if (tem('fiscal_produtor_nif')) { novo.fiscal_produtor_nif = String(b.fiscal_produtor_nif || '').replace(/\s/g, ''); D.validarNif(novo.fiscal_produtor_nif); }
  if (tem('fiscal_produtor_nome')) novo.fiscal_produtor_nome = String(b.fiscal_produtor_nome || '').trim().slice(0, 100);
  if (tem('fiscal_mbway')) { if (!COD_SAFT.includes(b.fiscal_mbway)) throw erro(400, 'Código SAF-T do MB WAY inválido'); novo.fiscal_mbway = b.fiscal_mbway; }
  if (tem('fiscal_fs_limite')) {
    const n = Number(b.fiscal_fs_limite);
    if (!(n > 0 && n <= 100)) throw erro(400, 'O limite da fatura simplificada tem de estar entre 0 e 100 € (art. 40.º do CIVA)');
    novo.fiscal_fs_limite = n;
  }
  if (tem('oferta_modo')) { if (!['registo', 'fatura'].includes(b.oferta_modo)) throw erro(400, 'Modo de oferta inválido'); novo.oferta_modo = b.oferta_modo; }
  if (tem('oferta_isencao')) { if (!['M99', 'M07'].includes(b.oferta_isencao)) throw erro(400, 'Código de isenção das ofertas inválido (M99 ou M07)'); novo.oferta_isencao = b.oferta_isencao; }
  for (const [k, v] of Object.entries(novo)) setCfg(k, v);
  if (Object.keys(novo).length) evento(user?.id, 'configuração fiscal', Object.keys(novo).join(', '));
  return config();
}

// Dados mestres bloqueados depois de haver documentos (R1 3.3.3–3.3.5). novo = null: apagar.
function dadosMestres(tabela, id, novo) {
  const limpo = v => String(v || '').replace(/\s/g, '');
  if (tabela === 'pacientes' && novo && 'nif' in novo) {
    const antes = limpo(get('SELECT nif FROM pacientes WHERE id=?', id)?.nif);
    if (antes && antes !== '999999990' && limpo(novo.nif) !== antes && get('SELECT 1 FROM documentos WHERE paciente_id=? AND legado IS NOT 1 LIMIT 1', id)) {
      throw erro(409, 'O NIF não se altera depois de haver documentos emitidos para este paciente. Se o documento saiu com o NIF errado, anule-o e emita outro.');
    }
  }
  if (tabela === 'servicos' && (!novo || 'nome' in novo)) {
    const s = get('SELECT nome FROM servicos WHERE id=?', id);
    if (s && (!novo || novo.nome !== s.nome) && get('SELECT 1 FROM documento_linhas l JOIN documentos d ON d.id=l.documento_id WHERE l.servico_id=? AND d.legado IS NOT 1 LIMIT 1', id)) {
      throw erro(409, 'Este tratamento já consta de documentos emitidos: a designação não se altera nem se apaga. Desative-o e crie outro.');
    }
  }
}

// ---------- administração (só administradores: o server.js valida antes de chamar) ----------
function api(m, recurso, id, body, user, res) {
  switch (`${m} ${recurso}`) {
    case 'GET config': return config();
    case 'PUT config': return guardarConfig(body, user);
    case 'GET estado': return estado();
    case 'GET chave-publica': // PEM em .txt, para anexar à Modelo 24
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="chave-publica.txt"' });
      res.end(chavePublicaPem()); return undefined;
    case 'GET series': return all('SELECT * FROM series_fiscais ORDER BY estado, tipo_doc, id');
    case 'POST series': return criarSerie(body, user);
    case 'PUT series': if (id) return alterarSerie(id, body, user); break;
    case 'POST producao': return entrarProducao(user);
    case 'POST verificar': return body.relato != null ? relatar(body.relato, user) : verificar({}, user);
    case 'GET eventos': return all('SELECT e.*, u.nome user_nome FROM fiscal_eventos e LEFT JOIN users u ON u.id=e.user_id ORDER BY e.id DESC LIMIT 1000');
  }
  throw erro(404, 'Rota não encontrada');
}

// arranque do servidor: configuração por omissão, triggers, chave, reposição de cópias e verificação rápida
function arranque() {
  for (const [k, v] of Object.entries(CFG)) run('INSERT OR IGNORE INTO config VALUES (?,?)', k, v);
  D.triggersFiscais();
  chavePrivada();
  detetarReposicao();
  guardarEstado();
  return verificar({ completo: false });
}

module.exports = { emitir, anular, verificar, stringQR, chavePublicaPem, seriesAtivas, MECANISMOS, TIPOS, CLASSES,
  mensagemAssinar, atcud, validarIdentificador, validarCodigo, dadosMestres, api, arranque, r2 };
