'use strict';
// =====================================================================================================================================
// Documentos para assinar: consentimentos informados, RGPD, autorização de imagem, anamnese preenchida pelo paciente e aceitação de
// orçamentos. As regras, todas aqui:
// - O documento nasce "pendente" já com o texto final (o modelo preenchido com o nome do paciente, a data, o médico e o tratamento): o que o
//   paciente lê é o que fica guardado. Assina-se na clínica (ecrã de página inteira, num tablet) ou na Área do paciente (via "portal").
// - Assinado, recusado ou anulado, NÃO se altera nem se apaga: nem pela interface, nem por SQL direto (trigger consent_docs_imutavel).
//   Passa só a anulação (com motivo, só administradores) e a validação de uma anamnese. Um pedido ainda por assinar pode retirar-se.
// - Ao assinar guarda-se: o texto, a imagem da assinatura (PNG pequeno), quem assinou (e o encarregado, nos menores), a data e hora, o
//   utilizador da sessão (ou o endereço, na Área do paciente) e um resumo SHA-256 de tudo isto. É uma assinatura manuscrita digitalizada,
//   não uma assinatura eletrónica qualificada, e o próprio documento di-lo.
// - O médico só chega aos documentos dos seus pacientes (regra central do server.js: DONO.consentimentos + paciente_id do pedido).
// - A Área do paciente só vê os documentos da pessoa do pedido (a conta ou um dependente dela): um id alheio dá 404.
// - A anamnese preenchida pelo paciente não muda a ficha: fica "por validar" até alguém da clínica a aceitar.
// - O orçamento aceite com assinatura guarda a versão exata aceite; se o orçamento mudou entretanto, a assinatura é recusada.
// =====================================================================================================================================
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const D = require('./db');
const COM = require('./comunicacao');
const ANAMNESE = require('./anamnese');
const { all, get, run, tx } = D;

