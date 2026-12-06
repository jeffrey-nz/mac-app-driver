// The iPhone, through macOS iPhone Mirroring — read by OCR, driven with a real pointer.
//
// There is no adb for an iPhone and no UI tree: the Mac shows the phone as a window that
// publishes nothing. So this surface reads the window the way `mac-app` does (window-only
// screencapture + Vision OCR) and acts with real mouse and key events, which Mirroring turns
// into touches and keys on the phone. Every coordinate a person types (`@x,y`) is in WINDOW
// points, so it stays right when the window moves.
//
// The rules below are each a thing that went wrong on 2026-11-16, setting up a phone for a trip.
//
//[[ 1. MIRRORING LAGS, SO NOTHING IS ACTED ON FROM AN OLD PICTURE.
//   A tap reaches the phone up to a second after it is sent, and the picture comes back later
//   still. Two taps sent on the strength of one screenshot landed on a home screen that had
//   already moved: one opened edit mode, the next hit the remove badge on Camera and iOS asked
//   "Remove Camera?". So: every target is re-found on a FRESH capture just before the tap, and
//   after every action the surface waits for the screen to stop changing (two identical reads)
//   before it reports. ]]
//
//[[ 2. A DESTRUCTIVE QUESTION NOBODY ASKED FOR IS ANSWERED "CANCEL" AND REPORTED.
//   After every action the screen is checked for a remove/delete confirmation. If the command
//   was not itself a deliberate destructive tap (`--destructive`), Cancel is pressed and the
//   command fails loudly. And a target whose words are delete / remove / erase / reset /
//   sign out is refused without `--destructive`. A photo's long-press menu with "Delete" in it,
//   and "Remove Camera?", both appeared from taps meant for something else. ]]
//
//[[ 3. EDIT MODE IS NOT A STATE TO TAP AROUND IN.
//   With the home screen jiggling, the top-left corner of every icon is a remove button. A tap
//   is refused in edit mode unless the command is one that arranges icons (`move`) or says
//   `--edit`. `done` leaves edit mode. ]]
//
//[[ 4. A DRAG IS A HELD PRESS THAT IS LOOKED AT, NOT A PLANNED PATH.
//   Icons reflow while one is carried — the folder you aimed at slides a slot left as the
//   carried icon passes, and a folder that empties disappears. A path computed in advance
//   dropped two apps into the wrong folders. `move` therefore holds the
//   icon (touch.swift hold), re-reads the screen, aims at where the folder label IS now, and
//   drops only once the open folder's title reads as the folder it meant. ]]
//
//[[ 5. A PASSWORD IS TYPED ONE KEY AT A TIME AND NEVER PRINTED.
//   A secure field fed a whole string over Mirroring kept one character. Typing is per
//   character with a pause. `--secret NAME` reads the value from the environment or ./.env
//   and the report gives only its length. ]]
//
//[[ 6. IT DOES NOT UNLOCK ANYTHING. "iPhone in Use" (someone picked the phone up) and "iPhone
//   Mirroring Is Locked" (the Mac wants Touch ID) both stop input with a message for a person.
//   `connect` presses Connect, which only works once the phone itself is locked. ]]
//
// Mirroring's own shortcuts: Cmd+1 home, Cmd+2 app switcher, Cmd+3 Spotlight.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NavError, parseTarget, resolveText } from './Targets.mjs';
import { armEscape } from './escape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SWIFT = path.join(HERE, '..', 'swift');
const LAYOUT_PY = path.join(HERE, '..', 'tools', 'iphone_layout.py');
const APP = 'iPhone Mirroring';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

// The Swift helpers, compiled once. `swift file.swift` recompiles on EVERY call: a look is
// three of them, ~10 s each on this 8 GB Mac, and minutes each when the bridge's Chrome has the
// machine in swap. The binary is keyed by the source's mtime, so editing a helper rebuilds it;
// if swiftc fails the interpreter still works.
const BIN_DIR = path.join(os.homedir(), 'Library/Caches/mac-app-driver-swift');
function swiftCmd(name) {
  const src = path.join(SWIFT, `${name}.swift`);
  const bin = path.join(BIN_DIR, `${name}-${Math.floor(fs.statSync(src).mtimeMs)}`);
  if (!fs.existsSync(bin)) {
    try {
      fs.mkdirSync(BIN_DIR, { recursive: true });
      execFileSync('swiftc', ['-O', '-o', bin, src], { stdio: 'ignore' });
    } catch { return ['swift', [src]]; }
  }
  return [bin, []];
}
const swift = (name, args, opts) => { const [c, pre] = swiftCmd(name); return sh(c, [...pre, ...args], opts); };

