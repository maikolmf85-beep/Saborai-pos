import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  validateTableAccountTransferPayload,
  verifyAuthoritativeTableAccountTransferFingerprint
} from '../api/_utils/tableAccountTransfer.ts';
import { createTableAccountTransferFingerprint } from '../src/services/tableAccountTransferFingerprint.ts';
import {
  executeTableAccountTransfer,
  reconcileTableAccountTransfers
} from '../src/services/tableAccountTransfer.ts';

const tenantId = '00000000-0000-4000-8000-000000000099';
const branchId = '00000000-0000-4000-8000-000000000098';
const otherBranchId = '00000000-0000-4000-8000-000000000097';
const sourceId = '00000000-0000-4000-8000-000000000001';
const destinationId = '00000000-0000-4000-8000-000000000003';
const account = {
  orderNumber: 'ORD-2001', server: 'Luis', openedAt: '2026-12-13T10:00:00Z',
  subAccounts: [{ id: 1, name: 'Cuenta 1' }],
  items: [{ id: 'item-1', name: 'Casado', price: 4500, quantity: 2, subAccountId: 1 }]
};
const source = {
  id: sourceId, number: 1, name: 'Mesa 1', seats: 4, shape: 'square',
  status: 'OCCUPIED', zone: 'Salón', x: 10, y: 20, rotation: 0, activeOrder: account
};
const destination = {
  id: destinationId, number: 3, name: 'Mesa 3', seats: 4, shape: 'round',
  status: 'AVAILABLE', zone: 'Salón', x: 60, y: 20, rotation: 0
};

function makeStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
}

async function makePayload(operationId = 'table_transfer_integrity_test') {
  const payload = {
    branchCode: '001',
    orderNumber: account.orderNumber,
    sourceTable: {
      id: source.id, number: source.number, name: source.name, zone: source.zone,
      seats: source.seats, shape: source.shape, x: source.x, y: source.y, rotation: source.rotation
    },
    destinationTable: {
      id: destination.id, number: destination.number, name: destination.name, zone: destination.zone,
      seats: destination.seats, shape: destination.shape, x: destination.x, y: destination.y, rotation: destination.rotation
    }
  };
  const fingerprint = await createTableAccountTransferFingerprint({ tenantId, operationId, ...payload });
  return { ...payload, fingerprint };
}

function makeAuthorityDb({ audit = null, sourcePosition = null, destinationPosition = null } = {}) {
  const tableRows = [
    {
      id: source.id, branch_id: branchId, table_number: source.number, name: source.name,
      zone: source.zone, seats: source.seats,
      position: sourcePosition || { x: source.x, y: source.y, rotation: source.rotation, shape: source.shape }
    },
    {
      id: destination.id, branch_id: branchId, table_number: destination.number, name: destination.name,
      zone: destination.zone, seats: destination.seats,
      position: destinationPosition || { x: destination.x, y: destination.y, rotation: destination.rotation, shape: destination.shape }
    }
  ];
  return {
    from(tableName) {
      const filters = {};
      const query = {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        in(key, value) { filters[key] = value; return this; },
        async maybeSingle() {
          const rows = tableName === 'pos_audit_events'
            ? (audit && audit.tenant_id === filters.tenant_id && audit.request_id === filters.request_id ? [audit] : [])
            : tableName === 'pos_branches'
              ? [{ id: branchId, tenant_id: tenantId, code: '001', is_active: true }]
                .filter(row => row.tenant_id === filters.tenant_id && row.code === filters.code && row.is_active === filters.is_active)
              : [];
          return { data: rows[0] || null, error: null };
        },
        then(resolve, reject) {
          const rows = tableName === 'pos_tables'
            ? tableRows.filter(row => row.branch_id === filters.branch_id
              && filters.id?.includes(row.id))
            : [];
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        }
      };
      return query;
    }
  };
}

