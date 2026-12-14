# Matriz de requisitos da certificação

Para o técnico da AT ou o auditor. Cada linha liga um requisito legal ao sítio do código que o cumpre e ao teste automático que o prova (`npm test`, na pasta `clinica-dentaria`).

Diplomas: Portaria n.º 363/2010 (certificação), Despacho n.º 8632/2014 (requisitos técnicos), Decreto-Lei n.º 28/2019 (faturação e arquivo), Portaria n.º 195/2020 e Especificações Técnicas do código QR v1.1 (ATCUD e QR), Portaria n.º 302/2016 (SAF-T (PT) 1.04_01), Decreto-Lei n.º 198/2012 (comunicação de faturas), CIVA.

Estados usados:

- **cumprido**: implementado e provado por um teste que está neste repositório;
- **parcial**: implementado em parte; a coluna "Como" diz o que falta;
- **a confirmar**: a implementação pertence a um módulo desenvolvido em paralelo (`impressao.js`, `saft.js`, `cobranca.js` e os ecrãs) que não estava neste ramo quando o documento foi escrito. O requisito consta da especificação (`docs/spec-faturacao-certificada.md`); o estado e o nome do teste revêem-se depois da integração;
- **fora de âmbito**: não implementado nesta versão, por decisão (lista no fim).

As referências aos pontos do Despacho n.º 8632/2014 só aparecem onde a pesquisa (`docs/fiscal/R1-certificacao.md`) as identificou. Nas outras linhas o requisito vem do mesmo Despacho, sem número de ponto: a confirmar contra o texto oficial.

## Testes citados

