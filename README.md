# Agentrance

A local desktop workspace for independent coding-agent conversations, built with
Tauri 2, React, TypeScript, and Rust. Connect existing agent CLIs through the
Agent Client Protocol (ACP), compare their responses, and inspect their activity
and permission requests in one window.

Agentrance was previously called Agent Desk. Internal executable names and app
identifiers retain that name so existing installations keep their local data.

## Current status

Early development, version 0.1.0. Linux Stable is in active use. macOS and Windows
portability code and CI checks are prepared, but native runtime behavior and
installers have not yet been validated on those platforms. Signed installers and
automatic updates are not available yet.

Kiro CLI V3 and Codex through `codex-acp` have been tried by the user. Other ACP
providers may work, depending on the protocol features they advertise. Provider
CLIs, accounts, authentication, and any provider charges are separate from this
application. Kiro-specific persistent-consent scope/pattern editing is not
implemented.

## Features

- Streamed chat with independent sessions, drafts, and composers. While a reply
  streams, write a follow-up and choose **Stop and send correction** to send it
  after the provider stops the active turn.
- Type `/` in a live conversation to browse commands advertised by its ACP provider.
  Pick a command to fill the prompt, then add any arguments and send it.
- Reply references such as `src/main.tsx:42` open the read-only project viewer at
  that line. Code blocks have a **Copy code** button. The viewer can open a file
  in the system text editor or a file or project in the editor set under **Settings**.
- A context meter shows provider-reported token usage. The transcript records
  provider compaction and any retained summary. Live sessions that advertise
  `/compact` or Kiro V3’s compaction extension offer **Compact now** beside the meter when idle.
- Live Kiro sessions show MCP server status and tool counts under conversation
  **Details** when Kiro reports them.
- Desktop alerts for completed responses and new approvals while Agentrance is
  in the background. The dock or taskbar counts pending approvals across open
  workspaces where the desktop supports icon badges.
- Recovery of open tabs, pane layouts and text drafts after restart; restored
  conversations stay disconnected until explicitly continued. Attachment contents
  are not restored; recovered drafts list files that need reattaching.
- Up to four tabbed panes: single, side-by-side, stacked, three panes, or a
  four-pane grid. Multi-pane grids reflow on smaller screens; Focus pane gives
  one conversation full space. Two-pane layouts have a resizable divider.
- Conversation tabs shrink to a usable minimum before scrolling, show a
  configurable provider icon, and can carry a per-conversation color accent.
  Choose tab colors from a chat's sidebar options menu. Drag tabs between panes,
  or use a tab's context menu (right-click or Shift+F10) to move it. Focus and
  restore panes with the diagonal-arrow control.
- Light and dark palettes, following the OS by default, with manual overrides.
- Fresh independent provider comparisons using a shared initial prompt.
- Named workspaces with independent panes, open tabs, and default project folders.
  Overview shows open conversations across workspaces and jumps to the selected chat.
- Project selection for new sessions and one shared project for Compare, with
  a native folder picker, recent-folder suggestions and unchanged saved provider
  defaults. Invalid folders keep the dialog and its prompt/attachments open.
- Conversation scroll positions survive tab/pane switches during the app run;
  first opens start at the latest response and readers at the bottom follow updates.
- Search saved conversations by title, provider, project, prompt, or reply.
  Find within an open conversation or a source file.
- SQLite conversation history, rename/delete, and continuation when supported by
  the provider's saved-session capabilities.
- Read-only Git diffs for staged changes, unstaged changes, and individual commits.
- Select HEAD or a recent commit in the Git diff viewer to pin it immediately and review net working-tree changes since that commit. You can also enter and apply a custom ref. Use Refresh to pick up new edits and commits against the same baseline.
- Browse project folders in a read-only **Project files** tab from the app menu. Hidden and Git-ignored entries are filtered by default. Search working-file contents across the project and open results at the matching line. Open a terminal in the folder you are browsing. The viewer pages through UTF-8 source files up to 4 MiB.
- Preview PNG, JPEG, GIF, WebP, SVG, ICO, and PNG-backed ICNS images in the
  project browser or from a Git diff.
- Open the current working file from a diff or the project browser, with syntax highlighting, line numbers and Go to line.
- Session usage showing token counts reported with prompt replies, Kiro V3 prompt credits, context occupancy, and cumulative cost when available.
- Connection details for provider-advertised capabilities, current session
  configuration, and observed approval requests. Copy connection diagnostics for
  a filtered launcher, capability, and MCP status report.
- Activity inspection with reported tool input/output, elapsed time, readable
  permission cards, and an expanded reading preset.
- Active approvals directly above the composer; historical requests cannot be approved.
- Waiting tabs show an amber approval badge with the pending-request count.
- Native spell check in conversation and Compare prompts. Linux uses an
  installed WebKitGTK-compatible spelling dictionary.
- Per-conversation image/file attachments with a removable thumbnail strip; image
  and binary input depend on advertised provider capabilities.
- Compare can send a previewed project brief with the Git baseline, changed
  paths, an optional tracked diff, and the task or constraints you provide.
- Agent and model selections saved per conversation and restored on Continue.
- Open existing sessions from compatible ACP providers.
- Back up local history, provider settings, and workspace recovery to a ZIP.
  Restores activate on the next launch and preserve the previous profile.
- Copy question, answer, or Q&A; collapsible sidebar; integrated Help.
- Separate Stable and Development identities, history, and provider settings.

Ollama HTTP is planned. See [milestones](docs/MILESTONES.md) for implementation details and
known limitations.

## Build and run Development

