import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const route = readFileSync(resolve(root, 'api/offline/sync.ts'), 'utf8');
const operations = readFileSync(resolve(root, 'api/_utils/cashControlOperations.ts'), 'utf8');
const permissions = readFileSync(resolve(root, 'api/_utils/rolePermissions.ts'), 'utf8');
const service = readFileSync(resolve(root, 'src/services/cashShiftService.ts'), 'utf8');
const dailyClient = readFileSync(resolve(root, 'src/services/dailyCashService.ts'), 'utf8');
const modal = readFileSync(resolve(root, 'src/components/CashShiftModal.tsx'), 'utf8');

test('las acciones diarias y de turno pasan por offline/sync y por la matriz de roles', () => {
  for (const action of ['DAILY_CASH_STATUS', 'OPEN_DAILY_CASH', 'CLOSE_DAILY_CASH', 'OPEN_CASH_SHIFT', 'CLOSE_CASH_SHIFT']) {
    assert.ok(route.includes(action), `Falta habilitar ${action} en offline/sync`);
    assert.ok(permissions.includes(`${action}:`), `Falta permiso explícito para ${action}`);
  }
  assert.match(route, /executeCashControlAction\(action as CashControlAction, tenantId, auth, operationId, body\.payload\)/);
  assert.match(route, /employeeSessionActorMatches\(body\.actorUserId, body\.actorEmployeeId, auth\)/);
  assert.match(permissions, /DAILY_CASH_STATUS: \['ADMIN', 'CAJERO', 'SALONERO_CAJA'\]/);
});

test('las operaciones diarias usan los RPC existentes y guardan la fecha original, sin mutar tablas desde el cliente', () => {
  assert.match(operations, /rpc\('pos_open_daily_cash',\s*\{\s*p_tenant_id: tenantId,\s*p_cash_register_id: register\.id,\s*p_opened_by: actorId/);
  assert.match(operations, /rpc\('pos_close_daily_cash',\s*\{\s*p_tenant_id: tenantId,\s*p_cash_register_id: register\.id,\s*p_business_date: businessDate,\s*p_closed_by: actorId/);
  assert.match(operations, /const actorId = auth\.employeeId \|\| auth\.userId/);
  assert.match(operations, /\.eq\('tenant_id', tenantId\)[\s\S]*?\.eq\('cash_register_id', register\.id\)/);
  assert.match(dailyClient, /syncOperation<unknown>\(action, payload, tenantId\)/);
  assert.doesNotMatch(dailyClient, /supabaseClient|\.from\('pos_daily_cash_/);
});

test('la apertura del turno requiere sesión diaria abierta y crea el turno con tenant, sucursal y caja resueltos por servidor', () => {
  assert.match(operations, /dailyState\.session\.status !== 'OPEN'/);
  assert.match(operations, /p_opened_by: actorId/);
  assert.match(operations, /branch_id: register\.branch_id,[\s\S]*?cash_register_id: register\.id,[\s\S]*?opened_by: actorId,[\s\S]*?legacy_id: shiftId/);
  assert.match(operations, /\.eq\('tenant_id', tenantId\)[\s\S]*?\.eq\('branch_id', register\.branch_id\)[\s\S]*?\.eq\('cash_register_id', register\.id\)/);
  assert.match(operations, /requireNoOpenShift\(tenantId, register\)/);
});

test('el cierre de turno llama pos_close_cash_shift y exige respuesta del servidor antes de archivar localmente', () => {
  assert.match(operations, /rpc\('pos_close_cash_shift'/);
  assert.match(operations, /p_shift_id: shiftResult\.data\.id/);
  assert.match(operations, /p_closed_by: actorId/);
  assert.match(service, /syncOperation<Record<string, unknown>>\('CLOSE_CASH_SHIFT'/);
  const closeMethod = service.slice(service.indexOf('async closeShift('));
  const remoteCall = closeMethod.indexOf("syncOperation<Record<string, unknown>>('CLOSE_CASH_SHIFT'");
  const localArchive = closeMethod.indexOf('this.shiftsHistory = [closedShift');
  const localRemove = closeMethod.indexOf('delete this.activeShiftsMap[targetRegisterId]');
  assert.ok(remoteCall >= 0 && localArchive > remoteCall && localRemove > remoteCall,
    'El estado local solo debe cerrarse después de la respuesta remota.');
  assert.match(closeMethod, /remoteResult\.legacyShiftId !== shift\.id/);
});

test('la UI mantiene separados Abrir caja y Abrir turno y no los vuelve a crear al cruzar medianoche', () => {
  assert.match(modal, /Abrir caja/);
  assert.match(modal, /Cerrar caja/);
  assert.match(modal, /Abrir turno/);
  assert.match(modal, /dailySession\.businessDate/);
  assert.match(modal, /Si cruza medianoche, la sesión sigue abierta/);
  assert.match(modal, /Solo la persona que abrió esta sesión puede cerrarla/);
});
