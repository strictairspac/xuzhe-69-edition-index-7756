<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LayoutMode } from '../core/types'
import { comparePlans, columnLabel, LINES_PER_COLUMN, modeLabels } from '../domain/layout'
import type { LayoutPlan, LayoutColumn } from '../domain/layout'
import { useWorkspace, workspace } from '../store'
import { rowTime } from '../core/workspace'

const app = useWorkspace()
const receipt = ref('')
const error = ref('')
const notice = ref('')
const mode = computed<LayoutMode>(() => app.state.layoutMode ?? 'whole')
const comparison = computed(() => comparePlans(app.state))
const plan = computed<LayoutPlan>(() => comparison.value[mode.value])
const sealCount = computed(() => (app.state.seals ?? []).length)
const canPrint = computed(() => sealCount.value < 2
  && app.state.role !== 'reader'
  && plan.value.columns.some(column => !column.sealed && column.rows.length))

function headwordsOf(column: LayoutColumn): number {
  return column.rows.filter(row => row.kind === 'headword').length
}
function seal() {
  const seals = (app.state.seals ?? []).length
  error.value = workspace.sealColumn(receipt.value)
  if (!error.value) {
    receipt.value = ''
    notice.value = seals < (app.state.seals ?? []).length ? '回执已登记，栏已封定。' : '该回执已登记过，未重复占栏。'
  } else {
    notice.value = ''
  }
}
function switchMode(next: LayoutMode) {
  error.value = workspace.layoutMode(next)
  notice.value = ''
}
function reset() {
  error.value = workspace.resetSeals()
  receipt.value = ''
  notice.value = ''
}
</script>

