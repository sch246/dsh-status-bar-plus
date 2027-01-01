/**
 * Row 2 ACP dual progress bar (Styles D/A/B/C) with numbers drawn directly
 * over the tracks. Clicking opens the anchored portal popover; zero hover
 * tooltips means zero layout reflow / flicker on mouseover.
 */

import { Fragment, memo, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import {
  applyTemplate,
  computeWeeklyDayGrid,
  fmtCompactTokens,
  fmtResetClock,
  fmtShortDuration,
  fmtUsd,
  quotaPaceTone,
  type AcpFamilyQuotaSnapshot,
  type AcpQuotaFamily,
  type AcpQuotaPayload,
} from './acp-client.ts'
import { AcpQuotaPopover } from './AcpQuotaPopover.tsx'
import type { AcpBarConfig, AcpBarItemId } from './config.ts'
import type { NS } from './locales.ts'

type T = TranslateNS<typeof NS>

export interface AcpQuotaBarProps {
  quota: AcpQuotaPayload | null
  activeFamily: AcpQuotaFamily
  config: AcpBarConfig
  now: number
  t: T
  interactive?: boolean | undefined
  onRefresh?: (() => void) | undefined
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

/** Build realistic sample snapshot solely for the Settings live preview. */
export function buildSampleAcpQuota(cfg: AcpBarConfig, now = Date.now()): AcpQuotaPayload {
  const poolUsd = cfg.geminiWeeklyUsd
  const usedFraction = 254 / 2333
  const elapsedMs = (4 * 24 + 9) * 3_600_000
  const remainingMs = SEVEN_DAYS_MS - elapsedMs
  const elapsedFraction = elapsedMs / SEVEN_DAYS_MS
  const refRate = 53.6 // $/1B ref tokens (example Neon ~90.9% cache)
  const fullPoolRefTokens = (poolUsd / refRate) * 1e9
  const remainingRefTokens = fullPoolRefTokens * (1 - usedFraction)
  const gemini: AcpFamilyQuotaSnapshot = {
    family: 'gemini',
    label: 'Gemini',
    weekly: {
      id: 'sample-wk',
      usedFraction,
      remainingFraction: 1 - usedFraction,
      resetTime: new Date(now + remainingMs).toISOString(),
      resetInSeconds: Math.round(remainingMs / 1000),
      cycleStartTime: new Date(now - elapsedMs).toISOString(),
      elapsedMs,
      remainingMs,
      elapsedFraction,
      paceRatio: usedFraction / elapsedFraction,
      poolUsd,
      usedUsd: poolUsd * usedFraction,
      remainingUsd: poolUsd * (1 - usedFraction),
    },
    fiveHour: {
      id: 'sample-5h',
      usedFraction: 0.02,
      remainingFraction: 0.98,
      resetTime: new Date(now + 2 * 3_600_000).toISOString(),
      resetInSeconds: 7200,
      remainingMs: 2 * 3_600_000,
    },
    habit: {
      habitDays: cfg.habitDays,
      sampleCalls: 420,
      sampleInput: 476_000_000,
      cacheHitRate: 0.909,
      outputToInputRatio: 0.011,
      usdPer1BRef: refRate,
      fullPoolRefTokens,
      remainingRefTokens,
      refModelId: 'gemini-4-neon',
      refModelLabel: 'Neon',
      isFallback: false,
    },
    cycleLocal: {
      calls: 420,
      uncached: 43_300_000,
      cacheRead: 432_700_000,
      output: 5_200_000,
      totalInput: 476_000_000,
      cacheHitPct: 90.9,
      localUsd: 254,
      cloudDeductedUsd: poolUsd * usedFraction,
      otherDevicesUsd: 0,
      perModel: [],
      midCycleReset: null,
    },
    todayLocal: {
      calls: 48,
      uncached: 2_700_000,
      cacheRead: 27_000_000,
      output: 318_000,
      totalInput: 29_700_000,
      cacheHitPct: 90.9,
      localUsd: 16.9,
    },
    empiricalPoolUsd: null,
  }
  const thirdParty: AcpFamilyQuotaSnapshot = {
    ...gemini,
    family: '3p',
    label: '3p / Opus',
    weekly: {
      ...gemini.weekly!,
      poolUsd: cfg.thirdPartyWeeklyUsd,
      usedUsd: cfg.thirdPartyWeeklyUsd * 0.25,
      remainingUsd: cfg.thirdPartyWeeklyUsd * 0.75,
      usedFraction: 0.25,
      remainingFraction: 0.75,
      paceRatio: 0.25 / elapsedFraction,
    },
  }
  return {
    provider: 'sample',
    status: 'ready',
    refreshing: false,
    error: null,
    quotaUpdatedAt: now,
    transcriptUpdatedAt: now,
    todayDate: '2026-12-27',
    timezone: 'Asia/Shanghai',
    habitDays: cfg.habitDays,
    families: { gemini, '3p': thirdParty },
    todayAll: gemini.todayLocal,
    todayUnknown: {
      calls: 0, uncached: 0, cacheRead: 0, output: 0, totalInput: 0, cacheHitPct: 0, localUsd: 0,
    },
  }
}

function clampPct(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0
  return Math.max(0, Math.min(100, fraction * 100))
}

function formatQuotaPct(fraction: number): string {
  const pct = clampPct(fraction)
  return pct >= 10 || pct === 0 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`
}

function buildQuotaBarContent(
  fam: AcpFamilyQuotaSnapshot,
  cfg: AcpBarConfig,
  t: T,
  now: number,
  timezone: string,
): {
  left: React.ReactNode
  right: React.ReactNode
  fillPct: number
  pacePct: number
  dayTicks: number[]
  todayPct: number | null
  tone: 'ok' | 'warn' | 'low'
} | null {
  const weekly = fam.weekly
  if (!weekly) return null
  const dirUsed = cfg.direction === 'used'
  const fillPct = clampPct(dirUsed ? weekly.usedFraction : weekly.remainingFraction)
  const pacePct = clampPct(dirUsed ? weekly.elapsedFraction : 1 - weekly.elapsedFraction)
  const dayGrid = computeWeeklyDayGrid(weekly, now, timezone)
  const dayTicks = dayGrid
    ? dayGrid.dayTicks
        .filter(f => Math.abs(f - dayGrid.todayEndFraction) >= 0.005)
        .map(f => clampPct(dirUsed ? f : 1 - f))
    : []
  const todayPct = dayGrid
    ? clampPct(dirUsed ? dayGrid.todayEndFraction : 1 - dayGrid.todayEndFraction)
    : null
  const tone = quotaPaceTone(weekly, now, timezone)
  const cycleInput = fam.cycleLocal?.totalInput ?? 0
  const usdUsedStr = fmtUsd(weekly.usedUsd)
  const usdCapStr = fmtUsd(weekly.poolUsd)
  const usdRemStr = fmtUsd(weekly.remainingUsd)
  const pctUsedStr = formatQuotaPct(weekly.usedFraction)
  const pctRemStr = formatQuotaPct(weekly.remainingFraction)
  const cycInStr = fmtCompactTokens(cycleInput)
  const fullCapStr = fmtCompactTokens(fam.habit.fullPoolRefTokens)
  const remCapStr = fmtCompactTokens(fam.habit.remainingRefTokens)
  const elapsedStr = fmtShortDuration(weekly.elapsedMs)
  const remainStr = fmtShortDuration(weekly.remainingMs)
  const resetAtStr = fmtResetClock(weekly.resetTime)

  const custom = cfg.customQuotaTemplate.trim()
  if (custom.length > 0) {
    const rendered = applyTemplate(custom, {
      usdUsed: usdUsedStr,
      usdCap: usdCapStr,
      usdRem: usdRemStr,
      pctUsed: pctUsedStr,
      pctRem: pctRemStr,
      cycIn: cycInStr,
      fullCap: fullCapStr,
      remCap: remCapStr,
      elapsed: elapsedStr,
      remain: remainStr,
      resetAt: resetAtStr,
    }).trim()
    return { left: rendered, right: null, fillPct, pacePct, dayTicks, todayPct, tone }
  }

  const left = (
    <>
      <span className="dsb-gbar-lbl">{t('acp.quotaLabel')}</span>
      {cfg.showUsd && (
        <span className="dsb-gbar-grp">
          <span className="dsb-gbar-strong">{dirUsed ? usdUsedStr : usdRemStr}</span>
          <span className="dsb-gbar-dim">/{usdCapStr}</span>
        </span>
      )}
      {cfg.showPct && (
        <span className="dsb-gbar-dim">{dirUsed ? pctUsedStr : pctRemStr}</span>
      )}
    </>
  )

  let right: React.ReactNode = null
  if (cfg.tokenCapMode === 'remaining') {
    right = (
      <>
        <span className="dsb-gbar-strong">{cycInStr}</span>
        <span className="dsb-gbar-dim">/{remCapStr}</span>
      </>
    )
  } else if (cfg.tokenCapMode === 'full') {
    right = (
      <>
        <span className="dsb-gbar-strong">{cycInStr}</span>
        <span className="dsb-gbar-dim">/{fullCapStr}</span>
      </>
    )
  } else if (cfg.tokenCapMode === 'used-only') {
    right = <span className="dsb-gbar-strong">{cycInStr}</span>
  }

  return {
    left,
    right,
    fillPct,
    pacePct,
    dayTicks,
    todayPct,
    tone,
  }
}

function buildTimeBarContent(
  fam: AcpFamilyQuotaSnapshot,
  cfg: AcpBarConfig,
  t: T,
  now: number,
): { left: React.ReactNode; right: React.ReactNode; center: boolean; fillPct: number } | null {
  const weekly = fam.weekly
  if (!weekly) return null
  const resetMs = weekly.resetTime ? Date.parse(weekly.resetTime) : Number.NaN
  const remainingMs = Number.isFinite(resetMs) ? Math.max(0, resetMs - now) : weekly.remainingMs
  const elapsedMs = Math.max(0, SEVEN_DAYS_MS - remainingMs)
  const fillPct = clampPct(elapsedMs / SEVEN_DAYS_MS)
  const elapsedStr = fmtShortDuration(elapsedMs)
  const remainStr = fmtShortDuration(remainingMs)
  const resetAtStr = fmtResetClock(weekly.resetTime)
  const label = t('acp.timeLabel')

  const custom = cfg.customTimeTemplate.trim()
  if (custom.length > 0) {
    const rendered = applyTemplate(custom, {
      elapsed: elapsedStr,
      remain: remainStr,
      resetAt: resetAtStr,
      pctUsed: formatQuotaPct(weekly.usedFraction),
      pctRem: formatQuotaPct(weekly.remainingFraction),
    }).trim()
    return { left: rendered, right: null, center: false, fillPct }
  }

  switch (cfg.timeFormat) {
    case 'split':
      return {
        left: (
          <>
            <span className="dsb-gbar-lbl">{label}</span>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
          </>
        ),
        right: <span className="dsb-gbar-dim">{remainStr}</span>,
        center: false,
        fillPct,
      }
    case 'slash':
      return {
        left: <span className="dsb-gbar-lbl">{label}</span>,
        right: (
          <>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
            <span className="dsb-gbar-dim"> / {remainStr}</span>
          </>
        ),
        center: false,
        fillPct,
      }
    case 'double-slash':
      return {
        left: <span className="dsb-gbar-lbl">{label}</span>,
        right: (
          <>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
            <span className="dsb-gbar-dim">//{remainStr}</span>
          </>
        ),
        center: false,
        fillPct,
      }
    case 'words':
      return {
        left: (
          <>
            <span className="dsb-gbar-lbl">{t('acp.elapsed')}</span>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
          </>
        ),
        right: (
          <>
            <span className="dsb-gbar-lbl">{t('acp.remaining')}</span>
            <span className="dsb-gbar-dim">{remainStr}</span>
          </>
        ),
        center: false,
        fillPct,
      }
    case 'reset-at':
      return {
        left: (
          <>
            <span className="dsb-gbar-lbl">{label}</span>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
          </>
        ),
        right: <span className="dsb-gbar-dim">{resetAtStr ? `@${resetAtStr}` : remainStr}</span>,
        center: false,
        fillPct,
      }
    default:
      return {
        left: (
          <>
            <span className="dsb-gbar-lbl">{label}</span>
            <span className="dsb-gbar-strong">{elapsedStr}</span>
          </>
        ),
        right: <span className="dsb-gbar-dim">{remainStr}</span>,
        center: false,
        fillPct,
      }
  }
}

export const AcpQuotaBar = memo(function AcpQuotaBar({
  quota,
  activeFamily,
  config,
  now,
  t,
  interactive = true,
  onRefresh,
}: AcpQuotaBarProps) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!interactive && open) setOpen(false)
  }, [interactive, open])

  const fam = quota?.families[activeFamily] ?? null
  const hasQuotaData = fam !== null && (fam.weekly !== null || fam.fiveHour !== null)

  if (quota === null || (quota.status === 'loading' && !hasQuotaData)) {
    return (
      <div className="dsb-acp-row dsb-acp-status" data-dsb-agy="true">
        <span>{t('agy.loading')}</span>
      </div>
    )
  }

  if (quota.status === 'idle' && !hasQuotaData) {
    return (
      <div className="dsb-acp-row dsb-acp-status" data-dsb-agy="true">
        <span>{t('acp.manualIdle')}</span>
        {onRefresh && (
          <button
            type="button"
            className="dsb-acp-retry"
            onClick={e => { e.stopPropagation(); onRefresh() }}
          >
            {t('acp.refresh')}
          </button>
        )}
      </div>
    )
  }

  if (quota.status === 'error' && !hasQuotaData) {
    return (
      <div className="dsb-acp-row dsb-acp-status dsb-acp-error" data-dsb-agy="true">
        <span>{t('agy.error')}</span>
        {onRefresh && (
          <button
            type="button"
            className="dsb-acp-retry"
            onClick={e => { e.stopPropagation(); onRefresh() }}
          >
            {t('acp.refresh')}
          </button>
        )}
      </div>
    )
  }

  if (fam === null) return null

  const renderItem = (id: AcpBarItemId) => {
    if (id === 'today') {
      const today = quota.todayAll
      if (today.totalInput <= 0 && fam.todayLocal.totalInput <= 0) return null
      const val = fmtCompactTokens(today.totalInput)
      return (
        <span key={id} className="dsb-acp-today">
          <span className="dsb-acp-k">today</span>
          <span className="dsb-acp-v">{val}</span>
          {config.todayShowCache && today.totalInput > 0 && (
            <span className="dsb-acp-cache">{today.cacheHitPct.toFixed(0)}%c</span>
          )}
        </span>
      )
    }

    if (id === 'fiveHour') {
      if (config.fiveHourMode === 'popover' || !fam.fiveHour) return null
      const remPct = Math.round(clampPct(fam.fiveHour.remainingFraction))
      const warn = remPct <= config.fiveHourWarnPct
      if (config.fiveHourMode === 'threshold' && !warn) return null
      const resetMs = fam.fiveHour.resetTime ? Date.parse(fam.fiveHour.resetTime) : Number.NaN
      const remMs = Number.isFinite(resetMs) ? Math.max(0, resetMs - now) : fam.fiveHour.remainingMs
      return (
        <span key={id} className={warn ? 'dsb-acp-5h warn' : 'dsb-acp-5h'}>
          <span className="dsb-acp-5h-k">5h</span>
          <span className="dsb-acp-5h-v">{remPct}%</span>
          {warn && config.fiveHourShowResetWhenWarn && remMs > 0 && (
            <span className="dsb-acp-5h-t">{fmtShortDuration(remMs)}</span>
          )}
        </span>
      )
    }

    if (id === 'quotaBar') {
      const bar = buildQuotaBarContent(fam, config, t, now, quota.timezone)
      if (!bar) return null
      const isSplit = config.style === 'split'
      const textNode = (
        <>
          <span className="dsb-gbar-left">{bar.left}</span>
          {bar.right && <span className="dsb-gbar-right">{bar.right}</span>}
        </>
      )
      return (
        <span
          key={id}
          className={`dsb-gbar dsb-gbar-quota tone-${bar.tone}`}
        >
          {config.style === 'hairline' && <span className="dsb-gbar-rail" aria-hidden />}
          <span className="dsb-gbar-fill" style={{ width: `${bar.fillPct.toFixed(2)}%` }} aria-hidden />
          {config.style === 'soft-pace' && (
            <>
              {bar.dayTicks.map((pct, idx) => (
                <span key={idx} className="dsb-day-tick" style={{ left: `${pct.toFixed(2)}%` }} aria-hidden />
              ))}
              <span className="dsb-pace-marker" style={{ left: `${bar.pacePct.toFixed(2)}%` }} aria-hidden />
              {bar.todayPct !== null && (
                <span
                  className={bar.todayPct >= 99.5 ? 'dsb-today-marker at-end' : 'dsb-today-marker'}
                  style={{ left: `${bar.todayPct.toFixed(2)}%` }}
                  aria-hidden
                />
              )}
            </>
          )}
          <span className={isSplit ? 'dsb-gbar-text dsb-gbar-base' : 'dsb-gbar-text'}>
            {textNode}
          </span>
          {isSplit && (
            <span
              className="dsb-gbar-text dsb-gbar-clip"
              style={{ clipPath: `inset(0 ${(100 - bar.fillPct).toFixed(2)}% 0 0)` }}
              aria-hidden
            >
              {textNode}
            </span>
          )}
        </span>
      )
    }

    if (id === 'timeBar') {
      const bar = buildTimeBarContent(fam, config, t, now)
      if (!bar) return null
      const isSplit = config.style === 'split'
      const textNode = (
        <>
          <span className="dsb-gbar-left">{bar.left}</span>
          {bar.right && <span className="dsb-gbar-right">{bar.right}</span>}
        </>
      )
      return (
        <span key={id} className="dsb-gbar dsb-gbar-time">
          {config.style === 'hairline' && <span className="dsb-gbar-rail" aria-hidden />}
          <span className="dsb-gbar-fill" style={{ width: `${bar.fillPct.toFixed(2)}%` }} aria-hidden />
          <span className={isSplit ? 'dsb-gbar-text dsb-gbar-base' : (bar.center ? 'dsb-gbar-text center' : 'dsb-gbar-text')}>
            {textNode}
          </span>
          {isSplit && (
            <span
              className="dsb-gbar-text dsb-gbar-clip"
              style={{ clipPath: `inset(0 ${(100 - bar.fillPct).toFixed(2)}% 0 0)` }}
              aria-hidden
            >
              {textNode}
            </span>
          )}
        </span>
      )
    }

    return null
  }

  const visibleItems: Array<{ id: AcpBarItemId; node: React.ReactNode }> = []
  for (const id of config.items) {
    const node = renderItem(id)
    if (node !== null) visibleItems.push({ id, node })
  }
  if (visibleItems.length === 0) return null

  const needsSepBefore = (prev: AcpBarItemId, cur: AcpBarItemId): boolean => {
    // Keep `today` and `fiveHour` side-by-side without a pipe (matches approved layout).
    if ((prev === 'today' && cur === 'fiveHour') || (prev === 'fiveHour' && cur === 'today')) {
      return false
    }
    return true
  }

  const body = visibleItems.map((entry, idx) => (
    <Fragment key={entry.id}>
      {idx > 0 && needsSepBefore(visibleItems[idx - 1]!.id, entry.id) && (
        <span className="dsb-acp-sep" aria-hidden>|</span>
      )}
      {entry.node}
    </Fragment>
  ))

  const rootClass = `dsb-acp-row dsb-acp-style-${config.style} dsb-acp-w-${config.width}`

  if (!interactive) {
    return (
      <div
        className={`${rootClass} dsb-acp-preview-bar`}
        data-dsb-agy="true"
        data-dsb-agy-quota={hasQuotaData ? 'true' : undefined}
      >
        {body}
      </div>
    )
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={rootClass}
        data-dsb-agy="true"
        data-dsb-agy-quota={hasQuotaData ? 'true' : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('acp.popoverTitle')}
        onClick={() => setOpen(v => !v)}
      >
        {body}
      </button>
      {open && (
        <AcpQuotaPopover
          open={open}
          anchorRef={anchorRef}
          quota={quota}
          activeFamily={activeFamily}
          now={now}
          t={t}
          onClose={() => setOpen(false)}
          onRefresh={onRefresh}
        />
      )}
    </>
  )
})
