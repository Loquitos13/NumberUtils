# R1 — Certificação e assinatura (verificado 2026-12-14; fontes primárias lidas; cópias em scratchpad/fiscal/dl-cert/)
Quadro: Portaria 363/2010 (consolidada; em vigor arts. 3–7 e 10), Despacho 8632/2014 (requisitos técnicos, ainda o vigente), DL 28/2019 (alt. DL 48/2020, DL 49/2025), Ofício 30213/2019, arts. 36.º/40.º CIVA, XSD SAF-T 1.04_01.

## Quem / como
- Obrigado a software certificado quem use programa de faturação (DL 28/2019 art. 4.º n.º 1 b) → a clínica está obrigada só por usar a app.
- Pedido: Modelo 24 (Declaração 169/2010) + chave pública (PEM base64 em ficheiro .txt; pode ser autoassinada). 30 dias; AT pode pedir testes, exemplar do programa e documentação incl. dicionário de dados. Trocar chaves = nova Modelo 24.
- Requisitos (art. 3.º): exportar SAF-T; assinatura assimétrica com chave privada só do produtor; controlo de acesso por utilizador; nenhuma função que altere informação fiscal sem evidência; cumprir o Despacho.

## Assinatura
- RSA **1024 bits**, **SHA-1**, PKCS#1 v1.5, Base64 → **172 caracteres** numa linha. Node: `crypto.sign('RSA-SHA1', Buffer.from(msg), pem).toString('base64')` (testado com as chaves de exemplo da AT).
- Mensagem: `InvoiceDate;SystemEntryDate;InvoiceNo;GrossTotal;HashAnterior` — `AAAA-MM-DD`; `AAAA-MM-DDTHH:MM:SS`; InvoiceNo = código interno + espaço + série + "/" + número, regex `[^ ]+ [^/^ ]+/[0-9]+`, máx. 60; GrossTotal 2 casas com "."; hash do documento anterior do MESMO tipo e série (vazio no primeiro → a mensagem termina em ";"). Exemplos: `2010-05-18;2010-05-18T11:22:19;FAC 001/14;3.12;` e `2010-05-18;2010-05-18T15:43:25;FAC 001/15;25.62;<hash anterior>`.
- Guardar `Hash` (assinatura) e `HashControl` (versão da chave: 1, 2, …) no registo. BD não pode ser encriptada.
- WorkingDocuments (OR orçamento, PF pró-forma…): assinados com `WorkDate;SystemEntryDate;DocumentNumber;GrossTotal;Hash`.
- **Recibos (Payments) NÃO são assinados** (sem Hash no XSD).
- Proteger a chave privada (também durante a assinatura).

## Impressão
- Assinados: caracteres 1.º, 11.º, 21.º, 31.º do Hash + `-Processado por programa certificado n.º NNNN/AT` (ex.: `AxAx-Processado por programa certificado n.º 0000/AT`).
- Não assináveis (recibos): `Emitido por programa certificado n.º NNNN/AT`.
- Nada se imprime/pré-visualiza/envia sem estar finalizado e assinado.
- Sem NIF: "Consumidor final". Sem valores negativos. Várias páginas: tipo, número, "transportado/a transportar", página X de Y; totais só na última. Menção de certificado legível, fora das margens.
- Isenção: motivo legal impresso (por linha ou com referência à linha); o programa exige o motivo.
- 2.ª via: conteúdo original (nome/morada à data) + expressão de que não é original (texto livre).
- Não-faturas apresentáveis ao cliente (OR, PF, e pela letra também recibos): `Este documento não serve de fatura`; documentos de conferência com n.º sequencial, data e HORA, emitente e NIF, bens/serviços, quantidades, preço.
- Modo de formação: série específica, cabeçalho com dados do produtor, `Documento emitido para fins de Formação`; registos guardados e identificados.
- Art. 36.º n.º 5 CIVA: datada, numerada; nomes/sede e NIF do fornecedor e do adquirente sujeito passivo; quantidade e denominação; preço líquido; taxas e imposto (separado por taxa); motivo de não aplicação; data da operação se diferente. NIF de não sujeito passivo quando solicitado. NC/ND: referência à fatura (SAF-T `References`).
- FS (art. 40.º): até 100 € (clínica).

