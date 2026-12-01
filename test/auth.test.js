import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { once } from 'node:events'
import bcrypt from 'bcryptjs'
import cookieParser from 'cookie-parser'
import express from 'express'
import jwt from 'jsonwebtoken'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_PORT = '5432'
process.env.DB_USER = 'auth-test'
process.env.DB_PASSWORD = 'auth-test'
process.env.DB_NAME = 'auth-test'
process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters'
process.env.NODE_ENV = 'test'

const { pool } = await import('../db.js')
const { default: authRouter } = await import('../routes/auth.js')
const { saveModuleRecord } = await import('../services/moduleWrites.js')
const { listModules } = await import('../services/modulesService.js')

const testPassword = 'test-password-123'
const passwordHash = await bcrypt.hash(testPassword, 4)
let currentUserAccount = null
let currentUserProfile = null
let currentClientAccount = null
let currentClientProfile = null

pool.query = async (query, values = []) => {
  const sql = query.replace(/\s+/g, ' ')
  const email = values[0]

  if (sql.includes('SELECT u.id_user, u.password_hash')) {
    return {
      rows: currentUserAccount?.email === email ? [currentUserAccount] : [],
    }
  }
  if (sql.includes('SELECT id_client, email, password_hash, status FROM clients')) {
    return {
      rows: currentClientAccount?.email === email ? [currentClientAccount] : [],
    }
  }
  if (sql.includes('SELECT u.id_user, u.email, u.first_name')) {
    return { rows: currentUserProfile ? [currentUserProfile] : [] }
  }
  if (sql.includes('SELECT id_client, name_or_business_name, email, status, phone, person_type')) {
    return { rows: currentClientProfile ? [currentClientProfile] : [] }
  }
  if (sql.includes('FROM role_permissions AS rp')) {
    return { rows: [] }
  }
  throw new Error(`Unexpected auth test query: ${sql}`)
}

const app = express()
app.use(express.json())
app.use(cookieParser())
app.use('/api/auth', authRouter)

let server
let baseUrl

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  baseUrl = `http://127.0.0.1:${server.address().port}/api/auth`
})

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
  await pool.end()
})

function setUserAccount(roleName, email) {
  currentUserAccount = {
    id_user: 12,
    email,
    password_hash: passwordHash,
    status: 1,
    role_name: roleName,
    role_status: 1,
  }
  currentUserProfile = {
    id_user: 12,
    email,
    first_name: 'Cuenta',
    second_name: null,
    first_surname: 'Prueba',
    second_surname: null,
    status: 1,
    id_role: 4,
    role_name: roleName,
  }
  currentClientAccount = null
  currentClientProfile = null
}

async function postLogin(email, audience) {
  const body = { email, password: testPassword }
  if (audience) body.audience = audience
  return fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function assertBearerSession(response, expectedAudience) {
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.user.audience, expectedAudience)
  assert.ok(result.token)
  assert.match(response.headers.get('set-cookie'), /lacombalpalo_session=.*HttpOnly/)
  assert.equal(jwt.verify(result.token, process.env.JWT_SECRET).audience, expectedAudience)

  const meResponse = await fetch(`${baseUrl}/me`, {
    headers: { Authorization: `Bearer ${result.token}` },
  })
  assert.equal(meResponse.status, 200)
  const meResult = await meResponse.json()
  assert.equal(meResult.user.audience, expectedAudience)
}

test('login without audience infers administrator and returns bearer token', async () => {
  setUserAccount('Administrador', 'admin@example.test')
  await assertBearerSession(await postLogin('admin@example.test'), 'admin')
})

test('login without audience infers employee and returns bearer token', async () => {
  setUserAccount('Operario', 'employee@example.test')
  await assertBearerSession(await postLogin('employee@example.test'), 'employee')
})

