import CryptoKit
import Foundation
import JavaScriptCore
import Security
import os

/// Refreshes the snapshot from the widget extension, so the widgets follow the
/// computers while Pane is closed or was swiped away.
///
/// The app hands over what this needs (native/src/features/widgets/extensionHandoff.ts):
/// each saved computer's address, token and key fingerprint in the keychain group both share, and
/// in the app group each computer's last answer and when the phone opened its
/// Panes. A run reads every computer over HTTPS, the same six reads the app's
/// own refresh makes, and gives the replies to the app's own snapshot builder,
/// a script JavaScriptCore runs. The script is the package the app last saved
/// in the app group (`ScriptPackage`), so it changes with the app's over-the-air
/// updates; until the app has saved one this build accepts, it is the copy
/// compiled in (`RefreshScript`). Swift decides nothing about what a widget shows.
///
/// A run never makes the widgets worse: with no handoff it does nothing, and a
/// run that fails anywhere (no network, a script error, output the widgets
/// can't decode) leaves the saved snapshot as it was. A computer that doesn't
/// answer is drawn from its last answer as offline, by the builder's own rule,
/// and one that answers with more than its share of a run's memory keeps the
/// replies that fit; the builder says what is missing (`RunBudget`).
/// A run that iOS ends partway (for memory, say) wrote nothing, and is not
/// tried again at once: see `Marker`.
/// Nothing here logs a computer's name, address or token.
enum WidgetRefresh {
  /// A snapshot newer than this is not read again, and neither is a run tried
  /// more often: the app, a push and each of the three widgets' timelines can
  /// all ask within moments of each other.
  static let minimumInterval: TimeInterval = 5 * 60
  /// How long one read may take, as in the app (`MACHINE_READ_TIMEOUT_MS`).
  static let readTimeout: TimeInterval = 8
  /// A reply larger than this is dropped as if the read had failed: the
  /// extension has little memory, and no list the widgets draw comes near it.
  static let largestReply = 2 * 1024 * 1024
  /// All the replies of one run together may not pass this. It is split evenly
  /// between the computers, so each has its own share (`RunBudget`): a reply
  /// that would take its computer past its share is treated as a read that failed.
  static let largestRun = 4 * 1024 * 1024
  /// After a run that did not finish, the next is not tried for this long,
  /// doubled for each unfinished run in a row, up to `longestWait`.
  static let waitAfterUnfinished: TimeInterval = 60 * 60
  static let longestWait: TimeInterval = 24 * 60 * 60

  private static let log = Logger(subsystem: "com.dcouple.pane.mobile.widgets", category: "refresh")
  private static let gate = Gate()

  /// Whether the app has handed over computers to read.
  static var hasHandoff: Bool { Handoff.exists }

  /// Runs a refresh unless one ran, or the snapshot was written, in the last
  /// `minimumInterval`. Calls made while a run is going wait for that run.
  static func runIfDue() async {
    await gate.run { await refresh() }
  }

  /// One run at a time in this process.
  private actor Gate {
    private var running: Task<Void, Never>?

    func run(_ work: @escaping @Sendable () async -> Void) async {
      if let running {
        await running.value
        return
      }
      let task = Task { await work() }
      running = task
      await task.value
      running = nil
    }
  }

