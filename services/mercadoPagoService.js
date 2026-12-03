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

function safeText(value) {
  return typeof value === 'string'
    ? value.replace(/[\r\n]/g, ' ').slice(0, 200)
    : undefined
}

export function summarizeMercadoPagoError(payload) {
  const causes = Array.isArray(payload?.cause)
    ? payload.cause.slice(0, 5).map((cause) => ({
      code: safeText(String(cause?.code || '')),
      description: safeText(cause?.description),
    }))
    : []
  return {
    error: safeText(payload?.error),
    message: safeText(payload?.message),
    causes,
  }
}
