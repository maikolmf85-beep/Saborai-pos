import { randomUUID } from 'node:crypto';

export const DEFAULT_EMPLOYEE_DEACTIVATE_REASON = 'EMPLOYEE_LEFT_RESTAURANT';

export type EmployeeLifecycleValidationCode =
  | 'INVALID_EMPLOYEE_REMOVAL_REQUEST'
  | 'INVALID_EMPLOYEE_REMOVAL_REASON';

export class EmployeeLifecycleValidationError extends Error {
  readonly code: EmployeeLifecycleValidationCode;

  constructor(code: EmployeeLifecycleValidationCode, message: string) {
    super(message);
    this.name = 'EmployeeLifecycleValidationError';
    this.code = code;
  }
}

export interface NormalizedEmployeeDeactivateRequest {
  employeeId: string;
  reason: string;
  requestId: string;
}

export interface SanitizedEmployeeDeactivateResult {
  success: true;
  deactivated: boolean;
  alreadyDeactivated: boolean;
  employeeId: string;
  scope: string;
  affectedBranchIds: string[];
}

export interface MappedEmployeeLifecycleHttpError {
  status: 400 | 403 | 404 | 409 | 503;
  code: string;
  error: string;
  logCode: string;
}

function containsControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function extractSafePgErrorCode(error: { code?: unknown } | null | undefined): string {
  const code = typeof error?.code === 'string' ? error.code.trim() : '';
  if (/^[0-9A-Z]{5}$/i.test(code) || /^PGRST\d{3}$/i.test(code)) {
    return code.toUpperCase();
  }
  return '';
}

/**
 * Parsea únicamente los campos de cliente permitidos para una baja.
 * Ignora deliberadamente tenantId/tenant_id y cualquier campo de actor en el body:
 * tenant y actor deben derivarse exclusivamente de la sesión verificada en servidor.
 */
export function normalizeEmployeeDeactivateRequest(
  body: unknown,
  generateId: () => string = randomUUID
): NormalizedEmployeeDeactivateRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new EmployeeLifecycleValidationError(
      'INVALID_EMPLOYEE_REMOVAL_REQUEST',
      'La solicitud de baja del colaborador no es válida.'
    );
  }

  const raw = body as Record<string, unknown>;
  const rawEmployeeId = raw.employeeId;
  if (typeof rawEmployeeId !== 'string') {
    throw new EmployeeLifecycleValidationError(
      'INVALID_EMPLOYEE_REMOVAL_REQUEST',
      'El identificador del colaborador no es válido.'
    );
  }

  const employeeId = rawEmployeeId.trim();
  if (!employeeId || employeeId.length > 120 || containsControlCharacters(employeeId)) {
    throw new EmployeeLifecycleValidationError(
      'INVALID_EMPLOYEE_REMOVAL_REQUEST',
      'El identificador del colaborador no es válido.'
    );
  }

  let reason = DEFAULT_EMPLOYEE_DEACTIVATE_REASON;
  if (raw.reason !== undefined && raw.reason !== null) {
    if (typeof raw.reason !== 'string') {
      throw new EmployeeLifecycleValidationError(
        'INVALID_EMPLOYEE_REMOVAL_REASON',
        'El motivo de baja no es válido.'
      );
    }
    const normalizedReason = raw.reason.trim();
    if (normalizedReason.length > 500 || containsControlCharacters(normalizedReason)) {
      throw new EmployeeLifecycleValidationError(
        'INVALID_EMPLOYEE_REMOVAL_REASON',
        'El motivo de baja no es válido.'
      );
    }
    if (normalizedReason.length > 0) {
      reason = normalizedReason;
    }
  }

  let requestId: string;
  if (raw.requestId === undefined || raw.requestId === null || raw.requestId === '') {
    requestId = `employee-deactivate:${generateId()}`;
  } else {
    if (typeof raw.requestId !== 'string') {
      throw new EmployeeLifecycleValidationError(
        'INVALID_EMPLOYEE_REMOVAL_REQUEST',
        'El identificador de solicitud no es válido.'
      );
    }
    const normalizedRequestId = raw.requestId.trim();
    if (!normalizedRequestId || normalizedRequestId.length > 120 || containsControlCharacters(normalizedRequestId)) {
      throw new EmployeeLifecycleValidationError(
        'INVALID_EMPLOYEE_REMOVAL_REQUEST',
        'El identificador de solicitud no es válido.'
      );
    }
    requestId = normalizedRequestId;
  }

  return { employeeId, reason, requestId };
}