| Id | Ficheiro | Nome do teste |
|---|---|---|
| F1 | `test/fiscal.test.js` | mensagem a assinar: exemplos literais do Despacho 8632/2014 (o 1.º documento termina em ";") |
| F2 | `test/fiscal.test.js` | ATCUD = código de validação + "-" + sequência; sem código fica "0" |
| F3 | `test/fiscal.test.js` | string QR byte a byte igual aos exemplos oficiais (Especificações Técnicas v1.1) e aos da clínica |
| F4 | `test/fiscal.test.js` | identificador de série e código de validação: regras da AT |
| F5 | `test/fiscal.test.js` | emissão assinada: 172 caracteres, verificável com a chave pública (e com o openssl), cadeia por série e tipo |
| F6 | `test/fiscal.test.js` | em preparação o ATCUD é "0"; a string QR fica congelada no documento com os campos pela ordem oficial |
| F7 | `test/fiscal.test.js` | recibo passa a RG: numerado e com ATCUD/QR, mas sem assinatura; vários meios com código SAF-T |
| F8 | `test/fiscal.test.js` | documento emitido é imutável mesmo por SQL direto (triggers); só a anulação e o contador de impressões passam |
| F9 | `test/fiscal.test.js` | anulação: mantém número, hash e linhas; regista motivo, utilizador e data; bloqueada com NC ou recibo ativos |
| F10 | `test/fiscal.test.js` | NC não pode creditar numa linha mais do que essa linha vale |
| F11 | `test/fiscal.test.js` | datas e sequência: nem futuras nem anteriores ao último da série; relógio atrasado pede confirmação |
| F12 | `test/fiscal.test.js` | fatura simplificada: limite legal de 100 € e limite configurável abaixo disso |
| F13 | `test/fiscal.test.js` | isenção ↔ taxa: 0 % exige código e motivo (6–60); taxa > 0 não os pode ter; quantidades, preços e descontos válidos |
| F14 | `test/fiscal.test.js` | adquirente: sem NIF fica consumidor final (999999990); faturar a uma entidade exige o NIF dela |
| F15 | `test/fiscal.test.js` | dados mestres bloqueados depois de haver documentos: NIF do paciente e designação do serviço |
| F16 | `test/fiscal.test.js` | orçamento: rascunho editável; "emitir" assina-o como OR e fica imutável; pró-forma sai assinada como PF |
| F17 | `test/fiscal.test.js` | modo de formação: série F, documentos marcados e fora dos saldos e das estatísticas; só o admin liga |
| F18 | `test/fiscal.test.js` | documentos anteriores a esta versão: legado, intactos e só de leitura |
| F19 | `test/fiscal.test.js` | séries: criação validada, identificador único sem distinguir maiúsculas, código imutável depois do 1.º documento, fecho sem apagar |
| F20 | `test/fiscal.test.js` | chave privada: ficheiro 0600, nunca devolvida por nenhum endpoint; endpoints fiscais só para administradores |
| F21 | `test/fiscal.test.js` | reposição de uma cópia antiga: detetada pelo estado.json, conta, fecha as séries afetadas e abre outras |
| F22 | `test/fiscal.test.js` | produção: só entra com tudo o que a certificação exige; sem caminho de volta |
| F23 | `test/fiscal.test.js` | em produção: ATCUD real, nunca "0"; sem código de validação não se emite |
| F24 | `test/fiscal.test.js` | integridade: total adulterado e linha apagada são detetados e bloqueiam a emissão até haver relato |
| Q1 | `test/qr.test.js` | capacidade em bytes (nível M) das versões 9–12 é a da norma |
| Q2 | `test/qr.test.js` | tamanho = 17 + 4 × versão; a versão sobe exatamente nos limites de capacidade |
| Q3 | `test/qr.test.js` | versão mínima 9 por omissão; versaoMin configurável; texto demasiado longo lança |
| Q4 | `test/qr.test.js` | padrões de função: localizadores, separadores, temporização, alinhamento e módulo escuro |
| Q5 | `test/qr.test.js` | bits de formato: duas cópias iguais, BCH válido, nível M e a máscara realmente aplicada |
| Q6 | `test/qr.test.js` | bits de versão (≥ 7): duas cópias com o valor da norma |
| Q7 | `test/qr.test.js` | Reed–Solomon: síndromes nulas em todos os blocos; modo byte; todos os codewords colocados |
| Q8 | `test/qr.test.js` | bytes: ASCII exato; acentos em ISO-8859-1 (1 byte); fora do Latin-1 → UTF-8 |
| Q9 | `test/qr.test.js` | matrizes douradas dos exemplos oficiais da AT e da clínica (conferidas com implementação independente) |
| Q10 | `test/qr.test.js` | SVG: viewBox em módulos com margem de 4, lado em mm (símbolo ≥ 30 mm), preto sobre branco e os mesmos módulos |
| L | `test/login.test.js` | todos os testes do ficheiro (bloqueios de login, sessões, CSRF, último administrador) |
| P | `test/financeiro.test.js` | utilizador novo tem de mudar a palavra-passe antes de usar a app |
| B | `test/backup.test.js` | a cópia de segurança é um ZIP com clinica.db e os anexos |
| D | `test/dicionario.test.js` | dicionário de dados: todas as tabelas e colunas fiscais descritas e ficheiro commitado atualizado |

`test/saft.test.js`, `test/impressao.test.js` e `test/cobranca.test.js` são dos módulos em paralelo: a confirmar após integração.

## 1. Certificação, assinatura e inalterabilidade (Portaria 363/2010, Despacho 8632/2014, DL 28/2019)

