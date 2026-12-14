# Dicionário de dados

Ficheiro gerado por `node scripts/dicionario-dados.js` a partir do esquema da base de dados (SQLite, ficheiro `clinica.db`). Não o edite à mão: altere as descrições no script e volte a gerá-lo.

Convenções: datas em texto `AAAA-MM-DD`; data e hora em `AAAA-MM-DDTHH:MM:SS` ou `AAAA-MM-DD HH:MM:SS`, hora local do servidor; valores em euros (REAL); `→ tabela.coluna` indica uma chave estrangeira; entre parênteses, o elemento correspondente do SAF-T (PT) 1.04_01.

## Tabelas de faturação e de apoio

### documentos

Cabeçalho de todos os documentos emitidos: faturas (FT, FS, FR), notas de crédito e débito (NC, ND), recibos (RG), orçamentos (OR) e pró-formas (PF). Depois de emitida, uma linha só muda de estado (anulação) e de contador de impressões; os triggers `fiscal_doc_upd` e `fiscal_doc_del` abortam o resto.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `tipo` | TEXT | sim |  | Tipo de documento, igual ao código SAF-T: FT, FS, FR, NC, ND (SalesInvoices), OR, PF (WorkingDocuments), RG (Payments). Nos legados pode aparecer RC. |
| `numero` | TEXT |  |  | Identificação única impressa e exportada (InvoiceNo / DocumentNumber / PaymentRefNo): `TIPO IDENTIFICADOR/SEQ`, por exemplo `FR 2027/15`. |
| `paciente_id` | INTEGER |  |  | Paciente a quem o serviço foi prestado (→ pacientes.id). |
| `entidade_id` | INTEGER |  |  | Entidade ou seguro associado; é o adquirente quando o documento é faturado à entidade (→ entidades.id). |
| `medico_id` | INTEGER |  |  | Médico responsável pelos atos (→ medicos.id); serve as comissões, não é dado fiscal. |
| `data` | TEXT |  |  | Data do documento, AAAA-MM-DD (InvoiceDate / WorkDate / TransactionDate). Entra na mensagem assinada. |
| `total_base` | REAL |  | `0` | Total sem IVA, líquido de descontos (NetTotal). |
| `total_iva` | REAL |  | `0` | Total de IVA (TaxPayable). |
| `total` | REAL |  | `0` | Total com IVA, 2 casas decimais (GrossTotal). Entra na mensagem assinada. |
| `estado` | TEXT |  | `'emitido'` | `emitido` (SAF-T N) ou `anulado` (SAF-T A). `emissao` só existe dentro da transação que emite o documento. |
| `ref_documento_id` | INTEGER |  |  | NC e ND: documento de origem (→ documentos.id). |
| `notas` | TEXT |  |  | Observações impressas no documento. |
| `user_id` | INTEGER |  |  | Utilizador que emitiu (SourceID) (→ users.id). |
| `criado_em` | TEXT |  | `datetime('now','localtime')` | Data e hora de criação do registo (hora local do servidor). |
| `serie_id` | INTEGER |  |  | Série em que foi numerado (→ series_fiscais.id). Vazio só nos legados. |
| `seq` | INTEGER |  |  | Número sequencial dentro da série; é a parte depois da "/" em `numero` e a segunda parte do ATCUD. |
| `hash` | TEXT |  |  | Assinatura RSA-SHA1 em Base64 (172 caracteres) da mensagem `data;system_entry_date;numero;total;hash do documento anterior da série`. Vazio nos recibos (RG), que não são assinados. |
| `hash_control` | TEXT |  |  | Versão da chave privada que assinou (HashControl): 1, 2, … |
| `system_entry_date` | TEXT |  |  | Data e hora de gravação, AAAA-MM-DDTHH:MM:SS, hora local sem zona (SystemEntryDate). Entra na mensagem assinada. |
| `atcud` | TEXT |  |  | ATCUD sem o prefixo: `código de validação da série-seq`. `0` nas séries de preparação, que não têm código. |
| `qr` | TEXT |  |  | Texto do código QR tal como foi gerado na emissão (campos A a R). Não se recalcula em reimpressões. |
| `ambiente` | TEXT |  |  | `preparacao` ou `producao`: ambiente da série à data da emissão. |
| `legado` | INTEGER |  | `0` | 1 = documento emitido antes da faturação certificada: sem assinatura, só de leitura, fora do SAF-T e dos triggers. |
| `cliente_nome` | TEXT |  |  | Nome do adquirente à data da emissão (cópia; a 2.ª via sai igual mesmo que a ficha mude). |
| `cliente_nif` | TEXT |  |  | NIF do adquirente à data da emissão; `999999990` = consumidor final. |
| `cliente_morada` | TEXT |  |  | Morada do adquirente à data da emissão. |
| `cliente_cp` | TEXT |  |  | Código postal do adquirente à data da emissão. |
| `cliente_localidade` | TEXT |  |  | Localidade do adquirente à data da emissão. |
| `cliente_pais` | TEXT |  |  | País do adquirente (ISO 3166-1 alfa-2), `PT` por omissão. |
| `data_prestacao` | TEXT |  |  | Data em que o serviço foi prestado (TaxPointDate); igual a `data` se não for indicada. |
| `origem` | TEXT |  |  | Documento que deu origem a este, por exemplo `OR P2026/3` (OrderReferences). |
| `estado_em` | TEXT |  |  | Data e hora da anulação (InvoiceStatusDate). |
| `estado_por` | INTEGER |  |  | Utilizador que anulou (→ users.id). |
| `estado_motivo` | TEXT |  |  | Motivo da anulação (Reason). |
| `impressoes` | INTEGER |  | `0` | Número de vezes que foi impresso: 0 → sai "Original"; depois "2.ª via". Só pode aumentar. |
| `formacao` | INTEGER |  | `0` | 1 = emitido em modo de formação: série própria, fora dos saldos, das estatísticas e do SAF-T. |
| `emitente` | TEXT |  |  | Snapshot do emitente à data da emissão, em JSON: `clinica_nome`, `clinica_nif`, `clinica_morada`, `clinica_cp`, `clinica_telefone`, `clinica_email`, `clinica_ers`, `clinica_capital`, `clinica_crc` e `medico_nome`. A 2.ª via usa-o; vazio nos documentos anteriores a esta coluna e nos legados. |

