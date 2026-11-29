/**
 * Maps one CSS change to one Tailwind class, and edits a class list with the
 * smallest possible change. Anything it is not sure about is refused, so the core
 * hands the edit to the agent instead.
 */

const SPACING_SCALE = new Set([
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96,
]);

const SPACING_PREFIX: Record<string, string> = {
  'padding-top': 'pt', 'padding-right': 'pr', 'padding-bottom': 'pb', 'padding-left': 'pl',
  'margin-top': 'mt', 'margin-right': 'mr', 'margin-bottom': 'mb', 'margin-left': 'ml',
  gap: 'gap', width: 'w', height: 'h',
  'min-width': 'min-w', 'max-width': 'max-w', 'min-height': 'min-h', 'max-height': 'max-h',
};

const FONT_SIZES: Record<string, string> = {
  '12px': 'xs', '14px': 'sm', '16px': 'base', '18px': 'lg', '20px': 'xl', '24px': '2xl', '30px': '3xl',
  '36px': '4xl', '48px': '5xl', '60px': '6xl', '72px': '7xl', '96px': '8xl', '128px': '9xl',
};
const FONT_SIZE_NAMES = new Set(Object.values(FONT_SIZES));

const FONT_WEIGHTS: Record<string, string> = {
  '100': 'thin', '200': 'extralight', '300': 'light', '400': 'normal', '500': 'medium',
  '600': 'semibold', '700': 'bold', '800': 'extrabold', '900': 'black',
};
const FONT_WEIGHT_NAMES = new Set(Object.values(FONT_WEIGHTS));

