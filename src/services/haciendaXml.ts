import type { ElectronicInvoiceCR, TableItem, TenantInfo } from '../types';
import { resolveRestaurantCabys, isValidCabys } from './cabysService';
import { getStoredTenantId, getTenantItem } from './tenantStorage';
import {
  calculateHaciendaTotals,
  HACIENDA_REFERENCE_DOCUMENT_TYPE_CODES,
  isHaciendaReferenceDocumentType,
  normalizeReceptorIdentificacion as normalizeReceptorId,
  validateHaciendaReferenceCode,
  validateReceptorIdentificacion
} from './haciendaRules';

/* ------------------------------------------------------------------ */
/*  Utilidades de fecha / clave / consecutivo (Hacienda CR)           */
/* ------------------------------------------------------------------ */

const r5 = (n: number) => Math.round((n + Number.EPSILON) * 100000) / 100000;
const f5 = (n: number) => r5(n).toFixed(5);

/** Partes de fecha en hora de Costa Rica (UTC-6, sin horario de verano). */
function crParts(d: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Costa_Rica',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '00';
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

/** Formato exigido por Hacienda: yyyy-MM-ddTHH:mm:ss-06:00 (sin milisegundos ni "Z"). */
export function formatHaciendaDate(date: Date): string {
  const p = crParts(date);
  return `${p.y}-${p.m}-${p.d}T${p.h}:${p.mi}:${p.s}-06:00`;
}

export type TipoDocumentoCR = 'FE' | 'TE' | 'NC' | 'ND';

const TIPO_DOC_CODE: Record<TipoDocumentoCR, string> = { FE: '01', ND: '02', NC: '03', TE: '04' };

function seqKey(branch: string, terminal: string, tipo: TipoDocumentoCR) {
  return `saborai:tenant:${getStoredTenantId() || 'unknown'}:hacienda_seq_${branch}_${terminal}_${tipo}`;
}

/** Siguiente número consecutivo SIN reservarlo (para vistas previas). */
export function peekConsecutivoNumber(branch: string, terminal: string, tipo: TipoDocumentoCR): number {
  try {
    const rawVal = parseInt(localStorage.getItem(seqKey(branch, terminal, tipo)) || '0', 10) || 0;
    if (rawVal === 0) {
      const tenantId = getStoredTenantId();
      const invoices = getTenantItem<any[]>('hacienda_invoices', tenantId) || [];
      let maxNum = 0;
      invoices.forEach(inv => {
        if (inv.consecutivo && typeof inv.consecutivo === 'string') {
          const docTipo = inv.tipo || inv.documentType;
          if (!tipo || docTipo === tipo || inv.consecutivo.slice(8, 10) === TIPO_DOC_CODE[tipo]) {
            const numPart = parseInt(inv.consecutivo.slice(10), 10);
            if (numPart > maxNum) maxNum = numPart;
          }
        }
      });
      if (maxNum > 0) {
        localStorage.setItem(seqKey(branch, terminal, tipo), String(maxNum));
        return maxNum + 1;
      }
    }
    return rawVal + 1;
  } catch {
    return 1;
  }
}

/** Reserva (incrementa) y devuelve el siguiente consecutivo. */
export function reserveConsecutivoNumber(branch: string, terminal: string, tipo: TipoDocumentoCR): number {
  const next = peekConsecutivoNumber(branch, terminal, tipo);
  try {
    localStorage.setItem(seqKey(branch, terminal, tipo), String(next));
  } catch { /* ignore */ }
  return next;
}

export function randomSecurityCode(): string {
  return String(Math.floor(Math.random() * 100000000)).padStart(8, '0');
}

/**
 * Normaliza la cédula del emisor a solo dígitos como la espera Hacienda.
 * Persona física: 9 dígitos (04-0188-0588 → 401880588). Jurídica: 10 dígitos (3-101-xxxxxx).
 * Un valor de 10 dígitos que empieza en 0 solo puede ser una física escrita con cero de provincia.
 */
export function normalizeCedula(raw: string): string {
  const d = (raw || '').replace(/[^0-9]/g, '');
  return d.length === 10 && d.startsWith('0') ? d.slice(1) : d;
}

/** Normaliza una identificación de receptor sin destruir letras válidas (DIMEX/NITE). */
export function normalizeReceptorIdentificacion(raw: string): string {
  return normalizeReceptorId(raw);
}

/**
 * Convierte un código de actividad económica (CIIU v4) al formato de 6 dígitos del RUT.
 * El padrón de Hacienda los publica como "6201.0" → "620100"; "561001" se conserva.
 * Se rellena con ceros a la DERECHA (nunca a la izquierda).
 */
export function normalizeActividad(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length >= 6 ? digits.slice(0, 6) : digits.padEnd(6, '0');
}

/**
 * Construye Clave (50 dígitos) y Número Consecutivo (20 dígitos) válidos.
 * Clave = 506 + DDMMYY + cédula(12) + consecutivo(20) + situación(1) + código seguridad(8)
 * Consecutivo = sucursal(3) + terminal(5) + tipoDoc(2) + número(10)
 */
export function buildClaveYConsecutivo(opts: {
  cedula: string;
  branchCode: string;
  terminalCode: string;
  tipo: TipoDocumentoCR;
  numero: number;
  fecha: Date;
  securityCode?: string;
}): { clave: string; consecutivo: string } {
  const onlyDigits = (s: string) => (s || '').replace(/[^0-9]/g, '');
  const p = crParts(opts.fecha);
  const consecutivo =
    onlyDigits(opts.branchCode).padStart(3, '0').slice(-3) +
    onlyDigits(opts.terminalCode).padStart(5, '0').slice(-5) +
    TIPO_DOC_CODE[opts.tipo] +
    String(opts.numero).padStart(10, '0').slice(-10);
  const clave =
    '506' +
    p.d + p.m + p.y.slice(-2) +
    normalizeCedula(opts.cedula).padStart(12, '0').slice(-12) +
    consecutivo +
    '1' +
    (opts.securityCode || randomSecurityCode());
  return { clave, consecutivo };
}

/* ------------------------------------------------------------------ */
/*  Validación previa al envío (evita rechazos "silenciosos")         */
/* ------------------------------------------------------------------ */

export function validateInvoiceForHacienda(invoice: ElectronicInvoiceCR, tenant?: TenantInfo): string | null {
  if (!/^\d{50}$/.test(invoice.clave50Digitos)) return 'La clave generada no tiene 50 dígitos numéricos.';
  if (!/^\d{20}$/.test(invoice.consecutivo)) return 'El número consecutivo no tiene 20 dígitos.';
  if (!invoice.items || invoice.items.length === 0) return 'El documento no tiene líneas de detalle.';
  
  // Auto-curar y verificar códigos CABYS de restaurantes para que NUNCA falle la venta
  for (const it of invoice.items) {
    let cabys = String(it.cabysCode || '').replace(/\D/g, '');
    if (cabys.length !== 13 || /^0+$/.test(cabys)) {
      // Auto-reparar con el catálogo maestro de restaurantes para que la facturación NUNCA se bloquee
      const resolved = resolveRestaurantCabys(it.name, it.category);
      it.cabysCode = resolved.codigo;
      cabys = resolved.codigo;
    }
  }

  // Validación de receptor si es Factura Electrónica (FE)
  if (invoice.tipoDocumento === 'FE') {
    const recId = normalizeReceptorIdentificacion(invoice.receptor?.identificacion || '');
    if (!recId) {
      return 'Para Factura Electrónica (FE) se requiere la cédula del cliente (física o jurídica). Si es consumidor final, emita un Tiquete Electrónico (TE).';
    }
    if (!invoice.receptor?.nombre || invoice.receptor.nombre.trim().length < 3) {
      return 'Para Factura Electrónica (FE) se requiere el nombre o razón social del cliente (mínimo 3 caracteres).';
    }
    const receptorTipo = invoice.receptor?.tipoIdentificacion?.split('-')[0] || '';
    const receptorError = validateReceptorIdentificacion(recId, receptorTipo);
    if (receptorError) return receptorError;
  }

  if ((invoice.tipoDocumento === 'NC' || invoice.tipoDocumento === 'ND') && !invoice.referencia?.clave) {
    return 'La nota de crédito o débito requiere la referencia del documento original (clave de 50 dígitos).';
  }
  if (invoice.referencia) {
    if (!isHaciendaReferenceDocumentType(invoice.referencia.tipoDoc)) {
      return 'El tipo de documento de referencia no está soportado por la estructura Hacienda V4.4.';
    }
    const referenceError = validateHaciendaReferenceCode(invoice.referencia.codigo);
    if (referenceError) return referenceError;
  }
  if (invoice.sustituyeClave || invoice.referencia?.codigo === '16') {
    if (!/^\d{50}$/.test(invoice.sustituyeClave || invoice.referencia?.clave || '')) {
      return 'El comprobante sustitutivo debe referenciar la clave de 50 dígitos del comprobante rechazado.';
    }
    if (invoice.referencia?.codigo !== '16') {
      return 'El comprobante sustitutivo debe usar el código de referencia 16 de comprobante electrónico rechazado.';
    }
  }
  if (tenant && !tenant.cedulaJuridica) return 'Falta la cédula del emisor.';
  if (invoice.condicionVenta === '04-Credito' && (!Number.isFinite(invoice.plazoCredito) || (invoice.plazoCredito || 0) <= 0)) {
    return 'Las ventas a crédito requieren un plazo de crédito mayor que cero días.';
  }
  const act = tenant?.haciendaConfig?.codigoActividad;
  if (act && !/^\d{6}$/.test(act.trim())) {
    return 'El código de actividad económica del emisor debe tener exactamente 6 dígitos numéricos registrados en ATV.';
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Generación XML v4.4                                                */
/* ------------------------------------------------------------------ */

const SERVICE_UNITS = ['Sp', 'Os', 'St', 'Spe', 'Al', 'Alq', 'Cm', 'I', 'Ft'];

function tarifaCode(rate: number): string {
  if (rate >= 0.13) return '08';
  if (rate >= 0.08) return '07';
  if (rate >= 0.04) return '04';
  if (rate >= 0.02) return '03';
  if (rate >= 0.01) return '02';
  if (rate >= 0.005) return '09';
  return '10'; // Tarifa exenta
}

function tarifaPorCodigo(code: string): string {
  switch (code) {
    case '08': return '13.00';
    case '07': return '8.00';
    case '04': return '4.00';
    case '03': return '2.00';
    case '02': return '1.00';
    case '09': return '0.50';
    case '01': return '0.00';
    case '10': return '0.00';
    default: return '13.00';
  }
}

function medioPagoCode(tipo: string): string {
  const t = tipo.toLowerCase();
  if (t.includes('sinpe')) return '06';
  if (t.includes('tarjeta')) return '02';
  if (t.includes('efectivo')) return '01';
  if (t.includes('cheque')) return '03';
  if (t.includes('transfer')) return '04';
  return '99';
}

export function generateHaciendaXmlV44(invoice: ElectronicInvoiceCR, tenant: TenantInfo): string {
  const fecha = invoice.fechaEmision ? new Date(invoice.fechaEmision as any) : new Date();
  const fechaEmision = formatHaciendaDate(isNaN(fecha.getTime()) ? new Date() : fecha);

  const hasReceptorId = !!normalizeReceptorIdentificacion(invoice.receptor?.identificacion || '');
  let tipoDoc: TipoDocumentoCR = invoice.tipoDocumento || (hasReceptorId ? 'FE' : 'TE');

  let rootName = 'TiqueteElectronico';
  let ns = 'tiqueteElectronico';
  if (tipoDoc === 'FE') {
    rootName = 'FacturaElectronica';
    ns = 'facturaElectronica';
  } else if (tipoDoc === 'NC') {
    rootName = 'NotaCreditoElectronica';
    ns = 'notaCreditoElectronica';
  } else if (tipoDoc === 'ND') {
    rootName = 'NotaDebitoElectronica';
    ns = 'notaDebitoElectronica';
  }

  const simplified = tenant.taxRegime === 'SIMPLIFIED';
  const calculatedTaxes = calculateHaciendaTotals(invoice.items, {
    simplified,
    service10Amount: Number(invoice.servicio10) || 0
  });
  const reportedTaxes = Number(invoice.ivaTotal ?? (invoice.iva13 + invoice.iva4 + invoice.iva2 + invoice.iva1));
  if (!Number.isFinite(reportedTaxes) || Math.abs(reportedTaxes - calculatedTaxes.taxTotal) > 0.01) {
    throw new Error('El IVA reportado no coincide con las tasas configuradas en las líneas del comprobante.');
  }
  if (Number.isFinite(Number(invoice.subtotal)) && Math.abs(Number(invoice.subtotal) - calculatedTaxes.subtotal) > 0.01) {
    throw new Error('El subtotal reportado no coincide con las líneas del comprobante.');
  }
  if (Number.isFinite(Number(invoice.totalComprobante)) && Math.abs(Number(invoice.totalComprobante) - calculatedTaxes.total) > 0.01) {
    throw new Error('El total reportado no coincide con subtotal, IVA y otros cargos calculados.');
  }

  let totServGrav = 0, totServExe = 0, totMercGrav = 0, totMercExe = 0, totImp = 0;
  const desglose: Record<string, number> = {};

  const linesXml = invoice.items.map((item: TableItem, index: number) => {
    // Garantizar código CABYS 100% válido y activo de restaurante
    let cabys = String(item.cabysCode || '').replace(/\D/g, '');
    if (cabys.length !== 13 || /^0+$/.test(cabys)) {
      cabys = resolveRestaurantCabys(item.name, item.category).codigo;
      item.cabysCode = cabys;
    }

    const calculatedLine = calculatedTaxes.lines[index];
    const rate = calculatedLine?.rate || 0;
    const monto = calculatedLine?.base ?? r5(item.price * item.quantity);
    const impuesto = calculatedLine?.tax ?? r5(monto * rate);
    // Catálogo oficial CABYS (BCCR/Hacienda): 0 a 4 = Mercancías (Bienes), 5 a 9 = Servicios
    const firstDigit = parseInt(cabys.charAt(0), 10);
    const isService = !isNaN(firstDigit) && firstDigit >= 5;
    const rawUnit = (item as any).unidadMedida || (item as any).unit;
    const unidad = rawUnit || (isService ? 'Os' : 'Unid');

    if (rate > 0) {
      if (isService) totServGrav += monto; else totMercGrav += monto;
      totImp += impuesto;
      const code = tarifaCode(rate);
      desglose[code] = r5((desglose[code] || 0) + impuesto);
    } else {
      if (isService) totServExe += monto; else totMercExe += monto;
    }

    const impuestoXml = `
      <Impuesto>
        <Codigo>01</Codigo>
        <CodigoTarifaIVA>${tarifaCode(rate)}</CodigoTarifaIVA>
        <Tarifa>${(rate * 100).toFixed(2)}</Tarifa>
        <Monto>${f5(impuesto)}</Monto>
      </Impuesto>`;

    return `
    <LineaDetalle>
      <NumeroLinea>${index + 1}</NumeroLinea>
      <CodigoCABYS>${cabys}</CodigoCABYS>
      <Cantidad>${Number(item.quantity).toFixed(3)}</Cantidad>
      <UnidadMedida>${unidad}</UnidadMedida>
      <Detalle>${escapeXml(String(item.name).slice(0, 200))}</Detalle>
      <PrecioUnitario>${f5(item.price)}</PrecioUnitario>
      <MontoTotal>${f5(monto)}</MontoTotal>
      <SubTotal>${f5(monto)}</SubTotal>
      <BaseImponible>${f5(monto)}</BaseImponible>${impuestoXml}
      <ImpuestoAsumidoEmisorFabrica>0.00000</ImpuestoAsumidoEmisorFabrica>
      <ImpuestoNeto>${f5(impuesto)}</ImpuestoNeto>
      <MontoTotalLinea>${f5(monto + impuesto)}</MontoTotalLinea>
    </LineaDetalle>`;
  }).join('');

  totServGrav = r5(totServGrav); totServExe = r5(totServExe);
  totMercGrav = r5(totMercGrav); totMercExe = r5(totMercExe); totImp = r5(totImp);
  const totGravado = r5(totServGrav + totMercGrav);
  const totExento = r5(totServExe + totMercExe);
  const totVenta = r5(totGravado + totExento);
  const otrosCargos = r5(Math.max(0, Number(invoice.servicio10) || 0));
  const totComprobante = r5(totVenta + totImp + otrosCargos);

  // Obtener la configuración más reciente (localStorage tiene prioridad sobre tenant desactualizado)
  let savedHc: any = null;
  try {
    const saved = getTenantItem<any>('hacienda_config', tenant.id);
    if (saved) savedHc = saved;
  } catch {}
  const hc = { ...(tenant.haciendaConfig || {}), ...(savedHc || {}) };

  const emisorCedula = normalizeCedula(hc?.cedulaEmisor || tenant.haciendaConfig?.cedulaEmisor || tenant.cedulaJuridica || '');
  const emisorTipoId = hc?.tipoIdentificacion || tenant.haciendaConfig?.tipoIdentificacion || '02';
  const codigoActividad = normalizeActividad(savedHc?.codigoActividad || tenant.haciendaConfig?.codigoActividad || '');
  const proveedor = String(hc?.proveedorSistemas || tenant.haciendaConfig?.proveedorSistemas || emisorCedula).trim().replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 20);
  if (!proveedor) throw new Error('Falta ProveedorSistemas: configure una identificación válida en Hacienda.');

  // Ubicación del emisor (debe coincidir con ATV): provincia 1 dígito, cantón 2, distrito 2
  const provincia = String(parseInt((hc?.provincia || '1').replace(/\D/g, '') || '1', 10)).slice(0, 1);
  const canton = (hc?.canton || '01').replace(/\D/g, '').padStart(2, '0').slice(-2);
  const distrito = (hc?.distrito || '01').replace(/\D/g, '').padStart(2, '0').slice(-2);
  const otrasSenas = (hc?.otrasSenas || tenant.location || 'San José, Costa Rica').trim();

  const esCredito = (invoice.condicionVenta as string).includes('Credito');
  const condicionVenta = esCredito ? '02' : '01';

  // Medios de pago (v4.4: dentro de ResumenFactura)
  let mediosPagoXml = '';
  if (!esCredito) {
    let pagos = (invoice.pagos || []).filter(p => p.monto > 0).map(p => ({ code: medioPagoCode(p.tipo), monto: r5(p.monto) }));
    if (pagos.length === 0) {
      pagos = [{ code: medioPagoCode(invoice.medioPago || ''), monto: totComprobante }];
    }
    // Ajustar para que la suma sea exactamente el total del comprobante
    const sum = r5(pagos.reduce((s, p) => s + p.monto, 0));
    pagos[pagos.length - 1].monto = r5(pagos[pagos.length - 1].monto + (totComprobante - sum));
    pagos = pagos.slice(0, 4);
    mediosPagoXml = pagos.map(p => `
    <MedioPago>
      <TipoMedioPago>${p.code}</TipoMedioPago>${p.code === '99' ? `
      <MedioPagoOtros>Otros</MedioPagoOtros>` : ''}
      <TotalMedioPago>${f5(p.monto)}</TotalMedioPago>
    </MedioPago>`).join('');
  }

  const desgloseXml = Object.entries(desglose).map(([code, monto]) => `
    <TotalDesgloseImpuesto>
      <Codigo>01</Codigo>
      <CodigoTarifaIVA>${code}</CodigoTarifaIVA>
      <TotalMontoImpuesto>${f5(monto)}</TotalMontoImpuesto>
    </TotalDesgloseImpuesto>`).join('');

  // Actividad del receptor en la cabecera (v4.4: únicamente en Factura si el cliente lo requiere para crédito)
  const actRecCode = normalizeActividad(invoice.codigoActividadReceptor || '');
  const actRecValida = actRecCode.length === 6 && !/^0+$/.test(actRecCode);
  const actReceptorHeaderXml = (tipoDoc === 'FE' && hasReceptorId && actRecValida)
    ? `\n  <CodigoActividadReceptor>${actRecCode}</CodigoActividadReceptor>`
    : '';

  // Receptor según tipo de documento (Obligatorio en FE, opcional en TE)
  const receptorNombre = (invoice.receptor?.nombre || '').trim();
  const receptorTipo = (invoice.receptor?.tipoIdentificacion || '01-Fisica').split('-')[0];
  const receptorIdNum = normalizeReceptorIdentificacion(invoice.receptor?.identificacion || '');
  const rawEmail = (invoice.receptor?.correo || '').trim();
  const validEmail = rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : '';

  let receptorXml = '';
  if (tipoDoc === 'FE') {
    receptorXml = `
  <Receptor>
    <Nombre>${escapeXml(receptorNombre || 'Cliente Registrado')}</Nombre>
    <Identificacion>
      <Tipo>${receptorTipo}</Tipo>
      <Numero>${receptorIdNum}</Numero>
    </Identificacion>${validEmail ? `
    <CorreoElectronico>${escapeXml(validEmail)}</CorreoElectronico>` : ''}
  </Receptor>`;
  } else if (tipoDoc === 'TE' && receptorNombre.length >= 3 && receptorNombre !== 'Cliente General Contado') {
    // En TE es opcional, pero si el cliente proporcionó datos, se incluye con el formato validado
    receptorXml = `
  <Receptor>
    <Nombre>${escapeXml(receptorNombre)}</Nombre>${receptorIdNum ? `
    <Identificacion>
      <Tipo>${receptorTipo}</Tipo>
      <Numero>${receptorIdNum}</Numero>
    </Identificacion>` : ''}${validEmail ? `
    <CorreoElectronico>${escapeXml(validEmail)}</CorreoElectronico>` : ''}
  </Receptor>`;
  }

  const otrosCargosXml = otrosCargos > 0 ? `
  <OtrosCargos>
    <TipoDocumentoOC>06</TipoDocumentoOC>
    <Detalle>Impuesto de servicio 10%</Detalle>
    <PorcentajeOC>${f5(totVenta > 0 ? (otrosCargos / totVenta) * 100 : 0)}</PorcentajeOC>
    <MontoCargo>${f5(otrosCargos)}</MontoCargo>
  </OtrosCargos>` : '';

  // Teléfono oficial: mínimo 8 y máximo 20 dígitos numéricos
  const phoneDigits = (tenant.phone || '').replace(/[^0-9]/g, '');
  const telefono = phoneDigits.length >= 8 ? phoneDigits.slice(0, 20) : (phoneDigits ? phoneDigits.padEnd(8, '0') : '22222222');

  // Información de referencia en formato oficial v4.4 (<TipoDocIR>, <FechaEmisionIR>)
  let referenciaXml = '';
  if (invoice.referencia) {
    const refTipoDoc = HACIENDA_REFERENCE_DOCUMENT_TYPE_CODES[invoice.referencia.tipoDoc];
    const refDate = invoice.referencia.fechaEmision ? new Date(invoice.referencia.fechaEmision) : new Date();
    const refFechaIso = formatHaciendaDate(isNaN(refDate.getTime()) ? new Date() : refDate);
    referenciaXml = `
  <InformacionReferencia>
    <TipoDocIR>${refTipoDoc}</TipoDocIR>
    <Numero>${invoice.referencia.clave}</Numero>
    <FechaEmisionIR>${refFechaIso}</FechaEmisionIR>
    <Codigo>${invoice.referencia.codigo || '01'}</Codigo>
    <Razon>${escapeXml(invoice.referencia.razon || 'Anulación de comprobante electrónico')}</Razon>
  </InformacionReferencia>`;
  }

  const finalXml = `<?xml version="1.0" encoding="utf-8"?>
<${rootName} xmlns="https://cdn.comprobanteselectronicos.go.cr/xml-schemas/v4.4/${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Clave>${invoice.clave50Digitos}</Clave>
  <ProveedorSistemas>${proveedor}</ProveedorSistemas>
  <CodigoActividadEmisor>${codigoActividad}</CodigoActividadEmisor>${actReceptorHeaderXml}
  <NumeroConsecutivo>${invoice.consecutivo}</NumeroConsecutivo>
  <FechaEmision>${fechaEmision}</FechaEmision>
  <Emisor>
    <Nombre>${escapeXml(tenant.name)}</Nombre>
    <Identificacion>
      <Tipo>${emisorTipoId}</Tipo>
      <Numero>${emisorCedula}</Numero>
    </Identificacion>
    <NombreComercial>${escapeXml(tenant.name)}</NombreComercial>
    <Ubicacion>
      <Provincia>${provincia}</Provincia>
      <Canton>${canton}</Canton>
      <Distrito>${distrito}</Distrito>
      <OtrasSenas>${escapeXml(otrasSenas)}</OtrasSenas>
    </Ubicacion>
    <Telefono>
      <CodigoPais>506</CodigoPais>
      <NumTelefono>${telefono}</NumTelefono>
    </Telefono>
    <CorreoElectronico>${escapeXml(tenant.email)}</CorreoElectronico>
  </Emisor>${receptorXml}
  <CondicionVenta>${condicionVenta}</CondicionVenta>${esCredito ? `
  <PlazoCredito>${invoice.plazoCredito}</PlazoCredito>` : ''}
  <DetalleServicio>${linesXml}
  </DetalleServicio>${otrosCargosXml}
  <ResumenFactura>
    <CodigoTipoMoneda>
      <CodigoMoneda>${invoice.moneda}</CodigoMoneda>
      <TipoCambio>${f5(invoice.tipoCambio || 1)}</TipoCambio>
    </CodigoTipoMoneda>
    <TotalServGravados>${f5(totServGrav)}</TotalServGravados>
    <TotalServExentos>${f5(totServExe)}</TotalServExentos>
    <TotalServExonerado>0.00000</TotalServExonerado>
    <TotalServNoSujeto>0.00000</TotalServNoSujeto>
    <TotalMercanciasGravadas>${f5(totMercGrav)}</TotalMercanciasGravadas>
    <TotalMercanciasExentas>${f5(totMercExe)}</TotalMercanciasExentas>
    <TotalMercExonerada>0.00000</TotalMercExonerada>
    <TotalMercNoSujeta>0.00000</TotalMercNoSujeta>
    <TotalGravado>${f5(totGravado)}</TotalGravado>
    <TotalExento>${f5(totExento)}</TotalExento>
    <TotalExonerado>0.00000</TotalExonerado>
    <TotalNoSujeto>0.00000</TotalNoSujeto>
    <TotalVenta>${f5(totVenta)}</TotalVenta>
    <TotalDescuentos>0.00000</TotalDescuentos>
    <TotalVentaNeta>${f5(totVenta)}</TotalVentaNeta>${desgloseXml}
    <TotalImpuesto>${f5(totImp)}</TotalImpuesto>
    <TotalOtrosCargos>${f5(otrosCargos)}</TotalOtrosCargos>${mediosPagoXml}
    <TotalComprobante>${f5(totComprobante)}</TotalComprobante>
  </ResumenFactura>${referenciaXml}
</${rootName}>`;

  // Log completo en consola para auditoría visual pre-firma
  console.log('=== [HACIENDA v4.4] XML COMPLETO PARA FIRMA DIGITAL ===');
  console.log(finalXml);
  
  return finalXml;
}

/** @deprecated Mantenido por compatibilidad; ahora genera esquema v4.4. */
export const generateHaciendaXmlV43 = generateHaciendaXmlV44;

function escapeXml(unsafe: string): string {
  return String(unsafe ?? '').replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
      default: return c;
    }
  });
}

export function downloadXmlFile(xmlContent: string, filename: string) {
  const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}
