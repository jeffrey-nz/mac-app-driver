#!/usr/bin/env python3
"""iphone_layout — read and rearrange the iPhone's home screen as data, over USB.

    iphone-layout show                         # dock, pages and folders, as a list
    iphone-layout move "Trips" --into "Travel" # into a folder (any page)
    iphone-layout move "Google Photos" --page 1  # loose, onto a page (end of it)
    iphone-layout folder "Languages" "Pleco" "Shirabe Jisho"   # new folder, page of the first icon
    iphone-layout tidy                         # pack folder pages 9 to a page, drop empty pages
    iphone-layout restore <backup.plist>       # put back a saved layout
    iphone-layout --dry-run move …             # print the result, write nothing

WHY THIS EXISTS. Dragging an icon over iPhone Mirroring cannot be done with synthetic mouse
events: the icon lifts, ignores the pointer, and falls back about 0.6 s later, every time
(measured 2026-11-18, with every event field a real mouse sets). Each
failed `nav iphone move` also left a mess: Travel ended up with seven folder pages holding
one app each. SpringBoard has a lockdown service that hands out the whole layout as a plist
and accepts a new one (com.apple.springboardservices get/setIconState), which is what Apple
Configurator uses. Through it a move is exact and instant.

NEEDS: the iPhone connected by USB and trusting this Mac, and pymobiledevice3 in
~/.venvs/pmd3 (`python3 -m venv ~/.venvs/pmd3 && ~/.venvs/pmd3/bin/pip install
--only-binary=cryptography pymobiledevice3`; the plain install fails building cryptography
on some Macs).

SAFETY. Every write saves the current layout to ~/.mac-app-driver-backups/ first and prints the
path, and only icons the command names change place. Names are matched whole (case and
spacing ignored); a name that fits two icons is refused. The layout is read back after the
write and the move is checked, because SpringBoard silently drops an icon it cannot place.
"""
import sys

if any(a in ('-h', '--help') for a in sys.argv[1:]) or len(sys.argv) < 2:
    print(__doc__.strip())
    sys.exit(0)

import asyncio
import copy
import os
import plistlib
import re
import time

FOLDER_PAGE = 9      # icons per folder page on an iPhone
HOME_PAGE = 24       # icons per home page (6 rows of 4); larger widgets count more, so this is a cap, not exact
BACKUPS = os.path.expanduser('~/.mac-app-driver-backups')


class LayoutError(Exception):
    pass


def norm(s):
    return re.sub(r'[\s‎‏’\'’]+', ' ', str(s or '')).strip().lower()


def is_folder(i):
    return isinstance(i, dict) and i.get('listType') == 'folder'


def label(i):
    if not isinstance(i, dict):
        return '?'
    return i.get('displayName') or i.get('displayIdentifier') or i.get('bundleIdentifier') or '?'


def walk(state):
    """Yield (container_list, index, item, where) for every icon, folders' contents included."""
    for p, page in enumerate(state):
        where = 'dock' if p == 0 else f'page {p}'
        for n, item in enumerate(page):
            yield page, n, item, where
            if is_folder(item):
                for fl in item.get('iconLists', []):
                    for m, sub in enumerate(fl):
                        yield fl, m, sub, f'{where} › {label(item)}'


def find(state, name, *, folders=False):
    want = norm(name)
    # A label can have two lines ("Shirabe Jisho\nJapanese"); the first line alone is its name too.
    hits = [(c, n, i, w) for c, n, i, w in walk(state)
            if want in (norm(label(i)), norm(label(i).split('\n')[0])) and (is_folder(i) == folders)]
    if not hits:
        kind = 'folder' if folders else 'icon'
        close = sorted({label(i) for _, _, i, _ in walk(state) if want[:4] and norm(label(i)).startswith(want[:4])})
        raise LayoutError(f'no {kind} called "{name}"' + (f' (close: {", ".join(close)})' if close else ''))
    if len(hits) > 1:
        raise LayoutError(f'"{name}" fits {len(hits)} {"folders" if folders else "icons"}: ' +
                          '; '.join(w for _, _, _, w in hits))
    return hits[0]


def take(state, name):
    c, n, item, where = find(state, name)
    c.pop(n)
    return item, where


def pack_folder(f):
    flat = [x for l in f.get('iconLists', []) for x in l]
    f['iconLists'] = [flat[i:i + FOLDER_PAGE] for i in range(0, len(flat), FOLDER_PAGE)] or [[]]


