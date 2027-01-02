# Agentrance IDE

Agentrance IDE is a local-first desktop editor for working on a project with AI
agents through the Agent Client Protocol (ACP). The first milestone is a small
end-to-end workflow for opening a project, editing a file, running a command,
and asking an agent to work in the same project. The longer-term goal is for
the IDE to help develop and review its own code.

## Document status

Use these labels consistently across the IDE documents:

| Status | Meaning |
|---|---|
| **Normative** | Required behavior that implementations and reviews must enforce. |
| **Current** | Implemented and covered by existing code or tests. |
| **Proposed** | A default or approach to evaluate before implementation. |
| **Future** | Optional direction that is not required for the current acceptance gate. |

This document is normative for functional scope and state ownership. The
[design guide](AGENTRANCE_IDE_DESIGN.md) is normative for intentional UI
behavior and proposed for numerical defaults and library choices. The
[roadmap](AGENTRANCE_IDE_ROADMAP.md) is an ordered implementation plan, not an
implementation claim.

## Terminology

- **Project**: an explicitly selected local project root plus a stable project ID.
- **Workspace**: the saved set of open views and their layout for a project.
  The current IDE keeps one workspace per project root.
- **Document**: an open file, including its text model, saved state, dirty state,
  view state and undo history.
- **View**: a layout-owned presentation of a document or component.
- **Component**: a viewable workspace item such as an editor, terminal, agent
  conversation, task output, or tool panel.
- **Terminal session**: an interactive process owned independently of layout.
- **Agent session**: a live or restorable ACP session owned independently of layout.
- **Worker**: an out-of-process extension runtime managed by the IDE host.
- **Task**: a structured build, run, restore, test, or check operation.
- **Debug session**: a process or attached target managed through DAP.

Stable IDs distinguish identity from presentation. Layout placement is not
process identity and must never be used as a project or session key.

## Architecture boundary

```text
Svelte/Tauri UI
  | desktop commands and events
  v
Tauri host
  +-- ACP transport/provider sessions
  +-- project and file access
  +-- terminal PTY lifecycle
  +-- extension worker host
  +-- task/debug adapters
  +-- layout and persistence coordination
```

Standalone Agentrance is a separate application host. It must retain its
existing application identity, history, provider settings, workspace data and
behavior unless a change explicitly belongs to both apps. Shared code must not
cause IDE processes or storage to inherit or overwrite standalone state.

## Current state

- The startup canvas lists **Recent Projects** and offers **Open Project…**
  and **New Project Folder…**.
  Each workspace is keyed by its canonical project path and stored locally
  on that machine. Select the folder through **Open Project…** before reopening
  it as a saved workspace. Workspaces from older builds need this approval
  once. A workspace remembers open
  documents, chat tabs, the Terminal tab, tab order and selection, and
  Explorer layout. Documents reopen from disk in Code or Markdown Preview
  mode. A chat with saved messages reopens its transcript. A blank chat tab
  remembers its provider. Terminal and chat tabs reopen without starting a
  shell or connecting to a provider. Unsaved edits and unsent drafts stay in
  the running IDE. Use **File → Recent Projects…** to return
  to the picker during a session. **Back to Project** or Escape returns to the
  current project. **Forget** removes an inactive project from the list
  and revokes its saved-folder approval. Tabs that fail to load are retained
  for the next workspace restore. Use **Remove** in the restore notice to
  stop retrying a tab. Switching projects asks before closing
  live sessions or discarding drafts. Each workspace also remembers the nested
  canvas zones, collapsed zones, their selected tabs, split directions, and divider positions.
- `apps/agentrance-ide` contains a Svelte/TypeScript frontend and a Tauri 2/Rust
  app. The explorer opens a local folder through the native picker and browses
  its subfolders. Select a UTF-8 file to edit it in Monaco. Save with the
  toolbar or Ctrl+S (Cmd+S on macOS). **Save All** in the toolbar and File menu
  writes every changed document. When switching workspaces or exiting with
  unsaved files, choose **Save** or **Save All**, **Discard**, or **Cancel**. A failed save
  keeps the workspace open. Its stable identity is `local.agentrance.ide`, and its
  development identity is `local.agentrance.ide.dev`. Each resolves its own
  application data directory.
- The workspace has a shared canvas for Code, Terminal, and Agent Chat views.
  Each open document and each individual chat has its own canvas tab alongside
  Terminal. The toolbar opens Terminal or a chat picker; Explorer file
  selection opens a document tab. Hiding a chat or Terminal tab keeps its
  component mounted and live work intact; **End Chat** explicitly terminates
  that chat session. Use the **View** menu to split a zone in any direction
  or move the selected tab between zones. Alternatively, drag a tab over a
  zone and use the directional targets to split it, or the center target to
  join it. A highlight previews the destination. An emptied zone collapses.
  Each zone shows its selected view. Drag tabs within a zone to reorder them,
  or use Alt+Shift+Left/Right on a focused tab. Use the collapse button in a
  zone header to hide all its views; its edge button restores the zone without
  ending its sessions. Drag a divider or focus it and use the arrow keys.
  The Explorer remains a separate, resizable left dock.
  The Agent Chat toolbar picker offers a new chat, chats currently hidden from
  the canvas, and saved chat history. Chat controls are not consolidated into a
  shared Agent Chat pane. Canvas tabs appear only for views that have been
  opened.
