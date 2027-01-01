/**
 * Anchored portal popover for ACP quota details (dual pools, 5h window,
 * family-group-resilient habit conversion, per-model breakdown, and mid-cycle
 * refill alerts). Opened by click only — never on hover.
 */

import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import {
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
import { useAnchoredPosition, useDismissOnOutsidePointer, type ElementRef } from './host.ts'
import type { NS } from './locales.ts'

type T = TranslateNS<typeof NS>

export interface AcpQuotaPopoverProps {
  open: boolean
  anchorRef: ElementRef<HTMLElement>
  quota: AcpQuotaPayload
  activeFamily: AcpQuotaFamily
  now: number
  t: T
  onClose: () => void
  onRefresh?: (() => void) | undefined
}

function clampPct(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0
  return Math.max(0, Math.min(100, fraction * 100))
}

function FamilySection({
  fam,
  isActive,
  now,
  timezone,
  t,
}: {
  fam: AcpFamilyQuotaSnapshot
  isActive: boolean
  now: number
  timezone: string
  t: T
}) {
  const weekly = fam.weekly
  const fiveHour = fam.fiveHour
  const dayGrid = weekly ? computeWeeklyDayGrid(weekly, now, timezone) : null
  const tone = weekly ? quotaPaceTone(weekly, now, timezone) : 'ok'
  const weeklyUsedPct = weekly ? clampPct(weekly.usedFraction) : 0
  const weeklyElapsedPct = weekly ? clampPct(weekly.elapsedFraction) : 0
  const todayEndPct = dayGrid ? clampPct(dayGrid.todayEndFraction) : null
  const weeklyResetMs = weekly?.resetTime ? Date.parse(weekly.resetTime) : Number.NaN
  const weeklyRemMs = Number.isFinite(weeklyResetMs) ? Math.max(0, weeklyResetMs - now) : (weekly?.remainingMs ?? 0)
  const fiveRemPct = fiveHour ? Math.round(clampPct(fiveHour.remainingFraction)) : 0
  const fiveResetMs = fiveHour?.resetTime ? Date.parse(fiveHour.resetTime) : Number.NaN
  const fiveRemMs = Number.isFinite(fiveResetMs) ? Math.max(0, fiveResetMs - now) : (fiveHour?.remainingMs ?? 0)

  const paceRatio = weekly?.paceRatio
  let paceText: string | null = null
  let paceTone: 'ok' | 'mild' | 'warn' | 'low' = tone
  if (dayGrid) {
    if (dayGrid.deltaDays > 0.05) {
      paceText = t('acp.dailyAhead', { days: dayGrid.deltaDays.toFixed(1) })
      if (tone === 'ok') paceTone = 'mild'
    } else if (dayGrid.deltaDays < -0.05) {
      paceText = t('acp.dailyLeft', { days: Math.abs(dayGrid.deltaDays).toFixed(1) })
    } else {
      paceText = t('acp.dailyOnTrack')
    }
  } else if (paceRatio !== null && paceRatio !== undefined && Number.isFinite(paceRatio)) {
    paceText = paceRatio > 1.05
      ? t('acp.paceAhead', { ratio: paceRatio.toFixed(2) })
      : t('acp.paceOk', { ratio: paceRatio.toFixed(2) })
  }

  return (
    <section className={isActive ? 'dsb-pop-card active' : 'dsb-pop-card'}>
      <div className="dsb-pop-card-head">
        <span className="dsb-pop-fam">
          {fam.label}
          {isActive && <span className="dsb-pop-tag">{t('acp.active')}</span>}
        </span>
        {paceText && (
          <span className={`dsb-pop-pace tone-${paceTone}`}>{paceText}</span>
        )}
      </div>

      {weekly && (
        <div className="dsb-pop-block">
          <div className="dsb-pop-line">
            <span>{t('acp.quotaLabel')}</span>
            <span className="dsb-pop-num">
              <strong>{fmtUsd(weekly.usedUsd)}</strong>
              <span className="dsb-pop-dim"> / {fmtUsd(weekly.poolUsd)}</span>
              <span className="dsb-pop-dim"> ({weeklyUsedPct.toFixed(1)}%)</span>
            </span>
          </div>
          <div className={`dsb-pop-track tone-${tone}`}>
            <span className="dsb-pop-fill" style={{ width: `${weeklyUsedPct.toFixed(2)}%` }} />
            {dayGrid && dayGrid.dayTicks.map((frac, idx) => {
              if (Math.abs(frac - dayGrid.todayEndFraction) < 0.005) return null
              return (
                <span
                  key={idx}
                  className="dsb-pop-day-tick"
                  style={{ left: `${clampPct(frac).toFixed(2)}%` }}
                />
              )
            })}
            <span className="dsb-pop-marker" style={{ left: `${weeklyElapsedPct.toFixed(2)}%` }} />
            {todayEndPct !== null && (
              <span
                className={todayEndPct >= 99.5 ? 'dsb-pop-today-marker at-end' : 'dsb-pop-today-marker'}
                style={{ left: `${todayEndPct.toFixed(2)}%` }}
              />
            )}
          </div>
          <div className="dsb-pop-subline">
            <span>{t('acp.elapsed')} {fmtShortDuration(weekly.elapsedMs)} · {t('acp.remaining')} {fmtShortDuration(weeklyRemMs)}</span>
            {weekly.resetTime && <span>{t('acp.resetAt')} {fmtResetClock(weekly.resetTime, timezone)}</span>}
          </div>
        </div>
      )}

      {fiveHour && (
        <div className="dsb-pop-block">
          <div className="dsb-pop-line">
            <span>{t('acp.fiveHourWindow')}</span>
            <span className={fiveRemPct <= 30 ? 'dsb-pop-num warn' : 'dsb-pop-num'}>
              <strong>{fiveRemPct}%</strong>
              {fiveRemMs > 0 && (
                <>
                  <span className="dsb-pop-dim"> {t('acp.remaining')}</span>
                  <span className="dsb-pop-dim"> · {fmtShortDuration(fiveRemMs)}</span>
                </>
              )}
            </span>
          </div>
          <div className={fiveRemPct <= 30 ? 'dsb-pop-track small tone-warn' : 'dsb-pop-track small tone-blue'}>
            <span className="dsb-pop-fill" style={{ width: `${clampPct(fiveHour.remainingFraction).toFixed(2)}%` }} />
          </div>
        </div>
      )}

      <div className="dsb-pop-meta-box">
        <div className="dsb-pop-meta-title">
          {t('acp.habitTitle', { days: fam.habit.habitDays })}
          {fam.habit.isFallback && <span className="dsb-pop-dim"> · {t('acp.habitFallback')}</span>}
        </div>
        <div className="dsb-pop-meta-row">
          {t('acp.habitMeta', {
            cache: (fam.habit.cacheHitRate * 100).toFixed(1),
            out: (fam.habit.outputToInputRatio * 100).toFixed(1),
            rate: fmtUsd(fam.habit.usdPer1BRef),
            model: fam.habit.refModelLabel,
          })}
        </div>
        <div className="dsb-pop-meta-row strong">
          {t('acp.habitCap', {
            full: fmtCompactTokens(fam.habit.fullPoolRefTokens),
            rem: fmtCompactTokens(fam.habit.remainingRefTokens),
            model: fam.habit.refModelLabel,
          })}
        </div>
      </div>

      {fam.cycleLocal && (
        <div className="dsb-pop-delta">
          <div className="dsb-pop-meta-title">
            {t('acp.familyDeltaTitle', { model: fam.label })}
          </div>
          <div className="dsb-pop-delta-grid">
            <div>
              <span className="dsb-pop-dim">{t('acp.localSpent')}</span>
              <strong>{fmtUsd(fam.cycleLocal.localUsd)}</strong>
            </div>
            <div>
              <span className="dsb-pop-dim">{t('acp.cloudDeducted')}</span>
              <strong>{fmtUsd(fam.cycleLocal.cloudDeductedUsd)}</strong>
            </div>
            <div>
              <span className="dsb-pop-dim">{t('acp.otherDevices')}</span>
              <strong>{fmtUsd(fam.cycleLocal.otherDevicesUsd)}</strong>
            </div>
          </div>
          {fam.empiricalPoolUsd !== null && (
            <div className="dsb-pop-emp">
              {t('acp.empiricalRef', { pool: fmtUsd(fam.empiricalPoolUsd) })}
            </div>
          )}
          {fam.cycleLocal.midCycleReset && (
            <div className="dsb-pop-refill">
              {t('acp.midCycleRefill', {
                from: Math.round(fam.cycleLocal.midCycleReset.beforeFraction * 100),
                to: Math.round(fam.cycleLocal.midCycleReset.anchorFraction * 100),
              })}
            </div>
          )}
          {fam.cycleLocal.perModel.length > 0 && (
            <div className="dsb-pop-models">
              {fam.cycleLocal.perModel.slice(0, 5).map(row => (
                <div key={row.modelId} className="dsb-pop-model-row">
                  <span className="dsb-pop-model-name">{row.label}</span>
                  <span className="dsb-pop-dim">
                    {fmtCompactTokens(row.totalInput)} · {row.cacheHitPct.toFixed(1)}%c
                  </span>
                  <span className="dsb-pop-model-usd">{fmtUsd(row.usd)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function AcpQuotaPopover({
  open,
  anchorRef,
  quota,
  activeFamily,
  now,
  t,
  onClose,
  onRefresh,
}: AcpQuotaPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const position = useAnchoredPosition({
    open,
    anchorRef,
    panelRef,
    side: 'top',
    align: 'start',
    gap: 8,
    margin: 12,
  })
  useDismissOnOutsidePointer(anchorRef, open, next => { if (!next) onClose() }, panelRef)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open, onClose])

  if (!open) return null

  const order: readonly AcpQuotaFamily[] = activeFamily === '3p'
    ? ['3p', 'gemini']
    : ['gemini', '3p']

  const updatedLabel = quota.quotaUpdatedAt !== null
    ? (now - quota.quotaUpdatedAt < 60_000
        ? t('acp.updatedJustNow')
        : t('acp.updatedAgo', { ago: fmtShortDuration(now - quota.quotaUpdatedAt) }))
    : null

  return createPortal(
    <div
      ref={panelRef}
      className="dsb-acp-popover"
      style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
      role="dialog"
      aria-label={t('acp.popoverTitle')}
    >
      <div className="dsb-pop-header">
        <span className="dsb-pop-title">{t('acp.popoverTitle')}</span>
        <div className="dsb-pop-actions">
          {quota.todayAll.totalInput > 0 && (
            <span className="dsb-pop-today">
              today {fmtCompactTokens(quota.todayAll.totalInput)} · {quota.todayAll.cacheHitPct.toFixed(1)}%c · {fmtUsd(quota.todayAll.localUsd)}
            </span>
          )}
          {updatedLabel && (
            <span className="dsb-pop-today">{updatedLabel}</span>
          )}
          {onRefresh && (
            <button
              type="button"
              className="dsb-pop-refresh"
              disabled={quota.refreshing}
              onClick={onRefresh}
            >
              {quota.refreshing ? t('acp.refreshing') : t('acp.refresh')}
            </button>
          )}
        </div>
      </div>

      {quota.error && <div className="dsb-pop-error">{quota.error}</div>}

      <div className="dsb-pop-body">
        {order.map(family => (
          <FamilySection
            key={family}
            fam={quota.families[family]}
            isActive={family === activeFamily}
            now={now}
            timezone={quota.timezone}
            t={t}
          />
        ))}
      </div>
    </div>,
    document.body,
  )
}
