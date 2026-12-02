import {
  appendWorkbookTableRow,
  clearWorkbookTableRow,
  createSharePointUserProfile,
  createSharePointUserRequest,
  getSharePointUserLogin,
  getSharePointAccount,
  isSharePointWorkbookConfigured,
  isSharePointUsersListConfigured,
  listSharePointUserProfiles,
  listSharePointUserRequests,
  listWorkbookTableRows,
  replaceWorkbookTableRow,
  separationWorkbookTables,
  updateSharePointUserProfile,
  updateSharePointUserRequest,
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
  storageId: number | string;
  storageKind: 'workbook' | 'profile' | 'request';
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

function parseWorkbookRow(row: { index: number; values: unknown[][] }): StoredManagedUser | null {
  const values = row.values[0] ?? [];
  const login = valueText(values[1]);
  const loginKey = normalizeLogin(valueText(values[0]) || login);
  if (!loginKey || !login) return null;
  const profileValue = valueText(values[3]);
  return {
    storageId: row.index,
    storageKind: 'workbook',
    loginKey,
    login,
    displayName: valueText(values[2]) || login,
    profile: isUserProfile(profileValue) ? profileValue : 'Pendente',
    blockedViews: parseBlockedViews(valueText(values[4])),
    createdAt: valueText(values[5]),
    lastSeenAt: valueText(values[6]),
  };
}

function parseSharePointProfile(item: { id: string; fields?: Record<string, unknown> }): StoredManagedUser | null {
  const fields = item.fields ?? {};
  const login = valueText(fields.Login);
  const loginKey = normalizeLogin(valueText(fields.Title) || login);
  if (!loginKey || !login) return null;
  const profileValue = valueText(fields.Profile);
  return {
    storageId: item.id,
    storageKind: 'profile',
    loginKey,
    login,
    displayName: valueText(fields.DisplayName) || login,
    profile: isUserProfile(profileValue) ? profileValue : 'Pendente',
    blockedViews: parseBlockedViews(valueText(fields.BlockedViews)),
    createdAt: valueText(fields.CreatedAt),
    lastSeenAt: valueText(fields.LastSeenAt),
  };
}

function parseSharePointRequest(item: {
  id: string;
  fields?: Record<string, unknown>;
  createdBy?: { user?: { id?: unknown } };
}, authorLogin: string): StoredManagedUser | null {
  const fields = item.fields ?? {};
  const login = authorLogin.trim();
  const loginKey = normalizeLogin(login);
  const creatorId = valueText(item.createdBy?.user?.id);
  const recordedCreatorId = valueText(fields.CreatedById);
  if (
    !loginKey ||
    normalizeLogin(valueText(fields.Login)) !== loginKey ||
    normalizeLogin(valueText(fields.Title)) !== loginKey ||
    !creatorId ||
    creatorId.toLocaleLowerCase('en-US') !== recordedCreatorId.toLocaleLowerCase('en-US')
  ) return null;
  return {
    storageId: item.id,
    storageKind: 'request',
    loginKey,
    login,
    displayName: valueText(fields.DisplayName) || login,
    profile: 'Pendente',
    blockedViews: [],
    createdAt: valueText(fields.CreatedAt),
    lastSeenAt: valueText(fields.LastSeenAt),
  };
}

function preferredRecord(records: StoredManagedUser[]): StoredManagedUser {
  return [...records].sort((left, right) => {
    if (left.storageKind === 'profile' && right.storageKind !== 'profile') return -1;
    if (right.storageKind === 'profile' && left.storageKind !== 'profile') return 1;
    if (left.profile === 'Admin' && right.profile !== 'Admin') return -1;
    if (right.profile === 'Admin' && left.profile !== 'Admin') return 1;
    if (left.profile === 'Pendente' && right.profile !== 'Pendente') return 1;
    if (right.profile === 'Pendente' && left.profile !== 'Pendente') return -1;
    return right.lastSeenAt.localeCompare(left.lastSeenAt)
      || String(left.storageId).localeCompare(String(right.storageId), undefined, { numeric: true });
  })[0];
}

async function loadUniqueUsers(): Promise<StoredManagedUser[]> {
  if (!isSharePointUsersListConfigured && !isSharePointWorkbookConfigured) {
    throw new Error('Configure o site geral do SharePoint ou a planilha compartilhada para o controle de usuários.');
  }
  let records: Array<StoredManagedUser | null>;
  if (isSharePointUsersListConfigured) {
    const [profiles, requests] = await Promise.all([
      listSharePointUserProfiles(),
      listSharePointUserRequests(),
    ]);
    const requestRecords: Array<StoredManagedUser | null> = [];
    for (const request of requests) {
      const authorId = valueText(request.createdBy?.user?.id);
      if (!authorId) continue;
      const authorLogin = await getSharePointUserLogin(authorId);
      requestRecords.push(parseSharePointRequest(request, authorLogin));
    }
    records = [
      ...profiles.map(parseSharePointProfile),
      ...requestRecords,
    ];
  } else {
    records = (await listWorkbookTableRows(separationWorkbookTables.users)).map(parseWorkbookRow);
  }
  const byLogin = new Map<string, StoredManagedUser[]>();
  records.forEach((user) => {
    if (!user) return;
    const group = byLogin.get(user.loginKey) ?? [];
    group.push(user);
    byLogin.set(user.loginKey, group);
  });

  const users: StoredManagedUser[] = [];
  for (const [loginKey, records] of byLogin) {
    const canonical = preferredRecord(records);
    const lastSeenAt = records.reduce(
      (latest, record) => record.lastSeenAt > latest ? record.lastSeenAt : latest,
      canonical.lastSeenAt,
    );
    canonical.lastSeenAt = lastSeenAt;
    if (loginKey === initialAdminKey) {
      canonical.profile = 'Admin';
      canonical.blockedViews = [];
    }
    users.push(canonical);
    if (!isSharePointUsersListConfigured) {
      for (const duplicate of records) {
        if (duplicate.storageId !== canonical.storageId && typeof duplicate.storageId === 'number') {
          await clearWorkbookTableRow(separationWorkbookTables.users, duplicate.storageId);
        }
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

function sharePointProfileFields(user: ManagedUser): Record<string, string> {
  return {
    Title: user.loginKey,
    Login: user.login,
    DisplayName: user.displayName,
    Profile: user.profile,
    BlockedViews: JSON.stringify(user.blockedViews),
    CreatedAt: user.createdAt,
    LastSeenAt: user.lastSeenAt,
  };
}

function sharePointRequestFields(user: ManagedUser, createdById: string): Record<string, string> {
  return {
    Title: user.loginKey,
    Login: user.login,
    DisplayName: user.displayName,
    CreatedById: createdById,
    CreatedAt: user.createdAt,
    LastSeenAt: user.lastSeenAt,
  };
}

function publicUser(user: StoredManagedUser): ManagedUser {
  const { storageId: _storageId, storageKind: _storageKind, ...record } = user;
  return record;
}

async function saveStoredUser(existing: StoredManagedUser, user: ManagedUser): Promise<void> {
  if (isSharePointUsersListConfigured) {
    if (existing.storageKind === 'request') {
      await createSharePointUserProfile(sharePointProfileFields(user));
      return;
    }
    if (existing.storageKind !== 'profile' || typeof existing.storageId !== 'string') {
      throw new Error('O cadastro retornou um identificador inválido para o usuário.');
    }
    await updateSharePointUserProfile(existing.storageId, sharePointProfileFields(user));
    return;
  }
  if (existing.storageKind !== 'workbook' || typeof existing.storageId !== 'number') {
    throw new Error('O cadastro retornou um identificador inválido para a planilha.');
  }
  await replaceWorkbookTableRow(separationWorkbookTables.users, existing.storageId, rowValues(user));
}

async function appendStoredUser(user: ManagedUser, createdById?: string): Promise<void> {
  if (isSharePointUsersListConfigured) {
    if (user.profile === 'Admin') {
      await createSharePointUserProfile(sharePointProfileFields(user));
    } else {
      if (!createdById) {
        throw new Error('Não foi possível confirmar a identidade Microsoft para registrar a solicitação de acesso.');
      }
      await createSharePointUserRequest(sharePointRequestFields(user, createdById));
    }
    return;
  }
  await appendWorkbookTableRow(separationWorkbookTables.users, rowValues(user));
}

async function updateSharePointUserActivity(
  user: ManagedUser,
  creatorId: string,
): Promise<void> {
  const requests = await listSharePointUserRequests();
  for (const request of requests) {
    const requestCreatorId = valueText(request.createdBy?.user?.id);
    if (!requestCreatorId || requestCreatorId.toLocaleLowerCase('en-US') !== creatorId.toLocaleLowerCase('en-US')) {
      continue;
    }
    const authorLogin = await getSharePointUserLogin(requestCreatorId);
    const parsedRequest = parseSharePointRequest(request, authorLogin);
    if (parsedRequest?.loginKey !== user.loginKey) continue;
    await updateSharePointUserRequest(
      request.id,
      sharePointRequestFields(user, creatorId),
    );
    return;
  }
  await createSharePointUserRequest(sharePointRequestFields(user, creatorId));
}

export async function registerUserLogin(login: string, displayName: string): Promise<ManagedUser> {
  if (!isSharePointUsersListConfigured && !isSharePointWorkbookConfigured) {
    throw new Error('Configure o site geral do SharePoint ou a planilha compartilhada para o controle de usuários.');
  }
  if (!initialAdminKey) {
    throw new Error('Configure VITE_INITIAL_ADMIN_LOGIN com o login do primeiro administrador antes de liberar o acesso ao sistema.');
  }
  const loginKey = normalizeLogin(login);
  if (!loginKey) throw new Error('A conta Microsoft não retornou um login válido.');
  const account = isSharePointUsersListConfigured ? await getSharePointAccount() : null;
  if (isSharePointUsersListConfigured && !account?.localAccountId) {
    throw new Error('Não foi possível confirmar a identidade Microsoft para registrar a solicitação de acesso.');
  }

  const users = await loadUniqueUsers();
  const existing = users.find((user) => user.loginKey === loginKey);
  const now = new Date().toISOString();
  if (existing) {
    if (isSharePointUsersListConfigured && existing.storageKind === 'request') {
      if (typeof existing.storageId !== 'string' || !account?.localAccountId) {
        throw new Error('O cadastro retornou um identificador inválido para a solicitação de acesso.');
      }
      const updatedRequest: ManagedUser = {
        ...publicUser(existing),
        login: login.trim(),
        displayName: displayName.trim() || existing.displayName,
        lastSeenAt: now,
      };
      await updateSharePointUserRequest(
        existing.storageId,
        sharePointRequestFields(updatedRequest, account.localAccountId),
      );
      return updatedRequest;
    }
    if (isSharePointUsersListConfigured && loginKey !== initialAdminKey) {
      if (!account?.localAccountId) {
        throw new Error('Não foi possível confirmar a identidade Microsoft para atualizar o último acesso.');
      }
      const activeUser = {
        ...publicUser(existing),
        lastSeenAt: now,
      };
      await updateSharePointUserActivity(activeUser, account.localAccountId);
      return activeUser;
    }
    const next: ManagedUser = {
      ...publicUser(existing),
      login: login.trim(),
      displayName: displayName.trim() || existing.displayName,
      profile: loginKey === initialAdminKey ? 'Admin' : existing.profile,
      blockedViews: loginKey === initialAdminKey ? [] : existing.blockedViews,
      lastSeenAt: now,
    };
    await saveStoredUser(existing, next);
    if (isSharePointUsersListConfigured && account?.localAccountId) {
      await updateSharePointUserActivity(next, account.localAccountId);
    }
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
  try {
    await appendStoredUser(newUser, account?.localAccountId);
  } catch (error) {
    let concurrentUser: StoredManagedUser | undefined;
    try {
      concurrentUser = (await loadUniqueUsers()).find((user) => user.loginKey === loginKey);
    } catch {
      throw error;
    }
    if (!concurrentUser) throw error;
    const concurrentUpdate: ManagedUser = {
      ...publicUser(concurrentUser),
      login: newUser.login,
      displayName: newUser.displayName,
      lastSeenAt: now,
    };
    if (isSharePointUsersListConfigured && concurrentUser.storageKind === 'request') {
      if (typeof concurrentUser.storageId !== 'string' || !account?.localAccountId) {
        throw new Error('O cadastro retornou um identificador inválido para a solicitação de acesso.');
      }
      await updateSharePointUserRequest(
        concurrentUser.storageId,
        sharePointRequestFields(concurrentUpdate, account.localAccountId),
      );
      return concurrentUpdate;
    }
    await saveStoredUser(concurrentUser, concurrentUpdate);
    return concurrentUpdate;
  }

  if (isSharePointUsersListConfigured && loginKey === initialAdminKey && account?.localAccountId) {
    await updateSharePointUserActivity(newUser, account.localAccountId);
  }
  const canonical = (await loadUniqueUsers()).find((user) => user.loginKey === loginKey);
  if (!canonical) throw new Error('O login foi registrado, mas não foi possível confirmar o perfil de acesso.');
  return publicUser(canonical);
}

export async function listManagedUsers(): Promise<ManagedUser[]> {
  if (!isSharePointUsersListConfigured && !isSharePointWorkbookConfigured) {
    throw new Error('Configure o site geral do SharePoint ou a planilha compartilhada para o controle de usuários.');
  }
  return (await loadUniqueUsers()).map(publicUser);
}

export async function saveManagedUserAccess(
  loginKey: string,
  profile: UserProfile,
  blockedViews: ManagedViewId[],
): Promise<ManagedUser> {
  if (!isSharePointUsersListConfigured && !isSharePointWorkbookConfigured) {
    throw new Error('Configure o site geral do SharePoint ou a planilha compartilhada para o controle de usuários.');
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
  await saveStoredUser(existing, updated);
  return updated;
}
