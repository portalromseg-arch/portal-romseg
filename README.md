# Portal ROMSEG – Gestão Integrada de SST

App que funciona **com ou sem internet**. Tudo o que é lançado fica guardado no aparelho e é enviado
para a planilha no Google Drive assim que a conexão volta.

```
docs/          → o app (telas, regras, modo offline) – publicado pelo GitHub Pages
apps-script/   → o "porteiro" no Google: login, perfis e gravação na planilha
```

## Instalação do servidor (uma vez, na conta portalromseg@gmail.com)

1. Acesse **script.google.com** › **Novo projeto**. Dê o nome *Portal ROMSEG – Servidor*.
2. Apague o conteúdo de `Código.gs` e cole o arquivo [`apps-script/Codigo.gs`](apps-script/Codigo.gs).
3. Salve. No alto, escolha a função **instalar** e clique em **Executar**. Autorize o acesso.
4. Abra **Registro de execução**: aparecem o usuário (`admin`) e a **senha provisória**.
   A planilha *Portal ROMSEG – Banco de dados* é criada no Drive.
5. **Implantar › Nova implantação** › tipo **App da Web**
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
6. Copie a URL que termina em `/exec` e cole em [`docs/config.js`](docs/config.js).

> Se o Chrome estiver com várias contas Google abertas, a autorização falha ("Não foi possível abrir o arquivo").
> Faça a implantação numa janela anônima, só com a conta portalromseg@gmail.com.
>
> Ao alterar o `Codigo.gs`, use **Implantar › Gerenciar implantações › Editar › Nova versão**
> para manter a mesma URL.

## Publicação do app (GitHub Pages)

Settings › Pages › *Build and deployment*: **Deploy from a branch**, branch **main**, pasta **/docs**.
Endereço: https://portalromseg-arch.github.io/portal-romseg/

## Acesso

- Cada pessoa entra com um **nome de usuário** (ex.: `romel`, `maria.silva`) e senha. O e-mail é opcional.
- Quem não tem acesso clica em **Cadastre-se** na tela de entrada. O pedido fica *aguardando aprovação*
  até o administrador aprovar (escolhendo o perfil) ou recusar, em **Usuários e perfis**.

## Perfis

| Perfil | Lançar | Editar | Excluir | Administração |
|---|---|---|---|---|
| Administrador | ✔ | tudo | ✔ | ✔ |
| Técnico | ✔ | o que lançou | – | – |
| Secretária | ✔ | o que lançou | – | – (a definir) |
| Cliente | dados mensais, auditoria comportamental, Olhar Seguro e extintores | dados mensais da própria empresa, as auditorias que lançou e a situação das ações | – | – |

As regras ficam em `PERM`, no início do `Codigo.gs`.

## Como funciona o offline

- Cada lançamento é gravado no aparelho e entra numa fila de envio.
- Ao reconectar (ou a cada 2 minutos), a fila é enviada e o aparelho baixa o que mudou no servidor.
- Se duas pessoas alterarem o mesmo registro, vale a versão do servidor e a outra fica guardada
  em **Sincronização › Conflitos** para conferência.
- O primeiro login em cada aparelho precisa de internet. A sessão vale 30 dias sem uso.

## RIO

- O número (001/2026, 002/2026…) é por empresa e por ano. Feito sem internet, o RIO fica como *Provisório*
  e recebe o número definitivo na sincronização – dois técnicos offline nunca geram o mesmo número.
- Fotos e assinaturas ficam guardadas no aparelho e vão para o Drive, organizadas em
  `Portal ROMSEG / Fotos e assinaturas / EMPRESA (cód.) / RIO 001-2026 / RIO 001-2026 - Foto 01.jpg`.
  Para reorganizar o que já existe, rode a função **organizarDrive** no editor do Apps Script.
- **Status**: *Em aberto* (começado e não salvo: rascunho no aparelho, `kv` `rasc:<id>`, com cópia sem fotos no servidor, módulo `riorasc`, que só quem começou e o administrador recebem), *Com ação em aberto* (salvo, com ação por concluir) e *Concluído*.
- As ações do plano de ação do RIO aparecem no **Plano de ação integrado** da empresa.
- O PDF é gerado no próprio aparelho (funciona sem internet). Cabeçalho (documento de referência e revisão)
  em **Configurações do RIO**.

