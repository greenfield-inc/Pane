// Watch only: see the note at the top of WatchSnapshot.swift.
#if os(watchOS)
import SwiftUI
import WidgetKit

// The four complication shapes, drawn from one snapshot. They live here, not
// in the widget extension, so the watch app's debug gallery
// (targets/watch/ComplicationGallery.swift) draws the very same views.

/// The watch's colours. A watch face is always dark, so there is one set.
/// `fullColor` is false where the system draws the complication in one colour
/// (a tinted face): white at different strengths then carries what colour can't.
struct WatchLook {
  var fullColor: Bool
  /// Old data: the status colours give way to grey, so a count that may no
  /// longer be true never looks current. The small shapes have no room for
  /// the rectangular shape's "Updated 2 h ago".
  var old = false

  var text: Color { fullColor ? Color(red: 0.90, green: 0.93, blue: 0.95) : .white }
  var muted: Color { fullColor ? Color(red: 0.49, green: 0.52, blue: 0.56) : .white.opacity(0.62) }
  var needs: Color { old ? muted : fullColor ? Color(red: 0.82, green: 0.60, blue: 0.13) : .white }
  var working: Color { old ? muted : fullColor ? Color(red: 0.22, green: 0.55, blue: 0.99) : .white.opacity(0.62) }
  var ready: Color { old ? muted : fullColor ? Color(red: 0.25, green: 0.73, blue: 0.31) : .white.opacity(0.38) }

  /// This look, in grey when the snapshot is old at `now` (`isAmber`).
  func dated(_ snapshot: WatchSnapshot, now: Date) -> WatchLook {
    WatchLook(fullColor: fullColor, old: snapshot.isAmber(now: now))
  }
}

/// The small marks beside counts. Each status has its own shape as well as its
/// colour (diamond, disc, ring), so they still read on a one-colour face.
struct WatchGlyph: View {
  enum Kind { case needs, working, ready }

  let kind: Kind
  var size: CGFloat = 9
  let look: WatchLook

  var body: some View {
    mark
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }

  @ViewBuilder private var mark: some View {
    switch kind {
    case .needs:
      RoundedRectangle(cornerRadius: size * 0.19)
        .fill(look.needs)
        .rotationEffect(.degrees(45))
        .scaleEffect(0.8)
        .widgetAccentable()
    case .working:
      Circle().fill(look.working)
    case .ready:
      Circle().strokeBorder(look.ready, lineWidth: size * 0.3)
    }
  }
}

/// Circular: a ring split by status with the count that needs you in the middle.
struct WatchCircular: View {
  let snapshot: WatchSnapshot
  let now: Date
  let look: WatchLook

  init(snapshot: WatchSnapshot, now: Date, look: WatchLook) {
    self.snapshot = snapshot
    self.now = now
    self.look = look.dated(snapshot, now: now)
  }

  var body: some View {
    GeometryReader { box in
      let side = min(box.size.width, box.size.height)
      let line = side * 0.085
      ZStack {
        ring(line: line)
          .padding(line / 2 + side * 0.03)
        centre(side: side)
      }
      .frame(width: box.size.width, height: box.size.height)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(snapshot.datedSummary(now: now))
  }

  /// The share of the ring each status takes, clockwise from the top.
  private var arcs: [(color: Color, accent: Bool, from: Double, to: Double)] {
    let parts: [(Color, Bool, Int)] = [
      (look.needs, true, snapshot.needs ?? 0),
      (look.working, false, snapshot.working ?? 0),
      (look.ready, false, snapshot.ready ?? 0),
    ]
    let total = parts.reduce(0) { $0 + $1.2 }
    guard snapshot.state == .ready, total > 0 else { return [] }
    // A gap between arcs, unless one status has the whole ring.
    let gap = parts.filter { $0.2 > 0 }.count > 1 ? 0.035 : 0
    var start = 0.0
    var result: [(Color, Bool, Double, Double)] = []
    for (color, accent, count) in parts where count > 0 {
      let share = Double(count) / Double(total)
      // Never thinner than a dot, so a 1 beside a 40 still shows.
      let end = start + share
      result.append((color, accent, start + gap / 2, max(start + gap / 2 + 0.001, end - gap / 2)))
      start = end
    }
    return result
  }

  @ViewBuilder private func ring(line: CGFloat) -> some View {
    let arcs = self.arcs
    ZStack {
      if arcs.isEmpty {
        Circle().stroke(look.muted.opacity(0.45), lineWidth: line)
      }
      ForEach(arcs.indices, id: \.self) { index in
        let arc = arcs[index]
        if arc.accent {
          segment(arc.from, arc.to, arc.color, line).widgetAccentable()
        } else {
          segment(arc.from, arc.to, arc.color, line)
        }
      }
    }
  }

  private func segment(_ from: Double, _ to: Double, _ color: Color, _ line: CGFloat) -> some View {
    Circle()
      .trim(from: from, to: to)
      .stroke(color, style: StrokeStyle(lineWidth: line, lineCap: .round))
      .rotationEffect(.degrees(-90))
  }

  @ViewBuilder private func centre(side: CGFloat) -> some View {
    if snapshot.allClear {
      WatchGlyph(kind: .ready, size: side * 0.3, look: look)
    } else if snapshot.state == .ready {
      Text(watchCountText(snapshot.needs))
        .font(.system(size: side * 0.42, weight: .bold, design: .rounded))
        .minimumScaleFactor(0.6)
        .lineLimit(1)
        .foregroundStyle(snapshot.needs == nil ? look.muted : look.needs)
        .widgetAccentable()
        .padding(.horizontal, side * 0.2)
    } else {
      Text("–")
        .font(.system(size: side * 0.42, weight: .bold, design: .rounded))
        .foregroundStyle(look.muted)
    }
  }
}

/// Corner: the count that needs you. The curved label beside it is
/// `watchCornerLabel`, which only a real complication can draw.
struct WatchCorner: View {
  let snapshot: WatchSnapshot
  let now: Date
  let look: WatchLook

