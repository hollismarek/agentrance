# Agentrance IDE

Agentrance IDE is a local-first desktop editor for working on a project with AI
agents through the Agent Client Protocol (ACP). The first milestone is a small
end-to-end workflow for opening a project, editing a file, running a command,
and asking an agent to work in the same project. The longer-term goal is for
the IDE to help develop and review its own code.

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
- **Tools → Settings** configures ACP providers and response timeout. The
  **Agent Chat** toolbar button opens the chat panel. **New Chat** adds a tab
  for a separate live, project-rooted session. Tabs retain their transcripts,
  drafts, and approvals while hidden. The transcript renders streamed Markdown,
  and permission requests require an explicit choice. Switching Explorer projects
  leaves each live session bound to the folder it started in. **Chat History**
  opens saved transcripts for the selected project, even when the provider is
  unavailable. **Continue** reconnects through the original configured provider
  when it supports ACP session restore and still has the session. Closing a tab
  or exiting the IDE ends the live connection. Sent messages and streamed
  replies are saved in the IDE’s own database. Unsent drafts and pending
  approvals are kept only in the open tabs.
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
