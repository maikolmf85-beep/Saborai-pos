import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin } from '../_utils/supabase.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from '../_utils/security.js';
import { ROLE_PERMISSIONS } from '../_utils/rolePermissions.js';
import { employeeSessionActorMatches } from '../_utils/employeeSession.js';
import { recordEmployeeCreditTransaction } from '../_utils/employeeCredit.js';
import { handleEmployeeCreditRequest } from '../_utils/employeeCreditEndpoint.js';
import { executeCashControlAction, type CashControlAction } from '../_utils/cashControlOperations.js';
import { resolveCloudMenuItemId } from '../_utils/inventoryIdentity.js';
import { OFFLINE_INVENTORY_SYNC_PAUSED_CODE, shouldPauseOfflineSyncAction } from '../_utils/offlineInventoryMaintenance.js';

const CASH_CONTROL_ACTIONS = new Set(['DAILY_CASH_STATUS', 'OPEN_DAILY_CASH', 'CLOSE_DAILY_CASH', 'OPEN_CASH_SHIFT', 'CLOSE_CASH_SHIFT']);
const SUPPORTED_ACTIONS = new Set(['UPDATE_TABLE', 'TRANSFER_TABLE_ACCOUNT', 'PAYMENT', 'DEDUCT_INVENTORY', 'EMIT_INVOICE', ...CASH_CONTROL_ACTIONS]);

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

type OperationalScope = {
  branchId: string | null;
  cashRegisterId: string | null;
  cashShiftId: string | null;
  terminalId: string | null;
};

function readOperationalScope(payload: any): OperationalScope {
  const source = payload && typeof payload === 'object' ? payload : {};
  const read = (value: unknown, label: string) => {
    if (value === undefined || value === null || value === '') return null;
    if (!isUuid(value)) throw new Error(`${label} no tiene un UUID válido.`);
    return value;
  };
  return {
    branchId: read(source.branchId, 'branchId'),
    cashRegisterId: read(source.cashRegisterId, 'cashRegisterId'),
    cashShiftId: read(source.cashShiftId, 'cashShiftId'),
    terminalId: read(source.terminalId, 'terminalId')
  };
}

function safeStatus(value: unknown): 'AVAILABLE' | 'OCCUPIED' | 'PRE_CHECK' | 'RESERVED' {
  return value === 'OCCUPIED' || value === 'PRE_CHECK' || value === 'RESERVED' ? value : 'AVAILABLE';
}

function safeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

async function findBranch(tenantId: string, branchId?: string | null) {
  let query = supabaseAdmin
    .from('pos_branches')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('is_active', true);
  if (branchId) query = query.eq('id', branchId);
  const { data, error } = await query.order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (error) throw new Error('No se pudo localizar una sucursal operativa.');
  return data;
}