  private static func refresh() async {
    guard let folder = SnapshotStore.folderURL(), let handoff = Handoff.load() else { return }
    let started = Date()
    let before = Memory.megabytes().now
    let saved = SnapshotStore.load()
    if saved.state == .ready, started.timeIntervalSince(saved.updatedAt) < minimumInterval { return }

    let markerFile = folder.appendingPathComponent(Marker.fileName)
    let last = Marker.read(markerFile)
    if let last, !last.finished {
      // The last run started and never ended: iOS ended the extension during it.
      let wait = min(waitAfterUnfinished * pow(2, Double(max(last.unfinished, 1) - 1)), longestWait)
      if abs(started.timeIntervalSince(last.attemptedAt)) < wait {
        log.notice("The widgets were not refreshed: the last \(last.unfinished, privacy: .public) run(s) did not finish, so the next is tried \(Int(wait / 60), privacy: .public) min after the last. They keep their last data.")
        return
      }
    } else if let last, abs(started.timeIntervalSince(last.attemptedAt)) < minimumInterval {
      return
    }
    // Written as unfinished now and as finished on every way out of this function,
    // so only a run that was ended from outside leaves it unfinished.
    let unfinished = (last.map { $0.finished ? 0 : $0.unfinished } ?? 0) + 1
    Marker(attemptedAt: started, finished: false, unfinished: unfinished).write(markerFile)
    defer { Marker(attemptedAt: started, finished: true, unfinished: 0).write(markerFile) }

    guard let package = ScriptPackage.load(folder: folder, expected: handoff.script) ?? ScriptPackage.compiledIn() else {
      log.error("The widgets were not refreshed: the builder script could not be decoded.")
      return
    }
    let feed = folder.appendingPathComponent("feed", isDirectory: true)
    guard let (input, answered, short) = await input(handoff: handoff, reads: package.reads, folder: folder, feed: feed) else { return }
    if short.computers > 0 {
      log.notice("\(short.computers, privacy: .public) computer(s) answered with more than their share of a run (\(short.share / 1024, privacy: .public) KB each). The replies that did not fit were left out, and the widgets say what is missing; the other computers are not affected.")
    }

    let result = Builder.refresh(script: package.source, input: input)
    guard case .built(let snapshot, let changed) = result else {
      if case .failed(let kind) = result {
        log.error("The widgets were not refreshed: the builder failed (\(kind, privacy: .public)). They keep their last data.")
      }
      return
    }
    // Only a snapshot these widgets can draw replaces the one they have.
    guard SnapshotStore.decode(Data(snapshot.utf8)).state == .ready else {
      log.error("The widgets were not refreshed: the builder's snapshot could not be read. They keep their last data.")
      return
    }
    guard save(snapshot: snapshot, changed: changed, folder: folder, feed: feed) else {
      log.error("The widgets were not refreshed: the snapshot could not be saved. They keep their last data.")
      return
    }
    let memory = Memory.megabytes()
    log.notice("Refreshed the widgets: \(answered, privacy: .public) of \(handoff.computers.count, privacy: .public) computers answered in \(Date().timeIntervalSince(started), format: .fixed(precision: 1), privacy: .public) s; memory \(before, format: .fixed(precision: 1), privacy: .public) MB before, \(memory.now, format: .fixed(precision: 1), privacy: .public) MB after, peak \(memory.peak, format: .fixed(precision: 1), privacy: .public) MB; script \(package.fromApp ? "from the app" : "compiled in", privacy: .public).")
  }

  /// Reads the computers and returns the builder's input as JSON text, with how
  /// many computers answered and how many had a reply left out for size. The
  /// replies are let go when this returns, so the builder does not run on top of them.
  private static func input(handoff: Handoff, reads: Builder.Reads, folder: URL, feed: URL) async -> (String, Int, Short)? {
    let (replies, short) = await fetch(handoff: handoff, reads: reads)
    let input: [String: Any] = [
      "computers": handoff.computers.map { ["id": $0.id, "name": $0.name, "color": ["light": $0.light, "dark": $0.dark], "readOnly": $0.readOnly] },
      "answers": Dictionary(grouping: replies, by: \.computer).mapValues { group in
        Dictionary(uniqueKeysWithValues: group.map { ($0.channel, ["status": $0.status, "body": $0.body] as [String: Any]) })
      },
      "files": files(in: feed),
      "onPhone": json(at: folder.appendingPathComponent("phone", isDirectory: true).appendingPathComponent("opened.json")) ?? [:],
      "now": Int(Date().timeIntervalSince1970 * 1000),
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: input), let text = String(data: data, encoding: .utf8) else { return nil }
    return (text, Set(replies.map(\.computer)).count, short)
  }

