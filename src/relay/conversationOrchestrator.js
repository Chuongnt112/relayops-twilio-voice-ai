import { CallSessionState } from '../domain/sessionState.js'

/**
 * Orchestrates live Twilio ConversationRelay WebSocket sessions, streaming
 * TTS text tokens, handling real-time caller barge-in interruptions, DTMF
 * keypad shortcuts, tool execution, and Mission Control telemetry broadcasts.
 */
export class ConversationRelayOrchestrator {
  constructor({ llmGateway, toolRegistry, speechSanitizer, eventHub }) {
    this._llm = llmGateway
    this._tools = toolRegistry
    this._sanitizer = speechSanitizer
    this._hub = eventHub
    this._sessions = new Map()
  }

  /**
   * Return summaries of all currently active ConversationRelay sessions.
   */
  listActiveSessions() {
    return Array.from(this._sessions.values()).map((session) => session.toSummary())
  }

  /**
   * Attach lifecycle listeners to a newly accepted ConversationRelay WebSocket.
   */
  attachSocket(ws) {
    let session = null
    let partialPromptBuffer = ''

    ws.on('message', async (rawData) => {
      try {
        const payload = this._parseFrame(rawData)
        if (!payload || !payload.type) {
          return
        }

        if (payload.type === 'setup') {
          session = this._handleSetup(payload)
          return
        }

        if (!session) {
          session = this._handleSetup({ callSid: `SIM-${Date.now()}`, from: 'browser-simulator' })
        }

        if (payload.type === 'prompt') {
          const chunk = String(payload.voicePrompt || '').trim()
          if (payload.last === false) {
            partialPromptBuffer = partialPromptBuffer ? `${partialPromptBuffer} ${chunk}` : chunk
            return
          }
          const combined = partialPromptBuffer ? `${partialPromptBuffer} ${chunk}`.trim() : chunk
          partialPromptBuffer = ''
          await this._handlePrompt(ws, session, { ...payload, voicePrompt: combined })
          return
        }

        if (payload.type === 'interrupt') {
          partialPromptBuffer = ''
          this._handleInterrupt(session, payload)
          return
        }

        if (payload.type === 'dtmf') {
          await this._handleDtmf(ws, session, payload)
          return
        }

        if (payload.type === 'error') {
          this._hub.broadcast('relay.error', {
            callSid: session.callSid,
            description: payload.description || 'Unknown ConversationRelay error'
          })
        }
      } catch (error) {
        this._hub.broadcast('relay.error', {
          callSid: session?.callSid || 'unknown',
          description: error.message
        })
        if (session) {
          this._sendSpokenUtterance(ws, session, 'Sorry, I hit a quick glitch. Please repeat that.')
        }
      }
    })

    ws.on('close', () => {
      if (!session) {
        return
      }
      session.cancelActiveTurn()
      this._sessions.delete(session.callSid)
      this._hub.broadcast('call.ended', session.toSummary())
    })
  }

  _handleSetup(payload) {
    const session = new CallSessionState({
      callSid: payload.callSid,
      from: payload.from || payload.customParameters?.callerPhone || 'caller',
      to: payload.to || 'relayops-hotline',
      customParameters: payload.customParameters || {}
    })
    this._sessions.set(session.callSid, session)
    this._hub.broadcast('call.started', session.toSummary())
    return session
  }

  async _handlePrompt(ws, session, payload) {
    const utterance = String(payload.voicePrompt || '').trim()
    if (!utterance) {
      return
    }

    const startedAt = Date.now()
    const signal = session.beginTurn(utterance)
    this._hub.broadcast('transcript.caller', {
      callSid: session.callSid,
      text: utterance,
      timestamp: new Date().toISOString()
    })

    let firstTokenLatencyMs = null
    const result = await this._llm.generateTurn({
      session,
      userText: utterance,
      signal,
      onToken: (tokenChunk) => {
        if (signal.aborted) {
          return
        }
        if (firstTokenLatencyMs === null) {
          firstTokenLatencyMs = Date.now() - startedAt
        }
        session.appendSpokenChunk(tokenChunk)
        this._sendTextToken(ws, tokenChunk, false)
      },
      onTool: (name, args, toolResult) => {
        session.recordToolExecution(name, args, toolResult)
        this._hub.broadcast('tool.executed', {
          callSid: session.callSid,
          name,
          args,
          result: toolResult
        })
      }
    })

    if (signal.aborted) {
      return
    }

    this._sendTextToken(ws, '', true)
    const latency = firstTokenLatencyMs ?? (Date.now() - startedAt)
    session.completeTurn(result.text, latency)

    this._hub.broadcast('transcript.agent', {
      callSid: session.callSid,
      text: result.text,
      latencyMs: latency,
      session: session.toSummary(),
      timestamp: new Date().toISOString()
    })

    if (result.handoff) {
      this._sendFrame(ws, {
        type: 'end',
        handoffData: JSON.stringify(result.handoff)
      })
    }
  }

