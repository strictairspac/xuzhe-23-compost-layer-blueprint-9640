import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { initialState } from '../src/core/storage'
import {
  applyResolution, buildWeighSheet, isWeighSheet, pendingConflictIds, planMerge, toSheetItem,
} from '../src/core/merge'
import type { Item, SheetItem, State, WeighSheet } from '../src/core/types'

// Node 22 已提供全局 crypto.randomUUID，浏览器环境同样内置。

function findItem(state: State, id: string): Item {
  const item = state.items.find(row => row.id === id)
  assert.ok(item, '记录应存在: ' + id)
  return item
}

function mutateSheet(sheet: WeighSheet, id: string, patch: Partial<SheetItem>): void {
  const item = sheet.items.find(row => row.id === id)
  assert.ok(item)
  Object.assign(item, patch)
  if (patch.values) item.values = { ...item.values, ...patch.values }
}

/** 模拟另一组离线作业：从共同底稿出发改料、删料、新增料。 */
function crewSheet(state: State, edits: (sheet: WeighSheet) => void): WeighSheet {
  const sheet = buildWeighSheet(state, '乙组')
  edits(sheet)
  return sheet
}

function merge(state: State, sheet: WeighSheet): State {
  const plan = planMerge(state, sheet)
  assert.ok(!('error' in plan), '合并规划不应失败')
  if ('error' in plan) throw new Error(plan.error)
  return { ...state, items: plan.nextItems, mergeSession: plan.session }
}

test('不同字段的改动自动并入，互不覆盖', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => mutateSheet(s, 'CP01', { values: { weight: 6.2 } }))
  // 本机改另一项（含水率）
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP01'
      ? { ...item, values: { ...item.values, water: 77 } } : item),
  }
  const merged = merge(local, sheet)
  const item = findItem(merged, 'CP01')
  assert.equal(item.values.weight, 6.2, '对方的湿重应并入')
  assert.equal(item.values.water, 77, '本机的含水率应保留')
  assert.equal(merged.mergeSession?.conflicts.length, 0, '不应产生冲突')
})

test('同一项读数不同生成待裁决冲突，且该料不参加试配', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => mutateSheet(s, 'CP01', { values: { weight: 9 } }))
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP01'
      ? { ...item, values: { ...item.values, weight: 5.5 } } : item),
  }
  const merged = merge(local, sheet)
  assert.equal(merged.mergeSession?.conflicts.length, 1)
  const conflict = merged.mergeSession!.conflicts[0]
  assert.equal(conflict.kind, 'value')
  assert.deepEqual(conflict.changedFields, ['weight'])
  assert.deepEqual([...pendingConflictIds(merged.mergeSession)], ['CP01'])
})

test('值班员选择对方读数后冲突解除，选本机则维持原值', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => mutateSheet(s, 'CP02', { values: { weight: 4.4 } }))
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP02'
      ? { ...item, values: { ...item.values, weight: 3.3 } } : item),
  }
  let merged = merge(local, sheet)
  const conflict = merged.mergeSession!.conflicts[0]
  merged = {
    ...merged,
    items: applyResolution(merged.items, conflict, 'incoming', merged.mergeSession!.sheetId),
  }
  assert.equal(findItem(merged, 'CP02').values.weight, 4.4, '采用对方读数')
  // 另一场景：选本机
  let mergedLocal = merge(local, sheet)
  const conflictLocal = mergedLocal.mergeSession!.conflicts[0]
  mergedLocal = {
    ...mergedLocal,
    items: applyResolution(mergedLocal.items, conflictLocal, 'local', mergedLocal.mergeSession!.sheetId),
  }
  assert.equal(findItem(mergedLocal, 'CP02').values.weight, 3.3, '保留本机读数')
})

