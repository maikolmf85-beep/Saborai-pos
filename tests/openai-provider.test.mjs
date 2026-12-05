import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIConfigurationError,
  DEFAULT_OPENAI_MODEL,
  OPENAI_RESPONSES_URL,
  extractFunctionCalls,
  extractResponseText,
  getOpenAIConfig,
  requestOpenAIResponse
} from '../api/_utils/openaiResponses.ts';
import {
  buildMenuExtractionPayload,
  normalizeMenuOutput,
  normalizeMenuUpload
} from '../api/_utils/menuOpenAI.ts';
import { NYZA_OPENAI_TOOLS, mapNyzaFunctionCallToAction } from '../api/_utils/nyzaOpenAI.ts';

const fakeConfig = { model: 'gpt-6-luna', apiKey: 'test-key-only' };

function fakeResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

test('selecciona OpenAI por defecto y deja el modelo configurable', () => {
  assert.equal(DEFAULT_OPENAI_MODEL, 'gpt-6-luna');
  assert.deepEqual(getOpenAIConfig({ OPENAI_API_KEY: 'server-test-key' }), {
    provider: 'openai', model: 'gpt-6-luna', apiKey: 'server-test-key'
  });
  assert.equal(getOpenAIConfig({ AI_PROVIDER: 'openai', OPENAI_MODEL: 'gpt-6-luna-test', OPENAI_API_KEY: 'server-test-key' }).model, 'gpt-6-luna-test');
});

test('falla con mensaje claro si falta OPENAI_API_KEY y no intenta Gemini ni llama fetch', async () => {
  assert.throws(() => getOpenAIConfig({ AI_PROVIDER: 'openai' }), AIConfigurationError);
  let called = false;
  await assert.rejects(
    requestOpenAIResponse({ model: 'gpt-6-luna', apiKey: '' }, {}, async () => { called = true; throw new Error('unexpected'); }),
    /OPENAI_API_KEY/
  );
  assert.equal(called, false);
});

test('no hace fallback silencioso al seleccionar un provider distinto de OpenAI', () => {
  assert.throws(() => getOpenAIConfig({ AI_PROVIDER: 'gemini', OPENAI_API_KEY: 'server-test-key', GEMINI_API_KEY: 'must-not-be-used' }), /AI_PROVIDER=openai/);
});

test('envía la clave solo como bearer y envía store:false mediante el fetch mock', async () => {
  let captured;
  const response = await requestOpenAIResponse(fakeConfig, { input: 'mensaje sintético' }, async (url, options) => {
    captured = { url, options, payload: JSON.parse(options.body) };
    return fakeResponse({ id: 'resp_test', output_text: 'Respuesta sintética' });
  });
  assert.equal(captured.url, OPENAI_RESPONSES_URL);
  assert.equal(captured.options.headers.Authorization, 'Bearer test-key-only');
  assert.equal(captured.payload.model, 'gpt-6-luna');
  assert.equal(captured.payload.store, false);
  assert.equal(JSON.stringify(captured.payload).includes('test-key-only'), false);
  assert.equal(extractResponseText(response), 'Respuesta sintética');
});

test('no filtra el cuerpo de error de OpenAI ni errores de red al cliente', async () => {
  await assert.rejects(
    requestOpenAIResponse(fakeConfig, {}, async () => fakeResponse({ error: { code: 'invalid_api_key', message: 'test-key-only leaked' } }, 401)),
    error => error.status === 401 && !error.message.includes('test-key-only')
  );
  await assert.rejects(
    requestOpenAIResponse(fakeConfig, {}, async () => { throw new Error('test-key-only network detail'); }),
    error => !error.message.includes('test-key-only')
  );
});

test('extrae texto y function calls de la estructura Responses sin ejecutar herramientas', () => {
  const response = {
    output: [
      { type: 'message', content: [{ type: 'output_text', text: 'Voy a proponerlo.' }] },
      { type: 'function_call', call_id: 'call_test', name: 'navigateTo', arguments: '{"view":"tables"}' }
    ]
  };
  assert.equal(extractResponseText(response), 'Voy a proponerlo.');
  assert.deepEqual(extractFunctionCalls(response), [{ name: 'navigateTo', arguments: '{"view":"tables"}', callId: 'call_test' }]);
});

