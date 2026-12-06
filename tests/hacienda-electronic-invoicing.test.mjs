import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  calculateHaciendaTotals,
  buildInvoiceEffectOperationId,
  claimInvoiceSideEffect,
  isValidP12Pin,
  normalizeReceptorIdentificacion,
  requireValidP12Pin,
  validateHaciendaReferenceCode,
  isHaciendaReferenceDocumentType,
  normalizeHaciendaSequenceScope,
  validateReceptorIdentificacion
} from '../src/services/haciendaRules.ts';
import { canTransitionHaciendaStatus, normalizeHaciendaStatus } from '../src/services/haciendaStatus.ts';
import { generateHaciendaXmlV44 } from '../src/services/haciendaXml.ts';
import { haciendaService } from '../src/services/haciendaService.ts';

test('calcula IVA por tasa: ₡1.000 al 4% produce ₡40 de impuesto', () => {
  const totals = calculateHaciendaTotals([{ price: 1000, quantity: 1, taxRate: 0.04 }]);
  assert.equal(totals.subtotal, 1000);
  assert.equal(totals.taxTotal, 40);
  assert.equal(totals.taxByRate['0.04'], 40);
  assert.equal(totals.total, 1040);
});

test('mantiene separados los impuestos de cada tasa y no fuerza IVA 13%', () => {
  const totals = calculateHaciendaTotals([
    { price: 1000, quantity: 1, taxRate: 0.04 },
    { price: 2000, quantity: 1, taxRate: 0.13 },
    { price: 500, quantity: 1, taxRate: 0 }
  ]);
  assert.equal(totals.taxByRate['0.04'], 40);
  assert.equal(totals.taxByRate['0.13'], 260);
  assert.equal(totals.taxTotal, 300);
  assert.equal(totals.total, 3800);
});

test('genera XML V4.4 con tasa y monto de impuesto de línea coherentes con el cálculo', () => {
  const invoice = {
    clave50Digitos: '50606122600000000000000100001010000000001000000001',
    consecutivo: '00100001010000000001',
    tipoDocumento: 'TE',
    fechaEmision: '2026-12-06T17:00:00.000Z',
    condicionVenta: '01-Efectivo',
    plazoCredito: undefined,
    medioPago: 'Efectivo',
    pagos: [{ tipo: 'efectivo', monto: 1040 }],
    moneda: 'CRC',
    tipoCambio: 1,
    items: [{ id: 'fixture-1', name: 'Producto de prueba', category: 'Bebidas', price: 1000, quantity: 1, taxRate: 0.04, cabysCode: '5011150000000' }],
    subtotal: 1000,
    iva13: 0,
    iva4: 40,
    iva2: 0,
    iva1: 0,
    ivaTotal: 40,
    servicio10: 0,
    totalComprobante: 1040
  };
  const tenant = {
    id: 'synthetic-restaurant',
    name: 'Restaurante de Prueba',
    cedulaJuridica: '3101000000',
    email: 'test@example.invalid',
    phone: '22223333',
    location: 'San José',
    haciendaConfig: {
      cedulaEmisor: '3101000000',
      tipoIdentificacion: '02',
      proveedorSistemas: '3101000000',
      codigoActividad: '561001',
      provincia: '1',
      canton: '01',
      distrito: '01',
      otrasSenas: 'Dirección de prueba'
    }
  };
  const originalLog = console.log;
  console.log = () => {};
  try {
    const xml = generateHaciendaXmlV44(invoice, tenant);
    assert.match(xml, /<Tarifa>4\.00<\/Tarifa>/);
    assert.match(xml, /<Monto>40\.00000<\/Monto>/);
    assert.match(xml, /<TotalImpuesto>40\.00000<\/TotalImpuesto>/);
    assert.match(xml, /<TotalComprobante>1040\.00000<\/TotalComprobante>/);
  } finally {
    console.log = originalLog;
  }
});

test('normaliza y valida identificación jurídica alfanumérica de 10 caracteres', () => {
  assert.equal(normalizeReceptorIdentificacion(' ab-1234-x9 '), 'AB1234X9');
  assert.equal(validateReceptorIdentificacion('ab123456cD', '02'), null);
  assert.match(validateReceptorIdentificacion('ab1234', '02'), /10 caracteres/i);
  assert.equal(validateReceptorIdentificacion('123456789', '01'), null);
  assert.match(validateReceptorIdentificacion('012345678', '01'), /no iniciar con cero/i);
});

test('acepta los tipos de documento de referencia 19/20 y bloquea tipos no soportados', () => {
  assert.equal(isHaciendaReferenceDocumentType('19'), true);
  assert.equal(isHaciendaReferenceDocumentType('20'), true);
  assert.equal(isHaciendaReferenceDocumentType('03'), false);
});

