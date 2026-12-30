import crypto from 'node:crypto'

/**
 * Verifies Twilio webhook authenticity via HMAC-SHA1 X-Twilio-Signature
 * using constant-time comparison to prevent spoofing.
 */
export class TwilioSignatureValidator {
  constructor(authToken) {
    this._authToken = String(authToken || '')
  }

  /**
   * Compute expected Base64 HMAC-SHA1 signature for a URL and form parameters.
   */
  computeSignature(fullUrl, formParams = {}) {
    const sortedKeys = Object.keys(formParams).sort()
    let data = String(fullUrl || '')
    for (const key of sortedKeys) {
      data += `${key}${formParams[key] ?? ''}`
    }
    return crypto.createHmac('sha1', this._authToken).update(data, 'utf-8').digest('base64')
  }

  /**
   * Validate an incoming X-Twilio-Signature header safely.
   */
  validate(fullUrl, formParams, receivedSignature) {
    if (!this._authToken || !receivedSignature) {
      return false
    }
    const expected = Buffer.from(this.computeSignature(fullUrl, formParams), 'utf-8')
    const actual = Buffer.from(String(receivedSignature), 'utf-8')
    if (expected.length !== actual.length) {
      return false
    }
    return crypto.timingSafeEqual(expected, actual)
  }
}

