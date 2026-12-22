// pane-screen: films the Mac's main display for one phone, and moves the pointer and types for it.
// Pane's main process starts it per viewer (main/src/services/remoteScreen/screenHelper.ts) and
// talks to it over stdio. It exits when stdin closes, so it never outlives Pane.
//
// stdin: one JSON command per line (`start`, `ack`, `ping`, `set`, `mouse`, `scroll`, `key`, `text`).
// stdout: frames of [type u8][length u32 LE][payload]. Type 1 is a JSON line, type 2 a picture
// (shared/types/remoteScreen.ts has its header). A `focus` line says whether a text field has focus.
//
// `pane-screen check` prints both switches as JSON. `pane-screen request-screen` asks macOS for
// Screen Recording once, so Pane is listed in System Settings.
import AppKit
import IOKit
import ScreenCaptureKit
import VideoToolbox

let q = DispatchQueue(label: "pane-screen", qos: .userInteractive)
let onQ = DispatchSpecificKey<Bool>()
q.setSpecific(key: onQ, value: true)
/// Runs on `q` after everything already queued there, from any thread, including `q` itself.
func onQueue(_ work: () -> Void) { if DispatchQueue.getSpecific(key: onQ) == true { work() } else { q.sync(execute: work) } }
let out = FileHandle.standardOutput
let outLock = NSLock()

func emit(_ type: UInt8, _ payload: Data) {
  var head = Data([type])
  withUnsafeBytes(of: UInt32(payload.count).littleEndian) { head.append(contentsOf: $0) }
  outLock.lock(); defer { outLock.unlock() }
  out.write(head + payload)
}
func emitJSON(_ object: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: object) { emit(1, data) }
}
func nowMs() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds * 1000 }
func end(_ reason: String, _ message: String? = nil) -> Never {
  var line: [String: Any] = ["t": "ended", "reason": reason]
  if let message { line["message"] = message }
  emitJSON(line)
  onQueue(releaseAll)
  exit(0)
}

// A new process reads both switches as they are now; a running app may keep an old answer.
switch CommandLine.arguments.dropFirst().first {
case "check":
  print("{\"screenRecording\":\(CGPreflightScreenCaptureAccess()),\"accessibility\":\(AXIsProcessTrusted())}")
  exit(0)
case "request-screen":
  _ = CGRequestScreenCaptureAccess()
  exit(0)
default: break
}

// MARK: Encoder

final class Encoder {
  let session: VTCompressionSession
  var onPicture: (_ data: Data, _ avcC: Data?, _ captured: Double, _ encodeMs: Double) -> Void = { _, _, _, _ in }

  init?(width: Int, height: Int, fps: Int, bitrate: Int) {
    var made: VTCompressionSession?
    let spec = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true] as CFDictionary
    let status = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
      encoderSpecification: spec, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &made)
    guard status == noErr, let made else { return nil }
    session = made
    let props: [CFString: Any] = [
      kVTCompressionPropertyKey_RealTime: true,
      kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_High_AutoLevel,
      kVTCompressionPropertyKey_AllowFrameReordering: false,
      kVTCompressionPropertyKey_ExpectedFrameRate: fps,
      kVTCompressionPropertyKey_AverageBitRate: bitrate,
      kVTCompressionPropertyKey_MaxKeyFrameInterval: 1_000_000,
      kVTCompressionPropertyKey_ColorPrimaries: kCVImageBufferColorPrimaries_ITU_R_709_2,
      kVTCompressionPropertyKey_TransferFunction: kCVImageBufferTransferFunction_ITU_R_709_2,
      kVTCompressionPropertyKey_YCbCrMatrix: kCVImageBufferYCbCrMatrix_ITU_R_709_2,
    ]
    for (key, value) in props { VTSessionSetProperty(session, key: key, value: value as CFTypeRef) }
    guard VTCompressionSessionPrepareToEncodeFrames(session) == noErr else { return nil }
  }
  func setBitrate(_ b: Int) { VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: b as CFNumber) }

  func encode(_ buffer: CVPixelBuffer, captured: Double, done: @escaping () -> Void) {
    let submitted = nowMs()
    let status = VTCompressionSessionEncodeFrame(session, imageBuffer: buffer, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      duration: .invalid, frameProperties: nil, infoFlagsOut: nil) { [self] status, _, sample in
      defer { done() }
      guard status == noErr, let sample, let block = CMSampleBufferGetDataBuffer(sample) else { return }
      var data = Data(count: CMBlockBufferGetDataLength(block))
      data.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: $0.count, destination: $0.baseAddress!) }
      let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]])?.first
      var avcC: Data?
      if info?[kCMSampleAttachmentKey_NotSync] as? Bool != true, let format = CMSampleBufferGetFormatDescription(sample) {
        let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any]
        avcC = atoms?["avcC"] as? Data
      }
      onPicture(data, avcC, captured, nowMs() - submitted)
    }
    if status != noErr { done() }
  }
  deinit { VTCompressionSessionInvalidate(session) }
}