Únicos: (serie_id, seq).

### documento_linhas

Linhas dos documentos. Não se inserem, alteram nem apagam depois de o documento estar emitido (triggers `fiscal_lin_ins`, `fiscal_lin_upd`, `fiscal_lin_del`).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `documento_id` | INTEGER |  |  | Documento a que a linha pertence (→ documentos.id). |
| `servico_id` | INTEGER |  |  | Artigo da tabela de tratamentos (→ servicos.id); vazio em linhas livres. |
| `tratamento_id` | INTEGER |  |  | Ato clínico faturado nesta linha (→ tratamentos.id). |
| `descricao` | TEXT |  |  | Designação impressa (ProductDescription / Description): a da tabela de tratamentos à data da emissão. |
| `dente` | TEXT |  |  | Dente ou dentes a que o ato se refere (informativo). |
| `qtd` | REAL |  | `1` | Quantidade (Quantity), sempre > 0. |
| `preco` | REAL |  | `0` | Preço unitário sem IVA, antes do desconto. |
| `desconto_pct` | REAL |  | `0` | Desconto da linha em percentagem, 0 a 100. Uma oferta é uma linha com 100. |
| `iva` | REAL |  | `0` | Taxa de IVA em percentagem (TaxPercentage). 0 nos recibos. |
| `total` | REAL |  | `0` | Total da linha com IVA, depois do desconto. |
| `iva_id` | INTEGER |  |  | Linha da tabela de IVA usada (→ ivas.id). |
| `isencao_cod` | TEXT |  |  | Código do motivo de isenção (TaxExemptionCode), por exemplo M07. Obrigatório com taxa 0, proibido com taxa > 0. |
| `isencao_motivo` | TEXT |  |  | Texto do motivo de isenção (TaxExemptionReason), 6 a 60 caracteres, impresso no documento. |
| `produto_codigo` | TEXT |  |  | Código do artigo no SAF-T (ProductCode): o código do serviço ou `S<id>`. |
| `unidade` | TEXT |  | `'UN'` | Unidade de medida (UnitOfMeasure), `UN` por omissão. |
| `iva_codigo` | TEXT |  |  | Código da taxa no SAF-T e no QR (TaxCode): ISE, RED, INT ou NOR. Vazio nos recibos. |
| `desconto_valor` | REAL |  | `0` | Valor absoluto do desconto da linha (SettlementAmount). |
| `oferta_motivo` | TEXT |  |  | Motivo da oferta quando a linha sai com desconto de 100 %: promoção, cortesia, garantia ou outro. |
| `ref_documento` | TEXT |  |  | NC e ND: número do documento de origem (References/Reference). |
| `ref_motivo` | TEXT |  |  | NC: motivo (devolução, desconto posterior, rescisão ou outro) (References/Reason). |
| `regiao` | TEXT |  |  | Espaço fiscal da taxa à data da emissão (TaxCountryRegion): PT, PT-AC ou PT-MA. Vazio nos recibos e nas linhas anteriores a esta coluna (o SAF-T usa então a da tabela `ivas`). |

