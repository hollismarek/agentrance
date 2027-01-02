# Verification log

Read the latest relevant entry before rerunning a check. Compare its scope with
the changes under review. Record any new results here with the exact command,
the commit and working-tree scope, the result, and anything left unverified.

## 2026-12-30 · IDE prompt spellcheck

Linux, working tree based on `c84c9aa`. The checks covered the shared
WebKitGTK dictionary setup wired into both apps and the Chat and Compare
textarea changes. The automated checks did not exercise native spelling
underlines or dictionary availability. The user subsequently confirmed that
spellcheck works in both desktop apps on their machine. Individual prompt
fields and other platforms were not separately reported.

| Command | Result |
| --- | --- |
| `cargo check --offline -p agent-desk -p agentrance-ide` | Passed for both apps |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | Passed with 0 errors and 0 warnings |
| `rustfmt --edition 2021 --check crates/agentrance-desktop/src/lib.rs` | Passed |
| `git diff --check` | Passed |

## 2026-12-30 · Review of IDE prompt spellcheck

Linux, same working tree based on `c84c9aa`. No full test suite was rerun
because the recorded spellcheck checks cover the current files. Additional
targeted probes only:

| Command | Result |
| --- | --- |
| `git diff --check` | Passed |
| Svelte compiler probe for `<textarea spellcheck={true} autocorrect="off">` | Emitted `spellcheck=true` attribute assignment |
| WebKitGTK 2.54.5 GI probe of `set_spell_checking_enabled` and `set_spell_checking_languages` | API accepted the filtered locale list; no Enchant dictionaries are installed on this host, so native underlines and suggestions remain unverified |

Copilot reported these additional results for the spellcheck review. Exact
command flags were not supplied unless shown.

| Check | Reported result |
| --- | --- |
| Clippy on `agentrance-desktop` | No warnings |
| `cargo test -p agentrance-desktop` | 1 passed |
| `git diff --check` | Passed |
| `enchant-lsmod-2 -list-dicts` | Reviewer environment printed a missing `libhspell.so.0` warning and showed no dictionaries |

## Shared desktop notifications · before the spellcheck changes

Linux, working tree based on `c84c9aa`. This covered shared notification
delivery and IDE click routing. Native notification delivery and click-through
were not tested.

| Command | Result |
| --- | --- |
| `cargo check --locked --offline -p agentrance-ide -p agent-desk` | Passed for both apps |
| `cargo test --locked --offline -p agentrance-desktop --lib` | 1 Linux notification routing test passed |
| `npm run build --workspace agentrance-ide` | Passed with 0 Svelte errors or warnings and a Vite large-chunk warning |
| `git diff --check` | Passed |


Copilot also reported 10 passing IDE Rust tests and 35 passing standalone
Agentrance Rust tests in its notification review. These results predate the
spellcheck change. Exact command flags were not supplied.

## IDE chat attachments and clipboard paste

Linux, working tree based on `c84c9aa` with the shared attachment encoder,
shared frontend file reader, and IDE chat attachment changes. The fake ACP
provider verified the text document and image blocks sent to it, plus
rejection of an unsupported PDF before dispatch. Native file picker,
clipboard transfer, and live provider behavior were not exercised.

| Command | Result |
| --- | --- |
| `npm install --offline --ignore-scripts` | Resolved and linked the shared workspace package |
| `cargo test --offline -p agentrance-acp --lib attachments::tests` | Two shared attachment tests passed |
| `cargo test --locked --offline -p agentrance-ide project_chat_streams_and_waits_for_a_permission_decision` | Passed with the attachment cases above |
| `cargo check --locked --offline -p agent-desk` | Passed |
| `npm run build --workspace agentrance-ide` | Initial Svelte check flagged clipboard item iteration, a shadowed transcript reference, and an input binding warning. These were corrected before the next build. |
| `npm run build --workspace agentrance-ide` | Rerun passed with 0 Svelte errors or warnings and a Vite large-chunk warning |
| `npm run build --workspace agent-desk` | Passed with a Vite large-chunk warning |
| `git diff --check` | Passed |
| `git diff --no-index --check /dev/null <new-file>` | No whitespace issues reported for the new attachment sources and verification log |

## 2026-12-30 · Review of IDE chat attachments

Linux, same working tree based on `c84c9aa`. Reused the recorded build and
fake-provider results above. Additional targeted checks only; the native file
picker, clipboard paste, and live providers were not exercised.

| Command | Result |
| --- | --- |
| `cargo test --locked --offline -p agentrance-acp --lib attachments` | 2 passed |
| `cargo test --locked --offline -p agentrance-ide` | 10 passed, including the attachment cases in the fake-provider test |
| `git diff --check` | Passed |

