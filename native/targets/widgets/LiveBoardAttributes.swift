import ActivityKit
import Foundation

// The Live Activity's data: one "Session at a glance" board per phone (the
// live-activity plan's S-1). The app works out its content in TypeScript
// (native/src/features/liveBoard/liveBoard.ts, `LiveBoard`) and hands it over
// as JSON; this only carries it. The same JSON, with these keys, is what a
// computer will push to the activity (L4), so a key renamed here breaks those
// pushes.
//
// Two identical copies of this file exist: native/targets/widgets (the widget
// extension draws the activity) and native/modules/pane-widgets/ios (the app
// starts, updates and ends it). iOS matches the two by the type's name and
// shape, so they must not drift; liveBoardAttributes.test.ts fails when they
// differ.

/// The activity's type. Everything on the board can change, so it all lives in
/// the content state; there is nothing fixed to put here.
struct PaneBoardAttributes: ActivityAttributes {
  typealias ContentState = PaneBoardContent
}

/// `LiveBoard` from liveBoard.ts, version 1. Times are epoch milliseconds, as
/// in the TypeScript. The Android words (`android`) are left out: unknown keys
/// are ignored when decoding.
struct PaneBoardContent: Codable, Hashable {
  struct Counts: Codable, Hashable {
    var all: Int
    var needs: Int
    var working: Int
    var pinned: Int
  }

  /// The Pane working longest, with the time its clock counts from.
  struct Line: Codable, Hashable {
    var name: String
    var at: Double
    var link: String
  }

  struct Button: Codable, Hashable {
    var label: String
    var value: String
    var recommended: Bool?
  }

  /// The question that has waited longest.
  struct Question: Codable, Hashable {
    var id: String
    var from: String
    var headline: String
    var subhead: String?
    var at: Double
    /// "1 of 3", or nil with one waiting.
    var position: String?
    var revision: Int
    /// Two when one tap may answer it (drawn from L3); empty: "Open Pane to answer".
    var buttons: [Button]
    var link: String
  }

  /// The only version this build draws.
  static let knownVersion = 1

  var version: Int
  /// `working`, `needs`, `clear` or `offline`.
  var state: String
  /// When the board first went up: "since 9:04".
  var since: Double
  var updatedAt: Double
  /// After this the card calls itself out of date (ActivityKit's stale date).
  var staleAt: Double
  /// "9:40": the phone's clock at `updatedAt`, for "No update since 9:40".
  var updatedClock: String
  /// Nil when no computer answered: the counts draw as dashes.
  var counts: Counts?
  var line: Line?
  var question: Question?
  /// "studio-mac offline since 9:40", or nil when every computer answered.
  var offline: String?
  /// A tap on the card.
  var link: String

  var needsYou: Bool { state == "needs" && question != nil }

  static func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }
}
