// The Claude support agent, run through the Claude Agent SDK with the developer's own
// Claude sign-in (the Claude Code CLI on this Mac). Used only by local-agent-server.js,
// which the deployed app reaches through an ngrok tunnel. Never import this from the
// Express app: Render and Azure have no Claude Code CLI.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const faqDir = realpathSync(join(dir, 'faq'))
const TOOLS = ['Read', 'Grep', 'Glob'] // read-only: no shell, no edits, no web

// The agent's instructions are the body of the .md file (frontmatter stripped). The .md
// is written for the OpenRouter path, where the FAQ is pasted into the prompt; here the
// agent reads it from its working folder instead.
const agentPrompt = readFileSync(join(dir, 'customer-support-agent.md'), 'utf8')
  .replace(/^---[\s\S]*?---\s*/, '')
  .replace('which is given at the end of these instructions between <faq> and </faq>',
    'which is the file faq.md in your current working folder. Read it before answering')

const claudePath = process.env.CLAUDE_CODE_PATH || join(homedir(), '.local', 'bin', 'claude')

// Only what the CLI needs to start and find the sign-in. No DATABASE_URL, no auth
// secrets, and no ANTHROPIC_API_KEY (it would replace the subscription sign-in).
const agentEnv = Object.fromEntries(
  ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR']
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
)

function insideFaq(p) {
  if (p === undefined || p === '') return true // the tool defaults to cwd = faqDir
  if (typeof p !== 'string') return false
  let real
  try {
    real = realpathSync(resolve(faqDir, p))
  } catch {
    real = resolve(faqDir, p) // missing file: the lexical check below still applies
  }
  const rel = relative(faqDir, real)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

// Each file-path or pattern argument must stay inside the FAQ folder.
async function canUseTool(toolName, input) {
  const deny = { behavior: 'deny', message: 'Only the FAQ folder can be read.' }
  if (!TOOLS.includes(toolName)) return deny
  if (![input.file_path, input.path].every(insideFaq)) return deny
  // File-name patterns (Glob's pattern, Grep's glob filter) must not climb out either.
  // Grep's own `pattern` is a regex over file contents, not a path.
  const filePattern = toolName === 'Glob' ? input.pattern : input.glob
  if (typeof filePattern === 'string' &&
      (filePattern.includes('..') || isAbsolute(filePattern) || filePattern.startsWith('~'))) {
    return deny
  }
  return { behavior: 'allow', updatedInput: input }
}

export async function askClaude(question, sessionId) {
  for await (const message of query({
    prompt: question,
    options: {
      pathToClaudeCodeExecutable: claudePath,
      systemPrompt: agentPrompt,
      tools: TOOLS,
      canUseTool, // no allowedTools: that would skip this check
      cwd: faqDir,
      env: agentEnv,
      settingSources: [], // don't load CLAUDE.md, hooks or the developer's settings
      maxTurns: 8,
      ...(sessionId ? { resume: sessionId } : {}),
    },
  })) {
    if (message.type === 'result') {
      if (message.subtype === 'success') {
        return { reply: message.result.trim(), sessionId: message.session_id }
      }
      throw new Error(`Support agent stopped: ${message.subtype}`)
    }
  }
  throw new Error('Support agent returned no result')
}
