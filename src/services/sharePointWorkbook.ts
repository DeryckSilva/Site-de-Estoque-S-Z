import type {
  AccountInfo,
  AuthenticationResult,
  Configuration,
  PublicClientApplication,
} from '@azure/msal-browser';

const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID?.trim();
const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID?.trim();
const workbookShareUrl = import.meta.env.VITE_SHAREPOINT_WORKBOOK_URL?.trim();
const usersSiteUrl = import.meta.env.VITE_SHAREPOINT_USERS_SITE_URL?.trim();
const usersListName = import.meta.env.VITE_SHAREPOINT_USERS_LIST_NAME?.trim() || 'ControleUsuarios';
const userRequestsListName = import.meta.env.VITE_SHAREPOINT_USER_REQUESTS_LIST_NAME?.trim()
  || 'SolicitacoesUsuarios';
const graphBaseUrl = 'https://graph.microsoft.com/v1.0';
const graphScope = 'Files.ReadWrite.All';
const sitesScope = 'Sites.ReadWrite.All';
const usersReadScope = 'User.ReadBasic.All';
const graphRequestTimeoutMs = 30_000;
const redirectUri = typeof window === 'undefined'
  ? undefined
  : new URL(import.meta.env.BASE_URL, window.location.origin).toString();

export const isSharePointWorkbookConfigured = Boolean(tenantId && clientId && workbookShareUrl);
export const isSharePointUsersListConfigured = Boolean(tenantId && clientId && usersSiteUrl);
export const isSharePointUserAccessConfigured = Boolean(
  tenantId && clientId && (workbookShareUrl || usersSiteUrl),
);

const msalConfig: Configuration | undefined = tenantId && clientId
  ? {
      auth: {
        clientId,
        authority: `https://login.microsoftonline.com/${tenantId}`,
        redirectUri,
      },
      cache: {
        cacheLocation: 'sessionStorage',
      },
    }
  : undefined;

let msalApplication: PublicClientApplication | null = null;
let msalInitialization: Promise<void> | null = null;
let msalRedirectHandling: Promise<AuthenticationResult | null> | null = null;
let workbookDriveId: string | null = null;
let workbookItemId: string | null = null;
let usersSiteId: string | null = null;
const usersListIds = new Map<string, string>();
const userLoginsById = new Map<string, string>();
const initializedTables = new Set<string>();

export class GraphRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly graphCode: string | null,
    readonly operation: string,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = 'GraphRequestError';
  }
}

interface GraphDriveItem {
  id?: unknown;
  name?: unknown;
  parentReference?: {
    driveId?: unknown;
  };
}

interface GraphWorksheet {
  id: string;
  name: string;
}

interface GraphTable {
  id: string;
  name: string;
}

interface GraphTableColumn {
  name: string;
}

interface GraphTableRow {
  index: number;
  values: unknown[][];
}

interface GraphRange {
  values?: unknown[][];
  text?: unknown[][];
}

interface GraphCollection<T> {
  value?: T[];
  '@odata.nextLink'?: string;
}

export interface SharePointListItem {
  id: string;
  fields?: Record<string, unknown>;
}

export interface SharePointUserRequestItem extends SharePointListItem {
  createdBy?: {
    user?: {
      id?: unknown;
    };
  };
}

interface GraphSite {
  id?: unknown;
}

interface GraphSharePointList {
  id?: unknown;
  displayName?: unknown;
}

interface GraphUser {
  id?: unknown;
  userPrincipalName?: unknown;
}

interface TableDefinition {
  name: string;
  sheetName: string;
  columns: string[];
}

