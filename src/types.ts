export interface QuotaWindow {
  label: string
  remainingPct: number
  resetsAt?: Date
  /** Extra text shown after the percentage in /quota, e.g. "$12.34 / $50.00". */
  detail?: string
}

export interface AccountQuota {
  provider: string
  /** The name to show; told apart where a source has several of one name. */
  account: string
  /** Stable and opaque: `source:provider:key`. Two accounts can have one name, never one id. */
  id?: string
  plan?: string
  windows: QuotaWindow[]
  error?: string
  /** Set when the latest fetch failed: when the shown (last known good) `windows` were fetched. */
  staleSince?: Date
  /** Why the latest fetch failed (only with staleSince). */
  staleReason?: string
}

export interface ProviderMeta {
  id: string
  name?: string
  /** OpenCode providerIDs mapping to this provider. */
  providerIDs?: string[]
  /** Lowercase model id prefixes. */
  modelPrefixes?: string[]
  /** RegExp source, matched case-insensitively. */
  modelPattern?: string
  /** Absolute path to a png. */
  logo?: string
  /** Default true; false = the base neither backs off nor applies minInterval for this provider. */
  backoff?: boolean
}
