import { pool } from '../db.js'
import { formatId } from '../domain.js'

const moduleSpanishNames = {
  dashboard: 'Dashboard',
  roles: 'Roles y permisos',
  users: 'Usuarios',
  products: 'Productos',
  categories: 'Categorías',
  suppliers: 'Proveedores',
  purchases: 'Compras',
  clients: 'Clientes',
  orders: 'Pedidos',
  sales: 'Ventas',
  deliveries: 'Entregas',
  reviews: 'Reseñas',
}

const privilegeNames = {
  read: 'Consultar (acceso al módulo)',
  search: 'Buscar',
  filter: 'Filtrar',
  create: 'Crear',
  detail: 'Ver detalle',
  update: 'Editar',
  delete: 'Eliminar',
  status: 'Cambiar estado',
  catalog: 'Catálogo',
  approve: 'Aprobar',
  export: 'Exportar PDF',
}

function isActive(value) {
  return Number(value) === 1 ? 'Activo' : 'Inactivo'
}

function formatCurrency(value) {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(Number(value) || 0)
}

function formatDate(value) {
  if (!value) return ''
  return new Date(value).toLocaleDateString('es-CO')
}

function canRead(user, key) {
  if (user.audience === 'admin') return true
  if (user.audience === 'client') return ['products', 'clients', 'orders', 'deliveries', 'reviews'].includes(key)
  return user.permissionCodes?.some((permission) => (
    permission === '*'
    || permission === `${key}:read`
    || permission.startsWith(`${key}:`)
  ))
}

async function getRoles() {
  const { rows } = await pool.query(
    `SELECT r.id_role, r.name, r.description, r.status,
            STRING_AGG(DISTINCT p.module_key || ':' || v.action_key, ',' ORDER BY p.module_key || ':' || v.action_key) AS permission_codes
     FROM roles AS r
     LEFT JOIN role_permissions AS rp ON rp.role_id = r.id_role
     LEFT JOIN permissions AS p ON p.id_permission = rp.permission_id
     LEFT JOIN privileges AS v ON v.id_privilege = rp.privilege_id
     GROUP BY r.id_role, r.name, r.description, r.status
     ORDER BY r.id_role`,
  )
  return rows.map((row) => {
    const permissionCodes = row.permission_codes ? row.permission_codes.split(',') : []
    const moduleAccess = [...new Set(permissionCodes.map((code) => code.split(/[:,\s.-]/)[0].trim()))]
    const isAll = row.name.toLowerCase() === 'administrador'
      || moduleAccess.length >= Object.keys(moduleSpanishNames).length
      || permissionCodes.includes('*')

    const moduleLabels = moduleAccess.map((m) => moduleSpanishNames[m] || m)
    let permissionsSummary = 'Sin permisos'
    if (isAll) {
      permissionsSummary = 'Todo'
    } else if (moduleLabels.length <= 5) {
      permissionsSummary = moduleLabels.join(', ')
    } else {
      permissionsSummary = `${moduleLabels.slice(0, 5).join(', ')} (+${moduleLabels.length - 5} más)`
    }

    return {
      id: formatId('roles', row.id_role),
      name: row.name,
      description: row.description || '',
      permissions: permissionsSummary,
      moduleAccess: isAll ? ['*'] : moduleAccess,
      permissionCodes: isAll ? ['*'] : permissionCodes,
      status: isActive(row.status),
      estado: Number(row.status),
    }
  })
}

async function getUsers() {
  const { rows } = await pool.query(
    `SELECT u.id_user, u.role_id, u.identification_type, u.identification,
            u.first_name, u.second_name, u.first_surname, u.second_surname,
            u.email, u.phone, u.status, r.name AS role_name
     FROM users AS u
     INNER JOIN roles AS r ON r.id_role = u.role_id
     ORDER BY u.id_user`,
  )
  return rows.map((row) => ({
    id: formatId('users', row.id_user),
    name: [row.first_name, row.second_name, row.first_surname, row.second_surname].filter(Boolean).join(' '),
    tipo_identificacion: row.identification_type,
    identificacion: row.identification,
    primer_nombre: row.first_name,
    segundo_nombre: row.second_name || '',
    primer_apellido: row.first_surname,
    segundo_apellido: row.second_surname || '',
    email: row.email,
    correo: row.email,
    phone: row.phone,
    telefono: row.phone,
    role: row.role_name,
    roleId: formatId('roles', row.role_id),
    status: isActive(row.status),
    estado: Number(row.status),
  }))
}

