/**
 * Shared client-side stores and formatters for ACP quota & exact per-session stats.
 */

import { useCallback, useEffect, useState } from 'react'
import type { AcpBarConfig } from './config.ts'

export type AcpQuotaFamily = 'gemini' | '3p'

export interface AcpTokenTotals {
  calls: number
  uncached: number
  cacheRead: number
  output: number
  totalInput: number
  cacheHitPct: number
}

export interface AcpModelBreakdownRow extends AcpTokenTotals {
  modelId: string
  label: string
  family: AcpQuotaFamily | 'unknown'
  usd: number
}

export interface AcpWeeklySnapshot {
  id: string
  usedFraction: number
  remainingFraction: number
  resetTime: string | null
  resetInSeconds: number | null
  cycleStartTime: string | null
  elapsedMs: number
  remainingMs: number
  elapsedFraction: number
  paceRatio: number | null
  poolUsd: number
  usedUsd: number
  remainingUsd: number
}

export interface AcpFiveHourSnapshot {
  id: string
  usedFraction: number
  remainingFraction: number
  resetTime: string | null
  resetInSeconds: number | null
  remainingMs: number
}

export interface AcpHabitEstimate {
  habitDays: number
  sampleCalls: number
  sampleInput: number
  cacheHitRate: number
  outputToInputRatio: number
  usdPer1BRef: number
  fullPoolRefTokens: number
  remainingRefTokens: number
  refModelId: string
  refModelLabel: string
  isFallback: boolean
}

export interface AcpMidCycleReset {
  beforeTime: string
  beforeFraction: number
  detectedAt: string
  anchorFraction: number
  fullCycleTotalInput: number
  fullCycleUsd: number
}

export interface AcpCycleLocal extends AcpTokenTotals {
  localUsd: number
  cloudDeductedUsd: number
  otherDevicesUsd: number
  perModel: AcpModelBreakdownRow[]
  midCycleReset: AcpMidCycleReset | null
}

export interface AcpTodayLocal extends AcpTokenTotals {
  localUsd: number
}

export interface AcpFamilyQuotaSnapshot {
  family: AcpQuotaFamily
  label: string
  weekly: AcpWeeklySnapshot | null
  fiveHour: AcpFiveHourSnapshot | null
  habit: AcpHabitEstimate
  cycleLocal: AcpCycleLocal | null
  todayLocal: AcpTodayLocal
  empiricalPoolUsd: number | null
}

export interface AcpQuotaPayload {
  provider: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  refreshing: boolean
  error: string | null
  quotaUpdatedAt: number | null
  transcriptUpdatedAt: number | null
  todayDate: string
  timezone: string
  habitDays: number
  families: Record<AcpQuotaFamily, AcpFamilyQuotaSnapshot>
  todayAll: AcpTodayLocal
  todayUnknown: AcpTodayLocal
}

export interface AcpSessionStats {
  acpSessionId: string
  calls: number
  uncached: number
  cacheRead: number
  output: number
  totalInput: number
  cacheHitPct: number
  lastModel: string | null
  lastFamily: AcpQuotaFamily | 'unknown'
  updatedAt: number | null
  usd: number
  perModel: AcpModelBreakdownRow[]
}

export interface AcpSessionPayload {
  bound: boolean
  dshSessionId: string
  providerId: string | null
  acpSessionId: string | null
  selectedModel: string | null
  selectedModelLabel: string | null
  stats: AcpSessionStats | null
}

const THREE_P_RE = /claude|gpt|opus|sonnet|haiku|3p|\bo[134](?:\b|-)/i
const ACP_ANTIGRAVITY_RE = /antigravity|\bagy\b/i

export function isAcpAntigravityProvider(provider: string | null | undefined): boolean {
  if (!provider) return false
  if (provider === 'acp-antigravity') return true
  return provider.startsWith('acp-') && ACP_ANTIGRAVITY_RE.test(provider)
}

export function acpFamilyForModel(model: string | null | undefined): AcpQuotaFamily {
  if (model && THREE_P_RE.test(model)) return '3p'
  return 'gemini'
}

