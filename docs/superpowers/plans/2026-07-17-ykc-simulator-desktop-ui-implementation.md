# 云快充模拟器桌面 UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有无界面模拟器核心上补齐平台设置、功率限制、人工补单和安全 IPC，并交付可配置、操作、观察与导出的 Electron/Element Plus Windows 桌面工作台。

**Architecture:** 协议与状态机继续运行在纯 TypeScript 核心和 Electron 主进程；新增严格命令 schema、序列化 DTO、应用服务与显式 preload API，渲染进程只发送命令并消费版本化快照。先完成六项 UI 前置领域能力，再冻结完整 IPC contract，最后按组件所有权分片实现 Vue 页面，避免多个子代理反复修改热点文件。

**Tech Stack:** Electron 43、Vue 3.5、TypeScript 5.9、Element Plus、Pinia、Lucide Vue、Zod 4、Vitest、Vue Test Utils、Playwright。

**Design source:** `docs/superpowers/specs/2026-07-17-ykc-simulator-ui-design.md`

**Supersedes:** `docs/superpowers/plans/2026-07-14-ykc-charger-simulator-implementation.md` 中被标记为 BLOCKED 的 Tasks 12-15。原退出保护任务仅在本计划 Task 25 完成后继续。

---

## Ownership Map

- `src/core/domain/models.ts`: 持久化桩、场景和计费配置；额定功率与统一倍率。
- `src/core/domain/scenario-fault.ts`: 全部故障及作用范围的唯一严格 schema。
- `src/main/runtime/pile-runtime.ts`、`gun-runtime.ts`: 只在 Task 14 集中修改平台设置、功率限制和补单；后续任务不得再扩写业务分支。
- `src/main/services/runtime-command-service.ts`: 枪动作和 BMS 用户动作的状态机安全入口。
- `src/shared/ipc-contract.ts`: Task 16 一次冻结完整命令与 DTO，页面任务不追加临时 channel。
- `src/main/services/app-service.ts`: 主进程组合根，对 IPC 隐藏 runtime、repository 和文件路径。
- `src/renderer/src/App.vue`、router、全局 store: Task 19 一次建立扩展槽；后续页面任务只修改自己拥有的 view/component/store。

每个任务强制使用 `superpowers:test-driven-development`：先写一个行为测试，运行并确认因缺少目标能力而失败，再写最小实现。每个任务完成后依次进行规格审查、代码质量审查和主线程验证；任一审查存在未修复项时不得进入下一任务。

### Task 12: Align Rated Power And Scenario Speed Contracts

**Files:**
- Modify: `src/core/domain/models.ts`
- Modify: `src/core/billing/engine.ts`
- Modify: `src/main/runtime/scenario-runner.ts`
- Test: `tests/unit/persistence/config.test.ts`
- Test: `tests/unit/domain/scenario-runner.test.ts`
- Test: `tests/unit/billing/engine.test.ts`

- [ ] **Step 1: Write failing configuration tests**

Test `ratedPowerKw` as positive decimal text with at most three fraction digits, JSON/CSV round trip, AC default `7`, DC default `120`, and descriptor metadata `fractionDigits: 3` plus `defaultByPileType`. Test scenario speed accepts only `1 | 10 | 60 | 3600` and rejects `2`, `59`, `3601`.

- [ ] **Step 2: Run RED**

Run:

```powershell
pnpm exec vitest run tests/unit/persistence/config.test.ts tests/unit/domain/scenario-runner.test.ts tests/unit/billing/engine.test.ts
```

Expected: FAIL because pile config lacks rated power and schema/BillingEngine accept unsupported speeds. AC/DC rated defaults are tested through `createDefaultPileConfig`; the bundled `ac-normal`/`dc-normal` files are charging scenarios and must not receive a pile-rated-power field.

- [ ] **Step 3: Implement one shared contract**

Add `decimal` to `FieldControl`, export `SCENARIO_SPEEDS` and `ScenarioSpeed`, and create a default factory that receives pile type:

