export interface AuthCacheStorage {
  removeItem(key: string): void;
}

const AUTH_CACHE_KEYS = [
  'saborai_user',
  'saborai_token',
  'saborai_account_user_id',
  'saborai_employee_id'
] as const;

/** Remove cached identity credentials without touching tenant or operational data. */
export function clearCachedAuthIdentity(storage: AuthCacheStorage): void {
  for (const key of AUTH_CACHE_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      // Keep clearing the remaining auth keys if a storage operation fails.
    }
  }
}
