'use strict';
// Dados de demonstração com volume (DEMO=1): corre perto do fim de demo-dados.js, na mesma transação, e enche o que as outras partes deixam
// com poucas linhas — orçamentos em todos os estados, próteses em todas as fases, stocks com seis meses de movimentos, funil comercial,
// campanhas com resultados, cheques-dentista, lista de espera, vagas avisadas, tarefas, chamadas de retorno já fechadas e registos de auditoria.
// Regras de sempre: pessoas, laboratórios e fornecedores que não existem, sem NIF, telemóveis 90000xxxx, e-mails em example.com, datas
// relativas a hoje. Tudo em INSERT de várias linhas (cada instrução é uma ida à rede num Postgres remoto): cerca de 35 instruções.
const crypto = require('node:crypto');

const NOMES = ['Belisária', 'Columbano', 'Dulcineia', 'Elpídio', 'Felisbina', 'Galdino', 'Honorina', 'Ivo', 'Jordana', 'Laurindo', 'Mafalda', 'Nuno-Álvares', 'Odete', 'Pompeu', 'Quitéria',
  'Rogério', 'Serafina', 'Tristão', 'Urbana', 'Viriata', 'Wenceslau', 'Ximena', 'Zeferina', 'Balduíno', 'Cesária', 'Dâmaso', 'Etelvina', 'Frutuoso', 'Guiomar', 'Hermano'];
const APELIDOS = ['Bulhosa', 'Cachopo', 'Dornelas', 'Escudeiro', 'Fazendeiro', 'Gralheira', 'Junqueiro', 'Laranjeira', 'Mourão-Vaz', 'Negrelos', 'Ourique', 'Pargana', 'Quintanilha-Sá', 'Rebocho',
  'Sarilhos', 'Trigueiros', 'Vidigueira', 'Xisto', 'Zagalo', 'Barrosão', 'Castanhola', 'Dourado-Pais', 'Fragata'];
const INTERESSES = ['Implante unitário', 'Aparelho fixo', 'Alinhadores invisíveis', 'Branqueamento', 'Higiene oral', 'Prótese removível', 'Dor de dentes', 'Facetas', 'Consulta para o filho',
  'Coroa partida', 'Extração do siso', 'Prótese sobre implantes', 'Segunda opinião', 'Goteira para bruxismo'];
const ORIG = ['Google', 'Instagram', 'Recomendação de paciente', 'Site', 'Facebook', 'Telefone', 'Presencial'];

