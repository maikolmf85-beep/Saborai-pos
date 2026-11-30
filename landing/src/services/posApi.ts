import type { SubscriptionPlan } from '../types';

export const POS_API_ORIGIN = 'https://pos.saborai.site';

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
