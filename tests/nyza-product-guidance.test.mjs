import test from 'node:test';
import assert from 'node:assert/strict';
import { getNyzaIntent } from '../api/_utils/nyzaIntent.ts';
import { NYZA_PRODUCT_GUIDANCE, withNyzaProductGuidance } from '../api/_utils/nyzaProductGuidance.ts';

function normalize(text) {
  return text.toLocaleLowerCase('es-CR').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

test('la guía compartida cubre funciones reales de SaborAI y fija límites de seguridad', () => {
  const guide = normalize(NYZA_PRODUCT_GUIDANCE);
  for (const topic of [
    'menu y precios', 'imagenes o pdf', 'revision humana', 'salones', 'mesas', 'comandas', 'kds',
    'reservas', 'turnos', 'cajas', 'reportes z', 'roles', 'pin', 'recetas', 'inventario', 'hacienda'
  ]) {
    assert.ok(guide.includes(normalize(topic)), `Falta cobertura para: ${topic}`);
  }
  assert.match(guide, /no aprende automaticamente de las conversaciones/);
  assert.match(guide, /ni reentrena el modelo/);
  assert.match(guide, /no prometas pronosticos de demanda ni operacion completamente sin conexion/);
  assert.match(guide, /vista previa y requiere confirmacion explicita/);
  assert.match(guide, /por whatsapp solo puedes orientar/);
  assert.match(guide, /nunca pidas ni repitas contrasenas, pin, tokens/);
});

test('la composición conserva las instrucciones del canal y agrega la guía común', () => {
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
