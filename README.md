# Mapeamento de Produção & Estoque

Aplicação web para mapeamento de estoque, pedidos comprometidos e entregas de equipamentos para produção.

No **Mapeamento de Produção**, qualquer item pode ser removido do quadro e restaurado depois; pedidos, entregas e estoque histórico são preservados. **Baixar Excel** exporta o estoque visível agrupado junto com o mini-relatório de chips. Os valores do mini-relatório são editáveis e ficam salvos no navegador.

A aba **Separação de pedidos** oferece os pedidos pendentes do Painel, mostra a quantidade que falta e lê a aba `Lançamentos` para gerar uma linha por unidade. Pedidos concluídos ou já arquivados não aparecem na seleção. Para uma separação sem pedido, selecione **Separação manual sem pedido** e informe a quantidade; o número do pedido pode ser preenchido ou editado depois. Os campos comuns são editados uma vez e repetidos em todas as linhas; seriais e chips/CCIDs são específicos por unidade e podem ser colados em lote. **Finalizar e arquivar** move a sequência para o histórico compartilhado, com filtros e exportação para Excel. As abas de troca manual registram o valor antigo e o novo Serial ou Chip/CCID, junto com o motivo da troca, sem apagar as separações concluídas. Na tela **Fila N2 · Logística**, a Logística lança seriais sem troca e edita/salva o motivo dos equipamentos pendentes; o Suporte N2 consulta o motivo e registra somente a análise.

Separações, histórico e trocas podem usar diretamente o Excel Online em **Automação Do Mapeamento.xlsx**. O site cria as abas auxiliares `SeparacoesAtuais`, `HistoricoSeparacoes` e `HistoricoTrocas`. Ao finalizar uma separação, também acrescenta uma linha por equipamento à aba `BD`; se necessário, adiciona ao final dela a coluna técnica `ID da separação` para evitar duplicações em tentativas repetidas. As linhas existentes não são reescritas. As alterações são gravadas no SharePoint; a sequência atual é verificada a cada 5 segundos e os históricos a cada 15 segundos. O acesso exige que cada usuário entre com uma conta corporativa autorizada.

Para compatibilidade com os registros antigos, o site lê e converte os dados já existentes na aba `BD`, agrupando as unidades por pedido e data de entrega à Produção. Para trocas, usa `Serial Equipamento` → `Devolução/Troca` e `CCID` → `Troca de CCID`, com data e responsável da mesma linha. Esses registros são exibidos junto com os novos históricos; como `BD` não tem coluna de cliente, o cliente antigo aparece em branco.

Se o Graph estiver indisponível, **Copiar para Excel** copia a sequência atual ou uma troca como linhas tabuladas. Para manter a equipe atualizada durante a falha, cole os dados na próxima linha vazia das abas `Contingência - Separações` e `Contingência - Trocas` da mesma pasta de trabalho; crie as abas se necessário e remova o cabeçalho repetido ao acrescentar registros. A cópia não grava automaticamente no Excel: ela só fica compartilhada depois de colada na pasta de trabalho. Consulte e mantenha o histórico diretamente nela até a conexão do site voltar.

## Desenvolvimento local

Requisitos: Node.js 22 ou superior.

```bash
npm ci
npm run dev
```

Para compartilhar campanhas de retirada entre celulares, configure `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`. Para desenvolvimento local, coloque-as em `.env.local`. O WMS pode usar `VITE_SHARED_WMS_URL` e `VITE_SHARED_WMS_ANON_KEY`; no deploy do GitHub Pages, esses valores usam como fallback as variáveis do QR quando os valores específicos do WMS não estiverem definidos. Para o controle de usuários independente da planilha, configure `VITE_ENTRA_TENANT_ID`, `VITE_ENTRA_CLIENT_ID`, `VITE_SHAREPOINT_USERS_SITE_URL` e `VITE_INITIAL_ADMIN_LOGIN`. Para as áreas que usam a pasta de trabalho, configure também `VITE_SHAREPOINT_WORKBOOK_URL`.

## Publicação permanente no GitHub Pages

O workflow em `.github/workflows/deploy.yml` compila e publica o site automaticamente no GitHub Pages quando há um push para `main`. Também é possível iniciar a publicação manualmente pela aba **Actions**.

