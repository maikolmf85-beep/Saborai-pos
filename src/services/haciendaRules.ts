import type { HaciendaReferenceCode, HaciendaReferenceDocumentType } from '../types/index.js';

export type { HaciendaReferenceCode, HaciendaReferenceDocumentType };
export type ReceptorIdentificationType = '01' | '02' | '03' | '04';
export type HaciendaDocumentType = 'FE' | 'TE' | 'NC' | 'ND';

export function normalizeHaciendaSequenceScope(
  branchCode: unknown,
  terminalCode: unknown,
  documentType: unknown
): { branchCode: string; terminalCode: string; documentType: HaciendaDocumentType } | null {
  const branch = String(branchCode ?? '');
  const terminal = String(terminalCode ?? '');
  if (!/^\d{1,3}$/.test(branch) || !/^\d{1,5}$/.test(terminal)) return null;
  if (!['FE', 'TE', 'NC', 'ND'].includes(String(documentType))) return null;
  return {
    branchCode: branch.padStart(3, '0'),
    terminalCode: terminal.padStart(5, '0'),
    documentType: String(documentType) as HaciendaDocumentType
  };
}

export const HACIENDA_REFERENCE_CODE_DESCRIPTIONS: Readonly<Record<HaciendaReferenceCode, string>> = {
  '01': 'Anula documento de referencia',
  '02': 'Corrige monto',
  '04': 'Referencia a otro documento',
  '05': 'Sustituye comprobante provisional por contingencia',
  '06': 'Devolución de mercancía',
  '07': 'Sustituye comprobante electrónico',
  '08': 'Factura endosada',
  '09': 'Nota de crédito financiera',
  '10': 'Nota de débito financiera',
  '11': 'Proveedor no domiciliado',
  '12': 'Nota de crédito financiera por exoneración posterior a la facturación',
  '13': 'Anula documento de referencia por error material',
  '14': 'Corrige monto por error material',
  '15': 'Sustituye comprobante electrónico por error material',
  '16': 'Sustituye comprobante electrónico rechazado',
  '17': 'Pago a comprobante electrónico (uso exclusivo de REP)',
  '99': 'Otros'
};

export const HACIENDA_REFERENCE_DOCUMENT_TYPE_CODES: Readonly<Record<HaciendaReferenceDocumentType, string>> = {
  FE: '01',
  TE: '04',
  '19': '19',
  '20': '20'
};

export function isHaciendaReferenceCode(value: unknown): value is HaciendaReferenceCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HACIENDA_REFERENCE_CODE_DESCRIPTIONS, value);
}

export function isHaciendaReferenceDocumentType(value: unknown): value is HaciendaReferenceDocumentType {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HACIENDA_REFERENCE_DOCUMENT_TYPE_CODES, value);
}

/** El código 17 es exclusivo de REP; la emisión REP no existe en el POS actual. */
export function validateHaciendaReferenceCode(value: unknown, supportsRep = false): string | null {
  if (!isHaciendaReferenceCode(value)) return 'El código de referencia no está reconocido en la estructura Hacienda V4.4.';
  if (value === '17' && !supportsRep) return 'El código 17 es exclusivo del Recibo Electrónico de Pago (REP), flujo no disponible en este POS.';
  return null;
}

export function normalizeReceptorIdentificacion(raw: unknown): string {
  return String(raw ?? '').trim().replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

export function validateReceptorIdentificacion(raw: unknown, tipo: ReceptorIdentificationType | string): string | null {
  const id = normalizeReceptorIdentificacion(raw);
  switch (tipo) {
    case '01':
      return /^[1-9]\d{8}$/.test(id) ? null : 'La cédula física debe tener 9 dígitos y no iniciar con cero.';
    case '02':
      return /^[A-Z0-9]{10}$/.test(id) ? null : 'La cédula jurídica debe tener 10 caracteres alfanuméricos.';
    case '03':
      return /^[1-9]\d{10,11}$/.test(id) ? null : 'El DIMEX debe tener 11 o 12 dígitos y no iniciar con cero.';
    case '04':
      return /^\d{10}$/.test(id) ? null : 'El NITE debe tener 10 dígitos.';
    default:
      return 'Seleccione un tipo de identificación válido para el receptor.';
  }
}

export function isValidP12Pin(pin: unknown): pin is string {
  if (typeof pin !== 'string') return false;
  return /^\d{4}$/.test(pin) || /^\d{14}$/.test(pin);
}

export function requireValidP12Pin(pin: unknown): string {
  if (!isValidP12Pin(pin)) throw new Error('El PIN .p12 debe tener exactamente 4 o 14 dígitos.');
  return pin;
}

export function claimInvoiceSideEffect(reference: string, processedReferences: Set<string>): boolean {
  if (!reference || processedReferences.has(reference)) return false;
  processedReferences.add(reference);
  return true;
}

export type HaciendaInvoiceEffect = 'UPDATE_TABLE' | 'PAYMENT' | 'DEDUCT_INVENTORY' | 'EMIT_INVOICE';

export function buildInvoiceEffectOperationId(
  tenantId: string,
  clave: string,
  effect: HaciendaInvoiceEffect
): string {
  if (!tenantId.trim() || !/^\d{50}$/.test(clave)) {
    throw new Error('Se requiere tenant y clave Hacienda de 50 dígitos para crear un ID idempotente.');
  }
  return `invoice_${effect.toLowerCase()}_${encodeURIComponent(tenantId.trim())}_${clave}`;
}

export interface HaciendaTaxLineInput {
  price: number;
  quantity: number;
  taxRate?: number;
  cabysCode?: string;
}

export interface HaciendaTaxLine {
  base: number;
  rate: number;
  tax: number;
}

export interface HaciendaTotals {
  lines: HaciendaTaxLine[];
  subtotal: number;
  taxTotal: number;
  taxByRate: Record<string, number>;
  service10: number;
  total: number;
}

export function roundHaciendaAmount(value: number): number {
  return Math.round((value + Number.EPSILON) * 100000) / 100000;
}

export function calculateHaciendaTotals(
  items: HaciendaTaxLineInput[],
  options: { simplified?: boolean; includeService10?: boolean; service10Amount?: number } = {}
): HaciendaTotals {
  const lines = items.map((item) => {
    const base = roundHaciendaAmount((Number(item.price) || 0) * (Number(item.quantity) || 0));
    const candidateRate = Number(item.taxRate) || 0;
    const rate = options.simplified ? 0 : Math.max(0, candidateRate);
    return { base, rate, tax: roundHaciendaAmount(base * rate) };
  });
  const subtotal = roundHaciendaAmount(lines.reduce((sum, line) => sum + line.base, 0));
  const taxTotal = roundHaciendaAmount(lines.reduce((sum, line) => sum + line.tax, 0));
  const taxByRate: Record<string, number> = {};
  for (const line of lines) {
    const key = String(line.rate);
    taxByRate[key] = roundHaciendaAmount((taxByRate[key] || 0) + line.tax);
  }
  const service10 = options.service10Amount !== undefined
    ? roundHaciendaAmount(Number(options.service10Amount) || 0)
    : options.includeService10
      ? Math.round(subtotal * 0.1)
      : 0;
  return {
    lines,
    subtotal,
    taxTotal,
    taxByRate,
    service10,
    total: roundHaciendaAmount(subtotal + taxTotal + service10)
  };
}
