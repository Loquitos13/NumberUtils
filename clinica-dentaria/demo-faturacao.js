'use strict';
// Faturação de demonstração (DEMO=1), segundo passo dos dados de demonstração: três meses de faturas-recibo, faturas por pagar, recibos,
// uma nota de crédito, um documento anulado e a caixa de hoje — para a Faturação, os Saldos, o Fecho de caixa e as Estatísticas terem conteúdo.
//
// Os documentos saem TODOS pelo núcleo fiscal (FISCAL.emitir / FISCAL.anular), como na aplicação: série de preparação, numeração, assinatura e
// cadeia de hashes são as dele. Aqui não há SQL sobre documentos, linhas nem pagamentos.
//
// Porque é um passo à parte, e não o fim de seedDemo: seedDemo corre a meio do carregamento de db.js, antes do module.exports, e o núcleo
// fiscal precisa de db.js inteiro (getConfig, lerFicheiro, gravarFicheiro). Por isso db.js chama isto na última linha, numa transação própria:
// também tudo ou nada. Entre os dois passos a base é uma demonstração coerente, só sem faturação.
//
// Só corre com a marca demo_faturacao='pendente', que só o seedDemo desta versão grava: uma base de demonstração criada antes (ou qualquer
// outra base) nunca é tocada. A marca é relida dentro da transação (as transações de escrita ficam em fila entre instâncias: a segunda já
// encontra 'feita'). Um erro fica registado e a marca passa a 'falhou': nunca impede o arranque nem se repete a cada arranque.
const D = require('./db');

const MARCA = 'demo_faturacao';
const marca = () => D.get('SELECT valor FROM config WHERE chave=?', MARCA)?.valor;
const gravarMarca = v => D.run('INSERT INTO config VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', MARCA, v);
const p2 = n => String(n).padStart(2, '0');
const isoL = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const mais = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoL(d); };
const r2 = n => Math.round(n * 100) / 100;
const MEIOS = ['Multibanco', 'Numerário', 'MB WAY', 'Multibanco', 'Cartão de crédito', 'Transferência', 'Numerário'];

