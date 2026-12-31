'use strict';
// Configuração › Sistema › Importar: trazer as fichas do programa antigo (CSV ou Excel).
// Três passos na mesma página: Ficheiro → Colunas → Ensaio e confirmar. Quem lê e interpreta o ficheiro é o servidor (importar.js);
// o ficheiro fica só na memória deste ecrã e é reenviado em cada passo (nada fica guardado no servidor).

const impNum = n => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
const impPl = (n, um, varios) => `${impNum(n)} ${n === 1 ? um : varios}`;
// bytes → base64, comprimidos primeiro (gzip) quando o browser sabe e o ficheiro é texto: um CSV grande cabe assim num só pedido
async function impCarga(bytes) {
  let gzip = false;
  if (typeof CompressionStream === 'function' && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); gzip = true;
  }
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { ficheiro: btoa(bin), gzip };
}
function impDescarregar(nome, csv) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = nome; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const IMP_RES = { criada: ['A criar', 'ok'], atualizada: ['A completar', 'ok'], duplicada: ['Já existe', ''], rejeitada: ['Rejeitada', 'danger'] };
const IMP_SEP = { ';': 'ponto e vírgula', ',': 'vírgula', '\t': 'tabulação' };

async function importarSection(body, admin) {
  if (!admin) { body.innerHTML = '<div class="empty">Sem permissão</div>'; return; }
  const info = await GET('importar'), MB = Math.round(info.limites.bytes / 1048576);
  body.innerHTML = `<h2 class="h-card">Importar pacientes do programa antigo</h2>
    <p class="muted small imp-intro">No programa antigo (NoviGest ou outro), abra a lista de pacientes e exporte-a para Excel ou CSV — costuma estar em Listagens ou em Utentes › Exportar.
      Carregue aqui esse ficheiro. Nada é gravado antes de confirmar no passo 3.<br>
      Importam-se só as fichas dos pacientes. Marcações e saldos ainda não se importam por ficheiro. Faturas do programa antigo nunca se importam: a faturação certificada não aceita documentos de outro programa (consultam-se lá).</p>
    <div id="imp-ultima"></div>
    <section class="imp-passo"><h3><span class="imp-n">1</span> Ficheiro</h3>
      <div class="row"><label class="btn primary imp-escolher" for="imp-file">Escolher ficheiro</label><input type="file" id="imp-file" class="sr-only" aria-label="Escolher ficheiro de pacientes (CSV ou Excel)" accept=".csv,.txt,.tsv,.xlsx,text/csv">
        <span class="muted" id="imp-nome">Nenhum ficheiro escolhido</span><span class="spacer"></span>
        <a class="btn" id="imp-modelo" href="/api/importar/modelo" download="modelo-pacientes.csv">Descarregar modelo CSV</a></div>
      <p class="muted small">CSV (separado por ponto e vírgula, vírgula ou tabulação) ou Excel .xlsx (lê a 1.ª folha). A 1.ª linha tem os nomes das colunas. Até ${MB} MB e ${impNum(info.limites.linhas)} linhas de cada vez.
        Se o ficheiro de Excel não abrir aqui: no Excel, use Guardar como › CSV.</p>
      <div id="imp-fich" class="small" role="status"></div></section>
    <section class="imp-passo" id="imp-p2" hidden></section>
    <section class="imp-passo" id="imp-p3" hidden></section>`;
  let carga = null, analise = null;

  const ultima = u => {
    if (!u) { $('#imp-ultima').innerHTML = ''; return; }
    const partes = [impPl(u.criados, 'ficha criada', 'fichas criadas')];
    if (u.atualizados) partes.push(impPl(u.atualizados, 'completada', 'completadas'));
    if (u.duplicados) partes.push(impPl(u.duplicados, 'já existia', 'já existiam'));
    if (u.rejeitadas) partes.push(impPl(u.rejeitadas, 'linha rejeitada', 'linhas rejeitadas'));
    $('#imp-ultima').innerHTML = `<div class="alert info imp-ult"><span><b>Última importação</b> · ${fmtDT(u.criado_em)}${u.ficheiro ? ' · ' + esc(u.ficheiro) : ''}${u.utilizador ? ' · ' + esc(u.utilizador) : ''}<br>
      ${u.desfeita_em ? `<span class="muted">Desfeita em ${fmtDT(u.desfeita_em)}.</span>` : partes.join(' · ') + '.'}
      ${!u.desfeita_em && u.com_atividade ? `<br><span class="small">Já não se pode desfazer: ${u.com_atividade === 1 ? 'uma das fichas criadas já tem' : impNum(u.com_atividade) + ' das fichas criadas já têm'} marcações, tratamentos, documentos ou outros registos.</span>` : ''}</span>
      <span class="row"><a class="btn" href="/api/importar/relatorio/${u.id}" download="importacao-${u.id}.csv">Relatório</a>
      ${u.pode_desfazer ? '<button id="imp-desfazer" class="danger">Desfazer</button>' : ''}</span></div>`;
    if (u.pode_desfazer) $('#imp-desfazer').onclick = async () => {
      const oQue = [u.criados ? `As ${impPl(u.criados, 'ficha criada é apagada', 'fichas criadas são apagadas')}.` : '', u.atualizados ? 'Os campos preenchidos nas fichas que já existiam voltam a ficar vazios.' : ''].filter(Boolean).join(' ');
      if (!await confirmDlg(`Desfazer a última importação? ${oQue}`, 'Desfazer', true)) return;
      await act(() => POST('importar/desfazer', { id: u.id }), 'Importação desfeita');
      ultima((await GET('importar')).ultima);
    };
  };
  ultima(info.ultima);

  const limpar = (...ids) => ids.forEach(id => { const s = $(id); s.hidden = true; s.innerHTML = ''; });
  const pedido = () => ({ ...carga, mapa: $$('#imp-p2 select[data-col]').map(s => s.value), capitalizar: $('#imp-cap').checked, duplicados: $('#imp-dup').value });

  // o botão do browser ("Choose File") não se traduz: o nosso mostra o nome do ficheiro ao lado e passa a secundário depois de escolhido
  const nomeFich = n => { $('#imp-nome').textContent = n || 'Nenhum ficheiro escolhido'; $('.imp-escolher').classList.toggle('primary', !n); $('.imp-escolher').textContent = n ? 'Escolher outro' : 'Escolher ficheiro'; };
  $('#imp-file').onchange = async e => {
    const f = e.target.files[0]; carga = analise = null; limpar('#imp-p2', '#imp-p3'); $('#imp-fich').innerHTML = '';
    nomeFich(f && f.name);
    if (!f) return;
    const recusar = msg => { e.target.value = ''; nomeFich(''); $('#imp-fich').innerHTML = `<div class="alert danger">${esc(msg)}</div>`; };
    if (f.size > info.limites.bytes) return recusar(`O ficheiro tem mais de ${MB} MB. Divida-o em partes (por exemplo, por letra do nome) e importe uma de cada vez.`);
    const c = await impCarga(new Uint8Array(await f.arrayBuffer()));
    // o pedido tem de caber no limite do servidor (um Excel já vem comprimido e não encolhe mais)
    if (c.ficheiro.length > 4.4e6) return recusar(/\.xlsx$/i.test(f.name) ? 'Este ficheiro de Excel é demasiado grande. No Excel, use Guardar como › CSV e carregue esse ficheiro.' : 'O ficheiro é demasiado grande para este browser. Divida-o em partes e importe uma de cada vez.');
    c.nome = f.name;
    let a; try { a = await POST('importar/analisar', c); } catch (err) { return recusar(err.message); }
    carga = c; analise = a;
    $('#imp-fich').innerHTML = `${impPl(a.total, 'linha', 'linhas')} · ${a.tipo === 'xlsx' ? 'Excel (1.ª folha)' : `CSV separado por ${IMP_SEP[a.separador] || a.separador} · ${esc(a.codificacao)}`}`;
    colunas();
  };

  function colunas() {
    const a = analise, p2 = $('#imp-p2');
    const opts = v => optsArr([['', '— não importar —'], ...info.campos], v);
    p2.hidden = false;
    p2.innerHTML = `<h3><span class="imp-n">2</span> Colunas</h3>
      <p class="muted small">Confirme a que campo da ficha corresponde cada coluna do ficheiro${a.guardado ? ' (as escolhas da última importação já vêm feitas)' : ''}. As que ficarem em "não importar" são ignoradas.
        Os seguros e os médicos só são reconhecidos se já existirem na Configuração com o mesmo nome.</p>
      <div class="imp-cols" role="group" aria-label="Colunas do ficheiro">${a.cabecalho.map((h, i) => `<div class="imp-col"><span class="imp-cab"><b>${esc(h) || `(coluna ${i + 1})`}</b>
        <span class="muted small">${a.exemplos[i] ? 'ex.: ' + esc(a.exemplos[i]) : 'sem valores'}</span></span>
        <select data-col="${i}" aria-label="Campo da ficha para a coluna ${esc(h) || i + 1}">${opts(a.sugestao[i])}</select></div>`).join('')}</div>
      <div class="row imp-ops"><label class="check"><input type="checkbox" id="imp-cap" checked> Nomes em MAIÚSCULAS passam a Maiúscula Inicial</label>
        <label class="imp-dup">Fichas que já existem <select id="imp-dup"><option value="saltar">saltar (não mexe)</option><option value="atualizar">preencher só os campos vazios</option></select></label>
        <div class="spacer"></div><button class="primary" id="imp-sim">Ensaiar</button></div>`;
    const marcar = () => $$('#imp-p2 select[data-col]').forEach(s => s.classList.toggle('imp-sem', !s.value));
    marcar();
    $$('#imp-p2 select, #imp-cap').forEach(s => s.onchange = () => { marcar(); limpar('#imp-p3'); }); // mudou uma escolha: o ensaio anterior já não vale
    $('#imp-sim').onclick = async () => {
      if (!pedido().mapa.includes('nome')) return toast('Escolha a coluna que tem o nome do paciente', true);
      ensaio(await act(() => POST('importar/pacientes', { ...pedido(), simular: true })));
    };
  }

  const contas = r => `<div class="imp-contas">
    <div class="${r.criados ? 'ok' : ''}"><b>${impNum(r.criados)}</b><span>${r.simular ? 'a criar' : 'criadas'}</span></div>
    ${r.atualizados ? `<div class="ok"><b>${impNum(r.atualizados)}</b><span>${r.simular ? 'a completar' : 'completadas'}</span></div>` : ''}
    <div><b>${impNum(r.duplicados)}</b><span>já existem</span></div>
    <div class="${r.avisos ? 'danger' : ''}"><b>${impNum(r.avisos)}</b><span>com avisos</span></div>
    <div class="${r.rejeitadas ? 'danger' : ''}"><b>${impNum(r.rejeitadas)}</b><span>rejeitadas</span></div></div>`;
  const TIPO = { aviso: ['aviso', 'warn'], rejeitada: ['rejeitada', 'danger'], duplicada: ['já existe', ''] };
  const motivos = r => !r.motivos.length ? '' : `<ul class="imp-motivos">${r.motivos.map(m => `<li><b>${impNum(m.n)} ×</b> <span class="badge ${TIPO[m.tipo][1]}">${TIPO[m.tipo][0]}</span> ${esc(m.motivo)}</li>`).join('')}</ul>`;

  function ensaio(r) {
    const p3 = $('#imp-p3'), fazer = r.criados + r.atualizados;
    p3.hidden = false;
    p3.innerHTML = `<h3><span class="imp-n">3</span> Ensaio e confirmar</h3>
      <p class="muted small">Isto é o que vai acontecer. Ainda não foi gravado nada.</p>
      ${contas(r)}
      ${r.sem_data_nasc ? `<p class="small">${impPl(r.sem_data_nasc, 'ficha fica', 'fichas ficam')} sem data de nascimento: entram na mesma e aparecem com "Em falta" até alguém a preencher.</p>` : ''}
      ${r.avisos ? '<p class="small">Linhas com avisos entram, mas o valor que não se percebeu fica vazio. As rejeitadas não entram.</p>' : ''}
      ${motivos(r)}
      <p class="small muted" style="margin:10px 0 4px">${r.total > r.previa.length ? `Primeiras ${r.previa.length} de ${impNum(r.total)} linhas` : 'Linhas do ficheiro'}, como ficam depois de lidas:</p>
      <div class="tbl-wrap imp-previa fichas-sm fichas-linhas">${table(r.previa, [{ h: 'Linha', f: l => `<span class="f-rot">linha </span>${l.linha}`, cls: 'right f-meta' },
        { h: 'Resultado', cls: 'f-est', f: l => `<span class="badge ${IMP_RES[l.resultado][1]}">${IMP_RES[l.resultado][0]}</span>${l.avisos ? ' <span class="badge warn">aviso</span>' : ''}` },
        { h: 'Nome', cls: 'f-quem', f: l => esc(l.nome) }, { h: 'Nascimento', cls: 'f-meta', f: l => /^\d{4}-/.test(l.data_nasc) ? fmtDate(l.data_nasc) : esc(l.data_nasc) }, { h: 'NIF', cls: 'f-meta', f: l => l.nif ? '<span class="f-rot">NIF </span>' + esc(l.nif) : '' }, { h: 'Telemóvel', cls: 'f-meta', f: l => esc(l.telemovel) },
        { h: 'Motivo', cls: 'f-linha', f: l => esc(l.motivo) }])}</div>
      <div class="row imp-fim"><button id="imp-rel">Descarregar relatório do ensaio</button><div class="spacer"></div>
        <button class="primary" id="imp-go" ${fazer ? '' : 'disabled'}>${fazer ? `Importar ${impPl(fazer, 'ficha', 'fichas')}` : 'Nada para importar'}</button></div>`;
    $('#imp-rel').onclick = () => impDescarregar('ensaio-importacao.csv', r.relatorio);
    $('#imp-go').onclick = async () => {
      const frase = [r.criados ? `criar ${impPl(r.criados, 'ficha', 'fichas')}` : '', r.atualizados ? `completar ${impPl(r.atualizados, 'ficha que já existe', 'fichas que já existem')}` : ''].filter(Boolean).join(' e ');
      if (!await confirmDlg(`Importar agora? Vai ${frase}.`, 'Importar')) return;
      const f = await act(() => POST('importar/pacientes', pedido()), 'Importação concluída');
      // o ficheiro sai da memória; fica o resultado, o relatório e a possibilidade de desfazer
      carga = analise = null; $('#imp-file').value = ''; nomeFich(''); $('#imp-fich').innerHTML = ''; limpar('#imp-p2');
      p3.innerHTML = `<h3>Importação concluída</h3>${contas(f)}${motivos(f)}
        <div class="row imp-fim"><button id="imp-rel">Descarregar relatório</button><div class="spacer"></div><a class="btn primary" href="#/pacientes">Ver pacientes</a></div>`;
      $('#imp-rel').onclick = () => impDescarregar(`importacao-${f.id}.csv`, f.relatorio);
      ultima((await GET('importar')).ultima);
      refreshLookups().catch(() => {});
    };
    p3.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
}
