'use strict';
// Impressão dos documentos (docs/spec-faturacao-certificada.md §5; R1 "Impressão", R3 ATCUD/QR).
// O HTML é feito aqui, só a partir do que está gravado (snapshot do cliente, linhas, string do QR congelada): o layout é do produtor.
// As páginas são cortadas no servidor (alturas estimadas em mm) para haver "Página X de Y", "A transportar / Transportado",
// ATCUD em todas as páginas e totais só na última, em qualquer browser.
const fs = require('node:fs'), path = require('node:path');
const D = require('./db');
const { get, all, run } = D;
const { qrSvg } = require('./qr');
const FISCAL = require('./fiscal');
const { ofertaDecompor } = require('./cobranca');
const { TIPOS, r2 } = FISCAL; // o mesmo arredondamento da emissão

// logótipo da clínica no cabeçalho: o carregado em Configuração › Empresa / clínica (tabela ficheiros, 'logo.png') ou o que vem com a aplicação
// (ficheiro do pacote, só de leitura); vai embutido (a CSP do documento só aceita data:)
const C_LOGO = 'logo.png', F_LOGO_FABRICA = path.join(__dirname, 'public', 'img', 'logo.png');
// instalação local com o logótipo ainda em disco (versão anterior, ou cópia reposta na pasta de dados): passa para a base de dados
if (!D.remoto) {
  const f = path.join(D.DATA_DIR, 'logo.png');
  try { if (!D.lerFicheiro(C_LOGO)) { D.gravarFicheiro(C_LOGO, fs.readFileSync(f), 'image/png'); fs.rmSync(f, { force: true }); } } catch { /* sem ficheiro em disco */ }
}
// Cache em memória, válida enquanto o criado_em da linha for o mesmo (uma consulta pequena por documento; os bytes só se releem quando
// o logótipo muda, nesta ou noutra instância). → { proprio, dados: Buffer, uri } ou null (sem logótipo nenhum)
let logoCache = { chave: undefined, v: null };
function logotipo() {
  const chave = D.get('SELECT criado_em FROM ficheiros WHERE caminho=?', C_LOGO)?.criado_em ?? null;
  if (chave !== logoCache.chave) {
    let dados = null;
    try { dados = chave ? D.lerFicheiro(C_LOGO).conteudo : fs.readFileSync(F_LOGO_FABRICA); } catch { /* fica sem logótipo */ }
    logoCache = { chave, v: dados && { proprio: !!chave, dados, uri: 'data:image/png;base64,' + dados.toString('base64') } };
  }
  return logoCache.v;
}
const logo = () => logotipo()?.uri || '';
const H_LOGO = 14.5; // mm que o logótipo acrescenta ao cabeçalho

