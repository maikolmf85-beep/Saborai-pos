export interface TableServiceStaffMember {
  name: string;
  role: string;
  active?: boolean;
}

const TABLE_SERVICE_ROLES = new Set(['ADMIN', 'SALONERO', 'SALONERO_CAJA', 'WAITER']);
const GENERIC_TABLE_SERVER_NAMES = new Set([
  'mesero general',
  'salonero general',
  'mesero',
  'salonero',
  'salonero encargado'
]);

function normalizeName(value: string | undefined): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es') : '';
}

export function isTableServiceRole(role: unknown): boolean {
  return typeof role === 'string' && TABLE_SERVICE_ROLES.has(role.toUpperCase());
}

export function getTableServiceStaff<T extends TableServiceStaffMember>(staffList: readonly T[]): T[] {
  return staffList.filter(staff => staff.active !== false && isTableServiceRole(staff.role));
}

export function isTableServiceServerName<T extends TableServiceStaffMember>(
  server: string | undefined,
  staffList: readonly T[],
  currentUser?: T | null
): boolean {
  const normalized = normalizeName(server);
  if (!normalized || GENERIC_TABLE_SERVER_NAMES.has(normalized)) return false;
  const candidates = currentUser ? [...staffList, currentUser] : staffList;
  return candidates.some(staff => staff.active !== false
    && isTableServiceRole(staff.role)
    && normalizeName(staff.name) === normalized);
}

export function isGenericTableServer(server: string | undefined): boolean {
  const normalized = normalizeName(server);
  return !normalized || GENERIC_TABLE_SERVER_NAMES.has(normalized);
}

export function requiresWaiterPin(
  tableStatus: string,
  assignedServer: string | undefined,
  selectedServer: string | undefined
): boolean {
  if (tableStatus === 'AVAILABLE' || isGenericTableServer(assignedServer)) return false;
  return normalizeName(assignedServer) !== normalizeName(selectedServer);
}

export function getDefaultTableServerName<T extends TableServiceStaffMember>(
  currentUser: T | null | undefined,
  staffList: readonly T[],
  fallback = 'Salonero Encargado'
): string {
  if (currentUser && currentUser.active !== false && isTableServiceRole(currentUser.role) && currentUser.name.trim()) {
    return currentUser.name.trim();
  }
  return getTableServiceStaff(staffList).find(staff => staff.name.trim())?.name.trim() || fallback;
}
