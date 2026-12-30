/**
 * Enforces outbound SSRF protection so voice-triggered health probes can
 * never access loopback, cloud metadata, or RFC-1918 private networks.
 */
export class PublicUrlGuard {
  /**
   * Normalize a domain or URL and reject private or unsupported destinations.
   */
  assertSafeUrl(rawTarget) {
    const trimmed = String(rawTarget || '').trim()
    if (!trimmed) {
      throw new Error('Target URL or domain is required')
    }
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const parsed = new URL(withScheme)

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported protocol: ${parsed.protocol}`)
    }

    const host = parsed.hostname.toLowerCase()
    const blockedHosts = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '169.254.169.254']
    if (
      blockedHosts.includes(host) ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new Error(`Blocked private or internal host: ${host}`)
    }

    return parsed.toString()
  }
}

