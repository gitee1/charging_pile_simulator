import { computed, reactive } from "vue";

import {
  MAX_CONFIGURED_PILES,
  type PileInput,
  type ProtocolFamily,
} from "../../../core/domain/pile-fields";
import type { PreloadApi } from "../../../preload/api";
import type {
  Operation,
  OperationResult,
  RequestOf,
} from "../../../shared/ipc-contract";
import { getAppStore } from "./app-singleton";

export interface PileSnapshot {
  readonly id: string;
  readonly pileCode: string;
  readonly displayName: string;
  readonly pileType: "AC" | "DC";
  readonly protocolFamily: ProtocolFamily;
  readonly status: string;
  readonly connected: boolean;
  readonly loggedIn: boolean;
  readonly gunCount: number;
  readonly guns: readonly {
    readonly gunCode: string;
    readonly status?: string;
  }[];
  readonly config: Readonly<Record<string, unknown>>;
}

type PileApi = Partial<{
  [O in Operation]: (
    request: RequestOf<O>,
  ) => Promise<OperationResult<unknown>>;
}>;
type GlobalSelection = {
  selectPile(id: string | null): void;
  mergeSnapshot?(snapshot: {
    revision: number;
    piles: readonly { id: string }[];
  }): boolean;
};
type SnapshotEnvelope = {
  revision?: unknown;
  piles?: unknown;
  value?: unknown;
};

const PILE_CAPACITY_MESSAGE = `最多可配置 ${MAX_CONFIGURED_PILES} 台充电桩`;

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_REQUEST: "请求参数不正确，请检查后重试",
  NOT_FOUND: "未找到指定充电桩",
  CONFLICT: "桩号已存在，请确认是否替换",
  DUPLICATE: "桩号已存在，请确认是否替换",
  CAPACITY_EXCEEDED: PILE_CAPACITY_MESSAGE,
  INTERNAL_ERROR: "操作失败，请稍后重试",
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractPiles(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const outer = record(value);
  if (Array.isArray(outer.piles)) return outer.piles;
  const nested = record(outer.piles);
  return Array.isArray(nested.piles) ? nested.piles : [];
}

function normalizePile(value: unknown): PileSnapshot {
  const source = record(value);
  const config = { ...record(source.config), ...source };
  delete config.config;
  const pileCode = String(source.pileCode ?? source.id ?? "");
  const rawGuns = Array.isArray(source.guns) ? source.guns : [];
  const gunCount = Number(
    source.protocolFamily === "TWO_WHEEL"
      ? (source.portCount ?? rawGuns.length ?? 0)
      : (source.gunCount ?? rawGuns.length ?? 0),
  );
  const status = String(
    source.status ?? source.runtimeStatus ?? "STOPPED",
  ).toUpperCase();
  const connection = String(source.connectionStatus ?? "").toUpperCase();
  const login = String(source.loginStatus ?? "").toUpperCase();
  return Object.freeze({
    id: String(source.id ?? pileCode),
    pileCode,
    displayName:
      typeof source.displayName === "string" ? source.displayName : "",
    pileType: source.pileType === "AC" ? "AC" : "DC",
    protocolFamily: source.protocolFamily === "TWO_WHEEL" ? "TWO_WHEEL" : "V16",
    status,
    connected: source.connected === true || connection === "CONNECTED",
    loggedIn:
      source.loggedIn === true ||
      source.authenticated === true ||
      login === "LOGGED_IN" ||
      login === "SUCCESS",
    gunCount: Number.isInteger(gunCount) && gunCount >= 0 ? gunCount : 0,
    guns: Object.freeze(
      rawGuns.map((gun, index) => {
        const item = record(gun);
        return Object.freeze({
          gunCode: String(item.gunCode ?? item.id ?? index + 1).padStart(
            2,
            "0",
          ),
          ...(item.status ? { status: String(item.status) } : {}),
        });
      }),
    ),
    config: Object.freeze({ ...config }),
  });
}

function validResult(
  operation: string,
  value: unknown,
): value is OperationResult<unknown> {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<OperationResult<unknown>>;
  return (
    typeof result.ok === "boolean" &&
    result.contractVersion === "v1" &&
    result.operation === operation
  );
}

function operationError(code: string, message: string): string {
  if (code === "IMPORT_CONFIRMATION_REQUIRED")
    return "桩号已存在，请确认是否替换";
  if (/duplicate pile code/i.test(message)) return "桩号已存在，请确认是否替换";
  if (/only be (?:edited|deleted) while stopped/i.test(message))
    return "请先停止充电桩再执行此操作";
  if (/pile order must include every configured pile/i.test(message))
    return "桩顺序已变化，请刷新后重试";
  return ERROR_MESSAGES[code] ?? message ?? "操作失败，请稍后重试";
}

