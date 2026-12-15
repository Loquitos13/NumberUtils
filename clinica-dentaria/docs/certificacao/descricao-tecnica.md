# Descrição técnica da faturação certificada

Para o técnico da AT ou o auditor. Descreve como o programa numera, assina, guarda e protege os documentos. A ligação de cada requisito legal ao código e aos testes está em [requisitos.md](requisitos.md); a estrutura da base de dados em [dicionario-dados.md](dicionario-dados.md).

Os outros módulos da faturação são a impressão (`impressao.js`: o HTML de cada documento, feito no servidor a partir do que ficou gravado), o SAF-T (`saft.js`) e a cobrança da consulta e os adiantamentos (`cobranca.js`). Os testes de cada um estão em `test/impressao.test.js`, `test/saft.test.js` e `test/cobranca.test.js`, e [requisitos.md](requisitos.md) cita-os pelo nome.

## 1. Arquitetura

- Um único processo Node.js (versão 22.13 ou superior), com duas dependências (os drivers do Postgres): servidor HTTP (`server.js`), base de dados Postgres embutida no próprio processo (PGlite, `db.js` e `db-worker.js`), criptografia pelo módulo `node:crypto`.
- A interface é uma aplicação web servida pelo mesmo processo e usada no browser dos postos da rede local da clínica. O browser não assina nem numera nada: pede ao servidor.
- Dados numa pasta (`data/`, ou a indicada em `DATA_DIR`):