let S; // costuras do server.js: orcamentoCompleto, aceitarOrcamento, TABLES
const erro = (status, msg, codigo) => Object.assign(new Error(msg), { status }, codigo && { codigo });
const TIPOS_MODELO = { consentimento: 'Consentimento informado', rgpd: 'RGPD / tratamento de dados', imagem: 'Autorização de imagem', outro: 'Outro' };
const TIPOS = { ...TIPOS_MODELO, anamnese: 'Anamnese', orcamento: 'Aceitação de orçamento' };
const ASSIN_MAX = 200 * 1024, ASSIN_MIN = 120, ASSIN_LADO = [40, 2400]; // bytes e píxeis da imagem da assinatura
const NOTA_ASSINATURA = 'Assinatura manuscrita digitalizada, recolhida num ecrã. Não é uma assinatura eletrónica qualificada.';
const p2 = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const dataPt = iso => String(iso || '').slice(0, 10).split('-').reverse().join('/');
const euros = v => (Number(v) || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' €';
const limpo = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const linha = (v, max) => limpo(v, max).replace(/\s+/g, ' ');
const gere = u => ['admin', 'rececao'].includes(u.perfil);
function idadeDe(dn) {
  if (!dn) return null;
  const h = hoje(), a = Number(h.slice(0, 4)) - Number(String(dn).slice(0, 4));
  return h.slice(5) < String(dn).slice(5, 10) ? a - 1 : a;
}

// ---------- modelos de fábrica (pt-PT). São textos genéricos: a clínica tem de os rever antes de os usar. ----------
const REVER = 'Modelo genérico, a rever pela clínica antes de ser usado.';
const CABECA = `Paciente: {paciente}\nData: {data}\nMédico dentista: {medico}\nTratamento proposto: {tratamento}`;
const DECLARACOES = `# Declaração do profissional de saúde
Confirmo que expliquei ao utente, ou ao seu representante legal, de forma adequada e compreensível, o ato proposto, os benefícios, os riscos e as alternativas, e que respondi a todas as perguntas que me foram feitas.

# Declaração do utente
Declaro que compreendi a explicação que me foi dada, que tive oportunidade de fazer perguntas e que as respostas me esclareceram. Sei que posso recusar ou revogar este consentimento a qualquer momento, antes do ato, sem prejuízo dos cuidados que me são prestados.
Autorizo a realização do ato indicado, bem como dos procedimentos que se revelem necessários no decurso do mesmo, no meu próprio interesse.

No caso de menores ou de adultos sem capacidade para consentir, assina o representante legal.`;
const consentimento = (o) => `${CABECA}

# O que é
${o.que}

# Benefícios esperados
${o.beneficios}

# Riscos e complicações possíveis
${o.riscos}

# Alternativas
${o.alternativas}

# Cuidados depois do ato
${o.cuidados}

${DECLARACOES}`;
// [chave, título, tipo, assina também o profissional, texto, tratamentos a que se associa de início (pelo nome)]
const MODELOS_BASE = [
  ['cirurgia', 'Consentimento informado — ato cirúrgico', 'consentimento', 1, consentimento({
    que: 'Vai ser realizado um ato de cirurgia oral, sob anestesia local, descrito acima em «Tratamento proposto». O médico dentista explicou em que consiste, quanto tempo demora e o que é normal sentir durante e depois.',
    beneficios: 'Tratar ou prevenir a doença, aliviar a dor ou a infeção e criar condições para os tratamentos seguintes.',
    riscos: 'Como em qualquer cirurgia, podem ocorrer: dor, inchaço e nódoas negras nos dias seguintes; hemorragia; infeção; dificuldade em abrir a boca; reação à anestesia ou a medicamentos; lesão de dentes ou restaurações vizinhos; alteração temporária (raramente permanente) da sensibilidade do lábio, do queixo ou da língua; comunicação com o seio maxilar; necessidade de nova intervenção. O risco aumenta com o tabaco, a diabetes mal controlada, alguns medicamentos (anticoagulantes, bifosfonatos) e a falta de higiene oral.',
    alternativas: 'Foram-me explicadas as alternativas a este ato, incluindo não fazer nada, e as consequências previsíveis de cada uma.',
    cuidados: 'Seguir as indicações escritas que me foram entregues, tomar a medicação receitada e contactar a clínica em caso de hemorragia que não pára, febre, dor que aumenta ou outro sinal que me preocupe.' }), []],
  ['exodontia', 'Consentimento informado — extração dentária (exodontia)', 'consentimento', 1, consentimento({
    que: 'A extração é a remoção de um dente, sob anestesia local. Em dentes inclusos ou com raízes difíceis pode ser preciso abrir a gengiva, remover algum osso e dar pontos.',
    beneficios: 'Eliminar a dor e a infeção, e evitar que o problema se agrave ou afete os dentes vizinhos.',
    riscos: 'Dor, inchaço e nódoas negras; hemorragia; infeção do alvéolo (alveolite); dificuldade em abrir a boca; fratura do dente ou de uma raiz, que pode ficar no osso se a sua remoção trouxer mais risco do que benefício; lesão de dentes ou restaurações vizinhos; comunicação com o seio maxilar nos dentes de cima; alteração temporária (raramente permanente) da sensibilidade do lábio, do queixo ou da língua nos dentes de baixo; reação à anestesia.',
    alternativas: 'Conforme o caso: tratamento endodôntico (desvitalização), restauração ou coroa, tratamento periodontal, ou manter o dente em vigilância. Foram-me explicadas as consequências de não extrair e as formas de substituir o dente em falta.',
    cuidados: 'Morder a compressa durante 30 a 60 minutos, não bochechar nem cuspir nas primeiras 24 horas, não fumar, alimentação mole e fria no primeiro dia, e tomar a medicação receitada.' }), ['xodontia', 'xtra']],
  ['implante', 'Consentimento informado — implante dentário', 'consentimento', 1, consentimento({
    que: 'Colocação cirúrgica de um ou mais implantes (raízes artificiais em titânio) no osso, sob anestesia local, para suportar um dente, uma ponte ou uma prótese. Pode incluir enxerto de osso ou de gengiva. A prótese sobre o implante só é colocada depois do período de cicatrização.',
    beneficios: 'Substituir dentes em falta sem desgastar os dentes vizinhos, recuperar a mastigação e a estética e travar a perda de osso.',
    riscos: 'Os de qualquer cirurgia oral (dor, inchaço, hemorragia, infeção) e ainda: o implante não se integrar no osso e ter de ser retirado; lesão de dentes vizinhos; perfuração do seio maxilar; alteração temporária (raramente permanente) da sensibilidade do lábio, do queixo ou da língua; exposição ou perda do enxerto; inflamação à volta do implante ao longo dos anos (peri-implantite); fratura de componentes. Não há garantia de duração: depende da higiene, das consultas de manutenção, do tabaco e da saúde geral.',
    alternativas: 'Ponte fixa sobre os dentes vizinhos, prótese removível, ou não substituir o dente. Foram-me explicadas as vantagens e os inconvenientes de cada uma.',
    cuidados: 'Seguir as indicações pós-operatórias, não fumar, manter uma higiene oral rigorosa e vir às consultas de controlo e de manutenção.' }), ['mplante']],
  ['endodontia', 'Consentimento informado — tratamento endodôntico (desvitalização)', 'consentimento', 1, consentimento({
    que: 'Remoção do nervo (polpa) inflamado ou infetado do interior do dente, limpeza e desinfeção dos canais e o seu preenchimento, sob anestesia local. Pode precisar de mais do que uma consulta e de radiografias. No fim, o dente precisa de uma restauração definitiva, por vezes com coroa.',
    beneficios: 'Eliminar a dor e a infeção e conservar o dente na boca.',
    riscos: 'Dor ou sensibilidade nos dias seguintes; inchaço ou abcesso; fratura de um instrumento dentro do canal; perfuração da raiz; canais que não é possível tratar em toda a extensão; saída de material para além da raiz; escurecimento do dente; fratura do dente, sobretudo sem restauração definitiva; o tratamento não resultar e ser preciso repeti-lo, fazer uma pequena cirurgia ou extrair o dente.',
    alternativas: 'Extração do dente, com ou sem substituição, ou não tratar (com risco de dor, abcesso e perda do dente).',
    cuidados: 'Evitar mastigar com o dente até à restauração definitiva e marcá-la no prazo indicado.' }), ['ndodon', 'esvitaliza']],
  ['branqueamento', 'Consentimento informado — branqueamento dentário', 'consentimento', 1, consentimento({
    que: 'Aplicação de um gel branqueador (peróxido de hidrogénio ou de carbamida) sobre os dentes, na clínica ou em casa com moldeiras, sob indicação e vigilância do médico dentista.',
    beneficios: 'Clarear a cor dos dentes naturais.',
    riscos: 'Sensibilidade dentária e irritação da gengiva, em regra passageiras; resultado diferente do esperado ou desigual entre dentes; as restaurações, coroas e facetas não mudam de cor e podem ter de ser substituídas; a cor volta a escurecer com o tempo, sobretudo com tabaco, café, chá e vinho tinto. Não está indicado na gravidez, na amamentação nem em menores de 18 anos.',
    alternativas: 'Destartarização e polimento, facetas ou coroas, ou não tratar.',
    cuidados: 'Evitar alimentos e bebidas com corante e o tabaco durante o tratamento e nos dias seguintes; usar o gel apenas como indicado.' }), ['ranqueamento']],
  ['rgpd', 'Informação e consentimento para o tratamento de dados pessoais (RGPD)', 'rgpd', 0, `Paciente: {paciente}
Data: {data}

# Quem trata os seus dados
{clinica} é a responsável pelo tratamento dos seus dados pessoais.

# Que dados e para quê
Tratamos os seus dados de identificação e de contacto e os seus dados de saúde (história clínica, exames, imagens, tratamentos e faturação) para lhe prestar cuidados de saúde oral, gerir as suas consultas, emitir os documentos fiscais a que a lei obriga e contactá-lo sobre as suas consultas e tratamentos.

# Com que fundamento
A prestação de cuidados de saúde por profissionais sujeitos a sigilo, o cumprimento de obrigações legais e, quando aplicável, o seu consentimento.

# Durante quanto tempo
Durante o período em que for nosso paciente e, depois disso, pelos prazos que a lei impõe para a conservação da informação clínica e dos documentos fiscais.

# Quem tem acesso
Os profissionais da clínica, sujeitos a sigilo, e as entidades a quem a lei ou o seu pedido obriguem a comunicar dados (por exemplo, a Autoridade Tributária, o seu seguro ou subsistema de saúde, e laboratórios de prótese, no estritamente necessário).

# Os seus direitos
Pode pedir o acesso aos seus dados, a sua retificação, a limitação do tratamento, a portabilidade e, nos casos previstos na lei, o apagamento. Pode retirar o consentimento a qualquer momento, sem afetar o que foi feito até aí. Pode apresentar reclamação à Comissão Nacional de Proteção de Dados (www.cnpd.pt).

# Declaração
Declaro que li e compreendi esta informação e que consinto no tratamento dos meus dados pessoais, incluindo dados de saúde, para as finalidades indicadas.
Os contactos por SMS e e-mail para lembretes de consulta e outras comunicações podem ser alterados a qualquer momento na receção.`, []],
  ['imagem', 'Autorização de recolha e utilização de imagem', 'imagem', 0, `Paciente: {paciente}
Data: {data}

# O que se autoriza
Autorizo {clinica} a recolher fotografias, radiografias e vídeos da minha boca, dentes e face no decurso dos tratamentos.

# Para quê
As imagens servem para o diagnóstico, o planeamento e o registo clínico do meu caso e ficam guardadas no meu processo.

# Utilização fora do processo clínico
Autorizo ainda a utilização destas imagens, sem o meu nome e sem elementos que me identifiquem, para fins científicos, de formação e de divulgação da clínica. Se não quiser dar esta autorização, diga-o na receção antes de assinar: este parágrafo é riscado do seu documento.

# Os seus direitos
Posso retirar esta autorização a qualquer momento, por escrito, sem prejuízo dos cuidados que me são prestados. A retirada não abrange as utilizações já feitas.`, []],
];

// ---------- esquema de apoio: trigger de imutabilidade e modelos de fábrica (uma vez por versão; a marca fica em config) ----------
const VERSAO_APOIO = '1';
const LIVRES = "ARRAY['estado','anulado_por','anulado_em','anulado_motivo','validacao','validado_por','validado_em']";
function apoio() {
  if (D.faltaAdmin || D.getConfig().consent_apoio === VERSAO_APOIO) return;
  tx(() => {
    if (get("SELECT valor FROM config WHERE chave='consent_apoio'")?.valor === VERSAO_APOIO) return;
    D.db.exec(`CREATE OR REPLACE FUNCTION consent_docs_imutavel() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.estado <> 'pendente' THEN RAISE EXCEPTION 'Documento assinado: não pode ser alterado nem apagado'; END IF;
          RETURN OLD;
        END IF;
        IF OLD.estado <> 'pendente' AND NOT ((to_jsonb(NEW) - ${LIVRES}) = (to_jsonb(OLD) - ${LIVRES})
          AND (NEW.estado = OLD.estado OR (OLD.estado IN ('assinado','recusado') AND NEW.estado = 'anulado'))) THEN
          RAISE EXCEPTION 'Documento assinado: não pode ser alterado nem apagado';
        END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS consent_docs_imutavel ON consent_docs;
      CREATE TRIGGER consent_docs_imutavel BEFORE UPDATE OR DELETE ON consent_docs FOR EACH ROW EXECUTE FUNCTION consent_docs_imutavel()`);
    // modelos de fábrica: entram uma vez (se a clínica os apagar ou alterar, não voltam nem são repostos)
    if (!get('SELECT 1 FROM consent_modelos')) {
      for (const [base, titulo, tipo, prof, texto, servicos] of MODELOS_BASE) {
        const id = Number(run('INSERT INTO consent_modelos (titulo, tipo, texto, assina_profissional, base) VALUES (?,?,?,?,?)', titulo, tipo, texto, prof, base).lastInsertRowid);
        for (const s of servicos) run('UPDATE servicos SET consent_modelo_id=? WHERE consent_modelo_id IS NULL AND nome LIKE ?', id, `%${s}%`);
      }
    }
    run("INSERT INTO config VALUES ('anamnese_meses', '12') ON CONFLICT DO NOTHING");
    D.gravarConfig('consent_apoio', VERSAO_APOIO);
  });
}

// ---------- imagem da assinatura ----------
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// → o data: URL validado (PNG pequeno, com dimensões de uma assinatura), ou null se não veio nenhuma
function imagem(v, quem = '') {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw erro(400, `A assinatura${quem} tem de ser uma imagem PNG.`);
  if (v.length > ASSIN_MAX * 1.4 + 64) throw erro(413, `A imagem da assinatura${quem} é demasiado grande.`);
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m || m[1].length % 4) throw erro(400, `A assinatura${quem} tem de ser uma imagem PNG.`);
  const b = Buffer.from(m[1], 'base64');
  if (b.length > ASSIN_MAX) throw erro(413, `A imagem da assinatura${quem} é demasiado grande.`);
  if (b.length < ASSIN_MIN || !b.subarray(0, 8).equals(PNG) || b.toString('latin1', 12, 16) !== 'IHDR') throw erro(400, `A assinatura${quem} tem de ser uma imagem PNG.`);
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (![w, h].every(n => n >= ASSIN_LADO[0] && n <= ASSIN_LADO[1])) throw erro(400, `A imagem da assinatura${quem} não tem dimensões válidas.`);
  return v;
}

