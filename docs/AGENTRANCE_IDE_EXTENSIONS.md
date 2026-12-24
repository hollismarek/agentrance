# Agentrance IDE Extension Framework

Agentrance IDE should let an extension teach the workspace about a project type,
its tools, and its debugger. The IDE still owns the Explorer, editor, menus,
tasks, and debug controls. Start with a first-party, out-of-process worker
and use a local .NET 10 prototype to exercise the project and task interfaces
on Linux. The [Tauri and Rust extension](AGENTRANCE_IDE_TAURI_EXTENSION.md)
can validate the same interfaces against Agentrance's own monorepo.
[Windows .NET](AGENTRANCE_IDE_DOTNET_EXTENSION.md) extends the .NET workflow
to legacy solutions and Framework debugging when Windows validation is available.

This is a proposed implementation plan. The current IDE can open a folder,
edit files, run a project-rooted terminal, and host an ACP chat. The extension
framework builds on those workflows. Standalone Agentrance is outside its
scope.

## What an extension can contribute

| Contribution | Extension provides | IDE provides |
|---|---|---|
| Project model | Project detection, a typed tree of solutions/items, and updates when project metadata changes | Explorer presentation, navigation, document identity, and a filesystem view |
| Tasks | Build, restore, test, or run descriptors with their project and configuration, plus normalized diagnostics where supported | Run controls, task lifecycle, output view, and links from diagnostics to files |
| Debugging | Adapter discovery, launch and attach configurations, and adapter-specific settings | A common debug client, breakpoints, stepping, call stack, variables, and session views |
| Commands | Command IDs, labels, and optional menu or toolbar placements | Native controls, enablement, and routing to the worker for the active workspace |
| Language tools, later | Language-server launch information and supported project/language combinations | Editor integration for completion, navigation, and diagnostics |

A manifest declares the extension ID and version, compatible host API versions,
supported platforms, activation criteria, and contribution types. Keep these
declarative so opening a folder can identify relevant extensions without starting
every extension. Start with native IDE panels and actions. Add custom extension
views only when a feature needs a UI the built-in contribution types cannot
express.

## First-pass extension registration

Users register a local extension by selecting its manifest in Settings. The
manifest identifies the worker executable and arguments, supported platforms,
activation rules, host API compatibility, and declared contributions. The IDE
shows the extension and its capabilities before enabling it. Enable currently permits the explicit worker test. Workspace trust and automatic
activation are planned.

The manifest can advertise an alternate Explorer tree, build tasks, debugger
support, and commands with menu or toolbar placements. The planned host will publish
controls only for contribution types it supports and for workspaces where the
extension is active. Commands use extension-scoped IDs and host-rendered
controls. The planned first worker will exercise the tree, a build task, and a
**Refresh Project Tree** command. Debugger declarations can be recognized
before the host adds debugger launch and attach.

The registration UI keeps the original manifest path and starts extensions
disabled. Reload re-reads the manifest and disables the entry so changes can
be reviewed. Remove unregisters the manifest and leaves the local files in
place.

With a project open, **Test Worker…** asks before launching an enabled
extension in the current project directory. The probe sends one JSON-RPC 2.0
`initialize` request over stdin, terminated by a newline. The parameters
are `hostApiMajor` (currently 1), `projectRoot`, and the declared capability
kinds. The worker must reply on stdout with the same request ID and a result
containing `hostApiMajor` and a subset of `explorer`, `build`, `debugger`, and
`command` that it supports. The probe accepts one response line up to 64 KiB
and stops the direct worker process on completion, timeout, or cancellation.
On Unix, cleanup also signals the worker’s process group. Windows descendant
cleanup remains pending. It discards stderr. The probe does not invoke contribution methods.

A minimal pilot manifest looks like this:

```json
{
  "schemaVersion": 1,
  "hostApiMajor": 1,
  "id": "agentrance.cargo",
  "name": "Cargo Workspace",
  "version": "0.1.0",
  "executable": "./target/debug/cargo-worker",
  "args": [],
  "platforms": ["linux"],
  "activationFiles": ["Cargo.toml"],
  "contributions": [
    { "kind": "explorer", "label": "Cargo Workspace" },
    { "kind": "build", "label": "Cargo Check" },
    { "kind": "command", "id": "refresh-tree", "label": "Refresh Project Tree", "placement": "menu" }
  ]
}
```

The worker host resolves relative executable paths from the manifest’s
directory.

## Process and protocol