export const separationWorkbookTables = {
  current: {
    name: 'SeparacaoAtual',
    sheetName: 'SeparacoesAtuais',
    columns: ['id', 'revision', 'data', 'updated_at'],
  },
  history: {
    name: 'HistoricoSeparacoes',
    sheetName: 'HistoricoSeparacoes',
    columns: ['id', 'order_number', 'client_name', 'finalized_at', 'data'],
  },
  swaps: {
    name: 'HistoricoTrocas',
    sheetName: 'HistoricoTrocas',
    columns: [
      'id',
      'order_number',
      'client_name',
      'equipment_type',
      'component',
      'previous_value',
      'new_value',
      'responsible',
      'swapped_on',
      'reason',
    ],
  },
  support: {
    name: 'DiagnosticosSuporteN2',
    sheetName: 'DiagnosticosSuporteN2',
    columns: [
      'id',
      'swap_id',
      'order_number',
      'equipment_number',
      'previous_value',
      'component',
      'status',
      'diagnosis',
      'diagnosed_by',
      'diagnosed_on',
      'updated_at',
    ],
  },
  supportRequests: {
    name: 'SolicitacoesSuporteN2',
    sheetName: 'SolicitacoesSuporteN2',
    columns: [
      'id',
      'serial_number',
      'order_number',
      'equipment_type',
      'reason',
      'requested_by',
      'requested_on',
    ],
  },
  users: {
    name: 'ControleUsuarios',
    sheetName: 'ControleUsuarios',
    columns: [
      'login_key',
      'login',
      'display_name',
      'profile',
      'blocked_views',
      'created_at',
      'last_seen_at',
    ],
  },
} satisfies Record<string, TableDefinition>;

async function getApplication(): Promise<PublicClientApplication> {
  if (!msalConfig || !isSharePointUserAccessConfigured) {
    throw new Error(
      'Configure o tenant e o aplicativo Microsoft Entra, além do site geral do SharePoint ou da pasta de trabalho.',
    );
  }
  if (!msalApplication) {
    const { PublicClientApplication } = await import('@azure/msal-browser');
    msalApplication = new PublicClientApplication(msalConfig);
  }
  const application = msalApplication;
  if (!msalInitialization) msalInitialization = application.initialize();
  await msalInitialization;
  if (!msalRedirectHandling) {
    msalRedirectHandling = application.handleRedirectPromise()
      .then((result) => {
        if (result?.account) application.setActiveAccount(result.account);
        return result;
      })
      .catch((error: unknown) => {
        msalRedirectHandling = null;
        throw error;
      });
  }
  await msalRedirectHandling;
  return application;
}

export async function getSharePointAccount(): Promise<AccountInfo | null> {
  if (!msalConfig || !isSharePointUserAccessConfigured) return null;
  const application = await getApplication();
  const account = application.getActiveAccount() ?? application.getAllAccounts()[0] ?? null;
  if (account) application.setActiveAccount(account);
  return account;
}

async function acquireAccessToken(scope = graphScope): Promise<AuthenticationResult> {
  const application = await getApplication();
  const account = application.getActiveAccount() ?? application.getAllAccounts()[0];

  if (!account) {
    throw new Error('Entre com sua conta Microsoft para acessar a planilha compartilhada.');
  }

  try {
    return await application.acquireTokenSilent({ scopes: [scope], account });
  } catch (error) {
    const { InteractionRequiredAuthError } = await import('@azure/msal-browser');
    if (!(error instanceof InteractionRequiredAuthError)) throw error;
    throw new Error('Sua sessão Microsoft precisa ser renovada. Entre novamente para continuar usando a planilha.');
  }
}

export async function beginSharePointSignIn(): Promise<void> {
  const application = await getApplication();
  const scopes = [
    ...(isSharePointWorkbookConfigured ? [graphScope] : []),
    ...(isSharePointUsersListConfigured ? [sitesScope, usersReadScope] : []),
  ];
  await application.loginRedirect({
    scopes,
    prompt: 'select_account',
    redirectStartPage: window.location.href,
  });
}

export async function beginSharePointSignOut(): Promise<void> {
  const application = await getApplication();
  const account = application.getActiveAccount() ?? application.getAllAccounts()[0];
  if (!account) throw new Error('Não há uma conta Microsoft conectada para sair.');
  await application.logoutRedirect({ account });
}

