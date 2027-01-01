/**
 * Status-bar configuration: native segment registry, ACP dual-bar customization,
 * model price book, and localStorage-backed reactive store (`useSyncExternalStore`).
 *
 * Automatically migrates existing `dsh.statusBar.v1` settings into `v2` so
 * segment order, price book, and holiday overrides carry over cleanly.
 */

import { useSyncExternalStore } from 'react'
import type { LocaleKeysOf } from '@deepseek-ai/dsh-client-ui-slots'
import type { NS } from './locales.ts'
import type {
  DayType,
  HolidayOverride,
  ModelConfig,
  PeakHourWindow,
} from './pricing-types.ts'
import { DAY_TYPES, DEFAULT_PRICING_TIMEZONE, normalizeHHMM } from './timezone.ts'

export type {
  DayType,
  HolidayCalendar,
  HolidayOverride,
  ModelConfig,
  OverrideKind,
  PeakHourWindow,
} from './pricing-types.ts'

export const STORAGE_KEY = 'dsh.statusBar.v2'
export const LEGACY_STORAGE_KEY = 'dsh.statusBar.v1'
export const CONFIG_VERSION = 4

export const SEGMENT_IDS = [
  'status',
  'model',
  'title',
  'workspace',
  'counts',
  'durations',
  'speeds',
  'cacheHit',
  'tokens',
  'context',
  'tps',
  'sessionTime',
  'cost',
  'jobs',
  'queue',
  'errors',
] as const

export type SegmentId = (typeof SEGMENT_IDS)[number]
export type StatusBarKey = LocaleKeysOf<typeof NS>

export interface SegmentMeta {
  label: StatusBarKey
  hint: StatusBarKey
  defaultOn: boolean
}

export const SEGMENT_META: Record<SegmentId, SegmentMeta> = {
  status: { label: 'seg.status', hint: 'seg.statusHint', defaultOn: true },
  model: { label: 'seg.model', hint: 'seg.modelHint', defaultOn: true },
  title: { label: 'seg.title', hint: 'seg.titleHint', defaultOn: false },
  workspace: { label: 'seg.workspace', hint: 'seg.workspaceHint', defaultOn: false },
  counts: { label: 'seg.counts', hint: 'seg.countsHint', defaultOn: true },
  durations: { label: 'seg.durations', hint: 'seg.durationsHint', defaultOn: true },
  speeds: { label: 'seg.speeds', hint: 'seg.speedsHint', defaultOn: true },
  cacheHit: { label: 'seg.cacheHit', hint: 'seg.cacheHitHint', defaultOn: true },
  tokens: { label: 'seg.tokens', hint: 'seg.tokensHint', defaultOn: true },
  context: { label: 'seg.context', hint: 'seg.contextHint', defaultOn: true },
  tps: { label: 'seg.tps', hint: 'seg.tpsHint', defaultOn: true },
  sessionTime: { label: 'seg.sessionTime', hint: 'seg.sessionTimeHint', defaultOn: true },
  cost: { label: 'seg.cost', hint: 'seg.costHint', defaultOn: false },
  jobs: { label: 'seg.jobs', hint: 'seg.jobsHint', defaultOn: true },
  queue: { label: 'seg.queue', hint: 'seg.queueHint', defaultOn: true },
  errors: { label: 'seg.errors', hint: 'seg.errorsHint', defaultOn: true },
}

export type AcpBarStyle = 'soft-pace' | 'soft' | 'hairline' | 'split'
export type AcpBarWidth = 'compact' | 'balanced' | 'wide'
export type AcpBarDirection = 'used' | 'remaining'
export type AcpBarItemId = 'today' | 'fiveHour' | 'quotaBar' | 'timeBar'
export type AcpFiveHourMode = 'always' | 'threshold' | 'popover'
export type AcpTokenCapMode = 'remaining' | 'full' | 'used-only' | 'off'
export type AcpTimeFormat = 'split' | 'slash' | 'double-slash' | 'words' | 'reset-at'

export const ACP_BAR_ITEM_IDS: readonly AcpBarItemId[] = ['today', 'fiveHour', 'quotaBar', 'timeBar'] as const

