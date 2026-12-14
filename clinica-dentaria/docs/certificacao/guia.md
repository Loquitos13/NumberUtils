# Guia da certificação da faturação

Para o dono ou administrador da clínica. Não é preciso saber de informática. Os passos estão pela ordem em que vão acontecer.

Onde este guia diz "a confirmar", é porque a pesquisa feita para este projeto não encontrou uma fonte oficial que o garanta. Confirme com o contabilista ou com a AT antes de avançar.

## 1. O que é a certificação e porque a clínica está obrigada

Em Portugal, quem emite faturas com um programa de computador tem de usar um programa certificado pela Autoridade Tributária (AT). A regra está no Decreto-Lei n.º 28/2019, artigo 4.º, n.º 1, alínea b). A clínica usa esta aplicação para faturar, por isso a aplicação tem de ser certificada.

Um programa certificado:

- assina cada documento com uma chave que só o produtor do programa tem, e encadeia cada assinatura na do documento anterior, para que nenhum documento possa ser alterado ou retirado sem se notar;
- imprime em cada documento o ATCUD, um código QR e a frase "Processado por programa certificado n.º …/AT";
- exporta o ficheiro SAF-T, que é a lista de documentos que se entrega à AT todos os meses;
- não deixa alterar nem apagar um documento depois de emitido.

O certificado é pedido pelo produtor do programa, isto é, a pessoa ou empresa que o desenvolveu e que responde por ele. Se a clínica mandou fazer a aplicação, combine com o contabilista quem figura como produtor (a confirmar com o contabilista). O NIF e o nome do produtor ficam registados na aplicação e seguem no SAF-T.

## 2. O que a aplicação já faz, em modo de preparação

Enquanto a AT não atribuir um número de certificado, a aplicação trabalha em **preparação**. Tudo funciona como vai funcionar depois (numeração, assinatura, QR, SAF-T), com três diferenças:

- os documentos saem com a frase em destaque "Documento sem validade fiscal — programa em processo de certificação pela AT";
- as séries chamam-se `P` seguido do ano (por exemplo `FR P2026/1`) e o ATCUD é `0`;
- o SAF-T leva o número de certificado 0.

**Os documentos emitidos em preparação não são faturas.** Até entrar em produção, as faturas com validade fiscal continuam a ser emitidas no programa certificado que a clínica já usa (ou no Portal das Finanças).

Os documentos que existiam antes desta versão ficam como estavam, só para consulta. Não entram no SAF-T.

## 3. Testar

Antes de pedir a certificação, experimente o circuito completo. Em preparação nada disto tem efeitos fiscais.

1. Numa consulta, carregue em **Cobrar**, escolha o meio de pagamento e emita. Sai uma fatura-recibo.
2. Experimente os outros casos: pagamento parcial (sai fatura e recibo), uma oferta, uma nota de crédito, uma anulação, um orçamento emitido.
3. Imprima um documento. Veja se tem o nome, o NIF e a morada da clínica certos, o ATCUD por cima do código QR e o motivo de isenção ("Isento artigo 9.º do CIVA") nas linhas sem IVA. Imprima outra vez: deve sair marcado como 2.ª via.
4. Em **Faturação › SAF-T**, escolha o mês, carregue em **Verificar** e corrija o que a lista apontar (quase sempre são dados da clínica em falta). Depois **Exportar** e guarde o ficheiro. Envie-o ao contabilista para ele o abrir no programa dele.

### Modo de formação

Serve para ensinar um colega novo sem sujar as contas. Só o administrador o liga, em **Configuração › Faturação certificada**, e fica ligado só na sessão dele, até sair ou até o servidor reiniciar.

Com o modo ligado, os documentos saem numa série própria (`F` seguido do ano), com a frase "Documento emitido para fins de Formação" e os dados do produtor no lugar dos do cliente. Não contam para os saldos, para a caixa, para as estatísticas nem para o SAF-T.

Depois de entrar em produção, o modo de formação só funciona se existir uma série de formação comunicada à AT e com código de validação, como as outras (ponto 6).

## 4. Pedir a certificação

Confirmado pela legislação (Portaria n.º 363/2010):

- o pedido faz-se com a **declaração Modelo 24**, preenchida pelo produtor;
- junta-se a **chave pública** do programa, num ficheiro `.txt`;
- a AT tem 30 dias para responder.

Como obter a chave pública: em **Configuração › Faturação certificada**, carregue em **Descarregar chave pública**. Fica com o ficheiro `chave-publica.txt`. Pode enviá-lo a quem quiser: não é segredo. A chave privada, que é o segredo, nunca sai do computador servidor e a aplicação não a mostra a ninguém.

Antes de pedir, preencha no mesmo ecrã o NIF e o nome do produtor.

A confirmar com a AT:

- **onde se entrega a Modelo 24.** Tudo indica que é pelo e-Balcão do Portal das Finanças, mas não encontrámos confirmação oficial do procedimento atual. Pergunte no e-Balcão ou peça ao contabilista;
- **que testes a AT faz** e como os combina.

## 5. O que a AT pode pedir

