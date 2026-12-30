import fs from 'node:fs'
import path from 'node:path'

/**
 * Immutable runtime configuration parsed from environment variables and
 * an optional local .env file without external dependencies.
 */
export class AppConfig {
  constructor(env = process.env, envFilePath = null) {
    const merged = { ...this._loadDotEnv(envFilePath), ...env }
    this.port = Number(merged.PORT || 8080)
    this.publicDomain = String(merged.PUBLIC_DOMAIN || merged.RENDER_EXTERNAL_HOSTNAME || '').trim()
    this.twilioAccountSid = String(merged.TWILIO_ACCOUNT_SID || '').trim()
    this.twilioAuthToken = String(merged.TWILIO_AUTH_TOKEN || '').trim()
    this.twilioPhoneNumber = String(merged.TWILIO_PHONE_NUMBER || '').trim()
    this.validateSignature = String(merged.TWILIO_VALIDATE_SIGNATURE || 'false').toLowerCase() === 'true'
    this.ttsProvider = String(merged.TWILIO_TTS_PROVIDER || 'Google').trim()
    this.voice = String(merged.TWILIO_VOICE || 'en-US-Journey-F').trim()
    this.transcriptionProvider = String(merged.TWILIO_TRANSCRIPTION_PROVIDER || 'Deepgram').trim()
    this.llmBaseUrl = String(merged.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '')
    this.llmModel = String(merged.LLM_MODEL || 'gemini-3.5-flash-lite').trim()
    this.llmApiKey = String(merged.LLM_API_KEY || '').trim()
    this.llmReasoningEffort = String(merged.LLM_REASONING_EFFORT || 'none').trim()
    this.oncallEscalationPhone = String(merged.ONCALL_ESCALATION_PHONE || '').trim()
    this.outboundPasscode = String(merged.OUTBOUND_PASSCODE || '').trim()
    this.outboundMaxPerHour = Number(merged.OUTBOUND_MAX_PER_HOUR || 5)
    this.outboundMaxPerDay = Number(merged.OUTBOUND_MAX_PER_DAY || 20)
    this.dataFilePath = path.resolve(String(merged.INCIDENTS_DATA_PATH || './data/incidents.json'))
  }

  /**
   * Resolve normalized HTTP/HTTPS base URL for Twilio webhooks and action callbacks.
   */
  resolvePublicBaseUrl(requestHostHeader = '') {
    const host = this.publicDomain || String(requestHostHeader || `localhost:${this.port}`)
    const normalizedHost = host.replace(/^https?:\/\//, '').replace(/^wss?:\/\//, '').replace(/\/.*$/, '')
    const isLocal = normalizedHost.startsWith('localhost') || normalizedHost.startsWith('127.0.0.1')
    const scheme = isLocal ? 'http' : 'https'
    return `${scheme}://${normalizedHost}`
  }

  /**
   * Resolve the public wss:// ConversationRelay WebSocket URL for TwiML.
   */
  resolveRelayWebSocketUrl(requestHostHeader = '') {
    const baseUrl = this.resolvePublicBaseUrl(requestHostHeader)
    return `${baseUrl.replace(/^http/, 'ws')}/ws/relay`
  }

  /**
   * Indicate whether live Twilio REST credentials are present.
   */
  hasTwilioCredentials() {
    return Boolean(this.twilioAccountSid && this.twilioAuthToken && this.twilioPhoneNumber)
  }

  /**
   * Indicate whether an external streaming LLM API key is configured.
   */
  hasLlmCredentials() {
    return Boolean(this.llmApiKey)
  }

  _loadDotEnv(envFilePath) {
    if (!envFilePath || !fs.existsSync(envFilePath)) {
      return {}
    }
    const parsed = {}
    const content = fs.readFileSync(envFilePath, 'utf-8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) {
        continue
      }
      const sepIndex = line.indexOf('=')
      if (sepIndex <= 0) {
        continue
      }
      const key = line.slice(0, sepIndex).trim()
      const value = line.slice(sepIndex + 1).trim().replace(/^['"]|['"]$/g, '')
      parsed[key] = value
    }
    return parsed
  }
}

