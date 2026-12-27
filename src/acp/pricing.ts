/**
 * Verified official API pricing (USD per 1M tokens) and Antigravity model
 * normalization for equivalent-dollar and habit-weighted Neon/Opus token estimates.
 *
 * All rates follow the official 1 : 20 : 100 ratio (cacheRead : input : output-incl-thinking).
 */

export type AcpQuotaFamily = 'gemini' | '3p'
export type AcpModelFamily = AcpQuotaFamily | 'unknown'

export interface ModelUsdRates {
  /** Uncached prompt input USD per 1M tokens. */
  input: number
  /** Cached prompt read USD per 1M tokens. */
  cacheRead: number
  /** Cache write USD per 1M tokens (0 where not billed separately). */
  cacheWrite: number
  /** Output (including thinking tokens) USD per 1M tokens. */
  output: number
  /** Human-readable short display name. */
  label: string
  family: AcpQuotaFamily
}

export const DEFAULT_WEEKLY_POOL_USD: Record<AcpQuotaFamily, number> = {
  gemini: 2333,
  '3p': 47,
}

export const MODEL_USD_RATES: Record<string, ModelUsdRates> = {
  'gemini-4-carbon': {
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 0,
    output: 20.0,
    label: 'Carbon',
    family: 'gemini',
  },
  'gemini-4-neon': {
    input: 3.0,
    cacheRead: 0.15,
    cacheWrite: 0,
    output: 15.0,
    label: 'Neon',
    family: 'gemini',
  },
  'gemini-helium': {
    input: 1.5,
    cacheRead: 0.075,
    cacheWrite: 0,
    output: 7.5,
    label: 'Helium',
    family: 'gemini',
  },
  'gemini-4-hydrogen': {
    input: 1.5,
    cacheRead: 0.075,
    cacheWrite: 0,
    output: 7.5,
    label: 'Hydrogen',
    family: 'gemini',
  },
  'gemini-3.8-flash': {
    input: 0.75,
    cacheRead: 0.075,
    cacheWrite: 0,
    output: 3.75,
    label: 'Flash 3.8',
    family: 'gemini',
  },
  'claude-opus-5-5': {
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 5.0,
    output: 20.0,
    label: 'Opus 5.5',
    family: '3p',
  },
  'claude-sonnet-4-6': {
    input: 3.0,
    cacheRead: 0.3,
    cacheWrite: 3.75,
    output: 15.0,
    label: 'Sonnet',
    family: '3p',
  },
}

const THREE_P_RE = /claude|gpt|opus|sonnet|haiku|3p|\bo[134](?:\b|-)/i
const GEMINI_RE = /gemini|orchestrator|neon|carbon|helium|hydrogen|argon/i

/** Reference model used when expressing a family's pool in equivalent tokens. */
export const REF_MODEL_BY_FAMILY: Record<AcpQuotaFamily, { id: string; label: string }> = {
  gemini: { id: 'gemini-4-neon', label: 'Neon' },
  '3p': { id: 'claude-opus-5-5', label: 'Opus' },
}

/** Fallback habit ratios when local 7d sample has < 1M tokens. */
export const FALLBACK_HABIT: Record<AcpQuotaFamily, { cacheHitRate: number; outputToInputRatio: number }> = {
  gemini: { cacheHitRate: 0.93, outputToInputRatio: 0.01 },
  '3p': { cacheHitRate: 0.9, outputToInputRatio: 0.015 },
}

/** Classify any raw model string into its Antigravity quota family. */
export function classifyModelFamily(model: string | null | undefined): AcpModelFamily {
  if (!model) return 'unknown'
  if (THREE_P_RE.test(model)) return '3p'
  if (GEMINI_RE.test(model)) return 'gemini'
  return 'unknown'
}

/** Normalize raw Antigravity transcript model identifiers to canonical rate-table keys. */
export function normalizeAcpModelId(raw: string | null | undefined): string {
  if (!raw) return 'unknown'
  const lower = raw.trim().toLowerCase()
  if (!lower) return 'unknown'
  if (lower.includes('carbon')) return 'gemini-4-carbon'
  if (lower.includes('neon')) return 'gemini-4-neon'
  if (lower.includes('helium')) return 'gemini-helium'
  if (lower.includes('hydrogen')) return 'gemini-4-hydrogen'
  if (lower.includes('flash')) return 'gemini-3.8-flash'
  if (lower.includes('opus')) return 'claude-opus-5-5'
  if (lower.includes('sonnet')) return 'claude-sonnet-4-6'
  if (lower.includes('orchestrator')) return 'gemini-4-neon'
  // Strip verbose wrapper prefixes while keeping identifiable slugs intact.
  const cleaned = lower.replace(/^models\//, '').replace(/[^a-z0-9._-]+/g, '-')
  return cleaned || 'unknown'
}

/** Pretty short label for a normalized or raw model id. */
export function modelShortLabel(modelId: string): string {
  const known = MODEL_USD_RATES[modelId]
  if (known) return known.label
  const norm = normalizeAcpModelId(modelId)
  if (MODEL_USD_RATES[norm]) return MODEL_USD_RATES[norm]!.label
  return modelId
}

/**
 * Date-aware rate lookup (Gemini 3.8 Flash doubles starting 2027-01-01).
 * Falls back to the family's reference model rates for unrecognized ids in that family.
 */
export function ratesForModel(modelId: string, atMs: number = Date.now()): ModelUsdRates | null {
  const norm = normalizeAcpModelId(modelId)
  if (norm === 'gemini-3.8-flash') {
    const startOf2027Utc = Date.UTC(2026, 11, 31, 16, 0, 0) // 2027-01-01 00:00 Asia/Shanghai
    if (atMs >= startOf2027Utc) {
      return {
        input: 1.5,
        cacheRead: 0.15,
        cacheWrite: 0,
        output: 7.5,
        label: 'Flash 3.8',
        family: 'gemini',
      }
    }
    return MODEL_USD_RATES['gemini-3.8-flash']!
  }
  const exact = MODEL_USD_RATES[norm]
  if (exact) return exact
  const family = classifyModelFamily(norm)
  if (family === 'gemini') {
    return { ...MODEL_USD_RATES['gemini-4-neon']!, label: modelShortLabel(norm) }
  }
  if (family === '3p') {
    return { ...MODEL_USD_RATES['claude-opus-5-5']!, label: modelShortLabel(norm) }
  }
  return null
}

/** Compute equivalent USD cost for one token bundle. */
export function computeTokenUsd(
  modelId: string,
  uncachedInput: number,
  cacheRead: number,
  output: number,
  cacheWrite = 0,
  atMs: number = Date.now(),
): number {
  const rates = ratesForModel(modelId, atMs)
  if (!rates) return 0
  return (
    Math.max(0, uncachedInput) * rates.input
    + Math.max(0, cacheRead) * rates.cacheRead
    + Math.max(0, cacheWrite) * rates.cacheWrite
    + Math.max(0, output) * rates.output
  ) / 1_000_000
}

/** Compute USD per 1B total input tokens of the reference model under given habit ratios. */
export function usdPer1BRefTokens(
  family: AcpQuotaFamily,
  cacheHitRate: number,
  outputToInputRatio: number,
  atMs: number = Date.now(),
): number {
  const ref = REF_MODEL_BY_FAMILY[family]
  const rates = ratesForModel(ref.id, atMs) ?? MODEL_USD_RATES['gemini-4-neon']!
  const c = Math.min(1, Math.max(0, cacheHitRate))
  const o = Math.max(0, outputToInputRatio)
  return 1_000 * ((1 - c) * rates.input + c * rates.cacheRead + o * rates.output)
}
