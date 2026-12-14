# R3 — ATCUD, QR, séries, comunicação (verificado 14-12-2026; PDFs oficiais e texto em scratchpad/fiscal/dl-qr/)
## ATCUD (Portaria 195/2020; FAQ AT)
- ATCUD = `CódigoDeValidaçãoDaSérie-NúmeroSequencial`. Impresso `ATCUD:TES123TE-4561`; no QR (H) e SAF-T só `TES123TE-4561`. Número sequencial = a cadeia exatamente como está depois da "/" do número do documento.
- Código de validação: ≥ 8 caracteres; consoantes maiúsculas e algarismos, sem "0" nem "1". Em testes começam por "AA" (não valem para documentos reais) → aviso.
- Impressão: em TODAS as páginas; na página do QR, imediatamente ACIMA do QR.
- Um código por par (identificador de série + tipo de documento). Não se reutiliza identificador nem se reinicia numeração → séries com o ano (A2026, A2027).
- Obrigatório desde 01-01-2023. **Sem código de validação não se emite** (a app tem de impedir); `ATCUD:0` já não é admissível. Código não editável depois do 1.º documento. Sem opção para omitir ATCUD/QR.
## Séries
- Comunicar antes de usar: identificador, tipo de documento, início da numeração, data prevista.
- **Via manual confirmada**: Portal das Finanças → "Comunicação de Séries Documentais" (https://processos.portaldasfinancas.gov.pt/series/pf/inicio); código atribuído de imediato e introduzido num campo da série no programa.
- Webservice SeriesWS (opcional; exige certificado do produtor assinado pela AT + subutilizador WSE): registarSerie(serie ≤35, tipoSerie N/F/R, classeDoc SI/MG/WD/PY, tipoDoc, numInicialSeq, dataInicioPrevUtiliz ≥ hoje, numCertSWFatur 0–9999, meioProcessamento PI), finalizarSerie, anularSerie, consultarSeries. Testes :722, produção :422. Autenticação WS-Security com AES-128-ECB + RSA; a senha não se guarda.
- tipoDoc por classe: SI = FT, FS, FR, ND, NC; WD = OR, PF (…); PY = RC (IVA de caixa), RG (outros recibos).
- Identificador de série: ≤ 35; `^[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$`; não começa por "AT"; único case-insensitive por tipo.
- Séries de formação (F) e recuperação (R) também se comunicam.
## Código QR (Especificações Técnicas v1.1)
- ECC "M"; modo Byte; versão mínima 9 (53×53); ≥ 30×30 mm impressos; margem 0,25 cm; não junto aos limites; no corpo do documento, na 1.ª ou última página; ATCUD imediatamente acima. Imutável (não se atualiza em reimpressões; E mantém o estado de criação).
- String: `Código:valor` unidos por `*`, pela ordem da tabela; valores com "." e 2 casas; campos opcionais sem valor OMITEM-SE; N e O sempre.
- Campos: A NIF emitente · B NIF adquirente (consumidor final 999999990) · C país do adquirente (PT) · D tipo (FT/FS/FR/NC/ND/RG/OR/PF) · E estado (N) · F data AAAAMMDD · G identificação única (`FT A2026/15`, com o espaço) · H ATCUD · I1 espaço fiscal (PT; documento sem indicação de taxa → `I1:0`) · I2 base isenta · I3/I4 base/IVA reduzida · I5/I6 intermédia · I7/I8 normal · J*/K* (Açores/Madeira) · L não sujeito/não tributável · M imposto do selo · N total de impostos (0.00 se zero) · O total com impostos · P retenções · Q 4 caracteres do hash · R n.º do certificado · S outras infos (≤ 65, sem `*`).
- Exemplos oficiais (testes byte a byte): `A:123456789*B:999999990*C:PT*D:FS*E:N*F:20190812*G:FS CDVF/12345*H:CDF7T5HD-12345*I1:PT*I7:0.65*I8:0.15*N:0.15*O:0.80*Q:YhGV*R:9999*S:NU;0.80` e `…*D:GT*E:N*F:20190720*G:GT G234CB/50987*H:GTVX4Y8B-50987*I1:0*N:0.00*O:0.00*Q:5uIg*R:9999`.
- Clínica: FR isenta 50 € → `A:501234567*B:999999990*C:PT*D:FR*E:N*F:20261214*G:FR A2026/15*H:JFX7K2MN-15*I1:PT*I2:50.00*N:0.00*O:50.00*Q:aB3x*R:9999`; FT 23 % → `…*I1:PT*I7:100.00*I8:23.00*N:23.00*O:123.00*…`; misto leva I2 e I7/I8.
- Recibos não têm hash: campo Q nos recibos — não especificado para RG (usar "0"? confirmar; a spec diz Q obrigatório — usar o que a AT define para documentos sem assinatura; se não houver regra, Q:0).
## Quem leva ATCUD/QR
- ATCUD: todos (FT, FS, FR, NC, ND, RG, OR, PF). QR: todos os que constam de SourceDocuments do SAF-T (inclui WorkingDocuments e Payments).
- OR/PF: "não constituem fatura" + data e hora.
## Comunicação de faturas (DL 198/2012 art. 3.º)
- Até ao dia 5 do mês seguinte: webservice em tempo real OU ficheiro SAF-T mensal. Sem faturação: comunicar inexistência. Webservice de recibos só aceita RC (IVA de caixa); RG vai no SAF-T.
## PDF / papel
- PDF aceite como fatura eletrónica até 31-12-2026 (OE 2026 art. 95.º); prorrogação para 2027 não confirmada → prever assinatura qualificada opcional no futuro (fora de âmbito agora).
- Dispensa de papel só com comunicação em tempo real + NIF.
## Checklist
1 tabela de séries (tipoDoc, identificador) com código de validação, tipoSerie N/F/R, classeDoc, numInicial, data prevista, estado, meio PI. 2 emissão bloqueada sem código; código imutável após 1.º documento. 3 validar identificador. 4 validar código (≥8, sem 0/1, consoantes maiúsculas + 2–9; aviso "AA"). 5 numeração nunca reinicia; séries anuais. 6 ATCUD gravado no documento; impresso em todas as páginas e acima do QR. 7 gerador da string QR (testes com os exemplos oficiais). 8 QR ECC M, byte, versão ≥ 9, ≥ 30 mm. 9 string QR congelada na emissão. 10 consumidor final B:999999990 C:PT. 11 OR/PF: série própria (WD), ATCUD + QR, menção, data e hora. 12 recibos: série própria (PY/RG), ATCUD + QR. 13 séries de formação. 14 ecrã de séries com entrada manual do código (webservice opcional, depois). 15 exportação mensal do SAF-T até dia 5 + lembrete. 16 FS ≤ 100 €.
