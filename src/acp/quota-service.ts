/**
 * Extensible ACP quota service with Antigravity (`agy`) provider.
 *
 * Features:
 *   - Single-flight SWR execution of `agy usage --json` (cold start never blocks HTTP).
 *   - Incremental transcript aggregation via {@link AcpTranscriptIndexer}.
 *   - `quota_history.jsonl` oscillation debouncing (±0.5% dual-snapshot noise filtering)
 *     and mid-cycle refill detection.
 *   - Family-group resilient capacity estimate:
 *       remainingRefTokens = (remainingFraction * weeklyPoolUsd) / usdPer1BRef(7d habit)
 *     so shared-pool usage by other family members only lowers remainingFraction and
 *     never distorts the per-token cost ratio.
 */

import { execFile } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { appendFile, mkdir, readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DEFAULT_WEEKLY_POOL_USD,
  FALLBACK_HABIT,
  REF_MODEL_BY_FAMILY,
  usdPer1BRefTokens,
  type AcpQuotaFamily,
} from './pricing.ts'
import {
  AGY_TIMEZONE,
  AcpTranscriptIndexer,
  localDateKey,
  type ModelBreakdownRow,
  type TokenTotals,
} from './transcript-indexer.ts'

const DEFAULT_USAGE_FRESH_MS = 10 * 60_000
const MIN_USAGE_FRESH_MS = 60_000
const MAX_USAGE_FRESH_MS = 24 * 60 * 60_000
const MIN_USAGE_ERROR_RETRY_MS = 2 * 60_000
const MAX_USAGE_ERROR_RETRY_MS = 5 * 60_000
const HISTORY_CHECK_MS = 60_000
const USAGE_TIMEOUT_MS = 60_000
const MAX_USAGE_OUTPUT_BYTES = 512 * 1024
const SEVEN_DAYS_SECONDS = 7 * 86_400
const MIN_HABIT_SAMPLE_TOKENS = 1_000_000

export interface QuotaBucketRaw {
  id: string
  family: AcpQuotaFamily
  window: 'weekly' | '5h'
  remainingFraction: number
  resetTime: string | null
  resetInSeconds: number | null
}

export interface QuotaHistorySigEntry {
  f: number | null
  r: string | null
}

export interface QuotaHistoryRow {
  tsEpochSec: number
  sig: Record<string, QuotaHistorySigEntry>
}

