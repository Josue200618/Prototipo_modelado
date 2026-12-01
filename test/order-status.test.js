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
const { changeOrderStatus, saveModuleRecord } = await import('../services/moduleWrites.js')
const originalConnect = pool.connect
const notifications = []
let order
let deliveryId

pool.connect = async () => ({
  async query(query, values = []) {
    const sql = query.replace(/\s+/g, ' ').trim()
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] }
    if (sql.startsWith('SELECT o.id_order')) return { rows: [{ ...order }] }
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
    if (sql.startsWith('SELECT id_delivery FROM deliveries')) {
      return { rows: deliveryId ? [{ id_delivery: deliveryId }] : [] }
    }
    if (sql.startsWith('INSERT INTO deliveries')) {
      deliveryId = 7
      return { rowCount: 1, rows: [] }
    }
    if (sql.startsWith('UPDATE deliveries SET status')) return { rowCount: 1, rows: [] }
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

test('generic order updates also notify when they change its status', async () => {
  order.status = 'Pedido pendiente'
  deliveryId = null
  notifications.length = 0

  await saveModuleRecord(
    'orders',
    { clientId: 'CLI-077', totalValue: 125000, status: 'Aprobado' },
    { audience: 'admin', id: 1 },
    'PED-042',
  )

  assert.equal(order.status, 'Aprobado')
  assert.equal(notifications.filter((item) => item.recipient === 'client').length, 1)
  assert.equal(
    notifications.find((item) => item.recipient === 'client').clientId,
    77,
  )
})
