'use strict';
// "Informação do implante": folha A4 simples para entregar ao paciente (o que lhe foi colocado, com lote e identificador UDI).
// HTML fechado: sem scripts nem pedidos a fora (a aplicação mostra-o e imprime-o numa moldura).
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataPt = s => { const [a, m, d] = String(s || '').slice(0, 10).split('-'); return d ? `${d}/${m}/${a}` : ''; };
const num = n => n == null || n === '' ? '' : String(n).replace('.', ',');

const CABECALHOS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'" };

const CSS = `@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font: 11pt/1.45 "IBM Plex Sans", "Segoe UI", Arial, sans-serif; color: #1b1f27; margin: 0; padding: 24px; background: #fff; }
header { display: flex; justify-content: space-between; gap: 24px; border-bottom: 1.5pt solid #2b3a73; padding-bottom: 10pt; }
header .cl b { font-size: 14pt; color: #2b3a73; }
header .cl div { font-size: 9pt; color: #4a5160; }
h1 { font-size: 17pt; font-weight: 600; letter-spacing: -.01em; margin: 0; text-align: right; }
header .ref { font-size: 9pt; color: #4a5160; text-align: right; }
h2 { font-size: 10.5pt; font-weight: 600; margin: 16pt 0 4pt; color: #2b3a73; }
dl { display: grid; grid-template-columns: 52mm 1fr; margin: 0; border-top: .5pt solid #c9ccd3; }
dt, dd { margin: 0; padding: 4.5pt 0; border-bottom: .5pt solid #c9ccd3; }
dt { color: #4a5160; }
dd { font-weight: 500; }
dd.cod { font-family: "IBM Plex Mono", Consolas, monospace; font-size: 10.5pt; overflow-wrap: anywhere; }
dd.falta { color: #8a8f9a; font-weight: 400; }
p { margin: 6pt 0; }
.nota { font-size: 9.5pt; color: #4a5160; }
.ass { margin-top: 26pt; display: flex; justify-content: space-between; gap: 30pt; font-size: 9.5pt; color: #4a5160; }
.ass div { flex: 1; border-top: .5pt solid #1b1f27; padding-top: 3pt; }
@media print { body { padding: 0; } }`;

function implante({ clinica: c, paciente: p, ato: t, dados: d }) {
  const linha = (l, v, cls = '') => `<dt>${l}</dt><dd class="${v ? cls : 'falta'}">${v ? esc(v) : 'por registar'}</dd>`;
  const medidas = d.diametro && d.comprimento ? `${num(d.diametro)} × ${num(d.comprimento)} mm` : d.diametro ? `diâmetro ${num(d.diametro)} mm` : d.comprimento ? `comprimento ${num(d.comprimento)} mm` : '';
  const quando = d.data_colocacao || (t.estado === 'realizado' ? t.data : '');
  return `<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><title>Informação do implante — ${esc(p.nome)}</title><style>${CSS}</style></head><body>
<header><div class="cl"><b>${esc(c.clinica_nome || '')}</b><div>${esc(c.clinica_morada || '')}</div><div>${esc(c.clinica_cp || '')}</div>
  <div>${[c.clinica_telefone && 'Tel. ' + esc(c.clinica_telefone), c.clinica_email && esc(c.clinica_email)].filter(Boolean).join(' · ')}</div>${c.clinica_ers ? `<div>ERS n.º ${esc(c.clinica_ers)}</div>` : ''}</div>
  <div><h1>Informação do implante</h1><div class="ref">Documento para o paciente</div></div></header>
<h2>Paciente</h2>
<dl><dt>Nome</dt><dd>${esc(p.nome)}</dd><dt>Processo n.º</dt><dd>${esc(p.numero ?? '')}</dd>${p.data_nasc ? `<dt>Data de nascimento</dt><dd>${dataPt(p.data_nasc)}</dd>` : ''}</dl>
<h2>Implante colocado</h2>
<dl>${linha('Dente (posição)', t.dente)}${linha('Data de colocação', dataPt(quando))}${linha('Marca', d.marca)}${linha('Modelo', d.modelo)}
${linha('Diâmetro × comprimento', medidas)}${d.torque != null ? linha('Torque de inserção', `${num(d.torque)} Ncm`) : ''}
${linha('Lote', d.lote, 'cod')}${linha('Identificador UDI', d.udi, 'cod')}${linha('Médico dentista', t.medico_nome)}</dl>
<p class="nota">Guarde este documento. O lote e o identificador UDI identificam o dispositivo que lhe foi colocado: podem ser pedidos por outro médico dentista, numa urgência ou se o fabricante emitir algum aviso.</p>
<div class="ass"><div>Médico dentista</div><div>Data de entrega</div></div>
</body></html>`;
}

module.exports = { implante, CABECALHOS };
