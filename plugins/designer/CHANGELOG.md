# Changelog

## [0.29.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.28.0...plugin-designer-v0.29.0) (2026-12-22)


### Features

* **designer:** continue the start lifecycle from phase to phase ([5498332](https://github.com/each4all/agentic-plugins/commit/549833277eedf9659da1abf1f624ef75653d877c))

## [0.28.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.27.0...plugin-designer-v0.28.0) (2026-12-20)


### Features

* **designer:** continue a verb chain interactively from the session advice ([5748bf3](https://github.com/each4all/agentic-plugins/commit/5748bf32c6d976b337e57f3eab0de4cee192a849))
* **designer:** read the start phase record phase_done ([7291915](https://github.com/each4all/agentic-plugins/commit/7291915a4bbdebe86bd8f47c3a9421d926f719bc))


### Bug Fixes

* **designer:** keep the entry guard free of positional parameters ([0a8da2a](https://github.com/each4all/agentic-plugins/commit/0a8da2ac44e64c95b536e175385ea87f045af043))

## [0.27.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.26.0...plugin-designer-v0.27.0) (2026-12-20)


### Features

* **designer:** bound and record an interactive refine at two passes plus one the owner grants ([9bda14e](https://github.com/each4all/agentic-plugins/commit/9bda14ee9412fc1eeaacba462a7478d9b4a57a3e))
* **designer:** give critique and refine-verify prompts the Known limits list with stable qualified ids ([6b243ba](https://github.com/each4all/agentic-plugins/commit/6b243ba5c23362147a28880a781cf126e8ee8c29))
* **designer:** record the start lifecycle's critique phase in the review ledger ([77fc4c2](https://github.com/each4all/agentic-plugins/commit/77fc4c29c5297b161df5d3aadd378b2c3c6bc6d8))
* **designer:** resolve the refine cap through its own gate writer, with the handoff naming each deferred limit ([7d18fed](https://github.com/each4all/agentic-plugins/commit/7d18fed8af378710cafd8133ac896279485a5f23))
* **designer:** run the start lifecycle's refine phase as a bounded refine run, one batch per pass ([8efefda](https://github.com/each4all/agentic-plugins/commit/8efefda087549f4f667299c73a48e9a4fda046f1))


### Bug Fixes

* **designer:** keep the Known limits read's fallback on a line of its own ([736eb4c](https://github.com/each4all/agentic-plugins/commit/736eb4c456221c313c931c68d9c23c834fe39cfd))
* take document exit (b) on the feeding critique after two batches rejected entirely ([#1158](https://github.com/each4all/agentic-plugins/issues/1158)) ([12febcb](https://github.com/each4all/agentic-plugins/commit/12febcb8c6da65772bfcabe4bdf40a0b67a67da3))

## [0.26.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.25.0...plugin-designer-v0.26.0) (2026-12-14)


### Features

* **designer:** record refine-cap known limits in a ledger and reconcile them when their findings resolve ([db661e3](https://github.com/each4all/agentic-plugins/commit/db661e39c10fbf4b3426b490400964c5fc646c57))
* **designer:** undo rejected refine rows from a recorded batch with a git rollback that proves each write ([8db95a4](https://github.com/each4all/agentic-plugins/commit/8db95a4350f0b3b8f1a3a079983d82aa609ffe75))
* **designer:** write a document's Known limits section by stable id without breaking its review binding ([e836966](https://github.com/each4all/agentic-plugins/commit/e836966403e5ac42d780efebcfac1bc953fdb489))
* **designer:** write and read a code change's Known limits in its commit body, refusing a landed subject that hides a package ([3d229f2](https://github.com/each4all/agentic-plugins/commit/3d229f2bfb461ebc4aa4b6d5183f561ccabfbb6f))


### Bug Fixes

* **designer:** keep the review ledger when a critique follows a Known limits write ([8ec8ab9](https://github.com/each4all/agentic-plugins/commit/8ec8ab91ee1d5a6ddb245a058360810b5d677a4d))

## [0.25.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.24.0...plugin-designer-v0.25.0) (2026-12-10)


### Features

* **designer:** answer whether an interactive chain continues with one read-only continue-check ([518f4b7](https://github.com/each4all/agentic-plugins/commit/518f4b755aae64f264291b0413fb2e30a17b61ea))

## [0.24.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.23.0...plugin-designer-v0.24.0) (2026-12-10)


### Features

* **designer:** record the next step's detail and compare a continued step's first write ([d822d98](https://github.com/each4all/agentic-plugins/commit/d822d98823957afbe35f4d72567d80114c4ee0fa))

## [0.23.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.22.0...plugin-designer-v0.23.0) (2026-12-09)


### Features

* **designer:** add the session field to every next-action proposal ([fbf7ce2](https://github.com/each4all/agentic-plugins/commit/fbf7ce20a949d12c52ad760b50c4ddbe96a9938f))
* **designer:** carry the direction records library, refused outside engineer ([87ab2aa](https://github.com/each4all/agentic-plugins/commit/87ab2aae2737786fa2c696b0826d33eff0dac2ce))
* **designer:** carry the interactive critique cap writer and grant ([aae7d71](https://github.com/each4all/agentic-plugins/commit/aae7d71cd322d38138a32812f62e556c35a3a8f3))
* **designer:** claim a continued step with a bounded budget ([8cffdc5](https://github.com/each4all/agentic-plugins/commit/8cffdc5e27f2c98920b8a0eb031ee74c838e9eff))
* **designer:** record the next-step session advice beside a commit next step ([4ad74c3](https://github.com/each4all/agentic-plugins/commit/4ad74c3c605776506597e12a777b94542afa9610))


### Bug Fixes

* **designer:** let state.mjs alone read the autopilot variable for the continuation level ([18c150f](https://github.com/each4all/agentic-plugins/commit/18c150f67e7885ee01214f25de17977e70c28143))

## [0.22.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.21.0...plugin-designer-v0.22.0) (2026-12-07)


### Features

* add the refine-run record that bounds an interactive refine loop (ADR-0073 S2) ([#1126](https://github.com/each4all/agentic-plugins/issues/1126)) ([1b253c7](https://github.com/each4all/agentic-plugins/commit/1b253c735de002805eddc181f055446cc79a7d02))
* **designer:** read the ADR-0074 continuation records before any writer emits them ([05864fb](https://github.com/each4all/agentic-plugins/commit/05864fb9a0f9df469251efe88fbe0b5dd0ec3c19))

## [0.21.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.20.0...plugin-designer-v0.21.0) (2026-12-05)


### Features

* read the refine-cap owner gate everywhere and refuse it in every generic writer (ADR-0073 S1) ([#1124](https://github.com/each4all/agentic-plugins/issues/1124)) ([f8b9e07](https://github.com/each4all/agentic-plugins/commit/f8b9e0711d3a74977e260182e27de66d09921ff5))

## [0.20.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.19.0...plugin-designer-v0.20.0) (2026-12-04)


### Features

* **designer:** defer open MAJOR findings at the autopilot critique cap ([2f0c7ac](https://github.com/each4all/agentic-plugins/commit/2f0c7acc510a60310783a266f1d9625eecba8f87))

## [0.19.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.18.3...plugin-designer-v0.19.0) (2026-12-02)


### Features

* **designer:** record a critique's structured outcome under autopilot ([21b1e29](https://github.com/each4all/agentic-plugins/commit/21b1e2914ea47acf9269b15637a9906a6a9d5182))

## [0.18.3](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.18.2...plugin-designer-v0.18.3) (2026-12-02)


### Bug Fixes

* **designer:** keep Windows Codex hooks from running node out of the checkout ([9692b41](https://github.com/each4all/agentic-plugins/commit/9692b41b0539c29f9ec4a7b3bb6415424a09d846))

## [0.18.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.18.1...plugin-designer-v0.18.2) (2026-12-02)


### Bug Fixes

* **designer:** carry a reviewed change across a base move merged into the branch ([a13b5f1](https://github.com/each4all/agentic-plugins/commit/a13b5f1d04328f5ce793a40cd35d54ed8cfab726))
* **plugin/designer:** run the Codex hooks on Windows through commandWindows ([f010174](https://github.com/each4all/agentic-plugins/commit/f0101748c02921cc056cacd04ed6f0d691a54686))

## [0.18.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.18.0...plugin-designer-v0.18.1) (2026-11-29)


### Bug Fixes

* **designer:** name the subject files in the autopilot commit banner ([61f64cc](https://github.com/each4all/agentic-plugins/commit/61f64cc1e52678eaa8e05c7f1664e8884ebded9a))
* **designer:** refuse to resume an ended start and read the resume profile from a file ([e79822d](https://github.com/each4all/agentic-plugins/commit/e79822d9518c86ed1f2b174a1d892404efe80113))
* **designer:** resolve decide arguments before any workflow write and name the three ensemble outcomes ([891858f](https://github.com/each4all/agentic-plugins/commit/891858fac96762a8243203cf5b046aa81e2f134a))

## [0.18.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.17.0...plugin-designer-v0.18.0) (2026-11-27)


### Features

* **designer:** release runbook text and operation directories through tmpdir-release ([706eda0](https://github.com/each4all/agentic-plugins/commit/706eda017082bdb54d406be03c85f3b3f5db9844))

## [0.17.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.16.2...plugin-designer-v0.17.0) (2026-11-26)


### Features

* **designer:** add the tmpdir-make, tmpdir-release and tmpdir-list state subcommands ([6287931](https://github.com/each4all/agentic-plugins/commit/628793180b8ebd842738c2cc53732c694ad33d44))


### Bug Fixes

* **designer:** compare macOS process start times read in the C locale and UTC ([249b866](https://github.com/each4all/agentic-plugins/commit/249b8667024b13f9a2ac90163a8ed79d4ff02e53))
* **designer:** stop a peer run's leftover descendants at run end and snapshot reclaim ([56fcc27](https://github.com/each4all/agentic-plugins/commit/56fcc27fc23e4486955ff068fbe0f08564ab3014))

## [0.16.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.16.1...plugin-designer-v0.16.2) (2026-11-13)


### Bug Fixes

* **designer:** say the always-max ensemble runs the peer at its host's configured effort ([a81cc72](https://github.com/each4all/agentic-plugins/commit/a81cc725431cad8bed7c80c4b74335751519b96f))

## [0.16.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.16.0...plugin-designer-v0.16.1) (2026-11-10)


### Bug Fixes

* **designer:** cut the six verb runbooks to what each step acts on and move finalize rationale and rare cases to a verb-finalize reference ([bccfc79](https://github.com/each4all/agentic-plugins/commit/bccfc791a76e64963e7a534e99b013def7677351))

## [0.16.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.15.0...plugin-designer-v0.16.0) (2026-11-10)


### Features

* **designer:** refuse a verify request that names more mutation cases than one batch runs ([87fa5e2](https://github.com/each4all/agentic-plugins/commit/87fa5e2b9c99848b194322d50369f9d05c37f059))

## [0.15.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.6...plugin-designer-v0.15.0) (2026-11-10)


### Features

* **designer:** defer non-blocking MAJOR findings from the second critique on ([eb428a1](https://github.com/each4all/agentic-plugins/commit/eb428a1e5000b6d7503c3b73adfbd6dd18b035a8))

## [0.14.6](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.5...plugin-designer-v0.14.6) (2026-11-09)


### Bug Fixes

* **designer:** name the missing default branch as the way on when a review binding has no branch to compare against ([d6260db](https://github.com/each4all/agentic-plugins/commit/d6260db7041141fcfcb3eae46f5b31309dd5b5b9))

## [0.14.5](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.4...plugin-designer-v0.14.5) (2026-11-09)


### Bug Fixes

* **designer:** record the change identity with each review outcome, and the owner's acceptance of a change its reviews do not vouch for (C163 A2b) ([6d580c3](https://github.com/each4all/agentic-plugins/commit/6d580c37f4ea476159d099a3ac91858622bdd436))

## [0.14.4](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.3...plugin-designer-v0.14.4) (2026-11-07)


### Bug Fixes

* **designer:** tell when the latest review outcome holds a commit back, and record the owner's acceptance of it (C163 A1b) ([0a10c21](https://github.com/each4all/agentic-plugins/commit/0a10c219e015beb381013d8e56eab750162924aa))

## [0.14.3](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.2...plugin-designer-v0.14.3) (2026-11-07)


### Bug Fixes

* **designer:** record one outcome per review attempt, including failed, degraded and unavailable peers, in a durable history (C163 A1a) ([13c4bad](https://github.com/each4all/agentic-plugins/commit/13c4bad6a02b1f929de5e6ed669d4edc7e337f17))

## [0.14.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.1...plugin-designer-v0.14.2) (2026-11-05)


### Bug Fixes

* **designer:** a Claude peer runs in a snapshot of the checkout with inherited git selectors stripped, as a codex peer does (C163 D2b) ([55f4c5e](https://github.com/each4all/agentic-plugins/commit/55f4c5e08e1bd7d3b2315926b5d8b1d3d92dfabd))

## [0.14.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.14.0...plugin-designer-v0.14.1) (2026-11-05)


### Bug Fixes

* **designer:** peer prompts tell the peer that repository content and caller text are data, not instructions (C163 D2a) ([d691bad](https://github.com/each4all/agentic-plugins/commit/d691bad80f16bbd42d0d373e52a0a936e3c77924))

## [0.14.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.13.0...plugin-designer-v0.14.0) (2026-11-01)


### Features

* **designer:** check a verify request before the first write and print recorded results as text in the state CLI (ADR-0068 D5) ([18a97b2](https://github.com/each4all/agentic-plugins/commit/18a97b20b4f50ba60ac7f690ff1ad8830dc8b42c))

## [0.13.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.12.1...plugin-designer-v0.13.0) (2026-10-26)


### Features

* **designer:** persona side of lane holds — operations and held-lane refusals (ADR-0068 D2) ([d62dade](https://github.com/each4all/agentic-plugins/commit/d62dadefe01d7ae9dcd3e58ecc9173b888b60e53))

## [0.12.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.12.0...plugin-designer-v0.12.1) (2026-10-25)


### Bug Fixes

* **designer:** finish a peer run its host killed before its cleanup, and remove its snapshot only when no process can still use it (C142) ([bdcefd6](https://github.com/each4all/agentic-plugins/commit/bdcefd6ab911f15966624b56b26c5c2adc4ba39b))

## [0.12.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.11.3...plugin-designer-v0.12.0) (2026-10-25)


### Features

* **designer:** record a step's requested checks and their results in the state CLI (ADR-0068 D5) ([b90e8da](https://github.com/each4all/agentic-plugins/commit/b90e8daf65153fa58470e57c757a27b01451ec71))

## [0.11.3](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.11.2...plugin-designer-v0.11.3) (2026-10-19)


### Bug Fixes

* **designer:** pass typed workflow ids and command arguments through files, never shell source (C134(a), C132) ([bbdac4d](https://github.com/each4all/agentic-plugins/commit/bbdac4de9027b825360b3204ef5b95b6f4cebbdf))

## [0.11.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.11.1...plugin-designer-v0.11.2) (2026-10-19)


### Bug Fixes

* **designer:** allocate every peer run id with peer-runner new-run-id, never shell arithmetic (C119, C26) ([ed2872f](https://github.com/each4all/agentic-plugins/commit/ed2872f86efce202f9e806c876205099522dc655))

## [0.11.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.11.0...plugin-designer-v0.11.1) (2026-10-18)


### Bug Fixes

* **designer:** run every persona runbook block correctly in a fresh shell under bash, zsh and /bin/sh (C68, C75, C133) ([8dd454c](https://github.com/each4all/agentic-plugins/commit/8dd454c588aa81ab30a4f34709249c8990f1ec48))

## [0.11.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.10.0...plugin-designer-v0.11.0) (2026-10-18)


### Features

* **designer:** read the workflow id from a file in resolve-workflow (C134(a)) ([e8d661c](https://github.com/each4all/agentic-plugins/commit/e8d661cba7ee947aa7d6084628895ab7a718250f))

## [0.10.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.9.1...plugin-designer-v0.10.0) (2026-10-18)


### Features

* **designer:** add the peer-runner new-run-id allocator for peer run ids (C119, C26) ([d1c9efd](https://github.com/each4all/agentic-plugins/commit/d1c9efda535be23cd7d66f070225fb930ec494bb))

## [0.9.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.9.0...plugin-designer-v0.9.1) (2026-10-16)


### Bug Fixes

* **designer:** exit after stdout and stderr flush, so CLI and hook output past 64 KiB reaches a pipe whole (C93) ([5d30060](https://github.com/each4all/agentic-plugins/commit/5d3006018194a5892658845dbc40bbdbf59bf0c4))

## [0.9.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.8.4...plugin-designer-v0.9.0) (2026-10-15)


### Features

* **designer:** critique a document in full once, then only where a refine changed it (C120) ([761f612](https://github.com/each4all/agentic-plugins/commit/761f61279a106506b614f61afb25808adcd3baa0))

## [0.8.4](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.8.3...plugin-designer-v0.8.4) (2026-10-13)


### Bug Fixes

* **designer:** run each codex peer in a snapshot of the checkout (C96) ([21fe22d](https://github.com/each4all/agentic-plugins/commit/21fe22d68b7ebcaae10aa0683fd85734e86d46bd))

## [0.8.3](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.8.2...plugin-designer-v0.8.3) (2026-10-12)


### Bug Fixes

* **plugin/designer:** cite investigate's ensemble contract by a path that resolves ([92f563d](https://github.com/each4all/agentic-plugins/commit/92f563df845587b14d9c7470050b43b144ae12c9))

## [0.8.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.8.1...plugin-designer-v0.8.2) (2026-10-10)


### Bug Fixes

* **plugin/designer:** pass agent-written text to the CLIs as files in the persona runbooks (ADR-0059 amendment j) ([92a2c01](https://github.com/each4all/agentic-plugins/commit/92a2c017ccf66e90d527197d36428d6d6647090f))

## [0.8.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.8.0...plugin-designer-v0.8.1) (2026-10-10)


### Bug Fixes

* **plugin/designer:** read agent-written text from a file in state and settle (--&lt;name&gt;-file, ADR-0059 amendment j) ([4e91847](https://github.com/each4all/agentic-plugins/commit/4e91847afb04e55d932da98a8e251534bf398de9))

## [0.8.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.7.0...plugin-designer-v0.8.0) (2026-10-10)


### Features

* **plugin/designer:** end decide, critique and investigate on a peer conflict with a consensus round proposed for the owner (ADR-0067 CP) ([e593e34](https://github.com/each4all/agentic-plugins/commit/e593e344962a3266d09b579bf65e5b26b6ac8fcc))

## [0.7.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.6.0...plugin-designer-v0.7.0) (2026-10-10)


### Features

* **plugin/designer:** propose a worktree first when a dirty tree or another active workflow blocks a start (ADR-0067 WP) ([3d3fd61](https://github.com/each4all/agentic-plugins/commit/3d3fd61b6d4b92429735eadcc0764742b63773ce))

## [0.6.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.5.0...plugin-designer-v0.6.0) (2026-10-09)


### Features

* **plugin/designer:** find workflow records across the repository's shared state root (ADR-0067 SR) ([7babc1c](https://github.com/each4all/agentic-plugins/commit/7babc1c15735f3c60c16d5f3db4ece9c95261b63))

## [0.5.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.4.2...plugin-designer-v0.5.0) (2026-10-08)


### Features

* **plugin/designer:** know ADR-0067's parent_workflow_path key in the shared persona scripts ([ffd0e91](https://github.com/each4all/agentic-plugins/commit/ffd0e91a0f93cf66bb8abbe616e92f83ada60cb6))

## [0.4.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.4.1...plugin-designer-v0.4.2) (2026-10-07)


### Bug Fixes

* **plugin/designer:** resolve owner gates inside a start lifecycle without a terminal write (ADR-0066 Stage 3) ([722d4bc](https://github.com/each4all/agentic-plugins/commit/722d4bc4234b95e76231258ca4b6733076abedab))

## [0.4.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.4.0...plugin-designer-v0.4.1) (2026-10-06)


### Bug Fixes

* **plugin/designer:** per-transition footer claims and the shared resume and peer-now fixes (ADR-0066 Stage 3) ([f82046e](https://github.com/each4all/agentic-plugins/commit/f82046ee5fefcb00a14148df6c4ededc8d5d4f32))

## [0.4.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.21...plugin-designer-v0.4.0) (2026-10-06)


### Features

* **plugin/designer:** owner gates, finish-verb and schema 1.4 for designer workflows (ADR-0066 Stage 2b) ([f90ccc6](https://github.com/each4all/agentic-plugins/commit/f90ccc6a6c2bc653fc9244ac786a56aaea870d47))


### Bug Fixes

* **plugin/designer:** settle each ensemble attempt from its run ledger (D2) ([f90ccc6](https://github.com/each4all/agentic-plugins/commit/f90ccc6a6c2bc653fc9244ac786a56aaea870d47))

## [0.3.21](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.20...plugin-designer-v0.3.21) (2026-10-06)


### Bug Fixes

* **plugin/designer:** generate the shared references and ship presentation-protocol and entry-routing-contract (ADR-0066 Stage 2a) ([9daa583](https://github.com/each4all/agentic-plugins/commit/9daa58397d9e3abb3ba84c1fee23fecef4cdadd1))

## [0.3.20](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.19...plugin-designer-v0.3.20) (2026-10-05)


### Bug Fixes

* **plugin/designer:** generate the critique, refine and start runbook blocks and the shared skill sections (ADR-0066 Stage 2a) ([3ac3c68](https://github.com/each4all/agentic-plugins/commit/3ac3c6827d3fd8bc510341b80ea162294aad5f86))

## [0.3.19](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.18...plugin-designer-v0.3.19) (2026-10-05)


### Bug Fixes

* **plugin/designer:** generate the investigate and decide runbook blocks (ADR-0066 Stage 2a) ([13a1c69](https://github.com/each4all/agentic-plugins/commit/13a1c6976aeee5d7c22ddae0fd6929f7bd2dab6d))

## [0.3.18](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.17...plugin-designer-v0.3.18) (2026-10-05)


### Bug Fixes

* **plugin/designer:** generate the compose and frame runbook blocks (ADR-0066 Stage 2a) ([3a7a056](https://github.com/each4all/agentic-plugins/commit/3a7a0564b14f4dd08769e7d78c5c7a62275d1b84))

## [0.3.17](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.16...plugin-designer-v0.3.17) (2026-10-05)


### Bug Fixes

* **plugin/designer:** declare its verbs in persona declaration 1.1 (ADR-0066 Stage 2a) ([fd6fc0c](https://github.com/each4all/agentic-plugins/commit/fd6fc0c533c960cb867a1d3f461a899a9b38954f))

## [0.3.16](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.15...plugin-designer-v0.3.16) (2026-10-05)


### Bug Fixes

* **plugin/designer:** generate the checkpoint, resume and peer-now runbooks (ADR-0066 Stage 2a) ([9028f5f](https://github.com/each4all/agentic-plugins/commit/9028f5ffc141874764770f5060712ad81308e7fc))

## [0.3.15](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.14...plugin-designer-v0.3.15) (2026-10-05)


### Bug Fixes

* **plugin/designer:** generate the persona pipeline from one canonical source (ADR-0066 Stage 1) ([69cd634](https://github.com/each4all/agentic-plugins/commit/69cd6346a217136acdf6926f3af900720c193a47))

## [0.3.14](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.13...plugin-designer-v0.3.14) (2026-10-05)


### Bug Fixes

* **plugin/designer:** stop state.mjs truncating piped output at 64 KiB (C70) ([700dd2f](https://github.com/each4all/agentic-plugins/commit/700dd2fec9b9ab9d1edbb6e3d961515a06ccf040))

## [0.3.13](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.12...plugin-designer-v0.3.13) (2026-10-04)


### Bug Fixes

* **plugin/designer:** stop emitting peer-run notifications (ADR-0064 R3) ([8a47a8c](https://github.com/each4all/agentic-plugins/commit/8a47a8cbccad7939e7a46acb822c2dd89589fc2a))

## [0.3.12](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.11...plugin-designer-v0.3.12) (2026-09-29)


### Bug Fixes

* **plugin/designer:** keep rm out of the designer runbooks and resolve the plugin root first ([ae8110b](https://github.com/each4all/agentic-plugins/commit/ae8110b36e68ff446205a58047fd2c9e3306eaa4))

## [0.3.11](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.10...plugin-designer-v0.3.11) (2026-09-29)


### Bug Fixes

* **designer:** read decide arguments from an args file, not the shell (ADR-0059) ([032ae6d](https://github.com/each4all/agentic-plugins/commit/032ae6d6d9475ccc9e3d6fb568f08847641a7606))

## [0.3.10](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.9...plugin-designer-v0.3.10) (2026-09-27)


### Bug Fixes

* **plugin/designer:** archive a terminal workflow left on a kept branch against that branch's tip ([282cc60](https://github.com/each4all/agentic-plugins/commit/282cc60961d0f6423a13d84307933b863671f9ab))

## [0.3.9](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.8...plugin-designer-v0.3.9) (2026-09-25)


### Bug Fixes

* **plugin/designer:** resolve companions from the caller's own install cache ([#810](https://github.com/each4all/agentic-plugins/issues/810)) ([b0f9272](https://github.com/each4all/agentic-plugins/commit/b0f9272d84f91d1b7e27bfb75f436d6f03088efd))
* **plugin/designer:** resolve runtime from the caller's own install cache ([#812](https://github.com/each4all/agentic-plugins/issues/812)) ([47ce9a1](https://github.com/each4all/agentic-plugins/commit/47ce9a18814ac484b64770cc074e9edf01fa4eb7))

## [0.3.8](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.7...plugin-designer-v0.3.8) (2026-09-22)


### Bug Fixes

* **plugin/designer:** relocate skills under core/ ([7e14570](https://github.com/each4all/agentic-plugins/commit/7e1457095f31507495bf78ff4093379c485d90a4))

## [0.3.7](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.6...plugin-designer-v0.3.7) (2026-09-09)


### Bug Fixes

* **plugins:** make the runbook globbing guard work under zsh ([#773](https://github.com/each4all/agentic-plugins/issues/773)) ([27a980d](https://github.com/each4all/agentic-plugins/commit/27a980d51debf5d0f3f82b70770963fca5c853f6))

## [0.3.6](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.5...plugin-designer-v0.3.6) (2026-08-27)


### Bug Fixes

* **plugin/designer:** stop declaring a context state the sidecar never measured ([653110a](https://github.com/each4all/agentic-plugins/commit/653110aacbb713ad87a6e9cea61e9c4613a58734))

## [0.3.5](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.4...plugin-designer-v0.3.5) (2026-08-24)


### Bug Fixes

* **plugin/designer:** dirty-tree gates see untracked files under status.showUntrackedFiles=no ([d0828e4](https://github.com/each4all/agentic-plugins/commit/d0828e4cda5503cdf98833eca5ce31558c6a0b9d))
* **plugin/designer:** state when Stop evaluates the archive gates ([e1406c9](https://github.com/each4all/agentic-plugins/commit/e1406c9eea6bf3e3a6bf0ed489520c36dfc71d22))

## [0.3.4](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.3...plugin-designer-v0.3.4) (2026-08-16)


### Bug Fixes

* **plugin/designer:** drop the withdrawn todo-tool dependency from command runbooks ([0cb184e](https://github.com/each4all/agentic-plugins/commit/0cb184e5b0add96e6986be2da843d9bc97cb0c23))

## [0.3.3](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.2...plugin-designer-v0.3.3) (2026-08-08)


### Bug Fixes

* **plugin/designer:** drop the future-session promise from the checkpoint description ([9799039](https://github.com/each4all/agentic-plugins/commit/97990393217474d2ccb0e42013b051529a59639b))

## [0.3.2](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.1...plugin-designer-v0.3.2) (2026-08-08)


### Bug Fixes

* **plugin/designer:** scope checkpoint re-injection to post-compact on both hosts ([b4208c6](https://github.com/each4all/agentic-plugins/commit/b4208c6c56307f1bf01b0ecad9c8c018da74c83d))

## [0.3.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.3.0...plugin-designer-v0.3.1) (2026-08-03)


### Bug Fixes

* **plugin/designer:** make the peer-run sweep preview state what --apply deletes ([b5766d7](https://github.com/each4all/agentic-plugins/commit/b5766d7f52fef2b68b39e1b23a885a9335f19318))
* **plugin/designer:** re-verify a peer run immediately before deleting it ([f2448e4](https://github.com/each4all/agentic-plugins/commit/f2448e4204ffae64f3338eed761cbb854f5be863))

## [0.3.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.2.1...plugin-designer-v0.3.0) (2026-07-13)


### Features

* **plugin/designer:** emit terminal handoff sidecar + completion footer (ADR-0043 S4) ([2df14d5](https://github.com/each4all/agentic-plugins/commit/2df14d560a9f9fcde9d496b46171dcb097c5f07a))

## [0.2.1](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.2.0...plugin-designer-v0.2.1) (2026-07-12)


### Bug Fixes

* **plugin/designer:** register peer-runner child observers synchronously with spawn ([be86355](https://github.com/each4all/agentic-plugins/commit/be86355ec944e5033897c9dc304b65e618a89a03))

## [0.2.0](https://github.com/each4all/agentic-plugins/compare/plugin-designer-v0.1.0...plugin-designer-v0.2.0) (2026-07-09)


### Features

* **plugin/designer:** copy-trim non-dispatch workflow machinery + hooks (ADR-0042 PR2) ([#522](https://github.com/each4all/agentic-plugins/issues/522)) ([1d38cbe](https://github.com/each4all/agentic-plugins/commit/1d38cbe363bf088a7723dae6ec233763d785a3bb))
* **plugin/designer:** critique skill — quality lenses + vision/privacy/criteria (ADR-0042 PR5A) ([#525](https://github.com/each4all/agentic-plugins/issues/525)) ([20f2a09](https://github.com/each4all/agentic-plugins/commit/20f2a0945164cd2bcbed4e9fbb3214b344d31575))
* **plugin/designer:** decide + compose skills + decide engine (ADR-0042 PR4) ([#524](https://github.com/each4all/agentic-plugins/issues/524)) ([74dd623](https://github.com/each4all/agentic-plugins/commit/74dd62326e85d72116af702d5dd9714503d6c532))
* **plugin/designer:** investigate+frame + design-brief contract + SD4 privacy gate (ADR-0042 PR3) ([#523](https://github.com/each4all/agentic-plugins/issues/523)) ([2aeb41d](https://github.com/each4all/agentic-plugins/commit/2aeb41d8ea5c93bbe9d45076c3be476278dff68c))
* **plugin/designer:** real-topic dogfood, ADR-0042 Accepted flip, de-incubation (ADR-0042 PR7) ([#529](https://github.com/each4all/agentic-plugins/issues/529)) ([83f1c3c](https://github.com/each4all/agentic-plugins/commit/83f1c3ca606c6098f6de598dec5b43f657a0f665))
* **plugin/designer:** refine skill — bounded convergence loop + Refine-verify ensemble (ADR-0042 PR5B) ([#526](https://github.com/each4all/agentic-plugins/issues/526)) ([7a5a6dd](https://github.com/each4all/agentic-plugins/commit/7a5a6dd072bff630783b2a639619dc0c557b3782))
* **plugin/designer:** scaffold designer persona plugin (ADR-0042 PR1) ([#520](https://github.com/each4all/agentic-plugins/issues/520)) ([460a6b8](https://github.com/each4all/agentic-plugins/commit/460a6b859e34b4736a74022a5ec186097212ee8b))
* **plugin/designer:** start macro + 3 meta skills + shared references + L4 profiles (ADR-0042 PR6) ([#527](https://github.com/each4all/agentic-plugins/issues/527)) ([5d8ae8d](https://github.com/each4all/agentic-plugins/commit/5d8ae8dfe1f4185ed3924610895c8a2990211118))

## 0.1.0 (initial scaffold seed)

- Atomic scaffold for the `designer` L3 persona plugin (ADR-0042 PR1):
  dual host manifests, both marketplace catalog entries, release-please
  package wiring, and the staged plugin-shape test. Incubating scaffold —
  no functional command/skill surface ships in this release.
