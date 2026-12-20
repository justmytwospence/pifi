import SwiftUI

enum AppConfig {
  /// The origin this build talks to: PIFI_ORIGIN from the xcconfig, through Info.plist.
  static let origin: URL = {
    let raw = Bundle.main.object(forInfoDictionaryKey: "PiFiOrigin") as? String ?? ""
    return URL(string: raw) ?? URL(string: "https://pifi.spencerboucher.com")!
  }()

  static let services = NativeServices()

  static var version: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
  }
}

/// Launch arguments for the UI tests and for debugging.
struct LaunchOptions {
  /// `-uiFixture`: answer from bundled JSON instead of the bridge page.
  var fixture = false
  /// `-uiSignedOut`: with `-uiFixture`, start signed out.
  var signedOut = false
  /// `-uiScreen sessions|attention|more`: the tab to start on.
  var screen: String?
  /// `-uiTheme light|dark`: force a colour scheme.
  var theme: String?
  /// `-pairLink <url>` (Debug builds): open the sign-in sheet on a pairing link at launch.
  var pairLink: String?

  init(_ args: [String] = CommandLine.arguments) {
    fixture = args.contains("-uiFixture")
    signedOut = args.contains("-uiSignedOut")
    func value(_ flag: String) -> String? {
      guard let i = args.firstIndex(of: flag), args.indices.contains(i + 1) else { return nil }
      return args[i + 1]
    }
    screen = value("-uiScreen")
    theme = value("-uiTheme")
    #if DEBUG
      pairLink = value("-pairLink")
    #endif
  }
}

@main
struct PiFiApp: App {
  @AppStorage("scheme") private var scheme = ""
  @State private var model: AppModel
  private let options = LaunchOptions()

  init() {
    let options = LaunchOptions()
    let bridge: any BridgeAPI =
      options.fixture
      ? FixtureBridge(signedOut: options.signedOut)
      : Bridge(origin: AppConfig.origin, services: AppConfig.services)
    let model = AppModel(bridge: bridge, origin: AppConfig.origin, isFixture: options.fixture)
    switch options.screen {
    case "attention": model.tab = "attention"
    case "more": model.tab = "more"
    case "sessions": model.tab = "code"
    default: break
    }
    _model = State(initialValue: model)
    AppConfig.services.onTheme = { theme in
      UserDefaults.standard.set(theme, forKey: "scheme")
    }
  }

  private var colorScheme: ColorScheme? {
    switch options.theme ?? scheme {
    case "dark": .dark
    case "light": .light
    default: nil
    }
  }

  var body: some Scene {
    WindowGroup {
      RootView(pairLink: options.pairLink)
        .environment(model)
        .preferredColorScheme(colorScheme)
    }
  }
}