export function fmtCompactTokens(n: number): string {
  const value = Number.isFinite(n) ? Math.max(0, n) : 0
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `${Math.round(value / 1e3)}K`
  return String(Math.round(value))
}

export function fmtUsd(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, n) : 0
  if (v >= 100) return `$${Math.round(v).toLocaleString('en-US')}`
  if (v >= 10) return `$${v.toFixed(1)}`
  return `$${v.toFixed(2)}`
}

export function fmtShortDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const totalMin = Math.floor(sec / 60)
  if (totalMin < 60) return `${totalMin}m`
  const totalHr = Math.floor(totalMin / 60)
  const min = totalMin % 60
  if (totalHr < 24) {
    return min > 0 ? `${totalHr}h${String(min).padStart(2, '0')}m` : `${totalHr}h`
  }
  const days = Math.floor(totalHr / 24)
  const hr = totalHr % 24
  return `${days}d${hr}h`
}

export function fmtResetClock(resetTime: string | null, timeZone = 'Asia/Shanghai'): string {
  if (!resetTime) return ''
  const ms = Date.parse(resetTime)
  if (!Number.isFinite(ms)) return ''
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms))
  const get = (t: string): string => parts.find(p => p.type === t)?.value ?? ''
  return `${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`
}

export interface WeeklyDayGrid {
  /** All local 00:00 boundaries strictly inside (cycleStart, resetTime), as [0..1] fractions. */
  dayTicks: number[]
  /** Fraction [0..1] of the weekly cycle at tonight's local 00:00 (capped at 1 on the final partial day). */
  todayEndFraction: number
  /** Current usedFraction minus todayEndFraction (> 0 means ahead of tonight's daily budget). */
  deltaFraction: number
  /** deltaFraction expressed in days (1 day = 1/7 of the weekly pool). */
  deltaDays: number
}

const SEVEN_DAYS_MS = 7 * 86_400_000
const ONE_DAY_MS = 86_400_000

const TZ_PARTS_CACHE = new Map<string, Intl.DateTimeFormat>()

function getTzPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = TZ_PARTS_CACHE.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    TZ_PARTS_CACHE.set(timeZone, fmt)
  }
  return fmt
}

function msSinceLocalMidnight(epochMs: number, timeZone: string): number {
  const parts = getTzPartsFormatter(timeZone).formatToParts(new Date(epochMs))
  let h = 0
  let m = 0
  let s = 0
  for (const p of parts) {
    if (p.type === 'hour') h = Number(p.value) % 24
    else if (p.type === 'minute') m = Number(p.value)
    else if (p.type === 'second') s = Number(p.value)
  }
  const subSec = ((epochMs % 1000) + 1000) % 1000
  return ((h * 60 + m) * 60 + s) * 1000 + subSec
}

/** Return the exact epoch ms of the first local 00:00:00 strictly after `epochMs`. */
function nextLocalMidnightAfter(epochMs: number, timeZone: string): number {
  const since = msSinceLocalMidnight(epochMs, timeZone)
  // Step to approximate next midnight (+24h from today's 00:00), then snap once for DST safety.
  let candidate = epochMs - since + ONE_DAY_MS
  const err = msSinceLocalMidnight(candidate, timeZone)
  if (err !== 0) {
    candidate += err >= 12 * 3_600_000 ? ONE_DAY_MS - err : -err
  }
  if (candidate <= epochMs) {
    candidate += ONE_DAY_MS
    const err2 = msSinceLocalMidnight(candidate, timeZone)
    if (err2 !== 0) {
      candidate += err2 >= 12 * 3_600_000 ? ONE_DAY_MS - err2 : -err2
    }
  }
  return candidate
}

/**
 * Compute local-midnight 1/7 day grid lines for a weekly quota cycle whose reset
 * time may fall at any clock hour, plus today's 00:00 end-of-day target line.
 */
