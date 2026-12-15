import AppKit
import Foundation

final class Launcher: NSObject, NSApplicationDelegate {
    private var item: NSStatusItem?
    private var child: Process?
    private var log: FileHandle?
    private var quitting = false
    private var executable: URL { Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/safecloud-client") }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.button?.title = "🌦️"
        status.button?.toolTip = "Safecloud"
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Safecloud", action: #selector(openClient), keyEquivalent: "o").target = self
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Quit Safecloud", action: #selector(quit), keyEquivalent: "q").target = self
        status.menu = menu
        item = status
        openClient()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { openClient(); return true }
    @objc func openClient() {
        let process = Process()
        process.executableURL = executable
        process.arguments = []
        let isOwner = child == nil
        do {
            let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Safecloud")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let file = dir.appendingPathComponent("launcher.log")
            if !FileManager.default.fileExists(atPath: file.path) { _ = FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
            let handle = try FileHandle(forWritingTo: file)
            try handle.seekToEnd()
            process.standardOutput = handle
            process.standardError = handle
            process.terminationHandler = { [weak self] p in
                try? handle.close()
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if self.child === p {
                        self.child = nil
                        if !self.quitting && p.terminationStatus != 0 { self.failure("Safecloud could not start. See launcher.log in Application Support/Safecloud.") }
                        if !self.quitting { NSApp.terminate(nil) }
                    } else if !self.quitting && p.terminationStatus != 0 { self.failure("Could not reopen Safecloud. See launcher.log.") }
                }
            }
            try process.run()
            if isOwner { child = process }
        } catch { failure(error.localizedDescription); if isOwner { NSApp.terminate(nil) } }
    }
    private func failure(_ message: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert(); alert.messageText = "Safecloud"; alert.informativeText = message; alert.runModal()
    }
    @objc func quit() { NSApp.terminate(nil) }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitting { return .terminateNow }
        quitting = true
        guard let p = child, p.isRunning else { return .terminateNow }
        p.terminate()
        DispatchQueue.global().async {
            p.waitUntilExit()
            DispatchQueue.main.async { sender.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }
}
let app = NSApplication.shared
let launcher = Launcher()
app.delegate = launcher
app.run()
