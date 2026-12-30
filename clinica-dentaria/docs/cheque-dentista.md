# Cheque-dentista (PNPSO, SNS)

Fontes consultadas em **15-12-2026**. O que não ficou confirmado numa fonte oficial está assinalado **a confirmar** e é configurável
(*Configuração › Cheque-dentista*) ou escrito à mão em cada cheque; a aplicação não dá por certo nenhum valor que não esteja no Diário da República.

## O que as fontes dizem

| Assunto | Até 31-12-2026: [Portaria n.º 430/2023, de 12/12](https://diariodarepublica.pt/dr/detalhe/portaria/430-2023-229915934) ([texto](https://www.omd.pt/content/uploads/2024/02/0010900115.pdf)) | A partir de 1-1-2027: [Portaria n.º 123/2026/1, de 20/03](https://diariodarepublica.pt/dr/detalhe/portaria/123-2026-1074832544) ([PDF](https://files.diariodarepublica.pt/1s/2026/03/05600/0000300018.pdf)) |
|---|---|---|
| Valor | 45,00 € por cheque (art. 9.º); PIPCO: 20 € diagnóstico, 50 € biópsia | Crianças e jovens: cheque inicial 40,00 €, cheques de tratamento seguintes 45,00 € (art. 16.º). Passam a chamar-se "cheques de saúde oral" |
| Crianças e jovens: idades e n.º de cheques | 2–6 anos: 1 de prevenção/diagnóstico por ano e até 2 de tratamento; 7, 10 e 13 anos: até 2 por ano letivo (+1 com necessidades especiais); 8–9, 11–12 e 14 anos: 1 se houver necessidade clínica; 16 anos: 1 por ano letivo; 18 anos: 1 por ano civil (art. 10.º) | Coortes de 2, 4, 6, 8, 10, 12, 14, 16 e 18 anos: 1 cheque inicial por ano; de tratamento: até 1 por ano (2, 4, 6 anos) e até 2 por ano (8–18 anos); cada cheque de tratamento cobre até 2 dentes (art. 17.º) |
| Quem paga e como | O prestador envia todos os meses os cheques utilizados à **ULS respetiva**, para validação e pagamento; a ULS paga em 30 dias após validar. A utilização confirma-se com os códigos do cheque ou a assinatura do encarregado de educação (art. 15.º) | A faturação é **emitida pelo prestador à ULS, E.P.E. territorialmente competente** e remetida ao Centro de Controlo e Monitorização do SNS (SPMS); pagamento em 30 dias após validação (art. 23.º). As regras de validação e faturação vêm numa circular conjunta DGS/DE-SNS/ACSS/SPMS, a publicar até 1-1-2027 (art. 30.º) |
| Transição | — | Os cheques emitidos pela Portaria 430/2023 mantêm-se válidos (art. 31.º); a 430/2023 é revogada (art. 32.º) |

O [guia do SISO da OMD](https://www.omd.pt/content/uploads/2017/12/chequedentista-siso.pdf) (antigo, do tempo das ARS) descreve o circuito no
sistema: verificar a validade do cheque no SISO antes de tratar; registar os tratamentos; pedir o pagamento do mês em *Pagamentos › solicitar*
e enviar até ao dia 8.

## A confirmar com a clínica, o contabilista ou a ULS

1. **Entidade a faturar**: nome, NIF e morada exatos da ULS (para Vila Nova de Gaia será, em princípio, a ULS de Gaia/Espinho, mas não foi
   confirmado). A entidade "SNS — cheque-dentista" nasce **sem NIF** e a aplicação recusa faturar enquanto não for preenchido.
2. **Uma fatura por cheque ou uma por lote mensal?** A dona da clínica pensa que é uma por cheque, e é assim que está feito. As portarias dizem
   só "faturação emitida à ULS"; o detalhe fica para a circular conjunta.
3. **Menções obrigatórias na fatura** (n.º do cheque, n.º de utente?). A fatura leva o n.º do cheque e o n.º de processo interno; não leva nome
   nem n.º de utente do paciente.
4. **Validade do cheque**: não está nas portarias lidas (fontes não oficiais falam em cerca de um ano, ou no fim do ano letivo/civil). Por isso
   a validade é sempre a data impressa no cheque, escrita ao registá-lo; não há valor por omissão.
5. **Formato do número do cheque**: não confirmado. O campo aceita letras, algarismos, `.`, `/` e `-` (3 a 40 caracteres), único na clínica.
6. **Pode cobrar-se alguma coisa ao paciente** além do cheque? As portarias fixam o valor pago pelo SNS e não encontrei a regra escrita; a
   aplicação segue a indicação recebida: pelo cheque o paciente paga 0 €. Um ato fora do cheque cobra-se à parte, como sempre.
7. **IVA**: a fatura usa o regime de IVA de cada ato na tabela da clínica (atos de saúde: isenção do art. 9.º do CIVA, como nas restantes faturas). Não há regra
   própria para o cheque; o contabilista deve confirmar que a isenção se aplica também quando o adquirente é a ULS.
8. **Recibo quando o SNS paga**: ao dar o cheque como pago é emitido o recibo (RG) da fatura, em nome da entidade pagadora, com a data e o
   meio indicados. O contabilista deve confirmar que é isto que quer (o SAF-T passa a levar o recibo em *Payments*). Não há opção para
   registar o pagamento sem recibo: na aplicação o pagamento de uma fatura só existe dentro de um recibo (é o recibo que cria o movimento
   de caixa e que salda a fatura), e não se abriu um caminho fiscal à parte para o cheque.
9. **Valores de 2027**: 40 €/45 € e a data 1-1-2027 estão na configuração; rever quando sair a circular.

## Como ficou na aplicação

- **Registar** (ficha do paciente › Cheque-dentista, ou Faturação › Cheques-dentista): número e validade bastam. Valor por omissão 45 €; o
  1.º cheque emitido a partir de 1-1-2027 nasce com 40 €. Tudo editável.
- **Estados**: por utilizar → em tratamento (ao ligar o 1.º ato feito) → utilizado → faturado → pago (com recibo); caducado e anulado. As mudanças são
  validadas no servidor e ficam em *Configuração › Registos* ("cheque-dentista").
- **Atos pelo cheque**: no odontograma (ficha e ecrã da consulta), a escolha "Pago por: Paciente | Cheque n.º …" por cima de "Marcar
  necessário / Feito"; no tratamento, campo "Pago por"; no cheque, "Ligar atos"; ou na janela **Cobrar**, "Quem paga › Cheque-dentista".
  A escolha do odontograma só aparece a quem tem um cheque ativo (por utilizar ou em tratamento, dentro da validade), começa sempre em
  "Paciente" e mantém-se enquanto se está nesse ecrã. Não é pré-selecionada pelo tipo de ato: não há lista oficial, na aplicação, dos atos
  que o cheque cobre, e um ato posto no cheque por engano deixava de ser cobrado ao paciente sem ninguém dar por isso.
  Um ato ligado mostra a marca "Cheque" no histórico do dente e no resumo da consulta: carregar nela devolve o ato ao paciente, enquanto o
  cheque não estiver faturado; num ato por ligar aparece "+ Cheque". Tudo passa pela mesma rota e pelas mesmas regras de "Ligar atos".
  Um ato pelo cheque não aparece em "Por cobrar" nem na conta corrente do paciente, e não pode ser faturado ao paciente.
- **Fatura**: uma FT por cheque à entidade configurada, pelo valor do cheque, pelo mecanismo normal de faturação a entidades (sem regras
  fiscais novas). Uma linha por ato feito; o valor do cheque reparte-se pelos atos na proporção do preço de tabela (a diferença para a
  tabela não é cobrada a ninguém). Estatísticas e comissões contam o valor do cheque, não o de tabela.
- **Recebimento**: "Dar como pago" pede a data do pagamento e o meio (transferência por omissão) e emite o recibo (RG) da fatura do
  cheque, pelo núcleo fiscal de sempre. A data é a do recibo e segue as regras dos outros recibos (não pode ser futura nem anterior ao
  último recibo da série; a receção só recua 7 dias). A fatura fica saldada. Dar como pago duas vezes não cria dois recibos (a segunda
  resposta é 409). Para desfazer, anula-se o recibo ("Mais ⋯ › Anular recibo…" no cheque, ou em Faturação; só receção e administrador):
  o cheque volta sozinho a "faturado", por receber.
- **Anular**: um cheque faturado só volta atrás anulando a fatura (ou com nota de crédito total); aí passa a "utilizado" e pode ser faturado
  de novo. Anular ou deixar caducar um cheque devolve os atos dele ao "por cobrar" do paciente.
- **Caducidade**: um cheque sem atos feitos caduca sozinho no dia a seguir à validade (na tarefa diária e em cada leitura). Com atos já feitos
  não caduca: fica assinalado "validade ultrapassada" para a receção decidir. Os que caducam nos próximos 30 dias (configurável) sem
  consulta marcada aparecem em *Comercial › Hoje*, com "Marcar", e no painel do administrador.
- **Permissões**: receção e administrador gerem; o médico vê os cheques dos seus pacientes e liga-lhes atos; a configuração é do administrador.