## Mural e cronograma

- Ao entrar, todos veem o **mural**: avisos da semana, a própria agenda do dia (com botão para abrir a empresa),
  o cronograma da semana, documentos vencidos e a vencer em 60 dias de todas as empresas, e ações atrasadas.
  Documentos e treinamentos a vencer em até 60 dias ficam em **Próximos vencimentos**; o controle interno entra em *Precisa de atenção* a partir de 7 dias. A CIPA avisa com 90 dias (`DIAS_CIPA`).
- *Precisa de atenção* mostra a cada pessoa só o que depende dela (as próprias pendências, ações, visitas, tarefas e RIOs; para o administrador, também solicitações para alocar e aprovações; para a secretária, as turmas a providenciar; para os dois, o controle interno) e os **documentos vencidos** de todas as empresas, para toda a equipe (administrador, secretária e técnicas). O que é da empresa fica na página dela: quadros do topo e etiquetas nos módulos (CIPA, treinamentos, extintores, plano).
- O **cronograma** é montado só pelo administrador; a secretária consulta (técnica × manhã/tarde × segunda a sexta),
  com avisos gerais e *Copiar semana anterior*. A técnica não tem o menu Cronograma: vê a semana no mural, passa de uma semana para outra e confirma ali as próprias visitas.
- **Limpar cronograma** (Administração): marca como excluídos todos os lançamentos, ou só os não confirmados, depois de guardar uma cópia do banco em Backups (`limparCronograma`). Pode apagar também o histórico importado (`histVisitas`) e define a data em que a contagem recomeça (`visitas_inicio`).

## Controle de visitas e importação da planilha

- **Controle de visitas por empresa** (mural): periodicidade, técnica responsável, contrato ativo/suspenso, última e
  próxima visita, situação (em dia / atrasada) e visitas realizadas × meta em cada mês.
- **Administração › Importar planilha de visitas**: lê a programação de um mês (aba no formato semanal, ex.: DEZ) e as
  periodicidades + histórico de visitas da aba GERAL. Tudo passa por uma tela de conferência antes de gravar;
  o texto original da célula fica na observação da visita.

## Módulos

No computador, com uma empresa aberta, os módulos dela aparecem também no menu lateral, abaixo de Empresas (`subMenu`, `modAt`). *Auditorias de segurança* junta a auditoria comportamental e o Olhar Seguro, em abas (`cabAud`).

- [x] Base: login, perfis, escolha da empresa, sincronização, importação de empresas
- [x] Plano de ação integrado
- [x] Investigação de acidentes (RIO) – offline, com fotos, corpo humano, assinaturas, relatório e PDF
- [x] Processo da CIPA
- [x] Auditoria comportamental (`comportamental`) – lançada pela equipe e pelo cliente; desvios por categoria (A a F) alimentam os indicadores (`desvMes`); relatório de cada auditoria em PDF, com a assinatura do auditor (com o dedo ou a cadastrada; o cliente cadastra a dele a partir do servidor 26)
- [x] Extintores e hidrantes (`extintor`) – opcional por empresa: cadastro (`ext-…`), inspeção mensal pela equipe e pelo cliente (`exi-…`, um registro por pessoa e mês), avisos de recarga e teste, quadro na página da empresa quando há equipamento vencido e relatório do mês em PDF
- [x] Olhar Seguro, antes Patrulha (módulo `auditoria`) – ocorrências com até 1 foto (opcional), relatório em PDF e ações no plano integrado
- [x] Dados mensais para indicadores, lançados pelo cliente
- [x] Indicadores (relatório mensal em PDF)
- [x] Controle de validades – prazos por documento (Administração › Documentos e prazos), alerta 60 dias antes; cada documento aceita arquivos (PDF, Word, Excel, imagem, até 10 MB, servidor 22), guardados em `EMPRESA / Validades`
- [x] Mural de avisos e cronograma semanal das técnicas
- [x] Treinamentos

## Inspeções (check lists)

