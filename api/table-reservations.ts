import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin } from './_utils/supabase.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from './_utils/security.js';

export type TableReservationsDeps = {
  supabase: typeof supabaseAdmin;
  requireAuth: typeof requireAuth;
  requireRole: typeof requireRole;
  setCorsHeaders: typeof setCorsHeaders;
  handleOptions: typeof handleOptions;
};

const defaultDeps: TableReservationsDeps = { supabase: supabaseAdmin, requireAuth, requireRole, setCorsHeaders, handleOptions };

const TABLE = 'pos_table_reservations';
const READ_ROLES = ['ADMIN', 'CAJERO', 'SALONERO', 'SALONERO_CAJA', 'WAITER'] as const;
const ACTIVE_STATUSES = ['CONFIRMED', 'ARRIVED', 'SEATED'] as const;
const ALL_STATUSES = [...ACTIVE_STATUSES, 'CANCELLED', 'NO_SHOW'] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Status = typeof ALL_STATUSES[number];

type ReservationRecord = {
  id: string;
  tenant_id: string;
  table_id: string;
  table_name: string;
  zone: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  reserved_at: string;
  duration_minutes: number;
  party_size: number;
  status: Status;
  notes: string;
  arrived_at: string | null;
  seated_at: string | null;
  created_at: string;
  updated_at: string;
};

type Input = Record<string, unknown>;

function text(value: unknown, field: string, max: number, required = true): string {
  if (typeof value !== 'string') {
    if (!required && (value === null || value === undefined)) return '';
    throw new Error(`${field} no es válido.`);
  }
  const result = value.trim();
  if (required && !result) throw new Error(`${field} es requerido.`);
  if (result.length > max) throw new Error(`${field} excede el límite permitido.`);
  return result;
}

