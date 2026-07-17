# 云快充充电桩模拟器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建一个可同时运行约 10 个交直流、多枪模拟桩的 Windows Electron 桌面程序，完整支持登录、心跳、计费模型、远程/刷卡/VIN 启停、充电推进、异常注入、交易记录和调试日志。

**Architecture:** 协议与计费核心保持纯 TypeScript、无 Electron 依赖；Electron 主进程托管 TCP、桩/枪状态机、持久化和场景运行时；Vue 渲染进程通过类型化 IPC 只读状态并发送命令。所有协议行为先由单元和集成测试驱动，再接入桌面界面和 Windows 打包。

**Tech Stack:** Electron, electron-vite, Vue 3, TypeScript, Pinia, Zod, Lucide Vue, Vitest, Vue Test Utils, Playwright Electron, electron-builder, pnpm

**Specification:** `docs/superpowers/specs/2026-07-14-ykc-charger-simulator-design.md`

---

## Implementation Rules

- 开始执行前使用 `@superpowers:using-git-worktrees` 创建隔离 worktree。
- 每个任务使用 `@superpowers:test-driven-development`：先看到目标测试失败，再写最小实现。
- 每次提交前使用 `@superpowers:verification-before-completion`，不得用上一步的测试输出代替当前验证。
- 协议字段以 `docs/reference/ykc-platform-protocol-v1.6.pdf` 为字节级规范；构建前必须校验固定 SHA-256。
- 禁止用 JavaScript `number` 累计电量或金额；协议计量使用 `BigInt` 和整数分数。
- 不在渲染进程启用 Node.js；`contextIsolation: true`、`nodeIntegration: false`。
- 第一版只实现规格的帧覆盖矩阵，不顺手加入离线卡、地锁、双枪并充、远程维护或 3DES。
- 任何包含多条验证命令的代码块都必须逐条作为独立命令执行；任一命令非零立即停止，不运行后续命令、不提交。禁止用 PowerShell `;` 把验证串成只返回最后一条状态的命令。

## Milestones

1. **M1 协议核心可验证：** Task 1-5 完成，所有支持帧可编码、解析和通过 PDF 样例测试。
2. **M2 无界面模拟器可运行：** Task 6-11 完成，假平台可驱动多桩多枪完整流程。
3. **M3 桌面调试工具可用：** Task 12-15 完成，用户可配置、操作、观察和导出。
4. **M4 Windows 可交付：** Task 16-18 完成，生命周期恢复、安装版和便携版通过端到端验收。

## File Map

### Root Tooling

- `package.json` - scripts, dependencies, electron-builder targets.
- `pnpm-lock.yaml` - locked dependency graph.
- `tsconfig.json` - shared strict TypeScript settings.
- `tsconfig.node.json` - main/preload/tests settings.
- `tsconfig.web.json` - Vue renderer settings.
- `electron.vite.config.ts` - Electron main/preload/renderer build config.
- `eslint.config.mjs` - flat ESLint config.
- `vitest.config.ts` - unit and integration projects.
- `playwright.config.ts` - Electron end-to-end config.
- `scripts/verify-protocol-reference.mjs` - protocol PDF hash gate.
- `scripts/after-pack.mjs` - packaged artifact checks.

### Protocol And Domain Core

- `src/core/protocol/bytes.ts` - BCD, little-endian integers, ASCII and CP56Time2a.
- `src/core/protocol/crc16.ts` - Modbus CRC16 used by the V1.6 sample frames.
- `src/core/protocol/frame.ts` - frame encode/decode and validation.
- `src/core/protocol/stream-decoder.ts` - TCP half-packet/sticky-packet recovery.
- `src/core/protocol/message-types.ts` - supported type constants and typed message union.
- `src/core/protocol/messages/registration.ts` - `0x01` through `0x0A`.
- `src/core/protocol/messages/realtime.ts` - `0x12` through `0x25`.
- `src/core/protocol/messages/operations.ts` - `0x31` through `0x42`.
- `src/core/protocol/messages/settings.ts` - `0x51` through `0x58`.
- `src/core/protocol/messages/index.ts` - codec registry and dispatch.
- `src/core/billing/fraction.ts` - nonnegative `BigInt` fraction and half-up helpers.
- `src/core/billing/clock.ts` - effective clock and frozen order clock.
- `src/core/billing/engine.ts` - boundary splitting, loss energy, fees and snapshots.
- `src/core/domain/models.ts` - pile, gun, order, scenario and event types.
- `src/core/domain/gun-machine.ts` - pure gun state reducer and commands.
- `src/core/domain/start-policy.ts` - unplugged compatibility and failed-start billing rules.
- `src/core/domain/bill-retry.ts` - pure retry policy state transitions.

### Electron Main And Persistence

- `src/main/index.ts` - BrowserWindow lifecycle and service composition.
- `src/main/runtime/pile-runtime.ts` - one simulated pile connection and sequence counter.
- `src/main/runtime/gun-runtime.ts` - timers and effects around the pure gun reducer.
- `src/main/runtime/runtime-manager.ts` - create/start/stop up to 10 pile runtimes.
- `src/main/runtime/scenario-runner.ts` - automatic/manual advancement and fault injection.
- `src/main/network/tcp-client.ts` - socket lifecycle, parser and reconnect backoff.
- `src/main/network/recovery.ts` - post-login bill/data/rate recovery sequence.
- `src/main/persistence/data-root.ts` - installed/portable data directory selection.
- `src/main/persistence/json-repository.ts` - atomic versioned JSON stores.
- `src/main/persistence/session-log.ts` - append-only business/frame JSONL.
- `src/main/persistence/export-service.ts` - JSON/CSV/HEX test bundle export.
- `src/main/defaults/ac-normal.json` - packaged default AC normal scenario.
- `src/main/defaults/dc-normal.json` - packaged default DC normal scenario.
- `src/main/lifecycle/exit-coordinator.ts` - close decision and graceful 10-second stop.
- `src/main/lifecycle/recovery-service.ts` - abnormal-exit diagnostic recovery choices.
- `src/main/services/app-service.ts` - renderer-facing use cases.
- `src/main/ipc/channels.ts` - IPC channel constants and payload types.
- `src/main/ipc/register-handlers.ts` - validated command handlers and event publishing.
- `src/preload/index.ts` - minimal `window.ykcSimulator` bridge.
- `src/shared/ipc-contract.ts` - serializable command, snapshot and event contracts.

### Vue Renderer

- `src/renderer/index.html` - renderer entry.
- `src/renderer/src/main.ts` - Vue/Pinia boot.
- `src/renderer/src/App.vue` - application shell.
- `src/renderer/src/styles/tokens.css` - restrained operational color and spacing tokens.
- `src/renderer/src/styles/base.css` - reset and responsive desktop layout.
- `src/renderer/src/stores/runtime.ts` - pile snapshots, selection and IPC subscription.
- `src/renderer/src/components/PileSidebar.vue` - search, status and bulk actions.
- `src/renderer/src/components/PileHeader.vue` - connection summary and pile commands.
- `src/renderer/src/components/GunPanel.vue` - field state, metrics and user actions.
- `src/renderer/src/components/ProtocolLog.vue` - filtered events, parsed fields and HEX.
- `src/renderer/src/components/ExitDialog.vue` - online/active/pending counts and close choices.
- `src/renderer/src/views/WorkbenchView.vue` - sidebar, gun workspace and live log.
- `src/renderer/src/views/PileConfigView.vue` - create/edit/copy/import pile config.
- `src/renderer/src/views/BillingModelView.vue` - rates, loss ratio and 48 periods.
- `src/renderer/src/views/PlatformSettingsView.vue` - work, power, time and balance history.
- `src/renderer/src/views/OrdersView.vue` - completed, failed and pending bills.
- `src/renderer/src/views/ScenarioView.vue` - automatic parameters and fault injection.
- `src/renderer/src/views/RecoveryView.vue` - interrupted-session recovery decisions.