```ts
export const SCENARIO_SPEEDS = [1, 10, 60, 3600] as const
export type ScenarioSpeed = (typeof SCENARIO_SPEEDS)[number]
export function createDefaultPileConfig(pileType: 'AC' | 'DC'): PileInput {
  return { ...baseDefaults, pileType, ratedPowerKw: pileType === 'AC' ? '7' : '120' }
}
```

The renderer must later consume descriptor precision/default metadata instead of rebuilding it. `BillingEngine` and `ScenarioRunner` both import this same core speed contract; neither keeps a local range or duplicate set.

- [ ] **Step 4: Run GREEN and commit**

Run separately:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/persistence/config.test.ts tests/unit/domain/scenario-runner.test.ts tests/unit/billing/engine.test.ts
```

Commit: `feat: align rated power and scenario speed contracts`

### Task 13: Validate Every Scenario Fault Command

**Files:**
- Create: `src/core/domain/scenario-fault.ts`
- Modify: `src/main/runtime/scenario-runner.ts`
- Modify: `src/main/runtime/scenario-runtime-registry.ts`
- Test: `tests/unit/domain/scenario-fault.test.ts`
- Modify: `tests/unit/domain/scenario-runner.test.ts`

- [ ] **Step 1: Write failing strict-schema tests**

Cover every fault discriminator and reject unknown keys. Required boundaries: BMS timeout `0..300000 ms`, bill delay `0..86400000 ms`, platform response delay `0..300000 ms`, split parts `2..64`, wrong transaction ID exactly 32 digits, stop reason only the supported V1.6 menu, period energy/amount scaled values within uint32, and scope only current gun/all same type. The enclosing inject command must reject BMS faults for AC targets. Add a direct non-IPC `ScenarioRunner.injectFault` test proving invalid input cannot bypass the shared parser.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run tests/unit/domain/scenario-fault.test.ts tests/unit/domain/scenario-runner.test.ts`

Expected: FAIL because the schema module does not exist and runner validates only one delay variant.

- [ ] **Step 3: Implement the discriminated schemas**

Export `scenarioFaultSchema`, `scenarioScopeSchema`, `injectFaultCommandSchema` and inferred types. Import `ScenarioFault` from this module in runner/registry. Parse again at `ScenarioRunner.injectFault` so non-IPC callers cannot bypass validation.

- [ ] **Step 4: Run GREEN and commit**

Run separately:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/domain/scenario-fault.test.ts tests/unit/domain/scenario-runner.test.ts tests/integration/scenario-runtime.test.ts
```

Commit: `feat: validate scenario fault commands`

### Task 14: Handle Platform Settings, Power Limits And Manual Bill Resend

**Files:**
- Create: `src/main/runtime/platform-settings-state.ts`
- Modify: `src/main/runtime/pile-runtime.ts`
- Modify: `src/main/runtime/gun-runtime.ts`
- Test: `tests/unit/domain/platform-settings.test.ts`
- Create: `tests/integration/platform-settings-runtime.test.ts`
- Create: `tests/integration/manual-bill-resend.test.ts`
- Modify: `tests/integration/scenario-runtime.test.ts`

- [ ] **Step 1: Write failing platform-state tests**

Test immutable effective state and bounded history for 0x42 balance, 0x52 work/power, 0x56 clock and 0x58 billing model. Each history item contains prior value, next value, frame type, received time, raw frame/result. Invalid pile/gun/card/model input records failure without applying a value.

- [ ] **Step 2: Write failing runtime/reply tests**

For each frame assert decode, identity checks, same-sequence 0x41/0x51/0x55/0x57 response and serializable snapshot. Assert an active order keeps its model/clock snapshot while later orders receive updates.

- [ ] **Step 3: Write failing power and manual-resend tests**

For both AC and DC, test 30% and 100% accepted boundaries, 29%/101% rejection without mutation, and a 120 kW/50% example where requested power remains visible while effective power is capped at 60 kW from the next interval. Work-disabled prevents new starts. Define RED tests for a future AppService-facing `updateLocalSettings` runtime port: rated power and test-clock offset apply immediately when no start attempt exists, remain pending while an order is active, and become effective for the next start; the active order keeps its locked rated power and clock. Platform 0x56 offset and local test offset are stored separately and combined only when a new start snapshot is created. Manual resend is allowed only for persisted unconfirmed/illegal/exhausted bills, reuses `advanceBillRetry({ type: 'manualResend' })`, leaves automatic counters/schedule unchanged, and rejects confirmed/unknown bills.

- [ ] **Step 4: Run RED**

Run:

```powershell
pnpm exec vitest run tests/unit/domain/platform-settings.test.ts tests/integration/platform-settings-runtime.test.ts tests/integration/manual-bill-resend.test.ts
```

Expected: FAIL because platform frames and public resend are not handled.

- [ ] **Step 5: Implement once in runtime hotspots**

Reuse the existing settings codecs. Add `ratedPowerWatts`, `PlatformSettingsSnapshot`, `platformSettingsSnapshot()`, `manualResendBill()` and a frozen `updateLocalSettings({ ratedPowerWatts?, testClockOffsetMs? })` port. The port maintains effective and pending local settings, applies pending values when the active start attempt settles, and updates idle guns immediately. Keep platform clock offset separate from test offset; new order snapshots capture their effective sum. Clamp scaled integer watts without mutating scenario defaults. Keep raw send helpers private and route resend through existing CAS/persistence/effect handling. Task 17 may call this port but must not modify `pile-runtime.ts` or `gun-runtime.ts`.

- [ ] **Step 6: Run GREEN and commit**

Run separately:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/domain/platform-settings.test.ts tests/integration/platform-settings-runtime.test.ts tests/integration/manual-bill-resend.test.ts
pnpm exec vitest run tests/integration/scenario-runtime.test.ts tests/integration/realtime-scheduling.test.ts tests/unit/persistence/bill-retry-runtime.test.ts
```

