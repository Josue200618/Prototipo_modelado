import { randomUUID } from 'node:crypto'
import { pool, withTransaction } from '../db.js'
import { formatId, parseId } from '../domain.js'
import { createNotification } from './notificationsService.js'
import { deleteCloudinaryImage, isCloudinaryConfigured, uploadImageBuffer } from './cloudinaryService.js'
import {
  formatColombianAmount,
  normalizedOrderPaymentStatus,
  summarizeMercadoPagoError,
  verifyMercadoPagoWebhook,
} from './mercadoPagoService.js'

const apiBaseUrl = 'https://api.mercadopago.com'

function paymentError(message, status) {
  return Object.assign(new Error(message), { status })
}

function mercadoPagoEnvironment() {
  const environment = process.env.MERCADOPAGO_ENV || 'test'
  if (!['test', 'production'].includes(environment)) {
    throw paymentError('MERCADOPAGO_ENV debe ser "test" o "production".', 503)
  }
  return environment
}

function getConfig() {
  const environment = mercadoPagoEnvironment()
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN
  const webhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET
  if (!accessToken || !webhookSecret) {
    throw paymentError('Configura MERCADOPAGO_ACCESS_TOKEN y MERCADOPAGO_WEBHOOK_SECRET en las variables privadas del backend.', 503)
  }

  return { environment, accessToken, webhookSecret }
}

async function mercadoPagoRequest(path, { method = 'GET', body, headers = {} } = {}) {
  const { accessToken } = getConfig()
  let response
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...headers,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  } catch {
    throw paymentError('No se pudo conectar con Mercado Pago. Inténtalo nuevamente.', 502)
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    throw paymentError('Mercado Pago devolvió una respuesta no válida.', 502)
  }
  if (!response.ok) {
    const message = response.status === 401 || response.status === 403
      ? 'Mercado Pago rechazó las credenciales configuradas en el backend.'
      : 'Mercado Pago no pudo completar la operación. Revisa la configuración e inténtalo nuevamente.'
    console.error(
      `Mercado Pago respondió HTTP ${response.status} a ${method} ${path}: ${JSON.stringify(summarizeMercadoPagoError(payload))}`,
    )
    throw paymentError(message, response.status >= 500 ? 502 : 400)
  }
  return payload
}

function makeReference() {
  return `LCP${randomUUID().replace(/-/g, '').toUpperCase()}`
}

export function makeReturnUrl(reference, baseUrl = process.env.PAYMENT_RETURN_BASE_URL || process.env.RENDER_EXTERNAL_URL) {
  if (!/^LCP[A-F0-9]{32}$/.test(reference)) {
    throw paymentError('La referencia de pago no es válida.', 400)
  }
  if (!baseUrl) {
    throw paymentError('Configura PAYMENT_RETURN_BASE_URL o usa el dominio público de Render para el retorno móvil.', 503)
  }

  let returnBaseUrl
  try {
    returnBaseUrl = new URL(baseUrl)
  } catch {
    throw paymentError('PAYMENT_RETURN_BASE_URL debe ser una URL válida.', 503)
  }
  if (!['http:', 'https:'].includes(returnBaseUrl.protocol)) {
    throw paymentError('PAYMENT_RETURN_BASE_URL debe usar HTTP o HTTPS.', 503)
  }
  if (returnBaseUrl.username || returnBaseUrl.password) {
    throw paymentError('PAYMENT_RETURN_BASE_URL no puede contener credenciales.', 503)
  }
  if (mercadoPagoEnvironment() === 'production' && returnBaseUrl.protocol !== 'https:') {
    throw paymentError('PAYMENT_RETURN_BASE_URL debe usar HTTPS en producción.', 503)
  }

  const returnUrl = new URL('/api/payments/mercadopago/return', returnBaseUrl)
  returnUrl.searchParams.set('payment_reference', reference)
  return returnUrl.toString()
}