function getWorkbookPath(): string {
  if (!workbookDriveId || !workbookItemId) {
    throw new Error('A pasta de trabalho do SharePoint ainda não foi localizada.');
  }
  return `/drives/${encodeURIComponent(workbookDriveId)}/items/${encodeURIComponent(workbookItemId)}/workbook`;
}

function encodeSharingUrl(url: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('VITE_SHAREPOINT_WORKBOOK_URL não contém uma URL válida.');
  }
  if (
    parsedUrl.protocol !== 'https:' ||
    (parsedUrl.hostname !== 'sharepoint.com' && !parsedUrl.hostname.endsWith('.sharepoint.com'))
  ) {
    throw new Error('A URL da pasta de trabalho deve apontar para sharepoint.com usando HTTPS.');
  }
  if (
    /\/:x:\/r\//i.test(parsedUrl.pathname) &&
    (parsedUrl.searchParams.has('sourcedoc') || parsedUrl.searchParams.has('file'))
  ) {
    throw new Error(
      'VITE_SHAREPOINT_WORKBOOK_URL precisa ser um link de compartilhamento. No Excel Online, use Compartilhar > Copiar link; não copie o endereço de abertura do navegador.',
    );
  }
  const bytes = new TextEncoder().encode(url);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `u!${btoa(binary).replace(/=/g, '').replace(/\//g, '_').replace(/\+/g, '-')}`;
}

function getGraphOperation(path: string): string {
  const endpoint = path.startsWith(`${graphBaseUrl}/`)
    ? path.slice(graphBaseUrl.length)
    : path;
  if (endpoint.startsWith('/shares/')) {
    return endpoint.endsWith('/driveItem') ? 'shares/driveItem' : 'shares';
  }
  if (endpoint.includes('/sites/')) return 'sites/lists';
  if (endpoint.includes('/workbook/tables/')) return 'workbook/tables';
  if (endpoint.includes('/workbook/tables')) return 'workbook/tables';
  if (endpoint.includes('/workbook/worksheets/')) return 'workbook/worksheets';
  if (endpoint.includes('/workbook/worksheets')) return 'workbook/worksheets';
  if (endpoint.includes('/workbook')) return 'workbook';
  return 'driveItem';
}

async function graphRequest<T>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  const accessToken = token ?? (await acquireAccessToken()).accessToken;
  const url = path.startsWith('https://') ? path : `${graphBaseUrl}${path}`;
  if (path.startsWith('https://') && !path.startsWith(`${graphBaseUrl}/`)) {
    throw new Error('O Graph retornou um endereço de paginação inválido.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), graphRequestTimeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('A conexão com o Microsoft Graph excedeu 30 segundos. Verifique o acesso à pasta de trabalho e tente novamente.');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) {
    const responseText = await response.text();
    let message = responseText || `Microsoft Graph retornou HTTP ${response.status}.`;
    let graphCode: string | null = null;
    let requestId = response.headers.get('request-id');
    if (responseText) {
      try {
        const body = JSON.parse(responseText) as {
          error?: {
            code?: unknown;
            message?: unknown;
            innerError?: {
              'request-id'?: unknown;
              requestId?: unknown;
            };
          };
        };
        if (typeof body.error?.code === 'string') graphCode = body.error.code;
        if (typeof body.error?.message === 'string') message = body.error.message;
        const bodyRequestId = body.error?.innerError?.['request-id']
          ?? body.error?.innerError?.requestId;
        if (!requestId && typeof bodyRequestId === 'string') requestId = bodyRequestId;
      } catch {
        message = responseText;
      }
    }
    throw new GraphRequestError(
      message,
      response.status,
      graphCode,
      getGraphOperation(path),
      requestId,
    );
  }
  if (response.status === 204) return undefined as T;
  const responseText = await response.text();
  return (responseText ? JSON.parse(responseText) : undefined) as T;
}

