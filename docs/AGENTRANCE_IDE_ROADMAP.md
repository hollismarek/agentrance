# Agentrance IDE Implementation Roadmap

[Design guidelines](AGENTRANCE_IDE_DESIGN.md) describe the target UI.
[Agentrance IDE](AGENTRANCE_IDE.md) defines the functional scope. This roadmap
orders the work and can change as native testing and review reveal what needs
attention first.

## Status and sequencing rules

- **Completed**: present in the current repository and expected to retain
  existing tests and behavior.
- **In progress**: started, but not yet complete against an acceptance gate.
- **Next**: the next work in a dependency-ordered phase.
- **Future**: not required until explicitly promoted to Next.

A phase advances only after its acceptance gate passes: relevant unit and
native tests, process cleanup, project-root and approval invariants, and
standalone Agentrance isolation. A native build alone is not native validation.
Native platform gates are scoped by feature: a deferred macOS or Windows check
may prevent claiming support on that platform without blocking Linux-verifiable
work in the same feature area or unrelated work.

## Completed foundations

- Svelte/TypeScript frontend and Tauri 2/Rust shell with native project selection.
- Workspace picker in the startup canvas. One workspace per project root
  restores open tabs, tab order and selection, and Explorer layout.
- UTF-8 Monaco editing, save commands, Markdown preview work, and project-root
  browsing.
- Document tabs that preserve Monaco models and per-file view state, plus
  per-chat provider and model selection.
- Project-rooted terminal with shell integration and active-session preservation.
- ACP provider configuration, live and restorable chat tabs, streamed Markdown,
  saved transcripts, explicit permissions, and chat history.
- Shared ACP, provider, and project Rust crates; separate IDE and standalone
  Agentrance application identities and data directories.
- Light, dark, and system appearance plus Monaco and terminal theme application.

These entries define regression baselines for later work rather than new scope.

## Next increment (Next)