Módulo **Inspeções (check lists)** dentro de cada empresa. Modelos: *Check list de acompanhamento de SST em postos de combustíveis* (24 itens, 6 temas) , *Relatório de auditoria – GRO* (32 itens, 5 temas) e *Auditoria geral – Diagnóstico de SST* (109 itens, divididos por NR, com a referência normativa de cada item; tem a resposta Parcial, que exige o motivo e vale metade de um conforme). Cada tema tem o botão "Tema não se aplica".

- Cada pergunta: **Conforme / Não conforme / N/A**. Não conforme exige a descrição da NC.
- 1 anexo por pergunta: foto (reduzida automaticamente) ou PDF de até 500 KB.
- Funciona sem internet; anexos vão para o Drive em `Fotos e assinaturas / EMPRESA (cód.) / Inspeção AAAA-MM-DD`.
- **Assinaturas** na tela de resultado: quem acompanhou assina com o dedo (`assinAc`); quem inspecionou também (`assin`), só quando não tem assinatura cadastrada; a cadastrada fica guardada na inspeção quando a própria pessoa finaliza e sai no PDF de qualquer pessoa da equipe. Se o conteúdo mudar depois, a de quem acompanhou cai e precisa ser colhida de novo.
- **Resultado**: índice de conformidade = conformes ÷ (conformes + não conformes); N/A não entra na conta. Gráfico geral e por tema.
- **Finalizar e gerar PDF**: exige todas as perguntas respondidas. O relatório traz o gráfico e, logo abaixo de cada item não conforme, a descrição da NC com a foto.
- **Validade dos documentos** no início do check list: alerta se o controle de validades não estiver preenchido, se houver documento vencido, a vencer em 60 dias ou sem registro. O relatório traz a tabela com emissão e vencimento só dos documentos que a empresa possui (os marcados "não se aplica" ficam fora). Ao finalizar, as datas daquele dia ficam gravadas na inspeção.
- Novos modelos de check list: copiar o bloco `posto` em `CHECKLISTS` (app.js).

Requer o Código.gs versão 4 (aceita anexos em PDF e o módulo `inspecao`).

## Processo da CIPA (NR-5)

Módulo **Processo da CIPA** dentro de cada empresa, em 9 etapas:
1. Dados da gestão – dimensionamento calculado pelo Quadro I (nº de empregados × grau de risco), editável e com confirmação; comissão eleitoral; prazos da NR-5 a partir do fim do mandato. No fim da etapa, a **Constituição da comissão eleitoral (PDF)**: modelo único (`comEl`); assinam o presidente e o vice da CIPA em exercício ou, na primeira CIPA, o representante da empresa.
2. Edital de convocação (PDF no modelo Romseg), com alertas de prazo.
3. Inscrição dos candidatos com foto; relação de inscritos e cartaz dos candidatos (PDF).
4. Eleição por **urna eletrônica no próprio portal**: a mesa (técnico) libera um voto por vez, o eleitor toca na foto do candidato e confirma. Funciona sem internet e em mais de um aparelho. A urna só abre depois do fim das inscrições e no dia da eleição (`travaVoto`); a empresa cujo nome começa com "Empresa Teste" mostra a mesma mensagem, mas deixa continuar, para simulações (`ehTeste`). O portal não registra o nome de quem votou: cada empregado assina a lista em papel da empresa antes do voto. A quantidade de votos sobe na hora (quórum); em quem votaram fica só no aparelho e sobe ao encerrar a urna (sigilo).
5. Apuração automática: quórum de 50% (prorrogação com mínimo de 1/3), classificação de efetivos e suplentes, desempate pelo maior tempo de serviço; ata de eleição e lista de votação (PDF).
6. Treinamento (antes da posse): período conferido e sugerido pelo cronograma (depois da eleição e antes da posse), representantes indicados pelo empregador, carga horária pelo grau de risco, conteúdo da NR-5, lista de presença no modelo da Romseg (uma folha por dia, só com os nomes) e certificados (PDF). O botão "Treinamento concluído" lança os participantes marcados no controle de validades e na matriz: o processo da CIPA entra como evento calculado (`eventosCipa`), sem criar outro registro, por isso funciona também para os técnicos. As horas (pessoas × carga horária, no mês do término) somam no relatório de indicadores (`horasPortal`), junto com as das turmas com presenças confirmadas a partir de dez/2026.
7. Posse: presidente, vice, secretário(a), calendário de 12 reuniões; ata de posse (PDF). A posse renova a validade da CIPA no Controle de validades (`posseCipa`): vale a partir do dia da posse, até o fim do mandato.
8. Comunicado de garantia de emprego à empresa (PDF), assinado por Romel Dias (`ASSINA_ESTAB`); a equipe recebe a imagem da assinatura só para este documento (`assinaturaComunicado`, servidor 20), e cada uso fica no log.
9. Reuniões: ata (pauta, assuntos, deliberações que entram no Plano de ação integrado), presença (com efetivo ou suplente, presidente e vice) e controle de frequência com alerta de faltas; ata + lista de presença (PDF). No início da etapa, o **cartaz com o calendário das reuniões (PDF)**, com as datas do calendário da posse.