Durante a apreciação, a AT pode pedir:

- **um exemplar do programa**, para o experimentar. É a pasta da aplicação. Entregue-a com uma base de dados de demonstração, nunca com os dados dos pacientes;
- **a documentação técnica**: está nesta pasta, em [descricao-tecnica.md](descricao-tecnica.md) e [requisitos.md](requisitos.md);
- **o dicionário de dados**: [dicionario-dados.md](dicionario-dados.md);
- **documentos de teste** emitidos pelo programa e um SAF-T de exemplo: use os do ponto 3.

## 6. Quando chegar o número de certificado

Faça estes passos num dia calmo, de preferência no início de um mês, com o contabilista avisado. Depois do passo 4 não há caminho de volta.

**Passo 1. Complete os dados.** Em **Configuração › Faturação certificada**, escreva o número de certificado. Confirme os dados da clínica: nome, NIF, morada, código postal no formato `0000-000` e localidade.

**Passo 2. Comunique as séries à AT.** No Portal das Finanças, em "Comunicação de Séries Documentais" (https://processos.portaldasfinancas.gov.pt/series/pf/inicio), registe uma série para cada tipo de documento. São obrigatórias cinco para entrar em produção; registe também as outras se as for usar.

| Tipo de documento | Classe | Obrigatória para entrar em produção |
|---|---|---|
| FR, fatura-recibo | Faturação (SI) | sim |
| FT, fatura | Faturação (SI) | sim |
| NC, nota de crédito | Faturação (SI) | sim |
| RG, recibo (não é o RC, que é só para o IVA de caixa) | Recibos (PY) | sim |
| OR, orçamento | Documentos de conferência (WD) | sim |
| FS, fatura simplificada | Faturação (SI) | só se a usar |
| ND, nota de débito | Faturação (SI) | só se a usar |
| PF, fatura pró-forma | Documentos de conferência (WD) | só se a usar |

Valores a introduzir em cada série:

| Campo | Valor |
|---|---|
| Identificador da série | o ano, por exemplo `2027`. O mesmo para todos os tipos |
| Tipo de série | Normal (N) |
| Início da numeração | 1 |
| Data prevista de início de utilização | o dia em que vai entrar em produção (hoje ou depois) |
| N.º do certificado do programa | o número que a AT atribuiu |
| Meio de processamento | Programa informático de faturação (PI) |

Os nomes dos campos no ecrã do Portal podem ser ligeiramente diferentes (a confirmar no próprio ecrã). A AT devolve logo, para cada série, um **código de validação** com pelo menos 8 caracteres.

**Passo 3. Cole os códigos na aplicação.** Em **Configuração › Faturação certificada › Séries**, crie cada série com o mesmo identificador e cole o código de validação. A aplicação recusa códigos mal copiados. Um código começado por `AA` é de testes da AT e não é aceite em produção. Depois do primeiro documento da série, o código já não se pode mudar.

**Passo 4. Entre em produção.** No mesmo ecrã há uma lista do que falta. Quando estiver tudo verde, carregue em **Entrar em produção**. A aplicação fecha as séries de preparação e passa a emitir só nas novas. A partir daqui os documentos são faturas verdadeiras, com a frase "Processado por programa certificado n.º …/AT".

**Todos os anos, em dezembro:** comunique à AT as séries do ano seguinte (identificador `2028`, e assim por diante), crie-as na aplicação e cole os códigos. Um documento com data de 2028 sai na série que tiver `2028` no identificador. Se essa série não existir, a aplicação continua a numerar na série ativa do ano anterior, sem recomeçar do 1. Numa série sem código de validação a aplicação não emite.

## 7. Rotina mensal

Até ao **dia 5 de cada mês**, entregue à AT o SAF-T do mês anterior:

1. **Faturação › SAF-T**, escolha o mês, **Verificar**, depois **Exportar**.
2. Envie o ficheiro no portal e-Fatura (ou mande-o ao contabilista, se for ele a tratar disso).

O ecrã lembra o prazo e mostra os meses já exportados.

Num mês **sem faturação**, a lei manda comunicar à AT que não houve faturas. Isso faz-se no Portal das Finanças; a aplicação não o faz por si. O sítio exato no portal é a confirmar com o contabilista.

## 8. Cópias de segurança e os 10 anos

A lei obriga a guardar as faturas, as cópias de segurança e esta documentação durante **10 anos**, com cópias num local diferente do computador da clínica.

- Em **Configuração › Cópia de segurança**, descarregue o ficheiro `.zip` todos os dias. Tem a base de dados, os ficheiros dos pacientes e a pasta `fiscal`, com a chave de assinatura.
- Guarde as cópias fora da clínica: um disco externo que vai para casa, ou um serviço de armazenamento cifrado.
- Quem tiver uma cópia tem os dados de saúde dos pacientes e a chave de assinatura. Guarde-as como guarda as chaves da clínica.
- Se trocar de computador, leve a pasta `data` inteira.

## 9. Se a aplicação bloquear a emissão

No arranque, e sempre que o administrador pedir, a aplicação confere a faturação: números seguidos, totais iguais às linhas, assinaturas válidas. Se alguma coisa não bater certo, aparece um aviso a vermelho ao administrador e **deixa de ser possível emitir documentos**. Acontece quando alguém mexeu na base de dados por fora da aplicação, quando o disco tem ficheiros estragados ou quando falta a chave de assinatura.

O que fazer:

1. Não tente corrigir a base de dados à mão.
2. Abra **Configuração › Faturação certificada › Verificação de integridade** e leia a lista de problemas. Diz a série e o número do documento.
3. Se a mensagem for "Chave privada de assinatura em falta", copie o ficheiro `chave-privada.pem` da pasta `fiscal` da última cópia de segurança para `data/fiscal` e reinicie.
4. Nos outros casos, fale com quem dá assistência ao programa e com o contabilista. Guarde uma cópia de segurança do estado atual antes de mexer em mais nada.
5. Para voltar a emitir, o administrador escreve no mesmo ecrã um **relato** do que aconteceu e do que foi feito (pelo menos 20 caracteres). O relato fica registado com a data e o nome dele. Os problemas relatados deixam de bloquear; um problema novo volta a bloquear.

Enquanto a emissão estiver bloqueada e houver pacientes para faturar, pergunte ao contabilista como faturar entretanto (por exemplo no Portal das Finanças). A aplicação não importa depois essas faturas.

## 10. Se for reposta uma cópia de segurança antiga

Repor uma cópia antiga faz desaparecer os documentos emitidos depois dela. Os números desses documentos já foram usados e não se podem repetir.

A aplicação guarda, fora da base de dados, o último número de cada série (ficheiro `data/fiscal/estado.json`). No arranque compara-o com a base de dados. Se a base de dados estiver atrás:

- regista o acontecimento e aumenta o contador de reposições;
- fecha as séries afetadas e cria outras com um identificador novo (por exemplo `2027.R1`).

Em produção, as séries novas não têm código de validação: **comunique-as à AT** (ponto 6, passo 2, com o identificador novo) e cole os códigos. Até lá não se emite nesses tipos de documento.

Ao repor uma cópia no mesmo computador, substitua só `clinica.db` e a pasta `anexos`. **Não substitua o ficheiro `estado.json`**: é ele que permite detetar a reposição. Se o computador se perdeu e tudo vem da cópia, a aplicação não tem como saber o que foi emitido depois dela. Nesse caso feche as séries à mão no ecrã das séries, crie e comunique séries novas, e avise o contabilista.

Os documentos perdidos têm de ser tratados com o contabilista. A aplicação não tem a função de os voltar a registar (ver "fora de âmbito" em [requisitos.md](requisitos.md)).

## 11. Perguntas para o contabilista

Leve esta lista. As respostas mudam a configuração da aplicação ou a maneira de faturar.

1. A clínica é um sujeito passivo misto, isto é, tem atos isentos e atos com IVA (produtos de higiene, estética)?
2. A isenção aplica-se pela alínea 1) do artigo 9.º do CIVA (profissionais de saúde) ou pela alínea 2) (clínicas)? Houve renúncia à isenção?
3. O branqueamento e as facetas são isentos ou levam IVA a 23 %? A tabela de tratamentos da aplicação tem de ficar de acordo.
4. Como se tratam as próteses, as goteiras e os alinhadores: isentos quando fornecidos ao próprio paciente?
5. Ofertas: a clínica quer (a) só registar a oferta na ficha, sem documento fiscal, (b) pôr a oferta como linha com desconto de 100 % numa fatura que tenha outros atos pagos, ou (c) emitir um documento só da oferta, com total 0,00 (não está confirmado que a AT o aceite)? Na linha oferecida, o motivo é M07 (isento, artigo 9.º) ou M99 (não sujeito)? E como se tratam as cortesias a sócios, pessoal e familiares? Na aplicação isto são as opções "modo das ofertas" e "código das ofertas".
6. Ortodontia e implantes: fatura-se por fase do tratamento ou por mensalidade?
7. Seguradoras, ADSE e outros terceiros pagadores: que documento se emite ao paciente e qual à entidade, e quando?
8. Cheque-dentista: como se fatura e que meio de pagamento se indica?
9. Vale a pena usar a fatura simplificada (até 100 €), ou fica tudo em fatura-recibo?
10. Os produtos vendidos (escovas, pastas) precisam de uma série ou de um CAE separados dos atos de saúde?
11. Há juros ou retenções na fonte a considerar em algum caso?
12. Que detalhe do ato deve aparecer na fatura? A aplicação usa a designação da tabela de tratamentos, sem diagnóstico.
13. Que código SAF-T se usa para o MB WAY? A aplicação usa "OU" (outros) e deixa mudar em Configuração › Faturação certificada.

Perguntas que este guia deixou em aberto:

14. Quem figura como produtor do programa na Modelo 24?
15. Onde e como se entrega a Modelo 24, e que testes pede a AT?
16. Onde se comunica, no Portal das Finanças, um mês sem faturação?
17. O que fazer às faturas emitidas depois de uma cópia de segurança que teve de ser reposta?