- Opening a new Terminal view starts a shell in the selected project. A
  restored Terminal view waits for **Start**, including when it is hidden and
  shown again. A terminal stays bound to the project where it was started.
  The header shows the last directory reported by the shell and whether a
  foreground command is running when shell integration is available. Bash
  4.4 and newer get automatic integration on Unix. Other shells can report
  directory and command status using standard terminal escape sequences.
- **Tools → Settings** configures ACP providers and response timeout. The
  **Agent Chat** toolbar button opens the chat picker. **New Chat** adds an
  individual canvas tab for a separate live, project-rooted session after a
  provider is selected and **Start** is chosen in the dialog; **Cancel** does
  not create a tab. Chats
  retain their transcripts, drafts, and approvals while hidden. When supported
  by the provider, each chat can select and persist its agent and model
  independently. The transcript
  renders streamed Markdown, and permission requests require an explicit
  choice. Each live session uses the project folder it started in. Chat History
  opens saved transcripts for the selected project, even when the provider is
  unavailable. **Continue**
  reconnects through the original configured provider when it supports ACP
  session restore and still has the session. Hiding a chat tab preserves its
  live connection; **End Chat** ends that connection, and exiting the IDE ends
  all live connections. Sent messages and streamed replies
  are saved in the IDE’s own database. Unsent drafts and pending approvals are kept only in the
  open tabs.
- In a connected chat, use **Attach files** or paste images or files from a
  clipboard that supplies file data. Review the draft attachment list and
  remove unwanted files before sending. The composer accepts up to eight
  files, 5 MiB each and 15 MiB total. UTF-8 documents are sent as text.
  Images and binary documents require the corresponding provider capability.
  History retains attachment names alongside the prompt.
- Use the trash icon on a file row in Explorer to move that file to the
  system Trash or Recycle Bin. The IDE asks for confirmation and warns about
  unsaved edits before closing an open tab for the file.
- JPEG, BMP, PNG, TIFF, ICO, GIF, WebP, and PDF open in read-only viewers.
  PDF previews support page navigation. Raster previews show one frame or
  page. SVG opens as editable source with an image preview toggle in the
  document tab. The preview uses the current buffer, including unsaved edits.
  Unrecognized or undecodable binary data opens as read-only raw text with
  replacement characters for invalid UTF-8. Ordinary UTF-8 files remain editable.
- In a chat, use the search button beside transcript navigation or press
  **Ctrl+F** (**Command+F** on macOS). **Enter** and **Shift+Enter** step
  through matches, and **Escape** closes the find bar.
- The toolbar search button opens a dismissible **Search** tab beside Explorer
  at the bottom of the project sidebar. Use the arrow keys to switch tabs.
  Project search matches literal text without case sensitivity, including
  unsaved edits in open files. Select a result to open the file at the match.
  The optional chat and terminal scopes search open chat transcripts and the
  open terminal’s current scrollback. Disk search skips binary files, symbolic
  links, and common dependency and build directories. Scan and result limits
  are reported as partial results.
- **Navigate Back** and **Navigate Forward** in the toolbar revisit files,
  chats, Terminal, and search results in the current project. Use **Ctrl+Minus**
  and **Ctrl+Shift+Minus** (**Command** on macOS). Clicks that move the
  cursor and Page Up or Page Down create locations within a file. Returning
  to a file or chat keeps its scroll position. Navigation can reopen a file or reveal a hidden chat or
  terminal. It does not start new chat or terminal processes.
- The app icon shows a count of pending approvals where the desktop supports
  taskbar or dock badges.
- When the IDE window is unfocused, it sends desktop notifications for
  completed responses and permission requests. Where the desktop supports
  notification actions, opening the notification brings the IDE forward and
  reveals the originating chat if it is still open in the current project.
  Pending approvals still require an explicit decision in the chat.
- In a Coder chat, **Request Review…** sends an editable change synopsis
  and each selected Reviewer’s role brief to open Reviewer chats. Reopen
  **Request Review…** to check progress or edit the attributed feedback packet.
  **Send Feedback to Coder** returns it to the original chat when connected and
  idle. The IDE keeps the latest review per coder and flags interrupted work
  when it restarts. Review requests use each chat’s existing permissions.
- `apps/agentrance` contains the independently installable React application.
  It retains its installed identity and existing history, provider settings,
  and workspace data. Use the installed Stable app for coding and review
  conversations while restarting the IDE development build.
- Both apps use the root npm and Cargo workspaces. The shared
  `crates/agentrance-acp` crate owns the ACP transport, provider launch,
  discovery, settings persistence, and protocol session helpers. The apps
  use their own data directories. `packages/providers` shares provider
  presets and form validation. The `crates/agentrance-project` crate provides project path validation
  and bounded directory listings for both apps. Extract transport or provider
  code incrementally when an IDE feature needs it. Preserve the existing
  behavior and tests when moving code.
