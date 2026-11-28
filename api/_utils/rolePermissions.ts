// Backend checks this matrix against the persisted account or employee role, never a client-sent role.
// Employee identity is reloaded from the tenant-scoped roster for each request.
export const ROLE_PERMISSIONS = {
  haciendaSettings: ['ADMIN'],
  haciendaOperations: ['ADMIN', 'CAJERO'],
  haciendaHistory: ['ADMIN', 'CAJERO'],
  offlineSync: {
    UPDATE_TABLE: ['ADMIN', 'SALONERO', 'CAJERO', 'SALONERO_CAJA', 'WAITER'],
    TRANSFER_TABLE_ACCOUNT: ['ADMIN', 'SALONERO', 'CAJERO', 'SALONERO_CAJA', 'WAITER'],
    PAYMENT: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    DEDUCT_INVENTORY: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    EMIT_INVOICE: ['ADMIN', 'CAJERO'],
    DAILY_CASH_STATUS: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    OPEN_DAILY_CASH: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    CLOSE_DAILY_CASH: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    OPEN_CASH_SHIFT: ['ADMIN', 'CAJERO', 'SALONERO_CAJA'],
    CLOSE_CASH_SHIFT: ['ADMIN', 'CAJERO', 'SALONERO_CAJA']
  }
} as const;

export function hasRolePermission(role: unknown, allowedRoles: readonly string[]): boolean {
  return typeof role === 'string' && allowedRoles.includes(role);
}