/// The hardware encoder stops at 4096 across, so a wider display is scaled down to that.
func pictureSize(_ w: Int, _ h: Int, _ scale: Double) -> (Int, Int) {
  let s = min(1, 4096 / Double(w), 2304 / Double(h)) * scale
  return (Int(Double(w) * s) & ~1, Int(Double(h) * s) & ~1)
}

// MARK: The display

final class Display: NSObject, SCStreamOutput, SCStreamDelegate {
  var stream: SCStream?
  let deliver: (CVPixelBuffer, Double) -> Void
  init(deliver: @escaping (CVPixelBuffer, Double) -> Void) { self.deliver = deliver }

  func start(fps: Int, scale: Double) async throws -> (Int, Int) {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
      throw NSError(domain: "pane-screen", code: 1, userInfo: [NSLocalizedDescriptionKey: "This Mac has no display to show."])
    }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let pixelScale = CGFloat(CGDisplayPixelsWide(display.displayID)) / max(1, CGFloat(display.width))
    let (w, h) = pictureSize(Int(CGFloat(display.width) * pixelScale), Int(CGFloat(display.height) * pixelScale), scale)
    let c = SCStreamConfiguration()
    c.width = w; c.height = h
    c.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    c.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    c.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
    c.queueDepth = 6; c.showsCursor = true
    let s = SCStream(filter: filter, configuration: c, delegate: self)
    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "capture", qos: .userInteractive))
    try await s.startCapture()
    stream = s
    return (w, h)
  }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
          let raw = info[.status] as? Int, raw == SCFrameStatus.complete.rawValue, let buffer = sample.imageBuffer else { return }
    var at = sample.presentationTimeStamp.seconds * 1000
    if let shown = info[.displayTime] as? UInt64 { at = CMClockMakeHostTimeFromSystemUnits(shown).seconds * 1000 }
    deliver(buffer, at)
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) { end("failed", "macOS stopped the screen: \(error.localizedDescription)") }
  func stop() { stream?.stopCapture { _ in } }
}

// MARK: One viewer: sends the newest picture only when the link has room, and never queues old ones

final class Viewer {
  var display: Display?, encoder: Encoder?
  var run = 0
  var latest: (buffer: CVPixelBuffer, at: Double)?
  var fresh = false, refines = 0, encoding = 0, seq: UInt32 = 0
  var unacked: [(seq: UInt32, sent: Double)] = []
  var ackTimes: [(at: Double, took: Double)] = []
  var bitrate = 6_000_000, topBitrate = 25_000_000, sentBytes = 0, blocked = false
  var fps = 60
  var timer: DispatchSourceTimer?

  init() {
    let t = DispatchSource.makeTimerSource(queue: q)
    t.schedule(deadline: .now() + 0.25, repeating: 0.25); t.setEventHandler { [weak self] in self?.tick() }; t.resume(); timer = t
  }

  func start(scale: Double) {
    display?.stop(); run += 1; let mine = run
    latest = nil; fresh = false; encoder = nil; unacked = []
    topBitrate = (scale == 1 ? 18_000_000 : 8_000_000) * 3 / 2
    bitrate = min(bitrate, topBitrate)
    let d = Display { [weak self] buffer, at in
      q.async { guard let self, self.run == mine else { return }; self.latest = (buffer, at); self.fresh = true; self.refines = 0; self.pump() }
    }
    display = d
    Task {
      do {
        let (w, h) = try await d.start(fps: fps, scale: scale)
        q.async { [self] in
          guard run == mine else { return }
          guard let e = Encoder(width: w, height: h, fps: fps, bitrate: bitrate) else { end("failed", "The Mac's video encoder refused a \(w)×\(h) picture.") }
          e.onPicture = { [weak self] data, avcC, captured, encodeMs in q.async { if self?.run == mine { self?.send(data, avcC, captured, encodeMs, w, h) } } }
          encoder = e
          let bounds = CGDisplayBounds(CGMainDisplayID())
          emitJSON(["t": "hello", "width": w, "height": h,
                    "bounds": ["x": bounds.origin.x, "y": bounds.origin.y, "w": bounds.width, "h": bounds.height]])
        }
      } catch {
        end("failed", "Couldn't show the screen: \(error.localizedDescription)")
      }
    }
  }

