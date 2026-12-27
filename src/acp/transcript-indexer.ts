/**
 * Incremental byte-offset tail indexer for Antigravity (`agy`) transcript logs.
 *
 * Scans `~/.gemini/antigravity-cli/brain/*\/.system_generated/logs/transcript.jsonl`
 * (and `~/.gemini/antigravity/brain/*` if present), tracking `(size, mtimeMs, offset)`
 * per file so unchanged transcripts incur zero disk reads and growing transcripts
 * only parse newly appended bytes.
 *
 * Produces:
 *   1. O(buckets) rolling-window totals split strictly by model id & family
 *      (`cycle`, `today`, and `habitDays` windows) with exact USD equivalent.
 *   2. Exact per-conversation cumulative totals for Row 1 ACP session stats
 *      (fixing the upstream `dsh-acp-adapter` clamp that showed `99.99%` cache hit).
 */

import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  classifyModelFamily,
  computeTokenUsd,
  modelShortLabel,
  normalizeAcpModelId,
  type AcpModelFamily,
  type AcpQuotaFamily,
} from './pricing.ts'

export const AGY_TIMEZONE = 'Asia/Shanghai'
const SLOT_SECONDS = 600
const RETENTION_SECONDS = 32 * 86_400

/** `[calls, uncachedInput, cacheRead, output]`. */
export type RawCounter = [number, number, number, number]

export interface TokenTotals {
  calls: number
  uncached: number
  cacheRead: number
  output: number
  totalInput: number
  cacheHitPct: number
}

export interface ModelBreakdownRow extends TokenTotals {
  modelId: string
  label: string
  family: AcpModelFamily
  usd: number
}

export interface ConversationStats extends TokenTotals {
  acpSessionId: string
  lastModel: string | null
  lastFamily: AcpModelFamily
  updatedAt: number | null
  usd: number
  perModel: ModelBreakdownRow[]
}

interface FileState {
  convId: string
  size: number
  mtimeMs: number
  offset: number
  carry: Buffer
  lastModel: string | null
  lastFamily: AcpModelFamily
  lastTimestampMs: number | null
  /** Own per-file contribution so we can cleanly reset on file truncation/rewrite. */
  slots: Map<string, RawCounter>
  daily: Map<string, RawCounter>
  byModel: Map<string, RawCounter>
}

interface AggregateMaps {
  /** `${slot600}:${modelId}` -> RawCounter */
  slots: Map<string, RawCounter>
  /** `${YYYY-MM-DD}:${modelId}` -> RawCounter */
  daily: Map<string, RawCounter>
}

function emptyCounter(): RawCounter {
  return [0, 0, 0, 0]
}

function addCounter(target: RawCounter, calls: number, uncached: number, cacheRead: number, output: number): void {
  target[0] += calls
  target[1] += uncached
  target[2] += cacheRead
  target[3] += output
}

function mergeCounter(map: Map<string, RawCounter>, key: string, delta: RawCounter, sign: 1 | -1 = 1): void {
  let target = map.get(key)
  if (!target) {
    if (sign < 0) return
    target = emptyCounter()
    map.set(key, target)
  }
  target[0] += sign * delta[0]
  target[1] += sign * delta[1]
  target[2] += sign * delta[2]
  target[3] += sign * delta[3]
  if (target[0] <= 0 && target[1] <= 0 && target[2] <= 0 && target[3] <= 0) {
    map.delete(key)
  }
}

export function toTokenTotals(counter: RawCounter): TokenTotals {
  const calls = Math.max(0, counter[0])
  const uncached = Math.max(0, counter[1])
  const cacheRead = Math.max(0, counter[2])
  const output = Math.max(0, counter[3])
  const totalInput = uncached + cacheRead
  const cacheHitPct = totalInput > 0 ? (cacheRead / totalInput) * 100 : 0
  return { calls, uncached, cacheRead, output, totalInput, cacheHitPct }
}

/** Format epoch ms as `YYYY-MM-DD` in target timezone. */
export function localDateKey(epochMs: number, timeZone: string = AGY_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs))
}

function defaultBrainRoots(): string[] {
  const home = homedir()
  return [
    join(home, '.gemini', 'antigravity-cli', 'brain'),
    join(home, '.gemini', 'antigravity', 'brain'),
  ]
}

