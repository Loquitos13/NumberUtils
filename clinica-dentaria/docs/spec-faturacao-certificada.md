# Spec — faturação pronta a certificar pela AT

Pedido do dono: emitir faturas, recibos, notas de crédito, etc. a partir desta app; preparar tudo o que a certificação exige (a submissão à AT é feita depois); cada consulta termina com um pagamento ou uma oferta; exportar o SAF-T; exportar a fatura de uma consulta com os preços da tabela de tratamentos. Prático e fácil de usar.

Fontes e requisitos detalhados (ler antes de implementar): `docs/fiscal/R1-certificacao.md`, `R2-saft.md`, `R3-atcud-qr.md`, `R4-clinica.md`. XSD oficial e exemplo em `test/fixtures/saft/`.

Regras do projeto: Node ≥ 22.13, **zero dependências**, node:sqlite, node:crypto; vanilla JS; pt-PT; testes `node:test` na superfície HTTP (como `test/financeiro.test.js`) + funções puras exportadas quando são algoritmos (assinatura, QR, XML).

## 1. Dois ambientes
- `fiscal_cert_numero` (config, por omissão `0`) e `fiscal_ambiente`: **preparacao** (enquanto não há certificado) ou **producao**.
- **Preparação**: tudo funciona como em produção (assinatura, cadeia, QR, SAF-T) para se poder testar e mostrar à AT, mas: os documentos imprimem em destaque `Documento sem validade fiscal — programa em processo de certificação pela AT` em vez da menção de programa certificado; séries sem código de validação são permitidas e o ATCUD fica `0`; `SoftwareCertificateNumber` = 0.
- **Produção**: só depois de "Entrar em produção" (admin), que exige: n.º de certificado > 0, NIF e nome do produtor, dados da empresa completos (nome, NIF válido, morada, código postal `NNNN-NNN`, localidade), chave privada presente, e pelo menos as séries FT/FR/NC/RG/OR com código de validação AT. Ao entrar em produção fecham-se as séries de preparação (estado F) e passam a usar-se só séries de produção. **Em produção não se emite numa série sem código de validação** (R3). Não há caminho de volta pela interface.
- Documentos antigos (emitidos antes desta versão, sem assinatura) ficam como estão, marcados `legado`, só de leitura, fora do SAF-T.

## 2. Modelo de dados (migrações idempotentes em `db.js`)
- `series_fiscais` (id, tipo_doc, identificador, ambiente `preparacao|producao`, tipo_serie `N|F|R`, classe `SI|WD|PY`, codigo_validacao, num_inicial DEFAULT 1, data_prevista, estado `A|F`, ultimo INTEGER DEFAULT 0, ultimo_hash, ultimo_system_entry, criado_em, criado_por; UNIQUE(tipo_doc, identificador COLLATE NOCASE)).
  - Identificador: ≤ 35, `^[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$`, não começa por "AT". Por omissão um por ano: `<ANO>` em produção (ex. `2027`), `P<ANO>` em preparação, `F<ANO>` formação. Nunca se apaga; só se fecha.
  - Código de validação: ≥ 8, só `[BCDFGHJKLMNPQRSTVWXYZ2-9]`; aviso se começar por `AA` (testes da AT). Imutável depois do 1.º documento.
- Tipos internos (= tipos SAF-T): `FT`, `FS`, `FR`, `NC`, `ND` (SI); `OR`, `PF` (WD); **`RG`** recibo (PY). O antigo `RC` passa a `RG` nos documentos novos (rótulo "Recibo").
- `documentos` — novas colunas: serie_id, seq, hash, hash_control, system_entry_date, atcud, qr (string congelada), ambiente, legado (1 nos antigos), cliente_nome, cliente_nif, cliente_morada, cliente_cp, cliente_localidade, cliente_pais (snapshot à data), data_prestacao, origem (ex. `OR P2026/3`, para OrderReferences), estado_em, estado_por, estado_motivo, impressoes (contador), formacao (0/1).
  - `numero` passa a `TIPO IDENTIFICADOR/SEQ` (regex `[^ ]+ [^/^ ]+/[0-9]+`).