test('acepta códigos de referencia V4.4 confirmados y no habilita REP sin soporte', () => {
  assert.equal(validateHaciendaReferenceCode('12'), null);
  assert.equal(validateHaciendaReferenceCode('16'), null);
  assert.match(validateHaciendaReferenceCode('17'), /exclusivo.*REP/i);
  assert.equal(validateHaciendaReferenceCode('17', true), null);
  assert.match(validateHaciendaReferenceCode('03'), /no está reconocido/i);
});

test('valida PIN .p12 de exactamente 4 o 14 dígitos y conserva el valor literal', () => {
  const shortPin = '0427';
  const longPin = '00123456789012';
  assert.equal(isValidP12Pin(shortPin), true);
  assert.equal(isValidP12Pin(longPin), true);
  assert.equal(requireValidP12Pin(shortPin), shortPin);
  assert.equal(requireValidP12Pin(longPin), longPin);
  assert.equal(isValidP12Pin(' 0427'), false);
  assert.equal(isValidP12Pin('1234567890123'), false);
  assert.equal(isValidP12Pin('12ab'), false);
});

test('aplica efectos locales una sola vez por clave y permite comprobantes distintos', () => {
  const processed = new Set();
  assert.equal(claimInvoiceSideEffect('clave-fixture-1', processed), true);
  assert.equal(claimInvoiceSideEffect('clave-fixture-1', processed), false);
  assert.equal(claimInvoiceSideEffect('clave-fixture-2', processed), true);
  assert.equal(claimInvoiceSideEffect('', processed), false);
});

test('normaliza estados de Hacienda y conserva transiciones terminales', () => {
  assert.equal(normalizeHaciendaStatus('aceptado'), 'ACCEPTED');
  assert.equal(normalizeHaciendaStatus('resultado temporal'), null);
  assert.equal(canTransitionHaciendaStatus('ACCEPTED', 'PROCESSING'), false);
  assert.equal(canTransitionHaciendaStatus('REJECTED', 'PROCESSING'), false);
  assert.equal(canTransitionHaciendaStatus('VOIDED', 'ACCEPTED'), false);
  assert.equal(canTransitionHaciendaStatus('ACCEPTED', 'VOIDED'), true);
  assert.equal(canTransitionHaciendaStatus('PROCESSING', 'ACCEPTED'), true);
});

test('valida sucursal y terminal sin descartar ni reinterpretar caracteres', () => {
  assert.deepEqual(normalizeHaciendaSequenceScope('1', '2', 'TE'), {
    branchCode: '001', terminalCode: '00002', documentType: 'TE'
  });
  assert.equal(normalizeHaciendaSequenceScope('1A', '2', 'TE'), null);
  assert.equal(normalizeHaciendaSequenceScope('1000', '2', 'TE'), null);
  assert.equal(normalizeHaciendaSequenceScope('1', '2-3', 'TE'), null);
  assert.equal(normalizeHaciendaSequenceScope('1', '123456', 'TE'), null);
});

test('los operationId offline permanecen estables por efecto y separados por tenant/clave', () => {
  const clave = '1'.repeat(50);
  const paymentId = buildInvoiceEffectOperationId('tenant-fixture-1', clave, 'PAYMENT');
  assert.equal(paymentId, buildInvoiceEffectOperationId('tenant-fixture-1', clave, 'PAYMENT'));
  assert.notEqual(paymentId, buildInvoiceEffectOperationId('tenant-fixture-1', clave, 'DEDUCT_INVENTORY'));
  assert.notEqual(paymentId, buildInvoiceEffectOperationId('tenant-fixture-2', clave, 'PAYMENT'));
  assert.throws(() => buildInvoiceEffectOperationId('', clave, 'PAYMENT'), /tenant y clave/i);
  assert.throws(() => buildInvoiceEffectOperationId('tenant-fixture-1', 'abc', 'PAYMENT'), /tenant y clave/i);
});

function makeSyntheticInvoice(overrides = {}) {
  return {
    clave50Digitos: '50606122600000000000000100001010000000001000000001',
    consecutivo: '00100001010000000001',
    tipoDocumento: 'TE',
    fechaEmision: '2026-12-06T17:00:00.000Z',
    condicionVenta: '01-Efectivo',
    medioPago: 'Efectivo',
    pagos: [{ tipo: 'efectivo', monto: 1040 }],
    moneda: 'CRC',
    tipoCambio: 1,
    items: [{ id: 'fixture-iva', name: 'Producto sintético', category: 'Bebidas', price: 1000, quantity: 1, taxRate: 0.04, cabysCode: '5011150000000' }],
    subtotal: 1000,
    iva13: 0,
    iva4: 40,
    iva2: 0,
    iva1: 0,
    ivaTotal: 40,
    servicio10: 0,
    totalComprobante: 1040,
    ...overrides
  };
}