  /// Saves each computer's changed answer, then the snapshot. False when a write failed.
  private static func save(snapshot: String, changed: [String: String?], folder: URL, feed: URL) -> Bool {
    do {
      try FileManager.default.createDirectory(at: feed, withIntermediateDirectories: true)
      for (name, text) in changed where isFileName(name) {
        let file = feed.appendingPathComponent(name)
        if let text {
          try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } else {
          try? FileManager.default.removeItem(at: file)
        }
      }
      // Last answers hold approval text and project paths: kept out of backups, as the app's own copies are.
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      var folderForValues = feed
      try? folderForValues.setResourceValues(values)
      try Data(snapshot.utf8).write(to: folder.appendingPathComponent(SnapshotStore.fileName), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      return false
    }
  }

  // MARK: - The network

  private struct Reply: Sendable {
    let computer: String
    let channel: String
    let status: Int
    let body: String
  }

  /// How many computers had a reply left out for room, and the share each computer had, in bytes.
  private struct Short {
    let computers: Int
    let share: Int
  }

  /// Sends every computer its reads at once, each with its own deadline, so a
  /// slow or offline computer never holds up another. A read that fails has no
  /// reply; the builder decides what that means. A reply is read as it arrives
  /// and given up once it passes `largestReply` or its computer's share of
  /// `largestRun`. Only that reply is lost: the computer's replies that fit
  /// are kept, and no other computer's are touched.
  private static func fetch(handoff: Handoff, reads: Builder.Reads) async -> ([Reply], Short) {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = readTimeout
    configuration.timeoutIntervalForResource = readTimeout
    configuration.waitsForConnectivity = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    let session = URLSession(configuration: configuration, delegate: PinnedKeys(handoff.computers), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    let budget = RunBudget(total: largestRun, computers: handoff.computers.map(\.id))

    let replies = await withTaskGroup(of: Reply?.self) { group in
      for computer in handoff.computers {
        guard let url = URL(string: computer.baseUrl + "/invoke") else { continue }
        for read in computer.readOnly ? reads.readOnly : reads.full {
          var request = URLRequest(url: url)
          request.httpMethod = "POST"
          request.setValue("application/json", forHTTPHeaderField: "Content-Type")
          request.setValue(handoff.runtimeId, forHTTPHeaderField: "X-Pane-Remote-Runtime-Id")
          request.setValue(handoff.clientLabel, forHTTPHeaderField: "X-Pane-Client-Label")
          // A computer that trusts the Tailscale login alone has no token: send no empty bearer.
          if !computer.token.isEmpty { request.setValue("Bearer \(computer.token)", forHTTPHeaderField: "Authorization") }
          request.httpBody = #"{"channel":\#(read.channelJSON),"args":\#(read.argsJSON),"runtimeId":\#(handoff.runtimeIdJSON),"clientLabel":\#(handoff.clientLabelJSON)}"#.data(using: .utf8)
          let id = computer.id
          let channel = read.channel
          group.addTask {
            guard let (bytes, response) = try? await session.bytes(for: request),
                  let http = response as? HTTPURLResponse else { return nil }
            guard http.expectedContentLength <= Int64(largestReply),
                  let data = await body(of: bytes, expected: http.expectedContentLength, computer: id, budget: budget),
                  let body = String(data: data, encoding: .utf8) else {
              bytes.task.cancel()
              return nil
            }
            return Reply(computer: id, channel: channel, status: http.statusCode, body: body)
          }
        }
      }
      var replies: [Reply] = []
      for await reply in group {
        if let reply { replies.append(reply) }
      }
      return replies
    }
    return (replies, Short(computers: await budget.short.count, share: budget.share))
  }

  /// One reply's bytes, or nil once it passes `largestReply` or what is left of
  /// its computer's share.
  ///
  /// A reply that says how long it is (`expected`, from Content-Length; zero or
  /// less when it does not say) takes that much of the share before any of it
  /// is read. So one too long to fit is given up without being held in memory,
  /// and of a computer's replies it is the long one that is left out, never a
  /// short one that happened to arrive while the long one was using the share.
  /// Bytes beyond what a reply said, and a reply that said nothing, take room
  /// in steps as they arrive. A reply that is given up, or fails partway,
  /// hands back all it had taken.
  private static func body(of bytes: URLSession.AsyncBytes, expected: Int64, computer: String, budget: RunBudget) async -> Data? {
    let step = 16 * 1024
    var data = Data()
    /// How much of the computer's share this reply holds.
    var taken = 0
    if expected > 0 {
      guard expected <= Int64(largestReply), await budget.take(Int(expected), for: computer) else { return nil }
      taken = Int(expected)
      data.reserveCapacity(taken)
    }
    var fits = true
    do {
      for try await byte in bytes {
        data.append(byte)
        if data.count > largestReply {
          fits = false
          break
        }
        if data.count - taken == step {
          guard await budget.take(step, for: computer) else {
            fits = false
            break
          }
          taken += step
        }
      }
    } catch {
      fits = false
    }
    if fits {
      let beyond = data.count - taken
      if beyond <= 0 {
        // Shorter than it said: the rest goes back to the computer's share.
        await budget.giveBack(-beyond, for: computer)
        return data
      }
      if await budget.take(beyond, for: computer) { return data }
    }
    await budget.giveBack(taken, for: computer)
    return nil
  }

  /// Sends nothing to a computer reached through a relay until it has shown its own key: the
  /// certificate iOS accepted must also hold the key the phone saved when it paired.
  ///
  /// It answers the task-level question: `URLSession.bytes(for:)` never asks a session-level one.
  private final class PinnedKeys: NSObject, URLSessionTaskDelegate {
    private let fingerprints: [String: String]

    init(_ computers: [Handoff.Computer]) {
      var fingerprints: [String: String] = [:]
      for computer in computers {
        if let host = URL(string: computer.baseUrl)?.host, let fingerprint = computer.fingerprint { fingerprints[host] = fingerprint }
      }
      self.fingerprints = fingerprints
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
      let space = challenge.protectionSpace
      guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let fingerprint = fingerprints[space.host] else {
        return completionHandler(.performDefaultHandling, nil)
      }
      let shown = space.serverTrust.flatMap(Self.fingerprint)
      completionHandler(shown == fingerprint ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    /// What precedes a P-256 key's point in its SubjectPublicKeyInfo. Every computer's key is P-256
    /// (relay/src/id.rs); any other kind matches no fingerprint.
    private static let p256Header = Data([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00])

    /// base64url SHA-256 of the SubjectPublicKeyInfo of the certificate a server showed.
    private static func fingerprint(_ trust: SecTrust) -> String? {
      guard let certificate = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
            let key = SecCertificateCopyKey(certificate),
            let point = SecKeyCopyExternalRepresentation(key, nil) as Data? else { return nil }
      return Data(SHA256.hash(data: p256Header + point)).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
  }

  // MARK: - Files

  fileprivate static func json(at file: URL) -> Any? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONSerialization.jsonObject(with: data)
  }

  /// Every computer's last answer, by file name.
  private static func files(in folder: URL) -> [String: String] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    var files: [String: String] = [:]
    for name in names where isFileName(name) {
      if let text = try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8) { files[name] = text }
    }
    return files
  }

  /// The builder names files by a hash of the computer's id. Anything else is not written or read.
  private static func isFileName(_ name: String) -> Bool {
    name.hasSuffix(".json") && name.count <= 40 && name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == ".") }
  }
}