export function makeMobileReturnLink(reference) {
  if (!/^LCP[A-F0-9]{32}$/.test(reference)) {
    throw paymentError('La referencia de pago no es válida.', 400)
  }
  const mobileUrl = new URL('lacombalpalo://payment-return')
  mobileUrl.searchParams.set('reference', reference)
  return mobileUrl.toString()
}

async function createMercadoPagoOrder({ reference, items, user, total }) {
  getConfig()
  const returnUrl = makeReturnUrl(reference)
  const order = await mercadoPagoRequest('/v1/orders', {
    method: 'POST',
    headers: {
      'X-Idempotency-Key': randomUUID(),
    },
    body: {
      type: 'online',
      processing_mode: 'manual',
      capture_mode: 'automatic_async',
      total_amount: formatColombianAmount(total),
      external_reference: reference,
      description: 'Compra en Lacombalpalo',
      payer: { email: user.email },
      items: items.map((item) => ({
        external_code: String(item.productId),
        title: String(item.name).slice(0, 256),
        quantity: Number(item.quantity),
        unit_price: formatColombianAmount(item.unitPrice),
      })),
      config: {
        statement_descriptor: 'LACOMBALPALO',
        online: {
          success_url: returnUrl,
          pending_url: returnUrl,
          failure_url: returnUrl,
          ...(returnUrl.startsWith('https://') ? { auto_return: 'approved' } : {}),
        },
      },
    },
  })

  if (!order.id || !order.checkout_url) {
    throw paymentError('Mercado Pago no devolvió el identificador o la URL de Checkout Pro Orders.', 502)
  }
  return { paymentOrderId: String(order.id), checkoutUrl: order.checkout_url }
}

function getNotificationDataId(request) {
  return String(
    request.query?.['data.id']
    || request.query?.id
    || request.body?.data?.id
    || '',
  )
}

async function synchronizeMercadoPagoOrder(mercadoPagoOrder) {
  if (
    mercadoPagoOrder.type !== 'online'
    || mercadoPagoOrder.processing_mode !== 'manual'
    || !mercadoPagoOrder.external_reference
    || !mercadoPagoOrder.id
  ) {
    return { ignored: true }
  }

  const status = normalizedOrderPaymentStatus(mercadoPagoOrder)
  if (status === 'PENDING') return { ignored: true }
  const amountCents = Math.round(Number(mercadoPagoOrder.total_amount) * 100)
  const paidAmountCents = Math.round(Number(mercadoPagoOrder.total_paid_amount) * 100)
  if (
    !Number.isSafeInteger(amountCents)
    || !Number.isSafeInteger(paidAmountCents)
    || mercadoPagoOrder.currency !== 'COP'
    || (status === 'APPROVED' && paidAmountCents !== amountCents)
  ) return { ignored: true }

  const payments = mercadoPagoOrder.transactions?.payments
  const rawTransactionId = Array.isArray(payments) && payments.length
    ? payments[payments.length - 1].id
    : null
  const transactionId = rawTransactionId ? String(rawTransactionId) : null

  return withTransaction(async (connection) => {
    const { rows } = await connection.query(
      `SELECT id_order, client_id, total, payment_status, payment_transaction_id, payment_order_id
       FROM orders WHERE payment_reference = $1 FOR UPDATE`,
      [String(mercadoPagoOrder.external_reference)],
    )
    const order = rows[0]
    if (!order) throw paymentError('El pedido aún no está disponible para conciliar el Webhook.', 503)
    if (String(order.payment_order_id) !== String(mercadoPagoOrder.id)) return { ignored: true }
    if (Math.round(Number(order.total) * 100) !== amountCents) {
      console.error(`El pago de Mercado Pago no coincide con el monto del pedido ${formatId('orders', order.id_order)}.`)
      return { ignored: true }
    }
    if (order.payment_status === status) return { ignored: true }
    if (
      order.payment_status !== 'PENDING'
      && !(order.payment_status === 'APPROVED' && ['REFUNDED', 'CHARGED_BACK'].includes(status))
    ) return { ignored: true }

    const approved = status === 'APPROVED'
    await connection.query(
      `UPDATE orders
       SET payment_status = $1, payment_transaction_id = $2,
           payment_paid_at = CASE WHEN $3::boolean THEN COALESCE(payment_paid_at, NOW()) ELSE payment_paid_at END,
           payment_method = CASE WHEN $3::boolean THEN 'Mercado Pago' ELSE payment_method END
       WHERE id_order = $4`,
      [status, transactionId, approved, order.id_order],
    )

    const orderCode = formatId('orders', order.id_order)
    const providerStatus = `${mercadoPagoOrder.status}${mercadoPagoOrder.status_detail ? ` (${mercadoPagoOrder.status_detail})` : ''}`
    const message = approved
      ? `Mercado Pago confirmó el pago del pedido ${orderCode}.`
      : `El pago del pedido ${orderCode} tiene estado ${providerStatus} en Mercado Pago.`
    await createNotification({
      recipient: 'client',
      clientId: order.client_id,
      category: approved ? 'payment-approved' : 'payment-status',
      message,
      relatedId: orderCode,
    }, connection)
    await createNotification({
      recipient: 'admin',
      category: approved ? 'payment-approved' : 'payment-status',
      message: approved
        ? `Pago aprobado por Mercado Pago para el pedido ${orderCode}.`
        : `Pago de Mercado Pago con estado ${providerStatus} para el pedido ${orderCode}.`,
      relatedId: orderCode,
    }, connection)
    return { ignored: false }
  })
}

