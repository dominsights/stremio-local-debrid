# Playback download priority

Status: implemented and verified with local HTTP and WebTorrent fixtures and the Stremio Desktop checkpoint on Windows.

## Goal

Give Stremio viewers more download bandwidth when playback needs torrent data. Let other downloads keep making progress under one shared cap and automatically return them to normal speeds when playback no longer needs that bandwidth.

## Why and evidence

The user wants other downloads to interfere less with playback and approved throttling so they can continue making progress. On `main` at `47d00cdeb9bfa628d2be34403d7fadd93f449acd`, `server.mjs` tracks active readers per info hash, keeps selected files downloading after readers disconnect, and reopens persisted downloading jobs on restart. The service uses a shared WebTorrent client with no playback-based bandwidth policy. `test/service.test.mjs` exercises background continuation, restart, and offline ranged playback. `test/download-controls.test.mjs` exercises durable manual stops and active-reader protection. This is a source inspection of the baseline. No playback slowdown or speedup was measured.

## Scope

- Apply the policy automatically to managed torrent downloads, including peer transfers and HTTP web seeds. Apply a combined background payload cap of 128 KiB/s (131,072 bytes/s) while at least one torrent has playback priority. Foreground torrents can use bandwidth available under existing client limits and network conditions. Normal speeds mean the existing policy without the feature's cap.
- A torrent gains priority when an authenticated and validated playback `GET` needs pieces that are missing locally for its requested range, including during initial buffering. Treat priority per info hash. A torrent with multiple qualifying readers keeps priority until the last of those readers stops needing pieces. Different torrents may have priority at the same time.
- Keep a torrent's priority for 10 seconds after its last qualifying reader ends or stops needing missing pieces. A new qualifying request during that window keeps priority through a seek or range transition. When the last priority window expires, restore normal policy for all eligible downloads. One torrent losing priority becomes subject to the background cap if another torrent still has priority.
- Preserve signed descriptors, authentication, response protections, byte ranges, selected files, partial data, cache accounting, offline playback, and automatic restart recovery. Keep the automatic policy transient and distinct from the existing manual stop and delete controls.
- Upload policy, same-torrent file scheduling, dashboard changes, and user-facing bandwidth settings are outside this feature. This policy addresses competition from downloads managed by this service.

## Acceptance criteria

- [x] AC1: With uncached playback on torrent A and at least two eligible background downloads, the background torrents share one 128 KiB/s cap. They continue receiving payload with available sources, and A receives correct playback bytes without being subject to that cap. Verify sustained payload rate across a bounded measurement window and account for documented limiter burst and in-flight bytes. Adding a background torrent does not create another bandwidth allowance. A background web seed is subject to the same cap.
- [x] AC2: A second reader on A and a qualifying reader on torrent B can stream concurrently. Closing one reader does not remove A's priority while its other qualifying reader is active. Opening a new qualifying range within the 10-second window retains that torrent's priority. After A's window expires while B still has priority, unfinished downloads on A become subject to the shared cap and B keeps streaming.
- [x] AC3: When the final qualifying reader completes, disconnects, fails, or stops needing missing pieces, normal background transfer rates return after the final 10-second window. Pending downloads resume normal progress automatically using their existing data. No priority or cap survives a service restart without qualifying playback.
- [x] AC4: `HEAD`, rejected authentication or signatures, invalid ranges, and fully local ranges do not gain or extend priority. This includes a locally available range on an otherwise incomplete file. A cached playback response still returns correct media headers and bytes and does not keep background downloads throttled.
- [x] AC5: Temporarily throttled jobs retain selections, partial bytes, cache reservations, and download eligibility. A manually stopped or deleted torrent does not restart because playback ends or the service restarts. Existing authorization, active-reader stop/delete protection, range, offline playback, and restart recovery tests continue to pass.
- [x] AC6: In Stremio, local seeded playback starts and a seek to uncached media succeeds while other torrents are active. Background downloads make limited progress while playback needs torrent data and return to normal conditions after the player closes and the grace period expires.

