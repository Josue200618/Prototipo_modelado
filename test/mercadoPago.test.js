import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import express from 'express'
import { test } from 'node:test'
import { pool } from '../db.js'
import {
  getClientMercadoPagoPayment,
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

test('payment return endpoint opens the app and provides a fallback link', async (context) => {
  const app = express()
  app.use('/api/payments', paymentsRouter)
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}/api/payments/mercadopago/return`
  const originalAppBaseUrl = process.env.APP_BASE_URL
  context.after(() => {
    if (originalAppBaseUrl === undefined) delete process.env.APP_BASE_URL
    else process.env.APP_BASE_URL = originalAppBaseUrl
  })

  process.env.APP_BASE_URL = 'http://localhost:5173'
  const webResponse = await fetch(
    `${baseUrl}?payment_reference=LCP0123456789ABCDEF0123456789ABCDEF`,
    { redirect: 'manual' },
  )
  assert.equal(webResponse.status, 303)
  assert.equal(
    webResponse.headers.get('location'),
    'http://localhost:5173/cliente?payment_reference=LCP0123456789ABCDEF0123456789ABCDEF&view=orders',
  )

  delete process.env.APP_BASE_URL
  const validResponse = await fetch(
    `${baseUrl}?payment_reference=LCP0123456789ABCDEF0123456789ABCDEF`,
  )
  assert.equal(validResponse.status, 200)
  const returnPage = await validResponse.text()
  assert.match(returnPage, /href="lacombalpalo:\/\/payment-return\?reference=LCP0123456789ABCDEF0123456789ABCDEF"/)
  assert.match(
    returnPage,
    /intent:\/\/payment-return\?reference=LCP0123456789ABCDEF0123456789ABCDEF#Intent;scheme=lacombalpalo;package=com\.example\.api_flutter_;end/,
  )

  const invalidResponse = await fetch(`${baseUrl}?payment_reference=invalid`)
  assert.equal(invalidResponse.status, 400)
})

test('payment status lookup reconciles an approved Mercado Pago order', async (context) => {
  const originalQuery = pool.query
  const originalConnect = pool.connect
  const originalFetch = globalThis.fetch
  const previousEnvironment = {
    MERCADOPAGO_ENV: process.env.MERCADOPAGO_ENV,
    MERCADOPAGO_ACCESS_TOKEN: process.env.MERCADOPAGO_ACCESS_TOKEN,
    MERCADOPAGO_WEBHOOK_SECRET: process.env.MERCADOPAGO_WEBHOOK_SECRET,
  }
  const updateQueries = []
  let lookupCount = 0

  context.after(() => {
    pool.query = originalQuery
    pool.connect = originalConnect
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  process.env.MERCADOPAGO_ENV = 'test'
  process.env.MERCADOPAGO_ACCESS_TOKEN = 'test-access-token'
  process.env.MERCADOPAGO_WEBHOOK_SECRET = 'test-webhook-secret'
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      id: 'mp-order-123',
      type: 'online',
      processing_mode: 'manual',
      external_reference: 'LCP0123456789ABCDEF0123456789ABCDEF',
      status: 'processed',
      status_detail: 'accredited',
      total_amount: '770000.00',
      total_paid_amount: '770000.00',
      currency: 'COP',
      transactions: { payments: [{ id: 'mp-payment-456' }] },
    }),
  })
  pool.query = async () => {
    lookupCount += 1
    return {
      rows: [{
        id_order: 7,
        payment_status: lookupCount === 1 ? 'PENDING' : 'APPROVED',
        payment_transaction_id: lookupCount === 1 ? null : 'mp-payment-456',
        payment_order_id: 'mp-order-123',
        payment_receipt_url: '',
      }],
    }
  }
  pool.connect = async () => ({
    query: async (query, values = []) => {
      if (query.startsWith('UPDATE orders')) updateQueries.push({ query, values })
      if (query.startsWith('INSERT INTO notifications')) {
        return {
          rows: [{
            id_notification: 1,
            category: values[2],
            message: values[3],
            recipient_type: values[0],
            client_id: values[1],
            related_id: values[4],
            is_read: false,
            created_at: new Date(),
          }],
        }
      }
      if (query.startsWith('SELECT id_order, client_id')) {
        return {
          rows: [{
            id_order: 7,
            client_id: 42,
            total: 770000,
            payment_status: 'PENDING',
            payment_transaction_id: null,
            payment_order_id: 'mp-order-123',
          }],
        }
      }
      return { rows: [] }
    },
    release() {},
  })

  const payment = await getClientMercadoPagoPayment(
    'LCP0123456789ABCDEF0123456789ABCDEF',
    { id: 42 },
  )

  assert.equal(payment.paymentStatus, 'APPROVED')
  assert.equal(payment.transactionId, 'mp-payment-456')
  assert.equal(updateQueries.length, 1)
  assert.match(updateQueries[0].query, /CASE WHEN \$3::boolean/)
  assert.deepEqual(updateQueries[0].values, ['APPROVED', 'mp-payment-456', true, 7])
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
