/**
 * The status bar composer-dock entry (`activity` at lower priority).
 *
 * Key guarantees:
 * - Row 1 reads exact transcript stats (`cacheHit`, `tokens`, `cost`, `model`)
 *   when bound to an ACP session.
 * - Row 2 renders `AcpQuotaBar` (dual progress bars, click-open popover).
 * - Never wraps Row 1 or Row 2 in non-portal `<Tooltip>` (eliminates hover
 *   reflow/flicker); truncated single-line tooltip explicitly sets `portal`.
 */

import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { JobView } from '@deepseek-ai/dsh-jobs/view'
import type { IJobs } from '@deepseek-ai/dsh-api-job-controller/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  acpFamilyForModel,
  isAcpAntigravityProvider,
  useAcpQuota,
  useAcpSessionStats,
} from './acp-client.ts'
import { AcpQuotaBar } from './AcpQuotaBar.tsx'
import { BarBoundary } from './BarBoundary.tsx'
import { useStatusBarConfig } from './config.ts'
import { ContextRing } from './ContextRing.tsx'
import { Tooltip } from './host.ts'
import { noteCurrentModel } from './live-model.ts'
import type { LiveRateSource } from './live-rate.ts'
import { NS } from './locales.ts'
import { buildSegments, deriveWindowStats, lastModel, type SegmentView } from './segments.ts'
import './projections.ts'

export interface StatusBarInjected {
  hooks: {
    jobs: IJobs['state']
    liveRate: LiveRateSource
  }
  watchRows: (sessionId: SessionId) => () => void
  watchLiveRate: (sessionId: SessionId) => () => void
  releaseDock: () => void
}

export type StatusBarDockEntryProps =
  PropsRuntime<'conversation.composer.dock'> & PropsLocale<typeof NS> & InjectFace<StatusBarInjected>

const STATUS_DOT: Record<'running' | 'idle' | 'error', string> = {
  running: '#e8b339',
  idle: '#5b8def',
  error: '#e5484d',
}

function StatusDot({ state }: { state: 'running' | 'idle' | 'error' }) {
  return (
    <span
      className="dsb-dot"
      style={{ backgroundColor: STATUS_DOT[state] }}
      aria-hidden
    />
  )
}

function useThrottled<T>(value: T, intervalMs: number): T {
  const [display, setDisplay] = useState(value)
  const latest = useRef(value)
  latest.current = value
  const lastAt = useRef(0)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (latest.current === display) return
    const now = Date.now()
    const since = now - lastAt.current
    if (since >= intervalMs) {
      lastAt.current = now
      setDisplay(latest.current)
      return
    }
    if (timer.current !== undefined) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      lastAt.current = Date.now()
      setDisplay(latest.current)
    }, intervalMs - since)
  })

  useEffect(() => () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current)
  }, [])

  return display
}

function Segment({ view }: { view: SegmentView }) {
  return (
    <span className="dsb-seg">
      {view.state !== undefined && <StatusDot state={view.state} />}
      {view.text}
    </span>
  )
}

