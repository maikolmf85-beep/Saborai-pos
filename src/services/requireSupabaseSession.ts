export interface SupabaseSessionReader {
  getSession(): Promise<{
    data?: { session?: unknown | null };
    error?: unknown | null;
  }>;
}

/** getSession waits for Supabase JS to restore its persisted auth state before RLS reads begin. */
export async function requireRestoredSupabaseSession(auth: SupabaseSessionReader): Promise<unknown> {
  const result = await auth.getSession();
  if (result.error) {
    throw result.error instanceof Error
      ? result.error
      : new Error('No se pudo restaurar la sesión de Supabase.');
  }
  if (!result.data?.session) {
    throw new Error('No hay una sesión autenticada de Supabase disponible para cargar datos del tenant.');
  }
  return result.data.session;
}
