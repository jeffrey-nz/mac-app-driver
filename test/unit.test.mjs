// The parts that need no phone and no screen. The Swift helpers are compiled, not run.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as I from '../lib/IphoneSurface.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mad-'));
const words = (...pairs) => pairs.map(([text, y = 300, h = 14]) => ({ text, x: 20, y, w: 100, h, cx: 70, cy: y + h / 2 }));

test('"iPhone in Use", a locked Mac and a connecting window all stop input', () => {
  assert.strictEqual(I.classify(words(['iPhone in Use'], ['Connect'])).state, 'in-use');
  assert.strictEqual(I.classify(words(['iPhone Mirroring Is Locked'])).state, 'mac-locked');
  assert.strictEqual(I.classify(words(['Connecting to'], ['iPhone 11'])).state, 'connecting');
});

test('a remove/delete confirmation is recognised as one', () => {
  assert.strictEqual(I.classify(words(['Remove “Camera”?'], ['Remove from Home Screen'], ['Cancel'])).state, 'danger-dialog');
  assert.strictEqual(I.classify(words(['Are you sure you want to delete'], ['Delete eSIM'])).state, 'danger-dialog');
  assert.strictEqual(I.classify(words(['Delete 3 Photos'], ['Cancel'])).state, 'danger-dialog');
  assert.strictEqual(I.classify(words(['Delete eSIM'], ['Turn On This Line'])).state, 'ok', 'a button, not a question');
});

test('the home screen in edit mode is its own state', () => {
  assert.strictEqual(I.classify(words(['Edit', 30], ['Done', 30], ['Clock', 150], ['Q Search', 610])).state, 'edit-mode');
  assert.strictEqual(I.classify(words(['Clock', 150], ['Q Search', 610])).state, 'ok');
});

test('delete / remove / erase / reset / sign out are destructive words; ordinary buttons are not', () => {
  for (const s of ['Delete eSIM', 'Remove from Home Screen', 'Erase All Content', 'Reset', 'Sign Out', 'Log out']) assert.ok(I.DESTRUCTIVE.test(s), s);
  for (const s of ['Done', 'Install', 'Download', 'Cancel', 'Removal of tariffs']) assert.ok(!I.DESTRUCTIVE.test(s), s);
});

test('a folder title is the big label near the top', () => {
  assert.strictEqual(I.folderTitle(words(['Utilities', 100, 22], ['Wallet', 330, 11])), 'Utilities');
  assert.strictEqual(I.folderTitle(words(['Clock', 160, 11])), '');
});

test('a clock tick is not a screen change', () => {
  assert.ok(I.sameScreen(words(['4:30'], ['Done']), words(['4:31'], ['Done'])));
  assert.ok(!I.sameScreen(words(['Done']), words(['Edit'])));
});

test('a home-screen label is found through a cloud badge and a cut-short name', () => {
  const find = (texts, name) => I.IphoneSurface.prototype.findLabel.call(null, words(...texts.map((t) => [t])), name);
  assert.ok(find(['( Docs', 'Games'], 'Docs'));
  assert.ok(find(['4 Docs'], 'Docs'));
  assert.ok(find(['4 TNGeWa...', 'Preview'], 'TNG eWallet'));
  assert.ok(find(['Travell'], 'Travel'));
  assert.ok(!find(['Travel Money'], 'Travel'));
  assert.ok(!find(['Ma...'], 'Mail'));
});

test('the lease refuses another holder and lets the same one renew', () => {
  const f = path.join(tmp, 'iphone.lease.json');
  I.takeIphoneLease('a', 'tap', { file: f });
  I.takeIphoneLease('a', 'tap again', { file: f });
  assert.throws(() => I.takeIphoneLease('b', 'tap', { file: f }), (e) => e.code === 3 && /"a"/.test(e.message));
  assert.match(I.releaseIphoneLease('b', { file: f }), /left alone/);
  assert.match(I.releaseIphoneLease('a', { file: f }), /released/);
});

