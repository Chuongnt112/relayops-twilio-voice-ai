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
    this.llmBaseUrl = String(merged.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '')
    this.llmModel = String(merged.LLM_MODEL || 'llama-3.3-70b-versatile').trim()
    this.llmApiKey = String(merged.LLM_API_KEY || '').trim()
    this.oncallEscalationPhone = String(merged.ONCALL_ESCALATION_PHONE || '').trim()
    this.dataFilePath = path.resolve(String(merged.INCIDENTS_DATA_PATH || './data/incidents.json'))
  }

  /**
   * Resolve the public wss:// ConversationRelay WebSocket URL for TwiML.
   */
  resolveRelayWebSocketUrl(requestHostHeader = '') {
    const host = this.publicDomain || String(requestHostHeader || `localhost:${this.port}`)
    const normalizedHost = host.replace(/^https?:\/\//, '').replace(/^wss?:\/\//, '').replace(/\/.*$/, '')
    const isLocal = normalizedHost.startsWith('localhost') || normalizedHost.startsWith('127.0.0.1')
    const protocol = isLocal ? 'ws' : 'wss'
    return `${protocol}://${normalizedHost}/ws/relay`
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

