import { fields } from '../domain/records'
import type {
  AutoChange, Item, ItemOrigin, MergeConflict, MergeSession, PlannedAdd,
  SheetItem, State, WeighSheet,
} from './types'

const valueKeys = fields.map(field => field.key)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isWeighSheet(data: unknown): data is WeighSheet {
  if (!isRecord(data)) return false
  if (data.format !== 'compost-weigh-sheet' || data.version !== 1) return false
  if (typeof data.sheetId !== 'string' || typeof data.baseId !== 'string') return false
  if (!Array.isArray(data.baseItems) || !Array.isArray(data.items)) return false
  return [...data.baseItems, ...data.items].every(entry =>
    isRecord(entry) && typeof entry.id === 'string' && typeof entry.name === 'string'
    && typeof entry.group === 'string' && isRecord(entry.values))
}

export function toSheetItem(item: Item): SheetItem {
  return { id: item.id, name: item.name, group: item.group, values: { ...item.values }, note: item.note }
}

export function buildWeighSheet(state: State, crew: string): WeighSheet {
  return {
    format: 'compost-weigh-sheet',
    version: 1,
    sheetId: crypto.randomUUID(),
    exportedAt: new Date().toISOString(),
    crew: crew.trim() || '未命名小组',
    baseId: state.baseId,
    baseItems: state.baseItems.map(toSheetItem),
    items: state.items.map(toSheetItem),
  }
}

function changedValueFields(base: SheetItem | undefined, side: SheetItem | undefined): string[] {
  if (!base || !side || side.deleted) return []
  return valueKeys.filter(key => {
    const before = base.values[key]
    const after = side.values[key]
    return after !== undefined && before !== after
  })
}

function protectedFieldsOf(item: Item | undefined): Set<string> {
  return new Set(item?.protectedFields ?? [])
}

function originKey(origin: ItemOrigin): string {
  return origin.sheetId + '|' + origin.itemId
}

export function newId(): string {
  return crypto.randomUUID()
}

type Plan = {
  session: MergeSession
  /** 规划阶段即可落库的自动合并结果（无冲突部分）。 */
  nextItems: Item[]
  added: PlannedAdd[]
  autoChanges: AutoChange[]
}

/**
 * 三路合并：以共同底稿为基准，对照本机记录与导入称重单。
 * - 两边改不同项（字段）：自动合并，互不覆盖。
 * - 同一项读数不同 / 一边删除另一边改过：生成待值班员裁决的冲突。
 * - 无共同底稿：整张单作为独立来源导入，重名各自保留。
 */
