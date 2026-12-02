<script setup lang="ts">
import type { Comment, Member } from '#shared/types/board'
import type { CardDetailApi } from '~/composables/useCardDetail'

// Absent optional booleans would become false; undefined keeps the fallback.
const props = withDefaults(defineProps<{
  items: Comment[] | null
  /** Writing comments and editing one's own (card editors and commenters). */
  canEdit: boolean
  /** Files in the editor become card attachments: card editors only. Defaults to canEdit. */
  canUpload?: boolean
  isOwner: boolean
  /** Viewers may react too; false while the board is archived or offline. */
  canReact: boolean
  cd: CardDetailApi
  members: Member[]
}>(), { canUpload: undefined })
const { t } = useI18n()

const order = useCommentOrder()
const shown = computed(() => props.items && order.value === 'newest' ? [...props.items].reverse() : props.items ?? [])
</script>

<template>
  <div class="flex flex-col gap-4 pt-2">
    <div class="-mb-2 flex justify-end">
      <CommentOrderToggle />
    </div>
    <CommentComposer
      v-if="props.canEdit"
      :class="order === 'oldest' ? 'order-last' : ''"
      :members="props.members"
      :upload="props.canUpload ?? props.canEdit ? props.cd.upload : undefined"
      @submit="props.cd.addComment"
    />
    <USkeleton v-if="!props.items" class="h-12 w-full" />
    <p v-else-if="!props.items.length" class="text-sm text-muted">
      {{ t('comments.empty') }}
    </p>
    <ul v-else class="space-y-2">
      <CommentItem
        v-for="c in shown"
        :key="c.id"
        :comment="c"
        :can-edit="props.canEdit"
        :can-upload="props.canUpload ?? props.canEdit"
        :is-owner="props.isOwner"
        :can-react="props.canReact"
        :cd="props.cd"
        :members="props.members"
      />
    </ul>
  </div>
</template>