Commit: `feat: handle platform settings and manual bill resend`

### Task 15: Expose State-Machine-Safe Runtime Commands

**Files:**
- Create: `src/main/services/runtime-command-service.ts`
- Create: `src/shared/runtime-commands.ts`
- Test: `tests/unit/services/runtime-command-service.test.ts`

- [ ] **Step 1: Write failing command-mapping tests**

Cover take/return/plug/unplug/card/VIN/local stop/emergency/reset/four device faults/clear and pile disconnect/recover/restart. `BMS_READY` is DC+manual only and calls `ScenarioRunner.nextStage`; `BMS_ABNORMAL` accepts only BMS timeout or charging abort; AC rejects both. Commands return accepted/rejected plus a Chinese disabled reason and never mutate renderer-owned state.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run tests/unit/services/runtime-command-service.test.ts`

Expected: FAIL because no command service exists.

- [ ] **Step 3: Implement explicit mappings**

Define a strict `GunActionCommand` schema and inject runtime lookup/scenario lookup ports. Do not add BMS pseudo-state to `GunMachine`; map actions only to existing state-machine/scenario/fault entries.

- [ ] **Step 4: Run GREEN and commit**

Run:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/services/runtime-command-service.test.ts tests/unit/domain/gun-machine.test.ts tests/unit/domain/scenario-runner.test.ts
```

Commit: `feat: expose safe runtime commands`

### Task 16: Freeze The Complete Typed IPC Contract

**Files:**
- Create: `src/shared/ipc-contract.ts`
- Create: `src/main/ipc/channels.ts`
- Test: `tests/unit/ipc/ipc-contract.test.ts`

- [ ] **Step 1: Write failing full-contract tests**

Define one named channel/schema test row for every operation; do not hide them behind generic action payloads:

- bootstrap, get snapshot and subscribe/unsubscribe;
- pile list/create/copy/update/delete, JSON import, CSV import, configuration export, batch start/stop, disconnect/recover/restart;
- take/return, plug/unplug, card/VIN start, local stop, emergency/reset, device fault/clear, `BMS_READY` and `BMS_ABNORMAL` including AC rejection;
- scenario list/save/load/delete/apply, pause/resume, next stage and inject fault;
- local billing preset list/create/update/delete/import, effective billing/platform/order queries and manual resend;
- bounded log query, retention update/status, test-clock-offset get/update and approved test-bundle/log/config export.

All objects are strict. Import/export requests select format/kind but never carry a path. Export requests contain `{ kind, redactSensitive }`. Page size is `1..500`.