<template>
  <div class="layout-stack" data-testid="layout">
    <section class="panel">
      <div class="actions layout-head">
        <h2>今晚排栏</h2>
        <small>两栏 · 每栏 {{ LINES_PER_COLUMN }} 行 · 组序沿用录入顺序</small>
      </div>
      <div class="scenarios layout-modes" aria-label="排法">
        <button v-for="(label, key) in modeLabels" :key="key" type="button" class="scenario" :data-testid="'layout-mode-' + key" :aria-pressed="mode === key" @click="switchMode(key as LayoutMode)">
          <strong>{{ label }}<em class="mode-count">{{ comparison[key as LayoutMode].totals.onPaper }} 条上纸</em></strong>
          <small>{{ key === 'whole' ? '读者能在同一栏读完整组，拆组续栏时补印组名。' : '优先把本栏排满，拆开的组留到下一栏续印并补组名。' }}</small>
        </button>
      </div>

      <dl class="metrics layout-metrics">
        <div class="metric"><dt>词头总数</dt><dd><strong>{{ plan.totals.total }}</strong><small>组内按本次清样词序</small></dd></div>
        <div class="metric"><dt>已印上纸</dt><dd><strong>{{ plan.totals.printed }}</strong><small>凭回执封栏</small></dd></div>
        <div class="metric"><dt>本次可上纸</dt><dd><strong>{{ plan.totals.onPaper }} / {{ plan.totals.total }}</strong><small>含组名 {{ plan.totals.headers }} 行</small></dd></div>
        <div class="metric"><dt>留到下一期</dt><dd><strong>{{ plan.leftovers.length }}</strong><small>两栏余下的词头</small></dd></div>
        <div class="metric"><dt>补遗</dt><dd><strong>{{ plan.supplements.length }}</strong><small>落在已封栏词序以内</small></dd></div>
      </dl>

      <div class="layout-columns">
        <article v-for="column in plan.columns" :key="column.index" class="layout-column" :data-column="column.index" :data-sealed="column.sealed ? 'true' : 'false'" :class="{ sealed: column.sealed }">
          <header class="layout-column-head">
            <h3>{{ columnLabel(column.index) }}</h3>
            <StatusPill :tone="column.sealed ? 'good' : 'neutral'">{{ column.sealed ? '已封栏' : headwordsOf(column) + ' 词头上纸' }}</StatusPill>
          </header>
          <div v-if="!column.rows.length" class="empty-column-body"><p>此栏尚未排入词头。</p></div>
          <template v-else>
            <ol class="layout-lines">
              <li v-for="(row, line) in column.rows" :key="line" :class="row.kind === 'group' ? 'group-line' : 'word-line'">
                <template v-if="row.kind === 'group'"><span class="group-tag">组名</span>{{ row.group }}<small>续栏补印</small></template>
                <template v-else><span class="line-no">{{ line + 1 }}</span><strong>{{ row.name }}</strong><small>{{ row.group }} · {{ row.edition }} p.{{ row.page }}</small></template>
              </li>
              <li v-for="line in LINES_PER_COLUMN - column.rows.length" :key="'blank-' + line" class="blank-line" aria-hidden="true"><span class="line-no">{{ column.rows.length + line }}</span>—</li>
            </ol>
          </template>
          <p v-if="column.sealed" class="sealed-receipt">回执 {{ column.sealed.receipt }}<br /><small>{{ rowTime(column.sealed.at) }}</small></p>
        </article>
        <article v-for="index in Math.max(0, 2 - plan.columns.length)" :key="'open-' + index" class="layout-column empty-column">
          <header class="layout-column-head"><h3>{{ columnLabel(plan.columns.length + index) }}</h3><StatusPill tone="neutral">待排</StatusPill></header>
          <div class="empty-column-body"><p>此栏尚未排入词头，封栏后按排法继续。</p></div>
        </article>
      </div>

      <p v-if="plan.continuation && plan.resume" class="resume-note warn-note">
        续栏提醒：{{ plan.resume.group }}在前一栏已拆开，{{ columnLabel(plan.printColumn) }}首行须先印组名「{{ plan.resume.group }}」，这一行计入 {{ LINES_PER_COLUMN }} 行。
      </p>
      <p v-if="plan.supplements.length" class="resume-note">
        补遗 {{ plan.supplements.length }} 条：{{ plan.supplements.map(row => row.name).join('、') }}。这些词头落在已封栏的词序以内，已封栏不再改动，留到下期作为补遗。
      </p>
      <p v-if="plan.leftovers.length" class="resume-note">
        留到下一期 {{ plan.leftovers.length }} 条：{{ plan.leftovers.map(row => row.name).join('、') }}。
      </p>
      <p v-if="plan.resume && sealCount > 0 && sealCount < 2" class="resume-note">
        中断后恢复到首个未印词头「{{ plan.resume.name }}」，从{{ columnLabel(plan.printColumn) }}起排。
      </p>
      <p v-else-if="plan.resume && sealCount >= 2" class="resume-note">
        两栏都已封栏，未印词头从「{{ plan.resume.name }}」开始留到下一期。
      </p>
      <p v-else-if="plan.resume" class="resume-note">
        尚未封栏，从首个词头「{{ plan.resume.name }}」起排第一栏。
      </p>
      <p v-else-if="!plan.leftovers.length" class="resume-note">全部词头都已上纸。</p>
      <p v-else class="resume-note">本期两栏已排满，余下词头留到下一期。</p>

      <form class="seal-form" novalidate @submit.prevent="seal">
        <label class="field"><span>封栏回执</span><input v-model="receipt" placeholder="填写排版组回执编号" /></label>
        <AppButton primary type="submit" :disabled="!canPrint">{{ sealCount >= 2 ? '两栏已封' : '凭回执封第 ' + plan.printColumn + " 栏" }}</AppButton>
      </form>
      <p v-if="error" class="feedback" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="notice" role="status">{{ notice }}</p>
      <p class="seal-hint">同一回执重试不会重复占栏；已封栏的词序与行数固定，补录词头按补遗留到下期。</p>
      <p v-if="app.state.role === 'reader'" class="feedback">访客仅可查看已有结论，封栏与排法切换请切换到录入员或复核员。</p>
      <div v-if="sealCount > 0 && app.state.role !== 'reader'" class="actions layout-column-tools">
        <AppButton class="small-button" @click="reset">撤回封栏</AppButton>
        <small>撤回只用于本机演示；已导出的回执不受影响。</small>
      </div>
    </section>
  </div>
</template>