  /// Room: the oldest picture the phone hasn't answered for is no later than a normal trip plus 50 ms.
  var hasRoom: Bool {
    guard let oldest = unacked.first else { return true }
    return nowMs() - oldest.sent < (ackTimes.map(\.took).min() ?? 200) + 50
  }
  func pump(refine: Bool = false) {
    guard let encoder, let latest, fresh || refine, encoding < 2, hasRoom else { return }
    fresh = false; encoding += 1; let mine = run
    encoder.encode(latest.buffer, captured: latest.at) { [weak self] in
      q.async { guard let self else { return }; self.encoding -= 1; if self.run == mine { self.pump() } }
    }
  }
  func send(_ data: Data, _ avcC: Data?, _ captured: Double, _ encodeMs: Double, _ w: Int, _ h: Int) {
    seq += 1
    var m = Data()
    func put<T>(_ v: T) { withUnsafeBytes(of: v) { m.append(contentsOf: $0) } }
    put(seq.littleEndian); put(UInt16(w).littleEndian); put(UInt16(h).littleEndian)
    put(captured.bitPattern.littleEndian); put(Float(encodeMs).bitPattern.littleEndian)
    put(UInt8(avcC == nil ? 0 : 1)); put(UInt16(avcC?.count ?? 0).littleEndian)
    if let avcC { m.append(avcC) }
    m.append(data)
    unacked.append((seq, nowMs())); sentBytes += m.count
    emit(2, m)
  }
  func acked(_ n: UInt32) {
    let now = nowMs()
    while let f = unacked.first, f.seq <= n { unacked.removeFirst(); ackTimes.append((now, now - f.sent)) }
    ackTimes.removeAll { now - $0.at > 10_000 }
    pump()
  }
  func tick() {
    // Squeeze harder only when pictures back up on the way, not when one is merely skipped.
    if let oldest = unacked.first, nowMs() - oldest.sent > (ackTimes.map(\.took).min() ?? 200) + 120 { blocked = true }
    // A phone that answered nothing for 3 s lost pictures on the way; start counting again.
    if let oldest = unacked.first, nowMs() - oldest.sent > 3000 { unacked = [] }
    let used = Double(sentBytes * 8) / 0.25; sentBytes = 0
    let before = bitrate
    if blocked { bitrate = max(1_000_000, Int(Double(bitrate) * 0.8)) } else if used > Double(bitrate) * 0.6 { bitrate = min(topBitrate, Int(Double(bitrate) * 1.06)) }
    blocked = false
    if before != bitrate { encoder?.setBitrate(bitrate) }
    // A still screen sends nothing new, so sharpen the last picture a few times.
    if fresh { pump() } else if refines < 6 { refines += 1; pump(refine: true) }
  }
}

// MARK: Pointer and keys

let source = CGEventSource(stateID: .hidSystemState)
var held: CGMouseButton?
/// Keys the phone pressed and hasn't let go, by key code.
var heldKeys = Set<Int>()
let debugInput = ProcessInfo.processInfo.environment["PANE_SCREEN_DEBUG"] == "1"

func post(_ event: CGEvent?) { event?.post(tap: .cghidEventTap) }

func mouse(_ kind: String, _ p: CGPoint, _ button: CGMouseButton, _ count: Int) {
  let right = button == .right
  if debugInput && kind != "move" { FileHandle.standardError.write("mouse \(kind) \(right ? "right" : "left") count \(count) at \(Int(nowMs()))\n".data(using: .utf8)!) }
  switch kind {
  case "move":
    let type: CGEventType = held == nil ? .mouseMoved : (held == .right ? .rightMouseDragged : .leftMouseDragged)
    post(CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: held ?? .left))
  case "down":
    held = button
    let e = CGEvent(mouseEventSource: source, mouseType: right ? .rightMouseDown : .leftMouseDown, mouseCursorPosition: p, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(max(1, count)))
    post(e)
  case "up":
    held = nil
    let e = CGEvent(mouseEventSource: source, mouseType: right ? .rightMouseUp : .leftMouseUp, mouseCursorPosition: p, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(max(1, count)))
    post(e)
  default: break
  }
}

func key(_ code: Int, _ down: Bool, _ flags: UInt64) {
  if down { heldKeys.insert(code) } else { heldKeys.remove(code) }
  let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: down)
  e?.flags = CGEventFlags(rawValue: flags)
  post(e)
}

