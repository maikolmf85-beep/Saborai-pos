import test from 'node:test';
import assert from 'node:assert/strict';
import { getNyzaIntent } from '../api/_utils/nyzaIntent.ts';
import { NYZA_PRODUCT_GUIDANCE, withNyzaProductGuidance } from '../api/_utils/nyzaProductGuidance.ts';

function normalize(text) {
  return text.toLocaleLowerCase('es-CR').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

test('las instrucciones permanentes mantienen límites de seguridad y abstención sin insertar el corpus', () => {
  const guide = normalize(NYZA_PRODUCT_GUIDANCE);
  assert.match(guide, /evidencia generica recuperada para cada consulta/);
  assert.match(guide, /si no se recupero una guia fiable/);
  assert.match(guide, /no inventes pasos/);
  assert.match(guide, /contexto de sesion.*datos temporales/);
  assert.match(guide, /no aprende automaticamente de las conversaciones/);
  assert.match(guide, /ni reentrena el modelo/);
  assert.match(guide, /no prometas pronosticos de demanda ni operacion completamente sin conexion/);
  assert.match(guide, /vista previa y requiere confirmacion explicita/);
  assert.match(guide, /por whatsapp solo puedes orientar/);
  assert.match(guide, /nunca pidas ni repitas contrasenas, pin, tokens/);
  assert.doesNotMatch(NYZA_PRODUCT_GUIDANCE, /BASE GLOBAL CURADA|product\.menu-and-import/);
});

test('la composición conserva las instrucciones del canal y agrega solo las instrucciones permanentes', () => {
  const combined = withNyzaProductGuidance('Instrucciones específicas del canal.');
  assert.equal(combined, `Instrucciones específicas del canal.\n\n${NYZA_PRODUCT_GUIDANCE}`);
});

test('las preguntas de cómo usar el POS llegan a la guía y los atajos conocidos se conservan', () => {
  assert.equal(getNyzaIntent('¿Cómo configuro el inventario?'), 'general');
  assert.equal(getNyzaIntent('Quiero aprender a usar SaborAI'), 'general');
  assert.equal(getNyzaIntent('¿Qué pasos sigo para importar el menú?'), 'general');
  assert.equal(getNyzaIntent('¿Qué insumos están bajos?'), 'stock');
  assert.equal(getNyzaIntent('¿Qué ventas hubo hoy?'), 'reports');
  assert.equal(getNyzaIntent('¿Qué reglas locales guarda Nyza?'), 'learning');
  assert.equal(getNyzaIntent('Abre la caja'), 'support');
});