test('一边删除另一边改过产生删除冲突', () => {
  const base = initialState()
  // 对方删除 CP03
  const sheet = crewSheet(base, s => {
    s.items = s.items.filter(row => row.id !== 'CP03')
  })
  // 本机改了 CP03
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP03'
      ? { ...item, values: { ...item.values, weight: 2.8 } } : item),
  }
  const merged = merge(local, sheet)
  assert.equal(merged.mergeSession?.conflicts.length, 1)
  assert.equal(merged.mergeSession?.conflicts[0].kind, 'delete')
  assert.ok(findItem(merged, 'CP03'), '裁决前料应保留')

  // 选对方 → 删除
  const resolvedDelete = applyResolution(merged.items, merged.mergeSession!.conflicts[0], 'incoming', merged.mergeSession!.sheetId)
  assert.ok(!resolvedDelete.some(item => item.id === 'CP03'), '采用对方即删除该料')

  // 反向：本机删除、对方改过 → 选对方即恢复
  const sheet2 = crewSheet(base, s => mutateSheet(s, 'CP03', { values: { weight: 4.1 } }))
  const localDeleted: State = { ...base, items: base.items.filter(item => item.id !== 'CP03') }
  const merged2 = merge(localDeleted, sheet2)
  assert.equal(merged2.mergeSession?.conflicts[0].kind, 'delete')
  const restored = applyResolution(merged2.items, merged2.mergeSession!.conflicts[0], 'incoming', merged2.mergeSession!.sheetId)
  const back = restored.find(item => item.id === 'CP03')
  assert.ok(back, '采用对方应恢复被本机删除的料')
  assert.equal(back!.values.weight, 4.1)
})

test('双方都删除或对方删除而本机未动时自动处理，不产生冲突', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => { s.items = s.items.filter(row => row.id !== 'CP04') })
  const merged = merge(base, sheet)
  assert.equal(merged.mergeSession?.conflicts.length, 0)
  assert.ok(!merged.items.some(item => item.id === 'CP04'), '本机未改动时跟随删除')
})

test('待选期间补记的字段受保护，后续裁决不被旧值覆盖', () => {
  const base = initialState()
  // 第一轮：weight 读数冲突
  const sheet1 = crewSheet(base, s => mutateSheet(s, 'CP01', { values: { weight: 9 } }))
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP01'
      ? { ...item, values: { ...item.values, weight: 5.5 } } : item),
  }
  const merged1 = merge(local, sheet1)
  const conflict = merged1.mergeSession!.conflicts[0]
  // 待选期间本机补记 water，并标记保护
  const guardedItems = merged1.items.map(item => item.id === 'CP01'
    ? { ...item, values: { ...item.values, water: 70 }, protectedFields: ['water'] }
    : item)
  // 同一张单里对方也带了 water 旧值（与底稿不同），构造多字段冲突
  const sheet2 = crewSheet(base, s => mutateSheet(s, 'CP01', { values: { weight: 9, water: 50 } }))
  const local2: State = { ...merged1, items: guardedItems }
  const merged2 = merge(local2, sheet2)
  const multi = merged2.mergeSession?.conflicts.find(row => row.itemId === 'CP01')
  assert.ok(multi)
  assert.deepEqual(multi!.changedFields.sort(), ['water', 'weight'])
  const resolved = applyResolution(merged2.items, multi!, 'incoming', merged2.mergeSession!.sheetId)
  const item = resolved.find(row => row.id === 'CP01')!
  assert.equal(item.values.weight, 9, '未保护字段采用对方')
  assert.equal(item.values.water, 70, '受保护的补记不被对方旧值覆盖')
})

test('中断后重新导入恢复进度，重试不重复添料', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => {
    s.items.push({ id: 'NEW1', name: '现场新料', group: '备料仓', values: { weight: 1, water: 30, carbon: 40, nitrogen: 1, role: '固定层' }, note: '' })
    mutateSheet(s, 'CP01', { values: { weight: 9 } })
  })
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP01'
      ? { ...item, values: { ...item.values, weight: 5.5 } } : item),
  }
  const merged = merge(local, sheet)
  assert.equal(merged.items.filter(item => item.name === '现场新料').length, 1)
  // 模拟中断：保留 items 与会话，重新导入同一张单
  const retry = merge(merged, sheet)
  assert.equal(retry.items.filter(item => item.name === '现场新料').length, 1, '重试不得重复添料')
  assert.equal(retry.mergeSession?.conflicts.length, 1, '冲突仍在，进度可恢复')
})

test('无共同底稿的称重单整单导入，重名各自保留', () => {
  const base = initialState()
  const foreign = buildWeighSheet(initialState(), '外组') // 不同 baseId
  assert.notEqual(foreign.baseId, base.baseId)
  const plan = planMerge(base, foreign)
  assert.ok(!('error' in plan))
  if ('error' in plan) throw new Error(plan.error)
  const before = base.items.length
  assert.equal(plan.nextItems.length, before + foreign.items.length, '整单作为独立来源导入')
  // 重名料各自保留
  const names = new Set(plan.nextItems.map(item => item.name))
  for (const item of foreign.items) assert.ok(names.has(item.name))
  const duplicates = plan.nextItems.filter(item => item.name === foreign.items[0].name)
  assert.equal(duplicates.length, 2, '重名的料各自保留为两条')
  assert.equal(plan.session.conflicts.length, 0, '无共同底稿不产生裁决冲突')
})

