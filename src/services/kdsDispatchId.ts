export function createKdsDispatchId(
  tenantId: string,
  orderNumber: string,
  station: 'Cocina' | 'Bar',
  itemIds: readonly string[]
): string {
  const fingerprint = [tenantId, orderNumber, station, ...[...new Set(itemIds)].sort()].join('\u001f');
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < fingerprint.length; index += 1) {
    hash ^= BigInt(fingerprint.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `kds_${station === 'Bar' ? 'b' : 'c'}_${hash.toString(36)}`;
}
