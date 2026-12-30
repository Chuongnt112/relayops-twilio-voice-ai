import crypto from 'node:crypto'

/**
 * Protects outbound Twilio call triggers from unauthorized abuse and
 * credit exhaustion via optional constant-time passcode verification
 * and sliding-window hourly/daily rate limiting.
 */
export class OutboundCallGuard {
  constructor({ passcode = '', maxPerHour = 5, maxPerDay = 20, clock = () => Date.now() } = {}) {
    this._passcode = String(passcode || '').trim()
    this._maxPerHour = Math.max(1, Number(maxPerHour) || 5)
    this._maxPerDay = Math.max(this._maxPerHour, Number(maxPerDay) || 20)
    this._clock = clock
    this._timestamps = []
  }

  /**
   * Indicate whether a passcode is required before placing outbound calls.
   */
  requiresPasscode() {
    return Boolean(this._passcode)
  }

  /**
   * Authorize and record an outbound call attempt when permitted.
   */
  authorize(providedPasscode = '') {
    if (this._passcode && !this._matchesPasscode(providedPasscode)) {
      return {
        allowed: false,
        statusCode: 401,
        reason: 'Valid outbound call passcode is required'
      }
    }

    const now = this._clock()
    const dayAgo = now - 24 * 60 * 60 * 1000
    const hourAgo = now - 60 * 60 * 1000
    this._timestamps = this._timestamps.filter((ts) => ts >= dayAgo)

    const hourlyCount = this._timestamps.filter((ts) => ts >= hourAgo).length
    if (hourlyCount >= this._maxPerHour) {
      return {
        allowed: false,
        statusCode: 429,
        reason: `Hourly outbound call limit (${this._maxPerHour}/hr) reached`
      }
    }

    if (this._timestamps.length >= this._maxPerDay) {
      return {
        allowed: false,
        statusCode: 429,
        reason: `Daily outbound call limit (${this._maxPerDay}/day) reached`
      }
    }

    this._timestamps.push(now)
    return {
      allowed: true,
      statusCode: 200,
      remainingHourly: this._maxPerHour - (hourlyCount + 1),
      remainingDaily: this._maxPerDay - this._timestamps.length
    }
  }

  _matchesPasscode(candidate) {
    const expected = Buffer.from(this._passcode, 'utf-8')
    const actual = Buffer.from(String(candidate || '').trim(), 'utf-8')
    if (expected.length !== actual.length) {
      return false
    }
    return crypto.timingSafeEqual(expected, actual)
  }
}

