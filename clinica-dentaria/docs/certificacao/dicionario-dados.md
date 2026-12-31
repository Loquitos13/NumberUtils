# Dicionário de dados

Ficheiro gerado por `node scripts/dicionario-dados.js` a partir do esquema da base de dados (Postgres). Não o edite à mão: altere as descrições no script e volte a gerá-lo.

Convenções: datas em texto `AAAA-MM-DD`; data e hora em `AAAA-MM-DDTHH:MM:SS` ou `AAAA-MM-DD HH:MM:SS`, hora local do servidor; valores em euros (double precision); `→ tabela.coluna` indica uma chave estrangeira; entre parênteses, o elemento correspondente do SAF-T (PT) 1.04_01.

## Tabelas de faturação e de apoio

### documentos

Cabeçalho de todos os documentos emitidos: faturas (FT, FS, FR), notas de crédito e débito (NC, ND), recibos (RG), orçamentos (OR) e pró-formas (PF). Depois de emitida, uma linha só muda de estado (anulação) e de contador de impressões; os triggers `fiscal_doc_upd` e `fiscal_doc_del` abortam o resto.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `tipo` | text |  |  | Tipo de documento, igual ao código SAF-T: FT, FS, FR, NC, ND (SalesInvoices), OR, PF (WorkingDocuments), RG (Payments). Nos legados pode aparecer RC. |
| `numero` | text |  |  | Identificação única impressa e exportada (InvoiceNo / DocumentNumber / PaymentRefNo): `TIPO IDENTIFICADOR/SEQ`, por exemplo `FR 2027/15`. |
| `paciente_id` | integer |  |  | Paciente a quem o serviço foi prestado (→ pacientes.id). |
| `entidade_id` | integer |  |  | Entidade ou seguro associado; é o adquirente quando o documento é faturado à entidade (→ entidades.id). |
| `medico_id` | integer |  |  | Médico responsável pelos atos (→ medicos.id); serve as comissões, não é dado fiscal. |
| `data` | text |  |  | Data do documento, AAAA-MM-DD (InvoiceDate / WorkDate / TransactionDate). Entra na mensagem assinada. |
| `total_base` | double precision |  | `0` | Total sem IVA, líquido de descontos (NetTotal). |
| `total_iva` | double precision |  | `0` | Total de IVA (TaxPayable). |
| `total` | double precision |  | `0` | Total com IVA, 2 casas decimais (GrossTotal). Entra na mensagem assinada. |
| `estado` | text |  | `'emitido'::text` | `emitido` (SAF-T N) ou `anulado` (SAF-T A). `emissao` só existe dentro da transação que emite o documento. |
| `ref_documento_id` | integer |  |  | NC e ND: documento de origem (→ documentos.id). |
| `notas` | text |  |  | Observações impressas no documento. |
| `user_id` | integer |  |  | Utilizador que emitiu (SourceID) (→ users.id). |
| `criado_em` | text |  | `agora()` | Data e hora de criação do registo (hora local do servidor). |
| `serie_id` | integer |  |  | Série em que foi numerado (→ series_fiscais.id). Vazio só nos legados. |
| `seq` | integer |  |  | Número sequencial dentro da série; é a parte depois da "/" em `numero` e a segunda parte do ATCUD. |
| `hash` | text |  |  | Assinatura RSA-SHA1 em Base64 (172 caracteres) da mensagem `data;system_entry_date;numero;total;hash do documento anterior da série`. Vazio nos recibos (RG), que não são assinados. |
| `hash_control` | text |  |  | Versão da chave privada que assinou (HashControl): 1, 2, … |
| `system_entry_date` | text |  |  | Data e hora de gravação, AAAA-MM-DDTHH:MM:SS, hora local sem zona (SystemEntryDate). Entra na mensagem assinada. |
| `atcud` | text |  |  | ATCUD sem o prefixo: `código de validação da série-seq`. `0` nas séries de preparação, que não têm código. |
| `qr` | text |  |  | Texto do código QR tal como foi gerado na emissão (campos A a R). Não se recalcula em reimpressões. |
| `ambiente` | text |  |  | `preparacao` ou `producao`: ambiente da série à data da emissão. |
| `legado` | integer |  | `0` | 1 = documento emitido antes da faturação certificada: sem assinatura, só de leitura, fora do SAF-T e dos triggers. |
| `cliente_nome` | text |  |  | Nome do adquirente à data da emissão (cópia; a 2.ª via sai igual mesmo que a ficha mude). |
| `cliente_nif` | text |  |  | NIF do adquirente à data da emissão; `999999990` = consumidor final. |
| `cliente_morada` | text |  |  | Morada do adquirente à data da emissão. |
| `cliente_cp` | text |  |  | Código postal do adquirente à data da emissão. |
| `cliente_localidade` | text |  |  | Localidade do adquirente à data da emissão. |
| `cliente_pais` | text |  |  | País do adquirente (ISO 3166-1 alfa-2), `PT` por omissão. |
| `data_prestacao` | text |  |  | Data em que o serviço foi prestado (TaxPointDate); igual a `data` se não for indicada. |
| `origem` | text |  |  | Documento que deu origem a este, por exemplo `OR P2026/3` (OrderReferences). |
| `estado_em` | text |  |  | Data e hora da anulação (InvoiceStatusDate). |
| `estado_por` | integer |  |  | Utilizador que anulou (→ users.id). |
| `estado_motivo` | text |  |  | Motivo da anulação (Reason). |
| `impressoes` | integer |  | `0` | Número de vezes que foi impresso: 0 → sai "Original"; depois "2.ª via". Só pode aumentar. |
| `formacao` | integer |  | `0` | 1 = emitido em modo de formação: série própria, fora dos saldos, das estatísticas e do SAF-T. |
| `emitente` | text |  |  | Snapshot do emitente à data da emissão, em JSON: `clinica_nome`, `clinica_nif`, `clinica_morada`, `clinica_cp`, `clinica_telefone`, `clinica_email`, `clinica_ers`, `clinica_capital`, `clinica_crc` e `medico_nome`. A 2.ª via usa-o; vazio nos documentos anteriores a esta coluna e nos legados. |

Únicos: (serie_id, seq).

### documento_linhas

