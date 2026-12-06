import CoreGraphics
import Foundation

// Every on-screen window with its owner and bounds, as JSON.
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
guard let raw = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else {
    FileHandle.standardError.write("cannot list windows\n".data(using: .utf8)!)
    exit(2)
}
var out: [[String: Any]] = []
for w in raw {
    guard let owner = w[kCGWindowOwnerName as String] as? String,
          let id = w[kCGWindowNumber as String] as? Int,
          let b = w[kCGWindowBounds as String] as? [String: Any] else { continue }
    let layer = w[kCGWindowLayer as String] as? Int ?? 0
    out.append([
        "id": id, "owner": owner, "layer": layer,
        "name": (w[kCGWindowName as String] as? String) ?? "",
        "x": b["X"] as? Double ?? 0, "y": b["Y"] as? Double ?? 0,
        "w": b["Width"] as? Double ?? 0, "h": b["Height"] as? Double ?? 0,
    ])
}
let data = try JSONSerialization.data(withJSONObject: out, options: [])
print(String(data: data, encoding: .utf8)!)