test('login without audience falls back to client accounts', async () => {
  const email = 'client@example.test'
  currentUserAccount = null
  currentUserProfile = null
  currentClientAccount = {
    id_client: 27,
    email,
    password_hash: passwordHash,
    status: 1,
  }
  currentClientProfile = {
    id_client: 27,
    name_or_business_name: 'Cliente de prueba',
    email,
    status: 1,
    phone: '3000000000',
    person_type: 'Natural',
    document_type: 'CC',
    document_number: '12345678',
    department: 'Antioquia',
    municipality: 'Medellín',
    delivery_address: 'Calle de prueba',
  }

  await assertBearerSession(await postLogin(email), 'client')
})

test('login keeps supporting an explicit audience for existing clients', async () => {
  const email = 'client-explicit@example.test'
  currentUserAccount = null
  currentUserProfile = null
  currentClientAccount = {
    id_client: 28,
    email,
    password_hash: passwordHash,
    status: 1,
  }
  currentClientProfile = {
    id_client: 28,
    name_or_business_name: 'Cliente explícito',
    email,
    status: 1,
    phone: '3000000000',
    person_type: 'Natural',
    document_type: 'CC',
    document_number: '87654321',
    department: 'Antioquia',
    municipality: 'Medellín',
    delivery_address: 'Otra calle',
  }

  await assertBearerSession(await postLogin(email, 'client'), 'client')
})

test('updating an order persists admin notes without dropping an omitted note', async () => {
  const calls = []
  const connection = {
    async query(query, values = []) {
      const sql = query.replace(/\s+/g, ' ')
      calls.push({ sql, values })
      if (sql === 'SELECT delivery_address FROM clients WHERE id_client = $1 LIMIT 1') {
        return { rows: { delivery_address: 'Calle de prueba' } }
      }
      if (sql.startsWith('UPDATE orders SET client_id')) return { rowCount: 1, rows: [] }
      if (sql.startsWith('SELECT id_sale FROM sales')) return { rows: [] }
      if (sql.startsWith('SELECT id_delivery FROM deliveries')) return { rows: [] }
      if (sql.startsWith('UPDATE deliveries SET status')) return { rowCount: 1, rows: [] }
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] }
      }
      throw new Error(`Unexpected order test query: ${sql}`)
    },
    release() {},
  }
  const originalConnect = pool.connect
  pool.connect = async () => connection

  try {
    await saveModuleRecord(
      'orders',
      {
        clientId: 'CLI-001',
        totalValue: 125000,
        paymentMethod: 'Transferencia',
        receiptUrl: 'COMP-PED-001',
        adminNotes: 'Confirmar horario de entrega',
      },
      { id: 4, audience: 'admin' },
      'PED-001',
    )
  } finally {
    pool.connect = originalConnect
  }

  const update = calls.find((call) => call.sql.startsWith('UPDATE orders SET client_id'))
  assert.match(update.sql, /admin_notes = CASE WHEN \$7 THEN \$8 ELSE admin_notes END/)
  assert.equal(update.values[6], true)
  assert.equal(update.values[7], 'Confirmar horario de entrega')
})

test('order listings expose the saved admin notes', async () => {
  const originalQuery = pool.query
  pool.query = async (query) => {
    const sql = query.replace(/\s+/g, ' ')
    if (sql.includes('FROM orders AS o')) {
      return {
        rows: [{
          id_order: 1,
          client_id: 2,
          order_date: new Date('2026-11-30T12:00:00Z'),
          status: 'Pedido pendiente',
          total: '125000.00',
          payment_method: 'Transferencia',
          receipt_url: 'COMP-PED-001',
          admin_notes: 'Confirmar horario de entrega',
          client_name: 'Cliente de prueba',
          client_email: 'client@example.test',
          client_phone: '3000000000',
          department: 'Antioquia',
          municipality: 'Medellín',
          address: 'Calle de prueba',
          scheduled_date: null,
        }],
      }
    }
    if (sql.includes('FROM order_details AS od')) return { rows: [] }
    throw new Error(`Unexpected orders list query: ${sql}`)
  }

  try {
    const modules = await listModules({
      audience: 'employee',
      permissionCodes: ['orders:read'],
    })
    assert.equal(modules.orders[0].adminNotes, 'Confirmar horario de entrega')
  } finally {
    pool.query = originalQuery
  }
})
