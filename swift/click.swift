import Cocoa
import CoreGraphics

// A real pointer, not a teleported click.
//   click.swift <x> <y>              move, settle, press, release
//   click.swift scroll <up|down> <n> wheel at the pointer's current place
//
// WHY THE MOVE. Electron and other web-rendered apps paint a control's hover state from a
// mouse-moved event and ignore a press that never hovered. A click posted straight at a
// coordinate therefore does nothing, which looks exactly like clicking the wrong spot.
// So the pointer is moved in two steps, each followed by a short settle, before pressing.

let args = CommandLine.arguments

func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }

func moveTo(_ p: CGPoint) {
    post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
}

if args.count == 4, args[1] == "scroll", let n = Int32(args[3]) {
    let dir: Int32 = args[2].lowercased() == "up" ? 3 : -3
    for _ in 0..<n {
        post(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1,
                     wheel1: dir, wheel2: 0, wheel3: 0))
        usleep(60_000)
    }
    exit(0)
}

// Move the pointer without pressing anything: a list scrolls where the pointer IS, and
// clicking into it first would select a row (or open a folder) as a side effect.
if args.count == 4, args[1] == "move", let x = Double(args[2]), let y = Double(args[3]) {
    let p = CGPoint(x: x, y: y)
    moveTo(CGPoint(x: p.x, y: p.y - 2)); usleep(30_000)
    moveTo(p); usleep(80_000)
    exit(0)
}

// A double click is not two clicks: the second must carry clickState 2, or the app sees two
// separate single clicks and a folder that needs opening just gets selected twice.
if args.count == 4, args[1] == "double", let x = Double(args[2]), let y = Double(args[3]) {
    let p = CGPoint(x: x, y: y)
    moveTo(p); usleep(120_000)
    for state in 1...2 {
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            if let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left) {
                e.setIntegerValueField(.mouseEventClickState, value: Int64(state))
                e.post(tap: .cghidEventTap)
            }
        }
        usleep(40_000)
    }
    exit(0)
}

guard args.count == 3, let x = Double(args[1]), let y = Double(args[2]) else {
    FileHandle.standardError.write("usage: click.swift <x> <y> | click.swift scroll <up|down> <n>\n".data(using: .utf8)!)
    exit(2)
}

let target = CGPoint(x: x, y: y)
let start = CGEvent(source: nil)?.location ?? CGPoint(x: x, y: y)
// Two-step approach so the app sees movement arriving, not a jump.
moveTo(CGPoint(x: (start.x + target.x) / 2, y: (start.y + target.y) / 2))
usleep(40_000)
moveTo(target)
usleep(120_000)
post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: target, mouseButton: .left))
usleep(60_000)
post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: target, mouseButton: .left))
