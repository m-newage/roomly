#!/usr/bin/env node
/**
 * Generates the dark-mode colour layer in app/globals.css (between the GENERATED markers).
 *
 * Why: the portal writes light-theme Tailwind classes (bg-amber-50, text-teal-700, hover:bg-indigo-50 ...) and the dark
 * theme re-maps them under `.dark`. Hand-written overrides drifted (some classes mapped, siblings forgotten), which gave
 * unreadable hover states. This script keeps one rule set: every colour class actually used in the source is mapped
 * from the SAME tables below, so the same shade always gets the same dark colour.
 *
 *   node scripts/gen-dark-theme.mjs          rewrite the block
 *   node scripts/gen-dark-theme.mjs --check  exit 1 if the block is out of date (CI) or any text colour fails 4.5:1
 *
 * Not covered: classes built at run time (`bg-${x}-100`) and responsive prefixes (sm:, md:). Write those out in full.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import colors from 'tailwindcss/colors.js';

const ROOT = new URL('..', import.meta.url).pathname;
const CSS = join(ROOT, 'app/globals.css');
const BEGIN = '/* BEGIN GENERATED DARK THEME (scripts/gen-dark-theme.mjs) */';
const END = '/* END GENERATED DARK THEME */';
const SURFACE = '#1e293b'; // slate-800: the card surface every text colour must read on

const NEUTRALS = ['slate', 'gray', 'zinc', 'neutral', 'stone'];
const CHROMA = ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'];

// ── the single source of truth ───────────────────────────────────────────────
const NEUTRAL = {
  bg:     { 50: '#0f172a', 100: '#0f172a', 200: '#334155', 300: '#475569' },
  bgHover:{ 50: '#334155', 100: '#334155', 200: '#475569', 300: '#64748b' },
  text:   { 200: '#cbd5e1', 300: '#aab9cc', 400: '#94a3b8', 500: '#94a3b8', 600: '#94a3b8', 700: '#cbd5e1', 800: '#e2e8f0', 900: '#f1f5f9' },
  textHover: { 400: '#cbd5e1', 500: '#e2e8f0', 600: '#f1f5f9', 700: '#f1f5f9', 800: '#f1f5f9', 900: '#f1f5f9' },
  border: { 100: '#334155', 200: '#334155', 300: '#475569', 400: '#64748b' },
  borderHover: { 100: '#475569', 200: '#475569', 300: '#64748b', 400: '#94a3b8' },
};
// Chromatic colours: tint alpha over the dark surface, and which palette step the text uses.
const TINT = { 50: 0.10, 100: 0.18, 200: 0.28, 300: 0.38 };
const TINT_HOVER = { 50: 0.16, 100: 0.26, 200: 0.36, 300: 0.46 };
const BORDER_A = { 100: 0.25, 200: 0.35, 300: 0.45, 400: 0.55 };
const TEXT_STEP = { 400: 400, 500: 400, 600: 400, 700: 300, 800: 200, 900: 200 };
const TEXT_STEP_HOVER = { 400: 300, 500: 300, 600: 300, 700: 200, 800: 200, 900: 100 };

