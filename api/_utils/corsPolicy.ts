export const ISOLATED_LANDING_ORIGIN = 'https://saborai-landing-isolated-preview.vercel.app';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://saborai.site',
  'https://www.saborai.site',
  'https://pos.saborai.site',
  'https://admin.saborai.site',
  ISOLATED_LANDING_ORIGIN,
] as const;

export interface CorsEnvironment {
  ALLOWED_ORIGINS?: string;
}

export function configuredOrigins(environment: CorsEnvironment = process.env): string[] {
  const raw = environment.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS.join(',');
  return raw.split(',').map(origin => origin.trim()).filter(Boolean);
}

export function buildCorsHeaders(
  origin: string | undefined,
  origins: readonly string[] = configuredOrigins(),
): Record<string, string> {
  const allowedOrigin = origin && origins.includes(origin) ? origin : origins[0];
  const headers: Record<string, string> = {
    'Access-Control-Allow-Credentials': 'true',
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET,OPTIONS,PATCH,DELETE,POST,PUT',
    'Access-Control-Allow-Headers':
      'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Tilopay-Signature',
  };
  if (allowedOrigin) headers['Access-Control-Allow-Origin'] = allowedOrigin;
  return headers;
}