### Tests And Documentation

- `tests/fixtures/protocol-samples.ts` - normalized PDF sample bytes and expected fields.
- `tests/unit/protocol/*.test.ts` - primitives, frames and message codecs.
- `tests/unit/billing/*.test.ts` - fixed vectors, boundaries and clock behavior.
- `tests/unit/domain/*.test.ts` - gun machine, start policies and retry policies.
- `tests/unit/persistence/*.test.ts` - validation, atomic writes and recovery.
- `tests/integration/fake-platform.ts` - TCP server with scriptable platform behavior.
- `tests/integration/*.test.ts` - login, flows, reconnect and multi-pile isolation.
- `tests/renderer/*.test.ts` - component behavior and accessibility.
- `tests/e2e/desktop.spec.ts` - packaged-like Electron workflows and screenshots.
- `scripts/smoke-windows-artifact.ps1` - actual installed/portable artifact smoke checks.
- `scripts/build-upgrade-fixture.mjs` - lower-version installer used to verify upgrade behavior.
- `docs/user-guide.md` - installation, configuration, operations and exports.
- `docs/release-checklist.md` - Windows 10/11 install, upgrade, uninstall evidence matrix.

## Spec Traceability

| Specification area | Implementation tasks | Required evidence |
| --- | --- | --- |
| Frame structure, CRC, BCD/BIN/time, TCP framing | 2-5 | PDF fixture round trips, CRC sample, split/sticky recovery |
| Supported message coverage matrix | 3-5, 17 | Per-type unit tests and AC/DC fake-platform flows |
| 14-digit pile configuration and all device fields | 7, 13 | Schema boundary tests, form tests, import/export round trip |
| Fixed billing, loss, rate boundaries, frozen clock | 6 | Raw integer vectors and invariants |
| Remote/card/VIN starts, auth timeout and failed zero bills | 8, 17 | `tests/unit/domain/start-policy.test.ts`, `tests/integration/card-vin-flow.test.ts` |
| Three bill strategies and reconnect sequence | 9, 10, 17 | Fake-timer timelines and TCP recovery tests |
| Sequence wrap/reset, login, heartbeat, model gate, realtime cadence, 10-pile capacity and multi-gun isolation | 10, 17 | `login-heartbeat.test.ts`, `realtime-scheduling.test.ts`, `capacity-isolation.test.ts`, integration flows |
| Every stop path through settlement | 8, 17 | `gun-machine.test.ts`, `remote-flow.test.ts`, `fault-flow.test.ts` final-frame/bill assertions |
| Setting success/failure and unchanged-state behavior | 3, 17 | `settings.test.ts`, `settings-flow.test.ts` |
| Clock priority and active-order freeze | 6, 17 | `clock.test.ts`, `settings-flow.test.ts` |
| Duplicate bill confirmation | 9, 17 | `bill-retry.test.ts`, `reconnect-flow.test.ts` |
| Automatic/manual scenarios and fault injection | 11, 14, 17 | `scenario-runner.test.ts`, `scenario-view.test.ts`, `fault-flow.test.ts` |
| Persistence, rolling logs and export bundle | 7, 11, 15 | Atomic recovery, retention, roll and export tests |
| Secure IPC and desktop controls | 12-15 | Contract and Vue component tests |
| Exit protection and abnormal restart recovery | 16 | Lifecycle unit, IPC, renderer and E2E tests |
| Default AC/DC templates | 11, 18 | Seed validation and packaged-resource checks |
| Windows installer and portable delivery | 18 | Actual Win10/Win11 install/upgrade/uninstall matrix |

---

### Task 1: Scaffold Strict Electron/Vue Project

**Files:**
- Create: root tooling files listed above
- Create: `src/core/app-meta.ts`
- Create: `src/renderer/index.html`
- Create: `src/renderer/src/main.ts`
- Create: `src/renderer/src/App.vue`
- Create: `tests/unit/app-meta.test.ts`

- [ ] **Step 1: Create package metadata and install the exact toolchain**

Create `package.json` with scripts:

```json
{
  "name": "ykc-charger-simulator",
  "version": "0.1.0",
  "private": true,
  "main": "out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "pnpm verify:protocol && electron-vite build",
    "typecheck": "vue-tsc --noEmit -p tsconfig.web.json && tsc --noEmit -p tsconfig.node.json",
    "lint": "eslint .",
    "test": "vitest run",
    "test:coverage": "vitest run --coverage",
    "test:e2e": "playwright test",
    "verify:protocol": "node scripts/verify-protocol-reference.mjs",
    "dist:win": "pnpm build && electron-builder --win nsis portable"
  }
}
```

Run:

```powershell
pnpm add vue pinia zod @lucide/vue
pnpm add -D electron electron-vite vite typescript vue-tsc @vitejs/plugin-vue vitest @vitest/coverage-v8 happy-dom @vue/test-utils @playwright/test electron-builder eslint @eslint/js typescript-eslint eslint-plugin-vue prettier
```

Expected: install succeeds and creates `pnpm-lock.yaml`.

- [ ] **Step 2: Write the failing project smoke test**

```ts
// tests/unit/app-meta.test.ts
import { describe, expect, it } from 'vitest'
import { APP_ID, APP_NAME } from '../../src/core/app-meta'

describe('app metadata', () => {
  it('uses stable Windows package identity', () => {
    expect(APP_ID).toBe('com.local.ykc.charger-simulator')
    expect(APP_NAME).toBe('云快充桩模拟器')
  })
})
```

- [ ] **Step 3: Run the test and confirm the missing module failure**

Run: `pnpm exec vitest run tests/unit/app-meta.test.ts`

Expected: FAIL because `src/core/app-meta.ts` does not exist.

- [ ] **Step 4: Add minimal app metadata, configs and protocol hash script**

```ts
// src/core/app-meta.ts
export const APP_ID = 'com.local.ykc.charger-simulator'
export const APP_NAME = '云快充桩模拟器'
```

`scripts/verify-protocol-reference.mjs` must hash `docs/reference/ykc-platform-protocol-v1.6.pdf`, compare uppercase SHA-256 `3D9BF99DED5D38D257099CF47739F1A26314B31661270CE6A6A746A1F280C408`, and exit nonzero on mismatch. Also create a minimal valid renderer entry so `vue-tsc` never sees an empty project:

```ts
// src/renderer/src/main.ts
import { createApp } from 'vue'
import App from './App.vue'

createApp(App).mount('#app')
```

`App.vue` renders only the application name at this stage; later UI tasks replace it. `tsconfig.web.json` includes `src/renderer/src/**/*.ts`, `src/renderer/src/**/*.vue` and `src/renderer/src/**/*.d.ts`.

