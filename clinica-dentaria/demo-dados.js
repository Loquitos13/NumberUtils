'use strict';
// Dados de demonstração alargados (DEMO=1): corre no fim de seedDemo (db.js), dentro da mesma transação — tudo ou nada, só numa base vazia.
// Acrescenta DEPOIS do que seedDemo já criou (5 médicos, pacientes 1 a 35, a semana de marcações, o funil): não muda ids nem nomes.
// Regras de sempre: pessoas que não existem (nomes inventados e incomuns), sem NIF, telemóveis 90000xxxx (prefixo não atribuído),
// e-mails em example.com, moradas inventadas. Tudo com datas relativas a hoje.
// Cada instrução é uma ida à rede num Postgres remoto: os registos entram em INSERT de várias linhas (≈40 instruções para tudo).
// Não depende de db.js (que ainda está a carregar quando isto corre): recebe run/all.
// A faturação de demonstração é um segundo passo (demo-faturacao.js), porque emite pelo núcleo fiscal.

// gerador com semente fixa (mulberry32): os mesmos dados em todas as bases, para os testes não oscilarem
function gerador(semente) {
  let a = semente >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const p2 = n => String(n).padStart(2, '0');
const isoL = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const hm = min => `${p2(Math.floor(min / 60))}:${p2(min % 60)}`;
// domingo de Páscoa (o mesmo cálculo do server.js, que daqui não se alcança: db.js carrega antes dele)
function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return new Date(ano, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1, 12);
}

// [nome, género, ano de nascimento (ou -idade para menores), encarregado (índice nesta lista) ou null]
const PESSOAS = [
  ['Arnaldina Quintãs', 'F', 1948], ['Baltasar Ferrolho', 'M', 1955], ['Cesaltina Mourisco', 'F', 1962], ['Dinis Albuquerque-Lemos', 'M', 1979],
  ['Ermelinda Bacelar', 'F', 1941], ['Firmino Catarro', 'M', 1950], ['Guilhermina Paçô', 'F', 1971], ['Honorato Valdigem', 'M', 1968],
  ['Isaltina Corujo', 'F', 1984], ['Jacinto Malafaia', 'M', 1990], ['Lucrécia Bandarra', 'F', 1977], ['Modesto Pragana', 'M', 1959],
  ['Noémia Farinhote', 'F', 1996], ['Otília Guardado', 'F', 1936], ['Policarpo Seixal', 'M', 1946], ['Querubina Ladeiro', 'F', 1988],
  ['Remígio Trancoso', 'M', 1973], ['Salomé Vidigal-Roque', 'F', 1999], ['Tibúrcio Almada', 'M', 1964], ['Umbelina Carrasqueira', 'F', 1952],
  ['Viriato Penedo', 'M', 1981], ['Zulmiro Gandarela', 'M', 1992], ['Balbina Folgado', 'F', 1969], ['Bonifácio Regalado', 'M', 1957],
  ['Custódia Varandas', 'F', 1986], ['Lourenço Varandas', 'M', -9, 24], ['Mafalda Varandas', 'F', -6, 24], ['Domitília Espargo', 'F', 1975],
  ['Evaristo Maçarico', 'M', 1983], ['Íris Maçarico', 'F', -12, 28], ['Tomé Maçarico', 'M', -8, 28], ['Florbela Cangalhas', 'F', 2003],
  ['Gualter Pinhanços', 'M', 1997], ['Henriqueta Alvarenga', 'F', 1944], ['Ildefonso Barrocas', 'M', 1939], ['Jerónima Tavira', 'F', 1966],
  ['Ludovico Sampaio-Brito', 'M', 2001], ['Marcelina Outeiro', 'F', 1991], ['Nicolau Fragoso', 'M', 1978], ['Ofélia Rebordão', 'F', 1960],
  ['Pascoal Cintra', 'M', -16], ['Rosária Benfeito', 'F', 1987], ['Simão Benfeito', 'M', -5, 41], ['Teotónio Marvão', 'M', 1953],
  ['Úrsula Gaifém', 'F', 1993], ['Xavier Lousada-Reis', 'M', 1970],
];
// Mais fichas, para a demonstração ter volume: nomes próprios e apelidos invulgares combinados (nenhum começa por A: nada passa à frente de
// "Anselmo" na ordem alfabética). Uma em cada oito pessoas é mãe ou pai de uma ou duas crianças com o mesmo apelido.
const NOMES_F = ['Benedita', 'Bernardete', 'Brízida', 'Cacilda', 'Camélia', 'Capitolina', 'Celestina', 'Clementina', 'Crescência', 'Dalila', 'Delfina', 'Dionísia', 'Domingas', 'Edviges', 'Efigénia',
  'Emerenciana', 'Esmeralda', 'Estefânia', 'Eulália', 'Fausta', 'Felícia', 'Firmina', 'Genoveva', 'Georgina', 'Gertrudes', 'Graciete', 'Heliodora', 'Hermínia', 'Hilária', 'Iolanda', 'Isaura', 'Jacinta',
  'Joaquina', 'Jovita', 'Leonilde', 'Liduína', 'Ludovina', 'Marciana', 'Maximina', 'Micaela', 'Natividade', 'Nazaré', 'Olímpia', 'Palmira', 'Prudência', 'Quirina', 'Rufina', 'Sabina', 'Severina',
  'Silvéria', 'Teodolinda', 'Tomásia', 'Veridiana', 'Vicência', 'Zenóbia', 'Zita'];
const NOMES_M = ['Bartolomeu', 'Benjamim', 'Boaventura', 'Calisto', 'Celso', 'Cipriano', 'Clemente', 'Crispim', 'Damásio', 'Delfim', 'Desidério', 'Dionísio', 'Elói', 'Emídio', 'Epifânio', 'Estêvão',
  'Eusébio', 'Fabrício', 'Faustino', 'Feliciano', 'Florêncio', 'Fortunato', 'Gaspar', 'Germano', 'Gregório', 'Heitor', 'Hipólito', 'Horácio', 'Inácio', 'Isidro', 'Januário', 'Jeremias', 'Justino',
  'Lázaro', 'Leandro', 'Leonel', 'Marcelino', 'Matias', 'Maximiano', 'Narciso', 'Nicodemos', 'Norberto', 'Olímpio', 'Pantaleão', 'Plínio', 'Quintiliano', 'Raimundo', 'Reinaldo', 'Romão', 'Rufino',
  'Sancho', 'Silvano', 'Silvério', 'Taciano', 'Teodoro', 'Tobias', 'Ulisses', 'Valério', 'Venâncio', 'Vitorino', 'Zacarias'];
const APELIDOS = ['Abrunheiro', 'Alcoforado', 'Almofala', 'Arrifana', 'Azambuja', 'Bairrada', 'Barbacena', 'Borralho', 'Cabeçadas', 'Caldelas', 'Canavezes', 'Carvalhais', 'Cerdeira', 'Chamusca', 'Colmeal',
  'Covelas', 'Espinhal', 'Esporão', 'Fajardo', 'Figueiró', 'Folgosa', 'Fontelas', 'Granja-Mor', 'Lamarosa', 'Lavradio', 'Lordelo', 'Louriçal', 'Macieira', 'Malpica', 'Mesquitela', 'Mogadouro', 'Monsanto',
  'Montargil', 'Nespereira', 'Odeleite', 'Paradela', 'Pedrógão', 'Penalva', 'Pombeiro', 'Quintela', 'Rabaçal', 'Ribadouro', 'Sabugosa', 'Salvaterra', 'Sandomil', 'Sarzedo', 'Sobreda', 'Tarouca',
  'Travanca', 'Unhais', 'Valongo-Reis', 'Vilarandelo', 'Vinhais', 'Zambujal'];
// → [nome, género, ano de nascimento (ou -idade), encarregado (índice nesta lista) ou null], sempre a mesma lista
function pessoasGeradas(n) {
  const l = [];
  for (let i = 0, f = 0, m = 0; l.length < n; i++) {
    const F = i % 2 === 0, proprio = F ? NOMES_F[f++ % NOMES_F.length] : NOMES_M[m++ % NOMES_M.length], apelido = APELIDOS[(i * 7 + Math.floor(i / APELIDOS.length) * 3) % APELIDOS.length];
    const pai = i % 8 === 3; // 30 a 44 anos, com filhos
    const ano = pai ? 1982 + (i * 5) % 14 : [1938, 1947, 1953, 1958, 1964, 1969, 1974, 1979, 1985, 1989, 1994, 1998, 2002, 2005][(i * 3) % 14] + i % 4;
    l.push([`${proprio} ${apelido}`, F ? 'F' : 'M', ano, null]);
    if (pai) {
      const k = l.length - 1;
      l.push([`${NOMES_M[(m++ + 5) % NOMES_M.length]} ${apelido}`, 'M', -(6 + (i * 3) % 11), k]);
      if (i % 16 === 3) l.push([`${NOMES_F[(f++ + 9) % NOMES_F.length]} ${apelido}`, 'F', -(7 + i % 9), k]);
    }
  }
  return l;
}
const RUAS = ['Rua das Camélias Bravas', 'Travessa do Moinho Velho', 'Rua do Pinhal Manso', 'Avenida dos Navegantes de Gaia', 'Rua da Fonte Seca', 'Largo do Cruzeiro Novo',
  'Rua do Monte Grande', 'Rua da Azenha de Baixo', 'Travessa das Hortênsias', 'Rua do Salgueiral', 'Rua da Bela Sombra', 'Alameda do Rio Frio'];