O mural mostra prazos do processo eleitoral, reuniões sem ata e mandatos terminando.

### Estabilidade (garantia provisória de emprego)

- A tela da CIPA lista os empregados com estabilidade e até quando: eleitos (efetivos e suplentes), do registro da candidatura até 1 ano após o fim do mandato; inscritos em eleição ainda não apurada, até a eleição.
- O fim do mandato é contado da data da posse (1 ano). Sem a data da posse, o prazo final não é calculado.
- **Comunicado de garantia de emprego (PDF)**: documento para a empresa cliente com a relação de empregados, o amparo legal e as orientações.

## Visual

- Cores, fontes (Kanit e Public Sans, na pasta `docs/fontes`) e ícones ficam em `docs/estilo.css`. Ícone: `<em class="i i-nome"></em>`.
- Cor de cada técnica no cronograma: `ORDEM_TEC` e `CORES_EXTRA`, em `app.js`. Antecedência do alerta de validades: `DIAS_AVISO`.

## Acesso do cliente (perfil Cliente)

- É o técnico de segurança da própria empresa cliente (não é da Romseg). Em **Usuários e perfis**, escolha o perfil *Cliente* e a(s) empresa(s) que a pessoa acessa.
- O cliente só recebe do servidor os dados da empresa dele dos módulos `indicador`, `comportamental`, `extintor` e `auditoria` (patrulha: as finalizadas pela Romseg e as da própria empresa), e os nomes dos técnicos da própria empresa e da Romseg, para escolher o responsável; a regra está no `Codigo.gs` (`sincronizar`, `salvarRegistro_`, `midias`).
- Um registro por empresa e mês (`ind-<empresa>-<AAAA-MM>`): acidentes com e sem afastamento, dias perdidos, incidentes, conformes e não conformes, horas de treinamento, custo dos EPIs (opcional) e horas trabalhadas. Os desvios vêm das auditorias comportamentais do mês; mês sem auditoria usa o que foi digitado no modelo antigo, se houver. Acidentes, dias perdidos e incidentes pedem também a área (`areas`), que saem no relatório embaixo do gráfico de cada ocorrência (os incidentes, embaixo da pirâmide).

## Cronograma de serviços

Calendário mensal (`servico`, empresa `*`) com empresa, serviço e equipe (`equipe`: usuário `u`, instrutor `i` ou nome de fora `n`). O administrador monta; quem está escalado confirma pelo mural; o portal avisa se a pessoa já tem compromisso nos dois cronogramas. Ao alocar uma solicitação, o administrador escolhe visita técnica (`visita`), serviços (`servico`) ou os dois.

## Cadastro de empresas

Em **Empresas › + Nova empresa** e **Editar cadastro** (só administrador). *Ocultar empresa* tira das buscas e dos avisos sem apagar nada.

- Tipo de atendimento (`tipoCliente`): Consultoria (diária a bimestral), GRO (trimestral ou semestral) ou Serviço pontual (sem visita periódica).
- **Ver todas as empresas**: tabela com filtros por tipo, frequência e serviço realizado; o administrador ajusta tipo e frequência na linha ou em lote (`salvarAtendimentos`).
- Contratos: só o administrador anexa, abre e retira (`contratos`, `anexarContrato`, `baixarContrato`, `retirarContrato`). Ficam em Portal ROMSEG › Contratos dos clientes e não entram na sincronização.