- [ ] **Step 5: Verify scaffold and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm verify:protocol
pnpm typecheck
pnpm exec vitest run tests/unit/app-meta.test.ts
```

Expected: hash check passes, typecheck exits 0, 1 test passes.

```powershell
git add package.json pnpm-lock.yaml tsconfig*.json electron.vite.config.ts eslint.config.mjs vitest.config.ts playwright.config.ts scripts src/core/app-meta.ts src/renderer tests/unit/app-meta.test.ts
git commit -m "chore: scaffold Electron simulator"
```

### Task 2: Implement Binary Primitives, CRC And Stream Framing

**Files:**
- Create: `src/core/protocol/bytes.ts`
- Create: `src/core/protocol/crc16.ts`
- Create: `src/core/protocol/frame.ts`
- Create: `src/core/protocol/stream-decoder.ts`
- Create: `tests/unit/protocol/bytes.test.ts`
- Create: `tests/unit/protocol/frame.test.ts`
- Create: `tests/unit/protocol/stream-decoder.test.ts`

- [ ] **Step 1: Write failing primitive and frame sample tests**

Test exact login response sample input `000000025503141278230500` produces CRC wire bytes `DA4C`. Test 14-digit BCD round trip including leading zero, little-endian integers, CP56Time2a `2020-03-16 17:14:47`, and rejection of invalid BCD.

```ts
expect(crc16Modbus(Buffer.from('000000025503141278230500', 'hex')))
  .toEqual(Buffer.from('da4c', 'hex'))
expect(encodeBcd('03201020000001', 7).toString('hex')).toBe('03201020000001')
```

- [ ] **Step 2: Run tests and confirm missing exports**

Run: `pnpm exec vitest run tests/unit/protocol/bytes.test.ts tests/unit/protocol/frame.test.ts`

Expected: FAIL with missing protocol modules.

- [ ] **Step 3: Implement strict primitives and frame codec**

Expose:

```ts
encodeBcd(value: string, bytes: number): Buffer
decodeBcd(buffer: Buffer): string
readUIntLE(buffer: Buffer, offset: number, bytes: number): bigint
writeUIntLE(value: bigint, bytes: number): Buffer
encodeCp56Time2a(date: Date): Buffer
decodeCp56Time2a(buffer: Buffer): Date
crc16Modbus(payload: Buffer): Buffer
encodeFrame(input: FrameInput): Buffer
decodeFrame(frame: Buffer): DecodedFrame
```

`encodeFrame` validates body length `<= 196`, calculates data length, and CRCs sequence through body. `decodeFrame` returns typed validation failures for bad start, length, encryption flag and CRC.

- [ ] **Step 4: Add stream fragmentation and recovery tests, then implement decoder**

Cover one byte at a time, two frames in one chunk, garbage before `0x68`, bad CRC followed by valid frame, and declared length over 200. `FrameStreamDecoder.push(chunk)` returns zero or more `DecodedFrameResult` without throwing away a later valid frame.

Run: `pnpm exec vitest run tests/unit/protocol`

Expected: all protocol primitive/frame tests pass.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/protocol
```

```powershell
git add src/core/protocol tests/unit/protocol
git commit -m "feat: add YKC frame codec"
```

### Task 3: Implement Registration, Billing Model And Setting Codecs

**Files:**
- Create: `src/core/protocol/message-types.ts`
- Create: `src/core/protocol/messages/registration.ts`
- Create: `src/core/protocol/messages/settings.ts`
- Create: `src/core/protocol/messages/index.ts`
- Create: `tests/fixtures/protocol-samples.ts`
- Create: `tests/unit/protocol/registration.test.ts`
- Create: `tests/unit/protocol/settings.test.ts`

- [ ] **Step 1: Normalize PDF fixtures and write failing codec tests**

Add exact sample frames for `0x01/02/03/04/05/06/09/0A` and `0x41/42/51/52/55/56/57/58`. Each test must assert decoded fields and `encode(decode(sample))` byte equality when the PDF sample is internally valid.

- [ ] **Step 2: Run focused tests and confirm missing codec registry**

Run: `pnpm exec vitest run tests/unit/protocol/registration.test.ts tests/unit/protocol/settings.test.ts`

Expected: FAIL because message codecs are not registered.

- [ ] **Step 3: Implement registration and model codecs**

Create explicit types for pile code, gun number, rates in `1e-5`, loss percent and 48 period values. Reject pile codes not exactly 14 digits and period values outside `0..3`.

```ts
export interface MessageCodec<T> {
  readonly type: number
  decode(body: Buffer): T
  encode(message: T): Buffer
}
```

- [ ] **Step 4: Implement setting and balance codecs**

Validate work permission, power percentage `30..100`, CP56 time and response enums. For `0x42`, a nonzero physical card must match the target gun's active account; a zero card skips card matching and updates the target gun's current active account exactly as protocol section 8.9 requires; no active account returns card error. Preserve raw protocol integers; do not convert rates or balances to floating point.

- [ ] **Step 5: Verify all fixtures and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/protocol/registration.test.ts tests/unit/protocol/settings.test.ts
```

```powershell
git add src/core/protocol tests/fixtures tests/unit/protocol
git commit -m "feat: add registration and setting messages"
```

### Task 4: Implement Realtime And DC BMS Codecs

**Files:**
- Create: `src/core/protocol/messages/realtime.ts`
- Create: `tests/unit/protocol/realtime.test.ts`

- [ ] **Step 1: Write failing tests for every supported realtime/BMS type**

Cover `0x12`, `0x13`, `0x15`, `0x17`, `0x19`, `0x1B`, `0x1D`, `0x21`, `0x23`, `0x25`. Assert exact body lengths, little-endian signed-offset fields, 16-byte transaction IDs, VIN length, fault bits and AC-zero behavior.

- [ ] **Step 2: Run the focused suite and verify failure**

Run: `pnpm exec vitest run tests/unit/protocol/realtime.test.ts`

Expected: FAIL with unsupported message types.

- [ ] **Step 3: Implement typed realtime codec**

Use protocol-native integer units in message models, for example `voltageTenths`, `energyTenThousandths`, `amountTenThousandths`. Keep field conversion in the codec and business naming in the domain mapper.

- [ ] **Step 4: Implement BMS bitfields and invalid-length failures**

Add helpers for two-bit status packing. Test all-zero normal frames, one selected fault, maximum legal values, short body and extra body.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/protocol/realtime.test.ts
```

```powershell
git add src/core/protocol/messages/realtime.ts tests/unit/protocol/realtime.test.ts
git commit -m "feat: add realtime and BMS messages"
```

### Task 5: Implement Start, Stop And Transaction Codecs

**Files:**
- Create: `src/core/protocol/messages/operations.ts`
- Create: `tests/unit/protocol/operations.test.ts`
- Create: `tests/unit/protocol/transaction.test.ts`

- [ ] **Step 1: Write failing start/stop codec tests**

Cover `0x31/32/33/34/35/36`, including reverse VIN in `0x31`, forward VIN in bills, physical versus logical cards, all start/stop result enums and response sequence reuse.

- [ ] **Step 2: Write failing `0x3B/0x40` tests**