async function resolveWorkbook(token: string): Promise<void> {
  if (!workbookShareUrl) throw new Error('Configure a URL da pasta de trabalho do SharePoint.');
  const sharingToken = encodeSharingUrl(workbookShareUrl);
  const item = await graphRequest<GraphDriveItem>(
    `/shares/${sharingToken}/driveItem`,
    {},
    token,
  );
  const driveId = item.parentReference?.driveId;
  if (typeof item.id !== 'string' || typeof driveId !== 'string') {
    throw new Error('O Microsoft Graph não retornou o identificador do arquivo Excel.');
  }
  workbookDriveId = driveId;
  workbookItemId = item.id;
  initializedTables.clear();
}

async function listWorksheets(): Promise<GraphWorksheet[]> {
  const response = await graphRequest<GraphCollection<GraphWorksheet>>(
    `${getWorkbookPath()}/worksheets?$select=id,name`,
  );
  return response.value ?? [];
}

async function ensureWorksheet(sheetName: string): Promise<GraphWorksheet> {
  let worksheets = await listWorksheets();
  const existing = worksheets.find((worksheet) => worksheet.name === sheetName);
  if (existing) return existing;

  try {
    const created = await graphRequest<GraphWorksheet>(
      `${getWorkbookPath()}/worksheets/add`,
      { method: 'POST', body: JSON.stringify({ name: sheetName }) },
    );
    return created;
  } catch (error) {
    worksheets = await listWorksheets();
    const concurrentSheet = worksheets.find((worksheet) => worksheet.name === sheetName);
    if (!concurrentSheet) throw error;
    return concurrentSheet;
  }
}