// ── pure parts (npm test) ─────────────────────────────────────────────────────────────

/** What a target's words may not say without --destructive. */
export const DESTRUCTIVE = /\b(delete|remove|erase|reset|uninstall|sign out|log ?out|deactivate|discard)\b/i;

/** Words of a confirmation that is about to destroy something. */
const DANGER_DIALOG = [
  /^(remove|delete) .{1,60}\?$/i,
  /^are you sure you want to (delete|remove|erase)/i,
  /will be deleted from/i,
  /^delete \d+ (photo|video|item)s?$/i,           // the action sheet's confirm, "Delete 3 Photos"
];

/**
 * What state the mirrored phone is in, from the words on the window.
 * texts: [{ text, x, y }] in window points.
 */
export function classify(texts) {
  const all = texts.map((t) => t.text.trim());
  const has = (re) => all.some((s) => re.test(s));
  if (has(/^iPhone in Use$/i) || has(/mirroring ended due to/i)) return { state: 'in-use' };
  if (has(/iPhone Mirroring Is Locked/i)) return { state: 'mac-locked' };
  if (has(/^Connecting to/i)) return { state: 'connecting' };
  if (has(/^Unlock iPhone$/i)) return { state: 'phone-locked' };
  const danger = all.find((s) => DANGER_DIALOG.some((re) => re.test(s)));
  if (danger) return { state: 'danger-dialog', said: danger };
  const top = texts.filter((t) => t.y < 70).map((t) => t.text.trim());
  if (top.includes('Edit') && top.includes('Done') && texts.some((t) => /^Q? ?Search$/.test(t.text.trim()) || t.y > 600)) {
    // the home screen in edit mode puts Edit and Done in the top corners
    return { state: 'edit-mode' };
  }
  return { state: 'ok' };
}

/** The title of an open folder: the one large label near the top, if the screen shows one. */
export function folderTitle(texts) {
  const cands = texts.filter((t) => t.y > 80 && t.y < 140 && t.h >= 12).sort((a, b) => b.h - a.h);
  return cands.length ? cands[0].text.trim() : '';
}

/** Two OCR word lists, compared loosely enough that a ticking clock does not count as change. */
export const sameScreen = (a, b) => {
  const strip = (t) => t.filter((x) => !/^\d{1,2}:\d{2}/.test(x.text)).map((x) => x.text).join('|');
  return strip(a) === strip(b);
};

// ── the lease ────────────────────────────────────────────────────────────────────────────────

const LEASE = path.join(os.tmpdir(), 'nav-iphone.lease.json');

export function takeIphoneLease(holder, doing, { file = LEASE, minutes = 10 } = {}) {
  let cur = null;
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none */ }
  if (cur && cur.holder !== holder && cur.until > Date.now()) {
    throw new NavError(`the iPhone is being driven by "${cur.holder}" (${cur.doing}) until ${new Date(cur.until).toLocaleTimeString()}. \`look\` and \`shot\` still work.`, 3);
  }
  fs.writeFileSync(file, JSON.stringify({ holder, doing, until: Date.now() + minutes * 60_000 }));
}

export function releaseIphoneLease(holder, { file = LEASE } = {}) {
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur.holder !== holder) return `the lease is "${cur.holder}"'s, not ours — left alone`;
    fs.unlinkSync(file);
    return 'released the iPhone lease';
  } catch { return 'no lease was held'; }
}

