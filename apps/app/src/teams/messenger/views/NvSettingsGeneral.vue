<template>
  <NvStack :spacing="6">
    <NvStack>
      <NvText type="subtitle">General</NvText>
      <NvCard>
        <NvStack :spacing="5">
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Monitor</NvText>
            </NvStack>
            <NvDisplaySelect />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Hide window after a message is sent</NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.hideWindowOnMessage"
              @update:modelValue="
                (value) => settingsStore.$patch({ hideWindowOnMessage: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Hide window on outside click</NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.hideWindowOnClickOutside"
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({ hideWindowOnClickOutside: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Clear text input on window hide</NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.clearMessageOnWindowHide"
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({ clearMessageOnWindowHide: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Background dim opacity</NvText>
            </NvStack>
            <NvGroup>
              <NvRangeInput
                :modelValue="settingsStore.backgroundDimOpacity"
                max="100"
                min="0"
                step="1"
                @update:modelValue="
                  (value) =>
                    settingsStore.$patch({ backgroundDimOpacity: value })
                "
              />
              <NvNumberInput
                :modelValue="settingsStore.backgroundDimOpacity"
                max="100"
                min="0"
                step="1"
                @update:modelValue="
                  (value) =>
                    settingsStore.$patch({ backgroundDimOpacity: value })
                "
              />
            </NvGroup>
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" align="start" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Error notifications</NvText>
              <NvText
                >Show a notification when a provider or network error occurs
              </NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.enableErrorNotifications"
              :class="css({ flexShrink: 0 })"
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({ enableErrorNotifications: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" align="start" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Allow Messenger window over taskbar</NvText>
              <NvText
                >Allow dragging the Messenger window over the taskbar instead of
                keeping it inside the work area
              </NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.allowWindowOverTaskbar"
              :class="css({ flexShrink: 0 })"
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({ allowWindowOverTaskbar: value })
              "
            />
          </NvGroup>
        </NvStack>
      </NvCard>
    </NvStack>
    <NvStack>
      <NvText type="subtitle">Shortcuts</NvText>
      <NvCard>
        <NvStack :spacing="5">
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Show Messenger window</NvText>
            </NvStack>
            <NvKeybinding
              :modelValue="settingsStore.keybindings.toggleMessengerWindow"
              multiple
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({
                    keybindings: { toggleMessengerWindow: value },
                  })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" align="start" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Show Messenger window (alternative)</NvText>
              <NvText
                >Alternate shortcut if the foreground application is preventing
                the window from showing normally
              </NvText>
            </NvStack>
            <NvKeybinding
              :modelValue="settingsStore.keybindings.toggleMessengerWindowAlt"
              multiple
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({
                    keybindings: { toggleMessengerWindowAlt: value },
                  })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" align="start" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Enable Overlay window</NvText>
              <NvText
                >Opens a window that doesn't take focus away from the foreground
                application
              </NvText>
              <NvText type="caption"
                ><strong>NOTE:</strong> Keyboard support is limited.
              </NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.enableOverlayWindow"
              :class="css({ flexShrink: 0 })"
              @update:modelValue="
                (value) => {
                  if (value) {
                    confirmAdmin().then(({ type, close }) => {
                      if (type === 'confirm') {
                        settingsStore.$patch({ enableOverlayWindow: value })
                        settingsStore.enableRunAsAdmin()
                      }
                      close()
                    })
                  } else {
                    settingsStore.$patch({ enableOverlayWindow: value })
                  }
                }
              "
            />
          </NvGroup>
          <template v-if="settingsStore.enableOverlayWindow">
            <NvDivider direction="horizontal" />
            <NvGroup
              :spacing="5"
              :class="css({ paddingLeft: '6' })"
              justify="apart"
              no-wrap
            >
              <NvStack>
                <NvText type="label">Show Overlay window</NvText>
              </NvStack>
              <NvKeybinding
                :modelValue="settingsStore.keybindings.toggleOverlayWindow"
                multiple
                @update:modelValue="
                  (value) =>
                    settingsStore.$patch({
                      keybindings: { toggleOverlayWindow: value },
                    })
                "
              />
            </NvGroup>
          </template>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Cancel playing message</NvText>
            </NvStack>
            <NvKeybinding
              :modelValue="settingsStore.keybindings.cancelCurrentMessage"
              multiple
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({
                    keybindings: { cancelCurrentMessage: value },
                  })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Cancel playing and queued messages</NvText>
            </NvStack>
            <NvKeybinding
              :modelValue="settingsStore.keybindings.cancelAllMessages"
              multiple
              @update:modelValue="
                (value) =>
                  settingsStore.$patch({
                    keybindings: { cancelAllMessages: value },
                  })
              "
            />
          </NvGroup>
        </NvStack>
      </NvCard>
    </NvStack>
    <NvStack>
      <NvText type="subtitle">Application</NvText>
      <NvCard>
        <NvStack :spacing="5">
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Theme</NvText>
            </NvStack>
            <NvSelect
              :modelValue="resolveThemeId(settingsStore.theme)"
              :options="themeOptions"
              @update:modelValue="
                (value) => settingsStore.$patch({ theme: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Run as administrator</NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.runAsAdmin"
              @update:modelValue="
                (value) => {
                  if (value) {
                    settingsStore.enableRunAsAdmin()
                  } else {
                    settingsStore.disableRunAsAdmin()
                  }
                }
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Launch on startup</NvText>
            </NvStack>
            <NvSwitch
              :modelValue="settingsStore.launchOnStartup"
              @update:modelValue="
                (value) => settingsStore.$patch({ launchOnStartup: value })
              "
            />
          </NvGroup>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Enable auto-update</NvText>
              <NvText v-if="autoUpdateDisabled" type="caption">
                Updates are disabled for this build.
              </NvText>
            </NvStack>
            <NvSwitch
              v-if="!autoUpdateDisabled"
              :modelValue="settingsStore.enableAutoUpdate"
              @update:modelValue="
                (value) =>
                  !autoUpdateDisabled &&
                  settingsStore.$patch({
                    enableAutoUpdate: value,
                  })
              "
            />
          </NvGroup>
          <template
            v-if="!autoUpdateDisabled && settingsStore.enableAutoUpdate"
          >
            <NvDivider direction="horizontal" />
            <NvGroup
              :spacing="5"
              :class="css({ paddingLeft: '6' })"
              justify="apart"
              no-wrap
            >
              <NvStack>
                <NvText type="label">Update channel</NvText>
              </NvStack>
              <NvUpdateChannelSelect
                :modelValue="settingsStore.updateChannel"
                @update:modelValue="
                  (value) =>
                    !autoUpdateDisabled &&
                    settingsStore.$patch({ updateChannel: value })
                "
              />
            </NvGroup>
          </template>
          <NvDivider direction="horizontal" />
          <NvGroup :spacing="5" justify="apart" no-wrap>
            <NvStack>
              <NvText type="label">Cache</NvText>
            </NvStack>
            <NvButton :loading="isClearingCache" @click="clearCache">
              <template v-if="isClearCacheSuccess">Cache cleared</template>
              <template v-else>Clear cache</template>
            </NvButton>
          </NvGroup>
        </NvStack>
      </NvCard>
    </NvStack>
    <NvStack>
      <NvText type="subtitle">Development</NvText>
      <NvCard>
        <NvGroup :spacing="5" justify="apart" no-wrap>
          <NvStack>
            <NvText type="label">Debug mode</NvText>
          </NvStack>
          <NvSwitch
            :modelValue="settingsStore.debugMode"
            @update:modelValue="
              (value) => settingsStore.$patch({ debugMode: value })
            "
          />
        </NvGroup>
      </NvCard>
    </NvStack>
  </NvStack>
</template>
<script lang="ts" setup>
import { css } from '@/styled-system/css'
import {
  NvButton,
  NvCard,
  NvDivider,
  NvGroup,
  NvNumberInput,
  NvRangeInput,
  NvSelect,
  NvStack,
  NvSwitch,
  NvText,
  resolveThemeId,
  themeOptions,
} from '@packages/ui'
import { useSettingsStore } from '@/features/settings/store'
import NvDisplaySelect from '@/features/display/components/inputs/DisplaySelect.vue'
import NvKeybinding from '@/features/app/components/inputs/NvKeybinding.vue'
import NvUpdateChannelSelect from '@/features/update/components/inputs/NvUpdateChannelSelect.vue'
import { useConfirmAdmin } from '@/hooks/use-confirm-admin.ts'
import { useClearCacheMutation } from '@/features/app/queries.ts'

const confirmAdmin = useConfirmAdmin()
const autoUpdateDisabled = import.meta.env.VITE_DISABLE_AUTO_UPDATE === 'true'
const settingsStore = useSettingsStore()

const {
  mutateAsync: clearCacheMutation,
  isSuccess: isClearCacheSuccess,
  isLoading: isClearingCache,
  reset: resetClearCache,
} = useClearCacheMutation()
const { setTimeout } = window
const clearCache = async () => {
  return clearCacheMutation().then(() =>
    setTimeout(resetClearCache.value, 3000),
  )
}
</script>