export interface DetectedMidCycleReset {
  beforeEpochSec: number
  beforeFraction: number
  detectedEpochSec: number
  anchorFraction: number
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

export interface AcpCycleLocal extends TokenTotals {
  localUsd: number
  cloudDeductedUsd: number
  otherDevicesUsd: number
  perModel: ModelBreakdownRow[]
  midCycleReset: AcpMidCycleReset | null
}

export interface AcpTodayLocal extends TokenTotals {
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
  /** Read-only sanity reference computed when usedFraction >= 5% and localUsd > 0. */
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

export interface AcpQuotaQueryParams {
  forceRefresh?: boolean
  habitDays?: number
  poolUsd?: Partial<Record<AcpQuotaFamily, number>>
  /**
   * Upstream `agy usage --json` freshness TTL in ms.
   * `0` disables automatic upstream polling (manual refresh only).
   * Omit to use the service default (10 min or `AGY_QUOTA_REFRESH_MINUTES`).
   */
  quotaRefreshMs?: number
}

/** Provider seam so Codex / other ACP agents can plug in later. */
export interface AcpQuotaProvider {
  readonly id: string
  snapshot(params?: AcpQuotaQueryParams): AcpQuotaPayload
}

function defaultQuotaHistoryPath(): string {
  return join(homedir(), '.gemini', 'antigravity-cli', 'quota_history.jsonl')
}

function resolveAgyBinary(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGY_BIN?.trim()
  if (override) return override
  const localCandidate = join(homedir(), '.local', 'bin', 'agy')
  if (existsSync(localCandidate)) return localCandidate
  return 'agy'
}

function parseJsonWithLineFallback(stdout: string): unknown {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse()
    for (const line of lines) {
      const candidate = line.trim()
      if (!candidate.startsWith('{')) continue
      try {
        return JSON.parse(candidate) as unknown
      } catch {
        // continue scanning earlier lines
      }
    }
    return null
  }
}

function inferBucketFamily(id: string, groupName: string): AcpQuotaFamily | null {
  const idLower = id.toLowerCase()
  const groupLower = groupName.toLowerCase()
  if (idLower.includes('3p') || idLower.includes('claude') || idLower.includes('gpt')) return '3p'
  if (idLower.includes('gemini')) return 'gemini'
  if (groupLower.includes('claude') || groupLower.includes('gpt') || groupLower.includes('3p')) return '3p'
  if (groupLower.includes('gemini')) return 'gemini'
  return null
}

function inferBucketWindow(rawWindow: unknown, id: string, resetInSeconds: number | null): 'weekly' | '5h' {
  const win = typeof rawWindow === 'string' ? rawWindow.toLowerCase() : ''
  const idLower = id.toLowerCase()
  if (win.includes('week') || idLower.includes('week')) return 'weekly'
  if (win.includes('5h') || win.includes('five') || idLower.includes('5h')) return '5h'
  if (resetInSeconds !== null && resetInSeconds > 86_400) return 'weekly'
  return '5h'
}

export function parseAgyUsagePayload(raw: unknown, nowMs: number = Date.now()): {
  buckets: QuotaBucketRaw[]
  groupLabels: Partial<Record<AcpQuotaFamily, string>>
} {
  const buckets: QuotaBucketRaw[] = []
  const groupLabels: Partial<Record<AcpQuotaFamily, string>> = {}
  if (!raw || typeof raw !== 'object') return { buckets, groupLabels }

  const root = raw as Record<string, unknown>
  const command = root.command && typeof root.command === 'object' ? root.command as Record<string, unknown> : null
  const data = command?.data && typeof command.data === 'object' ? command.data as Record<string, unknown> : null
  const groups = Array.isArray(data?.groups) ? data.groups : []

  for (const group of groups) {
    if (!group || typeof group !== 'object') continue
    const g = group as Record<string, unknown>
    const groupName = typeof g.name === 'string' ? g.name : ''
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : []
    for (const entry of rawBuckets) {
      if (!entry || typeof entry !== 'object') continue
      const b = entry as Record<string, unknown>
      if (b.disabled === true) continue
      const id = typeof b.id === 'string' ? b.id : ''
      const family = inferBucketFamily(id, groupName)
      if (family === null) continue
      const frac = b.remaining_fraction
      if (typeof frac !== 'number' || !Number.isFinite(frac)) continue
      const resetTime = typeof b.reset_time === 'string' && b.reset_time.length > 0 ? b.reset_time : null
      let resetInSeconds: number | null = typeof b.reset_in_seconds === 'number' && Number.isFinite(b.reset_in_seconds)
        ? b.reset_in_seconds
        : null
      if (resetInSeconds === null && resetTime !== null) {
        const parsed = Date.parse(resetTime)
        if (Number.isFinite(parsed)) {
          resetInSeconds = Math.max(0, Math.round((parsed - nowMs) / 1000))
        }
      }
      const win = inferBucketWindow(b.window, id, resetInSeconds)
      if (groupName && !groupLabels[family]) groupLabels[family] = groupName
      buckets.push({
        id: id || `${family}-${win}`,
        family,
        window: win,
        remainingFraction: Math.min(1, Math.max(0, frac)),
        resetTime,
        resetInSeconds,
      })
    }
  }
  return { buckets, groupLabels }
}

async function readQuotaHistory(filePath: string): Promise<QuotaHistoryRow[]> {
  let content: string
  try {
    content = await readFile(filePath, 'utf8')
  } catch {
    return []
  }
  const rows: QuotaHistoryRow[] = []
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    const obj = parsed as Record<string, unknown>
    const tsMs = typeof obj.ts === 'string' ? Date.parse(obj.ts) : NaN
    if (!Number.isFinite(tsMs)) continue
    const rawSig = obj.sig
    if (!rawSig || typeof rawSig !== 'object') continue
    const sig: Record<string, QuotaHistorySigEntry> = {}
    for (const [key, val] of Object.entries(rawSig as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue
      const entry = val as Record<string, unknown>
      const f = typeof entry.f === 'number' && Number.isFinite(entry.f) ? entry.f : null
      const r = typeof entry.r === 'string' && entry.r.length > 0 ? entry.r : null
      sig[key] = { f, r }
    }
    if (Object.keys(sig).length > 0) {
      rows.push({ tsEpochSec: tsMs / 1000, sig })
    }
  }
  return rows
}

/**
 * Filter ±0.5% concurrent-snapshot jitter and detect genuine mid-cycle refills.
 */
function detectMidCycleReset(
  historyRows: readonly QuotaHistoryRow[],
  bucketId: string,
  resetTime: string,
  currentRemainingFraction: number,
  nowMs: number,
): DetectedMidCycleReset | null {
  const resetMs = Date.parse(resetTime)
  if (!bucketId || !Number.isFinite(resetMs)) return null
  const resetSec = resetMs / 1000
  const cycleStartSec = resetSec - SEVEN_DAYS_SECONDS
  const nowSec = nowMs / 1000

  const pts: Array<[number, number]> = []
  for (const row of historyRows) {
    if (row.tsEpochSec < cycleStartSec - 600 || row.tsEpochSec > resetSec || row.tsEpochSec > nowSec + 5) continue
    const entry = row.sig[bucketId]
    if (!entry || entry.f === null || !entry.r) continue
    const entryResetMs = Date.parse(entry.r)
    if (!Number.isFinite(entryResetMs) || Math.abs(entryResetMs - resetMs) > 5_000) continue
    pts.push([row.tsEpochSec, Math.min(1, Math.max(0, entry.f))])
  }
  pts.sort((a, b) => a[0] - b[0])

  const curFrac = Math.min(1, Math.max(0, currentRemainingFraction))
  const lastPt = pts[pts.length - 1]
  if (nowSec <= resetSec && (!lastPt || nowSec > lastPt[0] || Math.abs(curFrac - lastPt[1]) > 1e-5)) {
    pts.push([nowSec, curFrac])
  }
  if (pts.length < 2) return null

  // Debounce same-minute ±0.5% oscillation by collapsing points within 60s to the last value
  // and filtering reverted stale-high spikes / brief stale-low dips.
  const deduped: Array<[number, number]> = []
  for (const pt of pts) {
    const prev = deduped[deduped.length - 1]
    if (prev && pt[0] - prev[0] < 60 && Math.abs(pt[1] - prev[1]) <= 0.006) {
      deduped[deduped.length - 1] = [pt[0], Math.min(prev[1], pt[1])]
    } else {
      deduped.push(pt)
    }
  }

  const clean: Array<[number, number]> = []
  for (let i = 0; i < deduped.length; i += 1) {
    const [t, f] = deduped[i]!
    const prev = clean[clean.length - 1]
    if (prev && f > prev[1] + 0.005) {
      const prevF = prev[1]
      let reverted = false
      for (let j = i + 1; j < deduped.length; j += 1) {
        if (deduped[j]![1] <= prevF + 0.005) {
          let elevatedCount = 0
          for (let k = i; k < j; k += 1) {
            if (deduped[k]![1] >= prevF + 0.015) elevatedCount += 1
          }
          const span = deduped[j - 1]![0] - t
          if (elevatedCount < 2 || span < 900) reverted = true
          break
        }
      }
      if (reverted) continue
    }
    clean.push([t, f])
  }

  const pts2: Array<[number, number]> = []
  for (let i = 0; i < clean.length; i += 1) {
    const [t, f] = clean[i]!
    const prev = pts2[pts2.length - 1]
    if (prev && f < prev[1] - 0.015) {
      const prevF = prev[1]
      let restoresSoon = false
      for (let j = i + 1; j < clean.length; j += 1) {
        if (clean[j]![0] - t > 120) break
        if (clean[j]![1] >= prevF - 0.005) {
          restoresSoon = true
          break
        }
      }
      if (restoresSoon) continue
    }
    pts2.push([t, f])
  }
  if (pts2.length < 2) return null

  let [minSec, minFrac] = pts2[0]!
  let latest: DetectedMidCycleReset | null = null
  for (let i = 1; i < pts2.length; i += 1) {
    const [t, f] = pts2[i]!
    if (f - minFrac >= 0.02) {
      latest = {
        beforeEpochSec: minSec,
        beforeFraction: minFrac,
        detectedEpochSec: t,
        anchorFraction: f,
      }
      minSec = t
      minFrac = f
    } else if (f < minFrac) {
      minSec = t
      minFrac = f
    }
  }
  return latest
}

function buildQuotaSig(buckets: readonly QuotaBucketRaw[]): Record<string, QuotaHistorySigEntry> {
  const sorted = [...buckets].sort((a, b) => a.id.localeCompare(b.id))
  const sig: Record<string, QuotaHistorySigEntry> = {}
  for (const b of sorted) {
    sig[b.id] = { f: Math.round(b.remainingFraction * 1e5) / 1e5, r: b.resetTime }
  }
  return sig
}

function sameQuotaSig(
  a: Record<string, QuotaHistorySigEntry> | undefined,
  b: Record<string, QuotaHistorySigEntry>,
): boolean {
  if (!a) return false
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const k of bKeys) {
    const av = a[k]
    const bv = b[k]
    if (!av || !bv || av.f !== bv.f || av.r !== bv.r) return false
  }
  return true
}

