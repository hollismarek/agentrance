# Agentrance IDE Implementation Roadmap

[Design guidelines](AGENTRANCE_IDE_DESIGN.md) describe the target UI.
[Agentrance IDE](AGENTRANCE_IDE.md) defines the functional scope. This roadmap
orders the work and can change as native testing and review reveal what needs
attention first.

## Next increment

1. Keep the inline Explorer, native folder picker, and lazy-loaded Monaco.
2. Move the shell's theme and density tokens into the HTML-linked stylesheet.
   Add persistent System, Light, and Dark preferences and apply the resolved
   theme to Monaco without recreating the open model.
3. Replace the repeated in-window product heading and large buttons with
   compact chrome. Start the command registry and menu with the existing Open
   Folder and Save actions. Share handlers and enablement with toolbar buttons
   and shortcuts.
4. Verify the shell in the native Tauri window at normal and narrow widths, in
   both themes, with a file open. Check readable text, full-height panels,
   keyboard focus, and preservation of unsaved edits when appearance changes.

## Complete the first vertical slice

- Harden the project-rooted terminal. Verify on Windows that Stop Terminal and
  app exit clean up long-running child commands and their descendants.
  Evaluate a Windows job object if closing the PTY leaves children running.
  Add platform-appropriate terminal copy and paste shortcuts while preserving
  shell interrupt and other control keys.
- Add a project-rooted ACP session with streamed output and explicit
  permission decisions. Render Markdown in the chat transcript from the
  first version, including fenced code blocks, lists, and links. Build the
  Markdown renderer for reuse by file previews from the start. Give the
  panel a view that can be hosted in the workspace as layout capabilities grow.
- Test the full workflow in a disposable project, including save conflicts,
  project changes, and terminal and agent process cleanup.

## Extend the workspace

- The chat toolbar opens local transcript history for the selected project.
  Continue uses the saved session ID with the original provider when it supports
  ACP resume or load. Verify that a writing session and independent reviewers
  can be resumed with real providers after restarting the IDE.
- Bring Agentrance's chat toolbar actions to the IDE with shared command
  handlers and labeled icons. Include previous and next navigation, transcript
  search, bookmarks, and a conversation details panel.
- Let Monaco handle large UTF-8 files without an IDE-imposed size cap.
  Revisit this if real projects expose memory or responsiveness problems.
- Add read-only file viewing after the first vertical slice, ahead of expanded
  text encoding support. Start with image previews such as PNG. For files
  without a supported preview, show basic file information and a clear
  view-only fallback.
- Markdown files have a Source/Preview toggle. Preview uses the shared chat
  renderer and includes unsaved edits, project-local file links, and heading
  anchors. Embedded images are deferred until project-scoped image loading
  is available. Add a separate rendered HTML preview with the same
  source-editing workflow, isolated from the IDE's desktop APIs.
- Add common text encodings after the first vertical slice. Start with
  BOM-marked UTF-16 and an explicit Reopen with Encoding action for legacy
  encodings such as Windows-1252 and Shift_JIS. Preserve the original encoding
  and BOM on save. Offer an explicit conversion if an edit cannot be represented
  in the original encoding.
- Introduce document tabs and preserve models and view state when switching.
- Add resizable and collapsible regions, component placement and layout
  persistence.
- Add relocation, tab grouping, nested splits, maximize and restore, and
  optional layout presets.
- Evaluate detached windows and multi-monitor support once component state
  survives moves within the main window.


## Extensions

- Add the [extension framework](AGENTRANCE_IDE_EXTENSIONS.md) incrementally,
  starting with project-tree contributions and a versioned out-of-process host.
- Prototype the shared interfaces with .NET 10 on Linux. Extend that work with
  [Windows .NET](AGENTRANCE_IDE_DOTNET_EXTENSION.md), starting with an
  MSBuild-backed Solution Explorer for C# and VB.NET. Investigate
  .NET Framework 4.7.2 debugger compatibility early, then add build and debug
  support around a representative Windows work solution.
- Add the [Tauri and Rust extension](AGENTRANCE_IDE_TAURI_EXTENSION.md) as a
  Linux-testable consumer of the shared project and task interfaces. Use the
  Agentrance monorepo to verify app selection, development runs, clickable
  build diagnostics, and sending task context to an agent.

## Agentrance Remote Companion

Build a shared web companion for Agentrance and Agentrance IDE. The desktop
app remains the host for agent sessions and, in the IDE, project files and
tools. A paired browser can connect to that host and pick up existing work.

- **First release.** Open an existing agent session in a browser, catch up
  on its transcript and streaming output, and send a follow-up. Show pending
  permission requests with the same context as the desktop app and require
  an explicit decision. Keep desktop and browser views in sync so a request
  answered on either side is no longer actionable on the other.
- **Connection foundation.** Share session and event interfaces across both
  desktop hosts. Bind to loopback by default and require explicit opt-in for
  remote access. Use authenticated, encrypted connections and short-lived,
  single-use pairing codes. Users can revoke individual devices, and changing
  host credentials invalidates existing device sessions.
- **Access and decisions.** Grant access only to explicitly shared existing
  sessions at first. Enforce capabilities on the host for every request, with
  browser-origin and CSRF protections and rate limits on pairing and actions.
  The host accepts at most one decision per pending approval. Reject stale
  decisions and broadcast the authoritative result to desktop and browser.
  Keep an audit trail of pairing, revocation, and decisions without logging
  credentials or prompt contents.
- **Long-term direction.** Grow the companion into a browser-based workspace
  in the spirit of code-server. Add session management, then IDE project
  browsing, editing, and terminal access as separate capabilities. The desktop
  host continues to own provider credentials, workspace state, and processes.
