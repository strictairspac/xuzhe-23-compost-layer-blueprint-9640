<script setup lang="ts">
import type { Field, Item } from '../core/types'
defineProps<{ items: Item[]; fields: Field[]; editable: boolean; blockedIds?: Set<string> }>()
const emit = defineEmits<{ edit: [item: Item]; lock: [item: Item] }>()
</script>

<template>
  <div v-if="!items.length" class="empty">没有符合条件的记录。请调整搜索或分组。</div>
  <div v-else class="table-scroll"><table aria-label="业务记录">
    <thead><tr><th scope="col">记录名称</th><th scope="col">分组</th>
      <th v-for="field in fields" :key="field.key" scope="col">{{ field.label }} <small v-if="field.unit">{{ field.unit }}</small></th>
      <th scope="col">备注</th><th v-if="editable" scope="col">操作</th>
    </tr></thead>
    <tbody><tr v-for="item in items" :key="item.id" :class="{ blocked: blockedIds?.has(item.id) }">
      <th scope="row">
        {{ item.name }}
        <span class="row-tags">
          <StatusPill v-if="blockedIds?.has(item.id)" tone="warn">待裁决·不参加试配</StatusPill>
          <StatusPill v-if="item.lockDelete" tone="neutral">删除已锁定</StatusPill>
          <StatusPill v-if="item.protectedFields?.length" tone="good">补记已保护</StatusPill>
        </span>
      </th>
      <td>{{ item.group }}</td>
      <td v-for="field in fields" :key="field.key" :class="{ shielded: item.protectedFields?.includes(field.key) }">
        {{ item.values[field.key] }}<small v-if="item.protectedFields?.includes(field.key)" title="待选期间补记，合并不会覆盖"> 🔒</small>
      </td>
      <td>{{ item.note || '—' }}</td>
      <td v-if="editable" class="row-actions">
        <AppButton class="small-button" :aria-label="'编辑 ' + item.name" @click="emit('edit', item)">编辑</AppButton>
        <AppButton class="small-button" :aria-label="'切换删除保护 ' + item.name" @click="emit('lock', item)">
          {{ item.lockDelete ? '解除删除锁' : '锁定删除保护' }}
        </AppButton>
      </td>
    </tr></tbody>
  </table></div>
</template>
