import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const api = readFileSync(resolve(root, 'api/offline/sync.ts'), 'utf8');
const permissions = readFileSync(resolve(root, 'api/_utils/rolePermissions.ts'), 'utf8');
const app = readFileSync(resolve(root, 'src/App.tsx'), 'utf8');

test('la acción de traslado usa la RPC transaccional existente con el tenant y el actor autenticados', () => {
  assert.match(api, /TRANSFER_TABLE_ACCOUNT/);
  assert.match(api, /rpc\('transfer_pos_table_account'/);
  for (const argument of [
    'p_tenant_id: tenantId',
    'p_operation_id: operationId',
    'p_actor_user_id: userId',
    'p_actor_employee_id: employeeId || null',
    'p_order_number: orderNumber',
    'p_branch_code: branchCode',
    'p_source_table: sourceTable',
    'p_destination_table: destinationTable'
  ]) assert.ok(api.includes(argument), `Falta el argumento ${argument}`);
  assert.doesNotMatch(api, /TRANSFER_TABLE_ITEM/);
});

test('el endpoint limita el traslado a los roles operativos autorizados', () => {
  assert.match(permissions, /TRANSFER_TABLE_ACCOUNT: \['ADMIN', 'SALONERO', 'CAJERO', 'SALONERO_CAJA', 'WAITER'\]/);
});

test('el cliente reintenta con el mismo ID y solo publica estado local tras la confirmación', () => {
  assert.match(app, /previousAttempt\?\.signature === signature[\s\S]*previousAttempt\.operationId/);
  assert.match(app, /'TRANSFER_TABLE_ACCOUNT'[\s\S]*tenant\.id,[\s\S]*operationId/);
  const sendCall = app.indexOf('confirmation = await sendTransfer();');
  const localBroadcast = app.indexOf('handleUpdateTables(latestTransfer.tables)');
  assert.ok(sendCall >= 0 && localBroadcast > sendCall, 'El cambio local/realtime debe ocurrir después de la confirmación RPC.');
  assert.doesNotMatch(app, /enqueueOfflineAction\('TRANSFER_TABLE_ACCOUNT'/);
});

test('una actualización vieja de la orden no puede volver a asociarla con la mesa origen', () => {
  const preflightIndex = api.indexOf('const existingOrderCheck = await supabaseAdmin');
  const staleGuardIndex = api.indexOf("code: 'TABLE_ACCOUNT_MOVED'", preflightIndex);
  const upsertIndex = api.indexOf(".upsert(tableRow", preflightIndex);
  assert.ok(preflightIndex >= 0 && staleGuardIndex > preflightIndex && upsertIndex > staleGuardIndex);
});

test('no se agregó otro entrypoint de Vercel para esta operación', () => {
  const entrypoints = readdirSync(resolve(root, 'api')).filter(name => name.endsWith('.ts'));
  assert.ok(entrypoints.length <= 12, `Hay ${entrypoints.length} funciones top-level: ${entrypoints.join(', ')}`);
});
