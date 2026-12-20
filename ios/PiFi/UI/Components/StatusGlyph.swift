import SwiftUI

/// A session or attention status drawn as the web's glyph (packages/web/src/components/ui/
/// StatusGlyph.tsx): each kind reads differently without colour, and only running work moves.
struct StatusGlyph: View {
  let status: Status
  var size: CGFloat = 14
  /// Never spin, for headings.
  var still = false

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// The glyph's kind: the wire's, else one from the tone.
  private var kind: String {
    if let glyph = status.glyph, !glyph.isEmpty { return glyph }
    if status.spin { return "running" }
    switch status.tone {
    case "warning": return "needs_input"
    case "danger": return "failed"
    case "success": return "review"
    default: return "idle"
    }
  }

  var body: some View {
    let color = Theme.color(status.tone)
    let hole = Theme.bg
    Group {
      if kind == "running" && !still && !reduceMotion {
        TimelineView(.animation) { context in
          let turn = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1)
          shape(color: color, hole: hole)
            .rotationEffect(.degrees(turn * 360))
        }
      } else {
        shape(color: color, hole: hole)
      }
    }
    .frame(width: size, height: size)
    .accessibilityElement()
    .accessibilityLabel(status.label)
  }

  private func shape(color: Color, hole: Color) -> some View {
    Canvas { context, canvas in
      let unit = canvas.width / 16
      let ring = Path(ellipseIn: CGRect(x: 2 * unit, y: 2 * unit, width: 12 * unit, height: 12 * unit))
      let stroke = StrokeStyle(lineWidth: 2 * unit, lineCap: .round)
      switch kind {
      case "running":
        context.stroke(ring, with: .color(color.opacity(0.25)), style: stroke)
        var arc = Path()
        arc.addArc(
          center: CGPoint(x: 8 * unit, y: 8 * unit), radius: 6 * unit, startAngle: .degrees(0),
          endAngle: .degrees(-90), clockwise: true)
        context.stroke(arc, with: .color(color), style: stroke)
      case "needs_input", "failed":
        context.fill(Path(ellipseIn: CGRect(origin: .zero, size: canvas)), with: .color(color))
        let mark = Text(kind == "failed" ? "!" : "?")
          .font(.system(size: 10 * unit, weight: .bold))
          .foregroundStyle(hole)
        context.draw(mark, at: CGPoint(x: 8 * unit, y: 8 * unit))
      case "review":
        context.stroke(ring, with: .color(color), style: stroke)
        context.fill(
          Path(ellipseIn: CGRect(x: 5 * unit, y: 5 * unit, width: 6 * unit, height: 6 * unit)),
          with: .color(color))
      case "paused":
        context.stroke(ring, with: .color(color), style: stroke)
        var bars = Path()
        bars.move(to: CGPoint(x: 6.5 * unit, y: 5.5 * unit))
        bars.addLine(to: CGPoint(x: 6.5 * unit, y: 10.5 * unit))
        bars.move(to: CGPoint(x: 9.5 * unit, y: 5.5 * unit))
        bars.addLine(to: CGPoint(x: 9.5 * unit, y: 10.5 * unit))
        context.stroke(bars, with: .color(color), style: StrokeStyle(lineWidth: 1.5 * unit, lineCap: .round))
      case "stopped":
        context.fill(
          Path(
            roundedRect: CGRect(x: 3 * unit, y: 3 * unit, width: 10 * unit, height: 10 * unit),
            cornerRadius: 2.5 * unit), with: .color(color))
      case "none":
        context.stroke(
          ring, with: .color(color), style: StrokeStyle(lineWidth: 2 * unit, dash: [2.5 * unit, 2.5 * unit]))
      default:
        context.stroke(ring, with: .color(color), style: stroke)
      }
    }
  }
}
