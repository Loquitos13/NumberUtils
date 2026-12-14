# R2 — SAF-T (PT) de faturação, estrutura 1.04_01 (Portaria 302/2016; FAQs AT; estado 14-12-2026)
Ficheiros: XSD oficial (XSD **1.1**, 19 asserts) em test/fixtures/saft/SAFTPT1.04_01.xsd (https://info.portaldasfinancas.gov.pt/apps/saft-pt04/SAFTPT1.04_01.xsd); XSD 1.0 derivado para xmllint (sem asserts) em test/fixtures/saft/SAFTPT1.04_01.xsd10.xsd; exemplo válido em test/fixtures/saft/exemplo-minimo.xml; texto da portaria em scratchpad/fiscal/pdf-portaria/p302.txt. Validação XSD 1.1 completa: python `xmlschema.XMLSchema11(xsd).iter_errors(f)` (instalado: xmlschema 4.3.2). Namespace `urn:OECD:StandardAuditFile-Tax:PT_1.04_01`.

## Regras gerais
- Tabelas: Header; MasterFiles (Customer, Product, TaxTable); SourceDocuments (SalesInvoices; WorkingDocuments e Payments quando existam). Sem contabilidade.
- Período: ano fiscal, ou meses completos. Datas `AAAA-MM-DD`; data-hora `AAAA-MM-DDThh:mm:ss` SEM zona nem ms (o XSD não rejeita — garantir no código).
- Sem valores negativos. Sem elementos vazios (opcional sem dados não se gera; obrigatório sem dados → "Desconhecido").
- **Codificação Windows-1252** (FAQ 2744) com declaração `<?xml version="1.0" encoding="Windows-1252"?>`.
- Código interno do tipo de documento não se repete entre tipos diferentes em nenhuma tabela.

## Header (ordem; obrigatórios)
AuditFileVersion `1.04_01` · CompanyID (NIF se sem registo comercial; pattern `([0-9]{9})+|([^^]+ [0-9/]+)`) · TaxRegistrationNumber · TaxAccountingBasis `F` · CompanyName (≤100) · CompanyAddress (AddressDetail ≤210, City ≤50, PostalCode `NNNN-NNN`, Country `PT`) · FiscalYear · StartDate · EndDate · CurrencyCode `EUR` · DateCreated · TaxEntity `Global` · ProductCompanyTaxID (NIF do produtor) · SoftwareCertificateNumber (`0` se não aplicável) · ProductID `Nome da aplicação/Nome do produtor` (exatamente uma `/`) · ProductVersion (≤30). Opcionais: Telephone, Email, Website.

## MasterFiles (só os movimentados no período)
- Customer: CustomerID (≤30, único), AccountID `Desconhecido`, CustomerTaxID (sem prefixo), CompanyName, BillingAddress (AddressDetail, City, PostalCode, Country), SelfBillingIndicator `0`. Consumidor final genérico: TaxID `999999990`, CompanyName `Consumidor final`, morada/cidade/CP/país = `Desconhecido` — só para quem não deu NENHUM dado; com nome/NIF → cliente próprio.
- Product: ProductType (`S` serviços, `P` produtos, `O` outros/adiantamentos), ProductCode (≤60, único), ProductDescription (2–200), ProductNumberCode (= ProductCode sem EAN).
- TaxTable: TaxType `IVA`, TaxCountryRegion `PT`, TaxCode `ISE`/`RED`/`INT`/`NOR` (`NS`/`NA` para recibos sem imposto), Description, TaxPercentage.

## SalesInvoices
- NumberOfEntries: todos os documentos (inclui A e F). TotalDebit/TotalCredit: soma das linhas EXCLUINDO estados A e F. FT/FS/FR/ND → `CreditAmount`; NC → `DebitAmount`.
- Invoice (ordem): InvoiceNo (`[^ ]+ [^/^ ]+/[0-9]+`, ≤60) · ATCUD · DocumentStatus (InvoiceStatus N/A/F…, InvoiceStatusDate, [Reason ≤50], SourceID, SourceBilling P) · Hash (172) · HashControl · [Period] · InvoiceDate · InvoiceType · SpecialRegimes (3 indicadores a 0) · SourceID · [EACCode] · SystemEntryDate · CustomerID · Line+ · DocumentTotals · [WithholdingTax].
- Line (ordem): LineNumber · [OrderReferences(OriginatingON, OrderDate)] · ProductCode · ProductDescription · Quantity · UnitOfMeasure (obrig.) · UnitPrice (sem IVA, líquido de descontos) · TaxPointDate · [References(Reference = InvoiceNo da fatura, Reason ≤50)] (NC) · Description · DebitAmount|CreditAmount (sem IVA, líquido) · Tax (TaxType, TaxCountryRegion, TaxCode, TaxPercentage) · [TaxExemptionReason 6–60 + TaxExemptionCode `M[0-9]{2}`] (ambos obrigatórios se taxa 0; proibidos se ≠ 0) · [SettlementAmount] (desconto da linha, absoluto).
- DocumentTotals: TaxPayable · NetTotal · GrossTotal (2 casas; = assinado) · [Payment* (PaymentMechanism, PaymentAmount, PaymentDate)] sempre que há recebimento registado.
- PaymentMechanism: CC CD CH CI CO CS DE LC MB NU OU PR TB TR (sem código MB WAY → configurável, por omissão OU… decisão do contabilista).
- Isenções (tabela V4.0, 18-06-2026): M07 "Isento artigo 9.º do CIVA"; M99 "Não sujeito ou não tributado"; M01 "Artigo 16.º, n.º 6 do CIVA"; lista completa M01,M02,M04–M07,M09–M16,M19–M21,M25,M26,M30–M35,M40–M46,M99.

## Payments (recibos — todos, como `RG`)
- PaymentRefNo (mesma regex) · ATCUD · [Period] · TransactionDate · PaymentType `RG` · DocumentStatus (PaymentStatus N/A, PaymentStatusDate, [Reason], SourceID, SourcePayment P) · [PaymentMethod*] · SourceID · SystemEntryDate · CustomerID · Line+ (LineNumber, SourceDocumentID+(OriginatingON = InvoiceNo, InvoiceDate), [SettlementAmount], CreditAmount, [Tax]) · DocumentTotals (TaxPayable 0.00, NetTotal = GrossTotal). **Sem Hash.** Totais excluem estado A.
- Recibo "por conta" (sem fatura) — SourceDocumentID é obrigatório no XSD (1..n) → um recibo sem documento de origem não é exportável: ver SPEC (adiantamentos passam a fatura de adiantamento).

## WorkingDocuments (OR, PF)
- DocumentNumber · ATCUD · DocumentStatus (WorkStatus N/A/F, WorkStatusDate, SourceID, SourceBilling) · Hash · HashControl · [Period] · WorkDate · WorkType · SourceID · SystemEntryDate · CustomerID · Line+ · DocumentTotals. Estado F quando faturado (ainda que parcialmente).

## Casos
- Anulados: exportar integral com estado A (data/hora, utilizador, motivo). Oferta/linha a zero: UnitPrice 0.00 e CreditAmount 0.00 válidos; Tax obrigatório; SettlementAmount = desconto.
- Arredondamentos: sem limite de casas exceto GrossTotal (2).

## Comunicação
- Até dia 5 do mês seguinte: upload do ficheiro mensal no e-Fatura (≤ 40 MB) ou webservice. Reenvio idempotente; rejeição se mesmo número com valores diferentes.

## Erros comuns (testar)
1 taxa 0 sem Reason/Code ou motivo com taxa ≠ 0. 2 InvoiceNo fora do padrão. 3 negativos. 4 CustomerID/ProductCode ausente dos MasterFiles; duplicados. 5 elementos vazios. 6 ordem errada; Debit e Credit na mesma linha. 7 Reason < 6 ou > 60. 8 Country inválido. 9 ProductID sem `/`. 10 bytes UTF-8 em ficheiro Windows-1252. 11 coerência: NumberOfEntries/Totais; anulados nos totais; NetTotal + TaxPayable ≠ GrossTotal; data-hora com Z/ms; falhas de sequência; Reference de NC ≠ InvoiceNo.