| N.º | Requisito | Fonte | Como a aplicação o cumpre | Ficheiro / função | Teste | Estado |
|---|---|---|---|---|---|---|
| 1.1 | Assinatura RSA 1024 bits, SHA-1, PKCS#1 v1.5, Base64 com 172 caracteres, verificável com a chave pública | Despacho 8632/2014; Portaria 363/2010 art. 3.º | `crypto.sign('RSA-SHA1', mensagem, chave)`; chave gerada no primeiro arranque | `fiscal.js` `chavePrivada`, `emitir` | F5 (também com `openssl dgst -sha1 -verify`, quando instalado) | cumprido |
| 1.2 | Mensagem a assinar `InvoiceDate;SystemEntryDate;InvoiceNo;GrossTotal;Hash anterior`; no primeiro documento termina em `;` | Despacho 8632/2014 | Função pura, testada com os exemplos literais do Despacho | `fiscal.js` `mensagemAssinar` | F1 | cumprido |
| 1.3 | Cadeia por tipo de documento e série; FT, FS, FR, NC, ND e OR, PF assinados; recibos sem assinatura | Despacho 8632/2014; XSD SAF-T | Cada série guarda `ultimo_hash`; RG (classe PY) sai sem `hash` | `fiscal.js` `emitir`; `series_fiscais.ultimo_hash` | F5, F7, F16 | cumprido |
| 1.4 | `Hash`, `HashControl` e `SystemEntryDate` gravados com o documento e imutáveis | Despacho 8632/2014 | Gravados na transação da emissão; colunas protegidas por trigger | `fiscal.js` `emitir`; `db.js` `triggersFiscais` | F5, F8 | cumprido |
| 1.5 | Menção `XXXX-Processado por programa certificado n.º N/AT` (4 caracteres: 1.º, 11.º, 21.º, 31.º do hash); nos recibos `Emitido por programa certificado n.º N/AT` | Despacho 8632/2014; Portaria 363/2010 | N.º de certificado configurável (`fiscal_cert_numero`); os 4 caracteres já seguem no campo Q do QR. A impressão é de `impressao.js` | `fiscal.js` `stringQR`, `guardarConfig`; `impressao.js` | F3 (4 caracteres); `test/impressao.test.js` a confirmar após integração | a confirmar |
| 1.6 | `Este documento não serve de fatura` em OR, PF e recibos; OR e PF com data e hora | Despacho 8632/2014 | `system_entry_date` gravado; menção na impressão | `impressao.js` | `test/impressao.test.js` a confirmar após integração | a confirmar |
| 1.7 | Nada se imprime, pré-visualiza ou envia sem estar finalizado e assinado | Despacho 8632/2014 | O orçamento em rascunho vive em `orcamentos` e só entra em `documentos` ao emitir; a impressão só existe para documentos emitidos e é gerada no servidor | `server.js` (`orcamentos/:id/emitir`); `impressao.js` | F16 (rascunho ≠ emitido); `test/impressao.test.js` a confirmar após integração | a confirmar |
| 1.8 | Documentos emitidos não se alteram nem apagam; anulação = estado "A" com data, motivo e utilizador | Portaria 363/2010 art. 3.º; Despacho 8632/2014 | Triggers SQLite abortam `UPDATE`/`DELETE`, mesmo por SQL direto; `anular` só muda o estado | `db.js` `triggersFiscais`; `fiscal.js` `anular` | F8, F9 | cumprido |
| 1.9 | Proibido: NC sobre documento anulado ou já todo retificado; anular documento com NC, ND ou recibo ativos; NC parciais controladas por valor | Despacho 8632/2014 | Validações na emissão da NC (saldo por creditar do documento e por linha) e na anulação | `fiscal.js` `emitir`, `anular` | F9, F10 | cumprido |
| 1.10 | Numeração sequencial sem saltos; data futura; data anterior à do último documento da série; relógio anterior ao último `SystemEntryDate` pede confirmação | Despacho 8632/2014 | `seq = ultimo + 1` na transação; data futura recusada (mais estrito do que o alerta pedido); relógio atrasado devolve 409 até haver `confirmar_relogio` | `fiscal.js` `emitir`, `verificar` | F11 | cumprido |
| 1.11 | Séries inibíveis e nunca apagáveis; séries distintas para normal, formação e recuperação | Despacho 8632/2014 | Séries só se fecham (estado F), sem reabertura; identificador único por tipo; séries N e F. Séries de recuperação (manuais "M", pós-reposição "D") não existem | `fiscal.js` `criarSerie`, `alterarSerie` | F19, F17 | parcial |
| 1.12 | Modo de formação: série própria, documentos identificados, menção `Documento emitido para fins de Formação`, cabeçalho com os dados do produtor | Despacho 8632/2014 | Série `F…`, `documentos.formacao = 1`, fora dos saldos e das estatísticas; só o administrador liga, por sessão. Menção e cabeçalho são da impressão | `fiscal.js` `serieParaEmitir`; `server.js` (`fiscal/formacao`); `impressao.js` | F17; `test/impressao.test.js` a confirmar após integração | parcial (impressão a confirmar) |
| 1.13 | 2.ª via com o conteúdo original (nome e morada à data) e indicação de que não é o original | Despacho 8632/2014 | Dados do adquirente copiados para `documentos.cliente_*` na emissão; contador `impressoes` | `fiscal.js` `adquirente`; `impressao.js` | F14, F8 (contador); `test/impressao.test.js` a confirmar após integração | a confirmar |
| 1.14 | Motivo de isenção obrigatório e impresso; "Consumidor final" sem NIF; fatura simplificada até 100 € | CIVA art. 36.º n.º 5 e art. 40.º; Despacho 8632/2014 | Linha a 0 % exige código `Mnn` e texto de 6 a 60 caracteres; sem NIF grava 999999990; FS limitada a 100 € (ou menos, por configuração) | `fiscal.js` `emitir`, `adquirente` | F13, F14, F12; impressão do motivo: `test/impressao.test.js` a confirmar após integração | cumprido (impressão a confirmar) |
| 1.15 | Controlo de acesso por utilizador; palavra-passe mudada no primeiro acesso e depois de reposta; o administrador não a vê; identificador do utilizador (SourceID) não reutilizável | Portaria 363/2010 art. 3.º; Despacho 8632/2014 | Login obrigatório; palavras-passe em scrypt com sal; `trocar_pw`; utilizadores desativam-se, não se apagam; endpoints fiscais só para administradores | `server.js` (login, `password`, `users`); `db.js` `hashPassword` | L, P, F20 | cumprido |
| 1.16 | Dados mestres bloqueados depois de haver documentos: NIF do cliente, nome do cliente sem NIF, descrição do artigo | Despacho 8632/2014, 3.3.3 a 3.3.5 | NIF do paciente só se preenche se estava vazio ou 999999990; a designação de um serviço com documentos não muda nem se apaga. O nome de um paciente sem NIF pode ser corrigido na ficha; os documentos já emitidos guardam o nome da data | `fiscal.js` `dadosMestres` | F15 | parcial |
| 1.17 | Cópias de segurança periódicas; registo do número de reposições; validação da base de dados no arranque e no fecho; bloqueio se a integridade estiver em causa | Despacho 8632/2014, 2.5 | Cópia ZIP pedida pelo administrador (inclui `fiscal/`), sem agendamento automático; contador `fiscal_reposicoes`; verificação no arranque e a pedido, não no fecho; falha bloqueia a emissão até haver relato | `server.js` `backup`; `fiscal.js` `detetarReposicao`, `verificar`, `relatar` | F21, F24; B (não cobre a pasta `fiscal/`) | parcial |
| 1.18 | Recibos com `PaymentType` RG; origem do documento (`OrderReferences`) e documento retificado (`References`) | XSD SAF-T; Despacho 8632/2014 | Recibos novos são RG; `documentos.origem`; `documento_linhas.ref_documento` e `ref_motivo`. A exportação é de `saft.js` | `fiscal.js` `emitir`; `saft.js` | F7, F9; `test/saft.test.js` a confirmar após integração | cumprido nos dados (SAF-T a confirmar) |
| 1.19 | Documentação técnica e dicionário de dados por versão | Portaria 363/2010; Despacho 8632/2014 | Esta pasta; o dicionário é gerado do esquema e um teste falha se ficar desatualizado | `docs/certificacao/`; `scripts/dicionario-dados.js` | D | cumprido |
| 1.20 | Chave privada só do produtor, protegida também durante a assinatura | Portaria 363/2010 art. 3.º | Ficheiro `fiscal/chave-privada.pem` com modo 0600; nenhum endpoint a devolve. Ver limitações em `descricao-tecnica.md` §10 | `fiscal.js` `chavePrivada`, `api` | F20 | parcial |
| 1.21 | Base de dados não encriptada | Despacho 8632/2014 | SQLite sem cifra (`data/clinica.db`) | `db.js` | sem teste | cumprido |
| 1.22 | Sem valores negativos; descontos entre 0 e 100 %; quantidades positivas | Despacho 8632/2014 | Validado em cada linha | `fiscal.js` `emitir` | F13 | cumprido |
| 1.23 | Registar a data da prestação (`TaxPointDate`) | Despacho 8632/2014; CIVA art. 36.º | `documentos.data_prestacao` (por omissão, a data do documento) | `fiscal.js` `emitir` | sem teste próprio | cumprido |
| 1.24 | Alertar quando falta um campo obrigatório do SAF-T | Despacho 8632/2014 | Lista de verificação para entrar em produção; `GET /api/saft/verificar` antes de exportar | `fiscal.js` `checklist`; `saft.js` | F22; `test/saft.test.js` a confirmar após integração | a confirmar |
| 1.25 | O utilizador não escolhe que documentos são assinados nem altera os modelos de impressão | Despacho 8632/2014, 3.2.9 | Tipos e classes fixos no código; HTML gerado no servidor a partir do que está gravado | `fiscal.js` `CLASSES`; `impressao.js` | `test/impressao.test.js` a confirmar após integração | a confirmar |
| 1.26 | Interface em português | Despacho 8632/2014 | Toda a aplicação e as mensagens de erro estão em pt-PT | `public/` | sem teste | cumprido |
| 1.27 | Conservação por 10 anos de documentos, cópias e documentação, em local distinto | DL 28/2019 (artigo a confirmar) | Procedimento da clínica, descrito em `guia.md` §8; a aplicação nunca apaga documentos | `guia.md` | sem teste (procedimento) | parcial |
| 1.28 | Obrigação de usar programa certificado | DL 28/2019 art. 4.º n.º 1 b) | A aplicação fica em "preparação", com a menção de sem validade fiscal, até ter n.º de certificado; a entrada em produção exige-o | `fiscal.js` `entrarProducao` | F22 | cumprido |

