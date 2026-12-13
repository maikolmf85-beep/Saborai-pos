import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin } from '../_utils/supabase.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from '../_utils/security.js';
import { ROLE_PERMISSIONS } from '../_utils/rolePermissions.js';
import { employeeSessionActorMatches } from '../_utils/employeeSession.js';
import { recordEmployeeCreditTransaction } from '../_utils/employeeCredit.js';
import { handleEmployeeCreditRequest } from '../_utils/employeeCreditEndpoint.js';
import { handleOrderPrintProgressRequest } from '../_utils/orderPrintProgressEndpoint.js';
import { normalizeOrderPaymentRequest } from '../_utils/orderPayment.js';
import { effectiveTaxRate, parseTaxRate, parseTaxRegime, resolveTrustedMenuLine } from '../_utils/fiscalConfig.js';
import {
  validateTableAccountTransferPayload,
  verifyAuthoritativeTableAccountTransferFingerprint
} from '../_utils/tableAccountTransfer.js';
import { readPagedRows } from '../_utils/paginatedRows.js';

const SUPPORTED_ACTIONS = new Set(['UPDATE_TABLE', 'TRANSFER_TABLE_ACCOUNT', 'RECONCILE_TABLE_STATE', 'PAYMENT', 'DEDUCT_INVENTORY', 'EMIT_INVOICE']);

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

async function findBranch(tenantId: string, branchId?: string | null, db: any = supabaseAdmin) {
  let query = db
    .from('pos_branches')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('is_active', true);
  if (branchId) query = query.eq('id', branchId);
  const { data, error } = await query.order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (error) throw new Error('No se pudo localizar una sucursal operativa.');
  return data;
}

async function readTenantFiscalSettings(tenantId: string) {
  const { data, error } = await supabaseAdmin
    .from('tenants')
    .select('tax_regime, include_service10_by_default, round_to_integer')
    .eq('id', tenantId)
    .maybeSingle();
  const taxRegime = parseTaxRegime(data?.tax_regime);
  if (error || !data || !taxRegime
    || typeof data.include_service10_by_default !== 'boolean'
    || typeof data.round_to_integer !== 'boolean') {
    throw new Error('No se pudo confirmar la configuración fiscal del restaurante en el servidor.');
  }
  return {
    taxRegime,
    includeService10ByDefault: data.include_service10_by_default,
    roundToInteger: data.round_to_integer
  };
}