export interface WindowAggregation {
  totals: TokenTotals
  usd: number
  perModel: ModelBreakdownRow[]
}

export class AcpTranscriptIndexer {
  private readonly brainRoots: readonly string[]
  private readonly timeZone: string
  private readonly files = new Map<string, FileState>()
  private readonly byConvId = new Map<string, FileState>()
  private readonly agg: AggregateMaps = { slots: new Map(), daily: new Map() }
  private lastScanAt: number | null = null
  private scanInFlight: Promise<void> | null = null
  private readonly minRefreshMs: number

  constructor(options: { brainRoots?: readonly string[]; timeZone?: string; minRefreshMs?: number } = {}) {
    this.brainRoots = options.brainRoots ?? defaultBrainRoots()
    this.timeZone = options.timeZone ?? AGY_TIMEZONE
    this.minRefreshMs = options.minRefreshMs ?? 5_000
  }

  get updatedAt(): number | null {
    return this.lastScanAt
  }

  /** Trigger an incremental refresh if stale; coalesces concurrent callers. */
  async refresh(force = false, nowMs: number = Date.now()): Promise<void> {
    if (!force && this.lastScanAt !== null && nowMs - this.lastScanAt < this.minRefreshMs) {
      return
    }
    if (this.scanInFlight) return this.scanInFlight
    this.scanInFlight = this.doRefresh(nowMs).finally(() => {
      this.scanInFlight = null
    })
    return this.scanInFlight
  }

  /** Trigger a background refresh without awaiting it. */
  scheduleRefresh(force = false, nowMs: number = Date.now()): void {
    void this.refresh(force, nowMs).catch(() => {})
  }

