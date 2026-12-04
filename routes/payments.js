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

  if (process.env.APP_BASE_URL) {
    let appUrl
    try {
      appUrl = new URL(process.env.APP_BASE_URL)
    } catch {
      response.status(503).send('APP_BASE_URL debe ser una URL válida.')
      return
    }
    if (!['http:', 'https:'].includes(appUrl.protocol) || appUrl.username || appUrl.password) {
      response.status(503).send('APP_BASE_URL debe ser una URL HTTP o HTTPS válida.')
      return
    }
    const clientReturnUrl = new URL('/cliente', appUrl)
    clientReturnUrl.searchParams.set('payment_reference', reference)
    clientReturnUrl.searchParams.set('view', 'orders')
    response.redirect(303, clientReturnUrl.toString())
    return
  }

  const mobileLink = makeMobileReturnLink(reference)
  const androidIntentLink = `intent://payment-return?reference=${reference}#Intent;scheme=lacombalpalo;package=com.example.api_flutter_;end`
  response
    .set('Cache-Control', 'no-store')
    .set(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    )
    .type('html')
    .send(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Volver a Lacombalpalo</title>
</head>
<body>
  <main>
    <h1>Volver a Lacombalpalo</h1>
    <p>Estamos abriendo la aplicación. Si no se abre automáticamente, usa el botón.</p>
    <a id="open-app" href="${mobileLink}">Abrir la aplicación</a>
  </main>
  <script>
    const appLink = /Android/i.test(navigator.userAgent)
      ? '${androidIntentLink}'
      : '${mobileLink}';
    document.getElementById('open-app').href = appLink;
    window.location.replace(appLink);
  </script>
</body>
</html>`)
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