- [ ] **Step 2: Write failing DTO serialization tests**

Versioned DTOs must contain only JSON-safe primitives/plain arrays/objects. Bigint becomes decimal text, Date becomes timestamp/ISO string, Buffer becomes masked or HEX text, and no Socket, repository or filesystem path appears.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/unit/ipc/ipc-contract.test.ts`

Expected: FAIL because the contract is missing.

- [ ] **Step 4: Implement and freeze channels/DTOs**

Infer request/response types from Zod. Use one channel constant per operation; never expose generic invoke. Later page tasks may consume but not expand this file without a plan review.

- [ ] **Step 5: Run GREEN and commit**

Run:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/ipc/ipc-contract.test.ts
```

Commit: `feat: define typed desktop IPC contract`

### Task 17: Compose AppService, Snapshot Mapping And Bounded Queries

**Files:**
- Create: `src/main/services/app-service.ts`
- Create: `src/main/services/config-service.ts`
- Create: `src/main/services/log-query-service.ts`
- Create: `src/main/services/snapshot-mapper.ts`
- Create: `src/main/persistence/configuration-repository.ts`
- Create: `src/main/persistence/billing-model-repository.ts`
- Create: `src/main/persistence/tool-settings-repository.ts`
- Modify: `src/main/services/task11-service.ts`
- Modify: `src/main/persistence/session-log.ts`
- Test: `tests/integration/app-service.test.ts`
- Test: `tests/unit/services/log-query-service.test.ts`
- Test: `tests/unit/persistence/configuration-repository.test.ts`
- Test: `tests/unit/persistence/billing-model-repository.test.ts`
- Test: `tests/unit/persistence/tool-settings-repository.test.ts`

- [ ] **Step 1: Write failing configuration/AppService tests**

Cover persistent pile CRUD/copy, uniqueness, stopped-only identity edits, capacity 10, batch lifecycle, command routing, scenario/template operations, local billing preset CRUD/import, manual resend, monotonic snapshot revision and restart persistence. For `ratedPowerKw`, assert an idle runtime receives the new cap immediately, an active order keeps its locked rated power, and the following order receives the update. Add JSON/CSV configuration import/export using an injected `ApprovedConfigurationFilePort`: it returns approved content/destination from the main process while AppService validates size/schema and never accepts a renderer path. Cover cancel, invalid content, duplicate pile codes and atomic no-partial-import behavior.

Test tool settings persistence separately: test-clock offset query/update, active-order locked offset unchanged, next start using the new offset, restart recovery, retention query/update and invalid range rejection.

- [ ] **Step 2: Write failing bounded-query/export tests**

Filters: pile/gun/type/direction/error/time/keyword. Cursor paging is newest-first and stops after page+cursor instead of loading all log files. Test malformed JSONL, rolled-file count, retention `1..365`, next cleanup, file leases and an injected approved-destination port. Renderer requests never supply a path.

- [ ] **Step 3: Run RED**

Run:

```powershell
pnpm exec vitest run tests/integration/app-service.test.ts tests/unit/services/log-query-service.test.ts tests/unit/persistence/configuration-repository.test.ts tests/unit/persistence/billing-model-repository.test.ts tests/unit/persistence/tool-settings-repository.test.ts
```

Expected: FAIL because AppService and bounded query services are absent.

- [ ] **Step 4: Implement the composition root**

Compose Task 11 services, `RuntimeManager`, `RuntimeCommandService`, config `JsonRepository`, scenario store, local billing preset repository, tool-settings repository, bill repositories, `SessionLog`, `ExportService` and approved file/destination ports. `snapshot-mapper` owns all Buffer/Date/bigint conversions. Publish coalesced snapshots and expose only contract operations.

- [ ] **Step 5: Run GREEN and commit**

Run separately:

```powershell
pnpm typecheck
pnpm exec vitest run tests/integration/app-service.test.ts tests/unit/services/log-query-service.test.ts tests/unit/persistence/configuration-repository.test.ts tests/unit/persistence/billing-model-repository.test.ts tests/unit/persistence/tool-settings-repository.test.ts
pnpm exec vitest run tests/integration/multi-pile.test.ts tests/integration/scenario-runtime.test.ts tests/unit/persistence/session-log.test.ts tests/unit/persistence/export-service.test.ts
```

