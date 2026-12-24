import SwiftUI

/// The parts the lists share.
private struct ListParts {
  let look: WatchLook

  func header(_ text: String, count: Int? = nil, color: Color? = nil) -> some View {
    HStack(spacing: 5) {
      Text(text).font(.system(size: 13, weight: .semibold)).foregroundStyle(color ?? look.muted)
      if let count {
        Text("\(count)").font(.system(size: 12, weight: .bold, design: .rounded)).foregroundStyle(look.needs)
      }
      Spacer(minLength: 0)
    }
    .padding(.top, 4)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }

  /// A row's face. Every row is a button: see `paneRow` and the question rows.
  func row(_ kind: WatchGlyph.Kind?, _ title: String, _ detail: String?) -> some View {
    HStack(spacing: 7) {
      if let kind { WatchGlyph(kind: kind, size: 9, look: look) }
      Text(title).font(.system(size: 15)).foregroundStyle(look.text).lineLimit(1).minimumScaleFactor(0.8).privacySensitive()
      Spacer(minLength: 4)
      if let detail {
        Text(detail).font(.system(size: 13)).foregroundStyle(look.muted).lineLimit(1).layoutPriority(1)
      }
    }
    .padding(.vertical, 7)
    .padding(.horizontal, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(0.1)))
    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
  }

  /// A Pane at work or ready. The watch can't show a Pane, so a tap asks the
  /// iPhone to open it there, and says so.
  func paneRow(_ kind: WatchGlyph.Kind, _ pane: WatchPaneRow, now: Date, model: PaneWatchModel) -> some View {
    Button {
      if let open = pane.open {
        model.send("open", to: open)
      } else {
        WatchLog.note("tap: a Pane row the iPhone sent no link for")
        model.say("Open Pane on your iPhone to see this Pane.", .plain)
      }
    } label: {
      row(kind, pane.name, WatchAges.short(since: pane.at, now: now))
    }
    .buttonStyle(WatchPressStyle())
    .accessibilityHint("Opens this Pane on your iPhone")
  }

  /// "3 more on iPhone", under a list the iPhone sent only the first rows of
  /// (WatchPayload.swift keeps six of a kind, and none in a snapshot cut for
  /// size). `count` is how many there are; nil is a count the iPhone can't
  /// vouch for, and then nothing is said.
  @ViewBuilder func more(_ count: Int?, shown: Int) -> some View {
    if let count, count > shown {
      Text(shown == 0 ? "\(count) on iPhone" : "\(count - shown) more on iPhone")
        .font(.system(size: 13))
        .foregroundStyle(look.muted)
        .padding(.horizontal, 9)
        .accessibilityLabel(shown == 0 ? "\(count) on your iPhone" : "\(count - shown) more on your iPhone")
    }
  }

  /// Whether a kind of Pane gets its header: it has rows, or the count says there are some the iPhone sent no rows for.
  func lists(_ rows: [WatchPaneRow], count: Int?) -> Bool {
    !rows.isEmpty || (count ?? 0) > 0
  }

  /// "Updated 3 min ago", amber once the data is old.
  @ViewBuilder func footer(_ snapshot: WatchSnapshot, now: Date) -> some View {
    if let age = snapshot.ageText(now: now) {
      Text(snapshot.needs == nil && snapshot.unsure == nil ? "Can't reach your computer · \(age)" : (age == "now" ? "Updated now" : "Updated \(age)"))
        .font(.system(size: 13))
        .foregroundStyle(snapshot.isAmber(now: now) ? look.needs : look.muted)
        .padding(.top, 2)
    }
  }
}

/// Every question on one line each, then the Panes at work. A tap on a
/// question goes back to the pager on that question.
struct NeedsListView: View {
  @ObservedObject var model: PaneWatchModel
  let now: Date
  let look: WatchLook
  let show: (String) -> Void

  var body: some View {
    let parts = ListParts(look: look)
    let questions = model.openQuestions(now: now)
    ScrollView {
      VStack(alignment: .leading, spacing: 5) {
        parts.header("Needs you", count: questions.count)
        ForEach(questions, id: \.id) { question in
          Button {
            show(question.id)
          } label: {
            parts.row(nil, question.question.isEmpty ? question.from : question.question, nil)
          }
          .buttonStyle(WatchPressStyle())
        }
        if parts.lists(model.snapshot.workingRows, count: model.snapshot.working) {
          parts.header("Working")
          ForEach(Array(model.snapshot.workingRows.enumerated()), id: \.offset) { _, row in
            parts.paneRow(.working, row, now: now, model: model)
          }
          parts.more(model.snapshot.working, shown: model.snapshot.workingRows.count)
        }
        parts.footer(model.snapshot, now: now)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, WatchFlashLine.room)
    }
    .navigationTitle("Needs you")
  }
}

