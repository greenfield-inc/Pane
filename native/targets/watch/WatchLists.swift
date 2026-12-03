import SwiftUI

/// The parts the two lists share.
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

  func row(_ kind: WatchGlyph.Kind, _ title: String, _ detail: String?) -> some View {
    HStack(spacing: 7) {
      WatchGlyph(kind: kind, size: 9, look: look)
      Text(title).font(.system(size: 15)).foregroundStyle(look.text).lineLimit(1).minimumScaleFactor(0.8).privacySensitive()
      Spacer(minLength: 4)
      if let detail {
        Text(detail).font(.system(size: 13)).foregroundStyle(look.muted).lineLimit(1).layoutPriority(1)
      }
    }
    .padding(.vertical, 7)
    .padding(.horizontal, 9)
    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(0.1)))
    .accessibilityElement(children: .combine)
  }

  /// "Updated 3 min ago", amber once the data is old.
  @ViewBuilder func footer(_ snapshot: WatchSnapshot, now: Date) -> some View {
    if let age = snapshot.ageText(now: now) {
      Text(snapshot.needs == nil ? "Can't reach your computer · \(age)" : (age == "now" ? "Updated now" : "Updated \(age)"))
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
  let open: (String) -> Void

  var body: some View {
    let parts = ListParts(look: look)
    let questions = model.openQuestions(now: now)
    ScrollView {
      VStack(alignment: .leading, spacing: 5) {
        parts.header("Needs you", count: questions.count)
        ForEach(questions, id: \.id) { question in
          Button {
            open(question.id)
          } label: {
            Text(question.question.isEmpty ? question.from : question.question)
              .font(.system(size: 15))
              .foregroundStyle(look.text)
              .lineLimit(1)
              .privacySensitive()
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.vertical, 7)
              .padding(.horizontal, 9)
              .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(0.1)))
          }
          .buttonStyle(.plain)
        }
        if !model.snapshot.workingRows.isEmpty {
          parts.header("Working")
          ForEach(Array(model.snapshot.workingRows.enumerated()), id: \.offset) { _, row in
            parts.row(.working, row.name, WatchAges.short(since: row.at, now: now))
          }
        }
        parts.footer(model.snapshot, now: now)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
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

  /// Who is asking, once each, in the order they asked.
  private var asking: [String] {
    var seen = Set<String>()
    return model.openQuestions(now: now).map(\.from).filter { seen.insert($0).inserted }
  }

  var body: some View {
    let parts = ListParts(look: look)
    let snapshot = model.snapshot
    ScrollView {
      VStack(alignment: .leading, spacing: 5) {
        if allClear {
          AnswerBanner(model: model, question: nil, now: now, look: look)
          if snapshot.needs == nil {
            Text("Can't reach your computer").font(.system(size: 17, weight: .semibold)).foregroundStyle(look.text)
          } else {
            Text("All clear").font(.system(size: 17, weight: .semibold)).foregroundStyle(look.ready)
          }
        }
        if !asking.isEmpty {
          parts.header("Needs you", color: look.needs)
          ForEach(asking, id: \.self) { name in parts.row(.needs, name, nil) }
        }
        if !snapshot.workingRows.isEmpty {
          parts.header("Working")
          ForEach(Array(snapshot.workingRows.enumerated()), id: \.offset) { _, row in
            parts.row(.working, row.name, WatchAges.short(since: row.at, now: now))
          }
        }
        if !snapshot.readyRows.isEmpty {
          parts.header("Ready")
          ForEach(Array(snapshot.readyRows.enumerated()), id: \.offset) { _, row in
            parts.row(.ready, row.name, WatchAges.short(since: row.at, now: now))
          }
        }
        if asking.isEmpty && snapshot.workingRows.isEmpty && snapshot.readyRows.isEmpty {
          Text("Nothing running").font(.system(size: 14)).foregroundStyle(look.muted)
        }
        parts.footer(snapshot, now: now)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
    }
    .navigationTitle(allClear ? "Pane" : "Recents")
  }
}