test('mapea solo propuestas de Nyza conocidas y rechaza llamadas malformadas o no permitidas', () => {
  assert.deepEqual(mapNyzaFunctionCallToAction({ name: 'createTable', arguments: '{"salonName":"Terraza","tableNumber":4}' }), {
    type: 'CREATE_TABLE', params: { salonName: 'Terraza', tableNumber: 4 }
  });
  assert.deepEqual(mapNyzaFunctionCallToAction({ name: 'navigateTo', arguments: { view: 'tables' } }), {
    type: 'NAVIGATE_TO', params: { view: 'tables' }
  });
  assert.deepEqual(mapNyzaFunctionCallToAction({ name: 'openCashRegister', arguments: '{}' }), {
    type: 'OPEN_CASH_REGISTER', params: {}
  });
  assert.equal(mapNyzaFunctionCallToAction({ name: 'tool_flush_contingency_queue', arguments: '{}' }), null);
  assert.equal(mapNyzaFunctionCallToAction({ name: 'createTable', arguments: '{' }), null);
  assert.ok(NYZA_OPENAI_TOOLS.every(tool => tool.type === 'function' && tool.strict === true && tool.parameters.additionalProperties === false));
});

test('prepara imágenes como input_image y PDF como input_file con JSON Schema estricto', () => {
  const image = normalizeMenuUpload({ fileBase64: 'data:image/png;base64,aGVsbG8=', mimeType: 'image/png' });
  const imagePayload = buildMenuExtractionPayload(image);
  const imageContent = imagePayload.input[0].content;
  assert.equal(imageContent[0].type, 'input_image');
  assert.equal(imageContent[0].image_url, 'data:image/png;base64,aGVsbG8=');
  assert.equal(imagePayload.text.format.type, 'json_schema');
  assert.equal(imagePayload.text.format.strict, true);

  const pdf = normalizeMenuUpload({ fileBase64: 'data:application/pdf;base64,aGVsbG8=', fileName: 'Carta.pdf' });
  const pdfPayload = buildMenuExtractionPayload(pdf);
  const pdfContent = pdfPayload.input[0].content;
  assert.equal(pdfContent[0].type, 'input_file');
  assert.equal(pdfContent[0].filename, 'Carta.pdf');
  assert.equal(pdfContent[0].file_data, 'data:application/pdf;base64,aGVsbG8=');
});

test('rechaza MIME y Base64 no admitidos, normaliza salida y descarta CABYS no verificable', () => {
  assert.throws(() => normalizeMenuUpload({ fileBase64: 'data:text/plain;base64,aGVsbG8=' }), /Formato no soportado/);
  assert.throws(() => normalizeMenuUpload({ fileBase64: '%%%=' }), /codificación válida/);
  assert.throws(() => normalizeMenuUpload({ fileBase64: `data:application/pdf;base64,${'A'.repeat(4_300_004)}` }), /límite seguro de carga/);
  const menu = normalizeMenuOutput({ categorias: [{ nombre_categoria: 'Bebidas', productos: [
    { nombre: 'Fresco', descripcion: null, precio: null, tipo_producto: 'bebida_no_alcoholica', cabys: '123' },
    { nombre: 'Agua', descripcion: 'Botella', precio: 900, tipo_producto: 'otro', cabys: '1234567890123' },
    { nombre: '  ', precio: 1 }
  ] }] });
  assert.deepEqual(menu, { categorias: [{ nombre_categoria: 'Bebidas', productos: [
    { nombre: 'Fresco', descripcion: '', precio: null, tipo_producto: 'bebida_no_alcoholica' },
    { nombre: 'Agua', descripcion: 'Botella', precio: 900, cabys: '1234567890123' }
  ] }] });
});
