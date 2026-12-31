'use strict';
/* Configuração: clínica, agenda, tabelas de referência, utilizadores, registos, cópias de segurança */
const CFG_SECTIONS = [
  ['clinica', 'Empresa / clínica'], ['fiscal', 'Faturação certificada'], ['agenda', 'Agenda e feriados'], ['ivas', 'Tabela de IVA'], ['medicos', 'Médicos'], ['servicos', 'Tratamentos e preços'], ['especialidades', 'Especialidades'],
  ['gabinetes', 'Gabinetes'], ['estados', 'Estados das consultas'], ['razoes', 'Razões 1.ª visita'], ['entidades', 'Entidades / seguros'], ['cheque', 'Cheque-dentista'],
  ['laboratorios', 'Laboratórios'], ['armazens', 'Armazéns'], ['mensagens', 'E-mail e SMS'], ['sms', 'Modelos de mensagem'], ['anamnese', 'Anamnese'], ['clinico', 'Notas e dados clínicos'], ['utilizadores', 'Utilizadores'], ['seguranca', 'Segurança'], ['painel', 'Painel do administrador'], ['registos', 'Registos'], ['importar', 'Importar pacientes'], ['backup', 'Cópia de segurança'],
];
// a navegação da configuração: cada grupo é um menu que abre as suas secções (20 separadores numa linha não cabiam)
const CFG_GRUPOS = [
  ['Clínica', ['clinica', 'agenda', 'medicos', 'especialidades', 'gabinetes', 'utilizadores']],
  ['Faturação', ['fiscal', 'ivas', 'servicos', 'entidades', 'cheque']],
  ['Consultas', ['estados', 'razoes', 'anamnese', 'clinico']],
  ['Mensagens', ['mensagens', 'sms']],
  ['Fornecedores', ['laboratorios', 'armazens']],
  ['Sistema', ['painel', 'seguranca', 'registos', 'importar', 'backup']],
];

