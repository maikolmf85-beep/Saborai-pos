import { supabaseAdmin } from './supabase.js';
import type { AuthContext } from './security.js';

export type CashControlAction =
  | 'DAILY_CASH_STATUS'
  | 'OPEN_DAILY_CASH'
  | 'CLOSE_DAILY_CASH'
  | 'OPEN_CASH_SHIFT'
  | 'CLOSE_CASH_SHIFT';

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(`${label} es requerido.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw new Error(`${label} es inválido.`);
  return normalized;
}

function nonNegativeNumber(value: unknown, label: string, fallback?: number): number {
  const number = value === undefined && fallback !== undefined ? fallback : Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1_000_000_000) {
    throw new Error(`${label} debe ser un monto válido igual o mayor que cero.`);
  }
  return Math.round(number * 100) / 100;
}

function displayRpcError(error: any, fallback: string): never {
  const raw = typeof error?.message === 'string' ? error.message : '';
  const separator = raw.indexOf('|');
  const message = (separator >= 0 ? raw.slice(separator + 1) : raw).trim() || fallback;
  throw Object.assign(new Error(message), { code: typeof error?.code === 'string' ? error.code : undefined });
}

function getActorId(auth: AuthContext): string {
  const actorId = auth.employeeId || auth.userId;
  if (!isUuid(actorId)) throw new Error('No se pudo verificar la identidad activa para esta operación de caja.');
  return actorId;
}

async function resolveCashRegister(tenantId: string, payload: any) {
  const localRegisterId = requiredText(payload?.registerId, 'La caja', 160);
  const requestedBranchId = payload?.branchId === undefined || payload?.branchId === null || payload?.branchId === ''
    ? null
    : payload.branchId;
  if (requestedBranchId !== null && !isUuid(requestedBranchId)) {
    throw new Error('La sucursal seleccionada no tiene un identificador válido.');
  }

  const findRegister = async (column: 'id' | 'legacy_id') => supabaseAdmin
    .from('pos_cash_registers')
    .select('id, tenant_id, branch_id, name, is_active, legacy_id')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .eq(column, localRegisterId)
    .maybeSingle();

  let result = await findRegister(isUuid(localRegisterId) ? 'id' : 'legacy_id');
  if (!result.data && !result.error && isUuid(localRegisterId)) {
    result = await findRegister('legacy_id');
  }
  if (result.error) throw new Error('No se pudo verificar la caja y sucursal en Supabase.');
  if (!result.data) throw new Error('No se encontró una caja activa de este restaurante.');
  if (requestedBranchId && result.data.branch_id !== requestedBranchId) {
    throw new Error('La caja no pertenece a la sucursal seleccionada.');
  }
  return result.data;
}

function businessDateInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const value = (type: string) => parts.find(part => part.type === type)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

async function getDailyCashStatus(tenantId: string, register: any, actorId: string) {
  const branchResult = await supabaseAdmin
    .from('pos_branches')
    .select('id, timezone')
    .eq('tenant_id', tenantId)
    .eq('id', register.branch_id)
    .eq('is_active', true)
    .maybeSingle();
  if (branchResult.error || !branchResult.data?.timezone) {
    throw new Error('No se pudo confirmar la zona horaria de la sucursal.');
  }

  const openingResult = await supabaseAdmin
    .from('pos_daily_cash_openings')
    .select('id, tenant_id, branch_id, cash_register_id, business_date, timezone, opened_by, opened_at')
    .eq('tenant_id', tenantId)
    .eq('branch_id', register.branch_id)
    .eq('cash_register_id', register.id)
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (openingResult.error) throw new Error('No se pudo cargar la sesión diaria de esta caja.');

  const currentBusinessDate = businessDateInTimezone(branchResult.data.timezone);
  if (!openingResult.data) return { session: null, currentBusinessDate };

  const opening = openingResult.data;
  const closureResult = await supabaseAdmin
    .from('pos_daily_cash_closures')
    .select('id, closed_by, closed_at, summary')
    .eq('tenant_id', tenantId)
    .eq('branch_id', register.branch_id)
    .eq('cash_register_id', register.id)
    .eq('business_date', opening.business_date)
    .maybeSingle();
  if (closureResult.error) throw new Error('No se pudo confirmar el estado de cierre de la caja diaria.');

  return {
    currentBusinessDate,
    session: {
      openingId: opening.id,
      cashRegisterId: opening.cash_register_id,
      branchId: opening.branch_id,
      businessDate: opening.business_date,
      timezone: opening.timezone,
      openedAt: opening.opened_at,
      status: closureResult.data ? 'CLOSED' : 'OPEN',
      canClose: !closureResult.data && opening.opened_by === actorId,
      closedAt: closureResult.data?.closed_at || undefined,
      summary: closureResult.data?.summary || undefined
    }
  };
}

async function requireNoOpenShift(tenantId: string, register: any): Promise<void> {
  const result = await supabaseAdmin
    .from('pos_cash_shifts')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('branch_id', register.branch_id)
    .eq('cash_register_id', register.id)
    .eq('status', 'OPEN')
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error('No se pudo verificar si esta caja tiene un turno abierto.');
  if (result.data) throw new Error('Primero cierra el turno de esta caja; la sesión diaria permanece separada.');
}

async function writeCashAudit(
  tenantId: string,
  auth: AuthContext,
  operationId: string,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown>
): Promise<void> {
  const { error } = await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: auth.userId,
    actor_employee_id: auth.employeeId || null,
    action,
    entity_type: entityType,
    entity_id: entityId,
    request_id: operationId,
    metadata: { ...metadata, source: 'cash-control-api' }
  });
  if (error) console.error('[CashControl] No se pudo guardar el evento de auditoría:', error.message);
}

function validateCashBreakdown(value: unknown) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('El desglose de efectivo es inválido.');
  const allowed = [
    'bills20000', 'bills10000', 'bills5000', 'bills2000', 'bills1000',
    'coins500', 'coins100', 'coins50', 'coins25', 'coins10', 'coins5',
    'usdCashTotal', 'usdExchangeRate'
  ];
  const output: Record<string, number> = {};
  for (const key of allowed) {
    const raw = (value as Record<string, unknown>)[key];
    if (raw === undefined || raw === null) continue;
    const number = Number(raw);
    if (!Number.isFinite(number) || number < 0 || number > 1_000_000) {
      throw new Error('El desglose de efectivo contiene cantidades inválidas.');
    }
    if (key === 'usdExchangeRate' && number === 0) throw new Error('El tipo de cambio del desglose de efectivo debe ser mayor que cero.');
    if (key !== 'usdCashTotal' && key !== 'usdExchangeRate' && !Number.isInteger(number)) {
      throw new Error('El desglose de efectivo debe usar cantidades enteras de billetes y monedas.');
    }
    output[key] = number;
  }
  return output;
}

function validateDataphones(value: unknown) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 4) throw new Error('El desglose de datáfonos es inválido.');
  return value.map((raw: any) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('El desglose de datáfonos es inválido.');
    return {
      id: requiredText(raw.id, 'El identificador del datáfono', 80),
      name: requiredText(raw.name, 'El nombre del datáfono', 120),
      amount: nonNegativeNumber(raw.amount, 'El monto del datáfono', 0)
    };
  });
}

async function openDailyCash(tenantId: string, auth: AuthContext, operationId: string, payload: any) {
  const actorId = getActorId(auth);
  const register = await resolveCashRegister(tenantId, payload);
  await requireNoOpenShift(tenantId, register);
  const { data, error } = await supabaseAdmin.rpc('pos_open_daily_cash', {
    p_tenant_id: tenantId,
    p_cash_register_id: register.id,
    p_opened_by: actorId
  });
  if (error) displayRpcError(error, 'No se pudo abrir la caja diaria.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Supabase no confirmó la apertura diaria.');
  const state = await getDailyCashStatus(tenantId, register, actorId);
  if (!state.session) throw new Error('Supabase no devolvió una sesión diaria después de abrir la caja.');
  const result = { ...state, result: data };
  if (data.alreadyOpened !== true) {
    await writeCashAudit(tenantId, auth, operationId, 'DAILY_CASH_OPENED', 'DAILY_CASH_OPENING', state.session.openingId, result);
  }
  return result;
}

async function closeDailyCash(tenantId: string, auth: AuthContext, operationId: string, payload: any) {
  const actorId = getActorId(auth);
  const register = await resolveCashRegister(tenantId, payload);
  await requireNoOpenShift(tenantId, register);
  const businessDate = requiredText(payload?.businessDate, 'La fecha original de apertura', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) throw new Error('La fecha original de apertura no es válida.');

  const current = await getDailyCashStatus(tenantId, register, actorId);
  if (!current.session || current.session.status !== 'OPEN' || current.session.businessDate !== businessDate) {
    throw new Error('La sesión diaria abierta cambió; actualiza el estado de la caja antes de cerrarla.');
  }
  if (!current.session.canClose) {
    throw Object.assign(new Error('Solo la persona que abrió esta sesión diaria puede cerrarla.'), { code: 'DAILY_CASH_OWNER_ONLY' });
  }

  const { data, error } = await supabaseAdmin.rpc('pos_close_daily_cash', {
    p_tenant_id: tenantId,
    p_cash_register_id: register.id,
    p_business_date: businessDate,
    p_closed_by: actorId
  });
  if (error) displayRpcError(error, 'No se pudo cerrar la caja diaria.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Supabase no confirmó el cierre diario.');
  const state = await getDailyCashStatus(tenantId, register, actorId);
  if (state.session?.businessDate === businessDate && state.session.status !== 'CLOSED') {
    throw new Error('Supabase no confirmó que la caja diaria quedara cerrada.');
  }
  const result = { ...state, result: data };
  const closureId = typeof data.closureId === 'string' ? data.closureId : current.session.openingId;
  await writeCashAudit(tenantId, auth, operationId, 'DAILY_CASH_CLOSED', 'DAILY_CASH_CLOSURE', closureId, result);
  return result;
}

async function dailyCashStatus(tenantId: string, auth: AuthContext, payload: any) {
  const register = await resolveCashRegister(tenantId, payload);
  return getDailyCashStatus(tenantId, register, getActorId(auth));
}

async function openCashShift(tenantId: string, auth: AuthContext, operationId: string, payload: any) {
  const actorId = getActorId(auth);
  const register = await resolveCashRegister(tenantId, payload);
  const shiftId = requiredText(payload?.shiftId, 'El identificador local del turno', 160);
  const shiftNumber = Number(payload?.shiftNumber);
  if (!Number.isSafeInteger(shiftNumber) || shiftNumber < 1) throw new Error('El número del turno no es válido.');
  const openingFloat = nonNegativeNumber(payload?.openingFloat, 'El fondo inicial');
  if (!Number.isInteger(openingFloat)) throw new Error('El fondo inicial debe ser un monto entero en colones.');
  const notes = typeof payload?.notes === 'string' ? payload.notes.slice(0, 500) : '';

  const existingLocal = await supabaseAdmin
    .from('pos_cash_shifts')
    .select('id, tenant_id, branch_id, cash_register_id, legacy_id, status, opened_by, opened_at, shift_number')
    .eq('tenant_id', tenantId)
    .eq('legacy_id', shiftId)
    .maybeSingle();
  if (existingLocal.error) throw new Error('No se pudo verificar si el turno ya fue creado.');
  if (existingLocal.data) {
    const sameOpen = existingLocal.data.cash_register_id === register.id
      && existingLocal.data.branch_id === register.branch_id
      && existingLocal.data.status === 'OPEN'
      && existingLocal.data.opened_by === actorId;
    if (!sameOpen) throw new Error('El identificador del turno ya fue usado por otra apertura.');
    return {
      shiftId: existingLocal.data.id,
      legacyShiftId: shiftId,
      shiftNumber: existingLocal.data.shift_number || shiftNumber,
      openedAt: existingLocal.data.opened_at,
      alreadyOpened: true
    };
  }

  const dailyState = await getDailyCashStatus(tenantId, register, actorId);
  if (!dailyState.session || dailyState.session.status !== 'OPEN') {
    throw Object.assign(new Error('Primero abre la caja diaria antes de abrir un turno.'), { code: 'DAILY_CASH_NOT_OPEN' });
  }
  const activeShift = await supabaseAdmin
    .from('pos_cash_shifts')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('branch_id', register.branch_id)
    .eq('cash_register_id', register.id)
    .eq('status', 'OPEN')
    .limit(1)
    .maybeSingle();
  if (activeShift.error) throw new Error('No se pudo verificar si la caja tiene un turno abierto.');
  if (activeShift.data) throw new Error('Esta caja ya tiene un turno abierto. Ciérralo antes de abrir otro.');

  const openedAt = new Date().toISOString();
  const systemSummary = {
    cashSales: 0, cardSales: 0, sinpeSales: 0, totalSales: 0, subtotal: 0,
    totalTax: 0, serviceTax10: 0, totalInflows: 0, totalOutflows: 0,
    expectedCashInDrawer: openingFloat, invoicesCount: 0
  };
  const participants = [{
    userId: actorId,
    userName: auth.employeeName || auth.email || 'Usuario POS',
    userRole: auth.role || 'CAJERO',
    joinedAt: openedAt
  }];
  const insert = await supabaseAdmin.from('pos_cash_shifts').insert({
    tenant_id: tenantId,
    branch_id: register.branch_id,
    cash_register_id: register.id,
    opened_by: actorId,
    status: 'OPEN',
    opening_float: openingFloat,
    expected_cash: openingFloat,
    opened_at: openedAt,
    notes: notes || null,
    shift_number: shiftNumber,
    participants,
    movements: [],
    system_summary: systemSummary,
    legacy_id: shiftId
  }).select('id, opened_at, shift_number').single();
  if (insert.error || !insert.data) {
    const message = insert.error?.code === '23505'
      ? 'Esta caja ya tiene un turno abierto o el identificador del turno ya existe.'
      : 'No se pudo confirmar la apertura del turno en Supabase.';
    throw Object.assign(new Error(message), { code: insert.error?.code || 'CASH_SHIFT_OPEN_FAILED' });
  }

  const result = {
    shiftId: insert.data.id,
    legacyShiftId: shiftId,
    shiftNumber: insert.data.shift_number || shiftNumber,
    openedAt: insert.data.opened_at,
    alreadyOpened: false
  };
  await writeCashAudit(tenantId, auth, operationId, 'SHIFT_OPENED', 'CASH_SHIFT', result.shiftId, result);
  return result;
}

async function closeCashShift(tenantId: string, auth: AuthContext, operationId: string, payload: any) {
  const actorId = getActorId(auth);
  const register = await resolveCashRegister(tenantId, payload);
  const shiftId = requiredText(payload?.shiftId, 'El identificador del turno', 160);
  let shiftQuery = supabaseAdmin
    .from('pos_cash_shifts')
    .select('id, tenant_id, branch_id, cash_register_id, legacy_id, status')
    .eq('tenant_id', tenantId)
    .eq('branch_id', register.branch_id)
    .eq('cash_register_id', register.id);
  shiftQuery = isUuid(shiftId) ? shiftQuery.eq('id', shiftId) : shiftQuery.eq('legacy_id', shiftId);
  let shiftResult = await shiftQuery.maybeSingle();
  if (!shiftResult.data && !shiftResult.error && isUuid(shiftId)) {
    shiftQuery = supabaseAdmin
      .from('pos_cash_shifts')
      .select('id, tenant_id, branch_id, cash_register_id, legacy_id, status')
      .eq('tenant_id', tenantId)
      .eq('branch_id', register.branch_id)
      .eq('cash_register_id', register.id)
      .eq('legacy_id', shiftId);
    shiftResult = await shiftQuery.maybeSingle();
  }
  if (shiftResult.error) throw new Error('No se pudo localizar el turno de esta caja en Supabase.');
  if (!shiftResult.data) throw new Error('No existe el turno remoto de esta caja; no se cerró localmente.');

  const countedCash = nonNegativeNumber(payload?.countedCash, 'El efectivo contado');
  const countedCards = nonNegativeNumber(payload?.countedCards, 'Las tarjetas contadas', 0);
  const countedSinpe = nonNegativeNumber(payload?.countedSinpe, 'El SINPE contado', 0);
  const cashBreakdown = validateCashBreakdown(payload?.cashBreakdown);
  const dataphonesBreakdown = validateDataphones(payload?.dataphonesBreakdown);
  const differenceReason = typeof payload?.differenceReason === 'string' ? payload.differenceReason.slice(0, 500) : '';
  const notes = typeof payload?.notes === 'string' ? payload.notes.slice(0, 500) : null;

  const { data, error } = await supabaseAdmin.rpc('pos_close_cash_shift', {
    p_tenant_id: tenantId,
    p_shift_id: shiftResult.data.id,
    p_closed_by: actorId,
    p_counted_cash: countedCash,
    p_counted_cards: countedCards,
    p_counted_sinpe: countedSinpe,
    p_cash_breakdown: cashBreakdown,
    p_dataphones_breakdown: dataphonesBreakdown,
    p_difference_reason: differenceReason,
    p_notes: notes,
    p_system_summary: {}
  });
  if (error) displayRpcError(error, 'No se pudo cerrar el turno en Supabase.');
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || data.shiftId !== shiftResult.data.id || typeof data.closedAt !== 'string') {
    throw new Error('Supabase no confirmó el cierre de este turno. El turno local se mantiene abierto.');
  }
  const result = { ...data, legacyShiftId: shiftResult.data.legacy_id || shiftId };
  await writeCashAudit(tenantId, auth, operationId, 'SHIFT_CLOSED', 'CASH_SHIFT', shiftResult.data.id, result);
  return result;
}

export async function executeCashControlAction(
  action: CashControlAction,
  tenantId: string,
  auth: AuthContext,
  operationId: string,
  payload: any
): Promise<unknown> {
  switch (action) {
    case 'DAILY_CASH_STATUS': return dailyCashStatus(tenantId, auth, payload);
    case 'OPEN_DAILY_CASH': return openDailyCash(tenantId, auth, operationId, payload);
    case 'CLOSE_DAILY_CASH': return closeDailyCash(tenantId, auth, operationId, payload);
    case 'OPEN_CASH_SHIFT': return openCashShift(tenantId, auth, operationId, payload);
    case 'CLOSE_CASH_SHIFT': return closeCashShift(tenantId, auth, operationId, payload);
  }
}
