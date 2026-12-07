import type { VercelRequest, VercelResponse } from '@vercel/node';
import forge from 'node-forge';
import { createRequire } from 'module';
import { handleOptions, requireAuth, setCorsHeaders } from './_utils/security.js';
import { supabaseAdmin } from './_utils/supabase.js';
import { ROLE_PERMISSIONS } from './_utils/rolePermissions.js';
import { normalizeHaciendaSequenceScope, normalizeReceptorIdentificacion, requireValidP12Pin, validateReceptorIdentificacion } from '../src/services/haciendaRules.js';
import { canTransitionHaciendaStatus, normalizeHaciendaStatus } from '../src/services/haciendaStatus.js';

const require = createRequire(import.meta.url);

// Inyectar polyfills para el entorno Node.js asegurando que afecte a la instancia CJS
const xmldom = require('@xmldom/xmldom');
const xpath = require('xpath');
const xmlCore = require('xml-core');

xmlCore.setNodeDependencies({
  DOMParser: xmldom.DOMParser,
  XMLSerializer: xmldom.XMLSerializer,
  DOMImplementation: xmldom.DOMImplementation,
  xpath: xpath
});

const signer = require('haciendacostarica-signer');

// Configuración de Entornos Oficiales de Hacienda Costa Rica
const HACIENDA_ENV = {
  sandbox: {
    token: 'https://idp.comprobanteselectronicos.go.cr/auth/realms/rut-stag/protocol/openid-connect/token',
    api: 'https://api.comprobanteselectronicos.go.cr/recepcion-sandbox/v1/recepcion',
    clientId: 'api-stag'
  },
  production: {
    token: 'https://idp.comprobanteselectronicos.go.cr/auth/realms/rut/protocol/openid-connect/token',
    api: 'https://api.comprobanteselectronicos.go.cr/recepcion/v1/recepcion',
    clientId: 'api-prod'
  }
};

function getCostaRicaIsoDate(d = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Costa_Rica',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}-06:00`;
}

