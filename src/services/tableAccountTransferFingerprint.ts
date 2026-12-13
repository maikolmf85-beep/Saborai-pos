export interface FingerprintTableSnapshot {
  id: string;
  number: number;
  name: string;
  zone: string;
  seats: number;
  shape: 'square' | 'round' | 'bar';
  x: number;
  y: number;
  rotation: number;
}

export interface TableAccountTransferFingerprintInput {
  tenantId: string;
  operationId: string;
  branchCode: string;
  orderNumber: string;
  sourceTable: FingerprintTableSnapshot;
  destinationTable: FingerprintTableSnapshot;
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error('La huella requiere valores numéricos finitos.');
  return Number(value.toFixed(6)).toFixed(6);
}

function fingerprintParts(input: TableAccountTransferFingerprintInput): string[] {
  const tableParts = (table: FingerprintTableSnapshot) => [
    table.id.toLowerCase(),
    String(table.number),
    table.name.trim(),
    table.zone.trim(),
    String(table.seats),
    table.shape,
    canonicalNumber(table.x),
    canonicalNumber(table.y),
    canonicalNumber(table.rotation)
  ];
  return [
    input.tenantId.toLowerCase(),
    input.operationId.trim(),
    input.orderNumber.trim(),
    input.branchCode.trim(),
    ...tableParts(input.sourceTable),
    ...tableParts(input.destinationTable)
  ];
}

/** Length-prefix each UTF-8 field so delimiters or Unicode cannot make two requests collide. */
export function canonicalTableAccountTransferFingerprintInput(input: TableAccountTransferFingerprintInput): string {
  const encoder = new TextEncoder();
  return fingerprintParts(input)
    .map(value => `${encoder.encode(value).length}:${value}`)
    .join('|');
}

export async function createTableAccountTransferFingerprint(input: TableAccountTransferFingerprintInput): Promise<string> {
  const data = new TextEncoder().encode(canonicalTableAccountTransferFingerprintInput(input));
  if (!globalThis.crypto?.subtle) throw new Error('No está disponible SHA-256 para validar el traslado.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