## IDE chat and project search

Linux, working tree based on `c84c9aa` with the IDE search command, sidebar,
transcript find controls, and Monaco and terminal result navigation. The
project search test covers literal matching, multiple hits on a line, UTF-16
editor coordinates, open-buffer exclusions, binary files, dependency folders,
and symlinks. Native dock focus, highlight rendering, and xterm scrolling were
not exercised.

| Command | Result |
| --- | --- |
| `cargo test --offline -p agentrance-ide search::tests` | Passed the initial search test |
| `cargo test --locked --offline -p agentrance-ide search::tests` | Passed after project-root validation changes |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | Initial run flagged missing DOM iterable types; rerun passed with 0 errors and 0 warnings |
| `npm run build --workspace agentrance-ide` | Passed; Vite reported a large-chunk warning |
| `node --input-type=module` with assertions against `apps/agentrance-ide/src/search.ts` | Passed literal escaping, case-insensitive matches, UTF-16 offsets, and preview text checks |
| `git diff --check` | Passed |

## 2026-12-30 · Review of IDE chat and project search

Linux, same working tree based on `c84c9aa`. Reused the recorded search test,
build, and helper assertions above. Targeted rechecks only; native dock focus,
Monaco highlighting, and xterm scrolling were not exercised.

| Command | Result |
| --- | --- |
| `cargo test --locked --offline -p agentrance-ide search::tests` | 1 passed |
| `npx svelte-check --threshold warning` in `apps/agentrance-ide` | 0 errors and 0 warnings |
| `git diff --check` | Passed |
| `node --input-type=module -e "import assert from 'node:assert/strict'; import { literalMatches, matchPreview } from './apps/agentrance-ide/src/search.ts'; assert.deepEqual([...literalMatches('a.b [x]', '[X]')].map(m => [m.index, m[0]]), [[4, '[x]']]); assert.deepEqual([...literalMatches('Needle needle', 'needle')].map(m => m.index), [0, 7]); const text = '😀 Needle'; const m = [...literalMatches(text, 'needle')][0]; assert.equal(m.index, 3); assert.equal(m[0].length, 6); assert.equal(matchPreview(text, m.index), '😀 Needle'); assert.equal(matchPreview('x'.repeat(100) + 'Needle', 100), '…' + 'x'.repeat(48) + 'Needle');"` | Passed literal escaping, case-insensitive matches, UTF-16 offsets, and preview ellipsis checks |

## 2026-12-30 · Review of search sidebar tab buttons

Linux, working tree based on `c84c9aa`. The preceding search build and test
entries predate the sidebar tab markup, key handling, and styles. Only a
targeted Svelte check and whitespace check were rerun; sidebar focus, keyboard
navigation, and visual rendering in the running app were not exercised.

| Command | Result |
| --- | --- |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings |
| `git diff --check` | Passed |

## Search sidebar focus follow-up

Working tree based on `c84c9aa` with Copilot's sidebar tabs and the subsequent
focus changes in `App.svelte`. Gemini reported that
`npm exec --workspace agentrance-ide -- vite build` passed for Copilot's
sidebar changes before this follow-up, with the existing large-chunk warning.

| Command | Result |
| --- | --- |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings after the focus changes |
| `git diff --check` | Passed |

Native keyboard focus and narrow-window behavior remain unverified.

## IDE file previews and raw text fallback

Linux working tree based on `c84c9aa`, with read-only raster/PDF views,
SVG Source/Preview, and raw text fallback. Native desktop rendering and
interaction were not exercised.

| Command | Result |
| --- | --- |
| `npm view pdfjs-dist version --fetch-retries=0` | Default sandbox registry lookup failed. The approved install fetched PDF.js 6.5.438. |
| `npm install --workspace agentrance-ide pdfjs-dist --ignore-scripts --fetch-retries=1 --cache /tmp/agentrance-viewer-npm-cache` | Passed |
| `cargo check -p agentrance-ide --offline`, then `cargo fetch` | Offline check initially lacked TIFF dependencies. Approved fetch resolved and downloaded them. |
| `cargo test --locked --offline -p agentrance-ide file_preview::tests` | Initial RGB ICO fixture was rejected by the decoder. After switching the fixture to RGBA, both tests passed, covering JPEG, BMP, PNG, TIFF, ICO, GIF, WebP, SVG source, raw fallback, and PDF classification. |
| `cargo test --locked --offline -p agentrance-ide file::tests` | 4 passed, including editing text beyond the former 4 MiB limit |
| `npm run build --workspace agentrance-ide` | Passed with zero Svelte errors or warnings and Vite large-chunk warnings |
| `node --input-type=module` with an in-memory two-page PDF fixture | PDF.js rendered the expected red and blue pixels on the two pages. Confirmed production output contains the worker, a bundled font, and a CMap. |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings |
| `npm audit --json --cache /tmp/agentrance-viewer-npm-cache` | Reported advisories in the existing Monaco/DOMPurify dependency chain. No PDF.js advisory was reported. |
| `rustfmt --edition 2021 --check apps/agentrance-ide/src-tauri/src/file_preview.rs` and `git diff --check` | Passed |

