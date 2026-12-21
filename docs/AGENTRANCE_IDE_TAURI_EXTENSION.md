# Tauri and Rust Extension

The Tauri extension should make it practical to develop Agentrance itself in
Agentrance IDE. The first milestone is to select a Tauri app in a repository,
run its development command, jump to a compiler error, share that error with
an agent, and stop the run. Keep standard CLI commands as the source of truth
so the workflow also works from a terminal.

Use the [extension framework](AGENTRANCE_IDE_EXTENSIONS.md) project and task
contributions. This is a separate example from
[Windows .NET](AGENTRANCE_IDE_DOTNET_EXTENSION.md). Both Tauri and a
modern .NET 10 prototype can exercise those interfaces on Linux. Native
.NET Framework 4.7.2 debugger validation remains a Windows milestone.

## Workspace and app detection

- Use versioned `cargo metadata` output to discover workspace members,
  manifests, and targets. Match Tauri configuration files to their Rust
  crates and frontend packages. Support both a single app and a monorepo
  whose JavaScript workspace and Cargo workspace have different boundaries.
- Let the user choose the app explicitly when several are present. Show the
  app label, config path, and dev URL when available. In this repository,
  Agentrance and Agentrance IDE are separate runnable targets with their
  own app identities and development commands.
- Anchor task identity to the workspace and selected app. Changing the
  focused app must preserve existing tasks and their output. Let projects
  override command discovery when package scripts or config paths are
  nonstandard. Keep the filesystem view available even if detection is
  incomplete.

[Cargo metadata](https://doc.rust-lang.org/stable/cargo/commands/cargo-metadata.html)
· [Tauri configuration files](https://v2.tauri.app/develop/configuration-files/)

## Run, check, and build

| Action | First increment |
| --- | --- |
| Run Dev | Invoke the selected app's existing Tauri dev command from its expected directory. Let Tauri run the frontend hook and manage reloads. |
| Restart or Stop | Operate on that development run and its managed children. Show whether the task is starting, running, stopping, or exited. Keep its output inspectable. |
| Check or Test | Offer per-app and workspace Rust tasks and discovered frontend scripts. A project can define its own arguments and feature flags. |
| Build | Use the project's normal build command. Surface the output location and failures. Signing, publishing, and installing builds can remain separate actions. |

Use the IDE task host for lifecycle and output. Preserve the terminal's
interactive shell as a separate tool. Capture Cargo JSON compiler messages
from compatible check and build tasks, and convert source spans, severity,
and related locations into Problems entries that open the editor at the
right line. Preserve plain output for frontend scripts and Tauri commands
that mix logs from multiple tools. Reuse the project's normal dev command
even if that command does not produce structured diagnostics.

[Tauri CLI](https://v2.tauri.app/reference/cli/)
· [Cargo diagnostic messages](https://doc.rust-lang.org/cargo/reference/external-tools.html)

## Agent workflow

Use a shared IDE action to attach selected diagnostics or an excerpt of task
output to the active conversation. Include the workspace, app, task, and
source location where available. Let the user review what will be sent.
Multiple conversations, history, and reviewer workflows belong to the IDE
core. The Tauri extension supplies task context that those features can use.

## Acceptance and follow-up

On Linux, open the Agentrance monorepo and verify that both apps are offered.
Select one, run it in Development, edit a file, and see the expected reload.
Trigger a compiler error in a disposable checkout, jump to the source from
Problems, and attach the diagnostic to a reviewer chat. Stop the run and
check that its managed processes exit and its dev port is released. Verify
that the existing Stable app and its data remain available during the test.

Later, consider a read-only app details view showing the selected config,
identifier, dev URL, capability files, and frontend hooks. Evaluate WebView
inspection, Rust language services via rust-analyzer, and Rust debugging
through a compatible adapter as distinct follow-ups. Verify native behavior
and cleanup on other platforms as those environments become available.

## Lifecycle acceptance matrix

| Operation | Required result |
|---|---|
| Hide task output or move its view | Preserve task and process state |
| Stop or Restart | Affect only the selected app run and its managed descendants |
| Switch focused app | Preserve existing task identity and output |
| Close project | Cancel pending work; stop or explicitly detach owned processes |
| IDE exit | Stop owned runs or confirm an explicit detach policy before exit |
| Compiler diagnostic | Open the exact source line and attach only reviewed context to a chat |

Attach action review must show the workspace, app, task, source location and
selected excerpt. No task or diagnostic is sent to an agent merely by clicking
a source link or moving a view.