// ---------- texto ----------
const CAMPOS = ['paciente', 'data', 'medico', 'tratamento', 'clinica', 'data_nascimento', 'nif'];
function preencher(texto, v) {
  return String(texto || '').replace(/\{(\w+)\}/g, (tudo, k) => CAMPOS.includes(k) ? (v[k] || '________') : tudo);
}
function valores(p, o = {}) {
  const c = D.getConfig();
  return { paciente: p.nome, data: dataPt(hoje()), clinica: c.clinica_nome || 'a clínica', data_nascimento: dataPt(p.data_nasc), nif: p.nif || '',
    medico: o.medico_id ? get('SELECT nome FROM medicos WHERE id=?', o.medico_id)?.nome || '' : '', tratamento: linha(o.tratamento, 300) };
}

// ---------- anamnese preenchida pelo paciente ----------
const AN_TEXTO = [['alergias', 'Alergias (medicamentos, látex, anestésicos…)'], ['doencas', 'Doenças e antecedentes'], ['medicacao', 'Medicação habitual'], ['observacoes', 'Outras informações que queira dar']];
const AN_SN = [['hipertensao', 'Hipertensão'], ['diabetes', 'Diabetes'], ['cardiaco', 'Doença cardíaca'], ['anticoagulantes', 'Toma anticoagulantes'], ['hepatite', 'Hepatite'], ['gravidez', 'Gravidez']];
const FUMADOR = ['Não', 'Sim', 'Ex-fumador'];
const opcoesDe = p => String(p.opcoes || '').split(';').map(s => s.trim()).filter(Boolean);
const perguntasExtra = () => all('SELECT id, texto, tipo, opcoes FROM anamnese_perguntas WHERE ativo=1 ORDER BY ordem, id');
function formAnamnese() {
  return { texto: AN_TEXTO.map(([k, t]) => ({ k, t })), sn: AN_SN.map(([k, t]) => ({ k, t })), fumador: FUMADOR,
    extra: perguntasExtra().map(p => ({ id: p.id, texto: p.texto, tipo: p.tipo, opcoes: opcoesDe(p) })) };
}
// respostas do pedido → { dados (o que se aplica à ficha se for validado), texto (o que fica no documento) }
function lerAnamnese(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw erro(400, 'Faltam as respostas do questionário.');
  const f = r.fixos && typeof r.fixos === 'object' ? r.fixos : {}, e = r.extra && typeof r.extra === 'object' ? r.extra : {};
  const fixos = {}, extra = {}, linhas = ['# Questionário de saúde'];
  for (const [k, t] of AN_TEXTO) { fixos[k] = limpo(f[k], 1000) || null; linhas.push(`${t}: ${fixos[k] || '—'}`); }
  fixos.fumador = FUMADOR.includes(f.fumador) ? f.fumador : null; linhas.push(`Fumador: ${fixos.fumador || '—'}`);
  for (const [k, t] of AN_SN) {
    if (f[k] !== true && f[k] !== false) throw erro(400, `Responda sim ou não: ${t}.`);
    fixos[k] = f[k] ? 1 : 0; linhas.push(`${t}: ${f[k] ? 'Sim' : 'Não'}`);
  }
  for (const p of perguntasExtra()) {
    const v = limpo(e[p.id], 1000);
    if (v && p.tipo === 'sn' && !['sim', 'não'].includes(v)) throw erro(400, `"${p.texto}": responda sim ou não.`);
    if (v && p.tipo === 'escolha' && !opcoesDe(p).includes(v)) throw erro(400, `"${p.texto}": opção inválida.`);
    if (v) extra[p.id] = v;
    linhas.push(`${p.texto}: ${v ? v.charAt(0).toUpperCase() + v.slice(1) : '—'}`);
  }
  linhas.push('', '# Declaração', 'Declaro que as informações que dei são verdadeiras e completas, e que informarei a clínica de qualquer alteração do meu estado de saúde ou da medicação que tomo.');
  return { dados: { fixos, extra }, texto: linhas.join('\n') };
}
// estado da anamnese da ficha: 'em_falta' | 'antiga' (mais de N meses) | 'ok'; mais o que está pedido ou por validar
function estadoAnamnese(pid) {
  const meses = Math.min(120, Math.max(1, Math.trunc(Number(D.getConfig().anamnese_meses)) || 12));
  const em = get('SELECT atualizado_em FROM anamnese WHERE paciente_id=?', pid)?.atualizado_em || null;
  const d = new Date(); d.setMonth(d.getMonth() - meses);
  const limite = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const docs = all("SELECT id, estado, via, validacao FROM consent_docs WHERE paciente_id=? AND tipo='anamnese' AND (estado='pendente' OR (estado='assinado' AND validacao IS NULL)) ORDER BY id", pid);
  return { estado: !em ? 'em_falta' : String(em).slice(0, 10) < limite ? 'antiga' : 'ok', atualizado_em: em, meses,
    pedida: docs.find(x => x.estado === 'pendente')?.id || null, por_validar: docs.find(x => x.estado === 'assinado')?.id || null };
}

// ---------- orçamento: a versão exata que o paciente aceita ----------
function fotoOrcamento(id, pid) {
  const o = S.orcamentoCompleto(id);
  if (o.paciente_id !== pid) throw erro(400, 'O orçamento não é deste paciente.');
  if (o.estado !== 'aberto') throw erro(409, `O orçamento já está ${o.estado}.`);
  if (!o.linhas.length) throw erro(400, 'O orçamento não tem linhas.');
  const dados = { numero: o.numero, data: o.data, validade: o.validade, total: o.total, medico: o.medico_nome || '', notas: o.notas || '',
    linhas: o.linhas.map(l => ({ descricao: l.descricao, dente: l.dente || '', qtd: l.qtd, preco: l.preco, desconto_pct: l.desconto_pct || 0, iva: l.iva || 0 })) };
  const tot = l => l.qtd * l.preco * (1 - l.desconto_pct / 100) * (1 + l.iva / 100);
  const texto = [`Paciente: ${o.paciente_nome}`, `Orçamento: ${o.numero} de ${dataPt(o.data)}${o.validade ? `, válido até ${dataPt(o.validade)}` : ''}`, ...(dados.medico ? [`Médico dentista: ${dados.medico}`] : []), '',
    '# Tratamentos orçamentados',
    ...dados.linhas.map(l => `- ${l.descricao}${l.dente ? ` (dente ${l.dente})` : ''}${Number(l.qtd) !== 1 ? ` × ${l.qtd}` : ''}${l.desconto_pct ? `, desconto ${l.desconto_pct}%` : ''}: ${euros(tot(l))}`),
    '', `Total: ${euros(o.total)}`, ...(dados.notas ? ['', '# Condições', dados.notas] : []), '',
    '# Declaração', 'Declaro que me foi explicado o plano de tratamento e que aceito este orçamento, nos valores e condições aqui descritos. Os tratamentos são faturados à medida que forem realizados.'].join('\n');
  return { dados, texto, titulo: `Aceitação do orçamento ${o.numero}` };
}

