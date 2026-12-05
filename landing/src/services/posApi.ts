import type { SubscriptionPlan } from '../types';

const configuredApiOrigin = typeof import.meta.env !== 'undefined'
  ? import.meta.env.VITE_POS_API_ORIGIN?.trim()
  : undefined;

export const POS_API_ORIGIN = configuredApiOrigin || 'https://pos.saborai.site';

function assertPreviewDoesNotUseProduction(): void {
  if (typeof window === 'undefined') return;

  const hostname = window.location.hostname.toLowerCase();
  const isOfficialLanding = hostname === 'saborai.site' || hostname === 'www.saborai.site';
  const isProductionApi = new URL(POS_API_ORIGIN).hostname.toLowerCase() === 'pos.saborai.site';

  if (!isOfficialLanding && isProductionApi) {
    throw new Error('Los formularios están deshabilitados en Preview para evitar crear registros en producción. Configura VITE_POS_API_ORIGIN con un backend de pruebas.');
  }
}

export interface RegistrationPayload {
  email: string;
  password: string;
  name: string;
  phone: string;
  restaurantName: string;
  plan: SubscriptionPlan;
}

interface ApiErrorBody {
  error?: unknown;
}

async function postPosJson<TResponse>(
  path: string,
  payload: unknown,
  request: typeof fetch,
  fallbackError: string,
): Promise<TResponse> {
  assertPreviewDoesNotUseProduction();
  const response = await request(new URL(path, POS_API_ORIGIN), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const error = (data as ApiErrorBody | null)?.error;
    throw new Error(typeof error === 'string' ? error : fallbackError);
  }

  return data as TResponse;
}

export function registerAccount(
  payload: RegistrationPayload,
  request: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  return postPosJson('/api/auth/register', payload, request, 'Error al registrar usuario. Por favor intenta de nuevo.');
}

export function registerDemo(
  email: string,
  request: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  return postPosJson('/api/demo/register', { email }, request, 'No se pudo iniciar la demo. Por favor intenta de nuevo.');
}