const erro = (status, msg) => Object.assign(new Error(msg), { status });
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const eur = v => (Number(v) || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' €';
const num = v => String(Number(v) || 0).replace('.', ',');
// datas e horas vêm da BD como texto: saem sempre escapadas
const dataPt = iso => esc(String(iso || '').slice(0, 10).split('-').reverse().join('/'));
// base de uma linha a partir do que ficou gravado (preço, quantidade e valor do desconto); os documentos antigos só têm a percentagem
const baseLinha = l => l.desconto_valor > 0 || !l.desconto_pct ? r2(r2(l.qtd * l.preco) - (l.desconto_valor || 0)) : r2(l.qtd * l.preco * (1 - l.desconto_pct / 100));
// desconto impresso: a percentagem se tiver no máximo 2 casas; senão o valor em € (um abate de adiantamento pode não ser uma percentagem redonda)
const desconto = l => !l.desconto_pct ? '' : Math.abs(l.desconto_pct * 100 - Math.round(l.desconto_pct * 100)) < 1e-6 || !(l.desconto_valor > 0) ? num(Math.round(l.desconto_pct * 100) / 100) + ' %' : eur(l.desconto_valor);
const json = t => { try { const o = JSON.parse(t); return o && typeof o === 'object' ? o : null; } catch { return null; } };
const SEM_NIF = '999999990';
const NAO_FATURA = ['OR', 'PF', 'RG', 'RC'];
const MOTIVO_NC = { devolucao: 'Devolução', desconto: 'Desconto posterior', rescisao: 'Rescisão', outro: 'Outro motivo' };
// rótulo do motivo da NC: a lista do núcleo fiscal (FISCAL.MOTIVOS_NC, pares chave/rótulo em objeto ou lista) se a exportar; senão o mapa local
function motivoNC(k) {
  const M = FISCAL.MOTIVOS_NC;
  const par = Array.isArray(M) ? M.find(x => (Array.isArray(x) ? x[0] : x?.chave ?? x?.k) === k) : null;
  return (Array.isArray(par) ? par[1] : par?.rotulo ?? par?.nome) || (M && !Array.isArray(M) && M[k]) || MOTIVO_NC[k] || k;
}
const MENCAO_PREP = 'Documento sem validade fiscal — programa em processo de certificação pela AT';
const AVISO_PREP = 'DOCUMENTO SEM VALIDADE FISCAL — programa em processo de certificação pela AT'; // caixa no cabeçalho de todas as páginas
const MENCAO_LEGADO = 'Documento anterior à faturação certificada — sem validade fiscal';
const MENCAO_FORMACAO = 'Documento emitido para fins de Formação';
const MENCAO_NAO_FATURA = 'Este documento não serve de fatura';

// ---------- paginação (mm) ----------
// Folha A4 com 13 mm de margem em cima e 11 mm em baixo: 273 mm úteis. Valores medidos no Chromium com folga (ver test/impressao.test.js).
const MM = { util: 273, cab1: 54, cabN: 10, aviso: 9.5, forte: 11, thead: 7, linha: 7.1, extra: 4.5, transporte: 7.1, rodape: 11, fecho: 52, nota: 4.6, assinaturas: 24 };
const CHARS = 42; // caracteres por linha de texto na coluna da descrição (por baixo, para a estimativa nunca ficar curta)
// n.º de linhas de texto que s ocupa numa coluna de `larg` caracteres médios (maiúsculas e letras largas contam mais)
const linhasTexto = (s, larg = CHARS) => String(s || '').split('\n').reduce((n, t) => n + Math.max(1, Math.ceil((t.length + 0.8 * (t.match(/[A-ZÀ-Ýmw@%&]/g) || []).length) / larg)), 0);

// alturas: altura estimada de cada linha; fecho: a do bloco final (totais, QR, notas); avisos: a das caixas de aviso do cabeçalho. Devolve [[índices da página 1], …];
// a última página pode não ter linhas (só o fecho). Cada página leva "a transportar" (menos a última) e "transportado" (menos a 1.ª).
function paginar(alturas, fecho, avisos = 0) {
  const cap = p => MM.util - (p ? MM.cabN : MM.cab1) - avisos - MM.thead - MM.rodape - (p ? MM.transporte : 0);
  const pags = [[]];
  let livre = cap(0);
  alturas.forEach((h, i) => {
    const resto = i === alturas.length - 1 ? 0 : MM.transporte; // se não for a última linha, tem de caber ainda o "a transportar"
    if (h + resto > livre && pags.at(-1).length) { pags.push([]); livre = cap(pags.length - 1); }
    pags.at(-1).push(i); livre -= h;
  });
  if (fecho > livre) pags.push([]);
  return pags;
}

// 1, 2, 3, 5 → "1 a 3 e 5"
function intervalos(ns) {
  const out = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i; while (ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i + 1 ? `${ns[i]} a ${ns[j]}` : j > i ? `${ns[i]}, ${ns[j]}` : String(ns[i])); i = j;
  }
  return out.length > 1 ? out.slice(0, -1).join(', ') + ' e ' + out.at(-1) : out[0] || '';
}

