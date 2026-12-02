import {
  appendWorkbookTableRow,
  clearWorkbookTableRow,
  isSharePointWorkbookConfigured,
  listWorkbookTableRows,
  replaceWorkbookTableRow,
  separationWorkbookTables,
} from './sharePointWorkbook';
import {
  PROFILE_DEFAULT_VIEWS,
  USER_PROFILES,
  USER_ACCESS_GROUPS,
  type ManagedUser,
  type ManagedViewId,
  type UserProfile,
} from '../types/userAccess';

const initialAdminLogin = import.meta.env.VITE_INITIAL_ADMIN_LOGIN?.trim() ?? '';
const initialAdminKey = normalizeLogin(initialAdminLogin);
const managedViewIds = new Set<string>(
  USER_ACCESS_GROUPS.flatMap((group) => group.views.map(({ id }) => id)),
);

interface StoredManagedUser extends ManagedUser {
  rowIndex: number;
}

function normalizeLogin(login: string): string {
  return login.trim().toLocaleLowerCase('en-US');
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object' && 'text' in value) {
    return valueText(value.text);
  }
  return '';
}

function isUserProfile(value: string): value is UserProfile {
  return USER_PROFILES.some((profile) => profile === value);
}

function parseBlockedViews(value: string): ManagedViewId[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (view): view is ManagedViewId => typeof view === 'string' && managedViewIds.has(view),
    );
  } catch {
    return [];
  }
}

function parseRow(row: { index: number; values: unknown[][] }): StoredManagedUser | null {
  const values = row.values[0] ?? [];
  const login = valueText(values[1]);
  const loginKey = normalizeLogin(valueText(values[0]) || login);
  if (!loginKey || !login) return null;
  const profileValue = valueText(values[3]);
  return {
    rowIndex: row.index,
    loginKey,
    login,
    displayName: valueText(values[2]) || login,
    profile: isUserProfile(profileValue) ? profileValue : 'Pendente',
    blockedViews: parseBlockedViews(valueText(values[4])),
    createdAt: valueText(values[5]),
    lastSeenAt: valueText(values[6]),
  };
}

function preferredRecord(records: StoredManagedUser[]): StoredManagedUser {
  return [...records].sort((left, right) => {
    if (left.profile === 'Admin' && right.profile !== 'Admin') return -1;
    if (right.profile === 'Admin' && left.profile !== 'Admin') return 1;
    if (left.profile === 'Pendente' && right.profile !== 'Pendente') return 1;
    if (right.profile === 'Pendente' && left.profile !== 'Pendente') return -1;
    return right.lastSeenAt.localeCompare(left.lastSeenAt) || left.rowIndex - right.rowIndex;
  })[0];
}

async function loadUniqueUsers(): Promise<StoredManagedUser[]> {
  const rows = await listWorkbookTableRows(separationWorkbookTables.users);
  const byLogin = new Map<string, StoredManagedUser[]>();
  rows.forEach((row) => {
    const user = parseRow(row);
    if (!user) return;
    const group = byLogin.get(user.loginKey) ?? [];
    group.push(user);
    byLogin.set(user.loginKey, group);
  });

  const users: StoredManagedUser[] = [];
  for (const [loginKey, records] of byLogin) {
    const canonical = preferredRecord(records);
    if (loginKey === initialAdminKey) {
      canonical.profile = 'Admin';
      canonical.blockedViews = [];
    }
    users.push(canonical);
    for (const duplicate of records) {
      if (duplicate.rowIndex !== canonical.rowIndex) {
        await clearWorkbookTableRow(separationWorkbookTables.users, duplicate.rowIndex);
      }
    }
  }
  return users.sort((left, right) => left.displayName.localeCompare(right.displayName, 'pt-BR'));
}

function rowValues(user: ManagedUser): unknown[] {
  return [
    user.loginKey,
    user.login,
    user.displayName,
    user.profile,
    JSON.stringify(user.blockedViews),
    user.createdAt,
    user.lastSeenAt,
  ];
}

