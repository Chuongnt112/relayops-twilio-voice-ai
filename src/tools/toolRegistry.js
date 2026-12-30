/**
 * Registry exposing callable incident-operations tools to both streaming LLM
 * gateways and the zero-key fallback triage engine.
 */
export class VoiceToolRegistry {
  constructor(incidentStore, endpointProbeTool, twilioRestClient) {
    this._incidents = incidentStore
    this._probe = endpointProbeTool
    this._twilio = twilioRestClient
  }

  /**
   * Return OpenAI-compatible function tool schemas for LLM tool calling.
   */
  getToolSchemas() {
    return [
      {
        type: 'function',
        function: {
          name: 'create_incident',
          description: 'Open a new on-call incident ticket when a caller reports an outage or bug.',
          parameters: {
            type: 'object',
            required: ['service', 'summary', 'severity'],
            properties: {
              service: { type: 'string', description: 'Affected service or API name' },
              summary: { type: 'string', description: 'Concise description of caller symptoms' },
              severity: { type: 'string', enum: ['SEV-1', 'SEV-2', 'SEV-3'] },
              region: { type: 'string', description: 'Cloud region or geography if mentioned' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'probe_endpoint_health',
          description: 'Run a live HTTPS health probe against a public website or API domain mentioned by the caller.',
          parameters: {
            type: 'object',
            required: ['target'],
            properties: {
              target: { type: 'string', description: 'Public domain or HTTPS URL to check' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'lookup_incident',
          description: 'Look up an incident ticket by ID (e.g. INC-1001) or list currently open incidents.',
          parameters: {
            type: 'object',
            properties: {
              incidentId: { type: 'string', description: 'Optional ticket ID like INC-1001 or 1001' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'escalate_incident',
          description: 'Escalate an incident to SEV-1 and send an on-call SMS alert card.',
          parameters: {
            type: 'object',
            required: ['incidentId'],
            properties: {
              incidentId: { type: 'string', description: 'Incident ID to escalate' },
              reason: { type: 'string', description: 'Reason for immediate escalation' }
            }
          }
        }
      }
    ]
  }

  /**
   * Execute a named voice tool safely with session context.
   */
  async execute(toolName, rawArgs = {}, session = null) {
    if (toolName === 'create_incident') {
      const incident = this._incidents.create({
        service: rawArgs.service,
        summary: rawArgs.summary,
        severity: rawArgs.severity,
        region: rawArgs.region,
        reporterPhone: session?.from,
        callSid: session?.callSid
      })
      const sms = await this._twilio.sendIncidentSms(
        session?.from,
        `[RelayOps ${incident.severity}] ${incident.id} opened for ${incident.service}: ${incident.summary}`
      )
      return { ok: true, incident, sms }
    }

    if (toolName === 'probe_endpoint_health') {
      return await this._probe.probe(rawArgs.target)
    }

    if (toolName === 'lookup_incident') {
      if (rawArgs.incidentId) {
        const incident = this._incidents.findById(rawArgs.incidentId)
        return incident
          ? { ok: true, incident }
          : { ok: false, error: `No incident found matching ${rawArgs.incidentId}` }
      }
      const openIncidents = this._incidents.listOpen()
      return { ok: true, openCount: openIncidents.length, incidents: openIncidents.slice(0, 5) }
    }

    if (toolName === 'escalate_incident') {
      const targetId = rawArgs.incidentId || session?.activeIncidentId || 'INC-1001'
      const incident = this._incidents.escalate(targetId, rawArgs.reason)
      if (!incident) {
        return { ok: false, error: `Could not find incident ${targetId}` }
      }
      const sms = await this._twilio.sendIncidentSms(
        null,
        `[ESCALATED SEV-1] ${incident.id} (${incident.service}): ${rawArgs.reason || incident.summary}`
      )
      return { ok: true, incident, sms }
    }

    return { ok: false, error: `Unknown tool: ${String(toolName)}` }
  }
}