async function getProducts() {
  let hasInCatalog = false
  try {
    const { rows: cols } = await pool.query(
      `SELECT COUNT(*)::int AS count FROM information_schema.columns 
       WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'in_catalog'`,
    )
    hasInCatalog = (cols[0]?.count || 0) > 0
  } catch {}

  const inCatalogCol = hasInCatalog ? 'p.in_catalog' : '1 AS in_catalog'
  const { rows } = await pool.query(
    `SELECT p.id_product, p.name, p.description, p.base_price, p.stock, p.status,
            ${inCatalogCol},
            c.name AS category, pi.image_url, pi.cloudinary_public_id
     FROM products AS p
     INNER JOIN product_categories AS c ON c.id_category = p.category_id
     LEFT JOIN product_images AS pi ON pi.product_id = p.id_product AND pi.is_primary = 1
     ORDER BY p.id_product`,
  )
  return rows.map((row) => ({
    id: formatId('products', row.id_product),
    name: row.name,
    description: row.description,
    category: row.category,
    price: formatCurrency(row.base_price),
    priceValue: Number(row.base_price),
    stock: Number(row.stock),
    image: row.image_url || '',
    imagePublicId: row.cloudinary_public_id || '',
    status: isActive(row.status),
    estado: Number(row.status),
    in_catalog: row.in_catalog !== undefined && row.in_catalog !== null ? Number(row.in_catalog) === 1 : true,
    inCatalog: row.in_catalog !== undefined && row.in_catalog !== null ? Number(row.in_catalog) === 1 : true,
  }))
}

async function getSuppliers() {
  const { rows } = await pool.query(
    `SELECT s.id_supplier, s.document_type, s.document_number, s.name, s.phone, s.email,
            s.department, s.municipality, s.address, s.status,
            sp.product_id, sp.acquisition_cost, sp.minimum_stock, p.name AS product_name,
            p.stock AS product_stock
     FROM suppliers AS s
     LEFT JOIN supplier_products AS sp
       ON sp.id_supplier_product = (
         SELECT MIN(sp2.id_supplier_product)
         FROM supplier_products AS sp2
         WHERE sp2.supplier_id = s.id_supplier
       )
     LEFT JOIN products AS p ON p.id_product = sp.product_id
     ORDER BY s.id_supplier`,
  )
  return rows.map((row) => ({
    id: formatId('suppliers', row.id_supplier),
    name: row.name,
    tipo_de_documento: row.document_type,
    num_documento: row.document_number,
    phone: row.phone,
    telefono: row.phone,
    email: row.email,
    correo: row.email,
    department: row.department,
    departamento: row.department,
    municipality: row.municipality,
    municipio: row.municipality,
    address: row.address,
    direccion: row.address,
    productId: row.product_id ? formatId('products', row.product_id) : '',
    product: row.product_name || '',
    acquisitionCost: Number(row.acquisition_cost || 0),
    minStock: Number(row.minimum_stock || 0),
    stock: Number(row.product_stock || 0),
    status: isActive(row.status),
    estado: Number(row.status),
  }))
}

