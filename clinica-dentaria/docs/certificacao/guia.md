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

Enquanto a AT não atribuir um número de certificado, a aplicação trabalha em **preparação**. Tudo funciona como vai funcionar depois (numeração, assinatura, QR, SAF-T), com estas diferenças:

- no topo da aplicação, todos os utilizadores veem a faixa amarela "Faturação em preparação — os documentos não têm validade fiscal";
- cada documento leva, em destaque no cabeçalho de todas as páginas, o aviso de que não tem validade fiscal, e no rodapé a frase "Documento sem validade fiscal — programa em processo de certificação pela AT";
- as séries chamam-se `P` seguido do ano (por exemplo `FR P2026/1`) e o ATCUD é `0`;
- o SAF-T leva o número de certificado 0.

**Os documentos emitidos em preparação não são faturas.** Até entrar em produção, as faturas com validade fiscal continuam a ser emitidas no programa certificado que a clínica já usa (ou no Portal das Finanças).

Os documentos que existiam antes desta versão ficam como estavam, só para consulta. Não entram no SAF-T e imprimem-se com a marca "Documento anterior à faturação certificada".

**Faturas antigas ainda por pagar.** Se um paciente vier pagar uma dessas faturas antigas, use **Receber pagamento** como nas outras. A aplicação regista o pagamento num recibo interno, também marcado como anterior à faturação certificada: não é assinado, não tem ATCUD e não vai no SAF-T, porque a fatura que ele paga também lá não está. A dívida do paciente fica saldada. Pergunte ao contabilista se esse recebimento tem de ser comunicado de outra maneira (pergunta 21).

## 3. Testar

Antes de pedir a certificação, experimente o circuito completo. Em preparação nada disto tem efeitos fiscais.

1. No **Início**, na **Agenda** ou dentro da consulta, carregue em **Cobrar** (o botão mostra o valor a pagar), escolha o meio de pagamento e carregue em **Emitir e imprimir**. Sai uma fatura-recibo.
2. Experimente os outros casos na mesma janela: pagamento parcial (sai fatura e recibo, e o resto fica em dívida), nenhum pagamento (sai só a fatura; a consulta fica concluída e aparece como "Em dívida") e uma oferta (o interruptor **Oferta** em cada ato, com o motivo).
3. Receba um adiantamento: **Início › Receber adiantamento**. Sai uma fatura-recibo de adiantamento, e a cobrança seguinte desse paciente abate-a sozinha. Um recibo nunca passa do que as faturas escolhidas têm em dívida: para dinheiro a mais, a janela **Receber pagamento** tem a ligação **Receber adiantamento**.
4. Abra um documento em **Faturação › Documentos** e experimente **Nota de crédito** (devolve valor) e **Anular** (para erros no NIF, no nome ou na descrição; depois emite-se um documento novo). Um médico não vê estes dois botões: quem anula documentos e emite notas de crédito é a receção ou o administrador. Emita também um orçamento.
5. Imprima um documento. Veja se tem o nome, o NIF e a morada da clínica certos, o ATCUD por cima do código QR e o motivo de isenção ("Isento artigo 9.º do CIVA") nas linhas sem IVA. Imprima outra vez: deve sair marcado como 2.ª via.
6. Em **Faturação › SAF-T**, escolha o mês, carregue em **Verificar** e corrija o que a lista apontar (quase sempre são dados da clínica em falta). Depois **Exportar SAF-T** e guarde o ficheiro. Envie-o ao contabilista para ele o abrir no programa dele.

### Modo de formação

Serve para ensinar um colega novo sem sujar as contas. Só o administrador o liga, em **Configuração › Faturação certificada › Modo de formação** ("Estou a dar formação"), e fica ligado só na sessão dele, até sair ou até o servidor reiniciar. Enquanto está ligado, o topo da aplicação mostra a faixa vermelha "Modo de formação ligado — os documentos são de treino", com o botão **Desligar**.

Com o modo ligado, os documentos saem numa série própria (`F` seguido do ano), com a frase "Documento emitido para fins de Formação". No cabeçalho, no lugar do emitente (a clínica), aparecem o nome e o NIF do produtor do programa; o cliente continua a ser o paciente escolhido. Não contam para os saldos, para a caixa, para as estatísticas nem para o SAF-T.

Depois de entrar em produção, o modo de formação só funciona se existir uma série de formação comunicada à AT e com código de validação, como as outras. Cria-se no mesmo ecrã: **Séries › Nova série**, com a opção **Série de formação** marcada (a aplicação propõe o identificador `F` seguido do ano). No Portal das Finanças, o tipo dessa série é "Formação" (ponto 6).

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

