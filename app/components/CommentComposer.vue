<script setup lang="ts">
import type { Attachment, Member } from '#shared/types/board'

/**
 * The new-comment form. It owns the draft, so typing re-renders only this form,
 * not the comment list around it (CardComments, CardConversation).
 */
const props = defineProps<{
  members: Member[]
  upload?: (files: File[]) => Promise<Attachment[]>
}>()
const emit = defineEmits<{ submit: [body: string] }>()
const { t } = useI18n()

const draft = ref('')
const empty = computed(() => !draft.value.trim())

function post() {
  const body = draft.value.trim()
  if (!body) return
  draft.value = ''
  emit('submit', body)
}
</script>

<template>
  <form class="space-y-2" @submit.prevent="post">
    <MarkdownEditor v-model="draft" :rows="3" :members="props.members" :upload="props.upload" :placeholder="t('comments.placeholder')" />
    <div class="flex justify-end">
      <UButton type="submit" size="sm" :label="t('comments.submit')" :disabled="empty" />
    </div>
  </form>
</template>