async function getPurchases() {
  const { rows } = await pool.query(
    `SELECT pu.id_purchase, pu.supplier_id, pu.purchase_date, pu.total, pu.status,
            s.name AS supplier_name
     FROM purchases AS pu
     INNER JOIN suppliers AS s ON s.id_supplier = pu.supplier_id
     ORDER BY pu.id_purchase DESC`,
  )
  if (!rows.length) return []
  const ids = rows.map((row) => row.id_purchase)
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(',')
  const { rows: detailRows } = await pool.query(
    `SELECT pd.purchase_id, pd.product_id, pd.quantity, pd.unit_price, p.name AS product_name
     FROM purchase_details AS pd
     INNER JOIN products AS p ON p.id_product = pd.product_id
     WHERE pd.purchase_id IN (${placeholders})
     ORDER BY pd.id_purchase_detail`,
    ids,
  )
  const detailsByPurchase = new Map()
  detailRows.forEach((detail) => {
    const items = detailsByPurchase.get(detail.purchase_id) || []
    const productId = formatId('products', detail.product_id)
    items.push({
      id: productId,
      productId,
      name: detail.product_name,
      quantity: Number(detail.quantity || 0),
      unitPrice: Number(detail.unit_price || 0),
    })
    detailsByPurchase.set(detail.purchase_id, items)
  })
  return rows.map((row) => {
    const items = detailsByPurchase.get(row.id_purchase) || []
    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0)
    const productSummary = items.length > 1
      ? `${items[0].name} (+${items.length - 1} más)`
      : (items[0]?.name || '')
    return {
      id: formatId('purchases', row.id_purchase),
      supplierId: formatId('suppliers', row.supplier_id),
      supplier: row.supplier_name,
      productId: items[0]?.productId || '',
      product: productSummary,
      quantity: totalQuantity,
      total: Number(row.total),
      date: row.purchase_date instanceof Date ? row.purchase_date.toISOString().slice(0, 10) : String(row.purchase_date).slice(0, 10),
      status: row.status,
      items,
    }
  })
}

async function getClients(user) {
  const clientFilter = user.audience === 'client' ? 'WHERE id_client = $1' : ''
  const { rows } = await pool.query(
    `SELECT id_client, person_type, document_type, document_number, name_or_business_name,
            phone, email, department, municipality, delivery_address, status, created_at
     FROM clients ${clientFilter}
     ORDER BY id_client`,
    user.audience === 'client' ? [user.id] : [],
  )
  return rows.map((row) => ({
    id: formatId('clients', row.id_client),
    name: row.name_or_business_name,
    email: row.email,
    phone: row.phone,
    address: row.delivery_address,
    department: row.department,
    municipality: row.municipality,
    personType: row.person_type,
    documentType: row.document_type,
    documentNumber: row.document_number,
    tipo_persona: row.person_type,
    tipo_documento: row.document_type,
    num_documento: row.document_number,
    nombre_o_razon_social: row.name_or_business_name,
    telefono: row.phone,
    correo: row.email,
    direccion: row.delivery_address,
    status: isActive(row.status),
    estado: Number(row.status),
    createdAt: row.created_at,
  }))
}

async function fetchOrderDetailsByOrderIds(orderIds) {
  const detailsByOrder = new Map()
  if (!orderIds.length) return detailsByOrder
  const uniqueIds = [...new Set(orderIds)]
  const placeholders = uniqueIds.map((_, index) => `$${index + 1}`).join(',')
  const { rows: detailRows } = await pool.query(
    `SELECT od.order_id, od.product_id, od.unit_price, od.quantity, p.name AS product_name
     FROM order_details AS od
     INNER JOIN products AS p ON p.id_product = od.product_id
     WHERE od.order_id IN (${placeholders})
     ORDER BY od.id_order_detail`,
    uniqueIds,
  )
  detailRows.forEach((detail) => {
    const items = detailsByOrder.get(detail.order_id) || []
    const productId = formatId('products', detail.product_id)
    items.push({
      id: productId,
      productId,
      name: detail.product_name,
      unitPrice: Number(detail.unit_price),
      quantity: Number(detail.quantity),
    })
    detailsByOrder.set(detail.order_id, items)
  })
  return detailsByOrder
}