## IDE image zoom

Linux working tree based on `c84c9aa` plus image previews and the zoom
controls in `ImagePreview.svelte`. Raster and SVG use the same viewer.
Native resize, slider interaction, and scrolling were not exercised.

| Command | Result |
| --- | --- |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | Initial check flagged the image load handler event type. Rerun after narrowing it to HTMLImageElement passed with 0 errors and 0 warnings. |
| `git diff --check` | Passed |

## Explorer move file to Trash

Linux working tree based on `c84c9aa` with the Explorer file action, native
confirmation, system Trash integration, and open-tab and search-result cleanup.
No real files were moved to Trash during verification. The native confirmation,
focus, and operating-system Trash integration remain unverified interactively.

| Command | Result |
| --- | --- |
| `cargo fetch` | Downloaded the cross-platform Trash library and resolved the lockfile |
| `cargo test --locked --offline -p agentrance-ide file::tests` | 5 passed, including regular-file validation and rejection of directories, traversal, and symlinks |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings after the Explorer and search cleanup changes |
| `git diff --check` | Passed |

## Explorer name truncation and trash button placement

Linux working tree based on `c84c9aa`, including one-line Explorer labels,
full-name tooltips, and the trash button moved to the left of file labels.

| Command | Result |
| --- | --- |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings |
| `git diff --check` | Passed |

Native tooltip display and resizing were not exercised.

## Review of file previews, image zoom, Trash, and Explorer labels

Gemini reported a passing `npm exec --workspace agentrance-ide -- vite build`
for the working tree based on `c84c9aa` after the Explorer truncation and trash
button placement changes. The build took 32.28 seconds and reported the
existing large-chunk warnings for PDF preview and Monaco. Gemini confirmed
the zoom and Explorer styles were present in the output.

Codex and OpenCode reused the recorded checks and reported no additional test
runs. Large-file memory use, camera orientation, SVG zoom, live Explorer
focus, and native Trash behavior were not verified by the review build.

## IDE chat response status and composer icons

Linux working tree based on `c84c9aa`, with a live response status and
accessible Send and Stop Response icons in `AgentChat.svelte`. Live provider
responses and desktop accessibility announcements were not exercised.

| Command | Result |
| --- | --- |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings |
| `git diff --check` | Passed |

## 2026-12-31 · IDE taskbar approval badge and navigation history

Linux working tree based on `c84c9aa` with shared desktop badge code and
IDE Back/Forward history for documents, chats, Terminal, and search jumps.
Native taskbar or dock rendering, shortcut focus, cursor restoration, and
live terminal navigation were not exercised.

| Command | Result |
| --- | --- |
| `cargo check --locked --offline -p agent-desk -p agentrance-ide` | Both apps compiled with the shared badge command |
| `node --input-type=module` with assertions against `apps/agentrance-ide/src/navigationHistory.ts` | Passed same-file jump and cursor snapshot, duplicate suppression, closed-view skipping, forward-branch replacement, and 100-entry limit checks |
| `npm run build --workspace agentrance-ide` | Passed with existing Vite large-chunk warnings |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings after the final shortcut and terminal-start changes |
| `git diff --check` | Passed |
| `rustfmt --edition 2021 --check crates/agentrance-desktop/src/lib.rs` | Passed |

## IDE in-file jumps and tab scroll restoration

Linux working tree based on `c84c9aa`, with mouse and page-key locations,
Monaco viewport restoration, and chat scroll restoration. The native click,
keyboard, and scroll interactions were not exercised.

| Command | Result |
| --- | --- |
| `node --input-type=module` with assertions against `apps/agentrance-ide/src/navigationHistory.ts` | Passed same-file Back/Forward, viewport snapshot, and duplicate suppression when only scroll changed |
| `npm exec --workspace agentrance-ide -- svelte-check --tsconfig ./tsconfig.json` | 0 errors and 0 warnings |
| `git diff --check` | Passed |
