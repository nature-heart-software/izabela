<template>
  <Popover.RootProvider :value="popover">
    <Popover.Anchor as-child>
      <span :class="css({ display: 'inline-flex' })">
        <NvTooltip>
          <NvText>Close</NvText>
          <template #reference>
            <NvButton
              :id="closeId"
              data-messenger-panel-close
              aria-label="Close"
              aria-haspopup="dialog"
              :aria-expanded="popover.open"
              icon-name="times"
              size="xs"
              type="plain"
              @click="$emit('close')"
              @keydown.tab="onCloseTab"
              @focus="popover.setOpen(false)"
            />
          </template>
        </NvTooltip>
      </span>
    </Popover.Anchor>
    <Popover.Positioner
      v-if="popover.open"
      :class="css({ zIndex: '9999 !important' })"
    >
      <Popover.Content as-child>
        <NvCard
          data-panel-navigation
          size="sm"
          :class="css({ minWidth: '220px' })"
        >
          <NvStack>
            <Popover.Title as-child>
              <NvText type="subtitle">Navigate to</NvText>
            </Popover.Title>
            <NvButton @click="focusArea(props.sidebar, true)">
              Navigation
            </NvButton>
            <NvButton @click="focusArea(props.content)">
              Page content
            </NvButton>
          </NvStack>
        </NvCard>
      </Popover.Content>
    </Popover.Positioner>
  </Popover.RootProvider>
</template>
<script lang="ts" setup>
import { nextTick, onMounted, useId } from 'vue'
import {
  isNavigationFailure,
  NavigationFailureType,
  type NavigationFailure,
} from 'vue-router'
import { useEventListener } from '@vueuse/core'
import { Popover, usePopover } from '@ark-ui/vue'
import { NvButton, NvCard, NvStack, NvText, NvTooltip } from '@packages/ui'
import { css } from '@/styled-system/css'
import { getTabStops } from '@/utils/focus'

const props = defineProps<{
  sidebar?: HTMLElement
  content?: HTMLElement
  contentFocusSelector?: string
}>()
defineEmits<{ close: [] }>()
const closeId = `panel-close-${useId()}`
const closeButton = () => document.getElementById(closeId)
const popover = usePopover({
  // Close is an anchor, not a popover trigger: selecting an area must keep
  // focus there instead of running Ark's automatic trigger restoration.
  portalled: false,
  onEscapeKeyDown: () => closeButton()?.focus({ preventScroll: true }),
  positioning: { placement: 'bottom-end', gutter: 8 },
})

// A new panel owns initial focus, including switching between Settings and
// Messages while the outer messenger popup is already open.
onMounted(() => closeButton()?.focus({ preventScroll: true }))

useEventListener(
  () => props.sidebar,
  'keydown',
  (event) => {
    if (
      event.key !== 'Tab' ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.defaultPrevented ||
      !props.sidebar ||
      !props.content ||
      !props.contentFocusSelector
    )
      return
    if (document.activeElement !== getTabStops(props.sidebar).at(-1)) return
    event.preventDefault()
    focusArea(props.content)
  },
)

function onCloseTab(event: KeyboardEvent) {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
  // Single-page panels (Errors) have no sidebar to choose; keep natural Tab order.
  if (!props.sidebar) return
  event.preventDefault()
  popover.value.setOpen(true)
}

async function activatePage(
  event: MouseEvent,
  navigate: (event?: MouseEvent) => Promise<void | NavigationFailure>,
) {
  const failure = await navigate(event)
  if (
    event.detail !== 0 ||
    !event.defaultPrevented ||
    (failure && !isNavigationFailure(failure, NavigationFailureType.duplicated))
  )
    return
  await nextTick()
  focusArea(props.content)
}

defineExpose({ activatePage })

function focusArea(area?: HTMLElement, preferCurrent = false) {
  if (!area) return
  const candidates = getTabStops(area).filter(
    (element) => !element.closest('.v-leave-active'),
  )
  const contentSelector = area === props.content && props.contentFocusSelector
  const contentTarget = contentSelector
    ? candidates.filter((element) => element.matches(contentSelector)).at(-1)
    : undefined
  const target =
    (preferCurrent &&
      candidates.find(
        (element) => element.getAttribute('aria-current') === 'page',
      )) ||
    contentTarget ||
    candidates[0] ||
    area
  target.focus()
  popover.value.setOpen(false)
}
</script>