## 2. ATCUD, código QR e séries (Portaria 195/2020, Especificações Técnicas do QR v1.1, DL 28/2019 art. 35.º)

| N.º | Requisito | Como a aplicação o cumpre | Ficheiro / função | Teste | Estado |
|---|---|---|---|---|---|
| 2.1 | Registo de séries com tipo de documento, identificador, código de validação, tipo de série, classe, número inicial, data prevista e estado | Tabela `series_fiscais`. O meio de processamento (PI) é constante e não se guarda | `db.js`; `fiscal.js` `criarSerie` | F19 | cumprido |
| 2.2 | Sem código de validação não se emite; código imutável depois do primeiro documento; nunca `ATCUD:0` | Em produção a emissão é recusada; em preparação o ATCUD é `0` e o documento diz que não tem validade fiscal | `fiscal.js` `serieParaEmitir`, `emitir`, `alterarSerie` | F23, F19, F6 | cumprido |
| 2.3 | Identificador de série: até 35 caracteres, padrão da AT, não começa por "AT", único sem distinguir maiúsculas | Validado na criação; `UNIQUE(tipo_doc, identificador COLLATE NOCASE)` | `fiscal.js` `validarIdentificador` | F4, F19 | cumprido |
| 2.4 | Código de validação: 8 ou mais caracteres, consoantes maiúsculas e algarismos 2 a 9; aviso nos de teste ("AA") | Validado; "AA" dá aviso em preparação e é recusado em produção | `fiscal.js` `validarCodigo` | F4 | cumprido |
| 2.5 | A numeração nunca reinicia; identificadores não se reutilizam | Séries por ano; uma série fechada não reabre; depois de uma reposição o identificador novo leva sufixo `.R1`, `.R2`… | `fiscal.js` `identificadorLivre`, `serieParaEmitir` | F19, F21 | cumprido |
| 2.6 | ATCUD = código de validação + "-" + número sequencial, gravado no documento; impresso em todas as páginas e por cima do QR | Gravado em `documentos.atcud`. A impressão é de `impressao.js` | `fiscal.js` `atcud`; `impressao.js` | F2, F23; `test/impressao.test.js` a confirmar após integração | cumprido nos dados (impressão a confirmar) |
| 2.7 | Texto do QR com os campos pela ordem da tabela, opcionais omitidos, N e O sempre | Função pura, igual byte a byte aos exemplos oficiais | `fiscal.js` `stringQR` | F3 | cumprido |
| 2.8 | QR com correção de erros M, modo byte, versão 9 ou superior, 30 × 30 mm ou mais | Codificador próprio, sem dependências, conferido com uma implementação independente | `qr.js` `qrSvg` | Q1 a Q10 | cumprido |
| 2.9 | QR imutável: não se atualiza em reimpressões | Texto gravado em `documentos.qr` na emissão, coluna protegida por trigger | `fiscal.js` `emitir` | F6, F8 | cumprido |
| 2.10 | Consumidor final: `B:999999990`, `C:PT` | Sem NIF grava-se 999999990 | `fiscal.js` `adquirente`, `stringQR` | F3, F14 | cumprido |
| 2.11 | OR e PF: série própria (WD), ATCUD, QR, menção e data e hora | Emitidos e assinados como os outros; menção na impressão | `fiscal.js` `emitir`; `impressao.js` | F16; `test/impressao.test.js` a confirmar após integração | cumprido nos dados (impressão a confirmar) |
| 2.12 | Recibos: série própria (PY, RG), ATCUD e QR | RG numerado numa série própria. Campo Q do QR: os recibos não têm hash e a AT não define o valor para RG; usa-se `Q:0` e `I1:0` (a confirmar com a AT) | `fiscal.js` `emitir`, `stringQR` | F7 | parcial |
| 2.13 | Séries de formação | Tipo de série F; em produção também precisa de código de validação | `fiscal.js` `serieParaEmitir` | F17 | cumprido |
| 2.14 | Introdução manual do código de validação obtido no Portal das Finanças | `PUT /api/fiscal/series/:id`; o ecrã é de outra faixa. Comunicação por webservice: fora de âmbito | `fiscal.js` `alterarSerie`; `public/js` | F19; ecrã: a confirmar após integração | cumprido (ecrã a confirmar) |
| 2.15 | Comunicação mensal dos documentos até ao dia 5, por SAF-T, com lembrete | Exportação e lembrete em `saft.js` e no ecrã Faturação › SAF-T. Webservice em tempo real e comunicação de "sem faturação": fora de âmbito | `saft.js` | `test/saft.test.js` a confirmar após integração | a confirmar |
| 2.16 | Fatura simplificada até 100 € | Limite legal fixo, configurável só para baixo | `fiscal.js` `emitir`, `guardarConfig` | F12 | cumprido |