**Passo 3. Cole os códigos na aplicação.** Em **Configuração › Faturação certificada › Séries**, carregue em **Nova série**, escreva o mesmo identificador, escolha os tipos de documento e carregue em **Criar**. Cada série aparece na tabela com "Falta o código": cole o código de validação na linha dela e saia do campo, que fica logo guardado (neste ecrã não há botão Guardar). Por baixo da tabela, a aplicação mostra os valores a introduzir no Portal para as séries a que falta o código. A aplicação recusa códigos mal copiados. Um código começado por `AA` é de testes da AT e não é aceite em produção. Depois do primeiro documento da série, o código já não se pode mudar.

**Passo 4. Entre em produção.** No mesmo ecrã, a lista **O que falta para entrar em produção** marca cada ponto com "Feito" ou "Falta". Quando estiver tudo feito, carregue em **Entrar em produção** e confirme. A aplicação fecha as séries de preparação e passa a emitir só nas novas. A partir daqui os documentos são faturas verdadeiras, com a frase "Processado por programa certificado n.º …/AT", e a faixa amarela do topo desaparece.

**Todos os anos, em dezembro:** comunique à AT as séries do ano seguinte (identificador `2028`, e assim por diante), crie-as na aplicação e cole os códigos. Um documento com data de 2028 sai na série que tiver `2028` no identificador. Se essa série não existir, a aplicação continua a numerar na série ativa do ano anterior, sem recomeçar do 1. Numa série sem código de validação a aplicação não emite. A partir de 1 de dezembro, o ecrã **Configuração › Faturação certificada** lembra-o com o aviso "Crie e comunique as séries de <ano seguinte>" e diz a que tipos de documento falta a série; em janeiro, se ainda faltar, o aviso passa a "Falta".

## 7. Rotina mensal

Até ao **dia 5 de cada mês**, entregue à AT o SAF-T do mês anterior:

1. **Faturação › SAF-T**, escolha o mês (a aplicação propõe o mês anterior), **Verificar**, depois **Exportar SAF-T**.
2. Envie o ficheiro no portal e-Fatura (ou mande-o ao contabilista, se for ele a tratar disso).

3. Depois de entregar, volte ao ecrã e carregue em **Marcar como enviado à AT**. Fica registado quem marcou e quando; se se enganou, **Desfazer** repõe.

O ecrã lembra o prazo a vermelho só enquanto o mês não estiver marcado como enviado e, em **Exportações feitas**, mostra o que já foi exportado e o que já foi enviado. A marca é um apontamento da clínica: a aplicação não fala com a AT e não confirma a entrega.

Num mês **sem faturação**, a lei manda comunicar à AT que não houve faturas. Isso faz-se no Portal das Finanças; a aplicação não o faz por si. O sítio exato no portal é a confirmar com o contabilista. Quando verifica um mês sem faturas, o ecrã do SAF-T lembra esta obrigação.

## 8. Cópias de segurança e os 10 anos

A lei obriga a guardar as faturas, as cópias de segurança e esta documentação durante **10 anos**, com cópias num local diferente do computador da clínica.

- A aplicação faz sozinha uma cópia por dia para a pasta `data/copias` e guarda as últimas 14. **Estas cópias estão no mesmo disco: não protegem de uma avaria, de um roubo nem de um incêndio.** Servem para voltar atrás depois de um engano.
- Por isso, em **Configuração › Cópia de segurança**, carregue em **Descarregar cópia de segurança** e leve o ficheiro para fora do computador, de preferência todos os dias. O ecrã mostra a data da última cópia descarregada e, se passarem mais de 7 dias, o administrador vê uma faixa vermelha no topo. O ficheiro `.zip` tem a base de dados, os ficheiros dos pacientes, o logótipo e a chave de assinatura das faturas (`fiscal/chave-privada.pem`).
- **A cópia contém a chave de assinatura.** Quem tiver o ficheiro tem os dados de saúde dos pacientes e pode assinar documentos em nome da clínica. Guarde as cópias como guarda as chaves da clínica e não as envie por e-mail.
- Guarde-as fora da clínica: um disco externo que vai para casa, ou um serviço de armazenamento cifrado.
- O ficheiro `estado.json`, onde a aplicação aponta o último número de cada série, fica de fora da cópia de propósito. Assim, mesmo que alguém reponha a cópia inteira por cima da pasta `data`, o `estado.json` que está no computador continua lá e a aplicação dá pela reposição (ponto 10).
- Se trocar de computador, leve a pasta `data` inteira.

O logótipo que sai nos documentos muda-se em **Configuração › Clínica › Logótipo dos documentos** (ficheiro PNG até 300 KB); vai também na cópia de segurança.

Se alguém carregar duas vezes em emitir o mesmo documento para o mesmo paciente em menos de 10 segundos, a aplicação pergunta antes de emitir o segundo, para não saírem faturas em duplicado por engano.

## 9. Se a aplicação bloquear a emissão