1. Envie este projeto para um repositório no GitHub.
2. Crie um projeto Supabase e execute o script correspondente no SQL Editor: `pickup-signatures.sql` para retiradas, ou `schema.sql` para compartilhar também o estoque e as movimentações. Se o projeto já existir, execute novamente o script escolhido para aplicar as funções e tabelas.
3. Em **Project Settings → API Keys**, copie a Project URL e a **Publishable key** (pública, própria para o navegador). Nunca use a Secret key.
4. No GitHub, acesse **Settings → Secrets and variables → Actions → Variables** e crie `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` com esses valores. Para o login e o controle de usuários, registre também `VITE_ENTRA_TENANT_ID`, `VITE_ENTRA_CLIENT_ID`, `VITE_SHAREPOINT_USERS_SITE_URL` (URL do site geral Santos & Zanon) e `VITE_INITIAL_ADMIN_LOGIN` (UPN/e-mail da conta Microsoft que será o primeiro Admin). `VITE_SHAREPOINT_USERS_LIST_NAME` é opcional e assume `ControleUsuarios`.
5. Em **Settings → Pages**, escolha **GitHub Actions** como origem; depois envie as alterações para a branch `main` ou inicie o workflow manualmente pela aba **Actions**.
6. Acesse o endereço exibido em **Settings → Pages**.

O workflow compila o código deste repositório em `dist` e o hospeda no GitHub Pages; o site não depende de um computador ou túnel local ligado. As variáveis Supabase são incorporadas durante a compilação. Depois de configurá-las, publique novamente e gere novos QR Codes: campanhas criadas anteriormente sem Supabase existem apenas no navegador que as criou.

As assinaturas usam uma tabela separada. O acesso direto a ela é bloqueado; as funções públicas recebem os IDs UUID solicitados. O QR funciona como uma credencial: qualquer pessoa que tenha o link pode consultar aquela campanha e, enquanto estiver pendente, registrar uma única assinatura da Produção. Depois de assinada, a página fica somente para consulta; não há assinatura da Logística nem substituição da assinatura.

O acesso ao QR é público por UUID: qualquer pessoa com o link pode consultar a campanha pendente e tentar registrar a única assinatura da Produção; após a assinatura, o banco rejeita novas assinaturas. Não há login. A lista compartilhada de retiradas também fica visível para visitantes do site.

O script `pickup-signatures.sql` também habilita a lista compartilhada de retiradas e a exclusão permanente de qualquer registro por qualquer visitante, sem login. A exclusão invalida o QR.

Na aba **Retirada pelo tablet**, a Produção pode localizar uma retirada pendente pelo pedido ou cliente e abrir diretamente a página de conferência e assinatura, sem escanear o QR. Os registros precisam ter sido criados previamente na aba **Assinatura da retirada**; após assinados, deixam de aparecer como pendentes no painel do tablet.

Para habilitar o cadastro de usuários sem acesso à pasta de trabalho:

1. No Microsoft Entra ID, use o mesmo aplicativo de página única (SPA) e cadastre como redirect URI os endereços de desenvolvimento local e do GitHub Pages.
2. Adicione as permissões delegadas do Microsoft Graph `Sites.ReadWrite.All` e `User.ReadBasic.All` e obtenha o consentimento administrativo exigido pela política da empresa. A segunda permissão permite validar o login corporativo do autor real da solicitação.
3. No site geral Santos & Zanon, crie a lista `ControleUsuarios` (ou defina outro nome em `VITE_SHAREPOINT_USERS_LIST_NAME`) com as colunas de texto de linha única `Login`, `DisplayName`, `Profile`, `BlockedViews`, `CreatedAt` e `LastSeenAt`; a coluna padrão `Title` armazena o login normalizado. Configure `Title` para exigir valores exclusivos.
4. Crie também a lista `SolicitacoesUsuarios` (ou use `VITE_SHAREPOINT_USER_REQUESTS_LIST_NAME`) com as colunas de texto de linha única `Login`, `DisplayName`, `CreatedById`, `CreatedAt` e `LastSeenAt`. `Title` também armazena o login normalizado; o site valida que o ID Microsoft que criou o item é o mesmo ID gravado na solicitação.
5. Configure permissões exclusivas nas listas, sem herdar a edição geral do site: todos os usuários corporativos podem ler `ControleUsuarios`, mas somente os administradores designados no SharePoint podem editar essa lista; em `SolicitacoesUsuarios`, habilite criação e edição somente dos próprios itens (sem exclusão) para os usuários e acesso de edição para os administradores. O site confere o autor real da solicitação antes de aceitá-la. O primeiro Admin definido em `VITE_INITIAL_ADMIN_LOGIN` precisa receber permissão de edição nas duas listas. A tela não concede nem amplia permissões SharePoint a outros administradores.
6. Configure `VITE_SHAREPOINT_USERS_SITE_URL` com a URL do site geral. No GitHub Pages, cadastre-a e, se necessário, os nomes das listas em **Settings → Secrets and variables → Actions → Variables**; depois publique novamente.
7. Logins novos criam uma solicitação Pendente, sem acesso ao arquivo operacional. Um Admin com permissão de edição no SharePoint atribui o perfil pela tela; perfis aprovados ficam na lista separada, que usuários comuns não podem alterar diretamente. O registro/gestão de perfis usa essas listas quando configuradas; até lá, a compatibilidade antiga continua usando a tabela `ControleUsuarios` do Excel. A lista nova não importa automaticamente os perfis já existentes na planilha: faça a migração inicial dos registros existentes antes de ativá-la, se for necessário preservar esses perfis.

