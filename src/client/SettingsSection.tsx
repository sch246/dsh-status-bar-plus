/**
 * Status-bar management page (`settings.section` entry): native/plugin switches,
 * idle-TPS toggle, customizable ACP dual progress bars with live preview,
 * segment ordering, holiday calendar, and model price book (with one-click
 * Gemini / Opus official USD preset).
 */

import { memo, useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useAcpQuota } from './acp-client.ts'
import { AcpQuotaBar, buildSampleAcpQuota } from './AcpQuotaBar.tsx'
import {
  ACP_BAR_ITEM_IDS,
  SEGMENT_IDS,
  SEGMENT_META,
  applyDeepSeekPreset,
  applyOfficialAcpUsdPresets,
  getConfig,
  modelConfigFor,
  moveAcpBarItem,
  moveSegment,
  nextPeakWindowId,
  removeHolidayOverride,
  removeModelConfig,
  resetConfig,
  setHolidayOverride,
  setModelConfig,
  toggleAcpBarItem,
  updateAcpBar,
  updateCalendar,
  updateConfig,
  useStatusBarConfig,
  type AcpBarDirection,
  type AcpBarItemId,
  type AcpBarStyle,
  type AcpBarWidth,
  type AcpFiveHourMode,
  type AcpTimeFormat,
  type AcpTokenCapMode,
  type CostPrices,
  type Currency,
  type DayType,
  type HolidayOverride,
  type ModelConfig,
  type PeakHourWindow,
  type SegmentId,
  type StatusBarKey,
} from './config.ts'
import { RingGlyph } from './ContextRing.tsx'
import { holidayStore, useHolidayAutoFetch, useHolidayView } from './holidays.ts'
import { useCurrentModel } from './live-model.ts'
import { NS } from './locales.ts'
import { effectivePrices } from './segments.ts'
import { StatusPill } from './StatusPill.tsx'
import {
  DAY_TYPES,
  DEFAULT_PRICING_TIMEZONE,
  TIMEZONE_OPTIONS,
  dateInTimezone,
  normalizeHHMM,
  upcomingDays,
  zoneId,
  type HolidayIndex,
} from './timezone.ts'
import './projections.ts'

export type SettingsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<typeof NS>

function SegmentRow({
  id,
  enabled,
  first,
  last,
  t,
}: {
  id: SegmentId
  enabled: boolean
  first: boolean
  last: boolean
  t: SettingsSectionProps['t']
}) {
  const meta = SEGMENT_META[id]
  const pinned = id === 'context'
  return (
    <div className="dsb-set-row">
      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={() => {
            const segments = enabled
              ? getConfig().segments.filter(s => s !== id)
              : [...getConfig().segments, id]
            updateConfig({ segments })
          }}
        />
        <span>{t(meta.label)}</span>
      </label>
      <span className="dsb-set-hint">{t(meta.hint)}</span>
      <span className="dsb-set-arrows">
        <button
          type="button"
          aria-label="↑"
          disabled={!enabled || pinned || first}
          onClick={() => moveSegment(id, -1)}
        >↑</button>
        <button
          type="button"
          aria-label="↓"
          disabled={!enabled || pinned || last}
          onClick={() => moveSegment(id, 1)}
        >↓</button>
      </span>
    </div>
  )
}

function AcpItemRow({
  id,
  enabled,
  first,
  last,
  t,
}: {
  id: AcpBarItemId
  enabled: boolean
  first: boolean
  last: boolean
  t: SettingsSectionProps['t']
}) {
  return (
    <div className="dsb-set-row">
      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={() => toggleAcpBarItem(id)}
        />
        <span>{t(`section.acpItem.${id}` as const)}</span>
      </label>
      <span className="dsb-set-arrows">
        <button
          type="button"
          aria-label="↑"
          disabled={!enabled || first}
          onClick={() => moveAcpBarItem(id, -1)}
        >↑</button>
        <button
          type="button"
          aria-label="↓"
          disabled={!enabled || last}
          onClick={() => moveAcpBarItem(id, 1)}
        >↓</button>
      </span>
    </div>
  )
}

