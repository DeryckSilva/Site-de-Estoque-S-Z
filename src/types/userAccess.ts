export const USER_PROFILES = [
  'Pendente',
  'Admin',
  'Suporte',
  'Supervisão',
  'Diretoria',
  'Laboratório',
  'Logística',
] as const;

export type UserProfile = typeof USER_PROFILES[number];

export const USER_ACCESS_GROUPS = [
  {
    label: 'Estoque',
    views: [
      { id: 'mapeamento_producao', label: 'Mapeamento de Produção' },
      { id: 'wms', label: 'WMS · PLP e serializados' },
      { id: 'mapeamento_ao_vivo', label: 'Mapa ao vivo do estoque' },
      { id: 'posicao_estoque', label: 'Posição de Estoque' },
    ],
  },
  {
    label: 'Produção',
    views: [
      { id: 'ordens_producao', label: 'Painel de Pedidos' },
      { id: 'pre_saida', label: 'Pré-saída' },
      { id: 'separacao_producao', label: 'Separação de pedidos' },
      { id: 'assinaturas', label: 'Assinatura da retirada' },
      { id: 'retirada_interativa', label: 'Retirada pelo tablet' },
    ],
  },
  {
    label: 'Suporte',
    views: [{ id: 'suporte_n2', label: 'Suporte N2' }],
  },
  {
    label: 'Logística',
    views: [{ id: 'fila_suporte_n2_logistica', label: 'Fila N2 · Logística' }],
  },
  {
    label: 'Outras áreas',
    views: [
      { id: 'painel', label: 'Painel' },
      { id: 'suprimentos', label: 'Suprimentos' },
      { id: 'itens', label: 'Itens' },
      { id: 'relatorios', label: 'Relatórios' },
    ],
  },
  {
    label: 'Administração',
    views: [{ id: 'controle_usuarios', label: 'Controle de usuários' }],
  },
] as const;

export type ManagedViewId = typeof USER_ACCESS_GROUPS[number]['views'][number]['id'];

const INVENTORY_VIEWS: ManagedViewId[] = USER_ACCESS_GROUPS[0].views.map(({ id }) => id);
const PRODUCTION_VIEWS: ManagedViewId[] = USER_ACCESS_GROUPS[1].views.map(({ id }) => id);
const SUPPORT_VIEWS: ManagedViewId[] = USER_ACCESS_GROUPS[2].views.map(({ id }) => id);
const LOGISTICS_SUPPORT_VIEWS: ManagedViewId[] = USER_ACCESS_GROUPS[3].views.map(({ id }) => id);
const OTHER_VIEWS: ManagedViewId[] = USER_ACCESS_GROUPS[4].views.map(({ id }) => id);
const USER_ADMIN_VIEW: ManagedViewId[] = USER_ACCESS_GROUPS[5].views.map(({ id }) => id);
const ALL_NON_ADMIN_VIEWS: ManagedViewId[] = [
  ...INVENTORY_VIEWS,
  ...PRODUCTION_VIEWS,
  ...SUPPORT_VIEWS,
  ...OTHER_VIEWS,
];

export const PROFILE_DEFAULT_VIEWS: Record<UserProfile, readonly ManagedViewId[]> = {
  Pendente: [],
  Admin: [...ALL_NON_ADMIN_VIEWS, ...LOGISTICS_SUPPORT_VIEWS, ...USER_ADMIN_VIEW],
  Suporte: SUPPORT_VIEWS,
  Supervisão: ALL_NON_ADMIN_VIEWS,
  Diretoria: ALL_NON_ADMIN_VIEWS,
  Laboratório: [...PRODUCTION_VIEWS, ...SUPPORT_VIEWS],
  Logística: [...INVENTORY_VIEWS, ...PRODUCTION_VIEWS, ...LOGISTICS_SUPPORT_VIEWS],
};

export interface ManagedUser {
  loginKey: string;
  login: string;
  displayName: string;
  profile: UserProfile;
  blockedViews: ManagedViewId[];
  createdAt: string;
  lastSeenAt: string;
}