Linhas dos documentos. Não se inserem, alteram nem apagam depois de o documento estar emitido (triggers `fiscal_lin_ins`, `fiscal_lin_upd`, `fiscal_lin_del`).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `documento_id` | integer |  |  | Documento a que a linha pertence (→ documentos.id). |
| `servico_id` | integer |  |  | Artigo da tabela de tratamentos (→ servicos.id); vazio em linhas livres. |
| `tratamento_id` | integer |  |  | Ato clínico faturado nesta linha (→ tratamentos.id). |
| `descricao` | text |  |  | Designação impressa (ProductDescription / Description): a da tabela de tratamentos à data da emissão. |
| `dente` | text |  |  | Dente ou dentes a que o ato se refere (informativo). |
| `qtd` | double precision |  | `1` | Quantidade (Quantity), sempre > 0. |
| `preco` | double precision |  | `0` | Preço unitário sem IVA, antes do desconto. |
| `desconto_pct` | double precision |  | `0` | Desconto da linha em percentagem, 0 a 100. Uma oferta é uma linha com 100. |
| `iva` | double precision |  | `0` | Taxa de IVA em percentagem (TaxPercentage). 0 nos recibos. |
| `total` | double precision |  | `0` | Total da linha com IVA, depois do desconto. |
| `iva_id` | integer |  |  | Linha da tabela de IVA usada (→ ivas.id). |
| `isencao_cod` | text |  |  | Código do motivo de isenção (TaxExemptionCode), por exemplo M07. Obrigatório com taxa 0, proibido com taxa > 0. |
| `isencao_motivo` | text |  |  | Texto do motivo de isenção (TaxExemptionReason), 6 a 60 caracteres, impresso no documento. |
| `produto_codigo` | text |  |  | Código do artigo no SAF-T (ProductCode): o código do serviço ou `S<id>`. |
| `unidade` | text |  | `'UN'::text` | Unidade de medida (UnitOfMeasure), `UN` por omissão. |
| `iva_codigo` | text |  |  | Código da taxa no SAF-T e no QR (TaxCode): ISE, RED, INT ou NOR. Vazio nos recibos. |
| `desconto_valor` | double precision |  | `0` | Valor absoluto do desconto da linha (SettlementAmount). |
| `oferta_motivo` | text |  |  | Motivo da oferta quando a linha sai com desconto de 100 %: promoção, cortesia, garantia ou outro. |
| `ref_documento` | text |  |  | NC e ND: número do documento de origem (References/Reference). |
| `ref_motivo` | text |  |  | NC: motivo (devolução, desconto posterior, rescisão ou outro) (References/Reason). |
| `regiao` | text |  |  | Espaço fiscal da taxa à data da emissão (TaxCountryRegion): PT, PT-AC ou PT-MA. Vazio nos recibos e nas linhas anteriores a esta coluna (o SAF-T usa então a da tabela `ivas`). |

### pagamentos

Recebimentos: um registo por meio de pagamento de cada fatura-recibo, fatura simplificada ou recibo. Um recibo anulado deixa os seus pagamentos com estado `anulado`.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `paciente_id` | integer |  |  | Paciente que pagou (→ pacientes.id). |
| `documento_id` | integer |  |  | Fatura liquidada por este pagamento (→ documentos.id) (SourceDocumentID). |
| `recibo_id` | integer |  |  | Documento que titula o recebimento: o recibo RG, ou a própria FR/FS (→ documentos.id). |
| `data` | text |  |  | Data do recebimento (PaymentDate). |
| `valor` | double precision |  |  | Valor recebido por este meio (PaymentAmount), sempre > 0. |
| `metodo` | text |  |  | Nome do meio de pagamento mostrado na aplicação (Numerário, Multibanco, MB WAY…). |
| `notas` | text |  |  | Observações. |
| `estado` | text |  | `'ativo'::text` | `ativo` ou `anulado` (quando o documento que o titula foi anulado). |
| `mecanismo` | text |  |  | Código SAF-T do meio (PaymentMechanism): NU, CD, CC, TB, CH, MB, OU… |

### series_fiscais

Séries de numeração, uma por tipo de documento e identificador. Nunca se apagam: fecham-se. Guardam o último número e o último hash para encadear as assinaturas.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `tipo_doc` | text |  |  | Tipo de documento da série (tipoDoc na comunicação de séries): FT, FS, FR, NC, ND, OR, PF ou RG. |
| `identificador` | text |  |  | Identificador da série, até 35 caracteres, único por tipo sem distinguir maiúsculas; não se reutiliza. Por omissão o ano (`2027`), `P<ano>` em preparação e `F<ano>` em formação. |
| `ambiente` | text |  | `'preparacao'::text` | `preparacao` (sem validade fiscal) ou `producao`. |
| `tipo_serie` | text |  | `'N'::text` | `N` normal ou `F` formação (tipoSerie). |
| `classe` | text |  |  | Classe do documento (classeDoc): SI faturação, WD documentos de conferência, PY recibos. |
| `codigo_validacao` | text |  |  | Código de validação atribuído pela AT ao comunicar a série; primeira parte do ATCUD. Não se altera depois do primeiro documento. |
| `num_inicial` | integer |  | `1` | Primeiro número da série (numInicialSeq), 1 por omissão. |
| `data_prevista` | text |  |  | Data prevista de início de utilização comunicada à AT. |
| `estado` | text |  | `'A'::text` | `A` ativa ou `F` fechada. Uma série fechada não se reabre. |
| `ultimo` | integer |  | `0` | Último número emitido na série. |
| `ultimo_hash` | text |  |  | Assinatura do último documento; é o "hash anterior" do documento seguinte. |
| `ultimo_system_entry` | text |  |  | SystemEntryDate do último documento; serve para detetar o relógio atrasado. |
| `criado_em` | text |  | `agora()` | Data e hora de criação da série. |
| `criado_por` | integer |  |  | Utilizador que a criou (→ users.id); vazio nas criadas pela aplicação. |

Únicos: (tipo_doc, lower(identificador)).

### fiscal_eventos

Registo dos acontecimentos fiscais: chave gerada, séries criadas e fechadas, códigos de validação, entrada em produção, alterações de configuração, exportações SAF-T, reposição de cópia detetada, falhas e relatos de integridade.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `quando` | text |  | `agora()` | Data e hora do acontecimento (hora local do servidor). |
| `user_id` | integer |  |  | Utilizador que o provocou (→ users.id); vazio quando foi a aplicação (arranque). |
| `tipo` | text |  |  | Tipo de acontecimento, por exemplo `série criada`, `entrada em produção`, `reposição detetada`, `falha de integridade`. |
| `detalhe` | text |  |  | Texto com os pormenores (série, número, problema encontrado, relato do administrador). |

### pacientes

