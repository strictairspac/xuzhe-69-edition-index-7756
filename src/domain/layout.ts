import type { Item, LayoutMode, LayoutRow, Parameters, Seal, State } from '../core/types'
import { evaluate } from './analysis'
import { scenarios } from './controls'

/** 今晚只剩两栏，每栏六行。 */
export const COLUMN_COUNT = 2
export const LINES_PER_COLUMN = 6

export type LayoutHeadword = {
  id: string
  name: string
  group: string
  edition: string
  page: number
}

export type LayoutColumn = {
  /** 从 1 开始的栏次。 */
  index: number
  rows: LayoutRow[]
  sealed?: Seal
}

export type LayoutPlan = {
  columns: LayoutColumn[]
  /** 中断后恢复排栏时的首个未印词头。 */
  resume?: LayoutHeadword
  /** 首个未封栏是否正在续印已拆开的组，需要先印一行组名。 */
  continuation: boolean
  /** 两栏都排不进、留到下一期的词头。 */
  leftovers: LayoutHeadword[]
  /** 补录时落在已封栏词序以内的词头，本期留作补遗。 */
  supplements: LayoutHeadword[]
  /** 下一次封栏的栏次。 */
  printColumn: number
  totals: {
    total: number
    printed: number
    planned: number
    onPaper: number
    headers: number
  }
}

export const defaultParameters: Parameters = scenarios[0].values

export const modeLabels: Record<LayoutMode, string> = {
  whole: '整组同栏',
  max: '尽量多收（可拆组）',
}

/** 按本次清样的排序规则取出词头顺序。 */
export function proofRows(items: Item[], parameters: Parameters): LayoutHeadword[] {
  const byId = new Map(items.map(item => [item.id, item]))
  return evaluate(items, parameters).findings.flatMap(finding => {
    const item = byId.get(finding.id)
    if (!item) return []
    return [{
      id: item.id,
      name: item.name,
      group: item.group,
      edition: String(item.values.edition ?? ''),
      page: Number(item.values.page ?? 0),
    }]
  })
}

/** 组序沿用录入时的先后，组内词序沿用本次清样。 */
export function groupSequence(items: Item[], parameters: Parameters = defaultParameters): string[] {
  const groups: string[] = []
  for (const item of items) if (item.group && !groups.includes(item.group)) groups.push(item.group)
  for (const row of proofRows(items, parameters)) if (!groups.includes(row.group)) groups.push(row.group)
  return groups
}

/** 组序为准、组内按清样词序展开后的完整词头表。 */
export function orderedHeadwords(items: Item[], parameters: Parameters = defaultParameters): LayoutHeadword[] {
  const buckets = new Map<string, LayoutHeadword[]>()
  for (const row of proofRows(items, parameters)) {
    const bucket = buckets.get(row.group) ?? []
    bucket.push(row)
    buckets.set(row.group, bucket)
  }
  return groupSequence(items, parameters).flatMap(group => buckets.get(group) ?? [])
}

const headwordRow = (row: LayoutHeadword): LayoutRow => ({
  kind: 'headword', id: row.id, name: row.name, group: row.group, edition: row.edition, page: row.page,
})
const groupRow = (group: string): LayoutRow => ({ kind: 'group', group })

function fillColumn(candidates: LayoutHeadword[], pointer: number, needHeader: boolean, mode: LayoutMode) {
  const rows: LayoutRow[] = []
  let capacity = LINES_PER_COLUMN
  let header = needHeader
  let words = 0
  let split = false

  // 续栏的组名行固定占本栏第一行。
  if (header && pointer < candidates.length) {
    rows.push(groupRow(candidates[pointer].group))
    capacity--
    header = false
  }

  while (pointer < candidates.length && capacity > 0) {
    const group = candidates[pointer].group
    let end = pointer
    while (end < candidates.length && candidates[end].group === group) end++
    const rest = end - pointer

    if (mode === 'whole') {
      // 整组能收进本栏余下位置才排；整组比一栏还长，或本栏只剩组名行时，只能拆组。
      if (rest > capacity && (rest > LINES_PER_COLUMN || words === 0)) {
        while (pointer < end && capacity > 0) {
          rows.push(headwordRow(candidates[pointer]))
          pointer++
          capacity--
          words++
        }
        if (pointer < end) split = true
        break
      }
      if (rest > capacity) break
      while (pointer < end) {
        rows.push(headwordRow(candidates[pointer]))
        pointer++
        capacity--
        words++
      }
      continue
    }

    // 尽量多收：本栏能排多少排多少，排不完的组下一栏续印并补组名行。
    while (pointer < end && capacity > 0) {
      rows.push(headwordRow(candidates[pointer]))
      pointer++
      capacity--
      words++
    }
    if (pointer < end) { split = true; break }
  }

  return { rows, pointer, needHeader: split }
}

