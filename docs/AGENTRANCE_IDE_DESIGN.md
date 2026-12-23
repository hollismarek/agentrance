# Agentrance IDE — Design Guidelines

## 1. Purpose and scope

Agentrance IDE is a compact, native-feeling, configurable development workspace in which humans and AI agents are first-class participants. It is neither a chatbot with an editor attached nor an editor with a chatbot relegated to a sidebar.

This guide governs the Svelte/TypeScript frontend and Tauri desktop shell in `apps/agentrance-ide`. It supplements [AGENTRANCE_IDE.md](AGENTRANCE_IDE.md), not replaces its functional requirements. Standalone Agentrance is out of scope; preserve its behavior, storage and application identity.

Treat this guide as the default for new UI work and reviews. Requirements describe intended behavior, not claims of current implementation. Proposed numerical defaults may be refined with user approval. Do not expand a feature's scope merely to implement future capabilities listed here.

Use the document status labels in [AGENTRANCE_IDE.md](AGENTRANCE_IDE.md):
**Normative** behavior must be implemented or explicitly deferred;
**Current** behavior is present; **Proposed** defaults remain configurable;
and **Future** capabilities are not acceptance gates.

## Terms

- **Project**: the selected project root and stable project identity.
- **Document**: file model and its state, independently of presentation.
- **View**: layout-owned presentation and view state.
- **Component**: a document, terminal, agent, task, or tool item in the workspace.
- **Dock region**: a layout-owned left, right, bottom, or main region.

Presentation state must not store operational state. Components keep document,
terminal, and agent state; the layout manager stores placement and visibility.

## 2. Design principles

- Desktop IDE, not a website: prioritize information density, predictable commands and efficient keyboard/mouse workflows.
- Unused space belongs to the user's work, not application controls.
- Prefer flat surfaces, thin separators, compact typography and restrained accents over cards, shadows, oversized headings and pill-shaped controls.
- Menus provide discoverability; toolbars provide efficiency.
- Agent conversations are first-class workspace components and may occupy any dock or main document area.
- Keep presentation, layout and operational state separate.
- Consistency and accessibility take precedence over decorative polish.

## 3. Appearance and themes

Provide Settings → Appearance with **System (default)**, **Light**, and **Dark**. Persist the selected preference. System follows the OS appearance, including changes while running. Explicit overrides ignore OS changes until System is selected again.

Apply the resolved theme to the entire application: menus, toolbars, docks, tabs, Monaco, terminal, agent transcripts and composers, dialogs, tooltips, scrollbars and docking previews. Native window chrome should follow platform conventions where supported. Theme changes must not reload documents, discard drafts, reset layouts or interrupt terminal or agent processes.

Use shared semantic CSS tokens rather than hardcoded colors in individual components. Map Monaco and terminal themes to the same resolved appearance. The following palette is a proposed starting point; validate contrast before treating it as final.

Choose content surfaces by component role. Agent conversations use the same
content background as the editor wherever they are docked.

| Semantic role | Dark | Light |
|---|---|---|
| Editor surface | `#181C24` | `#FFFFFF` |
| Tool panel | `#202631` | `#F2F4F7` |
| Toolbar / chrome | `#252C37` | `#E8ECF0` |
| Border | `#343D49` | `#CDD3DA` |
| Primary text | `#D5DCE5` | `#283441` |
| Secondary text | `#909BA9` | `#576474` |
| Selection | `#304451` | `#D5E8EB` |
| Brand accent | `#70C7BB` | `#1F6D67` |

Use teal sparingly for active tabs, focus and selected controls. Define separate semantic tokens for hover, pressed, disabled, focus, warning, error, success and pending approval. Amber denotes pending approval; do not rely on color alone. Use neutral icons for ordinary commands. Preserve the Agentrance IDE application icon and distinct product identity.

## 4. Density and typography

All dimensions below are proposed default logical CSS pixels, not physical device pixels. Respect OS scaling, application zoom and accessibility preferences.

| Element | Default |
|---|---:|
| Standard UI font | 13px |
| Secondary text | 12px |
| Editor font | 14px |
| Standard icon | 16px |
| Toolbar button | 26 × 26px |
| Main toolbar height | 32px |
| In-window menu bar height | 26px |
| Panel header height | 28px |
| File tree row height | 22px |
| Document tab height | 30px |
| Status bar height | 22px |
| Tree indentation per level | 12px |
| Standard control gap | 4px |
| Panel padding | 4–8px |
| Corner radius | 2–4px |
| Panel separator | 1px |

Centralize these values in design tokens. Avoid arbitrary per-component spacing. Persistent chrome should be compact; dialogs, settings and readable agent prose may use more generous spacing. Use system UI fonts and a configurable monospace editor font. Allow text scaling without clipping controls. Splitters may have a larger invisible hit area than their visible line.

