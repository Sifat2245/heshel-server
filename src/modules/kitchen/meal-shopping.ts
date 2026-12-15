import { createHash } from 'node:crypto';

type IngredientSource = {
  id: string;
  revision: string;
  label: string;
  factor: number;
  ingredients: string[];
};

const units: Record<string, [string, number]> = {
  g: ['g', 1], gram: ['g', 1], grams: ['g', 1], গ্রাম: ['g', 1],
  kg: ['g', 1000], kilogram: ['g', 1000], kilograms: ['g', 1000], কেজি: ['g', 1000],
  ml: ['ml', 1], milliliter: ['ml', 1], milliliters: ['ml', 1], মিলি: ['ml', 1],
  l: ['ml', 1000], litre: ['ml', 1000], liter: ['ml', 1000], লিটার: ['ml', 1000],
  cup: ['cup', 1], cups: ['cup', 1], কাপ: ['cup', 1],
  tsp: ['tsp', 1], teaspoon: ['tsp', 1], teaspoons: ['tsp', 1], 'চা চামচ': ['tsp', 1],
  tbsp: ['tbsp', 1], tablespoon: ['tbsp', 1], tablespoons: ['tbsp', 1], 'টেবিল চামচ': ['tbsp', 1],
  piece: ['pc', 1], pieces: ['pc', 1], pc: ['pc', 1], pcs: ['pc', 1], টি: ['pc', 1], টা: ['pc', 1],
};
const unitWords = Object.keys(units).sort((a, b) => b.length - a.length).join('|');
const quantityPattern = new RegExp(
  '^((?:[0-9]+\\s+)?[0-9]+\\\/[0-9]+|[0-9]+(?:\\.[0-9]+)?)(?:\\s*(' + unitWords + ')(?=\\s|$))?\\s+(.+)$',
  'iu',
);

const collapse = (text: string) => text.trim().replace(/\s+/gu, ' ');

function measuredIngredient(text: string) {
  const normalized = collapse(text.replace(/([0-9০-৯])([¼-¾⅐-⅞])/gu, '$1 $2').normalize('NFKC').toLowerCase().replace(/⁄/gu, '/')
    .replace(/[০-৯]/gu, (digit) => String('০১২৩৪৫৬৭৮৯'.indexOf(digit))));
  if (/to taste|স্বাদমতো|পরিমাণমতো|^(?:about|approx)|^\d+(?:\.\d+)?\s*[-–—]|\sor\s|\band\b|\+/u.test(normalized)) return null;
  const result = normalized.match(quantityPattern);
  if (!result) return null;
  const [, amount, unit, name] = result;
  if (!/^\p{L}/u.test(name) || /^(pinch|dash|handful|bunch|knob|clove)\b/u.test(name)) return null;
  const quantity = amount.split(' ').reduce((sum, part) => {
    const [a, b] = part.split('/').map(Number);
    return sum + (b === undefined ? a : b > 0 ? a / b : NaN);
  }, 0);
  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  const [family, multiplier] = unit ? units[unit] : ['', 1];
  return { quantity: quantity * multiplier, family, name };
}

export function plannerIngredientText(value: unknown): string[] {
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return plannerIngredientText(parsed);
    } catch { /* Older recipe rows can contain plain text. */ }
    return [value.trim()];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((line: unknown) => {
    if (typeof line === 'string') return line.trim() ? [line.trim()] : [];
    if (!line || typeof line !== 'object') return [];
    const { text, quantity, unit, name } = line as Record<string, unknown>;
    const label = typeof text === 'string' && text.trim() ? text : [quantity, unit, name]
      .filter((part) => typeof part === 'string' || typeof part === 'number').join(' ');
    return label.trim() ? [label.trim()] : [];
  });
}

export function shoppingRows(sources: IngredientSource[]) {
  const buckets = new Map<string, {
    quantity: number; family: string; name: string; raw?: string;
    parts: string[]; sourceLabels: Set<string>;
  }>();
  for (const source of sources) {
    source.ingredients.forEach((label, position) => {
      const parsed = measuredIngredient(label);
      const key = parsed ? JSON.stringify([parsed.family, parsed.name]) : JSON.stringify([source.id, position]);
      const bucket = buckets.get(key) ?? {
        quantity: 0, family: parsed?.family ?? '', name: parsed?.name ?? '',
        raw: parsed ? undefined : label,
        parts: [],
        sourceLabels: new Set<string>(),
      };
      if (parsed) bucket.quantity += parsed.quantity * source.factor;
      bucket.parts.push(JSON.stringify([source.id, source.revision, position, label, source.factor]));
      bucket.sourceLabels.add(source.label);
      buckets.set(key, bucket);
    });
  }
  return [...buckets.values()].map(({ quantity, family, name, raw, parts, sourceLabels }) => ({
    key: 'ingredient:' + createHash('sha256').update(JSON.stringify(parts.sort())).digest('base64url'),
    text: raw ?? [Number(quantity.toPrecision(6)), family, name].filter((part) => part !== '').join(' '),
    sources: [...sourceLabels],
    kind: 'GENERATED' as const,
  }));
}
