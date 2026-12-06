// What is on the screen, as a numbered list — and which line a person meant.
//
// A screen is reduced to one shape: an ordered list of
// items, some of them things you can act on. Everything in this file is pure, so it is tested on
// plain arrays (npm test) and nothing has its own idea of what "Save" matches.
//
//   item  { kind: 'el', n, role, name, where?, value?, checked?, disabled?, … }
//         { kind: 'heading', level, text }  ·  { kind: 'text', text }
//
// `where` is 'view' for something on screen now, 'above' / 'below' / 'side' for something the
// page holds but a person would have to scroll to.

export class NavError extends Error {
  /** code 1: the action failed · 2: usage · 3: blocked (open dialog, no browser, no tab) */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const ROLES = new Set([
  'link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'select', 'combobox', 'tab',
  'menuitem', 'option', 'slider', 'file', 'image', 'text', 'clickable', 'treeitem',
]);

/**
 * A target as typed: `7` (a number from the last look), `@120,340` (a point on the screen),
 * `button:Save` (a role and a name) or `Save` (a name).
 */
export function parseTarget(raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw new NavError('no target given — a number from `look`, or the visible text', 2);
  if (/^\d+$/.test(s)) return { kind: 'n', n: Number(s) };
  const pt = s.match(/^@(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)$/);
  if (pt) return { kind: 'point', x: Number(pt[1]), y: Number(pt[2]) };
  const rn = s.match(/^([a-z]+):(.+)$/i);
  if (rn && ROLES.has(rn[1].toLowerCase())) return { kind: 'text', role: rn[1].toLowerCase(), text: rn[2].trim() };
  return { kind: 'text', text: s };
}

const norm = (s) => String(s || '').toLowerCase().replace(/…$/, '').replace(/\s+/g, ' ').trim();

/**
 * The one item a name refers to, or a NavError that lists the candidates.
 *
 * A name is matched WHOLE. Two "Save" buttons in view is an error with both numbers in it, never
 * a guess: the wrong one of two is how a sweep once deleted a sketch.
 *
 * A trailing `*` asks for a prefix (`"Senior Software*"`), falling back to "contains".
 */
//[[ PARTIAL MATCHING IS OPT-IN, because the first version did it by itself and tapped the wrong
//   button on its first real job. On a sign-in page "Continue" was out of view; `click Continue` found no exact match, found exactly one thing STARTING
//   with it — "Continue with Google" — and tapped that. One candidate is not the same as the
//   right candidate. Now a name with no exact match is an error that offers the near ones. ]]
export function resolveText(items, { text, role }) {
  const loose = /\*$/.test(String(text).trim());
  const want = norm(String(text).trim().replace(/\*$/, ''));
  const els = items.filter((i) => i.kind === 'el' && (!role || i.role === role));
  const near = els.filter((i) => norm(i.name).includes(want));
  const tiers = loose
    ? [els.filter((i) => norm(i.name).startsWith(want)), near]
    : [els.filter((i) => norm(i.name) === want)];
  if (!loose && !tiers[0].length && near.length) {
    throw new NavError(
      `nothing here is called exactly "${text}". Close to it — use the number, or "${text}*" for a prefix:\n`
      + near.slice(0, 8).map((i) => `  ${formatItem(i, { where: true })}`).join('\n'),
    );
  }
  for (const tier of tiers) {
    if (!tier.length) continue;
    let pool = tier;
    for (const narrow of [(i) => !i.disabled, (i) => !i.where || i.where === 'view']) {
      const kept = pool.filter(narrow);
      if (kept.length) pool = kept;
    }
    if (pool.length === 1) return pool[0];
    throw new NavError(
      `"${text}" matches ${pool.length} things — use the number:\n`
      + pool.slice(0, 8).map((i) => `  ${formatItem(i, { where: true })}`).join('\n')
      + (pool.length > 8 ? `\n  … and ${pool.length - 8} more` : ''),
    );
  }
  throw new NavError(`nothing on this screen is called "${text}"${role ? ` (as a ${role})` : ''} — \`look\` to see what is`);
}

const WHERE = { above: ' ↑', below: ' ↓', side: ' ↔' };

export function formatItem(i, { where = false } = {}) {
  if (i.kind === 'heading') return `${'#'.repeat(Math.min(i.level || 1, 4))} ${i.text}`;
  if (i.kind === 'text') return `    ${i.text}`;
  let s = `[${i.n}] ${i.role}${i.name ? ` "${i.name}"` : ''}`;
  if (i.value !== undefined && i.value !== null && i.value !== '') s += ` = "${i.value}"`;
  if (i.checked === true) s += ' ✓';
  if (i.checked === false) s += ' ☐';
  if (i.options?.length) s += `  {${i.options.join(' | ')}}`;
  const flags = [];
  if (i.disabled) flags.push('disabled');
  if (i.focused) flags.push('focused');
  if (i.selected) flags.push('selected');
  if (i.expanded === true) flags.push('expanded');
  if (i.expanded === false) flags.push('collapsed');
  if (i.inDialog) flags.push('in dialog');
  if (flags.length) s += `  (${flags.join(', ')})`;
  if (where && i.where && WHERE[i.where]) s += WHERE[i.where];
  return s;
}

const MAX_LINES = 220;

/**
 * The screen as text. By default only what is in view — that is what a person sees — with a
 * count of what scrolling would reveal. `all` lists everything; `filter` lists whatever
 * mentions a word, wherever it is.
 */
export function formatView(view, { all = false, filter = '' } = {}) {
  const out = [...view.header];
  const f = norm(filter);
  const text = (i) => norm(`${i.role || ''} ${i.name || i.text || ''} ${i.value || ''}`);
  const shown = view.items.filter((i) => (f ? text(i).includes(f) : all || !i.where || i.where === 'view'));

  let last = '';
  let lines = 0;
  for (const i of shown) {
    const line = formatItem(i, { where: all || Boolean(f) });
    if (line === last && i.kind !== 'el') continue;        // a repeated caption says nothing twice
    last = line;
    if (++lines > MAX_LINES) { out.push(`… ${shown.length - MAX_LINES} more lines — narrow it with \`look <word>\``); break; }
    out.push(line);
  }
  if (!shown.length) out.push(f ? `(nothing here mentions "${filter}")` : '(nothing to act on in view)');

  if (!all && !f) {
    const count = (w) => view.items.filter((i) => i.kind === 'el' && i.where === w).length;
    const below = count('below');
    const above = count('above');
    const side = count('side');
    const more = [below && `${below} below`, above && `${above} above`, side && `${side} off to the side`].filter(Boolean);
    if (more.length) out.push(`+ ${more.join(' · ')} — \`scroll\`, or \`look --all\``);
  }
  for (const note of view.notes || []) out.push(note);
  return out.join('\n');
}