// MARK: - The record of the last run

/// `widgets/refresh.json`: when the last run started, and whether it ended.
/// A run writes it as unfinished when it starts and as finished however it
/// returns, so a file left unfinished means iOS ended the extension during the
/// run, which is what running out of memory looks like. Such a run is not
/// tried again at every reload: the wait doubles with each unfinished run in a
/// row, and meanwhile the widgets draw the saved snapshot as they did before
/// the extension could refresh. The app deletes the file when it saves a
/// snapshot of its own (`PaneWidgetSnapshotFile.write`), so the count starts
/// over once the app has run.
private struct Marker {
  static let fileName = "refresh.json"

  let attemptedAt: Date
  let finished: Bool
  /// How many runs in a row, this one included, started without ending.
  let unfinished: Int

  static func read(_ file: URL) -> Marker? {
    guard let object = WidgetRefresh.json(at: file) as? [String: Any], let at = object["attemptedAt"] as? Double else { return nil }
    // A file from before `finishedAt` existed has neither field and reads as finished.
    let unfinished = object["unfinished"] as? Int ?? 0
    return Marker(attemptedAt: Date(timeIntervalSince1970: at / 1000), finished: object["finishedAt"] != nil || unfinished == 0, unfinished: unfinished)
  }

  func write(_ file: URL) {
    var object: [String: Any] = ["attemptedAt": Int(attemptedAt.timeIntervalSince1970 * 1000), "unfinished": unfinished]
    if finished { object["finishedAt"] = Int(Date().timeIntervalSince1970 * 1000) }
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    try? data.write(to: file, options: .atomic)
  }
}

