import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, LoaderCircle, RefreshCw, Save, UsersRound } from 'lucide-react';
import { listManagedUsers, saveManagedUserAccess } from '../../services/userAccessService';
import {
  PROFILE_DEFAULT_VIEWS,
  USER_ACCESS_GROUPS,
  USER_PROFILES,
  type ManagedUser,
  type ManagedViewId,
  type UserProfile,
} from '../../types/userAccess';

function formatLastSeen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR');
}

export function UserAccessControlPanel({ currentLogin }: { currentLogin: string }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [selectedLogin, setSelectedLogin] = useState('');
  const [search, setSearch] = useState('');
  const [profile, setProfile] = useState<UserProfile>('Pendente');
  const [blockedViews, setBlockedViews] = useState<ManagedViewId[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');

  async function refreshUsers() {
    setLoading(true);
    setErrorMessage('');
    try {
      const result = await listManagedUsers();
      setUsers(result);
      setSelectedLogin((current) =>
        result.some((user) => user.loginKey === current) ? current : result[0]?.loginKey ?? '',
      );
    } catch (error) {
      console.error('Falha ao carregar o controle de usuários:', error);
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível carregar os usuários.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshUsers();
  }, []);

  const selectedUser = users.find((user) => user.loginKey === selectedLogin);
  useEffect(() => {
    if (!selectedUser) return;
    setProfile(selectedUser.profile);
    setBlockedViews([...selectedUser.blockedViews]);
    setNotice('');
  }, [selectedUser?.loginKey, selectedUser?.profile, selectedUser?.blockedViews]);

  const filteredUsers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('pt-BR');
    return users.filter((user) =>
      !query ||
      user.displayName.toLocaleLowerCase('pt-BR').includes(query) ||
      user.login.toLocaleLowerCase('pt-BR').includes(query),
    );
  }, [users, search]);

  const allowedByProfile = new Set(PROFILE_DEFAULT_VIEWS[profile]);

  function toggleBlockedView(viewId: ManagedViewId, blocked: boolean) {
    setBlockedViews((current) => blocked
      ? [...new Set([...current, viewId])]
      : current.filter((item) => item !== viewId),
    );
  }

  async function saveAccess() {
    if (!selectedUser) return;
    setSaving(true);
    setErrorMessage('');
    setNotice('');
    try {
      const updated = await saveManagedUserAccess(selectedUser.loginKey, profile, blockedViews);
      setUsers((current) => current.map((user) => user.loginKey === updated.loginKey ? updated : user));
      setProfile(updated.profile);
      setBlockedViews(updated.blockedViews);
      setNotice(`Acesso atualizado para ${updated.displayName}.`);
    } catch (error) {
      console.error('Falha ao salvar o perfil do usuário:', error);
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível salvar as permissões.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-blue-50 p-2 text-blue-700"><UsersRound className="h-5 w-5" /></div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Controle de usuários</h2>
            <p className="text-sm text-slate-600">Logins Microsoft são cadastrados automaticamente uma única vez. Novos usuários ficam pendentes até receberem um perfil.</p>
          </div>
        </div>
        <button type="button" disabled={loading} onClick={() => void refreshUsers()} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60">
          {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Atualizar lista
        </button>
      </header>

      {errorMessage && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{errorMessage}</span>
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <div className="grid gap-4 xl:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.2fr)]">
        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900">Logins registrados ({users.length})</h3>
          </div>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por nome ou login" className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <div className="max-h-[520px] space-y-2 overflow-y-auto">
            {filteredUsers.map((user) => (
              <button
                key={user.loginKey}
                type="button"
                aria-pressed={selectedLogin === user.loginKey}
                onClick={() => setSelectedLogin(user.loginKey)}
                className={`w-full rounded-lg border p-3 text-left ${
                  selectedLogin === user.loginKey ? 'border-blue-500 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span className="block truncate text-sm font-semibold text-slate-900">{user.displayName}</span>
                <span className="mt-0.5 block truncate text-xs text-slate-600">{user.login}</span>
                <span className="mt-2 flex items-center justify-between gap-2 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-semibold ${user.profile === 'Pendente' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>{user.profile}</span>
                  <span className="text-slate-500">{formatLastSeen(user.lastSeenAt)}</span>
                </span>
              </button>
            ))}
            {!loading && filteredUsers.length === 0 && (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">Nenhum login encontrado.</p>
            )}
          </div>
        </section>

        <section className="space-y-4 rounded-lg border border-slate-200 p-3">
          {selectedUser ? (
            <>
              <div>
                <h3 className="font-semibold text-slate-900">Perfil e abas liberadas</h3>
                <p className="mt-1 break-all text-xs text-slate-600">{selectedUser.displayName} · {selectedUser.login}</p>
              </div>
              <label className="block text-sm font-medium text-slate-700">
                Perfil
                <select value={profile} onChange={(event) => setProfile(event.target.value as UserProfile)} disabled={selectedUser.loginKey === currentLogin.trim().toLocaleLowerCase('en-US')} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal disabled:bg-slate-100">
                  {USER_PROFILES.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
              {selectedUser.loginKey === currentLogin.trim().toLocaleLowerCase('en-US') && (
                <p className="text-xs text-slate-500">Seu próprio perfil não pode ser alterado nesta tela.</p>
              )}
              <div className="space-y-3">
                <h4 className="text-sm font-semibold text-slate-800">Bloquear abas adicionais</h4>
                <p className="text-xs text-slate-500">As abas liberadas pelo perfil aparecem abaixo. As demais ficam bloqueadas automaticamente pelo perfil.</p>
                {profile === 'Admin' && <p className="text-xs text-blue-700">O perfil Admin mantém acesso a todas as áreas e não recebe bloqueios adicionais.</p>}
                {USER_ACCESS_GROUPS.filter((group) => group.label !== 'Administração').map((group) => {
                  const eligibleViews = group.views.filter(({ id }) => allowedByProfile.has(id));
                  if (eligibleViews.length === 0) {
                    return (
                      <div key={group.label} className="rounded-md bg-slate-50 p-3">
                        <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{group.label}</h5>
                        <p className="text-xs text-slate-500">Não liberada pelo perfil selecionado.</p>
                      </div>
                    );
                  }
                  return (
                    <fieldset key={group.label} className="rounded-md border border-slate-200 p-3">
                      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-600">{group.label}</legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {eligibleViews.map((view) => (
                          <label key={view.id} className="flex items-center gap-2 text-sm text-slate-700">
                            <input
                              type="checkbox"
                              checked={blockedViews.includes(view.id)}
                              onChange={(event) => toggleBlockedView(view.id, event.target.checked)}
                              disabled={profile === 'Admin' || selectedUser.loginKey === currentLogin.trim().toLocaleLowerCase('en-US')}
                              className="h-4 w-4 rounded border-slate-300 text-blue-700"
                            />
                            Bloquear {view.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
              </div>
              <button type="button" disabled={saving || loading} onClick={() => void saveAccess()} className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60">
                {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {saving ? 'Salvando...' : 'Salvar acesso'}
              </button>
            </>
          ) : (
            <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">
              {loading ? 'Carregando logins...' : 'Selecione um login para definir o perfil e bloquear abas.'}
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
