/**
 * Strictly read-only reader for `<DSH_HOME>/dsh-acp/sidecar.sqlite`.
 *
 * Maps a DSH `sessionId` to its bound ACP provider, vendor session id (e.g.
 * Antigravity conversation UUID), and currently selected model intent/label.
 * Every query opens a short-lived read-only handle (`query_only = ON`, short
 * `busy_timeout`) and closes it in `finally` so `dsh-acp-adapter` WAL
 * checkpoints are never blocked.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

export interface AcpSidecarSessionInfo {
  bound: boolean
  dshSessionId: string
  providerId: string | null
  acpSessionId: string | null
  selectedModel: string | null
  selectedModelLabel: string | null
}

interface CachedEntry {
  at: number
  info: AcpSidecarSessionInfo
}

const CACHE_TTL_MS = 1_500

function resolveSidecarPath(envHome: string | undefined): string {
  const home = envHome && envHome.trim().length > 0 ? envHome : join(homedir(), '.dsh')
  return join(home, 'dsh-acp', 'sidecar.sqlite')
}

function extractModelLabelFromOptions(payloadJson: string | undefined, targetModel: string | null): string | null {
  if (!payloadJson) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payloadJson)
  } catch {
    return null
  }
  const options = findConfigOptions(parsed)
  if (!options) return null
  for (const opt of options) {
    if (!opt || typeof opt !== 'object') continue
    const o = opt as Record<string, unknown>
    const category = typeof o.category === 'string' ? o.category : ''
    const id = typeof o.id === 'string' ? o.id : ''
    if (category !== 'model' && id !== 'model') continue
    const currentValue = targetModel ?? (typeof o.currentValue === 'string' ? o.currentValue : null)
    const choices = Array.isArray(o.options) ? o.options : []
    if (currentValue) {
      for (const choice of choices) {
        if (!choice || typeof choice !== 'object') continue
        const c = choice as Record<string, unknown>
        if (c.value === currentValue && typeof c.name === 'string' && c.name.trim()) {
          return c.name.trim()
        }
      }
      return currentValue
    }
  }
  return null
}

function findConfigOptions(root: unknown): unknown[] | null {
  if (!root || typeof root !== 'object') return null
  if (Array.isArray(root)) return root
  const r = root as Record<string, unknown>
  if (Array.isArray(r.configOptions)) return r.configOptions
  if (Array.isArray(r.options)) return r.options
  if (r.snapshot && typeof r.snapshot === 'object') {
    const nested = findConfigOptions(r.snapshot)
    if (nested) return nested
  }
  return null
}

export class AcpSidecarReader {
  private readonly dbPath: string
  private readonly cache = new Map<string, CachedEntry>()

  constructor(envHome: string | undefined = process.env.DSH_HOME, explicitPath?: string) {
    this.dbPath = explicitPath ?? resolveSidecarPath(envHome)
  }

  lookup(dshSessionId: string, nowMs: number = Date.now()): AcpSidecarSessionInfo {
    const empty: AcpSidecarSessionInfo = {
      bound: false,
      dshSessionId,
      providerId: null,
      acpSessionId: null,
      selectedModel: null,
      selectedModelLabel: null,
    }
    if (!dshSessionId) return empty

    const cached = this.cache.get(dshSessionId)
    if (cached && nowMs - cached.at < CACHE_TTL_MS) {
      return cached.info
    }

    if (!existsSync(this.dbPath)) {
      this.cache.set(dshSessionId, { at: nowMs, info: empty })
      return empty
    }

    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(this.dbPath, { readOnly: true })
      db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 300;')

      const binding = db.prepare(
        'SELECT acp_provider_id, acp_session_id FROM bindings WHERE dsh_session_id = ?',
      ).get(dshSessionId) as { acp_provider_id?: string | null; acp_session_id?: string | null } | undefined

      if (!binding || !binding.acp_session_id) {
        this.cache.set(dshSessionId, { at: nowMs, info: empty })
        return empty
      }

      const intent = db.prepare(
        'SELECT target FROM managed_model_intents WHERE dsh_session_id = ?',
      ).get(dshSessionId) as { target?: string | null } | undefined

      const member = db.prepare(
        'SELECT model_id FROM member_model_selections WHERE dsh_session_id = ?',
      ).get(dshSessionId) as { model_id?: string | null } | undefined

      const snapshot = db.prepare(
        'SELECT payload FROM option_snapshots WHERE dsh_session_id = ?',
      ).get(dshSessionId) as { payload?: string | null } | undefined

      const selectedModel = (typeof intent?.target === 'string' && intent.target.trim())
        ? intent.target.trim()
        : (typeof member?.model_id === 'string' && member.model_id.trim())
          ? member.model_id.trim()
          : null

      const selectedModelLabel = extractModelLabelFromOptions(
        typeof snapshot?.payload === 'string' ? snapshot.payload : undefined,
        selectedModel,
      )

      const info: AcpSidecarSessionInfo = {
        bound: true,
        dshSessionId,
        providerId: typeof binding.acp_provider_id === 'string' ? binding.acp_provider_id : null,
        acpSessionId: binding.acp_session_id,
        selectedModel,
        selectedModelLabel,
      }
      this.cache.set(dshSessionId, { at: nowMs, info })
      if (this.cache.size > 256) {
        const firstKey = this.cache.keys().next().value
        if (firstKey !== undefined) this.cache.delete(firstKey)
      }
      return info
    } catch {
      return empty
    } finally {
      try {
        db?.close()
      } catch {
        // ignore close failures on read-only handle
      }
    }
  }
}
