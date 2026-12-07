import test from 'node:test';
import assert from 'node:assert/strict';
import { requireRestoredSupabaseSession } from '../src/services/requireSupabaseSession.ts';
import {
  applyPendingTableLayout,
  clearPendingTableLayout,
  isPendingTableLayoutApplied,
  persistPendingTableLayout,
  readPendingTableLayout
} from '../src/services/pendingTableLayout.ts';
import { VoiceFinalResultCollector } from '../src/services/voiceFinalResultCollector.ts';
import { createKdsDispatchId } from '../src/services/kdsDispatchId.ts';

function layoutItem(id, x, y = 25) {
  return {
    id,
    number: id.charCodeAt(0) - 64,
    name: `Mesa ${id}`,
    zone: 'Principal',
    seats: 2,
    shape: 'round',
    x,
    y
  };
}

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

test('la hidratación Supabase espera el getSession y rechaza un estado anónimo', async () => {
  let resolved = false;
  const session = { userId: 'fixture-user' };
  const restored = await requireRestoredSupabaseSession({
    async getSession() {
      await Promise.resolve();
      resolved = true;
      return { data: { session }, error: null };
    }
  });
  assert.equal(resolved, true);
  assert.equal(restored, session);

  await assert.rejects(
    requireRestoredSupabaseSession({ async getSession() { return { data: { session: null }, error: null }; } }),
    /No hay una sesión autenticada/
  );
});

test('el layout pendiente conserva la primera base y solo se borra con acuse del layout exacto', () => {
  const storage = new MemoryStorage();
  const base = [layoutItem('A', 10), layoutItem('B', 20)];
  const firstEdit = [layoutItem('A', 30), layoutItem('B', 20)];
  const secondEdit = [layoutItem('A', 30), layoutItem('B', 40)];

  assert.equal(persistPendingTableLayout('tenant-one', base, firstEdit, storage, '2026-01-01T00:00:00.000Z'), true);
  assert.equal(persistPendingTableLayout('tenant-one', firstEdit, secondEdit, storage, '2026-01-01T00:00:01.000Z'), true);
  const pending = readPendingTableLayout('tenant-one', storage);
  assert.deepEqual(pending.baseLayout, base);
  assert.deepEqual(pending.layout, secondEdit);
  assert.equal(clearPendingTableLayout('tenant-one', firstEdit, storage), false);
  assert.deepEqual(readPendingTableLayout('tenant-one', storage).layout, secondEdit);
  assert.equal(clearPendingTableLayout('tenant-one', secondEdit, storage), true);
  assert.equal(readPendingTableLayout('tenant-one', storage), null);
});

test('un cambio local pendiente sobrevive la lectura remota y mantiene cambios remotos independientes', () => {
  const base = [layoutItem('A', 10), layoutItem('B', 20)];
  const pending = [layoutItem('A', 30), layoutItem('B', 20)];
  const remote = [layoutItem('A', 10), layoutItem('B', 50), layoutItem('C', 70)];
  const merged = applyPendingTableLayout(base, pending, remote);
  assert.deepEqual(merged, [layoutItem('A', 30), layoutItem('B', 50), layoutItem('C', 70)]);
  assert.equal(isPendingTableLayoutApplied({ baseLayout: base, layout: pending, savedAt: 'now' }, merged), true);
  assert.equal(isPendingTableLayoutApplied({ baseLayout: base, layout: pending, savedAt: 'now' }, remote), false);
});

test('cada resultado final acumulado de Web Speech se procesa una sola vez por sesión', () => {
  const collector = new VoiceFinalResultCollector();
  const interim = { isFinal: false, 0: { transcript: 'dos tacos' } };
  const firstFinal = { isFinal: true, 0: { transcript: 'dos tacos' } };
  const secondFinal = { isFinal: true, 0: { transcript: 'y una horchata' } };

  collector.add([interim]);
  collector.add([firstFinal]);
  collector.add([firstFinal, secondFinal]); // el resultado anterior sigue en la lista acumulada
  collector.add([firstFinal, secondFinal]); // evento repetido

  assert.equal(collector.getTranscript(), 'dos tacos y una horchata');
});

test('un reenvío de los mismos ítems usa el mismo ID de KDS y otra estación u orden no colisionan', () => {
  const first = createKdsDispatchId('tenant-one', 'ORD-1234', 'Cocina', ['item-b', 'item-a']);
  const retry = createKdsDispatchId('tenant-one', 'ORD-1234', 'Cocina', ['item-a', 'item-b']);
  assert.equal(first, retry);
  assert.notEqual(first, createKdsDispatchId('tenant-one', 'ORD-1234', 'Bar', ['item-a', 'item-b']));
  assert.notEqual(first, createKdsDispatchId('tenant-one', 'ORD-5678', 'Cocina', ['item-a', 'item-b']));
});