def tidy(state):
    for p in state[1:]:
        for i in p:
            if is_folder(i):
                pack_folder(i)
    # a folder left empty disappears on the phone too; an empty home page is dropped
    for p in state[1:]:
        p[:] = [i for i in p if not (is_folder(i) and not any(i['iconLists']))]
    state[1:] = [p for p in state[1:] if p] or [[]]


def describe(state):
    out = []
    for p, page in enumerate(state):
        out.append('dock' if p == 0 else f'page {p}')
        for i in page:
            if is_folder(i):
                pages = i.get('iconLists', [])
                inside = ' | '.join(', '.join(label(x) for x in l) for l in pages)
                out.append(f'  [{label(i)}] ({sum(map(len, pages))} in {len(pages)} page{"s" if len(pages) != 1 else ""}): {inside}')
            else:
                out.append(f'  {label(i)}')
    return '\n'.join(out)


# ── commands (pure: state in, state changed, a sentence out) ──

def cmd_move(state, icon, into=None, page=None):
    if into is None and page is None:
        raise LayoutError('move "<icon>" --into "<folder>"  or  --page <n>')
    if into is not None:
        _, _, folder, fwhere = find(state, into, folders=True)
        item, where = take(state, icon)
        lists = folder.setdefault('iconLists', [[]])
        if not lists or len(lists[-1]) >= FOLDER_PAGE:
            lists.append([])
        lists[-1].append(item)
        pack_folder(folder)
        return f'moved "{label(item)}" ({where}) into [{label(folder)}] ({fwhere})'
    page = int(page)
    if page < 1:
        raise LayoutError('--page counts from 1 (the dock is not a page)')
    item, where = take(state, icon)
    while len(state) <= page:
        state.append([])
    if len(state[page]) >= HOME_PAGE:
        raise LayoutError(f'page {page} is full')
    state[page].append(item)
    return f'moved "{label(item)}" ({where}) to the end of page {page}'


def cmd_folder(state, name, icons):
    if len(icons) < 2:
        raise LayoutError('a new folder needs at least two icons')
    for _, _, i, _ in walk(state):
        if is_folder(i) and norm(label(i)) == norm(name):
            raise LayoutError(f'a folder called "{name}" exists already — use move --into')
    # the folder goes where the first icon is
    c, n, first, where = find(state, icons[0])
    if ' › ' in where:
        raise LayoutError(f'"{icons[0]}" is inside a folder ({where}); a folder cannot hold a folder')
    folder = {'listType': 'folder', 'displayName': name, 'iconLists': [[]]}
    c[n] = folder
    folder['iconLists'][0].append(first)
    for other in icons[1:]:
        item, _ = take(state, other)
        folder['iconLists'][0].append(item)
    pack_folder(folder)
    return f'made [{name}] on {where} with {", ".join(label(x) for x in folder["iconLists"][0])}'


def selftest():
    """The pure edits, without a phone (npm test runs this)."""
    app = lambda n: {'displayName': n, 'displayIdentifier': 'id.' + n}  # noqa: E731
    fold = lambda n, *pages: {'listType': 'folder', 'displayName': n, 'iconLists': [list(p) for p in pages]}  # noqa: E731
    s = [[app('Phone')], [app('Trips'), fold('Travel', [app('Uber')] * 5, [app('KLM')], [app('Grab')]),
                          app('Shirabe Jisho\nJapanese'), app('Pleco')], [app('Google Photos')]]
    cmd_move(s, 'trips', into='TRAVEL')
    tidy(s)
    travel = s[1][0]
    assert [len(p) for p in travel['iconLists']] == [8], travel['iconLists']   # one-app pages packed
    assert travel['iconLists'][0][-1]['displayName'] == 'Trips'
    cmd_folder(s, 'Languages', ['Pleco', 'Shirabe Jisho'])                     # first line of a 2-line label
    lang = find(s, 'Languages', folders=True)[2]
    assert [label(x) for x in lang['iconLists'][0]] == ['Pleco', 'Shirabe Jisho\nJapanese']
    assert s[1].index(lang) == 1, 'the folder takes the first icon\'s place'
    cmd_move(s, 'Google Photos', page=1)
    tidy(s)
    assert len(s) == 2, 'the emptied page 2 is dropped'
    for bad, why in ((lambda: cmd_move(s, 'Nope', into='Travel'), 'no icon'),
                     (lambda: cmd_move(s, 'Pleco', into='Nope'), 'no folder'),
                     (lambda: cmd_folder(s, 'Travel', ['Phone', 'Google Photos']), 'exists already')):
        try:
            bad()
            raise AssertionError(f'should refuse: {why}')
        except LayoutError as e:
            assert why in str(e), e
    s2 = [[], [app('Mail'), fold('A', [app('Mail')])]]
    try:
        find(s2, 'Mail')
        raise AssertionError('two Mails should be refused')
    except LayoutError as e:
        assert 'fits 2' in str(e)
    print('iphone_layout: selftest passed')
    return 0