### pagamentos

Recebimentos: um registo por meio de pagamento de cada fatura-recibo, fatura simplificada ou recibo. Um recibo anulado deixa os seus pagamentos com estado `anulado`.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `paciente_id` | INTEGER |  |  | Paciente que pagou (→ pacientes.id). |
| `documento_id` | INTEGER |  |  | Fatura liquidada por este pagamento (→ documentos.id) (SourceDocumentID). |
| `recibo_id` | INTEGER |  |  | Documento que titula o recebimento: o recibo RG, ou a própria FR/FS (→ documentos.id). |
| `data` | TEXT |  |  | Data do recebimento (PaymentDate). |
| `valor` | REAL | sim |  | Valor recebido por este meio (PaymentAmount), sempre > 0. |
| `metodo` | TEXT |  |  | Nome do meio de pagamento mostrado na aplicação (Numerário, Multibanco, MB WAY…). |
| `notas` | TEXT |  |  | Observações. |
| `estado` | TEXT |  | `'ativo'` | `ativo` ou `anulado` (quando o documento que o titula foi anulado). |
| `mecanismo` | TEXT |  |  | Código SAF-T do meio (PaymentMechanism): NU, CD, CC, TB, CH, MB, OU… |

### series_fiscais

Séries de numeração, uma por tipo de documento e identificador. Nunca se apagam: fecham-se. Guardam o último número e o último hash para encadear as assinaturas.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `tipo_doc` | TEXT | sim |  | Tipo de documento da série (tipoDoc na comunicação de séries): FT, FS, FR, NC, ND, OR, PF ou RG. |
| `identificador` | TEXT | sim |  | Identificador da série, até 35 caracteres, único por tipo sem distinguir maiúsculas; não se reutiliza. Por omissão o ano (`2027`), `P<ano>` em preparação e `F<ano>` em formação. |
| `ambiente` | TEXT | sim | `'preparacao'` | `preparacao` (sem validade fiscal) ou `producao`. |
| `tipo_serie` | TEXT | sim | `'N'` | `N` normal ou `F` formação (tipoSerie). |
| `classe` | TEXT | sim |  | Classe do documento (classeDoc): SI faturação, WD documentos de conferência, PY recibos. |
| `codigo_validacao` | TEXT |  |  | Código de validação atribuído pela AT ao comunicar a série; primeira parte do ATCUD. Não se altera depois do primeiro documento. |
| `num_inicial` | INTEGER |  | `1` | Primeiro número da série (numInicialSeq), 1 por omissão. |
| `data_prevista` | TEXT |  |  | Data prevista de início de utilização comunicada à AT. |
| `estado` | TEXT | sim | `'A'` | `A` ativa ou `F` fechada. Uma série fechada não se reabre. |
| `ultimo` | INTEGER |  | `0` | Último número emitido na série. |
| `ultimo_hash` | TEXT |  |  | Assinatura do último documento; é o "hash anterior" do documento seguinte. |
| `ultimo_system_entry` | TEXT |  |  | SystemEntryDate do último documento; serve para detetar o relógio atrasado. |
| `criado_em` | TEXT |  | `datetime('now','localtime')` | Data e hora de criação da série. |
| `criado_por` | INTEGER |  |  | Utilizador que a criou (→ users.id); vazio nas criadas pela aplicação. |