function NumberField({
  label,
  value,
  min = 0,
  step = 1,
  onChange,
}: {
  label: string
  value: number
  min?: number
  step?: number
  onChange: (value: number) => void
}) {
  return (
    <label className="dsb-set-price">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        step={step}
        value={Number.isFinite(value) ? value : 0}
        onChange={e => {
          const parsed = Number.parseFloat(e.target.value)
          if (Number.isFinite(parsed) && parsed >= min) onChange(parsed)
        }}
      />
    </label>
  )
}

function PriceField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) {
  return <NumberField label={label} value={value} min={0} step={0.1} onChange={onChange} />
}

function TimeField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => { setDraft(value) }, [value])
  const commit = (raw: string): void => {
    const normalized = normalizeHHMM(raw)
    if (normalized === null) {
      setDraft(value)
      return
    }
    setDraft(normalized)
    if (normalized !== value) onChange(normalized)
  }
  return (
    <label className="dsb-set-price">
      <span>{label}</span>
      <input
        type="text"
        className="dsb-time-input"
        inputMode="numeric"
        placeholder="09:00"
        maxLength={5}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={e => commit(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') commit((e.target as HTMLInputElement).value) }}
      />
    </label>
  )
}

function DayTypePicker({
  days,
  t,
  onToggle,
}: {
  days: readonly DayType[]
  t: SettingsSectionProps['t']
  onToggle: (day: DayType) => void
}) {
  return (
    <div className="dsb-set-daytypes">
      {DAY_TYPES.map(day => (
        <label key={day} className="dsb-set-check dsb-set-daytype">
          <input
            type="checkbox"
            checked={days.includes(day)}
            onChange={() => onToggle(day)}
          />
          <span>{t(day === 'workday' ? 'cal.workday' : day === 'weekend' ? 'cal.weekend' : 'cal.holiday')}</span>
        </label>
      ))}
    </div>
  )
}

function AcpBarPanel({ now, t }: { now: number; t: SettingsSectionProps['t'] }) {
  const config = useStatusBarConfig()
  const acp = config.acpBar
  const { data: liveQuota } = useAcpQuota(config.agyQuota, acp)
  const previewQuota = liveQuota?.families.gemini.weekly ? liveQuota : buildSampleAcpQuota(acp, now)

  return (
    <div className="dsb-acp-set">
      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.agyQuota}
          onChange={() => updateConfig({ agyQuota: !config.agyQuota })}
        />
        <span>{t('section.acpEnabled')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.acpHint')}</p>

      <div className="dsb-set-preview-label">{t('section.acpPreview')}</div>
      <div className="dsb-set-preview dsb-set-preview-acp">
        <AcpQuotaBar
          quota={previewQuota}
          activeFamily="gemini"
          config={acp}
          now={now}
          t={t}
          interactive={false}
        />
      </div>

      <div className="dsb-set-cost">
        <label className="dsb-set-price">
          <span>{t('section.acpStyle')}</span>
          <select
            value={acp.style}
            onChange={e => updateAcpBar({ style: e.target.value as AcpBarStyle })}
          >
            <option value="soft-pace">{t('section.acpStyle.soft-pace')}</option>
            <option value="soft">{t('section.acpStyle.soft')}</option>
            <option value="hairline">{t('section.acpStyle.hairline')}</option>
            <option value="split">{t('section.acpStyle.split')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('section.acpWidth')}</span>
          <select
            value={acp.width}
            onChange={e => updateAcpBar({ width: e.target.value as AcpBarWidth })}
          >
            <option value="compact">{t('section.acpWidth.compact')}</option>
            <option value="balanced">{t('section.acpWidth.balanced')}</option>
            <option value="wide">{t('section.acpWidth.wide')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('section.acpDirection')}</span>
          <select
            value={acp.direction}
            onChange={e => updateAcpBar({ direction: e.target.value as AcpBarDirection })}
          >
            <option value="used">{t('section.acpDirection.used')}</option>
            <option value="remaining">{t('section.acpDirection.remaining')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('section.acpTokenCapMode')}</span>
          <select
            value={acp.tokenCapMode}
            onChange={e => updateAcpBar({ tokenCapMode: e.target.value as AcpTokenCapMode })}
          >
            <option value="remaining">{t('section.acpTokenCapMode.remaining')}</option>
            <option value="full">{t('section.acpTokenCapMode.full')}</option>
            <option value="used-only">{t('section.acpTokenCapMode.used-only')}</option>
            <option value="off">{t('section.acpTokenCapMode.off')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('section.acpTimeFormat')}</span>
          <select
            value={acp.timeFormat}
            onChange={e => updateAcpBar({ timeFormat: e.target.value as AcpTimeFormat })}
          >
            <option value="split">{t('section.acpTimeFormat.split')}</option>
            <option value="slash">{t('section.acpTimeFormat.slash')}</option>
            <option value="double-slash">{t('section.acpTimeFormat.double-slash')}</option>
            <option value="words">{t('section.acpTimeFormat.words')}</option>
            <option value="reset-at">{t('section.acpTimeFormat.reset-at')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('section.acpFiveHourMode')}</span>
          <select
            value={acp.fiveHourMode}
            onChange={e => updateAcpBar({ fiveHourMode: e.target.value as AcpFiveHourMode })}
          >
            <option value="always">{t('section.acpFiveHourMode.always')}</option>
            <option value="threshold">{t('section.acpFiveHourMode.threshold')}</option>
            <option value="popover">{t('section.acpFiveHourMode.popover')}</option>
          </select>
        </label>
      </div>

      <div className="dsb-set-checks-inline">
        <label className="dsb-set-check">
          <input
            type="checkbox"
            checked={acp.showUsd}
            onChange={() => updateAcpBar({ showUsd: !acp.showUsd })}
          />
          <span>{t('section.acpShowUsd')}</span>
        </label>
        <label className="dsb-set-check">
          <input
            type="checkbox"
            checked={acp.showPct}
            onChange={() => updateAcpBar({ showPct: !acp.showPct })}
          />
          <span>{t('section.acpShowPct')}</span>
        </label>
        <label className="dsb-set-check">
          <input
            type="checkbox"
            checked={acp.todayShowCache}
            onChange={() => updateAcpBar({ todayShowCache: !acp.todayShowCache })}
          />
          <span>{t('section.acpTodayCache')}</span>
        </label>
        <label className="dsb-set-check">
          <input
            type="checkbox"
            checked={acp.fiveHourShowResetWhenWarn}
            onChange={() => updateAcpBar({ fiveHourShowResetWhenWarn: !acp.fiveHourShowResetWhenWarn })}
          />
          <span>{t('section.acpShowResetWhenWarn')}</span>
        </label>
      </div>

      <div className="dsb-set-cost">
        <NumberField
          label={t('section.acpGeminiPool')}
          value={acp.geminiWeeklyUsd}
          min={1}
          step={50}
          onChange={v => updateAcpBar({ geminiWeeklyUsd: v })}
        />
        <NumberField
          label={t('section.acpThirdPartyPool')}
          value={acp.thirdPartyWeeklyUsd}
          min={1}
          step={5}
          onChange={v => updateAcpBar({ thirdPartyWeeklyUsd: v })}
        />
        <NumberField
          label={t('section.acpHabitDays')}
          value={acp.habitDays}
          min={1}
          step={1}
          onChange={v => updateAcpBar({ habitDays: Math.min(30, Math.round(v)) })}
        />
        <NumberField
          label={t('section.acpFiveHourWarnPct')}
          value={acp.fiveHourWarnPct}
          min={0}
          step={5}
          onChange={v => updateAcpBar({ fiveHourWarnPct: Math.min(100, v) })}
        />
        <NumberField
          label={t('section.acpQuotaRefreshMin')}
          value={acp.quotaRefreshMinutes}
          min={0}
          step={5}
          onChange={v => updateAcpBar({ quotaRefreshMinutes: Math.min(1440, Math.max(0, Math.round(v))) })}
        />
      </div>
      <p className="dsb-set-hint">{t('section.acpQuotaRefreshHint')}</p>

      <div className="dsb-set-subhead">{t('section.acpItems')}</div>
      <div className="dsb-set-list">
        {ACP_BAR_ITEM_IDS.map(id => (
          <AcpItemRow
            key={id}
            id={id}
            enabled={acp.items.includes(id)}
            first={acp.items[0] === id}
            last={acp.items[acp.items.length - 1] === id}
            t={t}
          />
        ))}
      </div>

      <details className="dsb-set-advanced">
        <summary>{t('section.acpAdvanced')}</summary>
        <p className="dsb-set-hint">{t('section.acpTemplateVars')}</p>
        <div className="dsb-set-cost">
          <label className="dsb-set-price">
            <span>{t('section.acpQuotaTemplate')}</span>
            <input
              type="text"
              placeholder="周额 {usdUsed}/{usdCap} · {cycIn}/{remCap}"
              value={acp.customQuotaTemplate}
              onChange={e => updateAcpBar({ customQuotaTemplate: e.target.value })}
            />
          </label>
          <label className="dsb-set-price">
            <span>{t('section.acpTimeTemplate')}</span>
            <input
              type="text"
              placeholder="周期 {elapsed}  {remain}"
              value={acp.customTimeTemplate}
              onChange={e => updateAcpBar({ customTimeTemplate: e.target.value })}
            />
          </label>
        </div>
      </details>
    </div>
  )
}

function ModelCard({
  model,
  config,
  isCurrent,
  index,
  dayRules,
  now,
  t,
}: {
  model: string
  config: ModelConfig
  isCurrent: boolean
  index: HolidayIndex
  dayRules: boolean
  now: number
  t: SettingsSectionProps['t']
}) {
  const [expanded, setExpanded] = useState(isCurrent)
  const patch = (p: Partial<ModelConfig>): void => setModelConfig(model, p)
  const patchWindow = (id: string, p: Partial<Pick<PeakHourWindow, 'start' | 'end'>>): void => {
    patch({ peakWindows: config.peakWindows.map(w => (w.id === id ? { ...w, ...p } : w)) })
  }
  const toggleWindowDay = (id: string, day: DayType): void => {
    patch({
      peakWindows: config.peakWindows.map(window => {
        if (window.id !== id) return window
        const days = window.days.includes(day)
          ? window.days.filter(value => value !== day)
          : [...window.days, day]
        return { ...window, days }
      }),
    })
  }
  const addWindow = (): void => {
    patch({ peakWindows: [...config.peakWindows, { id: nextPeakWindowId(), start: '09:00', end: '12:00', days: ['workday'] }] })
  }
  const removeWindow = (id: string): void => {
    if (config.peakWindows.length <= 1) return
    patch({ peakWindows: config.peakWindows.filter(w => w.id !== id) })
  }

  const prices = effectivePrices(
    { provider: 'unknown', model },
    getConfig().cost,
    now,
    dayRules,
    [],
    [],
    index,
  )
  const state = prices?.day !== undefined
    ? { tier: prices.source, reason: prices.reason, day: prices.day }
    : null

  return (
    <div className={isCurrent ? 'dsb-model-card current' : 'dsb-model-card'}>
      <div className="dsb-model-head">
        <button
          type="button"
          className="dsb-model-toggle"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          <span className="dsb-model-name">{model}</span>
          {isCurrent && <span className="dsb-model-current">{t('modelBook.current')}</span>}
          {state !== null && (
            <StatusPill config={config} state={state} index={index} now={now} t={t} compact />
          )}
        </button>
        <button
          type="button"
          className="dsb-model-del"
          aria-label={t('modelBook.remove', { model })}
          title={t('modelBook.remove', { model })}
          onClick={() => removeModelConfig(model)}
        >×</button>
      </div>
      {expanded && (
        <div className="dsb-model-body">
          <div className="dsb-set-cost">
            <PriceField label={t('section.priceInput')} value={config.input} onChange={v => patch({ input: v })} />
            <PriceField label={t('section.priceCacheRead')} value={config.cacheRead} onChange={v => patch({ cacheRead: v })} />
            <PriceField label={t('section.priceCacheWrite')} value={config.cacheWrite} onChange={v => patch({ cacheWrite: v })} />
            <PriceField label={t('section.priceOutput')} value={config.output} onChange={v => patch({ output: v })} />
          </div>
          <p className="dsb-set-hint">{t('modelBook.cacheWriteHint')}</p>

          <div className="dsb-set-fetch">
            <label className="dsb-set-check">
              <input
                type="checkbox"
                checked={config.peakOffpeak}
                onChange={() => patch({ peakOffpeak: !config.peakOffpeak })}
              />
              <span>{t('section.peakOffpeak')}</span>
            </label>
            <button type="button" className="dsb-set-reset" onClick={() => applyDeepSeekPreset(model)}>
              {t('section.presetDeepseek')}
            </button>
          </div>
          <p className="dsb-set-hint">{t('section.peakOffpeakHint')}</p>

          <label className="dsb-set-check">
            <input
              type="checkbox"
              checked={config.weekendOffpeak}
              onChange={() => patch({ weekendOffpeak: !config.weekendOffpeak })}
            />
            <span>{t('section.weekendOffpeak')}</span>
          </label>
          <label className="dsb-set-check">
            <input
              type="checkbox"
              checked={config.holidayOffpeak}
              onChange={() => patch({ holidayOffpeak: !config.holidayOffpeak })}
            />
            <span>{t('section.holidayOffpeak')}</span>
          </label>
          <p className="dsb-set-hint">{modelScopeHint(config, dayRules, t)}</p>

          <div className="dsb-set-cost">
            <label className="dsb-set-price">
              <span>{t('section.timezone')}</span>
              <select
                value={config.timezone}
                onChange={e => patch({ timezone: e.target.value })}
              >
                {TIMEZONE_OPTIONS.map(tz => (
                  <option key={tz} value={tz}>
                    {tz === 'local' ? `${t('section.zoneLocal')} (local)` : tz}
                  </option>
                ))}
              </select>
            </label>
            <div className="dsb-set-window-actions">
              <button type="button" className="dsb-set-reset" onClick={addWindow}>
                + {t('section.addWindow')}
              </button>
            </div>
          </div>
          <div className="dsb-set-windows">
            {config.peakWindows.map(window => (
              <div key={window.id} className="dsb-set-window">
                <TimeField
                  label={t('section.peakWindowStart')}
                  value={window.start}
                  onChange={value => patchWindow(window.id, { start: value })}
                />
                <TimeField
                  label={t('section.peakWindowEnd')}
                  value={window.end}
                  onChange={value => patchWindow(window.id, { end: value })}
                />
                <DayTypePicker
                  days={window.days}
                  t={t}
                  onToggle={day => toggleWindowDay(window.id, day)}
                />
                <button
                  type="button"
                  className="dsb-set-window-del"
                  aria-label={t('section.removeWindow')}
                  title={t('section.removeWindow')}
                  disabled={config.peakWindows.length <= 1}
                  onClick={() => removeWindow(window.id)}
                >×</button>
              </div>
            ))}
          </div>
          <div className="dsb-set-cost">
            <PriceField label={`${t('section.peakPrices')} · ${t('section.priceInput')}`} value={config.peakInput} onChange={v => patch({ peakInput: v })} />
            <PriceField label={`${t('section.peakPrices')} · ${t('section.priceCacheRead')}`} value={config.peakCacheRead} onChange={v => patch({ peakCacheRead: v })} />
            <PriceField label={`${t('section.peakPrices')} · ${t('section.priceOutput')}`} value={config.peakOutput} onChange={v => patch({ peakOutput: v })} />
            <PriceField label={`${t('section.offpeakPrices')} · ${t('section.priceInput')}`} value={config.offpeakInput} onChange={v => patch({ offpeakInput: v })} />
            <PriceField label={`${t('section.offpeakPrices')} · ${t('section.priceCacheRead')}`} value={config.offpeakCacheRead} onChange={v => patch({ offpeakCacheRead: v })} />
            <PriceField label={`${t('section.offpeakPrices')} · ${t('section.priceOutput')}`} value={config.offpeakOutput} onChange={v => patch({ offpeakOutput: v })} />
          </div>
        </div>
      )}
    </div>
  )
}

function modelScopeHint(
  config: ModelConfig,
  dayRules: boolean,
  t: SettingsSectionProps['t'],
): string {
  const parts: string[] = [config.peakOffpeak ? t('section.peakOffpeak') : t('usage.flat')]
  if (config.peakOffpeak && dayRules) {
    if (config.weekendOffpeak) parts.push(t('cal.weekend'))
    if (config.holidayOffpeak) parts.push(t('cal.holiday'))
  }
  return parts.join(' · ')
}

function CalendarPanel({ t }: { t: SettingsSectionProps['t'] }) {
  const config = useStatusBarConfig()
  const { calendars, status, index } = useHolidayView(config.calendar.overrides)
  const [draftDate, setDraftDate] = useState('')
  const [draftKind, setDraftKind] = useState<HolidayOverride['kind']>('off')
  const [draftLabel, setDraftLabel] = useState('')

  useHolidayAutoFetch(config.calendar.autoFetch && config.calendar.dayRules)

  const today = dateInTimezone(zoneId(DEFAULT_PRICING_TIMEZONE)).date
  const days = upcomingDays(today, 7, index)
  const years = calendars.map(calendar => calendar.year).join(', ')
  const updated = status.fetchedAt === null
    ? t('cal.never')
    : new Date(status.fetchedAt).toLocaleString(undefined, {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })

  const addOverride = (): void => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draftDate)) return
    setHolidayOverride(draftDate, draftKind, draftLabel)
    setDraftDate('')
    setDraftLabel('')
  }

  const kindLabel = (override: HolidayOverride): string =>
    override.kind === 'work' ? t('cal.kindWork') : t('cal.kindOff')

  return (
    <div className="dsb-cal">
      <div className="dsb-cal-head">
        <span className="dsb-cal-status">
          {status.loading
            ? t('cal.loading')
            : config.calendar.autoFetch
              ? t('cal.loaded', { years: years === '' ? t('cal.never') : years, time: updated })
              : t('cal.disabled')}
        </span>
        <button
          type="button"
          className="dsb-set-reset"
          disabled={status.loading}
          onClick={() => { void holidayStore.load(true) }}
        >{status.loading ? t('cal.loading') : t('cal.refresh')}</button>
      </div>
      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.calendar.dayRules}
          onChange={() => updateCalendar({ dayRules: !config.calendar.dayRules })}
        />
        <span>{t('section.dayRules')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.dayRulesHint')}</p>
      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.calendar.autoFetch}
          onChange={() => updateCalendar({ autoFetch: !config.calendar.autoFetch })}
        />
        <span>{t('section.autoFetch')}</span>
      </label>
      {!config.calendar.dayRules && <p className="dsb-set-hint">{t('section.dayRulesOff')}</p>}
      {status.error !== null && <p className="dsb-set-msg">{t('cal.error', { error: status.error })}</p>}
      <p className="dsb-set-hint">{t('section.calendarHint')}</p>

      {days.length > 0 && (
        <div className="dsb-cal-strip">
          {days.map(({ facts }) => (
            <span key={facts.date} className="dsb-cal-chip" title={facts.name ?? ''}>
              <span className="dsb-cal-chip-date">{facts.date.slice(5)}</span>
              <span className="dsb-cal-chip-week">{t(WEEKDAY_KEYS[facts.weekday] ?? 'cal.wd0')}</span>
              <span className={facts.isWorkday ? 'dsb-cal-chip-kind work' : 'dsb-cal-chip-kind off'}>
                {facts.isWorkday
                  ? t('cal.workday')
                  : t(facts.kind === 'holiday' ? 'cal.holiday' : 'cal.weekend')}
              </span>
              {facts.name !== undefined && <span className="dsb-cal-chip-name">{facts.name}</span>}
            </span>
          ))}
        </div>
      )}

      <div className="dsb-set-cost">
        <label className="dsb-set-price">
          <span>{t('cal.overrideDate')}</span>
          <input
            type="date"
            value={draftDate}
            onChange={e => setDraftDate(e.target.value)}
          />
        </label>
        <label className="dsb-set-price">
          <span>{t('cal.overrideKind')}</span>
          <select
            value={draftKind}
            onChange={e => setDraftKind(e.target.value as HolidayOverride['kind'])}
          >
            <option value="off">{t('cal.kindOff')}</option>
            <option value="work">{t('cal.kindWork')}</option>
            <option value="auto">{t('cal.kindAuto')}</option>
          </select>
        </label>
        <label className="dsb-set-price">
          <span>{t('cal.overrideNote')}</span>
          <input
            type="text"
            value={draftLabel}
            placeholder={t('cal.overrideNotePlaceholder')}
            onChange={e => setDraftLabel(e.target.value)}
          />
        </label>
        <div className="dsb-set-window-actions">
          <button
            type="button"
            className="dsb-set-reset"
            disabled={!/^\d{4}-\d{2}-\d{2}$/.test(draftDate)}
            onClick={addOverride}
          >+ {t('cal.overrideAdd')}</button>
        </div>
      </div>

      {config.calendar.overrides.length === 0
        ? <p className="dsb-usage-empty">{t('cal.overrideEmpty')}</p>
        : (
          <div className="dsb-set-list">
            {config.calendar.overrides.map(override => (
              <div key={override.date} className="dsb-set-row">
                <span className="dsb-cal-override-date">{override.date}</span>
                <span className="dsb-set-hint">
                  {kindLabel(override)}
                  {override.label !== '' && ` · ${override.label}`}
                </span>
                <button
                  type="button"
                  className="dsb-set-window-del"
                  aria-label={t('cal.overrideRemove', { date: override.date })}
                  title={t('cal.overrideRemove', { date: override.date })}
                  onClick={() => removeHolidayOverride(override.date)}
                >×</button>
              </div>
            ))}
          </div>
        )}
    </div>
  )
}

