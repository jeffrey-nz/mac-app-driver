import Foundation
import Vision
import AppKit

// Read the text in an image with macOS's own Vision OCR.
// usage: swift ocr.swift <image.png>
// Prints one JSON array of {text, x, y, w, h, confidence}, where the rect is in IMAGE
// pixels with the origin at the TOP LEFT (Vision's own origin is bottom left).
guard CommandLine.arguments.count > 1,
      let img = NSImage(contentsOfFile: CommandLine.arguments[1]),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("cannot read image\n".data(using: .utf8)!)
    exit(2)
}
let W = Double(cg.width), H = Double(cg.height)
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = false   // UI labels are not prose; correction invents words
do {
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
} catch {
    FileHandle.standardError.write("ocr failed: \(error)\n".data(using: .utf8)!)
    exit(3)
}
var out: [[String: Any]] = []
for obs in (req.results ?? []) {
    guard let top = obs.topCandidates(1).first else { continue }
    let b = obs.boundingBox          // normalised, origin bottom-left
    out.append([
        "text": top.string,
        "confidence": Double(top.confidence),
        "x": b.minX * W,
        "y": (1.0 - b.maxY) * H,     // flip to top-left origin
        "w": b.width * W,
        "h": b.height * H,
    ])
}
let data = try JSONSerialization.data(withJSONObject: out, options: [])
print(String(data: data, encoding: .utf8)!)