// ---------- leitura ----------
const COLS_LISTA = `d.id, d.paciente_id, d.modelo_id, d.tipo, d.titulo, d.via, d.estado, d.orcamento_id, d.medico_id, d.tratamento, d.pede_profissional, d.assinante_nome, d.encarregado_nome,
  d.prof_nome, d.assinado_em, d.validacao, d.validado_em, d.recusa_motivo, d.anulado_em, d.anulado_motivo, d.criado_em`;
const resumoDe = d => crypto.createHash('sha256').update(JSON.stringify([d.id, d.paciente_id, d.tipo, d.titulo, d.texto, d.dados || null, d.via, d.assinante_nome, d.encarregado_nome || null,
  d.assinatura, d.prof_nome || null, d.assinatura_prof || null, d.assinado_em, d.assinado_por || null, d.ip || null])).digest('hex');
function docDe(id) {
  const d = get(`SELECT d.*, p.nome paciente_nome, p.numero paciente_numero, p.data_nasc paciente_data_nasc, u.nome assinado_por_nome, c.nome criado_por_nome
    FROM consent_docs d JOIN pacientes p ON p.id=d.paciente_id LEFT JOIN users u ON u.id=d.assinado_por LEFT JOIN users c ON c.id=d.criado_por WHERE d.id=?`, id);
  if (!d) throw erro(404, 'Documento não encontrado');
  return d;
}
function ver(id) {
  const d = docDe(id), idade = idadeDe(d.paciente_data_nasc);
  d.tipo_nome = TIPOS[d.tipo] || d.tipo; d.menor = idade != null && idade < 18;
  d.nota_assinatura = NOTA_ASSINATURA;
  if (d.estado !== 'pendente' && d.hash) d.integro = resumoDe(d) === d.hash;
  if (d.tipo === 'anamnese' && d.estado === 'pendente') d.form = formAnamnese();
  delete d.ip;
  return d;
}
// tratamentos do paciente (por fazer, ou feitos nos últimos 30 dias) cujo tipo tem um consentimento associado que ele não assinou no último ano
function consentimentosEmFalta(pid) {
  const d = new Date(); d.setDate(d.getDate() - 30); const desde = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  return all(`SELECT m.id modelo_id, m.titulo, MIN(s.nome) servico, MIN(t.servico_id) servico_id, STRING_AGG(DISTINCT t.servico_id::text, ',') servico_ids,
      MAX(CASE WHEN t.estado='realizado' THEN 1 ELSE 0 END) realizado, MIN(t.medico_id) medico_id
    FROM tratamentos t JOIN servicos s ON s.id=t.servico_id JOIN consent_modelos m ON m.id=s.consent_modelo_id AND m.ativo=1
    WHERE t.paciente_id=? AND (t.estado='planeado' OR (t.estado='realizado' AND t.data >= ?))
      AND NOT EXISTS (SELECT 1 FROM consent_docs d WHERE d.paciente_id=t.paciente_id AND d.modelo_id=m.id AND d.estado='assinado' AND d.assinado_em >= agora('-12 months'))
    GROUP BY m.id, m.titulo ORDER BY m.titulo`, pid, desde)
    .map(r => ({ ...r, servico_ids: String(r.servico_ids || '').split(',').filter(Boolean).map(Number), pedido: get("SELECT id FROM consent_docs WHERE paciente_id=? AND modelo_id=? AND estado='pendente'", pid, r.modelo_id)?.id || null }));
}
function contaPortal(pid) {
  const p = get('SELECT email, responsavel_id, ativo FROM pacientes WHERE id=?', pid);
  if (!p || !p.ativo) return false;
  if (p.responsavel_id) return true; // entra o encarregado
  const email = String(p.email || '').trim().toLowerCase();
  return !!email && require('./portal').contaDe(email)?.id === pid;
}
function daFicha(pid) {
  const p = get('SELECT id, nome, data_nasc, rgpd_consent FROM pacientes WHERE id=?', pid);
  if (!p) throw erro(404, 'Paciente não encontrado');
  const docs = all(`SELECT ${COLS_LISTA}, u.nome assinado_por_nome FROM consent_docs d LEFT JOIN users u ON u.id=d.assinado_por WHERE d.paciente_id=? ORDER BY d.id DESC LIMIT 300`, pid)
    .map(d => ({ ...d, tipo_nome: TIPOS[d.tipo] || d.tipo }));
  const an = estadoAnamnese(pid), idade = idadeDe(p.data_nasc);
  return { docs, menor: idade != null && idade < 18,
    avisos: { rgpd_falta: !p.rgpd_consent && !docs.some(d => d.tipo === 'rgpd' && d.estado === 'assinado'), pendentes: docs.filter(d => d.estado === 'pendente').length,
      por_validar: docs.filter(d => d.tipo === 'anamnese' && d.estado === 'assinado' && !d.validacao).length, anamnese: an, em_falta: consentimentosEmFalta(pid) },
    portal: { ligado: COM.portalLigado(D.getConfig()), conta: contaPortal(pid) } };
}
// o que está por tratar em toda a clínica (o médico só vê os dos seus pacientes): por assinar e anamneses por validar
function porTratar(user) {
  const meus = user.perfil === 'medico' ? ' AND d.paciente_id IN (SELECT paciente_id FROM pacientes_medicos WHERE medico_id=?)' : '';
  return all(`SELECT ${COLS_LISTA}, p.nome paciente_nome, p.numero paciente_numero FROM consent_docs d JOIN pacientes p ON p.id=d.paciente_id
    WHERE (d.estado='pendente' OR (d.tipo='anamnese' AND d.estado='assinado' AND d.validacao IS NULL))${meus} ORDER BY d.id DESC LIMIT 300`, ...(meus ? [user.medico_id ?? -1] : []))
    .map(d => ({ ...d, tipo_nome: TIPOS[d.tipo] || d.tipo }));
}