Fichas dos pacientes. Para a faturação contam o nome, o NIF e a morada, que são copiados para o documento na emissão. Havendo documentos emitidos, o NIF só se preenche se estava vazio.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna; base do CustomerID no SAF-T. |
| `numero` | integer |  |  | Número de processo na clínica. |
| `nome` | text |  |  | Nome completo; copiado para `documentos.cliente_nome`. |
| `data_nasc` | text |  |  | Data de nascimento. |
| `genero` | text |  |  | Género. |
| `nif` | text |  |  | NIF (validado pelo dígito de controlo); copiado para `documentos.cliente_nif`. Vazio → consumidor final. |
| `sns` | text |  |  | Número de utente do SNS. |
| `cc` | text |  |  | Número do documento de identificação. |
| `telefone` | text |  |  | Telefone fixo. |
| `telemovel` | text |  |  | Telemóvel. |
| `email` | text |  |  | Endereço de e-mail (envio de documentos). |
| `morada` | text |  |  | Morada; copiada para `documentos.cliente_morada`. |
| `cod_postal` | text |  |  | Código postal; copiado para `documentos.cliente_cp`. |
| `localidade` | text |  |  | Localidade; copiada para `documentos.cliente_localidade`. |
| `profissao` | text |  |  | Profissão. |
| `razao_visita_id` | integer |  |  | Razão da primeira visita (→ razoes_visita.id). |
| `medico_id` | integer |  |  | Médico assistente (→ medicos.id). |
| `entidade_id` | integer |  |  | Entidade ou seguro do paciente (→ entidades.id); dá o desconto da entidade. |
| `num_beneficiario` | text |  |  | Número de beneficiário na entidade. |
| `notas` | text |  |  | Observações administrativas. |
| `rgpd_consent` | integer |  | `0` | 1 = deu consentimento RGPD. |
| `rgpd_data` | text |  |  | Data do consentimento RGPD. |
| `sms_ok` | integer |  | `1` | 1 = aceita SMS. |
| `email_ok` | integer |  | `1` | 1 = aceita e-mail. |
| `ativo` | integer |  | `1` | 1 = ficha ativa. |
| `criado_em` | text |  | `agora()` | Data e hora de criação da ficha. |
| `titulo` | text |  |  | Título de tratamento (Sr., Dra.…). |
| `id_externo` | text |  |  | Identificador no sistema de origem (importação). |
| `nacionalidade` | text |  |  | Nacionalidade. |
| `idioma` | text |  |  | Idioma de contacto. |
| `contacto_emergencia` | text |  |  | Nome do contacto de emergência. |
| `telefone_emergencia` | text |  |  | Telefone do contacto de emergência. |
| `foto` | text |  |  | Fotografia do paciente. |
| `agregado_id` | integer |  |  | Agregado familiar (→ pacientes.id do titular). |
| `alterado_por` | integer |  |  | Último utilizador que alterou a ficha (→ users.id). |
| `alterado_em` | text |  |  | Data e hora da última alteração. |
| `origem` | text |  |  | Como o paciente chegou à clínica (lista configurável do módulo Comercial; herdada do contacto que deu origem à ficha). Sem relevância fiscal. |
| `responsavel_id` | integer |  |  | Encarregado (→ pacientes.id): a conta dele na Área do paciente vê e gere esta ficha. Só a receção e o administrador o definem; um dependente não é encarregado de ninguém. |
| `conta_propria` | integer |  | `0` | Dependente com conta própria na Área do paciente (1 = entra com o seu e-mail e vê só a sua ficha). Só a receção e o administrador a permitem, e só com um e-mail que não está noutra ficha ativa. |
| `seguro_validade` | text |  |  | Data até à qual o seguro ou a convenção do paciente é válido; depois dela, os atos saem ao preço da clínica. |

### servicos