Para habilitar **Separação de pedidos** no Excel Online:

1. No Microsoft Entra ID, registre um aplicativo de **Single-page application (SPA)** para o tenant da empresa. Cadastre como redirect URI os endereços de desenvolvimento local e do GitHub Pages.
2. Adicione a permissão delegada do Microsoft Graph `Files.ReadWrite.All` e obtenha o consentimento administrativo exigido pela política da empresa, para ler e gravar a pasta de trabalho compartilhada. Não crie nem publique um client secret: o site usa login Microsoft delegado.
3. Configure `VITE_ENTRA_TENANT_ID`, `VITE_ENTRA_CLIENT_ID` e `VITE_SHAREPOINT_WORKBOOK_URL` no `.env.local` para desenvolvimento e nas **Actions Variables** do GitHub para publicação. Para essa última variável, use o link de compartilhamento gerado em **Compartilhar > Copiar link** no Excel Online; não use o endereço da barra do navegador, que pode conter `/:x:/r/` e parâmetros como `sourcedoc` ou `file`. O endereço da planilha é incluído no bundle do site; mantenha o compartilhamento do arquivo restrito à organização e conceda acesso de edição somente às pessoas autorizadas.
4. Publique o site. O botão de entrada usa o redirecionamento oficial da Microsoft, sem pop-ups, e a senha é digitada somente na página da Microsoft. Os perfis padrão são: Admin (todas as áreas e gestão), Suporte (Suporte N2), Supervisão e Diretoria (todas as áreas, exceto gestão), Laboratório (Produção e Suporte) e Logística (Estoque, Produção e Fila N2 · Logística). A fila de lançamento e edição do motivo é restrita aos perfis Logística e Admin; Suporte N2 apenas consulta os motivos e registra análises. Um Admin também pode bloquear abas individualmente. O acesso às áreas de produção, estoque, suporte e controle de usuários é filtrado conforme o perfil e as abas bloqueadas. A conexão ao Excel continua necessária para as funções que leem ou gravam a pasta de trabalho; o cadastro independente permite autenticar e registrar usuários que não têm acesso a esse arquivo. O cabeçalho mostra a conta conectada e oferece **Deslogar** para encerrar a sessão. A sessão usa o armazenamento temporário da aba; na primeira conexão bem-sucedida, o site cria as tabelas auxiliares da pasta de trabalho. A página pública de assinatura de retirada continua sem exigir esse login.

O controle de perfis restringe a navegação e as telas no cliente web; ele não substitui permissões de acesso no Microsoft 365. A permissão Graph `Files.ReadWrite.All` permite que uma conta autorizada acesse a pasta de trabalho diretamente. Para uma barreira de segurança contra acesso deliberado, proteja também o arquivo e use um serviço de backend com autorização por perfil.

O Excel Online não tem notificações em tempo real via Graph neste fluxo; o site sincroniza periodicamente a sequência atual e os históricos. O Supabase continua sendo usado pelas outras áreas que já dependem dele (como WMS e assinaturas), mas não é usado para separações, histórico ou trocas quando a integração Excel está configurada. Sem essas variáveis, a separação funciona apenas no armazenamento local do navegador.

Registros de separação ou troca que já existam no Supabase ou no armazenamento local não são copiados automaticamente para o Excel. Exporte/guarde esses dados antes da troca de base se precisar preservá-los na nova planilha.

### Impressão direta de etiquetas Zebra

Os botões de impressão enviam uma única etiqueta ZPL em pé (65 × 95 mm), com a composição horizontal da prévia girada 90° para caber na etiqueta, velocidade 4 e obscuridade 30. Não usam a janela de impressão do navegador.

O SDK JavaScript `BrowserPrint-3.1.250.min.js`, obtido do pacote oficial da Zebra, já está incluído em `public/vendor`. Em cada computador que imprime, instale e mantenha o Zebra Browser Print em execução. **Imprimir etiqueta Zebra (USB)** usa a impressora padrão do serviço; **Imprimir etiqueta Zebra (Wi-Fi · ZEBRA-ZD)** localiza a impressora de rede pelo nome `ZEBRA-ZD`, que deve estar conectada à rede SeZ e visível no Zebra Browser Print. A impressão não pode ser encaminhada diretamente do GitHub Pages à impressora sem esse serviço local. Se o SDK, o serviço ou a impressora de rede não estiver disponível, a tela informa a causa e não apresenta um falso aviso de sucesso.

**Atenção:** `supabase/schema.sql` configura `warehouse_state` e a lista de retiradas para leitura e alteração públicas, sem login. Qualquer pessoa com acesso ao site pode consultar e modificar o estoque, as movimentações e os registros de retirada. Execute o schema completo somente se esse nível de acesso for aceitável para a empresa.
