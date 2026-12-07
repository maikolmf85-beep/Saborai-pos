import type { VercelRequest, VercelResponse } from '@vercel/node';
import dotenv from 'dotenv';
import { authenticateRequest, handleOptions } from './_utils/security.js';
import { hasRolePermission } from './_utils/rolePermissions.js';
import {
  AIConfigurationError,
  OpenAIResponsesError,
  extractResponseText,
  getOpenAIConfig,
  requestOpenAIResponse
} from './_utils/openaiResponses.js';
import {
  buildMenuExtractionPayload,
  normalizeMenuOutput,
  normalizeMenuUpload
} from './_utils/menuOpenAI.js';

try {
  dotenv.config();
  dotenv.config({ path: '.env.local' });
} catch {}

interface ApiResult {
  status: number;
  body: Record<string, unknown>;
}

type FetchRequestLike = Pick<Request, 'method' | 'headers' | 'json'>;

function isFetchRequestLike(req: VercelRequest | Request): req is VercelRequest & FetchRequestLike {
  return 'json' in req
    && typeof req.json === 'function'
    && typeof req.method === 'string'
    && 'get' in req.headers
    && typeof req.headers.get === 'function';
}

async function authorizedAdmin(authorization?: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!authorization?.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Inicia sesión para analizar una carta.' };
  }

  let user;
  try {
    user = await authenticateRequest({ headers: { authorization } } as VercelRequest);
  } catch {
    user = null;
  }

  if (!user) return { ok: false, status: 401, error: 'La sesión es inválida o expiró. Inicia sesión de nuevo.' };
  if (!hasRolePermission(user.role, ['ADMIN'])) {
    return { ok: false, status: 403, error: 'Solo una cuenta ADMIN puede analizar e importar una carta.' };
  }
  return { ok: true };
}

async function processMenuRequest(body: unknown, authorization?: string): Promise<ApiResult> {
  const auth = await authorizedAdmin(authorization);
  if (auth.ok === false) return { status: auth.status, body: { error: auth.error } };

  let upload: ReturnType<typeof normalizeMenuUpload>;
  try {
    upload = normalizeMenuUpload(body);
  } catch (error: any) {
    return { status: 400, body: { error: error instanceof Error ? error.message : 'El archivo no es válido.' } };
  }

  let aiConfig: ReturnType<typeof getOpenAIConfig>;
  try {
    aiConfig = getOpenAIConfig();
  } catch (error: any) {
    return {
      status: 503,
      body: {
        error: error instanceof AIConfigurationError
          ? error.message
          : 'OpenAI no está configurado en el servidor.'
      }
    };
  }

  try {
    const response = await requestOpenAIResponse(
      aiConfig,
      buildMenuExtractionPayload(upload)
    );
    const outputText = extractResponseText(response);
    if (!outputText) {
      return { status: 502, body: { error: 'OpenAI no devolvió datos legibles para la carta.' } };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outputText);
    } catch {
      return { status: 502, body: { error: 'OpenAI devolvió un formato de menú inválido. Inténtalo de nuevo.' } };
    }

    let menuData;
    try {
      menuData = normalizeMenuOutput(parsed);
    } catch {
      return { status: 502, body: { error: 'OpenAI no devolvió la estructura esperada de categorías.' } };
    }

    return {
      status: 200,
      body: {
        success: true,
        data: menuData,
        categorias: menuData.categorias,
        provider: `OpenAI · ${aiConfig.model}`
      }
    };
  } catch (error: any) {
    if (error instanceof OpenAIResponsesError) {
      console.warn(`[API Parse Menu] ${error.toDiagnosticSummary()}`);
      return {
        status: error.status === 429 ? 503 : 502,
        body: {
          error: error.status === 429
            ? 'OpenAI está temporalmente ocupado. Inténtalo de nuevo más tarde.'
            : 'OpenAI no pudo procesar la carta. Revisa la configuración del servidor o inténtalo más tarde.',
          details: `OpenAI Responses API respondió con HTTP ${error.status}.`
        }
      };
    }
    console.warn('[API Parse Menu] No se pudo completar la extracción con OpenAI.');
    return { status: 502, body: { error: error instanceof Error ? error.message : 'No se pudo procesar la carta con OpenAI.' } };
  }
}

export async function POST(req: FetchRequestLike) {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Método no permitido. Solo se acepta POST.' }, { status: 405 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'El cuerpo de la solicitud no es JSON válido.' }, { status: 400 });
  }

  const result = await processMenuRequest(body, req.headers.get('authorization') || undefined);
  return Response.json(result.body, { status: result.status });
}

export default async function handler(req: VercelRequest | Request, res?: VercelResponse) {
  if (req instanceof Request) {
    return POST(req);
  }
  if (!res && isFetchRequestLike(req)) return POST(req);
  const vercelReq = req as VercelRequest;
  const vercelRes = res as VercelResponse;

  if (handleOptions(vercelReq, vercelRes)) return;
  if (vercelReq.method !== 'POST') {
    return vercelRes.status(405).json({ error: 'Método no permitido. Solo se acepta POST.' });
  }

  const result = await processMenuRequest(vercelReq.body, vercelReq.headers.authorization);
  return vercelRes.status(result.status).json(result.body);
}