async function syncTable(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  const scope = readOperationalScope(payload);
  const table = payload && typeof payload === 'object' ? payload : null;
  if (!table || !table.name) throw new Error('El payload de la mesa es inválido.');

  const branch = await findBranch(tenantId, scope.branchId);
  if (!branch) throw new Error('No existe una sucursal activa para este restaurante.');

  let existingTable: { id: string } | null = null;
  if (isUuid(table.id)) {
    const result = await supabaseAdmin
      .from('pos_tables')
      .select('id')
      .eq('id', table.id)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    existingTable = result.data;
  }
  if (!existingTable && Number.isInteger(table.number)) {
    const result = await supabaseAdmin
      .from('pos_tables')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('branch_id', branch.id)
      .eq('table_number', table.number)
      .maybeSingle();
    existingTable = result.data;
  }

  let existingOrder: { id: string; table_id: string | null; status: string } | null = null;
  const preflightActiveOrder = table.activeOrder;
  if (preflightActiveOrder && typeof preflightActiveOrder.orderNumber === 'string' && preflightActiveOrder.orderNumber.trim()) {
    const orderKey = `order:${tenantId}:${preflightActiveOrder.orderNumber.trim()}`;
    const existingOrderCheck = await supabaseAdmin
      .from('pos_orders')
      .select('id, table_id, status')
      .eq('tenant_id', tenantId)
      .eq('idempotency_key', orderKey)
      .maybeSingle();
    if (existingOrderCheck.error) throw new Error('No se pudo verificar la mesa actual de la cuenta.');
    existingOrder = existingOrderCheck.data;
    if (existingOrder && (!existingTable || existingOrder.table_id !== existingTable.id)) {
      throw Object.assign(
        new Error('La cuenta fue trasladada a otra mesa; actualiza el mapa antes de guardar la comanda.'),
        { code: 'TABLE_ACCOUNT_MOVED' }
      );
    }
    if (existingOrder && !['OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED'].includes(existingOrder.status)) {
      throw Object.assign(
        new Error('La cuenta ya no está abierta; actualiza el mapa antes de guardar la comanda.'),
        { code: 'TABLE_ACCOUNT_NOT_OPEN' }
      );
    }
  }

  const tableRow: Record<string, unknown> = {
    tenant_id: tenantId,
    branch_id: branch.id,
    name: String(table.name).slice(0, 120),
    table_number: Number.isInteger(table.number) ? table.number : null,
    zone: typeof table.zone === 'string' && table.zone.trim() ? table.zone.trim().slice(0, 120) : 'Principal',
    seats: Math.max(1, Math.floor(safeNumber(table.seats, 2))),
    status: safeStatus(table.status),
    position: {
      x: safeNumber(table.x, 0),
      y: safeNumber(table.y, 0),
      rotation: safeNumber(table.rotation, 0),
      shape: table.shape === 'round' || table.shape === 'bar' ? table.shape : 'square'
    },
    updated_at: new Date().toISOString()
  };

  if (existingTable) tableRow.id = existingTable.id;
  // Existing active orders are guarded below with a compare-and-swap on
  // pos_orders.table_id. Never write their stale table snapshot before that CAS.
  let cloudTableId: string | null = existingOrder ? existingTable?.id || null : null;
  if (!existingOrder) {
    const tableResult = await supabaseAdmin.from('pos_tables').upsert(tableRow, { onConflict: 'id' }).select('id').single();
    if (tableResult.error || !tableResult.data) throw new Error('No se pudo guardar la mesa en la nube.');
    cloudTableId = tableResult.data.id;
  }

  const activeOrder = table.activeOrder;
  let orderId: string | null = null;
  if (activeOrder && typeof activeOrder.orderNumber === 'string' && activeOrder.orderNumber.trim()) {
    const orderKey = `order:${tenantId}:${activeOrder.orderNumber.trim()}`;
    if (existingOrder) {
      const updateResult = await supabaseAdmin
        .from('pos_orders')
        .update({
          branch_id: branch.id,
          ...(scope.cashRegisterId ? { cash_register_id: scope.cashRegisterId } : {}),
          ...(scope.cashShiftId ? { cash_shift_id: scope.cashShiftId } : {}),
          ...(scope.terminalId ? { terminal_id: scope.terminalId } : {}),
          table_id: cloudTableId,
          server_name: typeof activeOrder.server === 'string' ? activeOrder.server.slice(0, 120) : null,
          status: 'OPEN'
        })
        .eq('id', existingOrder.id)
        .eq('tenant_id', tenantId)
        .eq('table_id', existingOrder.table_id)
        .in('status', ['OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED'])
        .select('id')
        .maybeSingle();
      if (updateResult.error) throw new Error('No se pudo actualizar la orden en la nube.');
      if (!updateResult.data) {
        throw Object.assign(
          new Error('La cuenta cambió de mesa o se cerró durante el guardado; actualiza el mapa antes de reintentar.'),
          { code: 'TABLE_ACCOUNT_MOVED' }
        );
      }
      orderId = updateResult.data.id;
      const deleteItemsResult = await supabaseAdmin
        .from('pos_order_items')
        .delete()
        .eq('order_id', orderId)
        .eq('tenant_id', tenantId);
      if (deleteItemsResult.error) throw new Error('No se pudieron actualizar los artículos de la orden.');
    } else {
      const orderResult = await supabaseAdmin
        .from('pos_orders')
        .insert({
          tenant_id: tenantId,
          branch_id: branch.id,
          cash_register_id: scope.cashRegisterId,
          cash_shift_id: scope.cashShiftId,
          terminal_id: scope.terminalId,
          table_id: cloudTableId,
          order_number: activeOrder.orderNumber.trim().slice(0, 80),
          status: 'OPEN',
          service_type: String(table.id || '').startsWith('takeaway_') ? 'TAKEAWAY' : 'DINE_IN',
          opened_by: userId,
          server_name: typeof activeOrder.server === 'string' ? activeOrder.server.slice(0, 120) : null,
          opened_at: activeOrder.openedAt || new Date().toISOString(),
          idempotency_key: orderKey
        })
        .select('id')
        .single();
      if (orderResult.error || !orderResult.data) throw new Error('No se pudo guardar la orden en la nube.');
      orderId = orderResult.data.id;

    }
    const items = Array.isArray(activeOrder.items) ? activeOrder.items : [];
    if (items.length > 0) {
      const itemRows = await Promise.all(items.map(async (item: any) => {
        let menuItemId: string | null = null;
        try {
          menuItemId = await resolveCloudMenuItemId(
            supabaseAdmin,
            tenantId,
            branch.id,
            item.menuItemId,
            item.name
          );
        } catch (error: any) {
          if (!['INVENTORY_IDENTITY_AMBIGUOUS', 'INVENTORY_IDENTITY_NOT_FOUND'].includes(error?.code)) throw error;
        }
        return {
          tenant_id: tenantId,
          order_id: orderId,
          menu_item_id: menuItemId,
          name_snapshot: String(item.name || 'Producto').slice(0, 200),
          quantity: Math.max(0.001, safeNumber(item.quantity, 1)),
          unit_price: Math.max(0, safeNumber(item.price, 0)),
          tax_rate: Math.max(0, safeNumber(item.taxRate, 0.13)),
          modifiers: Array.isArray(item.selectedModifiers) ? item.selectedModifiers : [],
          notes: typeof item.notes === 'string' ? item.notes.slice(0, 500) : null,
          station: item.category === 'Bar' ? 'Bar' : item.category === 'Postres' ? 'Postres' : 'Cocina',
          kds_status: item.kdsStatus || 'PENDING'
        };
      }));
      const itemResult = await supabaseAdmin.from('pos_order_items').insert(itemRows);
      if (itemResult.error) throw new Error('No se pudieron guardar los artículos de la orden.');
    }
  }

  await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: userId,
    action: 'OFFLINE_SYNC',
    actor_employee_id: employeeId || null,
    entity_type: 'TABLE',
    entity_id: cloudTableId,
    request_id: operationId,
    metadata: { orderId, tableNumber: table.number, source: 'pwa' }
  });

  if (!cloudTableId) throw new Error('No se pudo resolver el ID remoto de la mesa.');
  return { tableId: cloudTableId, orderId };
}

