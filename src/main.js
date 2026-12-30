import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { AppConfig } from './config.js'
import { IncidentStore } from './domain/incidentStore.js'
import { VoiceSpeechSanitizer } from './domain/speechSanitizer.js'
import { DeterministicVoiceGateway } from './llm/deterministicGateway.js'
import { OpenAiCompatibleLlmGateway } from './llm/streamingLlmGateway.js'
import { ConversationRelayOrchestrator } from './relay/conversationOrchestrator.js'
import { TwimlResponseBuilder } from './relay/twimlBuilder.js'
import { OutboundCallGuard } from './security/outboundCallGuard.js'
import { PublicUrlGuard } from './security/ssrfGuard.js'
import { TwilioSignatureValidator } from './security/twilioSignature.js'
import { TelemetryEventHub } from './server/eventHub.js'
import { RelayHttpServer } from './server/relayHttpServer.js'
import { EndpointProbeTool } from './tools/endpointProbeTool.js'
import { VoiceToolRegistry } from './tools/toolRegistry.js'
import { TwilioRestClient } from './tools/twilioSmsClient.js'

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(CURRENT_DIR, '..')

/**
 * Composition root assembling RelayOps Voice Agent services with strict DI.
 */
export function buildRelayOpsServer(overrides = {}) {
  const config = overrides.config || new AppConfig(process.env, path.join(PROJECT_ROOT, '.env'))
  const incidentStore = overrides.incidentStore || new IncidentStore(config.dataFilePath)
  const speechSanitizer = new VoiceSpeechSanitizer()
  const probeTool = new EndpointProbeTool(new PublicUrlGuard(), overrides.fetchImpl)
  const twilioClient = new TwilioRestClient(config, overrides.fetchImpl)
  const toolRegistry = new VoiceToolRegistry(incidentStore, probeTool, twilioClient)
  const fallbackGateway = new DeterministicVoiceGateway(toolRegistry, speechSanitizer)
  const llmGateway =
    overrides.llmGateway ||
    new OpenAiCompatibleLlmGateway({
      config,
      toolRegistry,
      speechSanitizer,
      fallbackGateway,
      fetchImpl: overrides.fetchImpl
    })
  const eventHub = new TelemetryEventHub()
  const orchestrator = new ConversationRelayOrchestrator({
    llmGateway,
    toolRegistry,
    speechSanitizer,
    eventHub
  })
  const outboundCallGuard =
    overrides.outboundCallGuard ||
    new OutboundCallGuard({
      passcode: config.outboundPasscode,
      maxPerHour: config.outboundMaxPerHour,
      maxPerDay: config.outboundMaxPerDay
    })
  const server = new RelayHttpServer({
    config,
    twimlBuilder: new TwimlResponseBuilder(config),
    signatureValidator: new TwilioSignatureValidator(config.twilioAuthToken),
    outboundCallGuard,
    orchestrator,
    incidentStore,
    twilioRestClient: twilioClient,
    eventHub,
    publicDir: path.join(PROJECT_ROOT, 'public')
  })

  return { server, config, incidentStore, orchestrator, eventHub }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMainModule) {
  const { server, config } = buildRelayOpsServer()
  server.start(config.port).then((boundPort) => {
    console.log(`RelayOps Twilio Voice AI listening on http://localhost:${boundPort}`)
    console.log(`TwiML Webhook: POST /twiml | ConversationRelay WS: /ws/relay`)
  })
  process.on('SIGINT', async () => {
    await server.stop()
    process.exit(0)
  })
  process.on('SIGTERM', async () => {
    await server.stop()
    process.exit(0)
  })
}

