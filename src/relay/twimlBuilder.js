/**
 * Builds RFC-compliant Twilio TwiML XML documents connecting inbound or
 * outbound voice calls into Twilio ConversationRelay over secure WebSockets.
 */
export class TwimlResponseBuilder {
  constructor(config) {
    this._config = config
  }

  /**
   * Generate TwiML XML wiring the caller to ConversationRelay with barge-in, DTMF, and handoff action.
   */
  buildConversationRelayXml({ requestHostHeader, callerFrom = '', welcomeGreeting = null }) {
    const wsUrl = this._config.resolveRelayWebSocketUrl(requestHostHeader)
    const handoffUrl = `${this._config.resolvePublicBaseUrl(requestHostHeader)}/twiml/handoff`
    const greeting =
      welcomeGreeting ||
      'RelayOps Dispatch, Maya speaking. Tell me what is happening, ask me to probe a domain, or press one for active incidents.'

    const attributes = [
      `url="${this._escapeXml(wsUrl)}"`,
      `welcomeGreeting="${this._escapeXml(greeting)}"`,
      'welcomeGreetingInterruptible="any"',
      `ttsProvider="${this._escapeXml(this._config.ttsProvider)}"`,
      `voice="${this._escapeXml(this._config.voice)}"`,
      `transcriptionProvider="${this._escapeXml(this._config.transcriptionProvider)}"`,
      'interruptible="any"',
      'dtmfDetection="true"'
    ].join(' ')

    const callerParam = callerFrom
      ? `\n      <Parameter name="callerPhone" value="${this._escapeXml(callerFrom)}" />`
      : ''

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      `  <Connect action="${this._escapeXml(handoffUrl)}" method="POST">`,
      `    <ConversationRelay ${attributes}>${callerParam}`,
      '    </ConversationRelay>',
      '  </Connect>',
      '</Response>'
    ].join('\n')
  }

  /**
   * Generate graceful TwiML executed after ConversationRelay emits an end/handoff frame.
   */
  buildHandoffResponseXml({ handoffData = {}, oncallPhone = '' }) {
    const incidentId = String(handoffData.activeIncidentId || '').trim()
    const incidentMention = incidentId ? ` regarding ${incidentId}` : ''
    const hasValidOncall = /^\+[1-9]\d{6,14}$/.test(String(oncallPhone || '').trim())

    if (hasValidOncall) {
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Response>',
        `  <Say>Connecting you to the on-call lead engineer${this._escapeXml(incidentMention)} now.</Say>`,
        `  <Dial>${this._escapeXml(String(oncallPhone).trim())}</Dial>`,
        '</Response>'
      ].join('\n')
    }

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      `  <Say>Your escalation context${this._escapeXml(incidentMention)} has been logged to RelayOps Mission Control. The on-call lead has been paged. Goodbye.</Say>`,
      '  <Hangup />',
      '</Response>'
    ].join('\n')
  }

  _escapeXml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  }
}

