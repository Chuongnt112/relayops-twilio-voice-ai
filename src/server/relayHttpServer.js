import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { WebSocketServer } from 'ws'

/**
 * Combined HTTP + WebSocket server exposing Twilio TwiML webhooks,
 * ConversationRelay wss:// streams, REST APIs, SSE telemetry, and UI assets.
 */
export class RelayHttpServer {
  constructor({
    config,
    twimlBuilder,
    signatureValidator,
    outboundCallGuard,
    orchestrator,
    incidentStore,
    twilioRestClient,
    eventHub,
    publicDir
  }) {
    this._config = config
    this._twiml = twimlBuilder
    this._validator = signatureValidator
    this._outboundGuard = outboundCallGuard
    this._orchestrator = orchestrator
    this._incidents = incidentStore
    this._twilio = twilioRestClient
    this._hub = eventHub
    this._publicDir = publicDir
    this._server = null
    this._wss = null
  }

  /**
   * Start listening on the requested port and attach the /ws/relay socket path.
   */
  start(port = this._config.port) {
    this._server = http.createServer((req, res) => {
      this._routeHttp(req, res).catch((error) => {
        this._sendJson(res, 500, { error: error.message })
      })
    })
    this._wss = new WebSocketServer({ server: this._server, path: '/ws/relay' })
    this._wss.on('connection', (ws) => {
      this._orchestrator.attachSocket(ws)
    })
    return new Promise((resolve) => {
      this._server.listen(port, () => {
        const address = this._server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  /**
   * Gracefully shut down WebSocket connections, SSE clients, and HTTP listener.
   */
  async stop() {
    this._hub.closeAll()
    if (this._wss) {
      await new Promise((resolve) => this._wss.close(() => resolve()))
      this._wss = null
    }
    if (this._server) {
      await new Promise((resolve) => this._server.close(() => resolve()))
      this._server = null
    }
  }

  async _routeHttp(req, res) {
    const parsedUrl = new URL(req.url || '/', 'http://localhost')
    const pathname = parsedUrl.pathname

    if (req.method === 'OPTIONS') {
      res.writeHead(204, this._corsHeaders())
      res.end()
      return
    }

    if (req.method === 'GET' && pathname === '/health') {
      return this._sendJson(res, 200, {
        status: 'ok',
        service: 'relayops-twilio-voice-ai',
        llmMode: this._config.hasLlmCredentials() ? `remote:${this._config.llmModel}` : 'deterministic-zero-key',
        twilioLiveConfigured: this._config.hasTwilioCredentials(),
        hotlineNumber: this._config.twilioPhoneNumber || '',
        outboundPasscodeRequired: this._outboundGuard ? this._outboundGuard.requiresPasscode() : false,
        activeSessions: this._orchestrator.listActiveSessions().length,
        openIncidents: this._incidents.listOpen().length
      })
    }

    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/twiml') {
      return await this._handleTwimlWebhook(req, res, pathname)
    }

    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/twiml/handoff') {
      return await this._handleHandoffWebhook(req, res, pathname)
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      this._hub.subscribe(res)
      return
    }

    if (req.method === 'GET' && pathname === '/api/incidents') {
      return this._sendJson(res, 200, { incidents: this._incidents.listAll() })
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      return this._sendJson(res, 200, { sessions: this._orchestrator.listActiveSessions() })
    }

    if (req.method === 'POST' && pathname === '/api/calls/outbound') {
      const body = await this._readJsonBody(req)
      if (this._outboundGuard) {
        const provided = body.passcode || req.headers['x-relayops-passcode'] || ''
        const decision = this._outboundGuard.authorize(provided)
        if (!decision.allowed) {
          return this._sendJson(res, decision.statusCode, { error: decision.reason })
        }
      }
      const webhookUrl = `${this._config.resolvePublicBaseUrl(req.headers.host || '')}/twiml`
      try {
        const result = await this._twilio.triggerOutboundCall(body.to, webhookUrl)
        return this._sendJson(res, 200, result)
      } catch (error) {
        return this._sendJson(res, 400, { error: error.message })
      }
    }

    if (req.method === 'POST' && /^\/api\/incidents\/[^/]+\/escalate$/.test(pathname)) {
      const incidentId = decodeURIComponent(pathname.split('/')[3])
      const body = await this._readJsonBody(req)
      const updated = this._incidents.escalate(incidentId, body.reason || 'Escalated from Mission Control UI')
      if (!updated) {
        return this._sendJson(res, 404, { error: `Incident ${incidentId} not found` })
      }
      this._hub.broadcast('tool.executed', {
        callSid: 'DASHBOARD',
        name: 'escalate_incident',
        args: { incidentId },
        result: { ok: true, incident: updated }
      })
      return this._sendJson(res, 200, { incident: updated })
    }

    if (req.method === 'GET') {
      return this._serveStaticAsset(pathname, res)
    }

    return this._sendJson(res, 404, { error: 'Not Found' })
  }

  async _handleTwimlWebhook(req, res, pathname) {
    const rawBody = req.method === 'POST' ? await this._readRawBody(req) : ''
    const formParams = Object.fromEntries(new URLSearchParams(rawBody))

    if (this._config.validateSignature) {
      const proto = req.headers['x-forwarded-proto'] || 'https'
      const host = this._config.publicDomain || req.headers.host || ''
      const fullUrl = `${proto}://${host}${pathname}`
      const valid = this._validator.validate(fullUrl, formParams, req.headers['x-twilio-signature'])
      if (!valid) {
        return this._sendJson(res, 403, { error: 'Invalid X-Twilio-Signature' })
      }
    }

    const xml = this._twiml.buildConversationRelayXml({
      requestHostHeader: req.headers.host || '',
      callerFrom: formParams.From || ''
    })
    res.writeHead(200, {
      'Content-Type': 'text/xml; charset=utf-8',
      ...this._corsHeaders()
    })
    res.end(xml)
  }

  async _handleHandoffWebhook(req, res, pathname) {
    const rawBody = req.method === 'POST' ? await this._readRawBody(req) : ''
    const formParams = Object.fromEntries(new URLSearchParams(rawBody))

    if (this._config.validateSignature) {
      const proto = req.headers['x-forwarded-proto'] || 'https'
      const host = this._config.publicDomain || req.headers.host || ''
      const fullUrl = `${proto}://${host}${pathname}`
      const valid = this._validator.validate(fullUrl, formParams, req.headers['x-twilio-signature'])
      if (!valid) {
        return this._sendJson(res, 403, { error: 'Invalid X-Twilio-Signature' })
      }
    }

    let handoffData = {}
    if (formParams.HandoffData) {
      try {
        handoffData = JSON.parse(formParams.HandoffData)
      } catch {
        handoffData = { raw: formParams.HandoffData }
      }
    }

    this._hub.broadcast('call.handoff', {
      callSid: formParams.CallSid || handoffData.callSid || 'unknown',
      handoffData,
      timestamp: new Date().toISOString()
    })

    const xml = this._twiml.buildHandoffResponseXml({
      handoffData,
      oncallPhone: this._config.oncallEscalationPhone
    })
    res.writeHead(200, {
      'Content-Type': 'text/xml; charset=utf-8',
      ...this._corsHeaders()
    })
    res.end(xml)
  }

  _serveStaticAsset(pathname, res) {
    const targetFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    const resolved = path.resolve(this._publicDir, targetFile)
    if (!resolved.startsWith(path.resolve(this._publicDir)) || !fs.existsSync(resolved)) {
      return this._sendJson(res, 404, { error: 'Asset not found' })
    }
    const ext = path.extname(resolved).toLowerCase()
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.json': 'application/json; charset=utf-8'
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' })
    res.end(fs.readFileSync(resolved))
  }

  _readRawBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
      req.on('error', reject)
    })
  }

  async _readJsonBody(req) {
    const raw = await this._readRawBody(req)
    if (!raw.trim()) {
      return {}
    }
    try {
      return JSON.parse(raw)
    } catch {
      return {}
    }
  }

  _corsHeaders() {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Twilio-Signature'
    }
  }

  _sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      ...this._corsHeaders()
    })
    res.end(JSON.stringify(payload))
  }
}

