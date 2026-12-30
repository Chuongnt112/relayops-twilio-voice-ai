/**
 * Encapsulates live conversational state, barge-in AbortController, and
 * latency telemetry for a single Twilio ConversationRelay phone call.
 */
export class CallSessionState {
  constructor({ callSid, from = 'unknown', to = 'unknown', customParameters = {} }) {
    this.callSid = String(callSid || `SIM-${Date.now()}`)
    this.from = String(from || 'unknown')
    this.to = String(to || 'unknown')
    this.customParameters = customParameters || {}
    this.startedAt = new Date().toISOString()
    this.messages = []
    this.toolHistory = []
    this.activeIncidentId = null
    this.bargeInCount = 0
    this.turnCount = 0
    this.lastLatencyMs = 0
    this._activeAbortController = null
    this._inFlightAssistantText = ''
  }

  /**
   * Begin a new LLM response turn, aborting any previous in-flight turn.
   */
  beginTurn(userUtterance) {
    this.cancelActiveTurn()
    this.turnCount += 1
    this.messages.push({ role: 'user', content: String(userUtterance || '').trim() })
    this._inFlightAssistantText = ''
    this._activeAbortController = new AbortController()
    return this._activeAbortController.signal
  }

  /**
   * Append streamed spoken text that has been dispatched to Twilio TTS.
   */
  appendSpokenChunk(chunk) {
    if (!chunk) {
      return
    }
    this._inFlightAssistantText = this._inFlightAssistantText
      ? `${this._inFlightAssistantText} ${chunk}`
      : chunk
  }

  /**
   * Commit a completed assistant utterance to conversation memory.
   */
  completeTurn(finalText, latencyMs) {
    this.lastLatencyMs = Math.max(0, Math.round(latencyMs))
    const committed = String(finalText || this._inFlightAssistantText || '').trim()
    if (committed) {
      this.messages.push({ role: 'assistant', content: committed })
    }
    this._inFlightAssistantText = ''
    this._activeAbortController = null
  }

  /**
   * Handle a caller barge-in interruption by aborting generation and recording
   * only the portion Twilio confirms the caller actually heard.
   */
  handleInterrupt(utteranceUntilInterrupt = '') {
    this.bargeInCount += 1
    this.cancelActiveTurn()
    const heard = String(utteranceUntilInterrupt || this._inFlightAssistantText || '').trim()
    if (heard) {
      this.messages.push({
        role: 'assistant',
        content: `${heard} [interrupted by caller]`
      })
    }
    this._inFlightAssistantText = ''
  }

  /**
   * Abort any in-flight asynchronous LLM or tool request.
   */
  cancelActiveTurn() {
    if (this._activeAbortController) {
      this._activeAbortController.abort()
      this._activeAbortController = null
    }
  }

  /**
   * Record a tool execution for auditability and Mission Control telemetry.
   */
  recordToolExecution(name, args, result) {
    this.toolHistory.push({
      timestamp: new Date().toISOString(),
      name,
      args,
      result
    })
    if (result && result.incident && result.incident.id) {
      this.activeIncidentId = result.incident.id
    }
  }

  /**
   * Produce a JSON-safe snapshot for the Mission Control dashboard.
   */
  toSummary() {
    return {
      callSid: this.callSid,
      from: this.from,
      to: this.to,
      startedAt: this.startedAt,
      turnCount: this.turnCount,
      bargeInCount: this.bargeInCount,
      lastLatencyMs: this.lastLatencyMs,
      activeIncidentId: this.activeIncidentId,
      toolCount: this.toolHistory.length
    }
  }
}

