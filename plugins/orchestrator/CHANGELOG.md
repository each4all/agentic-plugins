# Changelog

## Unreleased

### Features

- **Meta-command parity**: `/orchestrator:resume`, `/orchestrator:checkpoint`, and `/orchestrator:peer-now` now ship as Claude command runbooks plus Codex meta skills. They mirror engineer continuity patterns while staying in the macro workflow namespace (`.claude/agentic-orchestrator`, `workflow_type: macro`).
- **Checkpoint persistence**: orchestrator `state.mjs` now supports `latest_checkpoint` and `checkpoint-set`; Claude SessionStart re-injects `checkpoint_summary` / `checkpoint_at`, and Codex does the same after plugin hooks are enabled and reviewed/trusted in `/hooks`.
- **`/orchestrator:audit` follow-up alias**: audit findings can be turned into a macro remediation plan via canonical `/orchestrator:plan Audit follow-up: ...`; the state verb remains `plan` and workflow ids remain `macro-plan-...`.
- **ADR-0019 PR-E — macro completion lifecycle**: `/orchestrator:finalize` + `/orchestrator:abort` slash-command runbooks implement the §5 three-step ritual (bulk subtask status transition → active-children detach pass → terminal markers). Engineer children are routed cross-plugin via the new `state.mjs` `stop-archive` / `detach-archive` CLIs (PR-E engineer side; orchestrator probes the child's `git_baseline.branch` HEAD via `git rev-parse` and passes it as explicit `--head-sha` per ADR-0019 §5 D-ε′).
- **Macro auto-archive A1–A4** on `Stop`: orchestrator hooks (Claude auto + trusted Codex auto, with a Codex fallback helper) now invoke `runMacroStopArchiveAll` which iterates every non-archived macro under `workflows/`, snapshots each, evaluates the four hard gates (terminal_marker / macro terminal_phase / all_subtasks_terminal / no_active_engineer_children), and atomically moves passing macros into `archive/`. Branch-agnostic discovery — the Stop event firing on a subtask branch still archives the parent macro on its own branch.
- **`scripts/stop-archive.mjs`** (new): pure `evaluateMacroStopArchive` gate evaluator + composite `runMacroStopArchive` + branch-agnostic iterator `runMacroStopArchiveAll`. Mirrors engineer's stop-archive shape with the §5 macro-specific divergences.
- **`scripts/state.mjs` primitives**: `archiveWorkflow` + `bulkSubtaskStatus` (atomic, domain-constrained from→to enum) + `setMacroTerminal` (atomic terminal_phase + terminal_marker write) + predicates `terminalMarkerCheck` / `macroTerminalPhaseCheck` / `allSubtasksTerminalCheck` + scan helpers `listAllMacros` / `noActiveEngineerChildrenScan`. New CLI subcommands `bulk-subtask-status`, `set-terminal`, `archive`.
- **`scripts/discover-engineer.mjs` preflight extension**: probe for the two new engineer CLI subcommand tokens (`detach-archive` + `stop-archive`) so a PR-D-era engineer install (without PR-E CLIs) is rejected with a clear diagnostic before `/orchestrator:finalize` / `/orchestrator:abort` dispatch.

### Internal

- `VALID_HOOK_EVENTS` extended with `archived` for the macro auto-archive host_history event and `checkpointed` for macro checkpoints.
- `tests/orchestrator/test-stop-archive.mjs`, `test-finalize.mjs`, `test-abort.mjs` new test files; `test-state.mjs`, `test-discover-engineer.mjs`, `test-hooks.mjs`, `tests/plugin-shape/test-orchestrator-plugin.mjs` extended.

## [0.53.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.52.0...plugin-orchestrator-v0.53.0) (2026-12-22)


### Features

* **orchestrator:** plan the step into a start lifecycle's next phase ([4be1a4f](https://github.com/each4all/agentic-plugins/commit/4be1a4fa5394edd7becf2af31038eb4f8bc4134d))

## [0.52.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.51.1...plugin-orchestrator-v0.52.0) (2026-12-20)


### Features

* **orchestrator:** read a macro subtask basis for a continued done ([04fd5df](https://github.com/each4all/agentic-plugins/commit/04fd5df37e0fc8caf3e651c716d1f80894974013))
* **orchestrator:** read the start phase record phase_done ([dbca1c8](https://github.com/each4all/agentic-plugins/commit/dbca1c882d928d4bc1683cc02083659767b7b3c9))

## [0.51.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.51.0...plugin-orchestrator-v0.51.1) (2026-12-20)


### Bug Fixes

* **orchestrator:** say what really ends an autopilot run started in a session ([#1154](https://github.com/each4all/agentic-plugins/issues/1154)) ([61a2efc](https://github.com/each4all/agentic-plugins/commit/61a2efcfa9550e483ccba71e049786850c9c56d4))

## [0.51.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.50.0...plugin-orchestrator-v0.51.0) (2026-12-14)


### Features

* **orchestrator:** carry the refine cap's known limits in the landing pull request ([#1150](https://github.com/each4all/agentic-plugins/issues/1150)) ([3da55c7](https://github.com/each4all/agentic-plugins/commit/3da55c72df7f208981cfcb74ad02807a1a18572c))
* **orchestrator:** name each macro boundary's next command and session from one continue-check read ([#1143](https://github.com/each4all/agentic-plugins/issues/1143)) ([44af2ba](https://github.com/each4all/agentic-plugins/commit/44af2ba85b0f95c746b4372f2d0c29e14fc0a4d5))


### Bug Fixes

* **orchestrator:** carry the shared snapshot library's stat-free working-tree rehash ([28345be](https://github.com/each4all/agentic-plugins/commit/28345be6f36a3fd50e8eee73bf3a7df65cbeb86b))

## [0.50.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.49.0...plugin-orchestrator-v0.50.0) (2026-12-10)


### Features

* **orchestrator:** answer at a macro boundary with the same read-only continue-check ([b87516c](https://github.com/each4all/agentic-plugins/commit/b87516cd55422a93683ed41aafbfa7b148091e3a))

## [0.49.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.48.0...plugin-orchestrator-v0.49.0) (2026-12-10)


### Features

* **orchestrator:** compare a continued writeback's first write against the macro its check read ([609bcc8](https://github.com/each4all/agentic-plugins/commit/609bcc8dfd26a706c0a9a6f49bb6226452765a27))

## [0.48.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.47.0...plugin-orchestrator-v0.48.0) (2026-12-09)


### Features

* **orchestrator:** add session-advice and the session field to macro proposals ([d8d7668](https://github.com/each4all/agentic-plugins/commit/d8d766810f1ceb6bb40e9e3b59c44d763afc4231))
* **orchestrator:** claim a continued macro step with a bounded budget ([9a4d943](https://github.com/each4all/agentic-plugins/commit/9a4d943b8bf29563523d609ebbd62e02bffdb467))

## [0.47.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.46.0...plugin-orchestrator-v0.47.0) (2026-12-07)


### Features

* **orchestrator:** read the macro continuation records revision and continue_claim ([d01860d](https://github.com/each4all/agentic-plugins/commit/d01860dad70b84c316f5dc2e9e44ef2b9808214e))

## [0.46.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.45.0...plugin-orchestrator-v0.46.0) (2026-12-05)


### Features

* read the refine-cap owner gate everywhere and refuse it in every generic writer (ADR-0073 S1) ([#1124](https://github.com/each4all/agentic-plugins/issues/1124)) ([f8b9e07](https://github.com/each4all/agentic-plugins/commit/f8b9e0711d3a74977e260182e27de66d09921ff5))

## [0.45.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.44.3...plugin-orchestrator-v0.45.0) (2026-12-03)


### Features

* **orchestrator:** carry the critique's deferred known limits in the landing pull request body ([#1119](https://github.com/each4all/agentic-plugins/issues/1119)) ([8b24dbc](https://github.com/each4all/agentic-plugins/commit/8b24dbc470452549be0d3b9c76f27d25c7ac9eea))
* **orchestrator:** let autopilot proceed at MEDIUM confidence on settled evidence ([#1117](https://github.com/each4all/agentic-plugins/issues/1117)) ([e85f93e](https://github.com/each4all/agentic-plugins/commit/e85f93e1c2fd07916cd9757d230416ee542171a5))

## [0.44.3](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.44.2...plugin-orchestrator-v0.44.3) (2026-12-02)


### Bug Fixes

* **orchestrator:** keep Windows Codex hooks from running node out of the checkout ([51ce446](https://github.com/each4all/agentic-plugins/commit/51ce446469bb8b78fb089a219c9125b3ab384e40))

## [0.44.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.44.1...plugin-orchestrator-v0.44.2) (2026-12-02)


### Bug Fixes

* **plugin/orchestrator:** run the Codex hooks on Windows through commandWindows ([85a7e34](https://github.com/each4all/agentic-plugins/commit/85a7e341cd9422596e62544938f8f7b72adcec71))

## [0.44.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.44.0...plugin-orchestrator-v0.44.1) (2026-11-29)


### Bug Fixes

* **orchestrator:** copy a peer-now prompt file through the file tool and accept the generated engineer root probe ([#1095](https://github.com/each4all/agentic-plugins/issues/1095)) ([59a88e5](https://github.com/each4all/agentic-plugins/commit/59a88e57c655cd3b79bbdb27b5f81a4bc682612e))
* **orchestrator:** run the Codex abort and finalize closes as one block under one admission ([#1093](https://github.com/each4all/agentic-plugins/issues/1093)) ([070acb7](https://github.com/each4all/agentic-plugins/commit/070acb730b0f4de35880e45644ddd1a350b45bf7))
* **orchestrator:** stop telling autopilot workers to use the suggested commit subject ([3c12f04](https://github.com/each4all/agentic-plugins/commit/3c12f046fd5cfe9a6bf216e1dcfdf6891e7e6005))

## [0.44.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.43.0...plugin-orchestrator-v0.44.0) (2026-11-27)


### Features

* **orchestrator:** release runbook text directories through tmpdir-release ([#1089](https://github.com/each4all/agentic-plugins/issues/1089)) ([f66b60e](https://github.com/each4all/agentic-plugins/commit/f66b60edfd52101ea31bbb80862c4fe15a597155))

## [0.43.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.42.1...plugin-orchestrator-v0.43.0) (2026-11-26)


### Features

* **orchestrator:** add the tmpdir subcommands and a dispatch-mark withdrawal that proves ownership ([d921822](https://github.com/each4all/agentic-plugins/commit/d9218224ed51b0c0dc4e9eabbca425bbedca237e))


### Bug Fixes

* **orchestrator:** compare macOS process and lock start times read in the C locale and UTC ([2ea9ee1](https://github.com/each4all/agentic-plugins/commit/2ea9ee1980e5a1ae9da9ee9836e83268235d24fc))
* **orchestrator:** end a mutation run's leftover processes through a per-launch scope ([#1083](https://github.com/each4all/agentic-plugins/issues/1083)) ([a668fb6](https://github.com/each4all/agentic-plugins/commit/a668fb6228f818a40fa78553dee52764b98ccb1f))
* **orchestrator:** end what an autopilot step leaves outside its process group through a step scope ([#1082](https://github.com/each4all/agentic-plugins/issues/1082)) ([4c1ff2e](https://github.com/each4all/agentic-plugins/commit/4c1ff2ef605750d63ca05d96a35ceae84c9fbeba))
* **orchestrator:** run every autopilot worker on the Claude Code launch its preflight resolved ([#1074](https://github.com/each4all/agentic-plugins/issues/1074)) ([3040c33](https://github.com/each4all/agentic-plugins/commit/3040c33bdd2f2028527cb05c128110fc602ad37b))
* **orchestrator:** stop a peer run's leftover descendants at run end, snapshot reclaim and dead-run cleanup ([9a6c914](https://github.com/each4all/agentic-plugins/commit/9a6c914fcb8299227aa72d5aadcf00db86453b97))

## [0.42.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.42.0...plugin-orchestrator-v0.42.1) (2026-11-21)


### Bug Fixes

* **orchestrator:** run each CLI exactly once from any spelling of its path ([f7b20b5](https://github.com/each4all/agentic-plugins/commit/f7b20b5b7b25fd39ffbc7967fbd8de34750af617))

## [0.42.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.41.0...plugin-orchestrator-v0.42.0) (2026-11-13)


### Features

* **orchestrator:** read each autopilot step's model and effort from runtime settings ([a8cb210](https://github.com/each4all/agentic-plugins/commit/a8cb2104b4d491b9cb5ca5c0fc1462b41c98fee1))

## [0.41.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.40.1...plugin-orchestrator-v0.41.0) (2026-11-13)


### Features

* **orchestrator:** add land-prepare to rebase, push and open a committed subtask's pull request ([3c90587](https://github.com/each4all/agentic-plugins/commit/3c90587066c09dd81c246dcce6c84dee917d50ec))

## [0.40.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.40.0...plugin-orchestrator-v0.40.1) (2026-11-10)


### Bug Fixes

* **orchestrator:** shorten the next and autopilot runbooks and move refusal handling and step rationale to next-dispatch and autopilot-run references ([9592e85](https://github.com/each4all/agentic-plugins/commit/9592e85f2690988b122faaa1c9fcf2b27c39cb26))

## [0.40.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.39.0...plugin-orchestrator-v0.40.0) (2026-11-10)


### Features

* **orchestrator:** keep each autopilot step's and verify check's temporary files in a run-owned directory removed when it ends, and cap what ended runs keep ([#1049](https://github.com/each4all/agentic-plugins/issues/1049)) ([aa38cdd](https://github.com/each4all/agentic-plugins/commit/aa38cdd5ab5bf6a6089a614c10ca5abcd3c3cf0f))

## [0.39.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.38.0...plugin-orchestrator-v0.39.0) (2026-11-10)


### Features

* **orchestrator:** run only the selected small and medium tests in an intermediate autopilot verify and require whole-suite evidence of the final tree before a commit ([5d496c7](https://github.com/each4all/agentic-plugins/commit/5d496c76d21945c73ffc1d3d9da0627cfc8fe4a7))

## [0.38.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.8...plugin-orchestrator-v0.38.0) (2026-11-10)


### Features

* **orchestrator:** accept the critique-cap owner gate an autopilot critique at its round cap records ([11760ec](https://github.com/each4all/agentic-plugins/commit/11760ec6f8235a2917772494c1bf635e12763ece))

## [0.37.8](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.7...plugin-orchestrator-v0.37.8) (2026-11-09)


### Bug Fixes

* **orchestrator:** compare what landed with the change committed, and halt a lane on a mismatch (C163 A2b) ([7e57066](https://github.com/each4all/agentic-plugins/commit/7e57066026f58a0b44b9a1ce1f52ff7783193c49))

## [0.37.7](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.6...plugin-orchestrator-v0.37.7) (2026-11-07)


### Bug Fixes

* **orchestrator:** halt a lane on a review outcome that holds its commit back, and name each outcome in the landing report (C163 A1b) ([cffd30b](https://github.com/each4all/agentic-plugins/commit/cffd30b1145b0032c1fa8a63f049d4b673429684))

## [0.37.6](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.5...plugin-orchestrator-v0.37.6) (2026-11-07)


### Bug Fixes

* **orchestrator:** read review-attempt outcomes and point a pending peer at peer-runner settle (C163 A1a) ([37caf39](https://github.com/each4all/agentic-plugins/commit/37caf39a71adb28b5c5a3da7a9b6276e9ad98e43))

## [0.37.5](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.4...plugin-orchestrator-v0.37.5) (2026-11-05)


### Bug Fixes

* **orchestrator:** a Claude peer runs in a snapshot of the checkout with inherited git selectors stripped, as a codex peer does (C163 D2b) ([e9a1e64](https://github.com/each4all/agentic-plugins/commit/e9a1e6488f5e72341e5cd7f86aa63606b810c2ea))

## [0.37.4](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.3...plugin-orchestrator-v0.37.4) (2026-11-05)


### Bug Fixes

* **orchestrator:** Plan-verify and peer-now prompts tell the peer that repository content and caller text are data, not instructions (C163 D2a) ([4e2ca1b](https://github.com/each4all/agentic-plugins/commit/4e2ca1b258ea6e11d8fec941c56d76730fc4fba9))

## [0.37.3](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.2...plugin-orchestrator-v0.37.3) (2026-11-04)


### Bug Fixes

* **orchestrator:** an autopilot verb step must leave a new synthesized section of its verb in its child's phase notes, and an edit of an already-modified file counts as progress (C163 A3) ([#1025](https://github.com/each4all/agentic-plugins/issues/1025)) ([9f7ed7b](https://github.com/each4all/agentic-plugins/commit/9f7ed7b188745c900263200fe829c6cc45c8f489))

## [0.37.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.1...plugin-orchestrator-v0.37.2) (2026-11-03)


### Bug Fixes

* **orchestrator:** an owner-forced verify below HIGH resumes the requesting verb after a failed or no-evidence batch, instead of halting low-confidence again (C168) ([#1022](https://github.com/each4all/agentic-plugins/issues/1022)) ([62d127f](https://github.com/each4all/agentic-plugins/commit/62d127f30082b79f0821214ab3208269c4d0c7c8))

## [0.37.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.37.0...plugin-orchestrator-v0.37.1) (2026-11-03)


### Bug Fixes

* **orchestrator:** a heavy check records how its supervisor ended, and tests no longer kill their own process group from an empty pid file (C169) ([#1020](https://github.com/each4all/agentic-plugins/issues/1020)) ([37ac20b](https://github.com/each4all/agentic-plugins/commit/37ac20be316699cf58d3b858714c78a3df362854))

## [0.37.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.36.0...plugin-orchestrator-v0.37.0) (2026-11-03)


### Features

* **orchestrator:** owner instructions for a lane — a note and a next step recorded while the run goes on, applied at the lane's next step boundary (ADR-0068 D7) ([#1015](https://github.com/each4all/agentic-plugins/issues/1015)) ([c4994af](https://github.com/each4all/agentic-plugins/commit/c4994af5183dfcb4fa16b4eada048bccf4b4f5ac))

## [0.36.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.35.0...plugin-orchestrator-v0.36.0) (2026-11-01)


### Features

* **orchestrator:** worker rules send long checks to the verification step, and stop reads the locks again before it judges a dead driver's groups (ADR-0068 D5) ([072ecd1](https://github.com/each4all/agentic-plugins/commit/072ecd1a3db5fba63501cb66bf1ce4c50ded1672))

## [0.35.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.34.0...plugin-orchestrator-v0.35.0) (2026-10-31)


### Features

* **orchestrator:** driver-run verification step — recorded checks run with no LLM under the heavy-work lock, results recorded and routed back to the requesting verb (ADR-0068 D5) ([#1010](https://github.com/each4all/agentic-plugins/issues/1010)) ([ec187c7](https://github.com/each4all/agentic-plugins/commit/ec187c7c232f36f912e4af90a60e2acd1e587a36))

## [0.34.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.33.0...plugin-orchestrator-v0.34.0) (2026-10-29)


### Features

* **orchestrator:** stall detector in log-only mode — process-table probe, verdicts in the step ledger and event file, opt-in on mode (ADR-0068 D3) ([#1008](https://github.com/each4all/agentic-plugins/issues/1008)) ([f0843a9](https://github.com/each4all/agentic-plugins/commit/f0843a9c45327a48c4b657aaaaf83c7d52153592))

## [0.33.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.32.0...plugin-orchestrator-v0.33.0) (2026-10-28)


### Features

* **orchestrator:** run event file and its reader — one line per run event, replay and follow, and the main-session watch recipe (ADR-0068 D4) ([#1006](https://github.com/each4all/agentic-plugins/issues/1006)) ([32419a1](https://github.com/each4all/agentic-plugins/commit/32419a12e994c64f3f07d92bbe053c41391e09a5))

## [0.32.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.31.1...plugin-orchestrator-v0.32.0) (2026-10-27)


### Features

* **orchestrator:** orchestrator side of lane holds — hold, release, handoff and held-lane dispatch (ADR-0068 D2) ([#1004](https://github.com/each4all/agentic-plugins/issues/1004)) ([0d0ec1a](https://github.com/each4all/agentic-plugins/commit/0d0ec1aef1dee78e67f00d319088008def1a004b))

## [0.31.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.31.0...plugin-orchestrator-v0.31.1) (2026-10-26)


### Bug Fixes

* **orchestrator:** index a module's pieces by first segment in verify-select's cover check (C157) ([761322b](https://github.com/each4all/agentic-plugins/commit/761322b5956dfe49160fa4409d5143e3a96e87d1))

## [0.31.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.30.1...plugin-orchestrator-v0.31.0) (2026-10-25)


### Features

* **orchestrator:** accept an owner-approved change to a dispatched subtask's instructions (ADR-0068 D8) ([1c81bfc](https://github.com/each4all/agentic-plugins/commit/1c81bfcd4fad4b36062528ff1c107f60cf5d2cb6))

## [0.30.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.30.0...plugin-orchestrator-v0.30.1) (2026-10-25)


### Bug Fixes

* **orchestrator:** finish a peer run its host killed before its cleanup, in the orchestrator's peer runner (C142) ([fd3a516](https://github.com/each4all/agentic-plugins/commit/fd3a516d347cc9dabb1144a78e69b4268a607d9b))

## [0.30.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.29.0...plugin-orchestrator-v0.30.0) (2026-10-25)


### Features

* **orchestrator:** number each autopilot step and halt on a verify next step until the driver runs verification (ADR-0068 D5) ([be80c00](https://github.com/each4all/agentic-plugins/commit/be80c0005f2f304b1c586711736b02c3a64a754e))

## [0.29.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.28.0...plugin-orchestrator-v0.29.0) (2026-10-21)


### Features

* **orchestrator:** select the tests a lane's changes may affect, for driver-run verification (ADR-0068 D5) ([#992](https://github.com/each4all/agentic-plugins/issues/992)) ([fe3e776](https://github.com/each4all/agentic-plugins/commit/fe3e776238916f2edfe635c3f9af4d91d96842e4))

## [0.28.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.27.0...plugin-orchestrator-v0.28.0) (2026-10-20)


### Features

* **orchestrator:** run heavy work one job at a time across worktrees, with an `autopilot heavy` wrapper (ADR-0068 D6) ([#990](https://github.com/each4all/agentic-plugins/issues/990)) ([3c7d9f0](https://github.com/each4all/agentic-plugins/commit/3c7d9f0f599399378664d79c792a6955b0f41bbc))

## [0.27.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.26.2...plugin-orchestrator-v0.27.0) (2026-10-20)


### Features

* **orchestrator:** park only the halted lane and keep the other lanes running (ADR-0068 D1) ([#984](https://github.com/each4all/agentic-plugins/issues/984)) ([2162bea](https://github.com/each4all/agentic-plugins/commit/2162bea93a8ced52ede1465b77bd75fe3042bb4f))

## [0.26.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.26.1...plugin-orchestrator-v0.26.2) (2026-10-19)


### Bug Fixes

* **orchestrator:** pass typed workflow ids and command arguments through files, never shell source (C134(a), C132) ([fdacfc8](https://github.com/each4all/agentic-plugins/commit/fdacfc8aaa15943a1ac6d46eba07ace907d10348))

## [0.26.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.26.0...plugin-orchestrator-v0.26.1) (2026-10-19)


### Bug Fixes

* **orchestrator:** allocate every peer run id with peer-runner new-run-id, never shell arithmetic (C119, C26) ([f952128](https://github.com/each4all/agentic-plugins/commit/f952128bfc37ce4fbe65bdb14510e17d8cc0c816))

## [0.26.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.25.0...plugin-orchestrator-v0.26.0) (2026-10-18)


### Features

* **orchestrator:** parse command arguments in a CLI and record plan-finalize runs and cleared gates (C134(a), C132) ([fd4cded](https://github.com/each4all/agentic-plugins/commit/fd4cdede12107e81607710855c9f1eb62a08effd))

## [0.25.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.9...plugin-orchestrator-v0.25.0) (2026-10-18)


### Features

* **orchestrator:** add the peer-runner new-run-id allocator and start it through real paths (C119, C26) ([2d36a7c](https://github.com/each4all/agentic-plugins/commit/2d36a7cff5dd035efdb94d005f4c72f398a1be6d))

## [0.24.9](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.8...plugin-orchestrator-v0.24.9) (2026-10-18)


### Bug Fixes

* **orchestrator:** run every orchestrator runbook block correctly in a fresh shell under bash, zsh and /bin/sh (C68, C75, C110, C132) ([#968](https://github.com/each4all/agentic-plugins/issues/968)) ([aa6e65d](https://github.com/each4all/agentic-plugins/commit/aa6e65de730dd92d4cc9739b36dcfabe24c1ffcf))

## [0.24.8](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.7...plugin-orchestrator-v0.24.8) (2026-10-16)


### Bug Fixes

* **orchestrator:** exit after stdout and stderr flush, so CLI and hook output past 64 KiB reaches a pipe whole (C93) ([b221432](https://github.com/each4all/agentic-plugins/commit/b221432f8bdd754399bb618db097e24c7bd42f1e))
* **orchestrator:** exit after stdout and stderr flush, so CLI and hook output past 64 KiB reaches a pipe whole (C93) ([#959](https://github.com/each4all/agentic-plugins/issues/959)) ([b221432](https://github.com/each4all/agentic-plugins/commit/b221432f8bdd754399bb618db097e24c7bd42f1e))

## [0.24.7](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.6...plugin-orchestrator-v0.24.7) (2026-10-15)


### Bug Fixes

* **orchestrator:** suggest splitting a document subtask that settles many decisions (C120) ([d26a09a](https://github.com/each4all/agentic-plugins/commit/d26a09a08821d4e3e0140904865747f9cfe20185))

## [0.24.6](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.5...plugin-orchestrator-v0.24.6) (2026-10-15)


### Bug Fixes

* **orchestrator:** report a lane ready only when it contains the current main (C128) ([#950](https://github.com/each4all/agentic-plugins/issues/950)) ([e0c8f8e](https://github.com/each4all/agentic-plugins/commit/e0c8f8e8884917575a7373f70eeb13c19ea51492))

## [0.24.5](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.4...plugin-orchestrator-v0.24.5) (2026-10-14)


### Bug Fixes

* **orchestrator:** run each codex peer in a snapshot of the checkout (C96) ([a32c56a](https://github.com/each4all/agentic-plugins/commit/a32c56afbabedd7ca3cf56ec0ff09f7b282519d2))

## [0.24.4](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.3...plugin-orchestrator-v0.24.4) (2026-10-13)


### Bug Fixes

* **orchestrator:** end an autopilot step on its finished report, not on its last background task (C127, C123) ([81534e4](https://github.com/each4all/agentic-plugins/commit/81534e4343322f19bc5bd397d7b064a852c58b27))

## [0.24.3](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.2...plugin-orchestrator-v0.24.3) (2026-10-13)


### Bug Fixes

* **orchestrator:** bound an autopilot run by steps and cost, not a clock or a step's size (C105, C136, C92) ([4b5a111](https://github.com/each4all/agentic-plugins/commit/4b5a1117682a839e008e5cf3fee9f8fd4a8ce7b8))

## [0.24.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.1...plugin-orchestrator-v0.24.2) (2026-10-10)


### Bug Fixes

* **plugin/orchestrator:** pass agent-written text to the CLIs as files in plan, resume, checkpoint and peer-now (ADR-0059 amendment j) ([9c7ec8c](https://github.com/each4all/agentic-plugins/commit/9c7ec8c24bbeece4d5b0d6563226cc315b151c1a))

## [0.24.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.24.0...plugin-orchestrator-v0.24.1) (2026-10-10)


### Bug Fixes

* **plugin/orchestrator:** read agent-written text from a file in state.mjs (--&lt;name&gt;-file, ADR-0059 amendment j) ([c36ad63](https://github.com/each4all/agentic-plugins/commit/c36ad63000e7af6c731e833097a13ae04b528652))

## [0.24.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.23.0...plugin-orchestrator-v0.24.0) (2026-10-10)


### Features

* **plugin/orchestrator:** propose a consensus round on a plan-verify conflict, and report proposals from the autopilot (ADR-0067 CP) ([8460835](https://github.com/each4all/agentic-plugins/commit/8460835ef6add4523c88d988e5da8a8aa223a8ae))

## [0.23.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.22.0...plugin-orchestrator-v0.23.0) (2026-10-10)


### Features

* **plugin/orchestrator:** propose the lane count at plan and approve, a worktree when /orchestrator:next is blocked, and the autopilot's home worktree at launch (ADR-0067 WP) ([e54542b](https://github.com/each4all/agentic-plugins/commit/e54542b38cefebf213b2b42414166754f5b884a4))

## [0.22.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.21.0...plugin-orchestrator-v0.22.0) (2026-10-10)


### Features

* **plugin/orchestrator:** run the autopilot's subtasks in parallel lanes (--lanes N) with budget reservations, a rate-limit throttle and a drain (ADR-0067 DL) ([4d04b61](https://github.com/each4all/agentic-plugins/commit/4d04b618ac5b66666727cea677b9113e857a5b46))

## [0.21.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.20.0...plugin-orchestrator-v0.21.0) (2026-10-09)


### Features

* **plugin/orchestrator:** add the autopilot's lane layer, record worker groups in the run lock, and clean up after dead runs (ADR-0067 WL) ([7b1b8a3](https://github.com/each4all/agentic-plugins/commit/7b1b8a3a519efe9611242711ae81f161f2188179))

## [0.20.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.19.0...plugin-orchestrator-v0.20.0) (2026-10-09)


### Features

* **plugin/orchestrator:** resolve macros across the shared state root, admit sessions through the run locks, and add the operator cutover (ADR-0067 SR) ([daf4299](https://github.com/each4all/agentic-plugins/commit/daf429956767e3535f25150e3da69b29ef4524d1))

## [0.19.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.18.0...plugin-orchestrator-v0.19.0) (2026-10-08)


### Features

* **plugin/orchestrator:** report each committed subtask as landing-ready, with a read-only overlap check (ADR-0067 LR) ([f57f05f](https://github.com/each4all/agentic-plugins/commit/f57f05f4ea0c7a463247c6a7d67592e9e3ae7171))

## [0.18.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.17.2...plugin-orchestrator-v0.18.0) (2026-10-08)


### Features

* **plugin/orchestrator:** hand the dispatched engineer the macro file's path (ADR-0067 PL) ([c8ff938](https://github.com/each4all/agentic-plugins/commit/c8ff938084065050d191f0a2c062c225819add15))

## [0.17.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.17.1...plugin-orchestrator-v0.17.2) (2026-10-05)


### Bug Fixes

* **plugin/orchestrator:** stop state.mjs truncating piped output at 64 KiB (C70) ([f02a53e](https://github.com/each4all/agentic-plugins/commit/f02a53e818469a1fbed399a9071346ad5910e517))

## [0.17.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.17.0...plugin-orchestrator-v0.17.1) (2026-10-04)


### Bug Fixes

* **plugin/orchestrator:** stop emitting peer-run notifications (ADR-0064 R3) ([f0b1e11](https://github.com/each4all/agentic-plugins/commit/f0b1e113e385db958f7a19c322f4acf42bb596f4))
* **plugin/orchestrator:** tell autopilot workers only their last step report counts ([ef0090a](https://github.com/each4all/agentic-plugins/commit/ef0090af905092d1118a48212e4743e9e75b7a30))

## [0.17.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.16.0...plugin-orchestrator-v0.17.0) (2026-10-03)


### Features

* **plugin/orchestrator:** add the autopilot driver and /orchestrator:autopilot (ADR-0063 S8) ([#849](https://github.com/each4all/agentic-plugins/issues/849)) ([1c1db21](https://github.com/each4all/agentic-plugins/commit/1c1db216be477b24b7cef81c437d4da6b2e3cd6a))

## [0.16.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.15.0...plugin-orchestrator-v0.16.0) (2026-09-30)


### Features

* **plugin/orchestrator:** gate /orchestrator:next on plan approval (ADR-0063 S6) ([#845](https://github.com/each4all/agentic-plugins/issues/845)) ([75c5e8e](https://github.com/each4all/agentic-plugins/commit/75c5e8e5aed20abdc2993b83f0c7d2029452938d))

## [0.15.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.14.1...plugin-orchestrator-v0.15.0) (2026-09-30)


### Features

* **plugin/orchestrator:** add schema 1.2 plan approval and /orchestrator:approve (ADR-0063 S2) ([#843](https://github.com/each4all/agentic-plugins/issues/843)) ([0a37f7f](https://github.com/each4all/agentic-plugins/commit/0a37f7fe7127c9b9bc5a6aad533011d6ed3eab0f))

## [0.14.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.14.0...plugin-orchestrator-v0.14.1) (2026-09-29)


### Bug Fixes

* **plugin/orchestrator:** keep rm out of the orchestrator runbooks and stop /abort and /finalize failing quietly ([0ac145d](https://github.com/each4all/agentic-plugins/commit/0ac145d92dd3a60924ebc7a2990c29bbcad69a76))

## [0.14.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.8...plugin-orchestrator-v0.14.0) (2026-09-27)


### ⚠ BREAKING CHANGES

* **plugin/orchestrator:** record a macro subtask completed when its pull request lands

### Features

* **plugin/orchestrator:** record a macro subtask completed when its pull request lands ([29555aa](https://github.com/each4all/agentic-plugins/commit/29555aa1a44e890536b8ef4f6275b32ec399c980))


### Bug Fixes

* **plugin/orchestrator:** read /orchestrator:done fields without positional parameters ([#827](https://github.com/each4all/agentic-plugins/issues/827)) ([1e695f9](https://github.com/each4all/agentic-plugins/commit/1e695f94524f35fd862e91be8c88cd4036011fde))
* **plugin/orchestrator:** refuse /orchestrator:done when a workflow scan cannot read a home or file ([fe00cba](https://github.com/each4all/agentic-plugins/commit/fe00cba6f5352b5b35387a74808911ea3ece04be))

## [0.13.8](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.7...plugin-orchestrator-v0.13.8) (2026-09-25)


### Bug Fixes

* **plugin/orchestrator:** resolve companions from the caller's own install cache ([#810](https://github.com/each4all/agentic-plugins/issues/810)) ([6eb0f5c](https://github.com/each4all/agentic-plugins/commit/6eb0f5c9d9727742e6defedf92ec152da8dc4280))
* **plugin/orchestrator:** resolve siblings from the caller's own install cache ([#812](https://github.com/each4all/agentic-plugins/issues/812)) ([cba93ac](https://github.com/each4all/agentic-plugins/commit/cba93acff1432875160f8e23e94f99e648f59b82))

## [0.13.7](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.6...plugin-orchestrator-v0.13.7) (2026-09-22)


### Bug Fixes

* **plugin/orchestrator:** relocate skills under core/ ([b9c63a5](https://github.com/each4all/agentic-plugins/commit/b9c63a5a7639a56e2cb35b30bffc435bed0fcdc2))

## [0.13.6](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.5...plugin-orchestrator-v0.13.6) (2026-09-22)


### Bug Fixes

* **plugin/orchestrator:** point a shipped reference at engineer's relocated root ([d7ce2b8](https://github.com/each4all/agentic-plugins/commit/d7ce2b8449964c0e2e5a6debd40068016d1128f8))

## [0.13.5](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.4...plugin-orchestrator-v0.13.5) (2026-08-27)


### Bug Fixes

* **plugin/orchestrator:** stop declaring a context state the sidecar never measured ([1a94a11](https://github.com/each4all/agentic-plugins/commit/1a94a11e11e9d6c99db5f02d42bdbdc51bd3a327))

## [0.13.4](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.3...plugin-orchestrator-v0.13.4) (2026-08-24)


### Bug Fixes

* **plugin/orchestrator:** dirty-tree gates see untracked files under status.showUntrackedFiles=no ([9174239](https://github.com/each4all/agentic-plugins/commit/917423988686cd7cbe813b937406e76308ebf4e7))
* **plugin/orchestrator:** reject blocked_by cycles centrally, not just self-cycles ([8ccf355](https://github.com/each4all/agentic-plugins/commit/8ccf35582ae79ce9423452f309297229c9a5cf16))
* **plugin/orchestrator:** state when Stop evaluates the archive gates ([a0ef1e3](https://github.com/each4all/agentic-plugins/commit/a0ef1e3a66f3516def0f2d209a853242039729ce))

## [0.13.3](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.2...plugin-orchestrator-v0.13.3) (2026-08-16)


### Bug Fixes

* **plugin/orchestrator:** drop the withdrawn todo-tool dependency from command runbooks ([6abe4be](https://github.com/each4all/agentic-plugins/commit/6abe4be44380702cd24e94a71d78311c971a5840))

## [0.13.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.1...plugin-orchestrator-v0.13.2) (2026-08-08)


### Bug Fixes

* **plugin/orchestrator:** scope checkpoint and resume re-injection to post-compact ([20cb629](https://github.com/each4all/agentic-plugins/commit/20cb6290e0af9dc4ebc824a9e639a9e1ff4b23a2))

## [0.13.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.13.0...plugin-orchestrator-v0.13.1) (2026-08-03)


### Bug Fixes

* **plugin/orchestrator:** make the peer-run sweep preview state what --apply deletes ([c2b4e35](https://github.com/each4all/agentic-plugins/commit/c2b4e35310ed502166e7dbf86fedd839a493536a))
* **plugin/orchestrator:** re-verify a peer run immediately before deleting it ([e4ff3df](https://github.com/each4all/agentic-plugins/commit/e4ff3df2760895c69cddc1809dd97b6369f42382))

## [0.13.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.12.1...plugin-orchestrator-v0.13.0) (2026-07-13)


### Features

* **plugin/orchestrator:** meet completion-output contract on macro terminal flags ([4c8e59f](https://github.com/each4all/agentic-plugins/commit/4c8e59f6d36179c8042f4c8db20492859c06884f))

## [0.12.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.12.0...plugin-orchestrator-v0.12.1) (2026-07-12)


### Bug Fixes

* **plugin/orchestrator:** register peer-runner child observers synchronously with spawn ([faad7c9](https://github.com/each4all/agentic-plugins/commit/faad7c9c9749300a28762c26af6b2fce8869144f))

## [0.12.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.11.0...plugin-orchestrator-v0.12.0) (2026-07-04)


### Features

* **plugin/orchestrator:** emit ADR-0040 §5 peer-run terminal self-sensor notifications ([0d4995d](https://github.com/each4all/agentic-plugins/commit/0d4995da1b63017ae15726ada2027e81a6427948))

## [0.11.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.10.0...plugin-orchestrator-v0.11.0) (2026-07-02)


### Features

* **plugin/orchestrator:** adopt ADR-0029 Active Next-Action Proposal on macro completion surfaces (orch-next-action-shape) ([#467](https://github.com/each4all/agentic-plugins/issues/467)) ([04dbed4](https://github.com/each4all/agentic-plugins/commit/04dbed438cf0f200113ce3bce62da2ff28e345c0))
* **plugin/orchestrator:** code-emit the completion footer on the terminal path (ADR-0039 orch-wire) ([#466](https://github.com/each4all/agentic-plugins/issues/466)) ([2cd24f9](https://github.com/each4all/agentic-plugins/commit/2cd24f9a209e6d816d9ce12221a735a12d4a760a))

## [0.10.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.9.0...plugin-orchestrator-v0.10.0) (2026-06-23)


### Features

* **plugin/orchestrator:** ADR-0031 activation sidecar — fire session-handoff from macro terminal surfaces ([#432](https://github.com/each4all/agentic-plugins/issues/432)) ([15eb4f3](https://github.com/each4all/agentic-plugins/commit/15eb4f3ecd3d9a091af84aee218f194b8f60506d))
* **plugin/orchestrator:** ADR-0031 hook backstop — late re-surface macro session-handoff from Stop/SessionStart ([#434](https://github.com/each4all/agentic-plugins/issues/434)) ([c763006](https://github.com/each4all/agentic-plugins/commit/c763006561f1044e1eaa1455ac38f3fa58469eb4))

## [0.9.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.8.0...plugin-orchestrator-v0.9.0) (2026-06-04)


### Features

* **plugin/orchestrator:** ADR-0031 session-level handoff projection (orchestrator-wiring) ([#381](https://github.com/each4all/agentic-plugins/issues/381)) ([f82003f](https://github.com/each4all/agentic-plugins/commit/f82003fd31f12b45e6814116ad8bd9eed938cddf))

## [0.8.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.7.3...plugin-orchestrator-v0.8.0) (2026-06-01)


### Features

* **orchestrator:** port ADR-0028 forward-compat — read tolerance + serialize preserve ([#357](https://github.com/each4all/agentic-plugins/issues/357)) ([acaa734](https://github.com/each4all/agentic-plugins/commit/acaa734fa343ad49c7dddb83b6391c44e6a60d9e))

## [0.7.3](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.7.2...plugin-orchestrator-v0.7.3) (2026-05-17)


### Bug Fixes

* resolve Codex hook Node lookup ([b68d17c](https://github.com/each4all/agentic-plugins/commit/b68d17cdc495977719332eb7a3734dfa4dd1c8e9))

## [0.7.2](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.7.1...plugin-orchestrator-v0.7.2) (2026-05-15)


### Bug Fixes

* **plugin/orchestrator:** add Codex-native lifecycle hooks ([53de0f1](https://github.com/each4all/agentic-plugins/commit/53de0f11a3302da91013551ed4d538178d2cfdd0))

## [0.7.1](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.7.0...plugin-orchestrator-v0.7.1) (2026-05-14)


### Bug Fixes

* diagnose Codex plugin hook readiness ([e80ed84](https://github.com/each4all/agentic-plugins/commit/e80ed84565fc8326b8baf6c6e401b746de0f26f5))

## [0.7.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.6.0...plugin-orchestrator-v0.7.0) (2026-05-14)


### Features

* **plugin/orchestrator:** mirror lifecycle commands as codex skills ([9945a02](https://github.com/each4all/agentic-plugins/commit/9945a0213b0405fac6f755e82c4221e3f06de9fd))

## [0.6.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.5.0...plugin-orchestrator-v0.6.0) (2026-05-13)


### Features

* **plugin/orchestrator:** support canonical workflow state home ([b388ba2](https://github.com/each4all/agentic-plugins/commit/b388ba2414cc0e8d32b3e9e81c3f3e5647a45dda))

## [0.5.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.4.0...plugin-orchestrator-v0.5.0) (2026-05-12)


### Features

* **plugin/orchestrator:** add meta command parity ([b456e04](https://github.com/each4all/agentic-plugins/commit/b456e047bd46214ee397b410f2c7e8862e918c05))

## [0.4.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.3.0...plugin-orchestrator-v0.4.0) (2026-05-12)


### Features

* **plugin/orchestrator:** route plan ensembles through peer-runner ([49649f9](https://github.com/each4all/agentic-plugins/commit/49649f9e6a0a66ea17f93d114b29bd565937db65))

## [0.3.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.2.0...plugin-orchestrator-v0.3.0) (2026-05-11)


### Features

* **orchestrator+engineer:** /finalize + /abort + macro stop-archive A1-A4 (ADR-0019 PR-E) ([#67](https://github.com/each4all/agentic-plugins/issues/67)) ([c0d5c0b](https://github.com/each4all/agentic-plugins/commit/c0d5c0b622d690ae3a23f83ba5c317089fe4be6b))
* **orchestrator+engineer:** /next + /done dispatch + Phase 0 parent-linkage (ADR-0019 PR-D) ([#66](https://github.com/each4all/agentic-plugins/issues/66)) ([084848a](https://github.com/each4all/agentic-plugins/commit/084848ad829386ccf67649699bea79bcd9ae426d))
* **plugins/orchestrator:** schema 1.1 bump + plan producers (ADR-0019 PR-B) ([#63](https://github.com/each4all/agentic-plugins/issues/63)) ([8bf71c2](https://github.com/each4all/agentic-plugins/commit/8bf71c2649634a4f4cd8fd23b8aba8d17e83fb1a))
* **plugins/orchestrator:** single-subtask update API (ADR-0019 PR-C0) ([#64](https://github.com/each4all/agentic-plugins/issues/64)) ([8b6a685](https://github.com/each4all/agentic-plugins/commit/8b6a685763342f2fabeaaa0ef62d33eaa258d3f3))

## [0.2.0](https://github.com/each4all/agentic-plugins/compare/plugin-orchestrator-v0.1.0...plugin-orchestrator-v0.2.0) (2026-05-08)


### Features

* **plugins/orchestrator:** MVP scaffolding (ADR-0018 §sub-1) ([#53](https://github.com/each4all/agentic-plugins/issues/53)) ([3615bbc](https://github.com/each4all/agentic-plugins/commit/3615bbc24fe0c851a7b58a269976562b094ea183))

## 0.1.0 (initial)

Initial plan-only MVP scaffold per [ADR-0018](../../docs/adr/0018-stage3-architecture-orchestrator-and-branch-context.md) §sub-decision-1.

### Features

- L2 capability plugin per [ADR-0010](../../docs/adr/0010-plugin-boundary-policy.md) 4-layer composition (first multi-verb L2 occupant)
- `/orchestrator:plan <feature>` — macro plan command + Plan-verify Codex ensemble
- Workflow file at `<repo>/.claude/agentic-orchestrator/workflows/<workflow_id>.md` with frontmatter `schema: '1.0'` and `workflow_id: macro-<verb>-<iso>-<rand>`
- `subtasks[]` schema per ADR-0018 §sub-decision-1: `{id, label, branch, blocked_by, status, engineer_workflow_id, commit, pr_url, closed_at}`
- Branch-keyed active workflow lookup (ADR-0018 §sub-decision-2 cascade)
- Claude Code hooks: `SessionStart` (re-inject), `PreCompact` (snapshot), `Stop` (snapshot-only in MVP)
- `Stop` is **snapshot-only** in this MVP; auto-archive A1–A4 gate ships in a follow-up PR alongside `/orchestrator:done` and macro-phase `terminal_marker` mapping

### Deferred (follow-up PRs)

- `/orchestrator:next` and `/orchestrator:done` commands
- Cross-plugin invocation contract (orchestrator → engineer) per ADR-0018 §sub-decision-1 follow-up ADR
- Meta commands: `/orchestrator:resume`, `/orchestrator:checkpoint`, `/orchestrator:peer-now`
- `Stop` auto-archive A1–A4 gate (macro-phase mapping)