export const StatusBarDockEntry = memo(function StatusBarDockEntry(props: StatusBarDockEntryProps) {
  const config = useStatusBarConfig()
  const {
    useChat, useInput, useJobs, useLiveRate, useProjection, useSession, useSessions,
    sessionId, t, watchLiveRate, watchRows,
  } = props

  const projected = useProjection('sessionStats')
  const usage = useProjection('tokenUsage')
  const pressure = useProjection('contextPressure')
  const breakdown = useProjection('contextBreakdown')
  const liveRate = useThrottled(useLiveRate(view => view.tokensPerSecond), 500)
  useEffect(() => watchLiveRate(sessionId), [sessionId, watchLiveRate])
  const sessionModelValue = useProjection('sessionModel')
  const sessionModel = sessionModelValue !== undefined && sessionModelValue.model !== null
    ? { provider: sessionModelValue.provider ?? 'unknown', model: sessionModelValue.model }
    : undefined
  const sessionUsage = useProjection('sessionUsage')
  const session = {
    running: useSession(state => state.running),
    lastAgentError: useSession(state => state.lastAgentError),
  }
  const chat = useChat(state => state.legacy)
  const queueLength = useInput(state => state.queue.length)
  const jobs: readonly JobView[] | undefined = useJobs(state => state.rows[sessionId])
  const summary: SessionSummary | undefined = useSessions(state => state.byId[sessionId])

  useEffect(() => watchRows(sessionId), [sessionId, watchRows])

  const resolvedModel = lastModel(chat, sessionModel)
  const currentModelName = resolvedModel?.model
  useEffect(() => { noteCurrentModel(currentModelName) }, [currentModelName])

  const stats = projected ?? deriveWindowStats(chat)
  const activeRun = session.running || chat.partial !== null || chat.runningCalls.length > 0
  const barActive = config.enabled && !config.native
  const activityKey = `${stats.turns}:${stats.steps}:${resolvedModel?.provider ?? ''}:${resolvedModel?.model ?? ''}`
  const acpSession = useAcpSessionStats(sessionId, barActive, activeRun, activityKey)

  const isAgySession = barActive
    && config.agyQuota
    && (acpSession?.bound === true || isAcpAntigravityProvider(resolvedModel?.provider))
  const { data: acpQuota, refresh: refreshQuota } = useAcpQuota(isAgySession, config.acpBar)

  const [now, setNow] = useState(() => Date.now())
  const wantsClock = barActive && (config.segments.includes('sessionTime') || isAgySession)
  useEffect(() => {
    if (!wantsClock) return
    const ms = config.segments.includes('sessionTime') && session.running ? 1_000 : 30_000
    const timer = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(timer)
  }, [wantsClock, config.segments, session.running])

  const lineRef = useRef<HTMLDivElement | null>(null)
  const [truncated, setTruncated] = useState(false)

  const views = (barActive
    ? buildSegments(
      { chat, session, queueLength, stats, usage, liveRate, sessionModel, sessionUsage, acpSession, jobs, summary, now },
      config,
      t,
    )
    : []).filter(view => view.id !== 'context')
  const line = views.map(view => view.text).join(' | ')

  const activeFamily = acpSession?.stats?.lastFamily === '3p'
    ? '3p'
    : acpSession?.stats?.lastFamily === 'gemini'
      ? 'gemini'
      : acpFamilyForModel(acpSession?.selectedModel ?? acpSession?.selectedModelLabel ?? resolvedModel?.model)

  const contextUsed = pressure?.projectedTokens ?? pressure?.pressureTokens
  const hasRing = barActive
    && config.segments.includes('context')
    && contextUsed !== undefined
    && pressure?.contextWindow !== undefined

  useLayoutEffect(() => {
    const el = lineRef.current
    if (el === null) return
    const measure = () => { setTruncated(el.scrollWidth > el.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [line, config.wrap, config.enabled, config.native, hasRing])

  if (!barActive || (views.length === 0 && !hasRing && !isAgySession)) return null

  const agyRow = isAgySession ? (
    <AcpQuotaBar
      quota={acpQuota}
      activeFamily={activeFamily}
      config={config.acpBar}
      now={now}
      t={t}
      onRefresh={refreshQuota}
    />
  ) : null

  if (config.wrap) {
    const mainLine = views.length > 0 && (
      <div ref={lineRef} className="dsb-line">
        {views.map((view, i) => (
          <Fragment key={view.id}>
            <Segment view={view} />
            {i < views.length - 1 && <span className="dsb-sep" aria-hidden>|</span>}
          </Fragment>
        ))}
      </div>
    )
    return (
      <div
        className="dsb-bar dsb-wrap"
        data-composer-stat="activity"
        data-dsb-context={hasRing ? 'true' : undefined}
      >
        {agyRow ? (
          <div className="dsb-col">
            {mainLine}
            {agyRow}
          </div>
        ) : mainLine}
        {hasRing && <ContextRing pressure={pressure} breakdown={breakdown} t={t} />}
      </div>
    )
  }

  const singleLine = views.length > 0 && (
    <Tooltip label={line} side="top" delayMs={500} disabled={!truncated} portal>
      <div ref={lineRef} className="dsb-line">
        {views.map((view, i) => (
          <Fragment key={view.id}>
            {i > 0 && <span className="dsb-sep" aria-hidden>|</span>}
            <Segment view={view} />
          </Fragment>
        ))}
      </div>
    </Tooltip>
  )
  return (
    <div
      className="dsb-bar"
      data-composer-stat="activity"
      data-dsb-context={hasRing ? 'true' : undefined}
    >
      {agyRow ? (
        <div className="dsb-col">
          {singleLine}
          {agyRow}
        </div>
      ) : singleLine}
      {hasRing && <ContextRing pressure={pressure} breakdown={breakdown} t={t} />}
    </div>
  )
})

export function StatusBarDockEntryBoundary(props: StatusBarDockEntryProps) {
  return (
    <BarBoundary onFailure={props.releaseDock}>
      <StatusBarDockEntry {...props} />
    </BarBoundary>
  )
}
