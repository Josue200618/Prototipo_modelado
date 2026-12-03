import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import express from 'express'
import { test } from 'node:test'
import {
  makeMobileReturnLink,
  makeReturnUrl,
} from '../services/mercadoPagoPayments.js'
import paymentsRouter from '../routes/payments.js'
import {
  formatColombianAmount,
  normalizedOrderPaymentStatus,
  summarizeMercadoPagoError,
  verifyMercadoPagoWebhook,
} from '../services/mercadoPagoService.js'

test('validates Mercado Pago webhook signatures using the documented manifest', () => {
  const secret = 'webhook-secret'
  const dataId = '123456789'
  const requestId = 'request-123'
  const timestamp = '1704908010'
  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`
  const signature = createHmac('sha256', secret).update(manifest).digest('hex')

  assert.equal(verifyMercadoPagoWebhook({
    signature: `ts=${timestamp},v1=${signature}`,
    requestId,
    dataId,
  }, secret), true)
  assert.equal(verifyMercadoPagoWebhook({
    signature: `ts=${timestamp},v1=${signature}`,
    requestId: 'different-request',
    dataId,
  }, secret), false)
  assert.equal(verifyMercadoPagoWebhook({
    signature: `ts=${timestamp},v1=${signature}`,
    requestId,
    dataId,
  }, 'different-secret'), false)
})

test('maps Checkout Pro Orders statuses to the payment states used by the app', () => {
  assert.equal(normalizedOrderPaymentStatus({ status: 'processed', status_detail: 'accredited' }), 'APPROVED')
  assert.equal(normalizedOrderPaymentStatus({ status: 'processed', status_detail: 'partially_refunded' }), 'REFUNDED')
  assert.equal(normalizedOrderPaymentStatus({ status: 'processing', status_detail: 'in_process' }), 'PENDING')
  assert.equal(normalizedOrderPaymentStatus({ status: 'action_required', status_detail: 'waiting_payment' }), 'PENDING')
  assert.equal(normalizedOrderPaymentStatus({ status: 'canceled', status_detail: 'expired' }), 'VOIDED')
  assert.equal(normalizedOrderPaymentStatus({ status: 'failed', status_detail: 'failed' }), 'DECLINED')
  assert.equal(normalizedOrderPaymentStatus({ status: 'refunded', status_detail: 'refunded' }), 'REFUNDED')
  assert.equal(normalizedOrderPaymentStatus({ status: 'charged_back', status_detail: 'in_process' }), 'CHARGED_BACK')
})

test('formats COP order amounts as whole peso strings', () => {
  assert.equal(formatColombianAmount('2850000.00'), '2850000')
  assert.equal(formatColombianAmount(100.6), '101')
  assert.throws(() => formatColombianAmount('NaN'), { status: 400 })
  assert.throws(() => formatColombianAmount(0), { status: 400 })
})

test('builds a secure HTTPS payment return URL for the mobile redirect route', () => {
  assert.equal(
    makeReturnUrl('LCP0123456789ABCDEF0123456789ABCDEF', 'https://api.example.com'),
    'https://api.example.com/api/payments/mercadopago/return?payment_reference=LCP0123456789ABCDEF0123456789ABCDEF',
  )
  assert.throws(
    () => makeReturnUrl('invalid-reference', 'https://api.example.com'),
    { status: 400 },
  )
  assert.throws(
    () => makeReturnUrl('LCP0123456789ABCDEF0123456789ABCDEF', ''),
    { status: 503 },
  )
})

test('creates only Lacombalpalo app links for valid payment references', () => {
  assert.equal(
    makeMobileReturnLink('LCP0123456789ABCDEF0123456789ABCDEF'),
    'lacombalpalo://payment-return?reference=LCP0123456789ABCDEF0123456789ABCDEF',
  )
  assert.throws(() => makeMobileReturnLink('https://attacker.example'), {
    status: 400,
  })
})

test('payment return endpoint redirects only valid references to the app', async (context) => {
  const app = express()
  app.use('/api/payments', paymentsRouter)
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}/api/payments/mercadopago/return`
  const validResponse = await fetch(
    `${baseUrl}?payment_reference=LCP0123456789ABCDEF0123456789ABCDEF`,
    { redirect: 'manual' },
  )
  assert.equal(validResponse.status, 302)
  assert.equal(
    validResponse.headers.get('location'),
    'lacombalpalo://payment-return?reference=LCP0123456789ABCDEF0123456789ABCDEF',
  )

  const invalidResponse = await fetch(`${baseUrl}?payment_reference=invalid`)
  assert.equal(invalidResponse.status, 400)
})

test('summarizes nested Mercado Pago errors without logging arbitrary response data', () => {
  assert.deepEqual(summarizeMercadoPagoError({
    errors: [{
      error: 'bad_request',
      message: 'Invalid order',
      cause: [{ code: 'unsupported_properties', description: 'an unknown field is not supported' }],
      access_token: 'must-not-be-logged',
    }],
    payer: { email: 'must-not-be-logged' },
  }), {
    errors: [{
      error: 'bad_request',
      message: 'Invalid order',
      cause: [{ code: 'unsupported_properties', description: 'an unknown field is not supported' }],
    }],
  })
})