## Relatório mensal de indicadores

Em **Empresa › Indicadores › Relatório mensal**, só para administradores. Mesma diagramação do relatório mensal do Portal SMS: pirâmide, número de acidentes com e sem afastamento (CAF e SAF), dias perdidos e trajeto, todos em número absoluto, desvios, inspeções, capacitação com a lista de treinamentos do mês e investimento em EPI.

- Os números de acidentes e incidentes vêm dos dados mensais, não do RIO. Ao abrir o mês, os RIOs com ocorrência naquele mês aparecem num aviso e já entram, com a área, nos campos em branco (`riosMes`); a pessoa acrescenta o que não tem RIO. O cliente recebe do servidor só número, data, tipo e área (`cfg.rios`, servidor 27).
- Lista de treinamentos do mês: os do portal (turmas com presença confirmada e os anteriores ao portal) somados aos que a empresa informa no lançamento mensal (`treinos`). Cada um aceita uma foto, que sai na tabela de treinamentos do relatório, e um arquivo, que fica só guardado no portal (servidor 26). No Drive, os dois ficam em `EMPRESA (cód.) / Treinamentos informados`; a foto vai para lá ao salvar o mês (`organizarMidiasTreino_`, servidor 28).
- A página de EPI só sai se a empresa informou o custo em pelo menos um mês do ano.

- Não há mais taxa por milhão de horas (NBR 14280): os gráficos mostram a quantidade por mês e o total do ano. Fatal, com afastamento e sem afastamento ficam na mesma página, em quadros separados; o de fatal só sai se houver algum no ano, e fatal não entra no CAF. Acidente de trajeto tem campo próprio.
- Sem limites nem metas. Cores dos gráficos: vermelho para o negativo, verde para o positivo.

## Assinatura

- **Regra**: só o dono coloca a própria assinatura, com o próprio acesso. Ela fica guardada no documento (`assin`; nos documentos da CIPA, `assDoc`) e sai no PDF gerado por qualquer pessoa da equipe. Gerar o PDF de novo nunca coloca assinatura. Se outra pessoa mudar o conteúdo, a assinatura cai.
- Cada pessoa da equipe cadastra a própria em **seu nome › Minha assinatura**. A imagem fica no Drive (`Assinaturas dos usuários`), nunca neste repositório, e o servidor só a entrega ao dono, salvo nos certificados e no comunicado de garantia de emprego.
- Sai nos documentos em que o nome de quem assina é igual ao nome do usuário que está gerando.

Requer o Código.gs versão 18.

## Limpeza dos lançamentos de teste

No editor do Apps Script, execute **limparLancamentosDeTeste**. Mantém usuários, assinaturas, empresas, cronograma, controle interno e configurações; apaga os demais lançamentos. Antes, guarda a planilha e as fotos em `Portal ROMSEG / Backup antes da limpeza …`. Cada aparelho apaga a cópia local na sincronização seguinte.

## Controle interno da Romseg

Validades da própria Romseg (módulo `interno`): ASOs da equipe, equipamentos de medição, contratos e treinamentos. Só Administrador e Secretária recebem esses dados do servidor (`PERM.interno`). Alerta 60 dias antes no mural; **Renovar** guarda a data anterior no histórico. A limpeza dos testes não apaga este módulo.

## Pendências do cliente

Aviso no topo da tela da empresa com o que ficou começado e não terminado. O portal detecta inspeções e auditorias não finalizadas, RIOs com ações em aberto, CIPA atrasada ou parada e visitas sem confirmação; a técnica registra o resto ao confirmar a visita ("Ficou algo pendente?") ou na tela da empresa. Sem prazo, a pendência fica em destaque após 15 dias parada (`DIAS_PARADA`). Qualquer técnico conclui a de outro (o servidor grava quem e quando); a secretária não recebe esses dados (`PERM.pend`): no mural dela aparecem só as ações em que ela é a responsável ("Suas ações nos clientes").

## Solicitações para o cronograma

