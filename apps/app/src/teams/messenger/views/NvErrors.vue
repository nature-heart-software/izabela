<template>
  <NvCard
    variant="transparent"
    class="settings"
    :class="
      css({
        borderRadius: 'md',
        padding: '4',
        display: 'flex',
        flexDirection: 'column',
        '& > :not([hidden]) ~ :not([hidden])': {
          marginTop: '4',
          marginBottom: '0',
        },
      })
    "
  >
    <!-- Top -->
    <div
      :class="
        css({
          display: 'flex',
          justifyContent: 'space-between',
        })
      "
    >
      <div></div>
      <NvCard :class="css({ display: 'inline-flex' })" size="sm">
        <NvPanelNavigation
          :content="content"
          content-focus-selector="[data-session-error-card] button"
          @close="$emit('close')"
        />
      </NvCard>
    </div>
    <div :class="css({ flex: '1 1 0%', position: 'relative' })">
      <div
        ref="content"
        class="settings__content"
        role="region"
        aria-label="Session errors"
        tabindex="-1"
        :class="css({ position: 'absolute', inset: '0' })"
      >
        <NvPortalTarget
          :class="
            css({ height: '100%', position: 'relative', overflow: 'hidden' })
          "
        >
          <NvStack :class="css({ height: '100%' })" :spacing="6">
            <NvStack :class="css({ minHeight: '0', height: '100%' })">
              <NvGroup justify="between">
                <NvText type="subtitle">Errors</NvText>
                <NvButton
                  size="sm"
                  :disabled="clearing || !store.entries.length"
                  @click="clear"
                  >Clear errors</NvButton
                >
              </NvGroup>
              <NvText v-if="actionFailed" role="alert">{{
                actionFailed
              }}</NvText>
              <NvStack
                :class="css({ flex: '1 1 0% !important', overflowY: 'auto' })"
                :spacing="4"
              >
                <NvCard v-if="!store.entries.length">
                  <NvCenter>
                    <NvText>No errors in this session.</NvText>
                  </NvCenter>
                </NvCard>
                <NvSessionErrorCard
                  v-for="error in newestFirst"
                  :key="error.id"
                  :error="error"
                  @remove-failed="
                    actionFailed = 'Could not close error. Try again.'
                  "
                />
              </NvStack>
            </NvStack>
          </NvStack>
        </NvPortalTarget>
      </div>
    </div>
  </NvCard>
</template>
<script lang="ts" setup>
import { computed, ref } from 'vue'
import {
  NvButton,
  NvCard,
  NvCenter,
  NvGroup,
  NvStack,
  NvText,
} from '@packages/ui'
import { css } from '@/styled-system/css'
import NvPanelNavigation from '@/teams/messenger/components/NvPanelNavigation.vue'
import NvPortalTarget from '@/teams/messenger/components/NvPortalTarget.vue'
import NvSessionErrorCard from '@/features/session-errors/NvSessionErrorCard.vue'
import { useSessionErrorsStore } from '@/features/session-errors/store'

const emit = defineEmits<{ close: [] }>()
const store = useSessionErrorsStore()
const content = ref<HTMLElement>()
const newestFirst = computed(() => store.entries.slice().reverse())
const clearing = ref(false)
const actionFailed = ref('')
async function clear() {
  clearing.value = true
  actionFailed.value = ''
  try {
    await window.ElectronSessionErrors.clear()
    // Nothing is left to review, so close the panel.
    emit('close')
  } catch {
    actionFailed.value = 'Could not clear errors. Try again.'
  } finally {
    clearing.value = false
  }
}
</script>
<style lang="scss" scoped>
.settings {
  width: 768px;
  height: 500px;

  .settings__content {
    overflow-y: auto;
  }
}
</style>