export function buildPlan(items: Item[], seals: Seal[], mode: LayoutMode, parameters: Parameters = defaultParameters): LayoutPlan {
  const ordered = orderedHeadwords(items, parameters)
  const orderedSeals = [...seals].sort((a, b) => a.column - b.column)
  const sealedIds = new Set<string>()
  for (const seal of orderedSeals) {
    for (const row of seal.rows) if (row.kind === 'headword') sealedIds.add(row.id)
  }

  // 已封栏都盖在词头表的连续前缀上；补录只会插进这段前缀。
  let prefixEnd = -1
  let lastSealedGroup = ''
  for (const [index, row] of ordered.entries()) {
    if (sealedIds.has(row.id)) {
      prefixEnd = index
      lastSealedGroup = row.group
    }
  }

  const supplements: LayoutHeadword[] = []
  const candidates: LayoutHeadword[] = []
  for (const [index, row] of ordered.entries()) {
    if (sealedIds.has(row.id)) continue
    if (index <= prefixEnd) supplements.push(row)
    else candidates.push(row)
  }

  let needHeader = !!lastSealedGroup && candidates.length > 0 && candidates[0].group === lastSealedGroup
  let pointer = 0
  const columns: LayoutColumn[] = orderedSeals.map(seal => ({ index: seal.column, rows: seal.rows, sealed: seal }))
  for (let index = orderedSeals.length + 1; index <= COLUMN_COUNT; index++) {
    if (pointer >= candidates.length) break
    const filled = fillColumn(candidates, pointer, needHeader, mode)
    if (!filled.rows.length) break
    columns.push({ index, rows: filled.rows })
    pointer = filled.pointer
    needHeader = filled.needHeader
  }

  const sealedRows = orderedSeals.flatMap(seal => seal.rows)
  const sealedHeadwords = sealedRows.filter(row => row.kind === 'headword').length
  const openColumns = columns.filter(column => !column.sealed)
  const planned = openColumns.reduce((sum, column) => sum + column.rows.filter(row => row.kind === 'headword').length, 0)
  const headers = columns.reduce((sum, column) => sum + column.rows.filter(row => row.kind === 'group').length, 0)
  const firstOpen = columns.find(column => !column.sealed)

  return {
    columns,
    resume: candidates[0],
    continuation: !!firstOpen?.rows[0] && firstOpen.rows[0].kind === 'group',
    leftovers: candidates.slice(pointer),
    supplements,
    printColumn: Math.max(1, Math.min(COLUMN_COUNT, orderedSeals.length + 1)),
    totals: {
      total: ordered.length,
      printed: sealedHeadwords,
      planned,
      onPaper: sealedHeadwords + planned,
      headers,
    },
  }
}

/** 工作台按最新一份清样排栏；没有演算时按默认清样。 */
export function selectedItems(state: State): Item[] {
  const ids = state.runs[0]?.inputIds
  return ids?.length ? state.items.filter(item => ids.includes(item.id)) : state.items
}

export function planForState(state: State): LayoutPlan {
  const run = state.runs[0]
  return buildPlan(selectedItems(state), state.seals ?? [], state.layoutMode ?? 'max', run?.parameters ?? defaultParameters)
}

/** 按同一份输入给出两种排法，供工作台比较。 */
export function comparePlans(state: State) {
  const run = state.runs[0]
  const items = selectedItems(state)
  const parameters = run?.parameters ?? defaultParameters
  return {
    whole: buildPlan(items, state.seals ?? [], 'whole', parameters),
    max: buildPlan(items, state.seals ?? [], 'max', parameters),
  }
}

export function columnLabel(index: number): string {
  return ['第一栏', '第二栏'][index - 1] ?? `第 ${index} 栏`
}
