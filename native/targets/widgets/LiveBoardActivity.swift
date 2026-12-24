import ActivityKit
import SwiftUI
import WidgetKit

// The Live Activity: one "Session at a glance" board (the live-activity plan,
// L1). It draws the Lock Screen card (StandBy enlarges the same card), the
// Dynamic Island, and from iOS 18 the Apple Watch's Smart Stack card. What it
// shows comes from the app (LiveBoardAttributes.swift); this only draws it.
//
// The island stays empty while agents work and shows the question only when
// one waits (S-1). Names and questions are marked private, so a locked phone
// shows counts and clocks only; the Dynamic Island is never shown locked.

/// The Lock Screen card, StandBy and the Dynamic Island; from iOS 18 also
/// the small card the Apple Watch's Smart Stack (and CarPlay) draws.
struct LiveBoardWidget: Widget {
  var body: some WidgetConfiguration {
    LiveBoardConfiguration.make().withWatchCard()
  }
}

extension WidgetConfiguration {
  /// The extension still runs on iOS 17, where the small family doesn't exist.
  /// An opaque result may differ under `if #available` (SE-0360).
  fileprivate func withWatchCard() -> some WidgetConfiguration {
    if #available(iOS 18.0, *) {
      return supplementalActivityFamilies([.small])
    } else {
      return self
    }
  }
}

enum LiveBoardConfiguration {
  static func make() -> ActivityConfiguration<PaneBoardAttributes> {
    ActivityConfiguration(for: PaneBoardAttributes.self) { context in
      LiveBoardLockScreen(board: context.state, stale: context.isStale)
    } dynamicIsland: { context in
      LiveBoardIsland.make(board: context.state, stale: context.isStale)
    }
  }
}

// MARK: - Look

/// The widgets' colours (Theme.swift) for the phone's light or dark mode.
private struct BoardLook: ViewModifier {
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.isLuminanceReduced) private var dimmed

  func body(content: Content) -> some View {
    // StandBy at night and the always-on display draw in one colour.
    let look = Look.make(dark: scheme == .dark, fullColor: !dimmed, linksAllowed: true, textScale: Look.textScale(for: typeSize))
    content.environment(\.look, look)
  }
}

extension View {
  fileprivate func boardLook() -> some View { modifier(BoardLook()) }
}

/// A clock counting up from `ms`, sized to its digits so it does not take
/// the whole row (a `Text(.timer)` otherwise reserves its widest width).
private struct ClockText: View {
  let ms: Double
  var font: Font

  var body: some View {
    Text(timerInterval: PaneBoardContent.date(ms)...Date.distantFuture, countsDown: false)
      .font(font)
      .monospacedDigit()
      .multilineTextAlignment(.trailing)
      .frame(maxWidth: 64, alignment: .trailing)
  }
}

/// A private name or question: a grey bar in its place while the phone is
/// locked (the plan's Privacy table), the text once Face ID recognises you.
private struct PrivateText: View {
  let text: String
  var font: Font
  var color: Color
  var lines: Int = 1

  @Environment(\.redactionReasons) private var redaction
  @Environment(\.look) private var look

  var body: some View {
    if redaction.contains(.privacy) {
      RoundedRectangle(cornerRadius: 3).fill(look.wash).frame(width: 96, height: 10)
    } else {
      Text(text).font(font).foregroundStyle(color).lineLimit(lines).privacySensitive()
    }
  }
}

// MARK: - Lock Screen and StandBy

private struct LiveBoardLockScreen: View {
  let board: PaneBoardContent
  let stale: Bool

  var body: some View {
    Group {
      if #available(iOS 18.0, *) {
        FamilyAware(board: board, stale: stale)
      } else {
        LiveBoardCard(board: board, stale: stale)
      }
    }
    .boardLook()
    .widgetURL(PaneLinks.parse(board.link))
  }
}

/// On iOS 18 the Apple Watch asks for the small card.
@available(iOS 18.0, *)
private struct FamilyAware: View {
  let board: PaneBoardContent
  let stale: Bool
  @Environment(\.activityFamily) private var family

  var body: some View {
    if family == .small {
      LiveBoardSmall(board: board, stale: stale)
    } else {
      LiveBoardCard(board: board, stale: stale)
    }
  }
}

