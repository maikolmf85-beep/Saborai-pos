import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const darkSelector = ".pos-theme-root[data-pos-theme='dark']";
const darkRootMatch = css.match(/\.pos-theme-root\[data-pos-theme='dark'\]\s*\{([^}]*)\}/s);
assert.ok(darkRootMatch, 'Debe existir el bloque de variables exclusivo del tema oscuro');

function readVariable(block, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`--${escapedName}:\\s*(#[0-9a-f]{6})\\s*;`, 'i'));
  assert.ok(match, `Falta la variable CSS --${name}`);
  return match[1];
}

function luminance(hex) {
  const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
  const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(first, second) {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function splitTopLevelSelectors(selectorText) {
  const selectors = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selectorText.length; index += 1) {
    const character = selectorText[index];
    if (character === '(' || character === '[') depth += 1;
    if (character === ')' || character === ']') depth -= 1;
    if (character === ',' && depth === 0) {
      selectors.push(selectorText.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(selectorText.slice(start).trim());
  return selectors.filter(Boolean);
}

test('el bloque añadido de foco y controles se limita al selector dark', () => {
  const start = css.indexOf('/* Dark-theme-only contrast and interaction states. */');
  const end = css.indexOf('/* Compatibility layer for the existing Tailwind surfaces, scoped to the POS only. */');
  assert.ok(start >= 0 && end > start, 'Debe estar delimitado el bloque de mejoras del tema oscuro');
  const enhancementBlock = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...enhancementBlock.matchAll(/([^{}]+)\{[^{}]*\}/gs)];
  assert.ok(rules.length >= 4, 'Debe incluir estilos para formularios, foco y controles deshabilitados');
  for (const [, selectorText] of rules) {
    for (const selector of splitTopLevelSelectors(selectorText)) {
      assert.ok(selector.startsWith(darkSelector), `El selector debe quedar dentro de dark: ${selector}`);
    }
  }
  assert.match(enhancementBlock, /:focus-visible/);
  assert.match(enhancementBlock, /:disabled/);
  assert.match(enhancementBlock, /aria-disabled/);
  assert.match(enhancementBlock, /opacity:\s*1\s*!important/);
});

test('la paleta dark es azul marino con acentos y foco azules', () => {
  const dark = darkRootMatch[1];
  assert.equal(readVariable(dark, 'pos-canvas'), '#0b1220');
  assert.equal(readVariable(dark, 'pos-surface'), '#111b2e');
  assert.equal(readVariable(dark, 'pos-brand-text'), '#9ec5ff');
  assert.equal(readVariable(dark, 'pos-brand-border'), '#6d8fb8');
  assert.equal(readVariable(dark, 'pos-focus-ring'), '#a9d2ff');
  assert.equal(readVariable(dark, 'pos-info-bg'), '#132e49');

  const actionFill = readVariable(dark, 'pos-accent-fill');
  const hoverFill = readVariable(dark, 'pos-accent-fill-hover');
  assert.ok(contrastRatio('#f4f8ff', actionFill) >= 4.5, 'El texto de acciones azules debe conservar contraste AA');
  assert.ok(contrastRatio('#f4f8ff', hoverFill) >= 4.5, 'El texto de acciones azules en hover debe conservar contraste AA');
});

test('los textos del tema oscuro mantienen contraste WCAG AA sobre sus superficies', () => {
  const dark = darkRootMatch[1];
  const canvas = readVariable(dark, 'pos-canvas');
  const surface = readVariable(dark, 'pos-surface');
  const mutedSurface = readVariable(dark, 'pos-surface-muted');
  const raisedSurface = readVariable(dark, 'pos-surface-raised');
  const brandSurface = readVariable(dark, 'pos-surface-brand-soft');
  const primary = readVariable(dark, 'pos-text-primary');
  const secondary = readVariable(dark, 'pos-text-secondary');
  const mutedText = readVariable(dark, 'pos-text-muted');

  for (const background of [canvas, surface, mutedSurface, raisedSurface, brandSurface]) {
    assert.ok(contrastRatio(primary, background) >= 7, `Texto primario insuficiente sobre ${background}`);
    assert.ok(contrastRatio(secondary, background) >= 4.5, `Texto secundario insuficiente sobre ${background}`);
    assert.ok(contrastRatio(mutedText, background) >= 4.5, `Texto auxiliar insuficiente sobre ${background}`);
  }
});

test('los controles deshabilitados y los indicadores de foco siguen siendo perceptibles', () => {
  const dark = darkRootMatch[1];
  const disabledBg = readVariable(dark, 'pos-disabled-bg');
  const disabledText = readVariable(dark, 'pos-disabled-text');
  const disabledBorder = readVariable(dark, 'pos-disabled-border');
  const focus = readVariable(dark, 'pos-focus-ring');
  const canvas = readVariable(dark, 'pos-canvas');
  const surface = readVariable(dark, 'pos-surface');

  assert.ok(contrastRatio(disabledText, disabledBg) >= 4.5, 'El texto deshabilitado debe conservar contraste AA');
  assert.ok(contrastRatio(disabledBorder, disabledBg) >= 3, 'El borde deshabilitado debe separar el control de su fondo');
  assert.ok(contrastRatio(focus, disabledBg) >= 3, 'El foco debe resaltar sobre el fondo deshabilitado');
  assert.ok(contrastRatio(focus, canvas) >= 3, 'El foco debe contrastar sobre el lienzo');
  assert.ok(contrastRatio(focus, surface) >= 3, 'El foco debe contrastar sobre las superficies');
});

test('los bordes generales separan las superficies oscuras con contraste perceptible', () => {
  const dark = darkRootMatch[1];
  const normalBorder = readVariable(dark, 'pos-border');
  const strongBorder = readVariable(dark, 'pos-border-strong');
  const brandBorder = readVariable(dark, 'pos-brand-border');
  const surfaces = [
    readVariable(dark, 'pos-canvas'),
    readVariable(dark, 'pos-surface'),
    readVariable(dark, 'pos-surface-muted'),
    readVariable(dark, 'pos-surface-raised'),
  ];

  for (const background of surfaces) {
    assert.ok(contrastRatio(normalBorder, background) >= 3, `El borde normal debe contrastar 3:1 sobre ${background}`);
    assert.ok(contrastRatio(strongBorder, background) >= 3, `El borde fuerte debe contrastar 3:1 sobre ${background}`);
    assert.ok(contrastRatio(brandBorder, background) >= 3, `El borde de acento debe contrastar 3:1 sobre ${background}`);
  }
});

test('los bordes de estados semánticos conservan una separación visible', () => {
  const dark = darkRootMatch[1];
  for (const status of ['success', 'warning', 'danger', 'info', 'violet']) {
    const background = readVariable(dark, `pos-${status}-bg`);
    const border = readVariable(dark, `pos-${status}-border`);
    const text = readVariable(dark, `pos-${status}-text`);
    assert.ok(contrastRatio(border, background) >= 3, `El borde ${status} debe contrastar al menos 3:1`);
    assert.ok(contrastRatio(text, background) >= 4.5, `El texto ${status} debe conservar contraste AA`);
  }
});

test('los tokens base del tema claro no cambian', () => {
  const lightRootMatch = css.match(/\.pos-theme-root\s*\{([^}]*)\}/s);
  assert.ok(lightRootMatch, 'Debe existir el bloque base del POS');
  assert.equal(readVariable(lightRootMatch[1], 'pos-canvas'), '#fafaf9');
  assert.equal(readVariable(lightRootMatch[1], 'pos-surface'), '#ffffff');
  assert.equal(readVariable(lightRootMatch[1], 'pos-text-primary'), '#1c1917');
  assert.equal(readVariable(lightRootMatch[1], 'pos-border'), '#e7e5e4');
});