export async function createMercadoPagoClientOrder(input, user) {
  getConfig()
  const items = Array.isArray(input.items) ? input.items : []
  if (!items.length) throw paymentError('Agrega al menos un producto antes de confirmar el pedido.', 400)
  const address = String(input.address || '').trim()
  const department = String(input.department || '').trim()
  const municipality = String(input.municipality || '').trim()
  if (!address || !department || !municipality) {
    throw paymentError('Completa la dirección, el municipio y el departamento de entrega antes de pagar.', 400)
  }

  const reference = makeReference()
  return withTransaction(async (connection) => {
    const productIds = items.map((item) => parseId('products', item.id))
    const quantities = new Map()
    productIds.forEach((productId, index) => {
      const quantity = Number(items[index].quantity)
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        throw paymentError('La cantidad debe ser un número entero mayor que cero.', 400)
      }
      quantities.set(productId, (quantities.get(productId) || 0) + quantity)
    })
    const uniqueIds = [...quantities.keys()]
    const placeholders = uniqueIds.map((_, index) => `$${index + 1}`).join(',')
    const { rows: products } = await connection.query(
      `SELECT p.id_product, p.name, p.base_price, p.stock, p.status
       FROM products AS p WHERE p.id_product IN (${placeholders}) FOR UPDATE`,
      uniqueIds,
    )
    const productsById = new Map(products.map((product) => [Number(product.id_product), product]))
    let total = 0
    const orderItems = []
    for (const [productId, quantity] of quantities) {
      const product = productsById.get(productId)
      if (!product || Number(product.status) !== 1) {
        throw paymentError('Uno de los productos ya no está disponible.', 400)
      }
      if (Number(product.stock) < quantity) {
        throw paymentError(`Stock insuficiente para "${product.name}".`, 409)
      }
      const unitPrice = Number(formatColombianAmount(product.base_price))
      total += unitPrice * quantity
      orderItems.push({ productId, name: product.name, quantity, unitPrice })
    }

    const { rows: orderRows } = await connection.query(
      `INSERT INTO orders (client_id, status, total, payment_method, payment_status, payment_reference)
       VALUES ($1, 'Pedido pendiente', $2, 'Mercado Pago', 'PENDING', $3)
       RETURNING id_order`,
      [user.id, total, reference],
    )
    const orderId = orderRows[0]?.id_order
    if (!orderId) throw new Error('No se pudo obtener el identificador del pedido creado.')

    for (const item of orderItems) {
      await connection.query(
        `INSERT INTO order_details (order_id, product_id, unit_price, quantity)
         VALUES ($1, $2, $3, $4)`,
        [orderId, item.productId, item.unitPrice, item.quantity],
      )
    }
    await connection.query(
      `INSERT INTO deliveries (order_id, address, status)
       VALUES ($1, $2, 'Pendiente')`,
      [orderId, address],
    )
    await connection.query(
      `UPDATE clients SET department = $1, municipality = $2, delivery_address = $3
       WHERE id_client = $4`,
      [department, municipality, address, user.id],
    )

    const { paymentOrderId, checkoutUrl } = await createMercadoPagoOrder({
      reference,
      items: orderItems,
      user,
      total,
    })
    await connection.query(
      'UPDATE orders SET payment_order_id = $1 WHERE id_order = $2',
      [paymentOrderId, orderId],
    )

    const orderCode = formatId('orders', orderId)
    await createNotification({
      recipient: 'client',
      clientId: user.id,
      category: 'new-order',
      message: 'Acabas de registrar un nuevo pedido en Lacombalpalo.',
      relatedId: orderCode,
    }, connection)
    await createNotification({
      recipient: 'admin',
      category: 'new-order',
      message: `Nuevo pedido ${orderCode} registrado por ${user.name}.`,
      relatedId: orderCode,
    }, connection)
    return { id: orderCode, orderId: orderCode, reference, checkoutUrl }
  })
}

