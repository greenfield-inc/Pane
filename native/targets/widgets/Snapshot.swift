import Foundation

// The status snapshot the app saves for the widgets, as described field by
// field in native/src/features/widgets/widgetSnapshot.ts. The widgets never
// talk to a computer: this file is their only data. Decoding is forgiving on
// purpose: unknown fields are ignored, a missing optional field falls back,
// a broken row is dropped, and a file that can't be read at all draws the
// loading state instead of crashing the widget.

/// A row's status. `word` is what the row shows and what VoiceOver says.
enum PaneStatus: String {
  case working, needs, ready, idle

  var word: String {
    switch self {
    case .working: return "Working"
    case .needs: return "Needs you"
    case .ready: return "Ready"
    case .idle: return "Idle"
    }
  }
}

/// A machine's colour for each theme, as "#rrggbb".
struct ThemedHex: Equatable {
  var light: String
  var dark: String

  static let neutral = ThemedHex(light: "#6b7280", dark: "#6e7681")
}

/// A Pane's row in Recent Panes, or under Working in Needs you.
struct PaneRow: Equatable {
  var id: String
  var name: String
  var status: PaneStatus
  var paused: Bool
  var faded: Bool
  var at: Date
  var detail: String?
  var machineName: String
  var machineColor: ThemedHex
  var link: URL
}

/// Something waiting on the person: an approval, or a Pane at a terminal prompt.
struct WaitingQuestion: Equatable {
  var id: String
  var isTerminal: Bool
  var from: String
  var question: String
  var at: Date
  var link: URL
}

/// One computer's line on the Status board.
struct MachineLine: Equatable {
  var key: String
  var name: String
  var color: ThemedHex
  var reachable: Bool
  var label: String
  var labelNeeds: Bool
  var strip: String?
  var link: URL
}

/// Set while nothing is known to wait but a computer didn't say: what Needs you
/// says in place of "All clear". `locked` names no computer, for the lock screen.
struct UnsureNote: Equatable {
  var text: String
  var locked: String

  static let outOfDate = UnsureNote(text: "Not up to date", locked: "Not up to date")
}

/// Set when the phone has no fresh data from the computer most rows are on.
struct UnreachableNote: Equatable {
  var name: String
  var since: String
  var note: String
}

/// Home's four counts (All panes, Needs you, Working, Pinned), and Ready,
/// which the Needs you widget still draws. Nil is a count the phone can't
/// vouch for: it draws a dash.
struct PaneCounts: Equatable {
  var all: Int?
  var needs: Int?
  var working: Int?
  var ready: Int?
  var pinned: Int?
}

struct WidgetSnapshot: Equatable {
  enum State: String {
    case unpaired, loading, ready
  }

  static let supportedVersion = 1

  var updatedAt: Date
  var state: State
  var unreachable: UnreachableNote?
  var counts: PaneCounts
  var unsure: UnsureNote?
  var machines: [MachineLine]
  var pinned: [PaneRow]
  var recent: [PaneRow]
  var waiting: [WaitingQuestion]
  var working: [PaneRow]
  var ready: [PaneRow]
  /// The first pinned Pane: the lock screen's rectangular Recent Panes shows it.
  var topPin: PaneRow?

  /// What the widgets draw before the app has saved anything they can read.
  static let loading = WidgetSnapshot(
    updatedAt: Date(timeIntervalSince1970: 0),
    state: .loading,
    unreachable: nil,
    counts: PaneCounts(),
    unsure: nil,
    machines: [],
    pinned: [],
    recent: [],
    waiting: [],
    working: [],
    ready: [],
    topPin: nil
  )
}

/// The fixed links headers and counts open (WIDGET_LINKS in widgetSnapshot.ts).
enum PaneLinks {
  static let home = URL(string: "pane://home")!
  static let recent = URL(string: "pane://recent")!
  static let all = URL(string: "pane://home?tile=all")!
  static let needs = URL(string: "pane://home?tile=needs")!
  static let working = URL(string: "pane://home?tile=working")!
  static let pinned = URL(string: "pane://home?tile=pinned")!

  /// A link from the snapshot. Anything that is not one of the app's own
  /// `pane://` links opens Home instead, so a bad file can't send a tap elsewhere.
  static func parse(_ text: String?) -> URL {
    guard let text, let url = URL(string: text), url.scheme == "pane" else { return home }
    return url
  }
}

/// Reads the snapshot from the app group the app and this extension share.
enum SnapshotStore {
  static let appGroup = "group.com.dcouple.pane.mobile"
  static let folder = "widgets"
  static let fileName = "snapshot.json"

  /// The saved snapshot, or the loading state when the file is missing,
  /// unreadable, or written by a version of the app this extension doesn't know.
  static func load() -> WidgetSnapshot {
    guard let folder = folderURL(), let data = try? Data(contentsOf: folder.appendingPathComponent(fileName)) else { return .loading }
    return decode(data)
  }

  /// The widgets' folder in the app group, or nil in a build without the group.
  static func folderURL() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?.appendingPathComponent(folder, isDirectory: true)
  }

  static func decode(_ data: Data) -> WidgetSnapshot {
    (try? JSONDecoder().decode(WidgetSnapshot.self, from: data)) ?? .loading
  }
}