## Implementation tasks

- [x] Add automated regressions using the real HTTP service, local peer seeders, and a loopback HTTP Range web seed. Measure payload at the sources before, during, and after uncached playback, and demonstrate the pre-fix failure.
- [x] Track qualifying playback demand and grace windows through range validation, overlapping readers, completion, disconnect, and failure (AC2–AC4). Exercise timed seek and cleanup transitions with shortened grace intervals in the loopback tests.
- [x] Share the background budget across peer and upstream web-seed transfers. Verify that a newly backgrounded torrent joins the active budget without changing job lifecycle (AC1, AC3, AC5).
- [x] Run the new targeted tests and `npm run check` on Node.js 24. Inspect the intended diff and record the commands, revision, actual results, and gaps.
- [x] Complete the Stremio checkpoint (AC6).

## Verification and evidence

| Criterion | Check | Actual result on 2026-11-29 |
| --- | --- | --- |
| AC1 | Source-side payload measurements in [playback-priority.test.mjs](../../test/playback-priority.test.mjs). | Passed. Combined peer and HTTP web-seed traffic measured 3,431 KiB/s before, 118 KiB/s during, and 2,796 KiB/s after. Both background sources progressed, the HTTP subranges produced verified pieces, and the foreground transferred above the background cap and served correct bytes. |
| AC2 | Overlapping ranged HTTP readers, a seek within grace, and independent torrent demotion in the priority suite. | Passed. After A lost priority, A and C shared the peer-only budget while B continued at foreground speed. |
| AC3 | Disconnect, range completion, synthetic stream failure over HTTP, and restart with active uncached playback in the priority suite. | Passed. Background throughput recovered, including when the requested range became local while its HTTP response was still open. Retained jobs recovered after restart. |
| AC4 | Probes, rejects, and fully local ranges during and after grace in the priority suite. | Passed. No cap was gained or extended and cached ranges kept their status, headers, and bytes. |
| AC5 | Priority suite plus `test/service.test.mjs`, `test/download-controls.test.mjs`, and `test/playback-security.test.mjs`. | Passed. Partial data was retained, stopped and deleted jobs stayed inactive across expiry and restart, and the existing compatibility cases passed. |
| AC6 | Stremio Desktop fixture checkpoint below. | Passed. The operator confirmed moving video, audible audio, playback resuming after the uncached seek, and closing the player with Back. Both background downloads progressed under the cap and returned to their baseline rate after closure and grace. |

Implementation evidence on Windows, Node.js 24.20.0, npm 11.19.0. Tested `feature/playback-download-priority` based on `47d00cdeb9bfa628d2be34403d7fadd93f449acd`, with the implementation working tree and existing untracked security evidence.

- Before the runtime change, `node --test test/playback-priority.test.mjs` exited 1 on the budget assertion. The initial fixture transferred 5,832,704 background bytes in 2.31 seconds during uncached playback.
- Early focused compatibility run, `node --test test/playback-priority.test.mjs test/service.test.mjs test/download-controls.test.mjs test/playback-security.test.mjs`, exited 0 with 13 passing tests. This preceded the remaining four priority cases.
- An intermediate `node --test test/playback-priority.test.mjs` run exited 1 with 4 passes. The cache/probe rate assertion failed with a shared seeder upload limit in the fixture. After giving the fixture sources separate upload budgets, the command exited 0 with 5 passes.
- Final `npm.cmd run check` exited 0. Syntax, locale, and generated documentation checks passed. The full suite reported 30 passed, 0 failed, and 0 skipped. This run included the final mixed-source assertion for verified HTTP pieces. The CI-only startup registration script was not run locally.

Baseline check on 2026-11-29: `npm.cmd run check` exited 0 on Windows with Node.js 24.20.0 and npm 11.19.0. Syntax, locale, and generated documentation checks passed, and the suite reported 25 passed, 0 failed, and 0 skipped. The check used `feature/playback-download-priority` at `47d00cdeb9bfa628d2be34403d7fadd93f449acd` with the spec and index edits and pre-existing untracked security evidence in the local working tree. It exercised the existing application and local Windows startup validator. The Stremio checkpoint and CI-only startup registration were not run.