Commit: `feat: add desktop application service`

### Task 18: Build The Secure Electron Shell And Preload Bridge

**Files:**
- Create: `src/main/index.ts`
- Create: `src/main/window-options.ts`
- Create: `src/main/ipc/register-handlers.ts`
- Create: `src/preload/api.ts`
- Create: `src/preload/index.ts`
- Create: `src/renderer/src/env.d.ts`
- Modify: `src/renderer/index.html`
- Test: `tests/unit/ipc/register-handlers.test.ts`
- Test: `tests/unit/ipc/preload-api.test.ts`
- Test: `tests/unit/electron/window-policy.test.ts`

- [ ] **Step 1: Write failing handler/policy tests**

Handlers parse every request before calling the real `AppService` through an injected port, map domain errors to stable Chinese codes with diagnostic detail, and remove listeners on dispose. For every named Task 16 channel, assert one explicit preload method bound to that fixed channel; forbid generic `invoke(channel)`, broad `runAction(type, payload)` funnels and missing bridge methods. Window policy requires context isolation, disabled Node integration, sandbox, fixed minimum size, denied navigation/new windows/permission requests.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run tests/unit/ipc/register-handlers.test.ts tests/unit/ipc/preload-api.test.ts tests/unit/electron/window-policy.test.ts`

Expected: FAIL because shell/preload files are absent.

- [ ] **Step 3: Implement hardened shell and explicit API**

Instantiate Task 17's `AppService` in `src/main/index.ts`. Expose a one-to-one public method for every Task 16 channel, for example `getSnapshot`, `savePile`, `takeGun`, `returnGun`, `plugGun`, `startByCard`, `startByVin`, `bmsReady`, `bmsAbnormal`, `pauseScenario`, `resumeScenario`, `queryLogs`, `exportBundle`, and `subscribe`. Do not expose `runGunAction` or another discriminated generic action funnel. File destinations come only from main-process dialogs.

- [ ] **Step 4: Run GREEN and commit**

Run separately:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/ipc/register-handlers.test.ts tests/unit/ipc/preload-api.test.ts tests/unit/electron/window-policy.test.ts
pnpm build
```

Commit: `feat: add secure Electron shell`

### Task 19: Establish Renderer Foundation And Fixed Extension Slots

**Files:**
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `src/renderer/src/main.ts`
- Modify: `src/renderer/src/App.vue`
- Create: `src/renderer/src/router.ts`
- Create: `src/renderer/src/styles/tokens.css`
- Create: `src/renderer/src/styles/base.css`
- Create: `src/renderer/src/stores/app.ts`
- Create: `src/renderer/src/stores/drawers.ts`
- Create: `src/renderer/src/layout/AppShell.vue`
- Create placeholders: `src/renderer/src/views/WorkbenchView.vue`, `PileConfigView.vue`, `ScenarioView.vue`, `BillingModelView.vue`, `PlatformSettingsView.vue`, `OrdersView.vue`, `ProtocolLogView.vue`
- Create placeholders: `src/renderer/src/components/GunGrid.vue`, `InspectorPanel.vue`, `ScenarioDrawerHost.vue`, `ProtocolDock.vue`
- Test: `tests/renderer/app-shell.test.ts`
- Test: `tests/renderer/app-store.test.ts`

- [ ] **Step 1: Install exact approved UI dependencies**

Run: `pnpm add element-plus@2.11.8 vue-router@4.6.3`

Do not add another icon library; use existing Lucide Vue.

- [ ] **Step 2: Write failing shell/store tests**

