/**
 * Segment computation: folds session projections, live stream rate, and (on
 * ACP sessions) exact sidecar/transcript telemetry into display views.
 */

import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { LegacyConversationSlice } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { JobView } from '@deepseek-ai/dsh-jobs/view'
import type { SessionStatsProjection } from '@deepseek-ai/dsh-session-stats/client'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { fmtUsd, type AcpSessionPayload } from './acp-client.ts'
import { modelConfigFor, type CostPrices, type StatusBarConfig, type SegmentId } from './config.ts'
import { formatCost, formatDuration, formatTokens, formatTokensPerSecond } from './format.ts'
import type { NS } from './locales.ts'
import type { HolidayCalendar, HolidayOverride } from './pricing-types.ts'
import { currentCalendars } from './holidays.ts'
import {
  holidayIndex,
  resolveBilling,
  type BillingReason,
  type DayFacts,
  type HolidayIndex,
} from './timezone.ts'
import {
  costBreakdown,
  stepCost,
  stepModel,
  type PricingContext,
  type SessionUsageClientState,
} from './session-usage-cost.ts'

export type StatusState = 'running' | 'idle' | 'error'

export interface SegmentView {
  id: SegmentId
  state?: StatusState
  text: string
}

export interface ModelIdentity {
  provider: string
  model: string
}

export interface SegmentSource {
  chat: LegacyConversationSlice
  session: { running: boolean; lastAgentError: string | null }
  queueLength: number
  stats: SessionStatsProjection | null
  usage: TokenUsageProjection | undefined
  liveRate: number | undefined
  sessionModel: ModelIdentity | undefined
  sessionUsage: SessionUsageClientState | undefined
  acpSession: AcpSessionPayload | null
  jobs: readonly JobView[] | undefined
  summary: SessionSummary | undefined
  now: number
}

type T = TranslateNS<typeof NS>

export function deriveWindowStats(chat: LegacyConversationSlice): SessionStatsProjection {
  let turns = 0
  let steps = 0
  let llmMs = 0
  let toolMs = 0
  let ttftMs = 0
  let ttftSteps = 0
  let decodeMs = 0
  let decodeTokens = 0
  const seenTurns = new Set<number>()
  for (const node of chat.nodes) {
    if (node.kind === 'tool-result') {
      if (node.callTime !== null) toolMs += Math.max(0, node.time - node.callTime)
      continue
    }
    if (node.kind !== 'assistant') continue
    seenTurns.add(node.turn)
    steps += 1
    const timing = node.timing
    if (timing !== undefined && timing.stepStartTime !== null) {
      llmMs += Math.max(0, timing.completedTime - timing.stepStartTime)
    }
    if (timing?.firstTokenTime !== null && timing?.firstTokenTime !== undefined && timing.stepStartTime !== null) {
      ttftMs += Math.max(0, timing.firstTokenTime - timing.stepStartTime)
      ttftSteps += 1
    }
    if (timing !== undefined && node.usage !== undefined) {
      const output = (node.usage as { outputTokens?: number }).outputTokens
      if (timing.completedTime !== null && output !== undefined && output > 0) {
        const start = timing.firstTokenTime ?? timing.stepStartTime
        if (start !== null) {
          decodeMs += Math.max(0, timing.completedTime - start)
          decodeTokens += output
        }
      }
    }
  }
  turns = seenTurns.size
  return { turns, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens }
}

