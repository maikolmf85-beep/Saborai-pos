import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import {
  NYZA_GLOBAL_PRODUCT_KNOWLEDGE,
  NYZA_GLOBAL_PRODUCT_KNOWLEDGE_MAX_RESULTS,
  NYZA_GLOBAL_PRODUCT_KNOWLEDGE_THRESHOLD,
  NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION,
  renderNyzaGlobalProductKnowledge,
  renderNyzaRetrievedProductKnowledge,
  retrieveNyzaGlobalProductKnowledge
} from '../api/_utils/nyzaGlobalProductKnowledge.ts';
import { withNyzaProductGuidance } from '../api/_utils/nyzaProductGuidance.ts';
import { buildNyzaContextMessages, buildNyzaOpenAIRequest } from '../api/_utils/nyzaOpenAI.ts';

const globalKnowledgeText = renderNyzaGlobalProductKnowledge();

async function readProjectFile(relativePath) {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('el corpus tiene versión, fragmentos identificables y cubre las funciones genéricas aprobadas', () => {
  assert.match(NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(NYZA_GLOBAL_PRODUCT_KNOWLEDGE.version, NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION);
  assert.match(globalKnowledgeText, /BASE GLOBAL CURADA.*v1\.0\.0/);

  const expected = [
    ['product.menu-and-import', 'Menú y precios'],
    ['product.salon-and-tables', 'Salones, plano y mesas'],
    ['product.orders-and-kds', 'Órdenes, comandas y cocina/KDS'],
    ['product.reservations', 'Reservas'],
    ['product.cash-shifts-and-z-reports', 'Caja, turnos y reportes Z'],
    ['product.staff-and-access', 'Personal y acceso'],
    ['product.recipes-and-basic-inventory', 'Recetas e inventario básico'],
    ['product.hacienda-configuration', 'Hacienda']
  ];
  assert.deepEqual(NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules.map(({ id, topic }) => [id, topic]), expected);
  assert.equal(new Set(NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules.map(module => module.id)).size, expected.length);
  for (const module of NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules) {
    assert.equal(module.version, NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION);
    assert.ok(module.text.trim().length > 0);
    assert.ok(module.source.files.length > 0);
    assert.ok(module.source.locator.trim().length > 0);
  }
  assert.match(globalKnowledgeText, /importación asistida.*imágenes o PDF.*borrador.*revisión humana.*incorporarlo/i);
  assert.match(globalKnowledgeText, /ni pronosticar demanda/i);
  assert.match(globalKnowledgeText, /no prometas pronósticos de demanda ni operación completamente sin conexión/i);
  assert.match(globalKnowledgeText, /no se entren[aá] ni se actualiza automáticamente/i);
  assert.match(globalKnowledgeText, /cambios revisados en código y un incremento de versión/i);
});

test('las fuentes internas de cada fragmento existen y permiten verificar la afirmación', async () => {
  for (const module of NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules) {
    for (const path of module.source.files) {
      await access(new URL(`../${path}`, import.meta.url));
    }
  }
});

test('la base curada es inmutable, genérica y no depende de datos de restaurante ni de servicios externos', async () => {
  assert.equal(Object.isFrozen(NYZA_GLOBAL_PRODUCT_KNOWLEDGE), true);
  assert.equal(Object.isFrozen(NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules), true);
  assert.equal(Object.isFrozen(NYZA_GLOBAL_PRODUCT_KNOWLEDGE.guardrails), true);
  for (const module of NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules) {
    assert.equal(Object.isFrozen(module), true);
    assert.equal(Object.isFrozen(module.source), true);
    assert.equal(Object.isFrozen(module.source.files), true);
    assert.equal(Object.isFrozen(module.keywords), true);
  }

  const serialized = JSON.stringify(NYZA_GLOBAL_PRODUCT_KNOWLEDGE);
  for (const dynamicField of [
    'tenantId', 'restaurantId', 'menuItems', 'employeeName', 'customerName',
    'salesTotal', 'inventoryItems', 'chatHistory', 'conversationId'
  ]) {
    assert.equal(serialized.includes(dynamicField), false, `No debe incluir ${dynamicField}`);
  }
  for (const syntheticMarker of [
    'Restaurante-Prueba-77', 'menu-secreto-demo', 'empleado-demo@example.test', 'cliente-demo@example.test', 'venta-demo-₡999'
  ]) {
    assert.equal(globalKnowledgeText.includes(syntheticMarker), false, `No debe contener ${syntheticMarker}`);
  }

  const moduleSource = await readProjectFile('../api/_utils/nyzaGlobalProductKnowledge.ts');
  assert.doesNotMatch(moduleSource, /@supabase\/supabase-js|nyzaLearningService|localStorage|sessionStorage|telemetryBuffer/i);
  assert.doesNotMatch(moduleSource, /\bfetch\s*\(|\bconsole\.(?:log|info|warn|error)\s*\(/);
});

test('el recuperador normaliza tildes y aplica solo equivalencias léxicas aprobadas', () => {
  const accented = retrieveNyzaGlobalProductKnowledge('¿Cómo configuro el inventario?');
  const unaccented = retrieveNyzaGlobalProductKnowledge('Como configuro el inventario');
  assert.equal(accented[0]?.chunk.id, 'product.recipes-and-basic-inventory');
  assert.deepEqual(accented.map(match => match.chunk.id), unaccented.map(match => match.chunk.id));

  const menu = retrieveNyzaGlobalProductKnowledge('¿Cómo subir una carta desde PDF?');
  assert.equal(menu[0]?.chunk.id, 'product.menu-and-import');
  assert.ok(menu[0].matchedTerms.includes('menu'));
  assert.ok(menu[0].matchedTerms.includes('importacion'));

  const tables = retrieveNyzaGlobalProductKnowledge('plano de las mesas');
  assert.equal(tables[0]?.chunk.id, 'product.salon-and-tables');

  assert.equal(retrieveNyzaGlobalProductKnowledge('¿Cómo abro un turno?')[0]?.chunk.id, 'product.cash-shifts-and-z-reports');
  assert.equal(retrieveNyzaGlobalProductKnowledge('¿Cómo cambio los precios?')[0]?.chunk.id, 'product.menu-and-import');
  assert.ok(retrieveNyzaGlobalProductKnowledge('¿Cómo veo el estado de una reserva?').some(match => match.chunk.id === 'product.reservations'));
});

test('el recuperador devuelve hasta tres fragmentos sobre umbral y se abstiene sin evidencia fiable', () => {
  const relevant = retrieveNyzaGlobalProductKnowledge('¿Cómo importar carta PDF y revisar precios?');
  assert.ok(relevant.length > 0);
  assert.ok(relevant.length <= NYZA_GLOBAL_PRODUCT_KNOWLEDGE_MAX_RESULTS);
  assert.ok(relevant.every(match => match.score >= NYZA_GLOBAL_PRODUCT_KNOWLEDGE_THRESHOLD));
  assert.equal(relevant[0].chunk.id, 'product.menu-and-import');
  assert.match(renderNyzaRetrievedProductKnowledge(relevant), /\[product\.menu-and-import\].*Menú y precios/s);
  assert.match(renderNyzaRetrievedProductKnowledge(relevant), /Fuente verificable: src\/components\/MenuEditor\.tsx/);

  assert.deepEqual(retrieveNyzaGlobalProductKnowledge(''), []);
  assert.deepEqual(retrieveNyzaGlobalProductKnowledge('¿Cuál es la receta secreta del cliente para hoy?'), []);
  assert.equal(renderNyzaRetrievedProductKnowledge([]), '');
});

test('la evidencia RAG y el contexto de sesión viajan separados de instructions y del corpus', async () => {
  const evidence = renderNyzaRetrievedProductKnowledge(retrieveNyzaGlobalProductKnowledge('caja y cierre Z'));
  const sessionContext = 'Contexto efímero sintético: tenant A, menú A y ventas A.';
  const instructions = withNyzaProductGuidance('Instrucciones específicas del canal.');
  const request = buildNyzaOpenAIRequest(instructions, [], '¿Cómo cierro la caja?', {
    knowledgeContext: evidence,
    sessionContext
  });

  assert.equal(request.instructions, instructions);
  assert.equal(request.instructions.includes(evidence), false);
  assert.equal(request.instructions.includes(sessionContext), false);
  assert.equal(request.input[0].role, 'developer');
  assert.match(request.input[0].content[0].text, /EVIDENCIA RAG CURADA/);
  assert.match(request.input[0].content[0].text, /product\.cash-shifts-and-z-reports/);
  assert.equal(request.input[1].role, 'developer');
  assert.match(request.input[1].content[0].text, /CONTEXTO DE SESIÓN/);
  assert.match(request.input[1].content[0].text, /tenant A/);
  assert.equal(request.input[2].role, 'user');

  const messages = buildNyzaContextMessages({ knowledgeContext: evidence, sessionContext });
  assert.equal(messages.length, 2);
  assert.notEqual(messages[0].content[0].text, messages[1].content[0].text);
  assert.equal(withNyzaProductGuidance('Instrucciones específicas del canal.'), instructions);
  assert.doesNotMatch(instructions, /BASE GLOBAL CURADA|product\.menu-and-import/);

  const posSource = await readProjectFile('../api/ai/chat.ts');
  const whatsappSource = await readProjectFile('../api/whatsapp/webhook.ts');
  for (const source of [posSource, whatsappSource]) {
    assert.match(source, /retrieveNyzaGlobalProductKnowledge\(/);
    assert.match(source, /renderNyzaRetrievedProductKnowledge\(/);
  }
  assert.match(posSource, /sessionContext/);
  assert.match(posSource, /buildNyzaOpenAIRequest\(/);
  assert.match(whatsappSource, /buildNyzaContextMessages\(/);
  assert.match(whatsappSource, /No afirmes que ejecutaste cambios dentro del POS/);
});
