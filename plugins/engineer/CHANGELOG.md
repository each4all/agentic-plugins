# Changelog

## [0.50.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.49.0...plugin-engineer-v0.50.0) (2026-12-22)


### Features

* **engineer:** continue the start lifecycle from phase to phase ([4153ba3](https://github.com/each4all/agentic-plugins/commit/4153ba363ec11625bde272f07117a74a422526eb))

## [0.49.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.48.0...plugin-engineer-v0.49.0) (2026-12-20)


### Features

* **engineer:** continue a verb chain interactively from the session advice ([76d9ed1](https://github.com/each4all/agentic-plugins/commit/76d9ed1e44cd04bcacd76a97444f68a43a81c093))
* **engineer:** read the start phase record phase_done ([9e27346](https://github.com/each4all/agentic-plugins/commit/9e2734665d205b7d5cfb26b5b9564727d650555e))


### Bug Fixes

* **engineer:** keep the entry guard free of positional parameters ([88b6390](https://github.com/each4all/agentic-plugins/commit/88b6390598f3ffcb9207e8b928757415a8474035))

## [0.48.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.47.0...plugin-engineer-v0.48.0) (2026-12-20)


### Features

* **engineer:** bound and record an interactive refine at two passes plus one the owner grants ([5227f9f](https://github.com/each4all/agentic-plugins/commit/5227f9f2ff16871b0b120799d0a74d6e78f87457))
* **engineer:** give critique and refine-verify prompts the Known limits list with stable qualified ids ([5c711de](https://github.com/each4all/agentic-plugins/commit/5c711de01ada0f2a4a26c441cee25d2f903cb2c6))
* **engineer:** record the start lifecycle's critique phase in the review ledger ([d211518](https://github.com/each4all/agentic-plugins/commit/d2115180fd16943bcb76b1e845130858b55fa9d0))
* **engineer:** resolve the refine cap through its own gate writer, proving each deferred limit before the commit ([45f6778](https://github.com/each4all/agentic-plugins/commit/45f67782699bb2d4a1f5931585bd40dc9bdf11df))
* **engineer:** run the start lifecycle's refine phase as a bounded refine run, one batch per pass ([f30b5e1](https://github.com/each4all/agentic-plugins/commit/f30b5e1564ab2eca4197e4ee90418ee0fbb94f32))


### Bug Fixes

* **engineer:** keep the Known limits read's fallback on a line of its own ([6e17c81](https://github.com/each4all/agentic-plugins/commit/6e17c81e159e6d144bfbf5ad2ddee585cfef8ce8))
* take document exit (b) on the feeding critique after two batches rejected entirely ([#1158](https://github.com/each4all/agentic-plugins/issues/1158)) ([12febcb](https://github.com/each4all/agentic-plugins/commit/12febcb8c6da65772bfcabe4bdf40a0b67a67da3))

## [0.47.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.46.0...plugin-engineer-v0.47.0) (2026-12-14)


### Features

* **engineer:** record refine-cap known limits in a ledger and reconcile them when their findings resolve ([6e5f82b](https://github.com/each4all/agentic-plugins/commit/6e5f82bef2c580e5ed754c6f67cf3b79412e40fe))
* **engineer:** undo rejected refine rows from a recorded batch with a git rollback that proves each write ([aecaba7](https://github.com/each4all/agentic-plugins/commit/aecaba7a6dce50472a1805ca7fee5c16579a06a8))
* **engineer:** write a document's Known limits section by stable id without breaking its review binding ([4b355d4](https://github.com/each4all/agentic-plugins/commit/4b355d40a47ce6bf36be2fa45355c926c5d85135))
* **engineer:** write and read a code change's Known limits in its commit body, refusing a landed subject that hides a package ([5d46221](https://github.com/each4all/agentic-plugins/commit/5d462213260477bfc8d488a698ce89e3410ef06e))


### Bug Fixes

* **engineer:** keep the review ledger when a critique follows a Known limits write ([d7dad89](https://github.com/each4all/agentic-plugins/commit/d7dad893ea94db1530c4b0e66ec87f096e7f5ce9))

## [0.46.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.45.0...plugin-engineer-v0.46.0) (2026-12-10)


### Features

* **engineer:** answer whether an interactive chain continues with one read-only continue-check ([4648a8a](https://github.com/each4all/agentic-plugins/commit/4648a8aa3ee01ad7368764bfd50a7f17225d8178))

## [0.45.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.44.0...plugin-engineer-v0.45.0) (2026-12-10)


### Features

* **engineer:** record the next step's detail and compare a continued step's first write and commit ([999d5b9](https://github.com/each4all/agentic-plugins/commit/999d5b92bb33a3061714dd7bafe5571956f256f6))

## [0.44.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.43.0...plugin-engineer-v0.44.0) (2026-12-09)


### Features

* **engineer:** add the session field to every next-action proposal ([919ecd3](https://github.com/each4all/agentic-plugins/commit/919ecd33ff8d0d56e258338ae78ea5ea15d1ef33))
* **engineer:** claim a continued step with a bounded budget ([25cb7c5](https://github.com/each4all/agentic-plugins/commit/25cb7c5cee805de131076c6b9e822fd6b12a8ef9))
* **engineer:** count interactive critique rounds and dispose of findings at the cap ([ef1f2c3](https://github.com/each4all/agentic-plugins/commit/ef1f2c3c42c51db1f3f3ab9f6c0dbe4b1371f974))
* **engineer:** record the direction approval and the within-direction plan mark ([e809351](https://github.com/each4all/agentic-plugins/commit/e809351415698e4052ef887ce8af61aef4d0d07b))
* **engineer:** record the next-step session advice beside a commit next step ([a6e0e9d](https://github.com/each4all/agentic-plugins/commit/a6e0e9dfdf42757169cf35e1d69e7627a83a2974))


### Bug Fixes

* **engineer:** let state.mjs alone read the autopilot variable for the continuation level ([ed5aafd](https://github.com/each4all/agentic-plugins/commit/ed5aafd9724dc7fb7fc3f5b79dce66d665896f23))

## [0.43.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.42.0...plugin-engineer-v0.43.0) (2026-12-07)


### Features

* add the refine-run record that bounds an interactive refine loop (ADR-0073 S2) ([#1126](https://github.com/each4all/agentic-plugins/issues/1126)) ([1b253c7](https://github.com/each4all/agentic-plugins/commit/1b253c735de002805eddc181f055446cc79a7d02))
* **engineer:** read the ADR-0074 continuation records before any writer emits them ([a8661d4](https://github.com/each4all/agentic-plugins/commit/a8661d42d906612c5b3ea144eacbea0a09e191b6))

## [0.42.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.41.0...plugin-engineer-v0.42.0) (2026-12-05)


### Features

* read the refine-cap owner gate everywhere and refuse it in every generic writer (ADR-0073 S1) ([#1124](https://github.com/each4all/agentic-plugins/issues/1124)) ([f8b9e07](https://github.com/each4all/agentic-plugins/commit/f8b9e0711d3a74977e260182e27de66d09921ff5))

## [0.41.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.40.0...plugin-engineer-v0.41.0) (2026-12-04)


### Features

* **engineer:** defer open MAJOR findings at the autopilot critique cap ([57ae078](https://github.com/each4all/agentic-plugins/commit/57ae078f2bf4b35ba66db04139849e342f6919fa))

## [0.40.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.39.4...plugin-engineer-v0.40.0) (2026-12-02)


### Features

* **engineer:** record a critique's structured outcome under autopilot ([f28815a](https://github.com/each4all/agentic-plugins/commit/f28815a433ecb64882d49c973228913918919621))

## [0.39.4](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.39.3...plugin-engineer-v0.39.4) (2026-12-02)


### Bug Fixes

* **engineer:** keep Windows Codex hooks from running node out of the checkout ([5c45b48](https://github.com/each4all/agentic-plugins/commit/5c45b4896e02f057dfa9ace06622bb787615bd1f))

## [0.39.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.39.2...plugin-engineer-v0.39.3) (2026-12-02)


### Bug Fixes

* **engineer:** carry a reviewed change across a base move merged into the branch ([f2716ac](https://github.com/each4all/agentic-plugins/commit/f2716ac706df5b73710d7010a6d6cd0a09e0378e))
* **plugin/engineer:** run the Codex hooks on Windows through commandWindows ([dc9276c](https://github.com/each4all/agentic-plugins/commit/dc9276c2c49ea9018ec1cc037ef7937a03d2ad08))

## [0.39.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.39.1...plugin-engineer-v0.39.2) (2026-11-29)


### Bug Fixes

* **engineer:** drop the autopilot probe compatibility sentence from compose.md ([#1099](https://github.com/each4all/agentic-plugins/issues/1099)) ([d4614fe](https://github.com/each4all/agentic-plugins/commit/d4614fe2d1c9f6b0358e674c41c8a77307071d37))

## [0.39.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.39.0...plugin-engineer-v0.39.1) (2026-11-29)


### Bug Fixes

* **engineer:** point autopilot commit guidance at subject files, not suggestions ([ab6818f](https://github.com/each4all/agentic-plugins/commit/ab6818f041eb9519549ef87e4c080d7470655834))
* **engineer:** refuse to resume an ended start and read the resume profile from a file ([acb0bd9](https://github.com/each4all/agentic-plugins/commit/acb0bd95606b5d1cfc4141bcdadf4428ef7470f0))
* **engineer:** resolve decide arguments before any workflow write and name the three ensemble outcomes ([3c8e1b8](https://github.com/each4all/agentic-plugins/commit/3c8e1b8b7296e96e6a43750d84a77f5e3390be6e))

## [0.39.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.38.0...plugin-engineer-v0.39.0) (2026-11-27)


### Features

* **engineer:** release runbook text and operation directories through tmpdir-release ([b2a39c7](https://github.com/each4all/agentic-plugins/commit/b2a39c74e1e12fa143e9ff2857bdca6f8892b78d))

## [0.38.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.37.1...plugin-engineer-v0.38.0) (2026-11-26)


### Features

* **engineer:** add the tmpdir-make, tmpdir-release and tmpdir-list state subcommands ([441c7c1](https://github.com/each4all/agentic-plugins/commit/441c7c197665d8775108cee814e7437c5621a9af))


### Bug Fixes

* **engineer:** compare macOS process start times read in the C locale and UTC ([62e913f](https://github.com/each4all/agentic-plugins/commit/62e913fc09fe446371a6a2ced67266a28a92c4ff))
* **engineer:** stop a peer run's leftover descendants at run end and snapshot reclaim ([564502e](https://github.com/each4all/agentic-plugins/commit/564502e35460861c3dbdfb6c6f4b6ed92f2a108a))

## [0.37.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.37.0...plugin-engineer-v0.37.1) (2026-11-13)


### Bug Fixes

* **engineer:** say the always-max ensemble runs the peer at its host's configured effort ([c4dbc2a](https://github.com/each4all/agentic-plugins/commit/c4dbc2a093ca5d35819a5d16afed9de04ddfd670))

## [0.37.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.36.1...plugin-engineer-v0.37.0) (2026-11-13)


### Features

* **engineer:** commit with worker-written body files and refuse release-routing body lines ([18d7d4f](https://github.com/each4all/agentic-plugins/commit/18d7d4f77c99dd80226f362b9f2934c0c5a92541))

## [0.36.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.36.0...plugin-engineer-v0.36.1) (2026-11-10)


### Bug Fixes

* **engineer:** cut the six verb runbooks to what each step acts on and move finalize rationale and rare cases to a verb-finalize reference ([0963f0f](https://github.com/each4all/agentic-plugins/commit/0963f0f84d32cbdda31ca0ca6868cbda40dcb16a))

## [0.36.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.35.0...plugin-engineer-v0.36.0) (2026-11-10)


### Features

* **engineer:** cap a verify request's mutation cases and stop asking for the whole suite between refines ([30340ce](https://github.com/each4all/agentic-plugins/commit/30340ce888be9b41794b6bf3da5f3d6ba54c5849))

## [0.35.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.7...plugin-engineer-v0.35.0) (2026-11-10)


### Features

* **engineer:** defer non-blocking MAJOR findings from the second critique on and cap critique rounds per subtask ([4ee2695](https://github.com/each4all/agentic-plugins/commit/4ee2695b31f0e46ad081c4fd8fa7667acbb2f0c4))

## [0.34.7](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.6...plugin-engineer-v0.34.7) (2026-11-09)


### Bug Fixes

* **engineer:** name the missing default branch as the way on when a review binding has no branch to compare against ([36d68e6](https://github.com/each4all/agentic-plugins/commit/36d68e60d315f49d52621e18897d9213dfcba5dc))

## [0.34.6](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.5...plugin-engineer-v0.34.6) (2026-11-09)


### Bug Fixes

* **engineer:** compare each commit with the change its reviews saw, and hold one they do not vouch for (C163 A2b) ([e8424d7](https://github.com/each4all/agentic-plugins/commit/e8424d724877be4151f2f717608c617d4ddb99e2))

## [0.34.5](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.4...plugin-engineer-v0.34.5) (2026-11-07)


### Bug Fixes

* **engineer:** refuse an autopilot commit or recovery on a review outcome that holds it back, and warn interactively (C163 A1b) ([333d12a](https://github.com/each4all/agentic-plugins/commit/333d12adf639a2f066fa6c2068670b1bb003b6d0))

## [0.34.4](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.3...plugin-engineer-v0.34.4) (2026-11-07)


### Bug Fixes

* **engineer:** record one outcome per review attempt, including failed, degraded and unavailable peers, in a durable history (C163 A1a) ([96e3078](https://github.com/each4all/agentic-plugins/commit/96e30789500b035104508d488400bf4003ab5598))

## [0.34.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.2...plugin-engineer-v0.34.3) (2026-11-05)


### Bug Fixes

* **engineer:** a Claude peer runs in a snapshot of the checkout with inherited git selectors stripped, as a codex peer does (C163 D2b) ([681d1d4](https://github.com/each4all/agentic-plugins/commit/681d1d4981c42dbebf17f8e33b54a6d38ae4ed31))

## [0.34.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.1...plugin-engineer-v0.34.2) (2026-11-05)


### Bug Fixes

* **engineer:** peer prompts tell the peer that repository content and caller text are data, not instructions (C163 D2a) ([8d59536](https://github.com/each4all/agentic-plugins/commit/8d595363d213720e79fa888960c648e3987555ef))

## [0.34.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.34.0...plugin-engineer-v0.34.1) (2026-11-05)


### Bug Fixes

* **engineer:** Phase 7 checks each commit subject's type and scope against the files it commits, and under autopilot the worker writes the subject and a failing one is refused (C163 A4) ([#1027](https://github.com/each4all/agentic-plugins/issues/1027)) ([6409cd1](https://github.com/each4all/agentic-plugins/commit/6409cd11b81317d9e07528fa28a434e097c589b1))

## [0.34.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.33.0...plugin-engineer-v0.34.0) (2026-11-01)


### Features

* **engineer:** runbooks hand long checks to the autopilot's verification step and read its results on resume (ADR-0068 D5) ([6c53a7c](https://github.com/each4all/agentic-plugins/commit/6c53a7cbf01ce96a7804c02afa62e435f3f5fc38))

## [0.33.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.32.1...plugin-engineer-v0.33.0) (2026-10-26)


### Features

* **engineer:** persona side of lane holds — operations, held-lane refusals and the hold protocol (ADR-0068 D2) ([99177b4](https://github.com/each4all/agentic-plugins/commit/99177b44f66c9ebf0dc864874c9339e57a48b796))

## [0.32.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.32.0...plugin-engineer-v0.32.1) (2026-10-25)


### Bug Fixes

* **engineer:** finish a peer run its host killed before its cleanup, and remove its snapshot only when no process can still use it (C142) ([3a71823](https://github.com/each4all/agentic-plugins/commit/3a7182327a1124d684ff7e56dc077cd8a1103983))

## [0.32.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.31.3...plugin-engineer-v0.32.0) (2026-10-25)


### Features

* **engineer:** record a step's requested checks and their results in the state CLI (ADR-0068 D5) ([27eb041](https://github.com/each4all/agentic-plugins/commit/27eb041e04ca5220a1447418fcae07ce43da6200))

## [0.31.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.31.2...plugin-engineer-v0.31.3) (2026-10-19)


### Bug Fixes

* **engineer:** pass typed workflow ids and command arguments through files, never shell source (C134(a), C132) ([11d5669](https://github.com/each4all/agentic-plugins/commit/11d5669e87d3674c22f85da29ab913ddb365cfc8))

## [0.31.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.31.1...plugin-engineer-v0.31.2) (2026-10-19)


### Bug Fixes

* **engineer:** allocate every peer run id with peer-runner new-run-id, never shell arithmetic (C119, C26) ([0e712f0](https://github.com/each4all/agentic-plugins/commit/0e712f05a84ab47dafcd8bfb8d67cd6aad71b3b7))

## [0.31.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.31.0...plugin-engineer-v0.31.1) (2026-10-18)


### Bug Fixes

* **engineer:** run every persona runbook block correctly in a fresh shell under bash, zsh and /bin/sh (C68, C75, C133) ([8cac007](https://github.com/each4all/agentic-plugins/commit/8cac007d9f964f9fc9dcfda34a434560b4caec69))

## [0.31.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.30.0...plugin-engineer-v0.31.0) (2026-10-18)


### Features

* **engineer:** read the workflow id from a file in resolve-workflow (C134(a)) ([edcf4e4](https://github.com/each4all/agentic-plugins/commit/edcf4e4dfe727bff60394f02525a8ebc78971596))

## [0.30.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.29.1...plugin-engineer-v0.30.0) (2026-10-18)


### Features

* **engineer:** add the peer-runner new-run-id allocator for peer run ids (C119, C26) ([2448b0e](https://github.com/each4all/agentic-plugins/commit/2448b0e5e479ba6f66412fee529175a38c0eb4a3))

## [0.29.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.29.0...plugin-engineer-v0.29.1) (2026-10-16)


### Bug Fixes

* **engineer:** exit after stdout and stderr flush, so CLI and hook output past 64 KiB reaches a pipe whole (C93) ([93d3e3e](https://github.com/each4all/agentic-plugins/commit/93d3e3e24f0930775004e725af9d8ff0b2084320))

## [0.29.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.5...plugin-engineer-v0.29.0) (2026-10-15)


### Features

* **engineer:** critique a document in full once, then only where a refine changed it (C120) ([5d2b9ef](https://github.com/each4all/agentic-plugins/commit/5d2b9ef781761df57c4673a858dc98a0ecb3740f))

## [0.28.5](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.4...plugin-engineer-v0.28.5) (2026-10-14)


### Bug Fixes

* **engineer:** commit staged deletions, renames and submodule moves in Phase 7 (C84, C90) ([032c910](https://github.com/each4all/agentic-plugins/commit/032c910a50e03537eab0aa8494b3f37656531f27))

## [0.28.4](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.3...plugin-engineer-v0.28.4) (2026-10-13)


### Bug Fixes

* **engineer:** tell an autopilot worker that its finished report ends the step (C127) ([391c471](https://github.com/each4all/agentic-plugins/commit/391c471cb0dac9d65873daaa0a469eb8bd05d0b3))

## [0.28.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.2...plugin-engineer-v0.28.3) (2026-10-13)


### Bug Fixes

* **engineer:** run each codex peer in a snapshot of the checkout (C96) ([dd472a7](https://github.com/each4all/agentic-plugins/commit/dd472a7703eb440517c43fe9c50bfb4929ea802c))

## [0.28.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.1...plugin-engineer-v0.28.2) (2026-10-10)


### Bug Fixes

* **plugin/engineer:** pass agent-written text to the CLIs as files in the persona runbooks (ADR-0059 amendment j) ([e90bf1c](https://github.com/each4all/agentic-plugins/commit/e90bf1c8fbd7fc7fd60f35c8a0b7e17512d27b01))

## [0.28.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.28.0...plugin-engineer-v0.28.1) (2026-10-10)


### Bug Fixes

* **plugin/engineer:** read agent-written text from a file in state, settle and Phase 7 (--&lt;name&gt;-file, ADR-0059 amendment j) ([b94ff58](https://github.com/each4all/agentic-plugins/commit/b94ff58c8350a3a6f7ab186fdd60ace2c132d03a))

## [0.28.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.27.0...plugin-engineer-v0.28.0) (2026-10-10)


### Features

* **plugin/engineer:** end decide, critique and investigate on a peer conflict with a consensus round proposed for the owner (ADR-0067 CP) ([8265e18](https://github.com/each4all/agentic-plugins/commit/8265e18bc9de8d3e57b8c765359f50bddb8f6d05))

## [0.27.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.26.0...plugin-engineer-v0.27.0) (2026-10-10)


### Features

* **plugin/engineer:** propose a worktree first when a dirty tree or another active workflow blocks a start (ADR-0067 WP) ([4dcdf19](https://github.com/each4all/agentic-plugins/commit/4dcdf19a0cda1fc786e4f13e37ef79f281c612f3))

## [0.26.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.25.0...plugin-engineer-v0.26.0) (2026-10-09)


### Features

* **plugin/engineer:** find workflow records across the repository's shared state root, and record each dispatched child's selection (ADR-0067 SR) ([cd4ba19](https://github.com/each4all/agentic-plugins/commit/cd4ba1970a79aee87e77c5be5742707180c102c2))

## [0.25.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.9...plugin-engineer-v0.25.0) (2026-10-08)


### Features

* **plugin/engineer:** record the macro file's path and write back through it (ADR-0067 PL) ([1fd1bcf](https://github.com/each4all/agentic-plugins/commit/1fd1bcf6b7517a69629d990f6a2145905ceafbf5))

## [0.24.9](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.8...plugin-engineer-v0.24.9) (2026-10-07)


### Bug Fixes

* **plugin/engineer:** generate start, commit and the shared references from the canonical persona pipeline (ADR-0066 Stage 3) ([066963d](https://github.com/each4all/agentic-plugins/commit/066963d791d5c153eed7478addfea3a5d5f893ec))

## [0.24.8](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.7...plugin-engineer-v0.24.8) (2026-10-06)


### Bug Fixes

* **plugin/engineer:** generate engineer's scripts and six verb runbooks from the canonical persona pipeline (ADR-0066 Stage 3) ([731d368](https://github.com/each4all/agentic-plugins/commit/731d368ddb785f7abce34c10a823b9844156cc1b))

## [0.24.7](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.6...plugin-engineer-v0.24.7) (2026-10-05)


### Bug Fixes

* **plugin/engineer:** read persona declaration 1.2 in the generated loader (ADR-0066 Stage 2a) ([13b22f2](https://github.com/each4all/agentic-plugins/commit/13b22f2949faf29f2a9b8850ac331be3bf5c7eb6))

## [0.24.6](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.5...plugin-engineer-v0.24.6) (2026-10-05)


### Bug Fixes

* **plugin/engineer:** read persona declaration 1.1 in the generated loader (ADR-0066 Stage 2a) ([e91d4d8](https://github.com/each4all/agentic-plugins/commit/e91d4d8fa3b596607b3304a7be7dbafac615c316))

## [0.24.5](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.4...plugin-engineer-v0.24.5) (2026-10-05)


### Bug Fixes

* **plugin/engineer:** generate the persona pipeline from one canonical source (ADR-0066 Stage 1) ([c5a6f71](https://github.com/each4all/agentic-plugins/commit/c5a6f7133245b3c391e7fccfe4b1dc408de8e4ba))

## [0.24.4](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.3...plugin-engineer-v0.24.4) (2026-10-05)


### Bug Fixes

* **plugin/engineer:** point start's worktree route at runtime:worktree plan (WT) ([#876](https://github.com/each4all/agentic-plugins/issues/876)) ([7c40181](https://github.com/each4all/agentic-plugins/commit/7c40181cb64a10a37eebbf17a9f16ea84b951809))

## [0.24.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.2...plugin-engineer-v0.24.3) (2026-10-05)


### Bug Fixes

* **plugin/engineer:** stop state.mjs truncating piped output at 64 KiB (C70) ([cbb2887](https://github.com/each4all/agentic-plugins/commit/cbb2887d88f949b9a59c26504bf0d3d89446a684))

## [0.24.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.1...plugin-engineer-v0.24.2) (2026-10-04)


### Bug Fixes

* **plugin/engineer:** stop emitting peer-run notifications (ADR-0064 R3) ([c63408e](https://github.com/each4all/agentic-plugins/commit/c63408e1e52b2e7bde195d8b4114d437a8f403fa))
* **plugin/engineer:** treat a step report taken while autopilot waits as provisional ([5954320](https://github.com/each4all/agentic-plugins/commit/595432062d3d858c8c9ef61dcfa696eb8dc9126a))
* **plugin/orchestrator:** tell autopilot workers only their last step report counts ([ef0090a](https://github.com/each4all/agentic-plugins/commit/ef0090af905092d1118a48212e4743e9e75b7a30))

## [0.24.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.24.0...plugin-engineer-v0.24.1) (2026-10-04)


### Bug Fixes

* **plugin/engineer:** stop routing runtime questions to the retired runtime:cutover ([#856](https://github.com/each4all/agentic-plugins/issues/856)) ([59c297d](https://github.com/each4all/agentic-plugins/commit/59c297de49f6b5864a73bc42b07f1f0d53f5ccd5))

## [0.24.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.23.0...plugin-engineer-v0.24.0) (2026-10-01)


### Features

* **plugin/engineer:** add autopilot verb deltas and /engineer:commit (ADR-0063 S3+S4) ([#847](https://github.com/each4all/agentic-plugins/issues/847)) ([4d28e2a](https://github.com/each4all/agentic-plugins/commit/4d28e2a0c3eee1568c4cc46a7b98a257e2d48caf))

## [0.23.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.22.3...plugin-engineer-v0.23.0) (2026-09-30)


### Features

* **plugin/engineer:** add schema 1.4 next_step and awaiting_owner fields (ADR-0063 S1) ([#841](https://github.com/each4all/agentic-plugins/issues/841)) ([1d4cd80](https://github.com/each4all/agentic-plugins/commit/1d4cd80a868d52a1d7b2498fe026e41b73356649))

## [0.22.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.22.2...plugin-engineer-v0.22.3) (2026-09-29)


### Bug Fixes

* **plugin/engineer:** keep rm out of the engineer runbooks and resolve the plugin root first ([74a965b](https://github.com/each4all/agentic-plugins/commit/74a965bd77b7a42549d9b1bd0c2fcb05bf40b25c))

## [0.22.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.22.1...plugin-engineer-v0.22.2) (2026-09-29)


### Bug Fixes

* **engineer:** read decide and start arguments from an args file, not the shell (ADR-0059) ([17d540b](https://github.com/each4all/agentic-plugins/commit/17d540bea35f6f724325bbb4be08a407b76d2364))

## [0.22.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.22.0...plugin-engineer-v0.22.1) (2026-09-28)


### Bug Fixes

* **plugin/engineer:** stop routing runtime questions to the removed runtime:compat ([b5e03e9](https://github.com/each4all/agentic-plugins/commit/b5e03e9f65965c02d5262e9a6591ead06d24107e))

## [0.22.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.11...plugin-engineer-v0.22.0) (2026-09-27)


### ⚠ BREAKING CHANGES

* **plugin/engineer:** note the terminal commit on the macro instead of completing the subtask

### Bug Fixes

* **plugin/engineer:** archive a terminal workflow left on a kept branch against that branch's tip ([622ab44](https://github.com/each4all/agentic-plugins/commit/622ab44d58f042e983987163d98b86686e30aac4))
* **plugin/engineer:** note the terminal commit on the macro instead of completing the subtask ([4a66ee8](https://github.com/each4all/agentic-plugins/commit/4a66ee83bfea648be237f8e67f884d9b48b99cc8))

## [0.21.11](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.10...plugin-engineer-v0.21.11) (2026-09-25)


### Bug Fixes

* **plugin/engineer:** resolve companions from the caller's own install cache ([#810](https://github.com/each4all/agentic-plugins/issues/810)) ([861aa21](https://github.com/each4all/agentic-plugins/commit/861aa2180b9232d11de3270e5cfacde0b5c18bc4))
* **plugin/engineer:** resolve siblings from the caller's own install cache ([#812](https://github.com/each4all/agentic-plugins/issues/812)) ([4b5ad75](https://github.com/each4all/agentic-plugins/commit/4b5ad750951ef3702de6ec8ecc7bcf336fd260c9))

## [0.21.10](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.9...plugin-engineer-v0.21.10) (2026-09-22)


### Bug Fixes

* **plugin/engineer:** point three shipped references at the relocated root ([478d4ca](https://github.com/each4all/agentic-plugins/commit/478d4ca5c39f2d015042dd1027066bf74f8aabbf))

## [0.21.9](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.8...plugin-engineer-v0.21.9) (2026-09-22)


### Bug Fixes

* **plugin/engineer:** relocate skills under core/ ([9702f62](https://github.com/each4all/agentic-plugins/commit/9702f622743fde832b341ccf5e8146d4bfc1b44b))

## [0.21.8](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.7...plugin-engineer-v0.21.8) (2026-09-09)


### Bug Fixes

* **plugins:** make the runbook globbing guard work under zsh ([#773](https://github.com/each4all/agentic-plugins/issues/773)) ([27a980d](https://github.com/each4all/agentic-plugins/commit/27a980d51debf5d0f3f82b70770963fca5c853f6))

## [0.21.7](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.6...plugin-engineer-v0.21.7) (2026-08-27)


### Bug Fixes

* **plugin/engineer:** stop declaring a context state the sidecar never measured ([9fa6aa7](https://github.com/each4all/agentic-plugins/commit/9fa6aa73608e78cbb8c09892c9d3005ebf0dcc61))

## [0.21.6](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.5...plugin-engineer-v0.21.6) (2026-08-24)


### Bug Fixes

* **plugin/engineer:** dirty-tree gates see untracked files under status.showUntrackedFiles=no ([0f3f50b](https://github.com/each4all/agentic-plugins/commit/0f3f50beda1b3b321a5d80c7b125cf3ddb869541))
* **plugin/engineer:** state when Stop evaluates the archive gates ([13cbcfc](https://github.com/each4all/agentic-plugins/commit/13cbcfc93938447c316413b0ae4524b59c45e139))

## [0.21.5](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.4...plugin-engineer-v0.21.5) (2026-08-16)


### Bug Fixes

* **plugin/engineer:** drop the withdrawn todo-tool dependency from command runbooks ([feeeafb](https://github.com/each4all/agentic-plugins/commit/feeeafb20fa23acaf4aa7026a16385a6c344d31a))

## [0.21.4](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.3...plugin-engineer-v0.21.4) (2026-08-08)


### Bug Fixes

* **plugin/engineer:** drop the future-session promise from the checkpoint description and correct the hook README ([a7ef410](https://github.com/each4all/agentic-plugins/commit/a7ef410016aab277bd70f1d8907fae3fb7d26a32))

## [0.21.3](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.2...plugin-engineer-v0.21.3) (2026-08-08)


### Bug Fixes

* **plugin/engineer:** correct the Codex resolver reason and the checkpoint re-injection scope ([#678](https://github.com/each4all/agentic-plugins/issues/678)) ([595cba6](https://github.com/each4all/agentic-plugins/commit/595cba621c1b1534853137c13806066e1ebbd4af))

## [0.21.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.1...plugin-engineer-v0.21.2) (2026-08-08)


### Bug Fixes

* **plugin/runtime:** bring packaged skill descriptions under the Codex cap and gate the rule set ([#671](https://github.com/each4all/agentic-plugins/issues/671)) ([106a7bf](https://github.com/each4all/agentic-plugins/commit/106a7bf88a584d00ce9e7fcbbba267de74e951da))

## [0.21.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.21.0...plugin-engineer-v0.21.1) (2026-08-03)


### Bug Fixes

* **plugin/engineer:** make the peer-run sweep preview state what --apply deletes ([d2ead17](https://github.com/each4all/agentic-plugins/commit/d2ead172e03aac042cb258a8eaa8d01d6ac5614c))
* **plugin/engineer:** re-verify a peer run immediately before deleting it ([1abcdae](https://github.com/each4all/agentic-plugins/commit/1abcdae013fcbd9db9224e0a1c67d28bac657950))

## [0.21.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.20.1...plugin-engineer-v0.21.0) (2026-07-13)


### Features

* **plugin/engineer:** name phase and failed gates in terminal completion flags ([85bbd3d](https://github.com/each4all/agentic-plugins/commit/85bbd3d0955021fa09326d507e769732bf55c1da))

## [0.20.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.20.0...plugin-engineer-v0.20.1) (2026-07-12)


### Bug Fixes

* **plugin/engineer:** register peer-runner child observers synchronously with spawn ([3dd7180](https://github.com/each4all/agentic-plugins/commit/3dd7180cb25639975c946603ddbf8dd3b7d31c24))

## [0.20.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.19.0...plugin-engineer-v0.20.0) (2026-07-04)


### Features

* **plugin/engineer:** emit ADR-0040 §5 peer-run terminal self-sensor notifications ([1761b50](https://github.com/each4all/agentic-plugins/commit/1761b5046f382ee534d976bc98730ba1af874afc))

## [0.19.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.18.0...plugin-engineer-v0.19.0) (2026-07-02)


### Features

* **plugin/engineer:** code-emit the completion footer on the terminal path (ADR-0039 engineer-wire) ([#464](https://github.com/each4all/agentic-plugins/issues/464)) ([2abc35e](https://github.com/each4all/agentic-plugins/commit/2abc35e03d872a3a2b7618f55704359771b62e8c))

## [0.18.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.17.0...plugin-engineer-v0.18.0) (2026-06-23)


### Features

* **plugin/engineer:** ADR-0031 activation sidecar — fire session-handoff from set-terminal ([#428](https://github.com/each4all/agentic-plugins/issues/428)) ([5baf201](https://github.com/each4all/agentic-plugins/commit/5baf20156aed565e969b44932beaa1353e551c90))
* **plugin/engineer:** ADR-0031 hook backstop — late re-surface session-handoff from Stop/SessionStart ([#433](https://github.com/each4all/agentic-plugins/issues/433)) ([5bc96e6](https://github.com/each4all/agentic-plugins/commit/5bc96e62bac6db037fb78385e56b69ab9b6c9b4c))

## [0.17.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.16.0...plugin-engineer-v0.17.0) (2026-06-05)


### Features

* **plugin/engineer:** mirror ADR-0031 session-handoff preflight into Codex verb skills ([#386](https://github.com/each4all/agentic-plugins/issues/386)) ([ea24c67](https://github.com/each4all/agentic-plugins/commit/ea24c678606603d46e502e3bd36f0fd148c9efe0))

## [0.16.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.15.0...plugin-engineer-v0.16.0) (2026-06-04)


### Features

* **plugin/engineer:** ADR-0031 branch-deletion orphan sweep for Stop-archive ([#383](https://github.com/each4all/agentic-plugins/issues/383)) ([74943c4](https://github.com/each4all/agentic-plugins/commit/74943c468e3850ee93f9c9d2a9fcf39ea73e474c))

## [0.15.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.14.0...plugin-engineer-v0.15.0) (2026-06-04)


### Features

* **plugin/engineer:** ADR-0031 session-level handoff projection (engineer-wiring) ([#380](https://github.com/each4all/agentic-plugins/issues/380)) ([2f4b4b0](https://github.com/each4all/agentic-plugins/commit/2f4b4b0c9f79f0745d2230f5530aa6e9b1db23ca))

## [0.14.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.13.0...plugin-engineer-v0.14.0) (2026-06-02)


### Features

* **plugin/engineer:** surface a compact multi-axis lens at non-decide-verb 2+-branch points (ADR-0029 PR-C §2) ([#366](https://github.com/each4all/agentic-plugins/issues/366)) ([cc9dcc9](https://github.com/each4all/agentic-plugins/commit/cc9dcc94fe01e057bb9fac5485472b76e34d5797))

## [0.13.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.12.1...plugin-engineer-v0.13.0) (2026-06-01)


### Features

* **engineer:** ADR-0027 PR5 — validation contract (axis_awareness + surface parity) ([#355](https://github.com/each4all/agentic-plugins/issues/355)) ([f7af83e](https://github.com/each4all/agentic-plugins/commit/f7af83eb6378079235bdd37328f595a11bce5da0))
* **engineer:** ADR-0028 Phase 7 commit automation — PR1 Layer 2 ([#349](https://github.com/each4all/agentic-plugins/issues/349)) ([80b6770](https://github.com/each4all/agentic-plugins/commit/80b677086f59d26a4d58e3efebff42d1a11093de))
* **engineer:** ADR-0028 Phase 7 commit automation — PR2 Layer 1+3 ([#350](https://github.com/each4all/agentic-plugins/issues/350)) ([0a59c96](https://github.com/each4all/agentic-plugins/commit/0a59c962382ea7b3a43ac65dbf3690b05e7b8da5))
* **engineer:** ADR-0028 PR3 — A5/N4/M3 phase7 boundary fixes + schema 1.3 ([#352](https://github.com/each4all/agentic-plugins/issues/352)) ([66ab289](https://github.com/each4all/agentic-plugins/commit/66ab289050f59315d8889b0c250c0f495a08efde))
* **engineer:** ADR-0028 PR4 — phase7 boundary fixes (N2/N4-quoted/A4/N1/A2) + ADR forward-compat ([#353](https://github.com/each4all/agentic-plugins/issues/353)) ([eaf195f](https://github.com/each4all/agentic-plugins/commit/eaf195f34f31553bd70781a42034c49a3e436b71))
* **engineer:** ADR-0028 PR5 — forward-compat read tolerance + serialize preserve ([#356](https://github.com/each4all/agentic-plugins/issues/356)) ([031d3cb](https://github.com/each4all/agentic-plugins/commit/031d3cb54f8d45766746a0808f12cf2595689926))
* **plugin/engineer:** add Active Next-Action Proposal section to entry-routing contract (ADR-0029 PR-A) ([#362](https://github.com/each4all/agentic-plugins/issues/362)) ([8c704e9](https://github.com/each4all/agentic-plugins/commit/8c704e918b7145d1f8cb46785165347b927e2cbc))
* **plugin/engineer:** add decision-axes registry + parser skeleton (ADR-0027 PR2) ([#347](https://github.com/each4all/agentic-plugins/issues/347)) ([91d1de9](https://github.com/each4all/agentic-plugins/commit/91d1de92ffed7496bad9f25d03359ade39453673))
* **plugin/engineer:** mirror the Active Next-Action Proposal completion shape into verb skills (ADR-0029 PR-D) ([#365](https://github.com/each4all/agentic-plugins/issues/365)) ([2c0193c](https://github.com/each4all/agentic-plugins/commit/2c0193cf000cd5737c240e92e73e26bb8ce29eb3))
* **plugin/engineer:** wire ADR-0027 PR3 sizing (compact preset + ritual depth) ([#351](https://github.com/each4all/agentic-plugins/issues/351)) ([a37491b](https://github.com/each4all/agentic-plugins/commit/a37491be89032813cb77788cf581c2dd25b6df5b))
* **plugin/engineer:** wire ADR-0027 PR4 weighting + sensitivity ([#354](https://github.com/each4all/agentic-plugins/issues/354)) ([691934b](https://github.com/each4all/agentic-plugins/commit/691934b172f3d69d95f20bdc46cb74c6c666594f))
* **plugin/engineer:** wire standalone verb completions to the Active Next-Action Proposal (ADR-0029 PR-B) ([#363](https://github.com/each4all/agentic-plugins/issues/363)) ([c6c1372](https://github.com/each4all/agentic-plugins/commit/c6c1372362691a3d50877b9acf3b5f9289b41be5))


### Bug Fixes

* **plugin/engineer:** cover non-verb selected_next (commit / owner-decision) in the next_command proposal field (ADR-0029 contract cleanup) ([#364](https://github.com/each4all/agentic-plugins/issues/364)) ([c8a0bd6](https://github.com/each4all/agentic-plugins/commit/c8a0bd678d57750dad7ee1dd0c2f2f9c769b5466))

## [0.12.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.12.0...plugin-engineer-v0.12.1) (2026-05-17)


### Bug Fixes

* resolve Codex hook Node lookup ([b68d17c](https://github.com/each4all/agentic-plugins/commit/b68d17cdc495977719332eb7a3734dfa4dd1c8e9))

## [0.12.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.11.0...plugin-engineer-v0.12.0) (2026-05-16)


### Features

* **engineer:** add quality-first start defaults ([e92cbb3](https://github.com/each4all/agentic-plugins/commit/e92cbb3031ecb590ee8202674ef1aa84cab8d577))

## [0.11.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.10.2...plugin-engineer-v0.11.0) (2026-05-16)


### Features

* **engineer:** add entry routing decision contract ([8ad960c](https://github.com/each4all/agentic-plugins/commit/8ad960cf8ba9c5dcd3477e77117d89ae126bc642))

## [0.10.2](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.10.1...plugin-engineer-v0.10.2) (2026-05-15)


### Bug Fixes

* **plugin/engineer:** add Codex-native lifecycle hooks ([a881eb7](https://github.com/each4all/agentic-plugins/commit/a881eb7f261c07fa2960722e1ab1dc4213ea1650))

## [0.10.1](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.10.0...plugin-engineer-v0.10.1) (2026-05-14)


### Bug Fixes

* diagnose Codex plugin hook readiness ([e80ed84](https://github.com/each4all/agentic-plugins/commit/e80ed84565fc8326b8baf6c6e401b746de0f26f5))

## [0.10.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.9.0...plugin-engineer-v0.10.0) (2026-05-13)


### Features

* **plugin/engineer:** support canonical workflow state home ([f5c44b3](https://github.com/each4all/agentic-plugins/commit/f5c44b3d0242f5931a99d67960c9f959e20276b8))

## [0.9.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.8.0...plugin-engineer-v0.9.0) (2026-05-12)


### Features

* **plugin/engineer:** add peer-now run controls ([8ba4c68](https://github.com/each4all/agentic-plugins/commit/8ba4c68d1ab84ee03fe90768a8c324d33d03f678))
* **plugin/engineer:** add peer-now run controls ([75f3770](https://github.com/each4all/agentic-plugins/commit/75f377050a952bd59e9e0b7cee615c8b307f3b66))
* **plugin/engineer:** add peer-runner primitive ([707ac83](https://github.com/each4all/agentic-plugins/commit/707ac83d7b3014918effa6fb09fd59153d4c8511))
* **plugin/engineer:** add peer-runner primitive ([14e8253](https://github.com/each4all/agentic-plugins/commit/14e8253e0de8a08ce25cbfba10bb6f371a000642))
* **plugin/engineer:** route command ensembles through peer-runner ([efd80e1](https://github.com/each4all/agentic-plugins/commit/efd80e166b68590e4f0ae41c3f4b375666936a09))
* **plugin/engineer:** route command ensembles through peer-runner ([27a3add](https://github.com/each4all/agentic-plugins/commit/27a3addbb3ef5597024b2ca5cbdf68cb59b72450))
* **plugins/engineer:** meta-skill category mirror (ADR-0022) ([#77](https://github.com/each4all/agentic-plugins/issues/77)) ([c4dd712](https://github.com/each4all/agentic-plugins/commit/c4dd7124928da13e30abbfd4842367ea4b7937f3))

## [0.8.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.7.0...plugin-engineer-v0.8.0) (2026-05-12)


### Features

* **plugins/engineer:** /engineer:start lifecycle macro + diagnose-redundancy + workflow_type SessionStart fix (ADR-0020 PR 3) ([#72](https://github.com/each4all/agentic-plugins/issues/72)) ([a02ff3f](https://github.com/each4all/agentic-plugins/commit/a02ff3fbfb7432bdb56369bd487ec7a3fbf7e62d))
* **plugins/engineer:** $engineer:start macro skill mirror (ADR-0021) ([#75](https://github.com/each4all/agentic-plugins/issues/75)) ([1ea63fc](https://github.com/each4all/agentic-plugins/commit/1ea63fcd87b8145e4b2e38e7c9b3ee5f9689e208))
* **plugins/engineer:** schema 1.1-additive workflow_type field (ADR-0020 PR 2) ([#70](https://github.com/each4all/agentic-plugins/issues/70)) ([70e7596](https://github.com/each4all/agentic-plugins/commit/70e75964a203ef7a6d54d196231896504c26edc9))

## [0.7.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.6.0...plugin-engineer-v0.7.0) (2026-05-11)


### Features

* **orchestrator+engineer:** /finalize + /abort + macro stop-archive A1-A4 (ADR-0019 PR-E) ([#67](https://github.com/each4all/agentic-plugins/issues/67)) ([c0d5c0b](https://github.com/each4all/agentic-plugins/commit/c0d5c0b622d690ae3a23f83ba5c317089fe4be6b))
* **orchestrator+engineer:** /next + /done dispatch + Phase 0 parent-linkage (ADR-0019 PR-D) ([#66](https://github.com/each4all/agentic-plugins/issues/66)) ([084848a](https://github.com/each4all/agentic-plugins/commit/084848ad829386ccf67649699bea79bcd9ae426d))
* **plugins/engineer:** parent-writeback helper + Stop hook integration (ADR-0019 PR-C) ([#65](https://github.com/each4all/agentic-plugins/issues/65)) ([7c4d628](https://github.com/each4all/agentic-plugins/commit/7c4d62819b9b0a1619c8df4d7fda6deabb625867))
* **plugins/engineer:** schema 1.1 parent-linkage fields (ADR-0019 PR-A) ([#61](https://github.com/each4all/agentic-plugins/issues/61)) ([fa2a9c7](https://github.com/each4all/agentic-plugins/commit/fa2a9c7b6100a684d7699e63f3590d39492070da))

## [0.6.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.5.0...plugin-engineer-v0.6.0) (2026-05-08)


### Features

* **engineer:** /engineer:checkpoint + schema 1.1 latest_checkpoint emit (ADR-0017 PR3) ([304e3d9](https://github.com/each4all/agentic-plugins/commit/304e3d9e9e640664ffda77f7a14cd2240f0e3e3a))
* **plugins/engineer:** /engineer:checkpoint + schema 1.1 latest_checkpoint emit (ADR-0017 PR3) ([dabd898](https://github.com/each4all/agentic-plugins/commit/dabd898659eed7251792a19c2da17fbbc4e71e85))
* **plugins/engineer:** /engineer:peer-now + ensemble_results wiring (ADR-0017 PR5) ([#49](https://github.com/each4all/agentic-plugins/issues/49)) ([6571bd4](https://github.com/each4all/agentic-plugins/commit/6571bd4af0f20d1c71aa010c2b55bc6bd12ddbb6))
* **plugins/engineer:** /engineer:resume (ADR-0017 PR2) ([595acd7](https://github.com/each4all/agentic-plugins/commit/595acd776bdfe24f3937b73c532363e1706aa784))
* **plugins/engineer:** /engineer:resume (ADR-0017 PR2) ([465858a](https://github.com/each4all/agentic-plugins/commit/465858ab1dcc1fa7287fa140994a72755131ab8d))
* **plugins/engineer:** /engineer:resume drift dirty case enrichment (ADR-0018 §sub-3) ([#51](https://github.com/each4all/agentic-plugins/issues/51)) ([eb3c485](https://github.com/each4all/agentic-plugins/commit/eb3c4857738f1346f758d7a2a81417f15263bfe7))
* **plugins/engineer:** branch-keyed active workflow lookup (ADR-0018 §sub-2) ([#52](https://github.com/each4all/agentic-plugins/issues/52)) ([9128c95](https://github.com/each4all/agentic-plugins/commit/9128c955839015bcfa65dfa60b80d7e1b3f2424f))
* **plugins/engineer:** schema 1.1 reader + ensemble bookkeeping helpers (ADR-0017 PR1) ([3c15753](https://github.com/each4all/agentic-plugins/commit/3c1575348312b608713a14454b16db0165568f66))
* **plugins/engineer:** schema 1.1 reader + ensemble bookkeeping helpers (ADR-0017 PR1) ([67ca92a](https://github.com/each4all/agentic-plugins/commit/67ca92adde76671ece289287a6e05770a957a792))
* **plugins/engineer:** Stop hook auto-archive (ADR-0017 PR4) ([#48](https://github.com/each4all/agentic-plugins/issues/48)) ([cfb6fa6](https://github.com/each4all/agentic-plugins/commit/cfb6fa6c9d8f5c45d9a5a2c3b90526d83b4e020b))

## [0.5.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.4.0...plugin-engineer-v0.5.0) (2026-05-06)


### Features

* **engineer:** static Claude subagents + Tier α docs truth fixes ([51d7dbd](https://github.com/each4all/agentic-plugins/commit/51d7dbdedfe9aebeab38d5cc034aa501d9952dc9))
* **plugins/engineer:** static Claude adapter subagent definitions ([2401da6](https://github.com/each4all/agentic-plugins/commit/2401da62d5bb730d2671a8e962b54106c1cbeee9))

## [0.4.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.3.0...plugin-engineer-v0.4.0) (2026-05-06)


### ⚠ BREAKING CHANGES

* **plugin/research:** plugins/research is removed. Any consumer that had the plugin installed must migrate to engineer:investigate cited-brief profile. /research:research command is no longer available; equivalent flow is /engineer:investigate --profile=cited-brief <topic> (or natural language with cited-brief trigger phrases for auto-mode). research_brief.md artifacts saved under the previous plugin remain readable.

### Features

* **plugin/engineer:** add cited-brief profile to investigate (absorbs plugins/research) ([4077552](https://github.com/each4all/agentic-plugins/commit/40775527a20ac028666e76d86f1cdeea3711c138))
* **plugin/engineer:** validation + dogfood + Stage 2 exit evidence (Stage 2 Deliverable E) ([#32](https://github.com/each4all/agentic-plugins/issues/32)) ([31149bb](https://github.com/each4all/agentic-plugins/commit/31149bb688bfbca6616f88555e909805129c3b08))


### Miscellaneous Chores

* **plugin/research:** archive at Stage 2.5+ (timeline collapse per ADR-0014 Amendment) ([28b5eb8](https://github.com/each4all/agentic-plugins/commit/28b5eb80b7fb2a2b742032ac1090b3c4a21e12cd))

## [0.3.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.2.0...plugin-engineer-v0.3.0) (2026-05-05)


### Features

* **plugin/engineer:** adapters + minimal continuity (Stage 2 Deliverable D) ([#30](https://github.com/each4all/agentic-plugins/issues/30)) ([af12326](https://github.com/each4all/agentic-plugins/commit/af1232641404d47fd74767025ffb3f10f07a6e47))

## [0.2.0](https://github.com/each4all/agentic-plugins/compare/plugin-engineer-v0.1.0...plugin-engineer-v0.2.0) (2026-05-05)


### Features

* **plugin/engineer:** scaffold L3 persona plugin with 6 cognitive verbs (Stage 2 Deliverable C) ([#27](https://github.com/each4all/agentic-plugins/issues/27)) ([3040a13](https://github.com/each4all/agentic-plugins/commit/3040a13c99e43b7dd9e1f25d00d800051e69b38e))

## Changelog
