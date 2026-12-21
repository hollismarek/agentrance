# Windows .NET Extension

The Windows .NET extension should support a day-to-day Visual Studio
workflow on Windows. Its acceptance case is a real solution with
**.NET Framework 4.7.2** C# and VB.NET projects. A **.NET 8** SDK-style project
is a second target. Upgrading that project to .NET 10 is separate work.

Use the [extension framework](AGENTRANCE_IDE_EXTENSIONS.md) project, task, and
debug contributions. The extension can start as a first-party worker without
waiting for a public SDK or marketplace.

## Solution Explorer

- Open a solution or a standalone `.csproj` or `.vbproj`. Respect the selected
  configuration and platform, including solution-to-project mappings.
- Ask MSBuild for evaluated items and metadata. Use `Compile`, `Content`,
  `None`, `EmbeddedResource`, and references to build the project view.
  Respect conditional inclusion, SDK defaults, `Link`, `DependentUpon`, and
  `Visible` where applicable. Keep the physical folder view available for
  files outside project membership. [MSBuild evaluation](https://learn.microsoft.com/en-us/visualstudio/msbuild/evaluate-items-and-properties)
  · [Project items](https://learn.microsoft.com/en-us/visualstudio/msbuild/common-msbuild-project-items)
- Refresh when solution, project, or imported build metadata changes.
  Start with read-only project membership. Linked files keep their logical
  solution path and resolve to their actual source path subject to host
  file-access rules.

## Build and run

Discover the workstation's MSBuild, .NET SDKs, .NET Framework 4.7.2 targeting
pack, and any additional workloads used by the solution. Use the toolset and
restore flow that the solution expects. Expose the startup project,
configuration, and platform in the IDE. Send build output and diagnostics to
the IDE so warnings and errors can open the corresponding source file.
Verify what can build with Visual Studio Build Tools and identify any project
that needs additional components. [Microsoft targeting-pack guide](https://learn.microsoft.com/en-us/dotnet/framework/install/guide-for-developers)

## Debugger feasibility check

Run this early, even if the first shipped feature is Solution Explorer.
Verify a backend on native Windows that can launch or attach to a
**Framework 4.7.2** process, bind a source breakpoint, step, and inspect locals
in both C# and VB.NET. Record the symbol formats and x86/x64 configurations
the work projects need. Include their actual host types, such as a desktop
executable, service, or IIS-hosted process, where applicable.

For .NET 8, evaluate a CoreCLR DAP adapter such as NetCoreDbg. Evaluate
Framework debugging separately. Before depending on any debugger, verify
whether its distribution and use permit integration with Agentrance. If no
existing adapter fits, scope a Framework-specific DAP bridge over
`ICorDebug` and estimate that work separately. [NetCoreDbg](https://github.com/Samsung/netcoredbg)
· [ICorDebug](https://learn.microsoft.com/en-us/dotnet/core/unmanaged-api/debugging/icordebug/icordebug-interface)

## Acceptance and follow-up

A first useful release opens a representative mixed-language solution,
shows the same project membership as MSBuild, restores and builds the
selected configuration, and hits a source breakpoint under the IDE. Include
a started executable and an attached process if both are part of the work
workflow. Verify that terminating a launched target and detaching from an
existing process have the expected effects.

Next, validate language services independently for C# and VB, including
completion, diagnostics, and Go to Definition in evaluated project context.
Prioritize test discovery and debugging, designers, IIS Express, and
project-file editing according to what the user needs to leave Visual Studio.
Keep native Windows acceptance pending until a machine is available.

## Native acceptance matrix

| Area | Linux prototype | Native Windows acceptance |
|---|---|---|
| Project tree | Evaluate SDK-style C# and VB membership with `dotnet`/MSBuild | Same membership against a real mixed-language solution |
| Restore/build | Build portable SDK-style projects | Restore and build selected configuration and platform |
| Debug | Feasibility only if a compatible adapter exists | Framework 4.7.2 launch/attach, breakpoints and locals |
| Processes | Verify worker crash/restart and task cancellation | Verify target Stop and detach behavior |
| Data | Separate fake-worker fixtures | Real solution, tools, credentials and native output |

The result must distinguish **build passed**, **native UI verified**,
**native process behavior verified**, and **not available on this machine**.
