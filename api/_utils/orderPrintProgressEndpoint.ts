import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  acknowledgeOrderPrintDestinationBatch,
  createEmptyOrderPrintDestinationProgress,
  isOrderPrintDestinationProgress,
  isPendingOrderPrintBatch,
  type OrderPrintDestinationProgress,
  type OrderPrintStation,
  type PendingOrderPrintBatch
} from '../../src/services/orderPrintProgress.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from './security.js';
import { ROLE_PERMISSIONS } from './rolePermissions.js';
import { supabaseAdmin } from './supabase.js';

const TABLE = 'pos_order_print_progress';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Row = {
  state: OrderPrintDestinationProgress;
  state_version: number | string;
  lease_token: string | null;
  lease_until: string | null;
};
type RequestKey = { tenantId: string; orderKey: string; station: OrderPrintStation; printerId: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validRequestKey(body: Record<string, unknown>, tenantId: string): RequestKey | null {
  const requestedTenantId = typeof body.tenantId === 'string' ? body.tenantId : tenantId;
  const orderKey = typeof body.orderKey === 'string' ? body.orderKey : '';
  const station = body.station;
  const printerId = typeof body.printerId === 'string' ? body.printerId : '';
  if (requestedTenantId !== tenantId || !UUID_PATTERN.test(tenantId)) return null;
  if (!orderKey.trim() || orderKey.length > 200) return null;
  if (station !== 'cocina' && station !== 'bar') return null;
  if (!printerId.trim() || printerId.length > 320) return null;
  return { tenantId, orderKey, station, printerId };
}

function versionOf(row: Row): number {
  const version = Number(row.state_version);
  return Number.isSafeInteger(version) && version >= 0 ? version : -1;
}

function rowQuery(key: RequestKey) {
  return supabaseAdmin.from(TABLE)
    .select('state,state_version,lease_token,lease_until')
    .eq('tenant_id', key.tenantId)
    .eq('order_key', key.orderKey)
    .eq('station', key.station)
    .eq('printer_id', key.printerId);
}

async function readRow(key: RequestKey): Promise<Row | null> {
  const result = await rowQuery(key).maybeSingle();
  if (result.error) throw new Error('No se pudo leer el estado compartido de impresión.');
  return result.data as Row | null;
}

async function ensureRow(key: RequestKey, seedState: OrderPrintDestinationProgress): Promise<Row> {
  const existing = await readRow(key);
  if (existing) return existing;

  const inserted = await supabaseAdmin.from(TABLE).insert({
    ...key,
    state: seedState,
    state_version: 0
  }).select('state,state_version,lease_token,lease_until').maybeSingle();
  if (!inserted.error && inserted.data) return inserted.data as Row;

  // Otro terminal pudo crear primero la fila única del destino.
  const raced = await readRow(key);
  if (raced) return raced;
  throw new Error('No se pudo inicializar el estado compartido de impresión.');
}

async function updateRow(
  key: RequestKey,
  expectedVersion: number,
  patch: Record<string, unknown>,
  leaseToken?: string
): Promise<Row | null> {
  let query = supabaseAdmin.from(TABLE)
    .update({ ...patch, state_version: expectedVersion + 1, updated_at: new Date().toISOString() })
    .eq('tenant_id', key.tenantId)
    .eq('order_key', key.orderKey)
    .eq('station', key.station)
    .eq('printer_id', key.printerId)
    .eq('state_version', expectedVersion);
  if (leaseToken) query = query.eq('lease_token', leaseToken);
  const result = await query.select('state,state_version,lease_token,lease_until').maybeSingle();
  if (result.error) throw new Error('No se pudo actualizar el estado compartido de impresión.');
  return result.data as Row | null;
}

function sharedResponse(row: Row) {
  return { state: row.state, version: versionOf(row) };
}

async function handleRead(body: Record<string, unknown>, key: RequestKey, res: VercelResponse) {
  const seedState = body.seedState;
  if (!isOrderPrintDestinationProgress(seedState)) {
    return res.status(422).json({ error: 'El estado inicial de impresión no es válido.' });
  }
  const row = await ensureRow(key, seedState);
  if (versionOf(row) < 0 || !isOrderPrintDestinationProgress(row.state)) {
    return res.status(500).json({ error: 'El estado compartido de impresión está dañado.' });
  }
  return res.status(200).json({ status: 'ready', ...sharedResponse(row) });
}

async function handleClaim(body: Record<string, unknown>, key: RequestKey, res: VercelResponse) {
  const expectedVersion = body.expectedVersion;
  const leaseToken = typeof body.leaseToken === 'string' ? body.leaseToken : '';
  const proposedBatch = body.pendingBatch;
  if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0 || !UUID_PATTERN.test(leaseToken)) {
    return res.status(422).json({ error: 'La reserva de impresión no contiene una versión o token válidos.' });
  }
  if (proposedBatch !== undefined && !isPendingOrderPrintBatch(proposedBatch)) {
    return res.status(422).json({ error: 'El lote de impresión propuesto no es válido.' });
  }

  const row = await readRow(key);
  if (!row || !isOrderPrintDestinationProgress(row.state) || versionOf(row) < 0) {
    return res.status(409).json({ error: 'El estado compartido cambió; vuelve a cargarlo antes de reservar el lote.' });
  }
  const version = versionOf(row);
  if (version !== expectedVersion) {
    return res.status(200).json({ status: 'conflict', ...sharedResponse(row) });
  }
  if (row.lease_until && new Date(row.lease_until).getTime() > Date.now() && row.lease_token !== leaseToken) {
    return res.status(200).json({ status: 'busy', ...sharedResponse(row) });
  }

  let state = row.state;
  if (state.pendingBatch) {
    if (proposedBatch !== undefined) {
      return res.status(422).json({ error: 'Ya existe un lote pendiente; solo se permite reclamar ese mismo lote.' });
    }
  } else if (proposedBatch !== undefined) {
    state = {
      ...state,
      pendingBatch: proposedBatch as PendingOrderPrintBatch
    };
  } else {
    return res.status(200).json({ status: 'no_work', ...sharedResponse(row) });
  }

  const claimed = await updateRow(key, version, {
    state,
    lease_token: leaseToken,
    lease_until: new Date(Date.now() + 60_000).toISOString()
  });
  if (!claimed) {
    const latest = await readRow(key);
    return res.status(200).json(latest
      ? { status: 'conflict', ...sharedResponse(latest) }
      : { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 });
  }
  return res.status(200).json({ status: 'claimed', ...sharedResponse(claimed), leaseToken });
}

