import 'dotenv/config'
import express from 'express'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toNodeHandler } from 'better-auth/node'
import { auth } from './auth.js'
import { productsRouter } from './routes/products.js'
import { ordersRouter } from './routes/orders.js'
import { supportRouter } from './routes/support.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const distDir = join(__dirname, '..', 'dist')

const app = express()
// Render (and most hosts) terminate TLS at a proxy; without this, secure cookies / req.protocol break.
app.set('trust proxy', 1)

// Better Auth needs the raw request, so it MUST be mounted before express.json().
// Express 5 requires the named wildcard (*splat), not a bare "*".
app.all('/api/auth/*splat', toNodeHandler(auth))

app.use(express.json())

app.get('/api/health', (req, res) => res.json({ ok: true }))
app.use('/api/products', productsRouter)
app.use('/api/orders', ordersRouter)
// FAQ chatbot (ngrok tunnel to the local Claude agent, or OpenRouter: see server/support/agent.js).
app.use('/api/support/chat', supportRouter)

// Unknown /api routes must 404 as JSON instead of falling through to the SPA's index.html.
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }))

// Production: serve the Vite build, and let React Router handle every other path.
app.use(express.static(distDir))
app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile(join(distDir, 'index.html'))
})

app.use((err, req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: 'Internal server error' })
})

const port = process.env.PORT || 3001
app.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`)
})