const TEXT_ALIGN = new Set(['left', 'center', 'right', 'justify', 'start', 'end']);
const TEXT_OTHER = new Set(['wrap', 'nowrap', 'balance', 'pretty', 'ellipsis', 'clip']);
const DISPLAY: Record<string, string> = {
  block: 'block', 'inline-block': 'inline-block', inline: 'inline', flex: 'flex',
  'inline-flex': 'inline-flex', grid: 'grid', none: 'hidden',
};
const DISPLAY_CLASSES = new Set([...Object.values(DISPLAY), 'inline-grid', 'contents', 'table', 'flow-root']);
const FLEX_DIRECTION: Record<string, string> = {
  row: 'flex-row', column: 'flex-col', 'row-reverse': 'flex-row-reverse', 'column-reverse': 'flex-col-reverse',
};
const JUSTIFY: Record<string, string> = {
  'flex-start': 'justify-start', center: 'justify-center', 'flex-end': 'justify-end',
  'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly',
};
const ITEMS: Record<string, string> = {
  stretch: 'items-stretch', 'flex-start': 'items-start', center: 'items-center', 'flex-end': 'items-end', baseline: 'items-baseline',
};
const BG_NOT_COLOR = /^bg-(none|gradient-|linear-|radial-|conic-|cover$|contain$|auto$|fixed$|local$|scroll$|center$|top$|bottom$|left|right|repeat|no-repeat$|clip-|origin-|blend-|\[(url|image|length|position|size):?)/;

export interface ClassPlan {
  /** The class to write, for example "pt-6". */
  className: string;
  /** True when a class belongs to the same setting and would be replaced. */
  sameFamily: (base: string) => boolean;
  /** True when a class makes the edit unsafe (for example a one-sided variant of the same setting). */
  blocks?: (base: string) => boolean;
}

function arbitrary(value: string): string | null {
  const v = value.trim();
  if (!v || /[\[\]"'`\\{}<>]/.test(v)) return null;
  return `[${v.replace(/\s+/g, '_')}]`;
}

function looksLikeLength(inner: string): boolean {
  return /^(-?[\d.]|length:|calc\(|clamp\(|min\(|max\()/.test(inner) || /^var\(--(text|font-size)/.test(inner);
}

function normalizeHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)) return v.length === 9 && v.endsWith('ff') ? v.slice(0, 7) : v;
  if (/^#[0-9a-f]{3}$/.test(v)) return '#' + [...v.slice(1)].map((c) => c + c).join('');
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(v);
  if (!m) return null;
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  let out = '#' + hex(+m[1]) + hex(+m[2]) + hex(+m[3]);
  if (m[4] !== undefined && +m[4] < 1) out += hex(Math.round(+m[4] * 255));
  return out;
}

function colorClass(prefix: string, value: string): string | null {
  const hex = normalizeHex(value);
  if (!hex) return null;
  if (hex === '#ffffff') return `${prefix}-white`;
  if (hex === '#000000') return `${prefix}-black`;
  return `${prefix}-[${hex}]`;
}

function spacingClass(property: string, value: string): string | null {
  const prefix = SPACING_PREFIX[property];
  const v = value.trim();
  const isMargin = property.startsWith('margin');
  const isSize = /width|height/.test(property);
  if (v === 'auto') return isMargin || property === 'width' || property === 'height' ? `${prefix}-auto` : null;
  if (v === 'none') return property.startsWith('max-') ? `${prefix}-none` : null;
  if (v === '100%' && isSize) return `${prefix}-full`;
  const px = /^(-?)(\d+(?:\.\d+)?)px$/.exec(v);
  if (px) {
    const negative = px[1] === '-';
    if (negative && !isMargin) return null;
    const n = Number(px[2]);
    const sign = negative && n !== 0 ? '-' : '';
    if (n === 1) return `${sign}${prefix}-px`;
    if (SPACING_SCALE.has(n / 4)) return `${sign}${prefix}-${n / 4}`;
    return `${sign}${prefix}-[${n}px]`;
  }
  if (v === '0') return `${prefix}-0`;
  if (/^-/.test(v)) return null;
  const arb = arbitrary(v);
  return arb && /^\[[\d.]/.test(arb) ? `${prefix}-${arb}` : null;
}

/** Decide which class expresses a change. Returns null when this adapter has no safe answer. */
export function planClass(property: string, to: string): ClassPlan | null {
  const value = to.trim();
  if (property in SPACING_PREFIX) {
    const cls = spacingClass(property, value);
    if (!cls) return null;
    const prefix = SPACING_PREFIX[property];
    return {
      className: cls,
      sameFamily: (b) => b.replace(/^-/, '').startsWith(prefix + '-') && !/^gap-[xy]-/.test(b),
      blocks: (b) => prefix === 'gap' && /^gap-[xy]-/.test(b),
    };
  }
  switch (property) {
    case 'color': {
      const cls = colorClass('text', value);
      return cls ? { className: cls, sameFamily: (b) => textKind(b) === 'color' } : null;
    }
    case 'background-color': {
      const cls = colorClass('bg', value);
      return cls ? { className: cls, sameFamily: (b) => b.startsWith('bg-') && !BG_NOT_COLOR.test(b) } : null;
    }
    case 'font-size': {
      const named = FONT_SIZES[value];
      const arb = /^\d+(\.\d+)?(px|rem|em)$/.test(value) ? `[${value}]` : null;
      const cls = named ? `text-${named}` : arb ? `text-${arb}` : null;
      return cls ? { className: cls, sameFamily: (b) => textKind(b) === 'size' } : null;
    }
    case 'font-weight': {
      const name = FONT_WEIGHTS[value];
      return name
        ? { className: `font-${name}`, sameFamily: (b) => b.startsWith('font-') && (FONT_WEIGHT_NAMES.has(b.slice(5)) || /^font-\[\d+\]$/.test(b)) }
        : null;
    }
    case 'text-align':
      return TEXT_ALIGN.has(value) ? { className: `text-${value}`, sameFamily: (b) => textKind(b) === 'align' } : null;
    case 'line-height': {
      const arb = /^\d+(\.\d+)?(px|rem|em|%)?$/.test(value) ? `[${value}]` : null;
      return arb ? { className: `leading-${arb}`, sameFamily: (b) => b.startsWith('leading-') } : null;
    }
    case 'letter-spacing': {
      if (value === 'normal' || value === '0px') return { className: 'tracking-normal', sameFamily: (b) => b.replace(/^-/, '').startsWith('tracking-') };
      const arb = /^-?\d+(\.\d+)?(px|rem|em)$/.test(value) ? `[${value}]` : null;
      return arb ? { className: `tracking-${arb}`, sameFamily: (b) => b.replace(/^-/, '').startsWith('tracking-') } : null;
    }
    case 'border-radius': {
      const sameFamily = (b: string) => b === 'rounded' || /^rounded-(none|xs|sm|md|lg|xl|2xl|3xl|4xl|full|\[.+\])$/.test(b);
      const blocks = (b: string) => b.startsWith('rounded-') && !sameFamily(b);
      if (value === '0px' || value === '0') return { className: 'rounded-none', sameFamily, blocks };
      if (value === '9999px') return { className: 'rounded-full', sameFamily, blocks };
      return /^\d+(\.\d+)?(px|rem|em|%)$/.test(value) ? { className: `rounded-[${value}]`, sameFamily, blocks } : null;
    }
    case 'opacity': {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 1) return null;
      const pct = Math.round(n * 100);
      const cls = Math.abs(pct / 100 - n) < 1e-9 && pct % 5 === 0 ? `opacity-${pct}` : `opacity-[${value}]`;
      return { className: cls, sameFamily: (b) => b.startsWith('opacity-') };
    }
    case 'display':
      return DISPLAY[value] ? { className: DISPLAY[value], sameFamily: (b) => DISPLAY_CLASSES.has(b) } : null;
    case 'flex-direction':
      return FLEX_DIRECTION[value]
        ? { className: FLEX_DIRECTION[value], sameFamily: (b) => /^flex-(row|col)(-reverse)?$/.test(b) }
        : null;
    case 'justify-content':
      return JUSTIFY[value]
        ? { className: JUSTIFY[value], sameFamily: (b) => /^justify-(start|center|end|between|around|evenly|stretch|normal)$/.test(b) }
        : null;
    case 'align-items':
      return ITEMS[value]
        ? { className: ITEMS[value], sameFamily: (b) => /^items-(start|center|end|baseline|stretch)$/.test(b) }
        : null;
  }
  return null;
}

/** What a `text-*` class controls: its size, its color, its alignment, or something else. */
export function textKind(base: string): 'size' | 'color' | 'align' | 'other' | null {
  if (!base.startsWith('text-')) return null;
  const rest = base.slice(5);
  if (FONT_SIZE_NAMES.has(rest)) return 'size';
  if (TEXT_ALIGN.has(rest)) return 'align';
  if (TEXT_OTHER.has(rest)) return 'other';
  if (rest.startsWith('[')) return looksLikeLength(rest.slice(1, -1)) ? 'size' : 'color';
  if (rest.startsWith('(')) return 'other';
  return 'color';
}

interface Token {
  text: string;
  start: number;
  end: number;
  /** The class without variants ("md:", "hover:") and without the important mark. */
  base: string;
  hasVariant: boolean;
  important: boolean;
}

export function tokenize(classList: string): Token[] {
  const out: Token[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(classList))) {
    const text = m[0];
    // Split on ":" outside square brackets to separate variants from the class.
    let depth = 0;
    let last = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '[' || c === '(') depth++;
      else if (c === ']' || c === ')') depth--;
      else if (c === ':' && depth === 0) last = i + 1;
    }
    let base = text.slice(last);
    const important = base.startsWith('!') || base.endsWith('!');
    base = base.replace(/^!/, '').replace(/!$/, '');
    out.push({ text, start: m.index, end: m.index + text.length, base, hasVariant: last > 0, important });
  }
  return out;
}

export type ClassEdit =
  | { ok: true; start: number; end: number; before: string; after: string }
  | { ok: false; reason: string };

/**
 * Change a class list so it carries `plan.className`, touching as few characters as
 * possible. Offsets are relative to the class list text.
 */
export function editClassList(classList: string, plan: ClassPlan): ClassEdit {
  const tokens = tokenize(classList);
  const family = tokens.filter((t) => plan.sameFamily(t.base));
  if (plan.blocks && tokens.some((t) => plan.blocks!(t.base))) {
    return { ok: false, reason: 'A one-sided class for the same setting is already here, so one class cannot express the change.' };
  }
  if (family.some((t) => t.hasVariant)) {
    return { ok: false, reason: 'This setting also has screen-size or state variants here (for example "md:"), so the right class to change is not certain.' };
  }
  if (family.some((t) => t.important)) {
    return { ok: false, reason: 'The existing class is marked important.' };
  }
  if (family.length > 1) {
    return { ok: false, reason: 'More than one class already sets this here.' };
  }
  if (family.length === 1) {
    const t = family[0];
    if (t.text === plan.className) return { ok: false, reason: 'The source already has this value.' };
    return { ok: true, start: t.start, end: t.end, before: t.text, after: plan.className };
  }
  const end = classList.replace(/\s+$/, '').length;
  return { ok: true, start: end, end, before: '', after: (end > 0 ? ' ' : '') + plan.className };
}
