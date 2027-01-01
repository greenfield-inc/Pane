import SwiftUI

/// One question, with every way the watch can answer it: Deny and Approve
/// side by side, a button for each choice, or a dictated reply. Anything the
/// watch can't answer offers "Open on iPhone", and so does every question
/// once the data is too old to answer from.
struct QuestionPage: View {
  @ObservedObject var model: PaneWatchModel
  let question: WatchQuestion
  let position: Int
  let total: Int
  let now: Date
  let look: WatchLook
  /// Opens a list.
  let go: (WatchRoute) -> Void

  /// A reply that was dictated or written and not sent yet: it is shown to be
  /// read first, because dictation mishears and an answer is final here.
  @State private var draft: (words: String, revision: Int?)?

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
        Text(question.question.isEmpty ? question.from : question.question)
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(look.text)
          .fixedSize(horizontal: false, vertical: true)
          .privacySensitive()
        if !model.snapshot.canAnswer(now: now), let age = model.snapshot.ageText(now: now) {
          // The question may have changed or gone since: no answer is offered from here.
          Text(model.snapshot.unreachableSince.map { "Can't reach your computer since \($0). Answer on your iPhone." } ?? "Updated \(age). Answer on your iPhone.")
            .font(.system(size: 13))
            .foregroundStyle(look.needs)
            .fixedSize(horizontal: false, vertical: true)
        }
        // Beside the buttons, so it is in view where the tap was made. The line
        // at the bottom of the screen says the same first; this takes over
        // when that line goes, and stays for two minutes.
        if model.flash == nil {
          AnswerBanner(model: model, question: question.id, now: now, look: look)
        }
        answers
        HStack(spacing: 6) {
          Button { go(.recents) } label: { small("Recents") }
          Button { go(.needs) } label: { small("All \(total)") }
        }
        .buttonStyle(WatchPressStyle())
        .padding(.top, 4)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, WatchFlashLine.room)
    }
  }

  /// Answers are offered under the card's rule: only from a snapshot under
  /// ten minutes old, and not after the computer refused one for this question.
  private var canAnswer: Bool {
    model.snapshot.canAnswer(now: now) && !(model.answer?.refused(question.id, now: now) ?? false)
  }

  @ViewBuilder private var answers: some View {
    if canAnswer, question.quick.count == 2 {
      // Deny beside Approve, as on the card; only a recommended answer is filled.
      HStack(spacing: 6) {
        answer(question.quick[0], color: question.quick[0].recommended ? look.needs : nil)
        answer(question.quick[1], color: question.quick[1].recommended ? look.needs : nil)
      }
    } else if canAnswer, !question.options.isEmpty {
      VStack(spacing: 5) {
        ForEach(Array(question.options.enumerated()), id: \.offset) { _, option in
          answer(option, color: option.recommended ? look.working : nil)
        }
      }
    } else if canAnswer, question.reply, let draft {
      VStack(alignment: .leading, spacing: 5) {
        Text("Your reply").font(.system(size: 12, weight: .semibold)).foregroundStyle(look.muted)
        Text(draft.words)
          .font(.system(size: 15))
          .foregroundStyle(look.text)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.vertical, 6)
          .padding(.horizontal, 9)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(0.1)))
          .privacySensitive()
        HStack(spacing: 6) {
          Button {
            WatchLog.note("reply: cancelled before sending")
            self.draft = nil
            model.say("Reply not sent.", .plain)
          } label: {
            WatchPill(text: "Cancel", fill: nil, look: look)
          }
          Button {
            self.draft = nil
            model.send("text:\(draft.words)", to: question.id, revision: draft.revision)
          } label: {
            WatchPill(text: "Send", fill: look.working, look: look)
          }
        }
        .buttonStyle(WatchPressStyle())
      }
    } else {
      VStack(spacing: 5) {
        if canAnswer, question.reply {
          // Opens the watch's own text entry: dictation, scribble or the keyboard.
          TextFieldLink(prompt: Text("Your answer")) {
            WatchPill(text: "Reply", fill: look.working, look: look)
          } onSubmit: { text in
            let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if words.isEmpty {
              WatchLog.note("reply: nothing was entered")
              model.say("Nothing to send: the reply was empty.", .bad)
            } else {
              WatchLog.note("reply: entered, waiting for Send")
              draft = (words, question.revision)
              model.say("Read your reply, then tap Send.", .plain)
            }
          }
          .buttonStyle(WatchPressStyle())
        }
        answer(WatchQuickAnswer(label: "Open on iPhone", value: "open"), color: nil)
      }
    }
  }

  /// Never disabled: a tap while another answer is on its way says so
  /// (`PaneWatchModel.send`), where a disabled button would do nothing.
  private func answer(_ option: WatchQuickAnswer, color: Color?) -> some View {
    Button {
      model.send(option.value, to: question.id)
    } label: {
      WatchPill(text: option.label, fill: color, look: look)
        .opacity(model.sending ? 0.5 : 1)
    }
    .buttonStyle(WatchPressStyle())
    .accessibilityLabel(option.label)
  }

  private func small(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 13, weight: .medium))
      .foregroundStyle(look.muted)
      .frame(maxWidth: .infinity, minHeight: 32)
      .background(Capsule().stroke(Color.white.opacity(0.22)))
      .contentShape(Capsule())
  }
}