# ── device ──

async def device():
    try:
        from pymobiledevice3.lockdown import create_using_usbmux
        from pymobiledevice3.services.springboard import SpringBoardServicesService
    except ImportError:
        raise LayoutError('pymobiledevice3 is missing — run this with ~/.venvs/pmd3/bin/python (see --help)')
    try:
        ld = await create_using_usbmux()
    except Exception as e:  # noqa: BLE001 — any failure here means "no phone", said plainly
        raise LayoutError(f'no iPhone on USB that trusts this Mac ({type(e).__name__}: {e})')
    return SpringBoardServicesService(ld)


def backup(state):
    os.makedirs(BACKUPS, exist_ok=True)
    p = os.path.join(BACKUPS, f'iphone-layout-{time.strftime("%Y%m%d-%H%M%S")}.plist')
    with open(p, 'wb') as f:
        plistlib.dump(state, f)
    return p


def positions(state):
    return {label(i): w for _, _, i, w in walk(state) if not is_folder(i)}


async def main(argv):
    dry = '--dry-run' in argv
    argv = [a for a in argv if a != '--dry-run']
    cmd, rest = argv[0], argv[1:]

    def opt(flag):
        if flag in rest:
            k = rest.index(flag)
            v = rest[k + 1] if k + 1 < len(rest) else None
            del rest[k:k + 2]
            return v
        return None

    if cmd == 'selftest':
        return selftest()
    sb = await device()
    state = await sb.get_icon_state()
    if cmd == 'show':
        print(describe(state))
        return 0
    before = copy.deepcopy(state)
    if cmd == 'move':
        into, page = opt('--into'), opt('--page')
        if len(rest) != 1:
            raise LayoutError('move takes one icon name')
        said = cmd_move(state, rest[0], into=into, page=page)
    elif cmd == 'folder':
        if len(rest) < 3:
            raise LayoutError('folder "<name>" "<icon>" "<icon>" …')
        said = cmd_folder(state, rest[0], rest[1:])
    elif cmd == 'tidy':
        said = 'packed folder pages and dropped empty pages'
    elif cmd == 'restore':
        if len(rest) != 1:
            raise LayoutError('restore <backup.plist>')
        with open(rest[0], 'rb') as f:
            state = plistlib.load(f)
        said = f'restored {rest[0]}'
    else:
        raise LayoutError(f'unknown command "{cmd}" (show, move, folder, tidy, restore)')
    if cmd != 'restore':
        tidy(state)
    if dry:
        print(f'(dry run) {said}\n')
        print(describe(state))
        return 0
    saved = backup(before)
    await sb.set_icon_state(state)
    await asyncio.sleep(1.0)
    after = await sb.get_icon_state()
    want, got = positions(state), positions(after)
    lost = [k for k in want if k not in got]
    wrong = [k for k in want if k in got and got[k] != want[k]]
    print(f'✓ {said}')
    print(f'  backup: {saved}  (undo: iphone-layout restore "{saved}")')
    # The service cannot see App-Library-only apps, so every write puts them back on the home
    # screen (2026-11-18: Docs, Games, Magnifier, Mail, Preview and TNG eWallet appeared on a
    # new page after the first move). Name them; `nav iphone move` unpins them itself.
    surfaced = sorted(k for k in got if k not in positions(before) and k not in want)
    if surfaced:
        print(f'  {len(surfaced)} App Library app(s) came back onto the home screen: {", ".join(surfaced)}'
              f' — `iphone unpin "<name>"` puts each back')
        print('SURFACED ' + __import__('json').dumps([s.split('\n')[0] for s in surfaced]))
    if lost or wrong:
        print(f'✗ the phone did not take it as sent — missing: {lost or "none"}; elsewhere: '
              f'{", ".join(f"{k} at {got[k]}" for k in wrong) or "none"}')
        return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(asyncio.run(main(sys.argv[1:])))
    except LayoutError as e:
        print(f'✗ {e}')
        sys.exit(2)
