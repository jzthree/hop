# hop for Mac

A native window around hop's web app: the same sidebar, places and
terminals, as an app of its own instead of a browser tab.

- **Your shortcuts.** ⌘K, ⌘N, ⌘T, ⌘W, ⌘1… reach hop; a browser kept them.
  The app's own are ⌘⌥N (new window), ⌘⇧W (close window), ⌘⇧R (reload),
  ⌘⌥= / ⌘⌥- / ⌘⌥0 (zoom), ⌃⌘F (full screen), ⌘Q.
- **This Mac, directly.** It talks to this Mac's hop daemon on its loopback
  port, never through the public tunnel. You sign in with Touch ID (your
  passkey for hop's public address, in the system's sign-in window) or with
  your code, about once a month. The sign-in is listed by `hop auth list`
  as "hop for Mac" and kept in the Keychain. Approvals that hop only takes
  from you work in the app. hop ▸ Connect to ▸
  Another Machine… opens a remote hop with its own login instead.
- **Sessions outlive it.** The daemon is its own process: quitting the app
  stops nothing. If hop is not running, the window offers to start it.
- **What a browser gave.** Confirm and prompt dialogs, file pickers and
  drag-and-drop, downloads to ~/Downloads (a card in the corner shows each
  one's progress and where it was saved), links out to your browser, hop
  pages "in a new tab" as new windows, Open at Login, the Safari Web
  Inspector (Develop menu).
- **Usage in the menu bar.** The icon and popover show accounts in rotation.
  Toggle **In rotation** under **Settings → Agent accounts** to change the list.
  The pies refresh every three minutes and after a wake. Codex is teal,
  Claude amber with its Fable week in orchid, and Antigravity blue.
  Hover for the figures, click for limits and session usage, or right-click to
  open hop, refresh, or hide it (also hop ▸ Show Usage in Menu Bar). With
  Open at Login it is there from the start, as pellet was.
- **New views come to you.** When an agent hands over a view, it opens at
  once in one small window, without taking the keyboard. It comes to
  the front as each one arrives, and goes behind whatever you click next.
  One you kept open stays where you put it. More of them wait
  behind ‹ ›, and the one you are reading stays put. "Open in hop" goes to
  its session with the view open; Esc closes. Window ▸ Latest Views (⌥⌘V, or
  the Dock icon's menu) brings it back where you left it, with the latest
  fifty behind ‹ ›. Not over a full-screen app. hop ▸ Pop Up New Views turns
  it off.
- **Keep views open and work through them.** "Keep open" gives a view's
  session a window of its own. That session's next views come to it, its
  title says when the agent is working, and Reply on the page writes to the
  agent. Window ▸ Arrange Kept Views puts them side by side. They come back
  when the app is opened again; closing one gives its session back to the
  shared window.
- **Told when you are answered.** Ask a session something and go elsewhere:
  its answer arrives as a notification, and a click goes back to that
  session. Only your own questions, never one on screen. macOS asks once to
  allow it; hop ▸ Notify When Answered turns it off.
- **Hold Space to dictate.** In a Claude session, holding Space listens
  (WebKit's speech recogniser) and types what you said. macOS asks once for
  the microphone and for speech recognition; hop's own pages then listen
  without WebKit asking again (`hop.entitlements` lets the hardened runtime
  open the microphone).

The page knows it is in the app: `window.hopNative` (`{ platform: 'mac',
version, post(message) }`). `post({ type: 'badge', count })` sets the Dock
badge — the start of the native signals (notifications, the menu bar).

## Build

    ./build.sh            # .dist/hop.app
    ./build.sh install    # …into ~/Applications, reopening hop if it was running

For an unattended restart, use `hop restart --mac`. It waits for the
replacement daemon to answer, then waits for the old app to finish saving
its windows before opening the installed app and checking that its main
window stays open. The installer verifies the signed bundle before quitting
hop. If a running app is updated and the new window fails to open, it
automatically restores the previous bundle, reopens it, and reports the
failed update. One working copy is retained for repairs on the next
`hop restart --mac`. A deliberately closed app stays closed on install.
`hop restart` leaves the Mac app open: its page picks up a new version by
itself, so only a change to the app's own code needs it reopened. Both keep the terminals running.

Swift Package Manager; Xcode's command-line tools are enough. Signed with
your "Developer ID Application" identity when the Keychain has one
(hardened runtime), else ad hoc. To notarize for other Macs, store a
notarytool profile once (`xcrun notarytool store-credentials hop`) and run
`HOP_MAC_NOTARY_PROFILE=hop ./build.sh`.

    ./tests/new-window.sh # a hop page opening another in a new window
    ./tests/usage-mark.sh # the menu bar's usage pies, worked out and drawn
    ./tests/view-popups.sh # which views pop up, and in what order
    ./tests/answer-notes.sh # which answers notify, once each

run the app's code off screen.