Build a fixture with distinct sharp/peak/flat/valley values. Assert 5-byte meter start/end, four-decimal quantities, five-decimal prices, transaction type, stop reason and exact 162-byte data length from the PDF sample.

- [ ] **Step 3: Run and confirm unsupported failures**

Run: `pnpm exec vitest run tests/unit/protocol/operations.test.ts tests/unit/protocol/transaction.test.ts`

- [ ] **Step 4: Implement codecs and registry dispatch**

Unknown frames return `{ kind: 'unknown', type, body }`; known frames with bad fields return structured errors. Do not let a malformed operation mutate state.

- [ ] **Step 5: Run complete protocol milestone and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/protocol
```

Expected: every supported frame type has encode/decode coverage.

```powershell
git add src/core/protocol/messages tests/unit/protocol
git commit -m "feat: add charging operation messages"
```

### Task 6: Implement Fixed-Point Billing And Frozen Order Clock

**Files:**
- Create: `src/core/billing/fraction.ts`
- Create: `src/core/billing/clock.ts`
- Create: `src/core/billing/engine.ts`
- Create: `tests/unit/billing/fraction.test.ts`
- Create: `tests/unit/billing/engine.test.ts`
- Create: `tests/unit/billing/clock.test.ts`

- [ ] **Step 1: Write the fixed integer vector, clock and invariant tests from the spec**

Assert raw protocol integers directly:

```ts
expect(vector.halfEnergy4).toBe(1n)
expect(vector.speedEnergy4).toBe(1667n)
expect(vector.speedAmount4).toBe(2833n)
expect(vector.boundaryEnergy4).toEqual([83n, 83n])
expect(vector.boundaryAmount4).toEqual([125n, 100n])
expect(vector.limitedPowerWatts).toBe(60046n)
expect(vector.outputCurrentTenths).toBe(801n)
```

Before implementation, also write failing tests for:

- `sum(periodEnergy4) === totalEnergy4`, loss and amount sums, meter end, monotonic SOC and monotonic order time across generated nonnegative inputs;
- clock priority `enabled test offset > latest platform offset > Windows clock`;
- disabling test offset immediately restores the latest platform offset for the pile clock;
- an active order retains its frozen offset after `0x56`, while the next start attempt uses the new platform offset for timestamps and tariff bucket selection.

- [ ] **Step 2: Run tests and verify missing engine failure**

Run: `pnpm exec vitest run tests/unit/billing`

- [ ] **Step 3: Implement nonnegative fraction and half-up arithmetic**

Keep numerator/denominator as `bigint`, normalize sign and expose `roundHalfUp(scale)`. Parse decimal UI text into scaled integers and reject excess precision.

- [ ] **Step 4: Implement interval boundary splitting and snapshots**

Split `[previousOrderTime, currentOrderTime)` at every half-hour boundary, multiply each millisecond slice by integer watts and speed, then accumulate per rate category. Compute loss energy and `(electricityRate + serviceRate) * lossEnergy` without intermediate rounding. Freeze clock offset and model at start attempt creation.

- [ ] **Step 5: Verify vectors, property invariants and commit**

Run the vector, clock and invariant tests written in Step 1. Do not add the invariants after implementation. Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/billing
```

```powershell
git add src/core/billing tests/unit/billing
git commit -m "feat: add fixed-point billing engine"
```

### Task 7: Implement Models, Configuration Validation And Persistence

**Files:**
- Create: `src/core/domain/models.ts`
- Create: `src/main/persistence/data-root.ts`
- Create: `src/main/persistence/json-repository.ts`
- Create: `tests/unit/persistence/config.test.ts`
- Create: `tests/unit/persistence/json-repository.test.ts`

- [ ] **Step 1: Write failing configuration boundary tests**

Cover all persisted pile fields:

- pile code: 14 digits with leading zero succeeds; 13/15/16 digits, nonnumeric and duplicates fail;
- pile type: only AC/DC; gun count `1..8`;
- protocol version: integer `10..99`, default `16` for V1.6; program version: 1-8 printable ASCII bytes;
- network type: SIM/LAN/WAN/OTHER; SIM number: empty or 1-20 digits, left-zero-padded only by the codec; carrier: MOBILE/TELECOM/UNICOM/OTHER;
- endpoint: nonempty IPv4, IPv6 or DNS host and port `1..65535`;
- login timeout `1..60` seconds, auth timeout `1..120` seconds;
- heartbeat `1..300`, idle realtime `1..3600`, charging realtime and BMS `1..300` seconds; values differing from `10/300/15/15` carry a nonstandard-test marker;
- reconnect delays: 1-10 positive integer entries, each `1..300` seconds, default `[1,2,5,10,30]`;
- disconnect policy, unplugged-start policy, bill retry policy and default scenario ID;
- JSON/CSV import/export round trip preserves every field and protocol-native text value.

- [ ] **Step 2: Write failing atomic persistence and migration tests**

Use a temporary directory. Simulate an interrupted `.tmp` write and schema version `0 -> 1`. Assert installed mode and portable mode select deterministic roots.

- [ ] **Step 3: Implement Zod schemas and domain models**

Define serializable pile/scenario/rate settings separately from runtime socket/timer state. Store protocol integer units as decimal strings when JSON cannot represent `bigint`. Export a field descriptor list used by both Zod validation and the renderer form so UI and persistence cannot silently diverge.

- [ ] **Step 4: Implement atomic repositories**

Write new JSON to sibling temp file, fsync/close, then rename. Keep a backup of the last valid file. Corrupt JSON must surface a Chinese actionable error and preserve evidence.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/persistence
```

```powershell
git add src/core/domain src/main/persistence tests/unit/persistence
git commit -m "feat: persist simulator configuration"
```

### Task 8: Implement Pure Gun State Machine And Start Policies

**Files:**
- Create: `src/core/domain/gun-machine.ts`
- Create: `src/core/domain/start-policy.ts`
- Create: `tests/unit/domain/gun-machine.test.ts`
- Create: `tests/unit/domain/start-policy.test.ts`

- [ ] **Step 1: Write failing physical-state transition tests**

Cover take/return and plug/unplug independently, disabled command reasons, fault/clear, emergency stop/reset, and AC/DC initial states. For a charging order, explicitly test local stop, unplug, emergency stop, module/device fault, temperature fault, electronic-lock fault, and automatic SOC/energy/amount/time completion. Every path must assert final `0x13`, exact stop reason, required DC end/abort frames, frozen bill values and `0x3B` creation.

- [ ] **Step 2: Write failing remote start policy tests**

Test valid start, wrong pile/gun no order, V1.6 unplugged failure plus 60-second success, strict immediate final failure, other failures, 90-second charging deadline and zero-energy failed bill.

- [ ] **Step 3: Write failing card/VIN tests**

Assert `0x31` creates only an auth attempt; successful `0x32` creates a start attempt at response time and locks rate/clock; explicit auth failure creates no bill; absence of `0x32` until the configurable auth deadline exits “waiting for authentication,” records timeout and creates no bill; post-auth startup failure creates a zero bill with mapped stop reason. Run these tests with fake timers before implementing the reducer.

- [ ] **Step 4: Implement reducer and explicit effects**

```ts
type GunEffect =
  | { type: 'send'; message: SupportedMessage }
  | { type: 'schedule'; timer: GunTimer; dueAt: number }
  | { type: 'cancel'; timer: GunTimer }
  | { type: 'persistBill'; bill: BillRecord }
  | { type: 'event'; event: BusinessEvent }