/// Recents, grouped by what each Pane is doing: Needs you, Working, Ready.
/// It is also the whole app when nothing waits (`allClear`).
struct RecentsView: View {
  @ObservedObject var model: PaneWatchModel
  let now: Date
  let look: WatchLook
  let allClear: Bool
  /// Goes to one question in the pager.
  let show: (String) -> Void
  let go: (WatchRoute) -> Void

  /// The first question from each Pane that asks, in the order they asked.
  private var asking: [WatchQuestion] {
    var seen = Set<String>()
    return model.openQuestions(now: now).filter { seen.insert($0.from).inserted }
  }

  var body: some View {
    let parts = ListParts(look: look)
    let snapshot = model.snapshot
    ScrollView {
      VStack(alignment: .leading, spacing: 5) {
        if allClear {
          AnswerBanner(model: model, question: nil, now: now, look: look)
          if let doubt = snapshot.doubt(now: now) {
            Text(doubt).font(.system(size: 17, weight: .semibold)).foregroundStyle(look.text)
          } else {
            Text("All clear").font(.system(size: 17, weight: .semibold)).foregroundStyle(look.ready)
          }
        }
        if !asking.isEmpty {
          parts.header("Needs you", color: look.needs)
          ForEach(asking, id: \.id) { question in
            Button {
              show(question.id)
            } label: {
              parts.row(.needs, question.from, nil)
            }
            .buttonStyle(WatchPressStyle())
          }
        }
        let working = parts.lists(snapshot.workingRows, count: snapshot.working)
        let ready = parts.lists(snapshot.readyRows, count: snapshot.ready)
        if working {
          parts.header("Working")
          ForEach(Array(snapshot.workingRows.enumerated()), id: \.offset) { _, row in
            parts.paneRow(.working, row, now: now, model: model)
          }
          parts.more(snapshot.working, shown: snapshot.workingRows.count)
        }
        if ready {
          parts.header("Ready")
          ForEach(Array(snapshot.readyRows.enumerated()), id: \.offset) { _, row in
            parts.paneRow(.ready, row, now: now, model: model)
          }
          parts.more(snapshot.ready, shown: snapshot.readyRows.count)
        }
        if asking.isEmpty && !working && !ready {
          Text("Nothing running").font(.system(size: 14)).foregroundStyle(look.muted)
        }
        parts.footer(snapshot, now: now)
        Button {
          go(.status)
        } label: {
          Text("Status")
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(look.muted)
            .frame(maxWidth: .infinity, minHeight: 32)
            .background(Capsule().stroke(Color.white.opacity(0.22)))
            .contentShape(Capsule())
        }
        .buttonStyle(WatchPressStyle())
        .padding(.top, 4)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, WatchFlashLine.room)
    }
    .navigationTitle(allClear ? "Pane" : "Recents")
  }
}

/// What the watch knows about its link to the iPhone, and what it did with
/// the last taps: the screen to read out when something on the watch seems
/// to do nothing.
struct WatchStatusView: View {
  @ObservedObject var model: PaneWatchModel
  let now: Date
  let look: WatchLook

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        line("iPhone", model.reachable ? "In reach" : "Out of reach", model.reachable ? look.ready : look.needs)
        line("Status from iPhone", statusAge, model.snapshot.canAnswer(now: now) ? look.text : look.needs)
        if let answer = model.answer {
          line("Last answer", "\(WatchAges.short(since: answer.at, now: now)): \(answer.outcome.sent ? "sent" : answer.outcome.message)", look.text)
        }
        Button {
          model.checkLink()
        } label: {
          WatchPill(text: "Check my iPhone", fill: look.working, look: look)
        }
        .buttonStyle(WatchPressStyle())
        Text("Last events").font(.system(size: 13, weight: .semibold)).foregroundStyle(look.muted).padding(.top, 4)
        // Read again whenever a tap changes what the bottom line says.
        let events = WatchLog.recent(14)
        if events.isEmpty {
          Text("Nothing yet").font(.system(size: 12)).foregroundStyle(look.muted)
        }
        ForEach(Array(events.enumerated()), id: \.offset) { _, event in
          Text(event).font(.system(size: 11, design: .monospaced)).foregroundStyle(look.text).fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, WatchFlashLine.room)
    }
    .navigationTitle("Status")
  }

  private var statusAge: String {
    switch model.snapshot.state {
    case .loading: return "None yet"
    case .unpaired: return "No computer paired"
    case .ready:
      let age = model.snapshot.ageText(now: now) ?? "now"
      return age == "now" ? "Just now" : age.prefix(1).uppercased() + String(age.dropFirst())
    }
  }

  private func line(_ title: String, _ value: String, _ color: Color) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(look.muted)
      Text(value).font(.system(size: 14, weight: .medium)).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }
  }
}