function emitirTudo() {
  const FISCAL = require('./fiscal'); // só aqui: db.js já acabou de carregar
  const hoje = isoL(new Date()), ontem = mais(hoje, -1);
  const admin = D.get("SELECT id, nome, perfil FROM users WHERE perfil='admin' AND ativo=1 ORDER BY id LIMIT 1"); // datas com mais de 7 dias: só um administrador
  if (!admin) throw new Error('sem administrador');
  // os atos feitos em consultas que o primeiro passo criou, com a taxa de IVA do serviço (a linha vai como a aplicação a monta em linhaFiscal)
  const atos = D.all(`SELECT t.id, t.paciente_id, t.medico_id, t.servico_id, t.descricao, t.dente, t.preco, t.desconto_pct, t.data, t.marcacao_id,
      v.id iva_id, v.taxa, v.codigo, v.regiao, v.isencao_cod, v.isencao_motivo
    FROM tratamentos t JOIN servicos s ON s.id=t.servico_id JOIN ivas v ON v.id=s.iva_id AND v.ativo=1
    WHERE t.estado='realizado' AND t.documento_id IS NULL AND t.cheque_id IS NULL AND t.oferta_motivo IS NULL AND t.marcacao_id IS NOT NULL AND t.preco > 0 AND t.data <= ?
    ORDER BY t.data, t.id`, hoje);
  const iva = v => ({ iva: Number(v.taxa) || 0, iva_id: v.iva_id, iva_codigo: Number(v.taxa) ? (['RED', 'INT', 'NOR'].includes(v.codigo) ? v.codigo : 'NOR') : 'ISE', regiao: v.regiao,
    isencao_cod: Number(v.taxa) ? null : v.isencao_cod, isencao_motivo: Number(v.taxa) ? null : v.isencao_motivo });
  const linha = t => ({ descricao: t.descricao, dente: t.dente, servico_id: t.servico_id, tratamento_id: t.id, qtd: 1, preco: t.preco, desconto_pct: t.desconto_pct || 0, ...iva(t) });
  const total = t => r2(t.preco * (1 - (t.desconto_pct || 0) / 100));
  const rx = D.get("SELECT s.id servico_id, s.nome descricao, s.preco, v.id iva_id, v.taxa, v.codigo, v.regiao, v.isencao_cod, v.isencao_motivo FROM servicos s JOIN ivas v ON v.id=s.iva_id WHERE s.codigo='D002'");

  // três meses: uns 38 atos espaçados ao longo do período; hoje: as consultas por cobrar, menos duas (ficam para mostrar a cobrança)
  const passados = atos.filter(t => t.data < hoje), deHoje = atos.filter(t => t.data === hoje);
  // (de cada fatia do período, duas vezes em três o ato de maior valor: sem isso saíam quase só consultas e higienes)
  const N = Math.min(38, passados.length), escolhidos = Array.from({ length: N }, (_, i) => {
    const fatia = passados.slice(Math.floor(i * passados.length / N), Math.floor((i + 1) * passados.length / N));
    return i % 3 ? fatia.reduce((a, t) => (t.preco > a.preco ? t : a)) : fatia[0];
  }).sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id);
  const passos = []; // { data, ordem, fn } — emitem-se por ordem de data (cada série só aceita datas que não recuem)
  const ligar = [], faturas = []; // [ato, documento] para ligar no fim; faturas por pagar
  const base = t => ({ paciente_id: t.paciente_id, medico_id: t.medico_id, data: t.data, data_prestacao: t.data });
  escolhidos.forEach((t, i) => {
    const linhas = [linha(t)];
    if (rx && i % 4 === 1 && t.dente) linhas.push({ descricao: rx.descricao, dente: t.dente, servico_id: rx.servico_id, qtd: 1, preco: rx.preco, desconto_pct: t.desconto_pct || 0, ...iva(rx) });
    const tot = r2(linhas.reduce((a, l) => a + r2(l.preco * (1 - l.desconto_pct / 100)), 0));
    if (i % 7 === 4) { // fatura sem pagamento: fica em dívida (Saldos de pacientes)
      passos.push({ data: t.data, ordem: i, fn: () => { const id = FISCAL.emitir({ ...base(t), tipo: 'FT', linhas }, admin); ligar.push([t.id, id]); faturas.push({ id, t, tot, n: faturas.length }); } });
      return;
    }
    const pagamentos = i % 7 === 3 && tot >= 60 ? [{ metodo: 'Numerário', valor: 20 }, { metodo: 'Multibanco', valor: r2(tot - 20) }] : [{ metodo: MEIOS[i % MEIOS.length], valor: tot }];
    if (i === 10) { // emitida com o meio de pagamento errado: anula-se e emite-se outra (um documento emitido nunca se altera)
      passos.push({ data: t.data, ordem: i - 0.5, fn: () => FISCAL.anular(FISCAL.emitir({ ...base(t), tipo: 'FR', linhas, pagamentos: [{ metodo: 'Cheque', valor: tot }] }, admin), 'Meio de pagamento errado: emitida de novo', admin) });
    }
    passos.push({ data: t.data, ordem: i, fn: () => ligar.push([t.id, FISCAL.emitir({ ...base(t), tipo: 'FR', linhas, pagamentos }, admin)]) });
  });
  // o que acontece depois às faturas por pagar: a 1.ª é paga por inteiro, a 2.ª em parte, a 3.ª leva um desconto por nota de crédito; as outras ficam em dívida
  const depois = (f, dias) => { const d = mais(f.t.data, dias); return d > ontem ? (f.t.data > ontem ? f.t.data : ontem) : d; };
  const nFT = escolhidos.filter((_, i) => i % 7 === 4).map(t => ({ t })); // as faturas por pagar, pela ordem em que vão sair (`faturas` só existe quando os passos correm)
  const recibo = (k, valorDe, metodo, dias) => nFT[k] && passos.push({ data: depois(nFT[k], dias), ordem: 1000 + k, fn: () => {
    const f = faturas[k], valor = valorDe(f), data = depois(f, dias), numero = D.get('SELECT numero FROM documentos WHERE id=?', f.id).numero;
    FISCAL.emitir({ tipo: 'RG', paciente_id: f.t.paciente_id, medico_id: f.t.medico_id, data, ref_documento_id: f.id,
      linhas: [{ descricao: `Liquidação ${numero} de ${data.split('-').reverse().join('/')}`, preco: valor, ref_documento: numero }], pagamentos: [{ metodo, valor, documento_id: f.id }] }, admin);
  } });
  recibo(0, f => f.tot, 'Transferência', 6);
  recibo(1, f => r2(Math.min(f.tot / 2, 40)), 'Multibanco', 9);
  // a nota de crédito sai no mês da fatura: noutro mês, as estatísticas desse mês mostravam um médico com valor negativo
  const noMes = (f, dias) => { const d = depois(f, dias); return d.slice(0, 7) === f.t.data.slice(0, 7) ? d : f.t.data; };
  if (nFT[2]) passos.push({ data: noMes(nFT[2], 4), ordem: 1002, fn: () => { const f = faturas[2], valor = r2(Math.min(15, total(f.t) / 2));
    FISCAL.emitir({ tipo: 'NC', paciente_id: f.t.paciente_id, medico_id: f.t.medico_id, data: noMes(f, 4), ref_documento_id: f.id, ref_motivo: 'desconto',
      linhas: [{ ...linha(f.t), descricao: `Desconto: ${f.t.descricao}`.slice(0, 200), preco: valor, desconto_pct: 0 }] }, admin);
  } });
  deHoje.slice(0, Math.max(0, deHoje.length - 2)).forEach((t, i) => passos.push({ data: hoje, ordem: 2000 + i, fn: () => {
    ligar.push([t.id, FISCAL.emitir({ ...base(t), tipo: 'FR', linhas: [linha(t)], pagamentos: [{ metodo: MEIOS[(i * 2) % MEIOS.length], valor: total(t) }] }, admin), t.marcacao_id]);
  } }));

  passos.sort((a, b) => a.data.localeCompare(b.data) || a.ordem - b.ordem);
  for (const p of passos) p.fn();
  // como na cobrança da aplicação: o ato fica ligado ao documento e a consulta de hoje, já cobrada, passa a Concluída
  if (ligar.length) D.run(`UPDATE tratamentos t SET documento_id=v.d FROM (VALUES ${ligar.map(([t, d]) => `(${Number(t)},${Number(d)})`).join(',')}) v(t, d) WHERE t.id=v.t`);
  const cobradas = ligar.filter(l => l[2]).map(l => Number(l[2]));
  if (cobradas.length) D.run(`UPDATE marcacoes SET estado_id=(SELECT id FROM estados WHERE nome='Concluída' AND categoria='REALIZADAS') WHERE id IN (${cobradas.join(',')})
    AND EXISTS (SELECT 1 FROM estados WHERE nome='Concluída' AND categoria='REALIZADAS')`);
  return D.get('SELECT COUNT(*) n FROM documentos').n;
}