export interface AcpBarConfig {
  style: AcpBarStyle
  width: AcpBarWidth
  direction: AcpBarDirection
  items: AcpBarItemId[]
  todayShowCache: boolean
  fiveHourMode: AcpFiveHourMode
  fiveHourWarnPct: number
  fiveHourShowResetWhenWarn: boolean
  showUsd: boolean
  tokenCapMode: AcpTokenCapMode
  showPct: boolean
  timeFormat: AcpTimeFormat
  geminiWeeklyUsd: number
  thirdPartyWeeklyUsd: number
  habitDays: number
  /** Upstream cloud quota refresh interval in minutes (`0` = manual refresh only). */
  quotaRefreshMinutes: number
  customQuotaTemplate: string
  customTimeTemplate: string
}

export const DEFAULT_ACP_BAR: AcpBarConfig = {
  style: 'soft-pace',
  width: 'balanced',
  direction: 'used',
  items: ['today', 'fiveHour', 'quotaBar', 'timeBar'],
  todayShowCache: false,
  fiveHourMode: 'always',
  fiveHourWarnPct: 30,
  fiveHourShowResetWhenWarn: false,
  showUsd: true,
  tokenCapMode: 'remaining',
  showPct: false,
  timeFormat: 'split',
  geminiWeeklyUsd: 2333,
  thirdPartyWeeklyUsd: 47,
  habitDays: 7,
  quotaRefreshMinutes: 10,
  customQuotaTemplate: '',
  customTimeTemplate: '',
}

export type Currency = 'CNY' | 'USD'

let peakWindowSeq = 0
export function nextPeakWindowId(): string {
  peakWindowSeq += 1
  return `pw-${Date.now().toString(36)}-${peakWindowSeq}`
}

export const DEFAULT_PEAK_WINDOWS: readonly PeakHourWindow[] = [
  { id: 'peak-1', start: '09:00', end: '12:00', days: ['workday'] },
  { id: 'peak-2', start: '14:00', end: '18:00', days: ['workday'] },
]

export const DEEPSEEK_RATES = {
  peakInput: 2,
  peakCacheRead: 0.04,
  peakOutput: 8,
  offpeakInput: 1,
  offpeakCacheRead: 0.02,
  offpeakOutput: 4,
} as const

export interface CostPrices {
  currency: Currency
  models: Record<string, ModelConfig>
}

export interface CalendarConfig {
  dayRules: boolean
  autoFetch: boolean
  overrides: HolidayOverride[]
}

export interface StatusBarConfig {
  version: number
  native: boolean
  enabled: boolean
  wrap: boolean
  hideIdleTps: boolean
  agyQuota: boolean
  segments: SegmentId[]
  acpBar: AcpBarConfig
  cost: CostPrices
  calendar: CalendarConfig
}

export const DEFAULT_CONFIG: StatusBarConfig = {
  version: CONFIG_VERSION,
  native: false,
  enabled: true,
  wrap: true,
  hideIdleTps: true,
  agyQuota: true,
  segments: SEGMENT_IDS.filter(id => SEGMENT_META[id].defaultOn),
  acpBar: { ...DEFAULT_ACP_BAR, items: [...DEFAULT_ACP_BAR.items] },
  cost: {
    currency: 'CNY',
    models: {},
  },
  calendar: {
    dayRules: true,
    autoFetch: true,
    overrides: [],
  },
}

function defaultModelConfig(): ModelConfig {
  return {
    input: 2,
    cacheRead: 0.04,
    cacheWrite: 0,
    output: 8,
    peakOffpeak: true,
    timezone: DEFAULT_PRICING_TIMEZONE,
    peakWindows: DEFAULT_PEAK_WINDOWS.map(window => ({ ...window, days: [...window.days] })),
    weekendOffpeak: true,
    holidayOffpeak: true,
    peakInput: DEEPSEEK_RATES.peakInput,
    peakCacheRead: DEEPSEEK_RATES.peakCacheRead,
    peakOutput: DEEPSEEK_RATES.peakOutput,
    offpeakInput: DEEPSEEK_RATES.offpeakInput,
    offpeakCacheRead: DEEPSEEK_RATES.offpeakCacheRead,
    offpeakOutput: DEEPSEEK_RATES.offpeakOutput,
  }
}