function reduceGun(state: GunState, command: GunCommand): Transition
```

The reducer is deterministic and does not access clocks or sockets directly; commands carry `now`.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/domain/gun-machine.test.ts tests/unit/domain/start-policy.test.ts
```

```powershell
git add src/core/domain tests/unit/domain
git commit -m "feat: add gun charging state machine"
```

### Task 9: Implement Bill Retry And Restart Recovery

**Files:**
- Create: `src/core/domain/bill-retry.ts`
- Create: `src/main/network/recovery.ts`
- Create: `tests/unit/domain/bill-retry.test.ts`
- Create: `tests/unit/persistence/bill-recovery.test.ts`

- [ ] **Step 1: Write failing pure retry timeline tests**

Encode all three spec timelines with fake milliseconds. Assert first send, attempts, overdue restart sends exactly once, next time, successful `0x40`, illegal `0x40`, manual resend and exhaustion. Send a duplicate successful `0x40` after completion and assert it is logged as duplicate without recreating retry state, mutating the completed order or disconnecting the pile.

- [ ] **Step 2: Write failing Socket failure and early confirmation tests**

Assert failed write does not consume an attempt. Assert `0x40` arriving while recovery scans the queue removes the bill before it is written again.

- [ ] **Step 3: Implement retry reducer**

`advanceBillRetry(state, event)` returns the next immutable state and `send/cancel/persist` effects. Strategy is frozen on bill creation.

- [ ] **Step 4: Implement post-login recovery coordinator**

Process: due bills written in creation order without waiting for `0x40`, active guns `0x13` then DC `0x23/25`, rate verification, periodic timers. Gate each stage on Socket write completion and cancel cleanly on disconnect.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/domain/bill-retry.test.ts tests/unit/persistence/bill-recovery.test.ts
```

```powershell
git add src/core/domain/bill-retry.ts src/main/network/recovery.ts tests/unit
git commit -m "feat: add bill retry recovery"
```

### Task 10: Implement TCP Client And Multi-Pile Runtime

**Files:**
- Create: `src/main/network/tcp-client.ts`
- Create: `src/main/runtime/pile-runtime.ts`
- Create: `src/main/runtime/gun-runtime.ts`
- Create: `src/main/runtime/runtime-manager.ts`
- Create: `tests/integration/fake-platform.ts`
- Create: `tests/integration/login-heartbeat.test.ts`
- Create: `tests/integration/multi-pile.test.ts`
- Create: `tests/integration/realtime-scheduling.test.ts`
- Create: `tests/integration/capacity-isolation.test.ts`

- [ ] **Step 1: Write failing fake-platform login and heartbeat test**

Start a local ephemeral TCP server and cover:

- accept `0x01`, reply successful `0x02`, then observe per-gun `0x03` and valid `0x04`;
- rejected `0x02` disconnects and never marks the pile online;
- no `0x02` within configured login timeout closes and schedules reconnect;
- `0x04` with wrong pile, gun or sequence does not clear the outstanding heartbeat;
- three consecutively unanswered heartbeats mark the connection abnormal and reconnect;
- a later valid heartbeat only clears its own pile/gun outstanding record;
- responses reuse request sequences and do not consume the active outbound counter.
- the first active send on a fresh connection is sequence `0`, active sends from different guns share and increment one pile counter, `0xFFFF` wraps to `0`, and every reconnect resets the next active sequence to `0`;
- before a valid billing model exists, remote start returns `0x33` failure `0x03` without entering charging, while card/VIN start commands are rejected locally without sending `0x31`;
- `0x06` consistent marks the current model valid, inconsistent keeps the start gate closed and sends exactly one `0x09`, and an illegal model response leaves the gate closed and logs a protocol error until a valid `0x0A` arrives;
- fake-timer cadence: idle `0x13` at 5 minutes, charging `0x13` and DC `0x23/0x25` every 15 seconds, immediate `0x13` after `0x12`, no DC BMS frames for AC;
- disconnect and stop cancel owned realtime/BMS timers; reconnect/login recovery restarts exactly one timer per required stream without duplicate ticks.

- [ ] **Step 2: Write failing reconnect and isolation tests**

Drop one of three pile sockets, send malformed bytes to another, and keep the third healthy. Assert only affected runtimes reconnect with `1,2,5,10,30` second fake-timer backoff. Then start 10 mixed AC/DC piles concurrently, assert an 11th start is rejected with a capacity error, and stop one so the 11th can start. On one four-gun pile, run two concurrent orders with independent transaction IDs, timers, stop paths and bills while the other guns remain idle; stopping/faulting one gun must not mutate the other.

- [ ] **Step 3: Implement cancellable TCP client**

Wrap `net.Socket` with explicit `disconnected/connecting/authenticating/online/recovering` states, write promises, stream decoder, login timer, per-gun heartbeat supervision, timeout ownership and AbortController. Validate `0x02/0x04` identity before changing connection state. Never register anonymous listeners that cannot be removed.

- [ ] **Step 4: Implement pile and manager runtime**

One pile owns one sequence counter and 1-8 gun runtimes. Manager enforces the configured maximum of 10 simultaneously started piles and emits snapshots at bounded frequency while preserving every protocol event in logs.

- [ ] **Step 5: Verify milestone and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/integration/login-heartbeat.test.ts tests/integration/multi-pile.test.ts tests/integration/realtime-scheduling.test.ts tests/integration/capacity-isolation.test.ts
```

Expected: login success/rejection/timeout and three-missed-heartbeat cases pass; invalid heartbeat replies never keep the pile falsely online.

```powershell
git add src/main/network src/main/runtime tests/integration
git commit -m "feat: run multiple simulated piles"
```

### Task 11: Implement Scenario Runner, Fault Injection And Session Export

**Files:**
- Create: `src/main/runtime/scenario-runner.ts`
- Create: `src/main/persistence/session-log.ts`
- Create: `src/main/persistence/export-service.ts`
- Create: `src/main/defaults/ac-normal.json`
- Create: `src/main/defaults/dc-normal.json`
- Create: `tests/unit/domain/scenario-runner.test.ts`
- Create: `tests/unit/persistence/session-log.test.ts`
- Create: `tests/unit/persistence/log-retention.test.ts`
- Create: `tests/unit/persistence/export-service.test.ts`
- Create: `tests/unit/persistence/default-scenarios.test.ts`

- [ ] **Step 1: Write failing automatic/manual advancement tests**

Test pause/resume, manual single-step through every AC/DC phase, integer speed `1/10/60/3600`, target SOC/energy/amount/time, no-auto-stop, live parameter change from next interval, apply-to-current-gun, apply-to-all-same-type-guns, save/load/delete template, and default AC versus DC phase progression.

Run: `pnpm exec vitest run tests/unit/domain/scenario-runner.test.ts`

Expected: FAIL because scenario runner and template commands do not exist.

- [ ] **Step 2: Write failing fault injection tests**

Cover immediate and next-stage start failure, emergency stop, BMS timeout, CRC corruption, split write, merged frames, heartbeat omission, delayed platform reply, delayed bill, duplicate bill, wrong transaction ID, wrong stop reason and illegal time-bucket quantities/amounts. Verify one-run overrides do not mutate saved pile config and each fault is visible in the session event log.

