import 'dotenv/config'
import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { pool } from './db.js'
import authRouter from './routes/auth.js'
import modulesRouter, { getPublicCategories, getPublicProducts } from './routes/modules.js'
import notificationsRouter from './routes/notifications.js'
import paymentsRouter from './routes/payments.js'
import chatRouter from './routes/chat.js'
import { safeError } from './domain.js'
import { syncPermissionsCatalog } from './services/permissionsCatalog.js'

const app = express()
const port = Number(process.env.PORT || 3000)
app.set('trust proxy', 1)
const contentSecurityPolicy = {
  directives: {
    defaultSrc: ["'self'"],
    baseUri: ["'self'"],
    objectSrc: ["'none'"],
    frameAncestors: ["'none'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://googleapis.com'],
    fontSrc: ["'self'", 'https://gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'https:', 'http:'],
    connectSrc: ["'self'", 'https://api-colombia.com'],
  },
}

app.disable('x-powered-by')
app.use(helmet({ contentSecurityPolicy }))
app.use(express.json({ limit: '1mb' }))
app.use(cookieParser())

// Soporte CORS para modo standalone o peticiones cruzadas desde el frontend
app.use((request, response, next) => {
  const origin = request.headers.origin
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Access-Control-Allow-Credentials', 'true')
    response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Accept')
  }
  if (request.method === 'OPTIONS') {
    return response.sendStatus(204)
  }
  next()
})

app.get('/api/health', async (_request, response, next) => {
  try {
    await pool.query('SELECT 1')
    response.json({ status: 'ok', database: 'connected' })
  } catch (error) {
    next(error)
  }
})

app.get('/api/public/products', async (_request, response, next) => {
  try {
    response.json(await getPublicProducts())
  } catch (error) {
    next(error)
  }
})

app.get('/api/public/categories', async (_request, response, next) => {
  try {
    response.json(await getPublicCategories())
  } catch (error) {
    next(error)
  }
})

app.get('/', (_request, response) => {
  response.json({ mensaje: 'API de Lacombalpalo activa' })
})

app.use('/api/auth', authRouter)
app.use('/api/payments', paymentsRouter)
app.use('/api/chat', chatRouter)
app.use('/api/modules', modulesRouter)
app.use('/api/notifications', notificationsRouter)

app.use('/api', (_request, response) => {
  response.status(404).json({ error: 'Ruta de API no encontrada.' })
})

app.use((error, _request, response, _next) => {
  const safe = safeError(error)
  const status = Number(safe.status) || 500
  if (status >= 500) console.error('Error de API:', error.message || error)
  response.status(status).json({
    error: safe.message || 'Ocurrió un error al procesar la solicitud.',
  })
})

async function ensurePermissions() {
  try {
    await syncPermissionsCatalog(pool)
    await pool.query('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT NULL')
    await pool.query('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image_public_id VARCHAR(512)')
    await pool.query('ALTER TABLE product_categories ALTER COLUMN image TYPE TEXT')
    await pool.query('ALTER TABLE product_images ALTER COLUMN image_url TYPE TEXT')
    await pool.query(`ALTER TABLE clients
      ADD COLUMN IF NOT EXISTS profile_image_url TEXT,
      ADD COLUMN IF NOT EXISTS profile_image_public_id VARCHAR(512)`)
    await pool.query(`ALTER TABLE users
      ADD COLUMN IF NOT EXISTS profile_image_url TEXT,
      ADD COLUMN IF NOT EXISTS profile_image_public_id VARCHAR(512)`)
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_url TEXT NULL')
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_public_id VARCHAR(512)')
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS admin_notes TEXT NULL')
    await pool.query('ALTER TABLE product_images ADD COLUMN IF NOT EXISTS cloudinary_public_id VARCHAR(512)')
    await pool.query(`ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED',
      ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(100),
      ADD COLUMN IF NOT EXISTS wompi_transaction_id VARCHAR(100),
      ADD COLUMN IF NOT EXISTS payment_preference_id VARCHAR(100),
      ADD COLUMN IF NOT EXISTS payment_order_id VARCHAR(100),
      ADD COLUMN IF NOT EXISTS payment_transaction_id VARCHAR(100),
      ADD COLUMN IF NOT EXISTS payment_paid_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS payment_receipt_url TEXT,
      ADD COLUMN IF NOT EXISTS payment_receipt_public_id VARCHAR(512)`)
    await pool.query("UPDATE orders SET status = 'Completado' WHERE status = 'Entregado'")
    await pool.query(`UPDATE deliveries AS d
      SET status = 'Pendiente'
      FROM orders AS o
      WHERE d.order_id = o.id_order
        AND o.status = 'En reparto'
        AND d.status NOT IN ('Pendiente', 'No completado')`)
    await pool.query(`UPDATE deliveries AS d
      SET status = 'Entregado'
      FROM orders AS o
      WHERE d.order_id = o.id_order
        AND o.status = 'Completado'
        AND d.status <> 'Entregado'`)
    await pool.query(`INSERT INTO deliveries (order_id, address, status)
      SELECT o.id_order, COALESCE(NULLIF(c.delivery_address, ''), 'Por confirmar'), 'Pendiente'
      FROM orders AS o
      INNER JOIN clients AS c ON c.id_client = o.client_id
      WHERE o.status = 'En reparto'
        AND NOT EXISTS (SELECT 1 FROM deliveries AS d WHERE d.order_id = o.id_order)`)
    await pool.query(`UPDATE orders SET payment_status = 'ERROR'
      WHERE payment_method = 'Wompi' AND payment_status = 'PENDING'`)
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_payment_reference
      ON orders (payment_reference) WHERE payment_reference IS NOT NULL`)
  } catch (error) {
    console.warn('No se pudo verificar el catálogo de permisos al iniciar:', error?.message || error)
  }
}

await ensurePermissions()

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`API lista en http://0.0.0:${port}`)
})

async function shutdown(signal) {
  console.log(`Cerrando API por ${signal}.`)
  server.close(async () => {
    await pool.end()
    process.exit(0)
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