// → null (não era para correr) ou { documentos, instrucoes, ms } | { erro }
function correr() {
  if (process.env.DEMO !== '1' || D.faltaAdmin) return null;
  let res = null;
  try {
    if (marca() !== 'pendente') return null;
    const t0 = Date.now(), n0 = D.db.instrucoes;
    D.tx(() => {
      if (marca() !== 'pendente') return; // outra instância fez (ou está a acabar de fazer) este passo
      if (D.get('SELECT 1 FROM documentos LIMIT 1')) { gravarMarca('ignorada'); return; } // já há documentos: não se mistura nada com eles
      const n = emitirTudo();
      gravarMarca('feita');
      D.log(null, 'dados de demonstração', `faturação: ${n} documentos`);
      res = { documentos: Number(n) };
    });
    if (res) Object.assign(res, { instrucoes: D.db.instrucoes - n0, ms: Date.now() - t0 });
  } catch (e) {
    res = { erro: e.message };
    console.error('Dados de demonstração: a faturação não foi criada —', e.message);
    // base indisponível: fica 'pendente' e o arranque seguinte repete; outro erro repetia-se sempre, por isso fica marcado
    if (e.code !== 'INDISPONIVEL') try { gravarMarca('falhou'); D.log(null, 'dados de demonstração', `faturação falhou: ${String(e.message).slice(0, 200)}`); } catch { /* fica pendente */ }
  }
  return res;
}

module.exports = { correr };
