import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createWorkspace } from '../src/core/state'
import { buildWeighSheet } from '../src/core/merge'
import type { WeighSheet } from '../src/core/types'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => { map.delete(key) },
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}

function setup() {
  globalThis.localStorage = memoryStorage()
  return createWorkspace()
}

function divergingSheet(workspace: ReturnType<typeof createWorkspace>): WeighSheet {
  const sheet = buildWeighSheet(workspace.state(), '乙组')
  const cp01 = sheet.items.find(item => item.id === 'CP01')!
  cp01.values.weight = 99
  return sheet
}

test('完整合并工作流：导入→冲突→试配排除→裁决→恢复试配', () => {
  const ws = setup()

  // 访客不能导入
  ws.role('reader')
  assert.ok(ws.importSheet(divergingSheet(ws)))
  ws.role('operator')

  // 本机把 CP01 改成与对方不同的读数，制造冲突
  const cp01 = ws.state().items.find(item => item.id === 'CP01')!
  const saveError = ws.save({ ...cp01, values: { ...cp01.values, weight: 7.7 } })
  assert.equal(saveError, '')

  const before = ws.state().items.length
  const importError = ws.importSheet(divergingSheet(ws))
  assert.equal(importError, '')
  const session = ws.state().mergeSession
  assert.ok(session && session.status === 'active')
  assert.equal(session.conflicts.length, 1)
  assert.equal(ws.state().items.length, before, '冲突料不会被自动改动')

  // 待裁决期间，含 CP01 的试配自动排除该料但仍可运行
  const runError = ws.run({ ratioLow: 24, ratioHigh: 30, waterLow: 55, waterHigh: 64, carbonCap: 10, nitrogenCap: 8 }, '上午常规试配', ws.state().items.map(item => item.id))
  assert.equal(runError, '')
  const run = ws.state().runs[0]
  assert.ok(!run.inputs.some(input => input.includes('CP01')), '待裁决料不进入演算输入')

  // 录入员不能裁决
  const denied = ws.resolveConflict(session.conflicts[0].id, 'incoming')
  assert.ok(denied)
  ws.role('reviewer')
  const resolveError = ws.resolveConflict(session.conflicts[0].id, 'incoming')
  assert.equal(resolveError, '')
  assert.equal(ws.state().mergeSession, undefined, '全部裁决完会话关闭')
  const merged = ws.state().items.find(item => item.id === 'CP01')!
  assert.equal(merged.values.weight, 99, '采用对方读数')

  // 裁决后该料恢复参加试配
  const again = ws.run({ ratioLow: 24, ratioHigh: 30, waterLow: 55, waterHigh: 64, carbonCap: 10, nitrogenCap: 8 }, '上午常规试配', ws.state().items.map(item => item.id))
  assert.equal(again, '')
  assert.ok(ws.state().runs[0].inputs.some(input => input.includes('CP01')))
})

test('刷新后从浏览器存储恢复合并进度', () => {
  const ws = setup()
  ws.save({ ...ws.state().items[0], values: { ...ws.state().items[0].values, weight: 6.6 } })
  ws.importSheet(divergingSheet(ws))
  assert.equal(ws.state().mergeSession?.conflicts.length, 1)

  const restored = createWorkspace()
  assert.equal(restored.state().mergeSession?.conflicts.length, 1, '合并会话随状态持久化')
  assert.equal(restored.state().mergeSession?.status, 'active')
})

test('重复导入同一张称重单不会重复添料', () => {
  const ws = setup()
  const sheet = buildWeighSheet(ws.state(), '乙组')
  sheet.items.push({ id: 'X1', name: '外组独有料', group: '备料仓', values: { weight: 1, water: 20, carbon: 40, nitrogen: 1, role: '固定层' }, note: '' })
  // 改成无共同底稿，确保走整单独立导入分支
  sheet.baseId = 'other-base'
  assert.equal(ws.importSheet(sheet), '')
  const countAfterFirst = ws.state().items.filter(item => item.name === '外组独有料').length
  assert.equal(countAfterFirst, 1)
  // 再次导入同一张单
  ws.importSheet(sheet)
  const countAfterSecond = ws.state().items.filter(item => item.name === '外组独有料').length
  assert.equal(countAfterSecond, 1, '重试不重复添料')
})

test('待选期间补记的字段被标记保护，保存校验仍然生效', () => {
  const ws = setup()
  const item = ws.state().items.find(row => row.id === 'CP01')!
  // 非法数值被拒
  const bad = ws.save({ ...item, values: { ...item.values, weight: Number('x') } })
  assert.ok(bad)
  // 没有进行中的合并时，普通编辑不加保护
  const ok = ws.save({ ...item, values: { ...item.values, weight: 6.6 } })
  assert.equal(ok, '')
  assert.deepEqual(ws.state().items.find(row => row.id === 'CP01')!.protectedFields, [])

  // 制造一个待裁决的合并（双方对 water 读数不同），再补记 → 补记字段进入保护清单
  ws.save({ ...item, values: { ...item.values, water: 71 } })
  const sheet = buildWeighSheet(ws.state(), '乙组')
  sheet.items.find(row => row.id === 'CP01')!.values.water = 50
  assert.equal(ws.importSheet(sheet), '')
  assert.equal(ws.state().mergeSession?.conflicts.length, 1)
  const during = ws.state().items.find(row => row.id === 'CP01')!
  ws.save({ ...during, values: { ...during.values, weight: 7.1 } })
  assert.deepEqual(ws.state().items.find(row => row.id === 'CP01')!.protectedFields, ['weight'])
})
