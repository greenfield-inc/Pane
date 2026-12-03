import SwiftUI

/// Where the lists are reached from a question's two small buttons.
enum WatchRoute: Hashable {
  case needs, recents
}

/// The watch app. It opens straight on the question at the top of the queue,
/// with its answers; the crown moves to the next question, and two small
/// buttons open the full list and Recents. With nothing waiting it is
/// Recents under "All clear".
struct HomeView: View {
  @ObservedObject var model: PaneWatchModel

  @State private var path: [WatchRoute] = []
  /// The id of the question the pager shows.
  @State private var shown: String?

  private let look = WatchLook(fullColor: true)

  var body: some View {
    NavigationStack(path: $path) {
      // Each screen redraws every minute so ages keep counting. The clock sits
      // inside the stack: with the stack inside the clock, the first screen
      // stayed on the launch image in the simulator.
      TimelineView(.periodic(from: .now, by: 60)) { context in
        root(now: context.date)
      }
      .navigationDestination(for: WatchRoute.self) { route in
        TimelineView(.periodic(from: .now, by: 60)) { context in
          switch route {
          case .needs:
            NeedsListView(model: model, now: context.date, look: look) { id in
              shown = id
              path = []
            }
          case .recents:
            RecentsView(model: model, now: context.date, look: look, allClear: false)
          }
        }
      }
    }
    .onAppear(perform: applyDebugScreen)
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
        RecentsView(model: model, now: now, look: look, allClear: true)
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
        QuestionPage(model: model, question: question, position: index + 1, total: questions.count, now: now, look: look)
          .tag(question.id)
      }
    }
    .tabViewStyle(.verticalPage)
  }

  private func note(_ title: String, _ detail: String) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(look.text)
        Text(detail).font(.system(size: 14)).foregroundStyle(look.muted)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.top, 4)
    }
  }

  /// Debug builds: `-paneScreen needs|recents` opens a list and `-panePage <n>`
  /// the nth question, for screenshots.
  private func applyDebugScreen() {
    #if DEBUG
    let arguments = ProcessInfo.processInfo.arguments
    func value(after flag: String) -> String? {
      arguments.firstIndex(of: flag).flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
    }
    if let screen = value(after: "-paneScreen") {
      path = screen == "needs" ? [.needs] : screen == "recents" ? [.recents] : []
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

  /// Sends an answer exactly as the Smart Stack card's button does.
  func send(_ value: String, for question: WatchQuestion) {
    guard !sending else { return }
    Task { _ = try? await PaneAnswerIntent(question: question.id, value: value).perform() }
  }
}

/// The line that says what became of the last answer: on its way, sent, or
/// what went wrong. Shown for two minutes.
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