The Tauri backend owns an extension host that starts a registered worker on
demand. Svelte talks to the host through narrow commands and events using the
same desktop boundary as the rest of the IDE. Extension code runs in a
separate process, so an extension can use its own runtime and the host can
contain a crash and restart the worker. Start with a bundled first-party
worker or a developer-configured executable. A marketplace and third-party
installation can wait until the protocol works against a real project.

Use versioned request/response messages and notifications over stdio for the
host protocol. Reserve stdout for framed protocol messages and stderr for
logs. Negotiate the API version and supported capabilities at startup. Carry
request IDs, cancellation, and structured errors from the first milestone.
Use DAP for debugger traffic and LSP where a language server is available.
Keep both behind the host so they can evolve independently from the extension
protocol. [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/overview.html)

The first protocol must define:

- manifest and host API semantic versions, plus a negotiated capability set;
- request IDs, monotonic event sequence numbers and delivery ordering;
- cancellation requests and acknowledgements;
- structured error codes, human-readable diagnostics and retryability;
- maximum message and stream payload sizes;
- worker stdout framing and invalid-message handling;
- stale-result rules using project ID and revision tags;
- response behavior after project close, worker crash and host restart.

The host rejects unknown capabilities rather than silently treating a missing
field as success. It may discard stale notifications but must report a terminal
worker failure or an invalid protocol state to the affected project UI.

One possible sequence for the first extension:

1. The user selects a folder. The host finds a supported solution or project
   and activates the Windows .NET worker with a project ID and folder path.
2. The worker returns the evaluated solution tree for the selected build
   configuration. Explorer displays it alongside the physical folder view.
3. **Build** resolves an extension task for that project and configuration.
   The IDE streams output and opens source locations from diagnostics.
4. **Debug** resolves a launch or attach configuration. The host starts the
   configured adapter, and the IDE interacts with it through DAP.
5. Switching the focused project updates available commands. Existing tasks
   and debug sessions keep the project and configuration they started with.

## State, trust, and failure handling

- **Identity.** Key project contributions by extension and project ID. Use
  stable tree item IDs and revision-tagged results. Ignore stale responses
  after a project changes. A file opened from the solution tree must resolve
  to its existing editor document if that same path is open from the file view.
- **Lifetime.** Keep workers, tasks, and debug sessions independent of dock
  placement. Define stop versus detach for each debug session. Cancel pending
  work when a project closes, and stop or explicitly detach owned processes
  when the extension is disabled or the IDE exits.
- **Trust.** An ordinary local worker runs with the user's OS permissions.
  Process isolation helps with failures and does not provide a filesystem
  sandbox. Enable only approved workers, and require a trusted project before a
  worker evaluates project configuration or runs its tools. Keep extension
  actions separate from ACP approvals.
- **Capabilities.** A worker manifest lists discovery, file read, file write,
  process execution, diagnostic, task and debug capabilities separately.
  The IDE asks for consent at activation or before a consequential grant.
  Granting project-tree membership never grants read or write access.
- **File boundaries.** Treat an extension's source locations as requests to
  open files through the IDE's normal file access checks. Linked project files
  outside the workspace require explicit user authorization. A tree item
  by itself must never grant read or write access.
- **Recovery.** A missing tool, version mismatch, or crashed worker should
  leave Explorer and Monaco usable. Show the failed contribution and its
  diagnostic output, and offer a retry. Store extension settings separately
  from workspace layout and version them independently.

## First milestones

1. **Host and project tree.** Define a minimal manifest and the versioned
   worker protocol. Exercise activation, cancellation, stale results, and
   crashes with a fake worker. Then use a small Rust console worker on Linux
   to contribute a Cargo workspace tree using `cargo metadata`. Add Tauri app
   entries where present and retain the regular Files view in Explorer.
2. **Tasks.** Add structured task discovery, invocation, output, diagnostics,
   and cancellation. Exercise a Cargo check or build through the pilot worker.
   Build the .NET worker on Windows and verify it with a real C# and VB.NET
   solution and its required tooling.
3. **Debugging.** Run the .NET Framework debugger feasibility check early.
   Add a small DAP client and native debugger views only after a compatible
   backend can launch or attach to a representative project.
4. **Broaden the API from evidence.** Use the first extension and another
   project type to identify what is reusable. Add public packaging, signing,
   extension management, and any new contribution types after the core
   interfaces and trust model have been exercised.

At every milestone, verify fake-worker success, cancellation, stale responses,
invalid protocol messages, worker crash and restart. Keep native Windows and
Linux behavior in separate pass/fail records.

Use fake workers and protocol fixtures on every development platform.
Validate Windows tool discovery, builds, debugging, and process cleanup in
native Windows tests when a machine is available.