module.exports = function semearDemoVolume({ run, all, inserir, data, dia, rnd, int, de, SV, EST, P, G, pool, novas, sms, rececao, amanha, hm, p2, feriados, semAcentos, noDia, choque, DIAS }) {
  const resumo = t => crypto.createHash('sha256').update(t).digest('hex');
  const users = Object.fromEntries(all('SELECT id, login FROM users').map(u => [u.login, u.id]));
  const adultos = G.filter(p => !p.menor && !p.inativo), menores = G.filter(p => p.menor);
  const util = n => { while (dia(n).getDay() === 0 || feriados.has(data(n))) n--; return n; }; // dia de trabalho (para trás)
  const hora = k => `${p2(9 + k % 9)}:${p2((k * 7) % 60)}:00`;

  // ---------- orçamentos: 28, em todos os estados (em aberto, aceites, recusados e sem efeito por ter passado a validade) ----------
  const COMBOS = [[['I001', 1], ['I002', 1]], [['P001', 2]], [['O001', 1], ['O002', 1]], [['B001', 1], ['H001', 1]], [['E002', 1], ['P001', 1]], [['P003', 1]], [['R002', 3], ['H001', 1]], [['P004', 6]],
    [['O004', 1]], [['X002', 2]], [['I001', 2], ['I002', 2], ['D001', 1]], [['P002', 1], ['X001', 2]], [['PE01', 4], ['H001', 1]], [['E003', 1], ['P001', 1], ['D002', 2]]];
  const ESTADOS_O = ['aceite', 'aberto', 'recusado', 'aceite', 'expirado', 'aberto', 'aceite', 'aberto', 'aceite', 'recusado', 'aceite', 'expirado', 'aberto', 'aceite'];
  const orc = adultos.filter(p => p.g % 4 === 0).slice(0, 28).map((p, k) => {
    const estado = ESTADOS_O[k % ESTADOS_O.length], ls = COMBOS[k % COMBOS.length];
    const n = estado === 'aberto' ? -(1 + (k * 5) % 26) : estado === 'expirado' ? -(104 + k * 3) : -(9 + (k * 11) % 150);
    return { p, k, estado: estado === 'expirado' ? 'aberto' : estado, n: Math.max(n, p.desde), ls, total: ls.reduce((a, [c, q]) => a + SV[c].preco * q, 0), med: ls[0][0][0] === 'O' ? 3 : 'IPX'.includes(ls[0][0][0]) ? 2 : ls[0][0][0] === 'E' ? 4 : 1 };
  });
  const idsO = inserir('orcamentos', ['paciente_id', 'medico_id', 'data', 'validade', 'estado', 'total', 'notas'],
    orc.map(o => [o.p.id, o.med, data(o.n), data(o.n + 90), o.estado, o.total, o.estado === 'recusado' ? ['Achou o valor alto; vai pensar para o ano.', 'Preferiu a prótese removível.', 'Vai pedir outra opinião.'][o.k % 3] : null]));
  run("UPDATE orcamentos SET numero='Rascunho ' || id WHERE numero IS NULL");
  inserir('orcamento_linhas', ['orcamento_id', 'servico_id', 'descricao', 'qtd', 'preco'], orc.flatMap((o, i) => o.ls.map(([c, q]) => [idsO[i], SV[c].id, SV[c].nome, q, SV[c].preco])), false);
  // os aceites ficam com os atos no plano de tratamento da ficha (por fazer), ligados ao orçamento
  const DENTES = ['16', '26', '36', '46', '14', '24', '35', '45', '11', '21'];
  inserir('tratamentos', ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'estado', 'data', 'preco', 'orcamento_id', 'fase', 'criado_em'],
    orc.flatMap((o, i) => o.estado !== 'aceite' ? [] : o.ls.flatMap(([c, q], li) => Array.from({ length: Math.min(q, 4) }, (_, j) =>
      [o.p.id, o.med, SV[c].id, SV[c].nome, SV[c].por_dente ? DENTES[(o.k + li * 3 + j) % DENTES.length] : null, 'planeado', data(o.n), SV[c].preco, idsO[i], 1 + li, `${data(o.n)} 11:30:00`]))), false);

  // ---------- próteses: mais dois laboratórios (inventados) e 20 trabalhos em todas as fases ----------
  const labs = [1, 2, ...inserir('laboratorios', ['nome', 'contacto', 'telefone', 'email'], [['Oficina Dentária Exemplo', null, '900 000 203', 'oficina@example.com'], ['Laboratório Fictício do Douro', null, '900 000 204', 'douro-lab@example.com']])];
  const TRAB = [['Coroa', 'Coroa em zircónia', '16', 'A2', 180], ['Coroa sobre implante', 'Coroa aparafusada', '36', 'A3', 210], ['Ponte', 'Ponte de 3 elementos', '14 15 16', 'A3', 420], ['Prótese esquelética', 'Esquelética superior, 5 dentes', '14 15 24 25 26', 'A3,5', 340],
    ['Prótese total', 'Prótese total inferior acrílica', null, 'A3', 270], ['Goteira', 'Goteira de relaxamento rígida', null, null, 80], ['Faceta', 'Facetas em cerâmica feldspática', '11 21', 'B1', 300], ['Prótese acrílica', 'Parcial acrílica provisória', '21 22', 'A2', 120],
    ['Aparelho removível', 'Placa de Hawley superior', null, null, 95], ['Coroa', 'Coroa metalocerâmica', '46', 'A3', 150]];
  // [fase, emissão, prevista, envio, receção, entrega] em dias
  const FASES = [['pedido', -1, 8, null, null, null], ['enviado', -6, 4, -5, null, null], ['em_prova', -15, 3, -14, null, null], ['recebido', -11, -1, -10, -1, null], ['entregue', -30, -18, -29, -19, -16],
    ['enviado', -13, -3, -12, null, null], ['entregue', -62, -50, -61, -52, -48], ['cancelado', -44, -30, null, null, null], ['entregue', -95, -82, -94, -84, -80], ['recebido', -9, 0, -8, -2, null],
    ['enviado', -3, 9, -2, null, null], ['entregue', -128, -115, -127, -117, -113], ['em_prova', -21, -2, -20, null, null], ['entregue', -150, -138, -149, -139, -136], ['pedido', 0, 10, null, null, null],
    ['entregue', -75, -63, -74, -66, -62], ['recebido', -17, -5, -16, -4, null], ['cancelado', -110, -96, -109, null, null], ['entregue', -20, -9, -19, -10, -7], ['enviado', -8, 2, -7, null, null]];
  const dt = n => (n == null ? null : data(n <= 0 ? util(n) : n));
  inserir('proteses', ['paciente_id', 'medico_id', 'laboratorio_id', 'tipo', 'descricao', 'dentes', 'cor', 'referencia', 'data_emissao', 'data_prevista', 'data_envio', 'data_rececao', 'data_entrega', 'fase', 'custo', 'notas'],
    FASES.map(([fase, em, prev, env, rec, ent], k) => {
      const p = adultos[(k * 7 + 3) % adultos.length], [tipo, desc, dentes, cor, custo] = TRAB[k % TRAB.length], lab = labs[k % labs.length];
      return [p.id, tipo === 'Aparelho removível' ? 3 : k % 3 ? 2 : 1, lab, tipo, desc, dentes, cor, env != null ? `${['LDN', 'PL', 'ODE', 'LFD'][k % 4]}-${3100 + k * 17}` : null, dt(em), dt(prev), dt(env), dt(rec), dt(ent), fase, custo,
        fase === 'cancelado' ? 'Cancelado: o paciente optou por outra solução.' : fase === 'em_prova' ? 'Prova da estrutura feita; segue para acabamento.' : null];
    }), false);

  // ---------- lista de espera: mais sete pessoas ----------
  inserir('lista_espera', ['paciente_id', 'medico_id', 'servico_id', 'preferencia', 'notas', 'criado_em'], adultos.filter(p => p.g % 11 === 6).slice(0, 7).map((p, k) =>
    [p.id, [1, 2, 3, 4, 5, 1, 2][k], SV[['C001', 'I001', 'O001', 'E001', 'H001', 'R002', 'X002'][k]].id, ['Manhãs', 'Depois das 18h', 'Sábados', 'Qualquer hora', 'Segundas e quartas', 'Hora de almoço', 'Tardes'][k],
      [null, 'Quer antecipar a cirurgia se houver desistência', null, 'Ligar para o telemóvel do marido', null, 'Só pode com dois dias de aviso', null][k], `${data(-(2 + k * 3))} ${hora(k)}`]), false);

  // ---------- stocks: mais 44 artigos, seis meses de entradas e consumos, lotes e validades ----------
  const FORN = ['Dentalmédica Fictícia, Lda.', 'Gaia Dental (exemplo)', 'Distribuidora Exemplo do Norte', 'Sorriso & Cª (fictícia)'];
  // [código, nome, família, unidade, mínimo, ideal, custo]
  const ART = [['LUV-S', 'Luvas nitrilo S (caixa 100)', 'Descartáveis', 'cx', 4, 12, 6.5], ['LUV-L', 'Luvas nitrilo L (caixa 100)', 'Descartáveis', 'cx', 3, 8, 6.5], ['COPO', 'Copos descartáveis (pac 100)', 'Descartáveis', 'pac', 3, 8, 2.4],
    ['ASPI', 'Aspiradores de saliva (pac 100)', 'Descartáveis', 'pac', 3, 8, 3.9], ['ROLO', 'Rolos de algodão n.º 2 (pac 1000)', 'Descartáveis', 'pac', 2, 5, 7.2], ['COMPR', 'Compressas 5x5 não tecido (pac 100)', 'Descartáveis', 'pac', 4, 10, 1.8],
    ['SERI', 'Seringas de irrigação 5 ml (cx 100)', 'Descartáveis', 'cx', 1, 3, 11], ['TOUC', 'Toucas descartáveis (pac 100)', 'Descartáveis', 'pac', 1, 3, 4.5], ['ANE-MEP', 'Mepivacaína 3% sem vasoconstritor (cx 50)', 'Anestésicos', 'cx', 1, 3, 33],
    ['ANE-TOP', 'Anestésico tópico gel 30 g', 'Anestésicos', 'un', 1, 3, 9.5], ['AGU-L', 'Agulhas longas 27G (cx 100)', 'Descartáveis', 'cx', 1, 4, 8.9], ['COMP-A3', 'Compósito A3 seringa 4g', 'Restauração', 'un', 3, 8, 22],
    ['COMP-A35', 'Compósito A3,5 seringa 4g', 'Restauração', 'un', 2, 5, 22], ['COMP-FL', 'Compósito fluido A2 seringa 2g', 'Restauração', 'un', 2, 6, 16], ['ACID', 'Ácido ortofosfórico 37% seringa', 'Restauração', 'un', 2, 6, 5.5],
    ['MATR', 'Matrizes seccionais (cx 50)', 'Restauração', 'cx', 1, 3, 28], ['CUNH', 'Cunhas de madeira sortidas (cx 100)', 'Restauração', 'cx', 1, 3, 9], ['IONO', 'Ionómero de vidro restaurador', 'Restauração', 'un', 1, 3, 41],
    ['POLI', 'Discos de polimento sortidos (cx 50)', 'Restauração', 'cx', 1, 3, 24], ['LIMA-R', 'Limas rotatórias NiTi 25 mm (blister 6)', 'Endodontia', 'un', 3, 8, 36], ['HIPO', 'Hipoclorito de sódio 5% 500 ml', 'Endodontia', 'un', 2, 5, 6],
    ['EDTA', 'EDTA 17% 100 ml', 'Endodontia', 'un', 1, 3, 12], ['PAPEL', 'Cones de papel sortidos (cx 200)', 'Endodontia', 'cx', 2, 5, 8], ['CIM-E', 'Cimento endodôntico biocerâmico', 'Endodontia', 'un', 1, 2, 58],
    ['SIL-P', 'Silicone de adição putty 2x300 ml', 'Impressão', 'un', 1, 3, 52], ['SIL-L', 'Silicone de adição light (2 cartuchos)', 'Impressão', 'un', 1, 4, 27], ['MOLD', 'Moldeiras descartáveis sortidas (pac 12)', 'Impressão', 'pac', 2, 5, 7.5],
    ['GESS', 'Gesso tipo IV 3 kg', 'Impressão', 'un', 1, 2, 19], ['BIST', 'Lâminas de bisturi n.º 15 (cx 100)', 'Cirurgia', 'cx', 1, 2, 17], ['SUT-3', 'Sutura 3/0 seda (cx 12)', 'Cirurgia', 'cx', 1, 3, 31], ['HEMO', 'Esponja hemostática (cx 50)', 'Cirurgia', 'cx', 1, 2, 44],
    ['SORO', 'Soro fisiológico 500 ml', 'Cirurgia', 'un', 4, 10, 1.6], ['PAST', 'Pasta de polimento profilática 100 g', 'Prevenção', 'un', 2, 5, 8.5], ['ESCO', 'Escovas de profilaxia (pac 100)', 'Prevenção', 'pac', 1, 3, 15],
    ['REVE', 'Revelador de placa (frasco)', 'Prevenção', 'un', 1, 2, 7], ['ARCO', 'Arcos NiTi 0.014 sup. (pac 10)', 'Ortodontia', 'pac', 2, 5, 13], ['ELAS', 'Elásticos intermaxilares (pac 1000)', 'Ortodontia', 'pac', 2, 6, 4],
    ['LIGA', 'Ligaduras elásticas sortidas', 'Ortodontia', 'pac', 2, 5, 6.5], ['IMP-35', 'Implante 3.5 x 11.5 mm', 'Implantologia', 'un', 2, 5, 145], ['PIL-C', 'Pilar de cicatrização 4.5 mm', 'Implantologia', 'un', 2, 6, 24],
    ['MEMB', 'Membrana de colagénio 15x20', 'Implantologia', 'un', 1, 3, 96], ['BOLS', 'Bolsas de esterilização 90x230 (cx 200)', 'Esterilização', 'cx', 2, 6, 11], ['IND-Q', 'Indicadores químicos classe 5 (cx 250)', 'Esterilização', 'cx', 1, 3, 23],
    ['DESI', 'Desinfetante de superfícies 1 L', 'Esterilização', 'un', 3, 8, 7.8]];
  const idsA = inserir('produtos', ['codigo', 'nome', 'familia', 'unidade', 'stock_min', 'stock_ideal', 'preco_custo', 'fornecedor'], ART.map((a, i) => [...a, FORN[(i * 3) % FORN.length]]));
  const mov = [];
  const BAIXO = new Set(['LUV-S', 'HIPO', 'BOLS']), A_CADUCAR = { 'ANE-TOP': 24, 'COMP-FL': 41, 'CIM-E': 55, 'HEMO': -9 }; // abaixo do mínimo; último lote a caducar (dias)
  ART.forEach(([cod, , , , minimo, ideal], i) => {
    let s = 0, lote = 0, loteAtual = null, val = null;
    const entra = (n, q, motivo) => { loteAtual = `L${26000 + i * 10 + lote++}`; val = data(260 + ((i * 37 + lote * 61) % 420)); mov.push([idsA[i], 1, 'entrada', q, loteAtual, val, data(util(n)), motivo, rececao]); s += q; };
    entra(-178 + i % 5, ideal + 1, 'Encomenda');
    const passo = 6 + (i * 5) % 9; // dias entre consumos
    for (let n = -170 + i % 7; n <= -2; n += passo) {
      if (s <= minimo && !(BAIXO.has(cod) && n > -16)) entra(n - 1, ideal - s + (i % 2), 'Encomenda');
      if (s > 0) { mov.push([idsA[i], 1, 'saida', 1, loteAtual, val, data(util(n)), i % 6 === 0 && n % 4 === 0 ? 'Enviado para o gabinete' : 'Consumo em consulta', n % 3 ? rececao : users.assistente || rececao]); s--; }
    }
    if (BAIXO.has(cod)) while (s >= minimo) { mov.push([idsA[i], 1, 'saida', 1, loteAtual, val, data(util(-3)), 'Consumo em consulta', rececao]); s--; }
    else if (s < minimo || (s < ideal && i % 5 !== 2)) entra(-(3 + i % 6), ideal - s + i % 3, 'Encomenda'); // quase tudo reposto; um em cada cinco fica abaixo do ideal
    if (A_CADUCAR[cod] != null) { // um resto de um lote antigo, com a validade a chegar (ou já passada)
      const v = data(A_CADUCAR[cod]);
      mov.push([idsA[i], 1, 'entrada', 2, `L${24900 + i}`, v, data(util(-176)), 'Encomenda', rececao], [idsA[i], 1, 'saida', 1, `L${24900 + i}`, v, data(util(-120)), 'Consumo em consulta', rececao]);
    }
  });
  mov.sort((a, b) => a[6].localeCompare(b[6]));
  inserir('movimentos_stock', ['produto_id', 'armazem_id', 'tipo', 'qtd', 'lote', 'validade', 'data', 'motivo', 'user_id'], mov, false);

  // ---------- Comercial: mais contactos no funil, em todas as fases, ao longo de seis meses ----------
  const CONSENT = 'Autorizou ser contactado pela clínica por telefone, SMS e e-mail (marcações, lembretes e informações).';
  const usados = new Set([...P, ...G].map(p => p.nome));
  let telC = 2000;
  const ct = [], inter = []; // contacto → interações [[dias, tipo, texto, resultado, entrada]]
  const novo = (c, ints) => { ct.push(c); inter.push(ints); };
  // quem abriu ficha nos últimos três meses veio quase sempre do funil
  for (const p of G.filter(p => p.recente && p.origem)) {
    const feita = novas.find(m => m.p.id === p.id && m.d < 0 && m.estado === EST['Concluída']), futura = !feita && novas.find(m => m.p.id === p.id && m.d > 0);
    const m = feita || futura; if (!m) continue;
    const n = Math.min(p.desde, m.d - 1), k = ct.length;
    novo({ nome: p.nome, tel: p.tel, email: p.email, origem: p.origem, interesse: INTERESSES[k % INTERESSES.length], estado: feita ? 'compareceu' : 'agendado', n, pid: p.id, mid: m.id, consent: true },
      [[n, ['chamada', 'email', 'sms', 'presencial'][k % 4], ['Pediu informações e marcou avaliação.', 'Pedido de marcação pelo formulário do site.', 'Respondeu à mensagem; ficou marcada.', 'Passou na clínica e marcou.'][k % 4], k % 4 === 0 ? 'Atendeu' : null, 1]]);
  }
  const MOTIVOS = ['Preço', 'Não atende', 'Foi a outra clínica', 'Preço', 'Mora longe', 'Não atende', 'Sem interesse'];
  const nomeNovo = k => { for (let j = 0; ; j++) { const n = `${NOMES[(k * 7 + j) % NOMES.length]} ${APELIDOS[(k * 5 + j * 3) % APELIDOS.length]}`; if (!usados.has(n)) { usados.add(n); return n; } } };
  for (let k = 0; k < 26; k++) { // perdidos, ao longo de seis meses
    const n = -(12 + k * 6 + k % 4), mot = MOTIVOS[k % MOTIVOS.length];
    novo({ nome: nomeNovo(k), origem: ORIG[(k * 3) % ORIG.length], interesse: INTERESSES[(k * 5) % INTERESSES.length], estado: 'perdido', n, motivo: mot },
      mot === 'Não atende' ? [[n + 1, 'chamada', null, 'Não atendeu', 0], [n + 3, 'chamada', null, 'Não atendeu', 0], [n + 8, 'sms', 'Enviada mensagem a pedir que nos ligue.', null, 0]]
        : [[n, 'chamada', 'Pediu informações e preços.', 'Atendeu', 1], [n + 5, 'chamada', mot === 'Preço' ? 'Achou caro; não quer avançar.' : mot === 'Foi a outra clínica' ? 'Já marcou noutro sítio.' : 'Não quer avançar por agora.', 'Sem interesse', 0]]);
  }
  for (let k = 0; k < 9; k++) { // em aberto: três acabados de chegar e seis com o próximo passo marcado para os próximos dias
    const chegou = k < 3, n = chegou ? -k : -(3 + k * 2);
    novo({ nome: nomeNovo(40 + k), origem: ORIG[(k * 2 + 1) % ORIG.length], interesse: INTERESSES[(k * 3 + 2) % INTERESSES.length], estado: chegou ? 'novo' : 'contactado', n, consent: k % 2 === 0,
      prox: chegou ? null : 2 + k, acao: chegou ? null : ['Ligar com o orçamento', 'Enviar preços por e-mail', 'Confirmar disponibilidade para a avaliação', 'Ligar depois das 18h', 'Voltar a ligar: estava a conduzir', 'Mandar a localização da clínica'][k - 3] },
    chegou ? [] : [[n, k % 2 ? 'chamada' : 'email', 'Primeiro contacto: quer saber preços e horários.', k % 2 ? 'Atendeu' : null, 1]]);
  }
  const idsC = inserir('contactos', ['nome', 'telemovel', 'email', 'origem', 'interesse', 'responsavel_id', 'proxima_data', 'proxima_acao', 'consent_data', 'consent_texto', 'estado', 'perdido_motivo', 'paciente_id', 'marcacao_id', 'criado_por', 'criado_em'],
    ct.map((c, k) => [c.nome, c.tel || '90000' + (telC++), c.email !== undefined ? c.email : k % 5 === 4 ? null : semAcentos(c.nome).slice(0, 14) + '@example.com', c.origem, c.interesse, rececao, c.prox != null ? data(c.prox) : null, c.acao || null,
      c.consent ? data(c.n) : null, c.consent ? CONSENT : null, c.estado, c.motivo || null, c.pid || null, c.mid || null, rececao, `${data(c.n)} ${hora(k)}`]));
  inserir('interacoes', ['contacto_id', 'paciente_id', 'tipo', 'direcao', 'texto', 'resultado', 'user_id', 'data'],
    inter.flatMap((ints, i) => ints.map(([n, tipo, texto, res, entrada], j) => [idsC[i], ct[i].pid || null, tipo, entrada ? 'entrada' : 'saida', texto, res, rececao, `${data(Math.min(n, 0))} ${hora(i + j * 3)}`])), false);

  // ---------- campanhas: mais cinco, de há dois a seis meses; uma em cada cinco pessoas marcou consulta no mês seguinte ----------
  const modelo = all("SELECT id FROM sms_modelos WHERE nome='Revisão anual'")[0]?.id || null;
  const marcouDepois = (p, n) => novas.some(m => m.p.id === p.id && m.criada >= data(n) && m.criada < data(n + 30));
  const CAMP = [['Branqueamento: campanha de verão', -163, 'email', { publico: 'pacientes', idade_de: 20, idade_ate: 55 }, 34, 'Este verão, branqueamento em consultório com avaliação sem custo.'],
    ['Regresso às aulas: consulta dos mais novos', -121, 'sms', { publico: 'pacientes', idade_ate: 16 }, 22, 'Olá! Antes do regresso às aulas, marque a consulta de rotina dos mais novos. Para não receber mais: https://clinica.example/c/…'],
    ['Semana do sorriso sénior: revisão de próteses', -97, 'sms', { publico: 'pacientes', idade_de: 65 }, 28, 'Olá! Esta semana revemos a sua prótese sem custo. Ligue-nos para marcar. Para não receber mais: https://clinica.example/c/…'],
    ['Novo horário ao sábado de manhã', -64, 'email', { publico: 'pacientes' }, 46, 'A clínica passa a abrir ao sábado de manhã, das 9h às 13h.'],
    ['Destartarização: há mais de seis meses sem higiene', -34, 'sms', { publico: 'pacientes', sem_consulta_meses: 6 }, 31, 'Olá! Já passaram seis meses desde a sua última higiene oral. Ligue-nos para marcar. Para não receber mais: https://clinica.example/c/…']];
  const idsK = inserir('campanhas', ['nome', 'segmento', 'modelo_id', 'canais', 'excluidos', 'user_id', 'criado_em'], CAMP.map(([nome, n, canal, seg], i) => [nome, JSON.stringify(seg), modelo, canal, i % 3, rececao, `${data(util(n))} 09:${p2(10 + i * 9)}:00`]));
  const dest = [], antes = [];
  CAMP.forEach(([nome, n0, canal, seg, quantos, texto], i) => {
    const n = util(n0), quando = `${data(n)} 09:${p2(10 + i * 9)}:00`;
    const cands = pool.filter(p => p.gerado && p.desde < n && (canal === 'sms' ? p.tel : p.email) && (seg.idade_ate === 16 ? p.menor : !p.menor));
    const lista = cands.filter((p, k) => (k + i) % 3 !== 1).slice(0, quantos);
    lista.forEach((p, k) => {
      // só uma em cada cinco ou seis pessoas marcou por causa da campanha: as consultas que as outras marcaram nesse mês já estavam marcadas antes
      if (k % 6 !== 2 - i % 2 && marcouDepois(p, n)) antes.push([p.id, n]);
      const destino = canal === 'sms' ? p.tel : p.email, estado = k % 17 === 9 ? 'erro' : 'enviado';
      dest.push([idsK[i], p.id, canal, destino, estado]);
      sms.push([p.id, destino, canal === 'sms' ? texto : `${nome}\n\n${texto}`, quando, estado, rececao, canal, estado === 'erro' ? (canal === 'sms' ? 'Número inválido' : 'Caixa de correio cheia') : null, null, 'campanha', 0, null]);
    });
  });
  inserir('campanha_destinatarios', ['campanha_id', 'paciente_id', 'canal', 'destino', 'estado'], dest, false);
  if (antes.length) run(`UPDATE marcacoes m SET criado_em = v.d || ' 10:15:00' FROM (VALUES ${antes.map(([pid, n]) => `(${Number(pid)}, '${data(n - 3)}', '${data(n)}', '${data(n + 30)}')`).join(',')}) v(pid, d, de, ate)
    WHERE m.paciente_id = v.pid AND m.criado_em >= v.de AND m.criado_em < v.ate`);

  // ---------- cheques-dentista: mais 21, nos estados que não precisam de fatura (a entidade pagadora nasce sem NIF e não se inventa um) ----------
  const hojeIso = data(0);
  // [estado, validade (dias), atos [[código, dente, estado, dias]]]
  const CHQ = [['por_utilizar', 210, []], ['em_tratamento', 160, [['H003', '16', 'realizado', -12], ['H003', '26', 'planeado', 0]]], ['utilizado', 95, [['R001', '36', 'realizado', -20], ['H002', null, 'realizado', -20]]],
    ['caducado', -35, []], ['por_utilizar', 300, []], ['em_tratamento', 120, [['OP01', null, 'realizado', -30], ['R001', '75', 'planeado', 0]]], ['utilizado', 60, [['H003', '36', 'realizado', -41], ['H003', '46', 'realizado', -41]]],
    ['anulado', 200, []], ['em_tratamento', 250, [['H002', null, 'realizado', -8], ['H003', '16', 'planeado', 0], ['H003', '26', 'planeado', 0]]], ['utilizado', 180, [['R001', '85', 'realizado', -55]]], ['caducado', -120, []],
    ['por_utilizar', 145, []], ['em_tratamento', 90, [['R001', '65', 'realizado', -3], ['R001', '75', 'planeado', 0]]], ['utilizado', 30, [['X001', '54', 'realizado', -66], ['H002', null, 'realizado', -66]]], ['por_utilizar', 330, []],
    ['caducado', -210, []], ['em_tratamento', 200, [['OP01', null, 'realizado', -15], ['H003', '46', 'planeado', 0]]], ['utilizado', 220, [['H003', '16', 'realizado', -27], ['H003', '26', 'realizado', -27], ['H002', null, 'realizado', -27]]],
    ['anulado', 110, []], ['por_utilizar', 265, []], ['utilizado', 75, [['R001', '46', 'realizado', -90]]]];
  const comCheque = menores.slice(0, CHQ.length);
  const mais = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const idsQ = inserir('cheques_dentista', ['paciente_id', 'numero', 'ordem', 'data_emissao', 'validade', 'valor', 'medico_id', 'estado', 'notas', 'criado_por', 'criado_em'],
    comCheque.map((p, k) => { const [estado, val] = CHQ[k]; return [p.id, 'DEMO-' + String(5 + k).padStart(4, '0'), 1 + k % 3, mais(data(val), -330), data(val), 45, k % 4 === 3 ? 5 : 1, estado,
      estado === 'anulado' ? 'Anulado: cheque emitido em duplicado pelo centro de saúde.' : null, rececao, `${data(Math.min(-1, val - 320))} ${hora(k)}`]; }));
  inserir('tratamentos', ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'estado', 'data', 'preco', 'cheque_id'],
    comCheque.flatMap((p, k) => CHQ[k][2].map(([cod, dente, est, n]) => [p.id, k % 4 === 3 ? 5 : 1, SV[cod].id, SV[cod].nome, dente, est, est === 'realizado' ? data(util(n)) : hojeIso, SV[cod].preco, idsQ[k]])), false);

  // ---------- vagas avisadas à lista de espera nas últimas semanas: duas ocupadas por quem respondeu primeiro, uma sem resposta ----------
  const ocupadas = [-4, -11, -19].map(d0 => novas.find(m => m.d <= d0 && m.d > d0 - 5 && m.estado === EST['Concluída'] && m.p.tel && !m.p.menor && m.p.gerado)).filter(Boolean);
  if (ocupadas.length) {
    const idsV = inserir('vaga_avisos', ['medico_id', 'inicio', 'fim', 'criado_por', 'criado_em', 'paciente_id', 'marcacao_id', 'ocupada_em'], ocupadas.map((m, k) => {
      const v = util(m.d - 1);
      return [m.med, `${m.iso}T${hm(m.t)}`, `${m.iso}T${hm(m.fim)}`, rececao, `${data(v)}T09:${p2(20 + k * 7)}`, k === 2 ? null : m.p.id, k === 2 ? null : m.id, k === 2 ? null : `${data(v)}T10:${p2(2 + k * 11)}`];
    }));
    const conv = [];
    ocupadas.forEach((m, k) => {
      const v = util(m.d - 1), outros = adultos.filter(p => p.tel && p.id !== m.p.id && p.g % 9 === k).slice(0, 2), quem = k === 2 ? outros : [pool.find(p => p.id === m.p.id), ...outros];
      for (const p of quem) {
        conv.push([idsV[k], p.id, resumo(`demo-vaga-${k}-${p.id}`), `${data(v)}T09:${p2(20 + k * 7)}`]);
        sms.push([p.id, p.tel, `Olá, abriu uma vaga na clínica: ${m.iso.split('-').reverse().join('/')} às ${hm(m.t)}. Se a quiser, peça-a aqui (a clínica confirma por ordem de pedido): https://clinica.example/r/v…`, `${data(v)} 09:${p2(20 + k * 7)}:00`, 'enviado', rececao, 'sms', null, null, 'vaga', 0, null]);
      }
    });
    inserir('vaga_convites', ['aviso_id', 'paciente_id', 'token', 'enviado_em', 'pedido_estado', 'pedido_em', 'pedido_ordem', 'decidido_por', 'decidido_em'], conv.map(([aviso, pid, tk, em], i) => {
      const k = idsV.indexOf(aviso), ganhou = k < 2 && pid === ocupadas[k].p.id, pediu = k < 2 && (ganhou || i % 2 === 0), h = em.slice(0, 11);
      // quem ficou com a vaga pediu primeiro e a receção aceitou; os outros pedidos fecharam-se com ela
      return [aviso, pid, tk, em, pediu ? (ganhou ? 'aceite' : 'fechado') : null, pediu ? `${h}${ganhou ? '09:48' : '10:31'}` : null, pediu ? (ganhou ? 1 : 2) : null, pediu ? rececao : null, pediu ? `${h}10:${p2(40 + k)}` : null];
    }), false);
  }

  // ---------- vagas dos próximos dias com pedidos por validar: uma com fila de três, uma com um pedido e outra com um pedido e uma recusa ----------
  // (a seguir à vaga de amanhã, que é a primeira da lista; a consulta só passa a existir quando a receção aceitar)
  {
    const livres = [];
    for (let n = amanha + 1; n <= amanha + 9 && livres.length < 3; n++) {
      if (dia(n).getDay() === 0 || feriados.has(data(n))) continue;
      const med = [2, 1, 4][livres.length];
      if (!DIAS[med].includes(dia(n).getDay())) continue;
      const [de0, ate0] = dia(n).getDay() === 6 ? [600, 720] : [[870, 1020], [600, 720], [930, 1050]][livres.length];
      for (let t = de0; t <= ate0; t += 15) if (!choque(`m${med}|${data(n)}`, t, t + 30)) { livres.push({ med, n, t }); break; }
    }
    if (livres.length) {
      const idsF = inserir('vaga_avisos', ['medico_id', 'inicio', 'fim', 'criado_por', 'criado_em'], livres.map((v, k) => [v.med, `${data(v.n)}T${hm(v.t)}`, `${data(v.n)}T${hm(v.t + 30)}`, rececao, `${data(-1 + (k > 0))}T${k ? '08:5' + k : '17:20'}`]));
      // [pedido_estado, minutos depois do aviso, motivo da recusa] por pessoa avisada
      const FILAS = [[['pendente', 14], ['pendente', 37], ['pendente', 95], [null]], [['pendente', 22], [null], [null]], [['recusado', 9, 'Precisa de uma consulta de uma hora: esta vaga é de 30 minutos.'], ['pendente', 41], [null]]];
      const conv = [];
      livres.forEach((v, k) => {
        const quando = `${data(-1 + (k > 0))}T${k ? '08:5' + k : '17:20'}`, [h0, m0] = quando.slice(11).split(':').map(Number);
        const quem = adultos.filter(p => p.tel && p.g % 7 === k + 2 && !noDia.get(data(v.n))?.has(p.id)).slice(0, FILAS[k].length);
        let ordem = 0;
        quem.forEach((p, i) => {
          const [est, min, motivo] = FILAS[k][i], t = h0 * 60 + m0 + (min || 0), em = est ? `${quando.slice(0, 11)}${hm(t)}` : null;
          conv.push([idsF[k], p.id, resumo(`demo-vaga-f${k}-${p.id}`), quando, est, em, est ? ++ordem : null, est === 'recusado' ? rececao : null, est === 'recusado' ? `${quando.slice(0, 11)}${hm(t + 25)}` : null, motivo || null]);
          sms.push([p.id, p.tel, `Olá, abriu uma vaga na clínica: ${data(v.n).split('-').reverse().join('/')} às ${hm(v.t)}. Se a quiser, peça-a aqui (a clínica confirma por ordem de pedido): https://clinica.example/r/v…`, `${quando.replace('T', ' ')}:00`, 'enviado', rececao, 'sms', null, null, 'vaga', 0, null]);
        });
      });
      inserir('vaga_convites', ['aviso_id', 'paciente_id', 'token', 'enviado_em', 'pedido_estado', 'pedido_em', 'pedido_ordem', 'decidido_por', 'decidido_em', 'recusa_motivo'], conv, false);
    }
  }

  // ---------- valor alterado ao cobrar: alguns atos ficaram com outro valor e, quase sempre, com o motivo escrito ----------
  const AJUSTE = ['Paciente antigo', 'Acordo com a Dra. Anacleta', 'Segundo ato na mesma consulta', 'Familiar de colaborador', 'Compensação pelo atraso', 'Arredondamento', '', 'Campanha de regresso às aulas'];
  const ajustados = all("SELECT id FROM tratamentos WHERE estado='realizado' AND paciente_id > 45 AND paciente_id % 3 <> 0 AND cheque_id IS NULL AND oferta_motivo IS NULL AND COALESCE(desconto_pct, 0) = 0 AND preco >= 30 AND data < ? ORDER BY data DESC, id", data(0))
    .filter((_, k) => k % 17 === 6).slice(0, 34);
  if (ajustados.length) run(`UPDATE tratamentos t SET desconto_pct = v.p, ajuste_motivo = NULLIF(v.m, '') FROM (VALUES ${ajustados.map((t, k) => `(${Number(t.id)}, ${[10, 20, 15, 50, 25, 5, 10, 30][k % 8]}, '${AJUSTE[k % AJUSTE.length]}')`).join(',')}) v(id, p, m) WHERE t.id = v.id`);

  // ---------- pedidos de desmarcação: mais três pessoas responderam «não posso ir» à mensagem ----------
  const pedidos = novas.filter(m => m.d > amanha && m.d <= amanha + 9 && [EST.Marcada, EST['A Confirmar']].includes(m.estado) && m.p.tel && m.p.gerado && m.id % 4 === 1).slice(0, 3);
  const MOT = ['Estou com gripe, prefiro não ir assim.', 'Mudaram-me o turno no trabalho. Pode ser à tarde?', 'Vou estar fora nessa semana.'];
  if (pedidos.length) run(`UPDATE marcacoes m SET desmarcar_em=agora(v.h::interval), desmarcar_motivo=v.t, aviso_em=agora('-1 day') FROM (VALUES ${pedidos.map((m, k) => `(${m.id}, '-${2 + k * 3} hours', ?)`).join(',')}) v(id, h, t) WHERE m.id=v.id`, ...pedidos.map((_, k) => MOT[k]));

  // ---------- chamadas de retorno já fechadas: oito pessoas que voltaram a marcar depois da mensagem ----------
  const voltaram = adultos.filter(p => p.desde < -420 && p.g % 6 === 1).slice(0, 8);
  inserir('retornos', ['paciente_id', 'ref', 'iniciado_em', 'email_em', 'sms_em', 'telefone_em', 'fechado_em', 'fecho'], voltaram.map((p, k) => {
    const ini = util(-(38 + k * 13)), T = n => `${data(n)}T10:05`;
    if (p.email) sms.push([p.id, p.email, `Está na altura da sua consulta de rotina\n\nOlá ${p.nome.split(' ')[0]}, já passaram 7 meses desde a sua última consulta na clínica. Para marcar, ligue-nos ou responda a este e-mail.`, `${data(ini)} 10:05:00`, 'enviado', null, 'email', null, null, 'retorno', 0, null]);
    return [p.id, data(ini - 214), T(ini), p.email ? T(ini) : null, k % 3 === 0 || !p.email ? T(p.email ? ini + 7 : ini) : null, null, T(ini + (k % 3 === 0 ? 9 : 3)), 'marcou'];
  }), false);

  // ---------- tarefas da equipa: mais dez (para a receção, para a assistente, para dois médicos, algumas já feitas) ----------
  // (as que estão por fazer vão para a assistente e para o segundo médico: a lista da receção no Início mostra só cinco e fica como estava)
  const ana = users.ana || null, assist = users.assistente || null, bel = users.belarmino || null, A = k => adultos[(k * 13 + 5) % adultos.length].id;
  inserir('tarefas', ['texto', 'para_user_id', 'para_perfil', 'limite', 'paciente_id', 'criado_por', 'criado_em', 'feita_em', 'feita_por'], [
    ['Confirmar com o laboratório a cor da coroa (A2 ou A3)', assist, assist ? null : 'assistente', data(1), A(1), bel || ana, `${data(-1)} 18:10:00`, null, null],
    ['Repor compósito A2 no gabinete 1', assist, assist ? null : 'assistente', data(0), null, ana, `${data(-1)} 17:55:00`, null, null],
    ['Preparar o kit de cirurgia para o implante de amanhã', assist, assist ? null : 'assistente', data(1), A(2), bel || ana, `${data(0)} 08:50:00`, null, null],
    ['Ligar ao paciente a saber como passou a noite depois da extração', null, 'rececao', data(-1), A(3), ana, `${data(-2)} 19:05:00`, `${data(-1)} 09:20`, rececao],
    ['Rever o orçamento antes de o enviar', bel, bel ? null : 'medico', data(2), A(4), users.admin, `${data(-1)} 11:40:00`, null, null],
    ['Pedir a segunda via do cheque-dentista ao centro de saúde', null, 'rececao', data(-1), menores[2]?.id || null, rececao, `${data(-4)} 10:15:00`, `${data(-2)} 11:05`, rececao],
    ['Enviar o relatório para o médico de família', ana, ana ? null : 'medico', data(-3), A(5), rececao, `${data(-6)} 16:20:00`, `${data(-3)} 13:10`, ana],
    ['Registar o teste biológico do autoclave', assist, assist ? null : 'assistente', data(-4), null, rececao, `${data(-5)} 09:00:00`, `${data(-4)} 08:45`, assist || rececao],
    ['Marcar a manutenção do compressor', null, 'rececao', data(-8), null, users.admin || rececao, `${data(-12)} 15:30:00`, `${data(-9)} 10:25`, rececao],
    ['Devolver a moldeira emprestada ao laboratório', null, null, data(-10), null, rececao, `${data(-13)} 12:05:00`, `${data(-11)} 17:30`, assist || rececao],
  ], false);

  // ---------- ofertas: atos que a clínica não cobrou, com o motivo (Relatórios › Ofertas) ----------
  const OFERTA = ['cortesia: familiar de colaborador', 'garantia: restauração refeita', 'promocao: campanha de higiene', 'cortesia', 'garantia: coroa descimentada', 'promocao: primeira consulta', 'outro: atraso da clínica'];
  const oferecidos = all(`SELECT t.id, t.data FROM tratamentos t WHERE t.estado='realizado' AND t.paciente_id > 45 AND t.cheque_id IS NULL AND t.preco BETWEEN 20 AND 90 AND t.data < ? ORDER BY t.data DESC, t.id`, data(0))
    .filter((_, k) => k % 9 === 4).slice(0, 26);
  if (oferecidos.length) run(`UPDATE tratamentos t SET oferta_motivo = v.m, oferta_por = v.u, oferta_em = v.e FROM (VALUES ${oferecidos.map((t, k) =>
    `(${Number(t.id)}, '${OFERTA[k % OFERTA.length]}', ${Number(k % 3 ? rececao : users.admin)}, '${t.data} ${p2(10 + k % 8)}:${p2(k * 7 % 60)}:00')`).join(',')}) v(id, m, u, e) WHERE t.id = v.id`);

  // ---------- registos de auditoria: um mês de entradas e de trabalho corrente ----------
  const logs = [], quemTrab = [users.admin, rececao, ana, assist, bel].filter(Boolean);
  const ACOES = [['criar marcação', 'id='], ['editar marcação', 'id='], ['criar pacientes', 'id='], ['editar pacientes', 'id='], ['criar nota clínica', 'paciente='], ['guardar orçamento', 'id='], ['editar anamnese', 'paciente='],
    ['criar marcação', 'id='], ['editar marcação', 'id='], ['criar tarefas', 'id='], ['aceitar orçamento', 'Rascunho '], ['criar movimentos_stock', 'id=']];
  for (let n = -30, k = 0; n <= -1; n++) {
    if (dia(n).getDay() === 0 || feriados.has(data(n))) continue;
    const d = data(n);
    quemTrab.forEach((u, j) => { if ((n + j) % 6) logs.push([u, 'login', '', `${d} 08:${p2(41 + (j * 4 + -n) % 18)}:${p2((j * 17 - n) % 60)}`]); });
    if (n % 9 === -4) logs.push([null, 'login falhado', 'rececao', `${d} 08:${p2(39 - (n % 5))}:12`]);
    for (let a = 0; a < 5; a++, k++) {
      const [acao, det] = ACOES[k % ACOES.length], u = /nota|anamnese/.test(acao) ? ana || rececao : acao === 'criar movimentos_stock' ? assist || rececao : rececao;
      logs.push([u, acao, det + (det === 'Rascunho ' ? 3 + k % 30 : /paciente/.test(det) ? G[(k * 7) % G.length].id : 400 + k * 13), `${d} ${p2(9 + (a * 2 + k) % 10)}:${p2((k * 11) % 60)}:${p2((k * 29) % 60)}`]);
    }
    if (n % 7 === -1) logs.push([users.admin, 'backup', '', `${d} 19:${p2(30 + (-n % 20))}:05`]);
    if (n === -17) logs.push([users.admin, 'alterar configuração', 'agenda_inicio,agenda_fim', `${d} 13:02:44`]);
    if (n === -6) logs.push([users.admin, 'alterar configuração', 'lembrete_horas,lembrete_canais', `${d} 12:48:10`]);
  }
  logs.sort((a, b) => a[3].localeCompare(b[3]));
  inserir('logs', ['user_id', 'acao', 'detalhe', 'data'], logs, false);
};