async function getOrders(user) {
  const clientFilter = user.audience === 'client' ? 'WHERE o.client_id = $1' : ''
  const { rows } = await pool.query(
    `SELECT o.id_order, o.client_id, o.order_date, o.status, o.total, o.payment_method, o.receipt_url, o.receipt_public_id, o.admin_notes,
            o.payment_status, o.payment_reference, o.payment_receipt_url,
            c.name_or_business_name AS client_name, c.email AS client_email, c.phone AS client_phone,
            c.department, c.municipality, COALESCE(NULLIF(d.address, ''), c.delivery_address) AS address, d.scheduled_date
     FROM orders AS o
     INNER JOIN clients AS c ON c.id_client = o.client_id
     LEFT JOIN deliveries AS d ON d.order_id = o.id_order
     ${clientFilter}
     ORDER BY o.id_order DESC`,
    user.audience === 'client' ? [user.id] : [],
  )
  if (!rows.length) return []
  const detailsByOrder = await fetchOrderDetailsByOrderIds(rows.map((row) => row.id_order))
  return rows.map((row) => {
    const id = formatId('orders', row.id_order)
    const items = detailsByOrder.get(row.id_order) || []
    const generatedAt = row.order_date instanceof Date
      ? row.order_date.toISOString()
      : new Date(row.order_date).toISOString()
    const address = row.address || ''
    const payment = row.payment_method || 'Por definir'
    const total = Number(row.total)
    return {
      id,
      clientId: formatId('clients', row.client_id),
      client: row.client_name,
      clientEmail: row.client_email,
      clientPhone: row.client_phone || '',
      items,
      payment,
      total: formatCurrency(total),
      totalValue: total,
      status: row.status,
      date: formatDate(row.order_date),
      createdAt: generatedAt,
      address,
      department: row.department || '',
      municipality: row.municipality || '',
      scheduledDate: row.scheduled_date,
      receiptUrl: row.receipt_url || '',
      receiptPublicId: row.receipt_public_id || '',
      paymentStatus: row.payment_status || 'NOT_REQUIRED',
      paymentReference: row.payment_reference || '',
      paymentReceiptUrl: row.payment_receipt_url || '',
      adminNotes: row.admin_notes || '',
      receipt: {
        number: `COMP-${id}`,
        generatedAt,
        clientName: row.client_name,
        clientEmail: row.client_email,
        paymentMethod: payment,
        paymentStatus: 'Registrado',
        items,
        total,
        address,
        department: row.department || '',
        municipality: row.municipality || '',
      },
    }
  })
}

async function getSales() {
  const { rows } = await pool.query(
    `SELECT s.id_sale, s.order_id, s.sale_date, s.payment_method, s.total, s.status,
            o.client_id, c.name_or_business_name AS client_name, c.email AS client_email,
            c.phone AS client_phone, c.department, c.municipality,
            COALESCE(NULLIF(d.address, ''), c.delivery_address) AS delivery_address
     FROM sales AS s
     INNER JOIN orders AS o ON o.id_order = s.order_id
     INNER JOIN clients AS c ON c.id_client = o.client_id
     LEFT JOIN deliveries AS d ON d.order_id = o.id_order
     ORDER BY s.id_sale DESC`,
  )
  if (!rows.length) return []
  const detailsByOrder = await fetchOrderDetailsByOrderIds(rows.map((row) => row.order_id))
  return rows.map((row) => {
    const orderCode = formatId('orders', row.order_id)
    const total = Number(row.total)
    return {
      id: formatId('sales', row.id_sale),
      order: orderCode,
      orderId: orderCode,
      payment: row.payment_method,
      total: formatCurrency(total),
      totalValue: total,
      status: row.status,
      clientId: formatId('clients', row.client_id),
      client: row.client_name,
      clientEmail: row.client_email,
      clientPhone: row.client_phone || '',
      address: row.delivery_address || '',
      department: row.department || '',
      municipality: row.municipality || '',
      date: formatDate(row.sale_date),
      saleDate: row.sale_date instanceof Date ? row.sale_date.toISOString().slice(0, 10) : String(row.sale_date).slice(0, 10),
      items: detailsByOrder.get(row.order_id) || [],
    }
  })
}
async function getDeliveries(user) {
  const clientFilter = user.audience === 'client' ? 'AND o.client_id = $1' : ''
  const { rows } = await pool.query(
    `SELECT d.id_delivery, d.order_id, d.address, d.scheduled_date, d.status,
            o.client_id, o.total AS order_total, o.payment_method AS order_payment, o.status AS order_status,
            c.name_or_business_name AS client_name, c.email AS client_email, c.phone AS client_phone,
            c.department, c.municipality, c.delivery_address AS client_address
     FROM deliveries AS d
     INNER JOIN orders AS o ON o.id_order = d.order_id
     INNER JOIN clients AS c ON c.id_client = o.client_id
     WHERE o.status IN ('En reparto', 'Completado')
     ${clientFilter}
     ORDER BY d.id_delivery DESC`,
    user.audience === 'client' ? [user.id] : [],
  )
  if (!rows.length) return []
  const detailsByOrder = await fetchOrderDetailsByOrderIds(rows.map((row) => row.order_id))
  return rows.map((row) => {
    const orderCode = formatId('orders', row.order_id)
    const orderTotal = Number(row.order_total || 0)
    return {
      id: formatId('deliveries', row.id_delivery),
      order: orderCode,
      orderId: orderCode,
      address: row.address,
      clientAddress: row.client_address || '',
      department: row.department || '',
      municipality: row.municipality || '',
      date: row.scheduled_date ? formatDate(row.scheduled_date) : 'Por coordinar',
      scheduledDate: row.scheduled_date
        ? (row.scheduled_date instanceof Date ? row.scheduled_date.toISOString().slice(0, 10) : String(row.scheduled_date).slice(0, 10))
        : '',
      status: row.status,
      clientId: formatId('clients', row.client_id),
      client: row.client_name,
      clientEmail: row.client_email,
      clientPhone: row.client_phone || '',
      payment: row.order_payment || 'Por definir',
      orderStatus: row.order_status || '',
      total: formatCurrency(orderTotal),
      totalValue: orderTotal,
      items: detailsByOrder.get(row.order_id) || [],
    }
  })
}

