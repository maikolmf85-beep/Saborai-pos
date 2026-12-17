export type TenantBranchClientRecord = {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
};

type TenantBranchFetch = (input: string, init?: RequestInit) => Promise<Response>;

function normalizeBranchCode(value: string): string {
  return String(value || '001').replace(/[^0-9]/g, '').padStart(3, '0').slice(-3);
}

export async function createTenantBranch(
  expectedTenantId: string,
  branchCode: string,
  token: string,
  request: TenantBranchFetch = fetch
): Promise<TenantBranchClientRecord> {
  if (!token.trim()) throw new Error('No hay una sesión autenticada para crear la sucursal.');

  const normalizedCode = normalizeBranchCode(branchCode);
  const response = await request('/api/tenant/profile', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ action: 'ensureBranch', branchCode: normalizedCode })
  });
  const result = await response.json().catch(() => null) as {
    success?: boolean;
    branch?: Partial<TenantBranchClientRecord>;
    error?: string;
  } | null;

  if (!response.ok || !result?.success || !result.branch) {
    throw new Error(result?.error || 'El servidor no confirmó la creación de la sucursal.');
  }
  if (typeof result.branch.id !== 'string'
      || result.branch.tenant_id !== expectedTenantId
      || result.branch.code !== normalizedCode
      || typeof result.branch.name !== 'string') {
    throw new Error('El servidor devolvió una sucursal que no coincide con este restaurante.');
  }

  return result.branch as TenantBranchClientRecord;
}
