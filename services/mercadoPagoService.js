import { createHmac, timingSafeEqual } from 'node:crypto'

function parseSignatureHeader(value) {
  const parts = String(value || '').split(',')
  const result = {}
  for (const part of parts) {
    const separator = part.indexOf('=')
    if (separator <= 0) continue
    result[part.slice(0, separator).trim()] = part.slice(separator + 1).trim()
  }
  return result
}

export function verifyMercadoPagoWebhook({ signature, requestId, dataId }, secret) {
  if (!signature || !requestId || !dataId || !secret) return false
  const { ts, v1 } = parseSignatureHeader(signature)
  if (!/^\d+$/.test(ts || '') || !/^[a-f0-9]{64}$/i.test(v1 || '')) return false

  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${ts};`
  const expected = createHmac('sha256', secret).update(manifest).digest()
  const received = Buffer.from(v1, 'hex')
  return received.length === expected.length && timingSafeEqual(received, expected)
}

export function normalizedOrderPaymentStatus(order) {
  const status = String(order?.status || '').toLowerCase()
  const detail = String(order?.status_detail || '').toLowerCase()

  if (status === 'processed' && detail === 'accredited') return 'APPROVED'
  if (status === 'processed' && detail === 'partially_refunded') return 'REFUNDED'
  if (status === 'refunded') return 'REFUNDED'
  if (status === 'charged_back') return 'CHARGED_BACK'
  if (status === 'canceled') return 'VOIDED'
  if (status === 'failed') return 'DECLINED'
  return 'PENDING'
}

export function formatColombianAmount(value) {
  const amount = Number(value)
  const wholePesos = Math.round(amount)
  if (!Number.isFinite(amount) || !Number.isSafeInteger(wholePesos) || wholePesos < 1) {
    throw Object.assign(
      new Error('El monto debe ser un valor válido en pesos colombianos.'),
      { status: 400 },
    )
  }
  return String(wholePesos)
}

const errorFields = new Set([
  'cause', 'causes', 'code', 'description', 'details', 'error', 'errors',
  'field', 'hint', 'message', 'parameter', 'path', 'property', 'reason',
  'request_id', 'requestid', 'status', 'type', 'validation',
])

function safeErrorValue(value, depth = 0) {
  if (typeof value === 'string') return value.replace(/[\r\n]/g, ' ').slice(0, 300)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (depth >= 6) return '[truncated]'
  if (Array.isArray(value)) return value.slice(0, 5).map((item) => safeErrorValue(item, depth + 1))
  if (!value || typeof value !== 'object') return undefined

  const entries = Object.entries(value)
  const selected = entries.filter(([key]) => errorFields.has(key.toLowerCase()))
  if (!selected.length) return { responseKeys: entries.slice(0, 20).map(([key]) => key.slice(0, 80)) }
  return Object.fromEntries(selected.slice(0, 20).map(([key, item]) => [
    key,
    safeErrorValue(item, depth + 1),
  ]))
}

export function summarizeMercadoPagoError(payload) {
  return safeErrorValue(payload)
}