// MARK: - Forgiving decoding

/// Why a value was refused: it lacks something the widgets can't draw without.
private struct Unusable: Error {}

/// Lets the decoders below name JSON fields with plain strings.
private struct Field: CodingKey, ExpressibleByStringLiteral {
  var stringValue: String
  var intValue: Int? { nil }

  init(stringLiteral value: String) { stringValue = value }
  init?(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { return nil }
}

/// An array element that decodes to nil instead of failing the whole array.
private struct Tolerant<Value: Decodable>: Decodable {
  let value: Value?

  init(from decoder: Decoder) throws {
    value = try? Value(from: decoder)
  }
}

private extension KeyedDecodingContainer where Key == Field {
  func text(_ key: Field) -> String? {
    try? decodeIfPresent(String.self, forKey: key)
  }

  func flag(_ key: Field) -> Bool {
    (try? decodeIfPresent(Bool.self, forKey: key)) ?? false
  }

  func number(_ key: Field) -> Double? {
    try? decodeIfPresent(Double.self, forKey: key)
  }

  /// A whole count, or nil for null, a missing field or something that is not a number.
  func count(_ key: Field) -> Int? {
    guard let value = number(key), value.isFinite, value >= 0, value < 1_000_000 else { return nil }
    return Int(value)
  }

  /// Epoch milliseconds as a date; a missing time reads as "long ago".
  func time(_ key: Field) -> Date {
    Date(timeIntervalSince1970: (number(key) ?? 0) / 1000)
  }

  func value<Value: Decodable>(_ key: Field, as type: Value.Type) -> Value? {
    try? decodeIfPresent(type, forKey: key)
  }

  /// Every element that decodes; a broken one is skipped.
  func list<Value: Decodable>(_ key: Field, of type: Value.Type) -> [Value] {
    let items = try? decodeIfPresent([Tolerant<Value>].self, forKey: key)
    return (items ?? []).compactMap { $0.value }
  }
}

extension ThemedHex: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    let light = fields.text("light")
    let dark = fields.text("dark")
    self.light = light ?? dark ?? ThemedHex.neutral.light
    self.dark = dark ?? light ?? ThemedHex.neutral.dark
  }
}

extension PaneRow: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    guard let name = fields.text("name"), !name.isEmpty else { throw Unusable() }
    self.name = name
    id = fields.text("id") ?? name
    status = fields.text("status").flatMap(PaneStatus.init(rawValue:)) ?? .idle
    paused = fields.flag("paused")
    faded = fields.flag("faded")
    at = fields.time("at")
    detail = fields.text("detail")
    machineName = fields.text("machineName") ?? ""
    machineColor = fields.value("machineColor", as: ThemedHex.self) ?? .neutral
    link = PaneLinks.parse(fields.text("link"))
  }
}

extension WaitingQuestion: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    guard let from = fields.text("from"), !from.isEmpty else { throw Unusable() }
    self.from = from
    id = fields.text("id") ?? from
    isTerminal = fields.text("kind") == "terminal"
    question = fields.text("question") ?? ""
    at = fields.time("at")
    link = PaneLinks.parse(fields.text("link"))
    // `choices` is left unread on purpose: the widgets don't answer yet.
  }
}

extension MachineLine: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    guard let name = fields.text("name"), !name.isEmpty else { throw Unusable() }
    self.name = name
    key = fields.text("key") ?? name
    color = fields.value("color", as: ThemedHex.self) ?? .neutral
    reachable = fields.flag("reachable")
    label = fields.text("label") ?? ""
    labelNeeds = fields.flag("labelNeeds")
    strip = fields.text("strip")
    link = PaneLinks.parse(fields.text("link"))
  }
}

extension UnreachableNote: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    name = fields.text("name") ?? ""
    since = fields.text("since") ?? ""
    note = fields.text("note") ?? ""
  }
}

extension UnsureNote: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    text = fields.text("text") ?? UnsureNote.outOfDate.text
    locked = fields.text("locked") ?? UnsureNote.outOfDate.locked
  }
}

extension PaneCounts: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    all = fields.count("all")
    needs = fields.count("needs")
    working = fields.count("working")
    ready = fields.count("ready")
    pinned = fields.count("pinned")
  }
}

extension WidgetSnapshot: Decodable {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    // A file from another version may mean something else by the same fields.
    guard fields.count("version") == WidgetSnapshot.supportedVersion else { throw Unusable() }
    updatedAt = fields.time("updatedAt")
    state = fields.text("state").flatMap(State.init(rawValue:)) ?? .loading
    unreachable = fields.value("unreachable", as: UnreachableNote.self)
    counts = fields.value("counts", as: PaneCounts.self) ?? PaneCounts()
    unsure = fields.value("unsure", as: UnsureNote.self)
    machines = fields.list("machines", of: MachineLine.self)
    pinned = fields.list("pinned", of: PaneRow.self)
    recent = fields.list("recent", of: PaneRow.self)
    waiting = fields.list("waiting", of: WaitingQuestion.self)
    working = fields.list("working", of: PaneRow.self)
    ready = fields.list("ready", of: PaneRow.self)
    topPin = fields.value("topPin", as: PaneRow.self)
  }
}
