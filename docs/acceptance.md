# Acceptance

Part of the [architecture](architecture.md). What version 1.0 has to meet is in [SRS.md](../SRS.md#7-acceptance). This page says what of it holds, and where each requirement is tested.

<!-- status -->
For version 0.13.1:

| | Criterion | macOS | Windows | Linux |
| --- | --- | --- | --- | --- |
| 1 | Every **M** requirement has a test that passes | holds | holds | holds |
| 2 | At least 95 of 100 extensions work | open: not tried with 0.13.1 | open: not tried with 0.13.1 | open: not tried with 0.13.1 |
| 3 | Each agent profile is installed, signed in, prompted, and its edit approved, reviewed and accepted | open: not tried with 0.13.1, only with 0.1.0 | open: not tried | open: not tried |
| 4 | Two lanes of different agents exchange a message | open: not tried with 0.13.1, only with 0.1.0 | open: not tried | open: not tried |
| 5 | The performance targets are met | open: not tried with 0.13.1, only with 0.1.0 | open: not tried | open: not tried |
<!-- /status -->

A result counts only for the version that it was made with. Runs in the app, with agents and on the reference hardware cannot be repeated by a test, so they are written down in `scripts/acceptance/results.json`.

## How to find out

| Criterion | How |
| --- | --- |
| 1 | `npm test` fails if an **M** requirement has no test. `.github/workflows/check.yml` runs `npm test` once, on Windows, and the other tests on each system, but for `npm run features` and `npm run access`, which you run yourself |
| 2 | `npm run compat`, then `npm run compat -- --docs`. It needs Docker, and counts for all systems |
| 3, 4 | `npm run agents -- --docs` on each system. You sign in to the four agents yourself |
| 5 | `npm run perf -- --times 3 --docs` on each system, on its reference hardware. Leave the computer alone meanwhile |

`npm run accept` says what is open, and `npm run accept -- WB-5` names the tests of a requirement.

## How to release

1. Set the version in `package.json` and `src-tauri/Cargo.toml`. Run `npm install` and `cargo check`, which take it over into the lock files. Read [architecture.md](architecture.md) again, and set it there too.
2. Run `npm run features` and `npm run access`, as GitHub does not. Make the results for that version, as above, on each system. Commit them.
3. Push `main`. If what the app depends on in Rust has changed, wait for the workflow Dependencies, or the release compiles it again and takes minutes longer.
4. Push a tag, as `v1.0.0`. The workflow publishes the release, with the installers and their checksums, and links to this page. It signs the files that the app updates itself from with the repository's secret `TAURI_SIGNING_PRIVATE_KEY`, and lists them in `latest.json` (UPD-1). From 1.0.0 on it refuses while anything is open.

## What tests what

A test names its requirements in its title, as `"… (WB-5)"`, or in Rust in a comment right above `#[test]`. What a program checks in the app is in `scripts/acceptance/runs.json`. Name a requirement only where the test fails if it does not hold. **S** and **C** requirements may be without one.

<!-- matrix -->
### 3.1 Product identity

| | | Tested by |
| --- | --- | --- |
| ID-1 | M | [identity.node.test.ts](../src/identity.node.test.ts) |
| ID-2 | M | [identity.node.test.ts](../src/identity.node.test.ts) |
| ID-3 | S | [twc.rs](../src-tauri/src/bin/twc.rs) |

### 3.2 Workbench

| | | Tested by |
| --- | --- | --- |
| WB-1 | M | `npm run features -- parts`, [titleBar.test.tsx](../src/workbench/layout/titleBar.test.tsx) |
| WB-2 | M | `npm run features -- files` |
| WB-3 | S | [workspaceFile.test.ts](../src/workbench/workspaceFile.test.ts) |
| WB-4 | M | `npm run features -- editor` |
| WB-5 | M | `npm run features -- files` |
| WB-6 | M | `npm run features -- files`, [editorQuickAccess.test.ts](../src/workbench/quickinput/editorQuickAccess.test.ts), [file_index.rs](../src-tauri/src/platform/file_index.rs) |
| WB-7 | M | [searchPatterns.test.ts](../src/workbench/search/searchPatterns.test.ts), [search.rs](../src-tauri/src/platform/search.rs) |
| WB-8 | M | `npm run features -- terminal` |
| WB-9 | M | `npm run features -- git`, [comparison.test.tsx](../src/workbench/editor/comparison.test.tsx), [mergeConflict.node.test.ts](../src/workbench/extensions/host/mergeConflict.node.test.ts), [ScmView.test.tsx](../src/workbench/scm/ScmView.test.tsx), [changedPictures.test.tsx](../src/workbench/scm/changedPictures.test.tsx), [givenFiles.test.ts](../src/workbench/scm/givenFiles.test.ts), [graphModel.test.ts](../src/workbench/scm/graphModel.test.ts), [themes.test.ts](../src/workbench/themes/themes.test.ts), [git.rs](../src-tauri/src/platform/git.rs), [git_graph.rs](../src-tauri/src/platform/git_graph.rs), [git_remote.rs](../src-tauri/src/platform/git_remote.rs) |
| WB-10 | M | `npm run features -- settings`, [modelOptions.test.ts](../src/editor-core/modelOptions.test.ts), [configuration.test.ts](../src/workbench/config/configuration.test.ts) |
| WB-11 | M | `npm run features -- settings`, [closeKeys.test.tsx](../src/workbench/editor/closeKeys.test.tsx), [keybindingsFile.test.ts](../src/workbench/keybindings/keybindingsFile.test.ts) |
| WB-12 | M | `npm run features -- settings`, [configuration.test.ts](../src/workbench/config/configuration.test.ts), [launchConfig.test.ts](../src/workbench/debug/launchConfig.test.ts), [taskConfig.test.ts](../src/workbench/tasks/taskConfig.test.ts) |
| WB-13 | S | [debugSession.test.ts](../src/workbench/debug/debugSession.test.ts) |
| WB-14 | S | [problemMatcher.test.ts](../src/workbench/tasks/problemMatcher.test.ts) |
| WB-15 | S | [merge.test.ts](../src/workbench/import/merge.test.ts), [vscode_import.rs](../src-tauri/src/platform/vscode_import.rs) |
| WB-16 | M | `npm run features -- again`, [session.rs](../src-tauri/src/platform/session.rs), [workspace_windows.rs](../src-tauri/src/workspace_windows.rs) |
| WB-17 | S | `npm run features -- pdf`, [context.test.tsx](../src/workbench/agents/context.test.tsx), [extensionAi.test.ts](../src/workbench/agents/extensionAi.test.ts), [pdfFile.node.test.ts](../src/workbench/pdf/pdfFile.node.test.ts), [pdfPages.test.ts](../src/workbench/pdf/pdfPages.test.ts) |
| WB-18 | S | `npm run features -- video`, [mediaTime.test.ts](../src/base/mediaTime.test.ts), [context.test.tsx](../src/workbench/agents/context.test.tsx), [videoPlayer.test.ts](../src/workbench/video/videoPlayer.test.ts), [webview_server.rs](../src-tauri/src/platform/webview_server.rs) |

### 3.3 Appearance

| | | Tested by |
| --- | --- | --- |
| TH-1 | M | [themeService.test.ts](../src/workbench/themes/themeService.test.ts) |
| TH-2 | M | [themeService.test.ts](../src/workbench/themes/themeService.test.ts), [appearance.rs](../src-tauri/src/appearance.rs) |
| TH-3 | M | [themeService.test.ts](../src/workbench/themes/themeService.test.ts) |
| TH-4 | M | `npm run features -- looks` |
| TH-5 | M | [themes.test.ts](../src/workbench/themes/themes.test.ts) |
| TH-6 | S | [themeService.test.ts](../src/workbench/themes/themeService.test.ts) |
| TH-7 | M | `npm run features -- again`, [themeService.test.ts](../src/workbench/themes/themeService.test.ts), [appearance.rs](../src-tauri/src/appearance.rs) |

### 3.4 Typography

| | | Tested by |
| --- | --- | --- |
| FNT-1 | M | `npm run features -- fonts` |
| FNT-2 | M | `npm run features -- fonts` |
| FNT-3 | M | `npm run features -- fonts`, [editorSettings.test.ts](../src/workbench/editor/editorSettings.test.ts) |
| FNT-4 | M | `npm run features -- fonts` |
| FNT-5 | S | [editorSettings.test.ts](../src/workbench/editor/editorSettings.test.ts) |
| FNT-6 | S | [fontsContribution.test.ts](../src/workbench/fonts/fontsContribution.test.ts) |

### 3.5 Animation

| | | Tested by |
| --- | --- | --- |
| ANI-1 | M | `npm run features -- motion` |
| ANI-2 | S | `npm run features -- motion` |
| ANI-3 | M | `npm run features -- motion`, [agentsModel.test.ts](../src/workbench/agents/agentsModel.test.ts) |
| ANI-4 | M | [motionContribution.test.ts](../src/workbench/motion/motionContribution.test.ts) |
| ANI-5 | M | [motion.test.tsx](../src/workbench/ui/motion.test.tsx) |
| ANI-6 | M | [motion.test.ts](../src/base/motion.test.ts), [motionContribution.test.ts](../src/workbench/motion/motionContribution.test.ts) |
| ANI-7 | M | [motionContribution.test.ts](../src/workbench/motion/motionContribution.test.ts) |
| ANI-8 | S | [motion.test.ts](../src/base/motion.test.ts) |

### 3.6 Splash screen

| | | Tested by |
| --- | --- | --- |
| SPL-1 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-2 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-3 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-4 | S | [splash.test.ts](../src/splash.test.ts) |
| SPL-5 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-6 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-7 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-8 | M | [splash.test.ts](../src/splash.test.ts) |
| SPL-9 | S | [splash.test.ts](../src/splash.test.ts) |

### 3.7 Vim mode

| | | Tested by |
| --- | --- | --- |
| VIM-1 | M | [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-2 | M | [conformance.test.ts](../src/editor-core/vim/conformance.test.ts), [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-3 | M | [conformance.test.ts](../src/editor-core/vim/conformance.test.ts) |
| VIM-4 | M | [conformance.test.ts](../src/editor-core/vim/conformance.test.ts) |
| VIM-5 | M | [conformance.test.ts](../src/editor-core/vim/conformance.test.ts), [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-6 | M | [conformance.test.ts](../src/editor-core/vim/conformance.test.ts), [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-7 | M | [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-8 | M | [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-9 | S | [controller.test.ts](../src/workbench/vim/controller.test.ts) |
| VIM-10 | S | [listKeys.test.tsx](../src/workbench/vim/listKeys.test.tsx) |
| VIM-11 | S | [conflicts.test.ts](../src/workbench/vim/conflicts.test.ts) |
| VIM-12 | C | [surround.test.ts](../src/editor-core/vim/surround.test.ts) |

### 3.8 Agents and ACP

| | | Tested by |
| --- | --- | --- |
| ACP-1 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts), [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ACP-2 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-3 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-4 | S | [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ACP-5 | M | `npm run agents -- profiles`, [catalog.test.ts](../src/agent-host/catalog.test.ts) |
| ACP-6 | M | `npm run agents -- profiles`, [catalog.test.ts](../src/agent-host/catalog.test.ts), [mod.rs](../src-tauri/src/platform/agents/mod.rs), [registry.rs](../src-tauri/src/platform/agents/registry.rs) |
| ACP-7 | M | [catalog.test.ts](../src/agent-host/catalog.test.ts) |
| ACP-8 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-9 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agent_process.rs](../src-tauri/src/platform/agent_process.rs) |
| ACP-10 | M | [catalog.test.ts](../src/agent-host/catalog.test.ts), [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-11 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| ACP-12 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| ACP-13 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| ACP-14 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-15 | S | [agentsModel.test.ts](../src/workbench/agents/agentsModel.test.ts) |
| ACP-16 | S | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| ACP-17 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| ACP-18 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |

### 3.9 Agent Panel

| | | Tested by |
| --- | --- | --- |
| AP-1 | M | [views.test.ts](../src/workbench/views/views.test.ts) |
| AP-2 | M | [session.node.test.ts](../src/agent-host/session.node.test.ts) |
| AP-3 | M | [context.test.tsx](../src/workbench/agents/context.test.tsx) |
| AP-4 | M | `npm run agents -- scripted`, [review.test.tsx](../src/workbench/agents/review/review.test.tsx) |
| AP-5 | S | [review.test.tsx](../src/workbench/agents/review/review.test.tsx) |
| AP-6 | S | [follow.test.ts](../src/workbench/agents/follow.test.ts) |
| AP-7 | S | [session.node.test.ts](../src/agent-host/session.node.test.ts), [worktrees.test.ts](../src/agent-host/worktrees.test.ts) |
| AP-8 | M | [assistText.test.ts](../src/agent-host/assistText.test.ts), [session.node.test.ts](../src/agent-host/session.node.test.ts), [inlineAssist.test.tsx](../src/workbench/agents/assist/inlineAssist.test.tsx) |
| AP-9 | M | [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| AP-10 | S | [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| AP-11 | S | [notify.test.ts](../src/workbench/agents/notify.test.ts) |

### 3.10 Harness

| | | Tested by |
| --- | --- | --- |
| HAR-1 | M | [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-2 | M | [harness.node.test.ts](../src/agent-host/harness.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-3 | M | [harness.node.test.ts](../src/agent-host/harness.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-4 | M | [harness.node.test.ts](../src/agent-host/harness.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-5 | M | [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-6 | M | [queue.node.test.ts](../src/agent-host/queue.node.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| HAR-7 | M | [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-8 | S | `npm run agents -- scripted`, `npm run agents -- lanes`, [laneMessages.node.test.ts](../src/agent-host/laneMessages.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-9 | S | [laneWork.node.test.ts](../src/agent-host/laneWork.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-10 | S | [laneWork.node.test.ts](../src/agent-host/laneWork.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-11 | S | [harness.node.test.ts](../src/agent-host/harness.node.test.ts), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx) |
| HAR-12 | S | [harness.node.test.ts](../src/agent-host/harness.node.test.ts) |

### 3.11 Extension compatibility

| | | Tested by |
| --- | --- | --- |
| EXT-1 | M | [host.node.test.ts](../src/extension-host/node/host.node.test.ts) |
| EXT-2 | M | [extensionsView.test.tsx](../src/workbench/extensions/extensionsView.test.tsx) |
| EXT-3 | M | [registry.rs](../src-tauri/src/platform/extensions/registry.rs) |
| EXT-4 | M | [catalog.test.ts](../src/extension-host/client/catalog.test.ts), [manifest.test.ts](../src/extension-host/manifest/manifest.test.ts) |
| EXT-5 | M | [languages.test.ts](../src/editor-core/languages.test.ts), [schema.test.ts](../src/workbench/config/schema.test.ts), [builtin.node.test.ts](../src/workbench/extensions/builtin.node.test.ts), [viewPoints.test.tsx](../src/workbench/extensions/viewPoints.test.tsx), [jsonSchemas.test.ts](../src/workbench/jsonSchemas.test.ts), [menus.test.ts](../src/workbench/menus.test.ts), [snippetFile.test.ts](../src/workbench/snippets/snippetFile.test.ts), [problemMatcher.test.ts](../src/workbench/tasks/problemMatcher.test.ts), [productIcons.test.ts](../src/workbench/themes/productIcons.test.ts), [themeFile.test.ts](../src/workbench/themes/themeFile.test.ts) |
| EXT-6 | M | [host.node.test.ts](../src/extension-host/node/host.node.test.ts) |
| EXT-7 | M | [catalog.test.ts](../src/extension-host/client/catalog.test.ts), [host.node.test.ts](../src/extension-host/node/host.node.test.ts) |
| EXT-8 | M | [hostClient.test.ts](../src/extension-host/client/hostClient.test.ts), [host.node.test.ts](../src/extension-host/node/host.node.test.ts), [protocol.test.ts](../src/extension-host/protocol/protocol.test.ts) |
| EXT-9 | S | [customEditors.node.test.ts](../src/workbench/extensions/host/customEditors.node.test.ts), [webviews.node.test.ts](../src/workbench/extensions/host/webviews.node.test.ts) |
| EXT-10 | M | [catalog.test.ts](../src/extension-host/client/catalog.test.ts), [configuration.test.ts](../src/workbench/config/configuration.test.ts), [trust.test.ts](../src/workbench/trust/trust.test.ts) |
| EXT-11 | S | [fileIconTheme.test.ts](../src/workbench/themes/fileIconTheme.test.ts), [fileIcons.test.ts](../src/workbench/themes/fileIcons.test.ts), [themeService.test.ts](../src/workbench/themes/themeService.test.ts) |
| EXT-12 | M | [manifest.test.ts](../src/extension-host/manifest/manifest.test.ts), [extensionsView.test.tsx](../src/workbench/extensions/extensionsView.test.tsx) |
| EXT-13 | M | `npm run compat` |
| EXT-14 | M | [catalog.test.ts](../src/extension-host/client/catalog.test.ts) |
| EXT-15 | C | [ai.node.test.ts](../src/workbench/extensions/host/ai.node.test.ts) |

### 3.12 Updates

| | | Tested by |
| --- | --- | --- |
| UPD-1 | S | [updateContribution.test.ts](../src/workbench/update/updateContribution.test.ts), [update.rs](../src-tauri/src/platform/update.rs) |
| UPD-2 | S | [session.node.test.ts](../src/agent-host/session.node.test.ts), [agentUpdates.test.ts](../src/workbench/agents/agentUpdates.test.ts), [mod.rs](../src-tauri/src/platform/agents/mod.rs) |

### 5.1 Performance

| | | Tested by |
| --- | --- | --- |
| PERF-1 | M | `npm run perf -- start`, `npm run perf -- start-extensions`, [splash.test.ts](../src/splash.test.ts) |
| PERF-2 | M | `npm run perf -- typing`, [comparing.test.ts](../src/workbench/scm/comparing.test.ts) |
| PERF-3 | M | `npm run perf -- scrolling`, `npm run perf -- animations` |
| PERF-4 | M | `npm run perf -- idle`, [hiddenCaret.test.ts](../src/workbench/motion/hiddenCaret.test.ts), [network.test.tsx](../src/workbench/network.test.tsx) |
| PERF-5 | M | `npm run perf -- lanes`, [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |
| PERF-6 | S | `npm run perf -- large`, [textBytes.test.ts](../src/editor-core/textBytes.test.ts), [protocol.test.ts](../src/extension-host/protocol/protocol.test.ts) |

### 5.2 Reliability

| | | Tested by |
| --- | --- | --- |
| REL-1 | M | `npm run crash -- typing`, `npm run crash -- saving`, `npm run crash -- windows`, [notebooks.node.test.ts](../src/workbench/extensions/host/notebooks.node.test.ts) |
| REL-2 | M | `npm run crash -- host`, `npm run crash -- agent`, `npm run crash -- page`, [customEditors.node.test.ts](../src/workbench/extensions/host/customEditors.node.test.ts) |
| REL-3 | S | `npm run crash -- offline`, [agentUpdates.test.ts](../src/workbench/agents/agentUpdates.test.ts), [agentsPage.test.tsx](../src/workbench/agents/agentsPage.test.tsx), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx), [harness.test.tsx](../src/workbench/agents/harness/harness.test.tsx), [extensionsView.test.tsx](../src/workbench/extensions/extensionsView.test.tsx) |

### 5.3 Security and privacy

| | | Tested by |
| --- | --- | --- |
| SEC-1 | M | [laneMessages.node.test.ts](../src/agent-host/laneMessages.node.test.ts), [commandReach.test.tsx](../src/workbench/commandReach.test.tsx), [window.node.test.ts](../src/workbench/extensions/host/window.node.test.ts) |
| SEC-2 | M | [catalog.test.ts](../src/agent-host/catalog.test.ts), [session.node.test.ts](../src/agent-host/session.node.test.ts), [untrusted.test.ts](../src/workbench/agents/untrusted.test.ts) |
| SEC-3 | M | [privacy.node.test.ts](../src/privacy.node.test.ts), [agentUpdates.test.ts](../src/workbench/agents/agentUpdates.test.ts), [builtin.node.test.ts](../src/workbench/extensions/builtin.node.test.ts), [services.test.ts](../src/workbench/extensions/host/services.test.ts) |
| SEC-4 | M | [privacy.node.test.ts](../src/privacy.node.test.ts) |
| SEC-5 | M | [agentUpdates.test.ts](../src/workbench/agents/agentUpdates.test.ts), [agentsPage.test.tsx](../src/workbench/agents/agentsPage.test.tsx) |
| SEC-6 | M | [appendLog.test.ts](../src/agent-host/appendLog.test.ts), [session.node.test.ts](../src/agent-host/session.node.test.ts), [sideRecord.node.test.ts](../src/agent-host/sideRecord.node.test.ts), [transcript.test.ts](../src/agent-host/transcript.test.ts), [agentsView.test.tsx](../src/workbench/agents/agentsView.test.tsx) |

### 5.4 Usability and accessibility

| | | Tested by |
| --- | --- | --- |
| ACC-1 | M | `npm run access -- keys` |
| ACC-2 | M | [colour.test.tsx](../src/workbench/ui/colour.test.tsx) |
| ACC-3 | S | `npm run access -- dark`, `npm run access -- light`, [accessibility.test.tsx](../src/workbench/accessibility/accessibility.test.tsx), [names.test.tsx](../src/workbench/accessibility/names.test.tsx) |
| ACC-4 | S | `npm run access -- zoom`, [layout.test.ts](../src/workbench/layout/layout.test.ts) |
| ACC-5 | S | `npm run access -- texts`, [l10n.test.ts](../src/base/l10n.test.ts), [translated.node.test.ts](../src/translated.node.test.ts), [language.test.ts](../src/workbench/language/language.test.ts) |

### 5.5 Architecture

| | | Tested by |
| --- | --- | --- |
| ARC-1 | M | [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ARC-2 | M | [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ARC-3 | M | [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ARC-4 | M | [extensionTools.node.test.ts](../src/agent-host/extensionTools.node.test.ts), [architecture.node.test.ts](../src/architecture.node.test.ts), [workspaceEdit.test.ts](../src/editor-core/workspaceEdit.test.ts), [ai.node.test.ts](../src/workbench/extensions/host/ai.node.test.ts), [documents.node.test.ts](../src/workbench/extensions/host/documents.node.test.ts) |
| ARC-5 | M | [architecture.node.test.ts](../src/architecture.node.test.ts) |
| ARC-6 | M | [architecture.node.test.ts](../src/architecture.node.test.ts), [appState.test.ts](../src/workbench/session/appState.test.ts) |
| ARC-7 | S | [architecture.node.test.ts](../src/architecture.node.test.ts) |

### 5.6 Portability

| | | Tested by |
| --- | --- | --- |
| PORT-1 | M | `npm run crash -- day` |
| PORT-2 | M | [platforms.node.test.ts](../src/platforms.node.test.ts) |
<!-- /matrix -->
