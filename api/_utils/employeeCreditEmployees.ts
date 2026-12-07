export interface CreditEmployee {
  id: string;
  name: string;
  active: boolean;
}

export interface PosEmployeeRow {
  external_id: unknown;
  name: unknown;
  is_active: unknown;
}

export interface CreditAccountEmployeeRow {
  employee_id: unknown;
  employee_name: unknown;
  status: unknown;
}

export function normalizeIndependentEmployeeName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('El nombre del funcionario es inválido.');
  const normalized = value.trim();
  if (!normalized || normalized.length > 120) throw new Error('El nombre del funcionario es inválido.');
  return normalized;
}

export function mergeCreditEmployees(
  posRows: PosEmployeeRow[],
  accountRows: CreditAccountEmployeeRow[]
): CreditEmployee[] {
  const merged = new Map<string, CreditEmployee>();
  for (const row of posRows) {
    const id = String(row.external_id ?? '');
    if (!id) continue;
    merged.set(id, {
      id,
      name: String(row.name || 'Colaborador'),
      active: row.is_active !== false
    });
  }
  for (const row of accountRows) {
    const id = String(row.employee_id ?? '');
    if (!id || merged.has(id)) continue;
    merged.set(id, {
      id,
      name: String(row.employee_name || 'Colaborador'),
      active: String(row.status || 'ACTIVE') === 'ACTIVE'
    });
  }
  return Array.from(merged.values());
}