const PROFISSOES = ['Professora', 'Motorista', 'Enfermeira', 'Reformado', 'Contabilista', 'Estudante', 'Cozinheiro', 'Eletricista', 'Administrativa', 'Comerciante', 'Engenheiro', 'Cabeleireira'];
const ORIGENS = ['Recomendação de paciente', 'Google', 'Instagram', 'Telefone', 'Site', 'Presencial', 'Facebook', null, null];
// fichas novas (índice em PESSOAS) que nasceram de um contacto do funil: a origem é a do contacto
const DO_FUNIL = { 31: 'Instagram', 32: 'Google', 35: 'Recomendação de paciente', 37: 'Site', 39: 'Facebook', 43: 'Telefone', 44: 'Instagram' };
const NOTAS = {
  C: ['Avaliação inicial. Higiene razoável, cálculo supragengival nos incisivos inferiores. Pedida ortopantomografia.', 'Controlo sem queixas. Mantém boa higiene. Volta daqui a seis meses.',
    'Dor à percussão no dente referido. Prescrito analgésico; marcar tratamento.', 'Revisão anual. Sem cáries novas. Reforçadas as instruções de escovagem.'],
  H: ['Destartarização com ultrassons e polimento. Gengivas com ligeira hemorragia à sondagem.', 'Higiene oral completa. Aplicado flúor. Recomendado escovilhão interdentário.',
    'Selante aplicado sem intercorrências. Criança colaborante.'],
  R: ['Restauração a compósito sob anestesia local. Oclusão verificada e ajustada.', 'Removida cárie, restauração A2. Sensibilidade ao frio esperada nos primeiros dias.'],
  E: ['Abertura coronária e instrumentação dos canais. Medicação intracanalar; obturação na próxima sessão.', 'Obturação dos canais com guta-percha. RX final satisfatório. Indicada coroa.'],
  X: ['Extração simples sem complicações. Dadas as instruções pós-operatórias por escrito.', 'Extração do siso com odontosecção. Sutura 4/0; retirar pontos dentro de uma semana.'],
  I: ['Colocação de implante sob anestesia local. Boa estabilidade primária. Controlo em 10 dias.', 'Impressão para coroa sobre implante. Escolhida a cor A3.'],
  O: ['Ativação do aparelho, troca de arco superior. Higiene a melhorar junto aos brackets.', 'Controlo mensal. Evolução dentro do previsto. Reforçado o uso de elásticos.'],
  P: ['Prova da estrutura. Ajuste oclusal ligeiro. Enviado ao laboratório para acabamento.', 'Preparo para coroa e impressão. Colocado provisório.'],
};
const TEXTO_SMS = {
  confirmacao: 'A sua consulta ficou marcada. Para confirmar ou avisar que não pode vir: https://clinica.example/c/…',
  lembrete: 'Lembrete: tem consulta amanhã na OralSaúde. Para confirmar ou avisar que não pode vir: https://clinica.example/c/…',
  falta: 'Sentimos a sua falta na consulta de hoje. Ligue-nos para remarcar.',
  posconsulta: 'Obrigado pela sua visita. Se tiver alguma dúvida sobre o tratamento, responda a este e-mail.',
};

