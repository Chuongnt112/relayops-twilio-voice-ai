/**
 * Builds RFC-compliant Twilio TwiML XML documents connecting inbound or
 * outbound voice calls into Twilio ConversationRelay over secure WebSockets.
 */
export class TwimlResponseBuilder {
  constructor(config) {
    this._config = config
  }

  /**
   * Generate TwiML XML wiring the caller to ConversationRelay with barge-in and DTMF.
   */
  buildConversationRelayXml({ requestHostHeader, callerFrom = '', welcomeGreeting = null }) {
    const wsUrl = this._config.resolveRelayWebSocketUrl(requestHostHeader)
    const greeting =
      welcomeGreeting ||
      'RelayOps Dispatch, Maya speaking. Tell me what is happening, ask me to probe a domain, or press one for active incidents.'

    const attributes = [
      `url="${this._escapeXml(wsUrl)}"`,
      `welcomeGreeting="${this._escapeXml(greeting)}"`,
      `ttsProvider="${this._escapeXml(this._config.ttsProvider)}"`,
      `voice="${this._escapeXml(this._config.voice)}"`,
      `transcriptionProvider="${this._escapeXml(this._config.transcriptionProvider)}"`,
      'interruptible="true"',
      'dtmfDetection="true"'
    ].join(' ')

    const callerParam = callerFrom
      ? `\n      <Parameter name="callerPhone" value="${this._escapeXml(callerFrom)}" />`
      : ''

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      '  <Connect>',
      `    <ConversationRelay ${attributes}>${callerParam}`,
      '    </ConversationRelay>',
      '  </Connect>',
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