async function handleAcknowledge(body: Record<string, unknown>, key: RequestKey, res: VercelResponse) {
  const expectedVersion = body.expectedVersion;
  const leaseToken = typeof body.leaseToken === 'string' ? body.leaseToken : '';
  const printJobId = typeof body.printJobId === 'string' ? body.printJobId : '';
  if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0
    || !UUID_PATTERN.test(leaseToken) || !printJobId || printJobId.length > 200) {
    return res.status(422).json({ error: 'La confirmación del lote no es válida.' });
  }
  const row = await readRow(key);
  if (!row || !isOrderPrintDestinationProgress(row.state) || versionOf(row) !== expectedVersion
    || row.lease_token !== leaseToken || row.state.pendingBatch?.printJobId !== printJobId) {
    return res.status(200).json(row
      ? { status: 'conflict', ...sharedResponse(row) }
      : { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 });
  }

  const state = acknowledgeOrderPrintDestinationBatch(row.state, row.state.pendingBatch);
  const acknowledged = await updateRow(key, Number(expectedVersion), {
    state,
    lease_token: null,
    lease_until: null
  }, leaseToken);
  if (!acknowledged) {
    const latest = await readRow(key);
    return res.status(200).json(latest
      ? { status: 'conflict', ...sharedResponse(latest) }
      : { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 });
  }
  return res.status(200).json({ status: 'acknowledged', ...sharedResponse(acknowledged) });
}

async function handleRelease(body: Record<string, unknown>, key: RequestKey, res: VercelResponse) {
  const expectedVersion = body.expectedVersion;
  const leaseToken = typeof body.leaseToken === 'string' ? body.leaseToken : '';
  if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0 || !UUID_PATTERN.test(leaseToken)) {
    return res.status(422).json({ error: 'La liberación del lote no es válida.' });
  }
  const row = await readRow(key);
  if (!row || !isOrderPrintDestinationProgress(row.state) || versionOf(row) !== expectedVersion
    || row.lease_token !== leaseToken || !row.state.pendingBatch) {
    return res.status(200).json(row
      ? { status: 'conflict', ...sharedResponse(row) }
      : { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 });
  }
  const released = await updateRow(key, Number(expectedVersion), {
    lease_token: null,
    lease_until: null
  }, leaseToken);
  if (!released) {
    const latest = await readRow(key);
    return res.status(200).json(latest
      ? { status: 'conflict', ...sharedResponse(latest) }
      : { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 });
  }
  return res.status(200).json({ status: 'released', ...sharedResponse(released) });
}

export async function handleOrderPrintProgressRequest(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });

  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (!requireRole(auth, res, ROLE_PERMISSIONS.orderPrintProgress)) return;
  if (!auth.tenantId) return res.status(403).json({ error: 'La sesión no pertenece a un restaurante.' });

  const body = isRecord(req.body) ? req.body : {};
  const key = validRequestKey(body, auth.tenantId);
  if (!key) return res.status(403).json({ error: 'El tenant o destino de impresión no es válido.' });

  try {
    switch (body.action) {
      case 'read': return await handleRead(body, key, res);
      case 'claim': return await handleClaim(body, key, res);
      case 'acknowledge': return await handleAcknowledge(body, key, res);
      case 'release': return await handleRelease(body, key, res);
      default: return res.status(422).json({ error: 'La acción de coordinación de impresión no es válida.' });
    }
  } catch (error) {
    console.error('[Order Print Progress] Error:', error);
    return res.status(500).json({ error: 'No se pudo coordinar el estado compartido de impresión.' });
  }
}
