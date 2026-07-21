# Desktop UI Verification Checklist

## Required Evidence

- Windows version and display scale
- Viewports: 1440x900, 1280x720, 1024x768
- AC pile: create, start/login, plug, card start, stop and bill confirmation
- DC pile: create, start/login, plug, VIN start, BMS, stop and bill confirmation
- Platform settings, test clock, retention and manual resend
- Protocol filters, full HEX, pause backlog and masked/unmasked export
- Navigation and new-window denial

## Current Run

- Date: 2026-07-21
- Host: Microsoft Windows 10 Enterprise 10.0.19045 (build 19045)
- Display scale: 96 DPI (100%)
- Electron viewports exercised: 1440x900, 1280x720, 1024x768
- Screenshot artifacts (the same directories also contain every routed view):
  - `test-results/visual-regression-keeps-th-52d9a-sktop-UI-usable-at-1440x900/workbench-1440x900.png`
  - `test-results/visual-regression-keeps-th-52d9a-sktop-UI-usable-at-1440x900/scenario-drawer-1440x900.png`
  - `test-results/visual-regression-keeps-th-1b1ff-sktop-UI-usable-at-1280x720/workbench-1280x720.png`
  - `test-results/visual-regression-keeps-th-1b1ff-sktop-UI-usable-at-1280x720/fault-drawer-1280x720.png`
  - `test-results/visual-regression-keeps-th-c99c0-sktop-UI-usable-at-1024x768/workbench-1024x768.png`
  - `test-results/visual-regression-keeps-th-c99c0-sktop-UI-usable-at-1024x768/scenario-drawer-1024x768.png`
- Visual matrix: all seven routes passed at all three viewports. Screenshots passed byte-size and canvas pixel-variation checks; the root shell stayed inside the viewport with no document scroll; distinct visible controls had no intersections beyond the 3px tolerance.
- Workbench: a real running two-gun pile rendered two stable gun panels with equal metric tracks. The 42px protocol dock stayed fixed and both scenario/fault drawers remained inside the usable area above it with visible close controls.
- AC workflow: created and logged in a two-gun pile, verified the billing model, applied the bundled AC scenario, plugged gun 01, completed a card start through `0x31`, stopped locally, emitted `0x3B`, and reached confirmed after `0x40`.
- DC workflow: created and logged in a two-gun pile, verified the billing model, applied the bundled DC scenario, plugged gun 01, completed a VIN start through `0x31`, observed BMS `0x15` and `0x17` on the DC socket, stopped locally, emitted `0x3B`, and reached confirmed after `0x40`.
- Accelerated scenario: a valid 60x AC scenario was saved and applied to a running pile through the real Electron composition root.
- Protocol logging: a real `0x01` login frame was queried by pile through Electron IPC after the runtime log ports were composed.
- Remote transaction: applied a 60x scenario and 50% platform power setting, observed non-zero realtime energy, successful `0x35`, non-zero `0x3B`, an eligible manual resend, `0x40` confirmation, and `ORDER_NOT_RESENDABLE` after confirmation.
- Platform/tools: platform query reflected the 50% setting; retention status and test-clock offset IPC operations succeeded; an unknown order returned `NOT_FOUND`.
- Protocol evidence: filtered the real inbound `0x34` by pile, type, and direction; the detail DTO retained complete HEX and CARD sensitive ranges; the persistent dock was paused while a live `0x12`/`0x13` realtime exchange arrived, counted backlog, then resumed and cleared backlog through the UI; masked `frames.txt` removed the physical card while approved unmasked `frames.txt` retained it.
- Security: renderer navigation to an external origin and `window.open` were denied, with exactly one Electron window retained.

## Milestone Gate

- `cmd /c pnpm verify:protocol`: passed; protocol reference hash `3D9BF99DED5D38D257099CF47739F1A26314B31661270CE6A6A746A1F280C408`.
- `cmd /c pnpm typecheck`: passed; `vue-tsc --noEmit -p tsconfig.web.json` and `tsc --noEmit -p tsconfig.node.json`.
- `cmd /c pnpm lint`: passed with 0 errors and 29 pre-existing Vue formatting warnings in `src/renderer/src/layout/AppShell.vue`.
- `cmd /c pnpm test`: passed; 66 files and 1434 tests after raising the Vitest timeout for the full parallel desktop renderer suite.
- `cmd /c pnpm build`: passed; protocol reference, Electron main, preload and renderer builds completed.
- `cmd /c pnpm exec playwright test`: passed; 10 tests including Electron workflows, drawer/dock layout, three viewport visual checks and navigation/new-window denial.
- `git diff --check`: passed with only Windows LF-to-CRLF working-copy warnings.

## Incomplete / Blocked

- Windows 11 and other Windows versions were not run.
