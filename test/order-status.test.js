import assert from 'node:assert/strict'
import { after, test } from 'node:test'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_PORT = '5432'
process.env.DB_USER = 'orders-test'
process.env.DB_PASSWORD = 'orders-test'
process.env.DB_NAME = 'orders-test'
process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters'
process.env.NODE_ENV = 'test'

const { pool } = await import('../db.js')
const { changeOrderStatus, changeDeliveryStatus, saveModuleRecord } = await import('../services/moduleWrites.js')
const originalConnect = pool.connect
const notifications = []
let order
let deliveryId
let delivery
let stock
let createdSales
let savedDetails

pool.connect = async () => ({
  async query(query, values = []) {
    const sql = query.replace(/\s+/g, ' ').trim()
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] }
    if (sql.startsWith('SELECT o.id_order')) return { rows: [{ ...order }] }
    if (sql.startsWith('SELECT d.id_delivery, d.order_id')) {
      return delivery ? { rows: [{ ...delivery, ...order, order_status: order.status }] } : { rows: [] }
    }
    if (sql.startsWith('SELECT id_order, client_id, status, total FROM orders')) {
      return { rows: [{ ...order }] }
    }
    if (sql.startsWith('SELECT id_client, delivery_address, name_or_business_name AS client_name')) {
      return {
        rows: [{
          id_client: order.client_id,
          delivery_address: order.delivery_address,
          client_name: order.client_name,
          client_email: null,
        }],
      }
    }
    if (sql.startsWith('UPDATE orders SET status')) {
      order.status = values[0]
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('UPDATE orders SET client_id')) {
      order.status = values[2]
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('SELECT id_sale FROM sales')) return { rows: [] }
    if (sql.startsWith('SELECT product_id, quantity FROM order_details')) {
      return { rows: [{ product_id: 12, quantity: 2 }] }
    }
    if (sql.startsWith('SELECT stock, name FROM products')) {
      return { rows: [{ stock, name: 'Producto de prueba' }] }
    }
    if (sql.startsWith('SELECT s.id_supplier')) return { rows: [] }
    if (sql.startsWith('UPDATE products SET stock')) {
      stock = values[0]
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('INSERT INTO sales')) {
      createdSales += 1
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('SELECT id_delivery, status FROM deliveries')) {
      return { rows: deliveryId ? [{ id_delivery: deliveryId, status: delivery?.status || 'Pendiente' }] : [] }
    }
    if (sql.startsWith('SELECT id_product FROM products WHERE id_product IN')) {
      return { rows: [{ id_product: 12 }] }
    }
    if (sql.startsWith('DELETE FROM order_details')) {
      savedDetails = []
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('INSERT INTO order_details')) {
      savedDetails.push(values)
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('INSERT INTO deliveries')) {
      deliveryId = 7
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('UPDATE deliveries SET status')) {
      if (delivery) delivery.status = values[0]
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('INSERT INTO notifications')) {
      const [recipient, clientId, category, message, relatedId] = values
      notifications.push({ recipient, clientId, category, message, relatedId })
      return {
        rows: [{
          id_notification: notifications.length,
          recipient_type: recipient,
          client_id: clientId,
          category,
          message,
          related_id: relatedId,
          is_read: false,
          created_at: new Date(),
        }],
      }
    }
    throw new Error(`Unexpected order status test query: ${sql}`)
  },
  release() {},
})

after(async () => {
  pool.connect = originalConnect
  await pool.end()
})

test('notifies the matching client once when order status changes', async () => {
  order = {
    id_order: 42,
    client_id: 77,
    total: 125000,
    payment_method: 'Transferencia',
    status: 'Pedido pendiente',
    client_name: 'Cliente de prueba',
    client_email: null,
    delivery_address: 'Calle de prueba',
  }
  deliveryId = null
  notifications.length = 0

  assert.equal(await changeOrderStatus('PED-042', 'Aprobado', { audience: 'admin', id: 1 }), 'PED-042')
  assert.equal(notifications.length, 2)

  const clientNotification = notifications.find((item) => item.recipient === 'client')
  assert.equal(clientNotification.clientId, 77)
  assert.equal(clientNotification.category, 'order-status')
  assert.match(clientNotification.message, /cambió a "Aprobado"/)

  await changeOrderStatus('PED-042', 'Aprobado', { audience: 'admin', id: 1 })
  assert.equal(notifications.length, 2)
})

test('generic order edits cannot bypass workflow status management', async () => {
  order.status = 'Pedido pendiente'
  deliveryId = null
  notifications.length = 0

  await saveModuleRecord(
    'orders',
    { clientId: 'CLI-077', totalValue: 125000, status: 'Aprobado' },
    { audience: 'admin', id: 1 },
    'PED-042',
  )

  assert.equal(order.status, 'Pedido pendiente')
  assert.equal(notifications.filter((item) => item.recipient === 'client').length, 0)
})

test('multipart order edits decode product details sent as JSON text', async () => {
  order.status = 'Pedido pendiente'
  deliveryId = null
  savedDetails = []

  await saveModuleRecord(
    'orders',
    {
      clientId: 'CLI-077',
      status: 'En reparto',
      items: JSON.stringify([{ productId: 'PRD-012', quantity: 2, unitPrice: 50 }]),
    },
    { audience: 'admin', id: 1 },
    'PED-042',
  )

  assert.equal(order.status, 'Pedido pendiente')
  assert.deepEqual(savedDetails, [[42, 12, 50, 2]])
})

test('delivery completion updates the order and records its sale once', async () => {
  order.status = 'En reparto'
  deliveryId = 7
  delivery = { id_delivery: 7, order_id: 42, status: 'Pendiente' }
  stock = 10
  createdSales = 0
  notifications.length = 0

  assert.equal(await changeDeliveryStatus('ENT-007', 'Entregado', { audience: 'admin', id: 1 }), 'ENT-007')
  assert.equal(order.status, 'Completado')
  assert.equal(delivery.status, 'Entregado')
  assert.equal(stock, 8)
  assert.equal(createdSales, 1)
  assert.equal(notifications.filter((item) => item.recipient === 'client').length, 1)
})

test('a delivery marked not completed leaves the order in reparto', async () => {
  order.status = 'En reparto'
  deliveryId = 7
  delivery = { id_delivery: 7, order_id: 42, status: 'Pendiente' }
  notifications.length = 0

  assert.equal(await changeDeliveryStatus('ENT-007', 'No completado', { audience: 'admin', id: 1 }), 'ENT-007')
  assert.equal(order.status, 'En reparto')
  assert.equal(delivery.status, 'No completado')
  assert.equal(notifications.length, 0)
})
