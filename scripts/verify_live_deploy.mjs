import assert from 'node:assert/strict'
import WebSocket from 'ws'

/**
 * End-to-end live verifier for a deployed RelayOps Twilio ConversationRelay server.
 * Usage: node scripts/verify_live_deploy.mjs https://your-service.onrender.com
 */
class LiveDeploymentVerifier {
  constructor(baseUrl) {
    this._baseUrl = String(baseUrl || '').trim().replace(/\/+$/, '')
    if (!this._baseUrl.startsWith('http://') && !this._baseUrl.startsWith('https://')) {
      throw new Error('Provide a valid http(s):// deployment URL as the first argument')
    }
    this._wsUrl = `${this._baseUrl.replace(/^http/, 'ws')}/ws/relay`
  }

  async run() {
    console.log(`Verifying live RelayOps deployment at ${this._baseUrl} ...`)
    const health = await this._checkHealth()
    console.log('1. /health OK:', JSON.stringify(health))

    const twimlCheck = await this._checkTwimlEndpoint()
    console.log('2. /twiml OK:', JSON.stringify(twimlCheck))

    const wsCheck = await this._checkLiveWebSocketFlow()
    console.log('3. /ws/relay live ConversationRelay OK:', JSON.stringify(wsCheck))

    console.log('ALL LIVE PRODUCTION VERIFICATION CHECKS PASSED')
  }

  async _checkHealth() {
    const started = Date.now()
    const res = await fetch(`${this._baseUrl}/health`)
    assert.equal(res.status, 200, `Expected /health HTTP 200, got ${res.status}`)
    const data = await res.json()
    assert.equal(data.status, 'ok')
    return {
      latencyMs: Date.now() - started,
      llmMode: data.llmMode,
      twilioLiveConfigured: data.twilioLiveConfigured,
      hotlineNumber: data.hotlineNumber || '(not set yet)',
      outboundPasscodeRequired: data.outboundPasscodeRequired
    }
  }

  async _checkTwimlEndpoint() {
    const res = await fetch(`${this._baseUrl}/twiml`, { method: 'POST' })
    const body = await res.text()
    if (res.status === 403) {
      return { status: 403, signatureValidationActive: true }
    }
    assert.equal(res.status, 200, `Unexpected /twiml status ${res.status}`)
    assert.equal(body.includes('<ConversationRelay'), true, 'Missing <ConversationRelay> tag')
    assert.equal(body.includes('/twiml/handoff'), true, 'Missing /twiml/handoff action URL')
    return { status: 200, signatureValidationActive: false, hasConversationRelay: true }
  }

  async _checkLiveWebSocketFlow() {
    const ws = new WebSocket(this._wsUrl)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket connect timeout (15s)')), 15000)
      ws.once('open', () => {
        clearTimeout(timer)
        resolve()
      })
      ws.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    try {
      const callSid = `VERIFY_${Date.now()}`
      ws.send(JSON.stringify({ type: 'setup', callSid, from: '+14155550199', to: 'relayops-hotline' }))

      const started = Date.now()
      const probeReply = await this._sendAndCollect(ws, {
        type: 'prompt',
        voicePrompt: 'Can you probe example.com right now?',
        last: true
      })
      const probeLatencyMs = Date.now() - started
      assert.equal(probeReply.text.length > 10, true, 'Empty agent response on live WS')

      ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: probeReply.text.slice(0, 20) }))

      const dtmfReply = await this._sendAndCollect(ws, { type: 'dtmf', digit: '1' })
      assert.equal(dtmfReply.text.toLowerCase().includes('keypad one'), true, 'DTMF 1 check failed')

      return {
        wsUrl: this._wsUrl,
        probeLatencyMs,
        interruptibleFrame: probeReply.interruptibleSeen,
        sampleReply: probeReply.text.slice(0, 140)
      }
    } finally {
      ws.close()
    }
  }

  _sendAndCollect(ws, frame) {
    return new Promise((resolve, reject) => {
      let text = ''
      let interruptibleSeen = false
      const timer = setTimeout(() => reject(new Error('Timed out waiting for live WS turn (20s)')), 20000)
      const handler = (raw) => {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'text') {
          text += msg.token || ''
          if (msg.interruptible === true) {
            interruptibleSeen = true
          }
          if (msg.last) {
            clearTimeout(timer)
            ws.off('message', handler)
            resolve({ text: text.trim(), interruptibleSeen })
          }
        }
      }
      ws.on('message', handler)
      ws.send(JSON.stringify(frame))
    })
  }
}

const targetUrl = process.argv[2]
if (!targetUrl) {
  console.error('Usage: node scripts/verify_live_deploy.mjs https://<your-service>.onrender.com')
  process.exit(1)
}

const verifier = new LiveDeploymentVerifier(targetUrl)
verifier.run().catch((err) => {
  console.error('LIVE VERIFICATION FAILED:', err.message)
  process.exit(1)
})