Tabela de tratamentos e preços: é a tabela de artigos (Product) do SAF-T. A designação de um serviço que já consta de documentos emitidos não se altera nem se apaga; desativa-se e cria-se outro.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `codigo` | text |  |  | Código do artigo (ProductCode), por exemplo `C001`. |
| `nome` | text |  |  | Designação (ProductDescription); bloqueada depois de haver documentos. |
| `especialidade_id` | integer |  |  | Especialidade (→ especialidades.id). |
| `preco` | double precision |  | `0` | Preço de tabela sem IVA. |
| `iva` | double precision |  | `0` | Taxa de IVA em percentagem. |
| `duracao_min` | integer |  | `30` | Duração prevista em minutos (agenda). |
| `por_dente` | integer |  | `0` | 1 = o ato regista-se por dente. |
| `ativo` | integer |  | `1` | 1 = disponível para novos registos. |
| `iva_id` | integer |  |  | Regime de IVA do artigo (→ ivas.id): taxa, código e motivo de isenção. |
| `simbolo` | text |  |  | Símbolo no odontograma. |
| `atalho` | integer |  | `0` | 1 = aparece nos atalhos do odontograma. |
| `portal` | integer |  | `0` | 1 = o paciente pode marcar (ou pedir) este tratamento na Área do paciente; por omissão 0. |
| `consent_modelo_id` | integer |  |  | Consentimento informado associado a este tipo de tratamento (→ consent_modelos.id): a ficha avisa quando o ato existe e o documento não está assinado. |
| `categoria_clinica` | text |  |  | Dados da especialidade que o ato pede (endodontia, implante, restauracao, ortodontia); vazio = nenhum. |
| `modelo_nota_id` | integer |  |  | Modelo de nota clínica proposto ao registar o ato (→ notas_modelos.id). |
| `cor` | text |  |  | Cor própria na agenda (#rrggbb); vazia = a da especialidade. |

### ivas

Tabela de IVA (TaxTable): taxas do continente, Açores e Madeira, com o motivo de isenção das taxas a 0.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `taxa` | double precision |  |  | Taxa em percentagem (TaxPercentage). |
| `descricao` | text |  |  | Descrição (Description). |
| `regiao` | text |  | `'PT'::text` | Espaço fiscal (TaxCountryRegion): PT, PT-AC ou PT-MA. |
| `codigo` | text |  | `'NOR'::text` | Código da taxa (TaxCode): ISE, RED, INT ou NOR. |
| `isencao_cod` | text |  |  | Código do motivo de isenção (M01…M99), só nas taxas a 0. |
| `isencao_motivo` | text |  |  | Texto legal do motivo de isenção, por exemplo `Isento artigo 9.º do CIVA`. |
| `ativo` | integer |  | `1` | 1 = disponível. |

### entidades

Entidades e seguros (terceiros pagadores). Para faturar a uma entidade o NIF dela é obrigatório.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `nome` | text |  |  | Nome da entidade; copiado para `documentos.cliente_nome` quando o documento lhe é faturado. |
| `nif` | text |  |  | NIF da entidade. |
| `desconto_pct` | double precision |  | `0` | Desconto de tabela aplicado aos pacientes da entidade, em percentagem. |
| `ativo` | integer |  | `1` | 1 = disponível. |
| `comparticipacao_pct` | double precision |  | `0` | Parte do valor do ato paga pela entidade (terceiro pagador), em percentagem; 0 = não comparticipa. O paciente é faturado pelo resto e a parte da entidade fica em `entidade_atos`. |
| `morada` | text |  |  | Morada da entidade; copiada para `documentos.cliente_morada` na fatura à entidade. |
| `cod_postal` | text |  |  | Código postal da entidade (→ `documentos.cliente_cp`). |
| `localidade` | text |  |  | Localidade da entidade (→ `documentos.cliente_localidade`). |
| `portal` | integer |  | `0` | 1 = a entidade aparece ao paciente na Área do paciente, para indicar o seu seguro; por omissão 0. |
| `tipo` | text |  | `'seguradora'::text` | Tipo de entidade: 'seguradora', 'subsistema', 'plano' ou 'outro'. |
| `telefone` | text |  |  | Telefone de contacto da entidade. |
| `email` | text |  |  | E-mail de contacto da entidade. |
| `observacoes` | text |  |  | Notas internas (como pedir autorizações, prazos de submissão). |

### tratamentos

Atos clínicos do paciente (plano e realizados). Um ato feito fica ligado ao documento que o faturou, ou marcado como oferta.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `paciente_id` | integer |  |  | Paciente (→ pacientes.id). |
| `medico_id` | integer |  |  | Médico que fez ou vai fazer o ato (→ medicos.id). |
| `servico_id` | integer |  |  | Artigo da tabela de tratamentos (→ servicos.id). |
| `descricao` | text |  |  | Designação do ato. |
| `dente` | text |  |  | Dente ou dentes. |
| `faces` | text |  |  | Faces do dente. |
| `estado` | text |  | `'planeado'::text` | Estado clínico: planeado, realizado; proposto (numa alternativa do plano por decidir) e arquivado (alternativa não escolhida). |
| `data` | text |  |  | Data em que foi feito (data da prestação). |
| `preco` | double precision |  | `0` | Preço sem IVA. |
| `desconto_pct` | double precision |  | `0` | Desconto em percentagem. |
| `iva` | double precision |  | `0` | Taxa de IVA em percentagem. |
| `notas` | text |  |  | Observações. |
| `orcamento_id` | integer |  |  | Orçamento de onde veio (→ orcamentos.id). |
| `documento_id` | integer |  |  | Fatura que o faturou (→ documentos.id); vazio = por faturar. |
| `marcacao_id` | integer |  |  | Consulta em que foi feito (→ marcacoes.id). |
| `criado_em` | text |  | `agora()` | Data e hora de criação do registo. |
| `iva_id` | integer |  |  | Regime de IVA (→ ivas.id). |
| `oferta_motivo` | text |  |  | Motivo da oferta, quando o ato foi oferecido. |
| `oferta_por` | integer |  |  | Utilizador que registou a oferta (→ users.id). |
| `oferta_em` | text |  |  | Data e hora do registo da oferta. |
| `cheque_id` | integer |  |  | Cheque-dentista que paga o ato (→ cheques_dentista.id); com ele o ato não fica por cobrar ao paciente. |
| `conv_entidade_id` | integer |  |  | Entidade cuja tabela de preços (convenção) foi aplicada ao ato (→ entidades.id); vazio = preço da clínica. |
| `conv_codigo` | text |  |  | Código do ato na tabela da entidade. |
| `parte_entidade` | double precision |  |  | Parte do valor do ato a cargo da entidade, em euros, segundo a tabela dela (registo de controlo; não altera a cobrança). |
| `parte_paciente` | double precision |  |  | Parte do valor do ato a cargo do paciente, em euros. |
| `conv_estado` | text |  |  | Controlo, marcado à mão, do valor a receber da entidade: 'por_faturar' (ou vazio), 'faturado', 'recebido'. Não emite documentos. |
| `conv_estado_em` | text |  |  | Data e hora da última mudança de `conv_estado`. |
| `conv_ref` | text |  |  | Referência livre desse controlo (n.º da fatura ou do lote no portal da entidade). |
| `dados_clinicos` | text |  |  | Dados da especialidade pedidos pelo tipo de tratamento (JSON validado: endodontia, implante com lote e UDI, restauração, ortodontia); sem relevância fiscal. |
| `fase` | integer |  |  | Fase do plano de tratamento (1, 2, …); vazio = sem fase. |
| `alternativa` | text |  |  | Alternativa do plano a que o ato pertence (A, B, …); enquanto não é escolhida o estado é `proposto`, e os atos das outras ficam `arquivado`. |
| `ajuste_motivo` | text |  |  | Motivo (opcional) do valor alterado por quem cobrou; o valor em si entra pelo desconto do ato (desconto_pct). Não vai para o documento fiscal. |
| `feito_em` | text |  |  | Momento em que o ato foi dado como feito (escrito só pelo servidor). Quem o registou pode desfazê-lo no próprio dia, enquanto não houver documento. |
| `feito_por` | integer |  |  | Utilizador que deu o ato como feito (escrito só pelo servidor). |
| `preco_original` | double precision |  |  | Preço de tabela de um ato que foi cobrado ACIMA dele: ao cobrar, o preço do ato (preco) sobe para o valor cobrado e o que tinha fica aqui, para a auditoria. Vazio nos restantes. |

### orcamentos

Orçamentos em rascunho (editáveis). "Emitir" cria o documento OR assinado em `documentos`; daí em diante o orçamento não se altera.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `numero` | text |  |  | Número do rascunho (`Rascunho N`); o número fiscal está no documento OR. |
| `paciente_id` | integer |  |  | Paciente (→ pacientes.id). |
| `medico_id` | integer |  |  | Médico (→ medicos.id). |
| `data` | text |  |  | Data do orçamento. |
| `validade` | text |  |  | Data até à qual o orçamento é válido. |
| `estado` | text |  | `'aberto'::text` | Estado comercial: aberto, aceite, recusado… |
| `notas` | text |  |  | Observações. |
| `total` | double precision |  | `0` | Total com IVA. |
| `documento_id` | integer |  |  | Documento OR emitido a partir deste rascunho (→ documentos.id). |

### orcamento_linhas

Linhas dos orçamentos em rascunho; copiadas para `documento_linhas` na emissão.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `orcamento_id` | integer |  |  | Orçamento (→ orcamentos.id). |
| `servico_id` | integer |  |  | Artigo da tabela de tratamentos (→ servicos.id). |
| `tratamento_id` | integer |  |  | Ato do plano de tratamento (→ tratamentos.id). |
| `descricao` | text |  |  | Designação. |
| `dente` | text |  |  | Dente ou dentes. |
| `qtd` | double precision |  | `1` | Quantidade. |
| `preco` | double precision |  | `0` | Preço unitário sem IVA. |
| `desconto_pct` | double precision |  | `0` | Desconto em percentagem. |
| `iva` | double precision |  | `0` | Taxa de IVA em percentagem. |
| `iva_id` | integer |  |  | Linha da tabela de IVA (→ ivas.id). |
| `conv_entidade_id` | integer |  |  | Entidade cuja tabela de preços (convenção) foi aplicada a esta linha (→ entidades.id). |
| `parte_entidade` | double precision |  |  | Parte da linha a cargo da entidade, em euros, segundo a tabela dela (informativo: não entra na emissão). |
| `parte_paciente` | double precision |  |  | Parte da linha a cargo do paciente, em euros. |

### users

Utilizadores da aplicação. O `id` é o SourceID dos documentos; um utilizador nunca se apaga, desativa-se.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna (SourceID). |
| `nome` | text |  |  | Nome da pessoa. |
| `login` | text |  |  | Nome de utilizador. |
| `pass_hash` | text |  |  | Palavra-passe derivada com scrypt e sal aleatório; a palavra-passe em si não é guardada e ninguém a consegue ver. |
| `perfil` | text |  | `'rececao'::text` | Perfil de acesso: `admin`, `rececao`, `assistente` ou `medico`. |
| `medico_id` | integer |  |  | Médico a que o utilizador corresponde (→ medicos.id), no perfil médico. |
| `ativo` | integer |  | `1` | 1 = pode entrar. |
| `trocar_pw` | integer |  | `0` | 1 = tem de escolher palavra-passe nova no próximo acesso (primeiro acesso ou reposição pelo administrador). |
| `totp` | text |  |  | Verificação em dois passos, em JSON e cifrado: chave da aplicação de autenticação, último passo usado (um código não serve duas vezes) e resumos SHA-256 dos códigos de recuperação por usar. |
| `totp_ativo` | integer |  | `0` | 1: a entrada desta conta pede o código da aplicação de autenticação. |
| `aparencia` | text |  |  | Opções de acessibilidade desta pessoa, em JSON: `texto` (100, 115, 130 ou 150 %), `fundo`, `negrito`, `espaco`, `contraste` e `parado`. NULL = as de origem. |

Únicos: (login).

### sessions

Sessões abertas (expiram ao fim de 12 horas).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `token` (chave) | text | sim |  | Resumo SHA-256 do identificador aleatório da sessão (o identificador só existe no cookie). |
| `user_id` | integer |  |  | Utilizador da sessão (→ users.id). |
| `criado_em` | text |  |  | Data e hora do login. |
| `formacao` | integer |  | `0` | 1 = sessão em modo de formação (ligado pelo administrador): os documentos emitidos nesta sessão saem nas séries de formação. |

### logs

Registo de atividade: quem fez o quê e quando (emissões, anulações, cópias de segurança, atribuições…).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Chave interna. |
| `user_id` | integer |  |  | Utilizador (→ users.id). |
| `acao` | text |  |  | Ação, por exemplo `emitir FR` ou `anular documento`. |
| `detalhe` | text |  |  | Pormenor, por exemplo o número do documento. |
| `data` | text |  | `agora()` | Data e hora (hora local do servidor). |

### config

Configuração em pares chave/valor. Chaves fiscais: `clinica_*` (dados do emitente), `fiscal_cert_numero`, `fiscal_ambiente`, `fiscal_chave_versao`, `fiscal_produtor_nif`, `fiscal_produtor_nome`, `fiscal_mbway`, `fiscal_fs_limite`, `oferta_modo`, `oferta_isencao`, `fiscal_reposicoes` (contador de reposições de cópias), `fiscal_bloqueio`, `fiscal_integridade` (resultado da última verificação), `fiscal_integridade_aceites` e `cobranca_desde` (data em que a cobrança por consulta começou: os atos anteriores não contam como por cobrar).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `chave` (chave) | text | sim |  | Nome da definição. |
| `valor` | text |  |  | Valor, em texto. |

### adiantamento_abates

Quanto de cada fatura-recibo de adiantamento foi abatido, e em que ato.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Identificador interno. |
| `adiantamento_id` | integer |  |  | Fatura-recibo de adiantamento abatida (→ documentos.id). |
| `documento_id` | integer |  |  | Fatura onde o abate saiu como desconto (→ documentos.id), incluindo a fatura final de total 0 quando o adiantamento cobre o ato inteiro; vazio só em registos de versões anteriores, que não emitiam essa fatura. |
| `tratamento_id` | integer |  |  | Ato a que o abate foi aplicado (→ tratamentos.id). |
| `valor` | double precision |  |  | Valor abatido, em euros. |

### cheques_dentista

Cheques-dentista (PNPSO, SNS) dos pacientes. Cada cheque é faturado de uma vez à entidade pagadora configurada (fatura normal, sem regras fiscais próprias); o paciente não paga os atos ligados ao cheque.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Identificador interno. |
| `paciente_id` | integer |  |  | Paciente titular do cheque (→ pacientes.id). |
| `numero` | text |  |  | Número do cheque, como vem impresso; único. |
| `tipo` | text |  | `'crianca_jovem'::text` | Grupo do programa: crianca_jovem, gravida, idoso_csi, vih ou pipco. |
| `ordem` | integer |  |  | Ordem do cheque no ano (1.º, 2.º…), quando se sabe. |
| `data_emissao` | text |  |  | Data de emissão do cheque, quando se sabe. |
| `validade` | text |  |  | Último dia em que o cheque pode ser utilizado. |
| `valor` | double precision |  |  | Valor do cheque em euros (o que se fatura à entidade pagadora). |
| `medico_id` | integer |  |  | Médico que trata o paciente pelo cheque (→ medicos.id). |
| `estado` | text |  | `'por_utilizar'::text` | por_utilizar, em_tratamento, utilizado, faturado, pago, caducado ou anulado. |
| `documento_id` | integer |  |  | Fatura emitida à entidade pagadora (→ documentos.id). |
| `pago_em` | text |  |  | Data em que o SNS pagou. |
| `pago_metodo` | text |  |  | Meio do recebimento. |
| `notas` | text |  |  | Observações (inclui o motivo da anulação). |
| `criado_por` | integer |  |  | Utilizador que registou o cheque (→ users.id). |
| `criado_em` | text |  | `agora()` | Data e hora do registo. |
| `alterado_por` | integer |  |  | Utilizador da última alteração (→ users.id). |
| `alterado_em` | text |  |  | Data e hora da última alteração. |

Únicos: (numero).

### entidade_atos

Terceiros pagadores: a parte de cada ato que cabe à entidade do paciente. Só leva inserções (triggers `fiscal_entato_upd`, `fiscal_entato_del`): o registo com `fatura_id` vazio é o "a faturar à entidade"; faturar insere outro registo com a fatura. Um registo conta enquanto o ato estiver ligado à fatura do paciente que o gerou e ela não estiver anulada.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Identificador interno. |
| `entidade_id` | integer |  |  | Entidade que comparticipa (→ entidades.id). |
| `tratamento_id` | integer |  |  | Ato comparticipado (→ tratamentos.id). |
| `documento_id` | integer |  |  | Fatura do paciente que gerou o registo (→ documentos.id). |
| `fatura_id` | integer |  |  | Fatura emitida à entidade com este ato (→ documentos.id); vazio = por faturar. |
| `valor` | double precision |  |  | Parte da entidade, em euros, com IVA. |
| `criado_em` | text |  | `agora()` | Data e hora do registo. |

### ficheiros

O que noutras versões eram ficheiros na pasta de dados: a chave privada de assinatura (`fiscal/chave-privada.pem`), os anexos dos pacientes (`anexos/<paciente>/…`) e o logótipo dos documentos (`logo.png`). Não é servida por nenhuma rota genérica nem vai no `clinica.sql`: a chave só é lida pelo núcleo fiscal e só sai na cópia de segurança (ZIP) do administrador, onde cada linha vai como um ficheiro com o seu caminho.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `caminho` (chave) | text | sim |  | Caminho que o ficheiro tinha na pasta de dados; é o nome com que vai na cópia de segurança. |
| `conteudo` | bytea |  |  | Os bytes do ficheiro. |
| `mime` | text |  |  | Tipo de conteúdo (image/png, application/pdf, application/x-pem-file…). |
| `tamanho` | integer |  |  | Tamanho em bytes. |
| `criado_em` | text |  |  | Data e hora (com microssegundos) da última gravação; é por ela que as caches sabem que o ficheiro mudou. |

### portal_alteracoes

Área do paciente: desmarcações e mudanças de data feitas pelo paciente (ou pedidas por ele), para os limites de abuso — mudanças por consulta e desmarcações em 30 dias.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | integer | sim |  | Identificador do registo. |
| `paciente_id` | integer |  |  | Paciente da consulta (→ pacientes.id). |
| `marcacao_id` | integer |  |  | Consulta alterada (→ marcacoes.id). |
| `tipo` | text |  |  | 'desmarcar' ou 'remarcar'. |
| `t` | bigint |  |  | Momento (milissegundos desde 1970). |

## Triggers (imutabilidade dos documentos emitidos)

| Trigger | Tabela | Quando dispara |
|---|---|---|
| `fiscal_abate_del` | adiantamento_abates | Qualquer DELETE num abate de adiantamento. |
| `fiscal_abate_upd` | adiantamento_abates | Qualquer UPDATE num abate de adiantamento (desfaz-se inserindo o simétrico). |
| `fiscal_doc_del` | documentos | DELETE de um documento que não seja legado. |
| `fiscal_doc_upd` | documentos | UPDATE de um documento emitido que altere qualquer coluna além de `estado` (só emitido → anulado, com `estado_em`, `estado_por`, `estado_motivo`) e `impressoes` (só para aumentar). |
| `fiscal_entato_del` | entidade_atos | Qualquer DELETE num registo de comparticipação de entidade. |
| `fiscal_entato_upd` | entidade_atos | Qualquer UPDATE num registo de comparticipação de entidade. |
| `fiscal_ev_del` | fiscal_eventos | Qualquer DELETE no registo de eventos fiscais. |
| `fiscal_ev_upd` | fiscal_eventos | Qualquer UPDATE no registo de eventos fiscais. |
| `fiscal_lin_del` | documento_linhas | DELETE de uma linha de um documento que não seja legado. |
| `fiscal_lin_ins` | documento_linhas | INSERT de uma linha num documento já emitido. |
| `fiscal_lin_upd` | documento_linhas | UPDATE de uma linha de um documento já emitido (ou que a mude para um). |
| `fiscal_pag_del` | pagamentos | DELETE de um pagamento de um documento não legado. |
| `fiscal_pag_upd` | pagamentos | UPDATE de um pagamento de um documento não legado que não seja a passagem de `estado` de ativo a anulado. |
| `fiscal_serie_upd` | series_fiscais | UPDATE de uma série que faça recuar `ultimo`, ou que mude `codigo_validacao` depois do primeiro documento da série. |

Todos abortam a instrução com a mensagem `Documento emitido: não pode ser alterado nem apagado`.

## Outras tabelas (sem dados de faturação)

| Tabela | Descrição | Colunas |
|---|---|---|
| `acessos_fichas` | Quem abriu a ficha de quem: uma linha por utilizador, paciente e dia. Guardam-se dois anos. Vê-se em Configuração › Segurança. | paciente_id, user_id, dia, vezes, primeira, ultima |
| `anamnese` | Anamnese antiga do paciente (texto). | paciente_id, alergias, doencas, medicacao, fumador, gravidez, hipertensao, diabetes, cardiaco, anticoagulantes, hepatite, observacoes, atualizado_em |
| `anamnese_perguntas` | Perguntas da anamnese definidas pelo administrador. | id, texto, tipo, opcoes, alerta, ordem, ativo |
| `anamnese_respostas` | Respostas de cada paciente à anamnese. | paciente_id, pergunta_id, valor |
| `anexos` | Ficheiros do paciente (RX, fotografias, consentimentos); o conteúdo fica na tabela `ficheiros`, com o caminho `anexos/` + `ficheiro`. | id, paciente_id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_por, criado_em |
| `armazens` | Armazéns de stock. | id, nome, ativo |
| `autorizacoes` | Pedidos de autorização a entidades, por ato ou por orçamento: por pedir, pedida, aprovada (com número) ou recusada, com as datas. Não se apagam: anulam-se com motivo. | id, paciente_id, entidade_id, tratamento_id, orcamento_id, descricao, valor, estado, numero, pedida_em, respondida_em, validade, notas, anulada_em, anulada_por, anulada_motivo, criado_por, criado_em |
| `avaliacoes` | Pedidos de avaliação enviados depois da consulta e a resposta do paciente: nota de 1 a 5 e, nas notas de 1 a 3, o comentário (só para a clínica). Um pedido por marcação; guarda só o resumo SHA-256 do token da ligação. O administrador revê cada resposta (por rever, aceite, arquivada) e pode registar à mão as que chegam por outra via (origem e quem registou). | id, paciente_id, marcacao_id, medico_id, token, pedido_em, nota, comentario, respondeu_em, estado, revisto_por, revisto_em, origem, registado_por |
| `bloqueios` | Bloqueios de agenda (férias, ausências). | id, medico_id, inicio, fim, tipo, motivo, criado_por |
| `campanha_destinatarios` | Comercial: a quem cada campanha foi enviada (paciente ou contacto), por que canal, para que destino e com que resultado. As mensagens a pacientes ficam também em `sms_historico`. | id, campanha_id, paciente_id, contacto_id, canal, destino, estado |
| `campanhas` | Comercial: campanhas de mensagens enviadas — nome, segmento (filtros em JSON), modelo, canais, quantos ficaram de fora por falta de consentimento ou de contacto, quem enviou e quando. | id, nome, segmento, modelo_id, canais, excluidos, user_id, criado_em |
| `cancelamentos` | Pacientes e contactos que pediram, pela ligação de uma mensagem, para deixar de receber mensagens. | id, paciente_id, contacto_id, quando |
| `consent_docs` | Documentos para assinar de cada paciente: consentimentos, RGPD, autorização de imagem, anamnese preenchida pelo paciente e aceitação de orçamento. Guarda o texto final, a via (clínica ou Área do paciente), o estado (pendente, assinado, recusado, anulado), quem assinou (e o encarregado), as imagens das assinaturas, a data e hora, o utilizador da sessão ou o endereço, e o resumo SHA-256 do conjunto. O trigger `consent_docs_imutavel` impede alterar ou apagar um documento que já não esteja pendente (passa só a anulação e a validação da anamnese). | id, paciente_id, modelo_id, tipo, titulo, texto, dados, via, estado, orcamento_id, medico_id, tratamento, pede_profissional, assinante_nome, encarregado_nome, assinatura, prof_nome, assinatura_prof, assinado_em, assinado_por, ip, hash, validacao, validado_por, validado_em, recusa_motivo, anulado_por, anulado_em, anulado_motivo, criado_por, criado_em |
| `consent_modelos` | Modelos de documentos para assinar (consentimento informado, RGPD, autorização de imagem, outros): título, tipo, texto com campos ({paciente}, {data}, {medico}, {tratamento}, {clinica}), se o profissional também assina, e a chave do modelo de fábrica de onde veio. | id, titulo, tipo, texto, assina_profissional, ativo, base, criado_em |
| `contactos` | Comercial: pessoas que contactaram a clínica e ainda não são (ou acabam de passar a ser) pacientes. Estado no funil (novo, contactado, agendado, compareceu, perdido), origem, próxima ação, consentimento RGPD (data e texto) e, depois de marcar consulta, a ficha (→ pacientes.id) e a marcação (→ marcacoes.id). | id, nome, telemovel, email, origem, recomendado_por, interesse, notas, responsavel_id, proxima_data, proxima_acao, consent_data, consent_texto, estado, perdido_motivo, paciente_id, marcacao_id, criado_por, criado_em, alterado_em |
| `convencao_precos` | Tabela de preços por entidade (convenção): por tratamento, o preço convencionado, a parte da entidade (em euros ou em percentagem), o código do ato na entidade e se exige autorização. Serve para propor o preço do ato; não emite nada. | id, entidade_id, servico_id, preco, modo, parte_entidade, codigo, autorizacao |
| `dentes_condicoes` | Condições de cada dente no odontograma. | id, paciente_id, dente, condicao, faces, notas, data |
| `encomenda_linhas` | Linhas das encomendas: artigo, quantidade pedida e, na receção, quantidade recebida, lote e validade. | id, encomenda_id, produto_id, qtd, qtd_recebida, lote, validade |
| `encomendas` | Encomendas a fornecedores (rascunho, enviada, recebida, anulada). A receção dá entrada em `movimentos_stock`. Não são documentos fiscais. | id, fornecedor, data, estado, notas, enviada_em, recebida_em, armazem_id, anulada_motivo, user_id, criado_em |
| `envios_automaticos` | Mensagens automáticas já decididas (falta, aniversário, revisão, pós-consulta): a chave única impede o envio a dobrar. | id, tipo, paciente_id, marcacao_id, ref, enviado_em |
| `equipamento_registos` | Registos de qualidade: manutenções, calibrações e testes de cada equipamento, com a data da próxima. Não se apagam: anulam-se com motivo. | id, equipamento_id, tipo, data, descricao, resultado, executante, proxima, user_id, criado_em, anulado_em, anulado_por, anulado_motivo |
| `equipamentos` | Registos de qualidade: equipamentos da clínica (autoclave, radiologia, compressor…), com a data e a validade do registo da prática de radiologia nos de RX. | id, nome, tipo, marca, modelo, n_serie, local, rx_registo_data, rx_registo_validade, observacoes, ativo, criado_em |
| `especialidades` | Especialidades clínicas (com a cor que os seus tratamentos têm na agenda). | id, nome, ativo, abreviatura, cor |
| `estados` | Estados das consultas e cores. | id, nome, cor, categoria, ordem, ativo |
| `esterilizacao_ciclos` | Registos de qualidade: ciclos de esterilização (autoclave, n.º do ciclo, tipo, indicadores físico, químico e biológico, resultado, operador). Não se apagam: anulam-se com motivo. | id, data, equipamento_id, numero_ciclo, tipo, ind_fisico, ind_quimico, ind_biologico, resultado, operador, observacoes, user_id, criado_em, anulado_em, anulado_por, anulado_motivo |
| `feriados` | Feriados. | id, nome, data, fixo, ativo |
| `gabinetes` | Gabinetes. | id, nome, ativo |
| `importacao_fichas` | Fichas que cada importação criou ou completou (com os campos preenchidos): é o que permite desfazer a última importação. | id, importacao_id, paciente_id, campos |
| `importacoes` | Importações de fichas a partir de um ficheiro de outro programa: quem, quando, as contagens, as colunas escolhidas e o relatório linha a linha. O ficheiro carregado não fica guardado. | id, tipo, user_id, criado_em, ficheiro, mapa, criados, atualizados, duplicados, avisos, rejeitadas, relatorio, desfeita_em, desfeita_por |
| `interacoes` | Comercial: histórico de contactos por pessoa (chamada, SMS, e-mail, WhatsApp, presencial, nota), com resultado, quem registou e quando; liga a um contacto do funil e/ou a um paciente. | id, contacto_id, paciente_id, tipo, direcao, texto, resultado, user_id, data |
| `laboratorios` | Laboratórios de prótese. | id, nome, contacto, telefone, email, ativo |
| `lista_espera` | Lista de espera. | id, paciente_id, medico_id, servico_id, preferencia, notas, estado, criado_em |
| `marcacoes` | Consultas marcadas na agenda. | id, paciente_id, medico_id, gabinete_id, servico_id, inicio, fim, estado_id, notas, primeira, criado_por, criado_em, remarcacoes, alterado_por, alterado_em, lembrete_em, aviso_em, confirmada_em, desmarcar_em, desmarcar_motivo, sem_cobranca, fecho_clinico, portal, chegou_em, gabinete_em, saida_em, concluida_em, saida_dispensas |
| `medicos` | Médicos (comissão; a coluna `cor` deixou de se usar). | id, nome, abreviatura, especialidade_id, cedula, nif, email, telefone, cor, comissao_pct, ativo |
| `movimentos_stock` | Entradas, saídas e ajustes de stock. | id, produto_id, armazem_id, tipo, qtd, lote, validade, data, motivo, user_id |
| `notas_clinicas` | Notas clínicas. | id, paciente_id, medico_id, user_id, data, texto, marcacao_id |
| `notas_modelos` | Modelos de nota clínica: texto com campos de escolha `[a\|b]` e campos livres `[…]`, que o médico preenche ao escrever a nota. Sem relevância fiscal. | id, nome, texto, ordem, ativo |
| `pacientes_medicos` | Atribuição de pacientes a médicos (controlo de acesso do perfil médico). | paciente_id, medico_id, motivo, atribuido_por, atribuido_em, ordem |
| `pedidos_recentes` | Documentos emitidos nos últimos segundos, para recusar o mesmo pedido repetido (duplo clique, reenvio); as entradas expiram em segundos. | chave, t, numero |
| `perio_exames` | Exames periodontais. | id, paciente_id, data, medico_id, dados, notas, criado_em, criado_por |
| `portal_codigos` | Área do paciente: ligações de uso único para definir a palavra-passe (1 hora; 24 horas no convite da receção) e códigos de 6 dígitos para confirmar um e-mail ou telemóvel novo (10 minutos). Guarda o destino e só o resumo do token ou do código, as tentativas e se já foi usado; não vão na cópia de segurança. | id, destino, canal, finalidade, codigo_hash, paciente_id, sessao, tentativas, usado, t |
| `portal_contas` | Área do paciente: a palavra-passe da conta de cada ficha (resumo scrypt com sal, o mesmo esquema das contas internas) e quando foi definida. A conta é o e-mail da ficha; os dependentes entram pela conta do encarregado. | paciente_id, pass_hash, pw_em, criado_em |
| `portal_pacientes` | Área do paciente: por paciente, o último acesso e o seguro que o próprio indicou e a receção ainda não validou (entidade e n.º de beneficiário); a entidade da ficha só muda quando a receção valida. | paciente_id, acesso_em, entidade_id, beneficiario, seguro_em |
| `portal_sessoes` | Área do paciente: sessões abertas (resumo SHA-256 do token do cookie, a ficha dona da conta, a pessoa escolhida — ela ou um dependente —, início e última atividade). Terminam com 30 minutos sem atividade ou 12 horas; não vão na cópia de segurança. | token_hash, destino, canal, paciente_id, criado, visto, conta_id |
| `produtos` | Produtos de stock (consumíveis; não são artigos de faturação). | id, codigo, nome, familia, unidade, stock_min, stock_ideal, preco_custo, fornecedor, ativo |
| `proteses` | Trabalhos de laboratório. | id, paciente_id, medico_id, laboratorio_id, tipo, descricao, dentes, cor, referencia, data_emissao, data_prevista, data_envio, data_rececao, data_entrega, fase, custo, notas |
| `razoes_visita` | Razões da primeira visita. | id, abreviatura, descricao, ativo |
| `retornos` | Chamadas de retorno: uma linha por paciente e por ciclo (`ref` é o dia da última consulta), com a data de cada passo — e-mail, SMS, entrada na lista de telefonemas do Comercial — e como fechou (marcou consulta ou deixou de autorizar mensagens). | id, paciente_id, ref, iniciado_em, email_em, sms_em, telefone_em, fechado_em, fecho |
| `seguimentos` | Comercial: o que a receção já tratou, adiou ou deu como perdido na lista «Hoje». Uma linha por assunto (`chave`, por exemplo `f:<marcação>` para uma falta); `ate` é a data até à qual o assunto fica fora da lista. | id, chave, estado, ate, nota, titulo, user_id, data |
| `series` | Numeração dos documentos anteriores à faturação certificada (legado); os documentos novos usam `series_fiscais`. | id, tipo, ano, prefixo, ultimo |
| `sms_historico` | Histórico de SMS e e-mails enviados (com a origem: envio manual, automatismo ou campanha). | id, paciente_id, telefone, texto, data, estado, user_id, canal, erro, marcacao_id, origem, contacto_id, reenvios, proxima_em, carga |
| `sms_modelos` | Modelos de mensagens. | id, nome, texto, ativo, assunto |
| `tarefas` | Tarefas da equipa (recados internos): o texto, para quem é (uma pessoa, um perfil ou toda a equipa), data-limite e paciente opcionais, quem a criou e quem a deu por feita. Sem relevância fiscal. | id, texto, para_user_id, para_perfil, limite, paciente_id, marcacao_id, criado_por, criado_em, feita_em, feita_por |
| `tentativas_login` | Falhas de login recentes por endereço, por conta e por conta+endereço (bloqueio temporário); as entradas expiram ao fim de 15 minutos. | chave, n, t |
| `vaga_avisos` | Lista de espera: vagas livres da agenda avisadas a quem está à espera (médico, início e fim, quem avisou e quando). `paciente_id` é quem ficou com a vaga — o primeiro a aceitar — e `marcacao_id` a marcação criada. | id, medico_id, inicio, fim, criado_por, criado_em, paciente_id, marcacao_id, ocupada_em |
| `vaga_convites` | Lista de espera: a quem cada aviso de vaga foi enviado. Guarda só o resumo SHA-256 do token da ligação «Quero esta vaga»; serve também para o limite de 2 avisos por pessoa e por dia. Quem carrega em «Quero esta vaga» fica com um pedido (pendente, por ordem), que a receção ou o administrador aceitam ou recusam; um pedido decidido pode voltar a pendente (quem e quando). A receção pode também dar a vaga a alguém da lista de espera que não pediu (direto; sem aviso, a data de envio fica vazia). | id, aviso_id, espera_id, paciente_id, token, enviado_em, pedido_estado, pedido_em, pedido_ordem, decidido_por, decidido_em, recusa_motivo, direto, decisao_avisada, reaberto_por, reaberto_em |