export function excelColumnName(index: number): string {
  let value = index + 1;
  let result = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

async function listTables(): Promise<GraphTable[]> {
  const response = await graphRequest<GraphCollection<GraphTable>>(
    `${getWorkbookPath()}/tables?$select=id,name`,
  );
  return response.value ?? [];
}

async function validateTableColumns(table: TableDefinition): Promise<void> {
  const response = await graphRequest<GraphCollection<GraphTableColumn>>(
    `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/columns?$select=name`,
  );
  const actual = (response.value ?? []).map((column) => column.name);
  if (actual.length !== table.columns.length || actual.some((name, index) => name !== table.columns[index])) {
    throw new Error(
      `A tabela ${table.name} da pasta de trabalho tem colunas diferentes das esperadas. Não alterei seus dados.`,
    );
  }
}

async function addTrailingTableColumn(
  table: TableDefinition,
  existing: GraphTable,
  index: number,
): Promise<void> {
  const rows: GraphTableRow[] = [];
  let path: string | null = `${getWorkbookPath()}/tables/${encodeURIComponent(existing.name)}/rows?$top=500`;
  while (path) {
    const page: GraphCollection<GraphTableRow> = await graphRequest<GraphCollection<GraphTableRow>>(path);
    rows.push(...(page.value ?? []));
    path = page['@odata.nextLink'] ?? null;
  }
  await graphRequest(
    `${getWorkbookPath()}/tables/${encodeURIComponent(existing.name)}/columns/add`,
    {
      method: 'POST',
      body: JSON.stringify({
        index,
        values: [[table.columns[index]], ...rows.map(() => [''])],
      }),
    },
  );
}

async function ensureTable(table: TableDefinition): Promise<void> {
  if (initializedTables.has(table.name)) return;
  const existing = (await listTables()).find((item) => item.name === table.name);
  if (existing) {
    const response = await graphRequest<GraphCollection<GraphTableColumn>>(
      `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/columns?$select=name`,
    );
    const actual = (response.value ?? []).map((column) => column.name);
    const canAppendOneColumn =
      actual.length === table.columns.length - 1 &&
      actual.every((name, index) => name === table.columns[index]);
    if (canAppendOneColumn) {
      await addTrailingTableColumn(table, existing, actual.length);
    }
    await validateTableColumns(table);
    initializedTables.add(table.name);
    return;
  }

  const worksheet = await ensureWorksheet(table.sheetName);
  const finalColumn = excelColumnName(table.columns.length - 1);
  const headerRangePath = `${getWorkbookPath()}/worksheets/${encodeURIComponent(worksheet.id)}/range(address='A1:${finalColumn}1')`;
  const headerRange = await graphRequest<GraphRange>(headerRangePath);
  const existingHeaders = headerRange.values?.[0] ?? [];
  const hasContent = existingHeaders.some((value) => value !== null && value !== undefined && value !== '');
  const headersMatch = table.columns.every((column, index) => existingHeaders[index] === column);
  if (hasContent && !headersMatch) {
    throw new Error(
      `A aba ${table.sheetName} já contém dados diferentes. Não alterei seu conteúdo; renomeie a aba ou verifique a planilha.`,
    );
  }
  if (!headersMatch) {
    await graphRequest(
      headerRangePath,
      {
        method: 'PATCH',
        body: JSON.stringify({ values: [table.columns] }),
      },
    );
  }

  const address = `'${table.sheetName.replace(/'/g, "''")}'!A1:${finalColumn}1`;
  try {
    const created = await graphRequest<GraphTable>(
      `${getWorkbookPath()}/tables/add`,
      {
        method: 'POST',
        body: JSON.stringify({ address, hasHeaders: true }),
      },
    );
    if (created.name !== table.name) {
      await graphRequest(
        `${getWorkbookPath()}/tables/${encodeURIComponent(created.id)}`,
        { method: 'PATCH', body: JSON.stringify({ name: table.name }) },
      );
    }
  } catch (error) {
    const concurrentTable = (await listTables()).find((item) => item.name === table.name);
    if (!concurrentTable) throw error;
  }

  await validateTableColumns(table);
  initializedTables.add(table.name);
}

async function initializeWorkbook(token: string): Promise<void> {
  await resolveWorkbook(token);
  for (const table of Object.values(separationWorkbookTables)) {
    await ensureTable(table);
  }
}

export async function restoreSharePointWorkbookSession(): Promise<AccountInfo | null> {
  const account = await getSharePointAccount();
  if (!account) return null;
  const token = await acquireAccessToken();
  await initializeWorkbook(token.accessToken);
  return account;
}

export async function restoreSharePointUserAccessSession(): Promise<AccountInfo | null> {
  const account = await getSharePointAccount();
  if (!account) return null;
  if (isSharePointUsersListConfigured) {
    await acquireAccessToken(sitesScope);
  } else {
    const token = await acquireAccessToken();
    await resolveWorkbook(token.accessToken);
    await ensureTable(separationWorkbookTables.users);
  }
  return account;
}

async function resolveUsersList(token: string, listName: string): Promise<{ siteId: string; listId: string }> {
  if (!usersSiteUrl) throw new Error('Configure VITE_SHAREPOINT_USERS_SITE_URL com a URL do site geral.');
  let siteUrl: URL;
  try {
    siteUrl = new URL(usersSiteUrl);
  } catch {
    throw new Error('VITE_SHAREPOINT_USERS_SITE_URL não contém uma URL válida.');
  }
  if (
    siteUrl.protocol !== 'https:' ||
    (siteUrl.hostname !== 'sharepoint.com' && !siteUrl.hostname.endsWith('.sharepoint.com'))
  ) {
    throw new Error('A URL do cadastro de usuários deve apontar para sharepoint.com usando HTTPS.');
  }

  if (!usersSiteId) {
    const sitePath = siteUrl.pathname.replace(/^\/+|\/+$/g, '');
    const siteEndpoint = sitePath
      ? `/sites/${encodeURIComponent(siteUrl.hostname)}:/${sitePath}`
      : `/sites/${encodeURIComponent(siteUrl.hostname)}`;
    const site = await graphRequest<GraphSite>(siteEndpoint, {}, token);
    if (typeof site.id !== 'string') {
      throw new Error('O Microsoft Graph não retornou o identificador do site geral.');
    }
    usersSiteId = site.id;
  }

  let listId = usersListIds.get(listName);
  if (!listId) {
    const query = new URLSearchParams({
      '$filter': `displayName eq '${listName.replace(/'/g, "''")}'`,
      '$select': 'id,displayName',
    });
    let path: string | null =
      `/sites/${encodeURIComponent(usersSiteId)}/lists?${query.toString()}`;
    while (path) {
      const page: GraphCollection<GraphSharePointList> =
        await graphRequest<GraphCollection<GraphSharePointList>>(path, {}, token);
      const list = (page.value ?? []).find((item) => item.displayName === listName);
      if (typeof list?.id === 'string') {
        listId = list.id;
        break;
      }
      path = page['@odata.nextLink'] ?? null;
    }
    if (!listId) {
      throw new Error(
        `A lista SharePoint "${listName}" não foi encontrada no site geral. Crie a lista e as colunas descritas na configuração do sistema.`,
      );
    }
    usersListIds.set(listName, listId);
  }
  return { siteId: usersSiteId, listId };
}

async function listSharePointListItems<T extends SharePointListItem>(
  listName: string,
  selectCreatedBy = false,
): Promise<T[]> {
  if (!isSharePointUsersListConfigured) {
    throw new Error('Configure VITE_SHAREPOINT_USERS_SITE_URL para usar o cadastro independente da planilha.');
  }
  const token = await acquireAccessToken(sitesScope);
  const { siteId, listId } = await resolveUsersList(token.accessToken, listName);
  const items: T[] = [];
  const query = new URLSearchParams({ '$expand': 'fields', '$top': '200' });
  if (selectCreatedBy) query.set('$select', 'id,createdBy');
  let path: string | null =
    `/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items?${query.toString()}`;
  while (path) {
    const page: GraphCollection<T> = await graphRequest<GraphCollection<T>>(path, {}, token.accessToken);
    items.push(...(page.value ?? []));
    path = page['@odata.nextLink'] ?? null;
  }
  return items;
}

async function createSharePointListItem(listName: string, fields: Record<string, string>): Promise<void> {
  const token = await acquireAccessToken(sitesScope);
  const { siteId, listId } = await resolveUsersList(token.accessToken, listName);
  await graphRequest(
    `/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items`,
    {
      method: 'POST',
      body: JSON.stringify({ fields }),
    },
    token.accessToken,
  );
}

async function updateSharePointListItem(
  listName: string,
  itemId: string,
  fields: Record<string, string>,
): Promise<void> {
  const token = await acquireAccessToken(sitesScope);
  const { siteId, listId } = await resolveUsersList(token.accessToken, listName);
  await graphRequest(
    `/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}/fields`,
    {
      method: 'PATCH',
      body: JSON.stringify(fields),
    },
    token.accessToken,
  );
}

export async function listSharePointUserProfiles(): Promise<SharePointListItem[]> {
  return listSharePointListItems<SharePointListItem>(usersListName);
}

export async function listSharePointUserRequests(): Promise<SharePointUserRequestItem[]> {
  return listSharePointListItems<SharePointUserRequestItem>(userRequestsListName, true);
}

export async function getSharePointUserLogin(userId: string): Promise<string> {
  const cachedLogin = userLoginsById.get(userId);
  if (cachedLogin) return cachedLogin;
  const token = await acquireAccessToken(usersReadScope);
  const user = await graphRequest<GraphUser>(
    `/users/${encodeURIComponent(userId)}?$select=id,userPrincipalName`,
    {},
    token.accessToken,
  );
  if (typeof user.id !== 'string' || user.id !== userId || typeof user.userPrincipalName !== 'string') {
    throw new Error('O Microsoft Graph não retornou o login corporativo do autor da solicitação.');
  }
  userLoginsById.set(userId, user.userPrincipalName);
  return user.userPrincipalName;
}

export async function createSharePointUserProfile(fields: Record<string, string>): Promise<void> {
  await createSharePointListItem(usersListName, fields);
}

export async function updateSharePointUserProfile(
  itemId: string,
  fields: Record<string, string>,
): Promise<void> {
  await updateSharePointListItem(usersListName, itemId, fields);
}

export async function createSharePointUserRequest(fields: Record<string, string>): Promise<void> {
  await createSharePointListItem(userRequestsListName, fields);
}

export async function updateSharePointUserRequest(
  itemId: string,
  fields: Record<string, string>,
): Promise<void> {
  await updateSharePointListItem(userRequestsListName, itemId, fields);
}

async function getRows(table: TableDefinition): Promise<GraphTableRow[]> {
  await ensureTable(table);
  const rows: GraphTableRow[] = [];
  let path: string | null = `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/rows?$top=500`;
  while (path) {
    const page: GraphCollection<GraphTableRow> = await graphRequest<GraphCollection<GraphTableRow>>(path);
    rows.push(...(page.value ?? []));
    path = page['@odata.nextLink'] ?? null;
  }
  return rows;
}

export async function appendWorkbookTableRow(
  table: TableDefinition,
  values: unknown[],
): Promise<void> {
  await ensureTable(table);
  await graphRequest(
    `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/rows/add`,
    {
      method: 'POST',
      body: JSON.stringify({ index: null, values: [values] }),
    },
  );
}

export async function replaceWorkbookTableRow(
  table: TableDefinition,
  rowIndex: number,
  values: unknown[],
): Promise<void> {
  await ensureTable(table);
  await graphRequest(
    `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/rows/itemAt(index=${rowIndex})`,
    {
      method: 'PATCH',
      body: JSON.stringify({ values: [values] }),
    },
  );
}

export async function clearWorkbookTableRow(
  table: TableDefinition,
  rowIndex: number,
): Promise<void> {
  await ensureTable(table);
  await graphRequest(
    `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/rows/itemAt(index=${rowIndex})`,
    {
      method: 'PATCH',
      body: JSON.stringify({ values: [Array.from({ length: table.columns.length }, () => '')] }),
    },
  );
}

export async function listWorkbookWorksheetValues(worksheetName: string): Promise<unknown[][]> {
  const worksheet = (await listWorksheets()).find((item) => item.name === worksheetName);
  if (!worksheet) {
    throw new Error(`A aba ${worksheetName} não foi encontrada na pasta de trabalho.`);
  }
  const range = await graphRequest<GraphRange>(
    `${getWorkbookPath()}/worksheets/${encodeURIComponent(worksheet.id)}/usedRange(valuesOnly=true)`,
  );
  return range.text?.length ? range.text : range.values ?? [];
}

export async function writeWorkbookWorksheetRanges(
  worksheetName: string,
  updates: Array<{ address: string; values: unknown[][]; numberFormat?: string[][] }>,
): Promise<void> {
  if (updates.some(({ address }) => !/^[A-Z]+\d+(?::[A-Z]+\d+)?$/i.test(address))) {
    throw new Error('O endereço do intervalo da planilha é inválido.');
  }
  const worksheet = (await listWorksheets()).find((item) => item.name === worksheetName);
  if (!worksheet) {
    throw new Error(`A aba ${worksheetName} não foi encontrada na pasta de trabalho.`);
  }
  for (const update of updates) {
    const rangePath = `${getWorkbookPath()}/worksheets/${encodeURIComponent(worksheet.id)}/range(address='${update.address}')`;
    if (update.numberFormat) {
      await graphRequest(rangePath, {
        method: 'PATCH',
        body: JSON.stringify({ numberFormat: update.numberFormat }),
      });
    }
    await graphRequest(
      rangePath,
      {
        method: 'PATCH',
        body: JSON.stringify({ values: update.values }),
      },
    );
  }
}

export { getRows as listWorkbookTableRows };