Assert one preload subscription, unsubscribe, monotonic revision merge, selected pile preservation, Chinese navigation, three-column workbench slots, persistent protocol dock, route restoration and minimum-width responsive behavior. Define and test a typed drawer-request store with `openScenario(target)`, `openFault(target)`, current request and close; this is the only cross-sibling API between gun cards and `ScenarioDrawerHost`.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/renderer/app-shell.test.ts tests/renderer/app-store.test.ts`

Expected: FAIL because renderer foundation is absent.

- [ ] **Step 4: Implement the bright professional shell**

Use neutral gray workspace, white data surfaces, blue commands and green/amber/red only for status. Cards have at most 8px radius; no gradients, nested cards, hero layout or oversized headings. Pre-create extension slots and the stable typed drawer store so Tasks 20-24 do not modify `App.vue`, router or global app store.

- [ ] **Step 5: Run GREEN and commit**

Run:

```powershell
pnpm typecheck
pnpm exec vitest run tests/renderer/app-shell.test.ts tests/renderer/app-store.test.ts
pnpm build
```

Commit: `feat: add desktop renderer foundation`

### Task 20: Build Pile Management And Basic Configuration

**Owned files:**
- Create: `src/renderer/src/stores/piles.ts`
- Create: `src/renderer/src/components/PileSidebar.vue`
- Create: `src/renderer/src/components/PileHeader.vue`
- Replace placeholder: `src/renderer/src/views/WorkbenchView.vue`
- Replace placeholder: `src/renderer/src/views/PileConfigView.vue`
- Test: `tests/renderer/pile-sidebar.test.ts`
- Test: `tests/renderer/pile-config.test.ts`

- [ ] **Step 1: Write failing list/action tests**

Cover search, selected pile, connection/login counts, create/copy/delete, batch start/stop, capacity, status, and disabled reasons. No optimistic state changes before a new snapshot.

Also cover JSON/CSV import buttons, cancel, validation errors, duplicate-code confirmation, successful snapshot refresh and configuration export. Bridge requests choose format only and contain no path.

Assert `WorkbenchView` permanently mounts `GunGrid` and `ScenarioDrawerHost` as siblings. It does not relay component events; both use Task 19's typed drawer-request store, so later tasks do not need to modify this view for drawer wiring.

- [ ] **Step 2: Write failing form tests**

Round-trip every `PILE_FIELD_DESCRIPTORS` field including rated power, 14-digit code, 1-8 guns, protocol/program/network/SIM/operator, host/port, timeouts, periods, reconnect list, policies and default scenario. Cover type-dependent defaults, stopped-only fields and nonstandard-period warning.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/renderer/pile-sidebar.test.ts tests/renderer/pile-config.test.ts`

- [ ] **Step 4: Implement only owned files**

Render semantic Element Plus controls from shared descriptors. Use Lucide icons and tooltips; show readable pile/gun labels rather than internal IDs.

- [ ] **Step 5: Run GREEN and commit**

Run: `pnpm typecheck` then the two focused tests.

Commit: `feat: add pile management workbench`

### Task 21: Build Gun Grid And Physical User Actions

**Owned files:**
- Create: `src/renderer/src/stores/guns.ts`
- Replace placeholder: `src/renderer/src/components/GunGrid.vue`
- Create: `src/renderer/src/components/GunPanel.vue`
- Create: `src/renderer/src/components/GunMetrics.vue`
- Create: `src/renderer/src/components/CardStartDialog.vue`
- Create: `src/renderer/src/components/VinStartDialog.vue`
- Test: `tests/renderer/gun-panel.test.ts`
- Test: `tests/renderer/gun-start-dialogs.test.ts`

- [ ] **Step 1: Write failing action tests**

Cover take/return, plug/unplug, card, VIN, local stop, emergency/reset, four device faults/clear and pile disconnect/recover/restart. Assert at-home and plugged-in are independent, remote platform start is read-only, and disabled reasons come from main state.

- [ ] **Step 2: Write failing metric/layout tests**

