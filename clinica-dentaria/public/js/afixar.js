'use strict';
/* Para afixar (frente ENTIDADES): a tabela de preços da clínica e a lista de convenções/acordos, em folhas de impressão próprias.
   Sai pela impressão do browser (printHTML): escolha «Guardar como PDF» para as guardar. Não são documentos fiscais. */
const afxCab = titulo => { const c = L().config;
  return `<div class="afx-cab"><div><div class="afx-clinica">${esc(c.clinica_nome || '')}</div><div>${esc([c.clinica_morada, c.clinica_cp].filter(Boolean).join(' · '))}</div>
    <div>${[c.clinica_telefone && 'Tel. ' + esc(c.clinica_telefone), c.clinica_email && esc(c.clinica_email), c.clinica_ers && 'ERS n.º ' + esc(c.clinica_ers)].filter(Boolean).join(' · ')}</div></div><h1>${titulo}</h1></div>`; };

// Tabela de preços: os tratamentos ativos, por especialidade, com o preço final (com IVA, quando o tratamento o tem)
function afixarPrecos() {
  const lk = L(), grupos = new Map();
  for (const s of ativos(lk.servicos).filter(s => s.preco > 0)) { const g = byId(lk.especialidades, s.especialidade_id)?.nome || 'Outros'; if (!grupos.has(g)) grupos.set(g, []); grupos.get(g).push(s); }
  if (!grupos.size) return toast('Não há tratamentos ativos com preço para imprimir', true);
  printHTML(`<div class="doc afx">${afxCab('Tabela de preços')}
    ${[...grupos].sort((a, b) => a[0].localeCompare(b[0], 'pt')).map(([g, l]) => `<table><thead><tr><th>${esc(g)}</th><th class="afx-v">Preço</th></tr></thead>
      <tbody>${l.sort((a, b) => a.nome.localeCompare(b.nome, 'pt')).map(s => `<tr><td>${esc(s.nome)}${s.por_dente ? ' <span class="afx-n">(por dente)</span>' : ''}</td><td class="afx-v">${eur(totLinha({ preco: s.preco, iva: s.iva || 0 }))}</td></tr>`).join('')}</tbody></table>`).join('')}
    <div class="foot">Preços em euros, em vigor a ${fmtDate(isoDate())}, com IVA incluído quando aplicável. O valor de cada tratamento é confirmado no orçamento, antes de o iniciar.
      Os beneficiários de entidades com convenção pagam o que consta da tabela da sua entidade: peça-a na receção.</div></div>`);
}
// Lista de convenções: escolhem-se as entidades (por omissão, as ativas que têm tabela) e imprime-se
async function afixarConvencoes() {
  const r = await GET('convencoes'), lista = r.entidades.filter(e => e.ativo);
  if (!lista.length) return toast('Não há entidades ativas', true);
  modal({ title: 'Lista de convenções e acordos', body: `<form><p class="muted" style="margin-top:0">Escolha as entidades que aparecem na folha a afixar.</p>
    <div class="cf-marcas">${lista.map(e => `<label class="check"><input type="checkbox" data-e="${e.id}" ${e.n_atos ? 'checked' : ''}> ${esc(e.nome)}${e.n_atos ? '' : ' <span class="muted small">(sem tabela)</span>'}</label>`).join('')}</div></form>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Imprimir', cls: 'primary', onClick: c => {
    const ids = $$('[data-e]', c.body).filter(i => i.checked).map(i => Number(i.dataset.e)), es = lista.filter(e => ids.includes(e.id));
    if (!es.length) throw new Error('Escolha pelo menos uma entidade');
    const porTipo = new Map(); for (const e of es) { if (!porTipo.has(e.tipo_nome)) porTipo.set(e.tipo_nome, []); porTipo.get(e.tipo_nome).push(e); }
    printHTML(`<div class="doc afx">${afxCab('Convenções e acordos')}
      <p>Esta clínica tem convenção ou acordo com as seguintes entidades:</p>
      ${[...porTipo].map(([t, l]) => `<table><thead><tr><th>${esc(t)}</th></tr></thead><tbody>${l.map(e => `<tr><td>${esc(e.nome)}</td></tr>`).join('')}</tbody></table>`).join('')}
      <div class="foot">Lista em vigor a ${fmtDate(isoDate())}. Traga o cartão de beneficiário válido em cada consulta. Alguns tratamentos dependem de autorização prévia da entidade; os valores a cargo do beneficiário são os da tabela de cada entidade, disponível na receção.</div></div>`);
    return false;
  } }] });
}