function carregar(id) {
  const d = get(`SELECT d.*, s.identificador serie, md.nome medico_nome, p.numero paciente_numero, p.nome p_nome, p.nif p_nif, p.morada p_morada,
    p.cod_postal p_cp, p.localidade p_localidade, o.validade or_validade, r.numero ref_numero, r.data ref_data
    FROM documentos d LEFT JOIN series_fiscais s ON s.id=d.serie_id LEFT JOIN medicos md ON md.id=d.medico_id LEFT JOIN pacientes p ON p.id=d.paciente_id
    LEFT JOIN orcamentos o ON o.documento_id=d.id LEFT JOIN documentos r ON r.id=d.ref_documento_id WHERE d.id=?`, id);
  if (!d) throw erro(404, 'Documento não encontrado');
  if (!['emitido', 'anulado'].includes(d.estado)) throw erro(409, 'Este documento ainda não foi emitido: não se imprime');
  d.linhas = all('SELECT * FROM documento_linhas WHERE documento_id=? ORDER BY id', id);
  d.pagamentos = all('SELECT metodo, ROUND(SUM(valor),2) valor FROM pagamentos WHERE recibo_id=? OR (recibo_id IS NULL AND documento_id=?) GROUP BY metodo ORDER BY MIN(id)', id, id);
  return d;
}

const CSS = `
@font-face{font-family:"IBM Plex Sans";font-weight:400 600;src:url("/fonts/ibm-plex-sans-latin.woff2") format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-weight:400;src:url("/fonts/ibm-plex-mono-400-latin.woff2") format("woff2")}
@page{size:A4;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font:9pt/1.38 "IBM Plex Sans","Segoe UI",Arial,sans-serif;color:#111;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pg{position:relative;width:210mm;height:296.6mm;padding:13mm 14mm 11mm;display:flex;flex-direction:column;break-after:page;page-break-after:always;overflow:visible;background:#fff}
.pg:last-of-type{break-after:auto;page-break-after:auto}
.mono{font-family:"IBM Plex Mono",Consolas,monospace;font-size:8.5pt}
.r{text-align:right}.nw{white-space:nowrap}
.cab{display:flex;justify-content:space-between;gap:10mm;border-bottom:.5pt solid #111;padding-bottom:3mm}
.emit{font-size:8pt;color:#333;max-width:95mm}
.logo{display:block;height:13mm;width:auto;margin-bottom:1.5mm}
.emit b{display:block;font-size:12.5pt;font-weight:600;color:#111;line-height:1.2;margin-bottom:1mm}
.doc{text-align:right}
.doc .via{font-size:8pt;letter-spacing:.08em;text-transform:uppercase;color:#333}
.doc h1{margin:0;font-size:15pt;font-weight:600;line-height:1.2}
.doc .n{font-size:11pt;font-weight:600}
.doc div{font-size:8.5pt}
.cabn{display:flex;justify-content:space-between;border-bottom:.5pt solid #111;padding-bottom:2mm;font-size:8.5pt}
.cli{display:flex;justify-content:space-between;gap:10mm;padding:4mm 0 3mm}
.cli .lbl,.lbl{font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
.cli b{font-size:10.5pt;font-weight:600}
.aviso{border:.5pt solid #111;padding:1.2mm 3mm;text-align:center;font-weight:600;margin:0 0 2mm}
.aviso.forte{border:1.5pt solid #000;color:#000;font-size:10pt;line-height:1.3;letter-spacing:.02em;padding:1.5mm 3mm}
.anul{border:1pt solid #9b1c1c;color:#9b1c1c;padding:1.2mm 3mm;margin:0 0 2mm;font-weight:600}
.marca{position:absolute;left:0;right:0;top:112mm;text-align:center;font-size:74pt;font-weight:600;letter-spacing:.12em;color:rgba(155,28,28,.13);transform:rotate(-24deg);pointer-events:none}
main{flex:1}
table{border-collapse:collapse;width:100%}
.ln{table-layout:fixed}
.ln th{font-size:7pt;letter-spacing:.06em;text-transform:uppercase;font-weight:600;color:#333;text-align:left;padding:1.6mm 1.5mm;border-bottom:.5pt solid #111}
.ln th.r{text-align:right}
.ln td{padding:1.2mm 1.5mm;border-bottom:.25pt solid #bbb;vertical-align:top;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ln tr{break-inside:avoid;page-break-inside:avoid}
.ln .sub{color:#444;font-size:8pt}
.ln .tr td{font-weight:600;border-bottom:.5pt solid #111}
.fim{display:flex;justify-content:space-between;align-items:flex-start;gap:10mm;margin-top:5mm;break-inside:avoid}
.qr{padding:0 4mm 0 0}
.qr .mono{margin-bottom:.8mm}
.qr svg{display:block}
.tot{width:84mm}
.tot td,.tot th{padding:.9mm 1.5mm;font-variant-numeric:tabular-nums}
.tot th{font-size:7pt;letter-spacing:.06em;text-transform:uppercase;font-weight:600;color:#333;border-bottom:.25pt solid #bbb}
.tot .g td{border-top:.5pt solid #111;font-size:12pt;font-weight:600;padding-top:1.6mm}
.obs{margin-top:4mm}
.obs p{margin:0 0 1mm}
.ass{display:flex;justify-content:space-between;margin-top:14mm;font-size:8.5pt}
.ass div{width:70mm;border-top:.5pt solid #111;padding-top:1mm;text-align:center}
footer{border-top:.5pt solid #111;padding-top:1.6mm;font-size:7.5pt;color:#222;display:flex;justify-content:space-between;gap:6mm;align-items:flex-end}
footer .m{max-width:128mm}
@media screen{body{background:#e4e5e7;padding:10px 0}.pg{margin:0 auto 10px;box-shadow:0 0 0 1px #c9ccd1}}
`;