Em **Cronograma › Solicitações** ou na tela da empresa (as técnicas, só na tela da empresa), a equipe pede visita, treinamento, levantamento de PGR ou medições, com data e horário sugeridos. Só o administrador aloca (cria a visita no cronograma) ou recusa com motivo; quem pediu acompanha no mural. Se a visita alocada for excluída do cronograma, a solicitação volta para a fila.

## Processos por etapas (PGR)

Menu **Processos** (no código, módulo `tarefa`; administrador, técnicos e secretária; `PERM.tar`). O administrador cria o processo e escolhe, em cada etapa, **a pessoa** responsável, de qualquer perfil (`etapas[k].resp`); só ele troca o responsável, cancela, reabre e exclui. Quem conclui a etapa é o responsável dela ou o administrador (regra em `salvarTarefa_`, servidor 29); os demais acrescentam observações e anexos. O mural avisa só o responsável da etapa atual. O prazo de cada etapa conta a partir do fim da anterior; trocar o responsável ou o prazo fica registrado nas observações. Processo é o trabalho por etapas; pendência é só o que travou ou falta resolver em uma etapa.

- **PGR**: tipo padrão, com etapas fixas (`MODELOS_TAR`, `TAREFAS`): solicitação de visita (só o administrador; conclui sozinha quando a visita entra no cronograma, pela solicitação com `dados.tarefa`), visita técnica em campo, formulário do cliente, questionário psicossocial, elaboração e aprovação.
- **Outros tipos** (`tiposProc`, só o administrador): nome e de 1 a 20 etapas, com prazo e responsável sugeridos. Ficam em registros com `k: 'modelo'`, empresa `*`; cada processo guarda uma cópia (`dados.modelo`), então mudar o tipo não altera os já criados. Concluir a última etapa encerra o processo.

- **Check list de campo** (`pgrcampo`): uma ficha por setor/função, assinada com o dedo pelo técnico que a fez (`assin`; se outra pessoa alterar a ficha, a assinatura cai). Agentes físicos, químicos, biológicos, ergonômicos, psicossociais e de acidente (`AG_PGR`), escritos pelo técnico na visita, cada um com fonte, medidas de controle, 1 foto, tempo de exposição e necessidade de medição. Funciona sem internet e gera PDF no modelo da Romseg.
- **Elaboração**: o técnico informa as datas de início e término.
- **Avisos no mural**: formulário recebido do cliente (também para a secretária e os administradores, até cada um abrir as respostas), questionário aguardando o ok, documento para aprovar, pendência em nome da pessoa e prazos da etapa dela.
- **Link do cliente** (`formulario.html#código`): sem senha, vale só para uma tarefa e para de funcionar quando ela é encerrada ou quando se gera outro link. Depois de enviado, o link não mostra mais os dados. O rascunho fica no servidor, nada no aparelho do cliente.
- **Questionário psicossocial**: por enquanto, o técnico informa o link do questionário e o cliente avisa quando todos responderem; a etapa só conclui com o ok da secretária ou do administrador.

## Treinamentos

Módulo `treinamento` (`PERM.trei`): administrador e secretária lançam, técnicos consultam, clientes não recebem. Tipos de registro em `dados.k`: `turma`, `hist` (feito antes do portal), `cfg` (acompanhamento da empresa), `curso` e `instrutor` (empresa `*`).