  init(snapshot: WatchSnapshot, now: Date, look: WatchLook) {
    self.snapshot = snapshot
    self.now = now
    self.look = look.dated(snapshot, now: now)
  }

  var body: some View {
    Group {
      if snapshot.allClear {
        WatchGlyph(kind: .ready, size: 20, look: look)
      } else {
        Text(snapshot.state == .ready ? watchCountText(snapshot.needs) : "–")
          .font(.system(size: 25, weight: .bold, design: .rounded))
          .minimumScaleFactor(0.6)
          .lineLimit(1)
          .foregroundStyle(snapshot.state == .ready && snapshot.needs != nil ? look.needs : look.muted)
          .widgetAccentable()
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(snapshot.datedSummary(now: now))
  }
}

/// The words that curve beside the corner count: "4 WORKING", or the data's
/// age once it is old ("2 H AGO", "FROM 9:40").
func watchCornerLabel(_ snapshot: WatchSnapshot, now: Date) -> String {
  switch snapshot.state {
  case .unpaired: return "NOT PAIRED"
  case .loading: return "OPEN PANE"
  case .ready:
    if snapshot.isAmber(now: now), let age = snapshot.ageText(now: now) { return age.uppercased() }
    if let working = snapshot.working { return "\(working) WORKING" }
    return "NO DATA"
  }
}

/// Rectangular, also the Smart Stack card: the three counts, the top question,
/// then who asks and how old the data is.
struct WatchRectangular: View {
  let snapshot: WatchSnapshot
  let now: Date
  let look: WatchLook

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      switch snapshot.state {
      case .ready:
        counts
        second
        third
      case .loading:
        title("Pane")
        line("Open Pane on your iPhone", look.text)
        line("to load your status", look.muted)
      case .unpaired:
        title("Pane")
        line("No computer paired", look.text)
        line("Pair one on your iPhone", look.muted)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }

  private var counts: some View {
    HStack(spacing: 10) {
      // Amber is for something waiting: a zero is drawn like the other counts.
      count(.needs, snapshot.needs, snapshot.needs == 0 ? look.text : look.needs, "need you")
        .widgetAccentable()
      count(.working, snapshot.working, look.text, "working")
      count(.ready, snapshot.ready, look.text, "ready")
      Spacer(minLength: 0)
    }
    .font(.system(size: 15, weight: .semibold, design: .rounded))
  }

  private func count(_ kind: WatchGlyph.Kind, _ value: Int?, _ color: Color, _ spoken: String) -> some View {
    HStack(spacing: 3) {
      WatchGlyph(kind: kind, size: 9, look: look)
      Text(watchCountText(value)).foregroundStyle(value == nil ? look.muted : color)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(value.map { "\($0) \(spoken)" } ?? "\(spoken): not known")
  }

  @ViewBuilder private var second: some View {
    if let top = snapshot.waiting.first {
      // Anyone near the wrist could read a question, so the watch hides it
      // when it is locked and on the always-on face.
      line(top.question.isEmpty ? top.from : top.question, look.text).privacySensitive()
    } else if snapshot.allClear {
      line("All clear", look.ready)
    } else if snapshot.needs == nil {
      line("Can't reach your computer", look.text)
    } else {
      line("Open Pane to answer", look.text)
    }
  }

  @ViewBuilder private var third: some View {
    let age = snapshot.ageText(now: now) ?? ""
    let amber = snapshot.isAmber(now: now)
    // Out-of-date data says so in place of who asks: the age matters more.
    if !amber, let top = snapshot.waiting.first, !top.question.isEmpty {
      HStack(spacing: 0) {
        Text(top.from).privacySensitive().lineLimit(1)
        Text(" · \(WatchAges.short(since: top.at, now: now))")
          .lineLimit(1)
          .layoutPriority(1)
      }
      .font(.system(size: 13))
      .foregroundStyle(look.muted)
    } else {
      line(age == "now" ? "Updated now" : "Updated \(age)", amber ? look.needs : look.muted)
    }
  }

  private func title(_ text: String) -> some View {
    Text(text).font(.system(size: 15, weight: .semibold)).foregroundStyle(look.text).widgetAccentable()
  }

  private func line(_ text: String, _ color: Color) -> some View {
    Text(text).font(.system(size: 13)).foregroundStyle(color).lineLimit(1)
  }
}
#endif
