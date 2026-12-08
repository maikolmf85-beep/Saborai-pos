export interface PaymentLineItem {
  id: string;
  quantity: number;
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
