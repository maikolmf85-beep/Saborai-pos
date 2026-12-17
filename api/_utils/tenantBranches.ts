export type TenantBranchRecord = {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
};

type TenantBranchAdmin = {
  from(table: string): any;
};

const BRANCH_COLUMNS = 'id, tenant_id, code, name';

export function normalizeTenantBranchCode(value: unknown): string {
  return String(value || '001').replace(/[^0-9]/g, '').padStart(3, '0').slice(-3);
}

export async function ensureTenantBranch(
  admin: TenantBranchAdmin,
  tenantId: string,
  requestedCode: unknown
): Promise<TenantBranchRecord> {
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    throw new Error('El tenant autenticado no está disponible.');
  }

  const code = normalizeTenantBranchCode(requestedCode);
  const findExisting = () => admin.from('pos_branches')
    .select(BRANCH_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('code', code)
    .maybeSingle();

  const existing = await findExisting();
  if (existing.error) throw new Error('No se pudo verificar la sucursal existente.');
  if (existing.data) return existing.data as TenantBranchRecord;

  const inserted = await admin.from('pos_branches')
    .insert({
      tenant_id: tenantId,
      name: 'Sucursal Principal',
      code,
      timezone: 'America/Costa_Rica',
      currency: 'CRC',
      is_active: true
    })
    .select(BRANCH_COLUMNS)
    .single();

  if (!inserted.error && inserted.data) return inserted.data as TenantBranchRecord;

  // La restricción UNIQUE (tenant_id, code) hace idempotentes los reintentos concurrentes.
  if (inserted.error?.code === '23505') {
    const winner = await findExisting();
    if (!winner.error && winner.data) return winner.data as TenantBranchRecord;
  }

  throw new Error('No se pudo crear la sucursal principal.');
}