  private async doRefresh(nowMs: number): Promise<void> {
    const cutoffMtimeMs = (nowMs / 1000 - RETENTION_SECONDS) * 1000
    const seenPaths = new Set<string>()

    for (const root of this.brainRoots) {
      let entries
      try {
        entries = await readdir(root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const convId = entry.name
        const filePath = join(root, convId, '.system_generated', 'logs', 'transcript.jsonl')
        let info
        try {
          info = await stat(filePath)
        } catch {
          continue
        }
        seenPaths.add(filePath)
        const existing = this.files.get(filePath)
        if (!existing && info.mtimeMs < cutoffMtimeMs) {
          // Track skipped ancient file so we don't ignore it if it wakes up later; skip reading bytes for now.
          continue
        }
        if (existing && existing.size === info.size && existing.mtimeMs === info.mtimeMs) {
          continue
        }
        await this.ingestFile(filePath, convId, info.size, info.mtimeMs, cutoffMtimeMs)
      }
    }

    // Remove deleted files cleanly from aggregates.
    for (const [filePath, state] of this.files) {
      if (seenPaths.has(filePath)) continue
      this.subtractFile(state)
      this.files.delete(filePath)
      if (this.byConvId.get(state.convId) === state) {
        this.byConvId.delete(state.convId)
      }
    }

    this.lastScanAt = nowMs
  }

  private subtractFile(state: FileState): void {
    for (const [key, counter] of state.slots) {
      mergeCounter(this.agg.slots, key, counter, -1)
    }
    for (const [key, counter] of state.daily) {
      mergeCounter(this.agg.daily, key, counter, -1)
    }
  }

  private async ingestFile(
    filePath: string,
    convId: string,
    size: number,
    mtimeMs: number,
    cutoffMtimeMs: number,
  ): Promise<void> {
    let state = this.files.get(filePath)
    if (!state) {
      state = {
        convId,
        size: 0,
        mtimeMs: 0,
        offset: 0,
        carry: Buffer.alloc(0),
        lastModel: null,
        lastFamily: 'unknown',
        lastTimestampMs: null,
        slots: new Map(),
        daily: new Map(),
        byModel: new Map(),
      }
      this.files.set(filePath, state)
      this.byConvId.set(convId, state)
    } else if (size < state.offset) {
      // File was truncated or rotated — rebuild its contribution cleanly.
      this.subtractFile(state)
      state.offset = 0
      state.carry = Buffer.alloc(0)
      state.lastModel = null
      state.lastFamily = 'unknown'
      state.lastTimestampMs = null
      state.slots.clear()
      state.daily.clear()
      state.byModel.clear()
    }

    const bytesToRead = size - state.offset
    if (bytesToRead <= 0) {
      state.size = size
      state.mtimeMs = mtimeMs
      return
    }

    const handle = await open(filePath, 'r')
    try {
      const CHUNK = 256 * 1024
      let pos = state.offset
      const minBucketEpochSec = cutoffMtimeMs / 1000
      while (pos < size) {
        const len = Math.min(CHUNK, size - pos)
        const buf = Buffer.allocUnsafe(len)
        const { bytesRead } = await handle.read(buf, 0, len, pos)
        if (bytesRead <= 0) break
        pos += bytesRead
        const combined = state.carry.length > 0
          ? Buffer.concat([state.carry, buf.subarray(0, bytesRead)])
          : buf.subarray(0, bytesRead)

        let lineStart = 0
        for (let i = 0; i < combined.length; i += 1) {
          if (combined[i] === 0x0a) {
            const line = combined.subarray(lineStart, i).toString('utf8')
            lineStart = i + 1
            this.processLine(state, line, minBucketEpochSec)
          }
        }
        state.carry = lineStart < combined.length
          ? Buffer.from(combined.subarray(lineStart))
          : Buffer.alloc(0)
      }
      state.offset = pos
      state.size = size
      state.mtimeMs = mtimeMs
    } finally {
      await handle.close()
    }
  }

  private processLine(state: FileState, rawLine: string, minBucketEpochSec: number): void {
    const line = rawLine.trim()
    if (!line || !line.includes('input_tokens')) return
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(line) as unknown
      if (!raw || typeof raw !== 'object') return
      parsed = raw as Record<string, unknown>
    } catch {
      return
    }

    const type = parsed.type
    if (type !== 'PLANNER_RESPONSE' && type !== 'CHECKPOINT') return

    const uncached = typeof parsed.input_tokens === 'number' && Number.isFinite(parsed.input_tokens) ? Math.max(0, parsed.input_tokens) : 0
    const cacheRead = typeof parsed.cache_read_tokens === 'number' && Number.isFinite(parsed.cache_read_tokens) ? Math.max(0, parsed.cache_read_tokens) : 0
    const output = typeof parsed.output_tokens === 'number' && Number.isFinite(parsed.output_tokens) ? Math.max(0, parsed.output_tokens) : 0
    if (uncached === 0 && cacheRead === 0 && output === 0) return

    const modelField = typeof parsed.model === 'string' && parsed.model.trim().length > 0
      ? parsed.model.trim()
      : null
    let modelId: string
    let family: AcpModelFamily
    if (modelField !== null) {
      modelId = normalizeAcpModelId(modelField)
      family = classifyModelFamily(modelId)
      if (family !== 'unknown') {
        state.lastModel = modelId
        state.lastFamily = family
      }
    } else if (type === 'CHECKPOINT' && state.lastModel !== null) {
      modelId = state.lastModel
      family = state.lastFamily
    } else if (state.lastModel !== null) {
      modelId = state.lastModel
      family = state.lastFamily
    } else {
      modelId = 'unknown'
      family = 'unknown'
    }

    const ts = typeof parsed.created_at === 'string' ? Date.parse(parsed.created_at) : NaN
    if (Number.isFinite(ts) && (state.lastTimestampMs === null || ts > state.lastTimestampMs)) {
      state.lastTimestampMs = ts
    }

    // Always track per-conversation totals (even for older transcripts).
    const convCounter = state.byModel.get(modelId) ?? emptyCounter()
    addCounter(convCounter, 1, uncached, cacheRead, output)
    state.byModel.set(modelId, convCounter)

    if (!Number.isFinite(ts)) return
    const epochSec = ts / 1000
    if (epochSec < minBucketEpochSec) return

    const slot = Math.floor(epochSec / SLOT_SECONDS)
    const slotKey = `${slot}:${modelId}`
    const slotDelta: RawCounter = [1, uncached, cacheRead, output]
    mergeCounter(state.slots, slotKey, slotDelta, 1)
    mergeCounter(this.agg.slots, slotKey, slotDelta, 1)

    const dayKey = `${localDateKey(ts, this.timeZone)}:${modelId}`
    mergeCounter(state.daily, dayKey, slotDelta, 1)
    mergeCounter(this.agg.daily, dayKey, slotDelta, 1)
  }