## 5. Application shell

Retain native window chrome. Do not repeat the application name as a large heading inside the window. The default arrangement is:

```text
+------------------------------------------------------------+
| Native title bar                                           |
| File Edit View Project Run Agents Tools Help               |
| Global icon toolbar                                        |
+-----------------+------------------------------------------+
| Explorer        | Shared canvas                            |
| (left or right) | Opened views; tabs and splits             |
|                 | for code, chat and terminal             |
+-----------------+------------------------------------------+
| Status bar                                                 |
+------------------------------------------------------------+
```

The Explorer is the only separate dock in the initial workspace. It appears on
the left by default and can move to the right. Code, chat and terminal views
occupy the shared canvas when opened. The startup canvas shows saved
workspaces and **Open Project…**. Users may arrange views as tabs or
create horizontal and vertical splits. Do not reserve a permanent right-hand
chat dock or bottom terminal dock. Keep the workspace useful at narrow widths,
with independently scrollable regions and no overlapping controls.

Expose **Move Explorer Left/Right** through the View menu and an Explorer
contextual action. Changing sides must not disturb canvas contents or project
state.

## 6. Menus and commands

Include a conventional menu bar from the beginning, even while its contents are small. Use native macOS menu conventions (including the application menu); on Windows and Linux use a conventional top-of-window menu bar. Do not duplicate native and in-window menus unnecessarily.

| Menu | Intended responsibilities |
|---|---|
| File | New, open, save, close, recent projects, exit |
| Edit | Undo, redo, clipboard, find, replace |
| View | Panels, appearance, zoom, command palette |
| Project | Add/remove projects, project settings, dependencies |
| Run | Build, run, debug, stop, configurations |
| Agents | New session, compare, history, provider management |
| Tools | Preferences, external tools, integrations |
| Help | Documentation, keyboard shortcuts, about |

These are intended command families, not a requirement to implement every command now. Omit unimplemented commands; disable implemented commands when unavailable in the current context.

Create a centralized command registry with stable IDs, labels, icons, shortcut metadata, enablement and execution handlers. Menus, toolbars, context menus, shortcuts and a future command palette must use the same commands. Resolve the active document, project or session consistently. Respect platform shortcut conventions (Ctrl on Windows/Linux, Cmd on macOS where appropriate), including Save. Do not intercept normal editor, terminal or composer input unnecessarily.

## 7. Icon toolbars and controls

Use one consistent outline icon library; Lucide is the preferred starting choice, subject to dependency review. Do not mix arbitrary emoji, text glyphs and icon families for standard commands.

- Use flat, borderless icon buttons with subtle hover and pressed backgrounds.
- Group related commands with thin vertical separators and small gaps.
- Every icon button needs an accessible name, tooltip, visible keyboard focus and a disabled state when applicable. Include shortcuts in tooltips when available.
- Prefer familiar icons for open folder, save, run, stop, terminal, agents and panel visibility. Keep icon meaning consistent throughout the IDE.
- The Agent Chat toolbar button opens a picker with **New Chat**, chats not
  already shown in the canvas, and access to saved chat history. Selecting an
  existing chat opens it in the canvas. This replaces separate New Chat and
  History actions in the chat view.
- Use global toolbar actions for common commands and compact panel-header actions for local commands. Avoid redundant actions without a functional reason.
- Use text buttons in dialogs, forms, ambiguous actions and consequential confirmations, especially permission decisions. Icon-only is not a universal rule.
- Provide overflow access when the toolbar cannot fit. Never silently hide the only way to invoke a command.

## 8. Explorer, documents and status

The Explorer uses one compact header, with contextual actions such as adding a project or refreshing when implemented. Avoid redundant headings. Use a dense tree with consistent disclosure arrows, file/folder icons, indentation and selection. Support keyboard navigation, context menus, truncation with full-name access and independent scrolling. Preserve project-root identity when multiple projects are present.

Use document tabs rather than a tall path-and-Save header. Tabs show a concise name, file-type icon where useful, dirty indicator and close action. Disambiguate duplicate filenames with project/path context. A compact breadcrumb may show the active file's path. Preserve Monaco models, undo history, cursor and scroll state across layout changes. Prompt before discarding unsaved edits. Save commands must operate on the intended document.

The status bar is a compact home for contextual information such as active project, Git branch, cursor position, encoding, language and agent status when implemented. Avoid large status cards. Do not show invented or unavailable metadata.

## 9. Unified docking model