async function syncTable(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  const scope = readOperationalScope(payload);
  const table = payload && typeof payload === 'object' ? payload : null;
  if (!table || !table.name) throw new Error('El payload de la mesa es inválido.');

  const branch = await findBranch(tenantId, scope.branchId);
  if (!branch) throw new Error('No existe una sucursal activa para este restaurante.');

  const activeOrder = table.activeOrder;
  let existingOrderRow: any = null;
  let orderFiscalSnapshot: { taxRegime: 'TRADITIONAL' | 'SIMPLIFIED'; includeService10: boolean; roundToInteger: boolean } | null = null;
  let trustedOrderItems: Array<{ item: any; catalogItem: any; unitPrice: number; taxRate: number; selectedModifiers: unknown[] }> = [];
  if (activeOrder && typeof activeOrder.orderNumber === 'string' && activeOrder.orderNumber.trim()) {
    const configured = await readTenantFiscalSettings(tenantId);
    const orderKey = `order:${tenantId}:${activeOrder.orderNumber.trim()}`;
    const existingOrderResult = await supabaseAdmin
      .from('pos_orders')
      .select('id, status, tax_regime_snapshot, include_service10_snapshot, round_to_integer_snapshot')
      .eq('tenant_id', tenantId)
      .eq('idempotency_key', orderKey)
      .maybeSingle();
    if (existingOrderResult.error) throw new Error('No se pudo verificar el estado de la orden en la nube.');
    existingOrderRow = existingOrderResult.data;
    if (existingOrderRow?.status === 'CLOSED' || existingOrderRow?.status === 'CANCELLED') {
      throw new Error('La orden ya está cerrada o cancelada; no se puede modificar.');
    }
    orderFiscalSnapshot = {
      taxRegime: parseTaxRegime(existingOrderRow?.tax_regime_snapshot) || configured.taxRegime,
      includeService10: typeof existingOrderRow?.include_service10_snapshot === 'boolean'
        ? existingOrderRow.include_service10_snapshot : configured.includeService10ByDefault,
      roundToInteger: typeof existingOrderRow?.round_to_integer_snapshot === 'boolean'
        ? existingOrderRow.round_to_integer_snapshot : configured.roundToInteger
    };

    const items = Array.isArray(activeOrder.items) ? activeOrder.items : [];
    if (items.length > 0) {
      const externalIds: string[] = items.map((item: any) => typeof item?.id === 'string' ? item.id.trim() : '');
      if (externalIds.some((id: string) => !id || id.length > 160)) {
        throw new Error('Una partida de la orden no tiene un identificador de menú válido.');
      }
      const uniqueIds = Array.from(new Set<string>(externalIds));
      const catalogResult = await supabaseAdmin
        .from('pos_menu_items')
        .select('id, external_id, name, price, tax_rate, modifiers, station')
        .eq('tenant_id', tenantId)
        .is('branch_id', null)
        .in('external_id', uniqueIds);
      if (catalogResult.error) throw new Error('No se pudo verificar el catálogo fiscal del restaurante.');
      const catalogByExternalId = new Map<string, any>((catalogResult.data || []).map((row: any) => [String(row.external_id), row] as [string, any]));
      if (uniqueIds.some(id => !catalogByExternalId.has(id))) {
        throw new Error('El artículo no está en el catálogo fiscal del servidor. Inicie sesión como administrador para sincronizar el menú y vuelva a intentar.');
      }
      trustedOrderItems = items.map((item: any) => {
        const catalogItem = catalogByExternalId.get(String(item.id).trim()) as any;
        const catalogRate = parseTaxRate(catalogItem.tax_rate);
        if (catalogRate === null) throw new Error('El catálogo del servidor contiene una tasa IVA no permitida.');
        const trustedLine = resolveTrustedMenuLine(catalogItem.price, catalogItem.modifiers, item.selectedModifiers);
        if (!trustedLine) throw new Error(`El precio o los modificadores de «${catalogItem.name}» no coinciden con el catálogo autorizado.`);
        return {
          item,
          catalogItem,
          unitPrice: trustedLine.unitPrice,
          taxRate: effectiveTaxRate(catalogRate, orderFiscalSnapshot!.taxRegime),
          selectedModifiers: trustedLine.selectedModifiers
        };
      });
    }
  }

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
  const tableResult = await supabaseAdmin.from('pos_tables').upsert(tableRow, { onConflict: 'id' }).select('id').single();
  if (tableResult.error || !tableResult.data) throw new Error('No se pudo guardar la mesa en la nube.');

  let orderId: string | null = null;
  if (activeOrder && typeof activeOrder.orderNumber === 'string' && activeOrder.orderNumber.trim()) {
    const orderKey = `order:${tenantId}:${activeOrder.orderNumber.trim()}`;
    if (existingOrderRow) {
      orderId = existingOrderRow.id;
      const updateResult = await supabaseAdmin
        .from('pos_orders')
        .update({
          branch_id: branch.id,
          tax_regime_snapshot: orderFiscalSnapshot?.taxRegime,
          include_service10_snapshot: orderFiscalSnapshot?.includeService10,
          round_to_integer_snapshot: orderFiscalSnapshot?.roundToInteger,
          ...(scope.cashRegisterId ? { cash_register_id: scope.cashRegisterId } : {}),
          ...(scope.cashShiftId ? { cash_shift_id: scope.cashShiftId } : {}),
          ...(scope.terminalId ? { terminal_id: scope.terminalId } : {}),
          table_id: tableResult.data.id,
          server_name: typeof activeOrder.server === 'string' ? activeOrder.server.slice(0, 120) : null
        })
        .eq('id', orderId)
        .eq('tenant_id', tenantId);
      if (updateResult.error) throw new Error('No se pudo actualizar la orden en la nube.');
    } else {
      const orderResult = await supabaseAdmin
        .from('pos_orders')
        .insert({
          tenant_id: tenantId,
          branch_id: branch.id,
          tax_regime_snapshot: orderFiscalSnapshot?.taxRegime,
          include_service10_snapshot: orderFiscalSnapshot?.includeService10,
          round_to_integer_snapshot: orderFiscalSnapshot?.roundToInteger,
          cash_register_id: scope.cashRegisterId,
          cash_shift_id: scope.cashShiftId,
          terminal_id: scope.terminalId,
          table_id: tableResult.data.id,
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
    if (!orderId) throw new Error('No se pudo confirmar la orden antes de sincronizar sus artículos.');
    const itemRows = trustedOrderItems.map(({ item, catalogItem, unitPrice, taxRate, selectedModifiers }) => ({
        menu_item_id: catalogItem.id,
        name_snapshot: String(catalogItem.name || 'Producto').slice(0, 200),
        quantity: Math.max(0.001, safeNumber(item.quantity, 1)),
        sub_account_id: Math.max(1, Math.floor(safeNumber(item.subAccountId, 1))),
        unit_price: unitPrice,
        tax_rate: taxRate,
        modifiers: selectedModifiers,
        notes: typeof item.notes === 'string' ? item.notes.slice(0, 500) : null,
        station: catalogItem.station === 'Bar' ? 'Bar' : catalogItem.station === 'Postres' ? 'Postres' : 'Cocina',
        kds_status: item.kdsStatus === 'IN_PREPARATION' || item.kdsStatus === 'READY' || item.kdsStatus === 'SERVED'
          ? item.kdsStatus : 'PENDING'
    }));
    const { data: replaceResult, error: replaceError } = await supabaseAdmin.rpc('replace_pos_order_items_atomic', {
      p_tenant_id: tenantId,
      p_order_id: orderId,
      p_operation_id: operationId,
      p_items: itemRows
    });
    if (replaceError || !replaceResult || typeof replaceResult !== 'object'
      || Array.isArray(replaceResult)
      || replaceResult.orderId !== orderId
      || replaceResult.itemCount !== itemRows.length) {
      throw new Error(replaceError?.message || 'No se pudieron confirmar las partidas sincronizadas de forma atómica.');
    }
  }

  await supabaseAdmin.from('pos_audit_events').insert({
    tenant_id: tenantId,
    actor_user_id: userId,
    action: 'OFFLINE_SYNC',
    actor_employee_id: employeeId || null,
    entity_type: 'TABLE',
    entity_id: tableResult.data.id,
    request_id: operationId,
    metadata: { orderId, tableNumber: table.number, source: 'pwa' }
  });

  return { tableId: tableResult.data.id, orderId };
}

async function syncTableAccountTransfer(tenantId: string, userId: string, employeeId: string | undefined, operationId: string, payload: any) {
  if (!isUuid(tenantId)) throw new Error('El tenant no tiene un identificador válido para trasladar la cuenta.');
  const transfer = await validateTableAccountTransferPayload(tenantId, operationId, payload);
  await verifyAuthoritativeTableAccountTransferFingerprint(tenantId, operationId, transfer, supabaseAdmin);

  const { data, error } = await supabaseAdmin.rpc('transfer_pos_table_account', {
    p_tenant_id: tenantId,
    p_operation_id: operationId,
    p_actor_user_id: userId,
    p_actor_employee_id: employeeId || null,
    p_order_number: transfer.orderNumber,
    p_branch_code: transfer.branchCode,
    p_source_table: transfer.sourceTable,
    p_destination_table: transfer.destinationTable,
    p_fingerprint: transfer.fingerprint
  });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new Error('La transferencia atómica no está habilitada en el servidor; su propuesta SQL requiere aprobación y aplicación por separado.');
    }
    throw new Error(error.message || 'El servidor no confirmó el traslado atómico de la cuenta.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || data.orderNumber !== transfer.orderNumber
    || data.sourceClientTableId !== transfer.sourceTable.id
    || data.destinationClientTableId !== transfer.destinationTable.id
    || data.payloadFingerprint !== transfer.fingerprint
    || data.authoritativeState?.branchId !== data.branchId
    || !Array.isArray(data.authoritativeState?.tables)
    || data.authoritativeState.tables.length !== 2
    || data.authoritativeState.order?.orderNumber !== transfer.orderNumber
    || data.authoritativeState.order?.tableId !== transfer.destinationTable.id) {
    throw new Error('El servidor no devolvió una confirmación válida del traslado.');
  }
  return data;
}

const MAX_AUTHORITATIVE_TABLES = 20_000;
const MAX_AUTHORITATIVE_ORDERS = 50_000;
const MAX_AUTHORITATIVE_ORDER_ITEMS = 100_000;
const AUTHORITATIVE_ORDER_ID_BATCH_SIZE = 100;
const MAX_RECONCILIATION_RESPONSE_BYTES = 3_500_000;

export async function readAuthoritativeTableState(tenantId: string, requestedBranchId: unknown, db: any = supabaseAdmin) {
  if (!isUuid(requestedBranchId)) throw new Error('Se requiere el UUID de la sucursal activa para reconciliar el salón.');
  const branch = await findBranch(tenantId, requestedBranchId, db);
  if (!branch || branch.id !== requestedBranchId) {
    throw new Error('La sucursal solicitada no está activa o no pertenece al restaurante autenticado.');
  }

  const activeStatuses = ['OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED'];
  const [tableRows, orderRows] = await Promise.all([
    readPagedRows<any>('mesas de la sucursal', MAX_AUTHORITATIVE_TABLES, (cursor, limit) => {
      let query = db.from('pos_tables')
        .select('id, branch_id, name, table_number, zone, seats, status, position')
        .eq('tenant_id', tenantId)
        .eq('branch_id', branch.id)
        .not('table_number', 'is', null)
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }),
    readPagedRows<any>('órdenes activas de la sucursal', MAX_AUTHORITATIVE_ORDERS, (cursor, limit) => {
      let query = db.from('pos_orders')
        .select('id, branch_id, table_id, order_number, status, server_name, opened_at')
        .eq('tenant_id', tenantId)
        .eq('branch_id', branch.id)
        .in('status', activeStatuses)
        .not('table_id', 'is', null)
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    })
  ]);
  if (tableRows.some((row: any) => row.branch_id !== branch.id)
    || orderRows.some((row: any) => row.branch_id !== branch.id)) {
    throw new Error('La lectura devolvió filas fuera de la sucursal activa; se rechazó el snapshot.');
  }
  const tables = tableRows.filter((row: any) => Number.isInteger(row.table_number) && row.table_number > 0);
  const tableIds = new Set(tables.map((table: any) => table.id));
  const orders = orderRows.filter((order: any) => order.table_id && tableIds.has(order.table_id));
  const orderIds = orders.map((order: any) => order.id);
  let itemRows: any[] = [];
  for (let index = 0; index < orderIds.length; index += AUTHORITATIVE_ORDER_ID_BATCH_SIZE) {
    const batchIds = orderIds.slice(index, index + AUTHORITATIVE_ORDER_ID_BATCH_SIZE);
    const batchIdSet = new Set(batchIds);
    const remainingItemCapacity = MAX_AUTHORITATIVE_ORDER_ITEMS - itemRows.length;
    const batchRows = await readPagedRows<any>(
      'partidas de órdenes activas',
      remainingItemCapacity,
      (cursor, limit) => {
        let query = db.from('pos_order_items')
          .select('id, order_id, menu_item_id, name_snapshot, quantity, unit_price, tax_rate, modifiers, notes, station, kds_status, created_at')
          .eq('tenant_id', tenantId)
          .in('order_id', batchIds)
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      }
    );
    if (batchRows.some((row: any) => !batchIdSet.has(row.order_id))) {
      throw new Error('La lectura de partidas incluyó órdenes fuera de la sucursal activa; se rechazó el snapshot.');
    }
    itemRows.push(...batchRows);
  }
  itemRows.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))
    || String(a.id).localeCompare(String(b.id)));
  const itemsByOrder = new Map<string, any[]>();
  itemRows.forEach(row => {
    const existing = itemsByOrder.get(row.order_id) || [];
    existing.push(row);
    itemsByOrder.set(row.order_id, existing);
  });
  const ordersByTable = new Map<string, any[]>();
  orders.forEach((order: any) => {
    const existing = ordersByTable.get(order.table_id) || [];
    existing.push(order);
    ordersByTable.set(order.table_id, existing);
  });

  return {
    branchId: branch.id,
    tables: tables.map((row: any) => {
      const tableOrders = ordersByTable.get(row.id) || [];
      if (tableOrders.length > 1) throw new Error('El estado cloud contiene más de una orden activa en una mesa.');
      const position = row.position && typeof row.position === 'object' ? row.position : {};
      const order = tableOrders[0];
      const items = order ? (itemsByOrder.get(order.id) || []).map((item: any) => ({
        id: String(item.menu_item_id || item.id),
        name: String(item.name_snapshot || 'Producto'),
        price: Number(item.unit_price) || 0,
        quantity: Number(item.quantity) || 1,
        cabysCode: '',
        taxRate: Number(item.tax_rate) || 0,
        category: item.station === 'Bar' || item.station === 'Postres' ? item.station : 'Cocina',
        notes: typeof item.notes === 'string' ? item.notes : undefined,
        selectedModifiers: Array.isArray(item.modifiers) ? item.modifiers : [],
        kdsStatus: item.kds_status === 'IN_PREPARATION' || item.kds_status === 'READY' || item.kds_status === 'SERVED'
          ? item.kds_status : 'PENDING'
      })) : [];
      return {
        id: row.id,
        branchId: row.branch_id,
        number: row.table_number,
        name: row.name,
        zone: row.zone,
        seats: row.seats,
        status: row.status,
        ...(order ? {
          activeOrder: {
            id: order.id,
            orderNumber: order.order_number,
            tableId: order.table_id,
            status: order.status,
            server: order.server_name || '',
            openedAt: order.opened_at,
            items
          }
        } : {}),
        // Keep layout fields available for callers that need to seed a missing local row.
        position: {
          x: Number(position.x) || 0,
          y: Number(position.y) || 0,
          rotation: Number(position.rotation) || 0,
          shape: position.shape === 'round' || position.shape === 'bar' ? position.shape : 'square'
        }
      };
    })
  };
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
  const request = normalizeOrderPaymentRequest(payload);
  if (payload?.currency !== undefined && payload.currency !== 'CRC') {
    throw new Error('Solo se permiten pagos en colones costarricenses.');
  }

  const { data, error } = await supabaseAdmin.rpc('apply_pos_order_payment', {
    p_tenant_id: tenantId,
    p_order_number: request.orderNumber,
    p_operation_id: operationId,
    p_account_id: request.accountId,
    p_payments: request.payments,
    p_branch_id: scope.branchId,
    p_cash_register_id: scope.cashRegisterId,
    p_cash_shift_id: scope.cashShiftId,
    p_terminal_id: scope.terminalId,
    p_actor_user_id: userId,
    p_actor_employee_id: employeeId || null
  });
  if (error || !data || typeof data !== 'object') {
    throw new Error(error?.message || 'No se pudo validar y registrar el pago en una sola operación.');
  }

  const result = data as Record<string, any>;
  const orderId = typeof result.orderId === 'string' ? result.orderId : '';
  if (!orderId) throw new Error('El servidor no confirmó la orden del pago.');

  const creditAmount = request.payments
    .filter(payment => payment.method === 'CREDIT')
    .reduce((total, payment) => total + payment.amount, 0);
  if (creditAmount > 0) {
    await syncEmployeeCredit(tenantId, userId, operationId, orderId, request.orderNumber, payload, creditAmount);
  }

  return { ...result, status: 'PENDING' };
}

