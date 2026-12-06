# mac-app-driver

Drive a Mac app nobody has scripted, and your iPhone through **iPhone Mirroring**, the way
a person does: look at the window, find the words, click them.

Some apps publish nothing to automate. An Electron app's whole window can be a handful of
nameless groups, a licence manager offers no button to press by name, and the iPhone
Mirroring window publishes no UI tree at all. But each window draws text, and macOS can read
text. So this captures the window alone, runs Vision OCR over it, and acts with real mouse
and key events. That gives a command line an AI agent can use to reach almost anything on
the Mac.

```
$ mac-app look "Native Access"
  Native Access — 1024x768 at 210,120, 41 text item(s)
      372,190    Installed products
      402,260    Kontakt 7
      880,410    Browse…
  …
$ mac-app click "Native Access" "Kontakt 7" --apply
$ iphone open Settings
$ iphone click "Wi-Fi"
$ iphone move "Maps" --into "Travel"
```

Needs **macOS** (Vision, CoreGraphics, `screencapture`), Node 20+, and the Xcode command
line tools for `swiftc`. The Swift helpers compile once, on first use, into
`~/Library/Caches/mac-app-driver-swift`. Grant your terminal **Screen Recording** and
**Accessibility** in System Settings → Privacy & Security.

## Escape takes the Mac back

While a command is acting, it holds the real mouse and keyboard. A small watcher runs beside
it: **press Escape and it lets go of the mouse button, kills the command and everything it
started, and says so.** It stops by itself when the command ends. (`MAC_APP_NO_ESCAPE=1` for
a Mac nobody sits at.)

## `mac-app`: any app

| | |
|---|---|
| `windows` | every on-screen window and its size |
| `look "<app>"` | the text in its window, with coordinates |
| `click "<app>" "<text>"` | click the middle of that text; `--nth 2`, `--double` |
| `near "<app>" "<anchor>" "<text>"` | the `<text>` nearest to `<anchor>` (the "Browse" beside "Downloads") |
| `find "<app>" "<text>"` | scroll until that text is on screen |
| `point "<app>" <x> <y>` | a spot OCR cannot name (an icon) |
| `type`, `key`, `scroll`, `shot` | |

`look` and `windows` only read. Anything that acts takes `--apply`; without it, the command
says what it *would* have done. `--window "<name>"` drives a dialog instead of the front
window.

The rules come from things going wrong in real use:

- **The pointer moves, settles, then clicks.** Electron apps paint hover on mouse-move and
  ignore a click that arrives without one, which looks exactly like a click in the wrong place.
- **The frontmost window, not the biggest.** A dialog is a separate, smaller window in front.
  Driving "the largest" clicks the window underneath and looks like the app ignoring you.
- **A word that appears twice is refused** unless you say which (`--nth`, `near`).
- **Retina is measured, never assumed**: the scale is the capture's width over the window's.

## `iphone`: the iPhone through iPhone Mirroring

| | |
|---|---|
| `look`, `text`, `shot`, `wait` | read the phone's screen |
| `click <target>` | `--long` for a long press |
| `type [<target>] "<text>"`, `--secret NAME` | typed one key at a time; a secret is never printed |
| `key`, `scroll`, `back`, `home` | |
| `open "<App>"` | through Spotlight |
| `install "<App>"` | a free App Store app; the Apple ID prompt is answered from `APPLE_PASSWORD` |
| `unpin "<icon>"`, `move "<icon>" --into "<folder>"`, `folder` | arrange the home screen |
| `done`, `connect`, `release` | leave edit mode; reconnect after "iPhone in Use"; give the lease back |

Mirroring is a slow, lossy screen, and each rule here stops a real mishap:

1. **Nothing is acted on from an old picture.** A tap lands up to a second after it is sent.
   Every target is re-found on a fresh capture just before the tap, and after each action the
   tool waits for two identical reads.
2. **A delete or remove question nobody asked for is answered Cancel** and the command fails
   loudly. A target whose words are delete / remove / erase / reset / sign out needs
   `--destructive`.
3. **Edit mode is not a place to tap around.** With icons jiggling, every icon's corner is a
   remove button, so taps are refused there.
4. **A drag is a held press that is looked at, not a planned path.** Icons reflow while one
   is carried, so `move` re-reads and aims at where the folder *is now*.
5. **It unlocks nothing.** "iPhone in Use" and "iPhone Mirroring Is Locked" stop with a
   message for a person.
6. **A lease** keeps two agents from tapping at once (`--session <name>`).

Dragging over Mirroring doesn't work reliably with synthetic events, so with the phone **on
USB** the home screen can be edited exactly as data instead (`tools/iphone_layout.py`, which
needs [pymobiledevice3](https://github.com/doronz88/pymobiledevice3); set
`IPHONE_LAYOUT_PYTHON` to its Python). Every write saves the old layout first and prints how
to restore it.

## From Node

```js
import { IphoneSurface, classify } from 'mac-app-driver/iphone';
import { armEscape } from 'mac-app-driver/escape';
```

## Licence

MIT: see [LICENSE](LICENSE).
