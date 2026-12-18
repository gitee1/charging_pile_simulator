<script setup lang="ts">
import { BookOpen, CircleCheck, Info, Search } from '@lucide/vue'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import WorkspacePageHeader from '../components/WorkspacePageHeader.vue'
import { helpGroups } from '../content/help'

const route = useRoute()
const search = ref('')
const reader = useTemplateRef('reader')
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim()
const terms = computed(() => normalize(search.value).split(/\s+/).filter(Boolean))

const visibleGroups = computed(() => {
  if (!terms.value.length) return helpGroups
  return helpGroups.map((group) => ({
    ...group,
    topics: group.topics.filter((topic) => {
      const text = normalize([
        group.title, topic.title, topic.summary, topic.entry, topic.keywords,
        ...topic.steps.flatMap((step) => [step.title, step.text]),
        topic.result, topic.tip.title, topic.tip.text,
      ].join(' '))
      return terms.value.every((term) => text.includes(term))
    }),
  })).filter((group) => group.topics.length > 0)
})
const resultCount = computed(() => visibleGroups.value.reduce((count, group) => count + group.topics.length, 0))
const active = computed(() => {
  for (const group of visibleGroups.value) {
    const topic = group.topics.find((item) => item.id === route.query.topic)
    if (topic) return { group, topic }
  }
  const group = visibleGroups.value[0]
  const topic = group?.topics[0]
  return topic ? { group, topic } : undefined
})

watch(() => active.value?.topic.id, () => {
  if (reader.value) reader.value.scrollTop = 0
}, { flush: 'post' })
</script>