function rejectedTableAccountTransfer(message: string, code = 'TABLE_ACCOUNT_TRANSFER_REJECTED') {
  return Object.assign(new Error(message), { code });
}

function readTransferTableSnapshot(value: unknown, label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw rejectedTableAccountTransfer(`${label} es inválida.`);
  }
  const table = value as Record<string, unknown>;
  const id = typeof table.id === 'string' ? table.id.trim() : '';
  const name = typeof table.name === 'string' ? table.name.trim() : '';
  const zone = typeof table.zone === 'string' ? table.zone.trim() : '';
  if (!id || id.length > 160 || !name || name.length > 120 || !zone || zone.length > 120
    || !Number.isInteger(table.number) || Number(table.number) < 1
    || !Number.isInteger(table.seats) || Number(table.seats) < 1 || Number(table.seats) > 50) {
    throw rejectedTableAccountTransfer(`${label} no tiene datos válidos.`);
  }
  const shape = table.shape === 'round' || table.shape === 'bar' ? table.shape : 'square';
  return {
    id,
    number: Number(table.number),
    name,
    zone,
    seats: Number(table.seats),
    shape,
    x: Math.max(0, Math.min(100, safeNumber(table.x, 0))),
    y: Math.max(0, Math.min(100, safeNumber(table.y, 0))),
    rotation: safeNumber(table.rotation, 0)
  };
}