export async function processMercadoPagoWebhook(request) {
  const { webhookSecret } = getConfig()
  const dataId = getNotificationDataId(request)
  if (!verifyMercadoPagoWebhook({
    signature: request.get('x-signature'),
    requestId: request.get('x-request-id'),
    dataId,
  }, webhookSecret)) {
    throw paymentError('La firma de la notificación de Mercado Pago no es válida.', 401)
  }

  const eventType = String(request.body?.type || request.query?.topic || request.query?.type || '')
  if (!['order', 'orders'].includes(eventType.toLowerCase())) return { ignored: true }
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(dataId)) return { ignored: true }

  const mercadoPagoOrder = await mercadoPagoRequest(`/v1/orders/${encodeURIComponent(dataId)}`)
  if (String(mercadoPagoOrder.id) !== dataId) return { ignored: true }
  return synchronizeMercadoPagoOrder(mercadoPagoOrder)
}

export async function getClientMercadoPagoPayment(reference, user) {
  const paymentQuery = `SELECT id_order, payment_status, payment_transaction_id,
                               payment_order_id, payment_receipt_url
     FROM orders WHERE payment_reference = $1 AND client_id = $2 LIMIT 1`
  const { rows } = await pool.query(paymentQuery, [reference, user.id])
  let order = rows[0]
  if (!order) throw paymentError('No se encontró el pago para este cliente.', 404)
  if (order.payment_status === 'PENDING' && order.payment_order_id) {
    const mercadoPagoOrder = await mercadoPagoRequest(
      `/v1/orders/${encodeURIComponent(order.payment_order_id)}`,
    )
    await synchronizeMercadoPagoOrder(mercadoPagoOrder)
    const refreshed = await pool.query(paymentQuery, [reference, user.id])
    order = refreshed.rows[0]
  }
  return {
    orderId: formatId('orders', order.id_order),
    paymentStatus: order.payment_status,
    transactionId: order.payment_transaction_id,
    paymentReceiptUrl: order.payment_receipt_url || '',
  }
}

