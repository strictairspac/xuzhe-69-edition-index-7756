import { fields, seedRecords } from '../domain/records'
import { controls } from '../domain/controls'
import { readState, writeState } from './storage'
import { evaluate } from '../domain/analysis'
import { buildPlan, COLUMN_COUNT, defaultParameters, selectedItems } from '../domain/layout'
import { validateFields } from './validation'
import type { Item, LayoutMode, LayoutRow, Parameters, Role, Snapshot, State } from './types'

const initial = (): State => ({ items: structuredClone(seedRecords), runs: [], handoffs: [], role: 'operator', seals: [], layoutMode: 'max' })

export function createWorkspace() {
  let current: State = readState() ?? initial()
  const observers = new Set<() => void>()

  function commit(next: State) {
    const error = writeState(next)
    if (!error) {
      current = next
      for (const refresh of observers) refresh()
    }
    return error
  }

  return {
    state: () => current,
    subscribe(refresh: () => void) {
      observers.add(refresh)
      return () => { observers.delete(refresh) }
    },
    role(role: Role) { return commit({ ...current, role }) },
    save(source: Item) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const item = { ...source, name: source.name.trim(), group: source.group.trim(), values: { ...source.values } }
      if (!item.name || !item.group) return '请填写记录名称和分组。'
      const error = validateFields(fields, item.values)
      if (error) return error
      if (!item.id) return commit({ ...current, items: [...current.items, { ...item, id: crypto.randomUUID() }] })
      return commit({ ...current, items: current.items.map(existing => existing.id === item.id ? item : existing) })
    },
    remove(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      return commit({ ...current, items: current.items.filter(item => item.id !== id) })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const items = current.items.filter(item => selected.includes(item.id))
      if (!items.length) return '请至少选择一条记录。'
      const error = validateFields(controls, parameters)
      if (error) return error
      try {
        const run: Snapshot = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          scenario,
          parameters: { ...parameters },
          inputs: items.map(item => item.name + ' · ' + item.id),
          inputIds: items.map(item => item.id),
          result: evaluate(items, parameters),
        }
        return commit({ ...current, runs: [run, ...current.runs] })
      } catch {
        return '演算未完成，请检查当前输入和参数。'
      }
    },
    layoutMode(mode: LayoutMode) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      return commit({ ...current, layoutMode: mode })
    },
    /** 凭回执封栏。同一回执重试只返回既有栏，不重复占栏。 */
    sealColumn(receipt: string) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const trimmed = receipt.trim()
      if (!trimmed) return '请填写封栏回执。'
      const seals = current.seals ?? []
      const existing = seals.find(seal => seal.receipt === trimmed)
      if (existing) return ''
      if (seals.length >= COLUMN_COUNT) return '今晚两栏都已封栏，余下词头留待下一期。'
      const run = current.runs[0]
      const items = selectedItems(current)
      const plan = buildPlan(items, seals, current.layoutMode ?? 'whole', run?.parameters ?? defaultParameters)
      const column = plan.columns.find(row => !row.sealed)
      if (!column || !column.rows.length) return '当前没有可封栏的排栏结果。'
      const rows: LayoutRow[] = column.rows.map(row => row.kind === 'headword'
        ? { kind: 'headword', id: row.id, name: row.name, group: row.group, edition: row.edition, page: row.page }
        : { kind: 'group', group: row.group })
      const seal = { column: column.index, receipt: trimmed, at: new Date().toISOString(), rows }
      return commit({ ...current, seals: [...seals, seal] })
    },
    /** 仅用于本机演示：撤回封栏，回到重新排栏的状态。 */
    resetSeals() {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      if (!(current.seals ?? []).length) return ''
      return commit({ ...current, seals: [] })
    },
    sign(runId: string, note: string) {
      if (current.role !== 'reviewer') return '请切换到复核员后签发。'
      if (!note.trim()) return '请填写交接说明。'
      if (!current.runs.some(run => run.id === runId)) return '这份演算记录已经不存在。'
      if (current.handoffs.some(handoff => handoff.runId === runId)) return '这份记录已签发。'
      const handoffs = [{ runId, at: new Date().toISOString(), note: note.trim() }, ...current.handoffs]
      return commit({ ...current, handoffs })
    },
  }
}

export const workspace = createWorkspace()