No arranque, e sempre que o administrador pedir, a aplicação confere a faturação: números seguidos, totais iguais às linhas, assinaturas válidas. Se alguma coisa não bater certo, **deixa de ser possível emitir documentos** e todos os utilizadores veem no topo a faixa vermelha "Emissão bloqueada: verificação de integridade falhou". Acontece quando alguém mexeu na base de dados por fora da aplicação, quando o disco tem ficheiros estragados ou quando falta a chave de assinatura.

O que fazer:

1. Não tente corrigir a base de dados à mão.
2. Abra **Configuração › Faturação certificada**. A secção **Estado**, no cimo, tem a lista de problemas, com a série e o número de cada documento. O botão **Verificar agora** repete a verificação completa.
3. Se a mensagem for "Chave privada de assinatura em falta", copie o ficheiro `chave-privada.pem` da pasta `fiscal` da última cópia de segurança para `data/fiscal` e reinicie.
4. Nos outros casos, fale com quem dá assistência ao programa e com o contabilista. Guarde uma cópia de segurança do estado atual antes de mexer em mais nada.
5. Para voltar a emitir, o administrador escreve na mesma secção, no campo "O que aconteceu e o que foi feito", pelo menos 20 caracteres, e carrega em **Registar e desbloquear**. O relato fica no registo fiscal com a data e o nome dele. Os problemas relatados deixam de bloquear; um problema novo volta a bloquear.

Enquanto a emissão estiver bloqueada e houver pacientes para faturar, pergunte ao contabilista como faturar entretanto (por exemplo no Portal das Finanças). A aplicação não importa depois essas faturas.

## 10. Se for reposta uma cópia de segurança antiga

Repor uma cópia antiga faz desaparecer os documentos emitidos depois dela. Os números desses documentos já foram usados e não se podem repetir.

A aplicação guarda, fora da base de dados, o último número de cada série (ficheiro `data/fiscal/estado.json`). No arranque compara-o com a base de dados. Se a base de dados estiver atrás:

- regista o acontecimento e aumenta o contador de reposições;
- fecha as séries afetadas e cria outras com um identificador novo (por exemplo `2027.R1`).

Em produção, as séries novas não têm código de validação: **comunique-as à AT** (ponto 6, passo 2, com o identificador novo) e cole os códigos. Até lá não se emite nesses tipos de documento.

Ao repor uma cópia no mesmo computador, apague a pasta `data/pg` e ponha em `data/` o `clinica.sql` e a pasta `anexos` da cópia. Da pasta `fiscal` da cópia só precisa do `chave-privada.pem`, e só se ele faltar. **Não apague o ficheiro `data/fiscal/estado.json`**: é ele que permite detetar a reposição. A cópia não traz nenhum `estado.json`, por isso repor a cópia inteira por cima da pasta `data` não o estraga e a reposição é detetada na mesma. Se o computador se perdeu e tudo vem da cópia, não há `estado.json` e a aplicação não tem como saber o que foi emitido depois dela. Nesse caso feche as séries à mão no ecrã das séries, crie e comunique séries novas, e avise o contabilista.

Os documentos perdidos têm de ser tratados com o contabilista. A aplicação não tem a função de os voltar a registar (ver "fora de âmbito" em [requisitos.md](requisitos.md)).

## 11. Perguntas para o contabilista

Leve esta lista. As respostas mudam a configuração da aplicação ou a maneira de faturar.

1. A clínica é um sujeito passivo misto, isto é, tem atos isentos e atos com IVA (produtos de higiene, estética)?
2. A isenção aplica-se pela alínea 1) do artigo 9.º do CIVA (profissionais de saúde) ou pela alínea 2) (clínicas)? Houve renúncia à isenção?
3. O branqueamento e as facetas são isentos ou levam IVA a 23 %? A tabela de tratamentos da aplicação tem de ficar de acordo.
4. Como se tratam as próteses, as goteiras e os alinhadores: isentos quando fornecidos ao próprio paciente?
5. Ofertas: a clínica quer (a) só registar a oferta na ficha, sem documento fiscal, (b) pôr a oferta como linha com desconto de 100 % numa fatura que tenha outros atos pagos, ou (c) emitir um documento só da oferta, com total 0,00 (não está confirmado que a AT o aceite)? Na linha oferecida, o motivo é M07 (isento, artigo 9.º) ou M99 (não sujeito)? E como se tratam as cortesias a sócios, pessoal e familiares? Na aplicação isto são as opções "modo das ofertas" e "código das ofertas".
6. Ortodontia e implantes: fatura-se por fase do tratamento ou por mensalidade?
7. Seguradoras, ADSE e outros terceiros pagadores: que documento se emite ao paciente e qual à entidade, e quando? Na aplicação, a ficha da entidade (**Configuração › Entidades / seguros**) tem duas percentagens. O "Desconto %" é um desconto comercial: baixa o preço que o paciente paga e mais nada. A "Comparticipação %" vem a zero, isto é, desligada; se a preencher, a aplicação fatura ao paciente só a parte dele e guarda a parte da entidade para uma fatura periódica em nome da entidade (ver as perguntas 23 a 25). Confirme primeiro com o contabilista se esta é a forma certa para cada convenção.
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