// HTML completo e autónomo do documento. via: 2 força "2.ª via"; de resto sai do contador de impressões ("Original" só enquanto for 0).
// intro: HTML (já escapado) posto antes da 1.ª página — o texto do e-mail.
function documentoHtml(id, { via, intro = '' } = {}) {
  const d = carregar(id), cfg = D.getConfig();
  const legado = d.legado === 1, anulado = d.estado === 'anulado', recibo = d.tipo === 'RG' || d.tipo === 'RC';
  const tipoNome = TIPOS[d.tipo] || (d.tipo === 'RC' ? 'Recibo' : d.tipo);
  const segunda = Number(via) === 2 || (d.impressoes || 0) > 0; // depois de impresso ou enviado já não há outro "Original", peça-se o que se pedir
  const viaTxt = segunda ? '2.ª via' : 'Original';
  const comIva = d.linhas.some(l => l.iva > 0);
  const hora = ['OR', 'PF'].includes(d.tipo) && d.system_entry_date ? ' ' + esc(String(d.system_entry_date).slice(11, 16)) : '';
  const prep = !legado && d.ambiente !== 'producao';
  const LOGO = logo();
  // emitente e médico como ficaram gravados na emissão (documentos.emitente); os documentos anteriores a esse registo usam os dados atuais
  const E = json(d.emitente) || { ...cfg, medico_nome: d.medico_nome };

  // emitente: a clínica; em formação, o produtor do programa (R1)
  const emit = d.formacao
    ? `<b>${esc(cfg.fiscal_produtor_nome || E.clinica_nome)}</b>NIF ${esc(cfg.fiscal_produtor_nif || E.clinica_nif)}`
    : `${LOGO ? `<img class="logo" src="${LOGO}" alt="">` : ''}<b>${esc(E.clinica_nome)}</b>${[E.clinica_morada, E.clinica_cp].filter(Boolean).map(esc).join('<br>')}<br>NIF ${esc(E.clinica_nif)}`
      + [E.clinica_telefone && 'Tel. ' + E.clinica_telefone, E.clinica_email].filter(Boolean).map(v => ' · ' + esc(v)).join('')
      + (E.clinica_ers ? `<br>ERS n.º ${esc(E.clinica_ers)}` : '')
      + (E.clinica_capital || E.clinica_crc ? '<br>' + [E.clinica_capital && 'Capital social ' + E.clinica_capital, E.clinica_crc && 'CRC ' + E.clinica_crc].filter(Boolean).map(esc).join(' · ') : '');

  // adquirente: o snapshot da emissão; os documentos antigos (legado) não o têm e usam a ficha
  const cli = legado ? { nome: d.p_nome, nif: d.p_nif, morada: d.p_morada, cp: d.p_cp, localidade: d.p_localidade }
    : { nome: d.cliente_nome, nif: d.cliente_nif, morada: d.cliente_morada, cp: d.cliente_cp, localidade: d.cliente_localidade };
  const semNif = !cli.nif || cli.nif === SEM_NIF;
  const cliente = `<div><div class="lbl">Cliente</div><b>${esc(cli.nome || 'Consumidor final')}</b><br>
    ${[cli.morada, [cli.cp, cli.localidade].filter(Boolean).join(' ')].filter(Boolean).map(esc).join('<br>')}${cli.morada || cli.cp || cli.localidade ? '<br>' : ''}
    NIF: ${semNif ? 'Consumidor final' : esc(cli.nif)}</div>
    <div class="r">${d.ref_numero ? `<div class="lbl">Documento de origem</div>${esc(d.ref_numero)} de ${dataPt(d.ref_data)}${d.tipo === 'NC' && d.linhas[0]?.ref_motivo ? `<br>Motivo: ${esc(motivoNC(d.linhas[0].ref_motivo))}` : ''}<br>` : ''}
    ${d.or_validade ? `Válido até ${dataPt(d.or_validade)}<br>` : ''}${E.medico_nome ? `Médico: ${esc(E.medico_nome)}<br>` : ''}${d.paciente_numero ? `Processo n.º ${esc(d.paciente_numero)}` : ''}</div>`;

  // menções de rodapé (todas as páginas)
  const h = d.hash, h4 = h ? h[0] + h[10] + h[20] + h[30] : '';
  const cert = (String(d.qr || '').match(/\*R:(\d+)/) || [])[1] || '0';
  const mencao = legado ? MENCAO_LEGADO
    : prep ? (h4 ? h4 + '-' : '') + MENCAO_PREP
      : h4 ? `${h4}-Processado por programa certificado n.º ${cert}/AT` : `Emitido por programa certificado n.º ${cert}/AT`;
  const atcud = legado || !d.atcud ? '' : `ATCUD:${esc(d.atcud)}`;

  // linhas
  const cols = recibo ? '<col><col style="width:30mm">'
    : '<col style="width:8mm"><col><col style="width:12mm"><col style="width:23mm"><col style="width:14mm"><col style="width:16mm"><col style="width:25mm">';
  const thead = recibo ? '<tr><th scope="col">Descrição</th><th scope="col" class="r">Valor</th></tr>'
    : `<tr><th scope="col">N.º</th><th scope="col">Descrição</th><th scope="col" class="r">Qtd.</th><th scope="col" class="r">Preço unit.</th><th scope="col" class="r">Desc.</th><th scope="col" class="r">IVA</th><th scope="col" class="r">${comIva ? 'Total c/ IVA' : 'Total'}</th></tr>`;
  const nCols = recibo ? 2 : 7;
  const oferta = l => { const o = ofertaDecompor(l.oferta_motivo); return 'Oferta: ' + o.rotulo + (o.texto ? ' — ' + o.texto : ''); };
  const descricao = l => esc(l.descricao) + (l.dente ? ` <span class="sub">· dente ${esc(l.dente)}</span>` : '') + (l.oferta_motivo ? `<div class="sub">${esc(oferta(l))}</div>` : '');
  const linha = (l, i) => recibo ? `<tr><td>${descricao(l)}</td><td class="r nw">${eur(l.total)}</td></tr>`
    : `<tr><td>${i + 1}</td><td>${descricao(l)}</td><td class="r">${num(l.qtd)}</td><td class="r nw">${eur(l.preco)}</td><td class="r nw">${desconto(l)}</td>
      <td class="r nw">${l.iva > 0 ? num(l.iva) + ' %' : recibo || legado && !l.isencao_cod ? num(l.iva) + ' %' : 'Isento'}</td><td class="r nw">${eur(l.total)}</td></tr>`;
  const transporte = (txt, v) => `<tr class="tr"><td colspan="${nCols - 1}" class="r">${txt}</td><td class="r nw">${eur(v)}</td></tr>`;

  // fecho: totais por taxa, isenções com as linhas a que se aplicam, pagamentos, QR
  const taxas = new Map(), isen = new Map();
  d.linhas.forEach((l, i) => {
    const base = baseLinha(l); // soma do que está gravado: bate ao cêntimo com os totais do documento
    const t = taxas.get(l.iva) || { base: 0, iva: 0 };
    t.base = r2(t.base + base); t.iva = r2(t.iva + l.total - base); taxas.set(l.iva, t);
    if (l.isencao_cod) { const k = `${l.isencao_motivo || 'Isento de IVA'} (${l.isencao_cod})`; if (!isen.has(k)) isen.set(k, []); isen.get(k).push(i + 1); }
  });
  const notas = [];
  for (const [m, ns] of isen) notas.push(`<b>Motivo de isenção de IVA:</b> ${esc(m)} — ${ns.length === d.linhas.length ? 'todas as linhas' : (ns.length > 1 ? 'linhas ' : 'linha ') + intervalos(ns)}`);
  if (d.pagamentos.length) notas.push(`<b>${recibo ? 'Recebido por' : 'Pagamento'}:</b> ${d.pagamentos.map(p => `${esc(p.metodo || 'Numerário')} ${eur(p.valor)}`).join(' · ')}`);
  if (d.data_prestacao && d.data_prestacao !== d.data) notas.push(`<b>Data da prestação do serviço:</b> ${dataPt(d.data_prestacao)}`);
  if (d.notas) notas.push(esc(d.notas).replace(/\n/g, '<br>'));
  const totais = recibo ? `<table class="tot"><tr class="g"><td>Total recebido</td><td class="r nw">${eur(d.total)}</td></tr></table>`
    : `<table class="tot"><tr><th scope="col" style="text-align:left">Taxa de IVA</th><th scope="col" class="r">Base</th><th scope="col" class="r">IVA</th></tr>
      ${[...taxas].sort((a, b) => a[0] - b[0]).map(([t, v]) => `<tr><td>${t > 0 ? num(t) + ' %' : legado && !isen.size ? '0 %' : 'Isento'}</td><td class="r nw">${eur(v.base)}</td><td class="r nw">${eur(v.iva)}</td></tr>`).join('')}
      <tr><td colspan="2">Total sem IVA</td><td class="r nw">${eur(d.total_base)}</td></tr><tr><td colspan="2">IVA</td><td class="r nw">${eur(d.total_iva)}</td></tr>
      <tr class="g"><td colspan="2">Total</td><td class="r nw">${eur(d.total)}</td></tr></table>`;
  const fecho = `<div class="fim"><div class="qr">${d.qr && !legado ? `<div class="mono">${atcud}</div>${qrSvg(d.qr, { mm: 30 })}` : ''}</div>${totais}</div>
    ${notas.length ? `<div class="obs">${notas.map(n => `<p>${n}</p>`).join('')}</div>` : ''}
    ${d.tipo === 'OR' ? '<div class="ass"><div>O(A) médico(a)</div><div>Tomei conhecimento e aceito</div></div>' : ''}`;
  const hFecho = MM.fecho + (recibo ? 0 : taxas.size * 5.2) + notas.reduce((a, n) => a + linhasTexto(n.replace(/<[^>]+>/g, ''), 100) * MM.nota + 1, 0) + (d.tipo === 'OR' ? MM.assinaturas : 0);

  const alturas = d.linhas.map(l => MM.linha + (linhasTexto(l.descricao + (l.dente ? ' · dente ' + l.dente : ''), recibo ? 90 : CHARS) - 1 + (l.oferta_motivo ? linhasTexto(oferta(l)) : 0)) * MM.extra);
  const avisos = `${anulado ? `<div class="anul">ANULADO${d.estado_em ? ' em ' + dataPt(d.estado_em) : ''}${d.estado_motivo ? ' — Motivo: ' + esc(d.estado_motivo) : ''}</div>` : ''}
    ${prep ? `<div class="aviso forte">${AVISO_PREP}</div>` : ''}${d.formacao ? `<div class="aviso forte">${MENCAO_FORMACAO}</div>` : ''}${NAO_FATURA.includes(d.tipo) ? `<div class="aviso">${MENCAO_NAO_FATURA}</div>` : ''}`;
  const hAvisos = (anulado ? MM.aviso + (linhasTexto(d.estado_motivo, 85) - 1) * MM.extra : 0) + (prep ? MM.forte : 0) + (d.formacao ? MM.forte : 0) + (NAO_FATURA.includes(d.tipo) ? MM.aviso : 0);
  const hEmit = d.formacao ? 0 : (LOGO ? H_LOGO : 0) + 3.6 * (!!E.clinica_ers + !!(E.clinica_capital || E.clinica_crc)); // linhas a mais no cabeçalho da clínica
  const pags = paginar(alturas, hFecho, hAvisos + hEmit), Y = pags.length;
  let acumulado = 0;
  const paginas = pags.map((idx, p) => {
    const antes = acumulado; for (const i of idx) acumulado = r2(acumulado + d.linhas[i].total);
    const ultima = p === Y - 1;
    return `<section class="pg">${anulado ? '<div class="marca" aria-hidden="true">ANULADO</div>' : ''}
<header>${p === 0 ? `<div class="cab"><div class="emit">${emit}</div><div class="doc"><div class="via">${viaTxt}</div><h1>${esc(tipoNome)}</h1><div class="n">${esc(d.numero)}</div><div>Data: ${dataPt(d.data)}${hora}</div></div></div>
<div class="cli">${cliente}</div>` : `<div class="cabn"><span>${esc(d.formacao ? cfg.fiscal_produtor_nome || E.clinica_nome : E.clinica_nome)}</span><b>${esc(tipoNome)} ${esc(d.numero)}</b></div><div style="height:3mm"></div>`}${avisos}</header>
<main>${idx.length || !ultima ? `<table class="ln"><colgroup>${cols}</colgroup><thead>${thead}</thead><tbody>${p ? transporte('Transportado', antes) : ''}${idx.map(i => linha(d.linhas[i], i)).join('')}${ultima ? '' : transporte('A transportar', acumulado)}</tbody></table>` : ''}${ultima ? fecho : ''}</main>
<footer><div class="m"><div class="mono">${atcud}</div>${esc(mencao)}</div><div class="r nw">${esc(d.numero)} · ${viaTxt}<br>Página ${p + 1} de ${Y}</div></footer></section>`;
  }).join('\n');

  return `<!doctype html>
<html lang="pt-PT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(tipoNome)} ${esc(d.numero)}${segunda ? ' — 2.ª via' : ''}</title>
<style>${CSS}</style></head>
<body>${intro}
${paginas}
</body></html>`;
}