// ── helpers ──────────────────────────────────────────────────────────────────
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const rgba = (hex, a) => `rgba(${rgb(hex).join(', ')}, ${+a.toFixed(3)})`;
const lum = hex => { const [r, g, b] = rgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const esc = s => s.replace(/[:/.]/g, '\\$&');
const problems = [];

function chromaText(color, shade, hover) {
  const want = (hover ? TEXT_STEP_HOVER : TEXT_STEP)[shade];
  if (!want) return null;
  let step = want;
  // never go below AA: step up to a lighter palette entry until the colour reads on the card surface
  while (contrast(colors[color][step], SURFACE) < 4.5 && step > 100) step -= 100;
  return colors[color][step];
}

const STATE = { '': '', hover: ':hover', focus: ':focus', disabled: ':disabled', 'group-hover': ':hover' };

/** CSS declaration for one utility class, or null when the dark theme leaves it alone. */
function declFor(kind, color, shade, opacity, hover) {
  const neutral = NEUTRALS.includes(color);
  const alpha = opacity == null ? 1 : opacity / 100;
  if (kind === 'bg') {
    if (neutral) {
      const v = (hover ? NEUTRAL.bgHover : NEUTRAL.bg)[shade];
      return v ? `background-color: ${alpha === 1 ? v : rgba(v, alpha)};` : null;
    }
    const a = (hover ? TINT_HOVER : TINT)[shade];
    return a ? `background-color: ${rgba(colors[color][500], a * alpha)};` : null;
  }
  if (kind === 'text') {
    if (neutral) { const v = (hover ? NEUTRAL.textHover : NEUTRAL.text)[shade]; return v ? `color: ${opacity == null ? v : rgba(v, alpha)};` : null; }
    const v = chromaText(color, shade, hover);
    return v ? `color: ${opacity == null ? v : rgba(v, alpha)};` : null;
  }
  if (kind === 'border') {
    if (neutral) { const v = (hover ? NEUTRAL.borderHover : NEUTRAL.border)[shade]; return v ? `border-color: ${alpha === 1 ? v : rgba(v, alpha)};` : null; }
    const a = BORDER_A[shade];
    return a ? `border-color: ${rgba(colors[color][500], a * alpha)};` : null;
  }
  return null;
}

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (['.tsx', '.ts'].includes(extname(p)) && !p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

function collect() {
  const re = new RegExp(`(?<![\\w:-])((?:hover:|focus:|disabled:|group-hover:)?)(bg|text|border)-(${[...NEUTRALS, ...CHROMA].join('|')})-(\\d{2,3})(?:/(\\d{1,3}))?(?![\\w-])`, 'g');
  const whiteRe = /(?<![\w:-])((?:hover:)?)bg-white(?:\/(\d{1,3}))?(?![\w-])/g;
  const seen = new Map();
  for (const dir of ['app', 'components', 'context', 'utils']) {
    for (const file of walk(join(ROOT, dir))) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(re)) seen.set(m[0], { variant: m[1].replace(/:$/, ''), kind: m[2], color: m[3], shade: +m[4], opacity: m[5] ? +m[5] : null });
      for (const m of src.matchAll(whiteRe)) seen.set(m[0], { variant: m[1].replace(/:$/, ''), kind: 'bg', color: 'white', shade: 0, opacity: m[2] ? +m[2] : null });
    }
  }
  return seen;
}

function build() {
  const rules = [];
  for (const [cls, c] of [...collect()].sort(([a], [b]) => a.localeCompare(b))) {
    const hover = c.variant === 'hover' || c.variant === 'group-hover';
    let decl;
    if (c.color === 'white') {
      // plain bg-white is hand-written (card surface); translucent and hover whites follow the page/card colours
      if (c.opacity == null && !hover) continue;
      decl = `background-color: ${rgba(hover ? '#334155' : '#0f172a', c.opacity == null ? 1 : c.opacity / 100)};`;
    } else {
      decl = declFor(c.kind, c.color, c.shade, c.opacity, hover);
    }
    if (!decl) continue;
    if (c.kind === 'text' && c.opacity == null && !NEUTRALS.includes(c.color)) {
      const hex = decl.match(/#[0-9a-f]{6}/)?.[0];
      if (hex && contrast(hex, SURFACE) < 4.5) problems.push(`${cls}: ${hex} is ${contrast(hex, SURFACE).toFixed(2)}:1 on ${SURFACE}`);
    }
    const sel = c.variant === 'group-hover' ? `.dark .group:hover .${esc(cls)}` : `.dark .${esc(cls)}${STATE[c.variant]}`;
    rules.push(`${sel} { ${decl} }`);
  }
  return `${BEGIN}\n@layer base {\n${rules.map(r => '  ' + r).join('\n')}\n}\n${END}`;
}

const css = readFileSync(CSS, 'utf8');
const block = build();
const from = css.indexOf(BEGIN);
const to = css.indexOf(END);
const next = from >= 0 && to > from
  ? css.slice(0, from) + block + css.slice(to + END.length)
  : `${css.trimEnd()}\n\n${block}\n`;

if (process.argv.includes('--check')) {
  if (problems.length) { console.error('Low-contrast text colours:\n' + problems.join('\n')); process.exit(1); }
  if (next !== css) { console.error('app/globals.css dark theme block is out of date. Run: node scripts/gen-dark-theme.mjs'); process.exit(1); }
  console.log('dark theme block is up to date');
} else {
  writeFileSync(CSS, next);
  console.log(`wrote ${block.split('\n').length - 4} rules`);
  if (problems.length) console.warn('Low-contrast:\n' + problems.join('\n'));
}
