/**
 * Transforms raw model text into concise, natural spoken English suitable
 * for real-time Twilio ConversationRelay Text-to-Speech synthesis.
 */
export class VoiceSpeechSanitizer {
  /**
   * Strip Markdown formatting, code blocks, and raw URLs for spoken clarity.
   */
  sanitize(rawText) {
    return String(rawText || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/^#+\s*/gm, '')
      .replace(/^[-•]\s+/gm, '')
      .replace(/https?:\/\/([^\s/]+)[^\s]*/gi, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  }

  /**
   * Split clean text into speakable sentence chunks for low-latency streaming.
   */
  splitIntoClauses(text) {
    const cleaned = this.sanitize(text)
    if (!cleaned) {
      return []
    }
    const matches = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g)
    return (matches || [cleaned]).map((chunk) => chunk.trim()).filter(Boolean)
  }

  /**
   * Format an incident identifier so TTS pronounces digits clearly.
   */
  speakableIncidentId(incidentId) {
    const match = String(incidentId || '').match(/^INC-(\d+)$/i)
    if (!match) {
      return String(incidentId || '')
    }
    return `incident ${match[1].split('').join(' ')}`
  }
}

