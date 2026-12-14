# Gestão de Clínica de Medicina Dentária

Aplicação web completa para gerir uma clínica dentária: corre num computador da clínica (servidor) e é usada no browser de qualquer posto da rede local, incluindo tablets.

Só precisa do [Node.js](https://nodejs.org) 22.13 ou superior e de duas bibliotecas, instaladas com `npm install` (o `iniciar.bat` fá-lo no primeiro arranque): a base de dados é Postgres embutido ([PGlite](https://pglite.dev)), guardada na pasta `data/pg`.

## Instalar e iniciar

### Windows
1. Instale o Node.js LTS (versão 22 ou superior) a partir de https://nodejs.org.
2. Copie a pasta `clinica-dentaria` para o computador que vai funcionar como servidor (ex.: `C:\ClinicaDentaria`).
3. Faça duplo clique em **`iniciar.bat`**. O browser abre em `http://localhost:3000`.
4. Nos outros postos, abra o endereço que aparece na janela do servidor (ex.: `http://192.168.1.20:3000`).

### Linux / macOS
```bash
cd clinica-dentaria
npm install          # só da primeira vez
npm start            # ou: node server.js
```
Variáveis opcionais: `PORT=8080` (porta) e `DATA_DIR=/caminho` (pasta da base de dados).

### Primeiro acesso
No primeiro arranque a app cria o utilizador **`admin`** com uma **palavra-passe aleatória**, que aparece na janela do servidor e fica guardada em `data/PRIMEIRO-ACESSO.txt`. No primeiro login é obrigatório escolher uma palavra-passe nova (mínimo 8 caracteres); o ficheiro é apagado nesse momento. Depois, em *Configuração → Utilizadores*, crie as contas da equipa — cada pessoa define a sua palavra-passe no primeiro acesso.

Segurança: 5 tentativas falhadas no mesmo posto bloqueiam esse posto durante 10 minutos; 10 falhas na mesma conta a partir do mesmo posto bloqueiam essa conta nesse posto durante 15 minutos (os outros postos continuam a entrar com a palavra-passe certa); a partir de 3 falhas numa conta, vindas de qualquer posto, cada nova tentativa espera um pouco (no máximo 5 s). Um login certo limpa os contadores. As sessões expiram ao fim de 12 horas.

Atrás de um proxy (HTTPS ou outro), o proxy tem de passar o `Host` original ou o cabeçalho `X-Forwarded-Host`: os pedidos que alteram dados só são aceites se a origem (`Origin`) coincidir com esse anfitrião. Nesse caso todos os postos chegam ao servidor com o IP do proxy e 5 enganos de uma pessoa bloqueariam toda a gente: arranque com `TRUST_PROXY=1` e configure o proxy para acrescentar o IP do posto ao `X-Forwarded-For` (no nginx, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`); conta o último endereço desse cabeçalho. Sem proxy não ligue esta opção: qualquer posto poderia inventar o cabeçalho e fugir ao bloqueio.

Permissões: receção e assistentes veem todos os pacientes e toda a ficha clínica (notas, anamnese, ficheiros), por decisão da clínica — a receção precisa dessa informação para falar com o paciente e agendar. Cada **médico só vê os pacientes que lhe estão atribuídos** (lista, pesquisa Ctrl+K, ficha, consultas, documentos, relatórios); abrir outro paciente mostra "Este paciente não lhe está atribuído. Peça à receção para o atribuir." A agenda continua visível a todos. Um paciente pode estar atribuído a vários médicos ao mesmo tempo (com um motivo, p. ex. "Ortodontia"): só a receção e o administrador atribuem e retiram, no cabeçalho da ficha ("Atribuir…"), e fica no log. O médico assistente da ficha e o médico de uma marcação feita pela receção ficam atribuídos automaticamente; retirar uma atribuição não apaga nada, só tira o acesso. Ao atualizar, os pares médico/paciente que já existiam (ficha, marcações, tratamentos) são atribuídos uma única vez. Só o administrador apaga tratamentos já realizados e próteses, altera a configuração e gere utilizadores; tratamentos planeados e condições do odontograma podem ser apagados por qualquer perfil (correção do plano no dia a dia), ficando registado no log. Tratamentos faturados não se apagam (nota de crédito).

A base de dados nova começa **vazia** (só com a tabela de tratamentos/preços, estados, feriados, IVA e modelos de mensagem). Para experimentar com dados fictícios, arranque com `DEMO=1 node server.js` numa pasta de dados separada (`DATA_DIR=...`).

### Testes
`npm test` corre os testes automáticos (`node --test`, cada ficheiro de `test/` com a sua base de dados temporária): núcleo fiscal (assinatura, séries, ATCUD, QR, imutabilidade, integridade), impressão dos documentos, SAF-T (validado no XSD quando o `xmllint` está instalado, e no XSD 1.1 quando há `python3` com `xmlschema`), modo de produção de ponta a ponta, pedidos repetidos, cobrança da consulta e adiantamentos, recibos e saldos, agenda, permissões e atribuição de pacientes, login, cópia de segurança, importação, dicionário de dados e estrutura do cliente.
`npm run e2e` corre os testes de usabilidade no browser (precisa do Playwright instalado à parte); `npm run stress` corre o teste de carga e ataques contra um servidor temporário e termina com OK ou com a lista do que falhou.

## Módulos

| Módulo | Funcionalidades |
|---|---|
| **Início** | Consultas do dia (com o botão **Cobrar** nas que estão por cobrar), lista **Por cobrar**, que assinala os atos com a fatura em atraso, recebimentos, próteses em atraso, alertas de stock, aniversários, atalhos (Novo documento, Receber pagamento, Receber adiantamento, Novo orçamento) |
| **Agenda** | Vista diária por médico, semanal, por gabinete e lista; marcação com um clique; cores por estado; deteção de sobreposições (médico e gabinete), feriados e bloqueios; **bloqueios de agenda** (férias, congressos, ausências, clínica fechada); **pesquisa de vagas** (1 ou 2 médicos em simultâneo, manhã/tarde/noite, horas mín./máx., dias da semana, feriados); **lista de espera**; mensagem global; presença/falta rápida; lembretes SMS; impressão |
| **Pacientes** | Ficha completa (título, NIF validado, SNS, CC, nacionalidade, idioma, contacto de emergência, entidade/seguro, RGPD, consentimento SMS/e-mail), **foto**, **agregado familiar**, assiduidade (realizadas/faltas/desmarcadas), saldo/crédito/por realizar, registo de quem alterou e quando, pesquisa rápida global (Ctrl+K), exportação |
| **Consulta** | Ecrã próprio para cada marcação: odontograma com **todos os tratamentos visíveis** (lista por especialidade com pesquisa) e **atalhos** para os mais usados (definidos em Configuração ou aprendidos pelo uso); seleção de dentes e faces; **Necessário** fica registado no plano do paciente sem obrigar a marcação; **Feito nesta consulta** fica ligado à consulta; plano com "Feito" ou **"Agendar"** (cria a marcação já com duração e notas); previsto para a consulta; notas; estados; faturar o que foi feito |
| **Ficha clínica** | Resumo, **odontograma** interativo (dentição permanente e decídua, faces, condições: cárie, restauração, ausente, endodontia, coroa, implante, etc.), plano de tratamentos, anamnese com alertas (alergias, anticoagulantes…), notas clínicas, histórico de marcações, impressão da ficha |
| **Anamnese** (na ficha) | Perguntas definidas pelo administrador (*Configuração → Anamnese*): sim/não, texto ou escolha; as marcadas como alerta aparecem destacadas na ficha |
| **Periodontograma** (na ficha) | Exames periodontais com 6 locais por dente (profundidade de sondagem, recessão, hemorragia, placa, mobilidade, furca, dente ausente); índices calculados (% placa, % hemorragia, profundidade média, locais ≥ 4 mm) |
| **Anexos** (na ficha) | RX, fotografias, consentimentos e relatórios do paciente (categoria, dente, descrição), guardados em `data/anexos/` |
| **Cobrar** (na consulta, na agenda e no Início) | Uma janela por consulta: os atos feitos com o preço de tabela e o desconto da entidade, NIF, um ou vários meios de pagamento e troco. **Pagamento** total emite a fatura-recibo; parcial emite fatura e recibo e deixa o resto em dívida; sem pagamento emite a fatura. **Oferta** de um ato ou da consulta inteira, com motivo (fica só registada ou sai na fatura com 100 % de desconto, conforme a configuração). **Adiantamento**: dinheiro recebido antes do tratamento sai como fatura-recibo de adiantamento e é abatido na cobrança seguinte; se cobrir o ato inteiro, sai na mesma a fatura final, de total 0, com a referência ao adiantamento. **Atos registados na ficha fora de uma marcação** cobram-se na mesma janela, por paciente e dia. **Terceiros pagadores**: se a entidade do paciente tiver comparticipação, o paciente paga só a sua parte e a janela mostra as duas ("Paciente 30,00 € · Médis 70,00 €"); a parte da entidade fatura-se depois em Relatórios › A faturar a entidades. Uma consulta com atos não se conclui sem ser cobrada, oferecida ou, não tendo atos, fechada "sem cobrança" com motivo |
| **Faturação** | Documentos do SAF-T aplicáveis à clínica: **Fatura-Recibo (FR)**, **Fatura (FT)**, **Fatura Simplificada (FS**, até 100 € em serviços — art. 40.º CIVA), **Nota de Débito (ND)** e **Nota de Crédito (NC)** sempre com referência ao documento de origem, **Recibo (RG)** que liquida uma ou várias faturas, **Fatura Pró-forma (PF)** convertível em fatura-recibo; documentos assinados e encadeados, com ATCUD e código QR, imutáveis depois de emitidos (ver *Faturação certificada*); numeração por série; motivo de isenção de IVA; conta corrente e extrato; saldos; fecho de caixa; anulação com motivo (receção e administrador; o médico não anula nem emite notas de crédito); **Receber pagamento** liquida faturas em dívida, nunca acima do que devem. Os documentos imprimem-se a partir do HTML feito no servidor (Original e 2.ª via). **SAF-T (PT)** mensal ou anual em *Faturação › SAF-T* (só administradores): verificar, exportar, prazo do dia 5 e histórico das exportações. Enquanto a aplicação está em preparação, em modo de formação ou com a emissão bloqueada, uma faixa no topo avisa todos os utilizadores. Na lista de tratamentos do paciente cada linha tem a cor do seu estado — **necessário, orçamentado, feito por faturar, faturado por pagar, pago** — e os documentos emitem-se diretamente a partir da seleção |
| **Orçamentos** (em Faturação) | Criação a partir do plano de tratamento, impressão com espaço para assinatura, aceitar (gera/associa o plano), recusar, validade |
| **Próteses** | Trabalhos de laboratório com fases (pedido → enviado → prova → recebido → entregue), atrasos, guia para o laboratório |
| **Stocks** | Produtos, armazéns, entradas/saídas/ajustes/transferências, lotes e validades, alertas de stock mínimo/ideal e validade, quantidade a encomendar |
| **Relatórios → Listagens** | Agenda: marcações por médico, entidade, utilizador ou paciente; por confirmar; remarcações/desmarcações; faltas; ocupação da agenda; férias e ausências; lista de espera. Conta corrente: mapa de caixa (por meio de pagamento, utilizador, médico), movimentos globais, comissões (do médico que fez o ato, sobre o valor do ato, mesmo quando foi pago por adiantamento ou por uma entidade), produção, pendentes, atos por cobrar, ofertas e **a faturar a entidades** (escolhe-se a entidade e o período e emite-se uma só fatura em nome dela). Orçamentos: pendentes, aprovados, recusados, sem efeito. Tudo com subtotais, exportação para Excel (CSV) e impressão |
| **Relatórios → Estatísticas** | Marcações por estado e médico, taxa de faltas, faturação mensal, faturação e comissões por médico, recebimentos por método, tratamentos mais realizados, razões da 1.ª visita |
| **Comunicação** | **Envio real de SMS e e-mail**: confirmação automática ao criar a marcação, **lembretes automáticos** X horas antes da consulta, avisos manuais a partir da marcação ou da agenda, aniversários, faltas, revisões; envio de faturas e recibos por e-mail; modelos com assunto e variáveis; histórico com canal, estado e erro. E-mail por SMTP (Microsoft 365, Gmail, servidor próprio); SMS pela Twilio ou por qualquer fornecedor com API HTTP. Só envia a pacientes com consentimento na ficha |
| **Configuração** | Dados da empresa (NIF, capital social, CRC, ERS, IBAN, representante legal, região fiscal), **tabela de IVA** (taxas PT, Açores e Madeira, códigos ISE/RED/INT/NOR e motivos de isenção M01–M99, impressos nos documentos), dados da clínica e logótipo dos documentos (PNG até 300 KB), horário e dias da agenda, feriados (Páscoa, Sexta-feira Santa, Corpo de Deus e Carnaval calculados automaticamente), médicos (cor, comissão), tabela de tratamentos e preços, especialidades, gabinetes, estados das consultas, razões da 1.ª visita, entidades/seguros com desconto, laboratórios, armazéns, utilizadores e perfis, registo de atividade, cópia de segurança, **importação de pacientes (CSV)** |

## Ligação cifrada (HTTPS)

Por omissão o servidor fala HTTP simples: numa rede só da clínica, com cabo ou Wi-Fi próprio, isso chega. **Ative o HTTPS se a rede do servidor for partilhada com o Wi-Fi de convidados/pacientes** (quem lá estiver pode ler palavras-passe e dados clínicos que passam na rede) — ou sempre, como boa prática. A alternativa (ou complemento) é **separar o Wi-Fi de convidados no router** (rede de convidados / VLAN isolada da rede da clínica).

Passo a passo com o [mkcert](https://github.com/FiloSottile/mkcert) (cria uma "autoridade" local só da clínica), no computador servidor:

1. Descarregue `mkcert-…-windows-amd64.exe` da página de *releases* do mkcert, mude-lhe o nome para `mkcert.exe` e ponha-o na pasta da aplicação.
2. Numa linha de comandos nessa pasta: `mkcert -install` (cria a CA local e instala-a neste computador).
3. Crie o certificado para o IP e o nome do servidor (veja-os na janela do servidor, linha *Noutros postos*, e em *Definições → Sistema → Acerca de*):
   `mkcert -cert-file data\certificado.pem -key-file data\chave.pem 192.168.1.10 SERVIDOR localhost`
   (troque `192.168.1.10` e `SERVIDOR` pelos seus; o IP do servidor deve ser fixo — reserve-o no router.)
4. Reinicie o servidor (`iniciar.bat`): passa a mostrar `https://…`. Basta os dois ficheiros existirem em `data\`; em alternativa, indique outros caminhos nas variáveis `HTTPS_CERT` e `HTTPS_KEY`.
5. **Em cada posto**, instale a CA: `mkcert -CAROOT` mostra a pasta; copie o `rootCA.pem` dessa pasta (**nunca** o `rootCA-key.pem`, que fica só no servidor) para o posto, mude o nome para `rootCA.crt`, faça duplo clique → *Instalar certificado* → *Computador local* → *Colocar todos os certificados no seguinte arquivo* → *Autoridades de Certificação de Raiz Fidedignas*. Feche e volte a abrir o browser.
6. Nos postos, use o endereço `https://192.168.1.10:3000` (ou `https://SERVIDOR:3000`) e atualize os atalhos. Opcional: com `HTTP_REDIRECT_PORT=80`, quem escrever `http://SERVIDOR` é mandado para o endereço https.

**Verificar:** no browser deve aparecer o **cadeado** junto ao endereço, sem avisos; clique nele → *A ligação é segura*. Se aparecer "A ligação não é privada", a CA não está instalada nesse posto ou o endereço usado não consta do certificado (repita o passo 3 com esse IP/nome). Com HTTPS ativo, o cookie de sessão só segue por ligação cifrada e o browser memoriza durante um ano que deve usar https (HSTS). Para voltar a HTTP, apague os dois ficheiros de `data\` — e, num posto que já tenha memorizado o HSTS, limpe-o no browser.

## Notas importantes

- **Faturação:** ver a secção *Faturação certificada* abaixo. Enquanto a AT não atribuir o número de certificado, os documentos emitidos pela aplicação **não têm validade fiscal** e as faturas oficiais continuam a ser emitidas num programa certificado. A aplicação não comunica com a AT por webservice: as séries registam-se à mão no Portal das Finanças e as faturas comunicam-se pelo ficheiro SAF-T mensal.
- **SMS:** as mensagens são preparadas e registadas no histórico; sem um fornecedor de SMS configurado, podem ser copiadas ou abertas no telemóvel (link `sms:`). A integração com um gateway (ex.: o seu fornecedor atual) pode ser adicionada em `server.js` → `prepararSms`.
- **Cópias de segurança:** em *Configuração → Cópia de segurança* descarrega um `.zip` com a base de dados (`clinica.sql`, os dados de todas as tabelas), os anexos (`anexos/`: RX, fotos, documentos) e a chave de assinatura das faturas (`fiscal/chave-privada.pem`). Quem tiver o `.zip` tem os dados dos pacientes e pode assinar documentos em nome da clínica: faça a cópia diariamente e guarde-a fora do computador, num local seguro (o administrador vê um aviso vermelho se a última cópia descarregada tiver mais de 7 dias). O servidor grava também uma cópia por dia em `data/copias/` e guarda as últimas 14, mas ficam no mesmo disco e não protegem de uma avaria; as cópias guardam-se 10 anos. Para restaurar: extraia o `.zip` (no Windows, botão direito → *Extrair tudo*), pare o servidor, apague a pasta `data/pg`, ponha em `data/` o `clinica.sql` e a pasta `anexos` do `.zip` e volte a iniciar (o arranque carrega o `clinica.sql` numa base de dados nova). Da pasta `fiscal/` reponha só `chave-privada.pem`, e só se faltar: repor uma cópia antiga tem consequências na faturação (ver `docs/certificacao/guia.md`, ponto 10). Limite: o `.zip` não pode passar de 4 GB (nem 65535 ficheiros); acima disso, copie a pasta `data/` inteira com o servidor parado.
- **Rede e segurança:** o servidor aceita ligações da rede local (porta 3000). Não o exponha diretamente à Internet; para acesso remoto use uma VPN. Se a rede for partilhada com o Wi-Fi de convidados, ative o HTTPS (ver acima). Os dados de saúde são dados sensíveis (RGPD): mantenha o computador servidor protegido por palavra-passe e com o disco cifrado (BitLocker).
- **Migração de dados:** para importar pacientes de outro sistema, exporte-os para CSV (separador `;` ou `,`, 1.ª linha com os cabeçalhos) e use *Configuração → Importar pacientes*: associe cada coluna a um campo da ficha, faça uma simulação para ver os erros por linha e depois importe. Linhas de pacientes que já existem (mesmo n.º de processo ou NIF) são ignoradas.

## Faturação certificada

**Estado: pronta a certificar, ainda não certificada.** A aplicação implementa os requisitos técnicos da certificação de programas de faturação pela AT (assinatura RSA encadeada por série, ATCUD, código QR, documentos imutáveis, exportação SAF-T (PT) 1.04_01, verificação de integridade; o que está parcial ou fora de âmbito consta da matriz de requisitos), mas **só passa a ser um programa certificado quando a AT lhe atribuir um número de certificado**. Até lá trabalha em modo de **preparação**: tudo funciona para se poder testar e mostrar à AT, e todos os documentos saem com a menção "Documento sem validade fiscal — programa em processo de certificação pela AT". Não os entregue a pacientes como faturas.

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
├── impressao.js     HTML de impressão dos documentos (Original, 2.ª via, e-mail)
├── saft.js          Exportação e verificação do SAF-T (PT) 1.04_01
├── qr.js            Gerador de códigos QR (SVG)
├── comunicacao.js   Envio de e-mail (SMTP) e SMS
├── anamnese.js      Perguntas e respostas da anamnese configurável
├── perio.js         Periodontograma (exames e índices)
├── anexos.js        Ficheiros do paciente (upload, download, apagar)
├── importar.js      Importação de pacientes a partir de CSV
├── zip.js           Escritor ZIP mínimo (cópia de segurança)
├── db-worker.js     Ponte síncrona para o Postgres (PGlite embutido)
├── iniciar.bat      Arranque no Windows
├── docs/            Especificações e documentação da certificação (docs/certificacao/)
├── scripts/         dicionario-dados.js (gera o dicionário de dados)
├── test/            Testes automáticos (npm test)
├── e2e/             Testes de usabilidade no browser (npm run e2e)
├── stress/          Teste de carga e ataques (npm run stress)
├── data/            Base de dados, anexos e pasta fiscal/ (criada automaticamente, fora do git)
└── public/          Interface (HTML/CSS/JS sem frameworks)
    ├── index.html
    ├── app.css
    └── js/  contas · core · agenda · pacientes · anamnese · dentes · odonto · anexos · perio · financeiro (documentos, recibos, conta corrente)
             · cobranca (janela "Cobrar" e adiantamentos) · modulos · listagens · csv · importar · config
             · fiscal (Configuração › Faturação certificada e Faturação › SAF-T) · main
```

## Créditos

- **Modelos dentários do odontograma:** imagens renderizadas a partir de [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), © The Database Center for Life Science, licença CC BY 4.0 (os ficheiros OBJ originais indicam CC BY-SA 2.1 JP). Ver `public/img/dentes/LICENCA.txt`.
- **Tipografia:** IBM Plex Sans e IBM Plex Mono (SIL Open Font License).