Before implementing Steps 3-4, also write failing tests in `session-log.test.ts`, `log-retention.test.ts`, `export-service.test.ts` and `default-scenarios.test.ts` for JSONL append, 20 MB rolling, 10-file/day pruning, active-export protection, masked/unmasked bundles and seed-once behavior.

Run: `pnpm exec vitest run tests/unit/domain/scenario-runner.test.ts tests/unit/persistence/session-log.test.ts tests/unit/persistence/log-retention.test.ts tests/unit/persistence/export-service.test.ts tests/unit/persistence/default-scenarios.test.ts`

Expected: FAIL only for the not-yet-implemented scenario, fault, logging, export and default-template behavior.

- [ ] **Step 3: Implement scenario effects around gun runtime**

Keep malformed-frame sending in a dedicated transport fault adapter so normal codecs always emit valid frames. Implement `stepPhase`, scoped parameter application and template repository commands explicitly. Every injection emits a business event with pile, gun, parameters and result. Seed validated `ac-normal.json` and `dc-normal.json` on first launch without overwriting user-edited templates.

- [ ] **Step 4: Implement JSONL logs and export bundle**

Store business and frame events separately with timestamp, direction, sequence, type, parse result, CRC and HEX. Roll each JSONL file before it exceeds 20 MB, keep at most 10 files per log stream, and prune files older than the configured `1..365` day retention (default 30) on startup and once daily. Never delete the current open file or files needed by an active export. Export config JSON, events CSV, orders JSON and frames TXT; offer masked and unmasked card/VIN export.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/domain/scenario-runner.test.ts tests/unit/persistence/session-log.test.ts tests/unit/persistence/log-retention.test.ts tests/unit/persistence/export-service.test.ts tests/unit/persistence/default-scenarios.test.ts
```

Expected: manual step/template/fault cases pass; a synthetic 21 MB stream rolls, the 11th file prunes the oldest, expired files prune by day, and both default templates validate and seed exactly once.

```powershell
git add src/main/runtime/scenario-runner.ts src/main/persistence tests/unit
git commit -m "feat: add scenarios and protocol exports"
```

### UI Implementation Confirmation Gate

After Task 11 is complete and before Task 12 starts, pause implementation and ask the user to confirm the UI technology/component selection, visual direction, and key page layouts. Do not implement renderer UI code until the user confirms this gate.

> **BLOCKED:** Tasks 12-15 below predate the reviewed UI supplement at
> `docs/superpowers/specs/2026-07-17-ykc-simulator-ui-design.md` and must not be
> executed as written. After the user approves that supplement, rewrite Tasks
> 12-15 with `superpowers:writing-plans`. The replacement must first cover UI
> design section 13.1: rated pile power and `0x52` limiting, platform-setting
> runtime handlers and replies, controlled manual bill resend, shared fault
> command validation, the four-value speed contract, and explicit BMS action
> mappings. Renderer tasks must depend on those tested domain/service changes.

### Task 12: Build Secure Electron Shell And Typed IPC

**Files:**
- Create: `src/main/index.ts`
- Create: `src/main/services/app-service.ts`
- Create: `src/main/ipc/channels.ts`
- Create: `src/main/ipc/register-handlers.ts`
- Create: `src/preload/index.ts`
- Create: `src/shared/ipc-contract.ts`
- Modify: `src/renderer/index.html`
- Modify: `src/renderer/src/main.ts`
- Modify: `src/renderer/src/App.vue`
- Create: `tests/unit/ipc/ipc-contract.test.ts`

- [ ] **Step 1: Write failing IPC schema tests**

Test commands for list/create/update/delete/start/stop pile, gun action, scenario action, log query and export. Reject unknown keys, invalid pile IDs and renderer-supplied filesystem paths outside approved dialogs.

- [ ] **Step 2: Run and confirm missing contract**

Run: `pnpm exec vitest run tests/unit/ipc/ipc-contract.test.ts`

- [ ] **Step 3: Implement service and IPC validation**

Expose only serializable snapshots. Main handlers validate every payload with Zod and map domain errors to Chinese user-facing error codes without losing the underlying protocol reason.

- [ ] **Step 4: Implement secure BrowserWindow and preload bridge**

Set `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; deny navigation and unexpected window creation. Preload exposes explicit methods, not generic `invoke(channel)`.

- [ ] **Step 5: Verify shell starts and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/ipc
pnpm build
```

Expected: Electron bundles main/preload/renderer without errors.

```powershell
git add src/main src/preload src/shared src/renderer tests/unit/ipc
git commit -m "feat: add secure Electron application shell"
```

### Task 13: Build Pile Management Workbench

**Files:**
- Create: `src/renderer/src/styles/tokens.css`
- Create: `src/renderer/src/styles/base.css`
- Create: `src/renderer/src/stores/runtime.ts`
- Create: `src/renderer/src/components/PileSidebar.vue`
- Create: `src/renderer/src/components/PileHeader.vue`
- Create: `src/renderer/src/views/WorkbenchView.vue`
- Create: `src/renderer/src/views/PileConfigView.vue`
- Create: `tests/renderer/pile-sidebar.test.ts`
- Create: `tests/renderer/pile-config.test.ts`

- [ ] **Step 1: Write failing pile list and form tests**

Assert status, selection, search, batch start/stop and disabled actions. The form must cover and round-trip every Task 7 field: pile code/type/guns, protocol and program versions, network type, SIM/operator, platform host/port, login/auth timeouts, heartbeat/idle/charging/BMS periods, reconnect delay list, disconnect/unplugged/retry policies and default scenario. Cover boundary errors and the nonstandard-period warning. Use accessible roles and names rather than CSS selectors.

- [ ] **Step 2: Run renderer tests and confirm missing components**

Run: `pnpm exec vitest run tests/renderer/pile-sidebar.test.ts tests/renderer/pile-config.test.ts`

- [ ] **Step 3: Implement dense operational layout**

Use a fixed responsive sidebar and unframed main work area. Build the form from the shared field descriptors created in Task 7, while using proper selects, numeric inputs and segmented controls for each type. No marketing hero, decorative gradients, nested cards or oversized headings. Use Lucide icons for familiar actions with tooltips and text where commands need clarity.

- [ ] **Step 4: Wire Pinia to preload events**

Subscribe once on app mount, unsubscribe on unmount, merge versioned snapshots, preserve selected pile across updates and display main-process validation errors beside fields.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/renderer/pile-sidebar.test.ts tests/renderer/pile-config.test.ts
```

```powershell
git add src/renderer tests/renderer
git commit -m "feat: add pile management workbench"
```

### Task 14: Build Gun Operation Panels And Scenario Controls

**Files:**
- Create: `src/renderer/src/components/GunPanel.vue`
- Create: `src/renderer/src/views/ScenarioView.vue`
- Create: `tests/renderer/gun-panel.test.ts`
- Create: `tests/renderer/scenario-view.test.ts`

- [ ] **Step 1: Write failing user-action tests**

Cover take/return, plug/unplug, card, VIN, local stop, emergency stop/reset, BMS ready/fault, device fault/clear and disabled reason tooltips. Verify field state and vehicle state are separate.

- [ ] **Step 2: Write failing metric and scenario tests**

