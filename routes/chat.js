import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { listPublicProducts } from '../services/modulesService.js'

const router = Router()
const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_request, response) => {
    response.status(429).json({ error: 'Has enviado muchos mensajes. Inténtalo más tarde.' })
  },
})

function chatConfig() {
  const endpoint = process.env.AI_CHAT_API_URL
  const apiKey = process.env.AI_CHAT_API_KEY
  const model = process.env.AI_CHAT_MODEL
  if (!endpoint || !apiKey || !model) {
    throw Object.assign(
      new Error('El asistente aún no está configurado. Inténtalo nuevamente más tarde.'),
      { status: 503 },
    )
  }
  let url
  try {
    url = new URL(endpoint)
  } catch {
    throw Object.assign(new Error('La URL del asistente no está configurada correctamente.'), { status: 503 })
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw Object.assign(new Error('La URL del asistente debe usar HTTPS.'), { status: 503 })
  }
  return { endpoint: url.toString(), apiKey, model }
}

function validateMessages(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    throw Object.assign(new Error('La conversación debe contener entre 1 y 8 mensajes.'), { status: 400 })
  }
  const messages = value.map((message) => {
    if (
      !message || typeof message !== 'object'
      || !['user', 'assistant'].includes(message.role)
      || typeof message.content !== 'string'
      || !message.content.trim()
      || message.content.length > 1000
    ) {
      throw Object.assign(new Error('Uno de los mensajes no es válido.'), { status: 400 })
    }
    return { role: message.role, content: message.content.trim() }
  })
  if (messages[messages.length - 1].role !== 'user') {
    throw Object.assign(new Error('Envía un mensaje para continuar la conversación.'), { status: 400 })
  }
  return messages
}

router.post('/', chatLimiter, async (request, response, next) => {
  try {
    const config = chatConfig()
    const messages = validateMessages(request.body?.messages)
    const products = await listPublicProducts()
    const catalog = products.map((product) => ({
      name: product.name,
      category: product.category,
      description: product.description,
      price: product.price,
      stock: product.stock,
    }))
    let upstream
    try {
      upstream = await fetch(config.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0.4,
          max_tokens: 500,
          messages: [
            {
              role: 'system',
              content: `Eres el asistente de Lacombalpalo, una tienda colombiana de artesanías en madera. Responde en español, con amabilidad y brevedad. Ayuda con dudas, sugerencias de compra y productos. Usa exclusivamente este catálogo vigente para afirmar nombres, precios, disponibilidad o características; no inventes datos. Si no encuentras algo, dilo y ofrece contactar al administrador por WhatsApp. No solicites datos de pago ni información sensible. Catálogo: ${JSON.stringify(catalog)}`,
            },
            ...messages,
          ],
        }),
        signal: AbortSignal.timeout(20000),
      })
    } catch (error) {
      console.error('No se pudo contactar al proveedor del asistente:', error.message || error)
      throw Object.assign(new Error('El asistente no está disponible en este momento.'), { status: 502 })
    }
    if (!upstream.ok) {
      const details = await upstream.text().catch(() => '')
      console.error('El proveedor del asistente respondió con error:', upstream.status, details.slice(0, 500))
      throw Object.assign(new Error('El asistente no pudo responder. Inténtalo nuevamente.'), { status: 502 })
    }
    const result = await upstream.json()
    const reply = result?.choices?.[0]?.message?.content
    if (typeof reply !== 'string' || !reply.trim()) {
      throw Object.assign(new Error('El asistente devolvió una respuesta inválida.'), { status: 502 })
    }
    response.json({ reply: reply.trim() })
  } catch (error) {
    next(error)
  }
})

export default router
