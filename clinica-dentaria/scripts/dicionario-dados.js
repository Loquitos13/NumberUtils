'use strict';
// Gera docs/certificacao/dicionario-dados.md a partir do esquema real (catálogo do Postgres: colunas, chaves estrangeiras, índices únicos, triggers).
// As descrições vivem aqui; uma coluna nova numa tabela descrita sai "por descrever" e o script termina com erro até alguém a descrever.
// Uso: node scripts/dicionario-dados.js   (test/dicionario.test.js falha se o ficheiro commitado estiver desatualizado)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESTINO = path.join(__dirname, '..', 'docs', 'certificacao', 'dicionario-dados.md');
const POR_DESCREVER = 'por descrever';

// tabela → [descrição da tabela, { coluna: descrição }]. As tabelas com colunas descritas saem em detalhe e têm de estar completas.
const T = {
  documentos: ['Cabeçalho de todos os documentos emitidos: faturas (FT, FS, FR), notas de crédito e débito (NC, ND), recibos (RG), orçamentos (OR) e pró-formas (PF). Depois de emitida, uma linha só muda de estado (anulação) e de contador de impressões; os triggers `fiscal_doc_upd` e `fiscal_doc_del` abortam o resto.', {
    id: 'Chave interna.',
    tipo: 'Tipo de documento, igual ao código SAF-T: FT, FS, FR, NC, ND (SalesInvoices), OR, PF (WorkingDocuments), RG (Payments). Nos legados pode aparecer RC.',
    numero: 'Identificação única impressa e exportada (InvoiceNo / DocumentNumber / PaymentRefNo): `TIPO IDENTIFICADOR/SEQ`, por exemplo `FR 2027/15`.',
    paciente_id: 'Paciente a quem o serviço foi prestado (→ pacientes.id).',
    entidade_id: 'Entidade ou seguro associado; é o adquirente quando o documento é faturado à entidade (→ entidades.id).',
    medico_id: 'Médico responsável pelos atos (→ medicos.id); serve as comissões, não é dado fiscal.',
    data: 'Data do documento, AAAA-MM-DD (InvoiceDate / WorkDate / TransactionDate). Entra na mensagem assinada.',
    total_base: 'Total sem IVA, líquido de descontos (NetTotal).',
    total_iva: 'Total de IVA (TaxPayable).',
    total: 'Total com IVA, 2 casas decimais (GrossTotal). Entra na mensagem assinada.',
    estado: '`emitido` (SAF-T N) ou `anulado` (SAF-T A). `emissao` só existe dentro da transação que emite o documento.',
    ref_documento_id: 'NC e ND: documento de origem (→ documentos.id).',
    notas: 'Observações impressas no documento.',
    user_id: 'Utilizador que emitiu (SourceID) (→ users.id).',
    criado_em: 'Data e hora de criação do registo (hora local do servidor).',
    serie_id: 'Série em que foi numerado (→ series_fiscais.id). Vazio só nos legados.',
    seq: 'Número sequencial dentro da série; é a parte depois da "/" em `numero` e a segunda parte do ATCUD.',
    hash: 'Assinatura RSA-SHA1 em Base64 (172 caracteres) da mensagem `data;system_entry_date;numero;total;hash do documento anterior da série`. Vazio nos recibos (RG), que não são assinados.',
    hash_control: 'Versão da chave privada que assinou (HashControl): 1, 2, …',
    system_entry_date: 'Data e hora de gravação, AAAA-MM-DDTHH:MM:SS, hora local sem zona (SystemEntryDate). Entra na mensagem assinada.',
    atcud: 'ATCUD sem o prefixo: `código de validação da série-seq`. `0` nas séries de preparação, que não têm código.',
    qr: 'Texto do código QR tal como foi gerado na emissão (campos A a R). Não se recalcula em reimpressões.',
    ambiente: '`preparacao` ou `producao`: ambiente da série à data da emissão.',
    legado: '1 = documento emitido antes da faturação certificada: sem assinatura, só de leitura, fora do SAF-T e dos triggers.',
    cliente_nome: 'Nome do adquirente à data da emissão (cópia; a 2.ª via sai igual mesmo que a ficha mude).',
    cliente_nif: 'NIF do adquirente à data da emissão; `999999990` = consumidor final.',
    cliente_morada: 'Morada do adquirente à data da emissão.',
    cliente_cp: 'Código postal do adquirente à data da emissão.',
    cliente_localidade: 'Localidade do adquirente à data da emissão.',
    cliente_pais: 'País do adquirente (ISO 3166-1 alfa-2), `PT` por omissão.',
    data_prestacao: 'Data em que o serviço foi prestado (TaxPointDate); igual a `data` se não for indicada.',
    origem: 'Documento que deu origem a este, por exemplo `OR P2026/3` (OrderReferences).',
    estado_em: 'Data e hora da anulação (InvoiceStatusDate).',
    estado_por: 'Utilizador que anulou (→ users.id).',
    estado_motivo: 'Motivo da anulação (Reason).',
    impressoes: 'Número de vezes que foi impresso: 0 → sai "Original"; depois "2.ª via". Só pode aumentar.',
    formacao: '1 = emitido em modo de formação: série própria, fora dos saldos, das estatísticas e do SAF-T.',
    emitente: 'Snapshot do emitente à data da emissão, em JSON: `clinica_nome`, `clinica_nif`, `clinica_morada`, `clinica_cp`, `clinica_telefone`, `clinica_email`, `clinica_ers`, `clinica_capital`, `clinica_crc` e `medico_nome`. A 2.ª via usa-o; vazio nos documentos anteriores a esta coluna e nos legados.',
  }],
  documento_linhas: ['Linhas dos documentos. Não se inserem, alteram nem apagam depois de o documento estar emitido (triggers `fiscal_lin_ins`, `fiscal_lin_upd`, `fiscal_lin_del`).', {
    id: 'Chave interna.',
    documento_id: 'Documento a que a linha pertence (→ documentos.id).',
    servico_id: 'Artigo da tabela de tratamentos (→ servicos.id); vazio em linhas livres.',
    tratamento_id: 'Ato clínico faturado nesta linha (→ tratamentos.id).',
    descricao: 'Designação impressa (ProductDescription / Description): a da tabela de tratamentos à data da emissão.',
    dente: 'Dente ou dentes a que o ato se refere (informativo).',
    qtd: 'Quantidade (Quantity), sempre > 0.',
    preco: 'Preço unitário sem IVA, antes do desconto.',
    desconto_pct: 'Desconto da linha em percentagem, 0 a 100. Uma oferta é uma linha com 100.',
    iva: 'Taxa de IVA em percentagem (TaxPercentage). 0 nos recibos.',
    total: 'Total da linha com IVA, depois do desconto.',
    iva_id: 'Linha da tabela de IVA usada (→ ivas.id).',
    isencao_cod: 'Código do motivo de isenção (TaxExemptionCode), por exemplo M07. Obrigatório com taxa 0, proibido com taxa > 0.',
    isencao_motivo: 'Texto do motivo de isenção (TaxExemptionReason), 6 a 60 caracteres, impresso no documento.',
    produto_codigo: 'Código do artigo no SAF-T (ProductCode): o código do serviço ou `S<id>`.',
    unidade: 'Unidade de medida (UnitOfMeasure), `UN` por omissão.',
    iva_codigo: 'Código da taxa no SAF-T e no QR (TaxCode): ISE, RED, INT ou NOR. Vazio nos recibos.',
    desconto_valor: 'Valor absoluto do desconto da linha (SettlementAmount).',
    oferta_motivo: 'Motivo da oferta quando a linha sai com desconto de 100 %: promoção, cortesia, garantia ou outro.',
    ref_documento: 'NC e ND: número do documento de origem (References/Reference).',
    ref_motivo: 'NC: motivo (devolução, desconto posterior, rescisão ou outro) (References/Reason).',
    regiao: 'Espaço fiscal da taxa à data da emissão (TaxCountryRegion): PT, PT-AC ou PT-MA. Vazio nos recibos e nas linhas anteriores a esta coluna (o SAF-T usa então a da tabela `ivas`).',
  }],
  pagamentos: ['Recebimentos: um registo por meio de pagamento de cada fatura-recibo, fatura simplificada ou recibo. Um recibo anulado deixa os seus pagamentos com estado `anulado`.', {
    id: 'Chave interna.',
    paciente_id: 'Paciente que pagou (→ pacientes.id).',
    documento_id: 'Fatura liquidada por este pagamento (→ documentos.id) (SourceDocumentID).',
    recibo_id: 'Documento que titula o recebimento: o recibo RG, ou a própria FR/FS (→ documentos.id).',
    data: 'Data do recebimento (PaymentDate).',
    valor: 'Valor recebido por este meio (PaymentAmount), sempre > 0.',
    metodo: 'Nome do meio de pagamento mostrado na aplicação (Numerário, Multibanco, MB WAY…).',
    notas: 'Observações.',
    estado: '`ativo` ou `anulado` (quando o documento que o titula foi anulado).',
    mecanismo: 'Código SAF-T do meio (PaymentMechanism): NU, CD, CC, TB, CH, MB, OU…',
  }],
  series_fiscais: ['Séries de numeração, uma por tipo de documento e identificador. Nunca se apagam: fecham-se. Guardam o último número e o último hash para encadear as assinaturas.', {
    id: 'Chave interna.',
    tipo_doc: 'Tipo de documento da série (tipoDoc na comunicação de séries): FT, FS, FR, NC, ND, OR, PF ou RG.',
    identificador: 'Identificador da série, até 35 caracteres, único por tipo sem distinguir maiúsculas; não se reutiliza. Por omissão o ano (`2027`), `P<ano>` em preparação e `F<ano>` em formação.',
    ambiente: '`preparacao` (sem validade fiscal) ou `producao`.',
    tipo_serie: '`N` normal ou `F` formação (tipoSerie).',
    classe: 'Classe do documento (classeDoc): SI faturação, WD documentos de conferência, PY recibos.',
    codigo_validacao: 'Código de validação atribuído pela AT ao comunicar a série; primeira parte do ATCUD. Não se altera depois do primeiro documento.',
    num_inicial: 'Primeiro número da série (numInicialSeq), 1 por omissão.',
    data_prevista: 'Data prevista de início de utilização comunicada à AT.',
    estado: '`A` ativa ou `F` fechada. Uma série fechada não se reabre.',
    ultimo: 'Último número emitido na série.',
    ultimo_hash: 'Assinatura do último documento; é o "hash anterior" do documento seguinte.',
    ultimo_system_entry: 'SystemEntryDate do último documento; serve para detetar o relógio atrasado.',
    criado_em: 'Data e hora de criação da série.',
    criado_por: 'Utilizador que a criou (→ users.id); vazio nas criadas pela aplicação.',
  }],
  fiscal_eventos: ['Registo dos acontecimentos fiscais: chave gerada, séries criadas e fechadas, códigos de validação, entrada em produção, alterações de configuração, exportações SAF-T, reposição de cópia detetada, falhas e relatos de integridade.', {
    id: 'Chave interna.',
    quando: 'Data e hora do acontecimento (hora local do servidor).',
    user_id: 'Utilizador que o provocou (→ users.id); vazio quando foi a aplicação (arranque).',
    tipo: 'Tipo de acontecimento, por exemplo `série criada`, `entrada em produção`, `reposição detetada`, `falha de integridade`.',
    detalhe: 'Texto com os pormenores (série, número, problema encontrado, relato do administrador).',
  }],
  pacientes: ['Fichas dos pacientes. Para a faturação contam o nome, o NIF e a morada, que são copiados para o documento na emissão. Havendo documentos emitidos, o NIF só se preenche se estava vazio.', {
    id: 'Chave interna; base do CustomerID no SAF-T.',
    numero: 'Número de processo na clínica.',
    nome: 'Nome completo; copiado para `documentos.cliente_nome`.',
    data_nasc: 'Data de nascimento.',
    genero: 'Género.',
    nif: 'NIF (validado pelo dígito de controlo); copiado para `documentos.cliente_nif`. Vazio → consumidor final.',
    sns: 'Número de utente do SNS.',
    cc: 'Número do documento de identificação.',
    telefone: 'Telefone fixo.',
    telemovel: 'Telemóvel.',
    email: 'Endereço de e-mail (envio de documentos).',
    morada: 'Morada; copiada para `documentos.cliente_morada`.',
    cod_postal: 'Código postal; copiado para `documentos.cliente_cp`.',
    localidade: 'Localidade; copiada para `documentos.cliente_localidade`.',
    profissao: 'Profissão.',
    razao_visita_id: 'Razão da primeira visita (→ razoes_visita.id).',
    medico_id: 'Médico assistente (→ medicos.id).',
    entidade_id: 'Entidade ou seguro do paciente (→ entidades.id); dá o desconto da entidade.',
    num_beneficiario: 'Número de beneficiário na entidade.',
    notas: 'Observações administrativas.',
    rgpd_consent: '1 = deu consentimento RGPD.',
    rgpd_data: 'Data do consentimento RGPD.',
    sms_ok: '1 = aceita SMS.',
    email_ok: '1 = aceita e-mail.',
    ativo: '1 = ficha ativa.',
    criado_em: 'Data e hora de criação da ficha.',
    titulo: 'Título de tratamento (Sr., Dra.…).',
    id_externo: 'Identificador no sistema de origem (importação).',
    nacionalidade: 'Nacionalidade.',
    idioma: 'Idioma de contacto.',
    contacto_emergencia: 'Nome do contacto de emergência.',
    telefone_emergencia: 'Telefone do contacto de emergência.',
    foto: 'Fotografia do paciente.',
    agregado_id: 'Agregado familiar (→ pacientes.id do titular).',
    responsavel_id: 'Encarregado (→ pacientes.id): a conta dele na Área do paciente vê e gere esta ficha. Só a receção e o administrador o definem; um dependente não é encarregado de ninguém.',
    conta_propria: 'Dependente com conta própria na Área do paciente (1 = entra com o seu e-mail e vê só a sua ficha). Só a receção e o administrador a permitem, e só com um e-mail que não está noutra ficha ativa.',
    alterado_por: 'Último utilizador que alterou a ficha (→ users.id).',
    alterado_em: 'Data e hora da última alteração.',
    origem: 'Como o paciente chegou à clínica (lista configurável do módulo Comercial; herdada do contacto que deu origem à ficha). Sem relevância fiscal.',
    seguro_validade: 'Data até à qual o seguro ou a convenção do paciente é válido; depois dela, os atos saem ao preço da clínica.',
  }],
  servicos: ['Tabela de tratamentos e preços: é a tabela de artigos (Product) do SAF-T. A designação de um serviço que já consta de documentos emitidos não se altera nem se apaga; desativa-se e cria-se outro.', {
    id: 'Chave interna.',
    codigo: 'Código do artigo (ProductCode), por exemplo `C001`.',
    nome: 'Designação (ProductDescription); bloqueada depois de haver documentos.',
    especialidade_id: 'Especialidade (→ especialidades.id).',
    preco: 'Preço de tabela sem IVA.',
    iva: 'Taxa de IVA em percentagem.',
    duracao_min: 'Duração prevista em minutos (agenda).',
    cor: 'Cor própria na agenda (#rrggbb); vazia = a da especialidade.',
    portal: '1 = o paciente pode marcar (ou pedir) este tratamento na Área do paciente; por omissão 0.',
    consent_modelo_id: 'Consentimento informado associado a este tipo de tratamento (→ consent_modelos.id): a ficha avisa quando o ato existe e o documento não está assinado.',
    categoria_clinica: 'Dados da especialidade que o ato pede (endodontia, implante, restauracao, ortodontia); vazio = nenhum.',
    modelo_nota_id: 'Modelo de nota clínica proposto ao registar o ato (→ notas_modelos.id).',
    por_dente: '1 = o ato regista-se por dente.',
    ativo: '1 = disponível para novos registos.',
    iva_id: 'Regime de IVA do artigo (→ ivas.id): taxa, código e motivo de isenção.',
    simbolo: 'Símbolo no odontograma.',
    atalho: '1 = aparece nos atalhos do odontograma.',
  }],
  ivas: ['Tabela de IVA (TaxTable): taxas do continente, Açores e Madeira, com o motivo de isenção das taxas a 0.', {
    id: 'Chave interna.',
    taxa: 'Taxa em percentagem (TaxPercentage).',
    descricao: 'Descrição (Description).',
    regiao: 'Espaço fiscal (TaxCountryRegion): PT, PT-AC ou PT-MA.',
    codigo: 'Código da taxa (TaxCode): ISE, RED, INT ou NOR.',
    isencao_cod: 'Código do motivo de isenção (M01…M99), só nas taxas a 0.',
    isencao_motivo: 'Texto legal do motivo de isenção, por exemplo `Isento artigo 9.º do CIVA`.',
    ativo: '1 = disponível.',
  }],
  users: ['Utilizadores da aplicação. O `id` é o SourceID dos documentos; um utilizador nunca se apaga, desativa-se.', {
    id: 'Chave interna (SourceID).',
    nome: 'Nome da pessoa.',
    login: 'Nome de utilizador.',
    pass_hash: 'Palavra-passe derivada com scrypt e sal aleatório; a palavra-passe em si não é guardada e ninguém a consegue ver.',
    perfil: 'Perfil de acesso: `admin`, `rececao`, `assistente` ou `medico`.',
    medico_id: 'Médico a que o utilizador corresponde (→ medicos.id), no perfil médico.',
    ativo: '1 = pode entrar.',
    totp: 'Verificação em dois passos, em JSON e cifrado: chave da aplicação de autenticação, último passo usado (um código não serve duas vezes) e resumos SHA-256 dos códigos de recuperação por usar.',
    totp_ativo: '1: a entrada desta conta pede o código da aplicação de autenticação.',
    aparencia: 'Opções de acessibilidade desta pessoa, em JSON: `texto` (100, 115, 130 ou 150 %), `fundo`, `negrito`, `espaco`, `contraste` e `parado`. NULL = as de origem.',
    trocar_pw: '1 = tem de escolher palavra-passe nova no próximo acesso (primeiro acesso ou reposição pelo administrador).',
  }],
  sessions: ['Sessões abertas (expiram ao fim de 12 horas).', {
    token: 'Resumo SHA-256 do identificador aleatório da sessão (o identificador só existe no cookie).',
    user_id: 'Utilizador da sessão (→ users.id).',
    criado_em: 'Data e hora do login.',
    formacao: '1 = sessão em modo de formação (ligado pelo administrador): os documentos emitidos nesta sessão saem nas séries de formação.',
  }],
  ficheiros: ['O que noutras versões eram ficheiros na pasta de dados: a chave privada de assinatura (`fiscal/chave-privada.pem`), os anexos dos pacientes (`anexos/<paciente>/…`) e o logótipo dos documentos (`logo.png`). Não é servida por nenhuma rota genérica nem vai no `clinica.sql`: a chave só é lida pelo núcleo fiscal e só sai na cópia de segurança (ZIP) do administrador, onde cada linha vai como um ficheiro com o seu caminho.', {
    caminho: 'Caminho que o ficheiro tinha na pasta de dados; é o nome com que vai na cópia de segurança.',
    conteudo: 'Os bytes do ficheiro.',
    mime: 'Tipo de conteúdo (image/png, application/pdf, application/x-pem-file…).',
    tamanho: 'Tamanho em bytes.',
    criado_em: 'Data e hora (com microssegundos) da última gravação; é por ela que as caches sabem que o ficheiro mudou.',
  }],
  logs: ['Registo de atividade: quem fez o quê e quando (emissões, anulações, cópias de segurança, atribuições…).', {
    id: 'Chave interna.',
    user_id: 'Utilizador (→ users.id).',
    acao: 'Ação, por exemplo `emitir FR` ou `anular documento`.',
    detalhe: 'Pormenor, por exemplo o número do documento.',
    data: 'Data e hora (hora local do servidor).',
  }],
  config: ['Configuração em pares chave/valor. Chaves fiscais: `clinica_*` (dados do emitente), `fiscal_cert_numero`, `fiscal_ambiente`, `fiscal_chave_versao`, `fiscal_produtor_nif`, `fiscal_produtor_nome`, `fiscal_mbway`, `fiscal_fs_limite`, `oferta_modo`, `oferta_isencao`, `fiscal_reposicoes` (contador de reposições de cópias), `fiscal_bloqueio`, `fiscal_integridade` (resultado da última verificação), `fiscal_integridade_aceites` e `cobranca_desde` (data em que a cobrança por consulta começou: os atos anteriores não contam como por cobrar).', {
    chave: 'Nome da definição.',
    valor: 'Valor, em texto.',
  }],
  entidades: ['Entidades e seguros (terceiros pagadores). Para faturar a uma entidade o NIF dela é obrigatório.', {
    id: 'Chave interna.',
    nome: 'Nome da entidade; copiado para `documentos.cliente_nome` quando o documento lhe é faturado.',
    nif: 'NIF da entidade.',
    desconto_pct: 'Desconto de tabela aplicado aos pacientes da entidade, em percentagem.',
portal: '1 = a entidade aparece ao paciente na Área do paciente, para indicar o seu seguro; por omissão 0.',
        comparticipacao_pct: 'Parte do valor do ato paga pela entidade (terceiro pagador), em percentagem; 0 = não comparticipa. O paciente é faturado pelo resto e a parte da entidade fica em `entidade_atos`.',
    morada: 'Morada da entidade; copiada para `documentos.cliente_morada` na fatura à entidade.',
    cod_postal: 'Código postal da entidade (→ `documentos.cliente_cp`).',
    localidade: 'Localidade da entidade (→ `documentos.cliente_localidade`).',
    ativo: '1 = disponível.',
    tipo: "Tipo de entidade: 'seguradora', 'subsistema', 'plano' ou 'outro'.",
    telefone: 'Telefone de contacto da entidade.',
    email: 'E-mail de contacto da entidade.',
    observacoes: 'Notas internas (como pedir autorizações, prazos de submissão).',
  }],
  orcamentos: ['Orçamentos em rascunho (editáveis). "Emitir" cria o documento OR assinado em `documentos`; daí em diante o orçamento não se altera.', {
    id: 'Chave interna.',
    numero: 'Número do rascunho (`Rascunho N`); o número fiscal está no documento OR.',
    paciente_id: 'Paciente (→ pacientes.id).',
    medico_id: 'Médico (→ medicos.id).',
    data: 'Data do orçamento.',
    validade: 'Data até à qual o orçamento é válido.',
    estado: 'Estado comercial: aberto, aceite, recusado…',
    notas: 'Observações.',
    total: 'Total com IVA.',
    documento_id: 'Documento OR emitido a partir deste rascunho (→ documentos.id).',
  }],
  orcamento_linhas: ['Linhas dos orçamentos em rascunho; copiadas para `documento_linhas` na emissão.', {
    id: 'Chave interna.',
    orcamento_id: 'Orçamento (→ orcamentos.id).',
    servico_id: 'Artigo da tabela de tratamentos (→ servicos.id).',
    tratamento_id: 'Ato do plano de tratamento (→ tratamentos.id).',
    descricao: 'Designação.',
    dente: 'Dente ou dentes.',
    qtd: 'Quantidade.',
    preco: 'Preço unitário sem IVA.',
    desconto_pct: 'Desconto em percentagem.',
    iva: 'Taxa de IVA em percentagem.',
    iva_id: 'Linha da tabela de IVA (→ ivas.id).',
    conv_entidade_id: 'Entidade cuja tabela de preços (convenção) foi aplicada a esta linha (→ entidades.id).',
    parte_entidade: 'Parte da linha a cargo da entidade, em euros, segundo a tabela dela (informativo: não entra na emissão).',
    parte_paciente: 'Parte da linha a cargo do paciente, em euros.',
  }],
  tratamentos: ['Atos clínicos do paciente (plano e realizados). Um ato feito fica ligado ao documento que o faturou, ou marcado como oferta.', {
    id: 'Chave interna.',
    paciente_id: 'Paciente (→ pacientes.id).',
    medico_id: 'Médico que fez ou vai fazer o ato (→ medicos.id).',
    servico_id: 'Artigo da tabela de tratamentos (→ servicos.id).',
    descricao: 'Designação do ato.',
    dente: 'Dente ou dentes.',
    faces: 'Faces do dente.',
    estado: 'Estado clínico: planeado, realizado; proposto (numa alternativa do plano por decidir) e arquivado (alternativa não escolhida).',
    data: 'Data em que foi feito (data da prestação).',
    preco: 'Preço sem IVA.',
    desconto_pct: 'Desconto em percentagem.',
    iva: 'Taxa de IVA em percentagem.',
    notas: 'Observações.',
    orcamento_id: 'Orçamento de onde veio (→ orcamentos.id).',
    documento_id: 'Fatura que o faturou (→ documentos.id); vazio = por faturar.',
    marcacao_id: 'Consulta em que foi feito (→ marcacoes.id).',
    criado_em: 'Data e hora de criação do registo.',
    iva_id: 'Regime de IVA (→ ivas.id).',
    oferta_motivo: 'Motivo da oferta, quando o ato foi oferecido.',
    oferta_por: 'Utilizador que registou a oferta (→ users.id).',
    oferta_em: 'Data e hora do registo da oferta.',
    cheque_id: 'Cheque-dentista que paga o ato (→ cheques_dentista.id); com ele o ato não fica por cobrar ao paciente.',
    conv_entidade_id: 'Entidade cuja tabela de preços (convenção) foi aplicada ao ato (→ entidades.id); vazio = preço da clínica.',
    conv_codigo: 'Código do ato na tabela da entidade.',
    parte_entidade: 'Parte do valor do ato a cargo da entidade, em euros, segundo a tabela dela (registo de controlo; não altera a cobrança).',
    parte_paciente: 'Parte do valor do ato a cargo do paciente, em euros.',
    conv_estado: "Controlo, marcado à mão, do valor a receber da entidade: 'por_faturar' (ou vazio), 'faturado', 'recebido'. Não emite documentos.",
    conv_estado_em: 'Data e hora da última mudança de `conv_estado`.',
    conv_ref: 'Referência livre desse controlo (n.º da fatura ou do lote no portal da entidade).',
    ajuste_motivo: 'Motivo (opcional) do valor alterado por quem cobrou; o valor em si entra pelo desconto do ato (desconto_pct). Não vai para o documento fiscal.',
    feito_em: 'Momento em que o ato foi dado como feito (escrito só pelo servidor). Quem o registou pode desfazê-lo no próprio dia, enquanto não houver documento.',
    feito_por: 'Utilizador que deu o ato como feito (escrito só pelo servidor).',
    preco_original: 'Preço de tabela de um ato que foi cobrado ACIMA dele: ao cobrar, o preço do ato (preco) sobe para o valor cobrado e o que tinha fica aqui, para a auditoria. Vazio nos restantes.',
    dados_clinicos: 'Dados da especialidade pedidos pelo tipo de tratamento (JSON validado: endodontia, implante com lote e UDI, restauração, ortodontia); sem relevância fiscal.',
    fase: 'Fase do plano de tratamento (1, 2, …); vazio = sem fase.',
    alternativa: 'Alternativa do plano a que o ato pertence (A, B, …); enquanto não é escolhida o estado é `proposto`, e os atos das outras ficam `arquivado`.',
  }],
  cheques_dentista: ['Cheques-dentista (PNPSO, SNS) dos pacientes. Cada cheque é faturado de uma vez à entidade pagadora configurada (fatura normal, sem regras fiscais próprias); o paciente não paga os atos ligados ao cheque.', {
    id: 'Identificador interno.',
    paciente_id: 'Paciente titular do cheque (→ pacientes.id).',
    numero: 'Número do cheque, como vem impresso; único.',
    tipo: 'Grupo do programa: crianca_jovem, gravida, idoso_csi, vih ou pipco.',
    ordem: 'Ordem do cheque no ano (1.º, 2.º…), quando se sabe.',
    data_emissao: 'Data de emissão do cheque, quando se sabe.',
    validade: 'Último dia em que o cheque pode ser utilizado.',
    valor: 'Valor do cheque em euros (o que se fatura à entidade pagadora).',
    medico_id: 'Médico que trata o paciente pelo cheque (→ medicos.id).',
    estado: 'por_utilizar, em_tratamento, utilizado, faturado, pago, caducado ou anulado.',
    documento_id: 'Fatura emitida à entidade pagadora (→ documentos.id).',
    pago_em: 'Data em que o SNS pagou.',
    pago_metodo: 'Meio do recebimento.',
    notas: 'Observações (inclui o motivo da anulação).',
    criado_por: 'Utilizador que registou o cheque (→ users.id).',
    criado_em: 'Data e hora do registo.',
    alterado_por: 'Utilizador da última alteração (→ users.id).',
    alterado_em: 'Data e hora da última alteração.',
  }],
  entidade_atos: ['Terceiros pagadores: a parte de cada ato que cabe à entidade do paciente. Só leva inserções (triggers `fiscal_entato_upd`, `fiscal_entato_del`): o registo com `fatura_id` vazio é o "a faturar à entidade"; faturar insere outro registo com a fatura. Um registo conta enquanto o ato estiver ligado à fatura do paciente que o gerou e ela não estiver anulada.', {
    id: 'Identificador interno.',
    entidade_id: 'Entidade que comparticipa (→ entidades.id).',
    tratamento_id: 'Ato comparticipado (→ tratamentos.id).',
    documento_id: 'Fatura do paciente que gerou o registo (→ documentos.id).',
    fatura_id: 'Fatura emitida à entidade com este ato (→ documentos.id); vazio = por faturar.',
    valor: 'Parte da entidade, em euros, com IVA.',
    criado_em: 'Data e hora do registo.',
  }],
  adiantamento_abates: ['Quanto de cada fatura-recibo de adiantamento foi abatido, e em que ato.', {
    id: 'Identificador interno.',
    adiantamento_id: 'Fatura-recibo de adiantamento abatida (→ documentos.id).',
    documento_id: 'Fatura onde o abate saiu como desconto (→ documentos.id), incluindo a fatura final de total 0 quando o adiantamento cobre o ato inteiro; vazio só em registos de versões anteriores, que não emitiam essa fatura.',
    tratamento_id: 'Ato a que o abate foi aplicado (→ tratamentos.id).',
    valor: 'Valor abatido, em euros.',
  }],
  // tabelas sem dados fiscais: só a descrição da tabela
  anamnese: ['Anamnese antiga do paciente (texto).'], anamnese_perguntas: ['Perguntas da anamnese definidas pelo administrador.'], anamnese_respostas: ['Respostas de cada paciente à anamnese.'],
  anexos: ['Ficheiros do paciente (RX, fotografias, consentimentos); o conteúdo fica na tabela `ficheiros`, com o caminho `anexos/` + `ficheiro`.'],
  tentativas_login: ['Falhas de login recentes por endereço, por conta e por conta+endereço (bloqueio temporário); as entradas expiram ao fim de 15 minutos.'],
  pedidos_recentes: ['Documentos emitidos nos últimos segundos, para recusar o mesmo pedido repetido (duplo clique, reenvio); as entradas expiram em segundos.'], armazens: ['Armazéns de stock.'], bloqueios: ['Bloqueios de agenda (férias, ausências).'],
  dentes_condicoes: ['Condições de cada dente no odontograma.'], especialidades: ['Especialidades clínicas (com a cor que os seus tratamentos têm na agenda).'], estados: ['Estados das consultas e cores.'], feriados: ['Feriados.'], gabinetes: ['Gabinetes.'],
  laboratorios: ['Laboratórios de prótese.'], lista_espera: ['Lista de espera.'], marcacoes: ['Consultas marcadas na agenda.'], medicos: ['Médicos (comissão; a coluna `cor` deixou de se usar).'], movimentos_stock: ['Entradas, saídas e ajustes de stock.'],
  notas_clinicas: ['Notas clínicas.'], pacientes_medicos: ['Atribuição de pacientes a médicos (controlo de acesso do perfil médico).'], perio_exames: ['Exames periodontais.'], produtos: ['Produtos de stock (consumíveis; não são artigos de faturação).'],
  proteses: ['Trabalhos de laboratório.'], razoes_visita: ['Razões da primeira visita.'], series: ['Numeração dos documentos anteriores à faturação certificada (legado); os documentos novos usam `series_fiscais`.'],
  sms_historico: ['Histórico de SMS e e-mails enviados (com a origem: envio manual, automatismo ou campanha).'], sms_modelos: ['Modelos de mensagens.'],
  // Comercial (CRM) — sem relevância fiscal
  contactos: ['Comercial: pessoas que contactaram a clínica e ainda não são (ou acabam de passar a ser) pacientes. Estado no funil (novo, contactado, agendado, compareceu, perdido), origem, próxima ação, consentimento RGPD (data e texto) e, depois de marcar consulta, a ficha (→ pacientes.id) e a marcação (→ marcacoes.id).'],
  interacoes: ['Comercial: histórico de contactos por pessoa (chamada, SMS, e-mail, WhatsApp, presencial, nota), com resultado, quem registou e quando; liga a um contacto do funil e/ou a um paciente.'],
  seguimentos: ['Comercial: o que a receção já tratou, adiou ou deu como perdido na lista «Hoje». Uma linha por assunto (`chave`, por exemplo `f:<marcação>` para uma falta); `ate` é a data até à qual o assunto fica fora da lista.'],
  campanhas: ['Comercial: campanhas de mensagens enviadas — nome, segmento (filtros em JSON), modelo, canais, quantos ficaram de fora por falta de consentimento ou de contacto, quem enviou e quando.'],
  campanha_destinatarios: ['Comercial: a quem cada campanha foi enviada (paciente ou contacto), por que canal, para que destino e com que resultado. As mensagens a pacientes ficam também em `sms_historico`.'],
  envios_automaticos: ['Mensagens automáticas já decididas (falta, aniversário, revisão, pós-consulta): a chave única impede o envio a dobrar.'],
  // Área do paciente (portal) — sem relevância fiscal
  portal_codigos: ['Área do paciente: ligações de uso único para definir a palavra-passe (1 hora; 24 horas no convite da receção) e códigos de 6 dígitos para confirmar um e-mail ou telemóvel novo (10 minutos). Guarda o destino e só o resumo do token ou do código, as tentativas e se já foi usado; não vão na cópia de segurança.'],
  portal_sessoes: ['Área do paciente: sessões abertas (resumo SHA-256 do token do cookie, a ficha dona da conta, a pessoa escolhida — ela ou um dependente —, início e última atividade). Terminam com 30 minutos sem atividade ou 12 horas; não vão na cópia de segurança.'],
  acessos_fichas: ['Quem abriu a ficha de quem: uma linha por utilizador, paciente e dia. Guardam-se dois anos. Vê-se em Configuração › Segurança.'],
  portal_contas: ['Área do paciente: a palavra-passe da conta de cada ficha (resumo scrypt com sal, o mesmo esquema das contas internas) e quando foi definida. A conta é o e-mail da ficha; os dependentes entram pela conta do encarregado.'],
  portal_alteracoes: ['Área do paciente: desmarcações e mudanças de data feitas pelo paciente (ou pedidas por ele), para os limites de abuso — mudanças por consulta e desmarcações em 30 dias.', {
    id: 'Identificador do registo.', paciente_id: 'Paciente da consulta (→ pacientes.id).', marcacao_id: 'Consulta alterada (→ marcacoes.id).', tipo: "'desmarcar' ou 'remarcar'.", t: 'Momento (milissegundos desde 1970).' }],
  importacoes: ['Importações de fichas a partir de um ficheiro de outro programa: quem, quando, as contagens, as colunas escolhidas e o relatório linha a linha. O ficheiro carregado não fica guardado.'],
  notas_modelos: ['Modelos de nota clínica: texto com campos de escolha `[a|b]` e campos livres `[…]`, que o médico preenche ao escrever a nota. Sem relevância fiscal.'],
  importacao_fichas: ['Fichas que cada importação criou ou completou (com os campos preenchidos): é o que permite desfazer a última importação.'],
  consent_modelos: ['Modelos de documentos para assinar (consentimento informado, RGPD, autorização de imagem, outros): título, tipo, texto com campos ({paciente}, {data}, {medico}, {tratamento}, {clinica}), se o profissional também assina, e a chave do modelo de fábrica de onde veio.'],
  consent_docs: ['Documentos para assinar de cada paciente: consentimentos, RGPD, autorização de imagem, anamnese preenchida pelo paciente e aceitação de orçamento. Guarda o texto final, a via (clínica ou Área do paciente), o estado (pendente, assinado, recusado, anulado), quem assinou (e o encarregado), as imagens das assinaturas, a data e hora, o utilizador da sessão ou o endereço, e o resumo SHA-256 do conjunto. O trigger `consent_docs_imutavel` impede alterar ou apagar um documento que já não esteja pendente (passa só a anulação e a validação da anamnese).'],
  portal_pacientes: ['Área do paciente: por paciente, o último acesso e o seguro que o próprio indicou e a receção ainda não validou (entidade e n.º de beneficiário); a entidade da ficha só muda quando a receção valida.'],
  tarefas: ['Tarefas da equipa (recados internos): o texto, para quem é (uma pessoa, um perfil ou toda a equipa), data-limite e paciente opcionais, quem a criou e quem a deu por feita. Sem relevância fiscal.'],
  // frente ENTIDADES (ronda 4) — registos de controlo, sem relevância fiscal
  convencao_precos: ['Tabela de preços por entidade (convenção): por tratamento, o preço convencionado, a parte da entidade (em euros ou em percentagem), o código do ato na entidade e se exige autorização. Serve para propor o preço do ato; não emite nada.'],
  autorizacoes: ['Pedidos de autorização a entidades, por ato ou por orçamento: por pedir, pedida, aprovada (com número) ou recusada, com as datas. Não se apagam: anulam-se com motivo.'],
  equipamentos: ['Registos de qualidade: equipamentos da clínica (autoclave, radiologia, compressor…), com a data e a validade do registo da prática de radiologia nos de RX.'],
  equipamento_registos: ['Registos de qualidade: manutenções, calibrações e testes de cada equipamento, com a data da próxima. Não se apagam: anulam-se com motivo.'],
  esterilizacao_ciclos: ['Registos de qualidade: ciclos de esterilização (autoclave, n.º do ciclo, tipo, indicadores físico, químico e biológico, resultado, operador). Não se apagam: anulam-se com motivo.'],
  encomendas: ['Encomendas a fornecedores (rascunho, enviada, recebida, anulada). A receção dá entrada em `movimentos_stock`. Não são documentos fiscais.'],
  encomenda_linhas: ['Linhas das encomendas: artigo, quantidade pedida e, na receção, quantidade recebida, lote e validade.'],
  // mensagens que trabalham sozinhas (automacoes.js) — sem relevância fiscal
  retornos: ['Chamadas de retorno: uma linha por paciente e por ciclo (`ref` é o dia da última consulta), com a data de cada passo — e-mail, SMS, entrada na lista de telefonemas do Comercial — e como fechou (marcou consulta ou deixou de autorizar mensagens).'],
  vaga_avisos: ['Lista de espera: vagas livres da agenda avisadas a quem está à espera (médico, início e fim, quem avisou e quando). `paciente_id` é quem ficou com a vaga — o primeiro a aceitar — e `marcacao_id` a marcação criada.'],
  vaga_convites: ['Lista de espera: a quem cada aviso de vaga foi enviado. Guarda só o resumo SHA-256 do token da ligação «Quero esta vaga»; serve também para o limite de 2 avisos por pessoa e por dia. Quem carrega em «Quero esta vaga» fica com um pedido (pendente, por ordem), que a receção ou o administrador aceitam ou recusam; um pedido decidido pode voltar a pendente (quem e quando). A receção pode também dar a vaga a alguém da lista de espera que não pediu (direto; sem aviso, a data de envio fica vazia).'],
  avaliacoes: ['Pedidos de avaliação enviados depois da consulta e a resposta do paciente: nota de 1 a 5 e, nas notas de 1 a 3, o comentário (só para a clínica). Um pedido por marcação; guarda só o resumo SHA-256 do token da ligação. O administrador revê cada resposta (por rever, aceite, arquivada) e pode registar à mão as que chegam por outra via (origem e quem registou).'],
  cancelamentos: ['Pacientes e contactos que pediram, pela ligação de uma mensagem, para deixar de receber mensagens.'],
};
// ordem das tabelas em detalhe: primeiro as fiscais, depois as de apoio
const ORDEM = ['documentos', 'documento_linhas', 'pagamentos', 'series_fiscais', 'fiscal_eventos', 'pacientes', 'servicos', 'ivas', 'entidades', 'tratamentos', 'orcamentos', 'orcamento_linhas', 'users', 'sessions', 'logs', 'config'];

