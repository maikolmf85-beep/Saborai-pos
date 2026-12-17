import type { MenuItem } from '../types';

export interface QuickModifierRecommendation {
  label: string;
  reason: string;
  priority: number;
}

const normalize = (value: string) => value
  .toLocaleLowerCase('es-CR')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const includesAny = (text: string, words: string[]) => words.some(word => text.includes(word));
const hasWord = (text: string, word: string) => new RegExp(`(?:^|[^a-z0-9])${word}(?=$|[^a-z0-9])`).test(text);

const getProductContexts = (item: MenuItem) => {
  const identity = normalize([item.name, item.category, item.subcategory || ''].join(' '));
  const details = normalize([
    item.description,
    ...(item.ingredients || []).map(ingredient => ingredient.name)
  ].join(' '));

  return {
    identity,
    details,
    station: normalize(item.station),
    beverageContext: `${identity} ${details}`.trim()
  };
};

const isDrinkProduct = (item: MenuItem) => {
  const { identity, station } = getProductContexts(item);
  return station === 'bar' || includesAny(identity, [
    'bebida', 'refresco', 'gaseosa', 'soda', 'jugo', 'batido', 'smoothie', 'coctel',
    'cocktail', 'cerveza', 'vino', 'cafe', 'espresso', 'capuccino', 'cappuccino', 'latte',
    'infusion', 'limonada', 'frozen', 'milkshake', 'frappe', 'granizado', 'daiquiri',
    'mojito', 'margarita', 'chocolate caliente', 'americano'
  ]) || hasWord(identity, 'te');
};

const SAVORY_ONLY_MODIFIER_TERMS = [
  'cebolla', 'pepinillo', 'termino rojo', 'termino medio', 'termino 3/4', 'bien cocido',
  'extra queso', 'sin crutones', 'aderezo aparte', 'guacamole', 'picante aparte', 'salsa aparte'
];
const MILK_MODIFIER_TERMS = ['leche', 'poca leche', 'sin leche'];

/**
 * Recomendaciones instantáneas y deterministas para el POS.
 * La clasificación usa el nombre/categoría del producto como identidad y deja la
 * descripción e ingredientes como señales auxiliares. Así evita cruzar opciones
 * de comida con bebidas por una palabra incidental del detalle.
 */
