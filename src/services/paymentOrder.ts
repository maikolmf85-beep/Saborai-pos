export interface PaymentLineItem {
  id: string;
  quantity: number;
}

export function buildOrderPaymentOperationId(tenantId: string, orderNumber: string, accountId: number | 'ALL' | string): string {
  const normalizedTenantId = tenantId.trim();
  const normalizedOrderNumber = orderNumber.trim();
  const normalizedAccountId = String(accountId);
  if (!normalizedTenantId || !normalizedOrderNumber || normalizedOrderNumber.length > 80) {
    throw new Error('Se requiere tenant y orden para crear una clave de pago estable.');
  }
  if (normalizedAccountId !== 'ALL' && !/^[1-9][0-9]{0,8}$/.test(normalizedAccountId)) {
    throw new Error('La subcuenta del pago no es válida.');
  }
  const operationId = `order_payment:${normalizedTenantId}:${normalizedOrderNumber}:${normalizedAccountId}`;
  if (operationId.length > 160) throw new Error('La clave idempotente del pago es demasiado larga.');
  return operationId;
}

export function isWholeOrderPayment(
  accountId: number | 'ALL',
  allItems: readonly PaymentLineItem[],
  paidItems: readonly PaymentLineItem[]
): boolean {
  if (allItems.length === 0 || paidItems.length === 0) return false;
  if (accountId === 'ALL') return true;

  const paidQuantities = new Map<string, number>();
  for (const item of paidItems) {
    paidQuantities.set(item.id, (paidQuantities.get(item.id) || 0) + item.quantity);
  }

  return allItems.every(item => (paidQuantities.get(item.id) || 0) >= item.quantity);
}
