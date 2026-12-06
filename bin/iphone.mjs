#!/usr/bin/env node
/**
 * iphone: drive your iPhone from the Mac through iPhone Mirroring, by reading the screen.
 *
 *   iphone <command> [arguments] [--flags]
 *
 * LOOKING (changes nothing)
 *   look [word]              the screen as a numbered list of what can be tapped
 *   text                     the words on the screen
 *   shot [file]              a screenshot of the Mirroring window
 *   wait "<text>" [--gone] [--timeout 20]
 *
 * ACTING: each prints what it did and then the new screen (--quiet for just the first line)
 *   click <target>           also --long (a long press), --double
 *   type [<target>] "<text>" --append, --enter
 *   type <target> --secret NAME   the value of $NAME (or NAME= in ./.env); only its length is printed
 *   key <key>                home, escape, return, tab, up, down, cmd+3 …
 *   scroll <up|down|left|right> [--by <clicks>]
 *   back · home · done (leave edit mode) · connect (after "iPhone in Use"; the phone must be locked)
 *   open "<App>"             open an app by name through Spotlight
 *   install "<App>"          a free App Store app; the Apple ID prompt is answered from APPLE_PASSWORD
 *   unpin "<icon>"           remove an app from the home screen; it stays in the App Library
 *   move "<icon>" --into "<folder>"   put a home-screen icon into a folder, from any page
 *   folder "<name>" "<icon>" "<icon>"…   make a folder (iPhone on USB, pymobiledevice3)
 *   release                  give the lease back
 *
 * SAFETY
 *   --destructive            required to tap Delete / Remove / Erase / Reset / Sign out. A
 *                            delete or remove question nobody asked for is answered Cancel.
 *   Every target is re-found on a fresh read just before the tap; edit mode refuses taps.
 *   Press Escape on the Mac at any time to stop and get the mouse and keyboard back.
 *   A lease keeps two agents from tapping at once; --session <name> names this one.
 *
 * A TARGET is a number from the last look (7), the visible words (Settings), or a point in
 * window coordinates (@120,340). Words that fit two things are an error listing them.
 * Exit codes: 0 done · 1 the action failed · 2 usage · 3 blocked (locked, in use, leased).
 */
import '../lib/help.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { loadState, saveState, shotPath } from '../lib/State.mjs';
import { IphoneSurface } from '../lib/IphoneSurface.mjs';
import { formatView, NavError } from '../lib/Targets.mjs';

const VALUE_FLAGS = new Set(['session', 'by', 'timeout', 'times', 'into', 'secret', 'pages']);

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const name = a.slice(2);
      if (VALUE_FLAGS.has(name)) {
        if (argv[i + 1] === undefined) throw new NavError(`--${name} needs a value`, 2);
        flags[name] = argv[++i];
      } else flags[name] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

const need = (value, what) => {
  if (value === undefined || value === '') throw new NavError(`${what}: see \`iphone --help\``, 2);
  return value;
};

async function main() {
  if (process.platform !== 'darwin') throw new NavError('iPhone Mirroring is a macOS app: this runs on a Mac only', 3);
  const { flags, pos } = parseArgs(process.argv.slice(2));
  const [cmd = 'look', ...args] = pos;
  const session = flags.session || process.env.IPHONE_SESSION || 'default';
  const state = loadState(session);
  const surface = new IphoneSurface(state, { session, flags });

  const show = async (line) => {
    if (line) console.log(`✓ ${line}`);
    if (flags.quiet) return;
    if (line) console.log('');
    console.log(formatView(await surface.view()));
  };

  try {
    switch (cmd) {
      case 'look':
      case 'find':
        console.log(formatView(await surface.view(), { all: Boolean(flags.all), filter: args.join(' ') }));
        break;
      case 'text':
        console.log(await surface.text());
        break;
      case 'shot': {
        const file = path.resolve(args[0] || shotPath(session, 'iphone'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await surface.shot(file);
        console.log(`✓ screenshot: ${file}`);
        break;
      }
      case 'wait':
        console.log(`✓ ${await surface.wait(need(args[0], 'wait for what text?'), { gone: Boolean(flags.gone), timeout: Number(flags.timeout) || 20 })}`);
        break;
      case 'click':
      case 'tap':
        await show(await surface.click(need(args[0], 'tap what?'), flags));
        break;
      case 'type': {
        need(args[0], 'type what?');
        const [target, text] = args.length >= 2 ? [args[0], args.slice(1).join(' ')] : [null, args[0]];
        await show(await surface.type(target, text, flags));
        break;
      }
      case 'key':
      case 'press':
        await show(await surface.key(need(args[0], 'press which key?'), { times: Number(flags.times) || 1 }));
        break;
      case 'scroll':
        await show(await surface.scroll(args[0] || 'down', flags));
        break;
      case 'back':
        await show(await surface.history(-1));
        break;
      case 'home':
        await show(await surface.home());
        break;
      case 'done':
        await show(await surface.done());
        break;
      case 'connect':
        await show(await surface.connect());
        break;
      case 'open':
        await show(await surface.open(need(args.join(' '), 'open which app?')));
        break;
      case 'install':
        await show(await surface.install(need(args.join(' '), 'install which app?'), { secret: flags.secret || 'APPLE_PASSWORD', timeout: Number(flags.timeout) || 180 }));
        break;
      case 'unpin':
        await show(await surface.unpin(need(args.join(' '), 'unpin which icon?')));
        break;
      case 'folder':
        await show(await surface.folder(need(args[0], 'folder "<name>" "<icon>" "<icon>"…'), args.slice(1)));
        break;
      case 'move':
        await show(await surface.move(need(args.join(' '), 'move which icon?'), { into: flags.into, pages: Number(flags.pages) || 6 }));
        break;
      case 'release':
        console.log(`✓ ${await surface.release()}`);
        break;
      case 'who':
        console.log(`iPhone Mirroring: this session takes the lease as "${surface.holder}"`);
        break;
      default:
        throw new NavError(`no command "${cmd}": see \`iphone --help\``, 2);
    }
    return 0;
  } finally {
    saveState(session, state);
    surface.close();
  }
}

main().then((code) => process.exit(code), (e) => {
  console.error(`✗ ${e.message}`);
  process.exit(e instanceof NavError ? e.code : 1);
});
