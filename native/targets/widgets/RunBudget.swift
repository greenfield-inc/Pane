import Foundation

/// How many bytes of replies one run of the widget refresh may hold, shared
/// out between the computers it reads.
///
/// The extension has little memory, so all the replies of a run together stay
/// under one total. That total is split evenly: each computer has its own
/// share and can only use up its own. Before, the total was one pool taken
/// first come, first served, so one computer with very long lists could use
/// it up and the others, however small, were drawn as offline.
///
/// Within a computer's share, each of its replies takes room: all of it at
/// once when the reply says how long it is, otherwise as it arrives
/// (`WidgetRefresh.body`). A reply that would go past the share is given up and
/// the room it had taken is given back, so the computer's other, smaller
/// replies still fit. What a
/// computer is then missing is for the builder to say (machineSnapshotRead.ts):
/// without its list of Panes it is drawn from its last answer, and without its
/// statuses or approvals its line reads "Not up to date" and those lists are
/// left out. A computer is never drawn from half a reply.
///
/// Foundation only, so it can be compiled and run on its own.
actor RunBudget {
  /// What each computer may hold, in bytes.
  nonisolated let share: Int
  private var left: [String: Int]
  /// The computers that had a reply given up for room.
  private(set) var short: Set<String> = []

  /// `total` bytes between `computers` (their ids; one listed twice counts once).
  init(total: Int, computers: [String]) {
    let ids = Set(computers)
    let each = ids.isEmpty ? 0 : total / ids.count
    share = each
    left = Dictionary(uniqueKeysWithValues: ids.map { ($0, each) })
  }

  /// Takes `bytes` of a computer's share for a reply that is arriving. False
  /// when its share has less left: the reply is to be given up, and what it
  /// had taken handed back with `giveBack`.
  func take(_ bytes: Int, for computer: String) -> Bool {
    guard let has = left[computer], bytes <= has else {
      short.insert(computer)
      return false
    }
    left[computer] = has - bytes
    return true
  }

  /// Returns the room of a reply that was given up or failed partway, for the same computer's other replies.
  func giveBack(_ bytes: Int, for computer: String) {
    guard bytes > 0, let has = left[computer] else { return }
    left[computer] = min(has + bytes, share)
  }
}
