export type InputValue = string | number
export type Field = { key: string; label: string; type: 'number' | 'text' | 'select'; unit?: string; min?: number; max?: number; step?: number; options?: string[] }
export type Item = { id: string; name: string; group: string; values: Record<string, InputValue>; note: string; origin?: ItemOrigin; protectedFields?: string[]; lockDelete?: boolean }
export type Scenario = { name: string; description: string; values: Record<string, InputValue> }
export type Tone = 'good' | 'warn' | 'neutral'
export type Finding = { id: string; title: string; detail: string; value: string; tone: Tone }
export type Metric = { label: string; value: string; detail: string }
export type Mark = { label: string; value: number; limit?: number; group?: string }
export type PlotBlock = { x: number; y: number; width: number; height: number; label?: string; tone?: Tone }
export type PlotPath = { points: [number, number][]; tone?: Tone }
export type PlotLayout = { width: number; height: number; blocks?: PlotBlock[]; paths?: PlotPath[] }
export type Plot = { title: string; unit: string; marks: Mark[]; variant: 'bars' | 'line' | 'range' | 'matrix' | 'stack'; layout?: PlotLayout }
export type Result = { headline: string; summary: string; metrics: Metric[]; findings: Finding[]; plot: Plot }
export type Parameters = Record<string, InputValue>

export type Role = 'operator' | 'reviewer' | 'reader'
export type Snapshot = { id: string; at: string; scenario: string; parameters: Parameters; inputs: string[]; result: Result }
export type Handoff = { runId: string; at: string; note: string }

/** 记录来源：用于离线合并的幂等标记，重复导入同一称重单时不重复添料。 */
export type ItemOrigin = { sheetId: string; itemId: string; at: string }

/** 导出的离线称重单；baseItems 是导出方所依据的共同底稿快照，供三路合并对照。 */
export type WeighSheet = {
  format: 'compost-weigh-sheet'
  version: 1
  sheetId: string
  exportedAt: string
  crew: string
  baseId: string
  baseItems: SheetItem[]
  items: SheetItem[]
}

export type SheetItem = {
  id: string
  name: string
  group: string
  values: Record<string, InputValue>
  note: string
  deleted?: boolean
}

export type MergeKind = 'value' | 'delete'
export type ConflictStatus = 'pending' | 'resolved'

export type MergeConflict = {
  id: string
  kind: MergeKind
  itemId: string
  name: string
  /** 同一项上双方各自改动的字段；value 冲突仅含读数不一致的字段。 */
  changedFields: string[]
  base: SheetItem | undefined
  local: SheetItem | undefined
  incoming: SheetItem | undefined
  status: ConflictStatus
  resolution: MergeResolution | undefined
}

export type MergeResolution = {
  side: 'local' | 'incoming'
  at: string
  by: Role
}

export type AutoChange = {
  itemId: string
  name: string
  action: 'update' | 'delete' | 'add'
  /** update 时实际写入的字段；删除/新增动作只存标记。 */
  fields: string[]
  protected?: boolean
  note?: string
}

export type PlannedAdd = {
  /** 应用时分配的工作区新 id。 */
  newId: string
  sourceItemId: string
  name: string
  origin: ItemOrigin
  sheetId: string
}

export type MergeStatus = 'active' | 'abandoned'

export type MergeSession = {
  id: string
  sheetId: string
  crew: string
  importedAt: string
  finishedAt: string | undefined
  status: MergeStatus
  baseId: string
  hasCommonBase: boolean
  conflicts: MergeConflict[]
  autoChanges: AutoChange[]
  plannedAdds: PlannedAdd[]
  /** 冲突的对方数据，供值班员选择时对照。 */
  incomingItems: SheetItem[]
}

export type State = {
  items: Item[]
  runs: Snapshot[]
  handoffs: Handoff[]
  role: Role
  baseId: string
  baseItems: Item[]
  mergeSession: MergeSession | undefined
}
