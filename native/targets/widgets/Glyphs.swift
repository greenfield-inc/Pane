import SwiftUI
import WidgetKit

/// The small marks beside rows and counts. Each status has its own shape as
/// well as its colour, so a list still reads when iOS draws the widget in one
/// colour (tinted, clear, lock screen).
enum Glyph {
  /// A filled circle.
  case working
  /// A diamond.
  case needs
  /// A ring.
  case ready
  /// A small dot.
  case idle
  /// Two vertical bars; replaces the status mark of a paused Pane.
  case paused
  /// A filled rounded square in the machine's colour.
  case machine(ThemedHex)
  /// A hollow rounded square: the "All panes" count.
  case allPanes
  /// A pin: the "Pinned" count, in the muted text colour as the app draws it.
  case pinned

  init(status: PaneStatus) {
    switch status {
    case .working: self = .working
    case .needs: self = .needs
    case .ready: self = .ready
    case .idle: self = .idle
    }
  }

  init(row: PaneRow) {
    self = row.paused ? .paused : Glyph(status: row.status)
  }
}

struct GlyphView: View {
  let glyph: Glyph
  var size: CGFloat = 8

  @Environment(\.look) private var look

  var body: some View {
    mark
      .frame(width: size, height: size)
      .widgetAccentable()
      .accessibilityHidden(true)
  }

  // Line widths and corners are given for the 8 pt mark and shrink with it.
  private var unit: CGFloat { size / 8 }

  @ViewBuilder private var mark: some View {
    switch glyph {
    case .working:
      Circle().fill(look.working)
    case .needs:
      RoundedRectangle(cornerRadius: 1.5 * unit)
        .fill(look.needs)
        .rotationEffect(.degrees(45))
        .scaleEffect(0.8)
    case .ready:
      Circle().strokeBorder(look.ready, lineWidth: 2.5 * unit)
    case .idle:
      Circle().fill(look.neutral).scaleEffect(0.55)
    case .paused:
      HStack(spacing: 0) {
        RoundedRectangle(cornerRadius: unit).fill(look.muted).frame(width: 2.5 * unit)
        Spacer(minLength: 0)
        RoundedRectangle(cornerRadius: unit).fill(look.muted).frame(width: 2.5 * unit)
      }
    case .machine(let color):
      RoundedRectangle(cornerRadius: 2.5 * unit).fill(look.machine(color))
    case .allPanes:
      RoundedRectangle(cornerRadius: 2 * unit).strokeBorder(look.allPanes, lineWidth: 1.5 * unit)
    case .pinned:
      PinMark().fill(look.muted)
    }
  }
}

/// The Pane logo: a black rounded tile with the light mark, as in the app icon.
/// Where the system removes colour the tile turns faint so the mark still shows.
struct PaneLogo: View {
  var size: CGFloat = 16

  @Environment(\.look) private var look

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: size * 100 / 512, style: .continuous)
        .fill(look.fullColor ? Color(hex: 0x080a0c) : look.text.opacity(0.22))
      PaneMark()
        .fill(look.fullColor ? Color(hex: 0xf5f7f9) : look.text)
        .widgetAccentable()
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// The mark inside the logo, drawn from the logo's own SVG path data
/// (a 512 by 512 box): the stem, the bowl of the P, and the dot.
struct PaneMark: Shape {
  private static let stem = "M158 120h8c12 0 20 8 20 20v218c0 18-15 33-33 33h-3c-11 0-20-9-20-20V148c0-16 12-28 28-28Z"
  private static let bowl = "M201 120h88c49 0 85 33 85 77s-36 78-85 78h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7h88c19 0 30-10 30-26s-11-25-30-25h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7Z"
  private static let dot = CGRect(x: 374 - 45, y: 346 - 45, width: 90, height: 90)

  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.addPath(SVGPath.path(PaneMark.stem))
    path.addPath(SVGPath.path(PaneMark.bowl))
    path.addEllipse(in: PaneMark.dot)
    let scale = min(rect.width, rect.height) / 512
    return path.applying(
      CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale)
    )
  }
}

/// A pin, from the same path data as the Android widgets' and hold menu's
/// pin (a 24 by 24 box), scaled to fit.
struct PinMark: Shape {
  private static let pin = "M8,3h8v2l-1,1v5l3,3v2h-5v6l-1,1l-1,-1v-6h-5v-2l3,-3v-5l-1,-1z"

  func path(in rect: CGRect) -> Path {
    let scale = min(rect.width, rect.height) / 24
    return SVGPath.path(PinMark.pin).applying(
      CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale)
    )
  }
}

/// Turns SVG path data into a SwiftUI path. It knows the commands the logo
/// uses (M, L, H, V, C, S and Z, absolute or relative), which keeps the logo's
/// path data in this file the same text as in the app's SVG.
enum SVGPath {
  static func path(_ data: String) -> Path {
    var path = Path()
    var current = CGPoint.zero
    var start = CGPoint.zero
    // The second control point of the last curve: S mirrors it.
    var lastControl: CGPoint?

    for (command, numbers) in segments(data) {
      let relative = command.isLowercase
      var index = 0
      func take() -> CGFloat? {
        guard index < numbers.count else { return nil }
        defer { index += 1 }
        return numbers[index]
      }
      func point() -> CGPoint? {
        guard let x = take(), let y = take() else { return nil }
        return relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
      }

      switch command.lowercased() {
      case "z":
        path.closeSubpath()
        current = start
        lastControl = nil
      case "m":
        var first = true
        while let target = point() {
          if first {
            path.move(to: target)
            start = target
            first = false
          } else {
            path.addLine(to: target)
          }
          current = target
        }
        lastControl = nil
      case "l":
        while let target = point() {
          path.addLine(to: target)
          current = target
        }
        lastControl = nil
      case "h":
        while let x = take() {
          current = CGPoint(x: relative ? current.x + x : x, y: current.y)
          path.addLine(to: current)
        }
        lastControl = nil
      case "v":
        while let y = take() {
          current = CGPoint(x: current.x, y: relative ? current.y + y : y)
          path.addLine(to: current)
        }
        lastControl = nil
      case "c":
        while let first = point(), let second = point(), let target = point() {
          path.addCurve(to: target, control1: first, control2: second)
          current = target
          lastControl = second
        }
      case "s":
        while let second = point(), let target = point() {
          let first = lastControl.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
          path.addCurve(to: target, control1: first, control2: second)
          current = target
          lastControl = second
        }
      default:
        break
      }
    }
    return path
  }

  /// Splits path data into commands with their numbers. A minus sign starts a
  /// new number, as SVG allows "18-15" for "18 -15".
  private static func segments(_ data: String) -> [(Character, [CGFloat])] {
    var result: [(Character, [CGFloat])] = []
    var command: Character?
    var numbers: [CGFloat] = []
    var digits = ""

    func endNumber() {
      if let value = Double(digits) { numbers.append(CGFloat(value)) }
      digits = ""
    }
    func endCommand() {
      endNumber()
      if let command { result.append((command, numbers)) }
      numbers = []
    }

    for character in data {
      if character.isLetter {
        endCommand()
        command = character
      } else if character == "-" {
        endNumber()
        digits = "-"
      } else if character.isNumber || character == "." {
        digits.append(character)
      } else {
        endNumber()
      }
    }
    endCommand()
    return result
  }
}