async function syncTableAccountTransfer(
  tenantId: string,
  userId: string,
  employeeId: string | undefined,
  operationId: string,
  payload: any
) {
  const branchCode = typeof payload?.branchCode === 'string' ? payload.branchCode.trim() : '';
  const orderNumber = typeof payload?.orderNumber === 'string' ? payload.orderNumber.trim() : '';
  if (!/^\d{3}$/.test(branchCode) || !orderNumber || orderNumber.length > 80) {
    throw rejectedTableAccountTransfer('La sucursal o la cuenta de origen no es válida.');
  }
  const sourceTable = readTransferTableSnapshot(payload?.sourceTable, 'La mesa origen');
  const destinationTable = readTransferTableSnapshot(payload?.destinationTable, 'La mesa destino');
  if (sourceTable.id === destinationTable.id) {
    throw rejectedTableAccountTransfer('El destino debe ser una mesa distinta.');
  }

  const { data, error } = await supabaseAdmin.rpc('transfer_pos_table_account', {
    p_tenant_id: tenantId,
    p_operation_id: operationId,
    p_actor_user_id: userId,
    p_actor_employee_id: employeeId || null,
    p_order_number: orderNumber,
    p_branch_code: branchCode,
    p_source_table: sourceTable,
    p_destination_table: destinationTable
  });
  if (error) {
    const code = ['22023', 'P0001', '23505', '40001'].includes(error.code || '')
      ? 'TABLE_ACCOUNT_TRANSFER_REJECTED'
      : error.code === 'PGRST202' ? 'TABLE_ACCOUNT_TRANSFER_NOT_READY' : undefined;
    throw rejectedTableAccountTransfer(
      code === 'TABLE_ACCOUNT_TRANSFER_REJECTED'
        ? (error.message || 'La cuenta o la mesa destino cambiaron; el traslado no se aplicó.')
        : code === 'TABLE_ACCOUNT_TRANSFER_NOT_READY'
          ? 'El traslado de cuenta todavía no está habilitado en la base de datos.'
          : 'No se pudo confirmar el traslado de la cuenta en la nube.',
      code || 'TABLE_ACCOUNT_TRANSFER_FAILED'
    );
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw rejectedTableAccountTransfer('La nube no confirmó el traslado de la cuenta.', 'TABLE_ACCOUNT_TRANSFER_FAILED');
  }
  return data;
}

async function syncEmployeeCredit(tenantId: string, userId: string, operationId: string, orderId: string, orderNumber: string, payload: any, amount: number) {
  const employeeCredit = payload?.employeeCredit;
  if (!employeeCredit || typeof employeeCredit !== 'object') return;
  const employeeId = typeof employeeCredit.employeeId === 'string' ? employeeCredit.employeeId : '';
  const idempotencyKey = typeof employeeCredit.idempotencyKey === 'string'
    ? employeeCredit.idempotencyKey
    : `credit:${operationId}`;
  if (!employeeId || amount <= 0) throw new Error('La comanda ejecutiva no tiene un colaborador válido.');

  await recordEmployeeCreditTransaction(supabaseAdmin, {
    tenantId,
    employeeId,
    type: 'CHARGE',
    amount,
    idempotencyKey,
    orderId,
    reference: orderNumber,
    createdBy: userId
  });
}

