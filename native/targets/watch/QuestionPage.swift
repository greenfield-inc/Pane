import SwiftUI

/// One question, with every way the watch can answer it: Deny and Approve
/// side by side, a button for each choice, or a dictated reply. Anything the
/// watch can't answer offers "Open on iPhone".
struct QuestionPage: View {
  @ObservedObject var model: PaneWatchModel
  let question: WatchQuestion
  let position: Int
  let total: Int
  let now: Date
  let look: WatchLook

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        Text("\(position) of \(total)")
          .font(.system(size: 12, weight: .bold, design: .rounded))
          .foregroundStyle(look.needs)
        HStack(spacing: 4) {
          // Anyone near the wrist could read these, so the watch hides them when it is locked.
          Text(question.from).lineLimit(1).privacySensitive()
          Spacer(minLength: 4)
          Text(WatchAges.short(since: question.at, now: now)).layoutPriority(1)
        }
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(look.muted)
        AnswerBanner(model: model, question: question.id, now: now, look: look)
        Text(question.question.isEmpty ? question.from : question.question)
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(look.text)
          .fixedSize(horizontal: false, vertical: true)
          .privacySensitive()
        if model.snapshot.isAmber(now: now), let age = model.snapshot.ageText(now: now) {
          // The question may be gone by now; the computer refuses an answer to one that is.
          Text(age == "now" ? "Updated now" : "Updated \(age)").font(.system(size: 13)).foregroundStyle(look.needs)
        }
        answers
        HStack(spacing: 6) {
          NavigationLink(value: WatchRoute.recents) { small("Recents") }
          NavigationLink(value: WatchRoute.needs) { small("All \(total)") }
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Question \(position) of \(total)")
  }

  @ViewBuilder private var answers: some View {
    if question.quick.count == 2 {
      // Deny beside Approve, the approving or recommended one on the right, as on the card.
      HStack(spacing: 6) {
        answer(question.quick[0], color: nil)
        answer(question.quick[1], color: look.needs)
      }
    } else if !question.options.isEmpty {
      VStack(spacing: 5) {
        ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
          // The first choice is the recommended one.
          answer(option, color: index == 0 ? look.working : nil)
        }
      }
    } else {
      VStack(spacing: 5) {
        if question.reply {
          // Opens the watch's own text entry: dictation, scribble or the keyboard.
          TextFieldLink(prompt: Text("Your answer")) {
            pill("Reply", color: look.working)
          } onSubmit: { text in
            let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !words.isEmpty { model.send("text:\(words)", for: question) }
          }
          .buttonStyle(.plain)
          .disabled(model.sending)
        }
        answer(WatchQuickAnswer(label: "Open on iPhone", value: "open"), color: nil)
      }
    }
  }

  private func answer(_ option: WatchQuickAnswer, color: Color?) -> some View {
    Button {
      model.send(option.value, for: question)
    } label: {
      pill(option.label, color: color)
    }
    .buttonStyle(.plain)
    .disabled(model.sending)
    .accessibilityLabel(option.label)
  }

  /// A full-width button face; `color` fills the one to prefer.
  private func pill(_ text: String, color: Color?) -> some View {
    Text(text)
      .font(.system(size: 15, weight: .semibold))
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .foregroundStyle(color == nil ? look.text : Color.black)
      .padding(.horizontal, 8)
      .frame(maxWidth: .infinity, minHeight: 38)
      .background(Capsule().fill(color ?? Color.white.opacity(0.16)))
      .opacity(model.sending ? 0.5 : 1)
  }

  private func small(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 13, weight: .medium))
      .foregroundStyle(look.muted)
      .frame(maxWidth: .infinity, minHeight: 30)
      .background(Capsule().stroke(Color.white.opacity(0.22)))
  }
}
