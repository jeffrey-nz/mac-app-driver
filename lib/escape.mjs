/**
 * Press Escape to stop: the kill switch for automation that drives this Mac's real mouse and
 * keyboard (`mac-app`, `iphone`). While such a command acts, the person at the Mac cannot
 * use either, so they need one key that always takes the machine back.
 *
 *   import { armEscape } from './escape.mjs';
 *   const esc = armEscape();      // once, before the first synthetic input; idempotent
 *   esc.mute(1500);               // before typing an Escape of our own (belt and braces)
 *
 * The watcher (swift/escwatch.swift) polls the hardware key state and, on Escape, lifts the
 * mouse button, kills this process and everything it started, and says so. It ends by itself
 * when this process does. MAC_APP_NO_ESCAPE=1 turns it off (e.g. on a Mac nobody sits at).
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The helpers live in swift/ at the package root, beside lib/, not inside it.
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'swift', 'escwatch.swift');
const BIN_DIR = path.join(os.homedir(), 'Library/Caches/mac-app-driver-swift');
let armed = null;

function binary() {
  const bin = path.join(BIN_DIR, `escwatch-${Math.floor(fs.statSync(SRC).mtimeMs)}`);
  if (!fs.existsSync(bin)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    execFileSync('swiftc', ['-O', '-o', bin, SRC], { stdio: 'ignore' });
  }
  return bin;
}

export function armEscape() {
  if (armed) return armed;
  const off = { mute() {}, on: false };
  if (process.platform !== 'darwin' || process.env.MAC_APP_NO_ESCAPE === '1') return (armed = off);
  let child;
  try {
    child = spawn(binary(), [String(process.pid)], { stdio: ['pipe', 'ignore', 'inherit'] });
  } catch (e) {
    process.stderr.write(`(Escape-to-stop is unavailable: ${e.message})\n`);
    return (armed = off);
  }
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.unref();
  child.stdin.unref?.();
  armed = { on: true, mute(ms) { if (!child.stdin.destroyed) child.stdin.write(`mute ${ms}\n`); } };
  return armed;
}
