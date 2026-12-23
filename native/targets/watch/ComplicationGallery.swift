#if DEBUG
import SwiftUI
import WatchKit

/// Debug builds only (`-paneGallery <state>`): draws the complication views at
/// the sizes a watch face gives them on this watch, for screenshots. A
/// simulator can't be told to put a complication on a face, so this is how
/// each shape is checked. Two things differ from a real face: the corner's
/// label is curved there and straight here, and the line above the time uses
/// the face's own font.
struct ComplicationGallery: View {
  private let look = WatchLook(fullColor: !ProcessInfo.processInfo.arguments.contains("-paneTinted"))

  private var snapshot: WatchSnapshot {
    let arguments = ProcessInfo.processInfo.arguments
    let state = arguments.firstIndex(of: "-paneGallery").flatMap {
      arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil
    }
    let json = PaneWatchDemo.json(from: ["-paneDemo", state ?? "needs"]) ?? WatchSample.json()
    return WatchSnapshot.decode(Data(json.utf8))
  }

  /// Apple's sizes for the circular, corner and rectangular shapes, by screen width.
  private var sizes: (circular: CGFloat, corner: CGFloat, rectangular: CGSize) {
    let width = WKInterfaceDevice.current().screenBounds.width
    if width < 180 { return (44.5, 34, CGSize(width: 165, height: 72.5)) }
    if width < 200 { return (50, 38, CGSize(width: 184, height: 80.5)) }
    return (50, 38, CGSize(width: 191, height: 81.5))
  }

  /// `-paneCard` draws the rectangular shape as the Smart Stack shows it, with
  /// its answer buttons; `-paneCardFailed` adds a tap that could not be sent
  /// and `-paneCardRefused` one the computer refused.
  @ViewBuilder private func rectangular(_ snapshot: WatchSnapshot, now: Date) -> some View {
    let arguments = ProcessInfo.processInfo.arguments
    if arguments.contains("-paneCard") || arguments.contains("-paneCardFailed") || arguments.contains("-paneCardRefused") {
      let refused = WatchAnswerOutcome(status: "refused", message: "Already answered by you on MacBook. Nothing was sent.")
      let outcome: WatchAnswerOutcome? = arguments.contains("-paneCardFailed") ? .unreachable : arguments.contains("-paneCardRefused") ? refused : nil
      let answer = snapshot.waiting.first.flatMap { top in outcome.map { WatchAnswerRecord(question: top.id, outcome: $0, at: now) } }
      WatchCard(snapshot: snapshot, answer: answer, now: now, look: look)
    } else {
      WatchRectangular(snapshot: snapshot, now: now, look: look)
    }
  }

  var body: some View {
    let snapshot = self.snapshot
    let now = Date()
    VStack(spacing: 5) {
      Text(snapshot.datedSummary(now: now))
        .font(.system(size: 13, weight: .medium))
        .lineLimit(1)
        .foregroundStyle(look.text)
      HStack(spacing: 14) {
        WatchCircular(snapshot: snapshot, now: now, look: look)
          .frame(width: sizes.circular, height: sizes.circular)
          .background(Circle().fill(Color.white.opacity(0.12)))
        VStack(spacing: 0) {
          WatchCorner(snapshot: snapshot, now: now, look: look)
            .frame(width: sizes.corner, height: sizes.corner)
          Text(watchCornerLabel(snapshot, now: now))
            .font(.system(size: 9, weight: .semibold))
            .foregroundStyle(look.text)
        }
      }
      rectangular(snapshot, now: now)
        .frame(width: sizes.rectangular.width, height: sizes.rectangular.height)
        .background(RoundedRectangle(cornerRadius: 6).stroke(Color.white.opacity(0.15)))
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.black)
    .ignoresSafeArea()
  }
}
#endif