export function getQuickModifierRecommendations(item: MenuItem): QuickModifierRecommendation[] {
  const { identity, beverageContext, station } = getProductContexts(item);
  const recommendations: QuickModifierRecommendation[] = [];
  const add = (label: string, reason: string, priority: number) => {
    if (!recommendations.some(recommendation => recommendation.label === label)) {
      recommendations.push({ label, reason, priority });
    }
  };

  const isDrink = isDrinkProduct(item);
  const isHotDrink = isDrink && (
    includesAny(beverageContext, ['bebida caliente', 'caliente', 'hot', 'cafe', 'espresso', 'capuccino', 'cappuccino', 'latte', 'infusion', 'chocolate caliente', 'americano']) ||
    hasWord(identity, 'te')
  ) && !includesAny(beverageContext, ['frio', 'fria', 'helado', 'helada', 'cold brew', 'iced']);
  const isBlackCoffee = isHotDrink && includesAny(identity, [
    'cafe negro', 'cafe americano', 'americano', 'espresso', 'ristretto', 'lungo'
  ]);
  const isColdDrink = isDrink && !isHotDrink;

  if (isColdDrink) {
    add('Sin hielo', 'Bebida fría', 100);
    add('Poco hielo', 'Bebida fría', 95);
    add('Sin azúcar', 'Bebida fría', 90);
    add('Frozen', 'Bebida fría', 85);
  }

  if (isHotDrink) {
    add('Sin azúcar', 'Bebida caliente', 100);
    if (!isBlackCoffee) {
      add('Leche deslactosada', 'Bebida caliente', 95);
      add('Leche vegetal', 'Bebida caliente', 90);
      add('Poca leche', 'Bebida caliente', 85);
    } else {
      add('Descafeinado', 'Café negro', 90);
      add('Doble', 'Café negro', 85);
    }
    add('Extra caliente', 'Bebida caliente', 80);
  }

  // No sugerir instrucciones de comida a productos clasificados como bebidas.
  if (!isDrink) {
    const isBurger = includesAny(identity, ['hamburgues', 'burger', 'cheeseburger', 'sandwich', 'panini']);
    const isSteak = includesAny(identity, ['rib eye', 'ribeye', 'entrecot', 'filete', 'steak', 'chuleta', 'lomo', 'corte', 'tomahawk', 'picanha', 'sirloin', 'new york']);
    const isPizza = includesAny(identity, ['pizza', 'calzone']);
    const isSalad = includesAny(identity, ['ensalada', 'salad']);
    const isMexican = includesAny(identity, ['taco', 'burrito', 'quesadilla', 'nachos', 'fajita']);
    const isSeafood = includesAny(identity, ['ceviche', 'camaron', 'camarones', 'pescado', 'marisco', 'salmon', 'atun']);
    const hasSauce = includesAny(`${identity} ${beverageContext}`, ['salsa', 'aderezo', 'mayonesa', 'ketchup', 'bbq', 'chimichurri', 'guacamole']);

    if (isBurger) {
      add('Sin cebolla', 'Hamburguesa o sándwich', 100);
      add('Sin pepinillos', 'Hamburguesa o sándwich', 95);
      add('Agregar queso', 'Hamburguesa o sándwich', 90);
      add('Salsa aparte', 'Hamburguesa o sándwich', 85);
    }
    if (isSteak) {
      add('Término rojo', 'Corte de carne', 100);
      add('Término medio', 'Corte de carne', 98);
      add('Término 3/4', 'Corte de carne', 95);
      add('Bien cocido', 'Corte de carne', 90);
      add('Salsa aparte', 'Corte de carne', 80);
    }
    if (isPizza) {
      add('Sin cebolla', 'Pizza', 95);
      add('Sin aceitunas', 'Pizza', 90);
      add('Extra queso', 'Pizza', 85);
      add('Salsa aparte', 'Pizza', 80);
    }
    if (isSalad) {
      add('Aderezo aparte', 'Ensalada', 100);
      add('Sin cebolla', 'Ensalada', 90);
      add('Sin crutones', 'Ensalada', 85);
    }
    if (isMexican) {
      add('Sin cebolla', 'Platillo mexicano', 95);
      add('Picante aparte', 'Platillo mexicano', 100);
      add('Guacamole extra', 'Platillo mexicano', 85);
      add('Salsa aparte', 'Platillo mexicano', 80);
    }
    if (isSeafood) {
      add('Sin cebolla', 'Platillo de mariscos', 90);
      add('Limón aparte', 'Platillo de mariscos', 95);
      add('Picante aparte', 'Platillo de mariscos', 85);
    }
    if (hasSauce && !isBurger && !isPizza && !isSalad) {
      add('Salsa aparte', 'Platillo con salsa o aderezo', 75);
    }
  }

  // Fallback contextual: no mostramos términos de carne en bebidas o postres.
  if (recommendations.length === 0 && station === 'postres') {
    add('Sin nueces', 'Postre', 90);
    add('Sin crema', 'Postre', 85);
    add('Para llevar', 'Postre', 70);
  }

  return recommendations.sort((a, b) => b.priority - a.priority).slice(0, 5);
}

export function getConfiguredOrRecommendedModifiers(item: MenuItem): QuickModifierRecommendation[] {
  const isDrink = isDrinkProduct(item);
  const { identity, beverageContext } = getProductContexts(item);
  const isBlackCoffee = isDrink && includesAny(identity, [
    'cafe negro', 'cafe americano', 'americano', 'espresso', 'ristretto', 'lungo'
  ]) && !includesAny(beverageContext, ['frio', 'fria', 'helado', 'helada', 'cold brew', 'iced']);
  const configured = (item.modifiers || []).flatMap(modifier => modifier.choices
    .filter(choice => {
      const choiceName = normalize(choice.name);
      if (isDrink && includesAny(choiceName, SAVORY_ONLY_MODIFIER_TERMS)) return false;
      if (isBlackCoffee && includesAny(choiceName, MILK_MODIFIER_TERMS)) return false;
      return true;
    })
    .slice(0, 5)
    .map(choice => ({
      label: choice.name,
      reason: modifier.name,
      priority: 110
    })));
  const automatic = getQuickModifierRecommendations(item);
  const combined = [...configured, ...automatic];
  return combined.filter((recommendation, index, list) => list.findIndex(candidate => candidate.label === recommendation.label) === index).slice(0, 5);
}
