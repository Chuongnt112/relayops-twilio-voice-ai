/**
 * Minimal zero-dependency Twilio REST API adapter for sending incident SMS
 * cards and placing outbound ConversationRelay calls.
 */
export class TwilioRestClient {
  constructor(config, fetchImpl = globalThis.fetch.bind(globalThis)) {
    this._config = config
    this._fetch = fetchImpl
  }

  /**
   * Dispatch an incident SMS summary or return a clean dry-run audit record.
   */
  async sendIncidentSms(toPhone, bodyText) {
    const target = String(toPhone || this._config.oncallEscalationPhone || '').trim()
    if (!this._config.hasTwilioCredentials() || !this._isE164(target)) {
      return {
        sent: false,
        mode: 'simulated',
        to: target || 'unconfigured',
        preview: bodyText
      }
    }

    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${this._config.twilioAccountSid}/Messages.json`
    const payload = new URLSearchParams({
      From: this._config.twilioPhoneNumber,
      To: target,
      Body: bodyText
    })
    const response = await this._postForm(endpoint, payload)
    return {
      sent: response.ok,
      mode: 'live',
      to: target,
      sid: response.body?.sid || '',
      error: response.ok ? '' : (response.body?.message || `HTTP ${response.status}`)
    }
  }

  /**
   * Initiate an outbound phone call wired to this server's /twiml webhook.
   */
  async triggerOutboundCall(toPhone, twimlWebhookUrl) {
    const target = String(toPhone || '').trim()
    if (!this._isE164(target)) {
      throw new Error('Destination phone number must be in E.164 format (e.g. +14155550100)')
    }
    if (!this._config.hasTwilioCredentials()) {
      return {
        initiated: false,
        mode: 'simulated',
        to: target,
        webhookUrl: twimlWebhookUrl,
        note: 'Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER to place live calls'
      }
    }

    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${this._config.twilioAccountSid}/Calls.json`
    const payload = new URLSearchParams({
      From: this._config.twilioPhoneNumber,
      To: target,
      Url: twimlWebhookUrl,
      Method: 'POST'
    })
    const response = await this._postForm(endpoint, payload)
    if (!response.ok) {
      throw new Error(response.body?.message || `Twilio Calls API returned HTTP ${response.status}`)
    }
    return {
      initiated: true,
      mode: 'live',
      callSid: response.body?.sid || '',
      to: target,
      webhookUrl: twimlWebhookUrl
    }
  }

  async _postForm(url, formParams) {
    const basicAuth = Buffer.from(
      `${this._config.twilioAccountSid}:${this._config.twilioAuthToken}`,
      'utf-8'
    ).toString('base64')

    const res = await this._fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: formParams.toString()
    })
    const body = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, body }
  }

  _isE164(phone) {
    return /^\+[1-9]\d{6,14}$/.test(phone)
  }
}