Install Git, Node.js/npm (CI selects Node 24), Rust stable, and the native
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating
system. Python 3 is needed for the backend subprocess tests, not for normal app
operation. Install and authenticate your chosen ACP provider separately.

From a clone of this repository:

```sh
npm ci
npm run tauri dev
```

This starts **Agentrance — Development**, with a DEV badge and its own app-data
directory. Keep Stable running for normal conversations; rebuilding Development
may interrupt sessions in Development.

### Configure a provider

On first launch, open or complete **Menu → Settings**:

1. Review automatically detected Kiro CLI / Codex ACP launchers, or add a provider.
2. Enter its display name, provider icon, executable, and project folder in the
   form. Arguments have separate fields; environment overrides are optional.
   **Use for all** can apply one project folder to all providers.
3. Save settings, choose **New session**, then select the provider and confirm
   the project folder. Use **Browse…**, choose a recent folder or
   enter its full path.
   **Compare…** uses one explicitly selected project for every provider.
   Providers share that working tree, so changes by one can affect the others.

**Settings → Appearance** contains System, Light, and Dark. Appearance changes
apply immediately; provider edits are saved with **Save settings**.

Detection checks PATH and common install locations without running programs,
installing adapters or signing in. Fresh setups are prefilled with detected
launchers; existing saved providers are retained, with discoveries offered as
additions. A plain `codex` installation is not enough: Codex uses `codex-acp`.
Detection does not establish version compatibility or authentication; those are
checked when a session starts.

The initial Kiro configuration uses `kiro-cli` with arguments
`["acp", "--agent-engine=v3"]`. To use another adapter, configure its installed
executable and ACP arguments. Use an absolute executable path when a desktop
launch has a different PATH from your terminal. Do not put account credentials
in provider settings; log in using the provider's CLI.

On Windows, use native `.exe` providers directly. For an npm-installed adapter,
use the absolute path to `node.exe` as the executable and the adapter's JavaScript
entry file as the first argument. `.cmd`/`.bat` wrappers are not launched through
a shell. See [platform setup](scripts/README.md#platform-readiness-and-provider-setup)
for details.

## Checks

The repository contains two independently packageable Tauri applications.
Agentrance lives in [apps/agentrance](apps/agentrance) and uses React.
[Agentrance IDE](apps/agentrance-ide) is a Svelte shell with its own application
identity and storage. Install dependencies once at the repository root.

```sh
npm test
npm run build
npm run build --workspace agentrance-ide
cargo check --locked --workspace
cargo test --locked --workspace
```

The Rust tests use fake providers in isolated processes. They detect `python3` or
`python`; set `AGENTRANCE_TEST_PYTHON` to an absolute Python 3 executable path to
choose explicitly. Linux desktop-installation helpers have additional checks:

```sh
python3 tests/desktop_test.py
python3 tests/install_local_test.py
```

[Platform checks](.github/workflows/check.yml) runs frontend and Rust checks on
Linux, macOS, and Windows. It does not publish or install releases. Native UI,
clipboard transfer, real-provider behavior, and installer upgrades also need
hands-on verification.

## Release builds

Build native bundles on the target operating system:

```sh
npm run tauri build
npm run tauri --workspace agentrance-ide -- build
```

Use `npm run tauri --workspace agentrance-ide -- dev` to start the IDE
development shell on port 5174. Agentrance uses port 5173.

Outputs are placed under `target/release/bundle`. macOS/Windows signing,
packaging, and installation remain work in progress; a successful build alone
is not native validation. See [release and rollback instructions](scripts/README.md)
for the optional Linux immutable-snapshot installer.

## Prompt spell check

The conversation and Compare prompts use the native webview to underline
misspellings and offer corrections in the context menu. Autocorrection is
disabled. Agentrance uses the webview's installed dictionaries and does not
send prompt text to a spelling service.

On Linux, WebKitGTK needs an Enchant-compatible dictionary for your language.
If you see no underlines or suggestions, install the appropriate Hunspell
dictionary using your distribution's package manager and reopen Agentrance.
If available, `enchant-lsmod-2 -list-dicts` lists the dictionaries Enchant can
see. On macOS and Windows, the native webview uses the spelling languages
available on that machine.

## Data and permissions

Conversation history and provider configuration are stored locally under the
channel-specific app-data directory. Stable uses `local.agentdesk.app` and
Development uses `local.agentdesk.app.dev`. Named workspaces, open tabs, pane
layouts, recent project choices, and text drafts are saved locally in `workspace.json` for
recovery. Restored conversations stay disconnected until explicitly continued.
Attachment contents and the Compare dialog's unsent prompt are not restored.
Closing a conversation tab discards its draft.
Normal close/quit waits for the latest recovery save. A save failure keeps the
window open with a dialog above other screens so you can retry, keep working or
explicitly quit without saving. Submitted drafts remain recoverable until the
backend confirms the prompt was recorded in history. Forced termination
or a crash can still lose writes that have not reached disk.

Agentrance adds no application telemetry and does not manage provider account
credentials. Provider CLIs handle their own authentication, network access,
telemetry, and independently saved sessions. Local history does not imply that
a provider runs offline. Permission choices are explicit user actions; choosing
a persistent option leaves its scope and persistence behavior with the provider.

## Development notes

Read the [handoff](docs/HANDOFF.md) and [milestones](docs/MILESTONES.md) before
changing session, persistence, or permission behavior. Keep Stable independent
from Development. Report reproducible issues without including credentials,
private transcripts, or project contents you do not intend to share.

## License

Agentrance is available under the [MIT License](LICENSE). Third-party
dependencies have their own licenses.