/// The Lock Screen card: header, the four counts, and one line beneath.
private struct LiveBoardCard: View {
  let board: PaneBoardContent
  let stale: Bool

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      header
      LiveBoardCounts(counts: board.counts, needs: board.knownNeeds, dimmed: stale)
      Rectangle().fill(look.hairline).frame(height: 1)
      LiveBoardLine(board: board, stale: stale)
    }
    .padding(14)
    .activityBackgroundTint(look.fullColor ? look.background.opacity(0.78) : nil)
    .activitySystemActionForegroundColor(look.text)
  }

  private var header: some View {
    HStack(spacing: 6) {
      PaneLogo(size: 16)
      Text("Pane").font(look.font(.title)).foregroundStyle(look.text)
      Text("since \(PaneBoardContent.date(board.since), style: .time)")
        .font(look.font(.label))
        .foregroundStyle(look.muted)
      Spacer(minLength: 4)
      if stale {
        Text("No update since \(board.updatedClock)")
          .font(look.font(.label))
          .foregroundStyle(look.needs)
          .lineLimit(1)
      } else if let offline = board.offline {
        PrivateText(text: offline, font: look.font(.label), color: look.muted)
      }
    }
  }
}

private extension PaneBoardContent {
  /// The count that needs you. Nil, a dash, for a zero while a computer didn't answer: something may wait there.
  var knownNeeds: Int? {
    offline != nil && counts?.needs == 0 ? nil : counts?.needs
  }
}

/// All panes, Needs you, Working, Pinned. Each opens Home on that count.
private struct LiveBoardCounts: View {
  let counts: PaneBoardContent.Counts?
  let needs: Int?
  var dimmed: Bool

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 8) {
      count(counts?.all, "All", .allPanes, "all")
      count(needs, "Need you", .needs, "needs")
      count(counts?.working, "Working", .working, "working")
      count(counts?.pinned, "Pinned", nil, "pinned")
    }
    .opacity(dimmed ? 0.5 : 1)
  }

  private func count(_ value: Int?, _ label: String, _ glyph: Glyph?, _ tile: String) -> some View {
    Link(destination: URL(string: "pane://home?tile=\(tile)") ?? PaneLinks.home) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 4) {
          if let glyph {
            GlyphView(glyph: glyph, size: 8)
          } else {
            Image(systemName: "pin.fill").font(.system(size: 8, weight: .semibold)).foregroundStyle(look.muted)
          }
          Text(value.map(String.init) ?? "–")
            .font(look.font(size: 20, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(look.text)
        }
        Text(label).font(look.font(.label)).foregroundStyle(look.muted).lineLimit(1)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

/// The line under the counts: the question when one waits, else the Pane
/// working longest, else "All clear" or the offline line.
private struct LiveBoardLine: View {
  let board: PaneBoardContent
  let stale: Bool

  @Environment(\.look) private var look

  var body: some View {
    if let question = board.question, board.needsYou {
      Link(destination: PaneLinks.parse(question.link)) {
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            GlyphView(glyph: .needs, size: 9)
            PrivateText(text: question.headline, font: look.font(.question), color: look.text, lines: 2)
            Spacer(minLength: 4)
            ClockText(ms: question.at, font: look.font(.label)).foregroundStyle(look.needs)
          }
          HStack(spacing: 4) {
            PrivateText(text: question.from, font: look.font(.detail), color: look.muted)
            if let position = question.position {
              Text("· \(position)").font(look.font(.detail)).foregroundStyle(look.muted)
            }
            Spacer(minLength: 4)
            // Buttons come with L3; until then, and for any other kind, Pane answers.
            if !stale {
              Text("Open Pane to answer").font(look.font(.chip)).foregroundStyle(look.button)
            }
          }
        }
      }
    } else if let line = board.line, board.state == "working" {
      Link(destination: PaneLinks.parse(line.link)) {
        HStack(spacing: 6) {
          GlyphView(glyph: .working, size: 8)
          PrivateText(text: line.name, font: look.font(.name), color: look.text)
          Spacer(minLength: 4)
          ClockText(ms: line.at, font: look.font(.label)).foregroundStyle(look.muted)
        }
      }
    } else if board.state == "offline" {
      // Which computer is offline is in the header, hidden while locked; never a name here.
      Text("Can't check every computer")
        .font(look.font(.body))
        .foregroundStyle(look.muted)
        .lineLimit(1)
    } else {
      HStack(spacing: 6) {
        GlyphView(glyph: .ready, size: 8)
        Text(board.state == "clear" ? "All clear" : "Agents working").font(look.font(.name)).foregroundStyle(look.text)
      }
    }
  }
}

// MARK: - Apple Watch Smart Stack

