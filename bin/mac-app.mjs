#!/usr/bin/env node
/**
 * desktop — use a Mac app that nobody has scripted, by reading its window and clicking words.
 *
 *   mac-app windows                       every on-screen window, with its size
 *   …any command takes --window "<name>" to drive a dialog rather than the front window
 *   mac-app look "<app>"                  the text in its window, with coordinates
 *   mac-app click "<app>" "<text>"         click the middle of that text
 *   mac-app click "<app>" "<text>" --nth 2   when the text appears more than once
 *   mac-app click "<app>" "<text>" --double   a folder that needs opening, not selecting
 *   mac-app near "<app>" "<anchor>" "<text>"  the <text> nearest to <anchor>
 *   mac-app find "<app>" "<text>" [--max N]   scroll until that text is on screen
 *   mac-app point "<app>" <x> <y>          click a spot OCR cannot name (an icon)
 *   mac-app type "<app>" "<text>"         type into it
 *   mac-app key "<app>" <return|tab|esc|down|up|space|cmd+shift+g|…>
 *   mac-app scroll "<app>" <up|down> [clicks] [--at "<text>"]
 *   mac-app shot "<app>" <file.png>       just the picture
 *
 * WHY THIS EXISTS. Some apps expose no accessibility tree worth driving. Native Access 2
 * is the case that prompted it: `entire contents` of its window is seven nameless groups
 * and the three traffic lights, so there is no button to press by name and no label to
 * read. But the window renders text, and macOS can read text. So this tool drives an app
 * the way a person does — look at the window, find the words, click them.
 *
 * HOW IT READS. `screencapture -l<id>` grabs the window alone, and Vision OCR
 * (swift/ocr.swift) returns every string with its box. Retina
 * windows capture at 2x, so every coordinate is divided by the measured scale and offset
 * by the window's own origin — never assume 2.
 *
 * HOW IT CLICKS. The app is raised, the pointer MOVES to the target, settles, and only
 * then does a button go down. Electron apps (Native Access is one) paint a button's
 * hover state on mouse-move and ignore a click that arrives without one, which looks
 * exactly like a click on the wrong place.
 *
 * WHAT IT REFUSES. A word that appears twice, unless you say which with `--nth` or point
 * at it with `near`. Two matches mean the next click is a coin toss, and a coin toss in
 * somebody's licence manager is not worth saving a flag.
 *
 * `look` and `windows` only read. `click`, `type`, `key` and `scroll` act, so they take
 * `--apply`; without it they say what they would have done.
 */

import '../lib/help.mjs';   // --help must never run the command

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { armEscape } from '../lib/escape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SWIFT = path.join(HERE, '..', 'swift');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-'));

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

const sleep = (ms) => execFileSync('/bin/sleep', [String(ms / 1000)]);

// ── the window ────────────────────────────────────────────────────────────────

function windows() {
  return JSON.parse(sh('swift', [path.join(SWIFT, 'window-list.swift')]));
}

/**
 * The window to drive: the app's FRONTMOST one, which is the one the keyboard reaches.
 *
 *[[ It used to be the largest, and that is wrong the moment an app opens a dialog. Native
 *   Access's "Content Location" chooser is a separate 880x448 window in front of the 1024x768
 *   main one, so "largest" went on reading and clicking the window UNDERNEATH the dialog —
 *   which looks like the app ignoring every click. CGWindowListCopyWindowInfo returns windows
 *   front to back, so the first match is the front one. `--window <name>` picks a named one
 *   when the front window is not the one you mean. ]]
 */