Únicos: (tipo_doc, identificador).

### fiscal_eventos

Registo dos acontecimentos fiscais: chave gerada, séries criadas e fechadas, códigos de validação, entrada em produção, alterações de configuração, exportações SAF-T, reposição de cópia detetada, falhas e relatos de integridade.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `quando` | TEXT |  | `datetime('now','localtime')` | Data e hora do acontecimento (hora local do servidor). |
| `user_id` | INTEGER |  |  | Utilizador que o provocou (→ users.id); vazio quando foi a aplicação (arranque). |
| `tipo` | TEXT | sim |  | Tipo de acontecimento, por exemplo `série criada`, `entrada em produção`, `reposição detetada`, `falha de integridade`. |
| `detalhe` | TEXT |  |  | Texto com os pormenores (série, número, problema encontrado, relato do administrador). |

### pacientes

Fichas dos pacientes. Para a faturação contam o nome, o NIF e a morada, que são copiados para o documento na emissão. Havendo documentos emitidos, o NIF só se preenche se estava vazio.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna; base do CustomerID no SAF-T. |
| `numero` | INTEGER |  |  | Número de processo na clínica. |
| `nome` | TEXT | sim |  | Nome completo; copiado para `documentos.cliente_nome`. |
| `data_nasc` | TEXT |  |  | Data de nascimento. |
| `genero` | TEXT |  |  | Género. |
| `nif` | TEXT |  |  | NIF (validado pelo dígito de controlo); copiado para `documentos.cliente_nif`. Vazio → consumidor final. |
| `sns` | TEXT |  |  | Número de utente do SNS. |
| `cc` | TEXT |  |  | Número do documento de identificação. |
| `telefone` | TEXT |  |  | Telefone fixo. |
| `telemovel` | TEXT |  |  | Telemóvel. |
| `email` | TEXT |  |  | Endereço de e-mail (envio de documentos). |
| `morada` | TEXT |  |  | Morada; copiada para `documentos.cliente_morada`. |
| `cod_postal` | TEXT |  |  | Código postal; copiado para `documentos.cliente_cp`. |
| `localidade` | TEXT |  |  | Localidade; copiada para `documentos.cliente_localidade`. |
| `profissao` | TEXT |  |  | Profissão. |
| `razao_visita_id` | INTEGER |  |  | Razão da primeira visita (→ razoes_visita.id). |
| `medico_id` | INTEGER |  |  | Médico assistente (→ medicos.id). |
| `entidade_id` | INTEGER |  |  | Entidade ou seguro do paciente (→ entidades.id); dá o desconto da entidade. |
| `num_beneficiario` | TEXT |  |  | Número de beneficiário na entidade. |
| `notas` | TEXT |  |  | Observações administrativas. |
| `rgpd_consent` | INTEGER |  | `0` | 1 = deu consentimento RGPD. |
| `rgpd_data` | TEXT |  |  | Data do consentimento RGPD. |
| `sms_ok` | INTEGER |  | `1` | 1 = aceita SMS. |
| `email_ok` | INTEGER |  | `1` | 1 = aceita e-mail. |
| `ativo` | INTEGER |  | `1` | 1 = ficha ativa. |
| `criado_em` | TEXT |  | `datetime('now','localtime')` | Data e hora de criação da ficha. |
| `titulo` | TEXT |  |  | Título de tratamento (Sr., Dra.…). |
| `id_externo` | TEXT |  |  | Identificador no sistema de origem (importação). |
| `nacionalidade` | TEXT |  |  | Nacionalidade. |
| `idioma` | TEXT |  |  | Idioma de contacto. |
| `contacto_emergencia` | TEXT |  |  | Nome do contacto de emergência. |
| `telefone_emergencia` | TEXT |  |  | Telefone do contacto de emergência. |
| `foto` | TEXT |  |  | Fotografia do paciente. |
| `agregado_id` | INTEGER |  |  | Agregado familiar (→ pacientes.id do titular). |
| `alterado_por` | INTEGER |  |  | Último utilizador que alterou a ficha (→ users.id). |
| `alterado_em` | TEXT |  |  | Data e hora da última alteração. |