## Tipos SAF-T
- SalesInvoices (assinados): FT, FS, FR, ND, NC. InvoiceStatus N, S, A, R, F.
- WorkingDocuments (assinados): OR, PF, … WorkStatus N, A, F.
- Payments (não assinados): **RC = recibo do regime de IVA de caixa; RG = outros recibos** → a app usa "RC" para recibos normais: o PaymentType SAF-T tem de ser **RG**. PaymentStatus N, A.
- SourceBilling P/I/M. O utilizador não escolhe que tipos são assinados/exportados; layouts de impressão fixos pelo produtor.

## Numeração, datas, anulação
- Sequencial contínua por tipo e série (≥ 1 ano fiscal); a sequência não contém mais nada; série nunca repetida; série descontinuada inibe-se, não se apaga.
- Data futura: alertar; depois não se emite na série com data anterior. Relógio anterior ao último SystemEntryDate (de qualquer tipo/série): pedir confirmação.
- Inalterabilidade de documentos assinados. Anulação: estado "A" evidenciado. Proibido: NC sobre anulado ou totalmente retificado; anular documento com NC/ND ativa; controlar NC parciais vs. quantidades/valores.
- Origem (orçamento → fatura): `OrderReferences`.
- Recuperação de manuais: série própria, SourceBilling "M", HashControl `1-FTM abc/00001`, impressão `Cópia do documento original - FTM abc/00001`. Recuperação após reposição de backup: fechar séries, novas séries, `1-FTD …`.

## Acessos, integridade, arquivo
- Password: mudança obrigatória no 1.º acesso e após reset; admin não a vê. SourceID (utilizador) não reutilizável.
- Cópias de segurança de periodicidade obrigatória; registar n.º de reposições; validar a BD no arranque e fecho (evidenciar alterações por fora); bloquear uso se integridade em causa.
- Cálculos com > 2 casas; descontos 0–100 %; interface em português; registar data da prestação (`TaxPointDate`); alertar se faltar campo obrigatório do SAF-T.
- Dados mestres bloqueados depois de haver documentos: NIF do cliente (só preencher se vazio/999999990), nome do cliente sem NIF, ProductDescription.
- Conservação 10 anos (incl. documentação e cópias, em local distinto). Documentação técnica e dicionário de dados por versão.
- Séries comunicadas à AT → código para o ATCUD (art. 35.º). Assinatura qualificada em PDFs: adiamento para 2028 (fonte secundária, não confirmado).

## Checklist
1 RSA 1024/SHA1 → 172 chars; verifica com chave pública. 2 mensagem exata; 1.º termina em ";". 3 cadeia por (tipo, série); FT/FS/FR/NC/ND e OR/PF assinados; recibos sem hash. 4 hash, hash_control, system_entry_date gravados na transação da emissão, imutáveis. 5 rodapés (assinados / recibos) com n.º de certificado configurável. 6 "Este documento não serve de fatura" em PF/OR/recibos; OR/PF com data e hora. 7 impossível imprimir/enviar não finalizado. 8 sem UPDATE/DELETE em documentos emitidos (triggers SQLite); anulação = estado A + data + motivo + utilizador. 9 bloqueios de NC/anulação. 10 numeração sem saltos; alerta data futura; bloqueio datas anteriores; confirmação relógio. 11 séries inibíveis, nunca apagáveis; séries distintas normal/formação/recuperação M/D. 12 modo de formação. 13 2.ª via = snapshot original + marca. 14 motivo de isenção obrigatório e impresso; "Consumidor final"; FS ≤ 100 €. 15 utilizadores (já existe em parte). 16 bloqueio NIF/nome/descrição após documentos. 17 backups periódicos, contador de reposições, verificação de integridade. 18 recibos PaymentType RG; OrderReferences/References. 19 dicionário de dados e documentação técnica.
Dúvidas: procedimento de testes da AT e submissão da Modelo 24 (e-Balcão); chaves > 1024 (assumir 1024); texto da 2.ª via; regime de caixa; art. 78.º CIVA.
