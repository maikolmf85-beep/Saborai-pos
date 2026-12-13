import { createTableAccountTransferFingerprint } from '../../src/services/tableAccountTransferFingerprint.js';

export interface ValidatedTransferTableSnapshot {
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

export interface ValidatedTableAccountTransferPayload {
  branchCode: string;
  orderNumber: string;
  sourceTable: ValidatedTransferTableSnapshot;
  destinationTable: ValidatedTransferTableSnapshot;
  fingerprint: string;
}

const TABLE_KEYS = ['id', 'number', 'name', 'zone', 'seats', 'shape', 'x', 'y', 'rotation'];
const PAYLOAD_KEYS = ['branchCode', 'orderNumber', 'sourceTable', 'destinationTable', 'fingerprint'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === expected.length && actual.every((key, index) => key === [...expected].sort()[index]);
}

function readTableSnapshot(value: unknown, label: string): ValidatedTransferTableSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Los datos de ${label} no son válidos.`);
  }
  const source = value as Record<string, unknown>;
  if (!exactKeys(source, TABLE_KEYS)) throw new Error(`La estructura completa de ${label} no es válida.`);
  const id = typeof source.id === 'string' ? source.id.trim().toLowerCase() : '';
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  const zone = typeof source.zone === 'string' ? source.zone.trim() : '';
  const number = source.number;
  const seats = source.seats;
  const x = source.x;
  const y = source.y;
  const rotation = source.rotation;
  const shape = source.shape;
  if (!UUID_PATTERN.test(id)
    || !name || name.length > 120 || !zone || zone.length > 120
    || typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 999999
    || typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1 || seats > 50
    || (shape !== 'square' && shape !== 'round' && shape !== 'bar')
    || typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 100
    || typeof y !== 'number' || !Number.isFinite(y) || y < 0 || y > 100
    || typeof rotation !== 'number' || !Number.isFinite(rotation) || Math.abs(rotation) > 3600) {
    throw new Error(`La estructura completa de ${label} no es válida.`);
  }
  return { id, number, name, zone, seats, shape, x, y, rotation };
}

export async function validateTableAccountTransferPayload(
  tenantId: string,
  operationId: string,
  value: unknown
): Promise<ValidatedTableAccountTransferPayload> {
  if (!UUID_PATTERN.test(tenantId) || !operationId.trim() || operationId.length > 160) {
    throw new Error('El tenant o identificador de operación del traslado no son válidos.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('La solicitud completa del traslado no es válida.');
  }
  const payload = value as Record<string, unknown>;
  if (!exactKeys(payload, PAYLOAD_KEYS)) throw new Error('La estructura completa del traslado no es válida.');
  const orderNumber = typeof payload.orderNumber === 'string' ? payload.orderNumber.trim() : '';
  const branchCode = typeof payload.branchCode === 'string' ? payload.branchCode.trim() : '';
  const sourceTable = readTableSnapshot(payload.sourceTable, 'mesa origen');
  const destinationTable = readTableSnapshot(payload.destinationTable, 'mesa destino');
  if (!orderNumber || orderNumber.length > 80 || !/^\d{3}$/.test(branchCode)) {
    throw new Error('La cuenta o sucursal del traslado no son válidas.');
  }
  if (sourceTable.id === destinationTable.id || sourceTable.number === destinationTable.number) {
    throw new Error('La mesa destino debe ser distinta de la mesa origen.');
  }
  const suppliedFingerprint = typeof payload.fingerprint === 'string' ? payload.fingerprint : '';
  if (!/^[0-9a-f]{64}$/.test(suppliedFingerprint)) {
    throw new Error('La huella completa del traslado es requerida.');
  }
  const expectedFingerprint = await createTableAccountTransferFingerprint({
    tenantId,
    operationId,
    orderNumber,
    branchCode,
    sourceTable,
    destinationTable
  });
  if (expectedFingerprint !== suppliedFingerprint) {
    throw new Error('La huella del traslado no coincide con el payload completo.');
  }
  return { branchCode, orderNumber, sourceTable, destinationTable, fingerprint: expectedFingerprint };
}

function readPositionNumber(position: Record<string, unknown>, field: string): number {
  const value = position[field];
  if (value === undefined || value === null || value === '') return 0;
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) throw new Error('La posición autoritativa de la mesa no es válida.');
  return number;
}

function readAuthoritativeTable(row: any): ValidatedTransferTableSnapshot {
  const position = row.position && typeof row.position === 'object' && !Array.isArray(row.position)
    ? row.position as Record<string, unknown>
    : {};
  const shape = position.shape === 'round' || position.shape === 'bar' ? position.shape : 'square';
  return {
    id: String(row.id || '').toLowerCase(),
    number: Number(row.table_number),
    name: String(row.name || '').trim(),
    zone: String(row.zone || '').trim(),
    seats: Number(row.seats),
    shape,
    x: readPositionNumber(position, 'x'),
    y: readPositionNumber(position, 'y'),
    rotation: readPositionNumber(position, 'rotation')
  };
}

export async function verifyAuthoritativeTableAccountTransferFingerprint(
  tenantId: string,
  operationId: string,
  transfer: ValidatedTableAccountTransferPayload,
  db: any
): Promise<void> {
  const auditResult = await db.from('pos_audit_events')
    .select('action, metadata')
    .eq('tenant_id', tenantId)
    .eq('request_id', operationId)
    .maybeSingle();
  if (auditResult.error) throw new Error('No se pudo verificar la idempotencia del traslado en el servidor.');
  if (auditResult.data) {
    if (auditResult.data.action !== 'TABLE_ACCOUNT_TRANSFER'
      || auditResult.data.metadata?.payloadFingerprint !== transfer.fingerprint) {
      throw new Error('El identificador de operación ya fue usado con otra huella.');
    }
    return;
  }

  const branchResult = await db.from('pos_branches')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('code', transfer.branchCode)
    .eq('is_active', true)
    .maybeSingle();
  if (branchResult.error || !branchResult.data?.id) {
    throw new Error('La sucursal de la solicitud no está activa en el servidor.');
  }

  const tableIds = [transfer.sourceTable.id, transfer.destinationTable.id];
  const tableResult = await db.from('pos_tables')
    .select('id, branch_id, table_number, name, zone, seats, position')
    .eq('tenant_id', tenantId)
    .eq('branch_id', branchResult.data.id)
    .in('id', tableIds);
  if (tableResult.error || !Array.isArray(tableResult.data) || tableResult.data.length !== 2
    || tableResult.data.some((row: any) => row.branch_id !== branchResult.data.id)) {
    throw new Error('No se pudieron confirmar las dos mesas en la sucursal activa del servidor.');
  }
  const rowsById = new Map<string, any>(tableResult.data.map((row: any) => [String(row.id).toLowerCase(), row]));
  const sourceRow = rowsById.get(transfer.sourceTable.id);
  const destinationRow = rowsById.get(transfer.destinationTable.id);
  if (!sourceRow || !destinationRow) throw new Error('La sucursal activa no contiene las dos mesas solicitadas.');

  const authoritativeFingerprint = await createTableAccountTransferFingerprint({
    tenantId,
    operationId,
    orderNumber: transfer.orderNumber,
    branchCode: transfer.branchCode,
    sourceTable: readAuthoritativeTable(sourceRow),
    destinationTable: readAuthoritativeTable(destinationRow)
  });
  if (authoritativeFingerprint !== transfer.fingerprint) {
    throw new Error('La huella del traslado no coincide con las mesas y posiciones autoritativas del servidor.');
  }
}
