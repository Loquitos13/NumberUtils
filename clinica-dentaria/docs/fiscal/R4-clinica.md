# R4 — Regras fiscais do dia a dia da clínica (pesquisa 14-12-2026). [OBR] lei · [REC] recomendado · [NC] não confirmado
## Isenção
- Art. 9.º CIVA al. 1) (profissões: médico, odontologista…) / al. 2) (clínicas) / al. 3) (próteses por dentistas e protésicos). Menção: M07 "Isento artigo 9.º do CIVA" (tabela AT V4.0, 18-06-2026). M99 "Não sujeito ou não tributado". M01 "Artigo 16.º n.º 6 do CIVA". TaxExemptionReason (máx. 60) + TaxExemptionCode obrigatórios quando taxa/IVA = 0.
- Estética puramente cosmética: 23 % (PIV 26831). Branqueamento/facetas [NC] — perguntar ao contabilista. Produtos de higiene 23 %. Próteses ao próprio paciente isentas.
- Fatura mista: totais por taxa; motivo de isenção junto das linhas isentas. [REC] separar saúde isenta e produtos a 23 % (e-Fatura/IRS).
## Faturar
- [OBR] fatura por cada prestação e por cada adiantamento (art. 29.º n.º 1 b)); PF/orçamento nunca substituem a fatura (art. 29.º n.º 19). Prazo: 5.º dia útil (art. 36.º n.º 1); adiantamentos na data do recebimento. [REC] no ato.
- FR quando pago na totalidade no ato; FT + recibo quando posterior/parcial. FS ≤ 100 € (serviços), NIF se sujeito passivo ou pedido.
- Adiantamentos: fatura na data de cada recebimento; a fatura final referencia e abate os adiantamentos; não anular adiantamentos por NC para refaturar.
- Tratamentos longos: [REC] faturar por ato/fase; recibo por pagamento parcial.
## Ofertas (PIV 26294, 27-06-2024)
- Oferta segundo usos normais do mercado (angariar clientela): fora da incidência; "não tem de ser titulada por uma fatura. Contudo, caso conste de fatura … menção «não sujeita a IVA»" → M99. Desconto de 100 % = prestação gratuita, mesmo tratamento.
- Para fins alheios (titular, pessoal, familiares): assimilada a onerosa pelo valor normal; num ato isento continuaria isento (inferência [NC]).
- Limite 50 €/5‰ é só para BENS.
- Opções: (a) sem documento fiscal, registo só na ficha/consulta; (b) linha a zero (desconto 100 %) numa fatura com outros atos pagos; (c) documento isolado de total 0,00 (aceitação pela AT [NC]).
- SAF-T da linha oferecida: UnitPrice 0, CreditAmount 0, SettlementAmount = desconto, taxa 0 + motivo (M07 cortesia de ato isento / M99 promoção não sujeita — [NC] qual).
## Adquirente
- NIF de particular quando pedido; sem NIF → cliente genérico 999999990 "Consumidor final" (não usar para sujeitos passivos). IRS saúde: precisa de NIF na fatura. Menores: NIF do menor (por omissão) ou de um progenitor.
- Terceiros pagadores (ADSE, seguradoras): copagamento ao paciente + fatura periódica à entidade [NC — depende da convenção]. Cheque-dentista [NC].
## NC / anulação (Ofício-Circulado 25120/2026, 28-07-2026)
- NC só para alterar valor/imposto (rescisão, desconto posterior, devolução). NÃO para erros formais (NIF, nome, descrição) nem operação inexistente → anula-se e emite-se nova com a data real do serviço.
- Prova de conhecimento do adquirente; para consumidor final basta o reembolso ou abate em serviço seguinte. [REC] registar meio/data do reembolso.
## Recibos
- Sociedade: [REC] recibo por cada recebimento de FT, com as faturas liquidadas, valor, meio.
## Meios de pagamento (SAF-T PaymentMechanism — validar contra o XSD)
CC cartão crédito · CD cartão débito · CH cheque · CO cheque/cartão oferta · CS compensação de saldos · DE dinheiro eletrónico · MB referências Multibanco · NU numerário · OU outros · TB transferência · (LC, PR, TR, CI). TPA = CD/CC. MB WAY [NC]. Pagamento misto: uma entrada por meio.
## Regras de negócio (testáveis)
1 linha a 0 % exige motivo (M07 por omissão em atos de saúde). 2 regime fiscal fixo por artigo do catálogo. 3 fatura mista com totais por taxa. 4 aviso ao misturar saúde isenta e produtos 23 %. 5 FS ≤ 100 € e NIF se sujeito passivo. 6 ato realizado sem fatura: alerta no dia e crítico ao 5.º dia útil. 7 recebimento sem ato → fatura de adiantamento. 8 fatura final abate adiantamentos. 9 adiantamentos não se anulam por NC. 10 FR só se recebido = total; senão FT + recibo(s). 11 Σ recibos ≤ total − NC. 12 PF/orçamento não são comprovativo; conversão cria documento novo com referência. 13 pedir NIF; sem NIF "Consumidor final". 14 999999990 recusado para empresas. 15 NIF validado. 16 menor com NIF próprio. 17 terceiro pagador: copagamento + comparticipação = preço. 18 NC exige origem, motivo, valor ≤ saldo creditável por linha. 19 erros formais: anular + nova fatura; NC recusada. 20 anulado mantém número/hash/conteúdo + motivo/utilizador/data. 21 NC com reembolso regista meio/data. 22 oferta = preço de tabela + desconto 100 % + motivo obrigatório (promoção / cortesia / outro). 23 SAF-T da oferta. 24 relatório mensal de ofertas. 25 vários meios por recebimento, soma = valor. 26 fecho de caixa por meio com contado/diferença. 27 nada emitido se apaga/edita; 10 anos. 28 descrição = designação da tabela, sem diagnóstico.
## Perguntas ao contabilista
1 sujeito passivo misto? 2 al. 1) ou 2), renúncia? 3 branqueamento/facetas: isento ou 23 %? 4 próteses/goteiras/alinhadores. 5 ofertas: opção (a)/(b)/(c), M07 ou M99, cortesias a sócios/pessoal. 6 ortodontia/implantes: por fase ou mensalidade. 7 seguradoras: que documento a quem. 8 cheque-dentista. 9 usar FS? 10 série/CAE separados para produtos. 11 juros/retenções. 12 detalhe do ato na fatura. 13 código SAF-T para MB WAY.