function isoDate(value: unknown, field = 'La fecha'): string {
  const result = text(value, field, 80);
  if (Number.isNaN(new Date(result).getTime())) throw new Error(`${field} no es válida.`);
  return new Date(result).toISOString();
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} debe estar entre ${min} y ${max}.`);
  }
  return value;
}

function status(value: unknown, required = true): Status {
  if (!required && value === undefined) return 'CONFIRMED';
  if (typeof value !== 'string' || !(ALL_STATUSES as readonly string[]).includes(value)) {
    throw new Error('El estado de la reserva no es válido.');
  }
  return value as Status;
}

function reservationFields(body: Input, existing?: ReservationRecord) {
  const source = existing ? {
    tableId: body.tableId ?? existing.table_id,
    tableName: body.tableName ?? existing.table_name,
    zone: body.zone ?? existing.zone,
    customerName: body.customerName ?? existing.customer_name,
    customerPhone: body.customerPhone ?? existing.customer_phone,
    customerEmail: body.customerEmail ?? existing.customer_email,
    reservedAt: body.reservedAt ?? existing.reserved_at,
    durationMinutes: body.durationMinutes ?? existing.duration_minutes,
    partySize: body.partySize ?? existing.party_size,
    status: body.status ?? existing.status,
    notes: body.notes ?? existing.notes,
    arrivedAt: body.arrivedAt ?? existing.arrived_at,
    seatedAt: body.seatedAt ?? existing.seated_at
  } : body;
  const email = source.customerEmail == null ? null : text(source.customerEmail, 'El correo', 254, false) || null;
  return {
    table_id: text(source.tableId, 'La mesa', 160),
    table_name: text(source.tableName, 'El nombre de la mesa', 160),
    zone: text(source.zone, 'El salón', 120, false),
    customer_name: text(source.customerName, 'El nombre del cliente', 160),
    customer_phone: text(source.customerPhone, 'El teléfono del cliente', 80),
    customer_email: email,
    reserved_at: isoDate(source.reservedAt),
    duration_minutes: integer(source.durationMinutes, 'La duración', 15, 720),
    party_size: integer(source.partySize, 'El grupo', 1, 100),
    status: status(source.status, Boolean(existing)),
    notes: text(source.notes, 'Las notas', 2000, false),
    arrived_at: source.arrivedAt == null ? null : isoDate(source.arrivedAt, 'La llegada'),
    seated_at: source.seatedAt == null ? null : isoDate(source.seatedAt, 'La hora de sentar')
  };
}

function overlaps(a: { reserved_at: string; duration_minutes: number }, b: { reserved_at: string; duration_minutes: number }): boolean {
  const aStart = new Date(a.reserved_at).getTime();
  const bStart = new Date(b.reserved_at).getTime();
  return aStart < bStart + b.duration_minutes * 60000 && bStart < aStart + a.duration_minutes * 60000;
}

async function assertNoCollision(supabase: typeof supabaseAdmin, tenantId: string, candidate: { table_id: string; reserved_at: string; duration_minutes: number }, ignoreId?: string) {
  const result = await supabase.from(TABLE)
    .select('id, customer_name, reserved_at, duration_minutes, table_id, status')
    .eq('tenant_id', tenantId)
    .eq('table_id', candidate.table_id)
    .in('status', [...ACTIVE_STATUSES])
    .order('reserved_at', { ascending: true })
    .limit(500);
  if (result.error) throw new Error('No se pudo verificar la disponibilidad de la mesa.');
  const conflict = (result.data || []).find((row: any) => row.id !== ignoreId && overlaps(candidate, row));
  if (conflict) {
    const error = new Error(`La mesa ya está reservada por ${String(conflict.customer_name || 'otro cliente')} en ese horario.`);
    (error as Error & { code?: string; conflict?: unknown }).code = 'COLLISION';
    (error as Error & { conflict?: unknown }).conflict = { id: conflict.id, customerName: conflict.customer_name, reservedAt: conflict.reserved_at };
    throw error;
  }
}

const handler = createTableReservationsHandler();
export default handler;

function tenantMismatch(body: Input, tenantId: string): boolean {
  return typeof body.tenantId === 'string' && body.tenantId.trim() !== tenantId;
}

function sameReservationPayload(row: Record<string, any>, fields: ReturnType<typeof reservationFields>): boolean {
  return Object.entries(fields).every(([key, value]) => {
    const current = row[key];
    if (['reserved_at', 'arrived_at', 'seated_at'].includes(key)) {
      if (current == null || value == null) return current == null && value == null;
      return new Date(String(current)).getTime() === new Date(String(value)).getTime();
    }
    return (current ?? null) === (value ?? null);
  });
}

export function createTableReservationsHandler(overrides: Partial<TableReservationsDeps> = {}) {
  const deps = { ...defaultDeps, ...overrides };
  return async function handler(req: VercelRequest, res: VercelResponse) {
  deps.setCorsHeaders(req, res);
  if (deps.handleOptions(req, res)) return;
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) return res.status(405).json({ error: 'Método no permitido.' });

  const auth = await deps.requireAuth(req, res);
  if (!auth) return;
  if (!auth.tenantId) return res.status(403).json({ error: 'La sesión no tiene un tenant asociado.' });
  if (!deps.requireRole(auth, res, READ_ROLES)) return;
  const tenantId = auth.tenantId;
  const body = (req.body || {}) as Input;
  if (tenantMismatch(body, tenantId) || (typeof req.query.tenantId === 'string' && req.query.tenantId !== tenantId)) {
    return res.status(403).json({ error: 'El tenant solicitado no coincide con la sesión.' });
  }

  try {
    if (req.method === 'GET') {
      const result = await deps.supabase.from(TABLE).select('*').eq('tenant_id', tenantId).order('reserved_at', { ascending: true }).limit(500);
      if (result.error) return res.status(503).json({ error: 'No se pudo cargar la agenda de reservas.' });
      return res.status(200).json({ success: true, tenantId, reservations: result.data || [] });
    }

    if (req.method === 'POST') {
      const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
      if (requestedId && !UUID_PATTERN.test(requestedId)) return res.status(400).json({ error: 'El identificador de la reserva no es válido.' });
      const fields = reservationFields(body);
      if (requestedId) {
        const existing = await deps.supabase.from(TABLE).select('*').eq('tenant_id', tenantId).eq('id', requestedId).maybeSingle();
        if (existing.error) return res.status(503).json({ error: 'No se pudo verificar la reserva existente.' });
        if (existing.data) {
          if (!sameReservationPayload(existing.data, fields)) return res.status(409).json({ code: 'IDEMPOTENCY_CONFLICT', error: 'El identificador ya corresponde a otra versión de la reserva.' });
          return res.status(200).json({ success: true, tenantId, reservation: existing.data });
        }
      }
      await assertNoCollision(deps.supabase, tenantId, fields);
      const result = await deps.supabase.from(TABLE).insert({ ...fields, tenant_id: tenantId, ...(requestedId ? { id: requestedId } : {}) }).select('*').single();
      if (result.error) {
        if ((result.error as any).code === '23P01') return res.status(409).json({ error: 'La mesa ya está reservada en ese horario.' });
        if ((result.error as any).code === '23505' && requestedId) {
          const raced = await deps.supabase.from(TABLE).select('*').eq('tenant_id', tenantId).eq('id', requestedId).maybeSingle();
          if (raced.error) return res.status(503).json({ error: 'No se pudo verificar la reserva creada en paralelo.' });
          if (raced.data) {
            if (!sameReservationPayload(raced.data, fields)) return res.status(409).json({ code: 'IDEMPOTENCY_CONFLICT', error: 'El identificador ya corresponde a otra versión de la reserva.' });
            return res.status(200).json({ success: true, tenantId, reservation: raced.data });
          }
        }
        return res.status(503).json({ error: 'No se pudo crear la reserva.' });
      }
      if (!result.data) return res.status(503).json({ error: 'No se pudo crear la reserva.' });
      return res.status(201).json({ success: true, tenantId, reservation: result.data });
    }

    const id = typeof req.query.id === 'string' ? req.query.id.trim() : typeof body.id === 'string' ? body.id.trim() : '';
    if (!UUID_PATTERN.test(id)) return res.status(400).json({ error: 'El identificador de la reserva no es válido.' });
    const current = await deps.supabase.from(TABLE).select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
    if (current.error) return res.status(503).json({ error: 'No se pudo localizar la reserva.' });
    if (!current.data) {
      if (req.method === 'DELETE') return res.status(200).json({ success: true, tenantId, id });
      return res.status(404).json({ error: 'La reserva no existe en este tenant.' });
    }

    if (req.method === 'DELETE') {
      const result = await deps.supabase.from(TABLE).delete().eq('tenant_id', tenantId).eq('id', id).select('id').maybeSingle();
      if (result.error) return res.status(503).json({ error: 'No se pudo eliminar la reserva.' });
      return res.status(200).json({ success: true, tenantId, id });
    }

    const fields = reservationFields(body, current.data as ReservationRecord);
    await assertNoCollision(deps.supabase, tenantId, fields, id);
    const result = await deps.supabase.from(TABLE).update({ ...fields, tenant_id: tenantId, updated_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('id', id).select('*').single();
    if (result.error) {
      if ((result.error as any).code === '23P01') return res.status(409).json({ error: 'La mesa ya está reservada en ese horario.' });
      return res.status(503).json({ error: 'No se pudo actualizar la reserva.' });
    }
    if (!result.data) return res.status(503).json({ error: 'No se pudo actualizar la reserva.' });
    return res.status(200).json({ success: true, tenantId, reservation: result.data });
  } catch (error) {
    const typed = error as Error & { code?: string; conflict?: unknown };
    if (typed.code === 'COLLISION') return res.status(409).json({ error: typed.message, conflict: typed.conflict });
    if (/requerido|válid|límite|entre|fecha|correo|duración|grupo|notas|llegada|hora/i.test(typed.message)) return res.status(400).json({ error: typed.message });
    console.error('[Table Reservations] Error de operación.');
    return res.status(503).json({ error: 'No se pudo completar la operación de reservas.' });
  }
  };
}