### servicos

Tabela de tratamentos e preços: é a tabela de artigos (Product) do SAF-T. A designação de um serviço que já consta de documentos emitidos não se altera nem se apaga; desativa-se e cria-se outro.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `codigo` | TEXT |  |  | Código do artigo (ProductCode), por exemplo `C001`. |
| `nome` | TEXT | sim |  | Designação (ProductDescription); bloqueada depois de haver documentos. |
| `especialidade_id` | INTEGER |  |  | Especialidade (→ especialidades.id). |
| `preco` | REAL |  | `0` | Preço de tabela sem IVA. |
| `iva` | REAL |  | `0` | Taxa de IVA em percentagem. |
| `duracao_min` | INTEGER |  | `30` | Duração prevista em minutos (agenda). |
| `por_dente` | INTEGER |  | `0` | 1 = o ato regista-se por dente. |
| `ativo` | INTEGER |  | `1` | 1 = disponível para novos registos. |
| `iva_id` | INTEGER |  |  | Regime de IVA do artigo (→ ivas.id): taxa, código e motivo de isenção. |
| `simbolo` | TEXT |  |  | Símbolo no odontograma. |
| `atalho` | INTEGER |  | `0` | 1 = aparece nos atalhos do odontograma. |

### ivas

Tabela de IVA (TaxTable): taxas do continente, Açores e Madeira, com o motivo de isenção das taxas a 0.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `taxa` | REAL | sim |  | Taxa em percentagem (TaxPercentage). |
| `descricao` | TEXT |  |  | Descrição (Description). |
| `regiao` | TEXT |  | `'PT'` | Espaço fiscal (TaxCountryRegion): PT, PT-AC ou PT-MA. |
| `codigo` | TEXT |  | `'NOR'` | Código da taxa (TaxCode): ISE, RED, INT ou NOR. |
| `isencao_cod` | TEXT |  |  | Código do motivo de isenção (M01…M99), só nas taxas a 0. |
| `isencao_motivo` | TEXT |  |  | Texto legal do motivo de isenção, por exemplo `Isento artigo 9.º do CIVA`. |
| `ativo` | INTEGER |  | `1` | 1 = disponível. |

### entidades

Entidades e seguros (terceiros pagadores). Para faturar a uma entidade o NIF dela é obrigatório.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `nome` | TEXT | sim |  | Nome da entidade; copiado para `documentos.cliente_nome` quando o documento lhe é faturado. |
| `nif` | TEXT |  |  | NIF da entidade. |
| `desconto_pct` | REAL |  | `0` | Desconto de tabela aplicado aos pacientes da entidade, em percentagem. |
| `ativo` | INTEGER |  | `1` | 1 = disponível. |
| `comparticipacao_pct` | REAL |  | `0` | Parte do valor do ato paga pela entidade (terceiro pagador), em percentagem; 0 = não comparticipa. O paciente é faturado pelo resto e a parte da entidade fica em `entidade_atos`. |
| `morada` | TEXT |  |  | Morada da entidade; copiada para `documentos.cliente_morada` na fatura à entidade. |
| `cod_postal` | TEXT |  |  | Código postal da entidade (→ `documentos.cliente_cp`). |
| `localidade` | TEXT |  |  | Localidade da entidade (→ `documentos.cliente_localidade`). |

### tratamentos

