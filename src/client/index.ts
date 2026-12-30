/**
 * @local/dsh-status-bar client entry: installs stylesheets and locale, then
 * takes over composer dock `activity` + `usage` at lower priority and mounts
 * the quick menu, usage dialog, and settings management section.
 */

import type { IJobs } from '@deepseek-ai/dsh-api-job-controller/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { getConfig, subscribeConfig } from './config.ts'
import { LiveRateStore } from './live-rate.ts'
import { en, NS, zh } from './locales.ts'
import { QuickMenuEntry } from './QuickMenu.tsx'
import { SettingsSection } from './SettingsSection.tsx'
import { StatusBarDockEntryBoundary } from './StatusBar.tsx'
import { UsageDialogEntry } from './UsageDialog.tsx'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

export { BarBoundary } from './BarBoundary.tsx'

type SlotsService = {
  inject(key: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

type ClientContext = {
  slots: SlotsService
  locale: {
    register(ns: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): void
    bind(ns: string): (key: string, params?: Record<string, string | number>) => string
  }
  jobs: {
    readonly state: IJobs['state']
    watchRows(sessionId: SessionId): () => void
  }
  sessions: ISessions
  effect(fn: () => void | (() => void), label: string): void
}

const STYLES = `
.dsb-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  max-width: var(--dsh-composer-card-max-width, 780px);
  margin: 0 auto;
  box-sizing: border-box;
  padding: 4px 0 0;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, #9aa0aa);
  font-variant-numeric: tabular-nums;
}
.dsb-line {
  flex: 1 1 auto;
  min-width: 0;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsb-bar.dsb-wrap .dsb-line {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  column-gap: 10px;
  row-gap: 2px;
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
}
/* Hide native ContextMeter while plugin renders its own ring. */
[data-composer-dock]:has(.dsb-bar[data-dsb-context]) > span:has(button[aria-label^="上下文已用"]),
[data-composer-dock]:has(.dsb-bar[data-dsb-context]) > span:has(button[aria-label$="of context used"]),
[data-composer-dock]:has(.dsb-bar[data-dsb-context]) button[aria-label^="上下文已用"]:not(.dsb-ctx-trigger),
[data-composer-dock]:has(.dsb-bar[data-dsb-context]) button[aria-label$="of context used"]:not(.dsb-ctx-trigger) {
  display: none !important;
}
/* Hide ACP's redundant plan/quota button while this bar shows ACP quota. */
div:has(> [data-composer-card]):has(> [data-composer-dock] .dsb-bar [data-dsb-agy-quota="true"]) [data-dsh-acp-plan-control] {
  display: none !important;
}
.dsb-ring {
  flex: none;
  display: inline-flex;
}
.dsb-ctx-trigger,
.dsb-ctx-static {
  border-radius: var(--dsw-radius-sm, 6px);
  color: var(--dsw-alias-label-tertiary, #9aa0aa);
  font-family: inherit;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-variant-numeric: tabular-nums;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  white-space: nowrap;
  cursor: pointer;
  background: 0 0;
  border: none;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 1px 8px;
  display: inline-flex;
}
.dsb-ctx-trigger:hover,
.dsb-ctx-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-secondary, #5b6472);
}
.dsb-ctx-static { cursor: default; }
.dsb-ctx-track {
  fill: none;
  stroke: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.25));
  stroke-width: 2px;
}
.dsb-ctx-fill {
  fill: none;
  stroke: var(--dsw-alias-label-tertiary, #9aa0aa);
  stroke-width: 2px;
  stroke-linecap: round;
}
.dsb-ctx-panel {
  z-index: 1100;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff));
  width: min(264px, 100vw - 24px);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent, 0 8px 28px rgba(0, 0, 0, 0.16));
  color: var(--dsw-alias-label-secondary, #5b6472);
  cursor: default;
  border: 0;
  padding: 12px;
  font-size: 12px;
  line-height: 20px;
  position: fixed;
}
.dsb-ctx-header { align-items: center; gap: 6px; display: flex; }
.dsb-ctx-figures { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); margin-left: auto; font-weight: 500; }
.dsb-ctx-percent { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsb-ctx-headline { color: var(--dsw-alias-label-tertiary); }
.dsb-ctx-headline:empty { display: none; }
.dsb-ctx-bar {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  border-radius: 999px;
  gap: 1px;
  height: 4px;
  margin: 10px 0 12px;
  display: flex;
  overflow: hidden;
}
.dsb-ctx-segment { background: var(--meter-tint, var(--dsw-alias-label-tertiary)); border-radius: 1px; flex: none; min-width: 2px; height: 100%; }
.dsb-ctx-swatch { background: var(--meter-tint); vertical-align: baseline; border-radius: 2px; width: 8px; height: 8px; margin-right: 6px; display: inline-block; }
.dsb-ctx-color-system { --meter-tint: var(--dsw-static-neutral-bluish-400, #94a3b8); }
.dsb-ctx-color-tools { --meter-tint: #a78bfa; }
.dsb-ctx-color-messages { --meter-tint: var(--dsw-static-blue-450, #3b82f6); }
.dsb-ctx-rows { margin: 6px 0 0; }
.dsb-ctx-row { justify-content: space-between; align-items: center; gap: 12px; padding: 2px 0; display: flex; }
.dsb-ctx-row dt { color: var(--dsw-alias-label-secondary); }
.dsb-ctx-row dd { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); margin: 0; }
.dsb-sep { color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.3)); }
.dsb-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 5px;
  vertical-align: 1px;
  box-shadow: 0 0 0 2px color-mix(in srgb, currentColor 12%, transparent);
}
.dsb-seg { display: inline-block; max-width: 100%; }
.dsb-col {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.dsb-col > .dsb-line { width: 100%; }

/* -------------------------------------------------------------------------
 * ACP Dual Progress Bar (Row 2) — Styles D/A/B/C
 * ------------------------------------------------------------------------- */
.dsb-acp-row {
  --dsb-track: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7a8394) 11%, transparent);
  --dsb-track-border: color-mix(in srgb, var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22)) 60%, transparent);
  --dsb-ok-soft: rgba(16, 185, 129, 0.17);
  --dsb-ok-edge: rgba(16, 185, 129, 0.52);
  --dsb-ok-solid: #059669;
  --dsb-blue-soft: rgba(59, 130, 246, 0.16);
  --dsb-blue-edge: rgba(59, 130, 246, 0.48);
  --dsb-blue-solid: #2563eb;
  --dsb-warn-soft: rgba(245, 158, 11, 0.2);
  --dsb-warn-edge: rgba(217, 119, 6, 0.58);
  --dsb-warn-solid: #d97706;
  --dsb-low-soft: rgba(239, 68, 68, 0.18);
  --dsb-low-edge: rgba(220, 38, 38, 0.56);
  --dsb-low-solid: #dc2626;
  --dsb-pace-line: rgba(37, 99, 235, 0.26);
  --dsb-pace-tick: #2563eb;
  --dsb-pace-line-warn: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2430) 28%, transparent);
  --dsb-pace-tick-warn: var(--dsw-alias-label-primary, #374151);
  --dsb-day-tick: rgba(15, 23, 42, 0.14);
  --dsb-today-line: rgba(217, 119, 6, 0.42);
  --dsb-today-tick: #d97706;

  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 6px;
  max-width: 100%;
  padding: 1px 4px;
  margin: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-family: inherit;
  font-size: 11px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color 120ms ease;
}
button.dsb-acp-row:hover,
button.dsb-acp-row[aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7a8394) 10%, transparent);
}
button.dsb-acp-row:focus-visible {
  outline: 1.5px solid var(--dsw-alias-brand-primary, #4176e6);
  outline-offset: 1px;
}
.dsb-acp-preview-bar {
  cursor: default;
  padding: 2px 0;
}
.dsb-acp-status {
  cursor: default;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #9aa0aa);
}
.dsb-acp-error { color: #d97706; }
.dsb-acp-retry {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 10.5px;
  padding: 0 6px;
  height: 18px;
  cursor: pointer;
}
.dsb-acp-today {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  white-space: nowrap;
  flex: none;
}
.dsb-acp-k {
  color: var(--dsw-alias-label-tertiary, #7a8394);
  font-size: 10.5px;
}
.dsb-acp-v {
  color: var(--dsw-alias-label-primary, #1f2430);
  font-weight: 600;
}
.dsb-acp-cache {
  color: var(--dsw-alias-label-tertiary, #7a8394);
  font-size: 10px;
  margin-left: 2px;
}
.dsb-acp-5h {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 19px;
  padding: 0 4px;
  border-radius: 5px;
  color: var(--dsw-alias-label-tertiary, #7a8394);
  font-size: 10.5px;
  white-space: nowrap;
  flex: none;
}
.dsb-acp-5h-v {
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-weight: 500;
}
.dsb-acp-5h.warn {
  padding: 0 6px;
  background: rgba(239, 68, 68, 0.11);
  border: 1px solid rgba(239, 68, 68, 0.28);
  color: #dc2626;
}
.dsb-acp-5h.warn .dsb-acp-5h-v {
  color: #dc2626;
  font-weight: 600;
}
.dsb-acp-5h-t {
  opacity: 0.85;
  margin-left: 2px;
}
.dsb-acp-sep {
  color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.34));
  font-size: 10px;
  user-select: none;
  flex: none;
}

/* Tracks & width presets */
.dsb-gbar {
  position: relative;
  height: 20px;
  border-radius: 6px;
  background: var(--dsb-track);
  border: 1px solid var(--dsb-track-border);
  box-sizing: border-box;
  overflow: hidden;
  flex: none;
  display: inline-flex;
  align-items: center;
}
.dsb-acp-w-compact .dsb-gbar-quota { width: 224px; }
.dsb-acp-w-compact .dsb-gbar-time { width: 140px; }
.dsb-acp-w-balanced .dsb-gbar-quota { width: 256px; }
.dsb-acp-w-balanced .dsb-gbar-time { width: 158px; }
.dsb-acp-w-wide .dsb-gbar-quota { width: 304px; }
.dsb-acp-w-wide .dsb-gbar-time { width: 196px; }

.dsb-gbar-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  pointer-events: none;
}
.dsb-gbar-text {
  position: relative;
  z-index: 2;
  width: 100%;
  box-sizing: border-box;
  padding: 0 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1;
  letter-spacing: -0.01em;
}
.dsb-gbar-text.center { justify-content: center; }
.dsb-gbar-left,
.dsb-gbar-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsb-gbar-right { gap: 0; }
.dsb-gbar-lbl {
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-weight: 500;
}
.dsb-gbar-strong {
  color: var(--dsw-alias-label-primary, #181c24);
  font-weight: 600;
}
.dsb-gbar-dim {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-weight: 400;
}
.dsb-gbar-grp {
  display: inline-flex;
  align-items: center;
}

/* Styles A & D: Soft-tint capsule (D adds pace marker ticks) */
.dsb-acp-style-soft .dsb-gbar-quota.tone-ok .dsb-gbar-fill,
.dsb-acp-style-soft-pace .dsb-gbar-quota.tone-ok .dsb-gbar-fill {
  background: var(--dsb-ok-soft);
  border-right: 1px solid var(--dsb-ok-edge);
}
.dsb-acp-style-soft .dsb-gbar-quota.tone-warn .dsb-gbar-fill,
.dsb-acp-style-soft-pace .dsb-gbar-quota.tone-warn .dsb-gbar-fill {
  background: var(--dsb-warn-soft);
  border-right: 1px solid var(--dsb-warn-edge);
}
.dsb-acp-style-soft .dsb-gbar-quota.tone-low .dsb-gbar-fill,
.dsb-acp-style-soft-pace .dsb-gbar-quota.tone-low .dsb-gbar-fill {
  background: var(--dsb-low-soft);
  border-right: 1px solid var(--dsb-low-edge);
}
.dsb-acp-style-soft .dsb-gbar-time .dsb-gbar-fill,
.dsb-acp-style-soft-pace .dsb-gbar-time .dsb-gbar-fill {
  background: var(--dsb-blue-soft);
  border-right: 1px solid var(--dsb-blue-edge);
}
.dsb-day-tick {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 4px;
  background: var(--dsb-day-tick);
  z-index: 1;
  pointer-events: none;
}
.dsb-today-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0;
  border-left: 1px dashed var(--dsb-today-line);
  z-index: 2;
  pointer-events: none;
}
.dsb-today-marker.at-end {
  transform: translateX(-1px);
}
.dsb-today-marker::before {
  content: "";
  position: absolute;
  top: 0;
  left: -3px;
  width: 5px;
  height: 2px;
  background: var(--dsb-today-tick);
  border-radius: 0 0 1px 1px;
}
.dsb-today-marker::after {
  content: "";
  position: absolute;
  bottom: 0;
  left: -1.5px;
  width: 2px;
  height: 5px;
  background: var(--dsb-today-tick);
  border-radius: 1px 1px 0 0;
}
.dsb-pace-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0;
  border-left: 1px dashed var(--dsb-pace-line);
  z-index: 1;
  pointer-events: none;
}
.dsb-pace-marker::before {
  content: "";
  position: absolute;
  top: 0;
  left: -3.5px;
  border-left: 3px solid transparent;
  border-right: 3px solid transparent;
  border-top: 4px solid var(--dsb-pace-tick);
}
.dsb-pace-marker::after {
  content: "";
  position: absolute;
  bottom: 0;
  left: -1.5px;
  width: 2px;
  height: 4px;
  background: var(--dsb-pace-tick);
  border-radius: 1px 1px 0 0;
}
.dsb-gbar-quota.tone-warn .dsb-pace-marker,
.dsb-gbar-quota.tone-low .dsb-pace-marker {
  border-left-color: var(--dsb-pace-line-warn);
}
.dsb-gbar-quota.tone-warn .dsb-pace-marker::before,
.dsb-gbar-quota.tone-low .dsb-pace-marker::before {
  border-top-color: var(--dsb-pace-tick-warn);
}
.dsb-gbar-quota.tone-warn .dsb-pace-marker::after,
.dsb-gbar-quota.tone-low .dsb-pace-marker::after {
  background: var(--dsb-pace-tick-warn);
}

/* Style B: Bottom hairline gauge */
.dsb-acp-style-hairline .dsb-gbar-rail {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7a8394) 18%, transparent);
}
.dsb-acp-style-hairline .dsb-gbar-fill {
  top: auto;
  height: 3px;
  border-radius: 0 999px 0 0;
}
.dsb-acp-style-hairline .dsb-gbar-text { padding-bottom: 2px; }
.dsb-acp-style-hairline .dsb-gbar-quota.tone-ok .dsb-gbar-fill { background: #10b981; }
.dsb-acp-style-hairline .dsb-gbar-quota.tone-warn .dsb-gbar-fill { background: #f59e0b; }
.dsb-acp-style-hairline .dsb-gbar-quota.tone-low .dsb-gbar-fill { background: #ef4444; }
.dsb-acp-style-hairline .dsb-gbar-time .dsb-gbar-fill { background: #3b82f6; }

/* Style C: Split-contrast solid bar */
.dsb-acp-style-split .dsb-gbar { border-color: transparent; }
.dsb-acp-style-split .dsb-gbar-quota.tone-ok .dsb-gbar-fill { background: var(--dsb-ok-solid); }
.dsb-acp-style-split .dsb-gbar-quota.tone-warn .dsb-gbar-fill { background: var(--dsb-warn-solid); }
.dsb-acp-style-split .dsb-gbar-quota.tone-low .dsb-gbar-fill { background: var(--dsb-low-solid); }
.dsb-acp-style-split .dsb-gbar-time .dsb-gbar-fill { background: var(--dsb-blue-solid); }
.dsb-acp-style-split .dsb-gbar-clip {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
}
.dsb-acp-style-split .dsb-gbar-clip .dsb-gbar-left,
.dsb-acp-style-split .dsb-gbar-clip .dsb-gbar-right,
.dsb-acp-style-split .dsb-gbar-clip .dsb-gbar-strong {
  color: #ffffff;
}
.dsb-acp-style-split .dsb-gbar-clip .dsb-gbar-lbl,
.dsb-acp-style-split .dsb-gbar-clip .dsb-gbar-dim {
  color: rgba(255, 255, 255, 0.88);
}

/* Dark theme tuning (follows DSH data-theme / prefers-color-scheme) */
@media (prefers-color-scheme: dark) {
  .dsb-acp-row {
    --dsb-ok-soft: rgba(16, 185, 129, 0.25);
    --dsb-ok-edge: rgba(52, 211, 153, 0.72);
    --dsb-blue-soft: rgba(59, 130, 246, 0.24);
    --dsb-blue-edge: rgba(96, 165, 250, 0.7);
    --dsb-pace-line: rgba(147, 197, 253, 0.3);
    --dsb-pace-tick: #60a5fa;
    --dsb-day-tick: rgba(255, 255, 255, 0.2);
    --dsb-today-line: rgba(251, 191, 36, 0.45);
    --dsb-today-tick: #fbbf24;
  }
}
[data-theme="dark"] .dsb-acp-row,
.dark .dsb-acp-row {
  --dsb-ok-soft: rgba(16, 185, 129, 0.25);
  --dsb-ok-edge: rgba(52, 211, 153, 0.72);
  --dsb-blue-soft: rgba(59, 130, 246, 0.24);
  --dsb-blue-edge: rgba(96, 165, 250, 0.7);
  --dsb-pace-line: rgba(147, 197, 253, 0.3);
  --dsb-pace-tick: #60a5fa;
  --dsb-day-tick: rgba(255, 255, 255, 0.2);
  --dsb-today-line: rgba(251, 191, 36, 0.45);
  --dsb-today-tick: #fbbf24;
}

/* -------------------------------------------------------------------------
 * ACP Quota Popover (portaled to document.body)
 * ------------------------------------------------------------------------- */
.dsb-acp-popover {
  position: fixed;
  z-index: 1120;
  width: min(440px, calc(100vw - 24px));
  max-height: min(76vh, 640px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 12px 13px;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff));
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 34px rgba(0, 0, 0, 0.18));
  color: var(--dsw-alias-label-primary, #1f2430);
  font-size: 12px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.dsb-pop-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.dsb-pop-title { font-size: 13px; font-weight: 600; }
.dsb-pop-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dsb-pop-today { font-size: 11px; color: var(--dsw-alias-label-tertiary, #7a8394); }
.dsb-pop-refresh {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
}
.dsb-pop-refresh:disabled { opacity: 0.5; cursor: default; }
.dsb-pop-error {
  margin-bottom: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.1);
  color: #dc2626;
  font-size: 11px;
}
.dsb-pop-body { display: flex; flex-direction: column; gap: 10px; }
.dsb-pop-card {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
  border-radius: 10px;
  padding: 10px 11px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1, #fff) 85%, transparent);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsb-pop-card.active {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 45%, var(--dsw-alias-border-l2, transparent));
}
.dsb-pop-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsb-pop-fam { font-weight: 600; font-size: 12.5px; display: inline-flex; align-items: center; gap: 6px; }
.dsb-pop-tag {
  font-size: 10px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 14%, transparent);
  color: var(--dsw-alias-brand-primary, #4176e6);
}
.dsb-pop-pace { font-size: 11px; font-weight: 500; }
.dsb-pop-pace.tone-ok { color: #059669; }
.dsb-pop-pace.tone-mild { color: #b45309; }
.dsb-pop-pace.tone-warn { color: #d97706; }
.dsb-pop-pace.tone-low { color: #dc2626; }
.dsb-pop-block { display: flex; flex-direction: column; gap: 4px; }
.dsb-pop-line { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.dsb-pop-num.warn { color: #dc2626; }
.dsb-pop-dim { color: var(--dsw-alias-label-tertiary, #7a8394); font-weight: 400; }
.dsb-pop-track {
  position: relative;
  height: 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7a8394) 15%, transparent);
  overflow: hidden;
}
.dsb-pop-track.small { height: 5px; }
.dsb-pop-fill { position: absolute; top: 0; bottom: 0; left: 0; z-index: 1; border-radius: 999px; background: #10b981; }
.dsb-pop-track.tone-warn .dsb-pop-fill { background: #f59e0b; }
.dsb-pop-track.tone-low .dsb-pop-fill { background: #ef4444; }
.dsb-pop-track.tone-blue .dsb-pop-fill { background: #3b82f6; }
.dsb-pop-day-tick {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  z-index: 2;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f172a) 16%, transparent);
  pointer-events: none;
}
.dsb-pop-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  z-index: 3;
  background: #2563eb;
  transform: translateX(-1px);
  pointer-events: none;
}
.dsb-pop-today-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  z-index: 4;
  background: #eab308;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.72);
  transform: translateX(-1px);
  pointer-events: none;
}
[data-theme="dark"] .dsb-acp-popover .dsb-pop-pace.tone-mild,
.dark .dsb-acp-popover .dsb-pop-pace.tone-mild {
  color: #fbbf24;
}
[data-theme="dark"] .dsb-acp-popover .dsb-pop-today-marker,
.dark .dsb-acp-popover .dsb-pop-today-marker {
  background: #facc15;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.7);
}
@media (prefers-color-scheme: dark) {
  .dsb-acp-popover .dsb-pop-pace.tone-mild { color: #fbbf24; }
  .dsb-acp-popover .dsb-pop-today-marker {
    background: #facc15;
    box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.7);
  }
}
.dsb-pop-today-marker.at-end {
  transform: translateX(-2px);
}
.dsb-pop-subline { display: flex; justify-content: space-between; gap: 8px; font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #7a8394); }
.dsb-pop-meta-box {
  padding: 7px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7a8394) 8%, transparent);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dsb-pop-meta-title { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
.dsb-pop-meta-row { font-size: 11px; color: var(--dsw-alias-label-secondary, #4b5563); }
.dsb-pop-meta-row.strong { color: var(--dsw-alias-label-primary, #1f2430); font-weight: 500; }
.dsb-pop-delta { display: flex; flex-direction: column; gap: 5px; }
.dsb-pop-delta-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.dsb-pop-delta-grid > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 5px 7px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16));
  font-size: 11px;
}
.dsb-pop-emp { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #7a8394); }
.dsb-pop-refill {
  font-size: 11px;
  color: #b45309;
  background: rgba(245, 158, 11, 0.14);
  border-radius: 6px;
  padding: 4px 7px;
}
.dsb-pop-models { display: flex; flex-direction: column; gap: 2px; padding-top: 2px; }
.dsb-pop-model-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}
.dsb-pop-model-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsb-pop-model-usd { min-width: 48px; text-align: right; font-weight: 500; }

/* -------------------------------------------------------------------------
 * Quick Menu, Settings, Usage Dialog & Chart
 * ------------------------------------------------------------------------- */
.dsb-quick {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #c8ccd4);
  cursor: pointer;
}
.dsb-quick:hover,
.dsb-quick[aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-label-secondary, #c8ccd4) 14%, transparent);
  color: var(--dsw-alias-label-primary, #e8eaee);
}
.dsb-set-page { max-width: 720px; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-primary, #e8eaee); }
.dsb-set-intro { margin: 0 0 14px; color: var(--dsw-alias-label-secondary, #c8ccd4); }
.dsb-set-heading { margin: 18px 0 4px; font-size: 13px; font-weight: 600; }
.dsb-set-subhead { margin: 10px 0 4px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-set-hint { margin: 2px 0 8px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #9aa0aa); }
.dsb-set-check { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.dsb-set-check input { accent-color: var(--dsw-alias-brand-primary, #4176e6); }
.dsb-set-checks-inline { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 8px 0; font-size: 12px; }
.dsb-set-list { display: flex; flex-direction: column; gap: 2px; margin: 6px 0; }
.dsb-set-row { display: flex; align-items: center; gap: 10px; padding: 3px 6px; border-radius: 6px; }
.dsb-set-row:hover { background: color-mix(in srgb, var(--dsw-alias-label-secondary, #c8ccd4) 8%, transparent); }
.dsb-set-row .dsb-set-check { min-width: 150px; }
.dsb-set-row .dsb-set-hint { flex: 1; margin: 0; }
.dsb-set-row .dsb-set-arrows { margin-left: auto; }
.dsb-set-arrows { display: inline-flex; gap: 2px; }
.dsb-set-arrows button {
  width: 22px;
  height: 22px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #c8ccd4);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.dsb-set-arrows button:disabled { opacity: 0.35; cursor: default; }
.dsb-set-cost { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; margin: 6px 0; }
.dsb-set-price { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-set-price input,
.dsb-set-price select {
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1a1d24);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12px;
  height: 30px;
  box-sizing: border-box;
  color-scheme: light dark;
}
.dsb-set-price input:focus,
.dsb-set-price select:focus { outline: none; border-color: var(--dsw-alias-brand-primary, #4176e6); }
.dsb-set-price select option { background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-set-preview-label { font-size: 11px; color: var(--dsw-alias-label-tertiary, #7a8394); margin: 8px 0 4px; }
.dsb-set-preview {
  margin: 6px 0 14px;
  padding: 8px 10px;
  border: 1px dashed var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.16));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
}
.dsb-set-preview-acp {
  display: flex;
  justify-content: center;
  overflow-x: auto;
}
.dsb-set-advanced {
  margin: 10px 0 4px;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
  border-radius: 8px;
}
.dsb-set-advanced summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #5b6472);
}
.dsb-acp-set { display: flex; flex-direction: column; gap: 4px; }
.dsb-set-fetch { display: flex; align-items: center; gap: 12px; margin: 6px 0 10px; flex-wrap: wrap; }
.dsb-set-fetch .dsb-set-hint { margin: 0; }
.dsb-set-msg {
  margin: 4px 0 10px;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 10%, transparent);
  color: var(--dsw-alias-label-secondary, #5b6472);
  white-space: pre-wrap;
  word-break: break-all;
}
.dsb-set-window-actions { display: flex; align-items: flex-end; gap: 8px; }
.dsb-set-windows { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 10px; }
.dsb-set-window { display: flex; align-items: flex-end; gap: 10px; }
.dsb-set-window .dsb-set-price { flex: 1; }
.dsb-set-window-del {
  width: 28px;
  height: 30px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.dsb-set-window-del:hover:not(:disabled) { border-color: #e5484d; color: #e5484d; }
.dsb-set-window-del:disabled { opacity: 0.35; cursor: default; }
.dsb-set-window .dsb-time-input { width: 88px; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; }
.dsb-set-daytypes { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-bottom: 6px; }
.dsb-set-daytype { font-size: 12px; color: var(--dsw-alias-label-secondary, #5b6472); white-space: nowrap; }
.dsb-cal { display: flex; flex-direction: column; gap: 2px; margin: 6px 0 14px; }
.dsb-cal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
.dsb-cal-status { font-size: 12px; color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-cal-strip { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 10px; }
.dsb-cal-chip {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 62px;
  padding: 5px 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  font-size: 11px;
  line-height: 1.35;
}
.dsb-cal-chip-date { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-cal-chip-week { color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-cal-chip-kind { font-weight: 600; }
.dsb-cal-chip-kind.off { color: #2e9e5b; }
.dsb-cal-chip-kind.work { color: var(--dsw-alias-brand-primary, #4176e6); }
.dsb-cal-chip-name { color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-cal-override-date { font-variant-numeric: tabular-nums; min-width: 92px; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-usage-peak-zone { opacity: 0.75; }
.dsb-set-msg.ok { background: color-mix(in srgb, #2ecc71 12%, transparent); color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-set-reset:disabled { opacity: 0.5; cursor: default; }
.dsb-set-reset {
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  color: var(--dsw-alias-label-secondary, #5b6472);
  border-radius: 6px;
  padding: 6px 14px;
  font-size: 12px;
  cursor: pointer;
}
.dsb-set-reset:hover { border-color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-usage-modal { width: min(1080px, calc(100vw - 48px)); }
.dsb-usage-modal .dsb-usage-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  max-height: min(80vh, 760px);
  overflow-y: auto;
  padding-right: 4px;
}
.dsb-chart-card {
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsb-chart-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dsb-chart-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-chart-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsb-chart-periods { display: inline-flex; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 8px; overflow: hidden; }
.dsb-chart-periods button { border: none; background: transparent; color: var(--dsw-alias-label-secondary, #5b6472); font-size: 12px; padding: 4px 12px; cursor: pointer; }
.dsb-chart-periods button.active { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 14%, transparent); color: var(--dsw-alias-brand-primary, #4176e6); font-weight: 600; }
.dsb-chart-nav { display: inline-flex; align-items: center; gap: 4px; }
.dsb-chart-nav button { width: 24px; height: 24px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary, #5b6472); font-size: 14px; line-height: 1; cursor: pointer; }
.dsb-chart-nav button:disabled { opacity: 0.35; cursor: default; }
.dsb-chart-period-label { min-width: 110px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-primary, #1a1d24); font-variant-numeric: tabular-nums; }
.dsb-chart { display: flex; align-items: flex-end; gap: 2px; height: 170px; padding-top: 6px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); min-width: 560px; overflow-x: auto; }
.dsb-chart-col-wrap { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; height: 100%; }
.dsb-chart-col { width: 100%; max-width: 26px; display: flex; flex-direction: column; justify-content: flex-end; border-radius: 2px 2px 0 0; background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #9aa0aa) 18%, transparent); min-height: 2px; }
.dsb-chart-seg { width: 100%; }
.dsb-chart-xlabel { font-size: 9px; color: var(--dsw-alias-label-tertiary, #9aa0aa); white-space: nowrap; font-variant-numeric: tabular-nums; }
.dsb-chart-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 11px; color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-chart-legend-item { display: inline-flex; align-items: center; gap: 5px; }
.dsb-chart-legend-swatch { width: 9px; height: 9px; border-radius: 2px; }
.dsb-chart-legend-cost { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-chart-unpriced { color: #e5484d; }
.dsb-chart-error { display: flex; align-items: center; gap: 12px; }
.dsb-chart-error .dsb-usage-empty { padding: 0; }
.dsb-usage-hero { display: flex; flex-direction: column; gap: 2px; padding: 16px 18px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, #ffffff); border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); }
.dsb-usage-hero-label { font-size: 12px; color: var(--dsw-alias-label-tertiary, #9aa0aa); }
.dsb-usage-cost-num { font-size: 34px; font-weight: 650; line-height: 1.15; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-usage-hero-missing { font-size: 13px; color: #e5484d; padding: 6px 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsb-usage-hero-missing .dsb-usage-hero-wait { color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-usage-hero-add { font-size: 12px; line-height: 1; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #1a1d24); cursor: pointer; }
.dsb-usage-hero-add:hover { background: color-mix(in srgb, var(--dsw-alias-label-secondary, #5b6472) 8%, transparent); }
.dsb-usage-hero-sub { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
.dsb-usage-model-chip { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-label-secondary, #5b6472) 12%, transparent); color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-usage-peak { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: color-mix(in srgb, #5b8def 14%, transparent); color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-usage-peak.on { background: color-mix(in srgb, #e8b339 16%, transparent); color: #a06a00; }
.dsb-usage-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.dsb-usage-stat { display: flex; flex-direction: column; gap: 1px; padding: 10px 12px; border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #ffffff); border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); }
.dsb-usage-stat-value { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-usage-stat-label { font-size: 11px; color: var(--dsw-alias-label-tertiary, #9aa0aa); }
.dsb-usage-stat-hint { font-size: 10px; color: var(--dsw-alias-label-tertiary, #9aa0aa); }
.dsb-usage-prices { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; width: fit-content; max-width: 100%; padding: 8px 12px; border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #ffffff); border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); font-size: 12px; color: var(--dsw-alias-label-secondary, #5b6472); font-variant-numeric: tabular-nums; }
.dsb-usage-prices-title { font-weight: 600; color: var(--dsw-alias-label-primary, #1a1d24); margin-right: 6px; }
.dsb-usage-price-src { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 12%, transparent); }
.dsb-usage-history-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-usage-table-wrap { border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); overflow-x: auto; }
.dsb-usage-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.dsb-usage-table th,
.dsb-usage-table td { padding: 7px 10px; text-align: left; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08)); white-space: nowrap; }
.dsb-usage-table th { background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-tertiary, #9aa0aa); font-weight: 500; }
.dsb-usage-table td.num,
.dsb-usage-table th.num { text-align: right; white-space: nowrap; }
.dsb-usage-table td:nth-child(3),
.dsb-usage-table th:nth-child(3),
.dsb-usage-table td:nth-child(4),
.dsb-usage-table th:nth-child(4),
.dsb-usage-table td:nth-child(5),
.dsb-usage-table th:nth-child(5) { min-width: 84px; }
.dsb-usage-table td:nth-child(1),
.dsb-usage-table th:nth-child(1) { min-width: 88px; }
.dsb-usage-table td:nth-child(2),
.dsb-usage-table th:nth-child(2) { min-width: 132px; }
.dsb-usage-table td.model { max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
.dsb-model-add { margin: 8px 0 4px; }
.dsb-model-add-row { display: flex; gap: 8px; }
.dsb-model-add-row input { flex: 1; background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #1a1d24); border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 8px; padding: 6px 10px; font-size: 12px; height: 30px; box-sizing: border-box; }
.dsb-model-currency { margin: 10px 0 4px; max-width: 200px; }
.dsb-model-list { display: flex; flex-direction: column; gap: 8px; margin: 10px 0; }
.dsb-model-card { border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #ffffff); overflow: hidden; }
.dsb-model-card.current { border-color: var(--dsw-alias-brand-primary, #4176e6); }
.dsb-model-head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; }
.dsb-model-toggle { flex: 1; display: flex; align-items: center; gap: 10px; border: none; background: transparent; padding: 0; cursor: pointer; text-align: left; flex-wrap: wrap; }
.dsb-model-name { font-size: 13px; font-weight: 600; font-family: ui-monospace, monospace; color: var(--dsw-alias-label-primary, #1a1d24); }
.dsb-model-current { font-size: 10px; padding: 1px 8px; border-radius: 9px; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4176e6) 14%, transparent); color: var(--dsw-alias-brand-primary, #4176e6); }
.dsb-model-del { width: 24px; height: 24px; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-tertiary, #9aa0aa); font-size: 14px; line-height: 1; cursor: pointer; }
.dsb-model-del:hover { color: #e5484d; background: color-mix(in srgb, #e5484d 10%, transparent); }
.dsb-model-body { padding: 10px 12px 12px; border-top: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08)); }
.dsb-usage-pager { display: flex; align-items: center; justify-content: flex-end; gap: 10px; margin-top: 8px; }
.dsb-usage-pager span { font-size: 12px; color: var(--dsw-alias-label-tertiary, #9aa0aa); }
.dsb-usage-pager button { min-width: 64px; height: 28px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary, #5b6472); font-size: 12px; cursor: pointer; }
.dsb-usage-pager button:hover:not(:disabled) { border-color: var(--dsw-alias-label-secondary, #5b6472); }
.dsb-usage-pager button:disabled { opacity: 0.4; cursor: default; }
.dsb-usage-empty { font-size: 12px; color: var(--dsw-alias-label-tertiary, #9aa0aa); padding: 10px 0; }
`

function installStyles(): () => void {
  const style = document.createElement('style')
  style.dataset.plugin = '@local/dsh-status-bar'
  style.textContent = STYLES
  document.head.appendChild(style)
  return () => { style.remove() }
}

export const inject = ['slots', 'locale', 'jobs', 'sessions']

function SuppressedUsageDockEntry(): null {
  return null
}

export function apply(ctx: ClientContext): void {
  ctx.effect(installStyles, 'dsh-status-bar: styles')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-status-bar: locale')

  const liveRate = new LiveRateStore()
  ctx.effect(() => () => { liveRate.reset() }, 'dsh-status-bar: live rate teardown')

  let offDock: (() => void) | undefined
  let dockReleased = false
  const releaseDock = (): void => {
    if (dockReleased) return
    dockReleased = true
    offDock?.()
    offDock = undefined
  }
  const syncDock = (): void => {
    dockReleased = false
    if (getConfig().native) {
      offDock?.()
      offDock = undefined
      return
    }
    if (offDock !== undefined) return
    offDock = ctx.slots.inject('conversation.composer.dock', () => {
      const offBar = ctx.slots.register({
        name: 'conversation.composer.dock',
        id: 'activity',
        priority: -1,
        order: 0,
        locale: NS,
        inject: () => ({
          hooks: { jobs: ctx.jobs.state, liveRate },
          watchRows: (sessionId: SessionId) => ctx.jobs.watchRows(sessionId),
          watchLiveRate: (sessionId: SessionId) => liveRate.watch(ctx.sessions, sessionId),
          releaseDock,
        }),
      }, StatusBarDockEntryBoundary)
      const offUsage = ctx.slots.register({
        name: 'conversation.composer.dock',
        id: 'usage',
        priority: -1,
        order: 1,
      }, SuppressedUsageDockEntry)
      return () => {
        offUsage()
        offBar()
      }
    })
  }
  syncDock()
  ctx.effect(() => {
    const offConfig = subscribeConfig(syncDock)
    return () => {
      offConfig()
      offDock?.()
      offDock = undefined
    }
  }, 'dsh-status-bar: native bar switch')

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'status-bar-quick',
    order: 950,
    locale: NS,
  }, QuickMenuEntry))
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'status-bar-usage',
    order: 951,
    locale: NS,
  }, UsageDialogEntry))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'status-bar',
    order: 40,
    label: () => ctx.locale.bind(NS)('nav'),
    locale: NS,
  }, SettingsSection))
}