1. Define and implement the first user-customizable canvas described in
   [the design guide](AGENTRANCE_IDE_DESIGN.md#first-user-customizable-canvas-proposed):
   build on the implemented shared Code, Terminal and individual Agent Chat
   tabs with toolbar-driven view opening. Nested zones support keyboard moves,
   directional drop targets, destination previews, and persisted split
   positions. Keep layout placement independent of component state.
2. Keep the native folder picker and lazy-loaded Monaco.
3. Restore the Agentrance chat niceties before Changed Files or other
   lower-priority workspace features:
   - Reuse Agentrance attachment handling and provider capability checks for a
     file picker and paste input. Review attached paths and contents before send.
   - Add quick copy actions for prompts and answers. Verify the implemented
     navigation and persistent bookmarks in the native window.
   - Show system notifications for background chats that complete or await
     attention. Activation opens the specific chat; pending approvals take
     precedence. Continue to require an explicit approval decision in the app.
   - Add a compact conversation details or provider-session view using the
     available provider and model data.
4. Replace the repeated in-window product heading and large buttons with
   compact chrome. Complete the command registry and menu from existing Open
   Folder and Save actions. Share handlers and enablement with toolbar buttons
   and shortcuts.
5. Verify the shell in the native Tauri window at normal and narrow widths, in
   both themes, with a file open. Check readable text, full-height panels,
   keyboard focus, and preservation of unsaved edits when appearance changes.

**Acceptance gate:** theme changes preserve Monaco models and view state;
menus, toolbar buttons and shortcuts invoke the same command registry;
standalone Agentrance behavior and data isolation are unchanged; and Linux,
macOS and Windows native behavior is classified as verified or untested
separately. Chat parity proceeds on supported Linux/native combinations while
platform-specific notification or provider behavior remains a separately
reported verification gap.

**Canvas acceptance gate:** the Explorer starts on the left and can move to the
right without disturbing the canvas. Toolbar actions open or focus files,
chats and terminal views there. The Chat picker can create a chat, open one not
already shown, and reach saved history. Dragging a tab
into a group joins it; dragging to an edge creates a previewed split. The same
move/split operations are available through keyboard-accessible commands.
Moving or hiding views preserves editor state, live chat work and terminal
processes. Verify the default and custom layouts at normal and narrow widths.

Chat parity is complete only when supported attachments work through both
picker and paste without bypassing provider capability checks, prompt and
answer copy actions work, previous/next navigation and bookmarks survive
reopening the transcript, and background attention or completion notifications
activate the correct chat. Notification delivery and native activation may be
platform-verified separately from core chat behavior.

## Complete the first vertical slice (In progress)

- Harden the project-rooted terminal. Verify on Windows that Stop Terminal and
  app exit clean up long-running child commands and their descendants.
  Evaluate a Windows job object if closing the PTY leaves children running.
  Add platform-appropriate terminal copy and paste shortcuts while preserving
  shell interrupt and other control keys.
- Test the full workflow in a disposable project, including save conflicts,
  project changes, and terminal and agent process cleanup.

**Acceptance gate:** switching projects cannot redirect saves or process roots;
unsaved edits require explicit confirmation before discard; Stop, tab close,
project close and app exit have independently tested process outcomes; terminal
descendants and agents are cleaned up; and permission decisions remain explicit
and cannot be replayed. The Windows terminal gate applies when claiming Windows
terminal support. Linux-verifiable terminal behavior and chat work may proceed
before native Windows verification is available.

## Multi-chat workflows

1. **Compare.** Send an editable prompt to explicitly selected chats already
   open in the workspace. Show the provider and readiness of each recipient
   before sending. Mark busy or disconnected chats as skipped and let the user
   retry explicitly when ready. Report outcomes per chat and leave replies in
   their original transcripts. Show the recipient count and close the dialog
   once the selected prompts are dispatched. Evaluate a configurable
   concurrency limit before adding a queue.
2. **Request Review.** Store Coder and Reviewer roles as local workspace chat
   metadata. Include each reviewer’s saved role brief with the editable
   synopsis. Capture the originating coder and selected reviewers at dispatch.
   Track completion, failure, timeout, and explicit skip
   per reviewer. A pending approval keeps that review pending until resolved
   or the run reaches a terminal state. Save review status and replies for
   reopening. Interrupted requests can be retried explicitly.
3. **Return Feedback.** Assemble an editable packet of attributed reviewer
   replies and preserve disagreements. Label the packet as reviewer output
   and let the user inspect it before sending. Send only to the originating
   coder after an explicit action. If that chat is closed or unavailable,
   retain the packet until the original chat is reopened and ready.
4. **Planning.** Try **Send Brief to Coder** from a planning chat before
   introducing a separate Product Manager role.

**Acceptance gate:** Verify mixed recipient outcomes, a review paused for
approval, reopening a partially completed review, and a closed originating
coder. Sends go only to the selected chats, and files or attachments are
included only when explicitly selected by the user. The workflow never
auto-approves tool requests or sends feedback automatically. Reviewer prompts
ask for read-only review, with tool permissions still decided explicitly.

## Project navigation

- Project-wide text search opens file matches in the editor. Open chat
  transcripts and terminal scrollback can be included as optional scopes.
- Back and Forward revisit files, chats, Terminal, and search locations in
  the current project.

## Extend the workspace (Future)

- Extend the existing chat history and Continue experience with search across
  saved chats, a conversation details panel, and real-provider verification after
  restarting the IDE.
- After the chat-parity increment, add Changed Files and Git diff review:
  staged, unstaged and baseline-relative diffs, individual file navigation,
  refresh behavior, and links from diff locations into the editor.
- Let Monaco handle large UTF-8 files without an IDE-imposed size cap.
  Revisit this if real projects expose memory or responsiveness problems.
- Add read-only file viewing after the first vertical slice, ahead of expanded
  text encoding support. Start with image previews such as PNG. For files
  without a supported preview, show basic file information and a clear
  view-only fallback.
- Markdown files have a Code/Preview toggle in their tab. Preview uses the
  shared chat renderer and includes unsaved edits, project-local file links,
  and heading anchors. Embedded images are deferred until project-scoped image
  loading is available. Add a separate rendered HTML preview with the same
  source-editing workflow, isolated from the IDE's desktop APIs.
- Add common text encodings after the first vertical slice. Start with
  BOM-marked UTF-16 and an explicit Reopen with Encoding action for legacy
  encodings such as Windows-1252 and Shift_JIS. Preserve the original encoding
  and BOM on save. Offer an explicit conversion if an edit cannot be represented
  in the original encoding.
- Add maximize and restore and optional layout presets to the user-created
  canvas. Keep layout persistence versioned and tolerant of missing or future
  components; do not extend the current fixed editor/chat/terminal split tree.
- Evaluate detached windows and multi-monitor support once component state
  survives moves within the main window.

**Acceptance gate:** moving, hiding and restoring components preserve models,
drafts, terminal processes, agent streams and pending approvals; layout restore
does not restart processes; layout reset does not discard component state.


## Extensions (Future)

- Add the [extension framework](AGENTRANCE_IDE_EXTENSIONS.md) incrementally,
  starting with project-tree contributions and a versioned out-of-process host.
- Use the [Tauri and Rust extension](AGENTRANCE_IDE_TAURI_EXTENSION.md) as the
  first worker on Linux. Use the Agentrance monorepo to verify local manifest
  registration, a Cargo/Tauri Explorer tree, a refresh command, and a build
  task with diagnostics.
- Develop the [.NET extension](AGENTRANCE_IDE_DOTNET_EXTENSION.md) on Windows.
  Start with an MSBuild-backed Solution Explorer for C# and VB.NET. Investigate
  .NET Framework 4.7.2 debugger compatibility early, then add build and debug
  support around a representative Windows work solution.

## Agentrance Remote Companion (Future)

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

**Security acceptance gate:** pairing, CSRF, replay, stale decisions,
revocation, host-credential rotation and browser-origin enforcement are tested;
each browser view can only invoke explicitly granted capabilities; one
authoritative approval result is broadcast to all views; and audit logs exclude
credentials and prompt contents.