Atos clínicos do paciente (plano e realizados). Um ato feito fica ligado ao documento que o faturou, ou marcado como oferta.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `paciente_id` | INTEGER |  |  | Paciente (→ pacientes.id). |
| `medico_id` | INTEGER |  |  | Médico que fez ou vai fazer o ato (→ medicos.id). |
| `servico_id` | INTEGER |  |  | Artigo da tabela de tratamentos (→ servicos.id). |
| `descricao` | TEXT |  |  | Designação do ato. |
| `dente` | TEXT |  |  | Dente ou dentes. |
| `faces` | TEXT |  |  | Faces do dente. |
| `estado` | TEXT |  | `'planeado'` | Estado clínico: planeado, feito… |
| `data` | TEXT |  |  | Data em que foi feito (data da prestação). |
| `preco` | REAL |  | `0` | Preço sem IVA. |
| `desconto_pct` | REAL |  | `0` | Desconto em percentagem. |
| `iva` | REAL |  | `0` | Taxa de IVA em percentagem. |
| `notas` | TEXT |  |  | Observações. |
| `orcamento_id` | INTEGER |  |  | Orçamento de onde veio (→ orcamentos.id). |
| `documento_id` | INTEGER |  |  | Fatura que o faturou (→ documentos.id); vazio = por faturar. |
| `marcacao_id` | INTEGER |  |  | Consulta em que foi feito (→ marcacoes.id). |
| `criado_em` | TEXT |  | `datetime('now','localtime')` | Data e hora de criação do registo. |
| `iva_id` | INTEGER |  |  | Regime de IVA (→ ivas.id). |
| `oferta_motivo` | TEXT |  |  | Motivo da oferta, quando o ato foi oferecido. |
| `oferta_por` | INTEGER |  |  | Utilizador que registou a oferta (→ users.id). |
| `oferta_em` | TEXT |  |  | Data e hora do registo da oferta. |

### orcamentos

Orçamentos em rascunho (editáveis). "Emitir" cria o documento OR assinado em `documentos`; daí em diante o orçamento não se altera.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `numero` | TEXT |  |  | Número do rascunho (`Rascunho N`); o número fiscal está no documento OR. |
| `paciente_id` | INTEGER |  |  | Paciente (→ pacientes.id). |
| `medico_id` | INTEGER |  |  | Médico (→ medicos.id). |
| `data` | TEXT |  |  | Data do orçamento. |
| `validade` | TEXT |  |  | Data até à qual o orçamento é válido. |
| `estado` | TEXT |  | `'aberto'` | Estado comercial: aberto, aceite, recusado… |
| `notas` | TEXT |  |  | Observações. |
| `total` | REAL |  | `0` | Total com IVA. |
| `documento_id` | INTEGER |  |  | Documento OR emitido a partir deste rascunho (→ documentos.id). |

### orcamento_linhas

Linhas dos orçamentos em rascunho; copiadas para `documento_linhas` na emissão.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `orcamento_id` | INTEGER |  |  | Orçamento (→ orcamentos.id). |
| `servico_id` | INTEGER |  |  | Artigo da tabela de tratamentos (→ servicos.id). |
| `tratamento_id` | INTEGER |  |  | Ato do plano de tratamento (→ tratamentos.id). |
| `descricao` | TEXT |  |  | Designação. |
| `dente` | TEXT |  |  | Dente ou dentes. |
| `qtd` | REAL |  | `1` | Quantidade. |
| `preco` | REAL |  | `0` | Preço unitário sem IVA. |
| `desconto_pct` | REAL |  | `0` | Desconto em percentagem. |
| `iva` | REAL |  | `0` | Taxa de IVA em percentagem. |
| `iva_id` | INTEGER |  |  | Linha da tabela de IVA (→ ivas.id). |

### users

