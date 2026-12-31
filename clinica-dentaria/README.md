# Gestão de Clínica de Medicina Dentária

Aplicação web completa para gerir uma clínica dentária, usada no browser de qualquer posto, incluindo tablets. Há duas maneiras de a ter a funcionar:

- **Num computador da clínica** (servidor na rede local): só precisa do [Node.js](https://nodejs.org) 22 e de duas bibliotecas, instaladas com `npm install` (o `iniciar.bat` fá-lo no primeiro arranque). A base de dados é Postgres embutido ([PGlite](https://pglite.dev)), guardada na pasta `data/pg`. Ver *Instalar e iniciar*.
- **Alojada na Internet**, na Vercel com uma base de dados Postgres do Neon. Ver *Alojar na Vercel + Neon*.

## Instalar e iniciar

### Windows
1. Instale o Node.js 22 (LTS) a partir de https://nodejs.org.
2. Copie a pasta `clinica-dentaria` para o computador que vai funcionar como servidor (ex.: `C:\ClinicaDentaria`).
3. Faça duplo clique em **`iniciar.bat`**. O browser abre em `http://localhost:3000`.
4. Nos outros postos, abra o endereço que aparece na janela do servidor (ex.: `http://192.168.1.20:3000`).

### Linux / macOS
```bash
cd clinica-dentaria
npm install          # só da primeira vez
npm start            # ou: node server.js
```
Variáveis opcionais: `PORT=8080` (porta) e `DATA_DIR=/caminho` (pasta da base de dados); a lista completa está em *Variáveis de ambiente*.

### A base de dados local (Postgres embutido)
- **Um só processo por pasta de dados.** O Postgres embutido não aguenta dois programas sobre a mesma pasta: um segundo `node server.js` (ou um script) com a mesma `data/` recusa-se a arrancar com a mensagem "já está aberta por outro processo". Pare o servidor antes de correr scripts sobre os dados.
- **Gasta mais memória e é mais lento do que o SQLite das versões anteriores**, sem que isso se note numa clínica. Medido no mesmo computador, com os dados de demonstração (SQLite → Postgres embutido): memória do servidor parado 69 MB → 329 MB; arranque 0,3 s → 0,4 s (o primeiro de todos, que cria a base de dados, 2,6 s); abrir a agenda do dia 1,8 ms → 7,2 ms; abrir uma ficha 2,4 ms → 11,5 ms; emitir uma fatura-recibo 4,7 ms → 13,6 ms. Conte com 512 MB de memória livres no computador servidor.
- **Vem de uma versão anterior (ficheiro `data/clinica.db`)?** Com o servidor parado, corra uma vez `node scripts/migrar-sqlite.js data/clinica.db`: copia todas as tabelas para `data/pg` dentro de uma transação, acerta os contadores e confere as contagens (se alguma coisa falhar, não fica nada a meio). O ficheiro `clinica.db` não é alterado: guarde-o como cópia de segurança. Depois arranque normalmente; as palavras-passe, os documentos e a numeração continuam os mesmos.

### Primeiro acesso
No primeiro arranque a app cria o utilizador **`admin`** com uma **palavra-passe aleatória**, que aparece na janela do servidor e fica guardada em `data/PRIMEIRO-ACESSO.txt`. No primeiro login é obrigatório escolher uma palavra-passe nova (mínimo 8 caracteres); o ficheiro é apagado nesse momento. Depois, em *Configuração → Utilizadores*, crie as contas da equipa: cada pessoa define a sua palavra-passe no primeiro acesso.

Segurança: 5 tentativas falhadas no mesmo posto bloqueiam esse posto durante 10 minutos; 10 falhas na mesma conta a partir do mesmo posto bloqueiam essa conta nesse posto durante 15 minutos (os outros postos continuam a entrar com a palavra-passe certa); contra a adivinhação repartida por muitos endereços, 30 falhas numa conta em 15 minutos (vindas de quaisquer endereços) deixam essa conta em pausa para endereços novos: os computadores onde ela já entrou com sucesso nos últimos 30 dias continuam a entrar (já não há o atraso por conta de até 5 s, que um estranho conseguia manter sempre ativo). Um login certo limpa os contadores desse posto. O registo de entradas falhadas só guarda o nome quando é de um utilizador que existe. As sessões expiram ao fim de 12 horas; na base de dados fica só o resumo (SHA-256) do identificador da sessão, e as sessões não vão na cópia de segurança.

Atrás de um proxy (HTTPS ou outro), o proxy tem de passar o `Host` original ou o cabeçalho `X-Forwarded-Host`: os pedidos que alteram dados só são aceites se a origem (`Origin`) coincidir com esse anfitrião. Nesse caso todos os postos chegam ao servidor com o IP do proxy e 5 enganos de uma pessoa bloqueariam toda a gente: arranque com `TRUST_PROXY=1` e configure o proxy para acrescentar o IP do posto ao `X-Forwarded-For` (no nginx, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`); conta o último endereço desse cabeçalho. Sem proxy não ligue esta opção: qualquer posto poderia inventar o cabeçalho e fugir ao bloqueio.

Permissões: receção e assistentes veem todos os pacientes e toda a ficha clínica (notas, anamnese, ficheiros), por decisão da clínica: a receção precisa dessa informação para falar com o paciente e agendar. Cada **médico só vê os pacientes que lhe estão atribuídos** (lista, pesquisa Ctrl+K, ficha, consultas, documentos, relatórios); abrir outro paciente mostra "Este paciente não lhe está atribuído. Peça à receção para o atribuir." A agenda continua visível a todos. Um paciente pode estar atribuído a vários médicos ao mesmo tempo (com um motivo, p. ex. "Ortodontia"): só a receção e o administrador atribuem e retiram, no cabeçalho da ficha ("Atribuir…"), e fica no log. O médico assistente da ficha e o médico de uma marcação feita pela receção ficam atribuídos automaticamente; retirar uma atribuição não apaga nada, só tira o acesso. Ao atualizar, os pares médico/paciente que já existiam (ficha, marcações, tratamentos) são atribuídos uma única vez. Só o administrador apaga tratamentos já realizados (exceto quem deu o ato como feito, no próprio dia e antes de ser cobrado: desfazer um engano) e próteses, altera a configuração e gere utilizadores, e só ele vê a comissão e o NIF de cada médico; anular documentos é da receção e do administrador (o médico e a assistente não anulam); as mensagens de campanhas só aparecem no histórico a quem tem o Comercial (receção e administrador); tratamentos planeados e condições do odontograma podem ser apagados por qualquer perfil (correção do plano no dia a dia), ficando registado no log. Tratamentos faturados não se apagam (nota de crédito).

A base de dados nova começa **vazia** (só com a tabela de tratamentos/preços, estados, feriados, IVA e modelos de mensagem). Para experimentar com dados fictícios, arranque com `DEMO=1 node server.js` numa pasta de dados separada (`DATA_DIR=...`).

### Testes
`npm test` corre os testes automáticos (`node --test`, cada ficheiro de `test/` com a sua base de dados temporária): núcleo fiscal (assinatura, séries, ATCUD, QR, imutabilidade, integridade), impressão dos documentos, SAF-T (validado no XSD quando o `xmllint` está instalado, e no XSD 1.1 quando há `python3` com `xmlschema`), modo de produção de ponta a ponta, pedidos repetidos, cobrança da consulta e adiantamentos, recibos e saldos, agenda, permissões e atribuição de pacientes, login, cópia de segurança, importação, dicionário de dados e estrutura do cliente.
`npm run test:pg` corre os mesmos testes contra um servidor Postgres a sério em vez do embutido: `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm run test:pg` (o utilizador tem de poder criar bases de dados: cada ficheiro de teste usa a sua, apagada no fim; `TEST_DATABASE_LOCALE=en_US.UTF-8` cria-as com essa collation). `node scripts/simular-vercel.js` (com `DATABASE_URL` para o mesmo servidor) simula o alojamento na Vercel: duas instâncias sobre a mesma base, arranque a frio e numeração em paralelo. `node scripts/medir-queries.js` mostra quantas idas à base de dados custa cada pedido.
`npm run e2e` corre os testes de usabilidade no browser (precisa do Playwright instalado à parte); `npm run stress` corre o teste de carga e ataques contra um servidor temporário e termina com OK ou com a lista do que falhou.

## Módulos

| Módulo | Funcionalidades |
|---|---|
| **Início** | Consultas do dia (com o botão **Cobrar** nas que estão por cobrar), lista **Por cobrar**, que assinala os atos com a fatura em atraso, recebimentos, próteses em atraso, alertas de stock, aniversários, atalhos (Novo documento, Receber pagamento, Receber adiantamento, Novo orçamento) |
| **Agenda** | Vista diária por médico, semanal, por gabinete e lista; marcação com um clique; cor de cada marcação pelo tratamento (definida por especialidade, ou própria de um tratamento), com o estado no ponto junto à hora; deteção de sobreposições (médico e gabinete), feriados e bloqueios; **bloqueios de agenda** (férias, congressos, ausências, clínica fechada); **pesquisa de vagas** (1 ou 2 médicos em simultâneo, manhã/tarde/noite, horas mín./máx., dias da semana, feriados); **lista de espera**; mensagem global; presença/falta rápida; lembretes SMS; impressão |
| **Pacientes** | Ficha completa (**data de nascimento obrigatória ao criar**, encarregado para os dependentes, telemóvel nacional ou internacional com indicativo, título, NIF validado, SNS, CC, nacionalidade, idioma, contacto de emergência, entidade/seguro, RGPD, consentimento SMS/e-mail), **foto**, **agregado familiar**, assiduidade (realizadas/faltas/desmarcadas), saldo/crédito/por realizar, registo de quem alterou e quando, pesquisa rápida global (Ctrl+K), exportação |
| **Consulta** | Ecrã próprio para cada marcação: odontograma com **todos os tratamentos visíveis** (lista por especialidade com pesquisa) e **atalhos** para os mais usados (definidos em Configuração ou aprendidos pelo uso); registo pela ordem dente(s) e faces → tratamento → **Por fazer** (fica no plano do paciente, sem obrigar a marcação) ou **Feito hoje** (fica ligado à consulta), com a frase do que vai ficar sempre à vista e **Desfazer** logo a seguir (um ato feito só é desfeito por quem o registou, no próprio dia e antes de ser cobrado; depois, só o administrador); ao tocar num dente vê-se o que lá está por fazer; plano com "Feito hoje" ou **"Agendar"** (cria a marcação já com duração e notas); previsto para a consulta; notas; estados; faturar o que foi feito |
| **Ficha clínica** | Resumo, **odontograma** interativo (dentição permanente e decídua, faces, condições: cárie, restauração, ausente, endodontia, coroa, implante, etc.), plano de tratamentos, anamnese com alertas (alergias, anticoagulantes…), notas clínicas, histórico de marcações, impressão da ficha |
| **Anamnese** (na ficha) | Perguntas definidas pelo administrador (*Configuração → Anamnese*): sim/não, texto ou escolha; as marcadas como alerta aparecem destacadas na ficha |
| **Periodontograma** (na ficha) | Exames periodontais com 6 locais por dente (profundidade de sondagem, margem gengival, nível de inserção calculado, hemorragia, placa, mobilidade, furca, dente ausente). Entrada pelo teclado (o dígito avança para o local seguinte: vestibular 18→28, palatino 28→18, vestibular 38→48, lingual 48→38), profundidades ≥ 4 mm a vermelho, gráfico, índices em % e comparação com um exame anterior; um exame novo parte dos dentes ausentes do odontograma. No telemóvel, um quadrante de cada vez. |
| **Registo clínico** | *Modelos de nota* (Configuração → Consultas → Notas e dados clínicos): texto com escolhas `[a\|b\|c]` e campos livres `[…]`, propostos ao dar como feito um ato do tipo de tratamento associado. *Dados da especialidade* no ato (endodontia, implante, restauração, ortodontia), validados no servidor; na ficha, *Implantes e dispositivos* com lote e UDI e o documento «Informação do implante» para o paciente. |
| **Plano por fases** (na ficha) | Atos por fazer agrupados em fases; alternativas A, B… com o total de cada uma: aceitar uma (ou o orçamento dela) passa-a ao plano e arquiva as outras. Os atos sem fase continuam como sempre. |
| **Imagens** (na ficha) | Radiografias e fotografias (JPEG, PNG, WebP) com tipo, data, dente(s) e nota: grelha de miniaturas, visualizador com zoom, comparação lado a lado e «Imagens deste dente» a partir do odontograma. Limites: 20 MB por imagem (4 MB alojado) e 500 MB por ficha (150 MB alojado). |
| **Anexos** (na ficha) | RX, fotografias, consentimentos e relatórios do paciente (categoria, dente, descrição), guardados na base de dados |
| **Cobrar** (na consulta, na agenda e no Início) | Uma janela por consulta: os atos feitos com o preço de tabela e o desconto da entidade, NIF, um ou vários meios de pagamento e troco. **Pagamento** total emite a fatura-recibo; parcial emite fatura e recibo e deixa o resto em dívida; sem pagamento emite a fatura. **Oferta** de um ato ou da consulta inteira, com motivo (fica só registada ou sai na fatura com 100 % de desconto, conforme a configuração). **Adiantamento**: dinheiro recebido antes do tratamento sai como fatura-recibo de adiantamento e é abatido na cobrança seguinte; se cobrir o ato inteiro, sai na mesma a fatura final, de total 0, com a referência ao adiantamento. **Atos registados na ficha fora de uma marcação** cobram-se na mesma janela, por paciente e dia. **Terceiros pagadores**: se a entidade do paciente tiver comparticipação, o paciente paga só a sua parte e a janela mostra as duas ("Paciente 30,00 € · Médis 70,00 €"); a parte da entidade fatura-se depois em Relatórios › A faturar a entidades. Uma consulta com atos não se conclui sem ser cobrada, oferecida ou, não tendo atos, fechada "sem cobrança" com motivo |
| **Cheque-dentista** (na ficha e em Faturação) | Cheques do PNPSO (SNS): registar o cheque (número e validade), ligar-lhe os atos, cobrar a consulta com "Quem paga › Cheque-dentista" (o paciente paga 0 €), **uma fatura por cheque** à entidade pagadora configurada, dar como pago; lista com filtros, totais (por faturar, por receber, recebido) e exportação; aviso dos que estão a caducar em *Comercial › Hoje* e no painel do administrador. A entidade pagadora nasce sem NIF: preencha-o em *Configuração › Cheque-dentista*. O que a lei diz e o que falta confirmar: [docs/cheque-dentista.md](docs/cheque-dentista.md) |
| **Faturação** | Documentos do SAF-T aplicáveis à clínica: **Fatura-Recibo (FR)**, **Fatura (FT)**, **Fatura Simplificada (FS**, até 100 € em serviços: art. 40.º CIVA), **Nota de Débito (ND)** e **Nota de Crédito (NC)** sempre com referência ao documento de origem, **Recibo (RG)** que liquida uma ou várias faturas, **Fatura Pró-forma (PF)** convertível em fatura-recibo; documentos assinados e encadeados, com ATCUD e código QR, imutáveis depois de emitidos (ver *Faturação certificada*); numeração por série; motivo de isenção de IVA; conta corrente e extrato; saldos; fecho de caixa; anulação com motivo (receção e administrador; o médico não anula nem emite notas de crédito); **Receber pagamento** liquida faturas em dívida, nunca acima do que devem. Os documentos imprimem-se a partir do HTML feito no servidor (Original e 2.ª via). **SAF-T (PT)** mensal ou anual em *Faturação › SAF-T* (só administradores): verificar, exportar, prazo do dia 5 e histórico das exportações. Enquanto a aplicação está em preparação, em modo de formação ou com a emissão bloqueada, uma faixa no topo avisa todos os utilizadores. Na lista de tratamentos do paciente cada linha tem a cor do seu estado: **necessário, orçamentado, feito por faturar, faturado por pagar, pago**: e os documentos emitem-se diretamente a partir da seleção |
| **Orçamentos** (em Faturação) | Criação a partir do plano de tratamento, impressão com espaço para assinatura, aceitar (gera/associa o plano), recusar, validade |
| **Próteses** | Trabalhos de laboratório com fases (pedido → enviado → prova → recebido → entregue), atrasos, guia para o laboratório |
| **Stocks** | Produtos, armazéns, entradas/saídas/ajustes/transferências, lotes e validades, alertas de stock mínimo/ideal e validade, quantidade a encomendar |
| **Relatórios → Listagens** | Agenda: marcações por médico, entidade, utilizador ou paciente; por confirmar; remarcações/desmarcações; faltas; ocupação da agenda; férias e ausências; lista de espera. Conta corrente: mapa de caixa (por meio de pagamento, utilizador, médico), movimentos globais, comissões (do médico que fez o ato, sobre o valor do ato, mesmo quando foi pago por adiantamento ou por uma entidade), produção, pendentes, atos por cobrar, ofertas e **a faturar a entidades** (escolhe-se a entidade e o período e emite-se uma só fatura em nome dela). Orçamentos: pendentes, aprovados, recusados, sem efeito. Tudo com subtotais, exportação para Excel (CSV) e impressão |
| **Relatórios → Estatísticas** | Marcações por estado e médico, taxa de faltas, faturação mensal, faturação e comissões por médico, recebimentos por método, tratamentos mais realizados, razões da 1.ª visita |
| **Comercial** (admin e receção) | **Hoje**: uma só lista de trabalho por urgência: contactos novos sem resposta, próximas ações vencidas, faltas por remarcar, pedidos de desmarcação, consultas do próximo dia útil por confirmar, lista de espera com vaga, orçamentos em aberto há mais de 7 dias (`comercial_orc_dias`) e revisões com 12 meses ou mais (5 por dia, `comercial_revisoes_dia`); cada linha tem o telefone e o e-mail clicáveis, uma ação principal e *Mais* (adiar, nota, resolvido, perdido); o número por tratar aparece no menu. **Contactos**: funil Novo → Contactado → Agendado → Compareceu ou Perdido (com motivo), origem configurável, próxima ação, consentimento RGPD; *Marcar consulta* cria ou liga a ficha do paciente (avisa de fichas parecidas) e abre a marcação; passa a *Compareceu* sozinho quando a consulta é realizada e volta à lista se faltar. **Histórico** de contactos por pessoa (também no separador *Contactos* da ficha). **Campanhas**: segmentos por filtros combináveis, lista de quem recebe e de quem fica de fora (sem consentimento ou sem contacto) antes de enviar, confirmação escrevendo o número de destinatários, máximo de 500 por envio, resultados (enviadas, falhadas, quem marcou nos 30 dias seguintes). **Indicadores**: origens, conversão do funil, tempo até à 1.ª resposta, faltas, orçamentos aceites e valor em aberto, pacientes novos por mês, recuperados por campanhas |
| **Comunicação** | **Envio real de SMS e e-mail**: confirmação automática ao criar a marcação e **lembretes automáticos** X horas antes da consulta, com **ligação para o paciente confirmar ou avisar que não pode ir** (página pública `/c/…`, sem login; o pedido de desmarcação aparece a vermelho na agenda, no painel de hoje e em Listagens); automáticos de falta, aniversário, revisão (N meses sem consulta) e pós-consulta, cada um com modelo e canais próprios, enviados uma única vez e só dentro do horário de envio; avisos manuais a partir da marcação ou da agenda; e-mail em HTML com logótipo e botões, cancelamento de marketing pela ligação; envio de faturas e recibos por e-mail; modelos com assunto e variáveis; histórico com canal, estado e erro; **falhas passageiras voltam a tentar-se sozinhas** (15 min, 2 h, dia seguinte) e as falhadas reenviam-se à mão; campanhas a contactos do funil e SMS de marketing levam sempre a ligação para deixar de receber. E-mail por SMTP (Microsoft 365, Gmail, servidor próprio); SMS pela Twilio ou por qualquer fornecedor com API HTTP. Só envia a pacientes com consentimento na ficha |
| **Área do paciente** | Página própria em `/portal` (desligada por omissão; liga-se em Configuração › Mensagens › Área do paciente e precisa de e-mail configurado e de um endereço público conhecido: `url_publica` ou o endereço com que o administrador guardou a secção; sem isso responde 404). O paciente entra com o **e-mail da ficha e uma palavra-passe** que ele escolhe (mínimo 10 caracteres, sem regras de composição): no primeiro acesso, ou se a esquecer, recebe por e-mail uma ligação de uso único (1 hora) para a definir; a receção envia a mesma ligação a partir da ficha (24 horas; no máximo 3 por hora e 10 por dia para a mesma ficha; o convite não fecha as sessões que o paciente tenha abertas: só a palavra-passe nova, quando ele a definir). A sessão é própria e não abre a aplicação interna; trocar a palavra-passe encerra as outras sessões. Tentativas falhadas atrasam apenas quem as faz (por IP: em IPv6, por rede /64: e por par conta+IP); contra a adivinhação repartida por muitos endereços há um teto por conta (30 palavras-passe erradas em 15 minutos): atingido, a entrada por palavra-passe dessa conta faz uma pausa, e o dono entra pela ligação enviada para o e-mail. Se a clínica mudar o e-mail de uma ficha, a palavra-passe e as sessões do e-mail antigo acabam (o novo dono define a sua pela ligação); o e-mail de um encarregado só a receção e o administrador o mudam. **Encarregado e dependentes:** a receção liga a ficha de um filho ao encarregado (campo *Encarregado* da ficha); o encarregado entra com a sua conta e escolhe de quem vê as consultas, as faturas, as marcações e o perfil. O dependente só tem conta própria se a receção a permitir na ficha dele (*Permitir conta própria*: precisa de um e-mail só seu; entra e vê apenas a sua ficha, o encarregado continua a vê-la, e a conta mantém-se quando for desligado do encarregado: a ficha sugere-o aos 18 anos); um e-mail partilhado por várias fichas já não dá acesso a todas: a conta é de uma só (a do encarregado; senão a de um adulto; senão a mais antiga). Vê as **consultas** (data, hora, médico, tratamento, local), confirma, **desmarca ou muda a data** (até à antecedência que a administração definir: 24 h por omissão: e com limites: 3 mudanças por consulta, 3 desmarcações em 30 dias; fora disso vê «Ligue para a clínica»; por pedido fica o pedido de desmarcação à receção, em marcação direta a consulta é desmarcada ou muda logo de vaga), guarda no calendário e abre a **2.ª via das faturas** em seu nome; **marca consulta** nos tratamentos que a administração escolher (por pedido à receção, ou direta em vagas reais); mantém o **perfil** (nome, morada, NIF, data de nascimento, fotografia, preferências; a data de nascimento só se preenche uma vez; e-mail e telemóvel novos só valem depois de confirmados por código, e mudar o e-mail da conta pede a palavra-passe; telemóveis de qualquer país, com indicativo; o NIF que já consta de faturas não muda: a receção anula e emite outra; o seguro indicado fica por validar pela receção). Sem notas clínicas, odontograma ou anamnese |
| **Configuração** | Dados da empresa (NIF, capital social, CRC, ERS, IBAN, representante legal, região fiscal), **tabela de IVA** (taxas PT, Açores e Madeira, códigos ISE/RED/INT/NOR e motivos de isenção M01-M99, impressos nos documentos), dados da clínica e logótipo dos documentos (PNG até 300 KB), horário e dias da agenda, feriados (Páscoa, Sexta-feira Santa, Corpo de Deus e Carnaval calculados automaticamente), médicos (cor, comissão), tabela de tratamentos e preços, especialidades, gabinetes, estados das consultas, razões da 1.ª visita, entidades/seguros com desconto, laboratórios, armazéns, utilizadores e perfis, registo de atividade, cópia de segurança, **importação de pacientes (CSV)** |

## Ligação cifrada (HTTPS)

Por omissão o servidor fala HTTP simples: numa rede só da clínica, com cabo ou Wi-Fi próprio, isso chega. **Ative o HTTPS se a rede do servidor for partilhada com o Wi-Fi de convidados/pacientes** (quem lá estiver pode ler palavras-passe e dados clínicos que passam na rede): ou sempre, como boa prática. A alternativa (ou complemento) é **separar o Wi-Fi de convidados no router** (rede de convidados / VLAN isolada da rede da clínica).

Passo a passo com o [mkcert](https://github.com/FiloSottile/mkcert) (cria uma "autoridade" local só da clínica), no computador servidor:

1. Descarregue `mkcert-…-windows-amd64.exe` da página de *releases* do mkcert, mude-lhe o nome para `mkcert.exe` e ponha-o na pasta da aplicação.
2. Numa linha de comandos nessa pasta: `mkcert -install` (cria a CA local e instala-a neste computador).
3. Crie o certificado para o IP e o nome do servidor (veja-os na janela do servidor, linha *Noutros postos*, e em *Definições → Sistema → Acerca de*):
   `mkcert -cert-file data\certificado.pem -key-file data\chave.pem 192.168.1.10 SERVIDOR localhost`
   (troque `192.168.1.10` e `SERVIDOR` pelos seus; o IP do servidor deve ser fixo: reserve-o no router.)
4. Reinicie o servidor (`iniciar.bat`): passa a mostrar `https://…`. Basta os dois ficheiros existirem em `data\`; em alternativa, indique outros caminhos nas variáveis `HTTPS_CERT` e `HTTPS_KEY`.
5. **Em cada posto**, instale a CA: `mkcert -CAROOT` mostra a pasta; copie o `rootCA.pem` dessa pasta (**nunca** o `rootCA-key.pem`, que fica só no servidor) para o posto, mude o nome para `rootCA.crt`, faça duplo clique → *Instalar certificado* → *Computador local* → *Colocar todos os certificados no seguinte arquivo* → *Autoridades de Certificação de Raiz Fidedignas*. Feche e volte a abrir o browser.
6. Nos postos, use o endereço `https://192.168.1.10:3000` (ou `https://SERVIDOR:3000`) e atualize os atalhos. Opcional: com `HTTP_REDIRECT_PORT=80`, quem escrever `http://SERVIDOR` é mandado para o endereço https.

**Verificar:** no browser deve aparecer o **cadeado** junto ao endereço, sem avisos; clique nele → *A ligação é segura*. Se aparecer "A ligação não é privada", a CA não está instalada nesse posto ou o endereço usado não consta do certificado (repita o passo 3 com esse IP/nome). Com HTTPS ativo, o cookie de sessão só segue por ligação cifrada e o browser memoriza durante um ano que deve usar https (HSTS). Para voltar a HTTP, apague os dois ficheiros de `data\`: e, num posto que já tenha memorizado o HSTS, limpe-o no browser.

## Segurança e dados dos pacientes

O estado de tudo isto vê-se em *Configuração → Sistema → Segurança* (só administradores).

- **Cifra na base de dados** (`cifra.js`, AES-256-GCM): morada, n.º de utente, cartão de cidadão, n.º de beneficiário, observações e contacto de emergência da ficha; anamnese escrita e respostas; notas clínicas; notas e dados clínicos dos atos; exames periodontais; texto e assinaturas dos consentimentos; RX, fotografias e documentos anexos. Quem copie a base de dados sem a chave não lê nada disto.
- **O que fica em claro**, para se poder pesquisar, ordenar e faturar: nome, NIF, telemóvel, e-mail e data de nascimento; agenda e as notas das marcações; o sim/não das perguntas base da anamnese; dente e estado dos atos; mensagens enviadas; documentos fiscais. A proteção destes é a cifra do disco do fornecedor (ou o BitLocker, no computador da clínica) e as regras de acesso.
- **Regras por linha, RLS** (`rls.js`): ligadas em todas as tabelas. As leituras de um médico e da Área do paciente correm com um papel da base de dados que só vê os pacientes desse médico, ou da conta e dos dependentes. Outro utilizador da base de dados não vê nenhuma linha. O dono da base de dados vê sempre tudo: a palavra-passe do Neon continua a ser crítica.
- **Só pela rede da clínica ou VPN**: liga-se no ecrã, com a lista de endereços. Num alojamento conta o endereço público da clínica (peça IP fixo ao operador) ou o de saída da VPN. A Área do paciente, as ligações das mensagens e as tarefas agendadas ficam de fora. Não se grava uma lista que exclua quem a grava.
- **Dois passos**: cada pessoa liga na sua conta (ícone da chave) com uma aplicação de autenticação; há 8 códigos de recuperação. Um administrador desliga a de outra pessoa em *Utilizadores*.
- **Fecho por inatividade** (30 minutos de origem) e **registo de quem abriu cada ficha**, guardado dois anos.

Isto não substitui o que a lei pede à clínica: registo das atividades de tratamento, avaliação de impacto, contratos com os fornecedores (Vercel, Neon, e-mail e SMS) e a política de quem acede a quê.

## Alojar na Vercel + Neon

A aplicação corre também como uma função *serverless* da Vercel, com os dados num Postgres do [Neon](https://neon.tech). Nada fica guardado no disco da Vercel: com `DATABASE_URL` definida, a aplicação não usa a pasta `data/`. O computador da clínica deixa de ser preciso; os postos abrem o endereço `https://….vercel.app` (ou o domínio da clínica).

**1. Base de dados (Neon)**
1. Crie um projeto em https://console.neon.tech, na região **AWS Europe (Frankfurt), `eu-central-1`**: é a mesma onde a função vai correr (`fra1`), e cada ida à base de dados fica em 2 a 5 ms. Noutra região a aplicação funciona, mas cada ecrã demora várias vezes mais.
2. Em *Connect*, copie a ligação com **Connection pooling ligado** (o anfitrião tem `-pooler` no nome e a ligação acaba em `?sslmode=require`). É esse o valor de `DATABASE_URL`.
3. Não é preciso criar tabelas: o primeiro arranque cria tudo. A base tem de ser UTF8 (é o que o Neon cria); a collation escolhida não interessa: a aplicação ordena e compara o texto sempre da mesma maneira.

**2. Projeto (Vercel)**
1. *Add New… → Project*, importe o repositório.
2. **Root Directory:** `clinica-dentaria`. **Framework Preset:** *Other*. *Build Command*, *Output Directory* e *Install Command*: em branco (o `vercel.json` trata disso). A versão do Node (22) vem do `package.json`.
3. Em *Environment Variables* (ambiente *Production*):

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | a ligação *pooled* do Neon (passo anterior) |
   | `ADMIN_PASSWORD` | a palavra-passe do utilizador `admin` criado no primeiro arranque (mínimo 8 caracteres; aqui não há janela do servidor para a mostrar) |
   | `CRON_SECRET` | um segredo aleatório com 16 ou mais caracteres: a Vercel envia-o em cada tarefa agendada (`Authorization: Bearer …`) e a aplicação recusa as que não o trouxerem |
   | `SEGREDO_APP` | 32 ou mais caracteres aleatórios: a chave que cifra na base de dados os dados sensíveis dos pacientes e as palavras-passe de envio. **Guarde uma cópia fora da Vercel: sem ela os dados não se recuperam.** Sem a definir ficam em claro, e o painel do administrador avisa |

4. *Deploy*. Abra o endereço, entre com `admin` e a palavra-passe escolhida, e mude-a em *Conta*.

Para experimentar com dados de demonstração, acrescente a variável `DEMO` com o valor `1` e faça *Redeploy*: os dados entram no arranque seguinte, desde que a base ainda não tenha médicos, pacientes nem documentos (numa base já usada não entram). A faturação de exemplo (várias centenas de documentos) não cabe num só pedido e faz-se aos poucos: entre como administrador e deixe o **Início** aberto uns minutos: a linha «Dados de demonstração: a preparar a faturação de exemplo: 120 de 850 documentos» vai avançando sozinha e desaparece quando acabar (o cron diário também a continua). Não emita documentos antes de ela desaparecer: os de exemplo com data anterior já não entravam (a numeração segue a ordem das datas). Para começar a sério, apague a variável e crie uma base de dados nova no Neon.

**O que o `vercel.json` define:** todos os endereços vão para a função `api/index.js` (que também serve a interface de `public/`); região `fra1`; 30 s no máximo por pedido; o Postgres embutido fica de fora do pacote (a função usa cerca de 90 MB de memória, muito abaixo do que a Vercel dá); e duas tarefas agendadas por dia, de manhã (horas UTC): `/api/cron/diario` e `/api/cron/lembretes`.

**Limites a conhecer**
- **4,5 MB por pedido e por resposta** (limite da Vercel): um anexo maior do que isso não sobe, e uma cópia de segurança ou um SAF-T maiores do que isso não descem. No computador da clínica o limite dos anexos é 20 MB.
- **Tarefas agendadas:** no plano Hobby da Vercel cada uma corre no máximo uma vez por dia, a uma hora aproximada. As mensagens automáticas saem portanto uma vez por dia, de manhã (às 8h UTC): os lembretes de todas as consultas até ao fim do dia seguinte, e as faltas, aniversários, revisões e pós-consulta do dia. Preencha o «Endereço público da aplicação» em Configuração › E-mail e SMS para as mensagens levarem a ligação de resposta. No plano Pro pode pô-los de 10 em 10 minutos: no `vercel.json`, troque o `schedule` de `/api/cron/lembretes` por `*/10 * * * *`.
- **Primeira abertura lenta:** o Neon suspende a base de dados ao fim de alguns minutos sem uso (plano gratuito) e a Vercel desliga a função quando não há pedidos. O primeiro pedido depois de uma pausa espera que as duas acordem (1 a 2 segundos, por vezes mais); os seguintes são imediatos. Se a base não responder em 10 s (ligação) ou 20 s (instrução), o pedido termina com "Base de dados indisponível": basta repetir.
- **Várias instâncias:** a Vercel pode ter várias cópias da função a correr ao mesmo tempo. As operações que gravam fazem fila na base de dados (uma de cada vez, como no computador da clínica), por isso a numeração dos documentos não tem falhas nem repetições.
- **Fuso horário:** a aplicação trabalha sempre na hora de Lisboa, mesmo com o relógio da Vercel em UTC.
- **Acesso:** a aplicação fica na Internet. Use palavras-passe fortes para todos os utilizadores; o bloqueio por tentativas falhadas usa o endereço real de cada posto (`X-Forwarded-For`).

**Trazer os dados de uma instalação local**
- De uma versão antiga com SQLite: no computador da clínica, com o servidor parado, `DATABASE_URL="postgres://…" node scripts/migrar-sqlite.js data/clinica.db` copia todas as tabelas para o Neon e, com elas, a chave de assinatura das faturas, o logótipo e os anexos que estiverem na mesma pasta (a base de destino tem de estar por estrear; `--substituir` apaga o que lá houver).

Não fizemos um deploy real nem ligámos a um Neon real a partir deste repositório: o caminho foi testado com um servidor Postgres 16 local (com TLS e bases criadas com collations `C` e `en_US.UTF-8`) e com `scripts/simular-vercel.js`.

## Variáveis de ambiente

| Variável | Para quê | Por omissão |
|---|---|---|
| `PORT` | Porta do servidor (só no computador da clínica) | `3000` |
| `DATA_DIR` | Pasta de dados: base de dados embutida (`pg/`, com os anexos e a chave fiscal lá dentro) e cópias automáticas; não se usa com `DATABASE_URL` | `data/` ao lado da aplicação |
| `DATABASE_URL` | Ligação a um servidor Postgres (Neon). Com ela a aplicação não usa o Postgres embutido nem a pasta de dados | - (Postgres embutido) |
| `ADMIN_PASSWORD` | Palavra-passe do `admin` criado no primeiro arranque (sem ela é aleatória e tem de ser mudada no primeiro login) | aleatória |
| `DEMO` | `1`: o primeiro arranque (com a base de dados vazia) cria dados fictícios: 5 médicos, cerca de 250 pacientes com nomes inventados, sem NIF e com contactos que não existem, seis meses de agenda e de atos e três semanas de agenda futura, stocks, convenções com entidades fictícias, próteses, qualidade, funil comercial, mensagens e, num segundo passo, a faturação (várias centenas de documentos de preparação, sem validade fiscal, emitidos pelo núcleo fiscal; no computador da clínica o primeiro arranque leva uns 15 segundos, na Vercel faz-se aos lotes): e os utilizadores `rececao`, `ana`, `belarmino` e `assistente`. No computador da clínica a palavra-passe de cada um é o próprio login; na Vercel é a `ADMIN_PASSWORD` | - |
| `CRON_SECRET` | Segredo das tarefas agendadas `/api/cron/…` (Vercel) | - |
| `SEGREDO_APP` | Chave (32 ou mais caracteres aleatórios) que cifra os dados sensíveis (AES-256-GCM; ver *Segurança e dados dos pacientes*). No computador da clínica é opcional: sem ela a chave é criada em `data/segredo-app.key`. Num alojamento (Vercel) defina-a: sem ela os dados ficam em claro. Perdida a chave, os dados não se recuperam: guarde uma cópia à parte | (ficheiro local) |
| `SEGREDO_APP_ANTERIOR` | Só para trocar de chave: a que estava em `SEGREDO_APP`. Quando *Configuração → Segurança* disser que está tudo cifrado, apague-a | - |
| `REDE_PERMITIDA` | Fixa pelo alojamento a lista de endereços que podem usar a aplicação (separados por vírgulas, com CIDR); a do ecrã deixa de contar | - |
| `REDE_LIVRE` | `1`: suspende a restrição por rede. É a saída de emergência se a clínica ficar sem acesso; apague-a depois de corrigir a lista | - |
| `VERCEL` | Definida pela própria Vercel. Liga o comportamento "atrás de um proxy" (o mesmo de `TRUST_PROXY=1`) | - |
| `TRUST_PROXY` | `1`: a aplicação está atrás de um proxy de confiança: usa `X-Forwarded-For` (IP do posto), `X-Forwarded-Host` (verificação da origem) e `X-Forwarded-Proto` (cookie `Secure`) | - |
| `HTTPS_CERT`, `HTTPS_KEY` | Caminhos do certificado e da chave para HTTPS (em alternativa a `data/certificado.pem` e `data/chave.pem`) | - |
| `HTTP_REDIRECT_PORT` | Com HTTPS: porta onde quem escreve `http://` é mandado para `https://` | - |
| `REPETIDO_MS` | Janela (ms) em que um pedido de gravação repetido (duplo clique) é recusado; `0` desliga | `10000` |
| `DB_CONTAR` | `1` (diagnóstico): cada resposta leva o cabeçalho `X-DB-Queries` com o número de idas à base de dados | - |
| `TEST_DATABASE_URL`, `TEST_DATABASE_LOCALE` | Só para `npm run test:pg` (ver *Testes*) | - |

O teste de carga (`stress/ataque.js`) e a simulação da Vercel (`scripts/simular-vercel.js`) têm variáveis próprias, descritas no cabeçalho de cada ficheiro.

## Notas importantes

- **Faturação:** ver a secção *Faturação certificada* abaixo. Enquanto a AT não atribuir o número de certificado, os documentos emitidos pela aplicação **não têm validade fiscal** e as faturas oficiais continuam a ser emitidas num programa certificado. A aplicação não comunica com a AT por webservice: as séries registam-se à mão no Portal das Finanças e as faturas comunicam-se pelo ficheiro SAF-T mensal.
- **SMS:** as mensagens são preparadas e registadas no histórico; sem um fornecedor de SMS configurado, podem ser copiadas ou abertas no telemóvel (link `sms:`). A integração com um gateway (ex.: o seu fornecedor atual) pode ser adicionada em `server.js` → `prepararSms`.
- **Cópias de segurança:** em *Configuração → Cópia de segurança* descarrega um `.zip` com a base de dados (`clinica.sql`, os dados de todas as tabelas), os anexos (`anexos/`: RX, fotos, documentos) e a chave de assinatura das faturas (`fiscal/chave-privada.pem`). Quem tiver o `.zip` tem os dados dos pacientes e pode assinar documentos em nome da clínica: faça a cópia diariamente e guarde-a fora do computador, num local seguro (o administrador vê um aviso vermelho se a última cópia descarregada tiver mais de 7 dias). O servidor grava também uma cópia por dia em `data/copias/` e guarda as últimas 14, mas ficam no mesmo disco e não protegem de uma avaria; as cópias guardam-se 10 anos. Para restaurar: extraia o `.zip` (no Windows, botão direito → *Extrair tudo*), pare o servidor, apague a pasta `data/pg`, ponha em `data/` o `clinica.sql` e a pasta `anexos` do `.zip` e volte a iniciar (o arranque carrega o `clinica.sql` numa base de dados nova). Os dados sensíveis dos pacientes, os anexos e as palavras-passe de envio vão cifrados. Se a chave for o ficheiro `segredo-app.key`, vai no `.zip`: ponha-o também em `data/`. Se for a variável `SEGREDO_APP`, não vai: para repor defina a mesma variável, senão a aplicação não abre. As sessões abertas não vão na cópia. Da pasta `fiscal/` reponha só `chave-privada.pem`, e só se faltar: repor uma cópia antiga tem consequências na faturação (ver `docs/certificacao/guia.md`, ponto 10). Limite: o `.zip` não pode passar de 4 GB (nem 65535 ficheiros); acima disso, copie a pasta `data/` inteira com o servidor parado.
- **Rede e segurança:** num alojamento (`VERCEL` ou `DATABASE_URL`) o servidor SMTP e o URL da API de SMS não podem apontar para endereços de rede interna (loopback, redes privadas, link-local/metadados); a resposta do fornecedor de SMS nunca é mostrada, só o estado HTTP. O servidor aceita ligações da rede local (porta 3000). Não o exponha diretamente à Internet; para acesso remoto use uma VPN. Se a rede for partilhada com o Wi-Fi de convidados, ative o HTTPS (ver acima). Os dados de saúde são dados sensíveis (RGPD): mantenha o computador servidor protegido por palavra-passe e com o disco cifrado (BitLocker).
- **Migração de dados:** para trazer os pacientes de outro programa, exporte a lista para CSV (separado por `;`, `,` ou tabulação; UTF-8 ou Windows-1252) ou Excel `.xlsx` (1.ª folha), com os nomes das colunas na 1.ª linha, e use *Configuração → Sistema → Importar pacientes* (só o administrador). São três passos: Ficheiro → Colunas (a app sugere o campo de cada coluna e lembra-se das escolhas) → Ensaio e confirmar (mostra o que vai criar, o que já existe, os avisos e as linhas rejeitadas, sem gravar). Só a falta do nome rejeita uma linha; NIF, data, telefone ou e-mail que não se percebam ficam vazios, com aviso. Quem já existe (mesmo NIF, ou nome e data de nascimento, ou nome e telefone) é saltado ou, por opção, só lhe são preenchidos os campos vazios. Até 5 MB e 20 000 linhas de cada vez; o ficheiro não fica guardado. Fica um relatório em CSV e a última importação pode ser desfeita enquanto as fichas criadas não tiverem registos. Não se importam marcações, saldos nem documentos fiscais.

## Faturação certificada

**Estado: pronta a certificar, ainda não certificada.** A aplicação implementa os requisitos técnicos da certificação de programas de faturação pela AT (assinatura RSA encadeada por série, ATCUD, código QR, documentos imutáveis, exportação SAF-T (PT) 1.04_01, verificação de integridade; o que está parcial ou fora de âmbito consta da matriz de requisitos), mas **só passa a ser um programa certificado quando a AT lhe atribuir um número de certificado**. Até lá trabalha em modo de **preparação**: tudo funciona para se poder testar e mostrar à AT, e todos os documentos saem com a menção "Documento sem validade fiscal: programa em processo de certificação pela AT". Não os entregue a pacientes como faturas.

Depois de atribuído o número, o administrador regista as séries no Portal das Finanças, cola os códigos de validação e carrega em "Entrar em produção" (*Configuração › Faturação certificada*). Não há caminho de volta.

Documentação (`docs/certificacao/`):

- [Guia passo a passo](docs/certificacao/guia.md), para o dono ou administrador da clínica: testar, pedir a certificação, entrar em produção, rotina mensal do SAF-T, cópias de segurança, o que fazer se a emissão bloquear, perguntas para o contabilista.
- [Matriz de requisitos](docs/certificacao/requisitos.md): requisito legal → onde está implementado → teste automático → estado, com o que é parcial e o que ficou fora de âmbito (webservices da AT, IVA de caixa, recuperação de documentos, rotação de chave, assinatura qualificada de PDF).
- [Descrição técnica](docs/certificacao/descricao-tecnica.md): assinatura, cadeia, ATCUD e QR, integridade, cópias, acessos, chave privada.
- [Dicionário de dados](docs/certificacao/dicionario-dados.md), gerado do esquema por `node scripts/dicionario-dados.js` (um teste falha se ficar desatualizado).
- [Especificação](docs/spec-faturacao-certificada.md) e pesquisa legal em `docs/fiscal/`.

## Estrutura

```
clinica-dentaria/
├── server.js        API HTTP + regras de negócio (agenda, faturação, stocks, estatísticas…)
├── db.js            Esquema da base de dados, dados iniciais e utilitários
├── fiscal.js        Núcleo fiscal: séries, assinatura, ATCUD, texto do QR, anulação, integridade
├── cobranca.js      Cobrar a consulta: pagamento, oferta, adiantamento, consultas por cobrar
├── cheque.js        Cheque-dentista (PNPSO): estados, atos ligados, fatura à entidade pagadora, caducidade
├── comercial.js     Comercial (CRM): lista de seguimento, funil de contactos, histórico, campanhas, indicadores
├── impressao.js     HTML de impressão dos documentos (Original, 2.ª via, e-mail)
├── saft.js          Exportação e verificação do SAF-T (PT) 1.04_01
├── qr.js            Gerador de códigos QR (SVG)
├── comunicacao.js   Envio de e-mail (SMTP) e SMS
├── anamnese.js      Perguntas e respostas da anamnese configurável
├── perio.js         Periodontograma (exames e índices)
├── clinico.js       Registo clínico: modelos de nota, dados por especialidade, implantes, plano por fases, imagens (clinico-base.js: definições; clinico-doc.js: documento do implante)
├── anexos.js        Ficheiros do paciente (upload, download, apagar)
├── importar.js      Importação de pacientes a partir de CSV ou Excel (xlsx.js lê o .xlsx)
├── rececao.js       Receção: horas do percurso da consulta, sala de espera, lista de saída, "ontem ficou por fazer", tarefas da equipa
├── zip.js           Escritor ZIP mínimo (cópia de segurança)
├── cifra.js         Cifra dos dados sensíveis em repouso
├── rls.js           Regras por linha (RLS) da base de dados
├── seguranca.js     Rede da clínica/VPN, dois passos, registo de acessos, ecrã Segurança
├── db-worker.js     Ponte síncrona para o Postgres (PGlite embutido ou, com DATABASE_URL, um servidor Postgres)
├── api/index.js     Entrada na Vercel (a função serverless que recebe todos os pedidos)
├── vercel.json      Configuração da Vercel: rotas, região, duração, tarefas agendadas
├── iniciar.bat      Arranque no Windows
├── docs/            Especificações e documentação da certificação (docs/certificacao/)
├── scripts/         dicionario-dados.js (gera o dicionário de dados) · migrar-sqlite.js (dados de uma versão antiga → Postgres)
│                    · testar-pg.js (npm run test:pg) · simular-vercel.js · medir-queries.js
├── test/            Testes automáticos (npm test)
├── e2e/             Testes de usabilidade no browser (npm run e2e)
├── stress/          Teste de carga e ataques (npm run stress)
├── data/            Base de dados, anexos e pasta fiscal/ (criada automaticamente, fora do git)
└── public/          Interface (HTML/CSS/JS sem frameworks)
    ├── index.html
    ├── app.css · comercial.css
    └── js/  contas · core · agenda · pacientes · anamnese · dentes · odonto · anexos · perio · financeiro (documentos, recibos, conta corrente)
             · cobranca (janela "Cobrar" e adiantamentos) · cheques (cheque-dentista) · comercial (CRM) · modulos · listagens · csv · importar · rececao · config
             · fiscal (Configuração › Faturação certificada e Faturação › SAF-T) · main
```

## Créditos

- **Modelos dentários do odontograma:** imagens renderizadas a partir de [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), © The Database Center for Life Science, licença CC BY 4.0 (os ficheiros OBJ originais indicam CC BY-SA 2.1 JP). Ver `public/img/dentes/LICENCA.txt`.
- **Tipografia:** IBM Plex Sans e IBM Plex Mono (SIL Open Font License).
