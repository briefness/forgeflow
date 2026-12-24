import Foundation

enum AppLocale: String, CaseIterable {
    case zh
    case en
}

/// Centralized bilingual helper for the native macOS shell.
/// Automatically follows macOS preferred system language on first launch (non-Chinese -> English),
/// persists user overrides, and stays synchronized live with the Web console's EN / 中 toggle.
@MainActor
final class DesktopL10n: ObservableObject {
    static let shared = DesktopL10n()

    private static let defaultsKey = "ForgeFlowLocale"

    @Published private(set) var locale: AppLocale

    private init() {
        if let saved = UserDefaults.standard.string(forKey: Self.defaultsKey),
           let parsed = AppLocale(rawValue: saved) {
            self.locale = parsed
        } else {
            let preferred = Locale.preferredLanguages.first?.lowercased() ?? "en"
            self.locale = preferred.hasPrefix("zh") ? .zh : .en
        }
    }

    func setLocale(_ next: AppLocale) {
        guard locale != next else { return }
        locale = next
        UserDefaults.standard.set(next.rawValue, forKey: Self.defaultsKey)
    }

    static func t(_ zh: String, _ en: String) -> String {
        shared.locale == .en ? en : zh
    }
}