export async function retryClientMercadoPagoPayment(displayId, user) {
  getConfig()
  const orderId = parseId('orders', displayId)
  const reference = makeReference()
  return withTransaction(async (connection) => {
    const { rows } = await connection.query(
      `SELECT o.id_order, o.payment_status, d.address,
              c.department, c.municipality, c.delivery_address
       FROM orders AS o
       INNER JOIN clients AS c ON c.id_client = o.client_id
       LEFT JOIN deliveries AS d ON d.order_id = o.id_order
       WHERE o.id_order = $1 AND o.client_id = $2
       FOR UPDATE OF o`,
      [orderId, user.id],
    )
    const order = rows[0]
    if (!order) throw paymentError('No se encontró el pedido para este cliente.', 404)
    if (!['DECLINED', 'VOIDED', 'ERROR'].includes(order.payment_status)) {
      throw paymentError('Este pago no se puede reintentar en su estado actual.', 409)
    }

    const { rows: details } = await connection.query(
      `SELECT od.product_id, od.unit_price, od.quantity, p.name
       FROM order_details AS od
       INNER JOIN products AS p ON p.id_product = od.product_id
       WHERE od.order_id = $1 ORDER BY od.id_order_detail`,
      [orderId],
    )
    if (!details.length) throw paymentError('El pedido no tiene productos para generar el pago.', 409)

    const orderItems = details.map((item) => ({
      productId: item.product_id,
      name: item.name,
      unitPrice: Number(formatColombianAmount(item.unit_price)),
      quantity: Number(item.quantity),
    }))
    const total = orderItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)
    const { paymentOrderId, checkoutUrl } = await createMercadoPagoOrder({
      reference,
      items: orderItems,
      user,
      total,
    })
    await connection.query(
      `UPDATE orders
       SET total = $1, payment_status = 'PENDING', payment_reference = $2,
           payment_order_id = $3, payment_transaction_id = NULL,
           payment_paid_at = NULL, payment_method = 'Mercado Pago'
       WHERE id_order = $4`,
      [total, reference, paymentOrderId, order.id_order],
    )
    return { orderId: formatId('orders', order.id_order), reference, checkoutUrl }
  })
}

export async function saveClientPaymentProof(displayId, user, file) {
  if (!file) throw paymentError('Selecciona una imagen de comprobante.', 400)
  const orderId = parseId('orders', displayId)
  const { rows: foundOrders } = await pool.query(
    'SELECT payment_status FROM orders WHERE id_order = $1 AND client_id = $2 LIMIT 1',
    [orderId, user.id],
  )
  if (!foundOrders.length) throw paymentError('No se encontró el pedido para este cliente.', 404)
  if (foundOrders[0].payment_status !== 'APPROVED') {
    throw paymentError('Solo puedes adjuntar un comprobante cuando Mercado Pago haya aprobado el pago.', 409)
  }

  const uploaded = await uploadImageBuffer(file.buffer, 'lacombalpalo/payment-proofs')
  let previousPublicId = null
  try {
    await withTransaction(async (connection) => {
      const { rows } = await connection.query(
        `SELECT o.id_order, o.payment_status, o.payment_receipt_public_id,
                c.name_or_business_name AS client_name
         FROM orders AS o
         INNER JOIN clients AS c ON c.id_client = o.client_id
         WHERE o.id_order = $1 AND o.client_id = $2 FOR UPDATE OF o`,
        [orderId, user.id],
      )
      const order = rows[0]
      if (!order) throw paymentError('No se encontró el pedido para este cliente.', 404)
      if (order.payment_status !== 'APPROVED') {
        throw paymentError('Solo puedes adjuntar un comprobante cuando Mercado Pago haya aprobado el pago.', 409)
      }
      previousPublicId = order.payment_receipt_public_id || null
      await connection.query(
        `UPDATE orders SET payment_receipt_url = $1, payment_receipt_public_id = $2
         WHERE id_order = $3 AND client_id = $4`,
        [uploaded.url, uploaded.publicId, orderId, user.id],
      )
      const orderCode = formatId('orders', orderId)
      await createNotification({
        recipient: 'admin',
        category: 'payment-proof',
        message: `${order.client_name || 'Un cliente'} adjuntó un comprobante para el pedido ${orderCode}.`,
        relatedId: orderCode,
      }, connection)
    })
  } catch (error) {
    try {
      await deleteCloudinaryImage(uploaded.publicId)
    } catch (cleanupError) {
      console.error('No se pudo limpiar un comprobante de pago sin guardar:', cleanupError.message || cleanupError)
    }
    throw error
  }

  if (previousPublicId && previousPublicId !== uploaded.publicId && isCloudinaryConfigured()) {
    try {
      await deleteCloudinaryImage(previousPublicId)
    } catch (error) {
      console.error('No se pudo eliminar el comprobante anterior:', error.message || error)
    }
  }
  return { url: uploaded.url }
}