/** A secret from the environment, or KEY=value in ./.env. Never logged. */
export function readSecret(name, envFile = path.resolve('.env')) {
  if (process.env[name]) return process.env[name];
  try {
    const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
    if (line) return line.slice(name.length + 1).replace(/^(['"])(.*)\1$/, '$2');
  } catch { /* no .env */ }
  throw new NavError(`no ${name} in the environment or ${envFile}`, 2);
}

// ── the surface ──────────────────────────────────────────────────────────────────────────────

export class IphoneSurface {
  constructor(state, { session = 'default', flags = {} } = {}) {
    this.name = 'iphone';
    this.state = state;
    this.state.iphone = this.state.iphone || {};
    this.mem = this.state.iphone;
    this.holder = session === 'default' ? 'iphone' : `iphone-${session}`;
    this.flags = flags;
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-iphone-'));
  }

  close() { fs.rmSync(this.tmp, { recursive: true, force: true }); }

  // ── the window and what is on it ──

  window() {
    const all = JSON.parse(swift('window-list', []));
    const w = all.find((x) => x.layer === 0 && x.owner === APP && x.w > 200 && x.h > 300);
    if (!w) throw new NavError('iPhone Mirroring is not open — `open -a "iPhone Mirroring"`, then unlock it on the Mac', 3);
    return w;
  }

  /** Capture and OCR. Items are in WINDOW points: x/y/w/h/cx/cy. */
  read(keep) {
    const win = this.window();
    const png = keep || path.join(this.tmp, 'w.png');
    try {
      sh('screencapture', ['-x', '-o', `-l${win.id}`, png], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      // "could not create image from window": the Mac's own screen is locked or asleep, which
      // also ends the Mirroring session. Only a person at the Mac can fix that.
      throw new NavError("cannot see the Mirroring window — the Mac's screen is locked or asleep. Someone has to unlock the Mac, then reopen iPhone Mirroring", 3);
    }
    const b = fs.readFileSync(png).subarray(16, 24);
    const scale = b.readUInt32BE(0) / win.w;
    const raw = JSON.parse(swift('ocr', [png]));
    const texts = raw.map((o) => {
      const x = o.x / scale; const y = o.y / scale; const w = o.w / scale; const h = o.h / scale;
      return { text: String(o.text).trim(), x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
    }).filter((t) => t.text).sort((p, q) => p.y - q.y || p.x - q.x);
    return { win, scale, texts };
  }

  /** Read until two reads agree (Mirroring lag), at most `tries` times. */
  async settle(tries = 5) {
    let prev = this.read();
    for (let i = 1; i < tries; i++) {
      await sleep(700);
      const cur = this.read();
      if (sameScreen(prev.texts, cur.texts)) return cur;
      prev = cur;
    }
    return prev;
  }

  /**
   * Home page 1. Cmd+1 is ONE press of the home gesture, which steps back one level: from the
   * App Library it goes to the last page, and only the next press reaches page 1. So press
   * until a press changes nothing.
   */
  async toFirstPage(max = 4) {
    let prev = null;
    for (let i = 0; i < max; i++) {
      this.keyCode(18, ['command']); await sleep(1500);
      const cur = await this.settle(3);
      if (prev && sameScreen(prev.texts, cur.texts)) return cur;
      prev = cur;
    }
    return prev;
  }

  requireUsable(texts, doing, { answeringDanger = false } = {}) {
    const c = classify(texts);
    const say = {
      'in-use': 'someone is using the iPhone, so Mirroring disconnected. Lock the phone, then `nav iphone connect`',
      'mac-locked': 'iPhone Mirroring is locked on the Mac — a person has to unlock it with Touch ID or the Mac password',
      connecting: 'Mirroring is still connecting — wait a few seconds and look again',
      'phone-locked': 'iPhone Mirroring needs the phone unlocked once — a person has to do that',
    }[c.state];
    if (say) throw new NavError(`${say} (cannot ${doing})`, 3);
    if (c.state === 'danger-dialog' && !answeringDanger) {
      throw new NavError(`a destructive question is on the screen: "${c.said}". Answer it deliberately (\`click Cancel\`, or its confirm button with --destructive) before anything else.`, 3);
    }
    if (c.state === 'edit-mode' && !this.flags.edit) {
      throw new NavError(`the home screen is in edit mode, where a tap can hit an icon's remove badge. \`nav iphone done\` leaves it (or --edit to tap anyway) (cannot ${doing})`, 3);
    }
    return c;
  }

  // Every command that acts takes the lease first, so this is where Escape-to-stop is armed:
  // from here on the Mac's own mouse and keyboard belong to the command until it ends.
  lease(doing) { takeIphoneLease(this.holder, doing); this.esc = armEscape(); }
  async release() { return releaseIphoneLease(this.holder); }

  // ── input primitives ──

  raise() {
    sh('osascript', ['-e', `tell application "${APP}" to activate`]);
  }

  pointAt(win, x, y) { return [Math.round(win.x + x), Math.round(win.y + y)]; }

  tapAt(win, x, y) {
    this.raise();
    const [sx, sy] = this.pointAt(win, x, y);
    swift('click', [String(sx), String(sy)]);
  }

  keys(text, { delay = 0.12 } = {}) {
    this.raise();
    sh('osascript', [
      '-e', 'set t to system attribute "NAV_KEYS"',
      '-e', 'tell application "System Events"',
      '-e', 'repeat with c in characters of t',
      '-e', 'keystroke c',
      '-e', `delay ${delay}`,
      '-e', 'end repeat',
      '-e', 'end tell',
    ], { env: { ...process.env, NAV_KEYS: String(text) } });
  }

  keyCode(code, mods = []) {
    this.raise();
    const using = mods.length ? ` using {${mods.map((m) => `${m} down`).join(', ')}}` : '';
    if (code === 53) this.esc?.mute(1500);   // our own Escape is not the person's
    sh('osascript', ['-e', `tell application "System Events" to key code ${code}${using}`]);
  }

  touchPath(holdSec, points) {
    swift('touch', ['path', String(holdSec), ...points.flat().map(String)]);
  }

  /** After an action: let the screen settle, then refuse to leave an unasked-for destructive question up. */
  async after(deliberatelyDestructive) {
    const r = await this.settle();
    const c = classify(r.texts);
    if (c.state === 'danger-dialog' && !deliberatelyDestructive) {
      const cancel = r.texts.find((t) => /^cancel$/i.test(t.text));
      if (cancel) this.tapAt(r.win, cancel.cx, cancel.cy);
      throw new NavError(`an action brought up "${c.said}" — nobody asked for that. ${cancel ? 'Pressed Cancel.' : 'There was no Cancel to press: LOOK NOW and answer it by hand.'}`, 1);
    }
    return r;
  }

  // ── looking ──

  async view() {
    const r = this.read();
    const c = classify(r.texts);
    this.mem.items = r.texts.map((t, i) => ({ n: i + 1, text: t.text, cx: t.cx, cy: t.cy }));
    const items = r.texts.map((t, i) => ({ kind: 'el', n: i + 1, role: 'text', name: t.text, where: 'view' }));
    const header = [
      `iphone  ${APP} · ${Math.round(r.win.w)}×${Math.round(r.win.h)} points · ${c.state}${c.said ? ` — "${c.said}"` : ''}`,
      '        targets are words on screen; @x,y is in window points (shot shows the picture)',
    ];
    return { header, items, notes: [] };
  }

  async text() { return this.read().texts.map((t) => t.text).join('\n'); }

  async shot(file) { this.read(file); return file; }

  /** A target on a FRESH read: a number from the last look must still say the same thing near the same place. */
  resolve(raw, r) {
    const t = parseTarget(raw);
    if (t.kind === 'point') return { cx: t.x, cy: t.y, desc: `the point ${t.x},${t.y}`, text: '' };
    const items = r.texts.map((x, i) => ({ ...x, kind: 'el', n: i + 1, role: 'text', name: x.text }));
    if (t.kind === 'n') {
      const was = (this.mem.items || []).find((i) => i.n === t.n);
      if (!was) throw new NavError(`there was no [${t.n}] at the last look — look again`);
      const now = items.find((i) => i.text === was.text && Math.hypot(i.cx - was.cx, i.cy - was.cy) < 30);
      if (!now) throw new NavError(`"${was.text}" is not where it was — the screen moved since the last look. Look again.`);
      return { ...now, desc: `"${now.text}"` };
    }
    const it = resolveText(items, t);
    return { ...it, desc: `"${it.text}"` };
  }

  // ── acting ──

  async click(raw, { destructive = false, long = false, double = false } = {}) {
    const r = await this.settle(3);
    // A delete confirmation may be answered only by a tap that says --destructive (its confirm
    // button) or by Cancel; without this, no deliberate delete could ever be confirmed.
    const answering = destructive || /^\s*cancel\s*$/i.test(String(raw));
    this.requireUsable(r.texts, 'tap', { answeringDanger: answering });
    const p = this.resolve(raw, r);
    if (p.text && DESTRUCTIVE.test(p.text) && !destructive) {
      throw new NavError(`${p.desc} would destroy something — add --destructive if that is the point`, 2);
    }
    this.lease(`tap ${p.desc}`);
    if (long) {
      const [sx, sy] = this.pointAt(r.win, p.cx, p.cy);
      this.raise();
      this.touchPath(1.2, [[sx, sy]]);
    } else {
      this.tapAt(r.win, p.cx, p.cy);
      if (double) this.tapAt(r.win, p.cx, p.cy);
    }
    await this.after(destructive);
    return `${long ? 'long-pressed' : double ? 'double-tapped' : 'tapped'} ${p.desc}`;
  }

  /**
   * Type into the field named (tapped first), or wherever the caret is. Unless --append, the
   * field is cleared first: caret to the end, then delete — Mirroring has no reliable select-all.
   */
  async type(raw, text, { append = false, enter = false, secret = null } = {}) {
    // `type Password --secret X`: with a secret, a lone argument is the FIELD, not the text.
    if (secret && (raw === null || raw === undefined) && text) { raw = text; text = ''; }
    const r = await this.settle(3);
    this.requireUsable(r.texts, 'type');
    this.lease('type');
    let where = 'the focused field';
    if (raw !== null && raw !== undefined) {
      const p = this.resolve(raw, r);
      this.tapAt(r.win, p.cx, p.cy);
      await sleep(900);
      where = p.desc;
    }
    if (!append) {
      for (let i = 0; i < 60; i++) this.keyCode(124);
      for (let i = 0; i < 80; i++) this.keyCode(51);
    }
    const value = secret ? readSecret(secret) : String(text);
    this.keys(value, { delay: Number(process.env.IPHONE_KEY_DELAY) || (secret ? 0.25 : 0.12) });   // IPHONE_KEY_DELAY: some secure fields drop keys even at 0.25 s 
    if (enter) this.keyCode(36);
    await this.after(false);
    return secret ? `typed ${secret} (${value.length} characters) into ${where}` : `typed into ${where}${enter ? ', then Return' : ''}`;
  }

  async key(name, { times = 1 } = {}) {
    const K = { return: [36], enter: [36], tab: [48], escape: [53], esc: [53], space: [49], delete: [51], backspace: [51],
      left: [123], right: [124], down: [125], up: [126],
      home: [18, ['command']], switcher: [19, ['command']], spotlight: [20, ['command']] };
    const k = K[String(name).toLowerCase()];
    if (!k) throw new NavError(`unknown key "${name}" — ${Object.keys(K).join(', ')}`, 2);
    const r = this.read();
    this.requireUsable(r.texts, `press ${name}`);
    this.lease(`key ${name}`);
    for (let i = 0; i < times; i++) this.keyCode(k[0], k[1] || []);
    await this.after(false);
    return `pressed ${name}${times > 1 ? ` ×${times}` : ''}`;
  }

  /** Up/down: the wheel over the middle of the screen. Left/right: a finger flick (pages, carousels). */
  async scroll(direction, { by = null } = {}) {
    const dir = String(direction || 'down').toLowerCase();
    const r = this.read();
    this.requireUsable(r.texts, 'scroll');
    this.lease(`scroll ${dir}`);
    const { win } = r;
    if (dir === 'up' || dir === 'down') {
      const [sx, sy] = this.pointAt(win, win.w / 2, win.h / 2);
      this.raise();
      swift('click', ['move', String(sx), String(sy)]);
      swift('click', ['scroll', dir, String(Number(by) || 10)]);
    } else if (dir === 'left' || dir === 'right') {
      // A page turn: a quick flick across the lower-middle, where a home screen has no icons.
      const y = win.h * 0.8;
      const [a, b] = dir === 'left' ? [win.w * 0.9, win.w * 0.1] : [win.w * 0.1, win.w * 0.9];
      this.raise();
      this.touchPath(0.05, [this.pointAt(win, a, y), [...this.pointAt(win, b, y), 0]]);
    } else throw new NavError('scroll up, down, left or right', 2);
    await this.after(false);
    return `scrolled ${dir}`;
  }

  history() { return this.key('escape'); }

  async home() { return this.key('home'); }

  async connect() {
    const r = this.read();
    const btn = r.texts.find((t) => /^connect$/i.test(t.text));
    if (!btn) return 'nothing to connect — Mirroring is already showing the phone';
    this.tapAt(r.win, btn.cx, btn.cy);
    await sleep(6000);
    const c = classify(this.read().texts);
    if (c.state !== 'ok' && c.state !== 'edit-mode') throw new NavError(`still not connected (${c.state}) — the phone must be LOCKED for Mirroring to take over`, 3);
    return 'connected';
  }

  /** Leave home-screen edit mode. */
  async done() {
    const r = this.read();
    if (classify(r.texts).state !== 'edit-mode') return 'not in edit mode';
    const d = r.texts.find((t) => t.text === 'Done' && t.y < 70);
    this.tapAt(r.win, d.cx, d.cy);
    await this.settle();
    return 'left edit mode';
  }

  /** Open an app by name through Spotlight. */
  async open(name) {
    const r = this.read();
    this.requireUsable(r.texts, 'open an app');
    this.lease(`open ${name}`);
    this.keyCode(18, ['command']); await sleep(1200);
    this.keyCode(20, ['command']); await sleep(1200);
    this.keys(name);
    await sleep(2500);
    this.keyCode(36);
    await sleep(3000);
    await this.after(false);
    return `opened "${name}" from Spotlight (look to check it is the app you meant)`;
  }

  /**
   * Install a free app from the App Store, answering the Apple ID prompt from APPLE_PASSWORD.
   * Finishes when the result says Open.
   */
  async install(name, { secret = 'APPLE_PASSWORD', timeout = 180 } = {}) {
    let r = this.read();
    this.requireUsable(r.texts, 'install');
    this.lease(`install ${name}`);
    this.keyCode(18, ['command']); await sleep(1200);
    this.keyCode(20, ['command']); await sleep(1200);
    this.keys(name); await sleep(3500);
    r = this.read();
    if (r.texts.some((t) => /^open$/i.test(t.text))) return `"${name}" is already installed`;
    const get = r.texts.find((t) => /^get$/i.test(t.text));
    if (!get) throw new NavError(`no Get button for "${name}" — it may need its App Store page (shot to see), or be offloaded (cloud icon: tap it)`);
    this.tapAt(r.win, get.cx, get.cy); await sleep(3000);
    r = this.read();
    const inst = r.texts.find((t) => /^install$/i.test(t.text));
    if (inst) { this.tapAt(r.win, inst.cx, inst.cy); await sleep(4000); r = this.read(); }
    const pw = r.texts.find((t) => /^password$/i.test(t.text));
    if (pw) {
      this.tapAt(r.win, pw.cx, pw.cy); await sleep(800);
      this.keys(readSecret(secret), { delay: 0.3 });
      await sleep(800);
      r = this.read();
      const ok = r.texts.find((t) => /^confirm$/i.test(t.text));
      if (ok) this.tapAt(r.win, ok.cx, ok.cy);
    }
    const started = Date.now();
    while (Date.now() - started < timeout * 1000) {
      await sleep(4000);
      const t = this.read().texts;
      if (t.some((x) => /incorrect|try again/i.test(x.text))) throw new NavError(`the App Store refused the password in ${secret}`);
      if (t.some((x) => /^open$/i.test(x.text))) return `installed "${name}"`;
    }
    throw new NavError(`"${name}" did not finish installing within ${timeout}s — look`);
  }

  /** Where a home-screen label is, on this page. An icon sits ~30 points above its label. */
  findLabel(texts, label) {
    const want = label.toLowerCase();
    // OCR adds a stray mark either side of a label ("• Dreamehome", "Travell" with a badge
    // dot beside it), so allow one extra character at the end but never a different word.
    const norm = (t) => t.text.toLowerCase().replace(/^[•·]\s*/, '');
    // An offloaded app's cloud badge reads as one stray character before the name ("( Docs",
    // "4 Docs"), and a long name is cut short ("TNGeWa..." for TNG eWallet).
    const squash = (s) => s.replace(/[\s.…]/g, '');
    const fits = (n) => n === want || (n.length === want.length + 1 && n.startsWith(want) && !/\s/.test(n.slice(-1)))
      || (/(\.\.\.|…)$/.test(n) && squash(n).length >= 4 && squash(want).startsWith(squash(n)));
    const hits = texts.filter((t) => { const n = norm(t); return fits(n) || fits(n.replace(/^\S\s+/, '')); });
    return hits.length === 1 ? hits[0] : null;
  }

  /** Find a home-screen label on any page, starting from page 1; leaves that page showing. */
  async findOnPages(label, pages = 6) {
    const { win } = this.read();
    await this.toFirstPage();
    for (let p = 0; p < pages; p++) {
      const r = await this.settle(3);
      if (r.texts.some((t) => /^\W{0,2}\s*(q\s+)?app library$/i.test(t.text.trim()))) break;
      const hit = this.findLabel(r.texts, label);
      if (hit) return { r, hit };
      this.raise();
      this.touchPath(0.05, [this.pointAt(win, win.w * 0.9, win.h * 0.8), [...this.pointAt(win, win.w * 0.1, win.h * 0.8), 0]]);
      await sleep(1300);
    }
    return null;
  }

  /**
   * Take an app off the home screen and leave it in the App Library: hold it until its menu
   * shows (a short press that keeps moving a hair — a still press is read as no press), then
   * Remove App → Remove from Home Screen. "Delete App" is never touched, and a web bookmark,
   * whose menu offers only Delete, is refused.
   */
  async unpin(name) {
    let r = this.read();
    this.requireUsable(r.texts, 'remove an icon from the home screen');
    this.lease(`unpin ${name}`);
    const found = await this.findOnPages(name);
    if (!found) throw new NavError(`no icon labelled "${name}" on the home pages`);
    const { hit } = found;
    const [x, y] = this.pointAt(found.r.win, hit.cx, hit.cy - 28);
    this.raise();
    const [touchBin, touchPre] = swiftCmd('touch');
    execFileSync(touchBin, [...touchPre, 'hold'], { input: `down ${x} ${y} 0.05\nto ${x} ${y} 0.8\nup\n`, stdio: ['pipe', 'ignore', 'inherit'] });
    await sleep(1000);
    r = this.read();
    const menu = r.texts.find((t) => /^remove app$/i.test(t.text.trim()));
    if (!menu) {
      this.keyCode(53);
      const why = r.texts.some((t) => /delete bookmark/i.test(t.text)) ? 'it is a web bookmark — its menu only deletes it' : 'its menu did not open (look)';
      throw new NavError(`cannot unpin "${name}": ${why}`);
    }
    this.tapAt(r.win, menu.cx, menu.cy); await sleep(1200);
    r = this.read();
    const keep = r.texts.find((t) => /^remove from home screen$/i.test(t.text.trim()));
    if (!keep) {
      const cancel = r.texts.find((t) => /^cancel$/i.test(t.text.trim()));
      if (cancel) this.tapAt(r.win, cancel.cx, cancel.cy);
      throw new NavError(`no "Remove from Home Screen" for "${name}" — cancelled, nothing removed`);
    }
    this.tapAt(r.win, keep.cx, keep.cy);
    r = await this.settle(3);
    if (this.findLabel(r.texts, name)) throw new NavError(`"${name}" is still on the page — look`);
    return `removed "${name}" from the home screen (it stays in the App Library)`;
  }

  /**
   * The layout service (tools/iphone_layout.py) when the phone is on USB: exact,
   * instant, and the only way that works — see move(). Returns null when it cannot be used
   * (no USB phone, no pymobiledevice3), so the caller can fall back.
   */
  async folder(name, icons) {
    const via = await this.layoutService(['folder', name, ...icons]);
    if (via === null) throw new NavError('making a folder needs the iPhone on USB (and ~/.venvs/pmd3) — see tools/iphone_layout.py --help', 3);
    return via;
  }

  async layoutService(args) {
    const py = process.env.IPHONE_LAYOUT_PYTHON || path.join(os.homedir(), '.venvs/pmd3/bin/python');
    if (!fs.existsSync(py)) return null;
    let out;
    try {
      out = execFileSync(py, [LAYOUT_PY, ...args], { encoding: 'utf8', timeout: 90000 });
    } catch (e) {
      const said = `${e.stdout || ''}${e.stderr || ''}`.trim();
      if (/no iPhone on USB|pymobiledevice3 is missing/.test(said)) return null;
      throw new NavError(said.split('\n')[0] || e.message);
    }
    // Writing a layout puts every App-Library-only app back on the home screen (the service
    // cannot see them). Put each back where it was.
    const m = out.match(/^SURFACED (.*)$/m);
    const lines = out.split('\n').filter((l) => l && !l.startsWith('SURFACED '));
    if (m) {
      for (const n of JSON.parse(m[1])) {
        try { lines.push(`  ${await this.unpin(n)}`); } catch (e) { lines.push(`  ✗ ${e.message}`); }
      }
      await this.toFirstPage();
    }
    return lines.join('\n').replace(/^✓ /, '');
  }

  /**
   * Put a home-screen icon into a folder, on any page. With the phone on USB this goes through
   * the layout service (exact). Otherwise it drags — which over Mirroring has never once
   * worked: the icon lifts, ignores the pointer and falls back ~0.6 s later (2026-11-18).
   * The drag code is kept for a phone that is not on USB. Holds the icon, turns pages at the edge
   * until the folder is in view, aims at where the folder IS, and drops only when the folder
   * that opened has the right title. See rule 4.
   */
  async move(icon, { into, pages = 6 } = {}) {
    if (!into) throw new NavError('move "<icon>" --into "<folder>"', 2);
    const viaUsb = await this.layoutService(['move', icon, '--into', into]);
    if (viaUsb !== null) return viaUsb;
    let r = this.read();
    this.requireUsable(r.texts, 'move an icon');
    this.lease(`move ${icon} into ${into}`);
    const { win } = r;
    const W = win.w; const H = win.h;
    this.flags.edit = true;               // this command arranges icons; edit mode is expected

    // Find both, starting from page 1.
    await this.toFirstPage();
    let iconPage = -1; let folderPage = -1;
    for (let p = 0; p < pages && (iconPage < 0 || folderPage < 0); p++) {
      r = await this.settle(3);
      // Past the last page is the App Library, whose CATEGORY labels (Travel, Social…) read
      // exactly like folders. Searching it once found "Travel" there and refused the move.
      if (r.texts.some((t) => /^\W{0,2}\s*(q\s+)?app library$/i.test(t.text.trim()))) break;
      if (iconPage < 0 && this.findLabel(r.texts, icon)) iconPage = p;
      if (folderPage < 0 && this.findLabel(r.texts, into)) folderPage = p;
      if (iconPage >= 0 && folderPage >= 0) break;
      this.raise();   // as `scroll` does: a flick sent to a window not in front is lost
      this.touchPath(0.05, [this.pointAt(win, W * 0.9, H * 0.8), [...this.pointAt(win, W * 0.1, H * 0.8), 0]]);
      await sleep(1300);
    }
    if (iconPage < 0) throw new NavError(`no icon labelled "${icon}" on the first ${pages} home pages`);
    if (folderPage < 0) throw new NavError(`no folder labelled "${into}" on the first ${pages} home pages`);
    if (iconPage < folderPage) throw new NavError(`"${icon}" is on a page before "${into}" — carrying rightward is not supported yet; move the folder first`);

    // Go to the icon's page.
    await this.toFirstPage();
    for (let p = 0; p < iconPage; p++) {
      this.raise();   // as `scroll` does: a flick sent to a window not in front is lost
      this.touchPath(0.05, [this.pointAt(win, W * 0.9, H * 0.8), [...this.pointAt(win, W * 0.1, H * 0.8), 0]]);
      await sleep(1300);
    }
    r = await this.settle(3);
    const lab = this.findLabel(r.texts, icon);
    if (!lab) throw new NavError(`lost "${icon}" after turning to its page — look`);

    // Edit mode first, from a long press on empty space low on the page (no icon lives there),
    // so the press on the icon below picks it up instead of opening its quick-action menu.
    this.raise();
    this.touchPath(1.6, [this.pointAt(win, W / 2, H * 0.8)]);
    await sleep(1500);

    const [touchBin, touchPre] = swiftCmd('touch');
    const finger = spawn(touchBin, [...touchPre, 'hold'], { stdio: ['pipe', 'ignore', 'inherit'] });
    finger.stdin.on('error', () => {});   // it exits on "up"; a late line must not crash us
    const say = (line) => { if (!finger.stdin.destroyed) finger.stdin.write(`${line}\n`); };
    const at = (x, y) => this.pointAt(win, x, y).join(' ');
    let dropped = false;
    try {
      this.raise();
      say(`down ${at(lab.cx, lab.cy - 28)} 0.9`);
      say(`to ${at(lab.cx + 10, lab.cy - 16)} 0.4`);
      say(`to ${at(W / 2, H * 0.8)} 0.6`);
      await sleep(4000);                  // touch.swift compiles on first run
      // Turn pages until the folder is in view.
      for (let turned = 0; turned <= iconPage - folderPage + 1; turned++) {
        const now = this.read();
        if (this.findLabel(now.texts, into)) break;
        say(`to ${at(3, H * 0.8)} 2.6`);
        await sleep(3000);
        say(`to ${at(W / 2, H * 0.8)} 0.6`);
        await sleep(900);
      }
      // Aim at where the folder is NOW; check the title of what opens; retry a few times.
      for (let attempt = 0; attempt < 4 && !dropped; attempt++) {
        const now = this.read();
        const f = this.findLabel(now.texts, into);
        if (!f) { say(`to ${at(W / 2, H * 0.8)} 1.0`); await sleep(1300); continue; }
        say(`to ${at(f.cx, H * 0.8)} 0.4`);
        say(`to ${at(f.cx, f.cy - 22)} 0.3`);
        say(`to ${at(f.cx, f.cy - 28)} 2.4`);
        await sleep(4200);
        const open = this.read();
        const title = folderTitle(open.texts);
        if (title.toLowerCase().startsWith(into.toLowerCase().slice(0, 4)) && title.toLowerCase().endsWith(into.toLowerCase().slice(-3))) {
          say(`to ${at(W / 2, H * 0.45)} 0.8`);
          say('up');
          dropped = true;
        } else {
          say(`to ${at(W / 2, H * 0.8)} 1.2`);   // out of whatever opened; it closes
          await sleep(1600);
        }
      }
    } finally {
      if (!dropped) { say(`to ${at(W / 2, H * 0.8)} 0.4`); say('up'); }
      finger.stdin.end();
      await new Promise((res) => finger.on('exit', res));
    }
    await sleep(1500);
    r = this.read();
    // close the folder (tap above the dock, on no icon) and leave edit mode
    this.tapAt(r.win, W * 0.85, H * 0.78); await sleep(1200);
    await this.done();
    if (!dropped) throw new NavError(`could not get "${icon}" into "${into}" — it was put down on an empty spot instead. Look.`);
    return `moved "${icon}" into "${into}"`;
  }

  async wait(text, { gone = false, timeout = 20 } = {}) {
    const want = String(text).toLowerCase();
    const started = Date.now();
    while (Date.now() - started < timeout * 1000) {
      const has = this.read().texts.some((t) => t.text.toLowerCase().includes(want));
      if (has !== gone) return gone ? `"${text}" is gone` : `"${text}" is on the screen`;
      await sleep(1000);
    }
    throw new NavError(gone ? `"${text}" was still there after ${timeout}s` : `"${text}" did not appear within ${timeout}s`);
  }
}