| Caminho | Conteúdo |
|---|---|
| `pg/` | Base de dados Postgres (PGlite), sem cifra, com chaves estrangeiras ativas |
| `fiscal/chave-privada.pem` | Chave privada RSA de assinatura (PKCS#8, PEM) |
| `fiscal/estado.json` | Último número de cada série, guardado fora da base de dados (secção 7) |
| `anexos/` | Ficheiros dos pacientes |

- Todo o código fiscal está em `fiscal.js`. O `server.js` chama `emitir`, `anular` e `api` (administração); não escreve diretamente nas colunas fiscais.

## 2. Ambientes: preparação e produção

A configuração `fiscal_ambiente` vale `preparacao` (por omissão) ou `producao`.

| | Preparação | Produção |
|---|---|---|
| Número de certificado | 0 | o atribuído pela AT (1 a 9999) |
| Séries | criadas pelo programa quando fazem falta: `P<ano>` (formação `F<ano>`), sem código de validação | criadas pelo administrador, com o código de validação da AT |
| ATCUD | `0` | `código-sequência`; a emissão é recusada se a série não tiver código |
| Campo R do QR | `0` | número de certificado |
| Impressão | menção "Documento sem validade fiscal — programa em processo de certificação pela AT" | menção de programa certificado |
| Assinatura, cadeia, imutabilidade, integridade | iguais nos dois ambientes | |

A passagem a produção (`POST /api/fiscal/producao`, função `entrarProducao`) só é aceite com: número de certificado maior que 0; NIF válido e nome do produtor; nome, NIF válido, morada, código postal `NNNN-NNN` e localidade da clínica; chave privada presente; séries de produção ativas e com código de validação para FT, FR, NC, RG e OR. Na mesma transação fecham-se todas as séries de preparação e regista-se o evento. Não existe função para voltar a preparação. Cada documento guarda o ambiente em que foi emitido (`documentos.ambiente`).

Os documentos anteriores a esta versão ficam com `legado = 1`: sem assinatura, só de leitura, fora da verificação de integridade e do SAF-T.

## 3. Ciclo de vida de um documento

Tipos (iguais aos códigos SAF-T): FT, FS, FR, NC, ND (SalesInvoices, assinados); OR, PF (WorkingDocuments, assinados); RG (Payments, não assinado).

**Rascunho.** Só os orçamentos têm rascunho, e vive noutra tabela (`orcamentos`, número "Rascunho N"). Os restantes documentos não existem antes de serem emitidos: o ecrã envia os dados e o servidor emite ou recusa.

**Emissão** (`fiscal.js`, `emitir`). Antes de gravar, o servidor valida:

- emissão não bloqueada por falha de integridade (secção 6);
- NC e ND: documento de origem existente, não anulado, do mesmo cliente; NC com motivo de uma lista (devolução, desconto posterior, rescisão, outro; "erro nos dados" é recusado, com a indicação de anular e emitir de novo) e valor até ao saldo por creditar do documento e de cada linha;
- data válida e não futura;
- cada linha: quantidade maior que 0, preço não negativo, desconto de 0 a 100 %; taxa 0 exige código de isenção `Mnn` e motivo de 6 a 60 caracteres; taxa maior que 0 não os pode ter;
- FS até 100 €; total maior que zero, exceto numa fatura em que todas as linhas são ofertas;
- FR e RG: a soma dos pagamentos é igual ao total;
- relógio do servidor não anterior ao último `SystemEntryDate` de qualquer série; se for, responde 409 e só emite com confirmação explícita do utilizador.

Depois, numa única transação da base de dados:

1. copia os dados do adquirente (nome, NIF, morada, código postal, localidade, país) para o documento. Sem NIF fica `999999990`;
2. escolhe a série ativa do tipo, do ambiente e do ano do documento (em produção, exige código de validação);
3. recusa data anterior à do último documento da série;
4. `seq = ultimo + 1`; número `TIPO IDENTIFICADOR/SEQ`;
5. assina (secção 4), exceto os recibos;
6. calcula o ATCUD e o texto do QR (secção 5);
7. grava o cabeçalho com o estado transitório `emissao`, grava as linhas e passa o estado a `emitido`;
8. atualiza na série `ultimo`, `ultimo_hash` e `ultimo_system_entry`;
9. grava os pagamentos.

Se algum passo falhar, a transação é desfeita e o número não é consumido. Depois do `COMMIT` atualiza-se `fiscal/estado.json`.

**Imutabilidade.** Cinco triggers da base de dados, criados em `db.js` (`triggersFiscais`) e recriados em cada arranque, abortam com `Documento emitido: não pode ser alterado nem apagado`:

- qualquer `UPDATE` a um documento emitido, exceto a passagem de `emitido` a `anulado` (com `estado_em`, `estado_por`, `estado_motivo`) e o aumento de `impressoes`;
- qualquer `DELETE` de um documento;
- qualquer `INSERT`, `UPDATE` ou `DELETE` de linhas de um documento emitido.

Os triggers atuam também sobre SQL executado por fora da aplicação. Quem tiver acesso de escrita ao ficheiro pode remover os triggers, mas não consegue refazer as assinaturas sem a chave privada: a alteração é apanhada pela verificação de integridade (secção 6). O CRUD genérico do servidor não abrange `documentos` nem `documento_linhas`.

**Dados mestres.** Depois de haver documentos, o NIF de um paciente só se preenche se estava vazio ou era 999999990, e a designação de um serviço usado em documentos não se altera nem se apaga (`dadosMestres`).

**Anulação** (`anular`). Exige motivo. É recusada se existir NC ou ND ativa sobre o documento, ou recibo ativo que o liquide, e nos legados. Grava `estado = 'anulado'`, a data e hora, o utilizador e o motivo; os pagamentos do documento passam a `anulado`. O número, a assinatura e as linhas ficam como estavam, e o documento continua na cadeia e no SAF-T (estado A).

**Impressão.** O HTML é gerado no servidor a partir do que está gravado, só para documentos emitidos; a primeira impressão sai como original e as seguintes como 2.ª via (`impressoes`).

## 4. Assinatura

- Algoritmo: RSA com chave de 1024 bits, SHA-1, PKCS#1 v1.5, resultado em Base64 (172 caracteres). No código: `crypto.sign('RSA-SHA1', Buffer.from(mensagem), chavePrivada).toString('base64')`.
- Mensagem (`mensagemAssinar`): `data;system_entry_date;numero;total;hash_anterior`
  - `data`: `AAAA-MM-DD`;
  - `system_entry_date`: `AAAA-MM-DDTHH:MM:SS`, hora local do servidor, sem zona;
  - `numero`: como impresso, por exemplo `FR 2027/15`;
  - `total`: total com impostos, 2 casas decimais, ponto decimal;
  - `hash_anterior`: assinatura do documento anterior da mesma série; vazio no primeiro (a mensagem termina em `;`).
- **Cadeia por série.** Uma série é um par (tipo de documento, identificador). O hash anterior lê-se de `series_fiscais.ultimo_hash` dentro da transação da emissão.
- Gravado em cada documento: `hash`, `hash_control` (versão da chave, hoje sempre `1`) e `system_entry_date`.
- Os recibos (RG) não são assinados: `hash` vazio.
- Na impressão usam-se o 1.º, 11.º, 21.º e 31.º caracteres da assinatura, os mesmos do campo Q do QR.

### Exemplo calculado pelo programa

Obtido executando `fiscal.js` numa base de dados temporária, em preparação, com duas faturas-recibo seguidas na série `FR P2026`. Cada instalação gera a sua chave, por isso as assinaturas de outra instalação são diferentes; estas verificam-se com a chave pública abaixo.

Chave pública do exemplo:

```
-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCwrvC5YRLqgV1oufEoseDGtp+Q
m4TZNUVCaqhvbfQtqbDChzH89wA1v6U1iMtIwp5H8RUuy9wV0BYH+7cZo+GthDag
o49eySZDLywxe28GKQUFKfqedT5gqljyLmMkkcRllsGvX5quKrOXU58UM5UeTzry
2kIy6uhRPJVtSl4cCwIDAQAB
-----END PUBLIC KEY-----
```

Primeiro documento da série (50,00 €):

```
mensagem:    2026-12-14;2026-12-14T19:55:01;FR P2026/1;50.00;
assinatura:  FWkfAWa96wqTP4HRyWVzbo0OWEagpmVwB3EfdFT42jxakyTYAy1JdyAde9VCafOBXmNkIbd/O3MOTi5FDs6VI9RKQcVmxxn7phGWAkonvAQqjMRuJ8z6A+OnQz/+2pUKdgsZgLTYGH7kpYI8ehgvk+dQcTcZKgWOu6xTEr4HDV4=
4 caracteres (posições 1, 11, 21, 31): FqbV
QR:          A:501234567*B:999999990*C:PT*D:FR*E:N*F:20261214*G:FR P2026/1*H:0*I1:PT*I2:50.00*N:0.00*O:50.00*Q:FqbV*R:0
```

Segundo documento (35,00 €); a mensagem acaba com a assinatura do primeiro:

```
mensagem:    2026-12-14;2026-12-14T19:55:01;FR P2026/2;35.00;FWkfAWa96wqTP4HRyWVzbo0OWEagpmVwB3EfdFT42jxakyTYAy1JdyAde9VCafOBXmNkIbd/O3MOTi5FDs6VI9RKQcVmxxn7phGWAkonvAQqjMRuJ8z6A+OnQz/+2pUKdgsZgLTYGH7kpYI8ehgvk+dQcTcZKgWOu6xTEr4HDV4=
assinatura:  SaPKse7oyfoEh7fQpXw4JRS9cuseRbPD91on69cRe1EVI685TdT9/uIVjFPlY0ADoGJQsdrgTRbmxxqIXyVdL7jUZWKQSLv15ApqWeiPXcqaW10LBJlkHKNnOPEpURNek40Kaf0Rs1qutiGDZQxfHc66iYexqdN2t/S7f4Xd08w=
4 caracteres: SoJP
QR:          A:501234567*B:999999990*C:PT*D:FR*E:N*F:20261214*G:FR P2026/2*H:0*I1:PT*I2:35.00*N:0.00*O:35.00*Q:SoJP*R:0
```

Para verificar por fora do programa, com a mensagem num ficheiro sem mudança de linha no fim:

```
base64 -d assinatura.b64 > assinatura.bin
openssl dgst -sha1 -verify chave-publica.txt -signature assinatura.bin mensagem.txt
```

O teste "emissão assinada" de `test/fiscal.test.js` faz esta verificação com o `node:crypto` e, quando existe, com o `openssl`.

## 5. ATCUD e código QR

**ATCUD** (`atcud`): `código de validação da série` + `-` + `seq`. O código de validação é o que a AT devolve ao comunicar a série; o administrador cola-o no registo da série. Regras do código: 8 ou mais caracteres de `BCDFGHJKLMNPQRSTVWXYZ23456789`; um código começado por `AA` (testes da AT) é recusado em produção. Depois do primeiro documento da série o código não se altera. Em preparação o ATCUD é `0`. Fica gravado em `documentos.atcud`.

**Texto do QR** (`stringQR`), segundo as Especificações Técnicas v1.1: pares `código:valor` unidos por `*`, pela ordem da tabela; campos opcionais sem valor são omitidos. Gera-se uma vez, na emissão, e fica em `documentos.qr`.

| Campo | Conteúdo | Origem |
|---|---|---|
| A | NIF do emitente | configuração `clinica_nif` |
| B | NIF do adquirente; `999999990` para consumidor final | `cliente_nif` |
| C | País do adquirente | `cliente_pais` (`PT`) |
| D | Tipo de documento | `tipo` |
| E | Estado no momento da criação | sempre `N` |
| F | Data, `AAAAMMDD` | `data` |
| G | Identificação única do documento | `numero` |
| H | ATCUD | `atcud` |
| I1 | Espaço fiscal (`PT`); `0` se o documento não indica taxas (recibos) | linhas |
| I2 | Base isenta | linhas com código `ISE` |
| I3, I4 | Base e IVA à taxa reduzida | linhas `RED` |
| I5, I6 | Base e IVA à taxa intermédia | linhas `INT` |
| I7, I8 | Base e IVA à taxa normal | linhas `NOR` |
| J1 a J8, K1 a K8 | O mesmo para os Açores e a Madeira | região da linha |
| N | Total de impostos (sempre presente) | `total_iva` |
| O | Total com impostos (sempre presente) | `total` |
| Q | 4 caracteres da assinatura; `0` nos recibos | `hash` |
| R | Número do certificado; `0` em preparação | configuração |
| S | Outras informações (até 65 caracteres) | não usado pelo programa |

Os campos L (não sujeito), M (imposto do selo) e P (retenções) não são gerados: o programa não emite documentos com esses valores.

Nos recibos (RG) usa-se `I1:0` e `Q:0`. As especificações dizem que Q é obrigatório mas não definem o valor para documentos sem assinatura: a confirmar com a AT.

**Imagem do QR** (`qr.js`, `qrSvg`): codificador próprio, modo byte, nível de correção M, versão mínima 9, saída SVG com margem de 4 módulos e lado mínimo de 30 mm. Os testes de `test/qr.test.js` comparam as matrizes dos exemplos oficiais com as de uma implementação independente.

## 6. Verificação de integridade e bloqueio

A função `verificar` percorre todas as séries e confere:

- a contagem de documentos, o primeiro e o último número batem com `num_inicial` e `ultimo` da série;
- não há saltos na sequência;
- o número de cada documento corresponde à série e à sequência;
- o total do documento é igual à soma das linhas;
- a assinatura de cada documento é válida com a chave pública, usando como hash anterior a assinatura do documento anterior (isto prova a cadeia);
- o último hash guardado na série é o do último documento;
- não há documentos não legados fora de uma série;
- a chave privada existe.

Corre no arranque do servidor em versão rápida (os últimos 50 documentos de cada série, mais as contagens) e completa quando o administrador a pede (`POST /api/fiscal/verificar`). Não corre no fecho do programa.

Se encontrar um problema: regista o evento `falha de integridade` em `fiscal_eventos`, guarda o resultado (`fiscal_integridade`) e põe `fiscal_bloqueio = 1`. Com o bloqueio ativo, `emitir` recusa todos os pedidos (HTTP 409) e o administrador vê o aviso. O bloqueio só sai quando o administrador regista um relato com pelo menos 20 caracteres (`relatar`), que fica em `fiscal_eventos` com o utilizador e a data. Os problemas existentes à data do relato ficam marcados como conhecidos e deixam de bloquear; um problema novo volta a bloquear.

## 7. Deteção da reposição de uma cópia de segurança

`fiscal/estado.json` guarda o último número de cada série. É escrito depois de cada `COMMIT` de emissão (escrita para ficheiro temporário e `rename`).

No arranque (`detetarReposicao`), se alguma série da base de dados tiver um `ultimo` inferior ao do ficheiro, ou não existir, foi reposta uma base de dados mais antiga. O programa, numa transação:

1. incrementa o contador `fiscal_reposicoes`;
2. regista o evento `reposição detetada`, com as séries e os números em causa;
3. fecha as séries ativas afetadas e cria séries novas do mesmo tipo com identificador `<anterior>.R1`, `.R2`…, sem código de validação. Em produção, estas séries só emitem depois de comunicadas à AT.

A cópia de segurança não leva o `estado.json` (secção 9), para que repor a pasta `fiscal/` da cópia não o substitua: o ficheiro que está no disco continua a ser o mais recente e a reposição é detetada. Limite: num computador novo, ou se a pasta `fiscal/` for apagada, não há `estado.json` com que comparar e a reposição não é detetada. O programa não regista de novo os documentos perdidos (séries de recuperação: fora de âmbito).

## 8. Controlo de acessos

- **Utilizadores.** Cada pessoa tem a sua conta (`users`). Perfis: `admin`, `rececao`, `assistente`, `medico`. O médico só vê os pacientes que lhe estão atribuídos. Um utilizador desativa-se, não se apaga, e o `id` (SourceID nos documentos) não é reutilizado. O último administrador ativo não pode ser despromovido nem desativado.
- **Funções fiscais.** Todos os endpoints `/api/fiscal/*` (configuração, séries, chave pública, produção, verificação, eventos, modo de formação), o registo de atividade e a cópia de segurança exigem o perfil `admin`. Emitir documentos está aberto a qualquer utilizador autenticado (o médico só nos pacientes que lhe estão atribuídos). Anular documentos e emitir notas de crédito ou de débito é só para a receção e o administrador: ao médico o servidor responde 403. Quem emitiu e quem anulou ficam gravados no documento (`user_id`, `estado_por`).
- **Palavras-passe.** Guardadas como derivação scrypt com sal aleatório; ninguém as consegue ler, incluindo o administrador. Mínimo de 8 caracteres. No primeiro arranque o `admin` recebe uma palavra-passe aleatória. Um utilizador novo, ou a quem o administrador repôs a palavra-passe, tem de escolher outra antes de fazer qualquer outra coisa (`trocar_pw`).
- **Sessões.** Token aleatório em cookie `HttpOnly`, `SameSite=Strict`; expira no servidor ao fim de 12 horas. Mudar ou repor a palavra-passe e desativar o utilizador terminam as sessões dele. Pedidos que alteram dados só são aceites em JSON e com `Origin` igual ao anfitrião (proteção CSRF).
- **Bloqueios de login.** 5 falhas no mesmo posto (IP) bloqueiam esse posto 10 minutos; 10 falhas na mesma conta a partir do mesmo posto bloqueiam essa conta nesse posto 15 minutos; a partir de 3 falhas numa conta, de qualquer posto, cada tentativa espera progressivamente (até 5 s). A resposta e o tempo de resposta são iguais para utilizador inexistente, palavra-passe errada e utilizador inativo.
- **Registos.** `logs` guarda as ações dos utilizadores (emitir, anular, cópia de segurança, modo de formação…); `fiscal_eventos` guarda os acontecimentos fiscais (chave, séries, produção, configuração, exportações, reposições, integridade).
- **Rede.** O servidor destina-se à rede local; HTTPS opcional (ver `README.md`).

Testes: `test/login.test.js`, `test/financeiro.test.js`, `test/fiscal.test.js` ("chave privada: ficheiro 0600…").

## 9. Cópias de segurança

O administrador descarrega um ZIP (`GET /api/backup`) com uma cópia coerente da base de dados (`VACUUM INTO`), a pasta `anexos/`, o logótipo (`logo.png`, se existir) e a chave privada da pasta `fiscal/`. O `estado.json` fica de fora (secção 7). Cada cópia fica no registo de atividade. Como leva a chave de assinatura em claro, o ecrã da cópia avisa que o ficheiro tem de ser guardado em local seguro.

Além da cópia a pedido, o servidor grava sozinho uma cópia por dia (o mesmo ZIP) em `DATA_DIR/copias/`, pasta com modo 0700 e ficheiros com modo 0600, e mantém as 14 mais recentes (`server.js` `copiaAutomatica`). Estas cópias ficam no mesmo disco e não substituem a guarda em local distinto: a data da última cópia descarregada fica em `config` (`backup_descarregado_em`) e, passados 7 dias, o administrador vê um aviso no topo. A guarda fora do computador por 10 anos continua a ser procedimento da clínica, descrito em [guia.md](guia.md).

Ao fechar de forma ordenada (SIGINT ou SIGTERM), o servidor repete a verificação de integridade antes de sair (`verificarAoFechar`); o resultado fica no estado fiscal e é o que o arranque seguinte encontra. Um fecho abrupto (corte de energia, `kill -9`) não passa por aqui: vale a verificação do arranque.

Reposição: com o servidor parado, apaga-se a pasta `pg/` e põem-se em `data/` o `clinica.sql` e a pasta `anexos/` da cópia (o arranque carrega o `clinica.sql` numa base de dados nova); da pasta `fiscal/` só se repõe `chave-privada.pem` se faltar (secção 7).

## 10. Chave privada

- Gerada no primeiro arranque (`crypto.generateKeyPairSync('rsa', { modulusLength: 1024 })`) e gravada em `DATA_DIR/fiscal/chave-privada.pem`, pasta com modo 0700 e ficheiro com modo 0600. Regista-se o evento `chave gerada`.
- Acede-lhe apenas o processo do servidor, em `fiscal.js`: é lida para memória e usada para assinar. Não é exportada pelo módulo nem devolvida por nenhum endpoint. O endpoint `GET /api/fiscal/chave-publica` devolve só a chave pública (PEM, `chave-publica.txt`), que é o ficheiro a juntar à Modelo 24.
- Se o ficheiro faltar e já existirem documentos assinados, o programa não gera outra chave (tornaria os documentos inverificáveis): a emissão é recusada e a verificação de integridade assinala a falta, até a chave ser reposta a partir de uma cópia.

Limitações:

- A chave está em claro no disco do computador servidor da clínica e segue nas cópias de segurança. A proteção é a do sistema operativo: conta do servidor, permissões do ficheiro (em Windows valem as da pasta) e cifra do disco. Quem administra esse computador consegue lê-la.
- Não há rotação de chave: `fiscal_chave_versao` e `HashControl` são sempre 1. Trocar de chave implica nova Modelo 24 e uma alteração ao programa.

## 11. Modo de formação

O administrador liga-o para a sua sessão (`POST /api/fiscal/formacao`); o estado vive em memória e termina no logout ou quando o servidor reinicia. Com o modo ligado, os documentos saem numa série de tipo F (`F<ano>` em preparação), com `documentos.formacao = 1`. Não geram pagamentos, não ficam ligados a tratamentos e ficam fora dos saldos, das estatísticas e do SAF-T. Um documento de formação só pode referir outro de formação. Em produção, a série de formação tem de existir e ter código de validação. A impressão leva a menção `Documento emitido para fins de Formação` e os dados do produtor no cabeçalho.

## 12. Limitações conhecidas

Lista completa em [requisitos.md](requisitos.md), secção 5. As que um auditor deve ter presentes:

- sem webservices da AT: séries e SAF-T são comunicados manualmente;
- sem recuperação de documentos (séries "M" e "D") e sem rotação de chave;
- cópias de segurança manuais; verificação de integridade no arranque e a pedido, não no fecho;
- recibos com `Q:0` no QR, a confirmar com a AT;
- sem regime de IVA de caixa.