module.exports = function semearDemoAlargado({ run, all }) {
  const rnd = gerador(20260517), int = n => Math.floor(rnd() * n), de = l => l[int(l.length)];
  const agora = new Date(), hojeD = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate(), 12), agoraMin = agora.getHours() * 60 + agora.getMinutes();
  const dia = n => { const d = new Date(hojeD); d.setDate(d.getDate() + n); return d; };
  const data = n => isoL(dia(n));
  // INSERT de várias linhas (aos lotes de 300); devolve os ids pela ordem das linhas
  const inserir = (tabela, cols, linhas, comId = true) => {
    const ids = [];
    for (let i = 0; i < linhas.length; i += 300) {
      const lote = linhas.slice(i, i + 300);
      const sql = `INSERT INTO ${tabela} (${cols.join(',')}) VALUES ${lote.map(() => `(${cols.map(() => '?').join(',')})`).join(',')}`;
      if (comId) ids.push(...all(sql + ' RETURNING id', ...lote.flat()).map(r => r.id)); else run(sql, ...lote.flat());
    }
    return ids;
  };

  // ---------- o que já existe ----------
  const SV = Object.fromEntries(all('SELECT id, codigo, nome, preco, duracao_min, por_dente FROM servicos').map(s => [s.codigo, s]));
  const svId = Object.fromEntries(Object.values(SV).map(s => [s.id, s]));
  const EST = Object.fromEntries(all('SELECT id, nome FROM estados').map(e => [e.nome, e.id]));
  const rececao = all("SELECT id FROM users WHERE login='rececao'")[0]?.id || null;
  const antigos = all('SELECT id, numero, data_nasc, medico_id, entidade_id, telemovel, email FROM pacientes ORDER BY id');
  let numero = Math.max(0, ...antigos.map(p => p.numero || 0));
  const feriados = new Set();
  {
    const cfg = Object.fromEntries(all("SELECT chave, valor FROM config WHERE chave LIKE 'feriado\\_%'").map(c => [c.chave, c.valor]));
    const fixos = all('SELECT data, fixo FROM feriados WHERE ativo=1');
    for (const ano of new Set([dia(-200).getFullYear(), dia(-90).getFullYear(), dia(35).getFullYear()])) {
      for (const f of fixos) feriados.add(f.fixo ? `${ano}-${f.data}` : f.data);
      const p = pascoa(ano), mais = n => { const d = new Date(p); d.setDate(d.getDate() + n); return isoL(d); };
      if (cfg.feriado_sexta_santa === '1') feriados.add(mais(-2));
      if (cfg.feriado_carnaval === '1') feriados.add(mais(-47));
      if (cfg.feriado_corpo_deus === '1') feriados.add(mais(60));
    }
  }
  // férias e ausências dos médicos: as do verão, já passadas, e as que aí vêm (a agenda, a seguir, não marca nada nesses dias)
  inserir('bloqueios', ['medico_id', 'inicio', 'fim', 'tipo', 'motivo'], [
    [1, -150, -137, 'ferias', 'Férias de verão'], [2, -136, -123, 'ferias', 'Férias de verão'], [4, -122, -113, 'ferias', 'Férias de verão'], [5, -143, -134, 'ferias', 'Férias de verão'],
    [3, -108, -102, 'ferias', 'Férias'], [2, -61, -60, 'congresso', 'Congresso de implantologia'], [5, -40, -40, 'ausencia', 'Consulta médica'], [4, -19, -18, 'congresso', 'Curso de cirurgia oral'],
    [5, 12, 12, 'ausencia', 'Assunto pessoal'], [2, 13, 14, 'congresso', 'Jornadas de reabilitação oral'], [1, 31, 37, 'ferias', 'Férias'], [4, 45, 49, 'ferias', 'Férias'],
  ].map(([m, a, b, t, mo]) => [m, data(a) + 'T00:00', data(b) + 'T23:59', t, mo]), false);
  const bloqueios = all('SELECT medico_id, inicio, fim FROM bloqueios');

  // ---------- pacientes ----------
  const anoHoje = hojeD.getFullYear();
  const P = PESSOAS.map(([nome, genero, ano, enc], i) => {
    const menor = ano < 0, idade = menor ? -ano : anoHoje - ano;
    // a 13.ª faz anos hoje (aparece no Início); 1996 é bissexto, serve para qualquer dia
    const nasc = i === 12 ? `1996-${p2(hojeD.getMonth() + 1)}-${p2(hojeD.getDate())}` : `${menor ? anoHoje - idade - 1 : ano}-${p2(1 + int(12))}-${p2(1 + int(28))}`;
    const recente = i >= 30; // as últimas 16 fichas abriram nas últimas 12 semanas
    const desde = recente ? -(80 - (i - 30) * 5) : -(120 + int(600));
    const seguro = !menor && rnd() < 0.38 ? 2 + int(5) : 1;
    return { i, nome, genero, nasc, menor, idade, enc: enc ?? null, desde, recente, entidade: seguro,
      medico: menor ? 1 : [1, 1, 2, 3, 4, 5, 1, 2][int(8)], semEmail: i % 6 === 3, origem: DO_FUNIL[i] || (recente ? ORIGENS[(i - 30) % 7] : de(ORIGENS)) };
  });
  const semAcentos = t => t.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase();
  const idsP = inserir('pacientes', ['numero', 'nome', 'data_nasc', 'genero', 'telemovel', 'email', 'morada', 'cod_postal', 'localidade', 'profissao', 'razao_visita_id', 'medico_id',
    'entidade_id', 'num_beneficiario', 'rgpd_consent', 'rgpd_data', 'sms_ok', 'email_ok', 'origem', 'criado_em'],
  P.map(p => [++numero, p.nome, p.nasc, p.genero, p.menor && p.enc != null ? null : '9000003' + p2(p.i + 1), p.semEmail || (p.menor && p.enc != null) ? null : semAcentos(p.nome.split(' ')[0]) + '@example.com',
    `${RUAS[p.i % RUAS.length]}, ${12 + p.i * 3}`, `${['4400', '4410', '4430'][p.i % 3]}-${String(140 + p.i * 7).padStart(3, '0')}`, 'Vila Nova de Gaia',
    p.menor ? 'Estudante' : p.idade >= 67 ? 'Reformado' : PROFISSOES[p.i % PROFISSOES.length], 1 + int(9), p.medico, p.entidade, p.entidade > 1 ? 'B' + (48000 + p.i * 173) : null,
    1, data(p.desde), p.i === 7 || p.i === 19 ? 0 : 1, 1, p.origem, `${data(p.desde)} ${p2(9 + int(9))}:${p2(int(60))}:00`]));
  P.forEach((p, i) => { p.id = idsP[i]; });
  // agregados: os menores com encarregado ficam ligados à ficha dele (contactos e conta da Área do paciente são os do encarregado)
  for (const enc of new Set(P.filter(p => p.enc != null).map(p => p.enc))) {
    run(`UPDATE pacientes SET agregado_id=?, responsavel_id=? WHERE id IN (${P.filter(p => p.enc === enc).map(p => p.id).join(',')})`, P[enc].id, P[enc].id);
  }
  // as fichas das chamadas de retorno e as duas de «Ontem ficou por fazer» entram já (o resto delas vem mais abaixo): assim os números de
  // sempre não mudam e as fichas geradas para dar volume ficam todas no fim
  const RET = [['Ezequiel Frazão', 'M', 1958], ['Belmiro Carrapato', 'M', 1949], ['Pulquéria Azinhaga', 'F', 1972], ['Tertuliano Marmeleiro', 'M', 1966], ['Venância Cabanelas', 'F', 1981],
    ['Eleutério Lamegal', 'M', 1954], ['Hermengarda Póvoas', 'F', 1963], ['Sinforosa Tramagal', 'F', 1977], ['Quintino Sardoal', 'M', 1989]];
  const fechados = new Set([...feriados].map(f => f.slice(5)));
  const diaAntigo = n => { while (dia(n).getDay() === 0 || dia(n).getDay() === 6 || fechados.has(data(n).slice(5))) n--; return n; };
  const R = RET.map(([nome, genero, ano], i) => ({ nome, genero, ano, i, ultima: diaAntigo(-(205 + i * 17)), tel: '9000005' + p2(i + 1), email: i % 4 === 3 ? null : semAcentos(nome.split(' ')[0]) + '@example.com', med: 1 + (i % 2) * 4 }));
  const idsR = inserir('pacientes', ['numero', 'nome', 'data_nasc', 'genero', 'telemovel', 'email', 'morada', 'cod_postal', 'localidade', 'medico_id', 'entidade_id', 'rgpd_consent', 'rgpd_data', 'sms_ok', 'email_ok', 'criado_em'],
    R.map(p => [++numero, p.nome, `${p.ano}-${p2(1 + p.i % 12)}-${p2(3 + p.i * 2)}`, p.genero, p.tel, p.email, `${RUAS[p.i % RUAS.length]}, ${201 + p.i * 4}`, `4400-${String(310 + p.i * 9)}`, 'Vila Nova de Gaia', p.med, 1,
      1, data(p.ultima - 300), 1, 1, `${data(p.ultima - 300)} 10:${p2(10 + p.i)}:00`]));
  R.forEach((p, i) => { p.id = idsR[i]; });
  const [ez, pe] = inserir('pacientes', ['numero', 'nome', 'data_nasc', 'genero', 'telemovel', 'email', 'localidade', 'medico_id', 'entidade_id', 'rgpd_consent', 'rgpd_data', 'criado_em'], [
    [++numero, 'Ezequiel Sarmento-Lobo', '1972-04-18', 'M', '900000191', 'ezequiel@example.com', 'Vila Nova de Gaia', 2, 1, 1, data(-30), `${data(-30)} 10:10:00`],
    [++numero, 'Perpétua Azinhaga', '1958-11-03', 'F', '900000192', null, 'Vila Nova de Gaia', 1, 1, 1, data(-45), `${data(-45)} 15:30:00`]]);
  // ---------- mais 160 fichas (ver pessoasGeradas): idades de todas as décadas, famílias, 24 abertas nos últimos três meses, oito inativas ----------
  const G = pessoasGeradas(160).map(([nome, genero, ano, enc], i) => {
    const menor = ano < 0, idade = menor ? -ano : anoHoje - ano;
    const recente = !menor && enc == null && i % 7 === 2, inativo = !menor && !recente && i % 19 === 11;
    const desde = recente ? -(4 + (i * 13) % 84) : -(200 + (i * 37) % 900);
    return { i: 100 + i, g: i, nome, genero, nasc: `${menor ? anoHoje - idade - 1 : ano}-${p2(1 + (i * 5) % 12)}-${p2(1 + (i * 11) % 28)}`, menor, idade, enc: enc ?? null, desde, recente, inativo, entidade: 1,
      medico: menor ? 1 : [1, 1, 2, 3, 4, 5, 1, 2, 4, 1][i % 10], semEmail: i % 7 === 5, tel: '90000' + (1000 + i), origem: recente ? ORIGENS[i % 7] : ORIGENS[(i * 5) % ORIGENS.length] };
  });
  G.forEach((p, k) => { if (G.some(q => q.enc === k)) p.inativo = false; p.email = p.semEmail || p.menor ? null : `${semAcentos(p.nome.split(' ')[0])}.${semAcentos(p.nome.split(' ')[1])}@example.com`; if (p.enc != null) { p.telEnc = G[p.enc].tel; p.desde = G[p.enc].desde; p.medico = 1; } });
  const idsG = inserir('pacientes', ['numero', 'nome', 'data_nasc', 'genero', 'telemovel', 'email', 'morada', 'cod_postal', 'localidade', 'profissao', 'razao_visita_id', 'medico_id',
    'entidade_id', 'rgpd_consent', 'rgpd_data', 'sms_ok', 'email_ok', 'origem', 'ativo', 'notas', 'criado_em'],
  G.map(p => [++numero, p.nome, p.nasc, p.genero, p.menor ? null : p.tel, p.email, `Rua Fictícia, ${40 + p.g * 2}${p.g % 5 === 0 ? `, ${1 + p.g % 4}.º Esq.` : ''}`, `${['4400', '4410', '4430'][p.g % 3]}-${String(101 + (p.g * 7) % 890).padStart(3, '0')}`,
    'Vila Nova de Gaia', p.menor ? 'Estudante' : p.idade >= 67 ? 'Reformado' : p.idade < 23 ? 'Estudante' : PROFISSOES[(p.g * 5) % PROFISSOES.length], 1 + (p.g * 4) % 9, p.medico, 1,
    1, data(p.desde), p.g % 23 === 9 ? 0 : 1, p.g % 29 === 13 ? 0 : 1, p.origem, p.inativo ? 0 : 1, p.inativo ? de(['Mudou de residência.', 'Pediu para não ser contactado.', 'Passou a ser seguido noutra clínica.']) : null,
    `${data(p.desde)} ${p2(9 + p.g % 9)}:${p2((p.g * 7) % 60)}:00`]));
  G.forEach((p, i) => { p.id = idsG[i]; });
  for (const enc of new Set(G.filter(p => p.enc != null).map(p => p.enc))) {
    run(`UPDATE pacientes SET agregado_id=?, responsavel_id=? WHERE id IN (${G.filter(p => p.enc === enc).map(p => p.id).join(',')})`, G[enc].id, G[enc].id);
  }
  // anamnese: preenchida em dois terços das fichas novas
  const comAnamnese = [...P, ...G].filter(p => p.i % 3 !== 2);
  inserir('anamnese', ['paciente_id', 'alergias', 'doencas', 'medicacao', 'fumador', 'hipertensao', 'diabetes', 'cardiaco', 'anticoagulantes', 'observacoes', 'atualizado_em'], comAnamnese.map(p => {
    const idoso = p.idade >= 62, hip = idoso && p.i % 2 === 0 ? 1 : 0, dia_ = idoso && p.i % 5 === 0 ? 1 : 0, card = idoso && p.i % 7 === 0 ? 1 : 0, anti = card;
    return [p.id, p.i % 8 === 1 ? 'Látex' : p.i % 9 === 4 ? 'Penicilina' : p.i % 11 === 6 ? 'Anti-inflamatórios (AINE)' : '',
      [hip && 'Hipertensão arterial', dia_ && 'Diabetes tipo 2', card && 'Arritmia', p.menor && p.i % 2 && 'Asma'].filter(Boolean).join(', '),
      [hip && 'Losartan 50 mg', dia_ && 'Metformina 850 mg', anti && 'Varfarina'].filter(Boolean).join(', '), p.menor ? 'Não' : p.i % 6 === 0 ? 'Sim' : 'Não', hip, dia_, card, anti,
      p.i % 10 === 3 ? 'Ansiedade nas consultas: explicar cada passo.' : anti ? 'Pedir INR antes de extrações.' : '', `${data(Math.min(-1, p.desde + 2))} 10:00:00`];
  }), false);
  const perguntas = all('SELECT id FROM anamnese_perguntas WHERE ativo=1 ORDER BY ordem, id').map(r => r.id);
  if (perguntas.length) inserir('anamnese_respostas', ['paciente_id', 'pergunta_id', 'valor'],
    comAnamnese.filter((p, k) => k < 18 || k % 2 === 0).flatMap(p => perguntas.map((q, k) => [p.id, q, p.idade >= 70 && k === (p.i % perguntas.length) ? 'sim' : 'não'])), false);

  // ---------- agenda: 12 semanas de histórico, hoje e os próximos 10 dias úteis ----------
  // todos os pacientes que podem ter consultas novas; ficam de fora os casos que o Comercial mostra tal como estão: o 22 (cheque-dentista a
  // caducar sem consulta marcada) e os 25 a 35 (revisões em atraso, falta sem remarcação, contactos do funil)
  const pool = [...antigos.filter(p => p.id <= 24).map(p => ({ id: p.id, medico: p.medico_id, entidade: p.entidade_id || 1, desde: -400, tel: p.telemovel, email: p.email,
    menor: p.data_nasc > `${anoHoje - 17}`, antigo: true })),
  ...P.map(p => ({ id: p.id, medico: p.medico, entidade: p.entidade, desde: p.desde, tel: p.menor && p.enc != null ? '9000003' + p2(p.enc + 1) : '9000003' + p2(p.i + 1),
    email: p.semEmail || p.menor ? null : semAcentos(p.nome.split(' ')[0]) + '@example.com', menor: p.menor, recente: p.recente, campanha: !p.recente && !p.menor && p.i % 5 !== 0 })),
  ...G.filter(p => !p.inativo).map(p => ({ id: p.id, medico: p.medico, entidade: 1, desde: p.desde, tel: p.menor ? p.telEnc || null : p.tel, email: p.email, menor: p.menor, recente: p.recente, gerado: true }))];
  const porId = new Map(pool.map(p => [p.id, p]));
  const ocup = new Map(); // 'm<médico>|<dia>' e 'g<gabinete>|<dia>' → [[início, fim] em minutos]
  const ocupar = (k, a, b) => { if (!ocup.has(k)) ocup.set(k, []); ocup.get(k).push([a, b]); };
  const choque = (k, a, b) => (ocup.get(k) || []).reduce((m, [x, y]) => (x < b && y > a ? Math.max(m, y) : m), 0);
  const noDia = new Map(), futuras = new Map(), ultimaAtiva = new Map();
  const marcar = (pid, dt) => { if (!noDia.has(dt)) noDia.set(dt, new Set()); noDia.get(dt).add(pid); };
  const min = t => Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
  const INATIVOS = [EST.Faltou, EST.Desmarcada, EST.Cancelada];
  const hojeIso = data(0);
  for (const m of all('SELECT paciente_id, medico_id, gabinete_id, inicio, fim, estado_id FROM marcacoes')) {
    const dt = m.inicio.slice(0, 10);
    ocupar(`m${m.medico_id}|${dt}`, min(m.inicio), min(m.fim)); if (m.gabinete_id) ocupar(`g${m.gabinete_id}|${dt}`, min(m.inicio), min(m.fim));
    marcar(m.paciente_id, dt);
    if (dt > hojeIso) futuras.set(m.paciente_id, (futuras.get(m.paciente_id) || 0) + 1);
    if (!INATIVOS.includes(m.estado_id) && m.inicio > (ultimaAtiva.get(m.paciente_id) || '')) ultimaAtiva.set(m.paciente_id, m.inicio);
  }
  // quem trabalha em que dias (1 = segunda … 6 = sábado, só de manhã) e em que gabinete; a higienista usa o gabinete 4 nos dias em que o Dr. Deodato não está
  const DIAS = { 1: [1, 2, 3, 4, 5], 2: [1, 2, 4, 6], 3: [2, 3, 5], 4: [1, 3, 5], 5: [2, 4, 6] }, GAB = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 4 };
  const ATOS = { // serviços de cada médico, com o peso de cada um
    1: [['C001', 3], ['C003', 3], ['R001', 3], ['R002', 3], ['R003', 1], ['X001', 2], ['C002', 1], ['D002', 1]],
    2: [['I001', 2], ['I002', 2], ['C001', 2], ['P001', 3], ['X002', 2], ['C003', 2]],
    3: [['O003', 7], ['O001', 2], ['O002', 1]],
    4: [['E001', 3], ['E002', 3], ['E003', 2], ['C003', 2], ['D002', 1]],
    5: [['H001', 6], ['H002', 2], ['PE01', 2], ['H003', 1]],
  };
  const escolher = lista => { let r = rnd() * lista.reduce((a, [, w]) => a + w, 0); for (const [c, w] of lista) if ((r -= w) < 0) return c; return lista[0][0]; };
  const DENTES = ['16', '15', '14', '24', '25', '26', '27', '36', '35', '34', '44', '45', '46', '47', '11', '21', '37', '17'];
  // (a ficha n.º 1 é a que os testes de usabilidade usam para faturar a partir dos tratamentos: fica com os atos que já tinha, sem histórico novo;
  //  pela mesma razão nenhum nome novo vem antes de "Anselmo" na ordem alfabética — os testes pegam nas primeiras fichas da lista)
  const novas = []; // marcações a criar
  const vistos = new Set(); // pacientes recentes que já tiveram a 1.ª consulta
  const uteis = []; // dias de trabalho: seis meses para trás … hoje … até ao 15.º dia útil (três semanas)
  for (let d = -182, depois = 0; depois < 15; d++) {
    const dt = dia(d), sem = dt.getDay();
    if (sem === 0 || feriados.has(isoL(dt))) continue;
    uteis.push(d); if (d > 0 && sem !== 6) depois++;
  }
  const amanha = uteis.find(d => d > 0);
  for (const d of uteis) {
    const dt = dia(d), iso = isoL(dt), sem = dt.getDay();
    for (const med of [1, 2, 3, 4, 5]) {
      if (!DIAS[med].includes(sem)) continue;
      if (bloqueios.some(b => (b.medico_id == null || b.medico_id === med) && b.inicio < iso + 'T23:59' && b.fim > iso + 'T00:00')) continue;
      const gab = GAB[med];
      for (const [abre, fecha, tarde] of sem === 6 ? [[540, 780, false]] : [[540, 780, false], [840, 1110, true]]) {
        for (let t = abre; t < fecha;) {
          // buracos: a manhã quase cheia, a tarde mais folgada; no histórico um pouco menos de tudo
          // (com 240 fichas, seis meses de agenda cheia davam dezenas de consultas a cada paciente — e todas por faturar: antes da última semana a agenda é mais leve)
          if (rnd() < (d < -7 ? (tarde ? 0.86 : 0.74) : d > 0 ? (tarde ? (d > 12 ? 0.6 : 0.4) : 0.1) : (tarde ? 0.34 : 0.12))) { t += 15 * (1 + int(3)); continue; }
          let cod = escolher(ATOS[med]);
          const cands = pool.filter(p => p.desde <= d && !(noDia.get(iso)?.has(p.id)) && !(p.menor && (med === 2 || med === 4))
            && (d <= 0 || (p.id !== 22 && (futuras.get(p.id) || 0) < 4)) && (p.medico === med || rnd() < 0.2));
          if (!cands.length) { t += 15; continue; }
          const p = de(cands);
          if (p.menor && med === 1) cod = 'OP01'; else if (p.menor && med === 5) cod = rnd() < 0.5 ? 'H002' : 'H003';
          const primeira = p.recente && !vistos.has(p.id);
          if (primeira && med !== 5 && med !== 3) cod = 'C001';
          const dur = Math.ceil(SV[cod].duracao_min / 15) * 15, fim = t + dur;
          if (fim > fecha) break;
          const livre = Math.max(choque(`m${med}|${iso}`, t, fim), choque(`g${gab}|${iso}`, t, fim));
          if (livre) { t = Math.ceil(livre / 15) * 15; continue; }
          let estado, atos = false, fecho = null;
          const r = rnd(), r2 = rnd(); // sempre dois sorteios por consulta: a sequência não depende da hora a que a base é criada
          if (d < 0) { estado = r < 0.055 ? EST.Faltou : r < 0.1 ? EST.Desmarcada : r < 0.115 ? EST.Cancelada : EST['Concluída']; atos = estado === EST['Concluída'] && r2 < 0.78 && p.id !== 1; }
          else if (d === 0) estado = fim <= agoraMin ? EST['Concluída'] : t <= agoraMin ? EST['Em consulta'] : t - agoraMin <= 25 ? EST.Presente : r < 0.5 ? EST.Confirmada : r < 0.75 ? EST.Marcada : EST['A Confirmar'];
          else estado = d === amanha ? (r < 0.8 ? EST.Confirmada : r < 0.9 ? EST.Marcada : EST['A Confirmar']) : r < 0.45 ? EST.Marcada : r < 0.8 ? EST.Confirmada : EST['A Confirmar'];
          // quando foi marcada. As campanhas contam quem marcou nos 30 dias seguintes: os destinatários da campanha que já existia (fichas 1 a 8;
          // só a 2 e a 5 marcaram depois dela) e os das duas campanhas novas (fichas novas mais antigas; uma em cada cinco marcou) têm as
          // outras consultas marcadas antes de a campanha sair
          const k1 = int(14), k2 = int(18), k3 = int(6);
          let criada = d > 0 ? -(1 + k1) : d - (2 + k2);
          if ([1, 3, 4, 6, 7, 8].includes(p.id)) criada = Math.min(criada, -(21 + k3));
          else if (p.campanha && d <= 0) criada = Math.min(d, -(77 + k3));
          novas.push({ p, med, gab, cod, d, iso, t, fim, estado, atos, fecho, primeira, dente: SV[cod].por_dente ? de(DENTES) : null, criada: `${data(Math.max(criada, p.desde))} ${p2(9 + int(9))}:${p2(int(60))}:00` });
          if (primeira) vistos.add(p.id);
          ocupar(`m${med}|${iso}`, t, fim); ocupar(`g${gab}|${iso}`, t, fim); marcar(p.id, iso);
          if (d > 0) futuras.set(p.id, (futuras.get(p.id) || 0) + 1);
          t = fim;
        }
      }
    }
  }
  // hoje: até seis consultas já terminadas ficam com o ato feito e por cobrar (o médico fechou, a receção ainda não cobrou) — é o que a
  // cobrança mostra; a faturação de demonstração (demo-faturacao.js) cobra depois quase todas e passa-as a Concluída
  novas.filter(m => m.d === 0 && m.estado === EST['Concluída'] && m.p.id !== 1).slice(0, 6).forEach(m => { m.atos = true; m.estado = EST['Em consulta']; m.fecho = `${m.iso} ${hm(m.fim)}`; });
  // faltas do último mês: só três ficam sem nova marcação (a lista "Hoje" do Comercial não deve encher-se de faltas)
  for (const m of novas) if (!INATIVOS.includes(m.estado)) { const k = `${m.iso}T${hm(m.t)}`; if (k > (ultimaAtiva.get(m.p.id) || '')) ultimaAtiva.set(m.p.id, k); }
  let semRemarcar = 0;
  for (const m of novas) if (m.estado === EST.Faltou && m.d >= -30 && !((ultimaAtiva.get(m.p.id) || '') > `${m.iso}T${hm(m.t)}`) && ++semRemarcar > 3) { m.estado = EST['Concluída']; m.atos = m.p.id !== 1; }
  const idsM = inserir('marcacoes', ['paciente_id', 'medico_id', 'gabinete_id', 'servico_id', 'inicio', 'fim', 'estado_id', 'primeira', 'criado_por', 'criado_em', 'fecho_clinico', 'notas'],
    novas.map(m => [m.p.id, m.med, m.gab, SV[m.cod].id, `${m.iso}T${hm(m.t)}`, `${m.iso}T${hm(m.fim)}`, m.estado, m.primeira ? 1 : 0, rececao, m.criada, m.fecho,
      m.estado === EST.Desmarcada ? de(['Avisou por telefone que não podia vir.', 'Desmarcou pela ligação da mensagem.', 'Pediu para passar para a semana seguinte.']) : null]));
  novas.forEach((m, i) => { m.id = idsM[i]; });

  // ---------- atos feitos (o histórico das fichas e das estatísticas), notas clínicas ----------
  const feitas = novas.filter(m => m.atos);
  const idsT = inserir('tratamentos', ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'faces', 'estado', 'data', 'preco', 'desconto_pct', 'marcacao_id', 'criado_em'], feitas.map(m => {
    const s = SV[m.cod];
    return [m.p.id, m.med, s.id, s.nome, m.dente, /^R00/.test(m.cod) ? ['O', 'OM', 'MOD'][Number(m.cod.slice(-1)) - 1] : null, 'realizado', m.iso, s.preco, m.p.entidade > 1 ? 10 : 0, m.id, `${m.iso} ${hm(m.fim)}:00`];
  }));
  feitas.forEach((m, i) => { m.tratamento = idsT[i]; });
  inserir('notas_clinicas', ['paciente_id', 'medico_id', 'user_id', 'data', 'texto', 'marcacao_id'], feitas.filter((m, i) => m.d < 0 && i % 3 === 0).map(m =>
    [m.p.id, m.med, null, `${m.iso} ${hm(m.fim)}`, de(NOTAS[m.cod[0]] || NOTAS.C), m.id]), false);

  // ---------- odontograma: condições e atos planeados em 18 fichas ----------
  const comOdonto = [2, 3, 4, 6, 8, 11, ...P.filter(p => !p.menor).slice(0, 12).map(p => p.id), ...G.filter(p => !p.menor && !p.inativo && p.g % 3 !== 1).slice(0, 60).map(p => p.id)];
  const conds = [], planeados = [];
  comOdonto.forEach((pid, k) => {
    const dentes = [...DENTES].sort(() => rnd() - 0.5), med = porId.get(pid)?.medico || 1, quando = data(-(20 + int(200)));
    conds.push([pid, dentes[0], 'restauracao', de(['O', 'OD', 'MO']), quando], [pid, dentes[1], 'carie', de(['O', 'M', 'D']), quando]);
    if (k % 2 === 0) conds.push([pid, dentes[2], 'ausente', null, quando]);
    if (k % 3 === 0) conds.push([pid, dentes[3], 'endodontia', null, quando], [pid, dentes[3], 'coroa', null, quando]);
    if (k % 5 === 1) conds.push([pid, dentes[4], 'implante', null, quando]);
    if (k % 4 === 3) conds.push([pid, dentes[5], 'fratura', null, quando]);
    const plano = (cod, dente, faces, m = med) => planeados.push([pid, m, SV[cod].id, SV[cod].nome, dente, faces, 'planeado', data(-int(15)), SV[cod].preco, porId.get(pid)?.entidade > 1 ? 10 : 0, null, `${data(-int(15))} 11:00:00`]);
    plano('R002', dentes[1], 'OM');
    if (k % 2 === 0) plano('I001', dentes[2], null, 2);
    if (k % 4 === 3) plano('P001', dentes[5], null, 2);
    if (k % 3 === 1) plano('H001', null, null, 5);
  });
  inserir('dentes_condicoes', ['paciente_id', 'dente', 'condicao', 'faces', 'data'], conds, false);
  inserir('tratamentos', ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'faces', 'estado', 'data', 'preco', 'desconto_pct', 'marcacao_id', 'criado_em'], planeados, false);

  // ---------- orçamentos, próteses, lista de espera ----------
  const A = n => P[n].id; // ficha nova pelo índice na lista
  const ORC = [[A(0), -70, 'aceite', [['P003', 1]]], [A(3), -45, 'aceite', [['I001', 1], ['I002', 1]]], [A(10), -18, 'aceite', [['O001', 1], ['O002', 1]]], [A(16), -33, 'recusado', [['P004', 4]]],
    [A(22), -6, 'aberto', [['E002', 1], ['P001', 1]]], [A(27), -2, 'aberto', [['B001', 1], ['H001', 1]]], [A(8), -52, 'aceite', [['R002', 2], ['H001', 1]]], [A(18), -27, 'recusado', [['I001', 2], ['I002', 2]]]];
  const idsO = inserir('orcamentos', ['paciente_id', 'medico_id', 'data', 'validade', 'estado', 'total'],
    ORC.map(([pid, n, estado, ls]) => [pid, porId.get(pid).medico === 5 ? 1 : porId.get(pid).medico, data(n), data(n + 90), estado, ls.reduce((a, [c, q]) => a + SV[c].preco * q, 0)]));
  run("UPDATE orcamentos SET numero='Rascunho ' || id WHERE numero IS NULL");
  inserir('orcamento_linhas', ['orcamento_id', 'servico_id', 'descricao', 'qtd', 'preco'], ORC.flatMap(([, , , ls], i) => ls.map(([c, q]) => [idsO[i], SV[c].id, SV[c].nome, q, SV[c].preco])), false);
  inserir('proteses', ['paciente_id', 'medico_id', 'laboratorio_id', 'tipo', 'descricao', 'dentes', 'cor', 'referencia', 'data_emissao', 'data_prevista', 'data_envio', 'data_rececao', 'data_entrega', 'fase', 'custo'], [
    [A(0), 2, 2, 'Prótese esquelética', 'Esquelética inferior, 4 dentes', '35 36 45 46', 'A3', 'PL-2291', data(-16), data(4), data(-15), null, null, 'em_prova', 320],
    [A(3), 2, 1, 'Coroa sobre implante', 'Coroa aparafusada em zircónia', '46', 'A2', 'LDN-0874', data(-12), data(-1), data(-11), data(-1), null, 'recebido', 210],
    [A(5), 2, 1, 'Prótese total', 'Prótese total superior acrílica', null, 'A3,5', 'LDN-0851', data(-40), data(-22), data(-39), data(-24), data(-21), 'entregue', 260],
    [A(14), 1, 2, 'Goteira', 'Goteira de relaxamento', null, null, null, data(-9), data(-2), null, null, null, 'pedido', 75],
    [A(19), 2, 2, 'Ponte', 'Ponte de 3 elementos metalocerâmica', '24 25 26', 'A3', 'PL-2304', data(-5), data(9), data(-4), null, null, 'enviado', 390],
  ], false);
  inserir('lista_espera', ['paciente_id', 'medico_id', 'servico_id', 'preferencia', 'notas', 'criado_em'], [
    [A(6), 2, SV.I001.id, 'Tardes, depois das 17h', 'Quer antecipar a cirurgia', `${data(-6)} 15:10:00`], [A(12), 5, SV.H001.id, 'Sábados', null, `${data(-3)} 10:40:00`],
    [A(20), 4, SV.E002.id, 'Qualquer hora', 'Com dores — ligar logo que haja vaga', `${data(-1)} 09:20:00`]], false);

  // ---------- stocks: mais produtos e três meses de movimentos (os três alertas da demonstração continuam a ser os mesmos) ----------
  const PROD = [['BROC', 'Brocas diamantadas sortidas (cx 10)', 'Rotatórios', 'cx', 2, 5, 14.5, 9], ['ANE-LID', 'Lidocaína 2% 1:80.000 (cx 50)', 'Anestésicos', 'cx', 2, 4, 29, 6],
    ['AGU', 'Agulhas curtas 30G (cx 100)', 'Descartáveis', 'cx', 2, 5, 8.9, 7], ['BAB', 'Babetes descartáveis (pac 500)', 'Descartáveis', 'pac', 1, 3, 12, 4],
    ['FLU', 'Verniz de flúor 10ml', 'Prevenção', 'un', 2, 4, 31, 5], ['SEL', 'Selante de fissuras seringa', 'Prevenção', 'un', 2, 5, 18, 6],
    ['BRK', 'Brackets metálicos (kit arcada)', 'Ortodontia', 'kit', 2, 6, 42, 8], ['IMP-41', 'Implante 4.1 x 10 mm', 'Implantologia', 'un', 2, 6, 145, 7]];
  const idsPr = inserir('produtos', ['codigo', 'nome', 'familia', 'unidade', 'stock_min', 'stock_ideal', 'preco_custo', 'fornecedor'], PROD.map(p => [...p.slice(0, 7), de(['Dentalmédica Fictícia, Lda.', 'Gaia Dental (exemplo)'])]));
  const mov = [];
  PROD.forEach((p, i) => { // entrada há três meses, consumo semanal, reposição a meio: ficam todos acima do ideal
    const lote = 'L' + (2500 + i), val = data(300 + i * 40);
    mov.push([idsPr[i], 1, 'entrada', p[7], lote, val, data(-85), 'Encomenda', rececao], [idsPr[i], 1, 'entrada', 4, lote, val, data(-38), 'Reposição', rececao]);
    for (const n of [-70, -49, -28, -9]) mov.push([idsPr[i], 1, 'saida', 1, lote, val, data(n), 'Consumo em consulta', rececao]);
  });
  for (let i = 1; i <= 9; i++) { // os nove produtos iniciais: um lote antigo que entretanto se gastou (as existências de hoje não mudam)
    const lote = 'L' + (2300 + i), val = data(120);
    mov.push([i, 1, 'entrada', 6, lote, val, data(-88), 'Encomenda', rececao]);
    for (const [n, q] of [[-74, 2], [-51, 2], [-30, 1], [-12, 1]]) mov.push([i, 1, 'saida', q, lote, val, data(n), 'Consumo em consulta', rececao]);
  }
  inserir('movimentos_stock', ['produto_id', 'armazem_id', 'tipo', 'qtd', 'lote', 'validade', 'data', 'motivo', 'user_id'], mov, false);

  // ---------- Comercial: mais contactos no funil (a maioria já fechados), duas campanhas antigas ----------
  const CONSENT = 'Autorizou ser contactado pela clínica por telefone, SMS e e-mail (marcações, lembretes e informações).';
  const primeiraDe = pid => novas.find(m => m.p.id === pid && m.primeira);
  // [nome, origem, interesse, estado, criado (dias), motivo de perda | índice da ficha nova que nasceu deste contacto, interações [[dias, tipo, texto, resultado, entrada]]]
  const CT = [
    ['Florbela Cangalhas', 'Instagram', 'Branqueamento', 'compareceu', -82, 31, [[-81, 'chamada', 'Pediu preços e marcou avaliação.', 'Atendeu', 0]]],
    ['Gualter Pinhanços', 'Google', 'Dor de dentes', 'compareceu', -77, 32, [[-77, 'chamada', 'Ligou com dores; marcada urgência.', 'Atendeu', 1]]],
    ['Jerónima Tavira', 'Recomendação de paciente', 'Prótese removível', 'compareceu', -62, 35, [[-61, 'chamada', 'Recomendada por uma paciente. Marcada avaliação.', 'Atendeu', 0]]],
    ['Marcelina Outeiro', 'Site', 'Higiene oral', 'compareceu', -52, 37, [[-52, 'email', 'Pedido de marcação pelo formulário do site.', null, 1], [-51, 'chamada', 'Marcada higiene.', 'Atendeu', 0]]],
    ['Ofélia Rebordão', 'Facebook', 'Implantes', 'compareceu', -42, 39, [[-41, 'chamada', 'Explicado o plano de tratamento por telefone.', 'Atendeu', 0]]],
    ['Teotónio Marvão', 'Telefone', 'Extração', 'compareceu', -22, 43, [[-22, 'chamada', 'Marcou consulta de avaliação.', 'Atendeu', 1]]],
    ['Úrsula Gaifém', 'Instagram', 'Alinhadores invisíveis', 'agendado', -16, 44, [[-15, 'sms', 'Respondeu à mensagem; ficou marcada.', null, 1]]],
    ['Anatólio Varziela', 'Google', 'Implante unitário', 'perdido', -74, 'Preço', [[-73, 'chamada', 'Pediu orçamento por telefone.', 'Atendeu', 1], [-66, 'chamada', 'Achou caro.', 'Sem interesse', 0]]],
    ['Bernardina Coxo', 'Site', 'Aparelho fixo', 'perdido', -58, 'Não atende', [[-57, 'chamada', null, 'Não atendeu', 0], [-55, 'chamada', null, 'Não atendeu', 0]]],
    ['Celestino Abrantes-Sá', 'Facebook', 'Branqueamento', 'perdido', -47, 'Foi a outra clínica', [[-46, 'chamada', 'Já tinha marcado noutro sítio.', 'Atendeu', 0]]],
    ['Deolinda Parracho', 'Instagram', 'Facetas', 'perdido', -31, 'Preço', [[-30, 'email', 'Enviado o preço das facetas.', null, 0], [-24, 'chamada', 'Vai pensar; não quer que voltemos a ligar.', 'Sem interesse', 0]]],
    ['Eleutério Sarzedas', 'Telefone', 'Prótese total', 'contactado', -8, null, [[-8, 'chamada', 'Ligou a pedir informações para a mãe.', 'Atendeu', 1]], 2, 'Ligar para marcar a avaliação da mãe'],
    ['Filomena Regadas', 'Recomendação de paciente', 'Ortodontia para o filho', 'contactado', -4, null, [[-4, 'presencial', 'Passou na clínica; levou o folheto.', null, 1]], 5, 'Ligar quando sair o horário da escola'],
    ['Gaudêncio Pião', 'Google', 'Coroa partida', 'novo', -1, null, []],
  ];
  let telC = 0;
  const idsC = inserir('contactos', ['nome', 'telemovel', 'email', 'origem', 'interesse', 'responsavel_id', 'proxima_data', 'proxima_acao', 'consent_data', 'consent_texto', 'estado', 'perdido_motivo', 'paciente_id', 'marcacao_id', 'criado_por', 'criado_em'],
    CT.map(([nome, origem, interesse, estado, n, x, , prox, acao]) => {
      const pid = typeof x === 'number' ? A(x) : null, m = pid && (primeiraDe(pid) || novas.find(k => k.p.id === pid));
      return [nome, pid ? '9000003' + p2(x + 1) : '9000004' + p2(++telC), semAcentos(nome).slice(0, 12) + '@example.com', origem, interesse, rececao, prox != null ? data(prox) : null, acao || null,
        estado !== 'perdido' ? data(n) : null, estado !== 'perdido' ? CONSENT : null, pid && !m ? 'contactado' : estado, typeof x === 'string' ? x : null, pid, m ? m.id : null, rececao, `${data(n)} ${p2(9 + int(8))}:${p2(int(60))}:00`];
    }));
  inserir('interacoes', ['contacto_id', 'paciente_id', 'tipo', 'direcao', 'texto', 'resultado', 'user_id', 'data'],
    CT.flatMap(([, , , , , x, ints], i) => ints.map(([n, tipo, texto, res, entrada]) => [idsC[i], typeof x === 'number' ? A(x) : null, tipo, entrada ? 'entrada' : 'saida', texto, res, rececao, `${data(n)} ${p2(10 + int(7))}:${p2(int(60))}:00`])), false);

  const modelo = all("SELECT id FROM sms_modelos WHERE nome='Revisão anual'")[0]?.id || null;
  const alvo = pool.filter(p => !p.antigo && !p.recente && !p.menor); // as fichas novas mais antigas, adultos
  const CAMP = [['Higiene oral: lembrete semestral', -48, 'sms', { publico: 'pacientes', sem_consulta_meses: 6 }, alvo.filter(p => p.tel).slice(0, 18)],
    ['Alinhadores invisíveis: sessão de esclarecimento', -76, 'email', { publico: 'pacientes', idade_de: 18, idade_ate: 45 }, alvo.filter(p => p.email).slice(4, 20)]];
  const idsK = inserir('campanhas', ['nome', 'segmento', 'modelo_id', 'canais', 'excluidos', 'user_id', 'criado_em'], CAMP.map(([nome, n, canal, seg], i) => [nome, JSON.stringify(seg), modelo, canal, 1 + i, rececao, `${data(n)} 09:${p2(20 + i * 15)}:00`]));
  const dest = [], sms = [];
  CAMP.forEach(([nome, n, canal, , lista], i) => lista.forEach((p, k) => {
    const destino = canal === 'sms' ? p.tel : p.email, estado = k === 5 ? 'erro' : 'enviado';
    if (!destino) return;
    dest.push([idsK[i], p.id, canal, destino, estado]);
    sms.push([p.id, destino, canal === 'sms' ? 'Olá! Está na altura da sua higiene oral semestral. Ligue-nos para marcar. Para não receber mais: https://clinica.example/c/…'
      : `${nome}\n\nVenha conhecer os alinhadores invisíveis numa sessão sem compromisso.`, `${data(n)} 09:${p2(20 + i * 15)}:00`, estado, rececao, canal, estado === 'erro' ? (canal === 'sms' ? 'Número inválido' : 'Caixa de correio cheia') : null, null, 'campanha', 0, null]);
  }));
  inserir('campanha_destinatarios', ['campanha_id', 'paciente_id', 'canal', 'destino', 'estado'], dest, false);

  // ---------- mensagens: confirmações, lembretes, faltas e pós-consulta das últimas semanas; uma falhada e uma a tentar de novo ----------
  novas.filter(m => m.d >= -92 && m.d <= 0 && m.p.tel).forEach((m, i) => {
    if (i % 53 === 8 && m.d < -1) sms.push([m.p.id, m.p.tel, TEXTO_SMS.lembrete, `${data(m.d - 1)} 10:00:00`, 'erro', null, 'sms', de(['Número inválido', 'Sem resposta do fornecedor', 'Telemóvel desligado há vários dias']), m.id, 'lembrete', 3, null]);
    else if (i % 4 === 0) sms.push([m.p.id, m.p.tel, TEXTO_SMS.lembrete, `${data(m.d - 1)} 10:00:00`, 'enviado', null, 'sms', null, m.id, 'lembrete', i % 44 === 12 ? 1 + (i % 2) : 0, null]);
    else if (i % 9 === 1) sms.push([m.p.id, m.p.tel, TEXTO_SMS.confirmacao, m.criada, 'enviado', rececao, 'sms', null, m.id, 'confirmacao', 0, null]);
    if (m.estado === EST.Faltou) sms.push([m.p.id, m.p.tel, TEXTO_SMS.falta, `${m.iso} 19:00:00`, 'enviado', null, 'sms', null, m.id, 'falta', 0, null]);
    else if (m.atos && m.d < 0 && i % 11 === 2 && m.p.email) sms.push([m.p.id, m.p.email, 'Como correu a sua consulta?\n\n' + TEXTO_SMS.posconsulta, `${data(m.d + 1)} 09:30:00`, 'enviado', null, 'email', null, m.id, 'posconsulta', 0, null]);
  });
  const seguinte = novas.filter(m => m.d === amanha && m.p.tel);
  if (seguinte[0]) sms.push([seguinte[0].p.id, seguinte[0].p.tel, TEXTO_SMS.lembrete, `${data(0)} 08:05:00`, 'erro', null, 'sms', 'Saldo de SMS insuficiente', seguinte[0].id, 'lembrete', 3, null]);
  if (seguinte[1]) sms.push([seguinte[1].p.id, seguinte[1].p.tel, TEXTO_SMS.lembrete, `${data(0)} 08:05:00`, 'erro', null, 'sms', 'Sem resposta do fornecedor', seguinte[1].id, 'lembrete', 1, `${data(1)} 08:00:00`]);
  // ---------- mensagens que trabalham sozinhas (automacoes.js): avaliações, chamadas de retorno e uma vaga avisada à lista de espera ----------
  {
    const resumo = t => require('node:crypto').createHash('sha256').update(t).digest('hex'); // as ligações de demonstração não se abrem: fica só o resumo, como nas verdadeiras
    // avaliações das últimas semanas: quase todas boas, duas com reparos (o comentário fica só para a clínica), três sem resposta
    const COMENT = { 1: ['Remarcaram-me a consulta duas vezes na mesma semana.'], 2: ['Esperei quase 40 minutos depois da hora marcada e ninguém avisou.', 'Achei a higiene feita à pressa.'],
      3: ['O tratamento correu bem, mas não percebi bem o orçamento que me deram no fim.', 'Correu bem, mas é difícil estacionar e cheguei atrasado.', 'A anestesia demorou a passar. De resto, tudo bem.'],
      4: ['Muito atenciosos. Só a sala de espera é pequena.', 'Gostei da explicação do tratamento, passo a passo.', null, 'Consulta à hora marcada.', null, null],
      5: ['Excelente atendimento, da receção ao gabinete.', null, 'A doutora explicou tudo com calma. Recomendo.', null, 'O meu filho perdeu o medo do dentista.', null, 'Não senti dor nenhuma.', null, null, 'Fui atendido à hora e saí sem dores.', null, null] };
    const NOTAS_D = Array.from({ length: 64 }, (_, k) => [5, 5, 4, 5, null, 5, 3, 5, 4, 5, null, 5, 2, 5, 4, 5, 5, null, 4, 5, 5, 4, 5, 1, 5, 4, 5, 3, 5, 5, null, 4][k % 32]);
    const jaPediu = new Set(), aval = [];
    for (const m of novas.filter(m => m.estado === EST['Concluída'] && m.d <= -1 && m.d >= -125 && m.p.email && !m.p.menor).reverse().filter((m, k) => k % 3 === 0 || m.d >= -3)) {
      if (jaPediu.has(m.p.id) || aval.length >= NOTAS_D.length) continue;
      jaPediu.add(m.p.id);
      const nota = NOTAS_D[aval.length], pedido = `${m.iso}T${hm(Math.min(m.fim + 120, 1200))}`;
      aval.push([m.p.id, m.id, m.med, resumo('demo-avaliacao-' + m.id), pedido, nota, nota ? COMENT[nota][aval.length % COMENT[nota].length] : null, nota ? `${data(Math.min(0, m.d + 1))}T${p2(8 + aval.length % 12)}:${p2((7 + aval.length * 2) % 60)}` : null]);
      sms.push([m.p.id, m.p.email, 'Como correu a sua consulta?\n\nOlá, obrigado pela sua visita à clínica.\nComo correu a consulta? Demora 10 segundos: https://clinica.example/r/a…', pedido.replace('T', ' ') + ':00', 'enviado', null, 'email', null, m.id, 'avaliacao', 0, null]);
    }
    inserir('avaliacoes', ['paciente_id', 'marcacao_id', 'medico_id', 'token', 'pedido_em', 'nota', 'comentario', 'respondeu_em'], aval, false);
    // chamadas de retorno: nove fichas antigas que não vêm há 7 a 11 meses e não têm consulta marcada. Sete já vão a meio da sequência
    // (três à espera do SMS, duas à espera do telefonema, duas na lista «Hoje» do Comercial); as outras duas são as que o ensaio conta.
    inserir('marcacoes', ['paciente_id', 'medico_id', 'gabinete_id', 'servico_id', 'inicio', 'fim', 'estado_id', 'primeira', 'criado_por', 'criado_em'],
      R.map(p => [p.id, p.med, GAB[p.med], SV[p.med === 5 ? 'H001' : 'C001'].id, `${data(p.ultima)}T11:00`, `${data(p.ultima)}T11:30`, EST['Concluída'], 0, rececao, `${data(p.ultima - 12)} 10:00:00`]), false);
    const PASSOS = [[-3, null, null], [-5, null, null], [-6, null, null], [-12, -5, null], [-13, -6, null], [-19, -12, -4], [-21, -14, -6]]; // dias: entrada (e-mail), SMS, lista de telefonemas
    const T = n => (n == null ? null : `${data(n)}T10:05`);
    const TXT_RET = 'já passaram 7 meses desde a sua última consulta na clínica.';
    inserir('retornos', ['paciente_id', 'ref', 'iniciado_em', 'email_em', 'sms_em', 'telefone_em'], R.slice(0, PASSOS.length).map((p, i) => {
      const [ini, s0, t] = PASSOS[i], s = p.email ? s0 : ini; // sem e-mail: começa logo no SMS
      const ola = `Olá ${p.nome.split(' ')[0]}, `;
      if (p.email) sms.push([p.id, p.email, `Está na altura da sua consulta de rotina\n\n${ola}${TXT_RET} Para marcar, ligue-nos ou responda a este e-mail.`, `${data(ini)} 10:05:00`, 'enviado', null, 'email', null, null, 'retorno', 0, null]);
      if (s != null) sms.push([p.id, p.tel, `${ola}${TXT_RET} Para marcar a consulta de rotina ligue-nos. Sair: https://clinica.example/c/…`, `${data(s)} 10:05:00`, 'enviado', null, 'sms', null, null, 'retorno', 0, null]);
      return [p.id, data(p.ultima), T(ini), p.email ? T(ini) : null, T(s), T(t)];
    }), false);
    // lista de espera: mais duas pessoas para um médico com uma tarde livre no próximo dia útil, e essa vaga já avisada (ninguém aceitou ainda)
    let vaga = null;
    for (const med of [1, 2, 5, 3, 4]) {
      const k = `m${med}|${data(amanha)}`;
      if (!DIAS[med].includes(dia(amanha).getDay())) continue; // não trabalha nesse dia
      const [de0, ate0] = dia(amanha).getDay() === 6 ? [600, 750] : [900, 1050]; // ao sábado só há manhã
      for (let t = de0; t <= ate0 && !vaga; t += 15) if (!choque(k, t, t + 30)) vaga = { med, t };
      if (vaga) break;
    }
    if (vaga) {
      const naLista = new Set([5, A(6), A(12), A(20)]);
      const quem = pool.filter(p => !p.antigo && !p.menor && p.tel && !naLista.has(p.id) && !noDia.get(data(amanha))?.has(p.id)).slice(-2);
      inserir('lista_espera', ['paciente_id', 'medico_id', 'servico_id', 'preferencia', 'notas', 'criado_em'], quem.map((p, i) => [p.id, vaga.med, SV.C001.id, i ? (vaga.t < 780 ? 'Manhãs' : 'Tardes') : null, i ? null : 'Pode vir em qualquer dia, com um dia de aviso', `${data(-4 + i)} 11:${p2(15 + i * 20)}:00`]), false);
      const [aviso] = inserir('vaga_avisos', ['medico_id', 'inicio', 'fim', 'criado_por', 'criado_em'], [[vaga.med, `${data(amanha)}T${hm(vaga.t)}`, `${data(amanha)}T${hm(vaga.t + 30)}`, rececao, `${data(0)}T09:12`]]);
      inserir('vaga_convites', ['aviso_id', 'paciente_id', 'token', 'enviado_em'], quem.map(p => [aviso, p.id, resumo('demo-vaga-' + p.id), `${data(0)}T09:12`]), false);
      for (const p of quem) sms.push([p.id, p.tel, `Olá, abriu uma vaga na clínica: ${data(amanha).split('-').reverse().join('/')} às ${hm(vaga.t)}. Se a quiser, peça-a aqui (a clínica confirma por ordem de pedido): https://clinica.example/r/v…`, `${data(0)} 09:12:00`, 'enviado', rececao, 'sms', null, null, 'vaga', 0, null]);
    }
  }
  require('./demo-volume')({ run, all, inserir, data, dia, rnd, int, de, SV, EST, P, G, pool, novas, sms, rececao, amanha, hm, p2, feriados, semAcentos, noDia, choque, DIAS, GAB }); // orçamentos, próteses, stocks, funil, campanhas, cheques, registos…
  sms.sort((a, b) => a[3].localeCompare(b[3])); // o histórico lista do mais recente para o mais antigo pela ordem de registo
  inserir('sms_historico', ['paciente_id', 'telefone', 'texto', 'data', 'estado', 'user_id', 'canal', 'erro', 'marcacao_id', 'origem', 'reenvios', 'proxima_em'], sms, false);

  // ---------- receção: horas do percurso de hoje, notas clínicas, tarefas da equipa ----------
  // quem está na clínica agora: chegou há uns minutos (a sala de espera mostra há quanto tempo espera); quem está em gabinete entrou há um quarto de hora
  const noEstado = n => `estado_id=${EST[n]} AND inicio >= '${data(0)}' AND inicio < '${data(0)}U'`;
  run(`UPDATE marcacoes SET chegou_em=substr(agora(((-4 - (id % 4) * 6) || ' minutes')::interval),1,16) WHERE ${noEstado('Presente')}`);
  run(`UPDATE marcacoes SET chegou_em=substr(agora('-31 minutes'),1,16), gabinete_em=substr(agora(((-12 - (id % 3) * 5) || ' minutes')::interval),1,16) WHERE ${noEstado('Em consulta')}`);
  // dois pacientes atendidos no último dia de trabalho que saíram sem nova marcação (um deles com um orçamento aceite por começar): é o que a
  // receção encontra em "Ontem ficou por fazer". São fichas novas, para não mexer nas listas que os outros pacientes alimentam.
  const diaAnterior = all(`SELECT substr(MAX(inicio),1,10) d FROM marcacoes WHERE inicio < '${data(0)}' AND estado_id IN (${EST['Concluída']}, ${EST.Faturada})`)[0]?.d || data(-1);
  inserir('marcacoes', ['paciente_id', 'medico_id', 'gabinete_id', 'servico_id', 'inicio', 'fim', 'estado_id', 'criado_por', 'criado_em', 'sem_cobranca'], [
    [ez, 2, 2, SV.C001.id, `${diaAnterior}T18:35`, `${diaAnterior}T18:55`, EST['Concluída'], rececao, `${data(-9)} 11:00:00`, 'controlo'],
    [pe, 1, 1, SV.C001.id, `${diaAnterior}T18:35`, `${diaAnterior}T18:55`, EST['Concluída'], rececao, `${data(-9)} 11:05:00`, 'controlo']], false);
  const [orc] = inserir('orcamentos', ['paciente_id', 'medico_id', 'data', 'validade', 'estado', 'total'], [[ez, 2, data(-6), data(84), 'aceite', SV.P001.preco]]);
  run("UPDATE orcamentos SET numero='Rascunho ' || id WHERE id=?", orc);
  inserir('orcamento_linhas', ['orcamento_id', 'servico_id', 'descricao', 'qtd', 'preco'], [[orc, SV.P001.id, SV.P001.nome, 1, SV.P001.preco]], false);
  inserir('tratamentos', ['paciente_id', 'medico_id', 'servico_id', 'descricao', 'dente', 'estado', 'data', 'preco', 'orcamento_id'], [[ez, 2, SV.P001.id, SV.P001.nome, '26', 'planeado', data(-6), SV.P001.preco, orc]], false);
  // notas clínicas: quase todas as consultas concluídas têm a sua; ficam sem nota duas do último dia de trabalho e uma em cada dúzia das antigas
  const vespera = all(`SELECT substr(MAX(inicio),1,10) d FROM marcacoes WHERE inicio < '${data(0)}' AND estado_id IN (${EST['Concluída']}, ${EST.Faturada})`)[0]?.d || data(-1);
  const semNota = all(`SELECT m.id FROM marcacoes m WHERE m.inicio >= '${vespera}' AND m.inicio < '${vespera}U' AND m.estado_id IN (${EST['Concluída']}, ${EST.Faturada}) AND m.paciente_id <> 1
    AND NOT EXISTS (SELECT 1 FROM notas_clinicas n WHERE n.marcacao_id=m.id) ORDER BY m.id LIMIT 2`).map(r => r.id);
  run(`INSERT INTO notas_clinicas (paciente_id, medico_id, data, texto, marcacao_id)
    SELECT m.paciente_id, m.medico_id, replace(m.fim, 'T', ' '), (ARRAY['Consulta sem intercorrências. Indicações de higiene reforçadas.', 'Tratamento feito conforme o plano. Volta para controlo.',
      'Paciente colaborante. Sem queixas no fim da consulta.', 'Feito o previsto para hoje. Explicados os cuidados para os próximos dias.'])[1 + m.id % 4], m.id
    FROM marcacoes m WHERE m.estado_id IN (${EST['Concluída']}, ${EST.Faturada}) AND m.inicio < '${data(0)}U' AND m.id NOT IN (${semNota.join(',') || 0})
      AND (m.inicio >= '${vespera}' OR m.id % 12 <> 5)
      AND NOT EXISTS (SELECT 1 FROM notas_clinicas n WHERE n.marcacao_id=m.id OR (n.paciente_id=m.paciente_id AND substr(n.data,1,10)=substr(m.inicio,1,10)))`);
  // tarefas da equipa: uma atrasada para a receção, uma para a médica, uma para todos e uma já feita
  const quem = Object.fromEntries(all("SELECT id, login FROM users WHERE login IN ('rececao', 'ana')").map(u => [u.login, u.id]));
  inserir('tarefas', ['texto', 'para_user_id', 'para_perfil', 'limite', 'paciente_id', 'criado_por', 'criado_em', 'feita_em', 'feita_por'], [
    ['Ligar a confirmar a hora da prova da prótese', null, 'rececao', data(-1), P[4].id, quem.ana || null, `${data(-2)} 17:40:00`, null, null],
    ['Pedir ao laboratório o orçamento da goteira', null, 'rececao', data(1), P[10].id, quem.ana || null, `${data(-1)} 12:15:00`, null, null],
    ['Ver a radiografia que a paciente trouxe de fora', quem.ana || null, quem.ana ? null : 'medico', data(0), P[6].id, rececao, `${data(-1)} 16:05:00`, null, null],
    ['Encomendar luvas de nitrilo M (só resta uma caixa)', null, null, null, null, rececao, `${data(-1)} 09:30:00`, null, null],
    ['Enviar a declaração de presença por e-mail', null, 'rececao', data(-2), P[12].id, rececao, `${data(-3)} 10:20:00`, `${data(-2)} 11:05`, rececao],
  ], false);

  require('./demo-entidades')({ run, all, inserir, data, rececao, feriados }); // convenções, autorizações, qualidade e encomendas (frente ENTIDADES)
  require('./demo-clinico')({ run, all }); // registo clínico: implantes com lote, periodontogramas, imagens, alternativas
  // a faturação de demonstração fica por fazer: demo-faturacao.js emite-a pelo núcleo fiscal depois de db.js carregar (só com esta marca)
  run("INSERT INTO config VALUES ('demo_faturacao', 'pendente') ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor");
  // ronda 5: uma das pessoas avisadas da vaga já a pediu (Início › Vagas por validar) e o administrador já aceitou algumas avaliações
  run("UPDATE vaga_convites SET pedido_estado='pendente', pedido_ordem=1, pedido_em=? WHERE id=(SELECT MIN(id) FROM vaga_convites)", `${data(0)}T09:40`);
  run("UPDATE avaliacoes SET estado='aceite', revisto_por=1, revisto_em=? WHERE nota IS NOT NULL AND id % 3 <> 0", `${data(0)}T08:50`);
  // … foi revendo ao longo das semanas (as mais antigas não foram todas revistas hoje), arquivou algumas (as que não quer contar na média)
  // e registou à mão as que chegaram por telefone, ao balcão e pelo Google
  run("UPDATE avaliacoes SET revisto_em = substr(respondeu_em, 1, 10) || 'T18:' || lpad((id * 7 % 60)::text, 2, '0') WHERE estado='aceite' AND substr(respondeu_em, 1, 10) < ?", data(-2));
  run("UPDATE avaliacoes SET estado='arquivada', revisto_por=1, revisto_em = substr(respondeu_em, 1, 10) || 'T18:30' WHERE nota IS NOT NULL AND id % 9 = 4 AND substr(respondeu_em, 1, 10) < ?", data(-1));
  const aMao = pool.filter(p => p.gerado && !p.menor && p.id % 11 === 3).slice(0, 7);
  inserir('avaliacoes', ['paciente_id', 'medico_id', 'token', 'pedido_em', 'respondeu_em', 'nota', 'comentario', 'estado', 'revisto_por', 'revisto_em', 'origem', 'registado_por'], [
    [5, 'google', 'Equipa muito atenciosa, recomendo a toda a gente.', -3], [5, 'telefone', 'Ligou a agradecer: a prótese ficou perfeita.', -6], [4, 'presencial', 'Disse ao balcão que gostou, só achou a sala de espera fria.', -9],
    [5, 'google', 'Clínica moderna e pontual.', -15], [2, 'telefone', 'Queixou-se de ter esperado pela chamada de confirmação.', -22], [5, 'presencial', null, -31], [4, 'outro', 'Deixou um cartão de agradecimento à Dra. Anacleta.', -44],
  ].slice(0, aMao.length).map(([nota, origem, txt, n], k) => { const q = `${data(n)}T${p2(10 + k)}:${p2(k * 9 % 60)}`; return [aMao[k].id, 1 + k % 5, require('node:crypto').createHash('sha256').update('demo-avaliacao-mao-' + k).digest('hex'), q, q, nota, txt, 'aceite', 1, q, origem, 1]; }), false);
};
