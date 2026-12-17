// The Swift helpers in swift/, compiled once and shared by `mac-app` and `iphone`.
//
// `swift file.swift` recompiles on EVERY call: a look is three of them, ~10 s each on an 8 GB
// Mac, and minutes each when the machine is in swap. So each helper is built with swiftc into
// a cache and the binary is run instead; if swiftc fails, the interpreter still works.
//
// The binary is keyed by a hash of the source, not its mtime: npm packs every file with the same
// fixed mtime, so an mtime key would keep running a binary built from an older version's source
// after an upgrade.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SWIFT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'swift');
const BIN_DIR = path.join(os.homedir(), 'Library/Caches/mac-app-driver-swift');

/** [command, leading args] that run helper `name`: the cached binary, or the interpreter. */
export function swiftCmd(name) {
  const src = path.join(SWIFT, `${name}.swift`);
  const hash = crypto.createHash('sha1').update(fs.readFileSync(src)).digest('hex').slice(0, 12);
  const bin = path.join(BIN_DIR, `${name}-${hash}`);
  if (!fs.existsSync(bin)) {
    try {
      fs.mkdirSync(BIN_DIR, { recursive: true });
      execFileSync('swiftc', ['-O', '-o', bin, src], { stdio: 'ignore' });
    } catch { return ['swift', [src]]; }
  }
  return [bin, []];
}

/** Run helper `name` with `args`; returns its stdout as text. */
export function runSwift(name, args, opts = {}) {
  const [cmd, pre] = swiftCmd(name);
  return execFileSync(cmd, [...pre, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}