function publicUser(user: StoredManagedUser): ManagedUser {
  const { rowIndex: _rowIndex, ...record } = user;
  return record;
}

export async function registerUserLogin(login: string, displayName: string): Promise<ManagedUser> {
  if (!isSharePointWorkbookConfigured) {
    throw new Error('O controle de usuários exige a integração com a planilha compartilhada.');
  }
  if (!initialAdminKey) {
    throw new Error('Configure VITE_INITIAL_ADMIN_LOGIN com o login do primeiro administrador antes de liberar o acesso ao sistema.');
  }
  const loginKey = normalizeLogin(login);
  if (!loginKey) throw new Error('A conta Microsoft não retornou um login válido.');

  const users = await loadUniqueUsers();
  const existing = users.find((user) => user.loginKey === loginKey);
  const now = new Date().toISOString();
  if (existing) {
    const next: ManagedUser = {
      ...publicUser(existing),
      login: login.trim(),
      displayName: displayName.trim() || existing.displayName,
      profile: loginKey === initialAdminKey ? 'Admin' : existing.profile,
      blockedViews: loginKey === initialAdminKey ? [] : existing.blockedViews,
      lastSeenAt: now,
    };
    await replaceWorkbookTableRow(separationWorkbookTables.users, existing.rowIndex, rowValues(next));
    return next;
  }

  const newUser: ManagedUser = {
    loginKey,
    login: login.trim(),
    displayName: displayName.trim() || login.trim(),
    profile: loginKey === initialAdminKey ? 'Admin' : 'Pendente',
    blockedViews: [],
    createdAt: now,
    lastSeenAt: now,
  };
  await appendWorkbookTableRow(separationWorkbookTables.users, rowValues(newUser));

  const canonical = (await loadUniqueUsers()).find((user) => user.loginKey === loginKey);
  if (!canonical) throw new Error('O login foi registrado, mas não foi possível confirmar o perfil de acesso.');
  return publicUser(canonical);
}

export async function listManagedUsers(): Promise<ManagedUser[]> {
  if (!isSharePointWorkbookConfigured) {
    throw new Error('O controle de usuários exige a integração com a planilha compartilhada.');
  }
  return (await loadUniqueUsers()).map(publicUser);
}

export async function saveManagedUserAccess(
  loginKey: string,
  profile: UserProfile,
  blockedViews: ManagedViewId[],
): Promise<ManagedUser> {
  if (!isSharePointWorkbookConfigured) {
    throw new Error('O controle de usuários exige a integração com a planilha compartilhada.');
  }
  if (!USER_PROFILES.includes(profile)) throw new Error('O perfil informado não é válido.');
  const normalizedLoginKey = normalizeLogin(loginKey);
  const users = await loadUniqueUsers();
  const existing = users.find((user) => user.loginKey === normalizedLoginKey);
  if (!existing) throw new Error('O usuário não foi encontrado. Atualize a lista e tente novamente.');

  const isInitialAdmin = normalizedLoginKey === initialAdminKey;
  const savedProfile: UserProfile = isInitialAdmin ? 'Admin' : profile;
  if (existing.profile === 'Admin' && savedProfile !== 'Admin') {
    const remainingAdmins = users.filter(
      (user) => user.profile === 'Admin' && user.loginKey !== normalizedLoginKey,
    );
    if (!remainingAdmins.length) {
      throw new Error('Não é possível remover o último perfil Admin do sistema.');
    }
  }
  const allowedViews = new Set(PROFILE_DEFAULT_VIEWS[savedProfile]);
  const savedBlockedViews = savedProfile === 'Admin'
    ? []
    : [...new Set(blockedViews)].filter((view) => allowedViews.has(view));
  const updated: ManagedUser = {
    ...publicUser(existing),
    profile: savedProfile,
    blockedViews: savedBlockedViews,
  };
  await replaceWorkbookTableRow(separationWorkbookTables.users, existing.rowIndex, rowValues(updated));
  return updated;
}
