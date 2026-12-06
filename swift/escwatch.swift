// escwatch — the kill switch for automation that drives the real mouse and keyboard.
//
//   escwatch <pid>     when the person presses Escape: lift the mouse button, stop <pid> and
//                      everything it started, say so on stderr, and exit
//
// The watcher does the stopping itself, rather than telling the caller: the caller spends most
// of its time inside execFileSync (a tap, a typed string, a held drag), where Node runs no
// handler, so a message to it would wait until the very action the person wanted stopped was
// over.
//
// It polls the HARDWARE key state (.hidSystemState) every 20 ms rather than installing an event
// tap: a tap needs Input Monitoring permission, and a kill switch that silently fails to start
// is worse than none. Measured 2026-11-17: an Escape typed through System Events (`key code 53`,
// which `nav iphone key escape` sends) does NOT register in that state, so the automation's own
// keystrokes cannot trip it; "mute <ms>" on stdin is there in case a future sender's does.
// Its stdin closing means the caller has gone, so it exits too and is never left running.
import Foundation
import CoreGraphics

guard CommandLine.arguments.count > 1, let target = Int32(CommandLine.arguments[1]) else {
    FileHandle.standardError.write("usage: escwatch <pid>\n".data(using: .utf8)!); exit(2)
}
let ESC: CGKeyCode = 53
var mutedUntil = Date.distantPast
let lock = NSLock()

Thread.detachNewThread {
    while let line = readLine() {
        let parts = line.split(separator: " ")
        if parts.first == "mute", parts.count > 1, let ms = Double(parts[1]) {
            lock.lock(); mutedUntil = Date().addingTimeInterval(ms / 1000); lock.unlock()
        }
    }
    exit(0)   // the caller closed stdin or died
}

func stop() {
    // A held drag must not be left pressed: lift the button where the pointer is.
    let at = CGEvent(source: nil)?.location ?? .zero
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: at, mouseButton: .left)?
        .post(tap: .cghidEventTap)
    let pkill = Process()
    pkill.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
    pkill.arguments = ["-TERM", "-P", String(target)]
    try? pkill.run(); pkill.waitUntilExit()
    kill(target, SIGTERM)
    FileHandle.standardError.write("\n■ Escape pressed: automation stopped.\n".data(using: .utf8)!)
    exit(0)
}

while true {
    if CGEventSource.keyState(.hidSystemState, key: ESC) {
        lock.lock(); let muted = Date() < mutedUntil; lock.unlock()
        if !muted { stop() }
    }
    if kill(target, 0) != 0 { exit(0) }   // the caller is already gone
    usleep(20_000)
}
