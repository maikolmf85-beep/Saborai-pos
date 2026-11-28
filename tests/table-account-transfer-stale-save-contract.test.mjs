import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');
const syncTable = api.slice(api.indexOf('async function syncTable('), api.indexOf('function rejectedTableAccountTransfer('));

test('UPDATE_TABLE condiciona la orden existente a que siga en la mesa esperada y abierta', () => {
  assert.match(syncTable, /\.eq\('table_id', existingOrder\.table_id\)/);
  assert.match(syncTable, /\.in\('status', \['OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED'\]\)/);
  assert.match(syncTable, /\.select\('id'\)\s*\.maybeSingle\(\)/);
  assert.match(syncTable, /if \(!updateResult\.data\)[\s\S]*code: 'TABLE_ACCOUNT_MOVED'/);
});

test('si la orden ya existe, el snapshot de mesa no se upsertea antes del CAS', () => {
  assert.match(syncTable, /let cloudTableId: string \| null = existingOrder \? existingTable\?\.id \|\| null : null;\s*if \(!existingOrder\) \{\s*const tableResult = await supabaseAdmin\.from\('pos_tables'\)\.upsert/);
  assert.ok(syncTable.indexOf("if (!existingOrder) {\n    const tableResult") < syncTable.indexOf(".eq('table_id', existingOrder.table_id)"));
});

test('el preflight y el CAS ocurren antes de borrar y reinsertar artículos', () => {
  const casIndex = syncTable.indexOf(".eq('table_id', existingOrder.table_id)");
  const deleteIndex = syncTable.indexOf(".from('pos_order_items')\n        .delete()");
  const insertIndex = syncTable.indexOf(".from('pos_order_items').insert(itemRows)");
  assert.ok(casIndex >= 0 && deleteIndex > casIndex && insertIndex > deleteIndex);
});