async function findOrder(tenantId: string, orderNumber: unknown) {
  const normalizedOrderNumber = typeof orderNumber === 'string' ? orderNumber.trim() : '';
  if (!normalizedOrderNumber) throw new Error('La operación no contiene un número de orden válido.');
  const result = await supabaseAdmin
    .from('pos_orders')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('idempotency_key', `order:${tenantId}:${normalizedOrderNumber}`)
    .maybeSingle();
  if (result.error || !result.data) throw new Error('La orden aún no existe en la nube; se reintentará después de sincronizar la comanda.');
  return { id: result.data.id, orderNumber: normalizedOrderNumber };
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

  const actorId = isUuid(userId) ? userId : null;
  const rpc = await supabaseAdmin.rpc('apply_offline_inventory', {
    p_tenant_id: tenantId,
    p_operation_id: operationId,
    p_created_by: actorId,
    p_order_id: order.id,
    p_items: items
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
  if (req.query.action === 'order-print-progress') return handleOrderPrintProgressRequest(req, res);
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

  const existingAudit = await supabaseAdmin
    .from('pos_audit_events')
    .select('id, metadata')
    .eq('tenant_id', tenantId)
    .eq('request_id', operationId)
    .limit(1)
    .maybeSingle();
  if (existingAudit.data && action !== 'PAYMENT' && action !== 'TRANSFER_TABLE_ACCOUNT' && action !== 'RECONCILE_TABLE_STATE') {
    return res.status(200).json({ success: true, alreadyApplied: true, result: existingAudit.data.metadata });
  }

  try {
    const result = action === 'TRANSFER_TABLE_ACCOUNT'
      ? await syncTableAccountTransfer(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
      : action === 'RECONCILE_TABLE_STATE'
        ? await readAuthoritativeTableState(tenantId, (body.payload as any)?.branchId)
      : action === 'PAYMENT'
      ? await syncPayment(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
      : action === 'DEDUCT_INVENTORY'
        ? await syncInventory(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
        : action === 'EMIT_INVOICE'
          ? await syncInvoice(tenantId, auth.userId, auth.employeeId, operationId, body.payload)
      : await syncTable(tenantId, auth.userId, auth.employeeId, operationId, body.payload);
    const responseBody = { success: true, alreadyApplied: false, result };
    if (action === 'RECONCILE_TABLE_STATE'
      && new TextEncoder().encode(JSON.stringify(responseBody)).byteLength > MAX_RECONCILIATION_RESPONSE_BYTES) {
      throw new Error('El snapshot completo del salón excede el tamaño seguro de respuesta; se rechazó sin aplicar un estado parcial.');
    }
    return res.status(200).json(responseBody);
  } catch (error: any) {
    console.error('[Offline Sync] Error:', error);
    return res.status(409).json({ error: error?.message || 'No se pudo aplicar la operación offline.' });
  }
}
