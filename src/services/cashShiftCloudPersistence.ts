import type { CashShift } from '../types/cashShift';

export interface CashShiftCloudRegisterRef {
  id: string;
  branch_id: string;
}

export interface CashShiftCloudRecordRef {
  id: string;
  cash_register_id: string;
  status: 'OPEN' | 'CLOSED' | 'VOIDED';
  legacy_id?: string | null;
  opened_by?: string | null;
  closed_by?: string | null;
}

export interface PersistCashShiftResult {
  id: string;
  kind: 'inserted' | 'updated';
  status: 'OPEN' | 'CLOSED' | 'VOIDED';
}

export function cloudShiftStatus(status: CashShift['status']): 'OPEN' | 'CLOSED' | 'VOIDED' {
  return status === 'OPEN' ? 'OPEN' : status === 'CLOSING' ? 'CLOSED' : status;
}

export async function persistCashShiftWithClient(
  client: any,
  input: {
    tenantId: string;
    register: CashShiftCloudRegisterRef;
    shift: CashShift;
    existingShifts: readonly CashShiftCloudRecordRef[];
    deviceKey: string;
  }
): Promise<PersistCashShiftResult> {
  const { tenantId, register, shift, existingShifts, deviceKey } = input;
  if (!client || !tenantId || !register?.id || !register.branch_id || !shift?.id) {
    throw new Error('No se pudo identificar el tenant, la caja o el turno para guardar en Supabase.');
  }

  const existing = existingShifts.find(remote =>
    remote.cash_register_id === register.id
    && (remote.legacy_id === shift.id || remote.id === shift.id)
  );
  const status = cloudShiftStatus(shift.status);
  const conflictingOpenShift = status === 'OPEN'
    ? existingShifts.find(remote =>
        remote.id !== existing?.id
        && remote.cash_register_id === register.id
        && remote.status === 'OPEN'
      )
    : undefined;
  if (conflictingOpenShift) {
    throw new Error('La caja ya tiene otro turno abierto confirmado en Supabase.');
  }

  const payload = {
    tenant_id: tenantId,
    branch_id: register.branch_id,
    cash_register_id: register.id,
    opened_by: existing?.opened_by || null,
    closed_by: status === 'OPEN' ? null : (existing?.closed_by || null),
    status,
    opening_float: shift.initialCashFloat || 0,
    expected_cash: shift.systemSummary?.expectedCashInDrawer || 0,
    counted_cash: shift.countedCash ?? null,
    difference: shift.cashDifference ?? null,
    opened_at: shift.openedAt,
    closed_at: shift.closedAt || null,
    notes: shift.notes || null,
    shift_number: shift.shiftNumber,
    participants: shift.participants || [],
    movements: shift.movements || [],
    system_summary: shift.systemSummary || {},
    cash_breakdown: shift.cashBreakdown || null,
    counted_cards: shift.countedCards ?? null,
    dataphones_breakdown: shift.dataphonesBreakdown || null,
    counted_sinpe: shift.countedSinpe ?? null,
    difference_reason: shift.differenceReason || null,
    z_report_generated: Boolean(shift.zReportGenerated),
    legacy_id: shift.id,
    source_device_key: deviceKey
  };

  const result = existing
    ? await client
        .from('pos_cash_shifts')
        .update(payload)
        .eq('tenant_id', tenantId)
        .eq('id', existing.id)
        .select('id')
        .maybeSingle()
    : await client
        .from('pos_cash_shifts')
        .insert(payload)
        .select('id')
        .single();

  if (result.error) {
    const details = typeof result.error.message === 'string' ? result.error.message : 'error desconocido';
    throw new Error(`No se pudo ${existing ? 'actualizar' : 'crear'} el turno en Supabase: ${details}`);
  }
  if (!result.data?.id) {
    throw new Error(`Supabase no confirmó el ${existing ? 'actualizado' : 'guardado'} del turno.`);
  }

  return { id: result.data.id, kind: existing ? 'updated' : 'inserted', status };
}

/** Local state changes only after the remote operation has been explicitly confirmed. */
export async function commitAfterCloudConfirmation<T>(
  persist: () => Promise<unknown>,
  commit: () => T
): Promise<T> {
  await persist();
  return commit();
}