Stable fields include transaction ID, voltage/current/power, SOC, charged/loss energy, amount, gun temperature, battery maximum temperature, elapsed/remaining time and faults. AC placeholders apply only to SOC, battery temperature and remaining time. Long values must not resize the grid.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/renderer/gun-panel.test.ts tests/renderer/gun-start-dialogs.test.ts`

- [ ] **Step 4: Implement owned files and drawer requests**

Call Task 19's `drawers.openScenario(target)` / `drawers.openFault(target)` stable API; do not emit sibling events or modify the host. Task 22 must not edit gun components. Card is exactly 16 HEX characters; VIN exactly 17 non-NUL ASCII.

- [ ] **Step 5: Run GREEN and commit**

Run: `pnpm typecheck` then the two focused tests.

Commit: `feat: add gun operation panels`

### Task 22: Build Scenario Templates, BMS Controls And Fault Drawers

**Owned files:**
- Create: `src/renderer/src/stores/scenarios.ts`
- Replace placeholder: `src/renderer/src/views/ScenarioView.vue`
- Replace placeholder: `src/renderer/src/components/ScenarioDrawerHost.vue`
- Create: `src/renderer/src/components/ScenarioForm.vue`
- Create: `src/renderer/src/components/BmsFields.vue`
- Create: `src/renderer/src/components/FaultDrawer.vue`
- Test: `tests/renderer/scenario-view.test.ts`
- Test: `tests/renderer/bms-fields.test.ts`
- Test: `tests/renderer/fault-drawer.test.ts`

- [ ] **Step 1: Write failing scenario/template tests**

Cover AUTO/MANUAL/pause/resume/next stage, POWER/VOLTAGE_CURRENT, decimal precision, four speeds, five end conditions, current/next-interval/next-order display, current-gun/all-same-type confirmation and template save/load/delete.

- [ ] **Step 2: Write failing BMS/fault tests**

AC submits `bms: null` and does not render BMS actions. DC covers every 7.3/7.4/7.9 field, exact HEX/ASCII, current `-400.0..6153.5 A` and wire formula. Test both typed actions: `BMS_READY` appears only for DC manual mode and maps to next stage; `BMS_ABNORMAL` appears only for DC and opens a menu containing only BMS timeout or charging-abort commands. Assert AC rejection in the command result as well as UI absence. Cover every fault discriminator, timing/ranges, one-shot state and applied/queued/rejected. Unsupported controls must be absent. These controls belong to `ScenarioDrawerHost.vue`/`FaultDrawer.vue`; Task 22 must not edit Task 21 gun files.

- [ ] **Step 3: Run RED**

Run the three focused renderer tests; expect missing components.

- [ ] **Step 4: Implement owned files**

Consume Task 19's typed drawer request in `ScenarioDrawerHost`; close it through the same store. Use segmented mode/speed/scope controls, unit-bearing inputs, one next-stage command and grouped fault menus. Components send typed commands only.

- [ ] **Step 5: Run GREEN and commit**

Run `pnpm typecheck` then the three focused tests.

Commit: `feat: add scenarios and fault controls`

### Task 23: Build Inspector, Billing, Platform And Order Views

**Owned files:**
- Create: `src/renderer/src/stores/details.ts`
- Replace placeholder: `src/renderer/src/components/InspectorPanel.vue`
- Replace placeholder: `src/renderer/src/views/BillingModelView.vue`
- Replace placeholder: `src/renderer/src/views/PlatformSettingsView.vue`
- Replace placeholder: `src/renderer/src/views/OrdersView.vue`
- Create: `src/renderer/src/components/BillingPeriods.vue`
- Create: `src/renderer/src/components/ToolSettingsPanel.vue`
- Test: `tests/renderer/inspector.test.ts`
- Test: `tests/renderer/detail-views.test.ts`

- [ ] **Step 1: Write failing detail tests**

Cover local billing preset list/create/update/delete/import, eight five-decimal rates, loss percent, 48 text+color periods, local versus effective model, active order snapshot, work permission, rated percentage/effective cap, clock, 0.01-yuan balance and bounded history. Platform-derived values are read-only.

In the same RED/GREEN ownership, test `ToolSettingsPanel.vue` inside `PlatformSettingsView.vue`: editable test-clock offset with persistent warning, log retention `1..365`, current rolled-file count and next cleanup time. Retention updates schedule cleanup and do not synchronously delete leased export files.

- [ ] **Step 2: Write failing order/resend tests**

Cover active/pending/confirmed/illegal/exhausted/zero-energy states, model/clock/retry snapshots, allowed manual resend confirmation and confirmed resend disabled.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/renderer/inspector.test.ts tests/renderer/detail-views.test.ts`

