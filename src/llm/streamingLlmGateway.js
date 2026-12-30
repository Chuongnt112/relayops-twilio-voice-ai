/**
 * Streaming LLM gateway supporting any OpenAI-compatible Chat Completions API
 * (Groq free tier, Google Gemini OpenAI endpoint, or OpenAI) with live tool
 * execution, AbortSignal barge-in cancellation, and automatic fallback.
 */
export class OpenAiCompatibleLlmGateway {
  constructor({ config, toolRegistry, speechSanitizer, fallbackGateway, fetchImpl = globalThis.fetch.bind(globalThis) }) {
    this._config = config
    this._tools = toolRegistry
    this._sanitizer = speechSanitizer
    this._fallback = fallbackGateway
    this._fetch = fetchImpl
  }

  /**
   * Generate a low-latency spoken response turn with optional tool execution.
   */
  async generateTurn(params) {
    if (!this._config.hasLlmCredentials()) {
      return await this._fallback.generateTurn(params)
    }

    try {
      return await this._runRemoteToolLoop(params)
    } catch (error) {
      if (params.signal?.aborted) {
        return { text: '', handoff: null }
      }
      console.warn(`Remote LLM error, falling back cleanly: ${error.message}`)
      return await this._fallback.generateTurn(params)
    }
  }

  async _runRemoteToolLoop({ session, signal, onToken, onTool }) {
    const messages = [
      { role: 'system', content: this._buildSystemPrompt() },
      ...session.messages.slice(-12)
    ]

    for (let round = 0; round < 3; round += 1) {
      if (signal?.aborted) {
        return { text: '', handoff: null }
      }

      const turnResult = await this._streamCompletion({ messages, signal, onToken })
      if (!turnResult.toolCalls.length) {
        return { text: turnResult.text, handoff: null }
      }

      messages.push({
        role: 'assistant',
        content: turnResult.text || '',
        tool_calls: turnResult.toolCalls
      })

      for (const call of turnResult.toolCalls) {
        const cue = this._spokenToolCue(call.function.name)
        if (cue && !signal?.aborted) {
          onToken?.(`${cue} `)
        }
        const parsedArgs = this._safeJsonParse(call.function.arguments)
        const result = await this._tools.execute(call.function.name, parsedArgs, session)
        onTool?.(call.function.name, parsedArgs, result)
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.function.name,
          content: JSON.stringify(result)
        })
      }
    }

    const closing = 'I logged those updates. What else do you need me to check?'
    onToken?.(closing)
    return { text: closing, handoff: null }
  }

  async _streamCompletion({ messages, signal, onToken }) {
    const requestPayload = {
      model: this._config.llmModel,
      messages,
      tools: this._tools.getToolSchemas(),
      tool_choice: 'auto',
      temperature: 0.35,
      max_tokens: 320,
      stream: true
    }
    if (this._config.llmReasoningEffort && this._config.llmBaseUrl.includes('generativelanguage.googleapis.com')) {
      requestPayload.reasoning_effort = this._config.llmReasoningEffort
    }

    const response = await this._fetch(`${this._config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this._config.llmApiKey}`
      },
      body: JSON.stringify(requestPayload)
    })

    if (!response.ok || !response.body) {
      throw new Error(`LLM upstream HTTP ${response.status}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ''
    let clauseBuffer = ''
    let fullText = ''
    const toolCallMap = new Map()

    while (true) {
      const { value, done } = await reader.read()
      if (done || signal?.aborted) {
        break
      }
      sseBuffer += decoder.decode(value, { stream: true })
      const lines = sseBuffer.split('\n')
      sseBuffer = lines.pop() || ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) {
          continue
        }
        const dataStr = trimmed.slice(5).trim()
        if (dataStr === '[DONE]') {
          continue
        }
        const parsed = this._safeJsonParse(dataStr)
        const delta = parsed?.choices?.[0]?.delta
        if (!delta) {
          continue
        }

        if (delta.content) {
          clauseBuffer += delta.content
          const flushed = this._flushCompleteSentences(clauseBuffer)
          clauseBuffer = flushed.remainder
          for (const spoken of flushed.ready) {
            fullText = fullText ? `${fullText} ${spoken}` : spoken
            onToken?.(`${spoken} `)
          }
        }

        if (Array.isArray(delta.tool_calls)) {
          this._mergeToolCallDeltas(toolCallMap, delta.tool_calls)
        }
      }
    }

    const trailing = this._sanitizer.sanitize(clauseBuffer)
    if (trailing && !signal?.aborted) {
      fullText = fullText ? `${fullText} ${trailing}` : trailing
      onToken?.(trailing)
    }

    return {
      text: fullText.trim(),
      toolCalls: Array.from(toolCallMap.values())
    }
  }

  _flushCompleteSentences(buffer) {
    const ready = []
    let remainder = buffer
    const boundary = /([.!?]\s+)/
    while (boundary.test(remainder)) {
      const match = remainder.match(boundary)
      const splitAt = match.index + match[0].length
      const sentence = this._sanitizer.sanitize(remainder.slice(0, splitAt))
      if (sentence) {
        ready.push(sentence)
      }
      remainder = remainder.slice(splitAt)
    }
    return { ready, remainder }
  }

  _mergeToolCallDeltas(toolCallMap, deltas) {
    for (const item of deltas) {
      const idx = item.index ?? 0
      if (!toolCallMap.has(idx)) {
        toolCallMap.set(idx, {
          id: item.id || `call_${idx}`,
          type: 'function',
          function: { name: '', arguments: '' }
        })
      }
      const existing = toolCallMap.get(idx)
      if (item.id) {
        existing.id = item.id
      }
      if (item.extra_content) {
        existing.extra_content = item.extra_content
      }
      if (item.function?.name) {
        existing.function.name += item.function.name
      }
      if (item.function?.arguments) {
        existing.function.arguments += item.function.arguments
      }
    }
  }

  _spokenToolCue(toolName) {
    const cues = {
      create_incident: 'Logging that now.',
      probe_endpoint_health: 'Running a live probe.',
      lookup_incident: 'Checking open incidents.',
      escalate_incident: 'Escalating now.'
    }
    return cues[toolName] || ''
  }

  _safeJsonParse(raw) {
    try {
      return JSON.parse(raw || '{}')
    } catch {
      return {}
    }
  }

  _buildSystemPrompt() {
    return [
      'You are Maya, the RelayOps Voice Incident Commander answering a live phone hotline.',
      'Speak in warm, concise, human-natural English (1 to 3 short sentences max per reply).',
      'Never use Markdown, bullet points, emojis, or raw URLs because your output is spoken aloud via TTS.',
      'Use tools immediately when a caller reports an outage (create_incident), asks to test a domain (probe_endpoint_health), checks tickets (lookup_incident), or asks to escalate (escalate_incident).',
      'Pronounce incident numbers clearly, for example incident 1 0 0 3.'
    ].join(' ')
  }
}