test('rechaza fingerprint alterado o incompleto en endpoint y verifica comparación completa en RPC', async () => {
  const operationId = 'table_transfer_integrity_test';
  const payload = await makePayload(operationId);
  await assert.doesNotReject(validateTableAccountTransferPayload(tenantId, operationId, payload));
  await assert.rejects(
    validateTableAccountTransferPayload(tenantId, operationId, { ...payload, fingerprint: 'f'.repeat(64) }),
    /huella.*no coincide/i
  );
  const incomplete = structuredClone(payload);
  delete incomplete.sourceTable.rotation;
  await assert.rejects(
    validateTableAccountTransferPayload(tenantId, operationId, incomplete),
    /estructura completa/i
  );

  const sql = await readFile(new URL('../supabase/proposals/table-account-transfer-atomic-compatible.sql', import.meta.url), 'utf8');
  assert.match(sql, /p_fingerprint\s+text/i);
  assert.match(sql, /v_expected_fingerprint\s+is distinct from\s+p_fingerprint/i);
  assert.match(sql, /v_existing_metadata->>'payloadFingerprint'\s+is distinct from\s+v_expected_fingerprint/i);
  assert.match(sql, /from public\.pos_employees e[\s\S]*where e\.id = p_actor_employee_id[\s\S]*e\.tenant_id = p_tenant_id[\s\S]*e\.is_active = true/i);
  assert.match(sql, /to_char\(round\(\(p_source_table->>'x'\)::numeric, 6\), 'FM999999999999990\.000000'\)/i);
  assert.match(sql, /to_char\(round\(\(p_destination_table->>'rotation'\)::numeric, 6\), 'FM999999999999990\.000000'\)/i);
  assert.match(sql, /v_source_position->>'x'[\s\S]*?p_source_table->>'x'/i);
  assert.match(sql, /v_destination_position->>'rotation'[\s\S]*?p_destination_table->>'rotation'/i);
});

test('el servidor compara la huella con las mesas persistidas y permite el mismo reintento ya auditado', async () => {
  const operationId = 'table_transfer_authoritative_fingerprint_test';
  const payload = await makePayload(operationId);
  const transfer = await validateTableAccountTransferPayload(tenantId, operationId, payload);

  await assert.doesNotReject(verifyAuthoritativeTableAccountTransferFingerprint(
    tenantId, operationId, transfer, makeAuthorityDb()
  ));
  await assert.rejects(verifyAuthoritativeTableAccountTransferFingerprint(
    tenantId, operationId, transfer, makeAuthorityDb({ sourcePosition: { ...source, x: source.x + 1 } })
  ), /huella.*autoritativas/i);

  const replayDb = makeAuthorityDb({
    audit: { tenant_id: tenantId, request_id: operationId, action: 'TABLE_ACCOUNT_TRANSFER', metadata: { payloadFingerprint: payload.fingerprint } },
    sourcePosition: { ...source, x: source.x + 1 }
  });
  await assert.doesNotReject(verifyAuthoritativeTableAccountTransferFingerprint(
    tenantId, operationId, transfer, replayDb
  ));
  await assert.rejects(verifyAuthoritativeTableAccountTransferFingerprint(
    tenantId, operationId, transfer,
    makeAuthorityDb({ audit: { tenant_id: tenantId, request_id: operationId, action: 'OFFLINE_SYNC', metadata: {} } })
  ), /identificador de operación/i);
});