// conta uma impressão (o trigger fiscal deixa o contador subir, nunca descer)
function contar(id) { run('UPDATE documentos SET impressoes=COALESCE(impressoes,0)+1 WHERE id=?', id); }
// HTML para imprimir: a 1.ª vez sai "Original", as seguintes "2.ª via"
function imprimir(id, opts = {}) { const html = documentoHtml(id, opts); contar(id); return html; }
// GET …/html[?via=2] é só a pré-visualização no ecrã e nunca conta (um GET não altera estado); quem imprime faz POST …/impressao (imprimir)
function pedido(id, q) { return documentoHtml(id, { via: q.get('via') }); }
// o orçamento só tem documento (e impressão) depois de emitido
function documentoDoOrcamento(orcId) {
  const o = get('SELECT documento_id FROM orcamentos WHERE id=?', orcId);
  if (!o) throw erro(404, 'Orçamento não encontrado');
  if (!o.documento_id) throw erro(409, 'Este orçamento ainda é um rascunho: emita-o para o poder imprimir');
  return o.documento_id;
}
// o documento não carrega nada de fora nem corre scripts
const CABECALHOS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src data:" };

module.exports = { documentoHtml, imprimir, pedido, contar, C_LOGO, logotipo, documentoDoOrcamento, paginar, intervalos, CABECALHOS, MM };
