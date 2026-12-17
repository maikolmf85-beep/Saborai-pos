import assert from 'node:assert/strict';
import test from 'node:test';
import type { MenuItem } from '../src/types/index.ts';
import { getConfiguredOrRecommendedModifiers, getQuickModifierRecommendations } from '../src/services/modifierRecommendationService.ts';

const makeItem = (overrides: Partial<MenuItem> = {}): MenuItem => ({
  id: 'item-1',
  name: 'Capuccino',
  description: '',
  price: 1800,
  category: 'Bebidas calientes',
  station: 'Bar',
  cabysCode: '',
  taxRate: 0.13,
  available: true,
  imageIcon: '',
  ingredients: [],
  ...overrides
});

test('sugiere opciones de leche y temperatura para una bebida caliente', () => {
  const labels = getQuickModifierRecommendations(makeItem()).map(suggestion => suggestion.label);

  assert.ok(labels.includes('Leche deslactosada'));
  assert.ok(labels.includes('Leche vegetal'));
  assert.ok(labels.includes('Poca leche'));
  assert.ok(labels.includes('Extra caliente'));
  assert.ok(!labels.includes('Sin cebolla'));
});

test('café negro no recibe opciones de comida ni modificadores de leche', () => {
  const coffee = makeItem({
    name: 'Café negro',
    category: 'Cafés',
    modifiers: [{
      id: 'custom',
      name: 'Adicionales',
      isRequired: false,
      multiple: true,
      choices: [
        { name: 'Sin cebolla' },
        { name: 'Leche deslactosada' },
        { name: 'Doble' }
      ]
    }]
  });
  const labels = getConfiguredOrRecommendedModifiers(coffee).map(suggestion => suggestion.label);

  assert.ok(!labels.includes('Sin cebolla'));
  assert.ok(!labels.includes('Leche deslactosada'));
  assert.ok(labels.includes('Doble'));
});

test('un café frío recibe opciones frías, no sugerencias de bebida caliente', () => {
  const labels = getQuickModifierRecommendations(makeItem({ name: 'Café frío', category: 'Bebidas frías' }))
    .map(suggestion => suggestion.label);

  assert.ok(labels.includes('Sin hielo'));
  assert.ok(!labels.includes('Leche deslactosada'));
  assert.ok(!labels.includes('Extra caliente'));
});

test('un producto salado conserva sus sugerencias relevantes aunque su descripción mencione café', () => {
  const labels = getQuickModifierRecommendations(makeItem({
    name: 'Hamburguesa de la casa',
    category: 'Hamburguesas',
    station: 'Cocina',
    description: 'Incluye papas y una taza de café negro.'
  })).map(suggestion => suggestion.label);

  assert.ok(labels.includes('Sin cebolla'));
  assert.ok(!labels.includes('Leche deslactosada'));
});