### Stremio Desktop fixture evidence (2026-11-29)

Windows 11 Pro (build 26300), installed Stremio Desktop shell 5.0.27, Node.js 24.20.0, and npm 11.19.0. Tested `feature/playback-download-priority` at `47d00cdeb9bfa628d2be34403d7fadd93f449acd` with the dirty playback-priority implementation, untracked fixture skill, and existing untracked security evidence.

- `node .agents/skills/stremio-desktop-fixture/scripts/start-fixture.mjs --repo . --ffmpeg '<bundled FFmpeg>' --smoke` exited 0. The headless check decoded the synthetic clip, fetched the catalog and signed byte ranges, and transferred payload for all three torrents.
- The same launcher without `--smoke` started a fresh 180-second candidate. PowerShell `Invoke-RestMethod -Method Post -Uri '<start-background URL>'` started both jobs. `Invoke-RestMethod -Uri '<stats URL>'` sampled the fixture about once per second. The sampling command exited 0. Both background jobs were incomplete at every measurement endpoint below. After Ctrl+C the terminal session exited 1, and the loopback listener and disposable directory were both confirmed gone.
- `npm.cmd run check` exited 0 with syntax, locale, and generated documentation checks passing, and 30 tests passed, 0 failed, 0 skipped. The CI-only startup registration script was not run.

| Window | Seconds | Background A payload bytes | Background B payload bytes | Combined KiB/s |
| --- | ---: | ---: | ---: | ---: |
| Before playback, after the startup grace | 10.155 | 2,654,208 | 2,654,208 | 510.5 |
| During playback, spanning the seek | 33.232 | 1,966,080 | 1,966,080 | 115.6 |
| After player closure and rate recovery | 15.192 | 3,981,312 | 3,981,312 | 511.8 |

Stremio requested `bytes=0-` and a short end-of-file range, then switched to `bytes=27441582-` in the 35,265,679-byte clip. The fixture had served 8,002,703 foreground bytes when it first observed the new range. During the measured playback window the foreground source served 14,286,848 bytes (420 KiB/s). Both background jobs kept their cached progress through recovery.

The Windows Computer Use helper could not connect to its native pipe, so the operator drove Stremio. The operator confirmed moving video, audible audio, playback resuming after the jump, and using Back to close the player afterward. The post-closure sample showed both background downloads back at their pre-playback rates with their progress intact.

## Manual checkpoint

Use a local candidate instance with disposable state and cache, a playable synthetic video, and two sufficiently large locally seeded background downloads. Confirm both background downloads are transferring before playback. Start the uncached video in Stremio, seek to a part that still needs download, and check that video starts and resumes after the seek. Observe background byte deltas over a sustained interval during uncached playback. Close the player, allow 10 seconds after the last qualifying stream ends, and confirm the background jobs return to their pre-playback conditions with their previous progress intact.

Record the candidate revision, OS, Stremio device/app version, seek result, and approximate byte deltas with interval lengths before, during, and after playback. Note whether the player had already buffered the requested range. Close the candidate and discard its disposable fixture state. Keep tokens, private URLs, real media, and host-specific details out of the evidence.

## Handoff and limitations

The policy uses server-visible demand for missing pieces. A player may still be displaying buffered video after that demand ends. Peer and link availability determine actual transfer rates.

The request scheduler admits one background block of up to 16 KiB every 125 ms and rotates among waiting torrents. Peer connections can have one newly paced request outstanding per connection. Existing WebTorrent requests can finish after a transition into throttling, and responses can arrive together after network delays. Supported HTTP web seeds must honor byte ranges. The adapter relies on the locked WebTorrent 3.0.21 scheduler and web-seed interfaces. Rerun the priority regressions when upgrading it.