test('a secret comes from .env without quotes; a missing one is a usage error', () => {
  const env = path.join(tmp, '.env');
  fs.writeFileSync(env, 'OTHER=x\nMAD_TEST_SECRET="p@ss w0rd"\n');
  assert.strictEqual(I.readSecret('MAD_TEST_SECRET', env), 'p@ss w0rd');
  assert.throws(() => I.readSecret('MAD_TEST_ABSENT', env), (e) => e.code === 2);
});

test('the home-screen layout edits (move, folder, tidy) behave, without a phone', { skip: spawnSync('python3', ['--version']).status !== 0 && 'no python3' }, () => {
  const r = spawnSync('python3', [path.join(root, 'tools/iphone_layout.py'), 'selftest'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('--help describes each command and runs nothing', () => {
  for (const bin of ['mac-app.mjs', 'iphone.mjs']) {
    const r = spawnSync(process.execPath, [path.join(root, 'bin', bin), 'click', 'Finder', 'Delete', '--apply', '--help'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /--destructive|--apply/);
    assert.doesNotMatch(r.stdout, /clicked|✓/);
  }
});

test('Escape-to-stop finds its Swift watcher and starts it', { skip: process.platform === 'win32' && 'needs sh' }, () => {
  // Off a Mac the watcher is never started, so pretend to be one and stand in a fake swiftc
  // that "compiles" escwatch.swift into a script that just waits on stdin, as the real one does.
  const fake = fs.mkdtempSync(path.join(tmp, 'swiftc-'));
  fs.writeFileSync(path.join(fake, 'swiftc'), '#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf \'#!/bin/sh\\ncat >/dev/null\\n\' > "$2" && chmod +x "$2"\n', { mode: 0o755 });
  const probe = "Object.defineProperty(process, 'platform', { value: 'darwin' });"
    + `const { armEscape } = await import(${JSON.stringify(path.join(root, 'lib', 'escape.mjs'))});`
    + 'console.log(armEscape().on ? "ARMED" : "OFF");';
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8',
    env: { ...process.env, HOME: fake, PATH: `${fake}${path.delimiter}${process.env.PATH}`, MAC_APP_NO_ESCAPE: '' } });
  assert.doesNotMatch(r.stderr, /unavailable/, r.stderr);
  assert.match(r.stdout, /ARMED/);
});

test('a Swift helper is compiled once and then run from the cache', { skip: process.platform === 'win32' && 'needs sh' }, () => {
  // A stand-in swiftc that counts its runs and "compiles" a helper into a script echoing its args.
  const fake = fs.mkdtempSync(path.join(tmp, 'swiftc-cache-'));
  fs.writeFileSync(path.join(fake, 'swiftc'), '#!/bin/sh\necho x >> "$HOME/compiled"\nwhile [ "$1" != "-o" ]; do shift; done\nprintf \'#!/bin/sh\\necho "ran $*"\\n\' > "$2" && chmod +x "$2"\n', { mode: 0o755 });
  const probe = `const { runSwift } = await import(${JSON.stringify(path.join(root, 'lib', 'swift.mjs'))});`
    + "process.stdout.write(runSwift('click', ['move', '1', '2']) + runSwift('click', ['3', '4']));";
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8',
    env: { ...process.env, HOME: fake, PATH: `${fake}${path.delimiter}${process.env.PATH}` } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'ran move 1 2\nran 3 4\n');
  assert.strictEqual(fs.readFileSync(path.join(fake, 'compiled'), 'utf8'), 'x\n', 'compiled once, not on every call');
});

test('every Swift helper compiles', { skip: process.platform !== 'darwin' && 'macOS only', timeout: 300000 }, () => {
  for (const f of fs.readdirSync(path.join(root, 'swift'))) {
    const r = spawnSync('swiftc', ['-O', '-o', path.join(tmp, f.replace('.swift', '')), path.join(root, 'swift', f)], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `${f}: ${r.stderr}`);
  }
});
