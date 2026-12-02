import SwiftUI

/// The watch app's one screen for now: the three counts and how old they are,
/// and what became of an answer tapped on the Smart Stack card.
struct HomeView: View {
  @ObservedObject var model: PaneWatchModel

  private let look = WatchLook(fullColor: true)

  var body: some View {
    // Redrawn every minute so the age below the counts keeps counting.
    TimelineView(.periodic(from: .now, by: 60)) { context in
      let snapshot = model.snapshot
      ScrollView {
        VStack(alignment: .leading, spacing: 6) {
          answerLine(now: context.date)
          switch snapshot.state {
          case .ready:
            // Amber is for something waiting: a zero is drawn like the other counts.
            row(.needs, snapshot.needs, "Needs you", snapshot.needs == 0 ? look.text : look.needs)
            row(.working, snapshot.working, "Working", look.text)
            row(.ready, snapshot.ready, "Ready", look.text)
            footer(snapshot, now: context.date)
          case .loading:
            note("Open Pane on your iPhone", "Your status shows here once your iPhone has sent it.")
          case .unpaired:
            note("No computer paired", "Pair a computer in Pane on your iPhone.")
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
      }
    }
  }

  private func row(_ kind: WatchGlyph.Kind, _ count: Int?, _ label: String, _ color: Color) -> some View {
    HStack(spacing: 8) {
      WatchGlyph(kind: kind, size: 11, look: look)
      Text(label).font(.system(size: 16)).foregroundStyle(look.text)
      Spacer(minLength: 4)
      Text(watchCountText(count))
        .font(.system(size: 20, weight: .semibold, design: .rounded))
        .foregroundStyle(count == nil ? look.muted : color)
    }
    .padding(.vertical, 8)
    .padding(.horizontal, 10)
    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.1)))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(count.map { "\(label): \($0)" } ?? "\(label): not known")
  }

  /// What became of the answer just tapped on the Smart Stack card, which
  /// opened this app to send it. Shown for two minutes.
  @ViewBuilder private func answerLine(now: Date) -> some View {
    if model.sending {
      banner("Sending your answer…", look.text)
    } else if let answer = model.answer, now.timeIntervalSince(answer.at) < WatchAnswerRecord.saysFor {
      if answer.outcome.sent {
        banner("Answer sent", look.ready)
      } else {
        banner(answer.outcome.message, look.needs)
      }
    }
  }

  private func banner(_ text: String, _ color: Color) -> some View {
    Text(text)
      .font(.system(size: 15, weight: .semibold))
      .foregroundStyle(color)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, 6)
      .padding(.horizontal, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.1)))
  }

  @ViewBuilder private func footer(_ snapshot: WatchSnapshot, now: Date) -> some View {
    if let age = snapshot.ageText(now: now) {
      let updated = age == "now" ? "Updated now" : "Updated \(age)"
      Text(snapshot.needs == nil ? "Can't reach your computer · \(age)" : updated)
        .font(.system(size: 13))
        .foregroundStyle(snapshot.isAmber(now: now) ? look.needs : look.muted)
        .padding(.top, 2)
        .padding(.horizontal, 2)
    }
  }

  private func note(_ title: String, _ detail: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(look.text)
      Text(detail).font(.system(size: 14)).foregroundStyle(look.muted)
    }
    .padding(.top, 4)
  }
}
