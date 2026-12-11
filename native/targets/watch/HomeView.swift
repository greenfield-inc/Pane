import SwiftUI
import WatchKit

/// The screens reached from a question or a list.
enum WatchRoute: Hashable {
  case needs, recents, status
}

/// The watch app. It opens straight on the question at the top of the queue,
/// with its answers; the crown moves to the next question, and two small
/// buttons open the full list and Recents. With nothing waiting it is
/// Recents under "All clear". Every tap says what it did in a line pinned to
/// the bottom of the screen (`WatchFlashLine`).
struct HomeView: View {
  @ObservedObject var model: PaneWatchModel

  @State private var path: [WatchRoute] = []
  /// The id of the question the pager shows.
  @State private var shown: String?
  /// The time every age is counted from, moved on each minute so ages keep
  /// counting. Not a TimelineView: with one around the first screen, a cold
  /// start could stay on the launch image for over a minute in the simulator.
  @State private var now = Date()
  @Environment(\.scenePhase) private var scenePhase

  private let look = WatchLook(fullColor: true)

  var body: some View {
    NavigationStack(path: $path) {
      root(now: now)
        .navigationDestination(for: WatchRoute.self) { route in
          switch route {
          case .needs:
            NeedsListView(model: model, now: now, look: look, show: show)
          case .recents:
            RecentsView(model: model, now: now, look: look, allClear: false, show: show, go: go)
          case .status:
            WatchStatusView(model: model, now: now, look: look)
          }
        }
    }
    .overlay(alignment: .bottom) { WatchFlashLine(flash: model.flash, look: look) }
    .onAppear(perform: applyDebugScreen)
    // Starts over as the app becomes active or dims, so the time is right at
    // once. Dimmed (Always On), watchOS may not run it: what is shown can be
    // old, and `PaneWatchDelegate.answer` checks the age again at the tap.
    .task(id: scenePhase) {
      while !Task.isCancelled {
        now = Date()
        try? await Task.sleep(for: .seconds(60))
      }
    }
    // The complication and the Smart Stack card open the app on what needs the person.
    .onOpenURL { url in
      WatchLog.note("opened from \(url.absoluteString)")
      path = []
    }
  }

  /// Opens a list or the Status screen.
  private func go(_ route: WatchRoute) {
    WatchLog.note("tap: open \(route)")
    WKInterfaceDevice.current().play(.click)
    path.append(route)
  }

  /// Goes back to the pager on one question.
  private func show(_ id: String) {
    WatchLog.note("tap: show question \(id)")
    WKInterfaceDevice.current().play(.click)
    shown = id
    path = []
  }

  @ViewBuilder private func root(now: Date) -> some View {
    let snapshot = model.snapshot
    switch snapshot.state {
    case .loading:
      note("Open Pane on your iPhone", "Your status shows here once your iPhone has sent it.")
    case .unpaired:
      note("No computer paired", "Pair a computer in Pane on your iPhone.")
    case .ready:
      let questions = model.openQuestions(now: now)
      if questions.isEmpty {
        RecentsView(model: model, now: now, look: look, allClear: true, show: show, go: go)
      } else {
        pager(questions, now: now)
      }
    }
  }

  private func pager(_ questions: [WatchQuestion], now: Date) -> some View {
    // A question that was answered or withdrawn leaves the pager on the first one left.
    let selection = Binding<String>(
      get: { questions.contains { $0.id == shown } ? shown ?? questions[0].id : questions[0].id },
      set: { shown = $0 }
    )
    return TabView(selection: selection) {
      ForEach(Array(questions.enumerated()), id: \.element.id) { index, question in
        QuestionPage(model: model, question: question, position: index + 1, total: questions.count, now: now, look: look, go: go)
          .tag(question.id)
      }
    }
    .tabViewStyle(.verticalPage)
    // The shown question was answered or withdrawn: move to the one that
    // followed it, and forget its id so it can't pull the pager back.
    .onChange(of: questions.map(\.id)) { before, after in
      guard let gone = shown, !after.contains(gone) else { return }
      let following = before.drop { $0 != gone }.dropFirst().first { after.contains($0) }
      shown = following ?? after.last
    }
  }

