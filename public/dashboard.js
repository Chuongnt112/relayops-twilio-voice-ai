/**
 * Mission Control browser controller managing live SSE telemetry,
 * ConversationRelay WebSocket simulation, barge-in TTS interruption, and DTMF.
 */
class RelayOpsDashboardController {
  constructor() {
    this._ws = null
    this._callSid = null
    this._streamBuffer = ''
    this._activeAgentBubble = null
    this._bargeInCount = 0
    this._bindElements()
    this._attachListeners()
    this._bootstrap()
  }

  _bindElements() {
    this._el = {
      llmMode: document.getElementById('llmModeBadge'),
      hotline: document.getElementById('hotlineBadge'),
      latency: document.getElementById('latencyMetric'),
      bargeIns: document.getElementById('bargeInMetric'),
      activeCalls: document.getElementById('activeCallsMetric'),
      transcript: document.getElementById('transcriptFeed'),
      incidents: document.getElementById('incidentList'),
      openCount: document.getElementById('openCountBadge'),
      toolLog: document.getElementById('toolLog'),
      btnStart: document.getElementById('btnStartCall'),
      btnInterrupt: document.getElementById('btnInterrupt'),
      btnEnd: document.getElementById('btnEndCall'),
      btnMic: document.getElementById('btnMic'),
      btnSend: document.getElementById('btnSendUtterance'),
      utteranceForm: document.getElementById('utteranceForm'),
      utteranceInput: document.getElementById('utteranceInput'),
      chkSpeak: document.getElementById('chkSpeak'),
      outboundForm: document.getElementById('outboundForm'),
      outboundPhone: document.getElementById('outboundPhone'),
      outboundPasscode: document.getElementById('outboundPasscode'),
      outboundStatus: document.getElementById('outboundStatus'),
      dtmfButtons: Array.from(document.querySelectorAll('.dtmf-btn')),
      chipButtons: Array.from(document.querySelectorAll('.chip-btn'))
    }
  }

  _attachListeners() {
    this._el.btnStart.addEventListener('click', () => this._startSimulatedCall())
    this._el.btnEnd.addEventListener('click', () => this._endSimulatedCall())
    this._el.btnInterrupt.addEventListener('click', () => this._triggerBargeIn())
    this._el.btnMic.addEventListener('click', () => this._captureSpeech())

    this._el.utteranceForm.addEventListener('submit', (event) => {
      event.preventDefault()
      const text = this._el.utteranceInput.value.trim()
      if (text) {
        this._sendPrompt(text)
        this._el.utteranceInput.value = ''
      }
    })

    for (const btn of this._el.dtmfButtons) {
      btn.addEventListener('click', () => this._sendDtmf(btn.dataset.digit))
    }

    for (const chip of this._el.chipButtons) {
      chip.addEventListener('click', () => {
        if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
          this._startSimulatedCall(() => this._sendPrompt(chip.dataset.prompt))
          return
        }
        this._sendPrompt(chip.dataset.prompt)
      })
    }

