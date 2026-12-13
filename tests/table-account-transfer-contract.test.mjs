import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la propuesta RPC bloquea origen/destino y hace orden + estados de mesa en una sola transacción', async () => {
  const sql = await read('../supabase/proposals/table-account-transfer-atomic-compatible.sql');
  assert.match(sql, /NUEVA VARIANTE COMPATIBLE/i);
  assert.match(sql, /20261017000000_pos_core\.sql/i);
  assert.match(sql, /20261021010000_offline_sync\.sql/i);
  assert.match(sql, /20261026000000_phase8_central_cash_registers\.sql/i);
  assert.match(sql, /20261028210000_pos_employee_sessions\.sql/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.doesNotMatch(sql, /drop function(?:\s+if exists)? public\.transfer_pos_table_account\(uuid, text, uuid, uuid, text, text, jsonb, jsonb\)/i);
  assert.match(sql, /create or replace function public\.transfer_pos_table_account\([\s\S]*?p_destination_table jsonb,\s*p_fingerprint text\s*\)/i);
  assert.match(sql, /create or replace function public\.transfer_pos_table_account\([\s\S]*?p_destination_table jsonb\s*\)\s*returns jsonb/i);
  assert.match(sql, /v_fingerprint := encode\(digest\(convert_to\(v_fingerprint_input, 'UTF8'\), 'sha256'\), 'hex'\)/i);
  assert.match(sql, /return public\.transfer_pos_table_account\([\s\S]*?v_fingerprint\s*\);/i);
  assert.match(sql, /v_legacy_fingerprint := encode\(digest\(convert_to\(jsonb_build_object\([\s\S]*?'sourceTable', p_source_table[\s\S]*?'destinationTable', p_destination_table/i);
  assert.match(sql, /v_existing_metadata->>'payloadFingerprint' is distinct from v_expected_fingerprint\s+and v_existing_metadata->>'payloadFingerprint' is distinct from v_legacy_fingerprint/i);
  assert.match(sql, /v_expected_fingerprint\s+is distinct from\s+p_fingerprint/i);
  assert.match(sql, /v_source_position->>'x'[\s\S]*?p_source_table->>'x'/i);
  assert.match(sql, /v_destination_position->>'rotation'[\s\S]*?p_destination_table->>'rotation'/i);
  assert.match(sql, /where id = v_requested_source_table_id[\s\S]*?table_number = \(p_source_table->>'number'\)::integer[\s\S]*?tenant_id = p_tenant_id[\s\S]*?branch_id = v_branch_id[\s\S]*?for update/i);
  assert.match(sql, /where id = v_requested_destination_table_id[\s\S]*?table_number = \(p_destination_table->>'number'\)::integer[\s\S]*?tenant_id = p_tenant_id[\s\S]*?branch_id = v_branch_id[\s\S]*?for update/i);
  assert.match(sql, /status <> 'AVAILABLE'|v_destination_status <> 'AVAILABLE'/i);
  assert.match(sql, /update public\.pos_orders[\s\S]*set table_id = v_destination_table_id/i);
  assert.match(sql, /update public\.pos_tables[\s\S]*set status = 'AVAILABLE'/i);
  assert.match(sql, /update public\.pos_tables[\s\S]*set status = v_source_status/i);
  assert.match(sql, /insert into public\.pos_audit_events[\s\S]*request_id/i);
  assert.match(sql, /payloadFingerprint/);
  assert.match(sql, /revoke all on function public\.transfer_pos_table_account\(uuid, text, uuid, uuid, text, text, jsonb, jsonb, text\)[\s\S]*?from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.transfer_pos_table_account\(uuid, text, uuid, uuid, text, text, jsonb, jsonb, text\)[\s\S]*?to service_role/i);
  assert.match(sql, /revoke all on function public\.transfer_pos_table_account\(uuid, text, uuid, uuid, text, text, jsonb, jsonb\)[\s\S]*?from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.transfer_pos_table_account\(uuid, text, uuid, uuid, text, text, jsonb, jsonb\)[\s\S]*?to service_role/i);
  assert.doesNotMatch(sql, /delete from public\.pos_order_items/i);
  assert.doesNotMatch(sql, /delete from public\.pos_payments/i);
});

test('las dependencias declaradas para la variante compatible existen y contienen los objetos requeridos', async () => {
  const core = await read('../supabase/migrations/20261017000000_pos_core.sql');
  const offline = await read('../supabase/migrations/20261021010000_offline_sync.sql');
  const registers = await read('../supabase/migrations/20261026000000_phase8_central_cash_registers.sql');
  const employees = await read('../supabase/migrations/20261028210000_pos_employee_sessions.sql');
  assert.match(core, /create extension if not exists pgcrypto/i);
  assert.match(core, /create table if not exists public\.pos_branches/i);
  assert.match(core, /create table if not exists public\.pos_tables/i);
  assert.match(core, /create table if not exists public\.pos_orders/i);
  assert.match(core, /create table if not exists public\.pos_audit_events/i);
  assert.match(offline, /pos_audit_events_tenant_request_uidx/i);
  assert.match(registers, /add column if not exists linked_zones/i);
  assert.match(employees, /create table if not exists public\.pos_employees/i);
  assert.match(employees, /add column if not exists actor_employee_id/i);
});

test('la ruta dedicada evita saltarse el fingerprint de la RPC en reintentos', async () => {
  const api = await read('../api/offline/sync.ts');
  const permissions = await read('../api/_utils/rolePermissions.ts');
  assert.match(api, /TRANSFER_TABLE_ACCOUNT/);
  assert.match(api, /rpc\('transfer_pos_table_account'/);
  assert.match(api, /action !== 'TRANSFER_TABLE_ACCOUNT'/);
  assert.match(api, /syncTableAccountTransfer\(tenantId/);
  assert.match(api, /p_actor_employee_id: employeeId \|\| null/);
  assert.match(api, /await verifyAuthoritativeTableAccountTransferFingerprint\(tenantId, operationId, transfer, supabaseAdmin\);[\s\S]*?rpc\('transfer_pos_table_account'/);
  assert.match(permissions, /TRANSFER_TABLE_ACCOUNT: \['ADMIN', 'SALONERO', 'CAJERO', 'SALONERO_CAJA', 'WAITER'\]/);
});

test('la reconciliación requiere branchId activo y pagina tablas, órdenes y partidas bajo tenant+sucursal', async () => {
  const api = await read('../api/offline/sync.ts');
  const app = await read('../src/App.tsx');
  const cloud = await read('../src/services/posCloudService.ts');
  const transfer = await read('../src/services/tableAccountTransfer.ts');
  assert.match(api, /readAuthoritativeTableState\(tenantId, \(body\.payload as any\)\?\.branchId\)/);
  assert.match(api, /findBranch\(tenantId, requestedBranchId, db\)/);
  assert.match(api, /from\('pos_tables'\)[\s\S]*?\.eq\('tenant_id', tenantId\)[\s\S]*?\.eq\('branch_id', branch\.id\)/);
  assert.match(api, /from\('pos_orders'\)[\s\S]*?\.eq\('tenant_id', tenantId\)[\s\S]*?\.eq\('branch_id', branch\.id\)/);
  assert.match(api, /from\('pos_order_items'\)[\s\S]*?\.eq\('tenant_id', tenantId\)[\s\S]*?\.in\('order_id', batchIds\)/);
  assert.match(api, /readPagedRows<any>\('mesas de la sucursal'/);
  assert.match(api, /readPagedRows<any>\('órdenes activas de la sucursal'/);
  assert.match(api, /readPagedRows<any>\([\s\S]*?'partidas de órdenes activas'/);
  assert.doesNotMatch(api, /\.limit\((?:2000|5000)\)/);
  assert.match(app, /branchId: activeBranchId/);
  assert.match(cloud, /readAuthoritativeTableState\(tenantId: string, branchId: string\)/);
  assert.match(transfer, /storedIntents\.filter\(intent => intent\.branchId === input\.branchId\)/);
  assert.match(transfer, /Hay un traslado pendiente sin sucursal identificable/);
});

test('el cliente sincroniza primero y persiste ambas mesas en una sola operación local', async () => {
  const app = await read('../src/App.tsx');
  const db = await read('../src/services/db.ts');
  const taking = await read('../src/components/OrderTaking.tsx');
  const printer = await read('../src/services/printerService.ts');
  const service = await read('../src/services/tableAccountTransfer.ts');
  assert.match(app, /executeTableAccountTransfer/);
  assert.match(app, /saveItemsAtomically\('tables'/);
  assert.match(app, /posCloudService\.transferTableAccount/);
  assert.match(app, /handleUpdateKdsOrdersRealtime\(result\.kdsOrders\)/);
  assert.match(service, /writeTableAccountTransferIntent\(intent, input\.storage\)[\s\S]*await input\.sync\(payload, operationId\)/);
  assert.match(service, /status: 'SERVER_CONFIRMED'[\s\S]*input\.persist\(confirmedResult\)/);
  assert.match(service, /localPersistenceError/);
  assert.match(service, /!source\.activeOrder[\s\S]*destination\.activeOrder\?\.orderNumber === intent\.payload\.orderNumber/);
  assert.match(service, /retryTransfer\(intent\.payload, intent\.operationId\)/);
  assert.match(service, /export async function reconcileTableAccountTransfers/);
  assert.match(app, /reconcileTableAccountTransfers/);
  assert.match(db, /transaction\(storeName, 'readwrite'\)/);
  assert.match(taking, /printTrackingKey: table\?\.activeOrder\?\.printTrackingKey/);
  assert.match(printer, /order\.printTrackingKey \|\| `\$\{order\.tableId\}:\$\{order\.orderNumber\}`/);
  assert.match(service, /Never[\s\S]*create a ticket here/);
});
