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

- `apps/agentrance-ide` contains a Svelte/TypeScript frontend and a Tauri 2/Rust
  app. The explorer opens a local folder through the native picker and browses
  its subfolders. Select a UTF-8 file to edit it in Monaco. Save with the
  toolbar or Ctrl+S (Cmd+S on macOS). Its stable identity is `local.agentrance.ide`, and its
  development identity is `local.agentrance.ide.dev`. Each resolves its own
  application data directory.
- The terminal toolbar button opens a bottom panel and starts a shell in the
  selected project if no session is active. Hiding the panel keeps the session
  running. An active terminal stays in its original project when you switch
  projects. Stop it before starting a terminal in the newly selected project.
  The header shows the last directory reported by the shell and whether a
  foreground command is running when shell integration is available. Bash
  4.4 and newer get automatic integration on Unix. Other shells can report
  directory and command status using standard terminal escape sequences.
- Explorer, editor, Agent Chat, and terminal are arranged in a resizable split
  layout. Splitters support pointer dragging and keyboard adjustment; panel
  visibility and split sizes are saved in a versioned layout tree. Hiding a
  terminal or chat panel keeps its component mounted and its live work intact.
  Panels can be resized and collapsed, but cannot yet be moved or grouped into
  different dock regions.
- **Tools → Settings** configures ACP providers and response timeout. The
  **Agent Chat** toolbar button opens the chat panel. **New Chat** adds a tab
  for a separate live, project-rooted session. Tabs retain their transcripts,
  drafts, and approvals while hidden. When supported by the provider, each
  chat can select and persist its agent and model independently. The transcript
  renders streamed Markdown, and permission requests require an explicit
  choice. Switching Explorer projects leaves each live session bound to the
  folder it started in. **Chat History** opens saved transcripts for the
  selected project, even when the provider is unavailable. **Continue**
  reconnects through the original configured provider when it supports ACP
  session restore and still has the session. Closing a tab or exiting the IDE
  ends the live connection. Sent messages and streamed replies are saved in the
  IDE’s own database. Unsent drafts and pending approvals are kept only in the
  open tabs.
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
tab currently ends its live connection. A later docking implementation must
distinguish removing a view from explicit session termination and must expose
both operations separately.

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
