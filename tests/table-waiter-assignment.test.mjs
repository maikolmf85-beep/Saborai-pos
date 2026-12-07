import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultTableServerName,
  getTableServiceStaff,
  isGenericTableServer,
  isTableServiceServerName,
  isTableServiceRole,
  requiresWaiterPin
} from '../src/services/tableWaiterAssignment.ts';

const staff = [
  { id: 'admin', name: 'Ana Admin', role: 'ADMIN', active: true },
  { id: 'server', name: 'Luis Salón', role: 'SALONERO', active: true },
  { id: 'server-cash', name: 'Marta Caja', role: 'SALONERO_CAJA', active: true },
  { id: 'legacy-waiter', name: 'Mesero legado', role: 'WAITER', active: true },
  { id: 'cashier', name: 'Cajero', role: 'CAJERO', active: true },
  { id: 'cook', name: 'Cocinero', role: 'COCINERO', active: true },
  { id: 'misc', name: 'Misceláneo', role: 'MISCELANEO', active: true },
  { id: 'inactive', name: 'Salonero inactivo', role: 'SALONERO', active: false }
];

test('el selector de mesas incluye solo administradores y personal de salón activo', () => {
  assert.deepEqual(getTableServiceStaff(staff).map(member => member.id), [
    'admin', 'server', 'server-cash', 'legacy-waiter'
  ]);
  assert.equal(isTableServiceRole('COCINERO'), false);
  assert.equal(isTableServiceRole('MISCELANEO'), false);
});

test('no exige PIN para una mesa disponible o sin una asignación real', () => {
  assert.equal(requiresWaiterPin('AVAILABLE', undefined, 'Ana Admin'), false);
  assert.equal(requiresWaiterPin('OCCUPIED', 'Salonero general', 'Ana Admin'), false);
  assert.equal(requiresWaiterPin('OCCUPIED', 'Mesero General', 'Ana Admin'), false);
});

test('no exige PIN si se conserva la persona asignada y sí al cambiarla', () => {
  assert.equal(requiresWaiterPin('OCCUPIED', 'Ana Admin', ' Ana   Admin '), false);
  assert.equal(requiresWaiterPin('OCCUPIED', 'Ana Admin', 'Luis Salón'), true);
});

test('una asignación heredada de un rol no apto se trata como vacía y se corrige sin PIN', () => {
  assert.equal(isTableServiceServerName('Cocinero', staff), false);
  assert.equal(isTableServiceServerName('Misceláneo', staff), false);
  assert.equal(isTableServiceServerName('Ana Admin', staff), true);
  const priorAssignment = isTableServiceServerName('Cocinero', staff) ? 'Cocinero' : undefined;
  assert.equal(requiresWaiterPin('OCCUPIED', priorAssignment, 'Luis Salón'), false);
});

test('los nombres genéricos no cuentan como asignación de salonero', () => {
  for (const name of [undefined, '', 'Mesero General', 'Salonero general', 'Salonero', 'Salonero Encargado']) {
    assert.equal(isGenericTableServer(name), true);
  }
  assert.equal(isGenericTableServer('Luis Salón'), false);
});

test('el nombre de respaldo nunca selecciona un cocinero, misceláneo o cajero', () => {
  assert.equal(getDefaultTableServerName({ name: 'Cajero', role: 'CAJERO' }, staff), 'Ana Admin');
  assert.equal(getDefaultTableServerName({ name: 'Luis Salón', role: 'SALONERO' }, staff), 'Luis Salón');
  assert.equal(getDefaultTableServerName(null, [{ name: 'Cocinero', role: 'COCINERO' }]), 'Salonero Encargado');
});
