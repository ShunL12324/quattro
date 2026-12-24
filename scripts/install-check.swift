// Clicks the words `label` where they stand on the screen: swift install-check.swift <picture of the screen> <label>
import AppKit
import Vision

let (file, label) = (CommandLine.arguments[1], CommandLine.arguments[2])
let find = VNRecognizeTextRequest()
find.usesLanguageCorrection = false
try VNImageRequestHandler(url: URL(fileURLWithPath: file)).perform([find])
let texts = (find.results ?? []).compactMap { found in found.topCandidates(1).first.map { ($0.string, found.boundingBox) } }
guard let (_, box) = texts.first(where: { $0.0.contains(label) }) else {
  print("not there: \(label); there is: \(texts.map { $0.0 }.joined(separator: " | "))")
  exit(1)
}
let screen = CGDisplayBounds(CGMainDisplayID())
// (measured from the lower left)
let at = CGPoint(x: box.midX * screen.width, y: (1 - box.midY) * screen.height)
for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(80_000)
}
print("clicked \(label) at \(Int(at.x)),\(Int(at.y))")
