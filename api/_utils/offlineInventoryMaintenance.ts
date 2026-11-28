export const OFFLINE_INVENTORY_SYNC_PAUSED_CODE = 'INVENTORY_SYNC_PAUSED';

/**
 * La pausa queda desactivada si la variable no existe o tiene cualquier otro valor.
 * Acepta solo `true` o `1`, sin exponer ni leer esta bandera desde el navegador.
 */
export function isOfflineInventorySyncPaused(
  flagValue: unknown = process.env.PAUSE_OFFLINE_INVENTORY_SYNC
): boolean {
  if (typeof flagValue !== 'string') return false;
  const normalized = flagValue.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function shouldPauseOfflineSyncAction(
  action: unknown,
  flagValue: unknown = process.env.PAUSE_OFFLINE_INVENTORY_SYNC
): boolean {
  return action === 'DEDUCT_INVENTORY' && isOfflineInventorySyncPaused(flagValue);
}
