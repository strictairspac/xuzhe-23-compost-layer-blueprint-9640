<script setup lang="ts">
import { computed, ref } from 'vue'
import { exportWeighSheet, readSheetFile } from '../core/exports'
import { fieldLabel } from '../core/merge'
import { rowTime } from '../core/workspace'
import { useWorkspace, workspace } from '../store'
import type { MergeConflict } from '../core/types'

const app = useWorkspace()
const crew = ref('录入组')
const error = ref('')
const fileInput = ref<HTMLInputElement>()

const session = computed(() => app.state.mergeSession)
const active = computed(() => session.value?.status === 'active')
const pendingCount = computed(() => session.value?.conflicts.filter(row => row.status === 'pending').length ?? 0)
const canReview = computed(() => app.state.role === 'reviewer')
const canOperate = computed(() => app.state.role !== 'reader')

function exportSheet() {
  error.value = ''
  exportWeighSheet(app.state, crew.value)
}

async function chooseFile(event: Event) {
  error.value = ''
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const raw = await readSheetFile(file)
    error.value = workspace.importSheet(raw)
  } catch {
    error.value = '文件读取失败，请确认是本页面导出的称重单 JSON。'
  } finally {
    input.value = ''
  }
}

function pick(conflictId: string, side: 'local' | 'incoming') {
  error.value = workspace.resolveConflict(conflictId, side)
}

function abandon() {
  error.value = workspace.abandonMerge()
}

function dismiss() {
  error.value = workspace.dismissMerge()
}

function displayValue(item: MergeConflict['local'], key: string): string {
  if (!item || item.deleted) return '已删除'
  const value = item.values[key]
  return value === undefined ? '—' : String(value)
}

const actionLabel: Record<string, string> = { update: '并入', delete: '移除', add: '新增' }
</script>

<template>
  <section class="panel merge-panel" data-testid="merge-panel">
    <input ref="fileInput" type="file" accept="application/json,.json" hidden @change="chooseFile" />
    <div class="actions merge-head">
      <h2>离线合并称重单</h2>
      <StatusPill v-if="active" :tone="pendingCount ? 'warn' : 'good'">
        {{ pendingCount ? `待裁决 ${pendingCount} 条` : '全部裁决完成' }}
      </StatusPill>
    </div>

    <template v-if="!session">
      <p>两组志愿者各自离线记料，收工后在此导入对方导出的称重单：不同字段的改动自动并入，读数分歧或删除分歧交由值班员裁决；没有共同底稿的称重单也能整单导入，重名各自保留。</p>
      <div class="merge-tools">
        <label class="field merge-crew"><span>本组名称（写入称重单）</span><input v-model="crew" placeholder="如：甲组" /></label>
        <div class="actions action-row">
          <AppButton :disabled="!canOperate" @click="exportSheet">导出本组称重单</AppButton>
          <AppButton primary :disabled="!canOperate" @click="fileInput?.click()">导入对方称重单</AppButton>
        </div>
      </div>
    </template>

    <template v-else>
      <dl class="merge-meta">
        <div><dt>来源小组</dt><dd>{{ session.crew }}</dd></div>
        <div><dt>导入时间</dt><dd>{{ rowTime(session.importedAt) }}</dd></div>
        <div><dt>共同底稿</dt>
          <dd><StatusPill :tone="session.hasCommonBase ? 'good' : 'warn'">{{ session.hasCommonBase ? '已对齐' : '无共同底稿·独立导入' }}</StatusPill></dd>
        </div>
        <div><dt>状态</dt>
          <dd><StatusPill :tone="active ? (pendingCount ? 'warn' : 'good') : 'neutral'">
            {{ active ? (pendingCount ? `等待值班员裁决 ${pendingCount} 条` : '裁决完成') : '已中止' }}
          </StatusPill></dd>
        </div>
      </dl>

      <div v-if="session.autoChanges.length" class="merge-block">
        <h3>自动处理（{{ session.autoChanges.length }}）</h3>
        <ul class="change-list">
          <li v-for="(change, index) in session.autoChanges" :key="index" class="change-row">
            <StatusPill :tone="change.action === 'delete' ? 'warn' : (change.protected ? 'warn' : 'good')">{{ actionLabel[change.action] }}</StatusPill>
            <div class="change-body">
              <strong>{{ change.name }}</strong>
              <p>{{ change.note }}<template v-if="change.fields.length">（{{ change.fields.map(fieldLabel).join('、') }}）</template></p>
            </div>
          </li>
        </ul>
      </div>

      <div v-if="session.conflicts.length" class="merge-block">
        <h3>冲突裁决（{{ session.conflicts.length }}）</h3>
        <p v-if="!canReview" class="muted">请切换到复核员（值班员）身份后选择保留哪一边。裁决前这些料暂不参加试配。</p>
        <ul class="conflict-list">
          <li v-for="conflict in session.conflicts" :key="conflict.id" class="conflict-row" :data-testid="'conflict-' + conflict.itemId">
            <div class="conflict-title">
              <strong>{{ conflict.name }}</strong>
              <small>{{ conflict.kind === 'value' ? '同一项读数不一致' : '一边删除、另一边改过' }} ·
                {{ conflict.changedFields.map(fieldLabel).join('、') || '整料' }}</small>
              <StatusPill v-if="conflict.status === 'resolved'" tone="good">已选{{ conflict.resolution?.side === 'local' ? '本机' : '对方' }}</StatusPill>
            </div>
            <table v-if="conflict.kind === 'value'" class="diff-table">
              <thead><tr><th scope="col">字段</th><th scope="col">底稿</th><th scope="col">本机读数</th><th scope="col">对方读数</th></tr></thead>
              <tbody>
                <tr v-for="key in conflict.changedFields" :key="key">
                  <th scope="row">{{ fieldLabel(key) }}</th>
                  <td>{{ displayValue(conflict.base, key) }}</td>
                  <td :class="{ picked: conflict.resolution?.side === 'local' }">{{ displayValue(conflict.local, key) }}</td>
                  <td :class="{ picked: conflict.resolution?.side === 'incoming' }">{{ displayValue(conflict.incoming, key) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="delete-diff">
              本机：{{ conflict.local ? '保留并改动了 ' + conflict.changedFields.map(fieldLabel).join('、') : '已删除' }}；
              对方：{{ conflict.incoming && !conflict.incoming.deleted ? '保留并改动了 ' + conflict.changedFields.map(fieldLabel).join('、') : '已删除' }}。
            </p>
            <div v-if="conflict.status === 'pending'" class="actions">
              <AppButton :disabled="!canReview" @click="pick(conflict.id, 'local')">保留本机</AppButton>
              <AppButton primary :disabled="!canReview" @click="pick(conflict.id, 'incoming')">采用对方</AppButton>
            </div>
          </li>
        </ul>
      </div>

      <div class="actions action-row">
        <AppButton v-if="active && pendingCount" :disabled="!canOperate" @click="abandon">中止本次合并</AppButton>
        <AppButton v-if="active && !pendingCount" primary @click="dismiss">关闭（结果已落库）</AppButton>
        <AppButton v-if="!active" primary @click="dismiss">开始新的合并</AppButton>
        <AppButton v-if="session" :disabled="!canOperate" @click="fileInput?.click()">继续导入称重单（中断重试）</AppButton>
        <small v-if="session.finishedAt">结束于 {{ rowTime(session.finishedAt) }}；自动并入的内容不会因关闭而回滚。</small>
      </div>
    </template>

    <p v-if="error" class="feedback" role="alert">{{ error }}</p>
  </section>
</template>