- `documento_linhas` — novas colunas: produto_codigo, unidade DEFAULT 'UN', iva_codigo (`ISE|RED|INT|NOR`), isencao_cod, isencao_motivo, desconto_valor, oferta_motivo, ref_documento (NC/ND: número do documento de origem), ref_motivo.
- `pagamentos` — nova coluna `mecanismo` (código SAF-T). Tabela de meios: Numerário `NU`, Multibanco/TPA débito `CD`, Cartão de crédito `CC`, Transferência `TB`, Cheque `CH`, Referência MB `MB`, MB WAY (config `fiscal_mbway`, omissão `OU`), Cheque-dentista `OU`, Outro `OU`.
- Orçamentos e pró-formas são WorkingDocuments assinados: um orçamento em rascunho edita-se; **"Emitir"** finaliza-o (número `OR …`, hash, ATCUD, QR) e daí em diante é imutável (alterar = anular e criar outro). Pró-forma idem (`PF`). Guardar os mesmos campos fiscais (na tabela `orcamentos` ou em `documentos` com tipo OR/PF — escolher o que der menos código e manter os ecrãs existentes a funcionar).
- `tratamentos` — novas colunas: oferta_motivo, oferta_por, oferta_em.
- `fiscal_eventos` (id, quando, user_id, tipo, detalhe): geração/troca de chave, criação/fecho de séries, entrada em produção, exportações SAF-T, reposição de cópia detetada, falha de integridade.

## 3. Núcleo fiscal — `fiscal.js` (servidor)
Interface pequena; `server.js` só chama isto.
- **Chave**: RSA 1024 gerada no 1.º arranque em `DATA_DIR/fiscal/chave-privada.pem` (modo 0600), versão em config `fiscal_chave_versao` (1). `chavePublicaPem()` para descarregar (`.txt`) e anexar à Modelo 24. Nunca sai pela API a chave privada. A cópia de segurança (ZIP) inclui a pasta `fiscal/`.
- **Assinar** (R1): mensagem `data;system_entry_date;numero;total(2 casas);hash_anterior` → `crypto.sign('RSA-SHA1')` → Base64 (172). Cadeia por série. `system_entry_date` = hora local do servidor `AAAA-MM-DDTHH:MM:SS`.
- **Emitir** (numa só transação): escolher série ativa do tipo e ambiente; validar (abaixo); `seq = ultimo + 1`; número; snapshot do cliente; assinar; ATCUD (`codigo-seq` ou `0`); string QR (R3, campos A…R, omissão de opcionais); gravar; atualizar `ultimo`, `ultimo_hash`, `ultimo_system_entry`.
- **Validações de emissão** (4xx com mensagem em pt-PT):
  - data do documento ≤ hoje, e ≥ data do último documento da série; relógio do servidor anterior ao último `system_entry_date` global → 409 pedindo confirmação (`confirmar_relogio: true`).
  - linha com taxa 0 exige `isencao_cod` + `isencao_motivo` (6–60); linha com taxa > 0 não os pode ter; quantidade > 0; desconto 0–100 %; sem valores negativos.
  - FS ≤ 100,00 €; FR exige pagamentos cuja soma = total; NC/ND exigem documento de origem não anulado, do mesmo cliente; NC ≤ saldo creditável por linha; NC para motivo "erro nos dados" recusada com indicação de anular e emitir novo (R4, Ofício 25120/2026) — o motivo da NC é uma escolha: devolução / desconto posterior / rescisão / outro.
  - NIF 999999990 ou vazio → "Consumidor final"; NIF de particular aceite sempre; para empresas/entidades NIF obrigatório.
  - em produção: série com código de validação; nunca `ATCUD:0`.
