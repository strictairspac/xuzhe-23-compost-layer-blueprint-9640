<script setup lang="ts">
import { computed, ref } from 'vue'
import { meta } from '../core/workspace'
import { groupNames, matchingRecords } from '../core/records'
import { emptyRecord } from '../core/validation'
import { pendingConflictIds } from '../core/merge'
import type { Item } from '../core/types'
import { fields } from '../domain/records'
import { useWorkspace, workspace } from '../store'
import SectionHead from '../components/SectionHead.vue'
import RecordTable from '../components/RecordTable.vue'
import RecordEditor from '../components/RecordEditor.vue'
import MergePanel from '../components/MergePanel.vue'

const app = useWorkspace()
const query = ref('')
const group = ref('')
const edited = ref<Item>()
const editable = computed(() => app.state.role === 'operator')
const visible = computed(() => matchingRecords(app.state.items, query.value, group.value))
const blockedIds = computed(() => pendingConflictIds(app.state.mergeSession))
</script>

<template>
  <main>
    <SectionHead :title="meta.modules[1]" hint="两组各自离线记料，收工后在此合并称重单；待裁决的料暂不参加试配。">
      <AppButton v-if="editable" primary @click="edited = emptyRecord(fields)">新增记录</AppButton>
    </SectionHead>
    <MergePanel />
    <section class="panel records-panel">
      <div class="filters">
        <label class="field"><span>搜索记录</span><input v-model="query" type="search" placeholder="名称、分组、备注或字段值" /></label>
        <label class="field"><span>分组</span><select v-model="group"><option value="">全部分组</option>
          <option v-for="name in groupNames(app.state.items)" :key="name">{{ name }}</option></select>
        </label>
        <small>{{ visible.length }} / {{ app.state.items.length }} 条</small>
      </div>
      <RecordTable :items="visible" :fields="fields" :editable="editable" :blocked-ids="blockedIds"
        @edit="edited = $event" @lock="workspace.toggleLockDelete($event.id)" />
    </section>
    <RecordEditor v-if="edited && editable" :source="edited" :on-save="workspace.save" :on-remove="workspace.remove" @close="edited = undefined" />
  </main>
</template>
