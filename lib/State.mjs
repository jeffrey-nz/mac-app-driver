// What one session remembers between commands.
//
// Every command is its own process, and the thing it acts on outlives it: the browser tab
// it opened, the dialog it left showing, the numbered list. That goes in one
// small JSON file per session, in the temp directory — it is rewritten, never appended to, and so
// is the session's screenshot, so nothing here grows.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_DIR = process.env.MAC_APP_STATE_DIR || path.join(os.tmpdir(), 'mac-app-driver');

const safe = (name) => String(name).replace(/[^\w.-]/g, '_');

export function statePath(session) {
  return path.join(STATE_DIR, `${safe(session)}.json`);
}

export function loadState(session) {
  try {
    return JSON.parse(fs.readFileSync(statePath(session), 'utf8'));
  } catch {
    return {};
  }
}

export function saveState(session, state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const file = statePath(session);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

/** Where a session's screenshot of one surface goes when no path is given. */
export function shotPath(session, surface) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  return path.join(STATE_DIR, `${safe(session)}-${surface}.png`);
}
