import { meta } from './workspace'
import { seedRecords } from '../domain/records'
import type { Item, State } from './types'

const key = meta.slug + ':workspace:v1'

export function createBaseId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return 'base-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function withOrigin(items: Item[], baseId: string): Item[] {
  return items.map(item => ({ ...item, origin: { sheetId: baseId, itemId: item.id, at: '' } }))
}

export function initialState(): State {
  const baseId = createBaseId()
  const baseItems = structuredClone(seedRecords)
  return {
    items: withOrigin(baseItems, baseId),
    runs: [],
    handoffs: [],
    role: 'operator',
    baseId,
    baseItems,
    mergeSession: undefined,
  }
}

function migrate(raw: Record<string, unknown>): State | undefined {
  if (!Array.isArray(raw.items) || !Array.isArray(raw.runs) || !Array.isArray(raw.handoffs)) return
  if (!['operator', 'reviewer', 'reader'].includes(raw.role as string)) return
  const baseId = typeof raw.baseId === 'string' && raw.baseId ? raw.baseId : createBaseId()
  const baseItems = Array.isArray(raw.baseItems) ? raw.baseItems as Item[] : structuredClone(raw.items as Item[])
  return {
    items: raw.items as Item[],
    runs: raw.runs as State['runs'],
    handoffs: raw.handoffs as State['handoffs'],
    role: raw.role as State['role'],
    baseId,
    baseItems,
    mergeSession: raw.mergeSession as State['mergeSession'],
  }
}

export function readState(): State | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!data || typeof data !== 'object') return
    return migrate(data)
  } catch {
    return undefined
  }
}

export function writeState(state: State) {
  try {
    localStorage.setItem(key, JSON.stringify(state))
    return ''
  } catch {
    return '浏览器无法保存本次更改，请释放存储空间后重试，或先导出交接凭证。'
  }
}