/// Lets go of every button and key still down, so a stream that ends mid-drag or mid-press leaves the Mac as it was.
func releaseAll() {
  if let button = held {
    let at = CGEvent(source: nil)?.location ?? .zero
    mouse("up", at, button, 1)
  }
  for code in heldKeys { key(code, false, 0) }
}

/// Types text as it is, without pressing Return for it: newlines go in as text too.
func type(_ text: String) {
  let units = Array(text.utf16)
  var i = 0
  while i < units.count {
    let chunk = Array(units[i..<min(i + 20, units.count)])
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      chunk.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
      post(e)
    }
    i += 20
  }
}

// MARK: Focus: whether the focused element takes text, so the phone can bring its keyboard up

let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
let focusQ = DispatchQueue(label: "pane-screen-focus", qos: .utility)
var focusedText: Bool?

/// Chromium and Electron apps (Chrome, VS Code, Slack) build their Accessibility tree only once a client asks for it.
var askedPids = Set<pid_t>()

func focusIsText() -> Bool {
  let system = AXUIElementCreateSystemWide()
  // An app that hangs answers nothing; don't wait the default six seconds for it.
  AXUIElementSetMessagingTimeout(system, 0.25)
  // The app that gets the keys, asked of Accessibility itself rather than of NSWorkspace.
  var app: CFTypeRef?
  guard AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute as CFString, &app) == .success,
        let app, CFGetTypeID(app) == AXUIElementGetTypeID() else { return false }
  let appElement = app as! AXUIElement
  var pid: pid_t = 0
  if AXUIElementGetPid(appElement, &pid) == .success, askedPids.insert(pid).inserted {
    AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  }
  var focused: CFTypeRef?
  guard AXUIElementCopyAttributeValue(appElement, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
        let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return false }
  var role: CFTypeRef?
  AXUIElementCopyAttributeValue(focused as! AXUIElement, kAXRoleAttribute as CFString, &role)
  return textRoles.contains(role as? String ?? "")
}

/// Reads the focus four times a second on its own queue, so a slow app never holds up the pointer, and says when it changes.
let focusTimer: DispatchSourceTimer = {
  let t = DispatchSource.makeTimerSource(queue: focusQ)
  t.schedule(deadline: .now() + 0.25, repeating: 0.25)
  t.setEventHandler {
    let text = focusIsText()
    if text != focusedText { focusedText = text; emitJSON(["t": "focus", "text": text]) }
  }
  return t
}()

// MARK: Commands from Pane

let viewer = Viewer()

func handle(_ line: Data) {
  guard let m = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let t = m["t"] as? String else { return }
  func num(_ k: String) -> Double { (m[k] as? NSNumber)?.doubleValue ?? 0 }
  switch t {
  case "start", "set": viewer.start(scale: m["sharpness"] as? String == "half" ? 0.5 : 1)
  case "ack": viewer.acked(UInt32(clamping: Int(num("seq"))))
  case "ping": emitJSON(["t": "pong", "c": num("c"), "s": nowMs()])
  case "mouse":
    mouse(m["kind"] as? String ?? "", CGPoint(x: num("x"), y: num("y")), m["button"] as? String == "right" ? .right : .left, Int(num("count")))
  case "scroll":
    post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: num("x"), y: num("y")), mouseButton: .left))
    post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(num("dy")), wheel2: Int32(num("dx")), wheel3: 0))
  case "key": key(Int(num("keycode")), m["down"] as? Bool ?? false, UInt64(num("flags")))
  case "text": type(m["text"] as? String ?? "")
  default: break
  }
}

func readCommands() {
  var buffer = Data()
  while true {
    let chunk = FileHandle.standardInput.availableData
    if chunk.isEmpty {
      // Pane closed the pipe: finish what it already sent, then let go of anything still held.
      onQueue(releaseAll)
      exit(0)
    }
    buffer.append(chunk)
    while let newline = buffer.firstIndex(of: 10) {
      let line = buffer[buffer.startIndex..<newline]
      buffer = Data(buffer[(newline + 1)...])
      q.async { handle(Data(line)) }
    }
  }
}

// MARK: Sleep: says whether the lid closed, so the phone can say so

func lidClosed() -> Bool {
  let root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
  defer { IOObjectRelease(root) }
  return (IORegistryEntryCreateCFProperty(root, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? Bool) ?? false
}

_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: nil) { _ in
  end(lidClosed() ? "lid" : "sleep")
}
focusTimer.resume()
Thread.detachNewThread(readCommands)
NSApp.run()