export function billedInputTokens(usage: TokenUsageProjection): number {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

export function lastModel(
  chat: LegacyConversationSlice,
  sessionModel: ModelIdentity | undefined,
): ModelIdentity | null {
  if (sessionModel !== undefined && sessionModel.model !== null) return sessionModel
  for (let i = chat.nodes.length - 1; i >= 0; i -= 1) {
    const node = chat.nodes[i]
    if (node?.kind === 'assistant' && node.providerMetadata !== undefined) return node.providerMetadata
  }
  return null
}

export function errorCount(chat: LegacyConversationSlice): number {
  let count = 0
  for (const node of chat.nodes) {
    if (node.kind === 'model-retry' || node.kind === 'turn-error' || node.kind === 'turn-max-tokens') count += 1
  }
  return count
}

export function liveJobCount(jobs: readonly JobView[] | undefined): number {
  if (jobs === undefined) return 0
  let count = 0
  for (const job of jobs) {
    if (job.status === 'running' || job.status === 'stopping') count += 1
  }
  return count
}

export function agentRunMs(chat: LegacyConversationSlice, now: number): number | null {
  let total = 0
  let seen = false
  for (const timing of chat.turnTimings.values()) {
    seen = true
    total += Math.max(0, (timing.endTime ?? now) - timing.startTime)
  }
  return seen ? total : null
}

export function buildSegments(source: SegmentSource, config: StatusBarConfig, t: T): SegmentView[] {
  const views: SegmentView[] = []
  for (const id of config.segments) {
    const view = segmentView(id, source, config, t)
    if (view !== null) views.push(view)
  }
  return views
}

export function effectivePrices(
  model: ModelIdentity | null,
  cost: CostPrices,
  now: number,
  dayRules = true,
  calendars: readonly HolidayCalendar[] = [],
  overrides: readonly HolidayOverride[] = [],
  index?: HolidayIndex,
): {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  source: 'flat' | 'peak' | 'offpeak'
  reason: BillingReason | null
  day: DayFacts
} | null {
  const config = modelConfigFor(cost, model?.model)
  if (config === undefined) return null
  const lookup = index ?? holidayIndex(calendars, overrides)
  const billing = resolveBilling(config, lookup, now, dayRules)
  if (billing.tier === 'flat') {
    return {
      input: config.input,
      output: config.output,
      cacheRead: config.cacheRead,
      cacheWrite: config.cacheWrite,
      source: 'flat',
      reason: null,
      day: billing.day,
    }
  }
  const peak = billing.tier === 'peak'
  return {
    input: peak ? config.peakInput : config.offpeakInput,
    output: peak ? config.peakOutput : config.offpeakOutput,
    cacheRead: peak ? config.peakCacheRead : config.offpeakCacheRead,
    cacheWrite: config.cacheWrite,
    source: peak ? 'peak' : 'offpeak',
    reason: billing.reason,
    day: billing.day,
  }
}

export function costOfUsage(
  usage: { uncachedInputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number },
  prices: { input: number; cacheRead: number; cacheWrite: number; output: number },
): number {
  return (
    usage.uncachedInputTokens * prices.input
    + usage.cacheReadTokens * prices.cacheRead
    + usage.cacheWriteTokens * prices.cacheWrite
    + usage.outputTokens * prices.output
  ) / 1_000_000
}

export interface UsageHistoryRow {
  seq: number
  time: number
  model: string | null
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  cost: number | null
}

export function usageHistory(
  chat: LegacyConversationSlice,
  state: SessionUsageClientState | undefined,
  cost: CostPrices,
  limit = 200,
  context?: PricingContext,
): UsageHistoryRow[] {
  const rows: UsageHistoryRow[] = []
  for (let i = chat.nodes.length - 1; i >= 0 && rows.length < limit; i -= 1) {
    const node = chat.nodes[i]
    if (node?.kind !== 'assistant' || node.usage === undefined) continue
    const usage = node.usage as { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens?: number } | null | undefined
    if (usage === null || typeof usage !== 'object') continue
    const input = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const cacheRead = usage.cacheReadTokens ?? 0
    const cacheWrite = usage.cacheWriteTokens ?? 0
    const output = usage.outputTokens ?? 0
    if (input <= 0 && output <= 0) continue
    const model = stepModel(state, node.seq, node.providerMetadata)
    const costRow = stepCost(state, node.seq, node.providerMetadata, {
      inputTokens: usage.inputTokens ?? 0,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: output,
    }, cost, context)
    rows.push({
      seq: node.seq,
      time: node.time,
      model: model?.model ?? null,
      input,
      cacheRead,
      cacheWrite,
      output,
      cost: costRow,
    })
  }
  return rows
}

function segmentView(
  id: SegmentId,
  source: SegmentSource,
  config: StatusBarConfig,
  t: T,
): SegmentView | null {
  const { chat, session, queueLength, stats, usage, liveRate, acpSession, jobs, summary, now } = source
  const running = session.running || chat.partial !== null || chat.runningCalls.length > 0
  const acpStats = acpSession?.bound && acpSession.stats && acpSession.stats.totalInput > 0
    ? acpSession.stats
    : null

  switch (id) {
    case 'status': {
      const failed = !running && session.lastAgentError !== null
      const state: StatusState = running ? 'running' : failed ? 'error' : 'idle'
      const text = running
        ? t('bar.status.running')
        : failed
          ? t('bar.status.error')
          : t('bar.status.idle')
      return { id, state, text }
    }
    case 'model': {
      const acpLabel = acpSession?.bound
        ? (acpSession.selectedModelLabel ?? acpSession.selectedModel ?? acpStats?.lastModel ?? null)
        : null
      if (acpLabel) return { id, text: acpLabel }
      const identity = lastModel(chat, source.sessionModel)
      return identity === null ? null : { id, text: identity.model }
    }
    case 'title': {
      const title = summary?.displayTitle
      if (!title) return null
      return { id, text: title.length > 24 ? `${title.slice(0, 24)}…` : title }
    }
    case 'workspace': {
      const cwd = summary?.cwd
      if (!cwd) return null
      const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
      return { id, text: base ?? cwd }
    }
    case 'counts': {
      if (stats === null || stats.steps <= 0) return null
      return { id, text: t('bar.counts', { turns: stats.turns, steps: stats.steps }) }
    }
    case 'durations': {
      if (stats === null) return null
      const parts: string[] = []
      if (stats.llmMs > 0) parts.push(t('bar.llm', { duration: formatDuration(stats.llmMs) }))
      if (stats.toolMs > 0) parts.push(t('bar.toolCall', { duration: formatDuration(stats.toolMs) }))
      return parts.length === 0 ? null : { id, text: parts.join(' · ') }
    }
    case 'speeds': {
      if (stats === null) return null
      const parts: string[] = []
      if (stats.ttftSteps > 0) {
        parts.push(t('bar.ttftAverage', { duration: formatDuration(stats.ttftMs / stats.ttftSteps) }))
      }
      if (stats.decodeMs > 0) {
        parts.push(t('bar.decodeSpeed', {
          throughput: formatTokensPerSecond(stats.decodeTokens / (stats.decodeMs / 1_000)),
        }))
      }
      return parts.length === 0 ? null : { id, text: parts.join(' · ') }
    }
    case 'cacheHit': {
      if (acpStats !== null) {
        const pct = Math.min(99.99, acpStats.cacheHitPct).toFixed(1)
        return { id, text: t('bar.cacheHit', { percent: pct }) }
      }
      if (usage === undefined) return null
      const denominator = billedInputTokens(usage)
      if (denominator <= 0) return null
      const percent = Math.min(99.99, usage.cacheReadTokens / denominator * 100).toFixed(2)
      return { id, text: t('bar.cacheHit', { percent }) }
    }
    case 'tokens': {
      if (acpStats !== null) {
        return {
          id,
          text: t('bar.tokens', {
            input: formatTokens(acpStats.totalInput),
            output: formatTokens(acpStats.output),
          }),
        }
      }
      if (usage === undefined) return null
      const input = billedInputTokens(usage)
      const output = usage.outputTokens
      if (input <= 0 && output <= 0) return null
      return { id, text: t('bar.tokens', { input: formatTokens(input), output: formatTokens(output) }) }
    }
    case 'tps': {
      const live = liveRate
      if (config.hideIdleTps && (!running || live === undefined || live <= 0)) {
        return null
      }
      const decode = stats !== null && stats.decodeMs > 0
        ? stats.decodeTokens / (stats.decodeMs / 1_000)
        : undefined
      const rate = live ?? decode
      if (rate === undefined) return null
      return { id, text: t('bar.tps', { throughput: formatTokensPerSecond(rate) }) }
    }
    case 'sessionTime': {
      const elapsed = agentRunMs(chat, now)
      return elapsed === null ? null : { id, text: t('bar.sessionTime', { duration: formatDuration(elapsed) }) }
    }
    case 'cost': {
      if (source.sessionUsage !== undefined && acpStats === null) {
        const breakdown = costBreakdown(source.sessionUsage, config.cost, now)
        if (breakdown !== null && breakdown.total > 0) {
          return { id, text: t('bar.cost', { cost: formatCost(breakdown.total, config.cost.currency) }) }
        }
        return null
      }
      if (acpStats !== null && acpStats.usd > 0) {
        return { id, text: t('bar.cost', { cost: fmtUsd(acpStats.usd) }) }
      }
      if (usage === undefined) return null
      const model = lastModel(chat, source.sessionModel)
      const prices = effectivePrices(model, config.cost, now, config.calendar.dayRules,
        currentCalendars(), config.calendar.overrides)
      if (prices === null) return null
      if (prices.input <= 0 && prices.cacheRead <= 0 && prices.cacheWrite <= 0 && prices.output <= 0) return null
      const total = costOfUsage(usage, prices)
      if (total <= 0) return null
      return { id, text: t('bar.cost', { cost: formatCost(total, config.cost.currency) }) }
    }
    case 'jobs': {
      const count = liveJobCount(jobs)
      return count <= 0 ? null : { id, text: t('bar.jobs', { count }) }
    }
    case 'queue': {
      const count = queueLength
      return count <= 0 ? null : { id, text: t('bar.queue', { count }) }
    }
    case 'errors': {
      const count = errorCount(chat)
      return count <= 0 ? null : { id, text: t('bar.errors', { count }) }
    }
    default: return null
  }
}