async function syncPayment(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  const scope = readOperationalScope(payload);
  const orderNumber = typeof payload?.orderNumber === 'string' ? payload.orderNumber.trim() : '';
  const payments = Array.isArray(payload?.payments) ? payload.payments : [];
  if (!orderNumber || payments.length === 0) throw new Error('El pago no contiene una orden y un desglose válido.');

  const orderResult = await supabaseAdmin
    .from('pos_orders')
    .select('id, branch_id, cash_shift_id, cash_register_id, terminal_id')
    .eq('tenant_id', tenantId)
    .eq('idempotency_key', `order:${tenantId}:${orderNumber}`)
    .maybeSingle();
  if (orderResult.error || !orderResult.data) {
    throw new Error('La orden aún no existe en la nube; se reintentará después de sincronizar la comanda.');
  }

  const allowedMethods = new Set(['CASH', 'CARD', 'SINPE', 'MIXED', 'CREDIT']);
  const inserted: string[] = [];
  for (const [index, payment] of payments.entries()) {
    const amount = safeNumber(payment?.amount, 0);
    if (amount <= 0) continue;
    const method = allowedMethods.has(payment?.method) ? payment.method : 'CASH';
    const idempotencyKey = `${operationId}:${index}`;
    const existing = await supabaseAdmin
      .from('pos_payments')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (existing.data) {
      inserted.push(existing.data.id);
      continue;
    }

    const paymentResult = await supabaseAdmin
      .from('pos_payments')
      .insert({
        tenant_id: tenantId,
        order_id: orderResult.data.id,
        branch_id: scope.branchId || orderResult.data.branch_id,
        cash_shift_id: scope.cashShiftId || orderResult.data.cash_shift_id,
        cash_register_id: scope.cashRegisterId || orderResult.data.cash_register_id,
        terminal_id: scope.terminalId || orderResult.data.terminal_id,
        amount,
        method,
        provider: typeof payment?.provider === 'string' ? payment.provider.slice(0, 80) : 'POS_OFFLINE_SYNC',
        provider_transaction_id: typeof payment?.reference === 'string' ? payment.reference.slice(0, 160) : null,
        status: 'PENDING',
        idempotency_key: idempotencyKey
      })
      .select('id')
      .single();
    if (paymentResult.error || !paymentResult.data) throw new Error('No se pudo registrar el pago pendiente.');
    inserted.push(paymentResult.data.id);
  }

  const creditAmount = payments
    .filter((payment: any) => payment?.method === 'CREDIT')
    .reduce((total: number, payment: any) => total + safeNumber(payment?.amount, 0), 0);
  if (creditAmount > 0) await syncEmployeeCredit(tenantId, userId, operationId, orderResult.data.id, orderNumber, payload, creditAmount);

  if (payload?.closeOrder === true) {
    const closeResult = await supabaseAdmin
      .from('pos_orders')
      .update({ status: 'CLOSED', closed_at: new Date().toISOString() })
      .eq('id', orderResult.data.id)
      .eq('tenant_id', tenantId);
    if (closeResult.error) throw new Error('No se pudo cerrar la orden en la nube.');
  }

  await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: userId,
    action: 'OFFLINE_SYNC',
    actor_employee_id: employeeId || null,
    entity_type: 'PAYMENT',
    entity_id: orderResult.data.id,
    request_id: operationId,
    metadata: { paymentIds: inserted, orderNumber, status: 'PENDING', source: 'pwa' }
  });

  return { orderId: orderResult.data.id, paymentIds: inserted, status: 'PENDING' };
}

async function findOrder(tenantId: string, orderNumber: unknown) {
  const normalizedOrderNumber = typeof orderNumber === 'string' ? orderNumber.trim() : '';
  if (!normalizedOrderNumber) throw new Error('La operación no contiene un número de orden válido.');
  const result = await supabaseAdmin
    .from('pos_orders')
    .select('id, branch_id')
    .eq('tenant_id', tenantId)
    .eq('idempotency_key', `order:${tenantId}:${normalizedOrderNumber}`)
    .maybeSingle();
  if (result.error || !result.data) throw new Error('La orden aún no existe en la nube; se reintentará después de sincronizar la comanda.');
  return { id: result.data.id, branchId: result.data.branch_id, orderNumber: normalizedOrderNumber };
}

