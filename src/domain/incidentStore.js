import fs from 'node:fs'
import path from 'node:path'

/**
 * Persists structured on-call incidents with monotonic INC-xxxx IDs.
 * Supports atomic JSON persistence or pure in-memory execution for unit tests.
 */
export class IncidentStore {
  constructor(storagePath = null) {
    this._storagePath = storagePath
    this._incidents = this._loadInitialIncidents()
  }

  /**
   * Return all incidents sorted with newest first.
   */
  listAll() {
    return [...this._incidents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * Return non-resolved incidents sorted by severity then recency.
   */
  listOpen() {
    const rank = { 'SEV-1': 1, 'SEV-2': 2, 'SEV-3': 3 }
    return this._incidents
      .filter((item) => item.status !== 'RESOLVED')
      .sort((a, b) => (rank[a.severity] || 9) - (rank[b.severity] || 9))
  }

  /**
   * Lookup an incident by exact ID (INC-1001) or numeric suffix (1001).
   */
  findById(rawId) {
    const cleaned = String(rawId || '').trim().toUpperCase()
    const normalized = /^\d+$/.test(cleaned) ? `INC-${cleaned}` : cleaned
    return this._incidents.find((item) => item.id === normalized) || null
  }

  /**
   * Create and persist a new incident ticket.
   */
  create({ service, summary, severity = 'SEV-2', region = 'global', reporterPhone = 'unknown', callSid = '' }) {
    const nextNumber = this._nextSequenceNumber()
    const now = new Date().toISOString()
    const incident = {
      id: `INC-${nextNumber}`,
      service: String(service || 'core-api').trim(),
      summary: String(summary || 'Reported service degradation').trim(),
      severity: this._normalizeSeverity(severity),
      region: String(region || 'global').trim(),
      status: 'OPEN',
      owner: 'On-Call SRE Primary',
      reporterPhone: String(reporterPhone || 'unknown'),
      callSid: String(callSid || ''),
      escalated: false,
      createdAt: now,
      updatedAt: now,
      timeline: [
        {
          timestamp: now,
          event: `Opened via RelayOps Voice Hotline (${this._normalizeSeverity(severity)})`
        }
      ]
    }
    this._incidents.push(incident)
    this._persist()
    return incident
  }

  /**
   * Escalate an existing incident to SEV-1 and append an audit note.
   */
  escalate(rawId, reason = 'Caller requested immediate on-call escalation') {
    const incident = this.findById(rawId)
    if (!incident) {
      return null
    }
    const now = new Date().toISOString()
    incident.severity = 'SEV-1'
    incident.status = 'ESCALATED'
    incident.escalated = true
    incident.updatedAt = now
    incident.timeline.push({ timestamp: now, event: `Escalated: ${reason}` })
    this._persist()
    return incident
  }

  _nextSequenceNumber() {
    const maxNum = this._incidents.reduce((highest, item) => {
      const match = String(item.id).match(/(\d+)$/)
      return match ? Math.max(highest, Number(match[1])) : highest
    }, 1000)
    return maxNum + 1
  }

  _normalizeSeverity(raw) {
    const text = String(raw || '').toUpperCase()
    if (text.includes('1') || text.includes('CRIT') || text.includes('OUTAGE')) {
      return 'SEV-1'
    }
    if (text.includes('3') || text.includes('LOW') || text.includes('MINOR')) {
      return 'SEV-3'
    }
    return 'SEV-2'
  }

  _loadInitialIncidents() {
    if (this._storagePath && fs.existsSync(this._storagePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this._storagePath, 'utf-8'))
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed
        }
      } catch {
        // Fall through to clean seed state if storage file is unreadable.
      }
    }
    return this._seedIncidents()
  }

  _seedIncidents() {
    const now = new Date().toISOString()
    return [
      {
        id: 'INC-1001',
        service: 'checkout-gateway',
        summary: 'Elevated 502 error rate reported on Southeast Asia edge nodes',
        severity: 'SEV-1',
        region: 'ap-southeast-1',
        status: 'INVESTIGATING',
        owner: 'Payments SRE Rotation',
        reporterPhone: 'monitoring-bot',
        callSid: 'SEED-1001',
        escalated: true,
        createdAt: now,
        updatedAt: now,
        timeline: [{ timestamp: now, event: 'Auto-detected latency spike > 2500ms' }]
      },
      {
        id: 'INC-1002',
        service: 'webhook-dispatcher',
        summary: 'Retry queue depth above 4,000 events due to downstream timeout',
        severity: 'SEV-2',
        region: 'us-east-1',
        status: 'OPEN',
        owner: 'Platform Messaging SRE',
        reporterPhone: 'monitoring-bot',
        callSid: 'SEED-1002',
        escalated: false,
        createdAt: now,
        updatedAt: now,
        timeline: [{ timestamp: now, event: 'Alert triggered by Prometheus watchdog' }]
      }
    ]
  }

  _persist() {
    if (!this._storagePath) {
      return
    }
    fs.mkdirSync(path.dirname(this._storagePath), { recursive: true })
    const tempPath = `${this._storagePath}.tmp`
    fs.writeFileSync(tempPath, JSON.stringify(this._incidents, null, 2) + '\n', 'utf-8')
    fs.renameSync(tempPath, this._storagePath)
  }
}

