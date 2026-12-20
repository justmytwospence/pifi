import SwiftUI

/// A session as the web's card row: the status glyph, the title with its time, then a line of the
/// question (or the project tile and context) and, under it, the other.
struct SessionRowView: View {
  let row: SessionRow
  /// The list is grouped by project, so the heading already names it.
  var groupedByProject = false

  @Environment(\.dynamicTypeSize) private var typeSize

  private var preview: String? {
    guard let p = row.preview?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty else { return nil }
    return p
  }
  private var meta: String? {
    let m = row.meta.trimmingCharacters(in: .whitespacesAndNewlines)
    return m.isEmpty ? nil : m
  }
  /// A question leads; otherwise who and where.
  private var urgent: Bool { row.previewTone == "warning" && preview != nil }

  var body: some View {
    Group {
      if typeSize.isAccessibilitySize {
        // Large text: the glyph and time share a line, the text gets the full width.
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            StatusGlyph(status: row.status, size: 20)
            Spacer()
            time
          }
          title
          lines(limit: 3)
        }
      } else {
        HStack(alignment: .top, spacing: 12) {
          StatusGlyph(status: row.status)
            .frame(height: 20)
          VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
              if row.depth == 1 {
                Text("↳").foregroundStyle(Theme.subtle).padding(.trailing, -4)
              }
              title
              Spacer(minLength: 4)
              time
            }
            lines(limit: 1)
          }
        }
      }
    }
    .padding(.leading, row.depth == 1 ? 16 : 0)
    .accessibilityElement(children: .combine)
  }

  private var title: some View {
    Text(row.title)
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(Theme.text)
      .lineLimit(1)
  }

  private var time: some View {
    Text(row.time)
      .font(.caption)
      .monospacedDigit()
      .foregroundStyle(Theme.subtle)
  }

  @ViewBuilder private func lines(limit: Int) -> some View {
    if urgent, let preview {
      Text(preview)
        .font(.footnote)
        .foregroundStyle(Theme.warning)
        .lineLimit(limit)
      if let meta { identity(meta, limit: limit) }
    } else {
      if meta != nil || !row.pills.isEmpty { identity(meta ?? "", limit: limit) }
      if let preview {
        Text(preview)
          .font(.footnote)
          .foregroundStyle(Theme.muted)
          .lineLimit(limit)
      }
    }
  }

  private func identity(_ meta: String, limit: Int) -> some View {
    HStack(spacing: 6) {
      if !groupedByProject, let project = row.projectName, !meta.isEmpty {
        ProjectTile(name: project)
      }
      if !meta.isEmpty {
        Text(meta)
          .font(.footnote)
          .foregroundStyle(Theme.muted)
          .lineLimit(limit)
      }
      ForEach(row.pills, id: \.self) { pill in
        Text(pill.text)
          .font(.caption2.weight(.medium))
          .foregroundStyle(Theme.color(pill.tone))
          .padding(.horizontal, 6)
          .padding(.vertical, 1)
          .background(Theme.soft(pill.tone), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
      }
    }
  }
}