function normalizeDays(raw: unknown): DayType[] {
  if (!Array.isArray(raw)) return []
  return [...DAY_TYPES.filter(day => (raw as unknown[]).includes(day))]
}

export function normalizeModelConfig(raw: Partial<ModelConfig> | undefined): ModelConfig {
  const base = defaultModelConfig()
  if (raw === undefined) return base
  const merged: ModelConfig = { ...base, ...raw }
  const windows: PeakHourWindow[] = []
  if (Array.isArray(merged.peakWindows)) {
    for (const window of merged.peakWindows) {
      if (window === null || typeof window !== 'object') continue
      const start = normalizeHHMM(String(window.start ?? ''))
      const end = normalizeHHMM(String(window.end ?? ''))
      if (start === null || end === null) continue
      windows.push({
        id: typeof window.id === 'string' && window.id !== '' ? window.id : nextPeakWindowId(),
        start,
        end,
        days: window.days === undefined ? [...DAY_TYPES] : normalizeDays(window.days),
      })
    }
  }
  merged.peakWindows = windows.length > 0 ? windows : base.peakWindows
  if (typeof merged.timezone !== 'string' || merged.timezone === '') {
    merged.timezone = base.timezone
  }
  for (const key of ['input', 'cacheRead', 'cacheWrite', 'output',
    'peakInput', 'peakCacheRead', 'peakOutput',
    'offpeakInput', 'offpeakCacheRead', 'offpeakOutput'] as const) {
    if (typeof merged[key] !== 'number' || !Number.isFinite(merged[key])) {
      merged[key] = base[key]
    }
  }
  merged.peakOffpeak = merged.peakOffpeak === true
  merged.weekendOffpeak = merged.weekendOffpeak !== false
  merged.holidayOffpeak = merged.holidayOffpeak !== false
  return merged
}

function normalizeAcpBar(raw: unknown): AcpBarConfig {
  const b = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {}
  const style: AcpBarStyle =
    b.style === 'soft-pace' || b.style === 'soft' || b.style === 'hairline' || b.style === 'split'
      ? b.style
      : DEFAULT_ACP_BAR.style
  const width: AcpBarWidth =
    b.width === 'compact' || b.width === 'balanced' || b.width === 'wide'
      ? b.width
      : DEFAULT_ACP_BAR.width
  const direction: AcpBarDirection = b.direction === 'remaining' ? 'remaining' : 'used'
  const fiveHourMode: AcpFiveHourMode =
    b.fiveHourMode === 'always' || b.fiveHourMode === 'threshold' || b.fiveHourMode === 'popover'
      ? b.fiveHourMode
      : DEFAULT_ACP_BAR.fiveHourMode
  const tokenCapMode: AcpTokenCapMode =
    b.tokenCapMode === 'remaining' || b.tokenCapMode === 'full' || b.tokenCapMode === 'used-only' || b.tokenCapMode === 'off'
      ? b.tokenCapMode
      : DEFAULT_ACP_BAR.tokenCapMode
  const timeFormat: AcpTimeFormat =
    b.timeFormat === 'split' || b.timeFormat === 'slash' || b.timeFormat === 'double-slash' || b.timeFormat === 'words' || b.timeFormat === 'reset-at'
      ? b.timeFormat
      : DEFAULT_ACP_BAR.timeFormat

  const rawItems = Array.isArray(b.items)
    ? b.items.filter((item): item is AcpBarItemId => ACP_BAR_ITEM_IDS.includes(item as AcpBarItemId))
    : []
  const items = rawItems.length > 0 ? [...new Set(rawItems)] : [...DEFAULT_ACP_BAR.items]

  const clampNum = (val: unknown, fallback: number, min: number, max: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
    return Math.min(max, Math.max(min, val))
  }

  return {
    style,
    width,
    direction,
    items,
    todayShowCache: b.todayShowCache === true,
    fiveHourMode,
    fiveHourWarnPct: clampNum(b.fiveHourWarnPct, DEFAULT_ACP_BAR.fiveHourWarnPct, 0, 100),
    fiveHourShowResetWhenWarn: b.fiveHourShowResetWhenWarn === true,
    showUsd: b.showUsd !== false,
    tokenCapMode,
    showPct: b.showPct === true,
    timeFormat,
    geminiWeeklyUsd: clampNum(b.geminiWeeklyUsd, DEFAULT_ACP_BAR.geminiWeeklyUsd, 1, 1_000_000),
    thirdPartyWeeklyUsd: clampNum(b.thirdPartyWeeklyUsd, DEFAULT_ACP_BAR.thirdPartyWeeklyUsd, 1, 1_000_000),
    habitDays: Math.round(clampNum(b.habitDays, DEFAULT_ACP_BAR.habitDays, 1, 30)),
    quotaRefreshMinutes: Math.round(clampNum(b.quotaRefreshMinutes, DEFAULT_ACP_BAR.quotaRefreshMinutes, 0, 1440)),
    customQuotaTemplate: typeof b.customQuotaTemplate === 'string' ? b.customQuotaTemplate : '',
    customTimeTemplate: typeof b.customTimeTemplate === 'string' ? b.customTimeTemplate : '',
  }
}