declare global {
  interface Window {
    ykc: PreloadApi;
  }
}
const rendererApi = () => (window as Window & { ykc: PreloadApi }).ykc;

export function createPilesStore(
  api: PileApi = rendererApi(),
  globalSelection: GlobalSelection | undefined = getAppStore(),
) {
  const state = reactive({
    revision: 0,
    piles: [] as PileSnapshot[],
    selectedPileCode: null as string | null,
    selectedPileCodes: [] as string[],
    busy: false,
    error: "",
    notice: "",
  });

  const consumeSnapshot = (snapshot: unknown): boolean => {
    const envelope = record(snapshot) as SnapshotEnvelope;
    const revision = Number(envelope.revision);
    if (!Number.isSafeInteger(revision) || revision <= state.revision)
      return false;
    const next = extractPiles(snapshot).map(normalizePile);
    const selected = state.selectedPileCode;
    state.revision = revision;
    state.piles = next;
    state.selectedPileCodes = state.selectedPileCodes.filter((code) =>
      next.some((pile) => pile.pileCode === code),
    );
    state.selectedPileCode =
      selected && next.some((pile) => pile.pileCode === selected)
        ? selected
        : (next[0]?.pileCode ?? null);
    globalSelection?.mergeSnapshot?.({
      revision,
      piles: next.map((pile) => ({ id: pile.id })),
    });
    const selectedPile = next.find(
      (pile) => pile.pileCode === state.selectedPileCode,
    );
    globalSelection?.selectPile(selectedPile?.id ?? null);
    return true;
  };

  const call = async <O extends Operation>(
    operation: O,
    request: RequestOf<O>,
    refreshAfter = true,
  ): Promise<unknown | null> => {
    state.busy = true;
    state.error = "";
    state.notice = "";
    try {
      const method = api[operation] as
        ((input: RequestOf<O>) => Promise<unknown>) | undefined;
      if (!method) throw new Error("当前环境不支持该操作");
      const result = await method(request);
      if (!validResult(operation, result))
        throw new Error("服务返回格式不正确");
      if (!result.ok) {
        state.error = operationError(result.error.code, result.error.message);
        return null;
      }
      const canceled =
        typeof result.value === "object" &&
        result.value !== null &&
        "canceled" in result.value &&
        result.value.canceled === true;
      if (refreshAfter && operation !== "getSnapshot" && !canceled)
        await refresh();
      return result.value;
    } catch (error) {
      state.error =
        error instanceof Error ? error.message : "操作失败，请稍后重试";
      return null;
    } finally {
      state.busy = false;
    }
  };

  const refresh = async (): Promise<boolean> => {
    const value = await call("getSnapshot", {}, false);
    return value !== null && consumeSnapshot(value);
  };

  const selectPile = (pileCode: string | null) => {
    const pile = state.piles.find(
      (candidate) => candidate.pileCode === pileCode,
    );
    state.selectedPileCode = pile?.pileCode ?? null;
    globalSelection?.selectPile(pile?.id ?? null);
  };

  return {
    get revision() {
      return state.revision;
    },
    get piles() {
      return state.piles as readonly PileSnapshot[];
    },
    get selectedPileCode() {
      return state.selectedPileCode;
    },
    get selectedPileCodes() {
      return [...state.selectedPileCodes];
    },
    get selectedPile() {
      return (
        state.piles.find((pile) => pile.pileCode === state.selectedPileCode) ??
        null
      );
    },
    get busy() {
      return state.busy;
    },
    get error() {
      return state.error;
    },
    get notice() {
      return state.notice;
    },
    connectedCount: computed(
      () => state.piles.filter((pile) => pile.connected).length,
    ),
    loggedInCount: computed(
      () => state.piles.filter((pile) => pile.loggedIn).length,
    ),
    get createDisabledReason() {
      return state.piles.length >= MAX_CONFIGURED_PILES
        ? PILE_CAPACITY_MESSAGE
        : "";
    },
    get copyDisabledReason() {
      return state.piles.length >= MAX_CONFIGURED_PILES
        ? `${PILE_CAPACITY_MESSAGE}，无法复制`
        : "";
    },
    get batchStartEligibleCount() {
      return state.selectedPileCodes.filter(
        (code) =>
          state.piles.find((pile) => pile.pileCode === code)?.status ===
          "STOPPED",
      ).length;
    },
    get batchStopEligibleCount() {
      return state.selectedPileCodes.filter(
        (code) =>
          state.piles.find((pile) => pile.pileCode === code)?.status !==
          "STOPPED",
      ).length;
    },
    get batchStartDisabledReason() {
      const excluded =
        state.selectedPileCodes.length - this.batchStartEligibleCount;
      return state.selectedPileCodes.length === 0
        ? "请先勾选充电桩"
        : this.batchStartEligibleCount === 0
          ? "所选充电桩均非停止状态"
          : excluded
            ? `已自动排除 ${excluded} 台非停止状态充电桩`
            : "";
    },
    get batchStopDisabledReason() {
      const excluded =
        state.selectedPileCodes.length - this.batchStopEligibleCount;
      return state.selectedPileCodes.length === 0
        ? "请先勾选充电桩"
        : this.batchStopEligibleCount === 0
          ? "所选充电桩均已停止"
          : excluded
            ? `已自动排除 ${excluded} 台已停止充电桩`
            : "";
    },
    deleteDisabledReason(pile: PileSnapshot) {
      return pile.status === "STOPPED" ? "" : "请先停止充电桩再删除";
    },
    identityDisabledReason(pile: PileSnapshot | null) {
      return pile && pile.status !== "STOPPED"
        ? "运行中的充电桩不可修改桩号、类型、枪数/端口数、协议族和协议版本"
        : "";
    },
    consumeSnapshot,
    refresh,
    selectPile,
    togglePileSelection(pileCode: string, selected: boolean) {
      state.selectedPileCodes = selected
        ? [...new Set([...state.selectedPileCodes, pileCode])]
        : state.selectedPileCodes.filter((code) => code !== pileCode);
    },
    selectAllPiles(
      pileCodes: readonly string[] = state.piles.map((pile) => pile.pileCode),
    ) {
      const available = new Set(state.piles.map((pile) => pile.pileCode));
      const next = [...state.selectedPileCodes, ...pileCodes];
      state.selectedPileCodes = [...new Set(next)].filter((code) =>
        available.has(code),
      );
    },
    invertPileSelection(
      pileCodes: readonly string[] = state.piles.map((pile) => pile.pileCode),
    ) {
      const scope = new Set(pileCodes);
      const selected = new Set(state.selectedPileCodes);
      state.selectedPileCodes = [
        ...state.selectedPileCodes.filter((code) => !scope.has(code)),
        ...state.piles
          .map((pile) => pile.pileCode)
          .filter((code) => scope.has(code) && !selected.has(code)),
      ];
    },
    clearPileSelection() {
      state.selectedPileCodes = [];
    },
    clearFeedback() {
      state.error = "";
      state.notice = "";
    },
    createPile(config: PileInput) {
      return call("pileCreate", {
        config: config as unknown as Record<string, unknown>,
      });
    },
    updatePile(pileCode: string, config: Partial<PileInput>) {
      return call("pileUpdate", {
        pileId: pileCode,
        config: config as unknown as Record<string, unknown>,
      });
    },
    renamePile(pileCode: string, displayName: string) {
      return call("pileUpdate", { pileId: pileCode, config: { displayName } });
    },
    reorderPiles(pileCodes: readonly string[]) {
      return call("pileReorder", { pileIds: [...pileCodes] });
    },
    copyPile(pileCode: string, newPileCode: string) {
      return call("pileCopy", { pileId: pileCode, name: newPileCode });
    },
    deletePile(pileCode: string) {
      return call("pileDelete", { pileId: pileCode });
    },
    batchStart(pileCodes: readonly string[]) {
      return call("batchStart", { pileIds: [...pileCodes] });
    },
    batchStop(pileCodes: readonly string[]) {
      return call("batchStop", { pileIds: [...pileCodes] });
    },
    async batchStartSelected() {
      const pileIds = state.selectedPileCodes.filter(
        (code) =>
          state.piles.find((pile) => pile.pileCode === code)?.status ===
          "STOPPED",
      );
      if (pileIds.length === 0) return null;
      const result = await call("batchStart", { pileIds });
      if (result !== null) state.selectedPileCodes = [];
      return result;
    },
    async batchStopSelected() {
      const pileIds = state.selectedPileCodes.filter(
        (code) =>
          state.piles.find((pile) => pile.pileCode === code)?.status !==
          "STOPPED",
      );
      if (pileIds.length === 0) return null;
      const result = await call("batchStop", { pileIds });
      if (result !== null) state.selectedPileCodes = [];
      return result;
    },
    importConfiguration(format: "json" | "csv", confirm = false) {
      return call(
        format === "json"
          ? "configurationImportJson"
          : "configurationImportCsv",
        {
          kind: "configuration",
          format,
          ...(confirm ? { confirm: true } : {}),
        } as never,
      );
    },
    exportConfiguration(redactSensitive = true) {
      return call(
        "configurationExport",
        { kind: "configuration", redactSensitive },
        false,
      );
    },
  };
}

export type PilesStore = ReturnType<typeof createPilesStore>;

let singleton: PilesStore | undefined;
export function getPilesStore(): PilesStore {
  singleton ??= createPilesStore();
  return singleton;
}
export function resetPilesStoreForTests(): void {
  singleton = undefined;
}