- **Anular**: estado `A` + `estado_em/por/motivo`; proibido se tiver NC/ND/recibo ativo; o documento mantém número, hash, linhas. Recibos anulam-se do mesmo modo.
- **Imutabilidade**: triggers SQLite que abortam `UPDATE` de qualquer coluna fiscal e `DELETE` em `documentos`/`documento_linhas` não-legado (permitido só: estado N→A com os campos de estado, `impressoes`). O CRUD genérico não pode tocar nestas tabelas.
- **Dados mestres bloqueados** (R1 3.3.3–3.3.5): depois de haver documentos, o NIF do paciente só se preenche se estava vazio; a descrição de um serviço com documentos não se altera (cria-se outro / desativa-se). Os snapshots garantem que a 2.ª via sai igual.
- **Integridade**: `verificar()` percorre todas as séries: sequência sem falhas, assinatura de cada documento válida com a chave pública, encadeamento certo. Corre no arranque (rápido: últimos 50 por série + contagens) e por pedido (completo). Falha → evento, aviso vermelho ao admin e **emissão bloqueada** até o admin registar um relato (R1, art. 11.º).
- **Reposição de cópia**: `DATA_DIR/fiscal/estado.json` guarda o `ultimo` de cada série fora da BD; no arranque, se a BD estiver atrás → evento "reposição detetada", contador `fiscal_reposicoes` +1, séries afetadas fechadas e novas criadas (R1 2.5).
- **Modo de formação**: série `F…` (tipo_serie F); documentos com `formacao=1`, cabeçalho com os dados do produtor no lugar do cliente e a menção `Documento emitido para fins de Formação`; não entram nos saldos nem nas estatísticas. Interruptor por utilizador na sessão (só admin liga).

## 4. Código QR — `qr.js`
Codificador próprio, sem dependências: modo byte, ECC **M**, versão automática ≥ 9 (até 40), máscara por penalização, saída SVG (`viewBox` em módulos + margem de 4 módulos). Testado contra uma implementação independente (descodificar o SVG gerado e obter a string original). Função pura `qrSvg(texto)`.

## 5. Impressão — `impressao.js` (servidor)
Os layouts são do produtor (R1 3.2.9): o HTML dos documentos passa a ser gerado no servidor, `GET /api/documentos/:id/html` (e orçamentos), a partir do que está gravado (snapshot), nunca de dados do browser. Só existe para documentos emitidos.
- Cabeçalho da clínica; "Original" na 1.ª impressão, "2.ª via" nas seguintes (contador `impressoes`); tipo e número; data (e hora em OR/PF); cliente (ou "Consumidor final"); linhas com quantidade, descrição, preço unitário, desconto, taxa, total; totais por taxa; motivo de isenção por extenso (`Isento artigo 9.º do CIVA`) com referência às linhas; meios de pagamento; documento de origem (NC/ND/recibos).
- `ATCUD:…` em todas as páginas e imediatamente acima do QR; QR ≥ 30 × 30 mm, longe das margens; `XXXX-Processado por programa certificado n.º N/AT` (assinados) ou `Emitido por programa certificado n.º N/AT` (recibos); em preparação, a menção de sem validade fiscal.
- OR/PF/recibos: `Este documento não serve de fatura`. Anulados: marca "ANULADO" e motivo. Formação: menção própria.
- A4, cabeçalho de tabela repetido, linhas sem quebrar, "Página X de Y", valores à direita (corrige as propostas 4 e 50). O envio por e-mail usa o mesmo HTML.

## 6. SAF-T — `saft.js`
`GET /api/saft?ano=AAAA[&mes=MM]` (admin): XML 1.04_01 em **Windows-1252**, conforme R2: Header, Customer (genérico "Consumidor final" + um por NIF/nome), Product (serviços `S`, produtos `P`), TaxTable, SalesInvoices, WorkingDocuments (OR, PF), Payments (RG). Sem negativos, sem elementos vazios, datas sem zona. Só o ambiente atual; nunca os `legado` nem os de formação.
- `GET /api/saft/verificar?...` devolve a lista de problemas antes de exportar (dados da empresa em falta, clientes sem país, etc.).
- Cada exportação fica em `fiscal_eventos`. O ecrã lembra o prazo (dia 5 do mês seguinte) e mostra os meses já exportados.
- Testes: validar com `xmllint --schema test/fixtures/saft/SAFTPT1.04_01.xsd10.xsd` (se o binário existir; senão o teste é ignorado com aviso), mais testes próprios das regras que o XSD 1.0 não cobre (isenção ↔ taxa, totais, anulados fora dos totais, NetTotal + TaxPayable = GrossTotal, encoding, sequência, References das NC). Na implementação, validar também uma vez com o XSD 1.1 oficial via `python3 -c "import xmlschema…"`.

