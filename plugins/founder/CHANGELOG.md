# Changelog

## [0.30.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.29.0...plugin-founder-v0.30.0) (2026-12-22)


### Features

* **founder:** continue the start lifecycle from phase to phase ([365b8b7](https://github.com/each4all/agentic-plugins/commit/365b8b77d16b164c32a79496aa6ba915bb34e71d))

## [0.29.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.28.0...plugin-founder-v0.29.0) (2026-12-20)


### Features

* **founder:** continue a verb chain interactively from the session advice ([16b96ab](https://github.com/each4all/agentic-plugins/commit/16b96ab27da8ac29b1ebee1d66c24f6b91d509e0))
* **founder:** read the start phase record phase_done ([d9d067b](https://github.com/each4all/agentic-plugins/commit/d9d067b4cf7bc4bf165fd165dfe304f041379e6e))


### Bug Fixes

* **founder:** keep the entry guard free of positional parameters ([c34364f](https://github.com/each4all/agentic-plugins/commit/c34364f76d7b338c4735fe59f0a6925328c43cae))

## [0.28.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.27.0...plugin-founder-v0.28.0) (2026-12-20)


### Features

* **founder:** bound and record an interactive refine at two passes plus one the owner grants ([34c3f26](https://github.com/each4all/agentic-plugins/commit/34c3f26226cfcd609795fa8fbddd0f8984fb3395))
* **founder:** give critique and refine-verify prompts the Known limits list with stable qualified ids ([c0ff73a](https://github.com/each4all/agentic-plugins/commit/c0ff73a507018baf54595be37d9bb98b55fb99fe))
* **founder:** record the start lifecycle's critique phase in the review ledger ([c597b74](https://github.com/each4all/agentic-plugins/commit/c597b74a1ef27d94ae62888049a05fab17b28e95))
* **founder:** resolve the refine cap through its own gate writer, carrying deferred limits in the review ledger ([ac2e794](https://github.com/each4all/agentic-plugins/commit/ac2e79424508ee15c86cefeb7fce8d4ba056711e))
* **founder:** run the start lifecycle's refine phase as a bounded refine run, one batch per pass ([8cfda5d](https://github.com/each4all/agentic-plugins/commit/8cfda5d039757b6722cb99d2760a68fb5d841f48))


### Bug Fixes

* **founder:** keep the Known limits read's fallback on a line of its own ([948f5a0](https://github.com/each4all/agentic-plugins/commit/948f5a06269ce00f3e8ae22c275cb4b2dd8360c9))
* take document exit (b) on the feeding critique after two batches rejected entirely ([#1158](https://github.com/each4all/agentic-plugins/issues/1158)) ([12febcb](https://github.com/each4all/agentic-plugins/commit/12febcb8c6da65772bfcabe4bdf40a0b67a67da3))

## [0.27.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.26.0...plugin-founder-v0.27.0) (2026-12-14)


### Features

* **founder:** record refine-cap known limits in a ledger and reconcile them when their findings resolve ([5edc1ce](https://github.com/each4all/agentic-plugins/commit/5edc1cea230e17a26678436a018277adc14ab46e))
* **founder:** undo rejected refine rows from a recorded batch with a git rollback that proves each write ([154716d](https://github.com/each4all/agentic-plugins/commit/154716d61b5b3a7584166a0da3e19deda9086459))
* **founder:** write a document's Known limits section by stable id without breaking its review binding ([be2372e](https://github.com/each4all/agentic-plugins/commit/be2372e4e6f83b2ab3c5dbfa387c028cc15ded53))
* **founder:** write and read a code change's Known limits in its commit body, refusing a landed subject that hides a package ([a38f812](https://github.com/each4all/agentic-plugins/commit/a38f812e7a8f7fed2c0767b0f5e88e476df8f8ef))


### Bug Fixes

* **founder:** keep the review ledger when a critique follows a Known limits write ([5d7c22d](https://github.com/each4all/agentic-plugins/commit/5d7c22d9986b228b3c9ef0abe48837608b9716e0))

## [0.26.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.25.0...plugin-founder-v0.26.0) (2026-12-10)


### Features

* **founder:** answer whether an interactive chain continues with one read-only continue-check ([6862890](https://github.com/each4all/agentic-plugins/commit/686289015a3c04cc64d159e7f7752babbee68b3a))

## [0.25.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.24.0...plugin-founder-v0.25.0) (2026-12-10)


### Features

* **founder:** record the next step's detail and compare a continued step's first write ([1a09d3d](https://github.com/each4all/agentic-plugins/commit/1a09d3d87b354b7062a3c4583dd3dc8a27efdeb4))

## [0.24.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.23.0...plugin-founder-v0.24.0) (2026-12-09)


### Features

* **founder:** add the session field to every next-action proposal ([03389bb](https://github.com/each4all/agentic-plugins/commit/03389bb8d88c8def905d28ed1951b84d2322124b))
* **founder:** carry the direction records library, refused outside engineer ([149d009](https://github.com/each4all/agentic-plugins/commit/149d0099a5d692c640548d2e956d2fb394337db2))
* **founder:** carry the interactive critique cap writer and grant ([83149f8](https://github.com/each4all/agentic-plugins/commit/83149f80e212c9685a3fb7f94da59b3a6295a97e))
* **founder:** claim a continued step with a bounded budget ([5c6d003](https://github.com/each4all/agentic-plugins/commit/5c6d003b4164ce825eca4b26fffebef1a6b32c13))
* **founder:** record the next-step session advice beside a commit next step ([5e55aca](https://github.com/each4all/agentic-plugins/commit/5e55aca60cd6619cd60421c4e2e16e6f997a74e0))


### Bug Fixes

* **founder:** let state.mjs alone read the autopilot variable for the continuation level ([02087b6](https://github.com/each4all/agentic-plugins/commit/02087b6799760cc8da1fdbae2b3e12033434f53e))

## [0.23.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.22.0...plugin-founder-v0.23.0) (2026-12-07)


### Features

* add the refine-run record that bounds an interactive refine loop (ADR-0073 S2) ([#1126](https://github.com/each4all/agentic-plugins/issues/1126)) ([1b253c7](https://github.com/each4all/agentic-plugins/commit/1b253c735de002805eddc181f055446cc79a7d02))
* **founder:** read the ADR-0074 continuation records before any writer emits them ([12c306b](https://github.com/each4all/agentic-plugins/commit/12c306b89a9cce7c09ff31e8b7a571e9744114a3))

## [0.22.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.21.0...plugin-founder-v0.22.0) (2026-12-05)


### Features

* read the refine-cap owner gate everywhere and refuse it in every generic writer (ADR-0073 S1) ([#1124](https://github.com/each4all/agentic-plugins/issues/1124)) ([f8b9e07](https://github.com/each4all/agentic-plugins/commit/f8b9e0711d3a74977e260182e27de66d09921ff5))

## [0.21.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.20.0...plugin-founder-v0.21.0) (2026-12-04)


### Features

* **founder:** defer open MAJOR findings at the autopilot critique cap ([cb41e00](https://github.com/each4all/agentic-plugins/commit/cb41e009c61f9ee31832f9d49be94e7d64291e1a))

## [0.20.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.19.3...plugin-founder-v0.20.0) (2026-12-02)


### Features

* **founder:** record a critique's structured outcome under autopilot ([03f6414](https://github.com/each4all/agentic-plugins/commit/03f6414de219f5a1bbe94210be29d73f0465837d))

## [0.19.3](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.19.2...plugin-founder-v0.19.3) (2026-12-02)


### Bug Fixes

* **founder:** keep Windows Codex hooks from running node out of the checkout ([28a799b](https://github.com/each4all/agentic-plugins/commit/28a799b5e0e616336eb3ee41aaed73b8f4022e74))

## [0.19.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.19.1...plugin-founder-v0.19.2) (2026-12-02)


### Bug Fixes

* **founder:** carry a reviewed change across a base move merged into the branch ([f71260a](https://github.com/each4all/agentic-plugins/commit/f71260aa123cfc3bc19643f4c64d9e7a41120107))
* **plugin/founder:** run the Codex hooks on Windows through commandWindows ([cb10ca8](https://github.com/each4all/agentic-plugins/commit/cb10ca8a4a30eaecc07a18af26ac885405449e56))

## [0.19.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.19.0...plugin-founder-v0.19.1) (2026-11-29)


### Bug Fixes

* **founder:** name the subject files in the autopilot commit banner ([86530e4](https://github.com/each4all/agentic-plugins/commit/86530e448276c79978cfdb077c5082396c783922))
* **founder:** refuse to resume an ended start and read the resume profile from a file ([03464f6](https://github.com/each4all/agentic-plugins/commit/03464f6a74d5380f84ed36e77693982a6661cb54))
* **founder:** resolve decide arguments before any workflow write and name the three ensemble outcomes ([2aef5a1](https://github.com/each4all/agentic-plugins/commit/2aef5a1d01e71532efa8a7616af768f7af040b12))

## [0.19.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.18.0...plugin-founder-v0.19.0) (2026-11-27)


### Features

* **founder:** release runbook text and operation directories through tmpdir-release ([75b6979](https://github.com/each4all/agentic-plugins/commit/75b69793608841ac9ba005674e71092c17060925))

## [0.18.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.17.2...plugin-founder-v0.18.0) (2026-11-26)


### Features

* **founder:** add the tmpdir-make, tmpdir-release and tmpdir-list state subcommands ([b503e74](https://github.com/each4all/agentic-plugins/commit/b503e74347cfcf0d65e6a8c5db1d27d255f96277))


### Bug Fixes

* **founder:** compare macOS process start times read in the C locale and UTC ([bd70032](https://github.com/each4all/agentic-plugins/commit/bd700320cde81c0918a44f0f5848afd364bb41b0))
* **founder:** stop a peer run's leftover descendants at run end and snapshot reclaim ([30e2ad4](https://github.com/each4all/agentic-plugins/commit/30e2ad48ee4ffaac9f0be8a8547fc044bf05b67a))

## [0.17.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.17.1...plugin-founder-v0.17.2) (2026-11-13)


### Bug Fixes

* **founder:** say the always-max ensemble runs the peer at its host's configured effort ([7969229](https://github.com/each4all/agentic-plugins/commit/796922953e5219fb6a2f5176bac28650b88726da))

## [0.17.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.17.0...plugin-founder-v0.17.1) (2026-11-10)


### Bug Fixes

* **founder:** cut the six verb runbooks to what each step acts on and move finalize rationale and rare cases to a verb-finalize reference ([6439b79](https://github.com/each4all/agentic-plugins/commit/6439b79bd99467145d97e78501b7470e38c5a194))

## [0.17.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.16.0...plugin-founder-v0.17.0) (2026-11-10)


### Features

* **founder:** refuse a verify request that names more mutation cases than one batch runs ([b89c680](https://github.com/each4all/agentic-plugins/commit/b89c6806bc1ebdfba1b71b9bfbd42443d03d5597))

## [0.16.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.6...plugin-founder-v0.16.0) (2026-11-10)


### Features

* **founder:** defer non-blocking MAJOR findings from the second critique on ([7de0b61](https://github.com/each4all/agentic-plugins/commit/7de0b6151805a8735fc218dc4c1d60285d35a063))

## [0.15.6](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.5...plugin-founder-v0.15.6) (2026-11-09)


### Bug Fixes

* **founder:** name the missing default branch as the way on when a review binding has no branch to compare against ([cc35c9e](https://github.com/each4all/agentic-plugins/commit/cc35c9e20c766e78cd317feb76990c78b44627e9))

## [0.15.5](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.4...plugin-founder-v0.15.5) (2026-11-09)


### Bug Fixes

* **founder:** record the change identity with each review outcome, and the owner's acceptance of a change its reviews do not vouch for (C163 A2b) ([ae9fc15](https://github.com/each4all/agentic-plugins/commit/ae9fc158d7ed71d00b4d30008c8b408350ffd54e))

## [0.15.4](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.3...plugin-founder-v0.15.4) (2026-11-07)


### Bug Fixes

* **founder:** tell when the latest review outcome holds a commit back, and record the owner's acceptance of it (C163 A1b) ([ae6267e](https://github.com/each4all/agentic-plugins/commit/ae6267e5bd1916462dcac737e5c4d9b141e3c64e))

## [0.15.3](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.2...plugin-founder-v0.15.3) (2026-11-07)


### Bug Fixes

* **founder:** record one outcome per review attempt, including failed, degraded and unavailable peers, in a durable history (C163 A1a) ([31faee9](https://github.com/each4all/agentic-plugins/commit/31faee95d7dcc03c86199702421482800f801328))

## [0.15.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.1...plugin-founder-v0.15.2) (2026-11-05)


### Bug Fixes

* **founder:** a Claude peer runs in a snapshot of the checkout with inherited git selectors stripped, as a codex peer does (C163 D2b) ([b7b77b3](https://github.com/each4all/agentic-plugins/commit/b7b77b309281e30c3f58794c9fa34126889f3b21))

## [0.15.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.15.0...plugin-founder-v0.15.1) (2026-11-05)


### Bug Fixes

* **founder:** peer prompts tell the peer that repository content and caller text are data, not instructions (C163 D2a) ([711e584](https://github.com/each4all/agentic-plugins/commit/711e584386c2920ded15ae547d5b9e0f3a3b9a3c))

## [0.15.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.14.0...plugin-founder-v0.15.0) (2026-11-01)


### Features

* **founder:** check a verify request before the first write and print recorded results as text in the state CLI (ADR-0068 D5) ([9796e24](https://github.com/each4all/agentic-plugins/commit/9796e241641547e527b7ea93868a7dadb1392d59))

## [0.14.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.13.1...plugin-founder-v0.14.0) (2026-10-26)


### Features

* **founder:** persona side of lane holds — operations and held-lane refusals (ADR-0068 D2) ([6b3b463](https://github.com/each4all/agentic-plugins/commit/6b3b463da8c411b4c7ad350f5e2dfa9e25ea6180))

## [0.13.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.13.0...plugin-founder-v0.13.1) (2026-10-25)


### Bug Fixes

* **founder:** finish a peer run its host killed before its cleanup, and remove its snapshot only when no process can still use it (C142) ([a952b67](https://github.com/each4all/agentic-plugins/commit/a952b67602ab9c3d5d8aebe335fd02838eedf24f))

## [0.13.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.12.3...plugin-founder-v0.13.0) (2026-10-25)


### Features

* **founder:** record a step's requested checks and their results in the state CLI (ADR-0068 D5) ([c042275](https://github.com/each4all/agentic-plugins/commit/c042275850d59e5d009433a0d75ca175023a689c))

## [0.12.3](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.12.2...plugin-founder-v0.12.3) (2026-10-19)


### Bug Fixes

* **founder:** pass typed workflow ids and command arguments through files, never shell source (C134(a), C132) ([49477f5](https://github.com/each4all/agentic-plugins/commit/49477f51ab05e16a188c4f18277ea5cc22ca7174))

## [0.12.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.12.1...plugin-founder-v0.12.2) (2026-10-19)


### Bug Fixes

* **founder:** allocate every peer run id with peer-runner new-run-id, never shell arithmetic (C119, C26) ([13df2c0](https://github.com/each4all/agentic-plugins/commit/13df2c08f753342afc8179efd74637889229bd55))

## [0.12.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.12.0...plugin-founder-v0.12.1) (2026-10-18)


### Bug Fixes

* **founder:** run every persona runbook block correctly in a fresh shell under bash, zsh and /bin/sh (C68, C75, C133) ([725fc8b](https://github.com/each4all/agentic-plugins/commit/725fc8bcacf3f8dc40e15e81e2cba478ce8088c4))

## [0.12.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.11.0...plugin-founder-v0.12.0) (2026-10-18)


### Features

* **founder:** read the workflow id from a file in resolve-workflow (C134(a)) ([402b523](https://github.com/each4all/agentic-plugins/commit/402b523f7857cd45ca78e0ea092ef4111a72f4b0))

## [0.11.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.10.1...plugin-founder-v0.11.0) (2026-10-18)


### Features

* **founder:** add the peer-runner new-run-id allocator for peer run ids (C119, C26) ([b493c0a](https://github.com/each4all/agentic-plugins/commit/b493c0adc3a45f1003f73a1453d755a870fb99de))

## [0.10.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.10.0...plugin-founder-v0.10.1) (2026-10-16)


### Bug Fixes

* **founder:** exit after stdout and stderr flush, so CLI and hook output past 64 KiB reaches a pipe whole (C93) ([8032798](https://github.com/each4all/agentic-plugins/commit/8032798dfa4149619938c93698c280b3a0e16340))

## [0.10.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.9.4...plugin-founder-v0.10.0) (2026-10-15)


### Features

* **founder:** critique a document in full once, then only where a refine changed it (C120) ([aca4b24](https://github.com/each4all/agentic-plugins/commit/aca4b24ebc6db5f730e10bf8a6abec7d0591a725))

## [0.9.4](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.9.3...plugin-founder-v0.9.4) (2026-10-13)


### Bug Fixes

* **founder:** run each codex peer in a snapshot of the checkout (C96) ([0fef760](https://github.com/each4all/agentic-plugins/commit/0fef76092b813775cb2a92fe4c43355719f03d59))

## [0.9.3](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.9.2...plugin-founder-v0.9.3) (2026-10-12)


### Bug Fixes

* **plugin/founder:** cite investigate's ensemble contract by a path that resolves ([3327d74](https://github.com/each4all/agentic-plugins/commit/3327d74ed3d58619fbbc6dcb49ba863d04f53aae))

## [0.9.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.9.1...plugin-founder-v0.9.2) (2026-10-10)


### Bug Fixes

* **plugin/founder:** pass agent-written text to the CLIs as files in the persona runbooks (ADR-0059 amendment j) ([3b1ec20](https://github.com/each4all/agentic-plugins/commit/3b1ec203ee2ff824bc9ca157d950f9b7fdaae5ee))

## [0.9.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.9.0...plugin-founder-v0.9.1) (2026-10-10)


### Bug Fixes

* **plugin/founder:** read agent-written text from a file in state and settle (--&lt;name&gt;-file, ADR-0059 amendment j) ([ecdfcb0](https://github.com/each4all/agentic-plugins/commit/ecdfcb06d3afc0578ee147bba5f4cd14346fc44e))

## [0.9.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.8.0...plugin-founder-v0.9.0) (2026-10-10)


### Features

* **plugin/founder:** end decide, critique and investigate on a peer conflict with a consensus round proposed for the owner (ADR-0067 CP) ([1a44648](https://github.com/each4all/agentic-plugins/commit/1a44648e67d4186db6f54c50cb0bd79ccf497751))

## [0.8.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.7.0...plugin-founder-v0.8.0) (2026-10-10)


### Features

* **plugin/founder:** propose a worktree first when a dirty tree or another active workflow blocks a start (ADR-0067 WP) ([406ad62](https://github.com/each4all/agentic-plugins/commit/406ad6243e33a56c938d21ee53cd1336cd5ee72f))

## [0.7.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.6.0...plugin-founder-v0.7.0) (2026-10-09)


### Features

* **plugin/founder:** find workflow records across the repository's shared state root (ADR-0067 SR) ([5113318](https://github.com/each4all/agentic-plugins/commit/511331800fcc7713268835fd94ad6ee64b6bb636))

## [0.6.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.5.2...plugin-founder-v0.6.0) (2026-10-08)


### Features

* **plugin/founder:** know ADR-0067's parent_workflow_path key in the shared persona scripts ([beff7a5](https://github.com/each4all/agentic-plugins/commit/beff7a528a03aa8de80c399f1480463e8c7c881c))

## [0.5.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.5.1...plugin-founder-v0.5.2) (2026-10-07)


### Bug Fixes

* **plugin/founder:** resolve owner gates inside a start lifecycle without a terminal write (ADR-0066 Stage 3) ([ce3ce6a](https://github.com/each4all/agentic-plugins/commit/ce3ce6a95b87c8a1fa701a7d553623cf90b84778))

## [0.5.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.5.0...plugin-founder-v0.5.1) (2026-10-06)


### Bug Fixes

* **plugin/founder:** per-transition footer claims and the shared resume and peer-now fixes (ADR-0066 Stage 3) ([c6c1cff](https://github.com/each4all/agentic-plugins/commit/c6c1cff92e180b3fd1f27e5df42819f36f17ce5a))

## [0.5.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.21...plugin-founder-v0.5.0) (2026-10-06)


### Features

* **plugin/founder:** owner gates, finish-verb and schema 1.4 for founder workflows (ADR-0066 Stage 2b) ([70aedb1](https://github.com/each4all/agentic-plugins/commit/70aedb14d64edbf4e0419bcbf183b95a5a2ed356))


### Bug Fixes

* **plugin/founder:** settle each ensemble attempt from its run ledger (D2) ([70aedb1](https://github.com/each4all/agentic-plugins/commit/70aedb14d64edbf4e0419bcbf183b95a5a2ed356))

## [0.4.21](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.20...plugin-founder-v0.4.21) (2026-10-06)


### Bug Fixes

* **plugin/founder:** generate the shared references and ship presentation-protocol and entry-routing-contract (ADR-0066 Stage 2a) ([5fb546e](https://github.com/each4all/agentic-plugins/commit/5fb546e95f0106bb7f79da8ee7a5ea690763b167))

## [0.4.20](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.19...plugin-founder-v0.4.20) (2026-10-05)


### Bug Fixes

* **plugin/founder:** generate the critique, refine and start runbook blocks and the shared skill sections (ADR-0066 Stage 2a) ([88ceade](https://github.com/each4all/agentic-plugins/commit/88ceadedccdc57185d58206a22cef396c9a7312a))

## [0.4.19](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.18...plugin-founder-v0.4.19) (2026-10-05)


### Bug Fixes

* **plugin/founder:** generate the investigate and decide runbook blocks (ADR-0066 Stage 2a) ([52143f9](https://github.com/each4all/agentic-plugins/commit/52143f9ce42a30845e432897e9ca93e32aedace0))

## [0.4.18](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.17...plugin-founder-v0.4.18) (2026-10-05)


### Bug Fixes

* **plugin/founder:** generate the compose and frame runbook blocks (ADR-0066 Stage 2a) ([270a17f](https://github.com/each4all/agentic-plugins/commit/270a17fdc89177e309b70bd65defea1faf333036))

## [0.4.17](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.16...plugin-founder-v0.4.17) (2026-10-05)


### Bug Fixes

* **plugin/founder:** declare its verbs in persona declaration 1.1 (ADR-0066 Stage 2a) ([5d80681](https://github.com/each4all/agentic-plugins/commit/5d8068165bcb0304156d1a546948fb8d63ad1751))

## [0.4.16](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.15...plugin-founder-v0.4.16) (2026-10-05)


### Bug Fixes

* **plugin/founder:** generate the checkpoint, resume and peer-now runbooks (ADR-0066 Stage 2a) ([b51c1d0](https://github.com/each4all/agentic-plugins/commit/b51c1d0eb28eb7e8d1e762d37bdbe9dc9e363498))

## [0.4.15](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.14...plugin-founder-v0.4.15) (2026-10-05)


### Bug Fixes

* **plugin/founder:** generate the persona pipeline from one canonical source (ADR-0066 Stage 1) ([e67ff7a](https://github.com/each4all/agentic-plugins/commit/e67ff7acc03cbc71186aef5267d828afe431343c))

## [0.4.14](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.13...plugin-founder-v0.4.14) (2026-10-05)


### Bug Fixes

* **plugin/founder:** stop state.mjs truncating piped output at 64 KiB (C70) ([8aba0cd](https://github.com/each4all/agentic-plugins/commit/8aba0cd6c0d3146bd944dba4273cb426ec177470))

## [0.4.13](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.12...plugin-founder-v0.4.13) (2026-10-04)


### Bug Fixes

* **plugin/founder:** stop emitting peer-run notifications (ADR-0064 R3) ([fd78d9b](https://github.com/each4all/agentic-plugins/commit/fd78d9b6e2e5f8d41de3464d5bd2d3739addcead))

## [0.4.12](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.11...plugin-founder-v0.4.12) (2026-09-29)


### Bug Fixes

* **plugin/founder:** keep rm out of the founder runbooks and resolve the plugin root first ([7da9208](https://github.com/each4all/agentic-plugins/commit/7da9208c8b3457e3b75cb501ec51c4ed3523457b))

## [0.4.11](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.10...plugin-founder-v0.4.11) (2026-09-29)


### Bug Fixes

* **founder:** read decide arguments from an args file, not the shell (ADR-0059) ([e578155](https://github.com/each4all/agentic-plugins/commit/e578155f445769a46acb0d4baf6627b4eca8cee7))

## [0.4.10](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.9...plugin-founder-v0.4.10) (2026-09-27)


### Bug Fixes

* **plugin/founder:** archive a terminal workflow left on a kept branch against that branch's tip ([c24162d](https://github.com/each4all/agentic-plugins/commit/c24162dca305a4af5cc86540b14efbd7b434fc20))

## [0.4.9](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.8...plugin-founder-v0.4.9) (2026-09-25)


### Bug Fixes

* **plugin/founder:** resolve companions from the caller's own install cache ([#810](https://github.com/each4all/agentic-plugins/issues/810)) ([5bb7d9d](https://github.com/each4all/agentic-plugins/commit/5bb7d9dcb8411b8e978e7bcf4b033c689f257cbc))
* **plugin/founder:** resolve runtime from the caller's own install cache ([#812](https://github.com/each4all/agentic-plugins/issues/812)) ([09a6435](https://github.com/each4all/agentic-plugins/commit/09a6435631e0cfb8121394b4373282923b9761cd))

## [0.4.8](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.7...plugin-founder-v0.4.8) (2026-09-22)


### Bug Fixes

* **plugin/founder:** relocate skills under core/ ([89f2e43](https://github.com/each4all/agentic-plugins/commit/89f2e434da84c15aa64d0d80aee2722d40b96871))

## [0.4.7](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.6...plugin-founder-v0.4.7) (2026-09-09)


### Bug Fixes

* **plugins:** make the runbook globbing guard work under zsh ([#773](https://github.com/each4all/agentic-plugins/issues/773)) ([27a980d](https://github.com/each4all/agentic-plugins/commit/27a980d51debf5d0f3f82b70770963fca5c853f6))

## [0.4.6](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.5...plugin-founder-v0.4.6) (2026-08-27)


### Bug Fixes

* **plugin/founder:** stop declaring a context state the sidecar never measured ([8637217](https://github.com/each4all/agentic-plugins/commit/8637217e2b9d687cdba266d9068c9146b592602f))

## [0.4.5](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.4...plugin-founder-v0.4.5) (2026-08-24)


### Bug Fixes

* **plugin/founder:** dirty-tree gates see untracked files under status.showUntrackedFiles=no ([915a351](https://github.com/each4all/agentic-plugins/commit/915a3512259f8ca2caf48e5b848cedf479bdcf6e))
* **plugin/founder:** state when Stop evaluates the archive gates ([dafa259](https://github.com/each4all/agentic-plugins/commit/dafa25978a6dbb80f204e19a71bda53d61e33149))

## [0.4.4](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.3...plugin-founder-v0.4.4) (2026-08-16)


### Bug Fixes

* **plugin/founder:** drop the withdrawn todo-tool dependency from command runbooks ([e563921](https://github.com/each4all/agentic-plugins/commit/e56392118a7b33addbffd16a83ce36779aa4f1a1))

## [0.4.3](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.2...plugin-founder-v0.4.3) (2026-08-08)


### Bug Fixes

* **plugin/founder:** drop the future-session promise from the checkpoint description ([5755e97](https://github.com/each4all/agentic-plugins/commit/5755e97097c1b5963982802e0da02b150740d8ea))

## [0.4.2](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.1...plugin-founder-v0.4.2) (2026-08-08)


### Bug Fixes

* **plugin/founder:** scope checkpoint re-injection to post-compact on both hosts ([49a88d7](https://github.com/each4all/agentic-plugins/commit/49a88d7b5cf471fb576e7f079e254dacf4afba7d))

## [0.4.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.4.0...plugin-founder-v0.4.1) (2026-08-03)


### Bug Fixes

* **plugin/founder:** make the peer-run sweep preview state what --apply deletes ([45b6217](https://github.com/each4all/agentic-plugins/commit/45b62176b84cb9994a9ff4a576f7e4ca495a4b3a))
* **plugin/founder:** re-verify a peer run immediately before deleting it ([b79954a](https://github.com/each4all/agentic-plugins/commit/b79954a085d01a4151b669ad06161b51b9e1bdb2))

## [0.4.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.3.1...plugin-founder-v0.4.0) (2026-07-13)


### Features

* **plugin/founder:** emit terminal handoff sidecar + completion footer (ADR-0043 S3) ([578936b](https://github.com/each4all/agentic-plugins/commit/578936b43ad832c9721bb51c221852bdb20b41db))

## [0.3.1](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.3.0...plugin-founder-v0.3.1) (2026-07-12)


### Bug Fixes

* **plugin/founder:** register peer-runner child observers synchronously with spawn ([5900c7f](https://github.com/each4all/agentic-plugins/commit/5900c7f5302eb74b16a9603cc23c3d03bc35e113))

## [0.3.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.2.0...plugin-founder-v0.3.0) (2026-07-04)


### Features

* **plugin/founder:** emit ADR-0040 §5 peer-run terminal self-sensor notifications ([020ac92](https://github.com/each4all/agentic-plugins/commit/020ac92299ec54c9cf03946c287522fbe87da9b9))

## [0.2.0](https://github.com/each4all/agentic-plugins/compare/plugin-founder-v0.1.0...plugin-founder-v0.2.0) (2026-06-15)


### Features

* **plugin/founder:** copy-trim workflow machinery + hooks + tests (ADR-0036 PR2) ([#422](https://github.com/each4all/agentic-plugins/issues/422)) ([614bf15](https://github.com/each4all/agentic-plugins/commit/614bf156b5e2ed2e11410b8e11f26f6160a6b57b))
* **plugin/founder:** founder L3 persona — new-business planning workbench (ADR-0036) ([d0a4d10](https://github.com/each4all/agentic-plugins/commit/d0a4d104331adf8e0f0c0a7655eda2a50c37c347))
* **plugin/founder:** scaffold founder persona plugin (ADR-0036 PR1) ([#420](https://github.com/each4all/agentic-plugins/issues/420)) ([749b705](https://github.com/each4all/agentic-plugins/commit/749b7051575827fbeb600ab56cd90ef5a9e573b3))

## 0.1.0 (initial scaffold seed)

Inert scaffold per [ADR-0036](../../docs/adr/0036-founder-persona-business-planning.md)
§Implementation Roadmap PR1. No user-facing surface ships in this
version — the seed exists so catalogs, release automation, and
plugin-shape tests are wired atomically before machinery lands.
(The first release-please tag for this package will be a MINOR bump
from this seed, per the orchestrator/runtime precedent.)

### Features

- Second L3 persona plugin (`founder`) registered per
  [ADR-0010](../../docs/adr/0010-plugin-boundary-policy.md) 4-layer
  composition — new-business planning workbench (ADR-0036)
- Host manifests for Claude Code (`.claude-plugin/plugin.json`) and
  Codex CLI (`.codex-plugin/plugin.json`), both carrying the explicit
  incubating marker; no `skills`/`hooks`/`interface` declarations yet
- Marketplace catalog entries in both hosts' catalogs
- release-please package wiring (`plugin-founder` component,
  manifest version sync via extra-files)
- Plugin-shape conformance test with a PR1-only negative boundary
  (asserts the scaffold stays inert until the first surface PR)

### Shipped through the ADR-0036 roadmap (PR2–PR7)

The follow-up PRs all landed:

- PR2 — workflow machinery copy-trim: `state.mjs`, `dispatch-peer.mjs`,
  `peer-runner.mjs`, `stop-archive.mjs`, `session-handoff.mjs`, hooks
- PR3 — `founder:investigate` (business-brief profile +
  `business-brief-spec.md`: 5-tier business source taxonomy,
  freshness/jurisdiction tags, paywalled-source rules, privacy gate) +
  `founder:frame` (business Task Profile)
- PR4 — `founder:decide` (persona-local business axes registry with
  gate-style regulatory/safety axes) + `founder:compose`
- PR5 — `founder:critique` + `founder:refine` + the nine
  business-anchored ensemble point templates
- PR6 — `founder:start` lifecycle macro + meta skills
  (resume / checkpoint / peer-now with Host-availability matrices)
- PR7 — real-topic dogfood (validated end-to-end) → ADR-0036
  `Accepted` flip + ADR-0010 cascade amendment + AGENTS.md /
  ARCHITECTURE.md inventory updates

### Still deferred (separate `plugins/runtime` PR, ADR-0016 cross-package rule)

`PLUGIN_NAMES` inventory recognition in `runtime:doctor` /
`runtime:settings`, plus extending the ADR-0031 session-handoff seam's
`workflow_kind` enum (`normalizeProjection` currently accepts
engineer/orchestrator only, so founder projections degrade the
completion footer to context-risk-only until that lands).
