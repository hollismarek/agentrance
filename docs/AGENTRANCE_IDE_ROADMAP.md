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

- Bring Agentrance's chat toolbar actions to the IDE with shared command
  handlers and labeled icons. Include previous and next navigation, transcript
  search, bookmarks, and a conversation details panel.
- Let Monaco handle large UTF-8 files without an IDE-imposed size cap.
  Revisit this if real projects expose memory or responsiveness problems.
- Add read-only file viewing after the first vertical slice, ahead of expanded
  text encoding support. Start with image previews such as PNG. For files
  without a supported preview, show basic file information and a clear
  view-only fallback.
- Add rendered Markdown and HTML previews in the same early follow-up.
  Keep the source editable in Monaco and offer a separate preview view.
  Reuse the chat panel's shared Markdown renderer and isolate HTML from the
  IDE's desktop APIs.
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
