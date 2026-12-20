import SwiftUI

enum AppConfig {
  /// The server a build starts on, when it names one: PIFI_ORIGIN from the xcconfig, through
  /// Info.plist. The repository's Dev and Release builds name none (the person chooses their own
  /// server); Debug names the seeded demo.
  static let defaultOrigin: URL? = {
    let raw = Bundle.main.object(forInfoDictionaryKey: "PiFiOrigin") as? String ?? ""
    return ServerAddress.origin(of: raw)
  }()

  /// The chosen server: what the person connected to, else the build's own. An empty saved
  /// value means they left the build's server and have not chosen another.
  static var origin: URL? {
    get {
      guard let saved = UserDefaults.standard.string(forKey: "server") else { return defaultOrigin }
      return ServerAddress.origin(of: saved)
    }
    set { UserDefaults.standard.set(newValue?.absoluteString ?? "", forKey: "server") }
  }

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
  /// `-uiNoServer`: start with no server chosen, whatever was saved or built in.
  var noServer = false
  /// `-uiScreen sessions|attention|more`: the tab to start on.
  var screen: String?
  /// `-uiTheme light|dark`: force a colour scheme.
  var theme: String?
  /// `-pairLink <url>` (Debug builds): open the sign-in sheet on a pairing link at launch.
  var pairLink: String?

  init(_ args: [String] = CommandLine.arguments) {
    fixture = args.contains("-uiFixture")
    signedOut = args.contains("-uiSignedOut")
    noServer = args.contains("-uiNoServer")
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
    let model: AppModel
    if options.fixture {
      model = AppModel(
        origin: options.noServer ? nil : URL(string: "https://pifi.example.com"), isFixture: true
      ) { _, _ in FixtureBridge(signedOut: options.signedOut) }
    } else {
      model = AppModel(origin: options.noServer ? nil : AppConfig.origin, isFixture: false) {
        Bridge(origin: $0, services: AppConfig.services, timeout: $1)
      }
    }
    switch options.screen {
    case "attention": model.tab = "attention"
    case "more": model.tab = "more"
    case "sessions": model.tab = "code"
    default: break
    }
    _model = State(initialValue: model)
    AppConfig.services.onTheme = { theme, colors in
      UserDefaults.standard.set(theme, forKey: "scheme")
      if let colors { ThemeStore.shared.apply(scheme: theme, colors: colors) }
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