## 7. Cada consulta termina com pagamento ou oferta — `cobranca.js` + ecrã
- `GET /api/consultas/:marcacao_id/cobranca` → atos feitos nesta consulta (e os do paciente feitos e ainda por faturar), cada um com preço da tabela, desconto da entidade, IVA/isenção; total; pagamentos já feitos; estado `por_cobrar | parcial | cobrada | oferta | sem_atos`.
- `POST /api/consultas/:marcacao_id/cobrar` com `{ linhas:[{tratamento_id | servico_id, oferta_motivo?}], nif?, pagamentos:[{mecanismo, valor}] }` → numa transação: marca as ofertas; emite **FR** se os pagamentos cobrem o total, senão **FT** + **RG** pelo valor recebido (ou só FT se nada foi pago); devolve os documentos. Pagamento misto permitido. Troco calculado no ecrã (numerário).
- **Oferta**: preço de tabela + desconto de 100 % + motivo obrigatório (`promocao` | `cortesia` | `garantia` | `outro` + texto). Config `oferta_modo`: `registo` (por omissão: a oferta fica registada no tratamento e no relatório de ofertas, sem documento fiscal quando tudo é oferta) ou `fatura` (sai sempre como linha a 100 % de desconto, mesmo sozinha). Numa fatura com outros atos pagos, os atos oferecidos saem como linhas com desconto de 100 % (`UnitPrice` 0, `SettlementAmount` = preço) com o código `oferta_isencao` (config; omissão `M99`, alternativa `M07`).
- Consulta sem atos registados: o ecrã propõe o serviço da marcação ao preço de tabela; a receção cobra-o ou marca-o como oferta. Uma consulta não passa a "Concluída" sem estar `cobrada`, `oferta` ou explicitamente "sem cobrança" com motivo.
- Adiantamentos: receber dinheiro sem ato feito emite uma **fatura-recibo de adiantamento** (linha "Adiantamento por conta de tratamento", produto tipo `O`, com a taxa/isenção do tratamento previsto); a fatura final abate-o (linha negativa não é permitida → desconto/abate como linha de regularização conforme R4) — deixa de haver "recibo por conta" sem documento.
- Alertas: atos feitos sem fatura (no Início e numa listagem), a vermelho a partir do 5.º dia útil. Relatório mensal de ofertas por motivo, médico e paciente.
- Terceiros pagadores: a linha pode ser repartida entre paciente e entidade (percentagem da entidade na ficha/entidade): gera a fatura do paciente pelo copagamento e acumula a parte da entidade para uma fatura periódica à entidade (com NIF obrigatório). Se isto não couber nesta fase, deixar o modelo preparado e documentar.

### Decisões tomadas na implementação
Onde este texto e a aplicação divergem, vale o que está aqui.
- **Fatura sem pagamento.** Uma consulta cuja fatura (FT) foi emitida sem pagamento, ou só com parte dele, pode passar a "Concluída": o ato está documentado e a dívida fica visível (estado "Em dívida", saldo do paciente, Faturação › Saldos de pacientes). "Cobrada" não é condição para concluir; o que não pode é haver atos sem documento, sem oferta e sem "sem cobrança".
- **Adiantamento.** A fatura final abate o adiantamento como desconto na linha do ato (sem linha negativa nem linha de regularização) e indica nas observações a fatura-recibo de adiantamento. Um ato coberto por inteiro pelo adiantamento tem também fatura final (FT de total 0: linha ao preço normal, desconto de 100 %, sem pagamentos) e fica ligado a ela; o núcleo só aceita total 0 em ofertas ou quando `origem` refere um adiantamento emitido do mesmo paciente. `origem` leva todos os adiantamentos abatidos, separados por "; " (no SAF-T, um `OrderReferences` por número). Os atos que versões anteriores deixaram ligados à fatura-recibo de adiantamento continuam válidos. Por confirmar com o contabilista (`docs/certificacao/guia.md`, perguntas 18 a 20).
- **Atos fora de uma marcação.** Cobram-se por paciente e dia (`/api/pacientes/:id/cobranca?data=` e `/cobrar?data=`), com a mesma lógica e a mesma janela; não têm serviço proposto nem "sem cobrança".
- **Comissões.** A comissão é do médico que fez o ato e conta sobre o valor do ato (preço menos descontos comerciais) na data da fatura do ato, seja pago pelo paciente, por adiantamento ou por uma entidade. A fatura-recibo de adiantamento e a fatura à entidade não dão comissão por si. Decisão a validar pela clínica (guia, §11).
- **Recibos.** Um recibo liquida sempre faturas e nunca passa do que elas têm em dívida: o servidor responde 400 e aponta para "Receber adiantamento". O pagamento de um documento anterior à certificação fica num recibo interno marcado como legado (sem assinatura nem ATCUD, fora do SAF-T).
- **Terceiros pagadores.** Desligado por omissão. `entidades.desconto_pct` continua a ser um desconto comercial; `entidades.comparticipacao_pct` (0 a 99,99) é a parte do valor do ato que a entidade paga. Com ela, a fatura do paciente leva o preço de tabela e um desconto que junta os dois, mais a menção "Comparticipação <entidade> X %" nas observações; a parte da entidade fica em `entidade_atos` (só inserções) e fatura-se de uma vez em Relatórios › A faturar a entidades: uma FT em nome da entidade, uma linha por ato, paciente só pelo n.º de processo. Um ato oferecido não se fatura à entidade. Só a janela "Cobrar" reparte; o "Novo documento" manual não. O recibo do pagamento da entidade fica para depois. Por confirmar com o contabilista (guia, perguntas 7 e 23 a 25).
- **Quem corrige documentos.** O médico não anula documentos nem emite notas de crédito ou de débito (403); a receção e o administrador sim.