export function computeWeeklyDayGrid(
  weekly: AcpWeeklySnapshot,
  nowMs: number,
  timeZone = 'Asia/Shanghai',
): WeeklyDayGrid | null {
  if (!weekly.resetTime) return null
  const resetMs = Date.parse(weekly.resetTime)
  if (!Number.isFinite(resetMs)) return null
  const cycleStartMs = resetMs - SEVEN_DAYS_MS

  const dayTicks: number[] = []
  let cursor = nextLocalMidnightAfter(cycleStartMs, timeZone)
  let guard = 0
  while (cursor < resetMs && guard < 10) {
    const frac = (cursor - cycleStartMs) / SEVEN_DAYS_MS
    if (frac > 0.001 && frac < 0.999) {
      dayTicks.push(frac)
    }
    cursor = nextLocalMidnightAfter(cursor, timeZone)
    guard += 1
  }

  const refNow = Math.max(cycleStartMs, Math.min(resetMs, nowMs))
  const nextMidnight = nextLocalMidnightAfter(refNow, timeZone)
  const todayEndMs = Math.min(resetMs, nextMidnight)
  const todayEndFraction = Math.max(0, Math.min(1, (todayEndMs - cycleStartMs) / SEVEN_DAYS_MS))
  const deltaFraction = weekly.usedFraction - todayEndFraction
  const deltaDays = deltaFraction * 7

  return {
    dayTicks,
    todayEndFraction,
    deltaFraction,
    deltaDays,
  }
}

export function quotaPaceTone(
  weekly: AcpWeeklySnapshot,
  nowMs: number = Date.now(),
  timeZone = 'Asia/Shanghai',
): 'ok' | 'warn' | 'low' {
  if (weekly.remainingFraction <= 0.1) return 'low'
  const grid = computeWeeklyDayGrid(weekly, nowMs, timeZone)
  if (grid) {
    // Only warn when consumption exceeds tonight's natural-day budget by >= 0.5 day (~7.1%).
    if (grid.deltaDays >= 0.5) return 'warn'
    return 'ok'
  }
  const ahead = weekly.usedFraction - weekly.elapsedFraction
  if (ahead > 0.08 || (weekly.paceRatio !== null && weekly.paceRatio > 1.15 && weekly.usedFraction >= 0.15)) {
    return 'warn'
  }
  return 'ok'
}

export function applyTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => vars[key] ?? '')
}

export function buildQuotaQueryParams(
  cfg: Pick<AcpBarConfig, 'geminiWeeklyUsd' | 'thirdPartyWeeklyUsd' | 'habitDays' | 'quotaRefreshMinutes'>,
): string {
  const qs = new URLSearchParams({
    habitDays: String(cfg.habitDays),
    geminiPool: String(cfg.geminiWeeklyUsd),
    thirdPartyPool: String(cfg.thirdPartyWeeklyUsd),
    quotaRefreshMin: String(cfg.quotaRefreshMinutes),
  })
  return qs.toString()
}

// ---------------------------------------------------------------------------
// Shared quota store (single poll loop across all mounted bar instances)
// ---------------------------------------------------------------------------

/** Local snapshot poll interval (keeps local transcript `today` fresh while host enforces `quotaRefreshMin` for upstream calls). */
const POLL_READY_MS = 60_000
const POLL_LOADING_MS = 3_000
const POLL_ERROR_MS = 60_000

let sharedQuota: AcpQuotaPayload | null = null
let activeQuotaQuery = ''
let quotaConsumers = 0
let quotaTimer: number | undefined
let quotaInFlight: Promise<void> | null = null
let lastQuotaFetchAt = 0
let visibilityBound = false
const quotaListeners = new Set<(data: AcpQuotaPayload | null) => void>()

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

function emitQuota(): void {
  for (const listener of quotaListeners) listener(sharedQuota)
}

function scheduleQuota(): void {
  if (quotaTimer !== undefined) {
    window.clearTimeout(quotaTimer)
    quotaTimer = undefined
  }
  if (quotaConsumers <= 0 || isDocumentHidden()) return
  let delay = POLL_READY_MS
  if (sharedQuota === null || sharedQuota.status === 'loading' || sharedQuota.refreshing) {
    delay = POLL_LOADING_MS
  } else if (sharedQuota.status === 'error') {
    delay = POLL_ERROR_MS
  }
  quotaTimer = window.setTimeout(() => {
    quotaTimer = undefined
    void fetchQuota(false)
  }, delay)
}