Use one general-purpose workspace layout model for documents, agents and tools. Each component declares its supported host locations. Agent conversations must support left and right sidebars, bottom or other tool areas, main document groups and, when supported, detached windows. Do not hardcode an agent-only sidebar.

### First user-customizable canvas (Proposed)

- Keep the Explorer on the left by default and allow moving it to the right.
  Restore the selected workspace’s tab placement after the user opens it.
- Keep the existing global toolbar. Opening a file, terminal, or chat adds or
  focuses its view in the shared canvas; none of these views is forced into a
  permanent side or bottom region.
- The Agent Chat toolbar picker offers **New Chat**, chats not already shown,
  and saved chat history. A chat is represented in the canvas like any other
  component. Do not duplicate New Chat or History controls inside the chat view.
- Users can drag a canvas tab to the center of another group to join it, or to
  an edge to create a nested horizontal or vertical split. Show a destination
  preview before committing the drop. Any empty canvas state should make it
  clear how to open a file, terminal, or chat.
- Use Visual Studio-style docking zones: while dragging a tab, show directional
  targets for the group beneath the pointer and a center target to join it.
  An edge target splits that group, not necessarily the whole canvas. Groups
  can be split again in either direction, so a layout can combine left/right
  and top/bottom regions. Preview the resulting region before dropping.
- Provide keyboard-accessible alternatives to drag-and-drop: tab context-menu
  and command actions to move a view to an existing group or create a split to
  the left, right, above, or below. Commands must work without pointer input.
- Hiding or moving a view changes its presentation only. It must not end a
  chat session, stop a terminal, or discard a document. **End Chat** explicitly
  terminates a chat session; closing its tab only hides the view.

The layout manager owns placement, sizing, tab grouping, visibility and persistence. Components own their content and operational state. Use stable component instance IDs; multiple sessions from the same provider must remain independent.

The canvas stores a binary tree of zones and splits. Zones have stable numeric
IDs. Splits store an axis, divider ratio, and two child nodes. Tab membership
and selection are keyed by zone ID. `splitCanvasZone(group, edge, key?)` creates
a sibling zone in the requested direction and can place an existing tab in it.
`moveCanvasItem(key, group)` moves a tab into an existing zone. An emptied
source zone collapses unless it holds tabs awaiting restoration. The View
menu also closes explicitly created empty zones.

`DockSplit` recursively lays out zone shells. The canvas measures those shells
and positions its independently keyed view hosts over them. Use the placement
commands for drop interactions so the view hosts stay mounted. During a tab
drag, directional and center targets appear over the zone under the pointer;
the highlighted region previews the drop. Direct edge and center drops also
use the same commands.

Persist layout data and component state under independent, versioned schemas.
Store dock groups, split positions, and the selected view per workspace when
docking supports them. The current workspace restores the shared tab strip and
Explorer layout.
Restoring a layout must not create a terminal or agent process or imply that a
process survived restart. Restore only:

- view placement, grouping, sizing, visibility and maximization state;
- document text, dirty state, undo history and view state that the component has
  already been permitted to persist;
- transcript, draft and approval metadata that has a persistence policy.

Layouts must also tolerate missing components and unknown future region or
component types without discarding valid parts of the saved layout.

Target capabilities:

| Capability | Requirement |
|---|---|
| Resize | Draggable separators with sensible minimum sizes |
| Collapse | Independently hide and restore dock regions |
| Relocate | Move components between supported regions |
| Tab | Group components in a shared tab strip |
| Split | Horizontal and vertical splits, eventually nested |
| Maximize | Temporarily focus a component and restore prior layout |
| Persist | Restore positions, sizes, groups and visibility |
| Reset | Restore default layout without discarding work |
| Float | Future detached windows and multi-monitor workflows |

Drag tabs onto an existing group to tab them together, or onto edge/split targets to create a new region. Preview the destination before committing. Provide equivalent context-menu or keyboard-accessible commands. Cancelled or invalid drops must leave the layout unchanged.

Moving, hiding, maximizing or re-theming a component must not terminate its process, discard state or imply closing it. Preserve unsaved edits, editor undo history, running terminal processes, agent streaming, transcripts, scroll positions, drafts, attachments and pending permissions. Distinguish closing a view from terminating a session. Explicit close/termination follows the relevant lifecycle and confirmation rules.

This is the target docking lifecycle. The current chat tab close command hides
the view, while **End Chat** terminates the live connection. Preserve these
separate actions as views become movable between groups.

Persist layout independently from process state. Restoring a layout after restart does not imply that a terminal or agent process is still running. Handle missing components and invalid saved layouts safely. A reset affects placement, not project data or history.

No docking library is mandated by this guide. Evaluate Svelte/Tauri compatibility, keyboard accessibility, nested splits, state ownership, persistence, licensing and future multi-window support before selecting one.

