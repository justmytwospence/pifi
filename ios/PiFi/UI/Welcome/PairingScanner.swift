import SwiftUI
import Vision
import VisionKit

/// Scans a QR code and reports its text once.
struct PairingScanner: View {
  let onScan: (String) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Group {
        if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
          ScannerRepresentable { text in
            onScan(text)
            dismiss()
          }
          .ignoresSafeArea()
        } else {
          ContentUnavailableView(
            "Can't scan here", systemImage: "qrcode.viewfinder",
            description: Text("Camera scanning isn't available. Paste the pairing link instead."))
        }
      }
      .navigationTitle("Scan pairing code")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
      }
    }
  }
}

private struct ScannerRepresentable: UIViewControllerRepresentable {
  let onScan: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan) }

  func makeUIViewController(context: Context) -> DataScannerViewController {
    let controller = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
      recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isPinchToZoomEnabled: true,
      isGuidanceEnabled: true, isHighlightingEnabled: true)
    controller.delegate = context.coordinator
    try? controller.startScanning()
    return controller
  }

  func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

  final class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let onScan: (String) -> Void
    private var done = false

    init(onScan: @escaping (String) -> Void) { self.onScan = onScan }

    func dataScanner(
      _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]
    ) {
      guard !done else { return }
      for case .barcode(let code) in addedItems {
        if let text = code.payloadStringValue {
          done = true
          onScan(text)
          return
        }
      }
    }
  }
}
