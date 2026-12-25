// Role and device permission model. Effective scope is always
// (staff grants for the location) ∩ (device scope), computed on the server for every request.

export const PERMISSIONS = [
  'business.manage',
  'team.manage',
  'team.kitchen',
  'devices.manage',
  'pos.manage',
  'config.manage',
  'recipes.manage',
  'inventory.view',
  'inventory.manage',
  'inventory.correct',
  'kitchen.view',
  'kitchen.work',
  'expedite.view',
  'kitchen.handoff',
  'kitchen.resolve',
  'kitchen.remake',
  'orders.view',
  'exceptions.manage',
  'audit.view',
  'export.run',
  'diagnostics.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type Role = 'owner' | 'manager' | 'kitchen' | 'expediter' | 'support';
export type DeviceMode = 'station' | 'expediter' | 'manager';

const MANAGER: Permission[] = [
  // New PINs for kitchen and pass staff, and removing one who left. Nobody else's access.
  'team.kitchen',
  'devices.manage',
  'config.manage',
  'recipes.manage',
  'inventory.view',
  'inventory.manage',
  'inventory.correct',
  'kitchen.view',
  'kitchen.work',
  'expedite.view',
  'kitchen.handoff',
  'kitchen.resolve',
  'kitchen.remake',
  'orders.view',
  'exceptions.manage',
  'audit.view',
  'export.run',
  'diagnostics.view',
];

/** Default grant offered when inviting someone into a role. The stored grant is what counts. */
export const ROLE_DEFAULTS: Record<Role, Permission[]> = {
  owner: [...PERMISSIONS],
  manager: MANAGER,
  kitchen: ['kitchen.work'],
  // The pass decides what happens to an item the POS changed mid-cook. Ordering a remake stays an extra grant.
  expediter: ['expedite.view', 'kitchen.view', 'orders.view', 'kitchen.handoff', 'kitchen.resolve'],
  support: [],
};

/** The most a role may ever be granted. Pairing or inviting can never exceed this. */
export const ROLE_CEILING: Record<Role, Permission[]> = {
  owner: [...PERMISSIONS],
  manager: [...MANAGER, 'team.manage', 'pos.manage'],
  kitchen: ['kitchen.work', 'kitchen.view'],
  expediter: ['expedite.view', 'kitchen.view', 'orders.view', 'kitchen.handoff', 'kitchen.resolve', 'kitchen.remake', 'kitchen.work'],
  support: ['diagnostics.view'],
};

/** What a paired device allows at most, whoever unlocks it. A station tablet never carries owner access. */
export const DEVICE_CEILING: Record<DeviceMode, Permission[] | 'all'> = {
  station: ['kitchen.work', 'kitchen.view'],
  expediter: ['expedite.view', 'kitchen.view', 'kitchen.work', 'orders.view', 'kitchen.handoff', 'kitchen.resolve', 'kitchen.remake'],
  manager: 'all',
};

export interface Scope {
  requestId: string;
  sessionId: string;
  userId: string;
  userName: string;
  businessId: string;
  locationId: string;
  membershipId: string;
  role: Role;
  deviceId: string | null;
  /** A kitchen screen left alone: tickets can still be read, and acting takes a PIN. */
  pinRequired?: boolean;
  permissions: Set<Permission>;
  /** null means every station at the location; otherwise the only stations this scope may act on. */
  stationIds: string[] | null;
}

export function intersectStations(a: string[] | null, b: string[] | null): string[] | null {
  if (a === null) return b;
  if (b === null) return a;
  const set = new Set(b);
  return a.filter((x) => set.has(x));
}

export function effectivePermissions(granted: Permission[], role: Role, device: { mode: DeviceMode } | null): Set<Permission> {
  const ceiling = new Set(ROLE_CEILING[role]);
  let out = granted.filter((p) => ceiling.has(p));
  if (device) {
    const cap = DEVICE_CEILING[device.mode];
    if (cap !== 'all') {
      const capSet = new Set(cap);
      out = out.filter((p) => capSet.has(p));
    }
  }
  return new Set(out);
}

export function canSeeStation(scope: Scope, stationId: string): boolean {
  return scope.stationIds === null || scope.stationIds.includes(stationId);
}

/** Location-wide kitchen visibility (expediter and management views). */
export function seesWholeKitchen(scope: Scope): boolean {
  return scope.stationIds === null && (scope.permissions.has('expedite.view') || scope.permissions.has('kitchen.view'));
}

/** What lets somebody set the PIN of a person with this role. */
export const pinPermissions = (role: string): Permission[] => (role === 'kitchen' || role === 'expediter' ? ['team.manage', 'team.kitchen'] : ['team.manage']);
