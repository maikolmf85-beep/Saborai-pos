export const ORDER_PAYMENT_METHODS = new Set(['CASH', 'CARD', 'SINPE', 'MIXED', 'CREDIT']);

export interface NormalizedOrderPayment {
  amount: number;
  method: string;
  provider: string;
  reference?: string;
}

export interface NormalizedOrderPaymentRequest {
  orderNumber: string;
  accountId: string;
  payments: NormalizedOrderPayment[];
  total: number;
  closeOrder: boolean;
}

function amountInCents(value: unknown, label: string): { amount: number; cents: number } {
  const amount = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 999999999999.99) {
    throw new Error(`${label} debe ser un importe positivo válido.`);
  }
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 1e-7) {
    throw new Error(`${label} no puede tener más de dos decimales.`);
  }
  return { amount: cents / 100, cents };
}

export function normalizeOrderPaymentRequest(input: unknown): NormalizedOrderPaymentRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('El payload de pago no es válido.');
  }
  const payload = input as Record<string, unknown>;
  const orderNumber = typeof payload.orderNumber === 'string' ? payload.orderNumber.trim() : '';
  if (!orderNumber || orderNumber.length > 80) throw new Error('El pago no contiene un número de orden válido.');

  const rawAccountId = payload.accountId ?? 'ALL';
  const accountId = rawAccountId === 'ALL'
    ? 'ALL'
    : typeof rawAccountId === 'number' && Number.isSafeInteger(rawAccountId) && rawAccountId > 0
      ? String(rawAccountId)
      : typeof rawAccountId === 'string' && /^[1-9][0-9]{0,8}$/.test(rawAccountId)
        ? rawAccountId
        : '';
  if (!accountId) throw new Error('La cuenta del pago no es válida.');

  if (!Array.isArray(payload.payments) || payload.payments.length === 0 || payload.payments.length > 20) {
    throw new Error('El pago debe incluir un desglose válido.');
  }

  let paymentsCents = 0;
  const payments = payload.payments.map((rawPayment, index) => {
    if (!rawPayment || typeof rawPayment !== 'object' || Array.isArray(rawPayment)) {
      throw new Error(`El medio de pago ${index + 1} no es válido.`);
    }
    const payment = rawPayment as Record<string, unknown>;
    const normalizedAmount = amountInCents(payment.amount, `El importe ${index + 1}`);
    const method = typeof payment.method === 'string' ? payment.method : '';
    if (!ORDER_PAYMENT_METHODS.has(method)) throw new Error(`El medio de pago ${index + 1} no está permitido.`);
    paymentsCents += normalizedAmount.cents;
    return {
      amount: normalizedAmount.amount,
      method,
      provider: typeof payment.provider === 'string' ? payment.provider.trim().slice(0, 80) : 'POS_SERVER_VALIDATED',
      ...(typeof payment.reference === 'string' && payment.reference.trim()
        ? { reference: payment.reference.trim().slice(0, 160) }
        : {})
    };
  });

  const total = payload.total === undefined
    ? paymentsCents / 100
    : amountInCents(payload.total, 'El total declarado').amount;
  if (Math.round(total * 100) !== paymentsCents) {
    throw new Error('La suma del desglose no coincide con el total del pago.');
  }

  return {
    orderNumber,
    accountId,
    payments,
    total,
    closeOrder: payload.closeOrder === true
  };
}
