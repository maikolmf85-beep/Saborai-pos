import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la propuesta RPC bloquea origen/destino y hace orden + estados de mesa en una sola transacción', async () => {
  const sql = await read('../supabase/proposals/table-account-transfer-atomic.sql');
  assert.match(sql, /PROPUESTA NO APLICADA/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /status <> 'AVAILABLE'|v_destination_status <> 'AVAILABLE'/i);
  assert.match(sql, /update public\.pos_orders[\s\S]*set table_id = v_destination_table_id/i);
  assert.match(sql, /update public\.pos_tables[\s\S]*set status = 'AVAILABLE'/i);
  assert.match(sql, /update public\.pos_tables[\s\S]*set status = v_source_status/i);
  assert.match(sql, /insert into public\.pos_audit_events[\s\S]*request_id/i);
  assert.match(sql, /payloadFingerprint/);
  assert.doesNotMatch(sql, /delete from public\.pos_order_items/i);
  assert.doesNotMatch(sql, /delete from public\.pos_payments/i);
});

test('la ruta dedicada evita saltarse el fingerprint de la RPC en reintentos', async () => {
  const api = await read('../api/offline/sync.ts');
  const permissions = await read('../api/_utils/rolePermissions.ts');
  assert.match(api, /TRANSFER_TABLE_ACCOUNT/);
  assert.match(api, /rpc\('transfer_pos_table_account'/);
  assert.match(api, /action !== 'TRANSFER_TABLE_ACCOUNT'/);
  assert.match(api, /syncTableAccountTransfer\(tenantId/);
  assert.match(api, /p_actor_employee_id: employeeId \|\| null/);
  assert.match(permissions, /TRANSFER_TABLE_ACCOUNT: \['ADMIN', 'SALONERO', 'CAJERO', 'SALONERO_CAJA', 'WAITER'\]/);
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
  assert.match(service, /await input\.sync\(payload, operationId\)[\s\S]*input\.persist\(result\)/);
  assert.match(service, /localPersistenceError/);
  assert.match(db, /transaction\(storeName, 'readwrite'\)/);
  assert.match(taking, /printTrackingKey: table\?\.activeOrder\?\.printTrackingKey/);
  assert.match(printer, /order\.printTrackingKey \|\| `\$\{order\.tableId\}:\$\{order\.orderNumber\}`/);
  assert.match(service, /Never[\s\S]*create a ticket here/);
});