test('la RPC solo acepta ID y número exactos de cada mesa dentro del mismo tenant y sucursal', async () => {
  const sql = await readFile(new URL('../supabase/proposals/table-account-transfer-atomic-compatible.sql', import.meta.url), 'utf8');
  const sourceSelect = sql.match(/select id, table_number, name, zone, seats, status, position\s+into v_source_table_id[\s\S]*?for update;/i)?.[0];
  const destinationSelect = sql.match(/select id, table_number, name, zone, seats, status, position\s+into v_destination_table_id[\s\S]*?for update;/i)?.[0];
  assert.ok(sourceSelect, 'la RPC debe bloquear la fila exacta del origen');
  assert.ok(destinationSelect, 'la RPC debe bloquear la fila exacta del destino');
  for (const [query, id, number] of [
    [sourceSelect, 'v_requested_source_table_id', 'p_source_table'],
    [destinationSelect, 'v_requested_destination_table_id', 'p_destination_table']
  ]) {
    assert.match(query, new RegExp(`where id = ${id}`, 'i'));
    assert.match(query, new RegExp(`table_number = \\(${number}->>'number'\\)::integer`, 'i'));
    assert.match(query, /tenant_id = p_tenant_id/i);
    assert.match(query, /branch_id = v_branch_id/i);
    assert.match(query, /for update/i);
  }
  assert.match(sql, /if v_source_table_id is null then\s+raise exception 'El ID y número de mesa origen no coinciden/i);
  assert.match(sql, /if v_destination_table_id is null then\s+raise exception 'El ID y número de mesa destino no coinciden/i);
});

test('una recarga conserva un snapshot previo, reintenta idempotente y reconcilia tras 200 OK y fallo local', async () => {
  const storage = makeStorage();
  const localTables = structuredClone([source, destination]);
  const localKdsOrders = [{
    id: 'kds-1', tableNumber: source.number, tableName: source.name, server: 'Luis', status: 'IN_PREPARATION',
    items: [{ id: 'item-1', name: 'Casado', quantity: 2 }]
  }];
  const operationIdHolder = [];
  const originalFingerprints = [];
  const result = await executeTableAccountTransfer({
    tenantId,
    branchId,
    branchCode: '001',
    tables: structuredClone(localTables),
    kdsOrders: structuredClone(localKdsOrders),
    sourceTableId: source.id,
    destinationTableId: destination.id,
    transferableZones: ['Salón'],
    storage,
    sync: async (payload, operationId) => {
      operationIdHolder.push(operationId);
      originalFingerprints.push(payload.fingerprint);
      return {
        orderNumber: payload.orderNumber,
        sourceClientTableId: payload.sourceTable.id,
        destinationClientTableId: payload.destinationTable.id,
        payloadFingerprint: payload.fingerprint,
        authoritativeState: {
          branchId,
          tables: [
            { ...payload.sourceTable, status: 'AVAILABLE' },
            { ...payload.destinationTable, status: 'OCCUPIED' }
          ],
          order: { id: 'cloud-order', orderNumber: payload.orderNumber, tableId: payload.destinationTable.id, status: 'OPEN' }
        }
      };
    },
    persist: async () => { throw new Error('IndexedDB write failed after server success'); }
  });
  assert.equal(result.reconciliationPending, true);
  assert.match(String(result.localPersistenceError), /IndexedDB write failed/);
  assert.equal(localTables[0].status, 'OCCUPIED');
  assert.equal(localTables[1].status, 'AVAILABLE');
  assert.equal(operationIdHolder.length, 1);
  localTables.push({
    ...structuredClone(source),
    id: '00000000-0000-4000-8000-000000000004',
    name: 'Mesa 1 de otra sucursal',
    activeOrder: { ...structuredClone(account), items: [{ id: 'other-branch-item', name: 'No mezclar', price: 1, quantity: 1 }] }
  });

  const intentLogKey = `saborai_table_account_transfer_intents:${encodeURIComponent(tenantId)}`;
  const storedIntents = JSON.parse(storage.getItem(intentLogKey));
  storedIntents.push({ ...storedIntents[0], branchId: otherBranchId, operationId: 'pending_other_branch' });
  storage.setItem(intentLogKey, JSON.stringify(storedIntents));

  let fetchedTenantId;
  let fetchedBranchId;
  let authoritativeReads = 0;
  const retriedOperations = [];
  let persisted;
  const reconciled = await reconcileTableAccountTransfers({
    tenantId,
    branchId,
    tables: localTables,
    kdsOrders: localKdsOrders,
    storage,
    fetchAuthoritativeState: async (requestedTenantId, requestedBranchId) => {
      fetchedTenantId = requestedTenantId;
      fetchedBranchId = requestedBranchId;
      authoritativeReads += 1;
      if (authoritativeReads === 1) {
        return {
          branchId,
          tables: [
            {
              id: source.id, branchId, number: source.number, name: source.name, zone: source.zone,
              seats: source.seats, status: 'OCCUPIED',
              activeOrder: {
                id: 'cloud-order', orderNumber: account.orderNumber, tableId: source.id, status: 'OPEN',
                server: account.server, openedAt: account.openedAt, items: []
              }
            },
            {
              id: destination.id, branchId, number: destination.number, name: destination.name, zone: destination.zone,
              seats: destination.seats, status: 'AVAILABLE'
            }
          ]
        };
      }
      return {
        branchId,
        tables: [
          {
            id: source.id, branchId, number: source.number, name: source.name, zone: source.zone,
            seats: source.seats, status: 'AVAILABLE'
          },
          {
            id: destination.id, branchId, number: destination.number, name: destination.name, zone: destination.zone,
            seats: destination.seats, status: 'OCCUPIED',
            activeOrder: {
              id: 'cloud-order', orderNumber: account.orderNumber, tableId: destination.id, status: 'OPEN',
              server: account.server, openedAt: account.openedAt, items: []
            }
          }
        ]
      };
    },
    retryTransfer: async (payload, operationId) => {
      retriedOperations.push({ operationId, fingerprint: payload.fingerprint });
      return {
        orderNumber: payload.orderNumber,
        sourceClientTableId: payload.sourceTable.id,
        destinationClientTableId: payload.destinationTable.id,
        payloadFingerprint: payload.fingerprint,
        alreadyApplied: true
      };
    },
    persist: async (tables, kdsOrders) => { persisted = { tables, kdsOrders }; }
  });

  assert.equal(fetchedTenantId, tenantId);
  assert.equal(fetchedBranchId, branchId);
  assert.equal(authoritativeReads, 2);
  assert.deepEqual(retriedOperations, [{ operationId: operationIdHolder[0], fingerprint: originalFingerprints[0] }]);
  assert.ok(persisted, 'la rutina de arranque debe persistir el snapshot confirmado');
  assert.equal(persisted.tables.find(table => table.id === source.id).status, 'AVAILABLE');
  const reconciledDestination = persisted.tables.find(table => table.id === destination.id);
  assert.equal(reconciledDestination.status, 'OCCUPIED');
  assert.equal(reconciledDestination.activeOrder.orderNumber, account.orderNumber);
  assert.deepEqual(reconciledDestination.activeOrder.items, account.items);
  assert.equal(persisted.kdsOrders[0].tableNumber, destination.number);
  assert.equal(persisted.kdsOrders[0].tableName, destination.name);
  assert.equal(reconciled.pendingIntentCount, 0);
  assert.deepEqual(JSON.parse(storage.getItem(intentLogKey)).map(intent => intent.branchId), [otherBranchId]);
});

test('retiene un intent legado sin sucursal y falla cerrado antes de consultar o mutar el salón', async () => {
  const storage = makeStorage();
  const operationId = 'legacy_unscoped_transfer';
  const payload = await makePayload(operationId);
  const intentLogKey = `saborai_table_account_transfer_intents:${encodeURIComponent(tenantId)}`;
  storage.setItem(intentLogKey, JSON.stringify([{
    tenantId, operationId, fingerprint: payload.fingerprint, payload,
    status: 'PENDING_SERVER', dirty: true,
    sourceTableAfter: source, destinationTableAfter: destination,
    createdAt: '2026-12-13T10:00:00Z'
  }]));
  let reads = 0;

  await assert.rejects(reconcileTableAccountTransfers({
    tenantId, branchId, tables: [source, destination], kdsOrders: [], storage,
    fetchAuthoritativeState: async () => { reads += 1; return { branchId, tables: [] }; },
    persist: async () => {}
  }), /sin sucursal identificable/i);
  assert.equal(reads, 0);
  assert.equal(JSON.parse(storage.getItem(intentLogKey)).length, 1);
});
