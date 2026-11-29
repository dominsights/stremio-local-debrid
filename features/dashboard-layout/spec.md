# Dashboard table layout

Status: implemented. The repository gate passes on `fix/dashboard-layout`. Earlier Edge runs verified the layout and native forms. The branch handoff could not repeat the browser check.

## Goal and rationale

Keep long cached-media filenames readable without breaking words in Status, Progress or Actions. The production screenshot from 2026-11-25 showed filenames crowding the other columns. Verification uses synthetic filenames.

## Scope

Dashboard sizing, wrapping and keyboard focus. Preserve the locale direction, download control URLs and stop/keep/delete behavior. Backend and playback changes are outside this feature.

## Acceptance criteria

- [x] AC1: Long synthetic filenames wrap within their column or mobile row. Status, progress and action labels retain their natural word boundaries.
- [x] AC2: Actions stay visible at the tested desktop and narrow widths. Each native action link has a visible focus indicator and references its row's filename as an accessible description.
- [x] AC3: Both locale directions render in Edge. Native keep/delete forms still submit to the local service.

## Implementation tasks

- [x] Reproduce the wrapping issue in Edge with a synthetic fixture.
- [x] Keep the native desktop table, give filenames the remaining space, and show files above their details at phone widths. At widths up to 360 px, place the action on its own line for longer translations.
- [x] Verify the link target and filename association in the existing download-control integration test.
- [x] Run browser and repository checks and record the results.

## Verification on 2026-11-29

Windows, Node.js 24.20.0, working tree based on main at 7da4b76. Branch creation with 'git switch -c fix/dashboard-layout' failed because the session cannot write the Git ref.

- **Browser layout.** A temporary fixture used renderDashboard and the repository stylesheet with a 196-character synthetic filename, a short stopped download, and an unbroken diagnostic. It rendered same-origin frames with headless Edge using '--headless=new --allow-file-access-from-files --dump-dom'. Before the fix, all 153 cases at 320, 390 and 960 CSS pixels split label words. The final run covered all 51 locales at 320, 360, 361, 390, 600, 601, 799, 800 and 960 px. All 459 cases passed the filename line count, label wrapping, document overflow, action visibility and programmatic focus checks. A headless Edge screenshot was visually inspected for the 960 px English and 320 px Arabic layouts.
- **Native browser forms.** 'node features/download-controls/browser-forms.mjs' passed. Edge submitted both keep and delete forms to the loopback service and received HTTP 303 for each.
- **Integration.** 'node --test test/download-controls.test.mjs' passed 6/6 on rerun. An earlier attempt failed when the persistence test received HTTP 409 instead of 500. The new dashboard link assertion passed on both runs.
- **Repository gate.** 'npm.cmd run check' passed syntax, locale validation and generated documentation drift checks. The test suite passed 24/25, and the command exited 1. PowerShell returned AuthorizationManager UnauthorizedAccess for the temporary validator in the existing Windows startup parser test.

## Manual checkpoint

An earlier 2026-11-29 handoff repeated the native Edge form test with HTTP 303 for both actions and reproduced the Windows startup parser authorization failure. The local desktop and narrow layout visual checkpoint is complete. Production, physical mobile and assistive technology checks remain unverified.

## Branch handoff on 2026-11-29

`git switch -c fix/dashboard-layout` succeeded with the existing layout changes on base `7da4b76`. Windows and Node.js 24.20.0 were used for these checks.

- `node --test test/download-controls.test.mjs` passed all 6 tests.
- `npm.cmd run check` exited 0. Syntax, all 51 locale dictionaries, generated documentation drift and all 25 tests passed, including the Windows startup parser that was previously blocked.
- `node features/download-controls/browser-forms.mjs` exited 1 because headless Edge 158.0.4370.45 returned an empty DOM. Retrying with the versioned Edge executable produced the same result, and the browser automation host was unavailable. Earlier Edge observations remain scoped to their recorded runs.
- `git diff --check -- features/README.md features/dashboard-layout/spec.md public/assets/style.css test/download-controls.test.mjs ui.mjs` passed for the feature files.

## Action label follow-up

Remove the trailing ellipsis from the English and Portuguese dashboard action labels, as requested during local preview. The link must still open the same confirmation page and offer the same keep and delete choices.

- [x] Verify the rendered link text in the download-control integration test, update the user documentation, and check the restarted preview.

Verified on 2026-11-29 using Windows and Node.js 24.20.0 on `fix/dashboard-layout` at `7da4b76` plus the working-tree changes. `node --test --test-name-pattern 'stopping retains real partial files' test/download-controls.test.mjs` failed at the link-text assertion before the change. Afterward, `node --test test/download-controls.test.mjs` passed 6/6 and `npm.cmd run check` passed 25/25. PowerShell `Invoke-WebRequest` confirmed the new link text in the English, Portuguese and Arabic fallback dashboards and both confirmation choices in the restarted loopback preview. The copy-only follow-up required no separate browser or device checkpoint.

## Credits

This change builds on [Stremio Local Debrid](https://github.com/origami-ltd/stremio-local-debrid), copyright Origami Ltd, under the [MIT-PoU license](../../LICENSE.md). The matching [usage record](PROVENANCE_ROW.md) is prepared for submission to the upstream `proof-of-usage` branch. Provenance SHA-256 `907c75336bb7165180dc9e489ee1b3bbc2824e7b73f6a1317eac900ed3fa6067`.