// Función auxiliar para parsear y validar llave criptográfica .p12
function parseAndVerifyP12(p12Base64: string, pin: string) {
  // Limpiar prefijo data URL y espacios en blanco
  const cleanBase64 = p12Base64.includes(',') ? p12Base64.split(',')[1].replace(/\s+/g, '') : p12Base64.replace(/\s+/g, '');
  const der = forge.util.decode64(cleanBase64);
  const asn = forge.asn1.fromDer(der);
  const p12 = forge.pkcs12.pkcs12FromAsn1(asn, true, pin);
  
  // Buscar certificado en certBag
  let cert: any = null;
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag];
  if (certBags && certBags.length > 0 && certBags[0].cert) {
    cert = certBags[0].cert;
  } else {
    const p12Any = p12 as any;
    for (const bagType in p12Any.bags) {
      const bags = p12Any.bags[bagType];
      if (bags) {
        for (const b of bags) {
          if (b.cert) {
            cert = b.cert;
            break;
          }
        }
      }
      if (cert) break;
    }
  }

  if (!cert) {
    throw new Error('No se encontró ningún certificado dentro del archivo .p12');
  }

  const notAfter = cert.validity?.notAfter;
  const expiresOn = notAfter ? notAfter.toISOString() : undefined;
  const now = new Date();
  if (notAfter && notAfter < now) {
    throw new Error(`El certificado criptográfico expiró el ${notAfter.toLocaleDateString()}. Debe renovarlo en ATV Hacienda.`);
  }

  const subjectAttrs: string[] = (cert.subject?.attributes || []).map((a: any) => String(a.value || ''));
  const subjectDigits = subjectAttrs.map(v => v.replace(/\D/g, '').replace(/^0+/, '')).filter(Boolean);
  const subjectText = (cert.subject?.attributes || []).map((a: any) => `${a.shortName || a.name}=${a.value}`).join(', ');

  return {
    isValid: true,
    expiresOn,
    cleanBase64,
    subjectDigits,
    subjectText
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const action = typeof req.body?.action === 'string' ? req.body.action : 'emit';
  const allowedRoles = action === 'test-connection'
    ? ROLE_PERMISSIONS.haciendaSettings
    : ROLE_PERMISSIONS.haciendaOperations;
  const auth = await requireAuth(req, res, [...allowedRoles]);
  if (!auth) return;
  const tenantId = auth.tenantId;
  if (!tenantId) return res.status(403).json({ error: 'La sesión no tiene un restaurante asociado.' });

  let submissionClaimed = false;
  try {
    const { 
      xmlString, 
      xmlBase64, 
      clave, 
      consecutivo,
      documentType,
      total,
      fecha, 
      emisor, 
      receptor,
      codigoActividadReceptor,
      condicionVenta,
      plazoCredito,
      medioPago,
      referencia,
      moneda,
      tipoCambio,
      pagos,
      items,
      subtotal,
      iva13,
      iva4,
      iva2,
      iva1,
      ivaTotal,
      servicio10,
      atvUsername: reqAtvUser,
      atvPassword: reqAtvPass,
      p12Base64: reqP12,
      p12Pin: reqPin,
      environment: reqEnv
    } = req.body;

    // Determinar credenciales: primero desde el request (Tenant), luego desde variables de entorno
    const atvUsername = (reqAtvUser || process.env.HACIENDA_USER || '').trim(); 
    const atvPassword = (reqAtvPass || process.env.HACIENDA_PASSWORD || '').trim();
    const rawP12 = reqP12 || process.env.HACIENDA_P12_BASE64;
    let p12Pin = typeof reqPin === 'string' ? reqPin : (process.env.HACIENDA_PIN || '');
    const environment: 'sandbox' | 'production' = (reqEnv === 'production' || process.env.HACIENDA_ENV === 'production') ? 'production' : 'sandbox';
    const endpoints = HACIENDA_ENV[environment];

    if (action === 'reservar-consecutivo') {
      const scope = normalizeHaciendaSequenceScope(req.body?.branchCode, req.body?.terminalCode, req.body?.documentType);
      if (!scope) {
        return res.status(400).json({ error: 'Tipo de documento no válido para reservar consecutivo.' });
      }
      const { branchCode, terminalCode, documentType } = scope;
      const reservation = await supabaseAdmin.rpc('reserve_hacienda_consecutive', {
        p_tenant_id: tenantId,
        p_branch_code: branchCode,
        p_terminal_code: terminalCode,
        p_document_type: documentType
      });
      if (reservation.error) {
        console.warn('[Hacienda] No se pudo reservar el consecutivo:', reservation.error.message);
        return res.status(503).json({
          error: 'No se pudo reservar el consecutivo de forma segura. La RPC reserve_hacienda_consecutive requiere la migración pendiente aprobada y aplicada.'
        });
      }
      const consecutivoNumber = Number(reservation.data);
      if (!Number.isSafeInteger(consecutivoNumber) || consecutivoNumber < 1 || consecutivoNumber > 9999999999) {
        return res.status(500).json({ error: 'El asignador devolvió un consecutivo fuera de rango.' });
      }
      return res.status(200).json({ success: true, consecutivoNumber });
    }

    if (rawP12) {
      try {
        p12Pin = requireValidP12Pin(p12Pin);
      } catch {
        return res.status(400).json({ error: 'El PIN del archivo .p12 debe contener exactamente 4 o 14 dígitos, sin espacios ni normalización.' });
      }
    }

    // ==========================================
    // ACCIÓN: TEST DE CONEXIÓN Y CERTIFICADO
    // ==========================================
    if (action === 'test-connection') {
      const results: {
        tokenOk: boolean;
        certOk: boolean;
        expiresOn?: string;
        message?: string;
        tokenDetails?: any;
      } = { tokenOk: false, certOk: false };

      // 1. Validar Llave Criptográfica (.p12) y PIN si se proporcionaron
      if (rawP12 && p12Pin) {
        try {
          const certValidation = parseAndVerifyP12(rawP12, p12Pin);
          if (certValidation && certValidation.isValid) {
            results.certOk = true;
            results.expiresOn = certValidation.expiresOn;
          }
        } catch (certErr: any) {
          const msg = certErr.message?.includes('MAC could not be verified') 
            ? 'El PIN de 4 dígitos es incorrecto para este archivo .p12'
            : certErr.message || 'Error procesando certificado .p12';
          return res.status(400).json({ 
            success: false, 
            error: msg, 
            details: certErr.message 
          });
        }
      }

      // 2. Validar Credenciales ATV con el IDP de Hacienda
      if (atvUsername && atvPassword) {
        const tokenParams = new URLSearchParams();
        tokenParams.append('client_id', endpoints.clientId);
        tokenParams.append('grant_type', 'password');
        tokenParams.append('username', atvUsername);
        tokenParams.append('password', atvPassword);

        const tokenRes = await fetch(endpoints.token, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenParams
        });

        const tokenData = (await tokenRes.json().catch(() => null)) as any;
        if (!tokenRes.ok || !tokenData?.access_token) {
          const desc = tokenData?.error_description || tokenData?.error || 'Credenciales ATV no autorizadas';
          return res.status(401).json({
            success: false,
            error: `Error de autenticación con Hacienda (${environment.toUpperCase()}): ${desc}`,
            details: tokenData,
            environment
          });
        }
        results.tokenOk = true;
      } else {
        return res.status(400).json({
          success: false,
          error: 'Faltan credenciales ATV (usuario o contraseña) para probar conexión.'
        });
      }

      const certText = results.certOk ? ` y Llave Criptográfica .p12 válida (expira: ${results.expiresOn?.split('T')[0]})` : '';
      return res.status(200).json({
        success: true,
        environment,
        ...results,
        message: `¡Conexión exitosa con Ministerio de Hacienda CR (${environment.toUpperCase()})! Usuario ATV autenticado${certText}.`
      });
    }

    // ==========================================
    // ACCIÓN: CONSULTAR ESTADO DE COMPROBANTE
    // ==========================================
    if (action === 'consultar-estado') {
      if (!clave) {
        return res.status(400).json({ error: 'La clave de 50 dígitos es requerida para consultar.' });
      }

      if (!atvUsername || !atvPassword) {
        return res.status(400).json({ error: 'Credenciales ATV no configuradas para consulta.' });
      }

      // Obtener Token
      const token = await getHaciendaToken(endpoints.token, endpoints.clientId, atvUsername, atvPassword);

      const statusRes = await fetch(`${endpoints.api}/${clave}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      const statusText = await statusRes.text().catch(() => '');
      let statusData: any = null;
      try { statusData = statusText ? JSON.parse(statusText) : null; } catch { statusData = { raw: statusText }; }

      const indEstado: string = String(statusData?.['ind-estado'] || '').toLowerCase();
      let detalle: string | undefined;
      const respuestaXml = statusData?.['respuesta-xml'];
      if (respuestaXml) {
        try {
          const decoded = Buffer.from(respuestaXml, 'base64').toString('utf-8');
          const msg = decoded.match(/<Mensaje>([\s\S]*?)<\/Mensaje>/i)?.[1];
          const det = decoded.match(/<DetalleMensaje>([\s\S]*?)<\/DetalleMensaje>/i)?.[1];
          detalle = [msg, det].filter(Boolean).join(' - ').trim() || decoded.slice(0, 1500);
        } catch { /* ignore */ }
      }
      const errorCause = statusRes.headers.get('x-error-cause') || undefined;
      const normalizedStatus = statusRes.ok ? normalizeHaciendaStatus(indEstado) : null;
      if (!normalizedStatus) {
        return res.status(200).json({
          success: statusRes.ok,
          httpStatus: statusRes.status,
          estado: undefined,
          detalle: detalle || errorCause || 'La consulta no devolvió un estado reconocido; se conserva el estado guardado.',
          data: statusData
        });
      }

      const currentResult = await supabaseAdmin.from('pos_invoices')
        .select('hacienda_status')
        .eq('tenant_id', tenantId)
        .eq('clave', clave)
        .maybeSingle();
      const currentStatus = currentResult.data?.hacienda_status;
      let finalStatus = normalizedStatus;
      if (currentStatus && !canTransitionHaciendaStatus(currentStatus, normalizedStatus)) {
        finalStatus = normalizeHaciendaStatus(currentStatus) || normalizedStatus;
      } else {
        const updated = await supabaseAdmin.from('pos_invoices').update({
          hacienda_status: normalizedStatus,
          error_message: normalizedStatus === 'REJECTED' ? (detalle || null) : null,
          accepted_at: normalizedStatus === 'ACCEPTED' ? new Date().toISOString() : null
        }).eq('tenant_id', tenantId).eq('clave', clave).in('hacienda_status', ['PENDING', 'PROCESSING']);
        if (updated.error) console.warn('[Hacienda] No se pudo actualizar estado consultado:', updated.error.message);
        const confirmed = await supabaseAdmin.from('pos_invoices')
          .select('hacienda_status')
          .eq('tenant_id', tenantId)
          .eq('clave', clave)
          .maybeSingle();
        finalStatus = normalizeHaciendaStatus(confirmed.data?.hacienda_status) || normalizedStatus;
      }

      return res.status(200).json({
        success: statusRes.ok,
        httpStatus: statusRes.status,
        estado: finalStatus === 'ACCEPTED' ? 'aceptado' : finalStatus === 'REJECTED' ? 'rechazado' : finalStatus === 'VOIDED' ? 'anulado' : 'procesando',
        detalle: detalle || errorCause,
        data: statusData
      });
    }

    // ==========================================
    // ACCIÓN: EMITIR FACTURA (FIRMA XAdES + ENVÍO)
    // ==========================================
    if (!clave || !emisor) {
      return res.status(400).json({ error: 'Faltan datos requeridos (clave, emisor)' });
    }

    const existingInvoice = await supabaseAdmin
      .from('pos_invoices')
      .select('hacienda_status, signed_xml_content, error_message')
      .eq('tenant_id', tenantId)
      .eq('clave', clave)
      .maybeSingle();
    if (existingInvoice.error) {
      return res.status(503).json({ error: 'No se pudo verificar si la clave ya fue enviada; no se reenvió el comprobante.' });
    }
    if (existingInvoice.data) {
      const priorStatus = normalizeHaciendaStatus(existingInvoice.data.hacienda_status);
      if (priorStatus === 'REJECTED' || priorStatus === 'VOIDED' || !priorStatus) {
        return res.status(409).json({
          success: false,
          status: priorStatus || 'UNKNOWN',
          error: 'Esta clave ya tiene un intento registrado y no se reenviará. Consulte el estado o emita un comprobante sustitutivo con clave nueva.'
        });
      }
      return res.status(200).json({
        success: true,
        estado: priorStatus === 'ACCEPTED' ? 'ACEPTADO' : 'PROCESANDO',
        clave,
        signedXmlBase64: existingInvoice.data.signed_xml_content || undefined,
        mensaje: 'Esta clave ya tiene un intento registrado; no se reenvía para evitar duplicarlo.'
      });
    }

    let finalXmlBase64 = xmlBase64;

    // Si viene XML en texto crudo (o si hay que firmarlo con .p12)
    let rawXml = xmlString;
    if (!rawXml && xmlBase64) {
      try {
        rawXml = Buffer.from(xmlBase64, 'base64').toString('utf-8');
      } catch (e) {
        // Ignorar si ya era binario
      }
    }

    // 1. FIRMA DIGITAL XAdES-EPES CON LA LLAVE .P12
    if (rawP12 && p12Pin && rawXml) {
      try {
        const cleanP12 = rawP12.includes(',') ? rawP12.split(',')[1].replace(/\s+/g, '') : rawP12.replace(/\s+/g, '');
        // Verificar que el certificado pertenezca al emisor (evita error -60 de Hacienda)
        try {
          const info = parseAndVerifyP12(rawP12, p12Pin);
          const emisorId = String(emisor?.cedulaJuridica || emisor?.numeroIdentificacion || '').replace(/\D/g, '').replace(/^0+/, '');
          console.log('Certificado .p12 sujeto:', info.subjectText, '| Emisor:', emisorId);
          const matches = !emisorId || info.subjectDigits.some((d: string) => d.length >= 6 && (d === emisorId || d.endsWith(emisorId) || emisorId.endsWith(d)));
          if (!matches) {
            return res.status(400).json({
              error: `El certificado .p12 no pertenece al emisor (cédula ${emisorId}). Sujeto del certificado: ${info.subjectText}. Suba el .p12 correcto de esa cédula en Configuración.`
            });
          }
        } catch (pe: any) {
          console.warn('No se pudo inspeccionar el certificado:', pe.message);
        }
        console.log('=== [HACIENDA v4.4 API] XML RECIBIDO PREVIO A FIRMA XAdES-EPES ===\n' + rawXml);
        // signer.sign devuelve el XML firmado convertido directamente a Base64
        finalXmlBase64 = await signer.sign(rawXml, cleanP12, p12Pin);
      } catch (signError: any) {
        console.error('Error firmando XML XAdES-EPES:', signError);
        return res.status(400).json({
          error: `Error al firmar digitalmente el XML con la llave .p12: ${signError.message || 'Error desconocido'}`,
          message: signError.message
        });
      }
    } else if (!finalXmlBase64) {
      return res.status(400).json({ 
        error: 'XML no proporcionado o imposible de firmar (se requiere archivo .p12 y PIN, o xmlBase64 ya firmado)' 
      });
    }

    if (!atvUsername || !atvPassword) {
      return res.status(500).json({ 
        error: 'Credenciales ATV no configuradas',
        message: 'Configure sus credenciales del Ministerio de Hacienda (ATV) en Configuración.'
      });
    }

    // 2. Obtener Token de Hacienda (OAuth2)
    const accessToken = await getHaciendaToken(endpoints.token, endpoints.clientId, atvUsername, atvPassword);

    // 3. Preparar Payload oficial para Recepción
    const emisorIdRaw = String(emisor?.cedulaJuridica || emisor?.numeroIdentificacion || '').replace(/[^0-9]/g, '');
    if (!emisorIdRaw) {
      return res.status(400).json({
        error: 'Falta la cédula del emisor. Configúrela en Configuración → Hacienda → "Cédula del Emisor".'
      });
    }
    const payload: any = {
      clave: clave,
      fecha: fecha || getCostaRicaIsoDate(),
      emisor: {
        tipoIdentificacion: String(emisor.tipoIdentificacion || '02').substring(0, 2),
        numeroIdentificacion: (() => { const d = String(emisor.cedulaJuridica || emisor.numeroIdentificacion).replace(/[^0-9]/g, ''); return d.length === 10 && d.startsWith('0') ? d.slice(1) : d; })()
      },
      comprobanteXml: finalXmlBase64
    };

    if (documentType === 'FE' && !normalizeReceptorIdentificacion(receptor?.identificacion || receptor?.numeroIdentificacion)) {
      return res.status(400).json({ error: 'La Factura Electrónica requiere identificación válida del receptor.' });
    }
    if (receptor && (receptor.identificacion || receptor.numeroIdentificacion)) {
      const receptorTipo = String(receptor.tipoIdentificacion || '01').substring(0, 2);
      const receptorId = normalizeReceptorIdentificacion(receptor.identificacion || receptor.numeroIdentificacion);
      const receptorError = validateReceptorIdentificacion(receptorId, receptorTipo);
      if (receptorError) return res.status(400).json({ error: receptorError });
      payload.receptor = {
        tipoIdentificacion: receptorTipo,
        numeroIdentificacion: receptorId
      };
    }

    const invoiceData = {
      emisor,
      receptor: receptor || null,
      documentType: String(documentType || 'TE').slice(0, 2),
      fechaEmision: fecha || getCostaRicaIsoDate(),
      total: Number(total || 0),
      codigoActividadReceptor,
      condicionVenta,
      plazoCredito: Number(plazoCredito || 0) || undefined,
      medioPago,
      referencia: referencia || undefined,
      moneda,
      tipoCambio,
      pagos,
      items: Array.isArray(items) ? items : [],
      subtotal: Number(subtotal || 0),
      iva13: Number(iva13 || 0),
      iva4: Number(iva4 || 0),
      iva2: Number(iva2 || 0),
      iva1: Number(iva1 || 0),
      ivaTotal: Number(ivaTotal || 0),
      servicio10: Number(servicio10 || 0),
      clave,
      consecutivo: String(consecutivo || clave).slice(0, 20)
    };

    // Reclamar la clave de forma atómica antes del POST externo. La unicidad
    // (tenant_id, clave) evita que dos dispositivos envíen el mismo documento.
    const claimBranch = await supabaseAdmin
      .from('pos_branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (claimBranch.error || !claimBranch.data) {
      return res.status(503).json({ error: 'No hay una sucursal activa para registrar el intento; no se envió a Hacienda.' });
    }
    const claimTime = new Date().toISOString();
    const claim = await supabaseAdmin.from('pos_invoices').insert({
      tenant_id: tenantId,
      branch_id: claimBranch.data.id,
      clave,
      consecutivo: String(consecutivo || clave).slice(0, 20),
      document_type: String(documentType || 'TE').slice(0, 2),
      hacienda_status: 'PROCESSING',
      total: Number(total || 0),
      invoice_data: invoiceData,
      xml_content: rawXml || null,
      signed_xml_content: finalXmlBase64,
      submitted_at: claimTime
    }).select('id').maybeSingle();
    if (claim.error || !claim.data) {
      const concurrentClaim = await supabaseAdmin.from('pos_invoices')
        .select('hacienda_status, signed_xml_content')
        .eq('tenant_id', tenantId)
        .eq('clave', clave)
        .maybeSingle();
      if (concurrentClaim.data) {
        const priorStatus = normalizeHaciendaStatus(concurrentClaim.data.hacienda_status);
        if (priorStatus === 'REJECTED' || priorStatus === 'VOIDED' || !priorStatus) {
          return res.status(409).json({ success: false, status: priorStatus || 'UNKNOWN', error: 'La clave ya fue reclamada; no se reenvía el comprobante.' });
        }
        return res.status(200).json({
          success: true,
          estado: priorStatus === 'ACCEPTED' ? 'ACEPTADO' : 'PROCESANDO',
          clave,
          signedXmlBase64: concurrentClaim.data.signed_xml_content || undefined,
          mensaje: 'Otro intento ya reclamó esta clave; no se reenvía.'
        });
      }
      return res.status(503).json({ error: 'No se pudo reclamar la clave de forma idempotente; no se envió a Hacienda.' });
    }
    submissionClaimed = true;

    // 4. Enviar a Recepción de Hacienda
    const recepcionRes = await fetch(endpoints.api, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    // Hacienda documenta 201 (recepción creada) y 202 (recepción aceptada para proceso).
    if (recepcionRes.status === 201 || recepcionRes.status === 202) {
      const receptionLocation = recepcionRes.headers.get('location') || recepcionRes.headers.get('Location') || undefined;
      const persistedInvoiceData = {
        ...(invoiceData && typeof invoiceData === 'object' ? invoiceData : {}),
        haciendaReception: { httpStatus: recepcionRes.status, location: receptionLocation || null, receivedAt: new Date().toISOString() }
      };
      const invoiceRecord = await supabaseAdmin.from('pos_invoices').update({
          consecutivo: String(consecutivo || clave).slice(0, 20),
          document_type: String(documentType || 'TE').slice(0, 2),
          hacienda_status: 'PROCESSING',
          total: Number(total || 0),
          invoice_data: persistedInvoiceData,
          xml_content: rawXml || null,
          signed_xml_content: finalXmlBase64,
          hacienda_reception_location: receptionLocation || null,
          sustituye_clave: referencia?.codigo === '16' ? String(referencia.clave || '').slice(0, 50) : null,
          submitted_at: new Date().toISOString()
        }).eq('id', claim.data.id).eq('tenant_id', tenantId).select('id').maybeSingle();
      if (invoiceRecord.error || !invoiceRecord.data) {
        console.warn('[Hacienda] No se pudo actualizar la recepción reclamada:', invoiceRecord.error?.message || 'fila no encontrada');
      }
      if (!invoiceRecord.error && invoiceRecord.data && referencia?.codigo === '16' && referencia?.clave) {
        await supabaseAdmin.from('pos_invoices')
          .update({ sustituido_por_clave: clave })
          .eq('tenant_id', tenantId)
          .eq('clave', String(referencia.clave));
      }
      return res.status(200).json({ 
        success: true,
        estado: 'PROCESANDO',
        clave: clave,
        httpStatus: recepcionRes.status,
        location: receptionLocation,
        mensaje: 'Factura firmada con XAdES-EPES y recibida por Hacienda CR. Pendiente de validación asíncrona.',
        signedXmlBase64: finalXmlBase64
      });
    } else {
      const errorCause = recepcionRes.headers.get('x-error-cause');
      const rawBody = await recepcionRes.text().catch(() => '');
      let recepcionData: any = null;
      try { recepcionData = rawBody ? JSON.parse(rawBody) : null; } catch { recepcionData = { raw: rawBody }; }
      console.error('Rechazo Hacienda:', recepcionRes.status, errorCause, recepcionData);
      const reason = errorCause || recepcionData?.message || recepcionData?.error_description || recepcionData?.raw || `HTTP ${recepcionRes.status}`;
      await supabaseAdmin.from('pos_invoices').update({
          consecutivo: String(consecutivo || clave).slice(0, 20),
          document_type: String(documentType || 'TE').slice(0, 2),
          hacienda_status: 'REJECTED',
          total: Number(total || 0),
          invoice_data: invoiceData,
          xml_content: rawXml || null,
          signed_xml_content: finalXmlBase64,
          error_message: String(reason).slice(0, 4000)
        }).eq('id', claim.data.id).eq('tenant_id', tenantId);
      return res.status(400).json({ 
        error: `Hacienda rechazó la recepción (${recepcionRes.status}): ${reason}`, 
        status: recepcionRes.status,
        errorCause,
        details: recepcionData,
        signedXmlBase64: finalXmlBase64
      });
    }

  } catch (error: any) {
    console.error('Error interno Facturación:', error);
    if (submissionClaimed) {
      return res.status(202).json({
        success: false,
        estado: 'PROCESANDO',
        clave: req.body?.clave,
        resultadoIncierto: true,
        error: 'El envío pudo haber llegado a Hacienda, pero no se confirmó la respuesta. Consulte el estado de esta clave; no la reenvíe.'
      });
    }
    return res.status(500).json({ error: 'Error interno del servidor', message: error.message });
  }
}

// Función auxiliar para obtener Token OAuth2 de Hacienda
async function getHaciendaToken(tokenUrl: string, clientId: string, user: string, pass: string): Promise<string> {
  const tokenParams = new URLSearchParams();
  tokenParams.append('client_id', clientId);
  tokenParams.append('grant_type', 'password');
  tokenParams.append('username', user);
  tokenParams.append('password', pass);

  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenParams
  });

  const tokenData = (await tokenRes.json().catch(() => null)) as any;
  if (!tokenRes.ok || !tokenData?.access_token) {
    throw new Error(`Error autenticando con IDP Hacienda ATV: ${tokenData?.error_description || tokenData?.error || 'Token no generado'}`);
  }

  return tokenData.access_token;
}