  _handleInterrupt(session, payload) {
    session.handleInterrupt(payload.utteranceUntilInterrupt || '')
    this._hub.broadcast('call.interrupted', {
      callSid: session.callSid,
      utteranceUntilInterrupt: payload.utteranceUntilInterrupt || '',
      bargeInCount: session.bargeInCount
    })
  }

  async _handleDtmf(ws, session, payload) {
    const digit = String(payload.digit || '').trim()
    this._hub.broadcast('call.dtmf', { callSid: session.callSid, digit })

    if (digit === '1') {
      const lookup = await this._tools.execute('lookup_incident', {}, session)
      session.recordToolExecution('lookup_incident', { source: 'dtmf-1' }, lookup)
      this._hub.broadcast('tool.executed', {
        callSid: session.callSid,
        name: 'lookup_incident',
        args: { source: 'dtmf-1' },
        result: lookup
      })
      const top = lookup.incidents?.[0]
      const reply = top
        ? `Keypad one received. ${lookup.openCount} incidents are open. Top priority is ${this._sanitizer.speakableIncidentId(top.id)} on ${top.service} at ${top.severity}. Press two to escalate.`
        : 'Keypad one received. Zero open incidents right now.'
      this._sendSpokenUtterance(ws, session, reply)
      return
    }

    if (digit === '2') {
      const targetId = session.activeIncidentId || 'INC-1001'
      const escalated = await this._tools.execute(
        'escalate_incident',
        { incidentId: targetId, reason: 'DTMF keypad 2 immediate escalation' },
        session
      )
      session.recordToolExecution('escalate_incident', { incidentId: targetId, source: 'dtmf-2' }, escalated)
      this._hub.broadcast('tool.executed', {
        callSid: session.callSid,
        name: 'escalate_incident',
        args: { incidentId: targetId, source: 'dtmf-2' },
        result: escalated
      })
      const reply = escalated.ok
        ? `Keypad two received. Escalated ${this._sanitizer.speakableIncidentId(escalated.incident.id)} to severity one and dispatched the on-call alert.`
        : 'Keypad two received, but no active incident could be escalated.'
      this._sendSpokenUtterance(ws, session, reply)
      return
    }

    if (digit === '0') {
      const reply = 'Keypad zero received. Transferring you to the on-call lead now.'
      this._sendSpokenUtterance(ws, session, reply)
      this._sendFrame(ws, {
        type: 'end',
        handoffData: JSON.stringify({
          reason: 'dtmf_zero_handoff',
          activeIncidentId: session.activeIncidentId,
          callSid: session.callSid
        })
      })
      return
    }

    this._sendSpokenUtterance(
      ws,
      session,
      `Received key ${digit}. Press one for open incidents, two to escalate, or zero for a human engineer.`
    )
  }

  _sendSpokenUtterance(ws, session, text) {
    const clean = this._sanitizer.sanitize(text)
    this._sendTextToken(ws, clean, true)
    session.completeTurn(clean, 5)
    this._hub.broadcast('transcript.agent', {
      callSid: session.callSid,
      text: clean,
      latencyMs: 5,
      session: session.toSummary(),
      timestamp: new Date().toISOString()
    })
  }

  _sendTextToken(ws, token, last) {
    this._sendFrame(ws, { type: 'text', token, last, interruptible: true })
  }

  _sendFrame(ws, payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload))
    }
  }

  _parseFrame(rawData) {
    try {
      return JSON.parse(String(rawData || '{}'))
    } catch {
      return null
    }
  }
}

