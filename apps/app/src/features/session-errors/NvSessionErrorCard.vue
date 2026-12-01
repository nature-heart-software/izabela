<template>
  <NvCard data-session-error-card>
    <NvGroup align="start" justify="between" noWrap>
      <NvStack :class="css({ flex: '1 1 0% !important', minWidth: '0' })">
        <NvText>{{ details.title }}</NvText>
        <NvText>{{ details.source }}</NvText>
        <NvText>{{ details.message }}</NvText>
        <NvText type="caption">
          <time :datetime="error.createdAt">{{
            formatSessionErrorTime(error.createdAt)
          }}</time>
        </NvText>
      </NvStack>
      <NvGroup :class="css({ flexShrink: 0 })" noWrap>
        <NvTooltip>
          <NvText>{{ copied ? 'Copied' : 'Copy error' }}</NvText>
          <template #reference>
            <NvButton
              aria-label="Copy error"
              icon-name="copy"
              size="sm"
              @click="copy"
            />
          </template>
        </NvTooltip>
        <NvTooltip>
          <NvText>Close error</NvText>
          <template #reference>
            <NvButton
              aria-label="Close error"
              icon-name="times"
              size="sm"
              :disabled="removing"
              @click="remove"
            />
          </template>
        </NvTooltip>
      </NvGroup>
    </NvGroup>
  </NvCard>
</template>
<script lang="ts" setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  NvButton,
  NvCard,
  NvGroup,
  NvStack,
  NvText,
  NvTooltip,
} from '@packages/ui'
import { css } from '@/styled-system/css'
import { copyTextToClipboard } from '@/utils/text'
import type { SessionError } from './store'
import {
  describeSessionError,
  formatSessionErrorForClipboard,
  formatSessionErrorTime,
} from './format'

const props = defineProps<{ error: SessionError }>()
const emit = defineEmits<{ removeFailed: [] }>()
const details = computed(() => describeSessionError(props.error))
const copied = ref(false)
const removing = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

async function copy() {
  await copyTextToClipboard(formatSessionErrorForClipboard(props.error))
  copied.value = true
  clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => (copied.value = false), 2000)
}

async function remove() {
  removing.value = true
  try {
    await window.ElectronSessionErrors.remove(props.error.id)
  } catch {
    emit('removeFailed')
  } finally {
    removing.value = false
  }
}

onBeforeUnmount(() => clearTimeout(copiedTimer))
</script>