// MARK: - What the app hands over

/// The saved computers, from the keychain group the app and this extension
/// share. The app writes it with expo-secure-store, whose item names these are.
struct Handoff {
  struct Computer {
    let id: String
    let name: String
    let light: String
    let dark: String
    let readOnly: Bool
    let baseUrl: String
    let token: String
    /// The key a computer reached through a relay must show; nil for any other computer.
    let fingerprint: String?
  }

  /// Which script package the app saved for this handoff: the version of its
  /// contract with Swift, and the SHA-256 of the file's bytes in hex.
  struct Script {
    let api: Int
    let sha256: String
  }

  let runtimeId: String
  let clientLabel: String
  let computers: [Computer]
  let script: Script?

  var runtimeIdJSON: String { Handoff.quoted(runtimeId) }
  var clientLabelJSON: String { Handoff.quoted(clientLabel) }

  /// expo-secure-store adds ":no-auth" to the service of an item kept without Face ID.
  private static let service = "pane.widgets:no-auth"
  /// One item per computer, so no item grows with the number of computers.
  static let largestCount = 50

  /// Whether there is a handoff at all, from its index alone.
  static var exists: Bool { item("index") != nil }

  static func load() -> Handoff? {
    guard let index = item("index") as? [String: Any],
          index["version"] as? Int == 1,
          let runtimeId = index["runtimeId"] as? String,
          let clientLabel = index["clientLabel"] as? String,
          let count = index["count"] as? Int, count > 0, count <= largestCount else { return nil }
    var computers: [Computer] = []
    for position in 0..<count {
      // A computer whose item is missing or unreadable makes the list untrustworthy:
      // a snapshot built without it would drop its rows.
      guard let saved = item("computer.\(position)") as? [String: Any],
            let id = saved["id"] as? String,
            let name = saved["name"] as? String,
            let color = saved["color"] as? [String: Any],
            let light = color["light"] as? String,
            let dark = color["dark"] as? String,
            let baseUrl = saved["baseUrl"] as? String,
            let token = saved["token"] as? String else { return nil }
      let fingerprint = saved["fingerprint"] as? String
      // Saved by an app from before the key was handed over: the widgets keep their last data until Pane is opened.
      if id.hasPrefix("relay:"), fingerprint == nil { return nil }
      computers.append(Computer(id: id, name: name, light: light, dark: dark, readOnly: saved["readOnly"] as? Bool ?? false, baseUrl: baseUrl, token: token, fingerprint: fingerprint))
    }
    var script: Script?
    if let named = index["script"] as? [String: Any], let api = named["api"] as? Int, let sha256 = named["sha256"] as? String {
      script = Script(api: api, sha256: sha256)
    }
    return Handoff(runtimeId: runtimeId, clientLabel: clientLabel, computers: computers, script: script)
  }

  private static func item(_ key: String) -> Any? {
    let account = Data(key.utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: SnapshotStore.appGroup,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return try? JSONSerialization.jsonObject(with: data)
  }

  static func quoted(_ text: String) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: [text]), let array = String(data: data, encoding: .utf8) else { return "\"\"" }
    return String(array.dropFirst().dropLast())
  }
}

// MARK: - The script

/// The builder script and the reads it asks for.
///
/// The app saves its current one in the app group at each widget refresh
/// (`widgets/script/script.json`, written by widgetSync.ts from
/// widgetScript.generated.json) and names that file's SHA-256 and contract
/// version in the keychain index. The file is run only when its bytes have
/// that hash and its version is the one this build was compiled for
/// (`RefreshScript.api`): a half-written file, a file changed by anything but
/// the app, or a script that expects a newer Swift side is refused, and the
/// copy compiled in runs instead. So the rules the widgets draw by follow the
/// app's over-the-air updates, and the app and the extension build the same
/// snapshot from the same code.
private struct ScriptPackage {
  let source: String
  let reads: Builder.Reads
  let fromApp: Bool