async function syncInventory(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  readOperationalScope(payload);
  const order = await findOrder(tenantId, payload?.orderNumber);
  const items = Array.isArray(payload?.items)
    ? payload.items
      .filter((item: any) => item && typeof item.name === 'string' && safeNumber(item.quantity, 0) > 0)
      .map((item: any) => ({
        name: item.name.slice(0, 200),
        quantity: safeNumber(item.quantity, 0),
        menuItemId: isUuid(item.menuItemId) ? item.menuItemId : null
      }))
    : [];
  if (items.length === 0) throw new Error('La operación de inventario no contiene artículos válidos.');

  const mappedItems = await Promise.all(items.map(async (item: any) => ({
    ...item,
    menuItemId: await resolveCloudMenuItemId(
      supabaseAdmin,
      tenantId,
      order.branchId,
      item.menuItemId,
      item.name
    )
  })));

  const actorId = isUuid(userId) ? userId : null;
  const rpc = await supabaseAdmin.rpc('apply_offline_inventory', {
    p_tenant_id: tenantId,
    p_operation_id: operationId,
    p_created_by: actorId,
    p_order_id: order.id,
    p_items: mappedItems
  });
  if (rpc.error) throw new Error('No se pudo aplicar el descuento de inventario en la nube.');

  await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: userId,
    action: 'OFFLINE_SYNC',
    actor_employee_id: employeeId || null,
    entity_type: 'INVENTORY',
    entity_id: order.id,
    request_id: operationId,
    metadata: { ...rpc.data, orderNumber: order.orderNumber, source: 'pwa' }
  });
  return { orderId: order.id, ...rpc.data };
}