## 3. SAF-T (PT) 1.04_01 (Portaria 302/2016)

A exportação é do módulo `saft.js` (`GET /api/saft?ano=AAAA[&mes=MM]`, só administradores), desenvolvido em paralelo. Os dados de que precisa já são gravados pelo núcleo; o dicionário de dados indica o elemento SAF-T de cada coluna. Todos os testes desta secção: `test/saft.test.js`, a confirmar após integração.

| N.º | Requisito | Como a aplicação o cumpre | Dados / função | Estado |
|---|---|---|---|---|
| 3.1 | Ficheiro válido pelo XSD oficial 1.04_01; codificação Windows-1252 | Validação com `xmllint` (XSD 1.0 derivado, em `test/fixtures/saft/`) nos testes e com o XSD 1.1 oficial na implementação | `saft.js` | a confirmar |
| 3.2 | Header: dados da empresa, `ProductCompanyTaxID`, `SoftwareCertificateNumber`, `ProductID` com uma "/" | `config` (`clinica_*`, `fiscal_produtor_*`, `fiscal_cert_numero`); 0 em preparação | `saft.js` | a confirmar |
| 3.3 | Customer: um por cliente movimentado; consumidor final genérico 999999990 só para quem não deu nenhum dado | Dados do adquirente gravados em `documentos.cliente_*` | `saft.js` | a confirmar |
| 3.4 | Product e TaxTable só com o que foi movimentado | `documento_linhas.produto_codigo`, `descricao`, `iva_codigo`, `iva` | `saft.js` | a confirmar |
| 3.5 | SalesInvoices: FT, FS, FR, NC, ND com Hash, HashControl, ATCUD, estado, SourceID, SystemEntryDate; totais sem os anulados | `documentos`; `estado` emitido/anulado passa a N/A | `saft.js` | a confirmar |
| 3.6 | Linha com taxa 0 leva `TaxExemptionReason` e `TaxExemptionCode`; com taxa > 0 não leva | Já garantido na emissão (teste F13) | `fiscal.js` `emitir`; `saft.js` | cumprido na emissão (SAF-T a confirmar) |
| 3.7 | Sem valores negativos nem elementos vazios; datas sem zona | Negativos recusados na emissão (F13); `system_entry_date` gravado em hora local sem zona (F5) | `fiscal.js`; `saft.js` | cumprido na emissão (SAF-T a confirmar) |
| 3.8 | WorkingDocuments: OR e PF assinados | `documentos` tipo OR/PF (F16) | `saft.js` | a confirmar |
| 3.9 | Payments: recibos RG, sem Hash, com `SourceDocumentID` | `pagamentos.documento_id` e `recibo_id`; `mecanismo` = `PaymentMechanism` (F7). Deixa de haver "recibo por conta" sem documento de origem (`cobranca.js`) | `saft.js`; `cobranca.js` | a confirmar |
| 3.10 | Fora do ficheiro: documentos de formação, legados e de outro ambiente | `documentos.formacao`, `legado`, `ambiente` | `saft.js` | a confirmar |
| 3.11 | Cada exportação fica registada | `fiscal_eventos` | `saft.js` | a confirmar |

