// Answers support-chat questions. Two backends, picked by env vars:
//
// 1. Tunnel to the Claude agent on the developer's Mac (SUPPORT_AGENT_URL +
//    SUPPORT_AGENT_SECRET): forwards to local-agent-server.js through ngrok.
// 2. Otherwise any OpenAI-compatible chat API: OpenRouter or Ollama (LLM_* below).
//
//   OpenRouter: LLM_API_KEY=sk-or-...  LLM_MODEL=<model id, e.g. one ending in :free>
//   Ollama:     LLM_BASE_URL=http://localhost:11434/v1  LLM_MODEL=llama3.2  (no key)
//
// The whole FAQ is put in the prompt (it is small), so the model needs no tools and
// cannot read anything else on the server.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))

// The agent's instructions are the body of the .md file (frontmatter stripped).
const agentPrompt = readFileSync(join(dir, 'customer-support-agent.md'), 'utf8')
  .replace(/^---[\s\S]*?---\s*/, '')
const faq = readFileSync(join(dir, 'faq', 'faq.md'), 'utf8')
const systemPrompt = `${agentPrompt}\n\n<faq>\n${faq}\n</faq>`

const baseUrl = (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '')
const apiKey = process.env.LLM_API_KEY
const model = process.env.LLM_MODEL

// Conversation history per chat session, in memory (lost on restart, which is fine for a
// help widget). Oldest sessions are dropped first.
const MAX_SESSIONS = 500
const MAX_HISTORY = 12 // messages (6 question/answer pairs)
const sessions = new Map()

const agentUrl = process.env.SUPPORT_AGENT_URL?.replace(/\/$/, '')
const agentSecret = process.env.SUPPORT_AGENT_SECRET

export function askSupport(question, sessionId) {
  return agentUrl ? askTunnel(question, sessionId) : askChatApi(question, sessionId)
}

async function askTunnel(question, sessionId) {
  if (!agentSecret) throw new Error('SUPPORT_AGENT_SECRET is not set')
  const res = await fetch(`${agentUrl}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentSecret}`,
      'ngrok-skip-browser-warning': '1', // ngrok free plan otherwise returns an HTML warning page
    },
    body: JSON.stringify({ message: question, sessionId }),
    signal: AbortSignal.timeout(90_000),
  })
  // Laptop asleep, agent or ngrok stopped, busy: all become a 503 in the route.
  if (!res.ok) throw new Error(`Support agent tunnel ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  if (typeof data.reply !== 'string') throw new Error('Support agent tunnel returned no reply')
  return { reply: data.reply, sessionId: data.sessionId }
}

async function askChatApi(question, sessionId) {
  if (!model) throw new Error('LLM_MODEL is not set')

  const id = sessionId && sessions.has(sessionId) ? sessionId : randomUUID()
  const history = sessions.get(id) ?? []

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      'X-Title': 'Playwright App support chat', // shown in the OpenRouter dashboard
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: question },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    throw new Error(`LLM API ${res.status}: ${(await res.text()).slice(0, 300)}`)
  }

  const data = await res.json()
  const raw = data.choices?.[0]?.message?.content
  if (typeof raw !== 'string') throw new Error('LLM API returned no answer')
  // Some local reasoning models (e.g. qwen3, deepseek-r1) include their thinking.
  const reply = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim() || 'I do not know'

  sessions.delete(id)
  sessions.set(id, [...history, { role: 'user', content: question }, { role: 'assistant', content: reply }]
    .slice(-MAX_HISTORY))
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value)

  return { reply, sessionId: id }
}