export function planMerge(state: State, sheet: WeighSheet): Plan | { error: string } {
  if (!isWeighSheet(sheet)) return { error: '文件不是有效的称重单，请确认由本页面导出。' }

  const hasCommonBase = sheet.baseId === state.baseId
  const baseById = new Map(sheet.baseItems.map(item => [item.id, item]))
  const incomingById = new Map(sheet.items.map(item => [item.id, item]))
  const localById = new Map(state.items.map(item => [item.id, item]))
  const knownOrigins = new Set(state.items.map(item => item.origin ? originKey(item.origin) : ''))

  const conflicts: MergeConflict[] = []
  const autoChanges: AutoChange[] = []
  const plannedAdds: PlannedAdd[] = []
  /** 以 id 为键的就地更新，最后统一落盘。 */
  const patches = new Map<string, Partial<Item>>()
  const deletedIds = new Set<string>()
  const restore: Item[] = []

  const stageIncomingItem = (incoming: SheetItem, reason: string): void => {
    const origin: ItemOrigin = { sheetId: sheet.sheetId, itemId: incoming.id, at: sheet.exportedAt }
    if (knownOrigins.has(originKey(origin))) return // 重试或重复导入：不重复添料
    if (plannedAdds.some(add => add.origin.sheetId === origin.sheetId && add.origin.itemId === origin.itemId)) return
    const id = newId()
    plannedAdds.push({ newId: id, sourceItemId: incoming.id, name: incoming.name, origin, sheetId: sheet.sheetId })
    restore.push({ id, name: incoming.name, group: incoming.group, values: { ...incoming.values }, note: incoming.note, origin })
    autoChanges.push({ itemId: id, name: incoming.name, action: 'add', fields: [], note: reason })
  }

  if (!hasCommonBase) {
    // 没有共同底稿：不做 id 对齐，整单独立导入，重名各自保留。
    for (const incoming of sheet.items) {
      if (incoming.deleted) continue
      stageIncomingItem(incoming, '无共同底稿，作为独立来源导入')
    }
  } else {
    const ids = new Set([...baseById.keys(), ...incomingById.keys(), ...localById.keys()])
    for (const id of ids) {
      const base = baseById.get(id)
      const incoming = incomingById.get(id)
      const local = localById.get(id)
      const incomingDeleted = !!incoming?.deleted || (!!base && !incoming)
      const localDeleted = !!base && !local
      const localChanged = changedValueFields(base, local)
      const incomingChanged = incomingDeleted ? [] : changedValueFields(base, incoming)

      // 底稿里没有的 id：属于现场新增料。
      if (!base) {
        if (incoming && !incoming.deleted && !local) stageIncomingItem(incoming, '对方现场新增料')
        continue
      }
      if (localDeleted) {
        // 本机已删除。对方改过 → 删除冲突；对方没动或同样删除 → 维持删除。
        if (incoming && !incoming.deleted && incomingChanged.length) {
          conflicts.push({
            id: newId(), kind: 'delete', itemId: id, name: incoming.name,
            changedFields: incomingChanged, base, local: undefined, incoming,
            status: 'pending', resolution: undefined,
          })
        }
        continue
      }
      if (!local) continue
      if (!incoming || incoming.deleted) {
        if (incomingDeleted) {
          if (localChanged.length) {
            // 一边删除、另一边改过：交值班员选。
            conflicts.push({
              id: newId(), kind: 'delete', itemId: id, name: local.name,
              changedFields: localChanged, base, local: toSheetItem(local), incoming,
              status: 'pending', resolution: undefined,
            })
          } else if (local.lockDelete) {
            autoChanges.push({ itemId: id, name: local.name, action: 'delete', fields: [], protected: true, note: '对方删除了该料，但本机已锁定删除保护，予以保留。' })
          } else {
            deletedIds.add(id)
            autoChanges.push({ itemId: id, name: local.name, action: 'delete', fields: [], note: '对方删除且本机未改动，自动移除。' })
          }
        }
        continue
      }

      // 双方记录都在：按字段拆分。
      const localSet = new Set(localChanged)
      const incomingOnly = incomingChanged.filter(key => !localSet.has(key))
      const overlap = incomingChanged.filter(key => localSet.has(key))
      const clash = overlap.filter(key => local.values[key] !== incoming.values[key])

      // 对方独改的字段：自动并入（受保护字段不覆盖）。
      if (incomingOnly.length) {
        const locked = protectedFieldsOf(local)
        const writable = incomingOnly.filter(key => !locked.has(key))
        const patch: Partial<Item> = {}
        for (const key of writable) patch.values = { ...patch.values, [key]: incoming.values[key] }
        if (writable.length) patches.set(id, { ...patches.get(id), values: { ...local.values, ...(patch.values ?? {}) } })
        autoChanges.push({
          itemId: id, name: local.name, action: 'update',
          fields: writable, protected: writable.length < incomingOnly.length,
          note: writable.length < incomingOnly.length ? '部分字段已锁定保护，未被对方读数覆盖。' : '双方改动字段不同，已自动并入。',
        })
      }
      // 同一项同一读数不同：待裁决。取值相同的同改字段不算冲突。
      if (clash.length) {
        conflicts.push({
          id: newId(), kind: 'value', itemId: id, name: local.name,
          changedFields: clash, base, local: toSheetItem(local), incoming,
          status: 'pending', resolution: undefined,
        })
      }
    }
  }

  const nextItems: Item[] = []
  for (const item of state.items) {
    if (deletedIds.has(item.id)) continue
    const patch = patches.get(item.id)
    nextItems.push(patch ? { ...item, ...patch, values: { ...item.values, ...(patch.values ?? {}) } } : item)
  }
  nextItems.push(...restore)

  const session: MergeSession = {
    id: newId(),
    sheetId: sheet.sheetId,
    crew: sheet.crew,
    importedAt: new Date().toISOString(),
    finishedAt: undefined,
    status: 'active',
    baseId: sheet.baseId,
    hasCommonBase,
    conflicts,
    autoChanges,
    plannedAdds,
    incomingItems: sheet.items,
  }
  return { session, nextItems, added: plannedAdds, autoChanges }
}

/** 待选冲突涉及的料 id；这些料暂不参加试配。 */
export function pendingConflictIds(session: MergeSession | undefined): Set<string> {
  const ids = new Set<string>()
  if (!session) return ids
  for (const conflict of session.conflicts) {
    if (conflict.status === 'pending') ids.add(conflict.itemId)
  }
  return ids
}

export function fieldLabel(key: string): string {
  return fields.find(field => field.key === key)?.label ?? key
}

/**
 * 应用值班员对单条冲突的裁决。返回新的 items 数组；无法应用（料已不存在等）时原样返回。
 */
export function applyResolution(items: Item[], conflict: MergeConflict, side: 'local' | 'incoming', sheetId: string): Item[] {
  const live = items.find(item => item.id === conflict.itemId)
  if (conflict.kind === 'delete') {
    if (side === 'incoming') {
      // 对方的删除意图可能是墓碑标记，也可能是称重单里直接缺了这条记录。
      const incomingDeleted = !conflict.incoming || conflict.incoming.deleted
      if (incomingDeleted) {
        if (live) {
          // 本机改过、对方删除：选对方即删除（删除锁定时拒绝）。
          if (live.lockDelete) return items
          return items.filter(item => item.id !== conflict.itemId)
        }
        return items
      }
      if (live) return items
      // 本机已删、对方改过：选对方即恢复，并打上对方称重单来源，重复导入不会再添一份。
      const incoming = conflict.incoming
      if (!incoming) return items
      const origin: ItemOrigin = { sheetId, itemId: incoming.id, at: new Date().toISOString() }
      const restored: Item = {
        id: conflict.itemId, name: incoming.name, group: incoming.group,
        values: { ...incoming.values }, note: incoming.note, origin,
      }
      return [...items, restored]
    }
    return items // 选本机：维持现状（保留或维持删除）。
  }

  // 读数冲突：选对方才写入，受保护字段不覆盖。
  if (side === 'incoming' && live && conflict.incoming) {
    const locked = protectedFieldsOf(live)
    const values = { ...live.values }
    for (const key of conflict.changedFields) {
      if (locked.has(key)) continue
      values[key] = conflict.incoming.values[key]
    }
    return items.map(item => item.id === live.id ? { ...item, values } : item)
  }
  return items
}