Assert stable metric layout for longest transaction ID and amounts, automatic/manual mode, explicit “next phase” action in manual mode, end condition, integer speed, parameter precision, apply scope (current gun or all same-type guns), save/load/delete template, bundled AC/DC defaults, and immediate/next-stage faults including delayed replies, duplicate bills, wrong stop reasons and illegal time buckets.

- [ ] **Step 3: Implement gun panel**

Use one bounded card per gun, stable grid tracks and no nested cards. Buttons send commands only; optimistic local state is forbidden because main state machine is authoritative.

- [ ] **Step 4: Implement scenario controls**

Use segmented controls for mode and apply scope, selects for end condition, numeric inputs for protocol precision, switches for binary settings, a clear single-step command, template menu and grouped fault menus. Show current override separately from saved defaults and require confirmation before applying one scenario to multiple guns.

- [ ] **Step 5: Verify and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/renderer/gun-panel.test.ts tests/renderer/scenario-view.test.ts
```

```powershell
git add src/renderer/src/components/GunPanel.vue src/renderer/src/views/ScenarioView.vue tests/renderer
git commit -m "feat: add gun operations and scenarios"
```

### Task 15: Build Billing, Platform, Order And Protocol Views

**Files:**
- Create: `src/renderer/src/components/ProtocolLog.vue`
- Create: `src/renderer/src/views/BillingModelView.vue`
- Create: `src/renderer/src/views/PlatformSettingsView.vue`
- Create: `src/renderer/src/views/OrdersView.vue`
- Create: `tests/renderer/protocol-log.test.ts`
- Create: `tests/renderer/detail-views.test.ts`

- [ ] **Step 1: Write failing log behavior tests**

Test filters by pile/gun/type/direction/error, parsed field expansion, full HEX, CRC status, bounded rendering and export action.

- [ ] **Step 2: Write failing detail-view tests**

Assert local versus effective settings, four rates, 48 periods, model history, work/power/time/balance changes, order model snapshot, retry strategy, failed zero-energy bills, log retention input `1..365`, current rolled-file count and next scheduled prune.

- [ ] **Step 3: Implement protocol log with virtualization or bounded paging**

Keep the most recent bounded page in the renderer; request older data from main. Never stream unbounded logs into Pinia. Preserve raw business identifiers in the diagnostic log, while normal summaries use readable pile/gun labels.

- [ ] **Step 4: Implement details and export states**

Show protocol-native precision without float reformatting. Distinguish pending, confirmed, illegal and exhausted bills. Provide explicit masked/unmasked export choice. Put retention controls in platform/tool settings and show that changing retention schedules pruning without synchronously deleting files used by an export.

- [ ] **Step 5: Verify desktop UI milestone and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/renderer
pnpm build
```

```powershell
git add src/renderer tests/renderer
git commit -m "feat: add billing and protocol inspection views"
```

### Task 16: Implement Exit Protection And Abnormal-Restart Recovery

**Files:**
- Create: `src/main/lifecycle/exit-coordinator.ts`
- Create: `src/main/lifecycle/recovery-service.ts`
- Create: `src/renderer/src/components/ExitDialog.vue`
- Create: `src/renderer/src/views/RecoveryView.vue`
- Modify: `src/main/index.ts`
- Modify: `src/main/ipc/register-handlers.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/shared/ipc-contract.ts`
- Create: `tests/unit/lifecycle/exit-coordinator.test.ts`
- Create: `tests/unit/lifecycle/recovery-service.test.ts`
- Create: `tests/renderer/exit-dialog.test.ts`
- Create: `tests/renderer/recovery-view.test.ts`

- [ ] **Step 1: Write failing exit-summary and close-choice tests**

Assert the summary counts online piles, active/start-attempt orders and pending bills. No-risk close exits directly. Risky close must pause window closing and offer exactly: cancel, normal stop and exit, force disconnect and exit.

- [ ] **Step 2: Write failing graceful/force/restart tests**

Normal stop applies `0x83` to every active order, generates current nonzero or zero bills as appropriate, writes them for at most 10 seconds, persists unconfirmed bills, then closes. Force disconnect creates no new bill, atomically saves a diagnostic snapshot and closes sockets. On restart, each interrupted order requires an explicit “generate `0x83` bill from snapshot and queue it” or “abandon and retain diagnostic only” decision; neither path auto-resumes charging.

- [ ] **Step 3: Implement lifecycle coordinators**

Intercept Electron `before-quit` and window `close` without recursive close events. Use an injected monotonic timer and runtime service so unit tests control the 10-second deadline. Persist recovery decisions and make them idempotent across another crash during recovery.

- [ ] **Step 4: Implement typed IPC and focused dialogs**

Expose summary, choice and recovery commands as explicit preload methods. `ExitDialog` lists the three counts and actions. `RecoveryView` shows pile, gun, transaction, last energy/amount and snapshot time for each interrupted order; require per-order or apply-all confirmation and keep diagnostic records searchable.

