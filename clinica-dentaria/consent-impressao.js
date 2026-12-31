'use strict';
// HTML de impressão de um documento assinado (ou por assinar): uma folha A4, sem scripts. O texto é o que ficou guardado no documento.
const IMP = require('./impressao');
const D = require('./db');

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataHora = s => { const [d, h = ''] = String(s || '').split(/[ T]/); return `${d.split('-').reverse().join('/')}${h ? ' às ' + h.slice(0, 5) : ''}`; };
// "# Título" → título; "- item" → lista; linha vazia separa parágrafos
function corpo(texto) {
  const out = []; let lista = false;
  for (const l of String(texto || '').split(/\r?\n/)) {
    const item = /^- (.*)$/.exec(l);
    if (lista && !item) { out.push('</ul>'); lista = false; }
    if (/^# /.test(l)) out.push(`<h2>${esc(l.slice(2))}</h2>`);
    else if (item) { if (!lista) { out.push('<ul>'); lista = true; } out.push(`<li>${esc(item[1])}</li>`); }
    else if (l.trim()) out.push(`<p>${esc(l)}</p>`);
  }
  if (lista) out.push('</ul>');
  return out.join('\n');
}
const ESTADOS = { pendente: 'Por assinar', assinado: 'Assinado', recusado: 'Recusado pelo paciente', anulado: 'Anulado' };
function html(d) {
  const c = D.getConfig(), logo = IMP.logotipo();
  const caixa = (rotulo, img, nome, extra = '') => `<div class="ass"><div class="rot">${esc(rotulo)}</div>${img && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) ? `<img src="${img}" alt="Assinatura">` : '<div class="vazio"></div>'}
    <div class="nome">${esc(nome || '')}</div>${extra}</div>`;
  const quem = d.encarregado_nome ? `${d.encarregado_nome}, encarregado de educação ou representante legal de ${d.paciente_nome}` : d.assinante_nome;
  return `<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><title>${esc(d.titulo)}</title><style>
@page { size: A4; margin: 16mm 16mm 18mm; }
* { box-sizing: border-box; } body { font: 10.5pt/1.45 "IBM Plex Sans", Arial, sans-serif; color: #14171c; margin: 0; padding: 14mm 16mm; max-width: 210mm; margin: 0 auto; background: #fff; }
@media print { body { padding: 0; } }
header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12mm; border-bottom: 1px solid #14171c; padding-bottom: 4mm; margin-bottom: 6mm; }
header img { max-height: 18mm; max-width: 55mm; } header .cl { text-align: right; font-size: 8.5pt; color: #444; }
h1 { font-size: 14pt; margin: 0 0 4mm; font-weight: 600; } h2 { font-size: 10.5pt; margin: 5mm 0 1.5mm; font-weight: 600; } p { margin: 0 0 1.6mm; } ul { margin: 0 0 2mm; padding-left: 5mm; }
.estado { font-size: 9pt; border: 1px solid #14171c; padding: .6mm 2.4mm; display: inline-block; margin-bottom: 4mm; } .estado.anulado { color: #a11; border-color: #a11; }
.assinaturas { display: flex; gap: 10mm; margin-top: 8mm; page-break-inside: avoid; } .ass { flex: 1; min-width: 0; }
.ass .rot { font-size: 8.5pt; color: #444; } .ass img, .ass .vazio { display: block; height: 24mm; max-width: 100%; margin: 1mm 0; } .ass .nome { border-top: 1px solid #14171c; padding-top: 1mm; font-size: 9.5pt; }
.ass small { display: block; color: #444; font-size: 8pt; }
footer { margin-top: 8mm; border-top: 1px solid #bbb; padding-top: 2mm; font-size: 7.5pt; color: #555; overflow-wrap: anywhere; }
</style></head><body>
<header><div>${logo ? `<img src="${logo.uri}" alt="">` : `<b>${esc(c.clinica_nome || '')}</b>`}</div>
<div class="cl"><b>${esc(c.clinica_nome || '')}</b><br>${esc([c.clinica_morada, c.clinica_cp].filter(Boolean).join(', '))}${c.clinica_telefone ? '<br>Tel. ' + esc(c.clinica_telefone) : ''}${c.clinica_ers ? '<br>ERS n.º ' + esc(c.clinica_ers) : ''}</div></header>
<h1>${esc(d.titulo)}</h1>
<div class="estado ${esc(d.estado)}">${esc(ESTADOS[d.estado] || d.estado)}${d.estado === 'anulado' ? ` em ${esc(dataHora(d.anulado_em))}: ${esc(d.anulado_motivo || '')}` : ''}${d.estado === 'recusado' && d.recusa_motivo ? `: ${esc(d.recusa_motivo)}` : ''}</div>
<div>Processo n.º ${esc(d.paciente_numero ?? '')}</div>
${corpo(d.texto)}
${d.assinatura ? `<div class="assinaturas">${caixa(d.encarregado_nome ? 'O representante legal' : 'O utente', d.assinatura, quem, `<small>${esc(dataHora(d.assinado_em))}${d.via === 'portal' ? ' · na Área do paciente' : ' · na clínica'}</small>`)}
${d.pede_profissional ? caixa('O profissional de saúde', d.assinatura_prof, d.prof_nome) : ''}</div>` : ''}
<footer>${d.assinatura ? `${esc(d.nota_assinatura || '')} Registado em ${esc(dataHora(d.assinado_em))}${d.assinado_por_nome ? ` na sessão de ${esc(d.assinado_por_nome)}` : d.via === 'portal' ? ' pela conta do paciente na Área do paciente' : ''}.<br>Resumo SHA-256 do documento: ${esc(d.hash || '')}${d.integro === false ? ' — ATENÇÃO: o conteúdo não corresponde ao resumo guardado.' : ''}` : 'Documento ainda não assinado.'}
<br>Documento n.º ${esc(d.id)} · ${esc(c.clinica_nome || '')}</footer>
</body></html>`;
}

module.exports = { html, corpo };