  /// Nothing to show yet. The two buttons make sure a tap here says why.
  private func note(_ title: String, _ detail: String) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(look.text)
        Text(detail).font(.system(size: 14)).foregroundStyle(look.muted).fixedSize(horizontal: false, vertical: true)
        Button {
          model.checkLink()
        } label: {
          WatchPill(text: "Check my iPhone", fill: look.working, look: look)
        }
        .buttonStyle(WatchPressStyle())
        Button {
          go(.status)
        } label: {
          WatchPill(text: "Status", fill: nil, look: look)
        }
        .buttonStyle(WatchPressStyle())
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.top, 4)
      .padding(.bottom, WatchFlashLine.room)
    }
  }

  /// Debug builds: `-paneScreen needs|recents|status` opens a screen and
  /// `-panePage <n>` the nth question, for screenshots.
  private func applyDebugScreen() {
    #if DEBUG
    let arguments = ProcessInfo.processInfo.arguments
    func value(after flag: String) -> String? {
      arguments.firstIndex(of: flag).flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
    }
    if let screen = value(after: "-paneScreen") {
      path = screen == "needs" ? [.needs] : screen == "recents" ? [.recents] : screen == "status" ? [.status] : []
    }
    if let page = value(after: "-panePage").flatMap(Int.init), model.snapshot.waiting.indices.contains(page - 1) {
      shown = model.snapshot.waiting[page - 1].id
    }
    #endif
  }
}

extension PaneWatchModel {
  /// What still waits on the person: the snapshot's questions without the one
  /// whose answer was just sent (the snapshot lists it until the iPhone's
  /// next one drops it).
  func openQuestions(now: Date) -> [WatchQuestion] {
    snapshot.waiting.filter { !(answer?.hides($0.id, now: now) ?? false) }
  }
}

/// A button that shows it was pressed: the plain style barely does on a watch.
struct WatchPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.45 : 1)
      .scaleEffect(configuration.isPressed ? 0.96 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

/// A full-width button face; `fill` colours the one to prefer.
struct WatchPill: View {
  let text: String
  let fill: Color?
  let look: WatchLook

  var body: some View {
    Text(text)
      .font(.system(size: 15, weight: .semibold))
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .foregroundStyle(fill == nil ? look.text : Color.black)
      .padding(.horizontal, 8)
      .frame(maxWidth: .infinity, minHeight: 38)
      .background(Capsule().fill(fill ?? Color.white.opacity(0.16)))
      .contentShape(Capsule())
  }
}

/// What the last tap is doing or what became of it, pinned to the bottom of
/// every screen so it shows wherever the person has scrolled to.
struct WatchFlashLine: View {
  let flash: WatchFlash?
  let look: WatchLook

  /// Space a scrolling screen leaves at its end so its last row clears the line.
  static let room: CGFloat = 44

  var body: some View {
    if let flash {
      HStack(spacing: 6) {
        if flash.tone == .busy { ProgressView().controlSize(.small).frame(width: 16, height: 16) }
        Text(flash.text)
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(flash.tone == .good ? look.ready : flash.tone == .bad ? look.needs : look.text)
          .lineLimit(3)
          .minimumScaleFactor(0.8)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.vertical, 7)
      .padding(.horizontal, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(white: 0.16)))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.white.opacity(0.18)))
      .padding(.horizontal, 4)
      .padding(.bottom, 2)
      // The line is news, not a control: taps go through to what is under it.
      .allowsHitTesting(false)
      .id(flash.id)
    }
  }
}

/// The line that says what became of the last answer to a question: on its
/// way, sent, or what went wrong. Shown for two minutes, beside the answers.
struct AnswerBanner: View {
  @ObservedObject var model: PaneWatchModel
  /// A failure shows only on its own question; nil shows the last answer
  /// whatever it was for. A sent answer shows anywhere: its question is gone.
  var question: String?
  let now: Date
  let look: WatchLook

  var body: some View {
    if model.sending {
      banner("Sending your answer…", look.text)
    } else if let answer = model.answer, question == nil || answer.question == question || answer.outcome.sent, now.timeIntervalSince(answer.at) < WatchAnswerRecord.saysFor {
      if answer.outcome.sent {
        banner("Answer sent", look.ready)
      } else if answer.outcome.status == "opened" {
        banner(answer.outcome.message, look.text)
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
}
