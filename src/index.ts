/**
 * @local/dsh-status-bar — Host entry.
 *
 * Registers:
 *   1. `sessionModel` and `sessionUsage` projections (compatible with DSH session caches).
 *   2. `UsageLedger` writing to `<DSH_HOME>/dsh-status-bar/usage.jsonl` (zero history loss).
 *   3. Incremental Antigravity transcript indexer, read-only ACP sidecar reader,
 *      and single-flight SWR quota service.
 *   4. HTTP routes under `/status-bar/api/*`:
 *        - `/status-bar/api/usage?period=day|week|month&offset=0`
 *        - `/status-bar/api/holidays?year=...&refresh=0|1`
 *        - `/status-bar/api/acp-quota?refresh=0|1&habitDays=7&geminiPool=2333&thirdPartyPool=47&quotaRefreshMin=10`
 *        - `/status-bar/api/agy-quota` (alias to `acp-quota`)
 *        - `/status-bar/api/acp-session?sessionId=<dshSessionId>`
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { AcpQuotaService, type AcpQuotaQueryParams } from './acp/quota-service.ts'
import { AcpSidecarReader } from './acp/sidecar-reader.ts'
import { AcpTranscriptIndexer } from './acp/transcript-indexer.ts'
import { holidayApiPayload } from './holiday-source.ts'
import { sessionModelProjectionDefinition } from './model-projection.ts'
import { sessionUsageProjectionDefinition } from './session-usage.ts'
import { ledgerDataDir, UsageLedger, type UsagePeriod } from './usage-ledger.ts'

export const name = '@local/dsh-status-bar'
export const inject = ['sessionProjections', 'webServer', 'connection']

function json(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close',
  })
  res.end(text)
}

const PERIODS: readonly UsagePeriod[] = ['day', 'week', 'month']

function parsePositiveParam(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : undefined
}

function parseNonNegativeParam(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

function parseQuotaParams(url: URL): AcpQuotaQueryParams {
  const geminiPool = parsePositiveParam(url.searchParams.get('geminiPool'))
  const thirdPartyPool = parsePositiveParam(url.searchParams.get('thirdPartyPool'))
  const habitDays = parsePositiveParam(url.searchParams.get('habitDays'))
  const quotaRefreshMin = parseNonNegativeParam(url.searchParams.get('quotaRefreshMin'))
  const quotaRefreshSec = parseNonNegativeParam(url.searchParams.get('quotaRefreshSec'))
  const quotaRefreshMs = quotaRefreshMin !== undefined
    ? (quotaRefreshMin === 0 ? 0 : Math.round(quotaRefreshMin * 60_000))
    : quotaRefreshSec !== undefined
      ? (quotaRefreshSec === 0 ? 0 : Math.round(quotaRefreshSec * 1_000))
      : undefined
  return {
    forceRefresh: url.searchParams.get('refresh') === '1',
    ...(habitDays !== undefined ? { habitDays } : {}),
    ...(quotaRefreshMs !== undefined ? { quotaRefreshMs } : {}),
    ...(geminiPool !== undefined || thirdPartyPool !== undefined
      ? {
          poolUsd: {
            ...(geminiPool !== undefined ? { gemini: geminiPool } : {}),
            ...(thirdPartyPool !== undefined ? { '3p': thirdPartyPool } : {}),
          },
        }
      : {}),
  }
}

function isAntigravityProvider(providerId: string | null): boolean {
  if (!providerId) return false
  if (providerId === 'acp-antigravity') return true
  return providerId.startsWith('acp-') && /antigravity|\bagy\b/i.test(providerId)
}

export function apply(ctx: Context): void {
  void ctx.sessionProjections.register(sessionModelProjectionDefinition)
  void ctx.sessionProjections.register(sessionUsageProjectionDefinition)

  const ledger = new UsageLedger(ledgerDataDir(process.env.DSH_HOME))
  const indexer = new AcpTranscriptIndexer()
  const sidecar = new AcpSidecarReader(process.env.DSH_HOME)
  const acpQuota = new AcpQuotaService({ indexer })

  ctx.on('session/event', (_session, event: SessionEvent) => {
    ledger.record(event)
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/status-bar/api',
    handler: async (req, res) => {
      const rejection = (ctx.connection as { requestRejection?: (r: typeof req) => number | undefined } | undefined)?.requestRejection?.(req)
      if (rejection !== undefined) {
        json(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')

      if (url.pathname === '/status-bar/api/acp-quota' || url.pathname === '/status-bar/api/agy-quota') {
        json(res, 200, acpQuota.snapshot(parseQuotaParams(url)))
        return
      }

      if (url.pathname === '/status-bar/api/acp-session') {
        const sessionId = url.searchParams.get('sessionId')?.trim() ?? ''
        if (!sessionId) {
          json(res, 400, { error: 'missing-sessionId' })
          return
        }
        const info = sidecar.lookup(sessionId)
        if (!info.bound || !info.acpSessionId) {
          json(res, 200, {
            bound: false,
            dshSessionId: sessionId,
            providerId: null,
            acpSessionId: null,
            selectedModel: null,
            selectedModelLabel: null,
            stats: null,
          })
          return
        }
        const stats = isAntigravityProvider(info.providerId)
          ? await indexer.getConversationStats(info.acpSessionId)
          : null
        json(res, 200, {
          ...info,
          stats,
        })
        return
      }

      if (url.pathname === '/status-bar/api/holidays') {
        const rawYear = Number(url.searchParams.get('year'))
        const year = Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100 ? rawYear : null
        try {
          json(res, 200, await holidayApiPayload(
            year,
            url.searchParams.get('refresh') === '1',
            process.env.DSH_HOME,
          ))
        } catch (error) {
          json(res, 502, { error: error instanceof Error ? error.message : String(error) })
        }
        return
      }

      if (url.pathname === '/status-bar/api/usage') {
        const period = url.searchParams.get('period') as UsagePeriod | null
        if (period === null || !PERIODS.includes(period)) {
          json(res, 400, { error: 'invalid-period' })
          return
        }
        const rawOffset = Number(url.searchParams.get('offset') ?? '0')
        const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0
        json(res, 200, ledger.query(period, offset))
        return
      }

      json(res, 404, { error: 'not-found' })
    },
  }), '@local/dsh-status-bar: usage + holidays + ACP quota & session API')
}
