// Chat-only server for the Claude support agent, run on the developer's Mac and exposed
// to the deployed app through ngrok:  npm run support-agent  then  ngrok http 3201
//
// It answers exactly one route, POST /chat, and only with the shared secret
// (Authorization: Bearer $SUPPORT_AGENT_SECRET), so the tunnel exposes nothing else.
import 'dotenv/config'
import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { askClaude } from './claude-agent.js'

const port = Number(process.env.SUPPORT_AGENT_PORT || 3201)
const secret = process.env.SUPPORT_AGENT_SECRET
if (!secret || secret.length < 24) {
  console.error('Set SUPPORT_AGENT_SECRET (24+ characters) in .env first.')
  process.exit(1)
}
if (process.env.ANTHROPIC_API_KEY) {
  console.error('Unset ANTHROPIC_API_KEY: it would be used instead of your Claude sign-in.')
  process.exit(1)
}

const MAX_LENGTH = 1000
const MAX_CONCURRENT = 2 // each question spawns a Claude Code process
const MAX_PER_MINUTE = 20 // across all visitors; requests all arrive from Render
let running = 0
let recent = []
// Only sessions this server created can be resumed, so a caller can't pick up
// any other Claude Code session on this Mac.
const knownSessions = new Set()

const digest = (s) => createHash('sha256').update(s).digest()
const authorized = (header) =>
  typeof header === 'string' && timingSafeEqual(digest(header), digest(`Bearer ${secret}`))

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '8kb' }))

app.post('/chat', async (req, res) => {
  if (!authorized(req.get('authorization'))) return res.status(401).json({ error: 'Unauthorized' })

  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
  const sessionId = knownSessions.has(req.body?.sessionId) ? req.body.sessionId : undefined
  if (!message || message.length > MAX_LENGTH) return res.status(400).json({ error: 'Bad message' })

  const now = Date.now()
  recent = recent.filter((t) => now - t < 60_000)
  if (running >= MAX_CONCURRENT || recent.length >= MAX_PER_MINUTE) {
    return res.status(429).json({ error: 'Busy' })
  }
  recent.push(now)
  running++
  try {
    const result = await askClaude(message, sessionId)
    knownSessions.add(result.sessionId)
    res.json(result)
  } catch (err) {
    console.error('Support agent failed:', err)
    res.status(500).json({ error: 'Agent failed' })
  } finally {
    running--
  }
})

app.use((req, res) => res.status(404).end())

app.listen(port, '127.0.0.1', () => {
  console.log(`Support agent listening on http://127.0.0.1:${port}/chat`)
  console.log(`Expose it with: ngrok http ${port}`)
})
