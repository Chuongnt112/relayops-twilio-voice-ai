/**
 * Performs live, timeout-bounded HTTPS probes against public endpoints
 * requested by callers during voice incident triage.
 */
export class EndpointProbeTool {
  constructor(urlGuard, fetchImpl = globalThis.fetch.bind(globalThis)) {
    this._urlGuard = urlGuard
    this._fetch = fetchImpl
  }

  /**
   * Execute an HTTP GET probe and return status, latency, and spoken summary.
   */
  async probe(rawTarget, timeoutMs = 6000) {
    const startedAt = Date.now()
    let targetUrl
    try {
      targetUrl = this._urlGuard.assertSafeUrl(rawTarget)
    } catch (error) {
      return {
        ok: false,
        blocked: true,
        target: String(rawTarget || ''),
        error: error.message
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await this._fetch(targetUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'User-Agent': 'RelayOpsVoiceProbe/1.0' }
      })
      const latencyMs = Date.now() - startedAt
      return {
        ok: response.ok,
        blocked: false,
        target: targetUrl,
        statusCode: response.status,
        latencyMs,
        health: response.ok ? (latencyMs > 1500 ? 'DEGRADED' : 'HEALTHY') : 'UNHEALTHY'
      }
    } catch (error) {
      return {
        ok: false,
        blocked: false,
        target: targetUrl,
        statusCode: 0,
        latencyMs: Date.now() - startedAt,
        health: 'UNREACHABLE',
        error: error.name === 'AbortError' ? 'Probe timed out' : error.message
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