// devolve { md, porDescrever: ['tabela.coluna', …] } a partir da base aberta por ../db (DATA_DIR tem de estar definido antes)
function gerar() {
  const D = require('../db');
  const tabelas = D.tabelas().sort();
  const porDescrever = [];
  const cel = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const o = ['# Dicionário de dados', '',
    'Ficheiro gerado por `node scripts/dicionario-dados.js` a partir do esquema da base de dados (Postgres). Não o edite à mão: altere as descrições no script e volte a gerá-lo.',
    '', 'Convenções: datas em texto `AAAA-MM-DD`; data e hora em `AAAA-MM-DDTHH:MM:SS` ou `AAAA-MM-DD HH:MM:SS`, hora local do servidor; valores em euros (double precision); `→ tabela.coluna` indica uma chave estrangeira; entre parênteses, o elemento correspondente do SAF-T (PT) 1.04_01.', ''];

  o.push('## Tabelas de faturação e de apoio', '');
  const detalhadas = [...ORDEM.filter(t => tabelas.includes(t)), ...tabelas.filter(t => !ORDEM.includes(t) && (!T[t] || T[t][1]))];
  for (const t of detalhadas) {
    const [desc, cols = {}] = T[t] || [];
    if (!desc) porDescrever.push(t);
    o.push(`### ${t}`, '', desc || `_${POR_DESCREVER}_`, '', '| Coluna | Tipo | Obrigatória | Omissão | Descrição |', '|---|---|---|---|---|');
    const fks = Object.fromEntries(D.all(`SELECT k.column_name de, u.table_name || '.' || u.column_name para FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage k ON k.constraint_name=tc.constraint_name AND k.table_name=tc.table_name
      JOIN information_schema.constraint_column_usage u ON u.constraint_name=tc.constraint_name
      WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public' AND tc.table_name=?`, t).map(f => [f.de, f.para]));
    for (const c of D.colunas(t)) {
      if (!cols[c.name]) porDescrever.push(`${t}.${c.name}`);
      const fk = fks[c.name] && !String(cols[c.name] || '').includes(`→ ${fks[c.name]}`) ? ` (→ ${fks[c.name]})` : '';
      o.push(`| \`${c.name}\`${c.pk ? ' (chave)' : ''} | ${c.type || ''} | ${c.notnull || c.pk ? 'sim' : ''} | ${c.dflt_value == null ? '' : '`' + cel(c.dflt_value) + '`'} | ${cel(cols[c.name] || `**${POR_DESCREVER}**`)}${fk} |`);
    }
    const idx = D.all(`SELECT (SELECT string_agg(pg_get_indexdef(i.indexrelid, k, true), ', ' ORDER BY k) FROM generate_series(1, i.indnkeyatts) k) cols
      FROM pg_index i WHERE i.indrelid=?::text::regclass AND i.indisunique AND NOT i.indisprimary ORDER BY i.indexrelid`, t).map(i => i.cols);
    if (idx.length) o.push('', 'Únicos: ' + idx.map(i => `(${i})`).join('; ') + '.');
    o.push('');
  }

  o.push('## Triggers (imutabilidade dos documentos emitidos)', '', '| Trigger | Tabela | Quando dispara |', '|---|---|---|');
  const QUANDO = { fiscal_doc_upd: 'UPDATE de um documento emitido que altere qualquer coluna além de `estado` (só emitido → anulado, com `estado_em`, `estado_por`, `estado_motivo`) e `impressoes` (só para aumentar).',
    fiscal_doc_del: 'DELETE de um documento que não seja legado.', fiscal_lin_ins: 'INSERT de uma linha num documento já emitido.',
    fiscal_lin_upd: 'UPDATE de uma linha de um documento já emitido (ou que a mude para um).', fiscal_lin_del: 'DELETE de uma linha de um documento que não seja legado.',
    fiscal_pag_upd: 'UPDATE de um pagamento de um documento não legado que não seja a passagem de `estado` de ativo a anulado.', fiscal_pag_del: 'DELETE de um pagamento de um documento não legado.',
    fiscal_serie_upd: 'UPDATE de uma série que faça recuar `ultimo`, ou que mude `codigo_validacao` depois do primeiro documento da série.',
    fiscal_ev_upd: 'Qualquer UPDATE no registo de eventos fiscais.', fiscal_ev_del: 'Qualquer DELETE no registo de eventos fiscais.',
    fiscal_abate_upd: 'Qualquer UPDATE num abate de adiantamento (desfaz-se inserindo o simétrico).', fiscal_abate_del: 'Qualquer DELETE num abate de adiantamento.',
    fiscal_entato_upd: 'Qualquer UPDATE num registo de comparticipação de entidade.', fiscal_entato_del: 'Qualquer DELETE num registo de comparticipação de entidade.' };
  for (const g of D.all('SELECT tgname "name", tgrelid::regclass::text tbl_name FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1')) {
    if (!QUANDO[g.name]) porDescrever.push(`trigger ${g.name}`);
    o.push(`| \`${g.name}\` | ${g.tbl_name} | ${QUANDO[g.name] || `**${POR_DESCREVER}**`} |`);
  }
  o.push('', 'Todos abortam a instrução com a mensagem `Documento emitido: não pode ser alterado nem apagado`.', '');

  o.push('## Outras tabelas (sem dados de faturação)', '', '| Tabela | Descrição | Colunas |', '|---|---|---|');
  for (const t of tabelas.filter(x => !detalhadas.includes(x))) {
    o.push(`| \`${t}\` | ${cel(T[t][0])} | ${D.colunas(t).map(c => c.name).join(', ')} |`);
  }
  o.push('');
  if (porDescrever.length) o.push(`> Por descrever: ${porDescrever.join(', ')}`, '');
  return { md: o.join('\n'), porDescrever };
}

module.exports = { gerar, DESTINO };

if (require.main === module) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinica-dicionario-'));
  process.env.DATA_DIR = dir; process.env.ADMIN_PASSWORD ||= 'dicionario'; // base nova e vazia: só interessa o esquema
  let r;
  try { r = gerar(); require('../db').db.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  fs.writeFileSync(DESTINO, r.md);
  console.log(`${path.relative(process.cwd(), DESTINO)} gerado`);
  if (r.porDescrever.length) { console.error(`Por descrever (${r.porDescrever.length}): ${r.porDescrever.join(', ')}`); process.exit(1); }
}
