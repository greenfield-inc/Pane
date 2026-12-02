import Foundation
import JavaScriptCore
import Security
import os

/// Refreshes the snapshot from the widget extension, so the widgets follow the
/// computers while Pane is closed or was swiped away.
///
/// The app hands over what this needs (native/src/features/widgets/extensionHandoff.ts):
/// each saved computer's address and token in the keychain group both share, and
/// in the app group each computer's last answer and when the phone opened its
/// Panes. A run reads every computer over HTTPS, the same six reads the app's
/// own refresh makes, and gives the replies to the app's own snapshot builder,
/// which `RefreshScript` holds as JavaScript and JavaScriptCore runs. Swift
/// decides nothing about what a widget shows.
///
/// A run never makes the widgets worse: with no handoff it does nothing, and a
/// run that fails anywhere (no network, a script error, output the widgets
/// can't decode) leaves the saved snapshot as it was. A computer that doesn't
/// answer is drawn from its last answer as offline, by the builder's own rule.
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

  private static let log = Logger(subsystem: "com.dcouple.pane.mobile.widgets", category: "refresh")
  private static let gate = Gate()

  /// Whether the app has handed over computers to read.
  static var hasHandoff: Bool { Handoff.load() != nil }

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
    let marker = folder.appendingPathComponent("refresh.json")
    let saved = SnapshotStore.load()
    if saved.state == .ready, started.timeIntervalSince(saved.updatedAt) < minimumInterval { return }
    if let attempted = lastAttempt(marker), abs(started.timeIntervalSince(attempted)) < minimumInterval { return }
    try? Data(#"{"attemptedAt":\#(Int(started.timeIntervalSince1970 * 1000))}"#.utf8).write(to: marker, options: .atomic)

    guard let script = RefreshScript.source else {
      log.error("The widgets were not refreshed: the builder script could not be decoded.")
      return
    }
    guard let reads = Builder.reads(script: script) else {
      log.error("The widgets were not refreshed: the builder script did not list its reads.")
      return
    }
    let replies = await fetch(handoff: handoff, reads: reads)
    let answered = Set(replies.map(\.computer)).count

    let feed = folder.appendingPathComponent("feed", isDirectory: true)
    let input: [String: Any] = [
      "computers": handoff.computers.map { ["id": $0.id, "name": $0.name, "color": ["light": $0.light, "dark": $0.dark], "readOnly": $0.readOnly] },
      "answers": Dictionary(grouping: replies, by: \.computer).mapValues { group in
        Dictionary(uniqueKeysWithValues: group.map { ($0.channel, ["status": $0.status, "body": $0.body] as [String: Any]) })
      },
      "files": files(in: feed),
      "onPhone": json(at: folder.appendingPathComponent("phone", isDirectory: true).appendingPathComponent("opened.json")) ?? [:],
      "now": Int(Date().timeIntervalSince1970 * 1000),
    ]
    guard let inputData = try? JSONSerialization.data(withJSONObject: input), let inputText = String(data: inputData, encoding: .utf8) else { return }

    let result = Builder.refresh(script: script, input: inputText)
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
    } catch {
      log.error("The widgets were not refreshed: the snapshot could not be saved. They keep their last data.")
      return
    }
    let memory = Memory.megabytes()
    log.notice("Refreshed the widgets: \(answered, privacy: .public) of \(handoff.computers.count, privacy: .public) computers answered in \(Date().timeIntervalSince(started), format: .fixed(precision: 1), privacy: .public) s; memory \(before, format: .fixed(precision: 1), privacy: .public) MB before, \(memory.now, format: .fixed(precision: 1), privacy: .public) MB after, peak \(memory.peak, format: .fixed(precision: 1), privacy: .public) MB.")
  }

  // MARK: - The network

  private struct Reply: Sendable {
    let computer: String
    let channel: String
    let status: Int
    let body: String
  }

  /// Sends every computer its reads at once, each with its own deadline, so a
  /// slow or offline computer never holds up another. A read that fails has no
  /// reply; the builder decides what that means.
  private static func fetch(handoff: Handoff, reads: Builder.Reads) async -> [Reply] {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = readTimeout
    configuration.timeoutIntervalForResource = readTimeout
    configuration.waitsForConnectivity = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    let session = URLSession(configuration: configuration)
    defer { session.finishTasksAndInvalidate() }

    return await withTaskGroup(of: Reply?.self) { group in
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
            guard let (data, response) = try? await session.data(for: request),
                  let http = response as? HTTPURLResponse,
                  data.count <= largestReply,
                  let body = String(data: data, encoding: .utf8) else { return nil }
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
  }

  // MARK: - Files

  private static func lastAttempt(_ marker: URL) -> Date? {
    guard let object = json(at: marker) as? [String: Any], let at = object["attemptedAt"] as? Double else { return nil }
    return Date(timeIntervalSince1970: at / 1000)
  }

  private static func json(at file: URL) -> Any? {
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
  }

  let runtimeId: String
  let clientLabel: String
  let computers: [Computer]

  var runtimeIdJSON: String { Handoff.quoted(runtimeId) }
  var clientLabelJSON: String { Handoff.quoted(clientLabel) }

  /// expo-secure-store adds ":no-auth" to the service of an item kept without Face ID.
  private static let service = "pane.widgets:no-auth"
  /// One item per computer, so no item grows with the number of computers.
  static let largestCount = 50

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
      computers.append(Computer(id: id, name: name, light: light, dark: dark, readOnly: saved["readOnly"] as? Bool ?? false, baseUrl: baseUrl, token: token))
    }
    return Handoff(runtimeId: runtimeId, clientLabel: clientLabel, computers: computers)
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

// MARK: - The app's builder

/// Runs `RefreshScript` (native/src/features/widgets/extension/entry.ts). Each
/// call makes its own JavaScript context and lets it go, so the script's memory
/// is held only while it runs.
private enum Builder {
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

  /// The reads to send a computer, and the shorter list for one paired Read only.
  static func reads(script: String) -> Reads? {
    autoreleasepool {
      guard let context = context(script: script) else { return nil }
      func list(_ readOnly: Bool) -> [Read]? {
        guard let text = context.objectForKeyedSubscript("paneWidgetReads")?.call(withArguments: [readOnly])?.toString(),
              let reads = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [[String: Any]] else { return nil }
        var result: [Read] = []
        for read in reads {
          guard let channel = read["channel"] as? String, let args = read["args"],
                let argsData = try? JSONSerialization.data(withJSONObject: args),
                let argsJSON = String(data: argsData, encoding: .utf8) else { return nil }
          result.append(Read(channel: channel, channelJSON: Handoff.quoted(channel), argsJSON: argsJSON))
        }
        return result.isEmpty ? nil : result
      }
      guard let full = list(false), let readOnly = list(true) else { return nil }
      return Reads(full: full, readOnly: readOnly)
    }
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

extension RefreshScript {
  /// The script as text, or nil when the generated file is damaged.
  static var source: String? {
    guard let data = Data(base64Encoded: base64) else { return nil }
    return String(data: data, encoding: .utf8)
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