Perguntas sobre a maneira como a aplicação trata os adiantamentos e os documentos antigos:

18. Abate do adiantamento. Quando o paciente já pagou um adiantamento (fatura-recibo de adiantamento), a fatura final sai com o preço de tabela do ato e um desconto no valor abatido, e nas observações indica o número da fatura de adiantamento. Não usa uma linha negativa, que o SAF-T não aceita. Esta forma serve, ou o abate tem de aparecer de outra maneira?
19. Ato pago por inteiro pelo adiantamento. Se o adiantamento cobre todo o valor do ato, a aplicação emite na mesma a fatura final quando o ato é feito: uma fatura de total 0,00 €, com a linha do ato ao preço normal, o abate como desconto de 100 % e a referência à fatura-recibo de adiantamento (ou a várias, se foram precisas). Não leva pagamentos. Esta fatura de valor zero é a forma certa, e a AT aceita-a?
20. IVA do adiantamento. A fatura-recibo de adiantamento leva a taxa ou a isenção do "tratamento previsto" escolhido ao recebê-lo (sem escolha, sai isenta como ato de saúde). Que taxa se aplica quando o tratamento previsto mistura atos isentos com atos a 23 %, por exemplo implante e branqueamento? Divide-se o adiantamento em duas faturas, uma por taxa? E se o paciente acabar por fazer um ato com outra taxa?
21. Faturas anteriores à certificação pagas agora. O pagamento fica num recibo interno, fora do SAF-T. É preciso comunicar esse recebimento à AT ou emitir algum documento no programa onde a fatura foi feita?

Perguntas e decisões sobre terceiros pagadores e comissões:

22. Comissões dos médicos (decisão da clínica, não do contabilista). A aplicação calcula a comissão para o médico que fez o ato, sobre o valor do ato (preço de tabela menos descontos comerciais), na data da fatura do ato. Conta o valor inteiro mesmo quando o ato foi pago, no todo ou em parte, por um adiantamento ou por uma entidade. O adiantamento, só por si, não dá comissão a ninguém, nem a fatura à entidade. É esta a regra da clínica? Se a comissão for sobre o que foi recebido, ou só depois de a entidade pagar, a listagem **Relatórios › Comissões** tem de mudar.
23. Fatura do paciente com comparticipação. Com a "Comparticipação %" preenchida na entidade, a fatura do paciente mostra o preço de tabela do ato, um desconto pela parte da entidade e, nas observações, "Comparticipação <entidade> X %: valor, a faturar à entidade". O paciente fica com uma fatura só da parte dele (é esse o valor que conta para o IRS dele). Serve assim, ou a parte da entidade não deve aparecer como desconto?
24. Fatura à entidade. Em **Relatórios › A faturar a entidades** escolhe-se a entidade e o período e sai uma só fatura em nome da entidade, com o NIF e a morada dela e uma linha por ato. Por privacidade, cada linha identifica o paciente só pelo número de processo e a data do ato, sem nome. A entidade aceita a fatura assim, ou a convenção exige o nome ou o número de beneficiário? De quanto em quanto tempo se fatura (o prazo do 5.º dia útil conta desde cada ato)? E a taxa: a parte da entidade leva a mesma isenção ou taxa do ato?
25. Convenções diferentes. ADSE, seguradoras e cheque-dentista têm regras próprias (tabelas de preços, quem recebe a fatura do valor total). A aplicação só faz uma repartição por percentagem, igual para todos os atos da entidade. Há alguma convenção da clínica em que a fatura do valor total tem de sair em nome do paciente, ou em que o valor é fixo por ato e não uma percentagem? Enquanto não houver resposta, deixe a comparticipação a zero nessas entidades e fature como até aqui.

Dois limites desta versão: o pagamento que a entidade fizer não tem ainda recibo na aplicação ("Receber pagamento" é por paciente), e uma comparticipação de 100 % não é aceite, porque daria ao paciente uma fatura de total zero.

26. Séries por ano. A aplicação avisa em dezembro para criar e comunicar séries com o ano seguinte no identificador. É obrigatório abrir séries novas todos os anos, ou a clínica pode continuar a numerar nas mesmas? (Se puder, ignore o aviso: a aplicação continua na série ativa.)
27. Prazo do SAF-T. O ecrã usa o dia 5 do mês seguinte como prazo de entrega. Confirma-se esta data para a clínica?