- Both Linux Debian packages were built and their binaries launched side by
  side with isolated test data. macOS and Windows packaging remain to be
  verified on their respective platforms.

## First vertical slice

1. Pick a local project folder and browse its files.
2. Open, edit, and save a file with Monaco.
3. Run a command from an integrated terminal rooted in the selected project.
4. Start an ACP session rooted in the same project, stream agent output, and
   route permission requests through explicit user approval.

Verify the workflow against a disposable project. Pay particular attention to
project-root changes, unsaved edits, terminal and agent process cleanup, and
the distinction between an agent's requested action and a user's approval.

## Project scope and state ownership

The first vertical slice uses one active project root, selected through the
native picker. A remembered folder is a shortcut to open a project. Supporting
multiple open roots requires a stable project ID on each document, terminal,
and agent session. Changing the focused project must never redirect an open
document's save or change the working directory of an existing process.

The following lifecycle rules are normative:

These are the **target docking lifecycle**, not a description of every
currently implemented tab behavior. **Current state:** closing an agent chat
tab hides its view and preserves the live connection; the **End Chat** action
explicitly terminates the session. Keep removing a view separate from
terminating a session as docking evolves.

| Operation | Document | Terminal | Agent session | Layout |
|---|---|---|---|---|
| Hide | Preserve model and view state | Preserve process | Preserve connection and stream | Change only placement/visibility |
| Move | Preserve model, undo and view state | Preserve process | Preserve connection and pending requests | Change placement only |
| Close view | Confirm if dirty; preserve an open model when another view remains | Separate from stopping | Separate from disconnecting or terminating | Remove presentation |
| Stop | Not applicable | Stop process and descendants according to platform policy | Cancel active turn or disconnect | May remain visible |
| Terminate | Not applicable | End session | End live connection | May remain as a restorable view |
| Reset layout | Preserve document state | Preserve process | Preserve live state | Restore placement defaults only |

A close, hide, move, maximize, restore or theme operation must not be inferred
as a request to discard user work or terminate a process. Conversely, a stop,
terminate or exit operation must identify which process or session it affects
and must not be triggered by layout changes.

Before supporting multiple document views or moving panels between docks,
give each open document ownership of its Monaco model, dirty state, and undo
history. A view owns its cursor and scroll position. Reattaching a view
restores its position without recreating the model. Key documents by project
identity and relative path so duplicate filenames remain distinct.

Terminal and agent sessions own their processes and session state independently
of the layout. Hiding or relocating a view preserves active work. Closing a
view and terminating its session are separate actions. Persist layout
independently so restoring placements never silently restarts a process.

See [AGENTRANCE_IDE_ROADMAP.md](AGENTRANCE_IDE_ROADMAP.md) for implementation order.

## Independent agent review

Use a separate Agentrance conversation for each reviewer and set its provider
working directory to this checkout. Share the change's intent, the exact Git
revision range or working-tree diff, this brief, and any checks already run.
Reviewers can return findings in their conversations for the implementation
agent or developer to triage. After a fix, give the reviewer the updated diff
and ask it to recheck the original finding.

Review findings use these severity levels:

- **Critical:** loss of project data, approval bypass, credential exposure,
  unintended cross-project or cross-app access, or process escape.
- **High:** a normal workflow can corrupt state, terminate another session,
  lose drafts, or make an approval decision stale or ambiguous.
- **Medium:** a reproducible incorrect behavior or regression without an
  immediate security or data-loss outcome.
- **Low:** a narrow usability, consistency, or maintainability defect.

Every finding should include the triggering scenario, impact, and file or line
reference. The reviewer should distinguish a reproduced result from a
verification gap and state each check actually run.

A prompt to use in a review conversation:

> Review the supplied Agentrance IDE diff against `docs/AGENTRANCE_IDE.md` and
> the stated change intent. Inspect the relevant code and tests. Check for
> correctness, regressions in standalone Agentrance, data-directory isolation,
> project path containment, explicit ACP approvals, and process cleanup where
> the change touches those areas. Report findings in severity order with file
> and line references, the scenario that triggers each issue, and the impact.
> State which checks you actually ran and any remaining verification gaps.
> Leave the working tree untouched unless asked to make a fix.

## Local development

Run these commands from the repo root:

```sh
npm ci
npm run tauri --workspace agentrance-ide -- dev
npm run build --workspace agentrance-ide
cargo test --locked --workspace
npm test
```

Run `npm run tauri --workspace agentrance-ide -- build` for the IDE installer
and `npm run tauri build` for the Agentrance installer. See
[HANDOFF.md](HANDOFF.md) for Agentrance development and
[MILESTONES.md](MILESTONES.md) for its development history.

On Linux with Wayland, run `python3 scripts/install-local.py --register-ide-dev`
after the first IDE development build. This registers the hidden desktop entry
and icon for `local.agentrance.ide.dev`. Restart the IDE development window
after registering the entry. Run the command again if the icon changes.
