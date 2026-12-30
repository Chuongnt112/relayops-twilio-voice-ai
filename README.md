# RelayOps — Autonomous On-Call Incident & Service Dispatch Voice AI Agent

Built for the **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent)**.

**RelayOps** turns any phone into a hands-free SRE Incident Commander powered by **Twilio ConversationRelay** (`<Connect><ConversationRelay>`), real-time streaming LLM tool calling, instant caller barge-in (`interrupt`) cancellation via `AbortController`, DTMF keypad shortcuts, SSRF-protected live HTTPS health probing, and a real-time **Mission Control Dashboard**.

---

## Architecture

```mermaid
flowchart LR
  Caller["Phone Caller / Browser Simulator"] <-->|PSTN / Audio| Twilio["Twilio Voice + ConversationRelay (Deepgram STT + Google TTS)"]
  Twilio -->|POST /twiml + X-Twilio-Signature| Webhook["TwimlResponseBuilder"]
  Twilio <-->|wss://.../ws/relay JSON Frames| Orch["ConversationRelayOrchestrator"]
  Orch <-->|SSE Streaming + AbortSignal| LLM["OpenAiCompatibleLlmGateway (Groq / Gemini / OpenAI + Fallback)"]
  Orch --> Tools["VoiceToolRegistry"]
  Tools --> Inc["IncidentStore (INC-xxxx)"]
  Tools --> Probe["EndpointProbeTool (SSRF Guarded)"]
  Tools --> SMS["TwilioRestClient (SMS + Outbound Calls)"]
  Orch -->|Server-Sent Events| UI["Mission Control Web Dashboard"]
```

---

## Key Capabilities

- **True Low-Latency Streaming over ConversationRelay:** Streams complete spoken sentences (`{ type: "text", token, last }`) as soon as each clause finishes so Twilio TTS begins speaking immediately.
- **Instant Barge-In Cancellation:** On Twilio `{ type: "interrupt", utteranceUntilInterrupt }`, immediately aborts in-flight LLM generation via `AbortController` and records only what the caller actually heard.
- **Real-Time Voice Tool Execution:**
  - `create_incident` — Opens structured `SEV-1/2/3` tickets (`INC-1003`...) and sends an SMS summary card.
  - `probe_endpoint_health` — Runs a real live HTTPS health check (with RFC-1918 / localhost / metadata SSRF protection) and speaks real HTTP status + latency in ms.
  - `lookup_incident` — Queries active tickets by voice or **DTMF key `1`**.
  - `escalate_incident` — Escalates to `SEV-1` by voice or **DTMF key `2`** and triggers an on-call SMS alert.
  - **Human Handoff** — Triggered by voice ("transfer me to a human") or **DTMF key `0`**, emitting Twilio's official `{ type: "end", handoffData }` frame.
- **Zero-Cost Hosting & Free-Tier LLM Ready:** Deploy to Render Free Tier (`render.yaml`) or Docker, configure Groq Free Tier (`llama-3.3-70b-versatile`) or Gemini Free Tier (`gemini-2.5-flash`), or run locally with zero API keys via the built-in Deterministic Triage Engine.
- **Twilio Webhook Security:** Built-in constant-time HMAC-SHA1 `X-Twilio-Signature` validator (`node:crypto`).

---

## Quick Start (`$0` Local Demo)

```bash
npm install
npm test
npm start
```

Open `http://localhost:8080` to test the **Live ConversationRelay Console** (real `/ws/relay` WebSocket frames, live barge-in, DTMF keypad, live HTTPS probe, and Web Speech API mic/TTS).

## Connecting a Live Twilio Number

1. Deploy this repo to Render (free tier using `render.yaml`) or expose localhost with `ngrok http 8080`.
2. Set `PUBLIC_DOMAIN`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and `LLM_API_KEY` (Groq or Gemini free tier) in your environment variables.
3. In **Twilio Console → Phone Numbers → Manage → Active Numbers**, point **"A call comes in"** (Webhook, `HTTP POST`) to:
   ```text
   https://<YOUR_PUBLIC_DOMAIN>/twiml
   ```
4. Call your Twilio number — Maya answers immediately over ConversationRelay!

