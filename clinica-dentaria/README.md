# Gestão de Clínica de Medicina Dentária

Aplicação web completa para gerir uma clínica dentária: corre num computador da clínica (servidor) e é usada no browser de qualquer posto da rede local, incluindo tablets.

**Sem dependências externas:** só precisa do [Node.js](https://nodejs.org) 22.13 ou superior. A base de dados (SQLite) é um único ficheiro em `data/clinica.db`.

## Instalar e iniciar

### Windows
1. Instale o Node.js LTS (versão 22 ou superior) a partir de https://nodejs.org.
2. Copie a pasta `clinica-dentaria` para o computador que vai funcionar como servidor (ex.: `C:\ClinicaDentaria`).
3. Faça duplo clique em **`iniciar.bat`**. O browser abre em `http://localhost:3000`.
4. Nos outros postos, abra o endereço que aparece na janela do servidor (ex.: `http://192.168.1.20:3000`).

### Linux / macOS
```bash
cd clinica-dentaria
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
`npm test` corre os testes automáticos da faturação, recibos, saldos e permissões (numa base de dados temporária).
`npm run e2e` corre os testes de usabilidade no browser (precisa do Playwright instalado à parte); `npm run stress` corre o teste de carga e ataques contra um servidor temporário e termina com OK ou com a lista do que falhou.

## Módulos

| Módulo | Funcionalidades |
|---|---|
| **Início** | Consultas do dia, recebimentos, próteses em atraso, alertas de stock, aniversários, atalhos |
| **Agenda** | Vista diária por médico, semanal, por gabinete e lista; marcação com um clique; cores por estado; deteção de sobreposições (médico e gabinete), feriados e bloqueios; **bloqueios de agenda** (férias, congressos, ausências, clínica fechada); **pesquisa de vagas** (1 ou 2 médicos em simultâneo, manhã/tarde/noite, horas mín./máx., dias da semana, feriados); **lista de espera**; mensagem global; presença/falta rápida; lembretes SMS; impressão |
| **Pacientes** | Ficha completa (título, NIF validado, SNS, CC, nacionalidade, idioma, contacto de emergência, entidade/seguro, RGPD, consentimento SMS/e-mail), **foto**, **agregado familiar**, assiduidade (realizadas/faltas/desmarcadas), saldo/crédito/por realizar, registo de quem alterou e quando, pesquisa rápida global (Ctrl+K), exportação |
| **Consulta** | Ecrã próprio para cada marcação: odontograma com **todos os tratamentos visíveis** (lista por especialidade com pesquisa) e **atalhos** para os mais usados (definidos em Configuração ou aprendidos pelo uso); seleção de dentes e faces; **Necessário** fica registado no plano do paciente sem obrigar a marcação; **Feito nesta consulta** fica ligado à consulta; plano com "Feito" ou **"Agendar"** (cria a marcação já com duração e notas); previsto para a consulta; notas; estados; faturar o que foi feito |
| **Ficha clínica** | Resumo, **odontograma** interativo (dentição permanente e decídua, faces, condições: cárie, restauração, ausente, endodontia, coroa, implante, etc.), plano de tratamentos, anamnese com alertas (alergias, anticoagulantes…), notas clínicas, histórico de marcações, impressão da ficha |
| **Anamnese** (na ficha) | Perguntas definidas pelo administrador (*Configuração → Anamnese*): sim/não, texto ou escolha; as marcadas como alerta aparecem destacadas na ficha |
| **Periodontograma** (na ficha) | Exames periodontais com 6 locais por dente (profundidade de sondagem, recessão, hemorragia, placa, mobilidade, furca, dente ausente); índices calculados (% placa, % hemorragia, profundidade média, locais ≥ 4 mm) |
| **Anexos** (na ficha) | RX, fotografias, consentimentos e relatórios do paciente (categoria, dente, descrição), guardados em `data/anexos/` |
| **Faturação** | Documentos do SAF-T aplicáveis à clínica: **Fatura-Recibo (FR)**, **Fatura (FT)**, **Fatura Simplificada (FS**, até 100 € em serviços — art. 40.º CIVA), **Nota de Débito (ND)** e **Nota de Crédito (NC)** sempre com referência ao documento de origem, **Recibo (RC)** que liquida uma ou várias faturas, **Fatura Pró-forma (PF)** convertível em fatura-recibo; numeração por série/ano; motivo de isenção de IVA; conta corrente e extrato; saldos; fecho de caixa; anulação com motivo. Na lista de tratamentos do paciente cada linha tem a cor do seu estado — **necessário, orçamentado, feito por faturar, faturado por pagar, pago** — e os documentos emitem-se diretamente a partir da seleção |
| **Orçamentos** (em Faturação) | Criação a partir do plano de tratamento, impressão com espaço para assinatura, aceitar (gera/associa o plano), recusar, validade |
| **Próteses** | Trabalhos de laboratório com fases (pedido → enviado → prova → recebido → entregue), atrasos, guia para o laboratório |
| **Stocks** | Produtos, armazéns, entradas/saídas/ajustes/transferências, lotes e validades, alertas de stock mínimo/ideal e validade, quantidade a encomendar |
| **Relatórios → Listagens** | Agenda: marcações por médico, entidade, utilizador ou paciente; por confirmar; remarcações/desmarcações; faltas; ocupação da agenda; férias e ausências; lista de espera. Conta corrente: mapa de caixa (por meio de pagamento, utilizador, médico), movimentos globais, comissões, produção, pendentes. Orçamentos: pendentes, aprovados, recusados, sem efeito. Tudo com subtotais, exportação para Excel (CSV) e impressão |
| **Relatórios → Estatísticas** | Marcações por estado e médico, taxa de faltas, faturação mensal, faturação e comissões por médico, recebimentos por método, tratamentos mais realizados, razões da 1.ª visita |
| **Comunicação** | **Envio real de SMS e e-mail**: confirmação automática ao criar a marcação, **lembretes automáticos** X horas antes da consulta, avisos manuais a partir da marcação ou da agenda, aniversários, faltas, revisões; envio de faturas e recibos por e-mail; modelos com assunto e variáveis; histórico com canal, estado e erro. E-mail por SMTP (Microsoft 365, Gmail, servidor próprio); SMS pela Twilio ou por qualquer fornecedor com API HTTP. Só envia a pacientes com consentimento na ficha |
| **Configuração** | Dados da empresa (NIF, capital social, CRC, ERS, IBAN, representante legal, região fiscal), **tabela de IVA** (taxas PT, Açores e Madeira, códigos ISE/RED/INT/NOR e motivos de isenção M01–M99, impressos nos documentos), dados da clínica, horário e dias da agenda, feriados (Páscoa, Sexta-feira Santa, Corpo de Deus e Carnaval calculados automaticamente), médicos (cor, comissão), tabela de tratamentos e preços, especialidades, gabinetes, estados das consultas, razões da 1.ª visita, entidades/seguros com desconto, laboratórios, armazéns, utilizadores e perfis, registo de atividade, cópia de segurança, **importação de pacientes (CSV)** |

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

- **Faturação certificada:** em Portugal, as faturas com validade fiscal têm de ser emitidas por software certificado pela AT (com assinatura/hash, QR code, ATCUD e exportação SAF-T). Esta aplicação **não é certificada**: os documentos levam essa indicação no rodapé. Use-a para gestão interna e controlo de conta corrente, e emita as faturas oficiais no seu programa certificado (ou integre um serviço de faturação certificado).
- **SAF-T (PT) e comunicação de documentos à AT:** só são válidos quando produzidos por software certificado (os documentos têm de ter assinatura digital/hash, ATCUD e séries comunicadas). Por isso esta aplicação **não gera SAF-T nem comunica faturas à AT** — fazê-lo a partir de um programa não certificado seria ilegal e induziria em erro. Se pretender, a aplicação pode ser integrada com um serviço de faturação certificado (via API), que trata da emissão legal, SAF-T e comunicação.
- **SMS:** as mensagens são preparadas e registadas no histórico; sem um fornecedor de SMS configurado, podem ser copiadas ou abertas no telemóvel (link `sms:`). A integração com um gateway (ex.: o seu fornecedor atual) pode ser adicionada em `server.js` → `prepararSms`.
- **Cópias de segurança:** em *Configuração → Cópia de segurança* descarrega um `.zip` com a base de dados (`clinica.db`) e os anexos (`anexos/`: RX, fotos, documentos). Faça-o diariamente e guarde fora do computador. Para restaurar: extraia o `.zip` (no Windows, botão direito → *Extrair tudo*), pare o servidor, substitua `data/clinica.db` e a pasta `data/anexos` pelos do `.zip` e volte a iniciar. Limite: o `.zip` não pode passar de 4 GB (nem 65535 ficheiros); acima disso, copie a pasta `data/` inteira com o servidor parado.
- **Rede e segurança:** o servidor aceita ligações da rede local (porta 3000). Não o exponha diretamente à Internet; para acesso remoto use uma VPN. Se a rede for partilhada com o Wi-Fi de convidados, ative o HTTPS (ver acima). Os dados de saúde são dados sensíveis (RGPD): mantenha o computador servidor protegido por palavra-passe e com o disco cifrado (BitLocker).
- **Migração de dados:** para importar pacientes de outro sistema, exporte-os para CSV (separador `;` ou `,`, 1.ª linha com os cabeçalhos) e use *Configuração → Importar pacientes*: associe cada coluna a um campo da ficha, faça uma simulação para ver os erros por linha e depois importe. Linhas de pacientes que já existem (mesmo n.º de processo ou NIF) são ignoradas.

## Estrutura

```
clinica-dentaria/
├── server.js        API HTTP + regras de negócio (agenda, faturação, stocks, estatísticas…)
├── db.js            Esquema da base de dados, dados iniciais e utilitários
├── comunicacao.js   Envio de e-mail (SMTP) e SMS
├── anamnese.js      Perguntas e respostas da anamnese configurável
├── perio.js         Periodontograma (exames e índices)
├── anexos.js        Ficheiros do paciente (upload, download, apagar)
├── importar.js      Importação de pacientes a partir de CSV
├── zip.js           Escritor ZIP mínimo (cópia de segurança)
├── iniciar.bat      Arranque no Windows
├── data/            Base de dados e anexos (criada automaticamente, fora do git)
└── public/          Interface (HTML/CSS/JS sem frameworks)
    ├── index.html
    ├── app.css
    └── js/  core · agenda · pacientes · odonto · dentes · anamnese · perio · anexos · financeiro · listagens · modulos · config · importar · main
```

## Créditos

- **Modelos dentários do odontograma:** imagens renderizadas a partir de [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), © The Database Center for Life Science, licença CC BY 4.0 (os ficheiros OBJ originais indicam CC BY-SA 2.1 JP). Ver `public/img/dentes/LICENCA.txt`.
- **Tipografia:** IBM Plex Sans e IBM Plex Mono (SIL Open Font License).