function makeSyntheticTenant(overrides = {}) {
  return {
    id: 'tenant-fixture-xml',
    name: 'Restaurante de Prueba',
    cedulaJuridica: '3101000000',
    email: 'test@example.invalid',
    phone: '22223333',
    location: 'San José',
    haciendaConfig: {
      cedulaEmisor: '3101000000',
      tipoIdentificacion: '02',
      proveedorSistemas: '3101000000',
      codigoActividad: '561001',
      provincia: '1',
      canton: '01',
      distrito: '01',
      otrasSenas: 'Dirección de prueba'
    },
    ...overrides
  };
}

test('rechaza XML si el IVA informado no coincide con las líneas', () => {
  const invoice = makeSyntheticInvoice({ iva4: 0, ivaTotal: 0, totalComprobante: 1000 });
  const originalLog = console.log;
  console.log = () => {};
  try {
    assert.throws(
      () => generateHaciendaXmlV44(invoice, makeSyntheticTenant()),
      /IVA reportado no coincide/i
    );
  } finally {
    console.log = originalLog;
  }
});

test('XML aplica régimen simplificado solo cuando está configurado explícitamente', () => {
  const invoice = makeSyntheticInvoice({
    items: [{ id: 'fixture-simplificado', name: 'Producto de prueba', category: 'Bebidas', price: 1000, quantity: 1, taxRate: 0.13, cabysCode: '5011150000000' }],
    iva13: 0,
    ivaTotal: 0,
    totalComprobante: 1000,
    pagos: [{ tipo: 'efectivo', monto: 1000 }]
  });
  const originalLog = console.log;
  console.log = () => {};
  try {
    const xml = generateHaciendaXmlV44(invoice, makeSyntheticTenant({ taxRegime: 'SIMPLIFIED' }));
    assert.match(xml, /<Tarifa>0\.00<\/Tarifa>/);
    assert.match(xml, /<TotalImpuesto>0\.00000<\/TotalImpuesto>/);
  } finally {
    console.log = originalLog;
  }
});

test('XML de sustitución conserva el código oficial 16', () => {
  const invoice = makeSyntheticInvoice({
    referencia: {
      clave: '2'.repeat(50),
      fechaEmision: '2026-12-05T17:00:00-06:00',
      tipoDoc: 'TE',
      codigo: '16',
      razon: 'Sustitución por rechazo'
    }
  });
  const originalLog = console.log;
  console.log = () => {};
  try {
    assert.match(generateHaciendaXmlV44(invoice, makeSyntheticTenant()), /<Codigo>16<\/Codigo>/);
  } finally {
    console.log = originalLog;
  }
});