- [ ] **Step 4: Implement owned files**

Preserve protocol decimal strings and readable summaries; raw identifiers appear only in expanded diagnostics.

- [ ] **Step 5: Run GREEN and commit**

Run `pnpm typecheck` then the two focused tests.

Commit: `feat: add billing platform and order views`

### Task 24: Build Protocol Log, Full-Screen Paging And Approved Exports

**Owned files:**
- Create: `src/renderer/src/stores/logs.ts`
- Replace placeholder: `src/renderer/src/components/ProtocolDock.vue`
- Replace placeholder: `src/renderer/src/views/ProtocolLogView.vue`
- Create: `src/renderer/src/components/ProtocolLogTable.vue`
- Create: `src/renderer/src/components/ExportDialog.vue`
- Test: `tests/renderer/protocol-log.test.ts`
- Test: `tests/renderer/export-dialog.test.ts`

- [ ] **Step 1: Write failing log tests**

Cover pile/gun/type/direction/error/time/keyword filters, cursor paging, bounded DOM, pause-scroll backlog, parsed fields, full HEX, CRC, normal-summary masking and full-screen expansion. Retention controls and file statistics are owned and tested by Task 23, not duplicated here.

- [ ] **Step 2: Write failing export tests**

Require explicit masked/unmasked choice and confirmation; assert bridge request contains no filesystem path and fail-closed masking errors are displayed.

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run tests/renderer/protocol-log.test.ts tests/renderer/export-dialog.test.ts`

- [ ] **Step 4: Implement owned files**

Keep only bounded pages in the store; pausing affects rendering, never background persistence.

- [ ] **Step 5: Run GREEN and commit**

Run `pnpm typecheck`, both tests, then `pnpm build`.

Commit: `feat: add protocol log and approved exports`

### Task 25: Verify Electron Workflows And Responsive UI

**Files:**
- Modify: `playwright.config.ts`
- Modify: `package.json`
- Create: `tests/e2e/fixtures/electron-app.ts`
- Create: `tests/e2e/desktop-workflow.spec.ts`
- Create: `tests/e2e/visual-regression.spec.ts`
- Create: `docs/testing/desktop-ui-checklist.md`

- [ ] **Step 1: Write failing Electron workflow E2E**

Use Playwright `_electron.launch` with isolated data root and fake platform. Create AC/DC multi-gun piles, start/login/model, exercise plug+card, plug+VIN and platform remote start, apply acceleration, stop, observe 0x3B/0x40, platform settings, manual resend rule, log filtering and export.

- [ ] **Step 2: Write failing visual checks**

At 1440x900, 1280x720 and minimum supported 1024x768 assert nonblank screenshots, no page overflow or intersecting visible controls, stable metric tracks, persistent dock and usable drawers. Assert navigation/new windows are denied.

- [ ] **Step 3: Run RED**

Run: `pnpm build` then `pnpm exec playwright test tests/e2e/desktop-workflow.spec.ts tests/e2e/visual-regression.spec.ts`

Expected: FAIL until fixtures and complete UI wiring exist.

- [ ] **Step 4: Fix integration defects through focused RED/GREEN tests**

Do not loosen selectors, timing or overlap assertions. Task 25 does not edit production files: any integration defect is returned to the task that owns the affected file, fixed there through a focused RED/GREEN test and separate reviewed commit, then Task 25 E2E is rerun.

- [ ] **Step 5: Run the full milestone gate**

Run separately and stop on first nonzero exit:

```powershell
pnpm verify:protocol
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm exec playwright test
git diff --check
```

- [ ] **Step 6: Record actual Windows evidence and commit**

Document OS version, display scale, viewport, screenshots and AC/DC results. Mark any unrun Windows version incomplete rather than claiming coverage.

Commit: `test: verify desktop simulator workflows`

## Completion Gate

After Task 25, dispatch a fresh full-branch reviewer against this plan and the UI design, fix all findings through the responsible implementer, rerun the full milestone gate from a clean worktree, then use `superpowers:finishing-a-development-branch`. Only afterward re-plan the original exit-protection/recovery tasks as Task 26 onward.