- **Dois módulos**: *Treinamentos* (menu, só administrador e secretária) tem turmas, cursos, instrutores e os vencimentos por empresa; *Treinamentos da empresa*, dentro de cada empresa, tem só a matriz e as validades dela.
- **CIPA na matriz**: obrigatória só para os cipistas atuais (`cipistasDe`), que vêm do processo da CIPA ou, se a eleição foi feita antes do portal, da lista informada em Processo da CIPA › *Listar cipistas atuais* (registro `cipistas-<empresa>`, módulo `cipa`). Não se marca à mão nem por cargo. Quem não é cipista e tem treinamento antigo aparece como "Não é cipista", sem contar nem avisar. Os eleitos da lista entram também na estabilidade.
- **Relatórios** (`trRelat`, só administrador e secretária): treinamentos realizados, com filtro de período, treinamento, instrutor e empresa, organizados por data, mês, treinamento, instrutor ou empresa, em PDF. Entram as turmas com presença confirmada e o treinamento da CIPA concluído; os lançados sem turma, só se marcar.
- **Fluxo da turma**: proposta aprovada, data e instrutor, lista de participantes, lista de presença, confirmação das presenças e certificados. O mural mostra a próxima providência (`acaoTr`). A confirmação da data gera uma solicitação para o administrador alocar no cronograma.
- **Certificado**: modelo único desenhado em `geraCert`, frente e verso por participante, usado nas turmas (`pdfCert`) e na CIPA (`certCipa`). Letras em `fontes/*.ttf`. A assinatura do instrutor é buscada no servidor a cada emissão (`assinaturaInstrutor`), só para administrador e secretária, só para turma com data confirmada, sem ficar guardada no aparelho; cada uso vai para o log. Instrutor com usuário no portal usa a assinatura que ele mesmo cadastrou; os demais, a cadastrada em Instrutores. Dados do instrutor ficam só no banco, nunca no repositório.
- **Validade**: por funcionário ou pela última data de cada curso, escolhida por empresa. Só entram os presentes confirmados. Alerta com `DIAS_AVISO` dias.
- **Reimpressão**: a turma guarda uma cópia do texto, conteúdo e instrutor emitidos (`snap`); reimprimir sai igual mesmo que o cadastro mude.
- **Lista assinada e protocolo de entrega**: arquivos da turma (`anexos`), guardados no Drive. A turma só fica concluída com a lista assinada anexada. O protocolo (`pdfProt`) traz o mini relatório do curso e a ciência do recebimento.
- **Lista de funcionários** (módulo `funcionarios`): pedida **todo mês, dentro de cada mês** dos Dados mensais, a partir de dez/2026 (`FUN_INI`). A empresa baixa a planilha com a última lista (matrícula, nome e função), corrige e importa. O portal compara com a lista atual pela matrícula, mostra quem sai, quem entra e o que mudou, e só grava depois da confirmação. A lista atual fica em `funcionarios-<empresa>-<parte>` e o que mudou no mês em `funmes-<empresa>-<AAAA-MM>` (servidor 28). Não aceita lista de mês anterior à última enviada. Quem está na lista entra sozinho na matriz, com a função dela; quem estava na lista e saiu dela passa sozinho para **Desligados**, no fim da matriz (`desligados`), com o mês da saída e o histórico, sem contar nos números nem gerar aviso, e volta se voltar à lista (`saiuL`); quem está só na matriz e nunca esteve na lista aparece em "Conferir". O casamento com a matriz é pelo nome.
- **Matriz** (`matriz` e `pessoas`): obrigatórios para todos, por cargo ou por pessoa. Importa e exporta planilha com a data de cada treinamento. Cursos com validade em branco pedem definição; 0 significa que não vence.

## Segurança dos dados

- **Onde ficam**: planilha e pastas no Drive da conta do portal; uma cópia de trabalho em cada aparelho conectado (sem criptografia própria: exija bloqueio de tela). Este repositório é público e nunca deve ter dados de clientes, documentos pessoais ou assinaturas.
- **Senhas**: 8 ou mais caracteres, com letras e números (`senhaFraca_`). Cinco erros bloqueiam o usuário por 15 minutos. Trocar a senha encerra os outros acessos.
- **Acessos**: expiram após 30 dias sem uso. Sair apaga a cópia do aparelho, exceto se houver algo não enviado ou eleição da CIPA aberta. Em **Usuários**, "Desconectar e limpar aparelhos" apaga a cópia na próxima conexão; desativar o usuário também.
- **Backup**: todas as noites, entre 22h e 6h (`backupNoturno`, horários em `HORAS_BACKUP`), em `Portal ROMSEG / Backups`: 30 cópias diárias do banco e a primeira de cada mês por 12 meses. Fotos, anexos e assinaturas são copiados um a um para `Fotos e documentos`; se o original for apagado, o portal usa a cópia. Ligar: executar `ativarBackup` uma vez no editor, **antes** de implantar a versão (o Google pede uma autorização nova). A situação aparece em Administração e, se houver problema, no mural do administrador.