## 4. Regras fiscais do dia a dia (CIVA; Ofício-Circulado 25120/2026)

| N.º | Requisito | Como a aplicação o cumpre | Ficheiro / função | Teste | Estado |
|---|---|---|---|---|---|
| 4.1 | Fatura-recibo só quando o recebido é igual ao total; senão fatura e recibo | FR e RG exigem pagamentos que somem o total | `fiscal.js` `emitir` | F7 | cumprido |
| 4.2 | NC só para alterar valor ou imposto; erros formais corrigem-se anulando e emitindo de novo | Motivo da NC escolhido de uma lista; "erro" é recusado com a indicação do que fazer | `fiscal.js` `emitir` | F9 | cumprido |
| 4.3 | NIF de sujeitos passivos obrigatório; 999999990 não serve para empresas | Faturar a uma entidade exige o NIF dela; NIF validado | `fiscal.js` `adquirente` | F14 | cumprido |
| 4.4 | Fatura por cada prestação e por cada adiantamento; alerta de atos sem fatura (5.º dia útil) | Fluxo "Cobrar" e alertas | `cobranca.js` | `test/cobranca.test.js` a confirmar após integração | a confirmar |
| 4.5 | Ofertas: preço de tabela, desconto de 100 % e motivo | `tratamentos.oferta_*`, `documento_linhas.oferta_motivo`; total zero só é aceite se todas as linhas forem ofertas. O código de isenção da oferta (M99 ou M07) é configurável: a escolha é do contabilista | `fiscal.js` `emitir`, `guardarConfig`; `cobranca.js` | `test/cobranca.test.js` a confirmar após integração | a confirmar |
| 4.6 | Vários meios de pagamento por recebimento, cada um com o código SAF-T | Um registo em `pagamentos` por meio. MB WAY: código configurável, "OU" por omissão (a confirmar com o contabilista) | `fiscal.js` `meio` | F7 | cumprido |
| 4.7 | Terceiros pagadores: copagamento ao paciente e fatura à entidade | Só a fatura manual a uma entidade (com NIF). A repartição automática não existe | `fiscal.js` `adquirente` | F14 | parcial |

