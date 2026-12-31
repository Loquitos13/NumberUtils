'use strict';
// Dados de demonstração da frente ENTIDADES (DEMO=1): corre no fim de demo-dados.js, na mesma transação.
// Duas entidades de nomes claramente fictícios com tabela de preços, alguns pacientes ligados a elas (sem mudar ids nem nomes), os atos desses
// pacientes repartidos pela tabela, três pedidos de autorização, equipamentos com datas a vencer, ciclos de esterilização e duas encomendas.
// Os preços são inventados a partir da tabela da clínica: não são os de nenhuma seguradora. Poucas instruções (INSERT de várias linhas).
module.exports = function semearDemoEntidades({ run, all, inserir, data, rececao }) {
  const r2 = n => Math.round(n * 100) / 100;
  const admin = all("SELECT id FROM users WHERE perfil='admin' ORDER BY id LIMIT 1")[0]?.id || null;
  // ---------- entidades e tabelas ----------
  const [segA, subB] = inserir('entidades', ['nome', 'tipo', 'desconto_pct', 'comparticipacao_pct', 'telefone', 'email', 'observacoes', 'ativo'], [
    ['Seguro Exemplo Sorriso (fictício)', 'seguradora', 0, 0, '900000190', 'convencoes@seguro-exemplo.example', 'Autorizações pedidas no portal do prestador; resposta em 3 a 5 dias úteis.\nAtos submetidos até ao dia 5 do mês seguinte.', 1],
    ['Subsistema Demonstração (fictício)', 'subsistema', 0, 0, '900000191', 'prestadores@subsistema-demo.example', 'Comparticipa 80 % dos atos da tabela. Autorização prévia para prótese fixa e implantes, por e-mail.', 1]]);
  // os tratamentos mais usados na demonstração entram nas duas tabelas; os mais caros exigem autorização
  const servs = all(`SELECT s.id, s.codigo, s.nome, s.preco FROM servicos s LEFT JOIN tratamentos t ON t.servico_id=s.id WHERE s.ativo=1 AND s.preco > 0
    GROUP BY s.id, s.codigo, s.nome, s.preco ORDER BY COUNT(t.id) DESC, s.id LIMIT 14`);
  const precos = [];
  servs.forEach((s, i) => {
    const pa = Math.max(5, Math.round(s.preco * 0.85)), pb = Math.max(5, Math.round(s.preco * 0.8));
    precos.push([segA, s.id, pa, 'valor', r2(Math.round(pa * 0.5)), 'SE-' + String(101 + i), s.preco >= 250 ? 1 : 0]);
    if (i < 10) precos.push([subB, s.id, pb, 'pct', 80, 'SD' + String(2001 + i * 5), s.preco >= 250 ? 1 : 0]);
  });
  inserir('convencao_precos', ['entidade_id', 'servico_id', 'preco', 'modo', 'parte_entidade', 'codigo', 'autorizacao'], precos, false);

  // ---------- pacientes: oito particulares da demonstração alargada passam a ter a entidade na ficha ----------
  const ids = servs.map(s => s.id).join(',');
  const pacs = all(`SELECT p.id FROM pacientes p JOIN tratamentos t ON t.paciente_id=p.id AND t.servico_id IN (${ids}) AND t.cheque_id IS NULL
    WHERE p.id > 35 AND COALESCE(p.entidade_id, 1) = 1 GROUP BY p.id HAVING SUM(CASE WHEN t.estado='realizado' THEN 1 ELSE 0 END) >= 2 ORDER BY p.id LIMIT 8`).map(p => p.id);
  if (pacs.length) {
    const deA = pacs.filter((_, i) => i % 8 < 5), deB = pacs.filter((_, i) => i % 8 >= 5);
    const caso = (lista, valor) => lista.length ? `WHEN id IN (${lista.join(',')}) THEN ${valor} ` : '';
    run(`UPDATE pacientes SET entidade_id = CASE ${caso(deA, segA)}${caso(deB, subB)}ELSE entidade_id END,
      num_beneficiario = 'DEMO-' || lpad(id::text, 6, '0'), seguro_validade = ? WHERE id IN (${pacs.join(',')})`, data(240));
    // os atos desses pacientes que estão na tabela: preço convencionado, o que cabe a cada parte e, nos realizados, o estado perante a entidade
    const ent = "CASE c.modo WHEN 'pct' THEN round((c.preco * c.parte_entidade / 100)::numeric, 2)::float8 ELSE LEAST(c.preco, c.parte_entidade) END";
    run(`UPDATE tratamentos t SET preco = c.preco, desconto_pct = 0, conv_entidade_id = c.entidade_id, conv_codigo = c.codigo, parte_entidade = ${ent}, parte_paciente = round((c.preco - ${ent})::numeric, 2)::float8,
        conv_estado = CASE WHEN t.estado <> 'realizado' THEN NULL WHEN t.data < ? THEN 'recebido' WHEN t.data < ? THEN 'faturado' ELSE 'por_faturar' END,
        conv_ref = CASE WHEN t.estado = 'realizado' AND t.data < ? THEN 'Lote ' || substr(t.data, 1, 7) END
      FROM pacientes p JOIN convencao_precos c ON c.entidade_id = p.entidade_id
      WHERE p.id = t.paciente_id AND c.servico_id = t.servico_id AND t.cheque_id IS NULL AND p.id IN (${pacs.join(',')})`, data(-50), data(-22), data(-22));
    // ---------- autorizações: uma por pedir, uma pedida, uma aprovada ----------
    const plan = all(`SELECT t.id, t.paciente_id, t.conv_entidade_id e, t.descricao, t.parte_entidade v FROM tratamentos t WHERE t.conv_entidade_id IS NOT NULL AND t.estado='planeado' ORDER BY t.preco DESC, t.id LIMIT 3`);
    const alvo = i => plan[i] || { id: null, paciente_id: pacs[i % pacs.length], e: i % 2 ? subB : segA, descricao: ['Coroa cerâmica', 'Implante unitário', 'Prótese parcial'][i], v: [180, 420, 150][i] };
    inserir('autorizacoes', ['paciente_id', 'entidade_id', 'tratamento_id', 'descricao', 'valor', 'estado', 'numero', 'pedida_em', 'respondida_em', 'validade', 'notas', 'criado_por', 'criado_em'], [
      [alvo(0).paciente_id, alvo(0).e, alvo(0).id, alvo(0).descricao, alvo(0).v, 'por_pedir', null, null, null, null, null, rececao, `${data(-1)} 17:10:00`],
      [alvo(1).paciente_id, alvo(1).e, alvo(1).id, alvo(1).descricao, alvo(1).v, 'pedida', null, data(-4), null, null, 'Pedido no portal do prestador, com radiografia.', rececao, `${data(-4)} 11:30:00`],
      [alvo(2).paciente_id, alvo(2).e, alvo(2).id, alvo(2).descricao, alvo(2).v, 'aprovada', 'AUT-DEMO-00417', data(-12), data(-8), data(82), null, rececao, `${data(-12)} 10:05:00`]], false);
  }

  // ---------- qualidade: equipamentos, intervenções (duas datas a pedir atenção) e ciclos de esterilização ----------
  const [auto, rxi, opg, comp] = inserir('equipamentos', ['nome', 'tipo', 'marca', 'modelo', 'n_serie', 'local', 'rx_registo_data', 'rx_registo_validade', 'observacoes'], [
    ['Autoclave classe B', 'autoclave', 'Marca Exemplo', 'B-22', 'DEMO-AC-0012', 'Sala de esterilização', null, null, 'Teste Bowie-Dick e Helix no primeiro ciclo de cada dia.'],
    ['RX intraoral — gabinete 1', 'rx', 'Marca Exemplo', 'IO-70', 'DEMO-RX-0450', 'Gabinete 1', data(-1800), data(26), null],
    ['Ortopantomógrafo', 'rx', 'Marca Exemplo', 'Pano-3', 'DEMO-RX-0981', 'Sala de imagem', data(-700), data(1125), null],
    ['Compressor', 'compressor', 'Marca Exemplo', 'C-50', 'DEMO-CP-0077', 'Zona técnica', null, null, null]]);
  inserir('equipamento_registos', ['equipamento_id', 'tipo', 'data', 'descricao', 'resultado', 'executante', 'proxima', 'user_id'], [
    [auto, 'manutencao', data(-170), 'Manutenção anual: juntas, filtros e válvula de segurança', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(195), admin],
    [auto, 'teste', data(-28), 'Teste biológico (esporos) mensal', 'Negativo — conforme', 'Clínica', data(2), rececao],
    [rxi, 'teste', data(-340), 'Controlo de qualidade e verificação de segurança radiológica', 'Conforme', 'Entidade de proteção radiológica (exemplo)', data(25), admin],
    [opg, 'teste', data(-120), 'Controlo de qualidade anual', 'Conforme', 'Entidade de proteção radiológica (exemplo)', data(245), admin],
    [opg, 'calibracao', data(-120), 'Calibração do sensor', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(245), admin],
    [comp, 'manutencao', data(-200), 'Mudança de filtros e purga do reservatório', 'Conforme', 'Assistência Técnica Exemplo, Lda.', data(165), admin]], false);
  const ciclos = []; let n = 1482;
  for (let d = -16; d <= -1; d++) {
    if ([0, 6].includes(new Date(data(d) + 'T12:00:00').getDay())) continue;
    for (const [h, tipo] of d % 2 ? [['08:35', 'Teste Bowie-Dick'], ['12:50', 'B 134 °C'], ['18:20', 'B 134 °C']] : [['08:35', 'Teste Bowie-Dick'], ['13:05', 'B 134 °C']]) {
      const mau = d === -7 && h === '12:50';
      ciclos.push([`${data(d)} ${h}:00`, auto, String(n++), tipo, mau ? 'nao_conforme' : 'conforme', tipo.startsWith('Teste') ? 'na' : mau ? 'nao_conforme' : 'conforme', 'na', mau ? 'nao_conforme' : 'conforme',
        'Assistente (demonstração)', mau ? 'Ciclo interrompido por falta de água. Carga reembalada e repetida no ciclo seguinte.' : null, rececao]);
    }
  }
  inserir('esterilizacao_ciclos', ['data', 'equipamento_id', 'numero_ciclo', 'tipo', 'ind_fisico', 'ind_quimico', 'ind_biologico', 'resultado', 'operador', 'observacoes', 'user_id'], ciclos, false);

  // ---------- encomendas: uma recebida (a reposição de há cinco semanas) e uma enviada, à espera ----------
  const prod = all("SELECT id, codigo, fornecedor, stock_ideal FROM produtos WHERE codigo IN ('BROC','ANE-LID','AGU','GUTA') ORDER BY id");
  const P = c => prod.find(p => p.codigo === c);
  if (P('BROC') && P('GUTA')) {
    const [e1, e2] = inserir('encomendas', ['fornecedor', 'data', 'estado', 'notas', 'enviada_em', 'recebida_em', 'armazem_id', 'user_id'], [
      [P('BROC').fornecedor, data(-41), 'recebida', null, data(-41), data(-38), 1, rececao],
      [P('GUTA').fornecedor || 'Dentalmédica Fictícia, Lda.', data(-2), 'enviada', 'Entrega combinada para esta semana.', data(-2), null, null, rececao]]);
    inserir('encomenda_linhas', ['encomenda_id', 'produto_id', 'qtd', 'qtd_recebida', 'lote', 'validade'], [
      ...['BROC', 'ANE-LID', 'AGU'].filter(P).map((c, i) => [e1, P(c).id, 4, 4, 'L' + (2500 + i), data(300 + i * 40)]),
      [e2, P('GUTA').id, Math.max(2, P('GUTA').stock_ideal || 2), null, null, null]], false);
  }
};