export function sanitizeEmployeeDeactivateResult(
  data: unknown,
  fallbackEmployeeId: string
): SanitizedEmployeeDeactivateResult | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const raw = data as Record<string, unknown>;
  if (raw.success !== true) return null;

  const employeeId =
    typeof raw.employeeId === 'string' && raw.employeeId.trim().length > 0
      ? raw.employeeId.trim()
      : fallbackEmployeeId;

  const scope =
    typeof raw.scope === 'string' && raw.scope.trim().length > 0
      ? raw.scope.trim()
      : 'TENANT_ALL_BRANCHES';

  const affectedBranchIds = Array.isArray(raw.affectedBranchIds)
    ? raw.affectedBranchIds.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    : [];

  return {
    success: true,
    deactivated: Boolean(raw.deactivated),
    alreadyDeactivated: Boolean(raw.alreadyDeactivated),
    employeeId,
    scope,
    affectedBranchIds
  };
}

function matchKnownToken(message: unknown, tokens: readonly string[]): string | null {
  if (typeof message !== 'string') return null;
  const trimmed = message.trim();
  for (const token of tokens) {
    if (trimmed === token || trimmed.includes(token)) {
      return token;
    }
  }
  return null;
}

const KNOWN_22023_ERRORS: Record<string, string> = {
  INVALID_EMPLOYEE_REMOVAL_REASON: 'El motivo de baja no es válido.',
  INVALID_EMPLOYEE_REMOVAL_REQUEST: 'La solicitud de baja del colaborador no es válida.'
};

const KNOWN_42501_ERRORS: Record<string, string> = {
  OWNER_EMPLOYEE_REMOVAL_NOT_ALLOWED: 'No se puede desactivar la cuenta propietaria del restaurante.',
  SELF_EMPLOYEE_REMOVAL_NOT_ALLOWED: 'No puedes desactivar tu propio usuario administrador.',
  ACTIVE_ADMIN_REQUIRED: 'Se requiere un administrador activo para realizar esta operación.',
  ACTOR_TENANT_MISMATCH: 'El usuario autenticado no corresponde al restaurante.',
  ACTIVE_TENANT_OWNER_REQUIRED: 'La cuenta propietaria del restaurante debe estar activa.',
  TENANT_SCOPE_REQUIRED: 'La sesión no tiene un tenant válido asociado.'
};

const KNOWN_55000_ERRORS: Record<string, string> = {
  LAST_ACTIVE_ADMIN: 'No se puede desactivar al último administrador activo del restaurante.',
  EMPLOYEE_HAS_OPEN_V2_ORDER: 'No se puede desactivar un colaborador con comandas abiertas.'
};

export function mapEmployeeDeactivateRpcError(
  error: { code?: unknown; message?: unknown } | null | undefined
): MappedEmployeeLifecycleHttpError {
  const sqlstate = extractSafePgErrorCode(error);

  if (sqlstate === '22023') {
    const token = matchKnownToken(error?.message, Object.keys(KNOWN_22023_ERRORS)) || 'INVALID_EMPLOYEE_REMOVAL_REQUEST';
    return {
      status: 400,
      code: token,
      error: KNOWN_22023_ERRORS[token],
      logCode: sqlstate
    };
  }

  if (sqlstate === '42501') {
    const token = matchKnownToken(error?.message, Object.keys(KNOWN_42501_ERRORS));
    return {
      status: 403,
      code: token || 'FORBIDDEN',
      error: token ? KNOWN_42501_ERRORS[token] : 'No tienes permisos para desactivar este colaborador.',
      logCode: sqlstate
    };
  }

  if (sqlstate === 'P0002') {
    return {
      status: 404,
      code: 'EMPLOYEE_NOT_FOUND_IN_TENANT',
      error: 'El colaborador no existe en este restaurante.',
      logCode: sqlstate
    };
  }

  if (sqlstate === '55000') {
    const token = matchKnownToken(error?.message, Object.keys(KNOWN_55000_ERRORS));
    return {
      status: 409,
      code: token || 'EMPLOYEE_DEACTIVATION_CONFLICT',
      error: token ? KNOWN_55000_ERRORS[token] : 'No se puede desactivar el colaborador en su estado actual.',
      logCode: sqlstate
    };
  }

  return {
    status: 503,
    code: 'EMPLOYEE_DEACTIVATION_UNAVAILABLE',
    error: 'No se pudo desactivar el colaborador.',
    logCode: sqlstate
  };
}
