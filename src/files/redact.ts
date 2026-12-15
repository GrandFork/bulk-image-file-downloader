const reasons = [
  'blocked', 'credential', 'peer', 'tls', 'redirect', 'network', 'transient', 'timeout',
  'refused', 'expired', 'not_found', 'throttled', 'http_error', 'truncated', 'oversized',
  'pending', 'storage', 'invalid_url', 'encoding',
] as const
type Reason = typeof reasons[number]

export class SourceError extends Error {
  constructor(reason: Reason) { super(reason) }
}

// Never use an upstream exception's message, request, cause, stack or arbitrary code in diagnostics.
export function safeReason(error: unknown): Reason {
  if (error instanceof SourceError && reasons.includes(error.message as Reason)) return error.message as Reason
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ECONNRESET': case 'EAI_AGAIN': case 'EPIPE': return 'transient'
    case 'ECONNREFUSED': return 'refused'
    case 'ETIMEDOUT': case 'ABORT_ERR': return 'timeout'
    case 'CERT_HAS_EXPIRED': case 'ERR_TLS_CERT_ALTNAME_INVALID':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': case 'DEPTH_ZERO_SELF_SIGNED_CERT': return 'tls'
    default: return 'network'
  }
}