## 5. Fora de âmbito nesta versão

| Tema | Situação | Consequência prática |
|---|---|---|
| Webservices da AT (comunicação de séries e de faturas em tempo real) | Não implementado: exige um certificado do produtor assinado pela AT | Séries comunicadas à mão no Portal das Finanças; faturas comunicadas pelo SAF-T mensal; mês sem faturação comunicado no portal |
| Regime de IVA de caixa (recibos RC) | Não implementado | A aplicação não serve a quem esteja nesse regime |
| Guias de transporte e outros documentos de movimentação | Não implementado | Não se aplica à atividade da clínica |
| Recuperação de documentos manuais (série "M") e de documentos perdidos numa reposição (série "D") | Não implementado | Depois de uma reposição a aplicação fecha as séries e abre outras, mas não regista de novo os documentos perdidos |
| Rotação da chave de assinatura | Não implementado: `HashControl` é sempre a versão 1 | Trocar a chave obrigaria a nova Modelo 24 e a alterar o programa |
| Assinatura eletrónica qualificada de PDF | Não implementado | Os documentos enviados por e-mail não levam assinatura qualificada. O prazo legal aplicável é a confirmar (a prorrogação para depois de 31-12-2026 não está confirmada) |
| Faturação automática a seguradoras e repartição paciente/entidade | Não implementado | Fatura-se à entidade manualmente |
| Autofaturação, moeda estrangeira, retenções na fonte | Não implementado | Não previstos para a clínica |