test('称重单结构校验', () => {
  assert.equal(isWeighSheet({}), false)
  assert.equal(isWeighSheet({ format: 'compost-weigh-sheet', version: 1 }), false)
  const valid = buildWeighSheet(initialState(), '甲组')
  assert.equal(isWeighSheet(valid), true)
  assert.equal(isWeighSheet({ ...valid, items: [{ id: 1 }] }), false)
})

test('删除锁定的料不会被自动删除或被裁决删除', () => {
  const base = initialState()
  const locked: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP04' ? { ...item, lockDelete: true } : item),
  }
  const sheet = crewSheet(locked, s => { s.items = s.items.filter(row => row.id !== 'CP04') })
  const merged = merge(locked, sheet)
  assert.ok(merged.items.some(item => item.id === 'CP04'), '删除锁定应阻止自动删除')
  const change = merged.mergeSession?.autoChanges.find(row => row.itemId === 'CP04')
  assert.ok(change?.protected)

  // 本机改过+锁定，对方删除 → 删除冲突，选对方仍受锁定保护
  const local2: State = {
    ...locked,
    items: locked.items.map(item => item.id === 'CP04'
      ? { ...item, values: { ...item.values, weight: 2.2 } } : item),
  }
  const sheet2 = crewSheet(local2, s => { s.items = s.items.filter(row => row.id !== 'CP04') })
  const merged2 = merge(local2, sheet2)
  const conflict = merged2.mergeSession?.conflicts[0]
  assert.ok(conflict)
  const after = applyResolution(merged2.items, conflict!, 'incoming', merged2.mergeSession!.sheetId)
  assert.ok(after.some(item => item.id === 'CP04'), '删除锁定下裁决也不能删')
})

test('toSheetItem 与导出往返', () => {
  const base = initialState()
  const sheet = buildWeighSheet(base, '甲组')
  assert.equal(sheet.baseItems.length, base.baseItems.length)
  assert.deepEqual(sheet.baseItems.map(toSheetItem).length, sheet.baseItems.length)
})

test('双方把同一字段改成相同值不算冲突，不同字段各自保留', () => {
  const base = initialState()
  const sheet = crewSheet(base, s => {
    mutateSheet(s, 'CP01', { values: { weight: 6.6 } })
    mutateSheet(s, 'CP02', { values: { water: 71 } })
  })
  const local: State = {
    ...base,
    items: base.items.map(item => {
      if (item.id === 'CP01') return { ...item, values: { ...item.values, weight: 6.6 } }
      if (item.id === 'CP02') return { ...item, values: { ...item.values, carbon: 47 } }
      return item
    }),
  }
  const merged = merge(local, sheet)
  assert.equal(merged.mergeSession?.conflicts.length, 0, '同值改动不产生冲突')
  assert.equal(findItem(merged, 'CP01').values.weight, 6.6)
  assert.equal(findItem(merged, 'CP02').values.water, 71, '对方独改自动并入')
  assert.equal(findItem(merged, 'CP02').values.carbon, 47, '本机独改保留')
})

test('中止合并后已并入内容保留，重新导入可继续裁决', () => {
  const base = initialState()
  // 对方独改 CP02（自动并入）+ 与本机冲突 CP01
  const sheet = crewSheet(base, s => {
    mutateSheet(s, 'CP02', { values: { water: 71 } })
    mutateSheet(s, 'CP01', { values: { weight: 9 } })
  })
  const local: State = {
    ...base,
    items: base.items.map(item => item.id === 'CP01'
      ? { ...item, values: { ...item.values, weight: 5.5 } } : item),
  }
  const merged = merge(local, sheet)
  assert.equal(findItem(merged, 'CP02').values.water, 71, '自动并入已落库')
  // 模拟中止：会话标记 abandoned，但 items 保留
  const abandoned: State = { ...merged, mergeSession: { ...merged.mergeSession!, status: 'abandoned' } }
  assert.equal(findItem(abandoned, 'CP02').values.water, 71, '中止不回滚自动并入')
  // 重新导入同一张单：冲突重新出现，CP02 不会重复处理
  const retried = merge(abandoned, sheet)
  assert.equal(retried.mergeSession?.conflicts.length, 1)
  assert.equal(retried.mergeSession?.conflicts[0].itemId, 'CP01')
  assert.equal(findItem(retried, 'CP02').values.water, 71)
})