function windowFor(app, wantName) {
  //   Layer 0 is an ordinary window. A panel or a floating dialog sits ABOVE it on a higher
  //   layer and is filtered out, or the front window would be a tooltip — but when you NAME a
  //   window you mean that one, so naming reaches any layer. Kontakt's first-run "Audio and
  //   MIDI Settings" is layer 8, and without this there was no way to answer it.
  const all = windows().filter(
    (w) => (w.layer === 0 || wantName) && w.w > 120 && w.h > 80 && w.owner.toLowerCase().includes(app.toLowerCase()),
  );
  if (!all.length) {
    const owners = [...new Set(windows().filter((w) => w.layer === 0).map((w) => w.owner))].sort();
    throw new Error(`no window for "${app}". On screen now: ${owners.join(', ')}`);
  }
  if (wantName) {
    const named = all.filter((w) => w.name.toLowerCase().includes(wantName.toLowerCase()));
    if (!named.length) {
      throw new Error(`"${app}" has no window named "${wantName}" — it has: ${all.map((w) => `"${w.name}"`).join(', ')}`);
    }
    return named[0];
  }
  return all[0];
}

/** Capture the window and OCR it. Returns { win, scale, items:[{text,x,y,w,h,cx,cy}] } in SCREEN points. */
function look(app, keepShot, wantName) {
  const win = windowFor(app, wantName);
  const png = keepShot || path.join(TMP, 'w.png');
  sh('screencapture', ['-x', '-o', `-l${win.id}`, png]);
  // The capture is the window alone, so its width over the window's width IS the scale.
  const [iw, ih] = pngSize(png);
  const scale = iw / win.w;
  const raw = JSON.parse(sh('swift', [path.join(SWIFT, 'ocr.swift'), png]));
  const items = raw.map((o) => {
    const x = win.x + o.x / scale;
    const y = win.y + o.y / scale;
    const w = o.w / scale;
    const h = o.h / scale;
    return { text: o.text, confidence: o.confidence, x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  });
  items.sort((a, b) => a.y - b.y || a.x - b.x);
  return { win, scale, imageSize: [iw, ih], items };
}

function pngSize(file) {
  const b = fs.readFileSync(file).subarray(16, 24);
  return [b.readUInt32BE(0), b.readUInt32BE(4)];
}

// ── finding a target ──────────────────────────────────────────────────────────

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Every item whose text matches, best first: an exact match beats a prefix, which beats
 * a substring. A UI label is short, so a substring match on a long paragraph is almost
 * always the wrong thing and ranks last.
 */
function matches(items, text) {
  const t = norm(text);
  const scored = [];
  for (const it of items) {
    const s = norm(it.text);
    let rank = null;
    if (s === t) rank = 0;
    else if (s.startsWith(t)) rank = 1;
    else if (s.includes(t)) rank = 2;
    if (rank !== null) scored.push({ ...it, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.text.length - b.text.length || a.y - b.y);
  return scored;
}

/** Of the matches, the one nearest the anchor — for "the Install under Factory Library". */
function nearest(items, anchorText, text) {
  const anchors = matches(items, anchorText);
  if (!anchors.length) throw new Error(`no text matching anchor "${anchorText}"`);
  const a = anchors[0];
  const found = matches(items, text);
  if (!found.length) throw new Error(`no text matching "${text}"`);
  const d = (it) => Math.hypot(it.cx - a.cx, it.cy - a.cy);
  found.sort((p, q) => d(p) - d(q));
  return { anchor: a, target: found[0], all: found };
}

/** One match, or an error that says what the choices were. `nth` is 1-based. */
function pick(found, text, nth) {
  if (!found.length) throw new Error(`no text matching "${text}"`);
  if (nth) {
    if (nth > found.length) throw new Error(`asked for match ${nth} of "${text}", found ${found.length}`);
    return found[nth - 1];
  }
  const best = found.filter((f) => f.rank === found[0].rank);
  if (best.length > 1) {
    const where = best.map((b, i) => `  --nth ${i + 1}  "${b.text}" at ${Math.round(b.cx)},${Math.round(b.cy)}`);
    throw new Error(`"${text}" matches ${best.length} places — say which:\n${where.join('\n')}`);
  }
  return found[0];
}

// ── acting ────────────────────────────────────────────────────────────────────

function raise(app) {
  sh('osascript', ['-e', `tell application "System Events" to set frontmost of every process whose name contains "${app}" to true`]);
  sleep(400);
}

function clickAt(x, y, double) {
  armEscape();   // Escape stops this command: the person gets the Mac back
  // Move, settle, then press. Electron needs the hover; see the header.
  const a = double ? ['double', String(Math.round(x)), String(Math.round(y))] : [String(Math.round(x)), String(Math.round(y))];
  sh('swift', [path.join(SWIFT, 'click.swift'), ...a]);
}

function typeText(text) {
  armEscape();   // Escape stops this command: the person gets the Mac back
  sh('osascript', ['-e', `tell application "System Events" to keystroke ${JSON.stringify(text)}`]);
}

const KEYS = { return: 36, enter: 36, tab: 48, esc: 53, escape: 53, space: 49, down: 125, up: 126, left: 123, right: 124, delete: 51 };

const MODS = { cmd: 'command down', command: 'command down', shift: 'shift down', opt: 'option down', option: 'option down', alt: 'option down', ctrl: 'control down', control: 'control down' };

/** "return", or a combination like "cmd+shift+g". A letter is sent as a keystroke, a named key as its code. */
function pressKey(spec) {
  armEscape();   // Escape stops this command: the person gets the Mac back
  const parts = String(spec).toLowerCase().split('+').map((x) => x.trim()).filter(Boolean);
  const key = parts.pop();
  const mods = parts.map((m) => {
    if (!MODS[m]) throw new Error(`unknown modifier "${m}". Known: ${[...new Set(Object.keys(MODS))].join(', ')}`);
    return MODS[m];
  });
  const using = mods.length ? ` using {${mods.join(', ')}}` : '';
  const code = KEYS[key];
  if (code !== undefined) {
    if (code === 53) armEscape().mute(1500);   // our own Escape is not the person's
    sh('osascript', ['-e', `tell application "System Events" to key code ${code}${using}`]);
  } else if (key.length === 1) {
    sh('osascript', ['-e', `tell application "System Events" to keystroke "${key}"${using}`]);
  } else {
    throw new Error(`unknown key "${key}". Known names: ${Object.keys(KEYS).join(', ')}; or a single character`);
  }
}

function scroll(dir, clicks) {
  armEscape();   // Escape stops this command: the person gets the Mac back
  sh('swift', [path.join(SWIFT, 'click.swift'), 'scroll', dir, String(clicks)]);
}

// ── the commands ──────────────────────────────────────────────────────────────

function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const nthAt = argv.indexOf('--nth');
  const nth = nthAt >= 0 ? Number(argv[nthAt + 1]) : 0;
  const winAt = argv.indexOf('--window');
  const winName = winAt >= 0 ? argv[winAt + 1] : null;
  const maxAt0 = argv.indexOf('--max');
  const atAt0 = argv.indexOf('--at');
  const skip = new Set([nthAt >= 0 ? nthAt + 1 : -1, winAt >= 0 ? winAt + 1 : -1,
    maxAt0 >= 0 ? maxAt0 + 1 : -1, atAt0 >= 0 ? atAt0 + 1 : -1]);
  const pos = argv.filter((a, i) => !a.startsWith('--') && !skip.has(i));
  const [cmd, ...rest] = pos;

  if (!cmd) {
    console.error('  desktop needs a command. Run `mac-app --help`.');
    process.exit(2);
  }

  if (cmd === 'windows') {
    //[[ DIALOGS ARE LISTED TOO, OR AN APP WAITING ON ONE LOOKS HUNG. A named window can
    //   already be driven at any layer — that is what the note above is about — but this
    //   listing showed layer 0 only, so there was no way to learn that a dialog EXISTED.
    //   Kontakt 7 sat for five minutes at 0.3% CPU with no window in this list, which reads
    //   exactly like a hang; it was waiting on its first-run "Audio and MIDI Settings" panel
    //   at layer 8, and the only way to see it was to run the Swift window list by hand.
    //   They are marked rather than mixed in, because the front window is still layer 0. ]]
    //   Layer 20 and up is system furniture - the Dock, the menu bar - and a layer above 0
    //   with no title is a tooltip or a shadow, not something to answer.
    const all = windows().filter((w) => w.w > 120 && w.h > 80
      && (w.layer === 0 || (w.layer < 20 && w.name)));
    for (const w of all.sort((a, b) => a.owner.localeCompare(b.owner) || a.layer - b.layer)) {
      const tag = w.layer === 0 ? '' : `  [dialog, layer ${w.layer}]`;
      console.log(`  ${w.owner.padEnd(28)} ${String(Math.round(w.w)) + 'x' + Math.round(w.h)}`.padEnd(46)
        + ` at ${Math.round(w.x)},${Math.round(w.y)}  id=${w.id}  ${w.name ? `"${w.name}"` : ''}${tag}`);
    }
    return true;
  }

  const app = rest[0];
  if (!app) throw new Error(`${cmd} needs an app name`);

  if (cmd === 'shot') {
    const out = rest[1];
    if (!out) throw new Error('shot needs a file to write');
    const r = look(app, path.resolve(out), winName);
    console.log(`  wrote ${out} — ${r.imageSize[0]}x${r.imageSize[1]} px of a ${Math.round(r.win.w)}x${Math.round(r.win.h)} window (scale ${r.scale})`);
    return true;
  }

  if (cmd === 'look') {
    const r = look(app, null, winName);
    console.log(`  ${r.win.owner} — ${Math.round(r.win.w)}x${Math.round(r.win.h)} at ${Math.round(r.win.x)},${Math.round(r.win.y)}, ${r.items.length} text item(s)`);
    for (const it of r.items) {
      const conf = it.confidence < 0.5 ? ` (unsure ${it.confidence.toFixed(2)})` : '';
      console.log(`    ${Math.round(it.cx).toString().padStart(5)},${Math.round(it.cy).toString().padEnd(5)}  ${it.text}${conf}`);
    }
    return true;
  }

  if (cmd === 'point') {
    //[[ For what OCR cannot name: an icon, a "•••" menu, a swatch. `look` prints a coordinate
    //   for everything it CAN read, so the usual way to find one of these is to read the label
    //   beside it and offset from there. Absolute, in screen points. ]]
    const x = Number(rest[1]);
    const y = Number(rest[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('point needs an x and a y');
    if (!apply) {
      console.log(`  would click ${x},${y} in ${app} — add --apply`);
      return true;
    }
    raise(app);
    clickAt(x, y, argv.includes('--double'));
    console.log(`  ${argv.includes('--double') ? 'double-clicked' : 'clicked'} ${x},${y}`);
    return true;
  }

  if (cmd === 'find') {
    const text = rest[1];
    if (!text) throw new Error('find needs a text to look for');
    //[[ Scrolling a long list IS the search, when an app has no search box. Native Access
    //   lists 186 products three to a row with no way to filter by name, so finding one means
    //   scrolling and looking — which is a loop, not a judgement. It stops when the window's
    //   text stops changing, because that is what the end of a list looks like. ]]
    const maxAt = argv.indexOf('--max');
    const max = maxAt >= 0 ? Number(argv[maxAt + 1]) : 40;
    const atAt = argv.indexOf('--at');
    raise(app);
    const w = windowFor(app);
    let seen = '';
    for (let i = 0; i <= max; i++) {
      const r = look(app);
      const found = matches(r.items, text);
      if (found.length) {
        const t = found[0];
        console.log(`  found "${t.text}" at ${Math.round(t.cx)},${Math.round(t.cy)} after ${i} scroll(s)`);
        return true;
      }
      const now = r.items.map((it) => it.text).join('|');
      if (now === seen) {
        console.log(`  "${text}" is not in ${app} — reached the end of the list after ${i} scroll(s)`);
        return false;
      }
      seen = now;
      // Move, never click: clicking into a list to scroll it selects a row, and in Kontakt's
      // library browser a stray click lands on a button. `--at "<text>"` picks the pane.
      let px = w.x + w.w / 2;
      let py = w.y + w.h * 0.6;
      if (atAt >= 0) {
        const over = matches(r.items, argv[atAt + 1])[0];
        if (over) { px = over.cx; py = over.cy; }
      }
      sh('swift', [path.join(SWIFT, 'click.swift'), 'move', String(Math.round(px)), String(Math.round(py))]);
      scroll('down', 4);
      sleep(500);
    }
    console.log(`  "${text}" not found in ${max} scrolls — raise --max if the list is longer`);
    return false;
  }

  if (cmd === 'click' || cmd === 'near') {
    const r = look(app, null, winName);
    let target;
    if (cmd === 'near') {
      const [, anchor, text] = rest;
      if (!anchor || !text) throw new Error('near needs an anchor and a text');
      const n = nearest(r.items, anchor, text);
      target = n.target;
      console.log(`  anchor "${n.anchor.text}" at ${Math.round(n.anchor.cx)},${Math.round(n.anchor.cy)}`);
    } else {
      const text = rest[1];
      if (!text) throw new Error('click needs a text to click');
      target = pick(matches(r.items, text), text, nth);
    }
    const where = `"${target.text}" at ${Math.round(target.cx)},${Math.round(target.cy)}`;
    if (!apply) {
      console.log(`  would click ${where} — add --apply`);
      return true;
    }
    raise(app);
    clickAt(target.cx, target.cy, argv.includes('--double'));
    console.log(`  ${argv.includes('--double') ? 'double-clicked' : 'clicked'} ${where}`);
    return true;
  }

  if (cmd === 'type') {
    const text = rest[1];
    if (text === undefined) throw new Error('type needs some text');
    if (!apply) {
      console.log(`  would type ${JSON.stringify(text)} into ${app} — add --apply`);
      return true;
    }
    raise(app);
    typeText(text);
    console.log(`  typed ${JSON.stringify(text)}`);
    return true;
  }

  if (cmd === 'key') {
    const name = rest[1];
    if (!name) throw new Error('key needs a key name');
    if (!apply) {
      console.log(`  would press ${name} in ${app} — add --apply`);
      return true;
    }
    raise(app);
    pressKey(name);
    console.log(`  pressed ${name}`);
    return true;
  }

  if (cmd === 'scroll') {
    const dir = (rest[1] || 'down').toLowerCase();
    const clicks = Number(rest[2] || 3);
    if (!['up', 'down'].includes(dir)) throw new Error('scroll takes up or down');
    if (!apply) {
      console.log(`  would scroll ${dir} ${clicks} in ${app} — add --apply`);
      return true;
    }
    raise(app);
    const w = windowFor(app, winName);
    //[[ The pointer must be OVER the pane that is to scroll, and it must get there WITHOUT
    //   clicking: Kontakt's library list is a narrow column beside a big rack, so scrolling at
    //   the window's centre moved the rack and left the list exactly where it was, which reads
    //   as "scrolling does nothing". `--at "<text>"` scrolls over whatever that text names. ]]
    const atAt = argv.indexOf('--at');
    let px = w.x + w.w / 2;
    let py = w.y + w.h / 2;
    if (atAt >= 0) {
      const over = pick(matches(look(app, null, winName).items, argv[atAt + 1]), argv[atAt + 1], 0);
      px = over.cx;
      py = over.cy;
      console.log(`  over "${over.text}" at ${Math.round(px)},${Math.round(py)}`);
    }
    sh('swift', [path.join(SWIFT, 'click.swift'), 'move', String(Math.round(px)), String(Math.round(py))]);
    scroll(dir, clicks);
    console.log(`  scrolled ${dir} ${clicks}`);
    return true;
  }

  throw new Error(`unknown command "${cmd}". Run with --help.`);
}

try {
  const ok = main();
  console.log(ok ? 'PASSED' : 'FAILED');
  process.exit(ok ? 0 : 1);
} catch (e) {
  console.error(`  ${e.message}`);
  console.log('FAILED');
  process.exit(1);
}