  /** Aggregate a specific family (or `'all'`) from `startEpochSec` onward using 10-min slots. */
  querySince(startEpochSec: number, family: AcpQuotaFamily | 'all', nowMs: number = Date.now()): WindowAggregation {
    const startSlot = Math.floor(startEpochSec / SLOT_SECONDS)
    const perModelMap = new Map<string, RawCounter>()
    const grand = emptyCounter()

    for (const [key, counter] of this.agg.slots) {
      const sep = key.indexOf(':')
      if (sep < 0) continue
      const slot = Number(key.slice(0, sep))
      if (!Number.isFinite(slot) || slot < startSlot) continue
      const modelId = key.slice(sep + 1)
      if (family !== 'all' && classifyModelFamily(modelId) !== family) continue
      addCounter(grand, counter[0], counter[1], counter[2], counter[3])
      const target = perModelMap.get(modelId) ?? emptyCounter()
      addCounter(target, counter[0], counter[1], counter[2], counter[3])
      perModelMap.set(modelId, target)
    }

    return buildWindowAggregation(grand, perModelMap, nowMs)
  }

  /** Aggregate a single local date (`YYYY-MM-DD`) for one family or `'all'`. */
  queryDate(dateKey: string, family: AcpQuotaFamily | 'all' | 'unknown', nowMs: number = Date.now()): WindowAggregation {
    const prefix = `${dateKey}:`
    const perModelMap = new Map<string, RawCounter>()
    const grand = emptyCounter()

    for (const [key, counter] of this.agg.daily) {
      if (!key.startsWith(prefix)) continue
      const modelId = key.slice(prefix.length)
      const mf = classifyModelFamily(modelId)
      if (family !== 'all' && mf !== family) continue
      addCounter(grand, counter[0], counter[1], counter[2], counter[3])
      const target = perModelMap.get(modelId) ?? emptyCounter()
      addCounter(target, counter[0], counter[1], counter[2], counter[3])
      perModelMap.set(modelId, target)
    }

    return buildWindowAggregation(grand, perModelMap, nowMs)
  }

  /**
   * Look up exact cumulative stats for a single Antigravity conversation id.
   * Ensures that specific transcript is loaded even if it predates the rolling window.
   */
  async getConversationStats(acpSessionId: string, nowMs: number = Date.now()): Promise<ConversationStats | null> {
    if (!acpSessionId || acpSessionId.includes('/') || acpSessionId.includes('..')) return null
    let state = this.byConvId.get(acpSessionId)

    for (const root of this.brainRoots) {
      const filePath = join(root, acpSessionId, '.system_generated', 'logs', 'transcript.jsonl')
      let info
      try {
        info = await stat(filePath)
      } catch {
        continue
      }
      if (!state || state.size !== info.size || state.mtimeMs !== info.mtimeMs) {
        const cutoffMtimeMs = (nowMs / 1000 - RETENTION_SECONDS) * 1000
        await this.ingestFile(filePath, acpSessionId, info.size, info.mtimeMs, cutoffMtimeMs)
        state = this.byConvId.get(acpSessionId)
      }
      break
    }

    if (!state) return null
    const grand = emptyCounter()
    for (const counter of state.byModel.values()) {
      addCounter(grand, counter[0], counter[1], counter[2], counter[3])
    }
    const agg = buildWindowAggregation(grand, state.byModel, nowMs)
    return {
      acpSessionId,
      ...agg.totals,
      lastModel: state.lastModel,
      lastFamily: state.lastFamily,
      updatedAt: state.lastTimestampMs,
      usd: agg.usd,
      perModel: agg.perModel,
    }
  }
}

function buildWindowAggregation(
  grand: RawCounter,
  perModelMap: Map<string, RawCounter>,
  nowMs: number,
): WindowAggregation {
  const perModel: ModelBreakdownRow[] = []
  let usd = 0
  for (const [modelId, counter] of perModelMap) {
    const totals = toTokenTotals(counter)
    const modelUsd = computeTokenUsd(modelId, totals.uncached, totals.cacheRead, totals.output, 0, nowMs)
    usd += modelUsd
    perModel.push({
      modelId,
      label: modelShortLabel(modelId),
      family: classifyModelFamily(modelId),
      ...totals,
      usd: modelUsd,
    })
  }
  perModel.sort((a, b) => b.usd - a.usd || b.totalInput - a.totalInput)
  return {
    totals: toTokenTotals(grand),
    usd,
    perModel,
  }
}
