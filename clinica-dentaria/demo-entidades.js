'use strict';
// Dados de demonstração da frente ENTIDADES (DEMO=1): corre no fim de demo-dados.js, na mesma transação.
// Duas entidades de nomes claramente fictícios com tabela de preços, alguns pacientes ligados a elas (sem mudar ids nem nomes), os atos desses
// pacientes repartidos pela tabela, três pedidos de autorização, equipamentos com datas a vencer, ciclos de esterilização e duas encomendas.
// Os preços são inventados a partir da tabela da clínica: não são os de nenhuma seguradora. Poucas instruções (INSERT de várias linhas).
module.exports = function semearDemoEntidades({ run, all, inserir, data, rececao, feriados = new Set() }) {
  const r2 = n => Math.round(n * 100) / 100;
  const admin = all("SELECT id FROM users WHERE perfil='admin' ORDER BY id LIMIT 1")[0]?.id || null;
  // ---------- entidades e tabelas ----------
  const [segA, subB, planoC, mutuaD] = inserir('entidades', ['nome', 'tipo', 'desconto_pct', 'comparticipacao_pct', 'telefone', 'email', 'observacoes', 'ativo'], [
    ['Seguro Exemplo Sorriso (fictício)', 'seguradora', 0, 0, '900000190', 'convencoes@seguro-exemplo.example', 'Autorizações pedidas no portal do prestador; resposta em 3 a 5 dias úteis.\nAtos submetidos até ao dia 5 do mês seguinte.', 1],
    ['Subsistema Demonstração (fictício)', 'subsistema', 0, 0, '900000191', 'prestadores@subsistema-demo.example', 'Comparticipa 80 % dos atos da tabela. Autorização prévia para prótese fixa e implantes, por e-mail.', 1],
    ['Plano Dentário Imaginário (fictício)', 'plano', 0, 0, '900000193', 'rede@plano-imaginario.example', 'Plano de descontos: o paciente paga o preço da tabela do plano; a entidade não comparticipa.\nValidar o cartão em cada consulta.', 1],
    ['Mútua Fictícia dos Navegantes', 'outro', 0, 0, '900000194', 'saude@mutua-ficticia.example', 'Paga um valor fixo por ato, até ao plafond anual do associado. Faturação mensal, até ao dia 8.', 1]]);
  // a tabela de cada entidade (a primeira e o plano têm todos os tratamentos; as outras, os mais usados); os mais caros exigem autorização
  const servs = all(`SELECT s.id, s.codigo, s.nome, s.preco FROM servicos s LEFT JOIN tratamentos t ON t.servico_id=s.id WHERE s.ativo=1 AND s.preco > 0
    GROUP BY s.id, s.codigo, s.nome, s.preco ORDER BY COUNT(t.id) DESC, s.id`);
  const precos = [];
  servs.forEach((s, i) => {
    const pa = Math.max(5, Math.round(s.preco * 0.85)), pb = Math.max(5, Math.round(s.preco * 0.8));
    precos.push([segA, s.id, pa, 'valor', r2(Math.round(pa * 0.5)), 'SE-' + String(101 + i), s.preco >= 250 ? 1 : 0]);
    if (i < 20) precos.push([subB, s.id, pb, 'pct', 80, 'SD' + String(2001 + i * 5), s.preco >= 250 ? 1 : 0]);
    precos.push([planoC, s.id, Math.max(5, Math.round(s.preco * 0.7)), 'valor', 0, 'PI.' + s.codigo, 0]);
    if (i < 16) precos.push([mutuaD, s.id, Math.max(5, Math.round(s.preco * 0.9)), 'valor', r2(Math.max(5, Math.round(s.preco * 0.35))), 'MF-' + String(31 + i * 3), s.preco >= 400 ? 1 : 0]);
  });
  inserir('convencao_precos', ['entidade_id', 'servico_id', 'preco', 'modo', 'parte_entidade', 'codigo', 'autorizacao'], precos, false);

  // ---------- pacientes: 56 particulares da demonstração alargada passam a ter uma destas entidades na ficha ----------
  const ids = servs.map(s => s.id).join(',');
  const pacs = all(`SELECT p.id FROM pacientes p JOIN tratamentos t ON t.paciente_id=p.id AND t.servico_id IN (${ids}) AND t.cheque_id IS NULL
    WHERE p.id > 35 AND COALESCE(p.entidade_id, 1) = 1 GROUP BY p.id HAVING SUM(CASE WHEN t.estado='realizado' THEN 1 ELSE 0 END) >= 2 ORDER BY (p.id > 45 AND p.id % 3 <> 0), p.id LIMIT 56`).map(p => p.id);
  if (pacs.length) {
    const deA = pacs.filter((_, i) => i < 8 ? i % 8 < 5 : i % 8 < 3), deB = pacs.filter((_, i) => i < 8 ? i % 8 >= 5 : i % 8 === 3 || i % 8 === 4), deC = pacs.filter((_, i) => i >= 8 && (i % 8 === 5 || i % 8 === 6)), deD = pacs.filter((_, i) => i >= 8 && i % 8 === 7);
    const caso = (lista, valor) => lista.length ? `WHEN id IN (${lista.join(',')}) THEN ${valor} ` : '';
    run(`UPDATE pacientes SET entidade_id = CASE ${caso(deA, segA)}${caso(deB, subB)}${caso(deC, planoC)}${caso(deD, mutuaD)}ELSE entidade_id END,
      num_beneficiario = 'DEMO-' || lpad(id::text, 6, '0'), seguro_validade = ? WHERE id IN (${pacs.join(',')})`, data(240));
    // os atos desses pacientes que estão na tabela: preço convencionado, o que cabe a cada parte e, nos realizados, o estado perante a entidade
    const ent = "CASE c.modo WHEN 'pct' THEN round((c.preco * c.parte_entidade / 100)::numeric, 2)::float8 ELSE LEAST(c.preco, c.parte_entidade) END";
    run(`UPDATE tratamentos t SET preco = c.preco, desconto_pct = 0, conv_entidade_id = c.entidade_id, conv_codigo = c.codigo, parte_entidade = ${ent}, parte_paciente = round((c.preco - ${ent})::numeric, 2)::float8,
        conv_estado = CASE WHEN t.estado <> 'realizado' OR ${ent} <= 0 THEN NULL WHEN t.data < ? THEN 'recebido' WHEN t.data < ? THEN 'faturado' ELSE 'por_faturar' END,
        conv_ref = CASE WHEN t.estado = 'realizado' AND ${ent} > 0 AND t.data < ? THEN 'Lote ' || substr(t.data, 1, 7) END
      FROM pacientes p JOIN convencao_precos c ON c.entidade_id = p.entidade_id
      WHERE p.id = t.paciente_id AND c.servico_id = t.servico_id AND t.cheque_id IS NULL AND p.id IN (${pacs.join(',')})`, data(-50), data(-22), data(-22));
    // ---------- autorizações: em todos os estados (por pedir, pedidas, aprovadas, recusadas e uma anulada) ----------
    const plan = all(`SELECT t.id, t.paciente_id, t.conv_entidade_id e, t.descricao, t.parte_entidade v FROM tratamentos t WHERE t.conv_entidade_id IS NOT NULL AND t.estado='planeado' AND t.parte_entidade > 0 ORDER BY t.preco DESC, t.id LIMIT 16`);
    const alvo = i => plan[i] || { id: null, paciente_id: pacs[(i * 5) % pacs.length], e: [segA, subB, mutuaD][i % 3], descricao: ['Coroa cerâmica', 'Implante dentário (cirurgia)', 'Prótese esquelética', 'Endodontia multirradicular', 'Coroa sobre implante'][i % 5], v: [180, 420, 150, 110, 260][i % 5] };
    // [estado, criada, pedida, respondida, validade, número, notas, anulada]
    const AUT = [['por_pedir', -1, null, null, null, null, null], ['pedida', -4, -4, null, null, null, 'Pedido no portal do prestador, com radiografia.'], ['aprovada', -12, -12, -8, 82, 'AUT-DEMO-00417', null],
      ['por_pedir', 0, null, null, null, null, 'Falta a ortopantomografia para juntar ao pedido.'], ['pedida', -9, -8, null, null, null, 'Pedido por e-mail. Ligar se não houver resposta até sexta.'], ['aprovada', -40, -39, -33, 50, 'AUT-DEMO-00388', null],
      ['recusada', -27, -26, -20, null, null, 'Recusada: o plano não cobre prótese fixa no primeiro ano.'], ['aprovada', -75, -74, -70, 15, 'AUT-DEMO-00341', 'Validade quase a acabar: marcar o tratamento.'], ['pedida', -2, -2, null, null, null, null],
      ['aprovada', -118, -117, -110, -20, 'AUT-DEMO-00296', null], ['recusada', -58, -57, -49, null, null, 'Recusada por falta de justificação clínica. Reenviar com relatório.'], ['por_pedir', -3, null, null, null, null, null],
      ['pedida', -15, -14, null, null, null, 'Sem resposta há duas semanas: insistir.'], ['aprovada', -22, -21, -16, 70, 'AUT-DEMO-00402', null, 1], ['aprovada', -6, -6, -2, 88, 'AUT-DEMO-00431', null]];
    inserir('autorizacoes', ['paciente_id', 'entidade_id', 'tratamento_id', 'descricao', 'valor', 'estado', 'numero', 'pedida_em', 'respondida_em', 'validade', 'notas', 'criado_por', 'criado_em', 'anulada_em', 'anulada_por', 'anulada_motivo'],
      AUT.map(([estado, c, ped, resp, val, num, notas, anulada], i) => { const a = alvo(i); return [a.paciente_id, a.e, a.id, a.descricao, a.v, estado, num, ped == null ? null : data(ped), resp == null ? null : data(resp), val == null ? null : data(val), notas, rececao,
        `${data(c)} ${String(9 + i % 8).padStart(2, '0')}:${String(5 + i * 3).padStart(2, '0')}:00`, anulada ? `${data(-10)} 15:20:00` : null, anulada ? rececao : null, anulada ? 'O paciente desistiu do tratamento.' : null]; }), false);
  }

  // ---------- qualidade: equipamentos, intervenções (duas datas a pedir atenção) e ciclos de esterilização ----------
  const [auto, rxi, opg, comp, asp, cad1, cad2] = inserir('equipamentos', ['nome', 'tipo', 'marca', 'modelo', 'n_serie', 'local', 'rx_registo_data', 'rx_registo_validade', 'observacoes'], [
    ['Autoclave classe B', 'autoclave', 'Marca Exemplo', 'B-22', 'DEMO-AC-0012', 'Sala de esterilização', null, null, 'Teste Bowie-Dick e Helix no primeiro ciclo de cada dia.'],
    ['RX intraoral do gabinete 1', 'rx', 'Marca Exemplo', 'IO-70', 'DEMO-RX-0450', 'Gabinete 1', data(-1800), data(26), null],
    ['Ortopantomógrafo', 'rx', 'Marca Exemplo', 'Pano-3', 'DEMO-RX-0981', 'Sala de imagem', data(-700), data(1125), null],
    ['Compressor', 'compressor', 'Marca Exemplo', 'C-50', 'DEMO-CP-0077', 'Zona técnica', null, null, null],
    ['Motor de aspiração', 'aspiracao', 'Marca Exemplo', 'AS-2', 'DEMO-AS-0031', 'Zona técnica', null, null, 'Desinfetar o circuito no fim de cada dia.'],
    ['Cadeira do gabinete 1', 'cadeira', 'Marca Exemplo', 'Unit 300', 'DEMO-CD-0101', 'Gabinete 1', null, null, null],
    ['Cadeira do gabinete 2', 'cadeira', 'Marca Exemplo', 'Unit 300', 'DEMO-CD-0102', 'Gabinete 2', null, null, null]]);
  inserir('equipamento_registos', ['equipamento_id', 'tipo', 'data', 'descricao', 'resultado', 'executante', 'proxima', 'user_id'], [
    [auto, 'manutencao', data(-170), 'Manutenção anual: juntas, filtros e válvula de segurança', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(195), admin],
    [auto, 'teste', data(-28), 'Teste biológico (esporos) mensal', 'Negativo, conforme', 'Clínica', data(2), rececao],
    [rxi, 'teste', data(-340), 'Controlo de qualidade e verificação de segurança radiológica', 'Conforme', 'Entidade de proteção radiológica (exemplo)', data(25), admin],
    [opg, 'teste', data(-120), 'Controlo de qualidade anual', 'Conforme', 'Entidade de proteção radiológica (exemplo)', data(245), admin],
    [opg, 'calibracao', data(-120), 'Calibração do sensor', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(245), admin],
    [comp, 'manutencao', data(-200), 'Mudança de filtros e purga do reservatório', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(165), admin],
    ...[-150, -119, -89, -58].map(n => [auto, 'teste', data(n), 'Teste biológico (esporos) mensal', 'Negativo, conforme', 'Clínica', data(n + 30), rececao]),
    [auto, 'calibracao', data(-170), 'Verificação das sondas de temperatura e pressão', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(195), admin],
    [rxi, 'manutencao', data(-95), 'Substituição do braço articulado', 'Conforme', 'Assistência Técnica Exemplo, Lda.', null, admin],
    [asp, 'manutencao', data(-140), 'Limpeza do separador de amálgama e troca de filtros', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(40), admin],
    [cad1, 'manutencao', data(-310), 'Revisão anual: tubagens, válvulas e estofos', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(55), admin],
    [cad2, 'manutencao', data(-360), 'Revisão anual: tubagens, válvulas e estofos', 'Conforme, com reparo: trocar a seringa de ar/água na próxima visita', 'Assistência Técnica Exemplo, Lda.', data(5), admin],
    [cad2, 'teste', data(-31), 'Análise à água das linhas da cadeira', 'Conforme', 'Laboratório de Águas Exemplo', data(152), rececao]], false);
  const ciclos = [];
  let n = 1482 - 190;
  for (let d = -92; d <= -1; d++) {
    if ([0, 6].includes(new Date(data(d) + 'T12:00:00').getDay()) || feriados.has(data(d))) continue;
    for (const [h, tipo] of d % 2 ? [['08:35', 'Teste Bowie-Dick'], ['12:50', 'B 134 °C'], ['18:20', 'B 134 °C']] : [['08:35', 'Teste Bowie-Dick'], ['13:05', 'B 134 °C']]) {
      const mau = (d === -7 || d === -43 || d === -71) && h === '12:50';
      ciclos.push([`${data(d)} ${h}:00`, auto, String(n++), tipo, mau ? 'nao_conforme' : 'conforme', tipo.startsWith('Teste') ? 'na' : mau ? 'nao_conforme' : 'conforme', 'na', mau ? 'nao_conforme' : 'conforme',
        d % 3 ? 'Assistente (demonstração)' : 'Hig. Eufrásia Barbalho', mau ? 'Ciclo interrompido por falta de água. Carga reembalada e repetida no ciclo seguinte.' : null, rececao]);
    }
  }
  inserir('esterilizacao_ciclos', ['data', 'equipamento_id', 'numero_ciclo', 'tipo', 'ind_fisico', 'ind_quimico', 'ind_biologico', 'resultado', 'operador', 'observacoes', 'user_id'], ciclos, false);

  // ---------- encomendas: em todos os estados — um rascunho, duas enviadas, uma anulada e uma recebida por mês ----------
  const prod = all('SELECT id, codigo, fornecedor, stock_ideal FROM produtos ORDER BY id');
  const P = c => prod.find(p => p.codigo === c);
  if (P('BROC') && P('GUTA')) {
    const doForn = f => prod.filter(p => p.fornecedor === f);
    const forn = [...new Set(prod.map(p => p.fornecedor).filter(Boolean))];
    // [fornecedor, data, estado, notas, enviada, recebida, linhas [[produto, qtd, recebida, lote, validade]]]
    const ENC = [[P('BROC').fornecedor, -41, 'recebida', null, -41, -38, ['BROC', 'ANE-LID', 'AGU'].filter(P).map((c, i) => [P(c), 4, 4, 'L' + (2500 + i), data(300 + i * 40)])],
      [P('GUTA').fornecedor || 'Dentalmédica Fictícia, Lda.', -2, 'enviada', 'Entrega combinada para esta semana.', -2, null, [[P('GUTA'), Math.max(2, P('GUTA').stock_ideal || 2), null, null, null]]],
      ...[-168, -139, -108, -76, -12].map((n, k) => { const f = forn[k % forn.length]; return [f, n, 'recebida', k === 3 ? 'Veio uma caixa a menos; o resto chegou dois dias depois.' : null, n, n + 3 + k % 3,
        doForn(f).slice(k, k + 4 + k % 3).map((p, i) => [p, 2 + (i + k) % 4, 2 + (i + k) % 4, 'L' + (27000 + k * 10 + i), data(380 + k * 30 + i * 15)])]; }),
      [forn[1 % forn.length], -5, 'recebida', null, -4, -1, doForn(forn[1 % forn.length]).slice(6, 10).map((p, i) => [p, 3, 3, 'L' + (27900 + i), data(420 + i * 20)])],
      [forn[2 % forn.length], -23, 'anulada', null, -23, null, doForn(forn[2 % forn.length]).slice(2, 5).map(p => [p, 2, null, null, null])],
      [forn[3 % forn.length], 0, 'rascunho', 'A confirmar quantidades com a Dra. Anacleta.', null, null, doForn(forn[3 % forn.length]).slice(1, 6).map(p => [p, 2 + p.id % 3, null, null, null])]];
    const idsE = inserir('encomendas', ['fornecedor', 'data', 'estado', 'notas', 'enviada_em', 'recebida_em', 'armazem_id', 'anulada_motivo', 'user_id'],
      ENC.map(([f, n, estado, notas, env, rec]) => [f, data(n), estado, notas, env == null ? null : data(env), rec == null ? null : data(rec), rec == null ? null : 1, estado === 'anulada' ? 'Encomenda feita em duplicado.' : null, rececao]));
    inserir('encomenda_linhas', ['encomenda_id', 'produto_id', 'qtd', 'qtd_recebida', 'lote', 'validade'], ENC.flatMap(([, , , , , , ls], i) => ls.filter(l => l[0]).map(([p, q, r, lote, val]) => [idsE[i], p.id, q, r, lote, val])), false);
  }
};