async function syncInvoice(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  const scope = readOperationalScope(payload);
  const order = await findOrder(tenantId, payload?.orderNumber);
  const clave = typeof payload?.clave === 'string' ? payload.clave.trim() : '';
  const consecutivo = typeof payload?.consecutivo === 'string' ? payload.consecutivo.trim() : '';
  if (!clave || !consecutivo) throw new Error('El comprobante offline no contiene clave y consecutivo.');
  if (!['FE', 'TE', 'NC', 'ND'].includes(payload?.documentType)) throw new Error('El tipo de comprobante offline no es válido.');

  const branch = await findBranch(tenantId, scope.branchId);
  if (!branch) throw new Error('No existe una sucursal activa para registrar el comprobante.');

  const existing = await supabaseAdmin
    .from('pos_invoices')
    .select('id, hacienda_status')
    .eq('tenant_id', tenantId)
    .eq('clave', clave)
    .maybeSingle();
  if (existing.error) throw new Error('No se pudo verificar el comprobante offline.');
  if (existing.data) return { invoiceId: existing.data.id, status: existing.data.hacienda_status, alreadyExists: true };

  const invoice = await supabaseAdmin.from('pos_invoices').insert({
    tenant_id: tenantId,
    branch_id: branch.id,
    order_id: order.id,
    cash_shift_id: scope.cashShiftId,
    cash_register_id: scope.cashRegisterId,
    terminal_id: scope.terminalId,
    clave: clave.slice(0, 50),
    consecutivo: consecutivo.slice(0, 20),
    document_type: payload.documentType,
    hacienda_status: 'PENDING',
    total: Math.max(0, safeNumber(payload.total, 0)),
    invoice_data: payload.invoiceData && typeof payload.invoiceData === 'object' ? payload.invoiceData : {},
    xml_content: typeof payload.xmlContent === 'string' ? payload.xmlContent : null
  }).select('id, hacienda_status').single();
  if (invoice.error || !invoice.data) {
    const conflict = await supabaseAdmin
      .from('pos_invoices')
      .select('id, hacienda_status')
      .eq('tenant_id', tenantId)
      .eq('clave', clave)
      .maybeSingle();
    if (conflict.data) return { invoiceId: conflict.data.id, status: conflict.data.hacienda_status, alreadyExists: true };
    const consecutiveConflict = await supabaseAdmin
      .from('pos_invoices')
      .select('id, hacienda_status')
      .eq('tenant_id', tenantId)
      .eq('consecutivo', consecutivo)
      .maybeSingle();
    if (consecutiveConflict.data) {
      return {
        invoiceId: consecutiveConflict.data.id,
        status: consecutiveConflict.data.hacienda_status,
        alreadyExists: true
      };
    }
    throw new Error('No se pudo guardar el comprobante offline.');
  }

  await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: userId,
    action: 'OFFLINE_SYNC',
    actor_employee_id: employeeId || null,
    entity_type: 'INVOICE',
    entity_id: invoice.data.id,
    request_id: operationId,
    metadata: { orderNumber: order.orderNumber, clave, status: 'PENDING', source: 'pwa' }
  });
  return { invoiceId: invoice.data.id, status: invoice.data.hacienda_status, alreadyExists: false };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.query.action === 'employee-credit') return handleEmployeeCreditRequest(req, res);
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });

  const auth = await requireAuth(req, res);
  if (!auth) return;

  const body = (req.body || {}) as {
    operationId?: unknown;
    tenantId?: unknown;
    action?: unknown;
    actorUserId?: unknown;
    actorEmployeeId?: unknown;
    payload?: unknown;
  };
  const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
  const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';
  const action = typeof body.action === 'string' ? body.action : '';

  if (!operationId || operationId.length > 160) return res.status(400).json({ error: 'operationId es requerido.' });
  if (!tenantId || tenantId !== auth.tenantId) return res.status(403).json({ error: 'El tenant de la operación no coincide con la sesión.' });
  if (!employeeSessionActorMatches(body.actorUserId, body.actorEmployeeId, auth)) {
    return res.status(403).json({ error: 'La identidad que creó la operación no coincide con la sesión activa.' });
  }
  if (!SUPPORTED_ACTIONS.has(action)) {
    return res.status(422).json({ error: `La operación ${action || 'desconocida'} aún no está habilitada para sincronización.` });
  }
  if (!requireRole(auth, res, ROLE_PERMISSIONS.offlineSync[action as keyof typeof ROLE_PERMISSIONS.offlineSync])) return;

  // Pausa inventario antes de toda lectura/escritura de negocio; las demás acciones siguen.
  if (shouldPauseOfflineSyncAction(action)) {
    return res.status(423).json({
      error: 'La sincronización de inventario está pausada temporalmente; la operación se conserva en este dispositivo.',
      code: OFFLINE_INVENTORY_SYNC_PAUSED_CODE
    });
  }

  const existingAudit = await supabaseAdmin
    .from('pos_audit_events')
    .select('id, metadata')
    .eq('tenant_id', tenantId)
    .eq('request_id', operationId)
    .limit(1)
    .maybeSingle();
  if (existingAudit.data) return res.status(200).json({ success: true, alreadyApplied: true, result: existingAudit.data.metadata });

  try {
    if (CASH_CONTROL_ACTIONS.has(action)) {
      const result = await executeCashControlAction(action as CashControlAction, tenantId, auth, operationId, body.payload);
      return res.status(200).json({ success: true, alreadyApplied: false, result });
    }
    const result = action === 'PAYMENT'
      ? await syncPayment(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
      : action === 'TRANSFER_TABLE_ACCOUNT'
        ? await syncTableAccountTransfer(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
      : action === 'DEDUCT_INVENTORY'
        ? await syncInventory(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
        : action === 'EMIT_INVOICE'
          ? await syncInvoice(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
          : await syncTable(tenantId, auth.userId, auth.employeeId, operationId, body.payload);
    return res.status(200).json({ success: true, alreadyApplied: false, result });
  } catch (error: any) {
    console.error('[Offline Sync] Error:', error);
    return res.status(409).json({
      error: error?.message || 'No se pudo aplicar la operación offline.',
      ...(typeof error?.code === 'string' ? { code: error.code } : {})
    });
  }
}