### Proposed workspace presets

- Traditional development: Explorer left, editor central, terminal below; agents hidden until needed.
- Agent-assisted development: editor and agent side by side, terminal below.
- Agent-first development: agent in the main workspace with supporting tools and other sessions around it.
- Independent review: implementation agent and independent reviewers arranged in multiple groups, optionally alongside a diff.
- Distraction-free: maximize the active editor or agent conversation.

Presets are optional future conveniences, not constraints on custom layouts.

## 10. Agent and terminal experience

Agent sessions are independent, project-rooted components. Display provider identity, session title and project context. Support optional per-session color accents consistent with standalone Agentrance. Use compact indicators for running, idle, disconnected, failed and waiting-for-approval states. Show provider-reported context usage in a compact meter when available.

Agent conversations must adapt to narrow docks and wide document areas. Keep the composer multiline with compact attachment/send/stop actions and readable transcript typography. Preserve draft and scroll state during docking. Long code blocks and paths must not force the entire dock to overflow.

Render Markdown in agent transcripts from the first chat panel. Support
headings, lists, links, inline code, and fenced code blocks as responses stream.
Treat agent output as untrusted content and keep raw HTML inert.
Use a shared Markdown renderer for agent transcripts and Markdown file previews.
Keep parsing, rendering, and content safety rules in that renderer. The chat
panel owns streaming and transcript layout, while the file preview owns its
document layout and refresh behavior.

Pending permissions require an explicit user decision. Show a visible indicator on the session tab and a global pending-approval indicator even when the session is hidden or obscured. The global indicator should navigate to the relevant request, not approve it. Display the requesting session, action and available permission choices clearly. Never approve because a tab was moved, restored, focused or hidden. Historical requests must not be actionable. Do not obscure consequential choices behind ambiguous icons.

Terminal components are rooted in their selected project and retain process state when moved or hidden. Make the distinction between hiding a terminal and terminating its process clear. Preserve project-root containment and process cleanup requirements from the functional IDE specification.

## 11. Accessibility and platform behavior

- Use semantic controls and accessible names; expose selected, expanded and disabled states.
- Support keyboard navigation, visible focus and non-drag alternatives for docking.
- Target WCAG AA contrast for text and meaningful controls; validate both themes, including selection and focus states. Proposed palette values are not a certification.
- Never communicate dirty state, errors, agent activity or permissions solely through color.
- Respect display scaling, zoom, reduced-motion preferences and native platform shortcuts.
- Test Linux, Windows and macOS native behavior as available. A successful frontend build does not establish native runtime correctness.

## 12. Implementation roadmap

See [AGENTRANCE_IDE_ROADMAP.md](AGENTRANCE_IDE_ROADMAP.md) for the implementation
sequence and [AGENTRANCE_IDE.md](AGENTRANCE_IDE.md) for state ownership and project
scope.

## 13. Implementation and review checklist

For each relevant change, verify:

- [ ] Persistent chrome follows density tokens; no unnecessary headings, oversized controls or padding.
- [ ] Light and dark modes are coherent; System follows live OS changes; manual overrides persist.
- [ ] Icons have accessible names, tooltips, focus states and consistent command behavior.
- [ ] Menus expose implemented commands and shortcuts; enablement reflects the active context.
- [ ] Explorer and document tabs remain usable at narrow sizes and with long names.
- [ ] Layout changes preserve unsaved documents, active processes, drafts, attachments and pending approvals.
- [ ] Hidden agent sessions with pending approvals remain discoverable globally; approval is explicit.
- [ ] Layout restore/reset does not discard user work or silently restart processes.
- [ ] Keyboard navigation, scaling and contrast are checked in both themes.
- [ ] Relevant frontend/Rust tests pass; native verification and untested platforms are reported separately.
- [ ] Standalone Agentrance behavior and data isolation remain intact.
- [ ] Project/document/terminal/agent identity remains stable across layout changes.
- [ ] Hide, move, maximize, restore and theme changes do not terminate processes or discard work.
- [ ] Each close, stop, terminate and detach command affects only the item named by its confirmation or UI context.

For independent UI review, provide the change intent, exact diff, this guide, AGENTRANCE_IDE.md, screenshots of affected states in both themes where applicable, and checks already run. Reviewers should report deviations and regressions with file/line references, reproduction steps and impact, without modifying the working tree unless asked.

## 14. Open design decisions

The palette and density measurements are initial defaults, not measured final values. Lucide is preferred but not a binding dependency decision. Docking library selection, exact shortcut assignments beyond established platform conventions, detached-window mechanics and detailed preset layouts remain to be evaluated. Do not treat illustrative future commands or panels as implemented functionality.