function onVisibilityChange(): void {
  if (quotaConsumers <= 0) return
  if (isDocumentHidden()) {
    if (quotaTimer !== undefined) {
      window.clearTimeout(quotaTimer)
      quotaTimer = undefined
    }
    return
  }
  if (sharedQuota === null || Date.now() - lastQuotaFetchAt >= POLL_READY_MS) {
    void fetchQuota(false)
  } else {
    scheduleQuota()
  }
}

async function fetchQuota(force: boolean): Promise<void> {
  if (quotaConsumers <= 0 || (quotaInFlight !== null && !force)) return
  if (!force && isDocumentHidden()) return
  if (typeof fetch !== 'function') return
  lastQuotaFetchAt = Date.now()
  const qs = `${activeQuotaQuery}${force ? '&refresh=1' : ''}`
  const task = fetch(`/status-bar/api/acp-quota?${qs}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
    .then(async res => {
      if (!res.ok) return
      const payload = await res.json() as AcpQuotaPayload
      if (payload && typeof payload === 'object' && payload.families) {
        sharedQuota = payload
        emitQuota()
      }
    })
    .catch(() => {
      // keep previous snapshot silently
    })
    .finally(() => {
      if (quotaInFlight === task) quotaInFlight = null
      scheduleQuota()
    })
  quotaInFlight = task
  await task
}

export function useAcpQuota(
  enabled: boolean,
  cfg: Pick<AcpBarConfig, 'geminiWeeklyUsd' | 'thirdPartyWeeklyUsd' | 'habitDays' | 'quotaRefreshMinutes'>,
): { data: AcpQuotaPayload | null; refresh: () => void } {
  const query = buildQuotaQueryParams(cfg)
  const [data, setData] = useState<AcpQuotaPayload | null>(() => (enabled ? sharedQuota : null))

  useEffect(() => {
    if (!enabled) {
      setData(null)
      return
    }
    const queryChanged = activeQuotaQuery !== query
    activeQuotaQuery = query
    setData(sharedQuota)
    quotaConsumers += 1
    if (!visibilityBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
      visibilityBound = true
    }
    const onUpdate = (next: AcpQuotaPayload | null): void => setData(next)
    quotaListeners.add(onUpdate)
    if (queryChanged || sharedQuota === null || sharedQuota.status === 'loading' || sharedQuota.refreshing) {
      void fetchQuota(false)
    } else {
      scheduleQuota()
    }
    return () => {
      quotaListeners.delete(onUpdate)
      quotaConsumers = Math.max(0, quotaConsumers - 1)
      if (quotaConsumers === 0) {
        if (quotaTimer !== undefined) {
          window.clearTimeout(quotaTimer)
          quotaTimer = undefined
        }
        if (visibilityBound && typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange)
          visibilityBound = false
        }
      }
    }
  }, [enabled, query])

  const refresh = useCallback(() => {
    if (!enabled) return
    activeQuotaQuery = query
    void fetchQuota(true)
  }, [enabled, query])

  return { data: enabled ? data : null, refresh }
}

// ---------------------------------------------------------------------------
// Per-session exact ACP lookup (model label + transcript-accurate cache hit)
// ---------------------------------------------------------------------------

export function useAcpSessionStats(
  sessionId: string,
  enabled: boolean,
  running: boolean,
  activityKey: string,
): AcpSessionPayload | null {
  const [state, setState] = useState<AcpSessionPayload | null>(null)

  useEffect(() => {
    if (!enabled || !sessionId) {
      setState(null)
      return
    }
    let cancelled = false
    let timer: number | undefined

    const loadOnce = (): void => {
      if (typeof fetch !== 'function') return
      void fetch(`/status-bar/api/acp-session?sessionId=${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
      })
        .then(async res => {
          if (!res.ok || cancelled) return
          const payload = await res.json() as AcpSessionPayload
          if (!cancelled && payload && typeof payload === 'object') {
            setState(payload)
          }
        })
        .catch(() => {
          // ignore transient fetch errors
        })
        .finally(() => {
          if (cancelled) return
          const delay = running ? 4_000 : 20_000
          timer = window.setTimeout(loadOnce, delay)
        })
    }

    loadOnce()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [sessionId, enabled, running, activityKey])

  return enabled ? state : null
}
