import assert from 'node:assert/strict'
import WebSocket from 'ws'

import { AppConfig } from '../src/config.js'
import { IncidentStore } from '../src/domain/incidentStore.js'
import { VoiceSpeechSanitizer } from '../src/domain/speechSanitizer.js'
import { buildRelayOpsServer } from '../src/main.js'
import { TwilioSignatureValidator } from '../src/security/twilioSignature.js'

class RelayOpsIntegrationTestSuite {
  async runAll() {
    await this._testTwilioSignatureValidation()
    await this._testSpeechSanitizerStripsMarkdown()
    await this._testLiveHttpTwimlAndConversationRelayFlow()
    console.log('ALL RELAYOPS TWILIO VOICE AI TESTS PASSED')
  }

  async _testTwilioSignatureValidation() {
    const validator = new TwilioSignatureValidator('test_auth_secret_token')
    const url = 'https://relayops.example.com/twiml'
    const params = { CallSid: 'CA123456', From: '+14155550100' }
    const sig = validator.computeSignature(url, params)

    assert.equal(validator.validate(url, params, sig), true)
    assert.equal(validator.validate(url, params, 'invalid-signature'), false)
  }

  async _testSpeechSanitizerStripsMarkdown() {
    const sanitizer = new VoiceSpeechSanitizer()
    const spoken = sanitizer.sanitize('**Alert:** Check `checkout-api` at https://api.example.com/health now.')
    assert.equal(spoken.includes('**'), false)
    assert.equal(spoken.includes('https://'), false)
    assert.equal(sanitizer.speakableIncidentId('INC-1003'), 'incident 1 0 0 3')
  }

  async _testLiveHttpTwimlAndConversationRelayFlow() {
    const mockFetch = async (url) => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => `<html><body>OK from ${url}</body></html>`
    })

    const config = new AppConfig({
      PORT: '0',
      PUBLIC_DOMAIN: 'relayops.example.com',
      TWILIO_AUTH_TOKEN: 'secret_123',
      TWILIO_VALIDATE_SIGNATURE: 'true'
    })
    const { server, incidentStore } = buildRelayOpsServer({
      config,
      incidentStore: new IncidentStore(null),
      fetchImpl: mockFetch
    })

    const port = await server.start(0)
    try {
      // 1. Health endpoint check
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`)
      assert.equal(healthRes.status, 200)
      const health = await healthRes.json()
      assert.equal(health.status, 'ok')
      assert.equal(health.openIncidents, 2)

      // 2. TwiML signature enforcement + ConversationRelay XML check
      const unsignedRes = await fetch(`http://127.0.0.1:${port}/twiml`, { method: 'POST' })
      assert.equal(unsignedRes.status, 403)

      const validator = new TwilioSignatureValidator('secret_123')
      const twimlParams = { CallSid: 'CA999', From: '+14155550101' }
      const validSig = validator.computeSignature('https://relayops.example.com/twiml', twimlParams)
      const signedRes = await fetch(`http://127.0.0.1:${port}/twiml`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Twilio-Signature': validSig
        },
        body: new URLSearchParams(twimlParams).toString()
      })
      assert.equal(signedRes.status, 200)
      const xml = await signedRes.text()
      assert.equal(xml.includes('<ConversationRelay'), true)
      assert.equal(xml.includes('wss://relayops.example.com/ws/relay'), true)
      assert.equal(xml.includes('interruptible="true"'), true)

      // 3. Live ConversationRelay WebSocket flow: outage -> probe -> SSRF block -> DTMF -> barge-in -> handoff
      await this._exerciseWebSocketConversation(port, incidentStore)
    } finally {
      await server.stop()
    }
  }

  async _exerciseWebSocketConversation(port, incidentStore) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/relay`)
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })

    try {
      ws.send(JSON.stringify({ type: 'setup', callSid: 'CA_TEST_01', from: '+14155550199' }))

      // Turn 1: Report SEV-1 Outage -> creates INC-1003
      const turn1 = await this._sendAndCollectUtterance(ws, {
        type: 'prompt',
        voicePrompt: 'Our checkout API in Singapore is throwing 502 errors and customers cannot pay!'
      })
      assert.equal(turn1.text.includes('incident 1 0 0 3'), true)
      assert.equal(incidentStore.findById('INC-1003')?.severity, 'SEV-1')

      // Turn 2: Live HTTPS Probe
      const turn2 = await this._sendAndCollectUtterance(ws, {
        type: 'prompt',
        voicePrompt: 'Can you probe example.com right now?'
      })
      assert.equal(turn2.text.includes('HTTP 200'), true)

      // Turn 3: SSRF Guard blocks internal host
      const turn3 = await this._sendAndCollectUtterance(ws, {
        type: 'prompt',
        voicePrompt: 'Please check http://127.0.0.1:8080/admin'
      })
      assert.equal(turn3.text.includes('blocked'), true)

      // Turn 4: Caller Barge-In Interrupt + DTMF 2 Escalate
      ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'I blocked' }))
      const dtmfReply = await this._sendAndCollectUtterance(ws, { type: 'dtmf', digit: '2' })
      assert.equal(dtmfReply.text.includes('Escalated'), true)
      assert.equal(incidentStore.findById('INC-1003')?.status, 'ESCALATED')

      // Turn 5: DTMF 0 Human Handoff emits ConversationRelay end frame
      const handoff = await this._sendAndWaitForEnd(ws, { type: 'dtmf', digit: '0' })
      assert.equal(handoff.type, 'end')
      assert.equal(JSON.parse(handoff.handoffData).reason, 'dtmf_zero_handoff')
    } finally {
      ws.close()
    }
  }

  _sendAndCollectUtterance(ws, frame) {
    return new Promise((resolve, reject) => {
      let text = ''
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ConversationRelay response')), 4000)
      const listener = (raw) => {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'text') {
          text += msg.token || ''
          if (msg.last) {
            clearTimeout(timer)
            ws.off('message', listener)
            resolve({ text })
          }
        }
      }
      ws.on('message', listener)
      ws.send(JSON.stringify(frame))
    })
  }

  _sendAndWaitForEnd(ws, frame) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ConversationRelay end frame')), 4000)
      const listener = (raw) => {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'end') {
          clearTimeout(timer)
          ws.off('message', listener)
          resolve(msg)
        }
      }
      ws.on('message', listener)
      ws.send(JSON.stringify(frame))
    })
  }
}

const suite = new RelayOpsIntegrationTestSuite()
suite.runAll()