test('no reenvía una clave que ya tuvo un intento; el segundo llamado no crea otro POST', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ success: false, error: 'Rechazo sintético del servidor' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    const invoice = makeSyntheticInvoice({
      clave50Digitos: '9'.repeat(50),
      xmlContent: '<TiqueteElectronico />'
    });
    const config = {
      codigoActividad: '561001',
      atvUsername: 'fixture@example.invalid',
      atvPassword: 'not-a-real-password',
      environment: 'sandbox'
    };
    haciendaService.emitInvoice(invoice, undefined, config);
    await new Promise(resolve => setTimeout(resolve, 0));
    haciendaService.emitInvoice(invoice, undefined, config);
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.action, 'emit');
    assert.equal(requests[0].body.clave, invoice.clave50Digitos);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('la emisión marca completado solo al recibir un estado terminal', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ success: true, estado: 'ACCEPTED', mensaje: 'Aceptación sintética' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    const invoice = makeSyntheticInvoice({ clave50Digitos: '6'.repeat(50), xmlContent: '<TiqueteElectronico />' });
    const config = { codigoActividad: '561001', atvUsername: 'fixture@example.invalid', atvPassword: 'fake', environment: 'sandbox' };
    const result = await new Promise(resolve => {
      haciendaService.emitInvoice(invoice, (status, message, completed) => {
        if (completed) resolve({ status, message, completed });
      }, config);
    });
    assert.equal(result.status, 'ACEPTADO');
    assert.equal(result.completed, true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].action, 'emit');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('al agotar el sondeo notifica que sigue procesando y marca explícitamente el fin de la consulta', async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalInvoices = haciendaService.invoices;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ estado: 'procesando' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  globalThis.setTimeout = (callback) => {
    queueMicrotask(() => callback());
    return 0;
  };
  try {
    const clave = '5'.repeat(50);
    haciendaService.invoices = [...originalInvoices, makeSyntheticInvoice({ clave50Digitos: clave, estadoHacienda: 'PROCESANDO' })];
    const result = await new Promise((resolve, reject) => {
      const guard = originalSetTimeout(() => reject(new Error('El sondeo sintético no terminó')), 3000);
      haciendaService.consultInvoiceStatus(clave, (status, message, completed) => {
        if (completed) {
          originalClearTimeout(guard);
          resolve({ status, message, completed });
        }
      }, { environment: 'sandbox' });
    });
    assert.equal(requests.length, 12);
    assert.ok(requests.every(request => request.action === 'consultar-estado'));
    assert.equal(result.status, 'PROCESANDO');
    assert.equal(result.completed, true);
    assert.match(result.message, /procesando.*revise el historial/i);
  } finally {
    haciendaService.invoices = originalInvoices;
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test('si falla el XML sustitutivo después de reservar, no se envía ni se reutiliza el consecutivo', async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (body.action === 'reservar-consecutivo') {
      return new Response(JSON.stringify({ success: true, consecutivoNumber: 42 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (body.action === 'emit') {
      return new Response(JSON.stringify({ success: false, error: 'Rechazo sintético del servidor' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw new Error(`Acción inesperada en fixture: ${body.action}`);
  };
  try {
    const clave = '4'.repeat(50);
    const original = makeSyntheticInvoice({
      clave50Digitos: clave,
      ivaTotal: 999,
      emisor: {
        nombre: 'Restaurante Sintético',
        cedulaJuridica: '3101000000',
        nombreComercial: 'Restaurante Sintético',
        correo: 'test@example.invalid',
        sucursal: '001',
        terminal: '00001'
      },
      xmlContent: '<TiqueteElectronico />'
    });
    const config = {
      codigoActividad: '561001',
      atvUsername: 'fixture@example.invalid',
      atvPassword: 'fake',
      environment: 'sandbox',
      sucursal: '001',
      terminal: '00001'
    };
    haciendaService.emitInvoice(original, undefined, config);
    await new Promise(resolve => originalSetTimeout(resolve, 0));
    assert.equal(haciendaService.getInvoices().find(invoice => invoice.clave50Digitos === clave)?.estadoHacienda, 'RECHAZADO');

    const tenant = makeSyntheticTenant({ haciendaConfig: { ...makeSyntheticTenant().haciendaConfig, ...config } });
    const callbackResults = [];
    const replacement = await haciendaService.replaceRejectedInvoice(clave, (status, message, completed) => {
      callbackResults.push({ status, message, completed });
    }, tenant);

    assert.equal(replacement, null);
    assert.deepEqual(requests.map(request => request.action), ['emit', 'reservar-consecutivo']);
    assert.equal(callbackResults.length, 1);
    assert.equal(callbackResults[0].status, 'RECHAZADO');
    assert.equal(callbackResults[0].completed, true);
    assert.match(callbackResults[0].message, /No se envió a Hacienda/);
    assert.match(callbackResults[0].message, /consecutivo .* quedó consumido/);
    assert.equal(haciendaService.getInvoices().find(invoice => invoice.clave50Digitos === clave)?.sustituidoPorClave, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('la UI muestra IVA por tasa, conserva el bloqueo hasta completar y protege el cast histórico', () => {
  const quickPayment = readFileSync(new URL('../src/components/QuickPaymentModal.tsx', import.meta.url), 'utf8');
  const historyModal = readFileSync(new URL('../src/components/HaciendaHistoryModal.tsx', import.meta.url), 'utf8');
  const billing = readFileSync(new URL('../src/components/BillingHacienda.tsx', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../supabase/migrations/20261206100000_hacienda_consecutive_allocator.pending.sql', import.meta.url), 'utf8');
  assert.match(quickPayment, /Object\.entries\(calculatedTaxes\.taxByRate\)/);
  assert.match(quickPayment, /IVA TOTAL:/);
  assert.match(quickPayment, /IVA por tasa \+ 10% servicio/);
  assert.doesNotMatch(quickPayment, /IVA 13%:/);
  assert.match(historyModal, /calculateHaciendaTotals\(invoiceToPrint\.items/);
  assert.match(historyModal, /taxByRate/);
  assert.match(historyModal, /IVA TOTAL:/);
  assert.doesNotMatch(historyModal, /I\.V\.A: ₡\{invoiceToPrint\.iva13/);
  assert.match(historyModal, /referencia oficial código 16/);
  assert.match(billing, /status, detail, completed/);
  assert.match(billing, /completed \|\| status === 'ACEPTADO'/);
  assert.match(billing, /hacienda_retry_pending/);
  assert.match(billing, /Hacienda sigue procesando/);
  assert.match(migration, /case\s+when substring\(i\.consecutivo from 11 for 10\)[\s\S]*?then substring\(i\.consecutivo from 11 for 10\)::bigint/i);
});
