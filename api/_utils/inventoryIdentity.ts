export type InventoryMenuCandidate = {
  id: string;
  name: string;
  branch_id: string | null;
};

export type InventoryIdentityResolution =
  | { status: 'resolved'; id: string }
  | { status: 'missing' }
  | { status: 'ambiguous' };

export class InventoryIdentityError extends Error {
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'InventoryIdentityError';
    this.code = code;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeInventoryIdentityName(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').trim().toLocaleLowerCase('en-US')
    : '';
}

export function resolveInventoryMenuCandidate(
  candidates: readonly InventoryMenuCandidate[],
  branchId: string,
  requestedName: unknown
): InventoryIdentityResolution {
  const normalizedName = normalizeInventoryIdentityName(requestedName);
  if (!normalizedName) return { status: 'missing' };

  const exactMatches = candidates.filter(candidate =>
    normalizeInventoryIdentityName(candidate.name) === normalizedName
  );
  const branchMatches = exactMatches.filter(candidate => candidate.branch_id === branchId);
  if (branchMatches.length > 1) return { status: 'ambiguous' };
  if (branchMatches.length === 1) return { status: 'resolved', id: branchMatches[0].id };

  const tenantSharedMatches = exactMatches.filter(candidate => candidate.branch_id === null);
  if (tenantSharedMatches.length > 1) return { status: 'ambiguous' };
  if (tenantSharedMatches.length === 1) return { status: 'resolved', id: tenantSharedMatches[0].id };
  return { status: 'missing' };
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_*]/g, character => `\\${character}`);
}

function throwResolutionError(resolution: InventoryIdentityResolution): never {
  if (resolution.status === 'ambiguous') {
    throw new InventoryIdentityError(
      'Hay más de un producto remoto con ese nombre en la sucursal; no se descontó inventario.',
      'INVENTORY_IDENTITY_AMBIGUOUS'
    );
  }
  throw new InventoryIdentityError(
    'No se encontró un producto remoto inequívoco para descontar inventario.',
    'INVENTORY_IDENTITY_NOT_FOUND'
  );
}

async function queryByName(
  client: any,
  tenantId: string,
  branchId: string,
  name: string,
  branchScope: 'branch' | 'shared'
): Promise<InventoryMenuCandidate[]> {
  let query = client
    .from('pos_menu_items')
    .select('id, name, branch_id')
    .eq('tenant_id', tenantId);
  query = branchScope === 'branch'
    ? query.eq('branch_id', branchId)
    : query.is('branch_id', null);
  const { data, error } = await query.ilike('name', escapeLikePattern(name)).limit(2);
  if (error) {
    throw new InventoryIdentityError(
      'No se pudo resolver el producto remoto para inventario.',
      'INVENTORY_IDENTITY_LOOKUP_FAILED'
    );
  }
  return Array.isArray(data) ? data as InventoryMenuCandidate[] : [];
}

/**
 * Resolves a local catalog identity only within its tenant and operating branch.
 * A UUID is trusted only after its remote row is found in that scope. Legacy local
 * IDs fall back to an exact normalized name only when that name is unique.
 */
export async function resolveCloudMenuItemId(
  client: any,
  tenantId: string,
  branchId: string,
  localMenuItemId: unknown,
  localName: unknown
): Promise<string> {
  if (typeof localMenuItemId === 'string' && UUID_PATTERN.test(localMenuItemId)) {
    const { data, error } = await client
      .from('pos_menu_items')
      .select('id, branch_id')
      .eq('id', localMenuItemId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) {
      throw new InventoryIdentityError(
        'No se pudo verificar el ID remoto del producto.',
        'INVENTORY_IDENTITY_LOOKUP_FAILED'
      );
    }
    if (data && (data.branch_id === null || data.branch_id === branchId)) return data.id;
  }

  const name = typeof localName === 'string' ? localName.trim() : '';
  if (!normalizeInventoryIdentityName(name)) {
    throwResolutionError({ status: 'missing' });
  }
  const branchCandidates = await queryByName(client, tenantId, branchId, name, 'branch');
  const branchResolution = resolveInventoryMenuCandidate(branchCandidates, branchId, name);
  if (branchResolution.status === 'resolved') return branchResolution.id;
  if (branchResolution.status === 'ambiguous') throwResolutionError(branchResolution);

  const sharedCandidates = await queryByName(client, tenantId, branchId, name, 'shared');
  const sharedResolution = resolveInventoryMenuCandidate(sharedCandidates, branchId, name);
  if (sharedResolution.status === 'resolved') return sharedResolution.id;
  throwResolutionError(sharedResolution);
}
