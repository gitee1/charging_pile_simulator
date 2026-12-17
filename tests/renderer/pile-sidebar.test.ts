import { mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { describe, expect, it, vi } from "vitest";

import PileSidebar from "../../src/renderer/src/components/PileSidebar.vue";
import PileHeader from "../../src/renderer/src/components/PileHeader.vue";
import { createPilesStore } from "../../src/renderer/src/stores/piles";

const success = (operation: string, value: unknown) => ({
  contractVersion: "v1",
  operation,
  ok: true as const,
  value,
});

describe("pile management sidebar", () => {
  it("filters readable pile labels and reports connection and login counts", async () => {
    const store = createPilesStore({} as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        {
          pileCode: "10000000000001",
          pileType: "DC",
          status: "RUNNING",
          connected: true,
          loggedIn: true,
          guns: [{ gunCode: "01" }],
        },
        {
          pileCode: "20000000000002",
          pileType: "AC",
          status: "STOPPED",
          connected: false,
          loggedIn: false,
          guns: [{ gunCode: "01" }, { gunCode: "02" }],
        },
      ],
    });
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });
    expect(wrapper.text()).toContain("已连接 1/2");
    expect(wrapper.text()).toContain("已登录 1/2");
    expect(wrapper.findAll(".pile-row")[0]?.text()).toContain("四轮车");
    expect(wrapper.findAll(".pile-row")[0]?.text()).toContain("直流");
    expect(wrapper.findAll(".pile-row")[0]?.text()).toContain(
      "桩号：10000000000001",
    );
    expect(
      wrapper.findAll(".pile-row")[0]?.find("hr.pile-card-divider").exists(),
    ).toBe(true);
    expect(
      wrapper
        .findAll(".pile-row")[0]
        ?.find(".pile-main .pile-card-footer")
        .exists(),
    ).toBe(false);
    expect(
      wrapper.findAll(".pile-row")[0]?.find(".pile-card-footer").exists(),
    ).toBe(true);
    await wrapper.find('input[aria-label="搜索充电桩"]').setValue("2000");
    expect(wrapper.text()).not.toContain("10000000000001");
    expect(wrapper.text()).toContain("交流");
    expect(wrapper.text()).toContain("桩号：20000000000002");
  });

  it("shows two-wheel identity without adding four-wheel AC/DC labels and keeps custom names searchable", async () => {
    const store = createPilesStore({} as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        {
          pileCode: "1234567890123456",
          protocolFamily: "TWO_WHEEL",
          displayName: "东区慢充柜",
          status: "STOPPED",
          connected: false,
          loggedIn: false,
          portCount: 4,
          guns: [],
        },
      ],
    });
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });
    const row = wrapper.find(".pile-row");
    expect(row.text()).toContain("两轮车");
    expect(row.text()).toContain("主板编号：1234567890123456");
    expect(row.text()).toContain("东区慢充柜");
    expect(row.text()).not.toContain("交流");
    expect(row.text()).not.toContain("直流");
    await wrapper.find('input[aria-label="搜索充电桩"]').setValue("东区慢充柜");
    expect(wrapper.find(".pile-row").exists()).toBe(true);
  });

  it("uses the drag handle to persist the complete pile order", async () => {
    const api = {
      pileReorder: vi.fn(async (request: unknown) => {
        void request;
        return success("pileReorder", []);
      }),
      getSnapshot: vi.fn(async () =>
        success("getSnapshot", {
          revision: 2,
          piles: [
            { pileCode: "20000000000002", status: "STOPPED" },
            { pileCode: "10000000000001", status: "STOPPED" },
          ],
        }),
      ),
    };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        { pileCode: "10000000000001", status: "STOPPED" },
        { pileCode: "20000000000002", status: "STOPPED" },
      ],
    });
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });
    await wrapper.findAll(".drag-handle")[1]!.trigger("dragstart");
    await wrapper.findAll(".pile-row")[0]!.trigger("drop");
    expect(api.pileReorder).toHaveBeenCalledWith({
      pileIds: ["20000000000002", "10000000000001"],
    });
  });

  it("forwards fresh snapshots to the global selection store so the inspector can refresh by revision", () => {
    const globalSelection = {
      selectPile: vi.fn(),
      mergeSnapshot: vi.fn(),
    };
    const store = createPilesStore({} as never, globalSelection);

    store.consumeSnapshot({
      revision: 7,
      piles: [
        {
          pileCode: "10000000000001",
          pileType: "AC",
          status: "RUNNING",
          gunCount: 1,
        },
      ],
    });

    expect(globalSelection.mergeSnapshot).toHaveBeenCalledWith({
      revision: 7,
      piles: [{ id: "10000000000001" }],
    });
  });

  it("does not mutate piles until a newer snapshot arrives after an action", async () => {
    let revision = 1;
    const api = {
      pileDelete: vi.fn(async () => success("pileDelete", true)),
      getSnapshot: vi.fn(async () =>
        success("getSnapshot", {
          revision,
          piles: [{ pileCode: "10000000000001", status: "STOPPED" }],
        }),
      ),
    };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision,
      piles: [{ pileCode: "10000000000001", status: "STOPPED" }],
    });
    await store.deletePile("10000000000001");
    expect(store.piles).toHaveLength(1);
    revision = 2;
    api.getSnapshot.mockResolvedValueOnce(
      success("getSnapshot", { revision, piles: [] }),
    );
    await store.refresh();
    expect(store.piles).toHaveLength(0);
  });

  it("keeps creation and copying available at ten and reports the new limit", async () => {
    const store = createPilesStore({} as never);
    const snapshot = (revision: number, count: number) => ({
      revision,
      piles: Array.from({ length: count }, (_, index) => ({
        pileCode: String(index + 1).padStart(14, "0"),
        status: "RUNNING",
      })),
    });
    store.consumeSnapshot(snapshot(1, 10));
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });

    expect(wrapper.get(".sidebar-heading span").text()).toBe("10/1000");
    const create = wrapper.get('button[aria-label="新建充电桩"]');
    expect(create.attributes("disabled")).toBeUndefined();
    expect(wrapper.get('button[aria-label="复制充电桩"]').attributes("disabled")).toBeUndefined();
    await create.trigger("click");
    expect(wrapper.emitted("create")).toHaveLength(1);
    wrapper.unmount();

    store.consumeSnapshot(snapshot(2, 1000));
    expect(store.createDisabledReason).toBe("最多可配置 1000 台充电桩");
    expect(store.copyDisabledReason).toBe("最多可配置 1000 台充电桩，无法复制");
    expect(store.deleteDisabledReason(store.piles[0])).toBe(
      "请先停止充电桩再删除",
    );
  });

  it("keeps multi-selection separate from detail selection and batches all eligible piles", async () => {
    const api = {
      batchStart: vi.fn(async () => success("batchStart", {})),
      getSnapshot: vi.fn(async () =>
        success("getSnapshot", { revision: 1, piles: [] }),
      ),
    };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        { pileCode: "10000000000001", status: "STOPPED" },
        { pileCode: "20000000000002", status: "STOPPED" },
        { pileCode: "30000000000003", status: "RUNNING" },
      ],
    });
    store.togglePileSelection("10000000000001", true);
    store.togglePileSelection("20000000000002", true);
    store.togglePileSelection("30000000000003", true);
    store.selectPile("20000000000002");
    expect(store.selectedPileCodes).toEqual([
      "10000000000001",
      "20000000000002",
      "30000000000003",
    ]);
    expect(store.batchStartDisabledReason).toBe(
      "已自动排除 1 台非停止状态充电桩",
    );
    await store.batchStartSelected();
    expect(api.batchStart).toHaveBeenCalledWith({
      pileIds: ["10000000000001", "20000000000002"],
    });
    expect(store.selectedPileCodes).toEqual([]);
  });

  it("supports select all, invert, and clear for the current filtered list", async () => {
    const store = createPilesStore({} as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        { pileCode: "10000000000001", displayName: "东区", status: "STOPPED" },
        { pileCode: "20000000000002", displayName: "西区", status: "STOPPED" },
        {
          pileCode: "30000000000003",
          displayName: "东区备用",
          status: "STOPPED",
        },
      ],
    });
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });

    await wrapper.findAll("button.selection-action")[0]!.trigger("click");
    expect(store.selectedPileCodes).toEqual([
      "10000000000001",
      "20000000000002",
      "30000000000003",
    ]);

    await wrapper.find('input[aria-label="搜索充电桩"]').setValue("西区");
    await wrapper.findAll("button.selection-action")[1]!.trigger("click");
    expect(store.selectedPileCodes).toEqual([
      "10000000000001",
      "30000000000003",
    ]);

    await wrapper.findAll("button.selection-action")[2]!.trigger("click");
    expect(store.selectedPileCodes).toEqual([]);
  });

  it("opens a single-pile start action from the card context menu without changing selection", async () => {
    const api = {
      batchStart: vi.fn(async () => success("batchStart", {})),
      getSnapshot: vi.fn(async () =>
        success("getSnapshot", {
          revision: 2,
          piles: [
            { pileCode: "10000000000001", status: "STARTING" },
            { pileCode: "20000000000002", status: "STOPPED" },
          ],
        }),
      ),
    };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [
        { pileCode: "10000000000001", status: "STOPPED" },
        { pileCode: "20000000000002", status: "STOPPED" },
      ],
    });
    store.togglePileSelection("20000000000002", true);
    store.selectPile("20000000000002");
    const wrapper = mount(PileSidebar, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });

    await wrapper
      .findAll(".pile-row")[0]!
      .trigger("contextmenu", { clientX: 20, clientY: 20 });
    expect(wrapper.find(".pile-context-menu").text()).toContain("启动充电桩");
    await wrapper.find(".context-menu-item").trigger("click");

    expect(api.batchStart).toHaveBeenCalledWith({
      pileIds: ["10000000000001"],
    });
    expect(store.selectedPileCodes).toEqual(["20000000000002"]);
    expect(store.selectedPileCode).toBe("20000000000002");
  });

  it("keeps batch selection after a failed batch action", async () => {
    const api = {
      batchStop: vi.fn(async () => ({
        contractVersion: "v1",
        operation: "batchStop",
        ok: false as const,
        error: { code: "INTERNAL_ERROR", message: "stop failed" },
      })),
    };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [{ pileCode: "10000000000001", status: "RUNNING" }],
    });
    store.togglePileSelection("10000000000001", true);

    await store.batchStopSelected();

    expect(store.selectedPileCodes).toEqual(["10000000000001"]);
    expect(store.error).toBe("操作失败，请稍后重试");
  });

  it("disables batch actions when none of the selected piles are eligible", async () => {
    const api = { batchStart: vi.fn(async () => success("batchStart", {})) };
    const store = createPilesStore(api as never);
    store.consumeSnapshot({
      revision: 1,
      piles: [{ pileCode: "10000000000001", status: "RUNNING" }],
    });
    store.togglePileSelection("10000000000001", true);
    const wrapper = mount(PileHeader, {
      props: { store },
      global: { plugins: [ElementPlus] },
    });
    const button = wrapper
      .findAll("button")
      .find((candidate) => candidate.text().includes("批量启动"));
    expect(button?.attributes("disabled")).toBeDefined();
    await button?.trigger("click");
    expect(api.batchStart).not.toHaveBeenCalled();
    expect(store.batchStartDisabledReason).toBe("所选充电桩均非停止状态");
  });
});