- [ ] **Step 5: Verify lifecycle and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm typecheck
pnpm exec vitest run tests/unit/lifecycle tests/renderer/exit-dialog.test.ts tests/renderer/recovery-view.test.ts
```

Expected: 10-second deadline, pending bill persistence, force snapshot, idempotent restart decisions and cancel-close all pass.

```powershell
git add src/main/lifecycle src/main/index.ts src/main/ipc src/preload src/shared src/renderer/src/components/ExitDialog.vue src/renderer/src/views/RecoveryView.vue tests/unit/lifecycle tests/renderer
git commit -m "feat: protect active sessions on exit"
```

### Task 17: Complete End-To-End Protocol Integration

**Files:**
- Create: `tests/integration/remote-flow.test.ts`
- Create: `tests/integration/card-vin-flow.test.ts`
- Create: `tests/integration/reconnect-flow.test.ts`
- Create: `tests/integration/settings-flow.test.ts`
- Create: `tests/integration/fault-flow.test.ts`

- [ ] **Step 1: Add failing AC/DC remote-flow tests**

For both pile types: login, attempt start before a valid model and assert the gate, model `0x06` consistent/inconsistent/illegal handling with conditional `0x09/0x0A`, plug, `0x34/33`, charging `0x13`, platform `0x36/35`, bill `0x3B/40`. DC additionally asserts `0x15/17/23/25/19`; AC asserts they are absent or zero where specified. Use fake timers to assert idle/charging/BMS cadence, `0x12` immediate response and timer cancellation/restart. Assert sequence `0`, cross-gun increment, wrap and reconnect reset.

- [ ] **Step 2: Add failing card/VIN and failed-start tests**

Cover `0x31/32`, reverse/forward VIN, explicit auth failure and auth timeout with no bill, post-auth failure zero bill, V1.6 unplugged supplement, strict mode, wrong pile/gun no bill and 90-second timeout. Drive local stop and unplug through final state, stop reason, DC ending frames and bill.

- [ ] **Step 3: Add failing reconnect/settings/fault tests**

Cover both disconnect strategies, exact recovery order, all retry policies and duplicate `0x40`. For platform settings assert:

- `0x42`: zero card updates the target gun's current active account without card matching; matching nonzero card succeeds; no active account or mismatched card returns card error, wrong pile/gun returns device error, and failures leave balance unchanged;
- `0x52`: valid work/power updates and replies success; wrong pile or invalid power replies failure and leaves effective settings unchanged;
- `0x56`: valid target/time updates pile offset and reuses request sequence; wrong pile or malformed time has no representable failure result, so it logs rejection, leaves time unchanged and sends no misleading success response;
- `0x58`: valid model updates only future orders and replies success; wrong pile, invalid rate/period/model replies failure and leaves effective model unchanged;
- every emitted `0x41/0x51/0x55/0x57` reuses the request sequence.

Also assert clock priority, disabling test offset, active-order frozen clock versus next-order updated clock, emergency stop, device/module fault, temperature fault, electronic-lock fault, BMS timeout, automatic SOC/energy/amount/time completion and malformed transport frames. Run 10 mixed piles plus a concurrent multi-gun flow and assert 11th-start rejection and isolation.

- [ ] **Step 4: Implement missing orchestration only**

Fix gaps in runtime effects and message mapping. Do not weaken assertions or add out-of-scope protocol frames to make tests pass.

- [ ] **Step 5: Run full headless acceptance and commit**

Run the following as separate commands and stop on the first nonzero exit:

```powershell
pnpm verify:protocol
pnpm typecheck
pnpm lint
pnpm test
```

Expected: all unit, renderer and integration tests pass with no unhandled timer/socket resources.

```powershell
git add src tests
git commit -m "test: verify complete YKC charging flows"
```

### Task 18: Package, Visually Verify And Document Windows Delivery

**Files:**
- Modify: `package.json`
- Modify: `src/main/index.ts`
- Modify: `src/main/persistence/data-root.ts`
- Create: `build/icon.ico`
- Create: `scripts/after-pack.mjs`
- Create: `scripts/build-upgrade-fixture.mjs`
- Create: `scripts/smoke-windows-artifact.ps1`
- Create: `tests/e2e/desktop.spec.ts`
- Create: `tests/unit/main/smoke-cli.test.ts`
- Create: `docs/user-guide.md`
- Create: `docs/release-checklist.md`

- [ ] **Step 1: Write failing Electron E2E workflow**

Launch Electron with a temporary data root. Confirm the packaged default AC/DC normal templates exist. Create one DC two-gun pile and one AC one-gun pile against the fake platform, run plug/start/stop, inspect model and bill, export logs, trigger cancel-close, graceful close and forced-close recovery, restart app, resolve the diagnostic snapshot and confirm persistence.

- [ ] **Step 2: Add screenshot and responsive assertions**

Capture at `1440x900`, `1024x768` and a narrow minimum supported window. Assert no text overlap, clipped buttons, blank work area or horizontal page scrolling. Use Playwright screenshots and pixel checks on nonempty main regions.

Before Step 3, write `tests/unit/main/smoke-cli.test.ts` for argument parsing, invalid/missing values, installed versus portable data-root precedence, marker write/assert, repository initialization and nonzero failure codes.

Run: `pnpm exec vitest run tests/unit/main/smoke-cli.test.ts`

Expected: FAIL because the smoke CLI parser and commands do not exist.

- [ ] **Step 3: Configure NSIS and portable targets**

Set app ID/name, x64-only Windows targets, artifact names containing version, install and Start Menu/Desktop shortcuts, uninstall entry, portable marker/data-root behavior and files whitelist. Include both default scenario JSON files and exclude tests/development source maps. Build only after `verify:protocol` and tests. `build-upgrade-fixture.mjs` produces a lower-version installer from the same source and unique artifact name without modifying committed package metadata.

Add main-process-only smoke CLI options used by the artifact script: `--data-root`, `--smoke-write-marker`, `--smoke-assert-marker` and `--smoke-exit`. They initialize the same repositories as the normal app, write/assert a migration marker, return nonzero on failure and never expose arbitrary paths to the renderer. Unit-test parsing and installed/portable data-root precedence before using them in the PowerShell script.

- [ ] **Step 4: Write user guide and artifact smoke checks**

Document install/portable startup, platform address, 14-digit pile creation, AC/DC scenarios, physical buttons, billing views, fault injection, exports, pending bills and shutdown recovery. `after-pack.mjs` verifies both artifacts exist, are nonzero, include the default templates, and packaged resources do not include tests or development source maps.

`smoke-windows-artifact.ps1` must accept old installer, current installer and portable executable paths and perform on a disposable test account or VM:

1. silent-install the lower-version fixture and launch its real installed executable with a temporary data root;
2. write a persistence marker through the application smoke command;
3. install the current version over it, launch the installed executable, and verify the marker and config migration;
4. verify Start Menu and Desktop shortcuts target the installed executable;
5. run the uninstaller silently and verify application files/shortcuts are removed while user data follows the documented retention choice;
6. launch the actual portable executable from a writable folder and verify its data is adjacent and isolated from installed data;
7. return nonzero on any failure and write machine/OS/version/artifact hashes to a result JSON.

`docs/release-checklist.md` has required rows for Windows 10 22H2 x64 and Windows 11 x64. A release is not accepted until the script result and manual UI launch/screenshot evidence are recorded for both rows. If only one OS is available locally, mark delivery verification incomplete rather than claiming success.

- [ ] **Step 5: Run final verification and commit**

Run:

```powershell
pnpm verify:protocol
pnpm typecheck
pnpm lint
pnpm test:coverage
pnpm build
pnpm test:e2e
pnpm dist:win
node scripts/after-pack.mjs
node scripts/build-upgrade-fixture.mjs
powershell -ExecutionPolicy Bypass -File scripts/smoke-windows-artifact.ps1 -OldInstaller release/YKC-Charger-Simulator-0.0.1-Setup.exe -CurrentInstaller release/YKC-Charger-Simulator-0.1.0-Setup.exe -Portable release/YKC-Charger-Simulator-0.1.0-Portable.exe
```

Expected:

- all commands exit 0;
- protocol hash matches;
- fixed billing integer vectors pass;
- Electron E2E screenshots show nonblank, nonoverlapping UI;
- `release/` contains one NSIS `Setup.exe` and one portable `.exe`, both x64.
- actual installed, upgraded, uninstalled and portable executables pass on the current test OS;
- both Windows 10 22H2 x64 and Windows 11 x64 checklist rows contain evidence before delivery is declared complete.

```powershell
git add package.json build scripts tests/e2e tests/unit/main/smoke-cli.test.ts docs/user-guide.md docs/release-checklist.md src/main/defaults src/main/index.ts src/main/persistence/data-root.ts
git commit -m "build: package Windows charger simulator"
```

## Final Acceptance Checklist

- [ ] Run up to 10 mixed AC/DC piles with 1-8 independent guns each.
- [ ] Verify login, heartbeat, rate model, settings and reconnect isolation.
- [ ] Verify remote, card and VIN success/failure flows.
- [ ] Verify physical user actions and every configured stop path.
- [ ] Verify failed valid starts produce zero-energy bills and wrong targets do not.
- [ ] Verify realtime fields, rate buckets and `0x3B` use identical transaction data.
- [ ] Verify all three retry profiles across disconnect and app restart.
- [ ] Verify logs identify pile, gun, frame, sequence, field and CRC.
- [ ] Verify installed and portable data roots and shutdown recovery.
- [ ] Verify Windows 10 22H2 x64 and Windows 11 x64 artifacts.
