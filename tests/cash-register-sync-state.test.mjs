import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePendingLocalRegisters } from '../src/services/cashRegisterSyncState.ts';

const localRegister = {
  id: 'caja_1634_6lg',
  name: 'TEST_Caja_QA',
  terminalCode: '99998',
  branchCode: '001',
  isDefault: false,
  allowsBilling: true,
  allowsOrdering: true,
  isActive: true
};

test('conserva una caja local recién creada mientras la importación está pendiente', () => {
  const cloudRegister = { ...localRegister, id: 'cloud-register-1', name: 'Caja existente' };
  assert.deepEqual(
    mergePendingLocalRegisters([cloudRegister], [localRegister], true),
    [cloudRegister, localRegister]
  );
});

test('usa estrictamente la fuente cloud cuando no hay sincronización pendiente', () => {
  const cloudRegister = { ...localRegister, id: 'cloud-register-1' };
  assert.deepEqual(mergePendingLocalRegisters([cloudRegister], [localRegister], false), [cloudRegister]);
});