function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function load(): StatusBarConfig {
  const raw = readKey(STORAGE_KEY) ?? readKey(LEGACY_STORAGE_KEY)
  if (raw === null) return DEFAULT_CONFIG
  try {
    const parsed = JSON.parse(raw) as Partial<StatusBarConfig> & Record<string, unknown>
    const segments = Array.isArray(parsed.segments)
      ? parsed.segments.filter((id): id is SegmentId => SEGMENT_IDS.includes(id as SegmentId))
      : DEFAULT_CONFIG.segments
    const rawCost = parsed.cost as Record<string, unknown> | undefined
    const currency: Currency = rawCost?.currency === 'USD' ? 'USD' : 'CNY'
    const models: Record<string, ModelConfig> = {}
    if (rawCost?.models && typeof rawCost.models === 'object') {
      for (const [model, modelConfig] of Object.entries(rawCost.models as Record<string, Partial<ModelConfig>>)) {
        models[model] = normalizeModelConfig(modelConfig)
      }
    }
    const storedCal = parsed.calendar
    const calendar: CalendarConfig = {
      dayRules: storedCal?.dayRules !== false,
      autoFetch: storedCal?.autoFetch !== false,
      overrides: Array.isArray(storedCal?.overrides)
        ? storedCal.overrides.filter(override =>
          override !== null && typeof override === 'object'
          && /^\d{4}-\d{2}-\d{2}$/.test(String(override.date)))
        : [],
    }
    return {
      version: CONFIG_VERSION,
      native: parsed.native === true,
      enabled: parsed.enabled !== false,
      wrap: parsed.wrap !== false,
      hideIdleTps: parsed.hideIdleTps !== false,
      agyQuota: parsed.agyQuota !== false,
      segments: segments.length > 0 ? segments : DEFAULT_CONFIG.segments,
      acpBar: normalizeAcpBar(parsed.acpBar),
      cost: { currency, models },
      calendar,
    }
  } catch {
    return DEFAULT_CONFIG
  }
}

let config: StatusBarConfig = load()
const listeners = new Set<() => void>()

function persist(next: StatusBarConfig): void {
  config = next
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // private mode / unavailable storage
  }
  for (const listener of listeners) listener()
}

export function subscribeConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getConfig(): StatusBarConfig {
  return config
}

export function updateConfig(patch: Partial<StatusBarConfig>): void {
  persist({ ...config, ...patch })
}

export function updateAcpBar(patch: Partial<AcpBarConfig>): void {
  persist({ ...config, acpBar: normalizeAcpBar({ ...config.acpBar, ...patch }) })
}

export function toggleAcpBarItem(id: AcpBarItemId): void {
  const cur = config.acpBar.items
  const items = cur.includes(id)
    ? cur.filter(item => item !== id)
    : [...cur, id]
  updateAcpBar({ items: items.length > 0 ? items : [id] })
}

export function moveAcpBarItem(id: AcpBarItemId, delta: -1 | 1): void {
  const index = config.acpBar.items.indexOf(id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= config.acpBar.items.length) return
  const items = [...config.acpBar.items]
  const [moved] = items.splice(index, 1)
  if (moved === undefined) return
  items.splice(target, 0, moved)
  updateAcpBar({ items })
}

export function toggleSegment(id: SegmentId): void {
  const segments = config.segments.includes(id)
    ? config.segments.filter(s => s !== id)
    : [...config.segments, id]
  persist({ ...config, segments })
}

