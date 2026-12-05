<script setup lang="ts">
// How to use a Claude Pro/Max subscription with Kanso: not in the built-in
// assistant (Anthropic offers subscriptions only to Claude Code), but through
// Claude Code with Kanso's MCP server and a personal API token. Shown in the
// assistant panel before a key is set up and on the /account assistant tab.
const emit = defineEmits<{ navigate: [] }>()
const { t } = useI18n()
const toast = useToast()

const mcpUrl = computed(() => import.meta.client ? window.location.origin + appUrl('/api/mcp') : '')
const command = computed(() => `claude mcp add --transport http kanso ${mcpUrl.value} --header "Authorization: Bearer <token>"`)

async function copy() {
  await navigator.clipboard.writeText(command.value)
  toast.add({ title: t('tokens.mcpCopied'), color: 'success' })
}
</script>

<template>
  <div class="space-y-2 rounded-lg border border-default p-3" data-testid="assistant-claude-code">
    <p class="flex items-center gap-1.5 text-sm font-medium">
      <UIcon name="i-lucide-terminal" class="size-4 shrink-0" />
      {{ t('assistant.claudeCode.title') }}
    </p>
    <p class="text-sm text-muted">
      {{ t('assistant.claudeCode.help') }}
    </p>
    <div class="flex items-start gap-1">
      <UTextarea :model-value="command" readonly autoresize :rows="2" class="flex-1 font-mono text-xs" :aria-label="t('tokens.mcpTitle')" @focus="($event.target as HTMLTextAreaElement).select()" />
      <UTooltip :text="t('tokens.mcpCopy')">
        <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-copy" :aria-label="t('tokens.mcpCopy')" @click="copy" />
      </UTooltip>
    </div>
    <UButton
      to="/account?tab=tokens"
      size="sm"
      color="neutral"
      variant="outline"
      icon="i-lucide-key-round"
      :label="t('assistant.claudeCode.createToken')"
      @click="emit('navigate')"
    />
  </div>
</template>