Utilizadores da aplicação. O `id` é o SourceID dos documentos; um utilizador nunca se apaga, desativa-se.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna (SourceID). |
| `nome` | TEXT | sim |  | Nome da pessoa. |
| `login` | TEXT | sim |  | Nome de utilizador. |
| `pass_hash` | TEXT | sim |  | Palavra-passe derivada com scrypt e sal aleatório; a palavra-passe em si não é guardada e ninguém a consegue ver. |
| `perfil` | TEXT | sim | `'rececao'` | Perfil de acesso: `admin`, `rececao`, `assistente` ou `medico`. |
| `medico_id` | INTEGER |  |  | Médico a que o utilizador corresponde (→ medicos.id), no perfil médico. |
| `ativo` | INTEGER |  | `1` | 1 = pode entrar. |
| `trocar_pw` | INTEGER |  | `0` | 1 = tem de escolher palavra-passe nova no próximo acesso (primeiro acesso ou reposição pelo administrador). |

Únicos: (login).

### sessions

Sessões abertas (expiram ao fim de 12 horas).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `token` (chave) | TEXT | sim |  | Identificador aleatório da sessão, guardado no cookie. |
| `user_id` | INTEGER |  |  | Utilizador da sessão (→ users.id). |
| `criado_em` | TEXT |  |  | Data e hora do login. |

Únicos: (token).

### logs

Registo de atividade: quem fez o quê e quando (emissões, anulações, cópias de segurança, atribuições…).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Chave interna. |
| `user_id` | INTEGER |  |  | Utilizador (→ users.id). |
| `acao` | TEXT |  |  | Ação, por exemplo `emitir FR` ou `anular documento`. |
| `detalhe` | TEXT |  |  | Pormenor, por exemplo o número do documento. |
| `data` | TEXT |  | `datetime('now','localtime')` | Data e hora (hora local do servidor). |

### config

Configuração em pares chave/valor. Chaves fiscais: `clinica_*` (dados do emitente), `fiscal_cert_numero`, `fiscal_ambiente`, `fiscal_chave_versao`, `fiscal_produtor_nif`, `fiscal_produtor_nome`, `fiscal_mbway`, `fiscal_fs_limite`, `oferta_modo`, `oferta_isencao`, `fiscal_reposicoes` (contador de reposições de cópias), `fiscal_bloqueio`, `fiscal_integridade` (resultado da última verificação), `fiscal_integridade_aceites` e `cobranca_desde` (data em que a cobrança por consulta começou: os atos anteriores não contam como por cobrar).

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `chave` (chave) | TEXT | sim |  | Nome da definição. |
| `valor` | TEXT |  |  | Valor, em texto. |

Únicos: (chave).

### adiantamento_abates

Quanto de cada fatura-recibo de adiantamento foi abatido, e em que ato.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Identificador interno. |
| `adiantamento_id` | INTEGER | sim |  | Fatura-recibo de adiantamento abatida (→ documentos.id). |
| `documento_id` | INTEGER |  |  | Fatura onde o abate saiu como desconto (→ documentos.id), incluindo a fatura final de total 0 quando o adiantamento cobre o ato inteiro; vazio só em registos de versões anteriores, que não emitiam essa fatura. |
| `tratamento_id` | INTEGER | sim |  | Ato a que o abate foi aplicado (→ tratamentos.id). |
| `valor` | REAL | sim |  | Valor abatido, em euros. |

### entidade_atos

Terceiros pagadores: a parte de cada ato que cabe à entidade do paciente. Só leva inserções (triggers `fiscal_entato_upd`, `fiscal_entato_del`): o registo com `fatura_id` vazio é o "a faturar à entidade"; faturar insere outro registo com a fatura. Um registo conta enquanto o ato estiver ligado à fatura do paciente que o gerou e ela não estiver anulada.

