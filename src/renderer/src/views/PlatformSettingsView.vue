<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { ElTag } from 'element-plus'
import ToolSettingsPanel from '../components/ToolSettingsPanel.vue'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
import { getDetailsStore, type DetailsStore } from '../stores/details'
const props = defineProps<{ store?: DetailsStore; pileId?: string; platform?: { workAllowed?: boolean; ratedPowerPercent?: number; effectivePowerCapKw?: string; modelCode?: string } }>()
const store = props.store ?? getDetailsStore()
const platform = computed(() => props.platform ?? store.inspector ?? {})
const platformModelCode = computed(() => props.platform?.modelCode ?? store.inspector?.effectiveModelCode ?? '--')
onMounted(() => { if (props.pileId) void store.loadInspector(props.pileId) })
</script>

<template>
  <section
    class="platform-view workspace-page"
    data-view="platform"
  >
    <WorkspacePageHeader title="平台设置" description="查看平台下发信息，管理模拟器本地工具设置" />
    <div class="platform-scroll workspace-page__scroll">
      <div class="platform-stack">
        <section class="workspace-card">
          <div class="workspace-card__heading">
            <h2 class="workspace-card__title">平台下发（只读）</h2>
          </div>
          <dl class="platform-grid">
            <div>
              <dt>工作许可</dt>
              <dd>
                <ElTag
                  :type="platform.workAllowed === false ? 'danger' : 'success'"
                  disable-transitions
                >
                  {{ platform.workAllowed === false ? '禁止充电' : '允许充电' }}
                </ElTag>
              </dd>
            </div>
            <div>
              <dt>额定功率比例</dt>
              <dd>{{ platform.ratedPowerPercent ?? '--' }}<small>%</small></dd>
            </div>
            <div>
              <dt>有效功率上限</dt>
              <dd>{{ platform.effectivePowerCapKw ?? '--' }} <small>kW</small></dd>
            </div>
            <div>
              <dt>平台计费模型</dt>
              <dd>{{ platformModelCode }}</dd>
            </div>
          </dl>
        </section>
        <ToolSettingsPanel :store="store" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.platform-scroll { container: platform-settings / inline-size; }
.platform-stack { display: grid; max-width: 1080px; gap: var(--workspace-gap); }
.platform-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}

.platform-grid > div {
  display: grid;
  min-width: 0;
  align-content: space-between;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border-quiet);
  border-radius: 7px;
  background: var(--surface-muted);
}

.platform-grid dt { color: var(--text-secondary); font-size: 13px; }
.platform-grid dd {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
  margin: 0;
  font-size: 21px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.platform-grid small { color: var(--text-secondary); font-size: 13px; font-weight: 500; }
.platform-grid :deep(.el-tag) { height: 26px; font-size: 13px; }
.platform-grid :deep(.el-tag--success) { --el-tag-text-color: var(--text-success); }
.platform-grid :deep(.el-tag--danger) { --el-tag-text-color: var(--text-danger); }

@container platform-settings (max-width: 650px) {
  .platform-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
