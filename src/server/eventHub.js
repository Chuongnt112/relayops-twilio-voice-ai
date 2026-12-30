/**
 * Publishes live call telemetry, transcripts, barge-in metrics, and tool
 * execution events over Server-Sent Events (SSE) to the browser dashboard.
 */
export class TelemetryEventHub {
  constructor() {
    this._clients = new Set()
    this._recentEvents = []
  }

  /**
   * Register an HTTP response stream as an SSE subscriber.
   */
  subscribe(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    })
    res.write('event: connected\ndata: {"status":"live"}\n\n')
    for (const item of this._recentEvents.slice(-15)) {
      res.write(`event: ${item.event}\ndata: ${JSON.stringify(item.payload)}\n\n`)
    }
    this._clients.add(res)
    res.on('close', () => {
      this._clients.delete(res)
    })
  }

  /**
   * Broadcast a named event to all connected Mission Control dashboards.
   */
  broadcast(event, payload) {
    const entry = { event, payload, timestamp: new Date().toISOString() }
    this._recentEvents.push(entry)
    if (this._recentEvents.length > 60) {
      this._recentEvents.shift()
    }
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const client of this._clients) {
      try {
        client.write(frame)
      } catch {
        this._clients.delete(client)
      }
    }
  }

  /**
   * Close all SSE client streams cleanly on server shutdown.
   */
  closeAll() {
    for (const client of this._clients) {
      try {
        client.end()
      } catch {
        // Ignore already-closed streams.
      }
    }
    this._clients.clear()
  }
}