  /// No script package comes near this; a larger file is not read.
  private static let largestFile = 512 * 1024

  static func load(folder: URL, expected: Handoff.Script?) -> ScriptPackage? {
    guard let expected, expected.api == RefreshScript.api else { return nil }
    let file = folder.appendingPathComponent("script", isDirectory: true).appendingPathComponent("script.json")
    guard let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= largestFile,
          let data = try? Data(contentsOf: file),
          SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == expected.sha256.lowercased(),
          let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          object["api"] as? Int == RefreshScript.api,
          let source = object["source"] as? String,
          let full = Builder.reads(object["reads"]), let readOnly = Builder.reads(object["readsReadOnly"]) else { return nil }
    return ScriptPackage(source: source, reads: Builder.Reads(full: full, readOnly: readOnly), fromApp: true)
  }

  static func compiledIn() -> ScriptPackage? {
    func list(_ base64: String) -> [Builder.Read]? {
      Data(base64Encoded: base64).flatMap { Builder.reads(try? JSONSerialization.jsonObject(with: $0)) }
    }
    guard let data = Data(base64Encoded: RefreshScript.base64), let source = String(data: data, encoding: .utf8),
          let full = list(RefreshScript.reads), let readOnly = list(RefreshScript.readsReadOnly) else { return nil }
    return ScriptPackage(source: source, reads: Builder.Reads(full: full, readOnly: readOnly), fromApp: false)
  }
}

/// Runs the script (native/src/features/widgets/extension/entry.ts) in a
/// JavaScript context made for the one call and let go after it, so the
/// script's memory is held only while it runs.
fileprivate enum Builder {
  struct Read {
    let channel: String
    let channelJSON: String
    let argsJSON: String
  }

  struct Reads {
    let full: [Read]
    let readOnly: [Read]
  }

  enum Result {
    case built(snapshot: String, files: [String: String?])
    case failed(String)
  }

  private static func context(script: String) -> JSContext? {
    guard let context = JSContext() else { return nil }
    context.evaluateScript(script)
    return context.exception == nil ? context : nil
  }

  /// A list of reads from its JSON form, `[{ channel, args }]`, or nil when it is not one.
  static func reads(_ json: Any?) -> [Read]? {
    guard let reads = json as? [[String: Any]] else { return nil }
    var result: [Read] = []
    for read in reads {
      guard let channel = read["channel"] as? String, let args = read["args"],
            let argsData = try? JSONSerialization.data(withJSONObject: args),
            let argsJSON = String(data: argsData, encoding: .utf8) else { return nil }
      result.append(Read(channel: channel, channelJSON: Handoff.quoted(channel), argsJSON: argsJSON))
    }
    return result.isEmpty ? nil : result
  }

  static func refresh(script: String, input: String) -> Result {
    autoreleasepool {
      guard let context = context(script: script) else { return .failed("script") }
      context.objectForKeyedSubscript("paneWidgetRefresh")?.call(withArguments: [input])
      if context.exception != nil { return .failed("exception") }
      // The script's promises have all settled by the time the call returns.
      guard let output = context.objectForKeyedSubscript("paneWidgetOutput"), output.isString,
            let text = output.toString(),
            let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return .failed("no output") }
      if let error = object["error"] as? String { return .failed(String(error.prefix(40))) }
      guard let snapshot = object["snapshot"] as? String, let changed = object["files"] as? [String: Any] else { return .failed("output") }
      return .built(snapshot: snapshot, files: changed.mapValues { $0 as? String })
    }
  }
}

// MARK: - Memory

/// This process's memory, for the log line of each run: widget extensions are
/// ended by iOS when they use too much, and the log is how a run on a real
/// phone is checked.
private enum Memory {
  static func megabytes() -> (now: Double, peak: Double) {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard result == KERN_SUCCESS else { return (0, 0) }
    return (Double(info.phys_footprint) / 1_048_576, Double(info.ledger_phys_footprint_peak) / 1_048_576)
  }
}