| Coluna | Tipo | Obrigatória | Omissão | Descrição |
|---|---|---|---|---|
| `id` (chave) | INTEGER | sim |  | Identificador interno. |
| `entidade_id` | INTEGER | sim |  | Entidade que comparticipa (→ entidades.id). |
| `tratamento_id` | INTEGER | sim |  | Ato comparticipado (→ tratamentos.id). |
| `documento_id` | INTEGER |  |  | Fatura do paciente que gerou o registo (→ documentos.id). |
| `fatura_id` | INTEGER |  |  | Fatura emitida à entidade com este ato (→ documentos.id); vazio = por faturar. |
| `valor` | REAL | sim |  | Parte da entidade, em euros, com IVA. |
| `criado_em` | TEXT |  | `datetime('now','localtime')` | Data e hora do registo. |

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
| `anamnese` | Anamnese antiga do paciente (texto). | paciente_id, alergias, doencas, medicacao, fumador, gravidez, hipertensao, diabetes, cardiaco, anticoagulantes, hepatite, observacoes, atualizado_em |
| `anamnese_perguntas` | Perguntas da anamnese definidas pelo administrador. | id, texto, tipo, opcoes, alerta, ordem, ativo |
| `anamnese_respostas` | Respostas de cada paciente à anamnese. | paciente_id, pergunta_id, valor |
| `anexos` | Ficheiros do paciente (RX, fotografias, consentimentos); o conteúdo fica em `anexos/`. | id, paciente_id, nome_original, ficheiro, mime, tamanho, categoria, descricao, dente, data, criado_por, criado_em |
| `armazens` | Armazéns de stock. | id, nome, ativo |
| `bloqueios` | Bloqueios de agenda (férias, ausências). | id, medico_id, inicio, fim, tipo, motivo, criado_por |
| `dentes_condicoes` | Condições de cada dente no odontograma. | id, paciente_id, dente, condicao, faces, notas, data |
| `especialidades` | Especialidades clínicas. | id, nome, ativo, abreviatura |
| `estados` | Estados das consultas e cores. | id, nome, cor, categoria, ordem, ativo |
| `feriados` | Feriados. | id, nome, data, fixo, ativo |
| `gabinetes` | Gabinetes. | id, nome, ativo |
| `laboratorios` | Laboratórios de prótese. | id, nome, contacto, telefone, email, ativo |
| `lista_espera` | Lista de espera. | id, paciente_id, medico_id, servico_id, preferencia, notas, estado, criado_em |
| `marcacoes` | Consultas marcadas na agenda. | id, paciente_id, medico_id, gabinete_id, servico_id, inicio, fim, estado_id, notas, primeira, criado_por, criado_em, remarcacoes, alterado_por, alterado_em, lembrete_em, sem_cobranca, fecho_clinico |
| `medicos` | Médicos (cor na agenda, comissão). | id, nome, abreviatura, especialidade_id, cedula, nif, email, telefone, cor, comissao_pct, ativo |
| `movimentos_stock` | Entradas, saídas e ajustes de stock. | id, produto_id, armazem_id, tipo, qtd, lote, validade, data, motivo, user_id |
| `notas_clinicas` | Notas clínicas. | id, paciente_id, medico_id, user_id, data, texto, marcacao_id |
| `pacientes_medicos` | Atribuição de pacientes a médicos (controlo de acesso do perfil médico). | paciente_id, medico_id, motivo, atribuido_por, atribuido_em |
| `perio_exames` | Exames periodontais. | id, paciente_id, data, medico_id, dados, notas, criado_em |
| `produtos` | Produtos de stock (consumíveis; não são artigos de faturação). | id, codigo, nome, familia, unidade, stock_min, stock_ideal, preco_custo, fornecedor, ativo |
| `proteses` | Trabalhos de laboratório. | id, paciente_id, medico_id, laboratorio_id, tipo, descricao, dentes, cor, referencia, data_emissao, data_prevista, data_envio, data_rececao, data_entrega, fase, custo, notas |
| `razoes_visita` | Razões da primeira visita. | id, abreviatura, descricao, ativo |
| `series` | Numeração dos documentos anteriores à faturação certificada (legado); os documentos novos usam `series_fiscais`. | id, tipo, ano, prefixo, ultimo |
| `sms_historico` | Histórico de SMS e e-mails enviados. | id, paciente_id, telefone, texto, data, estado, user_id, canal, erro, marcacao_id |
| `sms_modelos` | Modelos de mensagens. | id, nome, texto, ativo, assunto |
