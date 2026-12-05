<template>
  <NvTooltip>
    <NvText>Error history</NvText>
    <template #reference>
      <NvButton
        aria-label="Error history"
        data-v-step="errors-button"
        icon-name="exclamation-circle"
        size="sm"
        :type="
          route.name === 'errors' && messengerContext?.isViewShown.value
            ? 'plain'
            : 'default'
        "
        @click="messengerContext?.navigateTo({ name: 'errors' })"
      />
    </template>
  </NvTooltip>
</template>
<script setup lang="ts">
import { inject, type Ref } from 'vue'
import { useRoute, type RouteLocationRaw } from 'vue-router'
import { NvButton, NvText, NvTooltip } from '@packages/ui'

const route = useRoute()
const messengerContext = inject<{
  navigateTo: (location: RouteLocationRaw) => Promise<void>
  isViewShown: Ref<boolean>
}>('messenger')
</script>
