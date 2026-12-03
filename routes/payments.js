import { Router } from 'express'
import { requireAuth, requireAudience } from '../middleware/auth.js'
import { parseSingleImage } from '../middleware/imageUpload.js'
import {
  createMercadoPagoClientOrder,
  getClientMercadoPagoPayment,
  makeMobileReturnLink,
  processMercadoPagoWebhook,
  retryClientMercadoPagoPayment,
  saveClientPaymentProof,
} from '../services/mercadoPagoPayments.js'

const router = Router()

router.post('/mercadopago/webhook', async (request, response, next) => {
  try {
    await processMercadoPagoWebhook(request)
    response.status(200).json({ received: true })
  } catch (error) {
    next(error)
  }
})

router.get('/mercadopago/return', (request, response) => {
  const reference = String(request.query.payment_reference || '')
  if (!/^LCP[A-F0-9]{32}$/.test(reference)) {
    response.status(400).send('La referencia del pago no es válida.')
    return
  }

  response.redirect(302, makeMobileReturnLink(reference))
})

router.use(requireAuth, requireAudience('client'))

router.post('/mercadopago/checkout', async (request, response, next) => {
  try {
    response.status(201).json(await createMercadoPagoClientOrder(request.body || {}, request.user))
  } catch (error) {
    next(error)
  }
})

router.get('/mercadopago/orders/:reference', async (request, response, next) => {
  try {
    response.json(await getClientMercadoPagoPayment(request.params.reference, request.user))
  } catch (error) {
    next(error)
  }
})

router.post('/mercadopago/orders/:id/retry', async (request, response, next) => {
  try {
    response.json(await retryClientMercadoPagoPayment(request.params.id, request.user))
  } catch (error) {
    next(error)
  }
})

router.post('/orders/:id/payment-proof', parseSingleImage('paymentProof'), async (request, response, next) => {
  try {
    response.status(201).json(await saveClientPaymentProof(request.params.id, request.user, request.file))
  } catch (error) {
    next(error)
  }
})

export default router