// definição genérica: k = coluna, t = tipo
const CRUD_DEFS = {
  medicos: { table: 'medicos', title: 'Médico', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 3 }, { k: 'abreviatura', h: 'Abrev.' },
    { k: 'especialidade_id', h: 'Especialidade', t: 'sel', list: () => L().especialidades, span: 2 }, { k: 'cedula', h: 'Cédula OMD' }, { k: 'nif', h: 'NIF' },
    { k: 'telefone', h: 'Telefone' }, { k: 'email', h: 'E-mail', span: 2 }, { k: 'comissao_pct', h: 'Comissão %', t: 'num' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  servicos: { table: 'servicos', title: 'Tratamento', cols: [{ k: 'codigo', h: 'Código' }, { k: 'nome', h: 'Nome', req: 1, span: 3 },
    { k: 'especialidade_id', h: 'Especialidade', t: 'sel', list: () => L().especialidades, span: 2 }, { k: 'preco', h: 'Preço €', t: 'num' }, { k: 'iva', h: 'IVA %', t: 'num' },
    { k: 'iva_id', h: 'IVA', t: 'sel', list: () => L().ivas, lab: ivaLabel }, { k: 'duracao_min', h: 'Duração (min)', t: 'num' },
    { k: 'simbolo', h: 'Símbolo no odontograma', t: 'opt', opts: () => SIMBOLOS, span: 2 }, { k: 'atalho', h: 'Atalho no odontograma', t: 'bool' }, { k: 'por_dente', h: 'Por dente', t: 'bool' }, { k: 'cor', h: 'Cor na agenda', t: 'corh', span: 2 }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  especialidades: { table: 'especialidades', title: 'Especialidade', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 2 }, { k: 'abreviatura', h: 'Abreviatura' }, { k: 'cor', h: 'Cor na agenda', t: 'color', span: 2, help: 'Vale para os tratamentos desta especialidade que não tenham cor própria.' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  gabinetes: { table: 'gabinetes', title: 'Gabinete', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 3 }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  estados: { table: 'estados', title: 'Estado', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 2 }, { k: 'cor', h: 'Cor', t: 'color' },
    { k: 'categoria', h: 'Categoria', t: 'opt', opts: [['OUTRAS', 'Outras (ativa)'], ['REALIZADAS', 'Realizada'], ['FALTAS', 'Falta'], ['INATIVAS', 'Inativa (desmarcada/cancelada)']] },
    { k: 'ordem', h: 'Ordem', t: 'num' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  razoes: { table: 'razoes_visita', title: 'Razão da 1.ª visita', cols: [{ k: 'abreviatura', h: 'Abreviatura', req: 1 }, { k: 'descricao', h: 'Descrição', span: 2 }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  entidades: { table: 'entidades', title: 'Entidade', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 2 }, { k: 'nif', h: 'NIF' }, { k: 'desconto_pct', h: 'Desconto %', t: 'num' },
    { k: 'comparticipacao_pct', h: 'Comparticipação % (paga pela entidade)', t: 'num' }, { k: 'morada', h: 'Morada', span: 2 }, { k: 'cod_postal', h: 'Código postal' }, { k: 'localidade', h: 'Localidade' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  laboratorios: { table: 'laboratorios', title: 'Laboratório', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 2 }, { k: 'contacto', h: 'Contacto' }, { k: 'telefone', h: 'Telefone' }, { k: 'email', h: 'E-mail', span: 2 }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  ivas: { table: 'ivas', title: 'Taxa de IVA', cols: [{ k: 'taxa', h: 'Taxa %', t: 'num', req: 0 }, { k: 'descricao', h: 'Descrição', span: 3 },
    { k: 'regiao', h: 'Região', t: 'opt', opts: [['PT', 'PT: Portugal continental'], ['PT-AC', 'PT-AC: Açores'], ['PT-MA', 'PT-MA: Madeira']] },
    { k: 'codigo', h: 'Código', t: 'opt', opts: [['ISE', 'ISE: Isenta'], ['RED', 'RED: Reduzida'], ['INT', 'INT: Intermédia'], ['NOR', 'NOR: Normal'], ['OUT', 'OUT: Outros']] },
    { k: 'isencao_cod', h: 'Cód. isenção', t: 'opt', opts: () => [['', 'Por escolher'], ...L().isencoes.map(([c, m]) => [c, `${c}: ${m}`])] },
    { k: 'isencao_motivo', h: 'Artigo / motivo de isenção', span: 3, help: 'Obrigatório nas taxas de 0%. Aparece impresso nos documentos.' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  armazens: { table: 'armazens', title: 'Armazém', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 3 }, { k: 'ativo', h: 'Ativo', t: 'bool' }] },
  sms: { table: 'sms_modelos', title: 'Modelo de mensagem', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 3 }, { k: 'ativo', h: 'Ativo', t: 'bool' },
    { k: 'assunto', h: 'Assunto (e-mail)', span: 4 },
    { k: 'texto', h: 'Texto (SMS e corpo do e-mail)', t: 'area', span: 4, help: 'Variáveis: {nome} {primeiro_nome} {data} {dia_semana} {hora} {medico} {servico} {gabinete} {clinica} {telefone_clinica} {email_clinica} {morada_clinica}. Ligações para o paciente responder (mensagens de uma marcação): {link} abre a página com «Confirmo» e «Não posso ir»; {link_confirmar} e {link_desmarcar} abrem-na já na resposta; {link_cancelar} deixa de receber mensagens. No e-mail as ligações aparecem como botões; uma linha cuja ligação não exista não é enviada.' }] },
  anamnese: { table: 'anamnese_perguntas', title: 'Pergunta da anamnese', cols: [{ k: 'texto', h: 'Pergunta', req: 1, span: 3 },
    { k: 'tipo', h: 'Tipo', t: 'opt', opts: [['sn', 'Sim / não'], ['texto', 'Texto'], ['escolha', 'Escolha']] },
    { k: 'opcoes', h: 'Opções (só para escolha)', span: 2, help: 'Separadas por ";". Ex.: A; B; AB; O' }, { k: 'ordem', h: 'Ordem', t: 'num' },
    { k: 'alerta', h: 'Alerta clínico', t: 'bool', help: 'A resposta "sim" aparece na faixa vermelha da ficha e da consulta.' }, { k: 'ativo', h: 'Ativa', t: 'bool', help: 'Desativar esconde a pergunta mas guarda as respostas já dadas.' }] },
};

function cellView(c, r) {
  const v = r[c.k];
  if (c.t === 'bool') return v ? 'Sim' : '<span class="muted">-</span>';
  if (c.t === 'color') return v ? `<span class="dot" style="background:${esc(v)}"></span>` : '<span class="muted">-</span>';
  if (c.t === 'corh') { const t = corTratamento(r.id); return `${t.cor ? `<span class="dot" style="background:${esc(t.cor)}"></span>` : ''}<span class="small muted">${v ? 'própria' : t.cor ? '' : '-'}</span>`; }
  if (c.t === 'sel') { const o = byId(c.list(), v); return esc(o ? (c.lab ? c.lab(o) : o.nome) : ''); }
  if (c.t === 'opt') { const os = typeof c.opts === 'function' ? c.opts() : c.opts; return esc(((os.find(o => o[0] === v) || [])[1] || v || '').split(': ')[0]); }
  if (c.k === 'preco') return eur(v);
  if (c.t === 'area') return `<span class="small">${esc(v)}</span>`;
  return esc(v);
}
function cellInput(c, v) {
  if (c.t === 'bool') return `<div style="padding-top:6px">${chk(c.k, v, c.h)}</div>`;
  if (c.t === 'color') return inp(c.k, v || '#2563eb', 'type="color"');
  if (c.t === 'corh') return `<div class="row">${chk('cor_propria', v, 'Cor própria')}${inp(c.k, v || '#2563eb', `type="color" aria-label="Cor própria" data-corh ${v ? '' : 'hidden'}`)}</div><div class="muted small">Sem cor própria, usa a da especialidade.</div>`;
  if (c.t === 'num') return inp(c.k, v ?? 0, 'type="number" step="any"');
  if (c.t === 'sel') return sel(c.k, opts(c.list(), v, { empty: 'Por escolher', label: c.lab || 'nome' }));
  if (c.t === 'opt') return sel(c.k, optsArr(typeof c.opts === 'function' ? c.opts() : c.opts, v));
  if (c.t === 'area') return txt(c.k, v);
  return inp(c.k, v);
}
async function crudSection(body, def) {
  const rows = await GET('t/' + def.table);
  body.innerHTML = `<div class="row" style="margin-bottom:10px"><input id="cr-q" type="search" placeholder="Filtrar…" aria-label="Filtrar a lista" style="max-width:260px"><div class="spacer"></div>
    <button id="cr-csv">Exportar</button><button class="primary" id="cr-new">Adicionar</button></div><div id="cr-tbl"></div>`;
  const cols = def.cols.map(c => ({ h: c.h, cls: c.t === 'num' ? 'right' : '', f: r => cellView(c, r), csv: r => r[c.k] }));
  const draw = () => {
    const q = $('#cr-q').value.toLowerCase();
    const fr = rows.filter(r => !q || def.cols.some(c => String(r[c.k] ?? '').toLowerCase().includes(q)));
    $('#cr-tbl').innerHTML = `<div class="tbl-wrap">${table(fr, cols, { onClick: r => edit(r), rowCls: r => r.ativo === 0 ? 'off' : '', empty: rows.length ? `Nada corresponde a «${$('#cr-q').value}».` : 'Ainda não há registos. Use «Adicionar».' })}</div>`;
  };
  const edit = r => {
    const isNew = !r; r = r || { ativo: 1 };
    const buttons = [];
    if (!isNew) buttons.push({ label: 'Eliminar', cls: 'danger', left: true, onClick: async () => {
      if (!await confirmDlg(`Eliminar "${r.nome || r.abreviatura || r.texto}"?`, 'Eliminar', true)) return false;
      await DEL(`t/${def.table}/${r.id}`); toast('Eliminado'); await refreshLookups(); render();
    } });
    buttons.push({ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
      const f = readForm($('form', c.body));
      for (const col of def.cols) { if (col.req && !f[col.k]) throw new Error(`Preencha: ${col.h}`); if (col.t === 'sel') f[col.k] = f[col.k] ? Number(f[col.k]) : null; }
      if (def.table === 'ivas') {
        if (f.taxa === 0 && !f.isencao_cod) throw new Error('As taxas de 0% precisam de código e motivo de isenção');
        if (f.isencao_cod && !f.isencao_motivo) f.isencao_motivo = (L().isencoes.find(i => i[0] === f.isencao_cod) || [])[1];
      }
      if ('cor_propria' in f) { if (!f.cor_propria) f.cor = null; delete f.cor_propria; }
      if (def.table === 'servicos' && f.iva_id) f.iva = byId(L().ivas, f.iva_id)?.taxa ?? 0;
      isNew ? await POST('t/' + def.table, f) : await PUT(`t/${def.table}/${r.id}`, f);
      toast('Guardado'); await refreshLookups(); render();
    } });
    modal({ title: (isNew ? 'Novo: ' : 'Editar: ') + def.title, body: `<form class="form-grid">${def.cols.map(c => fld(c.h, cellInput(c, r[c.k]) + (c.help ? `<div class="muted small">${esc(c.help)}</div>` : ''), c.span ? 's' + c.span : '')).join('')}</form>`, buttons });
    const cp = $('.modal [name=cor_propria]'); if (cp) cp.onchange = () => { $('.modal [data-corh]').hidden = !cp.checked; };
  };
  $('#cr-q').oninput = draw; $('#cr-new').onclick = () => edit(null);
  $('#cr-csv').onclick = () => downloadCSV(def.table, rows, cols);
  draw();
}

route('config', async (view, [sec = 'clinica']) => {
  const admin = App.user.perfil === 'admin';
  const nomes = Object.fromEntries(CFG_SECTIONS), visivel = k => !['fiscal', 'painel', 'seguranca'].includes(k) || admin;
  view.innerHTML = `<div class="page-head"><h1>Configuração${nomes[sec] ? ` <span class="cfg-sec">› ${nomes[sec]}</span>` : ''}</h1></div>
    <nav class="subnav cfg-nav" aria-label="Secções da configuração">${CFG_GRUPOS.map(([g, ks]) => `<details class="mais${ks.includes(sec) ? ' active' : ''}"><summary>${g}</summary><div class="mais-menu" role="menu">${
      ks.filter(visivel).map(k => `<button role="menuitem" class="${k === sec ? 'active' : ''}" ${k === sec ? 'aria-current="page"' : ''} data-s="${k}">${nomes[k]}</button>`).join('')}</div></details>`).join('')}</nav>
    ${admin ? '' : '<div class="alert">Apenas administradores podem alterar a configuração. Está em modo de consulta.</div>'}
    <div class="card" id="cf-body"></div>`;
  $$('.subnav button', view).forEach(b => b.onclick = () => go('#/config/' + b.dataset.s));
  const body = $('#cf-body');
  if (sec === 'painel') return painelAdmin(body);
  if (sec === 'seguranca') return segurancaConfig(body);
  if (CRUD_DEFS[sec]) return crudSection(body, CRUD_DEFS[sec]);
  if (sec === 'importar') return importarSection(body, admin);
  if (sec === 'cheque') return chequeConfig(body, admin);
  if (sec === 'clinico') return clinicoConfig(body, admin);
  if (sec === 'fiscal') { if (admin) return fiscalSection(body); body.innerHTML = '<div class="empty">Sem permissão</div>'; return; }
  const c = L().config;
  const saveCfg = async (form) => { await act(() => PUT('config', readForm(form)), 'Configuração guardada'); await refreshLookups(); render(); };

  if (sec === 'clinica') {
    body.innerHTML = `<form class="form-grid">
      <div class="s4"><h2 class="h-card">Identificação</h2></div>
      ${fld('Nome / denominação social', inp('clinica_nome', c.clinica_nome), 's3')}${fld('NIF', inp('clinica_nif', c.clinica_nif, 'maxlength="9"'))}
      ${fld('Morada', inp('clinica_morada', c.clinica_morada), 's2')}${fld('Código postal e localidade', inp('clinica_cp', c.clinica_cp), 's2')}
      ${fld('Telefone', inp('clinica_telefone', c.clinica_telefone))}${fld('Telemóvel', inp('clinica_telemovel', c.clinica_telemovel))}
      ${fld('E-mail', inp('clinica_email', c.clinica_email))}${fld('Website', inp('clinica_website', c.clinica_website))}
      <div class="s4"><h2 class="h-card" style="margin-top:8px">Faturação</h2></div>
      ${fld('Região fiscal de IVA', sel('clinica_regiao_iva', optsArr([['PT', 'Portugal continental'], ['PT-AC', 'Açores'], ['PT-MA', 'Madeira']], c.clinica_regiao_iva || 'PT')))}
      ${fld('Taxa de IVA por omissão (%)', inp('iva_default', c.iva_default, 'type="number"'))}
      ${fld('Validade dos orçamentos (dias)', inp('validade_orcamento_dias', c.validade_orcamento_dias, 'type="number"'))}
      ${fld('Rodapé / notas dos documentos', txt('doc_rodape', c.doc_rodape), 's4')}
      <details class="s4 mais-dados" ${['clinica_capital', 'clinica_crc', 'clinica_ers', 'clinica_iban', 'representante_nome', 'representante_nif'].some(k => c[k]) ? 'open' : ''}><summary>Registo comercial, banco e representante <span class="muted">capital social, conservatória, ERS, IBAN</span></summary><div class="form-grid">
        ${fld('Capital social', inp('clinica_capital', c.clinica_capital, 'placeholder="ex.: 5.000,00 €"'))}${fld('Conservatória (local CRC)', inp('clinica_crc', c.clinica_crc))}
        ${fld('N.º registo ERS', inp('clinica_ers', c.clinica_ers))}${fld('IBAN', inp('clinica_iban', c.clinica_iban))}
        ${fld('Representante legal (temas fiscais)', inp('representante_nome', c.representante_nome), 's2')}${fld('NIF do representante', inp('representante_nif', c.representante_nif, 'maxlength="9"'))}
      </div></details>
      <div class="s4 row end"><button class="primary" id="cf-save">Guardar</button></div></form>
      <h2 class="h-card" style="margin-top:8px" id="cf-logo-h">Logótipo dos documentos</h2>
      <div class="row" style="align-items:center">
        <img id="cf-logo-img" alt="Logótipo que sai nos documentos" hidden style="height:52px;max-width:240px;object-fit:contain;background:#fff;border:1px solid var(--rule);border-radius:var(--r);padding:4px">
        ${admin ? `<div><input type="file" id="cf-logo-f" accept="image/png" aria-labelledby="cf-logo-h" aria-describedby="cf-logo-nota"> <button type="button" id="cf-logo-rm" hidden>Remover</button></div>` : ''}
      </div>
      <p class="muted small" id="cf-logo-nota" style="margin:4px 0 0"></p>`;
    $('#cf-save').onclick = () => saveCfg($('form', body));
    // logótipo: fica guardado ao escolher o ficheiro (PNG até 300 KB, validado no servidor); sai no cabeçalho de faturas, recibos e orçamentos
    const logo = async () => {
      const r = await fetch('/api/config/logo?t=' + Date.now()), proprio = r.headers.get('x-logotipo') === 'proprio', dados = r.ok ? await r.blob() : null;
      const img = $('#cf-logo-img');
      if (!img) return; // mudou de ecrã enquanto o logótipo vinha
      if (img.src) URL.revokeObjectURL(img.src);
      img.hidden = !dados; if (dados) img.src = URL.createObjectURL(dados);
      if (admin) $('#cf-logo-rm').hidden = !proprio;
      $('#cf-logo-nota').textContent = (proprio ? 'Logótipo da clínica. ' : 'A usar o logótipo que vem com a aplicação. ') + (admin ? 'Para o trocar, escolha um ficheiro PNG até 300 KB: fica guardado logo e entra na cópia de segurança.' : 'Só o administrador o altera.');
    };
    if (admin) {
      $('#cf-logo-f').onchange = async e => {
        const f = e.target.files[0]; if (!f) return;
        try {
          if (f.size > 300e3) throw new Error(`O logótipo tem de ter no máximo 300 KB (este tem ${Math.ceil(f.size / 1000)} KB). Reduza a imagem e tente outra vez.`);
          const r = await fetch('/api/config/logo', { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: f });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'Não foi possível guardar o logótipo');
          toast('Logótipo guardado: os documentos já saem com ele');
        } catch (er) { toast(er.message, true); }
        e.target.value = ''; await logo(); e.target.focus();
      };
      $('#cf-logo-rm').onclick = async () => {
        if (!await confirmDlg('Remover o logótipo da clínica? Os documentos voltam a sair com o logótipo que vem com a aplicação.', 'Remover')) return;
        await act(() => DEL('config/logo'), 'Logótipo removido'); await logo(); $('#cf-logo-f').focus();
      };
    }
    logo().catch(() => {}); // a pré-visualização não atrasa nem estraga o resto do ecrã
    return;
  }
  if (sec === 'agenda') {
    const dias = (c.agenda_dias || '').split(',');
    const ano = new Date().getFullYear();
    const calc = await GET('feriados?ano=' + ano);
    body.innerHTML = `<form class="form-grid" id="cf-ag">
      ${fld('Hora de abertura', inp('agenda_inicio', c.agenda_inicio, 'type="time"'))}${fld('Hora de fecho', inp('agenda_fim', c.agenda_fim, 'type="time"'))}
      ${fld('Intervalo da agenda (min)', sel('agenda_intervalo', optsArr(['5', '10', '15', '20', '30', '60'], c.agenda_intervalo)))}<div></div>
      ${fld('Aviso no topo da agenda (todos veem)', txt('agenda_mensagem', c.agenda_mensagem, 'rows="2" placeholder="ex.: Dia 24 fechamos às 13h"'), 's4')}
      <div class="s4"><label class="f">Dias de funcionamento</label>${[1, 2, 3, 4, 5, 6, 0].map(d => `<label class="check"><input type="checkbox" data-dia="${d}" ${dias.includes(String(d)) ? 'checked' : ''}> ${DIAS[d]}</label>`).join('')}</div>
      <div class="s4"><label class="f">Feriados móveis em que a clínica fecha</label>
        ${chk('feriado_pascoa', c.feriado_pascoa === '1', 'Páscoa')}${chk('feriado_sexta_santa', c.feriado_sexta_santa === '1', 'Sexta-feira Santa')}
        ${chk('feriado_corpo_deus', c.feriado_corpo_deus === '1', 'Corpo de Deus')}${chk('feriado_carnaval', c.feriado_carnaval === '1', 'Carnaval')}</div>
      <div class="s4 row end"><button class="primary" id="cf-save">Guardar</button></div></form>
      <h2 class="h-card" style="margin-top:16px">Feriados</h2><div id="cf-fer"></div>
      <details class="mais-dados" style="margin-top:12px"><summary>Em que dias calham em ${ano} <span class="muted">${calc.length} feriados, com os móveis calculados</span></summary>
        <div style="margin-top:8px;max-width:520px">${table(calc, [{ h: 'Data', cls: 'nowrap', f: f => `${fmtDate(f.data)} <span class="muted small">${DIAS_C[new Date(f.data + 'T12:00').getDay()]}</span>` }, { h: 'Feriado', f: f => esc(f.nome) }], { empty: 'Sem feriados neste ano' })}</div></details>`;
    $('#cf-save').onclick = async () => {
      const f = readForm($('#cf-ag'));
      for (const k of ['feriado_pascoa', 'feriado_sexta_santa', 'feriado_corpo_deus', 'feriado_carnaval']) f[k] = String(f[k]);
      f.agenda_dias = $$('[data-dia]:checked', body).map(i => i.dataset.dia).join(',');
      await act(() => PUT('config', f), 'Configuração guardada'); await refreshLookups(); AG.feriados = {}; render();
    };
    crudSection($('#cf-fer'), { table: 'feriados', title: 'Feriado', cols: [{ k: 'nome', h: 'Nome', req: 1, span: 2 },
      { k: 'data', h: 'Data', req: 1, span: 2, help: 'MM-DD se repete todos os anos (ex.: 06-24); AAAA-MM-DD se é só num ano.' }, { k: 'fixo', h: 'Repete todos os anos', t: 'bool' }, { k: 'ativo', h: 'Ativo', t: 'bool' }] });
    return;
  }
  if (sec === 'mensagens') {
    const mSel = (k) => sel(k, opts(ativos(L().sms_modelos), c[k]), `aria-label="Modelo"`);
    const canais = (k) => `<span class="nowrap">${chk(k + '_sms', (c[k] || '').includes('sms'), 'SMS')} ${chk(k + '_email', (c[k] || '').includes('email'), 'E-mail')}</span>`;
    const num = (k, omissao, min) => `<input name="${k}" type="number" min="${min}" value="${esc(c[k] || omissao)}" style="width:4.5em;display:inline-block" aria-label="${k === 'lembrete_horas' ? 'Horas de antecedência' : 'Meses sem consulta'}">`;
    // [chave de config, nome, quando]: cada automatismo tem <chave>_auto, <chave>_canais e <chave>_modelo_id
    const AUTOS = [['confirmacao', 'Confirmação', 'Ao criar a marcação'], ['lembrete', 'Lembrete', `${num('lembrete_horas', 24, 1)} horas antes da consulta`],
      ['falta', 'Falta à consulta', 'No dia seguinte, a quem faltou e não remarcou'], ['aniversario', 'Aniversário', 'No dia de anos'],
      ['revisao', 'Revisão', `Aos ${num('revisao_meses', 12, 1)} meses sem consulta e sem marcação`], ['posconsulta', 'Pós-consulta', 'No dia seguinte a uma consulta realizada']];
    // valores publicados por cada fornecedor; o que conta é o resultado de "Testar e-mail" nesta instalação
    const SMTP = {
      brevo: ['Brevo', 'smtp-relay.brevo.com', 587, 'starttls', 'Utilizador: o login SMTP que o Brevo mostra em «SMTP e API» (não é o e-mail da conta). Palavra-passe: uma chave SMTP criada nessa página, não serve a palavra-passe da conta nem uma chave de API. O e-mail do remetente tem de ser um endereço ou domínio validado no Brevo.'],
      google: ['Google Workspace / Gmail', 'smtp.gmail.com', 587, 'starttls', 'Utilizador: o endereço completo. Palavra-passe: uma palavra-passe de aplicação (exige a verificação em dois passos ligada na conta); a palavra-passe normal é recusada.'],
      m365: ['Microsoft 365', 'smtp.office365.com', 587, 'starttls', 'Utilizador: o endereço completo. O administrador do Microsoft 365 tem de permitir «SMTP autenticado» nessa caixa de correio; com verificação em dois passos é precisa uma palavra-passe de aplicação. A Microsoft está a retirar este modo de acesso: se o teste falhar, use um serviço de envio como o Brevo.'],
      dominio: ['Alojamento do domínio', '', 465, 'ssl', 'Servidor: o que o alojamento indica (costuma ser mail.oseudominio.pt). Porta 465 com SSL/TLS ou 587 com STARTTLS. Utilizador: o endereço completo; palavra-passe: a da caixa de correio.'],
    };
    const fornecedorAtual = Object.keys(SMTP).find(k => SMTP[k][1] && SMTP[k][1] === c.smtp_host) || '';
    const emailOk = !!(c.smtp_host && c.smtp_de), smsOk = !!c.sms_fornecedor;
    const marca = (ok, sim, nao, neutro) => `<span class="badge ${ok ? 'info' : neutro ? '' : 'danger'}">${ok ? sim : nao}</span>`;
    body.innerHTML = `<form class="form-grid" id="cf-msg">
      <div class="s4"><h2 class="h-card">E-mail ${marca(emailOk, 'Configurado', 'Por configurar')}</h2></div>
      <details class="s4 mais-dados cf-dobra" ${emailOk ? '' : 'open'}><summary>Conta de envio <span class="muted">${emailOk ? esc(c.smtp_de) + ' · ' + esc(c.smtp_host) : 'servidor, utilizador e remetente'}</span></summary><div class="form-grid">
      ${fld('Fornecedor (preenche o servidor)', `<select id="smtp-forn">${optsArr([['', 'Outro / já preenchido'], ...Object.entries(SMTP).map(([k, v]) => [k, v[0]])], fornecedorAtual)}</select>`, 's2')}
      <div class="s2 small muted" id="smtp-nota" style="align-self:center"></div>
      ${fld('Servidor SMTP', inp('smtp_host', c.smtp_host, 'placeholder="smtp.exemplo.pt"'), 's2')}${fld('Porta', inp('smtp_porta', c.smtp_porta, 'type="number"'))}
      ${fld('Segurança', sel('smtp_seguranca', optsArr([['starttls', 'STARTTLS (587)'], ['ssl', 'SSL/TLS (465)'], ['nenhuma', 'Sem cifra (não recomendado)']], c.smtp_seguranca)))}
      ${fld('Utilizador', inp('smtp_utilizador', c.smtp_utilizador, 'autocomplete="off"'))}${fld('Palavra-passe', inp('smtp_password', c.smtp_password, 'type="password" autocomplete="new-password"'))}
      ${fld('E-mail do remetente', inp('smtp_de', c.smtp_de, 'type="email"'))}${fld('Nome do remetente', inp('smtp_nome', c.smtp_nome || c.clinica_nome))}
      <div class="s4 small muted">As respostas dos pacientes vão para o e-mail da clínica (<a href="#/config/clinica">Empresa / clínica</a>). Os e-mails levam o logótipo dos documentos.</div>
      </div></details>
      <div class="s4"><h2 class="h-card" style="margin-top:6px">SMS ${marca(smsOk, 'Configurado', 'Sem fornecedor: envia-se pelo telemóvel', true)}</h2></div>
      ${fld('Fornecedor', sel('sms_fornecedor', optsArr([['', 'Nenhum (preparar e enviar pelo telemóvel)'], ['twilio', 'Twilio'], ['http', 'Outro fornecedor (API HTTP)'], ['brevo', 'Brevo (preenche a API HTTP)']], c.sms_fornecedor)), 's2')}
      ${fld('Remetente (nome ou número)', inp('sms_remetente', c.sms_remetente, 'maxlength="11"'))}${fld('Indicativo por omissão', inp('sms_indicativo', c.sms_indicativo))}
      ${fld('Conta (Account SID)', inp('sms_conta', c.sms_conta), 's2 sms-twilio')}${fld('Token / chave da API', inp('sms_token', c.sms_token, 'type="password" autocomplete="new-password"'), 's2 sms-any')}
      ${fld('URL da API (use {para} {numero} {texto} {remetente} {token})', inp('sms_url', c.sms_url, 'placeholder="https://api.fornecedor.pt/sms?to={numero}&text={texto}"'), 's4 sms-http')}
      ${fld('Método', sel('sms_metodo', optsArr(['POST', 'GET'], c.sms_metodo)), 'sms-http')}${fld('Cabeçalho de autenticação', inp('sms_auth_header', c.sms_auth_header, 'placeholder="Authorization"'), 'sms-http')}
      ${fld('Prefixo do token', inp('sms_auth_prefixo', c.sms_auth_prefixo, 'placeholder="Bearer"'), 'sms-http')}<div class="sms-http"></div>
      ${fld('Corpo do pedido (JSON ou formulário)', txt('sms_corpo', c.sms_corpo, 'placeholder=\'{"to":"{para}","from":"{remetente}","text":"{texto}"}\''), 's4 sms-http')}
      <div class="s4"><h2 class="h-card" style="margin-top:6px">Envios automáticos</h2></div>
      <div class="s4 small muted" style="margin-bottom:6px">Só recebe quem deu consentimento de SMS ou e-mail na ficha; cada envio sai uma única vez. Os textos estão em <a href="#/config/sms">Modelos de mensagem</a>.</div>
      <div class="s4 tbl-wrap fichas-sm fichas-linhas"><table class="t" id="cf-autos"><thead><tr><th>Ligado</th><th>Automatismo</th><th>Quando</th><th>Canais</th><th>Modelo</th></tr></thead><tbody>
        ${AUTOS.map(([k, nome, quando]) => `<tr><td class="f-sel"><label class="check"><input type="checkbox" name="${k}_auto" ${c[k + '_auto'] === '1' ? 'checked' : ''} aria-label="${nome}: ligado"></label></td>
          <td class="f-quem"><b>${nome}</b></td><td class="f-linha" style="min-width:12em">${quando}</td><td class="f-meta">${canais(k + '_canais')}</td><td class="f-linha">${mSel(k + '_modelo_id')}</td></tr>`).join('')}</tbody></table></div>
      <div class="s4" style="height:6px"></div>
      ${fld('Endereço público da aplicação', inp('url_publica', c.url_publica, `type="url" placeholder="${esc(location.origin)}"`), 's2')}
      ${fld('Enviar a partir das', inp('envio_de', c.envio_de || '08:00', 'type="time"'))}${fld('e até às', inp('envio_ate', c.envio_ate || '21:00', 'type="time"'))}
      <div class="s4 small muted">O endereço público é o que o paciente abre a partir da mensagem para confirmar ou avisar que não pode vir. Os envios automáticos só levam essa ligação se ele estiver preenchido.</div>
      <div class="s4" id="cf-auto"></div>
      <div class="s4 row" style="margin-top:8px"><button type="button" id="msg-test-email">Testar e-mail</button><button type="button" id="msg-test-sms">Testar SMS</button><div class="spacer"></div><button class="primary" id="msg-save">Guardar</button></div>
    </form>`;
    const form = $('#cf-msg');
    autoConfig($('#cf-auto'), c); // chamadas de retorno, lista de espera, avaliações (automacoes.js)
    const forn = $('#smtp-forn'), nota = () => { $('#smtp-nota').textContent = SMTP[forn.value]?.[4] || 'Use os dados de envio (SMTP) da conta de e-mail da clínica. Confirme sempre com «Testar e-mail».'; };
    forn.onchange = () => { const v = SMTP[forn.value]; if (v) { if (v[1]) form.smtp_host.value = v[1]; form.smtp_porta.value = v[2]; form.smtp_seguranca.value = v[3]; App.dirty = true; } nota(); };
    nota();
    const vis = () => { const v = form.sms_fornecedor.value; $$('.sms-twilio', form).forEach(x => x.classList.toggle('hidden', v !== 'twilio')); $$('.sms-http', form).forEach(x => x.classList.toggle('hidden', v !== 'http')); $$('.sms-any', form).forEach(x => x.classList.toggle('hidden', !v)); };
    form.sms_fornecedor.onchange = () => {
      if (form.sms_fornecedor.value === 'brevo') { // SMS transacionais do Brevo pela API HTTP genérica; a chave da API escreve-a o administrador no campo do token
        Object.assign(form.sms_url, { value: 'https://api.brevo.com/v3/transactionalSMS/send' }); form.sms_metodo.value = 'POST'; form.sms_auth_header.value = 'api-key'; form.sms_auth_prefixo.value = '';
        form.sms_corpo.value = '{"sender":"{remetente}","recipient":"{numero}","content":"{texto}","type":"transactional","unicodeEnabled":true}';
        form.sms_fornecedor.value = 'http'; toast('Campos do Brevo preenchidos: falta a chave da API (campo Token) e o remetente');
      }
      vis();
    };
    vis();
    const guardar = async () => {
      const f = readForm(form);
      for (const [a] of AUTOS) { const k = a + '_canais'; f[k] = [f[k + '_sms'] && 'sms', f[k + '_email'] && 'email'].filter(Boolean).join(','); delete f[k + '_sms']; delete f[k + '_email']; f[a + '_auto'] = String(f[a + '_auto']); }
      f.url_publica = String(f.url_publica || '').trim().replace(/\/+$/, ''); autoGuardar(f);
      await PUT('config', f); await refreshLookups(); App.dirty = false;
    };
    $('#msg-save').onclick = async () => { await act(guardar, 'Configuração guardada'); };
    $('#msg-test-email').onclick = async () => { await act(guardar); const para = await promptDlg('Testar e-mail', 'Enviar teste para', c.smtp_de || ''); if (para) await act(() => POST('sms/teste', { canal: 'email', para }), 'E-mail de teste enviado'); };
    $('#msg-test-sms').onclick = async () => { await act(guardar); const para = await promptDlg('Testar SMS', 'Enviar teste para o número', ''); if (para) await act(() => POST('sms/teste', { canal: 'sms', para }), 'SMS de teste enviado'); };
    return;
  }
  if (sec === 'utilizadores') {
    if (!admin) { body.innerHTML = '<div class="empty">Sem permissão</div>'; return; }
    const us = await GET('users');
    const PERFIS = [['admin', 'Administrador'], ['medico', 'Médico'], ['rececao', 'Receção'], ['assistente', 'Assistente']];
    body.innerHTML = `<div class="row end" style="margin-bottom:10px"><button class="primary" id="us-new">Novo utilizador</button></div><div class="fichas-sm fichas-linhas">${table(us, [
      { h: 'Nome', cls: 'f-quem', f: u => `<b>${esc(u.nome)}</b>${u.ativo ? '' : ' <span class="badge">Inativo</span>'}` },
      { h: 'Login', cls: 'f-linha f-meta', f: u => `<span class="f-rot">Login: </span>${esc(u.login)}` }, { h: 'Perfil', cls: 'f-est', f: u => esc((PERFIS.find(p => p[0] === u.perfil) || [])[1]) },
      { h: 'Médico associado', cls: 'f-linha f-meta', f: u => u.medico_id ? '<span class="f-rot">Médico associado: </span>' + esc(byId(L().medicos, u.medico_id)?.nome || '') : u.perfil === 'medico' ? '<span class="badge danger" title="Sem médico associado não vê pacientes">Por associar</span>' : '' }], { onClick: u => editU(u), rowCls: u => u.ativo ? '' : 'off' })}</div>
      <p class="muted small">Carregue numa linha para editar. <b>Administrador</b>: tudo, incluindo a configuração. <b>Médico</b>: só as suas consultas e os seus pacientes. <b>Receção</b> e <b>Assistente</b>: o dia a dia da clínica.</p>`;
    const editU = u => {
      const isNew = !u; u = u || { perfil: 'rececao', ativo: 1 };
      modal({ title: isNew ? 'Novo utilizador' : 'Editar utilizador', body: `<form class="form-grid">
        ${fld('Nome *', inp('nome', u.nome, 'required'), 's2')}${fld('Login *', inp('login', u.login, 'autocomplete="off" required'), 's2')}
        ${fld('Perfil', sel('perfil', optsArr(PERFIS, u.perfil)), 's2')}${fld('Médico associado', sel('medico_id', opts(L().medicos, u.medico_id, { empty: 'Por escolher' })), 's2')}
        ${fld(isNew ? 'Palavra-passe provisória (mín. 8) *' : 'Nova palavra-passe provisória (vazio = manter)', inp('password', '', `type="password" autocomplete="new-password" minlength="8"${isNew ? ' required' : ''}`), 's2')}
        <div class="s2" style="padding-top:22px">${chk('ativo', u.ativo, 'Ativo')}</div>${u.dois_passos && u.id !== App.user.id ? `<div class="s4">${chk('tirar_dois_passos', 0, 'Desligar a verificação em dois passos (perdeu o telemóvel e os códigos)')}</div>` : ''}</form>`,
      buttons: [{ label: 'Cancelar' }, { label: 'Guardar', cls: 'primary', onClick: async c => {
        const f = readForm($('form', c.body)); f.medico_id = f.medico_id ? Number(f.medico_id) : null;
        if (!f.password) delete f.password;
        isNew ? await POST('users', f) : await PUT('users/' + u.id, f); toast('Utilizador guardado'); render();
      } }] });
    };
    $('#us-new').onclick = () => editU(null);
    return;
  }
  if (sec === 'registos') {
    if (!admin) { body.innerHTML = '<div class="empty">Sem permissão</div>'; return; }
    const logs = await GET('logs');
    body.innerHTML = `<div class="tbl-wrap">${table(logs, [{ h: 'Data', f: l => esc(l.data) }, { h: 'Utilizador', f: l => esc(l.user_nome || '-') }, { h: 'Ação', f: l => esc(l.acao) }, { h: 'Detalhe', f: l => esc(l.detalhe) }])}</div>`;
    return;
  }
  if (sec === 'backup') {
    const e = admin ? await GET('backup/estado') : null, dias = diasSemCopia(c), nunca = e && !e.descarregada_em;
    body.innerHTML = `<h2 class="h-card">Cópia de segurança</h2><p>Descarrega um ficheiro <strong>.zip</strong> com a base de dados (pacientes, agenda, faturação, stocks e configuração), os ficheiros dos pacientes (RX, fotos, documentos) e o logótipo.
      Guarde-a fora deste computador pelo menos uma vez por semana.</p>
      ${e ? `<p id="bk-estado"><b class="${dias > 7 ? 'danger' : nunca ? '' : 'ok'}">${nunca ? 'Ainda não descarregou nenhuma cópia.' : `Última cópia descarregada: ${fmtDT(e.descarregada_em)}${dias > 0 ? ` (há ${dias} dia${dias === 1 ? '' : 's'})` : ' (hoje)'}.`}</b><br>
        <span class="muted">${e.remoto ? esc(e.nota) + '</span></p>' : ''}${e.remoto ? '' : `Cópia automática diária neste computador: ${e.automatica_em ? `última em ${fmtDate(e.automatica_em)}, ${e.automaticas} guardada${e.automaticas === 1 ? '' : 's'}` : 'ainda nenhuma (a primeira faz-se poucos minutos depois de ligar o servidor)'}; ficam as últimas ${e.max}, em <code>${esc(e.pasta)}</code>.
        Estão no mesmo disco: não protegem de uma avaria, roubo ou incêndio; para isso é a cópia descarregada.</span></p>`}` : ''}
      <div class="alert"><strong>A cópia inclui a chave de assinatura das faturas.</strong> Quem tiver este ficheiro pode assinar documentos em nome da clínica: guarde-o num local seguro (disco externo fechado à chave ou armazenamento cifrado) e não o envie por e-mail. As notas, os RX e os outros dados sensíveis dos pacientes vão cifrados${e?.remoto ? ': para repor a cópia é precisa a chave <code>SEGREDO_APP</code>, que não vai aqui dentro' : ', com a chave no ficheiro <code>segredo-app.key</code> (se usar a variável <code>SEGREDO_APP</code>, a chave não vai na cópia)'}.</div>
      ${e?.partes ? `<p>Neste alojamento só se descarregam cerca de 4 MB de cada vez: a cópia vem em ${e.partes.length} partes. Descarregue-as todas e guarde-as juntas.</p>
        <p id="bk-partes">${e.partes.map((x, i) => `<a class="btn ${i ? '' : 'primary'}" ${i ? '' : 'id="bk-descarregar"'} href="${esc(x.url)}">${esc(x.nome)}</a>`).join(' ')}</p>`
      : admin ? '<p><a class="btn primary" id="bk-descarregar" href="/api/backup">Descarregar cópia de segurança</a></p>' : '<p><button class="primary" disabled>Descarregar cópia de segurança</button> <span class="muted small">Só o administrador descarrega a cópia.</span></p>'}
      <details class="mais-dados" ${e?.remoto ? 'hidden' : ''}><summary>Como repor uma cópia</summary><p class="muted small">Extraia o .zip (o descarregado ou um da pasta das cópias automáticas), pare o servidor, apague a pasta <code>data/pg</code>, ponha em <code>data/</code> o <code>clinica.sql</code>, a pasta <code>anexos</code> e o <code>logo.png</code> do .zip e volte a iniciar.
        Da pasta <code>fiscal</code> do .zip copie só o <code>chave-privada.pem</code>, e só se faltar em <code>data/fiscal</code>. Copie também o <code>segredo-app.key</code> do .zip para a pasta <code>data</code>: é a chave dos dados cifrados. Não apague o <code>data/fiscal/estado.json</code>: é por ele que a aplicação percebe que foi reposta uma cópia antiga. Nesse caso regista a reposição, fecha as séries afetadas e abre séries novas, para nenhum número de fatura se repetir.</p></details>`;
    // depois de descarregar, a data (e a faixa do topo) atualizam-se sem sair do ecrã
    if (admin) $('#bk-descarregar').addEventListener('click', () => setTimeout(async () => { await refreshLookups(); if (location.hash === '#/config/backup' && !$('.modal')) render(); }, 2500));
  }
});

// ---------- painel do administrador: o estado do sistema numa página ----------
// vermelho = há alguma coisa por fazer; azul = está feito; cinzento = informação
const painelMb = b => b >= 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' GB' : (b / 1e6).toFixed(1).replace('.', ',') + ' MB';
// linhas do estado do sistema, a partir da resposta de GET /api/admin: { ok (true feito, false por fazer, null informação), titulo, texto, href, acao }
// usadas em Configuração › Sistema › Painel (todas) e no Início do administrador (só as que estão por fazer)
function painelLinhas(p) {
  const f = p.fiscal, u = p.utilizadores, q = p.cheques;
  const lin = (ok, titulo, texto, href, acao) => ({ ok, titulo, texto, href, acao });
  return [
    f.bloqueada || !f.integridade_ok ? lin(false, 'Faturação bloqueada', 'A verificação de integridade dos documentos falhou. Não se emitem documentos até resolver.', '#/config/fiscal', 'Ver')
      : f.ambiente === 'producao' ? lin(true, 'Faturação certificada em produção', `${pl(f.series, 'série ativa', 'séries ativas')}. Integridade verificada.`, '#/config/fiscal', 'Ver')
      : lin(false, 'Faturação em preparação', f.falta.length ? 'Os documentos ainda não têm validade fiscal. Falta: ' + esc(f.falta.join('; ')) + '.' : 'Está tudo pronto para entrar em produção.', '#/config/fiscal', 'Completar'),
    lin(!!p.copia.ultima && p.copia.dias <= 7, 'Cópia de segurança', p.copia.ultima ? (p.copia.dias ? `Última cópia descarregada há ${pl(p.copia.dias, 'dia')}.` : 'Última cópia descarregada hoje.') : 'Ainda não foi descarregada nenhuma cópia.', '#/config/backup', 'Fazer cópia'),
    p.saft.documentos ? lin(p.saft.enviado, `SAF-T de ${p.saft.mes}`, p.saft.enviado ? 'Marcado como enviado à AT.' : `${pl(p.saft.documentos, 'documento')} nesse mês. Entregue o ficheiro no Portal das Finanças e marque-o como enviado.`, '#/saft', 'Abrir') : '',
    lin(p.mensagens.email || p.mensagens.sms, 'E-mail e SMS', [p.mensagens.email ? 'E-mail configurado' : 'E-mail por configurar', p.mensagens.sms ? 'SMS configurado' : 'SMS por configurar',
      p.mensagens.automaticos ? pl(p.mensagens.automaticos, 'envio automático ligado', 'envios automáticos ligados') : 'envios automáticos desligados'].join(' · ') + '.', '#/config/mensagens', 'Configurar'),
    p.mensagens.automaticos && !p.mensagens.url_publica ? lin(false, 'Endereço público por definir', 'As mensagens automáticas saem sem a ligação para o paciente confirmar ou desmarcar.', '#/config/mensagens', 'Definir') : '',
    p.mensagens.cron ? '' : lin(false, 'Tarefas agendadas desligadas', 'Falta a variável CRON_SECRET (16 ou mais caracteres) no alojamento: sem ela não saem lembretes automáticos.', '', ''),
    p.segredos && !p.segredos.cifrados ? lin(false, 'Dados dos pacientes por cifrar', 'As notas, a anamnese, os RX e as palavras-passe de envio estão guardados sem cifra na base de dados. Falta definir a chave (SEGREDO_APP) no alojamento.', '#/config/seguranca', 'Ver') : '',
    p.segredos?.ilegiveis?.length ? lin(false, 'Palavras-passe de envio por repor', 'A palavra-passe do e-mail ou a chave de SMS foram cifradas com outra chave (por exemplo, uma cópia reposta noutra máquina). Volte a escrevê-las.', '#/config/mensagens', 'Escrever') : '',
    u.por_mudar_pw ? lin(false, 'Palavras-passe por mudar', (u.por_mudar_pw === 1 ? '1 utilizador ainda não escolheu a sua palavra-passe.' : `${u.por_mudar_pw} utilizadores ainda não escolheram a sua palavra-passe.`), '#/config/utilizadores', 'Ver') : '',
    u.sem_medico ? lin(false, 'Médicos sem ficha associada', (u.sem_medico === 1 ? '1 utilizador com perfil de médico não está ligado a um médico e não vê pacientes.' : `${u.sem_medico} utilizadores com perfil de médico não estão ligados a um médico e não veem pacientes.`), '#/config/utilizadores', 'Corrigir') : '',
    q.total ? lin(!q.a_caducar && !q.por_faturar && q.entidade_ok, 'Cheques-dentista', [!q.entidade_ok && 'falta o NIF da entidade que os paga', q.a_caducar && `${q.a_caducar} a caducar por utilizar`,
      q.por_faturar && `${q.por_faturar} por faturar`, q.por_receber && `${pl(q.por_receber, 'faturado', 'faturados')} à espera de pagamento`].filter(Boolean).join(' · ') || 'Nada a caducar nem por faturar.', q.entidade_ok ? '#/cheques' : '#/config/cheque', q.entidade_ok ? 'Abrir' : 'Preencher') : '',
    lin(u.falhados_24h > 20 ? false : null, 'Tentativas de entrada falhadas', `${u.falhados_24h} nas últimas 24 horas.`, '#/config/registos', 'Ver registos'),
    ...entidadesPainel(p),
    demoFatSeguir(p.dados?.demo_faturacao) ? lin(false, 'Dados de demonstração', `A preparar a faturação de exemplo: <span class="demo-fat">${demoFatTexto(p.dados.demo_faturacao)}</span>. Avança sozinha enquanto um administrador tiver a aplicação aberta; esta linha desaparece quando acabar.`, '', '') : '',
    p.dados?.demo_repor && !p.dados.demo_faturacao ? lin(null, 'Dados de demonstração', 'Esta instalação é de demonstração. <button type="button" class="sm" data-demo-repor>Repor os dados de demonstração</button>', '', '') : '',
  ].filter(Boolean);
}
// Dados de demonstração num alojamento (DEMO=1): a faturação de exemplo faz-se aos lotes. Enquanto houver trabalho, o browser do administrador
// pede o lote seguinte (um pedido de cada vez) e atualiza o progresso onde ele estiver à vista. → true enquanto houver trabalho
let demoFatAtivo = false;
const demoFatTexto = e => `${e.feitos} de ${e.total || '…'} documentos`;
function demoFatSeguir(e) {
  if (!e) return false;
  if (!demoFatAtivo) {
    demoFatAtivo = true;
    (async () => {
      for (let falhas = 0; falhas < 5;) {
        let r; try { r = await api('POST', '/admin/demo', {}); falhas = 0; } catch { falhas++; await new Promise(f => setTimeout(f, 4000)); continue; }
        if (!r.pendente) { document.querySelectorAll('.demo-fat').forEach(s => { s.textContent = 'concluída'; }); break; }
        document.querySelectorAll('.demo-fat').forEach(s => { s.textContent = demoFatTexto(r.pendente); });
      }
      demoFatAtivo = false;
    })();
  }
  return true;
}
// Início do administrador: o mês em números, o que está por tratar e os atalhos; o que é técnico fica recolhido em "Sistema"
function painelInicio(p) {
  const n = p.numeros, u = p.utilizadores, porTratar = painelLinhas(p).filter(l => l.ok === false);
  const num = (l, v, sub) => `<div><dt>${l}</dt><dd class="num">${v}</dd>${sub ? `<dd class="small muted">${sub}</dd>` : ''}</div>`;
  return `<div class="card" id="in-painel"><div class="row between"><h3>Painel${porTratar.length ? ` <span class="badge danger n" title="Por tratar">${porTratar.length}</span>` : ''}</h3><a class="lnk" href="#/config/painel">Ver tudo</a></div>
    <dl class="pn-nums">${num('Faturado este mês', eur(n.faturado_mes), 'recebido ' + eur(n.recebido_mes))}${num('Marcações este mês', n.marcacoes_mes, pl(n.documentos_mes, 'documento emitido', 'documentos emitidos'))}
      ${num('Pacientes ativos', n.pacientes, n.pacientes_mes ? `${pl(n.pacientes_mes, 'novo')} este mês` : 'nenhum novo este mês')}</dl>
    ${porTratar.length ? `<ul class="pn-avisos" aria-label="Por tratar">${porTratar.map(l => `<li><span class="grow"><b>${l.titulo}</b><br><span class="muted small">${l.texto}</span></span>${l.href ? `<a class="lnk" href="${l.href}">${l.acao}</a>` : ''}</li>`).join('')}</ul>`
      : '<div class="muted small pn-ok">Nada por tratar: faturação, cópia de segurança e mensagens em ordem.</div>'}
    <div class="row pn-atalhos"><a class="btn sm" href="#/estatisticas">Estatísticas</a><a class="btn sm" href="#/config/utilizadores">Utilizadores</a><a class="btn sm" href="#/config/backup">Cópia de segurança</a></div>
    <details class="mais-dados"><summary>Sistema</summary><div class="small muted" style="margin-top:6px">Dados guardados: ${painelMb(p.dados.base_bytes)}${p.dados.ficheiros ? ` e ${pl(p.dados.ficheiros, 'anexo')} (${painelMb(p.dados.ficheiros_bytes)})` : ''} · ${pl(u.ativos, 'utilizador ativo', 'utilizadores ativos')}, ${u.sessoes.length} com sessão aberta ·
      ${pl(u.falhados_24h, 'entrada falhada', 'entradas falhadas')} em 24 horas · versão ${esc(p.versao)}, ${p.alojamento === 'remoto' ? 'alojada na Internet' : 'instalada neste computador'}. <a href="#/config/registos">Registos</a></div></details></div>`;
}
async function painelAdmin(body) {
  if (App.user.perfil !== 'admin') { body.innerHTML = '<div class="alert">Sem permissão: o painel é só para administradores.</div>'; return; }
  const p = await GET('admin'), u = p.utilizadores, n = p.numeros, mb = painelMb;
  const estado = painelLinhas(p).map(({ ok, titulo, texto, href, acao }) => `<tr><td class="nowrap"><span class="badge ${ok === null ? '' : ok ? 'info' : 'danger'}">${ok === null ? 'Info' : ok ? 'Feito' : 'Por fazer'}</span></td>
    <td><b>${titulo}</b><br><span class="muted small">${texto}</span></td><td class="right nowrap">${href ? `<a href="${href}">${acao}</a>` : ''}</td></tr>`).join('');
  body.innerHTML = `
    <div class="facts">
      <div class="fact"><div class="l">Pacientes ativos</div><div class="v">${n.pacientes}</div><div class="small muted">${pl(n.pacientes_mes, 'novo')} este mês</div></div>
      <div class="fact"><div class="l">Marcações este mês</div><div class="v">${n.marcacoes_mes}</div><div class="small muted">${pl(n.documentos_mes, 'documento emitido', 'documentos emitidos')}</div></div>
      <div class="fact"><div class="l">Faturado este mês</div><div class="v">${eur(n.faturado_mes)}</div><div class="small muted">Recebido ${eur(n.recebido_mes)}</div></div>
      <div class="fact"><div class="l">Dados guardados</div><div class="v">${mb(p.dados.base_bytes)}</div><div class="small muted">${p.dados.ficheiros ? `${pl(p.dados.ficheiros, 'anexo')}, ${mb(p.dados.ficheiros_bytes)}` : 'sem anexos'}</div></div>
    </div>
    <h2>Estado do sistema</h2>
    <div class="tbl-wrap"><table id="pa-estado"><tbody>${estado}</tbody></table></div>
    <div class="grid g2" style="margin-top:12px">
      <div><h2>Quem está ligado</h2>${table(u.sessoes, [{ h: 'Utilizador', f: r => esc(r.nome) }, { h: 'Perfil', f: r => esc({ admin: 'Administrador', medico: 'Médico', rececao: 'Receção', assistente: 'Assistente' }[r.perfil] || r.perfil) }, { h: 'Entrou', cls: 'nowrap', f: r => fmtDT(r.desde) }], { empty: 'Ninguém' })}
        <div class="small muted" style="margin-top:6px">${pl(u.ativos, 'utilizador ativo', 'utilizadores ativos')}. <a href="#/config/utilizadores">Gerir utilizadores</a></div></div>
      <div><h2>Atividade recente</h2>${table(p.atividade, [{ h: 'Quando', cls: 'nowrap', f: r => fmtDT(r.data) }, { h: 'Quem', f: r => esc(r.user_nome || '-') }, { h: 'O quê', f: r => `${esc(r.acao)}${r.detalhe ? ` <span class="muted small">${esc(String(r.detalhe).slice(0, 60))}</span>` : ''}` }], { empty: 'Sem registos' })}
        <div class="small muted" style="margin-top:6px"><a href="#/config/registos">Ver todos os registos</a></div></div>
    </div>
    <div class="small muted" style="margin-top:12px">Versão ${esc(p.versao)} · ${p.alojamento === 'remoto' ? 'alojada na Internet, com base de dados externa' : 'instalada neste computador'}</div>`;
}

// Repor os dados de demonstração (só instalações com DEMO=1): apaga TUDO e volta a criar os dados de exemplo. Pede a palavra-passe do administrador.
document.addEventListener('click', e => {
  if (!e.target.closest?.('[data-demo-repor]')) return;
  modal({ title: 'Repor os dados de demonstração', body: `<p class="alert danger">Apaga <b>tudo</b> o que está nesta instalação (pacientes, agenda, documentos, utilizadores, configuração) e volta a criar os dados de exemplo. Não se pode desfazer.</p>
    <div class="form-grid">${fld('A sua palavra-passe', '<input type="password" id="dr-pw" autocomplete="current-password">', 's4')}</div>
    <p class="small muted" style="margin:10px 0 0">Depois de repor, entre de novo como administrador com a palavra-passe definida no alojamento. A faturação de exemplo demora alguns minutos a ficar completa.</p>`,
  buttons: [{ label: 'Cancelar' }, { label: 'Apagar tudo e repor', cls: 'danger', onClick: async c => {
    await api('POST', '/admin/demo-repor', { password: $('#dr-pw', c.body).value });
    toast('Dados apagados. A recriar a demonstração…'); setTimeout(() => location.reload(), 4000);
  } }] });
});