<template>
  <section
    class="usage-help workspace-page"
    data-view="help"
  >
    <WorkspacePageHeader
      title="使用帮助"
      description="从建桩、连平台到充电测试和故障排查。"
    >
      <template #actions>
        <label class="help-search">
          <Search
            :size="16"
            aria-hidden="true"
          />
          <input
            v-model="search"
            type="search"
            aria-label="搜索操作手册"
            placeholder="搜索手册：VIN、断网"
          >
        </label>
      </template>
    </WorkspacePageHeader>

    <div class="help-layout workspace-page__split">
      <nav
        class="help-directory"
        aria-labelledby="help-directory-title"
      >
        <div class="help-directory__header">
          <h2 id="help-directory-title">
            操作目录
          </h2>
          <span role="status">{{ resultCount }} 篇</span>
        </div>
        <section
          v-for="group in visibleGroups"
          :key="group.id"
          class="help-group"
        >
          <h3>{{ group.title }}</h3>
          <ul>
            <li
              v-for="topic in group.topics"
              :key="topic.id"
            >
              <RouterLink
                v-slot="{ href, navigate }"
                :to="{ path: '/help', query: { topic: topic.id } }"
                custom
              >
                <a
                  :href="href"
                  :aria-current="active?.topic.id === topic.id ? 'page' : undefined"
                  @click="navigate"
                >{{ topic.title }}</a>
              </RouterLink>
            </li>
          </ul>
        </section>
      </nav>

      <div
        ref="reader"
        class="help-reader workspace-page__scroll"
        role="region"
        aria-label="手册正文"
        tabindex="0"
      >
        <article
          v-if="active"
          class="help-article workspace-card"
          aria-labelledby="help-topic-title"
        >
          <header class="help-article__header">
            <p class="help-article__category">
              <BookOpen
                :size="15"
                aria-hidden="true"
              />{{ active.group.title }}
            </p>
            <h2 id="help-topic-title">
              {{ active.topic.title }}
            </h2>
            <p>{{ active.topic.summary }}</p>
          </header>
          <div class="help-entry">
            <strong>操作入口</strong>
            <span>{{ active.topic.entry }}</span>
          </div>

          <h3 class="help-steps-title">
            操作步骤
          </h3>
          <ol class="help-steps">
            <li
              v-for="(step, index) in active.topic.steps"
              :key="step.title"
            >
              <span
                class="help-step-number"
                aria-hidden="true"
              >{{ index + 1 }}</span>
              <div>
                <h4>{{ step.title }}</h4>
                <p>{{ step.text }}</p>
              </div>
            </li>
          </ol>

          <div class="help-note help-note--result">
            <CircleCheck
              :size="17"
              aria-hidden="true"
            />
            <div>
              <h3>完成标志</h3>
              <p>{{ active.topic.result }}</p>
            </div>
          </div>
          <div class="help-note help-note--tip">
            <Info
              :size="17"
              aria-hidden="true"
            />
            <div>
              <h3>{{ active.topic.tip.title }}</h3>
              <p>{{ active.topic.tip.text }}</p>
            </div>
          </div>
          <footer class="help-article__footer">
            <RouterLink
              class="help-action"
              :to="active.topic.action.to"
            >
              {{ active.topic.action.label }}
            </RouterLink>
          </footer>
        </article>
        <section
          v-else
          class="help-empty workspace-card"
          aria-labelledby="help-empty-title"
        >
          <h2 id="help-empty-title">
            没有找到相关手册
          </h2>
          <p>可试试「建桩」「VIN」「断网」等关键词。</p>
          <button
            class="help-action"
            type="button"
            @click="search = ''"
          >
            清空搜索
          </button>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.help-search {
  position: relative;
  display: flex;
  width: clamp(200px, 21vw, 280px);
  max-width: 100%;
  align-items: center;
  color: var(--text-secondary);
}
.help-search svg { position: absolute; left: 11px; pointer-events: none; }
.help-search input {
  width: 100%;
  min-height: 38px;
  padding: 7px 10px 7px 36px;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--text-workspace);
  font: inherit;
}
.help-search input::placeholder { color: var(--text-secondary); }
.help-search input:focus-visible { outline: 2px solid var(--accent-workspace); outline-offset: 1px; }
.help-layout { --workspace-list-width: clamp(176px, 18%, 216px); }
.help-directory {
  min-width: 0;
  min-height: 0;
  padding: 16px 10px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-right: 1px solid var(--color-border);
  background: var(--surface-muted);
}
.help-directory__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 0 4px 14px;
  padding: 0 3px 10px;
  border-bottom: 1px solid var(--color-border);
}
.help-directory__header h2 { margin: 0; font-size: 15px; }
.help-directory__header span { color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.help-group + .help-group { margin-top: 12px; }
.help-group h3 { margin: 0 0 4px; padding-inline: 8px; color: var(--text-secondary); font-size: 12px; }
.help-group ul { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.help-group a {
  display: flex;
  min-height: 40px;
  align-items: center;
  padding: 6px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--text-workspace);
  font-size: 13px;
  line-height: 1.4;
  text-decoration: none;
  overflow-wrap: anywhere;
}
.help-group a:hover { background: var(--color-surface); border-color: var(--color-border); }
.help-group a[aria-current="page"] {
  border-color: var(--accent-outline);
  background: var(--surface-selected);
  box-shadow: inset 3px 0 var(--accent-workspace);
  color: var(--accent-workspace);
  font-weight: 600;
}
.help-group a:focus-visible { outline-offset: -2px; }
.help-reader:focus-visible { outline: 2px solid var(--accent-workspace); outline-offset: -3px; }
.help-article, .help-empty {
  max-width: 940px;
  margin-inline: auto;
  padding: clamp(16px, 2.1vw, 30px);
  overflow-wrap: anywhere;
}
.help-article__header { margin-bottom: 16px; }
.help-article__header h2 { margin: 7px 0 6px; font-size: clamp(22px, 1.6vw, 28px); line-height: 1.3; }
.help-article__header p { margin: 0; color: var(--text-secondary); line-height: 1.6; }
.help-article__header .help-article__category {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--accent-workspace);
  font-size: 12px;
  font-weight: 600;
}
.help-entry {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  padding: 9px 12px;
  border: 1px solid var(--border-quiet);
  border-radius: 6px;
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.help-entry strong { color: var(--text-workspace); }
.help-steps-title { margin: 20px 0 10px; font-size: 15px; }
.help-steps { display: grid; gap: 14px; margin: 0 0 20px; padding: 0; list-style: none; }
.help-steps li { display: grid; grid-template-columns: 26px minmax(0, 1fr); gap: 10px; }
.help-step-number {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 7px;
  background: var(--surface-selected);
  color: var(--accent-workspace);
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.help-steps h4 { margin: 2px 0 3px; font-size: 14px; line-height: 1.5; }
.help-steps p, .help-note p { margin: 0; color: var(--text-secondary); line-height: 1.65; }
.help-note {
  display: grid;
  grid-template-columns: 17px minmax(0, 1fr);
  gap: 8px;
  padding: 10px 12px;
  border-radius: 7px;
}
.help-note + .help-note { margin-top: 9px; }
.help-note svg { margin-top: 2px; }
.help-note h3 { margin: 0 0 2px; font-size: 13px; line-height: 1.55; }
.help-note p { font-size: 13px; }
.help-note--result { background: var(--surface-success); color: var(--text-success); }
.help-note--tip { background: var(--surface-muted); color: var(--text-workspace); }
.help-note--tip svg { color: var(--accent-workspace); }
.help-article__footer { margin-top: 16px; }
.help-action {
  display: inline-flex;
  min-height: 40px;
  align-items: center;
  padding: 7px 14px;
  border: 1px solid var(--accent-workspace);
  border-radius: 7px;
  background: var(--accent-workspace);
  color: var(--color-surface);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.help-action:hover { background: var(--text-workspace); border-color: var(--text-workspace); }
.help-empty h2 { margin: 0; font-size: 18px; }
.help-empty p { margin: 8px 0 16px; color: var(--text-secondary); }
@media (max-height: 700px) {
  .help-directory { padding-block: 12px; }
  .help-group + .help-group { margin-top: 8px; }
  .help-group a { min-height: 36px; }
}
</style>
