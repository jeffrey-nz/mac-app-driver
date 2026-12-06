import Foundation
import CoreGraphics

// A finger on a mirrored iPhone: press, hold, move, release — with the press able to outlive
// any one command.
//
//   touch.swift path <holdSec> <x0> <y0> [<x> <y> <pauseSec>]...
//       press at x0,y0, hold, glide to each point and stay there `pause` seconds, release.
//   touch.swift hold
//       an interactive press driven by lines on stdin, so the caller can LOOK between moves:
//         down <x> <y> <holdSec>   press
//         to <x> <y> <pauseSec>    glide there and keep the press alive for pause seconds
//         up                       release and exit
//       EOF on stdin releases too — a caller that dies never leaves a finger on the glass.
//
// WHY THE PRESS IS KEPT ALIVE. iPhone Mirroring forwards a still mouse button as a finger
// that has stopped, and after a moment iOS treats a stopped finger with no motion events as
// lifted: a dragged icon falls where it is. So while "pausing" this nudges the pointer half a
// point and back every 100 ms. That is what lets an icon hover over a folder until it opens,
// or sit at a screen edge until the page turns.
//
// WHY GLIDE. A jump from A to B arrives as one event; iOS reads it as a flick and scrolls, or
// ignores it. 25 steps of 20 ms read as a finger moving.

let args = CommandLine.arguments
let src = CGEventSource(stateID: .hidSystemState)
var cx = 0.0, cy = 0.0, isDown = false

// WHAT THIS CANNOT DO: carry a home-screen icon. Measured 2026-11-18 frame by frame: the icon
// does lift, but it jumps to about 2/3 of its own position, ignores every later move, and falls
// back ~0.6 s later — with or without deltas, click state, event number, pressure, the session
// tap or a moving hover. Icons are moved through the layout service instead
// (tools/iphone_layout.py, phone on USB).
func post(_ t: CGEventType, _ x: Double, _ y: Double) {
    CGEvent(mouseEventSource: src, mouseType: t, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?
        .post(tap: .cghidEventTap)
}

func keepAlive(_ secs: Double) {
    var waited = 0.0
    while waited < secs {
        post(.leftMouseDragged, cx + 0.5, cy); usleep(100_000)
        post(.leftMouseDragged, cx, cy); usleep(100_000)
        waited += 0.2
    }
}

func press(_ x: Double, _ y: Double, _ hold: Double) {
    cx = x; cy = y
    post(.mouseMoved, x, y); usleep(100_000)
    post(.leftMouseDown, x, y); isDown = true
    usleep(useconds_t(max(hold, 0.05) * 1_000_000))
}

func glide(_ tx: Double, _ ty: Double, _ pause: Double) {
    let steps = 25
    for s in 1...steps {
        let t = Double(s) / Double(steps)
        post(.leftMouseDragged, cx + (tx - cx) * t, cy + (ty - cy) * t)
        usleep(20_000)
    }
    cx = tx; cy = ty
    keepAlive(pause)
}

func release() {
    if isDown { post(.leftMouseUp, cx, cy); isDown = false }
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(2)
}

guard args.count >= 2 else { fail("usage: touch.swift path … | touch.swift hold") }

if args[1] == "path" {
    let a = Array(args.dropFirst(2)).compactMap(Double.init)
    guard a.count >= 3, (a.count - 3) % 3 == 0 else { fail("touch.swift path <hold> <x0> <y0> [<x> <y> <pause>]...") }
    press(a[1], a[2], a[0])
    var i = 3
    while i < a.count { glide(a[i], a[i + 1], a[i + 2]); i += 3 }
    release()
    exit(0)
}

if args[1] == "hold" {
    // Lines arrive on a background thread; the main thread keeps the press alive between them.
    let lock = NSLock()
    var queue: [String] = []
    var eof = false
    Thread {
        while let line = readLine() { lock.lock(); queue.append(line); lock.unlock() }
        lock.lock(); eof = true; lock.unlock()
    }.start()

    while true {
        lock.lock()
        let line = queue.isEmpty ? nil : queue.removeFirst()
        let ended = eof && queue.isEmpty
        lock.unlock()
        guard let l = line else {
            if ended { release(); exit(0) }
            if isDown { keepAlive(0.2) } else { usleep(50_000) }
            continue
        }
        let p = l.split(separator: " ").map(String.init)
        guard let cmd = p.first else { continue }
        switch cmd {
        case "down" where p.count == 4:
            press(Double(p[1])!, Double(p[2])!, Double(p[3])!)
        case "to" where p.count == 4:
            glide(Double(p[1])!, Double(p[2])!, Double(p[3])!)
        case "up":
            release(); exit(0)
        default:
            FileHandle.standardError.write("touch.swift hold: ignored \"\(l)\"\n".data(using: .utf8)!)
        }
        print("ok"); fflush(stdout)
    }
}

fail("touch.swift: unknown mode \(args[1])")