const WEEKDAY_KEYS: Record<number, StatusBarKey> = {
  0: 'cal.wd0', 1: 'cal.wd1', 2: 'cal.wd2', 3: 'cal.wd3',
  4: 'cal.wd4', 5: 'cal.wd5', 6: 'cal.wd6',
}

export const SettingsSection = memo(function SettingsSection(props: SettingsSectionProps) {
  const config = useStatusBarConfig()
  const { t } = props
  const [newModel, setNewModel] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const updateCost = (patch: Partial<CostPrices>): void => {
    updateConfig({ cost: { ...config.cost, ...patch } })
  }

  const modelNames = Object.keys(config.cost.models)
  const currentModel = useCurrentModel()
  const { index } = useHolidayView(config.calendar.overrides)
  useHolidayAutoFetch(config.calendar.autoFetch)
  const currentPricing = effectivePrices(
    currentModel !== undefined ? { provider: 'unknown', model: currentModel } : null,
    config.cost,
    now,
  )

  const addModel = (): void => {
    const name = newModel.trim()
    if (name.length === 0) return
    if (modelConfigFor(config.cost, name) === undefined) {
      setModelConfig(name, {})
    }
    setNewModel('')
  }

  return (
    <div className="dsb-set-page">
      <p className="dsb-set-intro">{t('section.intro')}</p>

      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.native}
          onChange={() => updateConfig({ native: !config.native })}
        />
        <span>{t('section.native')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.nativeHint')}</p>

      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.enabled}
          onChange={() => updateConfig({ enabled: !config.enabled })}
        />
        <span>{t('section.enabled')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.enabledHint')}</p>

      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.wrap}
          onChange={() => updateConfig({ wrap: !config.wrap })}
        />
        <span>{t('section.wrap')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.wrapHint')}</p>

      <label className="dsb-set-check">
        <input
          type="checkbox"
          checked={config.hideIdleTps}
          onChange={() => updateConfig({ hideIdleTps: !config.hideIdleTps })}
        />
        <span>{t('section.hideIdleTps')}</span>
      </label>
      <p className="dsb-set-hint">{t('section.hideIdleTpsHint')}</p>

      <h3 className="dsb-set-heading">{t('section.acpTitle')}</h3>
      <AcpBarPanel now={now} t={t} />

      <h3 className="dsb-set-heading">{t('section.segments')}</h3>
      <p className="dsb-set-hint">{t('section.segmentsHint')}</p>
      <div className="dsb-set-list">
        {SEGMENT_IDS.map(id => (
          <SegmentRow
            key={id}
            id={id}
            enabled={config.segments.includes(id)}
            first={config.segments[0] === id}
            last={config.segments[config.segments.length - 1] === id}
            t={t}
          />
        ))}
      </div>

      <h3 className="dsb-set-heading">{t('section.calendarTitle')}</h3>
      <CalendarPanel t={t} />

      <h3 className="dsb-set-heading">{t('modelBook.title')}</h3>
      <p className="dsb-set-hint">{t('modelBook.hint')}</p>
      {currentModel !== undefined && (
        <p className="dsb-set-hint">
          {t('modelBook.currentModel', { model: currentModel })}
          {currentPricing === null ? ` · ${t('modelBook.unconfigured')}` : ''}
        </p>
      )}
      <div className="dsb-set-fetch">
        <button type="button" className="dsb-set-reset" onClick={applyOfficialAcpUsdPresets}>
          {t('section.presetAcpUsd')}
        </button>
      </div>
      <label className="dsb-set-price dsb-model-add">
        <span>{t('modelBook.addLabel')}</span>
        <div className="dsb-model-add-row">
          <input
            type="text"
            placeholder="deepseek-flash"
            value={newModel}
            onChange={e => setNewModel(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') addModel() }}
          />
          <button type="button" className="dsb-set-reset" onClick={addModel} disabled={newModel.trim().length === 0}>
            + {t('modelBook.add')}
          </button>
        </div>
      </label>

      <label className="dsb-set-price dsb-model-currency">
        <span>{t('section.currency')}</span>
        <select
          value={config.cost.currency}
          onChange={e => updateCost({ currency: e.target.value as Currency })}
        >
          <option value="CNY">CNY (¥)</option>
          <option value="USD">USD ($)</option>
        </select>
      </label>

      <div className="dsb-model-list">
        {modelNames.length === 0 && (
          <p className="dsb-usage-empty">{t('modelBook.empty')}</p>
        )}
        {modelNames.map(name => (
          <ModelCard
            key={name}
            model={name}
            config={config.cost.models[name] as ModelConfig}
            isCurrent={name === currentModel}
            index={index}
            dayRules={config.calendar.dayRules}
            now={now}
            t={t}
          />
        ))}
      </div>

      <h3 className="dsb-set-heading">{t('section.preview')}</h3>
      <div className="dsb-bar dsb-set-preview">
        <div className="dsb-line">
          <span className="dsb-seg"><span className="dsb-dot" style={{ backgroundColor: '#e8b339' }} aria-hidden />{t('bar.status.running')}</span>
          <span className="dsb-sep" aria-hidden>|</span>
          <span className="dsb-seg">{t('preview.line')}</span>
        </div>
        <span className="dsb-ring dsb-ctx-static" aria-hidden>
          <RingGlyph percent={62} />
          <span>62%</span>
        </span>
      </div>

      <button type="button" className="dsb-set-reset" onClick={resetConfig}>
        {t('section.reset')}
      </button>
    </div>
  )
})