## 8. Ecrãs (prático, poucos botões)
- **Consulta / Início / Agenda**: botão principal **"Cobrar"** (ou "Cobrar 85 €") abre uma só janela: linhas com preço, cada uma com "Oferta" (pede motivo); NIF (pré-preenchido, "Consumidor final" se vazio); meios de pagamento com atalhos (Numerário, Multibanco, MB WAY, Transferência) e total em falta/troco; **Emitir e imprimir**. Depois: "Imprimir", "Enviar por e-mail", "Feito". Teclado: Enter emite, Esc cancela.
- **Faturação › Documentos**: lista com número novo, estado, QR/ATCUD no detalhe; "2.ª via", "Nota de crédito" (com motivo), "Anular" (com motivo; explica quando usar NC vs. anular).
- **Faturação › SAF-T**: escolher mês/ano → "Verificar" → "Exportar"; prazo e histórico.
- **Configuração › Faturação certificada** (admin): estado (preparação/produção), checklist do que falta para produção, dados do produtor e n.º de certificado, descarregar chave pública, séries (criar, colar código de validação, fechar), meios de pagamento → código SAF-T, modo e código das ofertas, limite da FS, verificação de integridade, modo de formação.
- Mensagens de erro dizem o que fazer. Acessível (teclado, rótulos, contraste) como o resto da app.

## 9. Documentação para a certificação (`docs/certificacao/`)
Guia passo a passo (Modelo 24, chave pública, testes, registo de séries no Portal); matriz requisito → onde está implementado → teste; dicionário de dados gerado a partir do esquema; descrição técnica (assinatura, cadeia, integridade, cópias, acessos); perguntas para o contabilista (R4).

## 10. Fora de âmbito (documentar como próximos passos)
Webservices da AT (séries e e-Fatura em tempo real) — exigem certificado do produtor emitido pela AT; assinatura eletrónica qualificada de PDF; regime de IVA de caixa; guias de transporte; faturação automática a seguradoras.

## Critérios de aceitação
1. `npm test` verde, incluindo: assinatura verificável com a chave pública (e com `openssl dgst -sha1 -verify` quando existir); cadeia; ATCUD; strings QR iguais aos exemplos oficiais; QR descodificável; imutabilidade por trigger; bloqueios de NC/anulação; SAF-T válido pelo XSD; fluxo consulta → FR / FT + RG / oferta.
2. `npm run e2e` verde com o novo fluxo "Cobrar".
3. Um SAF-T de um mês de demonstração valida no XSD 1.1 oficial sem erros.
4. Em produção simulada (certificado 9999, séries com código), é impossível emitir sem código de validação, alterar um documento emitido, ou imprimir um documento não emitido.
