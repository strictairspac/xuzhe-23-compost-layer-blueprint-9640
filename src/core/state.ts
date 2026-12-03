import { fields } from '../domain/records'
import { controls } from '../domain/controls'
import { initialState, readState, writeState } from './storage'
import { evaluate } from '../domain/analysis'
import { validateFields } from './validation'
import { applyResolution, isWeighSheet, pendingConflictIds, planMerge } from './merge'
import type { Item, Parameters, Role, Snapshot, State, WeighSheet } from './types'

export function createWorkspace() {
  let current: State = readState() ?? initialState()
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
      if (!item.id) {
        const created: Item = { ...item, id: crypto.randomUUID(), origin: { sheetId: current.baseId, itemId: crypto.randomUUID(), at: new Date().toISOString() } }
        return commit({ ...current, items: [...current.items, created] })
      }
      // 仅在合并待选期间补记的称量才受保护，合并裁决不会再覆盖这些字段；平时编辑不加锁。
      const previous = current.items.find(existing => existing.id === item.id)
      const guarding = pendingConflictIds(current.mergeSession).has(item.id)
      const guarded = new Set(guarding ? previous?.protectedFields ?? [] : [])
      if (guarding && previous) {
        for (const field of fields) {
          if (previous.values[field.key] !== item.values[field.key]) guarded.add(field.key)
        }
      }
      const merged: Item = { ...item, protectedFields: [...guarded], lockDelete: previous?.lockDelete ?? item.lockDelete }
      return commit({ ...current, items: current.items.map(existing => existing.id === item.id ? merged : existing) })
    },
    remove(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const target = current.items.find(item => item.id === id)
      if (target?.lockDelete) return '该料已锁定删除保护，请先解除后再删除。'
      return commit({ ...current, items: current.items.filter(item => item.id !== id) })
    },
    toggleLockDelete(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      return commit({
        ...current,
        items: current.items.map(item => item.id === id ? { ...item, lockDelete: !item.lockDelete } : item),
      })
    },
    /** 导入另一组导出的称重单：自动合并无冲突部分，冲突留待值班员裁决，进度随状态持久化。 */
    importSheet(raw: unknown) {
      if (current.role === 'reader') return '访客仅可查看，不能导入称重单。'
      if (!isWeighSheet(raw)) return '文件不是有效的称重单，请确认由本页面导出。'
      const sheet = raw as WeighSheet
      // 有待裁决冲突时必须先处理完；无待裁决（含已中止）的会话允许重新导入恢复进度。
      if (current.mergeSession && current.mergeSession.conflicts.some(row => row.status === 'pending')) {
        return '上一份称重单还有待裁决的料，请先裁决或中止当前合并。'
      }
      const plan = planMerge(current, sheet)
      if ('error' in plan) return plan.error
      const session = plan.session
      if (!session.conflicts.length && !session.autoChanges.length && !session.plannedAdds.length) {
        return '称重单中的记录与本机一致，没有需要合并的内容。'
      }
      return commit({ ...current, items: plan.nextItems, mergeSession: session })
    },
    /** 值班员对单条冲突做出选择，立即落库；全部裁决完后关闭本次合并。 */
    resolveConflict(conflictId: string, side: 'local' | 'incoming') {
      if (current.role !== 'reviewer') return '请切换到复核员（值班员）后裁决。'
      const session = current.mergeSession
      if (!session) return '当前没有进行中的合并。'
      const conflict = session.conflicts.find(row => row.id === conflictId)
      if (!conflict || conflict.status !== 'pending') return '该冲突已经裁决。'
      const items = applyResolution(current.items, conflict, side, session.sheetId)
      const conflicts = session.conflicts.map(row => row.id === conflictId
        ? { ...row, status: 'resolved' as const, resolution: { side, at: new Date().toISOString(), by: current.role } }
        : row)
      const pending = conflicts.some(row => row.status === 'pending')
      // 全部裁决完成即关闭本次合并；自动并入与裁决结果均已落库。
      const mergeSession = pending ? { ...session, conflicts } : undefined
      return commit({ ...current, items, mergeSession })
    },
    /** 中止合并：已自动并入的内容保留，未裁决的冲突作废，之后可重新导入恢复进度。 */
    abandonMerge() {
      if (!current.mergeSession) return ''
      return commit({ ...current, mergeSession: { ...current.mergeSession, status: 'abandoned', finishedAt: new Date().toISOString() } })
    },
    /** 全部裁决完成后关闭合并面板；自动并入与裁决结果均已落库，不受影响。 */
    dismissMerge() {
      if (!current.mergeSession) return ''
      return commit({ ...current, mergeSession: undefined })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      // 等人裁决的料暂不参加试配。
      const blocked = pendingConflictIds(current.mergeSession)
      const usable = selected.filter(id => !blocked.has(id))
      const items = current.items.filter(item => usable.includes(item.id))
      if (!items.length) return '请至少选择一条记录。待裁决的料暂不参加试配。'
      const error = validateFields(controls, parameters)
      if (error) return error
      try {
        const run: Snapshot = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          scenario,
          parameters: { ...parameters },
          inputs: items.map(item => item.name + ' · ' + item.id),
          result: evaluate(items, parameters),
        }
        return commit({ ...current, runs: [run, ...current.runs] })
      } catch {
        return '演算未完成，请检查当前输入和参数。'
      }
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
