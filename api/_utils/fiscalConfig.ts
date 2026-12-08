export const ALLOWED_TAX_RATES = new Set([0, 0.01, 0.02, 0.04, 0.08, 0.13]);

export type TaxRegime = 'TRADITIONAL' | 'SIMPLIFIED';

export interface TenantFiscalSettings {
  taxRegime: TaxRegime;
  includeService10ByDefault: boolean;
  roundToInteger: boolean;
}

export interface TrustedMenuModifier {
  name: string;
  isRequired: boolean;
  multiple: boolean;
  choices: Array<{ name: string; extraPrice: number }>;
}

export interface TrustedMenuLine {
  unitPrice: number;
  selectedModifiers: Array<{ modifierName: string; choiceName: string; extraPrice: number }>;
}

export function parseTaxRegime(value: unknown): TaxRegime | null {
  return value === 'TRADITIONAL' || value === 'SIMPLIFIED' ? value : null;
}

export function parseTaxRate(value: unknown): number | null {
  const rate = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(rate) || !ALLOWED_TAX_RATES.has(rate)) return null;
  return rate;
}

export function effectiveTaxRate(rate: number, regime: TaxRegime): number {
  return regime === 'SIMPLIFIED' ? 0 : rate;
}

export function isTenantFiscalSettings(value: unknown): value is TenantFiscalSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const settings = value as Record<string, unknown>;
  return parseTaxRegime(settings.taxRegime) !== null
    && typeof settings.includeService10ByDefault === 'boolean'
    && typeof settings.roundToInteger === 'boolean';
}

export function normalizeMenuModifiers(value: unknown): TrustedMenuModifier[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) return null;
  const seenModifiers = new Set<string>();
  const result: TrustedMenuModifier[] = [];
  for (const rawModifier of value) {
    if (!rawModifier || typeof rawModifier !== 'object' || Array.isArray(rawModifier)) return null;
    const modifier = rawModifier as Record<string, unknown>;
    const name = typeof modifier.name === 'string' ? modifier.name.trim() : '';
    if (!name || name.length > 120 || seenModifiers.has(name.toLowerCase())) return null;
    if (!Array.isArray(modifier.choices) || modifier.choices.length > 100) return null;
    const seenChoices = new Set<string>();
    const choices: TrustedMenuModifier['choices'] = [];
    for (const rawChoice of modifier.choices) {
      if (!rawChoice || typeof rawChoice !== 'object' || Array.isArray(rawChoice)) return null;
      const choice = rawChoice as Record<string, unknown>;
      const choiceName = typeof choice.name === 'string' ? choice.name.trim() : '';
      const extraPrice = typeof choice.extraPrice === 'number' ? choice.extraPrice : Number(choice.extraPrice || 0);
      if (!choiceName || choiceName.length > 120 || seenChoices.has(choiceName.toLowerCase())
        || !Number.isFinite(extraPrice) || Math.abs(extraPrice) > 999999999999.99) return null;
      seenChoices.add(choiceName.toLowerCase());
      choices.push({ name: choiceName, extraPrice });
    }
    seenModifiers.add(name.toLowerCase());
    result.push({
      name,
      isRequired: modifier.isRequired === true,
      multiple: modifier.multiple === true,
      choices
    });
  }
  return result;
}

export function resolveTrustedMenuLine(
  basePrice: unknown,
  modifiers: unknown,
  selectedModifiers: unknown
): TrustedMenuLine | null {
  const price = typeof basePrice === 'number' ? basePrice : Number(basePrice);
  const trustedModifiers = normalizeMenuModifiers(modifiers);
  if (!Number.isFinite(price) || price < 0 || trustedModifiers === null) return null;
  const selections = selectedModifiers === undefined || selectedModifiers === null ? [] : selectedModifiers;
  if (!Array.isArray(selections) || selections.length > 50) return null;
  const selected: TrustedMenuLine['selectedModifiers'] = [];
  const selectedByModifier = new Map<string, Set<string>>();
  let total = price;
  for (const rawSelection of selections) {
    if (!rawSelection || typeof rawSelection !== 'object' || Array.isArray(rawSelection)) return null;
    const selection = rawSelection as Record<string, unknown>;
    const modifierName = typeof selection.modifierName === 'string' ? selection.modifierName.trim() : '';
    const choiceName = typeof selection.choiceName === 'string' ? selection.choiceName.trim() : '';
    const modifier = trustedModifiers.find(item => item.name === modifierName);
    const choice = modifier?.choices.find(item => item.name === choiceName);
    if (!modifier || !choice) return null;
    const key = modifier.name.toLowerCase();
    const choices = selectedByModifier.get(key) || new Set<string>();
    if (!modifier.multiple && choices.size > 0) return null;
    if (choices.has(choice.name.toLowerCase())) return null;
    choices.add(choice.name.toLowerCase());
    selectedByModifier.set(key, choices);
    total += choice.extraPrice;
    selected.push({ modifierName: modifier.name, choiceName: choice.name, extraPrice: choice.extraPrice });
  }
  if (trustedModifiers.some(modifier => modifier.isRequired && !selectedByModifier.has(modifier.name.toLowerCase()))) return null;
  if (!Number.isFinite(total) || total < 0 || total > 999999999999.99) return null;
  return { unitPrice: Math.round(total * 100) / 100, selectedModifiers: selected };
}
