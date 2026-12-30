# RelayOps — Autonomous On-Call Incident & Service Dispatch Voice AI Agent

Built for the **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent)**.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Chuongnt112/relayops-twilio-voice-ai)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**RelayOps** turns any phone into a hands-free SRE Incident Commander powered by **Twilio ConversationRelay** (`<Connect action=".../twiml/handoff"><ConversationRelay>`), real-time streaming LLM tool calling, instant caller barge-in (`interrupt`) cancellation via `AbortController`, DTMF keypad shortcuts, SSRF-protected live HTTPS health probing, and a real-time **Mission Control Dashboard** streaming live PSTN call transcripts over SSE.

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
  - **Human Handoff** — Triggered by voice ("transfer me to a human") or **DTMF key `0`**, emitting Twilio's official `{ type: "end", handoffData }` frame and invoking signed `POST /twiml/handoff` TwiML callback.
- **Zero-Cost Hosting & Free-Tier LLM Ready:** 1-click Render Free Tier Blueprint (`render.yaml`) + GitHub Actions warm keep-alive (`.github/workflows/keep-alive.yml`) so judges never hit cold-start webhook timeouts.
- **Twilio Webhook & Outbound Credit Security:** Built-in constant-time HMAC-SHA1 `X-Twilio-Signature` validator (`node:crypto`) plus `OutboundCallGuard` passcode and hourly/daily rate limiting.

---

## Quick Start (`$0` Local Demo)

```bash
npm install
npm test
npm start
```

Open `http://localhost:8080` to test the **Live ConversationRelay Console** (real `/ws/relay` WebSocket frames, live barge-in, DTMF keypad, live HTTPS probe, and Web Speech API mic/TTS).

## Connecting a Live Twilio Number

1. Click **Deploy to Render** above (or connect `Chuongnt112/relayops-twilio-voice-ai` as a Render Blueprint using `render.yaml`).
2. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `LLM_API_KEY` (Groq or Gemini free tier), and optional `OUTBOUND_PASSCODE` in Render Environment Variables (`RENDER_EXTERNAL_HOSTNAME` auto-populates the public `wss://` domain).
3. Verify your deployed server end-to-end before dialing:
   ```bash
   node scripts/verify_live_deploy.mjs https://<YOUR_SERVICE>.onrender.com
   ```
4. In **Twilio Console → Phone Numbers → Manage → Active Numbers**, point **"A call comes in"** (Webhook, `HTTP POST`) to:
   ```text
   https://<YOUR_SERVICE>.onrender.com/twiml
   ```
5. Call your Twilio number — Maya answers immediately over ConversationRelay while live PSTN transcripts, latency, and incident tickets stream in real time on Mission Control!

