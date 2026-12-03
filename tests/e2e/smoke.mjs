import { chromium } from '/usr/local/lib/node_modules/@playwright/test/index.mjs'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

const base = 'http://127.0.0.1:18899'
const browser = await chromium.launch()
const page = await browser.newPage()
const errors = []
page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
page.on('pageerror', err => errors.push(String(err)))

// 1. 打开基料称重页，确认合并面板存在
await page.goto(base + '/records')
await page.waitForSelector('[data-testid="merge-panel"]')
assert.ok(await page.getByText('离线合并称重单').first().isVisible())

// 2. 导出甲组称重单
const downloadA = page.waitForEvent('download')
await page.getByRole('button', { name: '导出本组称重单' }).click()
const fileA = await downloadA
const pathA = '/tmp/sheet-a.json'
await fileA.saveAs(pathA)

// 3. 甲组改 CP01 的湿重（录入员身份默认即可）
await page.getByRole('button', { name: '编辑', exact: false }).first().click()
const dialog = page.locator('.edit-sheet')
await dialog.waitFor()
const weightInput = dialog.locator('input[name="weight"]')
await weightInput.fill('7.7')
await page.getByRole('button', { name: '保存记录' }).click()
await page.waitForSelector('.edit-sheet', { state: 'detached' })

// 4. 构造乙组称重单：同一条料改另一项（含水率，自动并入）+ 湿重改成不同读数（冲突）
const sheetA = JSON.parse(fs.readFileSync(pathA, 'utf8'))
const cp01b = sheetA.items.find(i => i.id === 'CP01')
cp01b.values.water = 55          // 乙组独改 → 应自动并入
cp01b.values.weight = 9         // 与甲组 7.7 冲突 → 待裁决
sheetA.crew = '乙组'
const pathB = '/tmp/sheet-b.json'
fs.writeFileSync(pathB, JSON.stringify(sheetA))

// 5. 导入乙组称重单
const fileChooser = page.waitForEvent('filechooser')
await page.getByRole('button', { name: '导入对方称重单' }).click()
const chooser = await fileChooser
await chooser.setFiles(pathB)

// 6. 出现一条待裁决冲突，自动并入提示可见
await page.waitForSelector('[data-testid="conflict-CP01"]')
assert.ok(await page.getByText('同一项读数不一致').isVisible())
assert.ok(await page.getByText(/自动并入/).first().isVisible())
// 甲组的含水率原值应被乙组独改的 55 并入
const rowText = await page.locator('tr.blocked').first().innerText()
assert.ok(rowText.includes('55'), '乙组独改的含水率应自动并入，实际: ' + rowText)

// 7. 试配页：CP01 被禁用并标注待裁决
await page.goto(base + '/workbench')
const cp01Choice = page.getByText(/叶菜修剪屑/).first()
assert.ok((await cp01Choice.innerText()).includes('待裁决'))

// 8. 值班员（复核员）裁决，采用对方
await page.goto(base + '/records')
await page.locator('.switch-role select').selectOption('reviewer')
await page.getByRole('button', { name: '采用对方' }).click()
await page.waitForSelector('[data-testid="conflict-CP01"]', { state: 'detached' })
await page.waitForSelector('[data-testid="merge-panel"]')
const finalRow = page.locator('table tbody tr', { hasText: '叶菜修剪屑' }).first()
assert.ok((await finalRow.innerText()).includes('9'), '应采用对方湿重 9')
assert.ok((await finalRow.innerText()).includes('55'), '自动并入的含水率 55 应保留')

// 9. 无共同底稿场景：篡改 baseId 后导入，应整单独立导入、重名保留
const foreign = JSON.parse(JSON.stringify(sheetA))
foreign.baseId = 'foreign-base-id'
foreign.sheetId = randomUUID()
fs.writeFileSync('/tmp/sheet-foreign.json', JSON.stringify(foreign))
// 上一合并已随裁决完成自动关闭，这里从初始界面重新导入
const fileChooser2 = page.waitForEvent('filechooser')
await page.getByRole('button', { name: '导入对方称重单' }).click()
const chooser2 = await fileChooser2
await chooser2.setFiles('/tmp/sheet-foreign.json')
await page.getByText('无共同底稿·独立导入').waitFor()
assert.ok(await page.getByText('无共同底稿·独立导入').isVisible())
// 重名料翻倍
const nameCount = await page.locator('table tbody tr', { hasText: '叶菜修剪屑' }).count()
assert.ok(nameCount >= 2, '重名的料应各自保留，实际条数: ' + nameCount)

// 10. 重试：再次导入同一张称重单，条数不变（不重复添料）
const beforeRetry = await page.locator('table tbody tr').count()
const fileChooser3 = page.waitForEvent('filechooser')
await page.getByRole('button', { name: '继续导入称重单（中断重试）' }).click()
const chooser3 = await fileChooser3
await chooser3.setFiles('/tmp/sheet-foreign.json')
await page.waitForTimeout(300)
const afterRetry = await page.locator('table tbody tr').count()
assert.equal(afterRetry, beforeRetry, '重试导入不得重复添料')

// 11. 中断恢复：刷新页面后合并会话仍在
await page.reload()
await page.waitForSelector('[data-testid="merge-panel"]')
assert.ok(await page.getByText('无共同底稿·独立导入').isVisible(), '刷新后应恢复合并进度')
assert.ok(await page.getByRole('button', { name: '继续导入称重单（中断重试）' }).isVisible(), '恢复后仍可继续导入')
await page.getByRole('button', { name: '关闭（结果已落库）' }).click()
await page.getByRole('button', { name: '导入对方称重单' }).waitFor()

assert.equal(errors.length, 0, '浏览器控制台不应有错误: ' + errors.join(' | '))
await browser.close()
console.log('E2E OK：自动并入、读数冲突、试配排除、值班员裁决、无共同底稿独立导入、重试幂等、刷新恢复均验证通过')
