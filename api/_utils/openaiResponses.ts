export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';
export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

export interface OpenAIConfig {
  provider: 'openai';
  model: string;
  apiKey: string;
}

export class AIConfigurationError extends Error {
  readonly code = 'AI_CONFIGURATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'AIConfigurationError';
  }
}

function safeDiagnosticText(value: unknown, maxLength: number, secretToRedact = ''): string | undefined {
  if (typeof value !== 'string') return undefined;
  let safe = value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (secretToRedact) safe = safe.split(secretToRedact).join('[redacted]');
  safe = safe
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|rk|sess)-[A-Za-z0-9_-]{8,}\b/gi, '[redacted]');
  return safe.slice(0, maxLength) || undefined;
}

export interface OpenAIProviderErrorDetails {
  providerCode?: unknown;
  providerType?: unknown;
  providerParam?: unknown;
  providerMessage?: unknown;
  requestId?: unknown;
}

export class OpenAIResponsesError extends Error {
  readonly code = 'OPENAI_RESPONSES_ERROR';
  readonly status: number;
  readonly providerCode?: string;
  readonly providerType?: string;
  readonly providerParam?: string;
  readonly providerMessage?: string;
  readonly requestId?: string;

  constructor(status: number, details: OpenAIProviderErrorDetails = {}, secretToRedact = '') {
    super(`OpenAI Responses API respondió con HTTP ${status}.`);
    this.name = 'OpenAIResponsesError';
    this.status = status;
    this.providerCode = safeDiagnosticText(details.providerCode, 80, secretToRedact);
    this.providerType = safeDiagnosticText(details.providerType, 80, secretToRedact);
    this.providerParam = safeDiagnosticText(details.providerParam, 80, secretToRedact);
    this.providerMessage = safeDiagnosticText(details.providerMessage, 300, secretToRedact);
    this.requestId = safeDiagnosticText(details.requestId, 120, secretToRedact);
  }

  toDiagnosticSummary(): string {
    const fields: Array<[string, string | undefined]> = [
      ['request_id', this.requestId],
      ['type', this.providerType],
      ['code', this.providerCode],
      ['param', this.providerParam],
      ['message', this.providerMessage]
    ];
    return `OpenAI Responses API error HTTP ${this.status}${fields
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]) => ` ${key}=${JSON.stringify(value)}`)
      .join('')}`;
  }
}

export function getOpenAIConfig(env: Record<string, string | undefined> = process.env): OpenAIConfig {
  const provider = String(env.AI_PROVIDER || 'openai').trim().toLowerCase();
  if (provider !== 'openai') {
    throw new AIConfigurationError('El proveedor de IA seleccionado no está disponible. Configure AI_PROVIDER=openai.');
  }

  const apiKey = String(env.OPENAI_API_KEY || '').trim();
  if (!apiKey || /^(tu_|your_|replace_|changeme)/i.test(apiKey)) {
    throw new AIConfigurationError('OpenAI no está configurado: falta OPENAI_API_KEY en el entorno del servidor.');
  }

  const model = String(env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL).trim();
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(model)) {
    throw new AIConfigurationError('OPENAI_MODEL tiene un formato no válido.');
  }

  return { provider: 'openai', model, apiKey };
}

export type FetchLike = typeof fetch;

export async function requestOpenAIResponse(
  config: Pick<OpenAIConfig, 'model' | 'apiKey'>,
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = globalThis.fetch
): Promise<Record<string, any>> {
  if (!config.apiKey?.trim()) {
    throw new AIConfigurationError('OpenAI no está configurado: falta OPENAI_API_KEY en el entorno del servidor.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('El runtime no dispone de fetch para contactar al proveedor de IA.');
  }

  let response: Response;
  try {
    response = await fetchImpl(OPENAI_RESPONSES_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ...payload, model: config.model, store: false })
    });
  } catch {
    throw new Error('No se pudo conectar con OpenAI. Inténtalo de nuevo más tarde.');
  }

  if (!response.ok) {
    let providerError: Record<string, unknown> = {};
    try {
      const body = await response.json();
      if (body && typeof body === 'object' && !Array.isArray(body)
        && 'error' in body && body.error && typeof body.error === 'object' && !Array.isArray(body.error)) {
        providerError = body.error as Record<string, unknown>;
      }
    } catch {}
    throw new OpenAIResponsesError(response.status, {
      providerCode: providerError.code,
      providerType: providerError.type,
      providerParam: providerError.param,
      providerMessage: providerError.message,
      requestId: response.headers.get('x-request-id')
    }, config.apiKey);
  }

  try {
    const body = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Respuesta inválida.');
    }
    return body as Record<string, any>;
  } catch {
    throw new Error('OpenAI devolvió una respuesta que no se pudo interpretar.');
  }
}

export function extractResponseText(response: Record<string, any>): string {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim();
  }

  const fragments: string[] = [];
  for (const item of Array.isArray(response.output) ? response.output : []) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part?.type === 'output_text' && typeof part.text === 'string') fragments.push(part.text);
      if (part?.type === 'refusal' && typeof part.refusal === 'string') fragments.push(part.refusal);
    }
  }
  return fragments.join('\n').trim();
}

export function extractFunctionCalls(response: Record<string, any>): Array<{ name: string; arguments: unknown; callId?: string }> {
  return (Array.isArray(response.output) ? response.output : [])
    .filter(item => item?.type === 'function_call' && typeof item.name === 'string')
    .map(item => ({
      name: item.name,
      arguments: item.arguments,
      callId: typeof item.call_id === 'string' ? item.call_id : undefined
    }));
}
