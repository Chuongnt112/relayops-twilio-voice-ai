/**
 * Zero-key conversational voice triage engine implementing the same
 * generateTurn() contract as external streaming LLM gateways. Ensures local
 * demos, tests, and fallback calls stay natural, fast, and tool-backed.
 */
export class DeterministicVoiceGateway {
  constructor(toolRegistry, speechSanitizer) {
    this._tools = toolRegistry
    this._sanitizer = speechSanitizer
  }

  /**
   * Process one caller turn, invoking live tools and streaming spoken clauses.
   */
  async generateTurn({ session, userText, signal, onToken, onTool }) {
    const text = String(userText || '').trim()
    const lower = text.toLowerCase()

    if (this._wantsHumanHandoff(lower)) {
      const responseText = 'Understood. Connecting you to our on-call engineering lead with your full call context now.'
      await this._streamClauses(responseText, signal, onToken)
      return {
        text: responseText,
        handoff: {
          reason: 'caller_requested_human',
          activeIncidentId: session.activeIncidentId,
          callSid: session.callSid
        }
      }
    }

    const probeTarget = this._extractProbeTarget(text)
    if (probeTarget) {
      const probeResult = await this._tools.execute('probe_endpoint_health', { target: probeTarget }, session)
      onTool?.('probe_endpoint_health', { target: probeTarget }, probeResult)
      const reply = this._formatProbeReply(probeTarget, probeResult)
      await this._streamClauses(reply, signal, onToken)
      return { text: reply, handoff: null }
    }

    if (/\b(escalate|page|urgent|sev[\s-]?1|emergency)\b/i.test(lower) && !/\b(down|error|502|500|broken|outage|failing)\b/i.test(lower)) {
      const idMatch = text.match(/(?:inc[-\s]?)?(\d{4})/i)
      const targetId = idMatch ? `INC-${idMatch[1]}` : (session.activeIncidentId || 'INC-1001')
      const escResult = await this._tools.execute(
        'escalate_incident',
        { incidentId: targetId, reason: text },
        session
      )
      onTool?.('escalate_incident', { incidentId: targetId, reason: text }, escResult)
      const reply = escResult.ok
        ? `Done. I escalated ${this._sanitizer.speakableIncidentId(escResult.incident.id)} for ${escResult.incident.service} to severity one and triggered an on-call alert. Should I connect you to the lead engineer or check an endpoint?`
        : `I could not locate ticket ${targetId}. Tell me the four-digit incident number or press one to hear all open incidents.`
      await this._streamClauses(reply, signal, onToken)
      return { text: reply, handoff: null }
    }

    if (/\b(status|lookup|check ticket|open incident|active incident|list|what.*open|100\d)\b/i.test(lower)) {
      const idMatch = text.match(/(?:inc[-\s]?)?(\d{4})/i)
      const args = idMatch ? { incidentId: `INC-${idMatch[1]}` } : {}
      const lookup = await this._tools.execute('lookup_incident', args, session)
      onTool?.('lookup_incident', args, lookup)
      const reply = this._formatLookupReply(lookup)
      await this._streamClauses(reply, signal, onToken)
      return { text: reply, handoff: null }
    }

    if (/\b(down|outage|502|503|500|broken|failing|crash|slow|timeout|latency|cannot pay|can't pay|bug|incident|error)\b/i.test(lower)) {
      const severity = /\b(502|503|500|outage|down|cannot pay|can't pay|critical|sev[\s-]?1|crash)\b/i.test(lower)
        ? 'SEV-1'
        : 'SEV-2'
      const service = this._extractServiceName(text)
      const region = this._extractRegion(text)
      const args = { service, summary: text, severity, region }
      const created = await this._tools.execute('create_incident', args, session)
      onTool?.('create_incident', args, created)
      const speakId = this._sanitizer.speakableIncidentId(created.incident.id)
      const reply = `Got it. I opened ${speakId} at severity ${severity.slice(-1)} for ${service} in ${region}. Would you like me to run a live health probe on your endpoint or escalate to the on-call lead?`
      await this._streamClauses(reply, signal, onToken)
      return { text: reply, handoff: null }
    }

    const fallback = 'RelayOps Dispatch is listening. You can report an outage, ask me to probe any public domain, or say check open incidents.'
    await this._streamClauses(fallback, signal, onToken)
    return { text: fallback, handoff: null }
  }

  async _streamClauses(fullText, signal, onToken) {
    const clauses = this._sanitizer.splitIntoClauses(fullText)
    for (const clause of clauses) {
      if (signal?.aborted) {
        return
      }
      onToken?.(`${clause} `)
    }
  }

  _wantsHumanHandoff(lowerText) {
    return /\b(human|representative|transfer|connect me|real person|operator|agent)\b/i.test(lowerText)
  }

  _extractProbeTarget(text) {
    const urlMatch = text.match(/https?:\/\/[^\s,]+/i)
    if (urlMatch) {
      return urlMatch[0]
    }
    const domainMatch = text.match(/\b((?:[a-z0-9-]+\.)+(?:com|io|dev|org|net|ai|app|cloud|co))\b/i)
    if (domainMatch && /\b(probe|ping|check|test|health|status|reach|up|url|site|api|domain)\b/i.test(text)) {
      return domainMatch[1]
    }
    return null
  }

  _extractServiceName(text) {
    const match = text.match(/\b([a-z0-9-]+(?:\s+(?:api|gateway|service|checkout|auth|payments?|database|webhook|portal)))\b/i)
    if (match) {
      return match[1].toLowerCase().replace(/\s+/g, '-')
    }
    return 'production-api'
  }

  _extractRegion(text) {
    const regionMap = [
      [/singapore|southeast asia|ap-southeast/i, 'ap-southeast-1'],
      [/tokyo|japan|ap-northeast/i, 'ap-northeast-1'],
      [/europe|frankfurt|london|eu-/i, 'eu-central-1'],
      [/us east|virginia|new york|us-east/i, 'us-east-1'],
      [/us west|california|oregon|us-west/i, 'us-west-2']
    ]
    for (const [pattern, code] of regionMap) {
      if (pattern.test(text)) {
        return code
      }
    }
    return 'global'
  }

  _formatProbeReply(target, result) {
    if (result.blocked) {
      return `I blocked the probe to ${target} because RelayOps security policy restricts internal or private network addresses. Give me a public domain instead.`
    }
    if (!result.ok) {
      return `Live probe to ${target} failed with ${result.statusCode ? `HTTP ${result.statusCode}` : result.error}. Should I open a severity one incident right now?`
    }
    return `Live probe to ${target} succeeded with HTTP ${result.statusCode} in ${result.latencyMs} milliseconds, status ${result.health.toLowerCase()}. Do you want me to log a ticket anyway?`
  }

  _formatLookupReply(lookup) {
    if (!lookup.ok) {
      return `${lookup.error}. Say list open incidents or tell me what service is failing.`
    }
    if (lookup.incident) {
      const inc = lookup.incident
      return `${this._sanitizer.speakableIncidentId(inc.id)} is ${inc.severity} and currently ${inc.status.toLowerCase()} for ${inc.service}. ${inc.summary}. Press two to escalate it now.`
    }
    if (!lookup.incidents || lookup.incidents.length === 0) {
      return 'There are currently zero open incidents. All monitored services look green.'
    }
    const top = lookup.incidents[0]
    return `There are ${lookup.openCount} open incidents. Highest priority is ${this._sanitizer.speakableIncidentId(top.id)}, a ${top.severity} on ${top.service}. Say escalate or tell me a ticket number for details.`
  }
}