function defaultExecUsage(): Promise<unknown> {
  const bin = resolveAgyBinary()
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      ['usage', '--json'],
      {
        cwd: tmpdir(),
        env: { ...process.env, BROWSER: '/usr/bin/false' },
        timeout: USAGE_TIMEOUT_MS,
        maxBuffer: MAX_USAGE_OUTPUT_BYTES,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr?.trim() || error.message
          reject(new Error(`agy usage failed: ${detail}`))
          return
        }
        const parsed = parseJsonWithLineFallback(stdout)
        if (parsed === null) {
          reject(new Error('agy usage returned unparseable JSON'))
          return
        }
        resolve(parsed)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
}

export interface AcpQuotaServiceOptions {
  indexer?: AcpTranscriptIndexer
  execUsage?: () => Promise<unknown>
  quotaHistoryPath?: string | null
  timeZone?: string
  now?: () => number
  defaultFreshMs?: number
}

export class AcpQuotaService implements AcpQuotaProvider {
  readonly id = 'acp-antigravity'
  readonly indexer: AcpTranscriptIndexer

  private readonly execUsage: () => Promise<unknown>
  private readonly quotaHistoryPath: string | null
  private readonly timeZone: string
  private readonly now: () => number
  private readonly defaultFreshMs: number

  private quotaBuckets: QuotaBucketRaw[] = []
  private groupLabels: Partial<Record<AcpQuotaFamily, string>> = {}
  private quotaUpdatedAt: number | null = null
  private quotaLastAttemptAt: number | null = null
  private quotaError: string | null = null
  private quotaInFlight: Promise<void> | null = null