// ---------- criar o pedido de assinatura ----------
function criar(body, user) {
  const pid = Number(body.paciente_id) || 0, p = get('SELECT id, nome, data_nasc, nif, ativo FROM pacientes WHERE id=?', pid);
  if (!p) throw erro(400, 'Escolha o paciente');
  const via = body.via === 'portal' ? 'portal' : 'clinica';
  if (via === 'portal') {
    if (!COM.portalLigado(D.getConfig())) throw erro(409, 'A Área do paciente está desligada (Configuração › Área do paciente): o documento só pode ser assinado na clínica.', 'portal');
    if (!contaPortal(pid)) throw erro(409, 'Este paciente não tem conta na Área do paciente (falta o e-mail na ficha, ou a ficha está inativa).', 'portal');
  }
  const o = { paciente_id: pid, via, criado_por: user.id, medico_id: Number(body.medico_id) || null, tratamento: linha(body.tratamento, 300) || null };
  if (o.medico_id && !get('SELECT 1 FROM medicos WHERE id=?', o.medico_id)) throw erro(400, 'Médico desconhecido');
  if (body.orcamento_id) {
    const f = fotoOrcamento(Number(body.orcamento_id), pid);
    Object.assign(o, { tipo: 'orcamento', titulo: f.titulo, texto: f.texto, dados: JSON.stringify(f.dados), orcamento_id: Number(body.orcamento_id), pede_profissional: 0 });
  } else if (body.tipo === 'anamnese') {
    Object.assign(o, { tipo: 'anamnese', titulo: 'Questionário de saúde (anamnese)', texto: 'Questionário de saúde por preencher.', pede_profissional: 0 });
  } else {
    const mod = get('SELECT * FROM consent_modelos WHERE id=? AND ativo=1', Number(body.modelo_id) || 0);
    if (!mod) throw erro(400, 'Escolha o modelo do documento');
    Object.assign(o, { tipo: mod.tipo, titulo: mod.titulo, modelo_id: mod.id, pede_profissional: mod.assina_profissional ? 1 : 0, texto: preencher(mod.texto, valores(p, o)) });
    if (o.pede_profissional && via === 'portal') {
      // à distância, o profissional assina a sua declaração antes de enviar; o documento fecha quando o paciente assinar
      o.assinatura_prof = imagem(body.assinatura_prof, ' do profissional');
      if (!o.assinatura_prof) throw erro(400, 'Este modelo pede a assinatura do profissional: assine antes de enviar ao paciente.', 'profissional');
      o.prof_nome = linha(body.prof_nome, 120) || user.nome;
    }
  }
  return tx(() => {
    // o mesmo pedido já está por assinar: não se repete (um duplo clique, ou pedir outra vez)
    const igual = get(`SELECT id FROM consent_docs WHERE paciente_id=? AND estado='pendente' AND tipo=? AND modelo_id IS NOT DISTINCT FROM ? AND orcamento_id IS NOT DISTINCT FROM ?`,
      pid, o.tipo, o.modelo_id ?? null, o.orcamento_id ?? null);
    if (igual) run('DELETE FROM consent_docs WHERE id=?', igual.id);
    const ks = Object.keys(o);
    const id = Number(run(`INSERT INTO consent_docs (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map(k => o[k])).lastInsertRowid);
    D.log(user.id, 'documento para assinar', `paciente=${pid} documento=${id} ${o.tipo} via=${via}`);
    return ver(id);
  });
}

// ---------- assinar ----------
// quem: { user (sessão interna) } ou { portal: { conta: {id, nome}, ip } } — na Área do paciente não há utilizador interno
function assinar(id, body, quem) {
  return tx(() => {
    const d = docDe(id), portal = quem.portal, user = quem.user || { id: null, nome: 'Área do paciente', perfil: 'rececao' };
    if (d.estado !== 'pendente') throw erro(409, `Este documento já está ${d.estado}: não pode ser assinado outra vez.`);
    const idade = idadeDe(d.paciente_data_nasc), menor = idade != null && idade < 18;
    let nome = linha(body.nome, 120), enc = linha(body.encarregado, 120) || null;
    if (portal && d.paciente_id !== portal.conta.id) { enc = nome || portal.conta.nome; nome = d.paciente_nome; } // o encarregado assina pelo dependente
    if (!nome || nome.length < 3) throw erro(400, 'Escreva o nome completo de quem assina.');
    if (menor && !enc) throw erro(portal ? 409 : 400, portal ? 'Este documento tem de ser assinado pelo encarregado de educação: peça-lhe que entre com a conta dele, ou assine na clínica.' : 'O paciente é menor: escreva o nome do encarregado de educação que assina.', 'encarregado');
    const o = { assinante_nome: nome, encarregado_nome: enc, assinatura: imagem(body.assinatura) };
    if (!o.assinatura) throw erro(400, 'Falta a assinatura.');
    if (d.pede_profissional) {
      o.assinatura_prof = imagem(body.assinatura_prof, ' do profissional') || d.assinatura_prof;
      if (!o.assinatura_prof) throw erro(400, 'Falta a assinatura do profissional.', 'profissional');
      o.prof_nome = linha(body.prof_nome, 120) || d.prof_nome || user.nome;
    }
    if (d.tipo === 'anamnese') { const a = lerAnamnese(body.respostas); o.texto = a.texto; o.dados = JSON.stringify(a.dados); }
    if (d.tipo === 'orcamento') {
      const f = fotoOrcamento(d.orcamento_id, d.paciente_id); // 409 se já não está aberto
      if (JSON.stringify(f.dados) !== d.dados) throw erro(409, 'O orçamento foi alterado depois de este pedido ser criado. Retire o pedido e peça a assinatura outra vez.', 'orcamento_mudou');
      S.aceitarOrcamento(d.orcamento_id, user);
    }
    Object.assign(o, { estado: 'assinado', assinado_em: get('SELECT agora() a').a, assinado_por: user.id, ip: portal ? String(portal.ip || '').slice(0, 60) : null, via: portal ? 'portal' : d.via === 'portal' ? 'clinica' : d.via });
    o.hash = resumoDe({ ...d, ...o });
    const ks = Object.keys(o);
    if (run(`UPDATE consent_docs SET ${ks.map(k => k + '=?').join(', ')} WHERE id=? AND estado='pendente'`, ...ks.map(k => o[k]), id).changes !== 1) throw erro(409, 'Este documento já foi assinado.');
    if (d.tipo === 'rgpd') run('UPDATE pacientes SET rgpd_consent=1, rgpd_data=? WHERE id=?', hoje(), d.paciente_id);
    D.log(user.id, `${portal ? 'portal: ' : ''}documento assinado`, `paciente=${d.paciente_id} documento=${id} ${d.tipo} sha256=${o.hash.slice(0, 16)}`);
    return ver(id);
  });
}
function recusar(id, body, quem) {
  return tx(() => {
    const d = docDe(id), user = quem.user || { id: null };
    if (d.estado !== 'pendente') throw erro(409, `Este documento já está ${d.estado}.`);
    run("UPDATE consent_docs SET estado='recusado', recusa_motivo=?, assinado_em=agora(), assinado_por=? WHERE id=? AND estado='pendente'", limpo(body.motivo, 300) || null, user.id, id);
    D.log(user.id, `${quem.portal ? 'portal: ' : ''}documento recusado`, `paciente=${d.paciente_id} documento=${id} ${d.tipo}`);
    return ver(id);
  });
}
// anular: só administradores, com motivo; o documento fica, marcado como anulado
function anular(id, body, user) {
  if (user.perfil !== 'admin') throw erro(403, 'Só um administrador pode anular um documento assinado');
  const motivo = linha(body.motivo, 300);
  return tx(() => {
    const d = docDe(id);
    if (d.estado === 'pendente') throw erro(409, 'Este documento ainda não foi assinado: retire o pedido em vez de o anular.');
    if (d.estado === 'anulado') throw erro(409, 'Este documento já está anulado.');
    if (!motivo) throw erro(400, 'Indique o motivo da anulação');
    run("UPDATE consent_docs SET estado='anulado', anulado_por=?, anulado_em=agora(), anulado_motivo=? WHERE id=?", user.id, motivo, id);
    // o RGPD da ficha só se mantém se houver outro consentimento assinado
    if (d.tipo === 'rgpd' && d.estado === 'assinado' && !get("SELECT 1 FROM consent_docs WHERE paciente_id=? AND tipo='rgpd' AND estado='assinado'", d.paciente_id))
      run('UPDATE pacientes SET rgpd_consent=0 WHERE id=?', d.paciente_id);
    D.log(user.id, 'documento assinado anulado', `paciente=${d.paciente_id} documento=${id} ${d.tipo}: ${motivo}`);
    return ver(id);
  });
}
// retirar um pedido que ainda ninguém assinou
function retirar(id, user) {
  return tx(() => {
    const d = docDe(id);
    if (d.estado !== 'pendente') throw erro(409, 'Um documento assinado não se apaga. Um administrador pode anulá-lo, com motivo.');
    run("DELETE FROM consent_docs WHERE id=? AND estado='pendente'", id);
    D.log(user.id, 'pedido de assinatura retirado', `paciente=${d.paciente_id} documento=${id} ${d.tipo}`);
    return { ok: true };
  });
}
// anamnese preenchida pelo paciente: aceitar passa as respostas para a ficha; rejeitar deixa a ficha como estava
function validar(id, body, user) {
  return tx(() => {
    const d = docDe(id);
    if (d.tipo !== 'anamnese' || d.estado !== 'assinado') throw erro(409, 'Só uma anamnese assinada pelo paciente se valida.');
    if (d.validacao) throw erro(409, `Esta anamnese já foi ${d.validacao}.`);
    const aceitar = body.aceitar !== false;
    if (aceitar) {
      const a = JSON.parse(d.dados || '{}'), f = a.fixos || {}, ks = [...AN_TEXTO.map(x => x[0]), 'fumador', ...AN_SN.map(x => x[0])];
      run(`INSERT INTO anamnese (paciente_id, ${ks.join(',')}, atualizado_em) VALUES (?, ${ks.map(() => '?').join(',')}, agora())
        ON CONFLICT(paciente_id) DO UPDATE SET ${ks.map(k => `${k}=excluded.${k}`).join(',')}, atualizado_em=excluded.atualizado_em`, d.paciente_id, ...ks.map(k => f[k] ?? null));
      // só as perguntas que ainda existem; as outras respostas ficam no documento assinado
      const existem = new Set(all('SELECT id FROM anamnese_perguntas').map(x => String(x.id)));
      const extra = Object.fromEntries(Object.entries(a.extra || {}).filter(([k]) => existem.has(String(k))));
      if (Object.keys(extra).length) ANAMNESE.guardar(d.paciente_id, extra, user);
    }
    run('UPDATE consent_docs SET validacao=?, validado_por=?, validado_em=agora() WHERE id=?', aceitar ? 'aceite' : 'rejeitada', user.id, id);
    D.log(user.id, `anamnese do paciente ${aceitar ? 'validada' : 'rejeitada'}`, `paciente=${d.paciente_id} documento=${id}`);
    return ver(id);
  });
}

// ---------- modelos (Configuração › Documentos para assinar) ----------
function modelos(m, r2, body, user) {
  const id = /^\d+$/.test(r2 || '') ? Number(r2) : null;
  // rever: o texto ainda é o genérico que veio com a aplicação (a clínica não lhe mexeu)
  const fabrica = new Map(MODELOS_BASE.map(b => [b[0], b[4]]));
  const ler = () => ({ modelos: all('SELECT m.*, (SELECT COUNT(*) FROM consent_docs d WHERE d.modelo_id=m.id) usos FROM consent_modelos m ORDER BY m.ativo DESC, m.tipo, m.titulo, m.id')
    .map(x => ({ ...x, rever: x.base && fabrica.get(x.base) === x.texto ? REVER : '' })),
    tipos: TIPOS_MODELO, campos: CAMPOS, anamnese_meses: estadoAnamnese(0).meses });
  if (m === 'GET') return ler();
  if (user.perfil !== 'admin') throw erro(403, 'Apenas administradores podem alterar os modelos de documentos');
  if (m === 'DELETE' && id) {
    if (!get('SELECT 1 FROM consent_modelos WHERE id=?', id)) throw erro(404, 'Modelo não encontrado');
    // um modelo já usado fica desativado (os documentos assinados guardam o seu próprio texto); um nunca usado apaga-se
    if (get('SELECT 1 FROM consent_docs WHERE modelo_id=?', id)) run('UPDATE consent_modelos SET ativo=0 WHERE id=?', id);
    else tx(() => { run('UPDATE servicos SET consent_modelo_id=NULL WHERE consent_modelo_id=?', id); run('DELETE FROM consent_modelos WHERE id=?', id); });
    D.log(user.id, 'modelo de documento removido', `id=${id}`);
    return ler();
  }
  if (!(m === 'POST' && !r2) && !(m === 'PUT' && id)) throw erro(405, 'Método não suportado');
  const atual = id ? get('SELECT * FROM consent_modelos WHERE id=?', id) : {};
  if (!atual) throw erro(404, 'Modelo não encontrado');
  const o = {};
  if ('titulo' in body || !id) { o.titulo = linha(body.titulo, 200); if (!o.titulo) throw erro(400, 'Escreva o título do modelo'); }
  if ('texto' in body || !id) { o.texto = limpo(body.texto, 30000); if (o.texto.length < 20) throw erro(400, 'Escreva o texto do documento'); }
  if ('tipo' in body || !id) { o.tipo = Object.hasOwn(TIPOS_MODELO, body.tipo) ? body.tipo : null; if (!o.tipo) throw erro(400, 'Tipo inválido'); }
  if ('assina_profissional' in body) o.assina_profissional = body.assina_profissional === true || Number(body.assina_profissional) === 1 ? 1 : 0;
  if ('ativo' in body) o.ativo = body.ativo === false || Number(body.ativo) === 0 ? 0 : 1;
  const ks = Object.keys(o);
  let mid = id;
  if (id) { if (ks.length) run(`UPDATE consent_modelos SET ${ks.map(k => k + '=?').join(', ')} WHERE id=?`, ...ks.map(k => o[k]), id); }
  else mid = Number(run(`INSERT INTO consent_modelos (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map(k => o[k])).lastInsertRowid);
  D.log(user.id, 'modelo de documento guardado', `id=${mid}`);
  return { ...ler(), id: mid };
}

// ---------- HTTP: /api/consentimentos (sessão interna; a regra do médico já foi aplicada no server.js) ----------
function rota(m, parts, body, user, q, enviar) {
  const [, r1, r2] = parts, id = /^\d+$/.test(r1 || '') ? Number(r1) : null;
  if (r1 === 'modelos') return modelos(m, r2, body, user);
  if (!r1) {
    if (m === 'GET') return q.get('paciente_id') ? daFicha(Number(q.get('paciente_id')) || 0) : porTratar(user);
    if (m === 'POST') return criar(body, user);
  }
  if (id) {
    if (m === 'GET' && !r2) return ver(id);
    if (m === 'GET' && r2 === 'html') { enviar(require('./consent-impressao').html(ver(id))); return undefined; }
    if (m === 'POST' && r2 === 'assinar') return assinar(id, body, { user });
    if (m === 'POST' && r2 === 'recusar') return recusar(id, body, { user });
    if (m === 'POST' && r2 === 'anular') return anular(id, body, user);
    if (m === 'POST' && r2 === 'validar') return validar(id, body, user);
    if (m === 'DELETE' && !r2) return retirar(id, user);
  }
  throw erro(404, 'Não encontrado');
}

// ---------- Área do paciente: /portal/api/assinar… (pid é sempre a pessoa da sessão: a conta ou um dependente dela) ----------
const PORTAL_COLS = 'id, tipo, titulo, estado, via, assinado_em, criado_em, validacao';
function meu(pid, id) {
  const d = get("SELECT id FROM consent_docs WHERE id=? AND paciente_id=? AND ((estado='pendente' AND via='portal') OR estado IN ('assinado','recusado'))", id, pid);
  if (!d) throw erro(404, 'Não encontrado');
  return ver(id);
}
const paraPaciente = d => ({ id: d.id, tipo: d.tipo, tipo_nome: d.tipo_nome, titulo: d.titulo, texto: d.texto, estado: d.estado, criado_em: d.criado_em, assinado_em: d.assinado_em, menor: d.menor,
  assinante_nome: d.assinante_nome, encarregado_nome: d.encarregado_nome, prof_nome: d.prof_nome, pede_profissional: !!d.pede_profissional, nota_assinatura: d.nota_assinatura, form: d.form,
  ...(d.estado === 'assinado' && { assinatura: d.assinatura, assinatura_prof: d.assinatura_prof, hash: d.hash }) });
function portalLista(pid) {
  const docs = all(`SELECT ${PORTAL_COLS} FROM consent_docs WHERE paciente_id=? AND ((estado='pendente' AND via='portal') OR estado='assinado') ORDER BY id DESC LIMIT 100`, pid).map(d => ({ ...d, tipo_nome: TIPOS[d.tipo] || d.tipo }));
  const an = estadoAnamnese(pid);
  // o questionário de saúde aparece por si quando falta ou já tem mais de N meses (e não há nenhum pedido nem resposta por validar)
  return { por_assinar: docs.filter(d => d.estado === 'pendente'), assinados: docs.filter(d => d.estado === 'assinado'),
    anamnese: an.estado !== 'ok' && !an.pedida && !an.por_validar ? { motivo: an.estado, meses: an.meses, form: formAnamnese() } : null };
}
// s: a sessão do portal (conta, pessoas); ip: de onde vem o pedido
function portalRota(m, partes, pid, body, s, ip, enviar) {
  const [r1, r2] = partes, id = /^\d{1,9}$/.test(r1 || '') ? Number(r1) : null, leitura = m === 'GET' || m === 'HEAD';
  const quem = { portal: { conta: { id: s.conta.id, nome: s.conta.nome }, ip } };
  if (!r1 && leitura) return portalLista(pid);
  if (r1 === 'anamnese' && !r2 && m === 'POST') {
    // por iniciativa do paciente: só quando a anamnese falta ou está antiga; cria o documento e assina-o na mesma transação
    return tx(() => {
      const an = estadoAnamnese(pid);
      if (an.por_validar) throw erro(409, 'Já enviou o questionário de saúde: a clínica vai vê-lo na próxima consulta.');
      let did = an.pedida;
      if (!did) {
        if (an.estado === 'ok') throw erro(409, 'O seu questionário de saúde está em dia.');
        did = Number(run("INSERT INTO consent_docs (paciente_id, tipo, titulo, texto, via, pede_profissional) VALUES (?, 'anamnese', 'Questionário de saúde (anamnese)', 'Questionário de saúde por preencher.', 'portal', 0)", pid).lastInsertRowid);
      }
      return paraPaciente(assinar(did, body, quem));
    });
  }
  if (id) {
    if (leitura && !r2) return paraPaciente(meu(pid, id));
    if (leitura && r2 === 'html') { const d = meu(pid, id); if (d.estado !== 'assinado') throw erro(404, 'Não encontrado'); enviar(require('./consent-impressao').html(d)); return undefined; }
    if (m === 'POST' && !r2) { meu(pid, id); return paraPaciente(assinar(id, body, quem)); }
    if (m === 'POST' && r2 === 'recusar') { meu(pid, id); recusar(id, body, quem); return { ok: true }; }
  }
  throw erro(404, 'Não encontrado');
}

// ---------- dados de demonstração (DEMO=1, base acabada de semear): para os ecrãs não aparecerem vazios ----------
// uma assinatura desenhada (um rabisco), em PNG, para os documentos de demonstração
function rabisco(semente) {
  const W = 300, H = 90, px = Buffer.alloc(W * H * 4);
  const ponto = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = Math.round(x) + dx, Y = Math.round(y) + dy; if (X >= 0 && X < W && Y >= 0 && Y < H) { const i = (Y * W + X) * 4; px[i] = 20; px[i + 1] = 30; px[i + 2] = 70; px[i + 3] = 255; } } };
  for (let t = 0; t < 1; t += 0.0008) ponto(20 + t * 250, 45 + Math.sin(t * (9 + semente % 5) * Math.PI) * (26 - t * 12) * Math.cos(t * (3 + semente % 3) * Math.PI) + Math.sin(t * 40 + semente) * 3);
  const bruto = Buffer.alloc((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) px.copy(bruto, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
  const bloco = (tipo, dados) => { const c = Buffer.alloc(12 + dados.length); c.writeUInt32BE(dados.length, 0); c.write(tipo, 4, 'latin1'); dados.copy(c, 8); c.writeUInt32BE(zlib.crc32(c.subarray(4, 8 + dados.length)), 8 + dados.length); return c; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  return 'data:image/png;base64,' + Buffer.concat([PNG, bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(bruto, { level: 9 })), bloco('IEND', Buffer.alloc(0))]).toString('base64');
}
function demo() {
  const c = D.getConfig();
  // base semeada com os dados de demonstração: seedDemo deixa a marca demo_faturacao (ou demo='1', quando o DEMO=1 chegou depois de a base existir)
  if (process.env.DEMO !== '1' || !(c.demo === '1' || c.demo_faturacao) || c.consent_demo || D.faltaAdmin) return;
  try {
    tx(() => {
      const mod = k => get('SELECT * FROM consent_modelos WHERE base=?', k), pac = n => get('SELECT id, nome, data_nasc, nif FROM pacientes WHERE numero=?', n);
      const admin = get("SELECT id, nome FROM users WHERE perfil='admin' ORDER BY id LIMIT 1"), med = get('SELECT id, nome FROM medicos WHERE ativo=1 ORDER BY id LIMIT 1');
      const assinado = (p, m, dias, o = {}) => {
        const d = { paciente_id: p.id, modelo_id: m.id, tipo: m.tipo, titulo: m.titulo, texto: preencher(m.texto, { ...valores(p, { medico_id: med?.id, tratamento: o.tratamento }), data: dataPt(D.addDays(hoje(), -dias)) }),
          via: o.via || 'clinica', estado: 'pendente', medico_id: med?.id || null, tratamento: o.tratamento || null, pede_profissional: m.assina_profissional ? 1 : 0, criado_por: admin.id, criado_em: `${D.addDays(hoje(), -dias)} 10:05:00` };
        const ks = Object.keys(d), id = Number(run(`INSERT INTO consent_docs (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map(k => d[k])).lastInsertRowid);
        if (o.pendente) return id;
        const s = { assinante_nome: p.nome, encarregado_nome: o.encarregado || null, assinatura: rabisco(id), assinatura_prof: m.assina_profissional ? rabisco(id + 7) : null, prof_nome: m.assina_profissional ? med?.nome || admin.nome : null,
          assinado_em: `${D.addDays(hoje(), -dias)} 10:12:00`, assinado_por: admin.id, ip: null };
        s.hash = resumoDe({ ...d, ...s, id, dados: null });
        const sk = Object.keys(s);
        run(`UPDATE consent_docs SET estado='assinado', ${sk.map(k => k + '=?').join(', ')} WHERE id=?`, ...sk.map(k => s[k]), id);
        return id;
      };
      const rgpd = mod('rgpd'), img = mod('imagem'), exo = mod('exodontia'), imp = mod('implante'), endo = mod('endodontia');
      if (!rgpd || !exo) return;
      const p1 = pac(1), p2_ = pac(2), p3 = pac(3), p4 = pac(4);
      if (p1) { assinado(p1, rgpd, 190); assinado(p1, img, 190); assinado(p1, exo, 41, { tratamento: 'Extração do dente 38' }); if (imp) assinado(p1, imp, 0, { pendente: true, tratamento: 'Implante na posição 36' }); }
      if (p2_) { assinado(p2_, rgpd, 120); if (endo) assinado(p2_, endo, 12, { tratamento: 'Tratamento endodôntico do dente 26' }); }
      if (p3) { assinado(p3, rgpd, 300); assinado(p3, img, 0, { pendente: true, via: 'portal' }); }
      // um menor: assinou o encarregado de educação
      const menor = get('SELECT p.id, p.nome, p.data_nasc, p.nif, r.nome encarregado FROM pacientes p JOIN pacientes r ON r.id=p.responsavel_id ORDER BY p.id LIMIT 1');
      if (menor) assinado(menor, rgpd, 60, { encarregado: menor.encarregado });
      if (p4) assinado(p4, rgpd, 2, { pendente: true });
      // uma ficha sem RGPD (aviso no cabeçalho): a n.º 5 fica como "por assinar"
      for (const p of [p4, pac(5)]) if (p) run('UPDATE pacientes SET rgpd_consent=0, rgpd_data=NULL WHERE id=?', p.id);
      // uma anamnese preenchida pelo paciente, por validar
      if (p2_) {
        const a = lerAnamnese({ fixos: { alergias: 'Penicilina', doencas: '', medicacao: 'Sinvastatina 20 mg', observacoes: 'Fico nervoso com a anestesia.', fumador: 'Ex-fumador', hipertensao: true, diabetes: false, cardiaco: false, anticoagulantes: false, hepatite: false, gravidez: false }, extra: {} });
        const d = { paciente_id: p2_.id, tipo: 'anamnese', titulo: 'Questionário de saúde (anamnese)', texto: a.texto, dados: JSON.stringify(a.dados), via: 'portal', estado: 'pendente', pede_profissional: 0, criado_em: `${D.addDays(hoje(), -1)} 21:40:00` };
        const ks = Object.keys(d), id = Number(run(`INSERT INTO consent_docs (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map(k => d[k])).lastInsertRowid);
        const s = { assinante_nome: p2_.nome, encarregado_nome: null, assinatura: rabisco(id), assinatura_prof: null, prof_nome: null, assinado_em: `${D.addDays(hoje(), -1)} 21:47:00`, assinado_por: null, ip: null };
        s.hash = resumoDe({ ...d, ...s, id });
        const sk = Object.keys(s);
        run(`UPDATE consent_docs SET estado='assinado', ${sk.map(k => k + '=?').join(', ')} WHERE id=?`, ...sk.map(k => s[k]), id);
      }
      // ---------- volume: documentos de mais 62 fichas, em poucas instruções (cada uma é uma ida à rede num alojamento) ----------
      // RGPD assinado em quase todas, autorização de imagem numa em cada três, consentimentos de tratamentos, alguns por assinar e alguns recusados
      {
        const mods = { rgpd, img, exo, imp, endo, cir: mod('cirurgia'), bra: mod('branqueamento') };
        const medicos = Object.fromEntries(all('SELECT id, nome FROM medicos').map(m => [m.id, m.nome]));
        const fichas = all(`SELECT p.id, p.nome, p.data_nasc, p.medico_id, r.nome encarregado FROM pacientes p LEFT JOIN pacientes r ON r.id=p.responsavel_id
          WHERE p.id > 35 AND p.ativo=1 AND p.id NOT IN (SELECT paciente_id FROM consent_docs) ORDER BY p.id % 4, p.id LIMIT 62`);
        const TRAT = [['exo', 'Extração do dente 48'], ['imp', 'Implante na posição 46'], ['endo', 'Tratamento endodôntico do dente 36'], ['cir', 'Cirurgia de regularização óssea'], ['bra', 'Branqueamento em consultório'], ['exo', 'Extração do dente 28'], ['imp', 'Implantes nas posições 14 e 15']];
        const docs = [];
        const doc = (p, m, dias, o = {}) => { if (!m) return; const medico = o.medico || (p.medico_id === 5 ? 1 : p.medico_id) || 1;
          docs.push({ d: { paciente_id: p.id, modelo_id: m.id, tipo: m.tipo, titulo: m.titulo, texto: preencher(m.texto, { paciente: p.nome, data: dataPt(D.addDays(hoje(), -dias)), clinica: c.clinica_nome || 'a clínica',
            data_nascimento: dataPt(p.data_nasc), nif: '', medico: medicos[medico] || '', tratamento: o.tratamento || '' }), via: o.via || 'clinica', estado: 'pendente', medico_id: medico, tratamento: o.tratamento || null,
            pede_profissional: m.assina_profissional ? 1 : 0, criado_por: admin.id, criado_em: `${D.addDays(hoje(), -dias)} ${p2(9 + docs.length % 9)}:${p2((docs.length * 7) % 60)}:00` }, p, m, dias, o, medico }); };
        fichas.forEach((p, k) => {
          const abriu = 20 + (k * 37) % 380;
          doc(p, rgpd, abriu, k % 10 === 9 ? { fim: 'pendente', via: 'portal' } : {});
          if (k % 3 === 0) doc(p, img, abriu, k % 21 === 6 ? { fim: 'recusado', motivo: 'Não autorizo o uso de fotografias.' } : {});
          if (p.encarregado) return; // os consentimentos de tratamentos são dos adultos
          const [mk, tratamento] = TRAT[k % TRAT.length], medico = mk === 'imp' || mk === 'cir' ? 2 : mk === 'endo' ? 4 : 1;
          if (k % 4 === 1) doc(p, mods[mk], 3 + (k * 11) % 150, { tratamento, medico });
          else if (k % 8 === 6) doc(p, mods[mk], k % 3, { tratamento, medico, fim: 'pendente', via: k % 16 === 6 ? 'portal' : 'clinica' });
          else if (k % 13 === 5) doc(p, mods[mk], 8 + k, { tratamento, medico, fim: 'recusado', motivo: ['Quer pensar melhor e falar com a família.', 'Prefere pedir uma segunda opinião antes de avançar.'][k % 2] });
        });
        const ks = Object.keys(docs[0]?.d || {});
        for (let i = 0; i < docs.length; i += 60) {
          const l = docs.slice(i, i + 60);
          all(`INSERT INTO consent_docs (${ks.join(',')}) VALUES ${l.map(() => `(${ks.map(() => '?').join(',')})`).join(',')} RETURNING id`, ...l.flatMap(x => ks.map(k => x.d[k]))).forEach((r, j) => { l[j].id = r.id; });
          const assin = l.filter(x => !x.o.fim).map(x => {
            const s = { assinante_nome: x.p.nome, encarregado_nome: x.p.encarregado || null, assinatura: rabisco(x.id), assinatura_prof: x.m.assina_profissional ? rabisco(x.id + 7) : null,
              prof_nome: x.m.assina_profissional ? medicos[x.medico] || admin.nome : null, assinado_em: `${D.addDays(hoje(), -x.dias)} ${x.d.criado_em.slice(11, 14)}${p2(Number(x.d.criado_em.slice(14, 16)) % 50 + 6)}:00`, assinado_por: admin.id, ip: null };
            return [x.id, s.assinante_nome, s.encarregado_nome, s.assinatura, s.assinatura_prof, s.prof_nome, s.assinado_em, resumoDe({ ...x.d, ...s, id: x.id, dados: null })];
          });
          if (assin.length) run(`UPDATE consent_docs c SET estado='assinado', assinante_nome=v.a, encarregado_nome=v.e, assinatura=v.s, assinatura_prof=v.sp, prof_nome=v.pn, assinado_em=v.em, assinado_por=${Number(admin.id)}, hash=v.h
            FROM (VALUES ${assin.map(a => `(${Number(a[0])}, ?, ?, ?, ?, ?, ?, ?)`).join(',')}) v(id, a, e, s, sp, pn, em, h) WHERE c.id=v.id`, ...assin.flatMap(a => a.slice(1)));
          const rec = l.filter(x => x.o.fim === 'recusado');
          if (rec.length) run(`UPDATE consent_docs c SET estado='recusado', recusa_motivo=v.m, assinado_em=v.em, assinado_por=${Number(admin.id)} FROM (VALUES ${rec.map(x => `(${Number(x.id)}, ?, ?)`).join(',')}) v(id, m, em) WHERE c.id=v.id`,
            ...rec.flatMap(x => [x.o.motivo, `${D.addDays(hoje(), -x.dias)} 17:20:00`]));
        }
        // quem ainda não assinou o RGPD fica com o aviso na ficha, como a n.º 4 e a n.º 5
        const semRgpd = docs.filter(x => x.m === rgpd && x.o.fim).map(x => Number(x.p.id));
        if (semRgpd.length) run(`UPDATE pacientes SET rgpd_consent=0, rgpd_data=NULL WHERE id IN (${semRgpd.join(',')})`);
      }
      D.gravarConfig('consent_demo', '1');
    });
  } catch (e) { console.error('demonstração dos documentos para assinar:', e.message); }
}

function ligar(s) {
  S = s;
  // o consentimento associado a cada tipo de tratamento edita-se pelo CRUD genérico (só administradores)
  if (!S.TABLES.servicos.cols.includes('consent_modelo_id')) S.TABLES.servicos.cols.push('consent_modelo_id');
  apoio(); demo();
  return module.exports;
}

module.exports = { ligar, rota, portalRota, imagem, resumoDe, preencher, MODELOS_BASE, NOTA_ASSINATURA, TIPOS, ASSIN_MAX };