export function moveSegment(id: SegmentId, delta: -1 | 1): void {
  const index = config.segments.indexOf(id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= config.segments.length) return
  const segments = [...config.segments]
  const [moved] = segments.splice(index, 1)
  if (moved === undefined) return
  segments.splice(target, 0, moved)
  persist({ ...config, segments })
}

export function resetConfig(): void {
  persist({
    ...DEFAULT_CONFIG,
    acpBar: { ...DEFAULT_ACP_BAR, items: [...DEFAULT_ACP_BAR.items] },
    calendar: { ...DEFAULT_CONFIG.calendar, overrides: config.calendar.overrides },
  })
}

export function modelConfigFor(cost: CostPrices, model: string | undefined): ModelConfig | undefined {
  if (model === undefined) return undefined
  return cost.models[model]
}

export function setModelConfig(model: string, patch: Partial<ModelConfig>): void {
  const current = config.cost.models[model]
  persist({
    ...config,
    cost: {
      ...config.cost,
      models: {
        ...config.cost.models,
        [model]: normalizeModelConfig({ ...current, ...patch }),
      },
    },
  })
}

export function removeModelConfig(model: string): void {
  const models = { ...config.cost.models }
  delete models[model]
  persist({ ...config, cost: { ...config.cost, models } })
}

export function updateCalendar(patch: Partial<CalendarConfig>): void {
  persist({ ...config, calendar: { ...config.calendar, ...patch } })
}

export function setHolidayOverride(date: string, kind: HolidayOverride['kind'], label = ''): void {
  const dateKey = date.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return
  const overrides = config.calendar.overrides.filter(override => override.date !== dateKey)
  if (kind !== 'auto') overrides.push({ date: dateKey, kind, label: label.trim() })
  overrides.sort((a, b) => a.date.localeCompare(b.date))
  updateCalendar({ overrides })
}

export function removeHolidayOverride(date: string): void {
  updateCalendar({ overrides: config.calendar.overrides.filter(override => override.date !== date) })
}

export function applyDeepSeekPreset(model: string): void {
  setModelConfig(model, {
    peakOffpeak: true,
    timezone: DEFAULT_PRICING_TIMEZONE,
    peakWindows: DEFAULT_PEAK_WINDOWS.map(window => ({ ...window, days: [...window.days] })),
    weekendOffpeak: true,
    holidayOffpeak: true,
    peakInput: DEEPSEEK_RATES.peakInput,
    peakCacheRead: DEEPSEEK_RATES.peakCacheRead,
    peakOutput: DEEPSEEK_RATES.peakOutput,
    offpeakInput: DEEPSEEK_RATES.offpeakInput,
    offpeakCacheRead: DEEPSEEK_RATES.offpeakCacheRead,
    offpeakOutput: DEEPSEEK_RATES.offpeakOutput,
  })
  updateCalendar({ dayRules: true })
}

/** Seed verified official Antigravity model USD prices into the editable price book on demand. */
export function applyOfficialAcpUsdPresets(): void {
  const flat = (input: number, cacheRead: number, output: number, cacheWrite = 0): Partial<ModelConfig> => ({
    input,
    cacheRead,
    cacheWrite,
    output,
    peakOffpeak: false,
  })
  const nextModels: Record<string, ModelConfig> = {
    ...config.cost.models,
    'gemini-4-carbon': normalizeModelConfig(flat(4.0, 0.2, 20.0)),
    'gemini-4-neon': normalizeModelConfig(flat(3.0, 0.15, 15.0)),
    'gemini-helium': normalizeModelConfig(flat(1.5, 0.075, 7.5)),
    'gemini-4-hydrogen': normalizeModelConfig(flat(1.5, 0.075, 7.5)),
    'gemini-3.8-flash': normalizeModelConfig(flat(0.75, 0.075, 3.75)),
    'claude-opus-5-5': normalizeModelConfig(flat(4.0, 0.2, 20.0, 5.0)),
  }
  persist({
    ...config,
    cost: { currency: 'USD', models: nextModels },
  })
}

export function useStatusBarConfig(): StatusBarConfig {
  return useSyncExternalStore(subscribeConfig, getConfig, getConfig)
}