/// The counts and, when one waits, the question; never buttons (the plan's
/// iPhone table). A tap opens the Watch app.
private struct LiveBoardSmall: View {
  let board: PaneBoardContent
  let stale: Bool

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let question = board.question, board.needsYou {
        HStack(spacing: 4) {
          GlyphView(glyph: .needs, size: 8)
          Text(board.counts.map { "\($0.needs) need you" } ?? "Needs you").font(look.font(.chip)).foregroundStyle(look.needs)
          Spacer(minLength: 2)
          ClockText(ms: question.at, font: look.font(.label)).foregroundStyle(look.needs)
        }
        PrivateText(text: question.headline, font: look.font(.detail), color: look.text, lines: 2)
      } else {
        HStack(spacing: 8) {
          small(board.counts?.working, .working)
          small(board.knownNeeds, .needs)
          small(board.counts?.all, .allPanes)
          small(board.counts?.pinned, nil)
        }
        // No computer's name: the watch shows this card while locked too.
        Text(stale ? "No update since \(board.updatedClock)" : board.state == "clear" ? "All clear" : board.offline != nil ? "Can't check every computer" : "Working")
          .font(look.font(.label))
          .foregroundStyle(stale ? look.needs : look.muted)
          .lineLimit(1)
      }
    }
    .padding(8)
  }

  /// A count with its mark; nil marks Pinned with a pin.
  private func small(_ value: Int?, _ glyph: Glyph?) -> some View {
    HStack(spacing: 3) {
      if let glyph {
        GlyphView(glyph: glyph, size: 7)
      } else {
        Image(systemName: "pin.fill").font(.system(size: 7, weight: .semibold)).foregroundStyle(look.muted)
      }
      Text(value.map(String.init) ?? "–").font(look.font(size: 16, weight: .semibold)).monospacedDigit().foregroundStyle(look.text)
    }
    .opacity(stale ? 0.5 : 1)
  }
}

// MARK: - Dynamic Island

/// Empty while nothing needs you; the question and its waiting clock when one
/// waits. Hold the island to open it again.
enum LiveBoardIsland {
  static func make(board: PaneBoardContent, stale: Bool) -> DynamicIsland {
    let asking = board.needsYou && !stale ? board.question : nil
    return DynamicIsland {
      DynamicIslandExpandedRegion(.leading) {
        IslandLeading(asking: asking != nil).boardLook().environment(\.colorScheme, .dark)
      }
      DynamicIslandExpandedRegion(.trailing) {
        if let asking {
          ClockText(ms: asking.at, font: .system(size: 14, weight: .semibold)).foregroundStyle(Look.islandNeeds)
        }
      }
      DynamicIslandExpandedRegion(.bottom) {
        Group {
          if let asking {
            IslandQuestion(question: asking)
          } else {
            LiveBoardCounts(counts: board.counts, needs: board.knownNeeds, dimmed: stale)
          }
        }
        .boardLook()
        .environment(\.colorScheme, .dark)
      }
    } compactLeading: {
      if let asking {
        HStack(spacing: 4) {
          GlyphView(glyph: .needs, size: 12)
          // "1 of 3" as "1/3": the compact island has room for little more.
          if let position = asking.position {
            Text(position.replacingOccurrences(of: " of ", with: "/"))
              .font(.system(size: 13, weight: .semibold))
              .monospacedDigit()
              .foregroundStyle(Look.islandNeeds)
          }
        }
        .boardLook()
        .environment(\.colorScheme, .dark)
      }
    } compactTrailing: {
      if let asking {
        ClockText(ms: asking.at, font: .system(size: 14, weight: .semibold)).foregroundStyle(Look.islandNeeds)
      }
    } minimal: {
      if asking != nil {
        GlyphView(glyph: .needs, size: 12).boardLook().environment(\.colorScheme, .dark)
      }
    }
    .widgetURL(PaneLinks.parse(asking?.link ?? board.link))
    .keylineTint(asking != nil ? Look.islandNeeds : nil)
  }
}

private struct IslandLeading: View {
  let asking: Bool

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 6) {
      PaneLogo(size: 18)
      if asking {
        Text("Needs you").font(look.font(.chip)).foregroundStyle(Look.islandNeeds)
      }
    }
  }
}

private struct IslandQuestion: View {
  let question: PaneBoardContent.Question

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(question.headline).font(look.font(.question)).foregroundStyle(.white).lineLimit(2)
      HStack(spacing: 4) {
        Text(question.from).font(look.font(.detail)).foregroundStyle(.white.opacity(0.62)).lineLimit(1)
        if let position = question.position {
          Text("· \(position)").font(look.font(.detail)).foregroundStyle(.white.opacity(0.62))
        }
        Spacer(minLength: 4)
        Text("Open Pane to answer").font(look.font(.chip)).foregroundStyle(Look.islandNeeds)
      }
    }
  }
}

extension Look {
  /// The island is always black: the dark theme's amber.
  static let islandNeeds = Color(hex: 0xd29922)
}