  private historyRows: QuotaHistoryRow[] = []
  private historyStat: { size: number; mtimeMs: number } | null = null
  private historyLastCheckAt: number | null = null
  private historyInFlight: Promise<void> | null = null

  constructor(options: AcpQuotaServiceOptions = {}) {
    this.indexer = options.indexer ?? new AcpTranscriptIndexer({ timeZone: options.timeZone ?? AGY_TIMEZONE })
    this.execUsage = options.execUsage ?? defaultExecUsage
    this.quotaHistoryPath = options.quotaHistoryPath === undefined
      ? defaultQuotaHistoryPath()
      : options.quotaHistoryPath
    this.timeZone = options.timeZone ?? AGY_TIMEZONE
    this.now = options.now ?? (() => Date.now())
    this.defaultFreshMs = resolveQuotaFreshMs(
      options.defaultFreshMs ?? defaultUsageFreshMsFromEnv(),
      DEFAULT_USAGE_FRESH_MS,
    )
    this.seedFromQuotaHistory()
  }

  private seedFromQuotaHistory(): void {
    if (!this.quotaHistoryPath || this.quotaUpdatedAt !== null) return
    let fd: number | null = null
    try {
      const info = statSync(this.quotaHistoryPath)
      if (!info.isFile() || info.size <= 0) return
      const readBytes = Math.min(info.size, 32 * 1024)
      const buf = Buffer.alloc(readBytes)
      fd = openSync(this.quotaHistoryPath, 'r')
      const bytesRead = readSync(fd, buf, 0, readBytes, info.size - readBytes)
      const text = buf.subarray(0, bytesRead).toString('utf8')
      const lines = text.split(/\r?\n/).reverse()
      const nowMs = this.now()
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('{')) continue
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          continue
        }
        if (!parsed || typeof parsed !== 'object') continue
        const obj = parsed as Record<string, unknown>
        const tsMs = typeof obj.ts === 'string' ? Date.parse(obj.ts) : NaN
        if (!Number.isFinite(tsMs)) continue
        const rawSig = obj.sig
        if (!rawSig || typeof rawSig !== 'object') continue
        const buckets: QuotaBucketRaw[] = []
        for (const [id, val] of Object.entries(rawSig as Record<string, unknown>)) {
          if (!val || typeof val !== 'object') continue
          const entry = val as Record<string, unknown>
          const f = typeof entry.f === 'number' && Number.isFinite(entry.f) ? entry.f : null
          if (f === null) continue
          const r = typeof entry.r === 'string' && entry.r.length > 0 ? entry.r : null
          const family = inferBucketFamily(id, '')
          if (family === null) continue
          let resetInSeconds: number | null = null
          if (r !== null) {
            const resetMs = Date.parse(r)
            if (Number.isFinite(resetMs)) {
              resetInSeconds = Math.max(0, Math.round((resetMs - nowMs) / 1000))
            }
          }
          const win = inferBucketWindow(undefined, id, resetInSeconds)
          buckets.push({
            id,
            family,
            window: win,
            remainingFraction: Math.min(1, Math.max(0, f)),
            resetTime: r,
            resetInSeconds,
          })
        }
        if (buckets.length > 0) {
          this.quotaBuckets = buckets
          this.quotaUpdatedAt = tsMs
          return
        }
      }
    } catch {
      // non-fatal: cold start without history file
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
  }

  private async refreshHistoryFromDisk(): Promise<void> {
    if (!this.quotaHistoryPath) return
    try {
      const info = await stat(this.quotaHistoryPath)
      if (this.historyStat && this.historyStat.size === info.size && this.historyStat.mtimeMs === info.mtimeMs) {
        return
      }
      this.historyRows = await readQuotaHistory(this.quotaHistoryPath)
      this.historyStat = { size: info.size, mtimeMs: info.mtimeMs }
    } catch {
      // non-fatal
    }
  }

  private startHistoryRefresh(): void {
    if (!this.quotaHistoryPath || this.historyInFlight !== null) return
    this.historyLastCheckAt = this.now()
    this.historyInFlight = this.refreshHistoryFromDisk().finally(() => {
      this.historyInFlight = null
    })
  }

  private async maybeAppendQuotaHistory(buckets: readonly QuotaBucketRaw[], nowMs: number): Promise<void> {
    if (!this.quotaHistoryPath || buckets.length === 0) return
    await this.refreshHistoryFromDisk()
    const sig = buildQuotaSig(buckets)
    const lastRow = this.historyRows[this.historyRows.length - 1]
    if (sameQuotaSig(lastRow?.sig, sig)) return

    const todayDate = localDateKey(nowMs, this.timeZone)
    const todayAll = this.indexer.queryDate(todayDate, 'all', nowMs)
    const entry = {
      ts: new Date(nowMs).toISOString(),
      sig,
      today: {
        calls: todayAll.totals.calls,
        uncached: todayAll.totals.uncached,
        cache_read: todayAll.totals.cacheRead,
        output: todayAll.totals.output,
      },
    }
    try {
      await mkdir(dirname(this.quotaHistoryPath), { recursive: true })
      await appendFile(this.quotaHistoryPath, `${JSON.stringify(entry)}\n`, 'utf8')
      this.historyRows.push({ tsEpochSec: nowMs / 1000, sig })
      const info = await stat(this.quotaHistoryPath).catch(() => null)
      if (info) this.historyStat = { size: info.size, mtimeMs: info.mtimeMs }
    } catch {
      // non-fatal
    }
  }

  private startQuotaRefresh(): void {
    if (this.quotaInFlight !== null) return
    this.quotaLastAttemptAt = this.now()
    this.quotaInFlight = this.execUsage()
      .then(async raw => {
        const nowMs = this.now()
        const parsed = parseAgyUsagePayload(raw, nowMs)
        if (parsed.buckets.length === 0) {
          throw new Error('agy usage payload contained no quota buckets')
        }
        this.quotaBuckets = parsed.buckets
        this.groupLabels = parsed.groupLabels
        this.quotaUpdatedAt = nowMs
        this.quotaError = null
        await this.maybeAppendQuotaHistory(parsed.buckets, nowMs)
      })
      .catch(error => {
        this.quotaError = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        this.quotaInFlight = null
      })
  }

  snapshot(params: AcpQuotaQueryParams = {}): AcpQuotaPayload {
    const nowMs = this.now()
    const force = params.forceRefresh === true
    const habitDays = clampHabitDays(params.habitDays)
    const poolUsdMap: Record<AcpQuotaFamily, number> = {
      gemini: positiveFinite(params.poolUsd?.gemini, DEFAULT_WEEKLY_POOL_USD.gemini),
      '3p': positiveFinite(params.poolUsd?.['3p'], DEFAULT_WEEKLY_POOL_USD['3p']),
    }

    const freshMs = resolveQuotaFreshMs(params.quotaRefreshMs, this.defaultFreshMs)
    const autoRefresh = freshMs > 0
    const errorRetryMs = autoRefresh
      ? Math.max(MIN_USAGE_ERROR_RETRY_MS, Math.min(freshMs, MAX_USAGE_ERROR_RETRY_MS))
      : Number.POSITIVE_INFINITY
    const quotaStale = this.quotaUpdatedAt === null || nowMs - this.quotaUpdatedAt >= freshMs
    const quotaCooldownDone = this.quotaLastAttemptAt === null
      || nowMs - this.quotaLastAttemptAt >= (this.quotaError ? errorRetryMs : freshMs)
    if (force || (autoRefresh && quotaStale && quotaCooldownDone)) {
      this.startQuotaRefresh()
    }

    this.indexer.scheduleRefresh(force, nowMs)

    const historyStale = this.historyLastCheckAt === null || nowMs - this.historyLastCheckAt >= HISTORY_CHECK_MS
    if (this.quotaHistoryPath && (force || historyStale)) {
      this.startHistoryRefresh()
    }

    return this.buildPayload(nowMs, habitDays, poolUsdMap)
  }

  /** Wait for all active background refreshes (useful in probes/tests). */
  async waitForIdle(params: AcpQuotaQueryParams = {}): Promise<AcpQuotaPayload> {
    await Promise.all([
      this.quotaInFlight ?? Promise.resolve(),
      this.indexer.refresh(false, this.now()),
      this.historyInFlight ?? Promise.resolve(),
    ])
    const habitDays = clampHabitDays(params.habitDays)
    const poolUsdMap: Record<AcpQuotaFamily, number> = {
      gemini: positiveFinite(params.poolUsd?.gemini, DEFAULT_WEEKLY_POOL_USD.gemini),
      '3p': positiveFinite(params.poolUsd?.['3p'], DEFAULT_WEEKLY_POOL_USD['3p']),
    }
    return this.buildPayload(this.now(), habitDays, poolUsdMap)
  }

  private buildFamily(
    family: AcpQuotaFamily,
    label: string,
    poolUsd: number,
    habitDays: number,
    todayDate: string,
    nowMs: number,
  ): AcpFamilyQuotaSnapshot {
    const weeklyRaw = this.quotaBuckets.find(b => b.family === family && b.window === 'weekly') ?? null
    const fiveHourRaw = this.quotaBuckets.find(b => b.family === family && b.window === '5h') ?? null

    let weekly: AcpWeeklySnapshot | null = null
    let cycleLocal: AcpCycleLocal | null = null
    let empiricalPoolUsd: number | null = null

    const habitAgg = this.indexer.querySince(nowMs / 1000 - habitDays * 86_400, family, nowMs)
    const useFallbackHabit = habitAgg.totals.totalInput < MIN_HABIT_SAMPLE_TOKENS
    const cacheHitRate = useFallbackHabit
      ? FALLBACK_HABIT[family].cacheHitRate
      : habitAgg.totals.cacheRead / habitAgg.totals.totalInput
    const outputToInputRatio = useFallbackHabit
      ? FALLBACK_HABIT[family].outputToInputRatio
      : habitAgg.totals.output / habitAgg.totals.totalInput
    const refModel = REF_MODEL_BY_FAMILY[family]
    const usdPer1B = usdPer1BRefTokens(family, cacheHitRate, outputToInputRatio, nowMs)
    const fullPoolRefTokens = usdPer1B > 0 ? (poolUsd / usdPer1B) * 1e9 : 0

    let remainingFractionForHabit = 1
    if (weeklyRaw) {
      const remFrac = Math.min(1, Math.max(0, weeklyRaw.remainingFraction))
      const usedFracRaw = Math.max(0, 1 - remFrac)
      const resetMs = weeklyRaw.resetTime ? Date.parse(weeklyRaw.resetTime) : NaN
      const hasReset = Number.isFinite(resetMs)
      const cycleStartSec = hasReset ? resetMs / 1000 - SEVEN_DAYS_SECONDS : null
      const weekMs = SEVEN_DAYS_SECONDS * 1000
      const remainingMs = hasReset ? Math.max(0, resetMs - nowMs) : 0
      const elapsedMs = hasReset ? Math.min(weekMs, Math.max(0, weekMs - remainingMs)) : 0
      const elapsedFraction = hasReset ? elapsedMs / weekMs : 0

      let detected: DetectedMidCycleReset | null = null
      if (weeklyRaw.resetTime && hasReset) {
        detected = detectMidCycleReset(
          this.historyRows,
          weeklyRaw.id,
          weeklyRaw.resetTime,
          remFrac,
          nowMs,
        )
      }

      const effectiveUsedFrac = detected
        ? Math.max(0, detected.anchorFraction - remFrac)
        : usedFracRaw
      const usedUsd = usedFracRaw * poolUsd
      const remainingUsd = remFrac * poolUsd
      remainingFractionForHabit = remFrac

      const paceRatio = elapsedFraction > 0.01 ? usedFracRaw / elapsedFraction : null

      weekly = {
        id: weeklyRaw.id,
        usedFraction: usedFracRaw,
        remainingFraction: remFrac,
        resetTime: weeklyRaw.resetTime,
        resetInSeconds: hasReset ? Math.max(0, Math.round(remainingMs / 1000)) : weeklyRaw.resetInSeconds,
        cycleStartTime: cycleStartSec !== null ? new Date(cycleStartSec * 1000).toISOString() : null,
        elapsedMs,
        remainingMs,
        elapsedFraction,
        paceRatio,
        poolUsd,
        usedUsd,
        remainingUsd,
      }

      if (cycleStartSec !== null) {
        const fullAgg = this.indexer.querySince(cycleStartSec, family, nowMs)
        const activeAgg = detected
          ? this.indexer.querySince(detected.detectedEpochSec, family, nowMs)
          : fullAgg
        const cloudDeductedUsd = effectiveUsedFrac * poolUsd
        const otherDevicesUsd = Math.max(0, cloudDeductedUsd - activeAgg.usd)
        const midCycleReset: AcpMidCycleReset | null = detected
          ? {
              beforeTime: new Date(detected.beforeEpochSec * 1000).toISOString(),
              beforeFraction: detected.beforeFraction,
              detectedAt: new Date(detected.detectedEpochSec * 1000).toISOString(),
              anchorFraction: detected.anchorFraction,
              fullCycleTotalInput: fullAgg.totals.totalInput,
              fullCycleUsd: fullAgg.usd,
            }
          : null
        cycleLocal = {
          ...activeAgg.totals,
          localUsd: activeAgg.usd,
          cloudDeductedUsd,
          otherDevicesUsd,
          perModel: activeAgg.perModel,
          midCycleReset,
        }
        if (effectiveUsedFrac >= 0.05 && activeAgg.usd > 0) {
          empiricalPoolUsd = Math.round(activeAgg.usd / effectiveUsedFrac)
        }
      }
    }

    let fiveHour: AcpFiveHourSnapshot | null = null
    if (fiveHourRaw) {
      const remFrac = Math.min(1, Math.max(0, fiveHourRaw.remainingFraction))
      const resetMs = fiveHourRaw.resetTime ? Date.parse(fiveHourRaw.resetTime) : NaN
      const hasReset = Number.isFinite(resetMs)
      const remainingMs = hasReset ? Math.max(0, resetMs - nowMs) : 0
      fiveHour = {
        id: fiveHourRaw.id,
        usedFraction: Math.max(0, 1 - remFrac),
        remainingFraction: remFrac,
        resetTime: fiveHourRaw.resetTime,
        resetInSeconds: hasReset ? Math.max(0, Math.round(remainingMs / 1000)) : fiveHourRaw.resetInSeconds,
        remainingMs,
      }
    }

    const todayAgg = this.indexer.queryDate(todayDate, family, nowMs)
    return {
      family,
      label,
      weekly,
      fiveHour,
      habit: {
        habitDays,
        sampleCalls: habitAgg.totals.calls,
        sampleInput: habitAgg.totals.totalInput,
        cacheHitRate,
        outputToInputRatio,
        usdPer1BRef: usdPer1B,
        fullPoolRefTokens,
        remainingRefTokens: fullPoolRefTokens * remainingFractionForHabit,
        refModelId: refModel.id,
        refModelLabel: refModel.label,
        isFallback: useFallbackHabit,
      },
      cycleLocal,
      todayLocal: { ...todayAgg.totals, localUsd: todayAgg.usd },
      empiricalPoolUsd,
    }
  }

  private buildPayload(
    nowMs: number,
    habitDays: number,
    poolUsdMap: Record<AcpQuotaFamily, number>,
  ): AcpQuotaPayload {
    const todayDate = localDateKey(nowMs, this.timeZone)
    const gemini = this.buildFamily(
      'gemini',
      this.groupLabels.gemini ?? 'Gemini Models',
      poolUsdMap.gemini,
      habitDays,
      todayDate,
      nowMs,
    )
    const threeP = this.buildFamily(
      '3p',
      this.groupLabels['3p'] ?? 'Claude & GPT',
      poolUsdMap['3p'],
      habitDays,
      todayDate,
      nowMs,
    )
    const todayAllAgg = this.indexer.queryDate(todayDate, 'all', nowMs)
    const todayUnknownAgg = this.indexer.queryDate(todayDate, 'unknown', nowMs)
    const refreshing = this.quotaInFlight !== null
    let status: AcpQuotaPayload['status']
    if (this.quotaUpdatedAt !== null) status = 'ready'
    else if (this.quotaInFlight !== null) status = 'loading'
    else if (this.quotaError !== null) status = 'error'
    else status = 'idle'

    return {
      provider: this.id,
      status,
      refreshing,
      error: this.quotaError,
      quotaUpdatedAt: this.quotaUpdatedAt,
      transcriptUpdatedAt: this.indexer.updatedAt,
      todayDate,
      timezone: this.timeZone,
      habitDays,
      families: {
        gemini,
        '3p': threeP,
      },
      todayAll: { ...todayAllAgg.totals, localUsd: todayAllAgg.usd },
      todayUnknown: { ...todayUnknownAgg.totals, localUsd: todayUnknownAgg.usd },
    }
  }
}

function clampHabitDays(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 7
  return Math.min(30, Math.max(1, Math.round(raw)))
}

function positiveFinite(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fallback
  return raw
}

function resolveQuotaFreshMs(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return fallback
  if (raw === 0) return 0
  return Math.min(MAX_USAGE_FRESH_MS, Math.max(MIN_USAGE_FRESH_MS, Math.round(raw)))
}

function defaultUsageFreshMsFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const rawMin = env.AGY_QUOTA_REFRESH_MINUTES?.trim()
  if (rawMin) {
    const minutes = Number(rawMin)
    if (Number.isFinite(minutes) && minutes >= 0) {
      return minutes === 0 ? 0 : Math.round(minutes * 60_000)
    }
  }
  return undefined
}
