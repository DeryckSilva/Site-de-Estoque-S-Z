import type {
  AccountInfo,
  AuthenticationResult,
  Configuration,
  PublicClientApplication,
} from '@azure/msal-browser';

const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID?.trim();
const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID?.trim();
const workbookShareUrl = import.meta.env.VITE_SHAREPOINT_WORKBOOK_URL?.trim();
const graphBaseUrl = 'https://graph.microsoft.com/v1.0';
const graphScope = 'Files.ReadWrite';
const redirectUri = typeof window === 'undefined'
  ? undefined
  : new URL(import.meta.env.BASE_URL, window.location.origin).toString();

export const isSharePointWorkbookConfigured = Boolean(tenantId && clientId && workbookShareUrl);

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
let interactiveAuthRequest: Promise<AuthenticationResult> | null = null;
let workbookDriveId: string | null = null;
let workbookItemId: string | null = null;
const initializedTables = new Set<string>();

export class GraphRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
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
}

interface GraphCollection<T> {
  value?: T[];
  '@odata.nextLink'?: string;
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
    ],
  },
} satisfies Record<string, TableDefinition>;

async function getApplication(): Promise<PublicClientApplication> {
  if (!msalConfig || !isSharePointWorkbookConfigured) {
    throw new Error(
      'Configure VITE_ENTRA_TENANT_ID, VITE_ENTRA_CLIENT_ID e VITE_SHAREPOINT_WORKBOOK_URL para conectar ao Excel Online.',
    );
  }
  if (!msalApplication) {
    const { PublicClientApplication } = await import('@azure/msal-browser');
    msalApplication = new PublicClientApplication(msalConfig);
  }
  if (!msalInitialization) msalInitialization = msalApplication.initialize();
  await msalInitialization;
  return msalApplication;
}

async function runInteractiveRequest(
  request: () => Promise<AuthenticationResult>,
): Promise<AuthenticationResult> {
  if (interactiveAuthRequest) return interactiveAuthRequest;
  const pendingRequest = request();
  interactiveAuthRequest = pendingRequest;
  try {
    return await pendingRequest;
  } finally {
    if (interactiveAuthRequest === pendingRequest) interactiveAuthRequest = null;
  }
}

export async function getSharePointAccount(): Promise<AccountInfo | null> {
  if (!msalConfig || !isSharePointWorkbookConfigured) return null;
  const application = await getApplication();
  const account = application.getActiveAccount() ?? application.getAllAccounts()[0] ?? null;
  if (account) application.setActiveAccount(account);
  return account;
}

async function acquireAccessToken(interactive: boolean): Promise<AuthenticationResult> {
  const application = await getApplication();
  const account = application.getActiveAccount() ?? application.getAllAccounts()[0];

  if (!account) {
    if (!interactive) {
      throw new Error('Conecte sua conta Microsoft para acessar a planilha compartilhada.');
    }
    const login = await runInteractiveRequest(() => application.loginPopup({ scopes: [graphScope] }));
    application.setActiveAccount(login.account);
    return login;
  }

  try {
    return await application.acquireTokenSilent({ scopes: [graphScope], account });
  } catch (error) {
    const { InteractionRequiredAuthError } = await import('@azure/msal-browser');
    if (!(error instanceof InteractionRequiredAuthError)) throw error;
    if (!interactive) {
      throw new Error('Sua sessão Microsoft expirou. Conecte novamente para continuar usando a planilha.');
    }
    const token = await runInteractiveRequest(() =>
      application.acquireTokenPopup({ scopes: [graphScope], account }),
    );
    application.setActiveAccount(token.account);
    return token;
  }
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
  const bytes = new TextEncoder().encode(url);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `u!${btoa(binary).replace(/=/g, '').replace(/\//g, '_').replace(/\+/g, '-')}`;
}

async function graphRequest<T>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  const accessToken = token ?? (await acquireAccessToken(false)).accessToken;
  const url = path.startsWith('https://') ? path : `${graphBaseUrl}${path}`;
  if (path.startsWith('https://') && !path.startsWith(`${graphBaseUrl}/`)) {
    throw new Error('O Graph retornou um endereço de paginação inválido.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');

  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const responseText = await response.text();
    let message = responseText || `Microsoft Graph retornou HTTP ${response.status}.`;
    if (responseText) {
      try {
        const body = JSON.parse(responseText) as { error?: { message?: unknown } };
        if (typeof body.error?.message === 'string') message = body.error.message;
      } catch {
        message = responseText;
      }
    }
    throw new GraphRequestError(message, response.status);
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
    { headers: { Prefer: 'redeemSharingLinkIfNecessary' } },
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

function columnName(index: number): string {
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

async function ensureTable(table: TableDefinition): Promise<void> {
  if (initializedTables.has(table.name)) return;
  const existing = (await listTables()).find((item) => item.name === table.name);
  if (existing) {
    await validateTableColumns(table);
    initializedTables.add(table.name);
    return;
  }

  const worksheet = await ensureWorksheet(table.sheetName);
  const finalColumn = columnName(table.columns.length - 1);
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
  const token = await acquireAccessToken(false);
  await initializeWorkbook(token.accessToken);
  return account;
}

export async function connectSharePointWorkbook(): Promise<AccountInfo> {
  const token = await acquireAccessToken(true);
  const application = await getApplication();
  const account = token.account ?? application.getActiveAccount() ?? application.getAllAccounts()[0];
  if (!account) throw new Error('O login Microsoft não retornou uma conta válida.');
  application.setActiveAccount(account);
  await initializeWorkbook(token.accessToken);
  return account;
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

export async function deleteWorkbookTableRow(
  table: TableDefinition,
  rowIndex: number,
): Promise<void> {
  await ensureTable(table);
  await graphRequest(
    `${getWorkbookPath()}/tables/${encodeURIComponent(table.name)}/rows/${rowIndex}`,
    { method: 'DELETE' },
  );
}

export { getRows as listWorkbookTableRows };
