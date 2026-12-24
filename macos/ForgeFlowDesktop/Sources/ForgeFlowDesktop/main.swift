import AppKit

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = ForgeFlowAppDelegate()
    app.delegate = delegate
    app.run()
}
