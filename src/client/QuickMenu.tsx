/**
 * Quick-toggle gear menu at the right end of the composer tool row: toggles
 * plugin/native mode, ACP quota bar, cycles bar visual style, and flips
 * individual segments without opening Settings.
 */

import { memo, useRef, useState } from 'react'
import { IconSettingsOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  SEGMENT_IDS,
  SEGMENT_META,
  resetConfig,
  toggleSegment,
  updateAcpBar,
  updateConfig,
  useStatusBarConfig,
  type AcpBarStyle,
} from './config.ts'
import { NS } from './locales.ts'

export type QuickMenuEntryProps =
  PropsRuntime<'conversation.input.right'> & PropsLocale<typeof NS>

const MASTER_ID = 'dsb-master'
const NATIVE_ID = 'dsb-native'
const AGY_QUOTA_ID = 'dsb-agy-quota'
const STYLE_CYCLE_ID = 'dsb-style-cycle'
const RESET_ID = 'dsb-reset'
const STYLE_ORDER: readonly AcpBarStyle[] = ['soft-pace', 'soft', 'hairline', 'split']

export const QuickMenuEntry = memo(function QuickMenuEntry(props: QuickMenuEntryProps) {
  const config = useStatusBarConfig()
  const { t } = props
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement | null>(null)

  const styleLabel = t(`section.acpStyle.${config.acpBar.style}` as const)

  const items: MenuEntry[] = [
    { id: MASTER_ID, label: t('quick.master') },
    { id: NATIVE_ID, label: t('quick.native') },
    { id: AGY_QUOTA_ID, label: t('quick.agyQuota') },
    { id: STYLE_CYCLE_ID, label: t('quick.style', { style: styleLabel }) },
    { type: 'separator', id: 'dsb-sep-1' },
    ...SEGMENT_IDS.map(id => ({
      id,
      label: t(SEGMENT_META[id].label),
    })),
    { type: 'separator', id: 'dsb-sep-2' },
    { id: RESET_ID, label: t('quick.reset') },
  ]

  const selectedIds = [
    ...(config.native ? [NATIVE_ID] : config.enabled ? [MASTER_ID] : []),
    ...(config.agyQuota ? [AGY_QUOTA_ID] : []),
    ...config.segments,
  ]

  const onSelect = (id: string): void => {
    if (id === NATIVE_ID) {
      updateConfig({ native: !config.native })
    } else if (id === AGY_QUOTA_ID) {
      updateConfig({ agyQuota: !config.agyQuota })
    } else if (id === STYLE_CYCLE_ID) {
      const idx = STYLE_ORDER.indexOf(config.acpBar.style)
      const next = STYLE_ORDER[(idx + 1) % STYLE_ORDER.length] ?? 'soft-pace'
      updateAcpBar({ style: next })
    } else if (id === MASTER_ID) {
      updateConfig(config.native
        ? { native: false, enabled: true }
        : { enabled: !config.enabled })
    } else if (id === RESET_ID) {
      resetConfig()
    } else if ((SEGMENT_IDS as readonly string[]).includes(id)) {
      toggleSegment(id as (typeof SEGMENT_IDS)[number])
    }
  }

  return (
    <Menu
      open={open}
      anchor={(
        <div ref={anchorRef}>
          <button
            type="button"
            className="dsb-quick"
            title={t('quick.title')}
            aria-label={t('quick.title')}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <IconSettingsOutlineRegular size={14} />
          </button>
        </div>
      )}
      items={items}
      selectedIds={selectedIds}
      onSelect={onSelect}
      onClose={() => setOpen(false)}
      align="end"
      portal
      dense
    />
  )
})
