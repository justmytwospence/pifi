import SwiftUI

struct SessionRowView: View {
  let row: SessionRow

  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Group {
      if typeSize.isAccessibilitySize {
        // Large text: the glyph and time share a line, the text gets the full width.
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            StatusGlyph(status: row.status)
            Spacer()
            time
          }
          details
        }
      } else {
        HStack(alignment: .top, spacing: 12) {
          StatusGlyph(status: row.status)
            .padding(.top, 1)
          details
          Spacer(minLength: 4)
          time
        }
      }
    }
    .padding(.leading, CGFloat(row.depth) * 20)
    .accessibilityElement(children: .combine)
  }

  private var time: some View {
    Text(row.time)
      .font(.footnote)
      .foregroundStyle(.tertiary)
  }

  private var details: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(row.title)
        .font(.headline)
        .lineLimit(2)
      Text(row.meta)
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .lineLimit(2)
      if let preview = row.preview {
        Text(preview)
          .font(.subheadline)
          .foregroundStyle(row.previewTone == "warning" ? Theme.warning : .secondary)
          .lineLimit(2)
      }
      if !row.pills.isEmpty {
        HStack(spacing: 6) {
          ForEach(row.pills, id: \.self) { pill in
            Text(pill.text)
              .font(.caption2.weight(.medium))
              .foregroundStyle(Theme.color(pill.tone))
              .padding(.horizontal, 7)
              .padding(.vertical, 2)
              .background(Theme.color(pill.tone).opacity(0.14), in: Capsule())
          }
        }
        .padding(.top, 2)
      }
    }
  }
}