async function getReviews(user) {
  const clientFilter = user.audience === 'client' ? 'WHERE r.client_id = $1' : ''
  const { rows } = await pool.query(
    `SELECT r.id_review, r.client_id, r.order_id, r.product_id, r.rating, r.comment, r.status,
            r.created_at, c.name_or_business_name AS client_name, c.email AS client_email
     FROM reviews AS r
     INNER JOIN clients AS c ON c.id_client = r.client_id
     ${clientFilter}
     ORDER BY r.id_review DESC`,
    user.audience === 'client' ? [user.id] : [],
  )
  return rows.map((row) => ({
    id: formatId('reviews', row.id_review),
    clientId: formatId('clients', row.client_id),
    client: row.client_name,
    clientEmail: row.client_email,
    orderId: row.order_id ? formatId('orders', row.order_id) : '',
    productId: row.product_id ? formatId('products', row.product_id) : '',
    rating: `${row.rating}/5`,
    ratingValue: Number(row.rating),
    comment: row.comment,
    date: formatDate(row.created_at),
    status: row.status,
  }))
}

async function getCategories() {
  let hasImageCol = false
  try {
    const { rows: cols } = await pool.query(
      `SELECT COUNT(*)::int AS count FROM information_schema.columns 
       WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'image'`,
    )
    hasImageCol = (cols[0]?.count || 0) > 0
  } catch {}

  const { rows } = await pool.query(
    hasImageCol
      ? `SELECT id_category, name, description, image, image_public_id, status FROM product_categories ORDER BY id_category`
      : `SELECT id_category, name, description, status FROM product_categories ORDER BY id_category`,
  )
  return rows.map((row) => ({
    id: formatId('categories', row.id_category),
    id_category: row.id_category,
    name: row.name,
    description: row.description || '',
    image: row.image || '',
    imagePublicId: row.image_public_id || '',
    status: isActive(row.status),
    estado: Number(row.status),
  }))
}

const readers = {
  roles: getRoles,
  users: getUsers,
  products: getProducts,
  categories: getCategories,
  suppliers: getSuppliers,
  purchases: getPurchases,
  clients: getClients,
  orders: getOrders,
  sales: getSales,
  deliveries: getDeliveries,
  reviews: getReviews,
}

export async function listModules(user) {
  const rows = Object.fromEntries(Object.keys(readers).map((key) => [key, []]))
  await Promise.all(Object.entries(readers).map(async ([key, reader]) => {
    if (canRead(user, key)) rows[key] = await reader(user)
  }))
  return rows
}

export async function listPublicProducts() {
  const products = await getProducts()
  return products.filter((product) => product.status === 'Activo' && product.in_catalog !== false && product.inCatalog !== false)
}

export async function listPublicCategories() {
  const categories = await getCategories()
  return categories.filter((category) => category.status === 'Activo')
}
