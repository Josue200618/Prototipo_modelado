export const CANONICAL_MODULES = [
  ['dashboard', 'Dashboard', 'Métricas y estadísticas', ['read', 'export']],
  ['roles', 'Roles', 'Gestión de roles y privilegios', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
  ['users', 'Usuarios', 'Gestión de usuarios y empleados', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
  ['products', 'Productos', 'Gestión de productos y stock', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status', 'catalog']],
  ['categories', 'Categorías', 'Gestión de categorías de productos', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
  ['suppliers', 'Proveedores', 'Gestión de proveedores y suministros', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
  ['purchases', 'Compras', 'Abastecimiento de inventario', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'export']],
  ['clients', 'Clientes', 'Gestión de clientes', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
  ['orders', 'Pedidos', 'Gestión de pedidos', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'approve']],
  ['sales', 'Ventas', 'Gestión de ventas y comprobantes', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'export']],
  ['deliveries', 'Entregas', 'Gestión y aprobación de entregas', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'approve']],
  ['reviews', 'Reseñas', 'Gestión de opiniones y valoraciones', ['read', 'search', 'filter', 'create', 'detail', 'update', 'delete', 'status']],
]

export const CANONICAL_PRIVILEGES = [
  ['read', 'Consultar'],
  ['search', 'Buscar'],
  ['filter', 'Filtrar'],
  ['create', 'Crear'],
  ['detail', 'Ver detalle'],
  ['update', 'Editar'],
  ['delete', 'Eliminar'],
  ['status', 'Cambiar estado'],
  ['catalog', 'Catálogo'],
  ['approve', 'Aprobar'],
  ['export', 'Exportar'],
]

export const ALL_CANONICAL_CODES = new Set(
  CANONICAL_MODULES.flatMap(([moduleKey, , , actions]) => actions.map((action) => `${moduleKey}:${action}`)),
)

export async function syncPermissionsCatalog(executor) {
  let paramIndex = 1
  const moduleValues = CANONICAL_MODULES.map(() => `($${paramIndex++}, $${paramIndex++}, $${paramIndex++})`).join(', ')
  await executor.query(
    `INSERT INTO permissions (module_key, name, description) VALUES ${moduleValues} ON CONFLICT DO NOTHING`,
    CANONICAL_MODULES.flatMap(([moduleKey, name, description]) => [moduleKey, name, description]),
  )

  paramIndex = 1
  const privilegeValues = CANONICAL_PRIVILEGES.map(() => `($${paramIndex++}, $${paramIndex++})`).join(', ')
  await executor.query(
    `INSERT INTO privileges (action_key, name) VALUES ${privilegeValues} ON CONFLICT DO NOTHING`,
    CANONICAL_PRIVILEGES.flat(),
  )

  paramIndex = 1
  const conditions = CANONICAL_MODULES.map(([_moduleKey, , , actions]) => {
    const modParam = `$${paramIndex++}`
    const placeholders = actions.map(() => `$${paramIndex++}`).join(', ')
    return `(p.module_key = ${modParam} AND v.action_key IN (${placeholders}))`
  }).join(' OR ')

  const conditionParams = CANONICAL_MODULES.flatMap(([moduleKey, , , actions]) => [moduleKey, ...actions])
  await executor.query(
    `INSERT INTO permission_privileges (permission_id, privilege_id)
     SELECT p.id_permission, v.id_privilege
     FROM permissions AS p
     CROSS JOIN privileges AS v
     WHERE ${conditions}
     ON CONFLICT DO NOTHING`,
    conditionParams,
  )

  await executor.query(
    `INSERT INTO role_permissions (role_id, permission_id, privilege_id)
     SELECT r.id_role, pp.permission_id, pp.privilege_id
     FROM roles AS r
     CROSS JOIN permission_privileges AS pp
     WHERE LOWER(r.name) = 'administrador'
     ON CONFLICT DO NOTHING`,
  )
}