    this._el.outboundForm.addEventListener('submit', (event) => {
      event.preventDefault()
      this._placeOutboundCall()
    })
  }

  async _bootstrap() {
    await this._refreshHealthAndIncidents()
    this._connectTelemetryStream()
  }

  async _refreshHealthAndIncidents() {
    const [healthRes, incRes] = await Promise.all([
      fetch('/health'),
      fetch('/api/incidents')
    ])
    const health = await healthRes.json()
    const incData = await incRes.json()
    this._el.llmMode.textContent = health.llmMode
    this._el.activeCalls.textContent = String(health.activeSessions)
    if (this._el.hotline) {
      this._el.hotline.textContent = health.hotlineNumber || 'WebSocket Sim'
    }
    if (this._el.outboundPasscode) {
      this._el.outboundPasscode.style.display = health.outboundPasscodeRequired ? '' : 'none'
    }
    this._renderIncidents(incData.incidents || [])
  }

  _connectTelemetryStream() {
    const events = new EventSource('/api/events')
    events.addEventListener('call.started', (e) => {
      const data = JSON.parse(e.data)
      if (data.callSid && data.callSid !== this._callSid) {
        this._clearEmptyTranscriptState()
        this._appendBubble('system', `Live PSTN call connected (${data.callSid} from ${data.from})`)
      }
      this._refreshHealthAndIncidents()
    })
    events.addEventListener('call.ended', (e) => {
      const data = JSON.parse(e.data)
      if (data.callSid && data.callSid !== this._callSid) {
        this._appendBubble('system', `Live PSTN call ended (${data.callSid})`)
      }
      this._refreshHealthAndIncidents()
    })
    events.addEventListener('call.interrupted', (e) => {
      const data = JSON.parse(e.data)
      this._bargeInCount = Math.max(this._bargeInCount, Number(data.bargeInCount || 0))
      this._el.bargeIns.textContent = String(this._bargeInCount)
      if (data.callSid && data.callSid !== this._callSid) {
        this._appendBubble('system', `Caller barged in on live PSTN call (${data.callSid})`)
      }
    })
    events.addEventListener('call.dtmf', (e) => {
      const data = JSON.parse(e.data)
      if (data.callSid && data.callSid !== this._callSid) {
        this._appendBubble('system', `Live PSTN DTMF keypad pressed: ${data.digit}`)
      }
    })
    events.addEventListener('call.handoff', (e) => {
      const data = JSON.parse(e.data)
      this._appendBubble('system', `ConversationRelay handoff executed (${data.callSid}): ${JSON.stringify(data.handoffData)}`)
    })
    events.addEventListener('transcript.caller', (e) => {
      const data = JSON.parse(e.data)
      if (data.callSid && data.callSid !== this._callSid && data.text) {
        this._clearEmptyTranscriptState()
        this._appendBubble('caller', `[PSTN] ${data.text}`)
      }
    })
    events.addEventListener('transcript.agent', (e) => {
      const data = JSON.parse(e.data)
      if (data.latencyMs !== undefined) {
        this._el.latency.textContent = `${data.latencyMs} ms`
      }
      if (data.callSid && data.callSid !== this._callSid && data.text) {
        this._clearEmptyTranscriptState()
        this._appendBubble('agent', `[Maya] ${data.text}`)
      }
    })
    events.addEventListener('tool.executed', (e) => {
      const data = JSON.parse(e.data)
      this._appendToolTrace(data)
      this._refreshHealthAndIncidents()
    })
  }

  _clearEmptyTranscriptState() {
    const empty = this._el.transcript.querySelector('.empty-state')
    if (empty) {
      empty.remove()
    }
  }

  _startSimulatedCall(onConnected = null) {
    if (this._ws && this._ws.readyState === WebSocket.OPEN) {
      return
    }
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    this._ws = new WebSocket(`${protocol}://${window.location.host}/ws/relay`)
    this._callSid = `SIM-${Date.now().toString().slice(-6)}`
    this._el.transcript.innerHTML = ''

    this._ws.addEventListener('open', () => {
      this._setCallControls(true)
      this._ws.send(JSON.stringify({
        type: 'setup',
        callSid: this._callSid,
        from: '+14155550199',
        to: 'relayops-hotline'
      }))
      this._appendBubble(
        'agent',
        'RelayOps Dispatch, Maya speaking. Tell me what is happening, ask me to probe a domain, or press one for active incidents.'
      )
      this._speakText('RelayOps Dispatch, Maya speaking. Tell me what is happening.')
      if (typeof onConnected === 'function') {
        onConnected()
      }
    })

    this._ws.addEventListener('message', (event) => {
      const frame = JSON.parse(event.data)
      if (frame.type === 'text') {
        this._handleIncomingTextFrame(frame)
      } else if (frame.type === 'end') {
        this._appendBubble('system', `Call transferred via ConversationRelay end frame: ${frame.handoffData}`)
        this._endSimulatedCall()
      }
    })

    this._ws.addEventListener('close', () => {
      this._setCallControls(false)
      this._ws = null
    })
  }

  _endSimulatedCall() {
    window.speechSynthesis?.cancel()
    if (this._ws) {
      this._ws.close()
      this._ws = null
    }
    this._setCallControls(false)
    this._appendBubble('system', `Call ${this._callSid || ''} disconnected.`)
  }

  _sendPrompt(text) {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      return
    }
    window.speechSynthesis?.cancel()
    this._streamBuffer = ''
    this._activeAgentBubble = null
    this._appendBubble('caller', text)
    this._ws.send(JSON.stringify({
      type: 'prompt',
      voicePrompt: text,
      lang: 'en-US',
      last: true
    }))
  }

  _triggerBargeIn() {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      return
    }
    window.speechSynthesis?.cancel()
    const heard = this._streamBuffer.slice(0, 80) || 'partial agent reply'
    this._ws.send(JSON.stringify({
      type: 'interrupt',
      utteranceUntilInterrupt: heard,
      durationUntilInterruptMs: 650
    }))
    this._appendBubble('system', `Caller barged in (interrupted after: "${heard}")`)
  }

  _sendDtmf(digit) {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      return
    }
    this._appendBubble('system', `Sent DTMF key: ${digit}`)
    this._ws.send(JSON.stringify({ type: 'dtmf', digit }))
  }

  _handleIncomingTextFrame(frame) {
    if (frame.token) {
      this._streamBuffer += frame.token
      if (!this._activeAgentBubble) {
        this._activeAgentBubble = this._appendBubble('agent', frame.token)
      } else {
        this._activeAgentBubble.textContent = this._streamBuffer
      }
      this._el.transcript.scrollTop = this._el.transcript.scrollHeight
    }
    if (frame.last) {
      this._speakText(this._streamBuffer)
      this._streamBuffer = ''
      this._activeAgentBubble = null
    }
  }

  _captureSpeech() {
    const SpeechApi = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechApi) {
      this._appendBubble('system', 'Web Speech Recognition unavailable in this browser; type your utterance instead.')
      return
    }
    const recognition = new SpeechApi()
    recognition.lang = 'en-US'
    recognition.interimResults = false
    recognition.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript || ''
      if (spoken) {
        this._sendPrompt(spoken)
      }
    }
    recognition.start()
    this._appendBubble('system', 'Listening on microphone...')
  }

  _speakText(text) {
    if (!this._el.chkSpeak.checked || !window.speechSynthesis || !text) {
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.rate = 1.04
    window.speechSynthesis.speak(utterance)
  }

  async _placeOutboundCall() {
    const phone = this._el.outboundPhone.value.trim()
    const passcode = this._el.outboundPasscode ? this._el.outboundPasscode.value.trim() : ''
    this._el.outboundStatus.textContent = `Requesting outbound call to ${phone}...`
    const res = await fetch('/api/calls/outbound', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: phone, passcode })
    })
    const payload = await res.json()
    this._el.outboundStatus.textContent = JSON.stringify(payload, null, 2)
  }

  _setCallControls(inCall) {
    this._el.btnStart.disabled = inCall
    this._el.btnInterrupt.disabled = !inCall
    this._el.btnEnd.disabled = !inCall
    this._el.btnMic.disabled = !inCall
    this._el.btnSend.disabled = !inCall
    this._el.utteranceInput.disabled = !inCall
    for (const btn of this._el.dtmfButtons) {
      btn.disabled = !inCall
    }
  }

  _appendBubble(role, text) {
    const div = document.createElement('div')
    div.className = `msg msg-${role}`
    div.textContent = text
    this._el.transcript.appendChild(div)
    this._el.transcript.scrollTop = this._el.transcript.scrollHeight
    return div
  }

  _renderIncidents(incidents) {
    const open = incidents.filter((item) => item.status !== 'RESOLVED')
    this._el.openCount.textContent = `${open.length} Open`
    this._el.incidents.innerHTML = ''
    for (const inc of incidents) {
      const card = document.createElement('div')
      card.className = 'incident-card'
      const sevClass = inc.severity === 'SEV-1' ? 'sev-1' : inc.severity === 'SEV-2' ? 'sev-2' : 'sev-3'
      card.innerHTML = `
        <div class="incident-top">
          <strong>${inc.id} · ${inc.service}</strong>
          <span class="sev-badge ${sevClass}">${inc.severity} · ${inc.status}</span>
        </div>
        <div class="helper-text">${inc.summary} (${inc.region})</div>
      `
      this._el.incidents.appendChild(card)
    }
  }

  _appendToolTrace(entry) {
    const empty = this._el.toolLog.querySelector('.empty-state')
    if (empty) {
      empty.remove()
    }
    const card = document.createElement('div')
    card.className = 'tool-entry'
    card.innerHTML = `<code>${entry.name}</code> (${entry.callSid}) → ${JSON.stringify(entry.result).slice(0, 160)}`
    this._el.toolLog.prepend(card)
  }
}

new RelayOpsDashboardController()

