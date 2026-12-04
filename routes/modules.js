import { Router } from 'express'
import { requireAuth, requireAudience, requirePermission } from '../middleware/auth.js'
import { listModules, listPublicCategories, listPublicProducts } from '../services/modulesService.js'
import { parseSingleImage } from '../middleware/imageUpload.js'
import { deleteCloudinaryImage, isCloudinaryConfigured, uploadImageBuffer } from '../services/cloudinaryService.js'
import {
  saveModuleRecord,
  removeModuleRecord,
  setModuleStatus,
  setCatalogStatus,
  changeOrderStatus,
  changeDeliveryStatus,
  createClientOrder,
  updateClientProfile,
  getProductImagePublicId,
  getCategoryImagePublicId,
  getOrderReceiptPublicId,
  getOrderPaymentReceiptPublicId,
} from '../services/moduleWrites.js'
import { modulePrefixes } from '../domain.js'

const router = Router()
router.use(requireAuth)

function hasAnyModuleAction(user, moduleKey, actions) {
  if (user?.audience === 'admin' || user?.role?.toLowerCase() === 'administrador') return true
  const permissions = user?.permissionCodes || []
  if (permissions.includes('*')) return true
  return actions.some((action) => permissions.includes(`${moduleKey}:${action}`))
}

function modulePermission(action) {
  return (request, response, next) => {
    const { moduleKey } = request.params
    if (!modulePrefixes[moduleKey]) return response.status(404).json({ error: 'Módulo no disponible.' })
    if (moduleKey === 'deliveries' && ['create', 'update', 'delete'].includes(action)) {
      return response.status(403).json({ error: 'Las entregas se crean al pasar un pedido a reparto y solo admiten cambios de estado.' })
    }
    if (action === 'status') {
      if (hasAnyModuleAction(request.user, moduleKey, ['status', 'update'])) return next()
      return response.status(403).json({ error: 'Tu rol no tiene permiso para esta acción.' })
    }
    return requirePermission(moduleKey, action)(request, response, next)
  }
}

router.get('/', async (request, response, next) => {
  try {
    response.json(await listModules(request.user))
  } catch (error) {
    next(error)
  }
})

router.patch('/deliveries/:id/status', requireAudience('admin', 'employee'), async (request, response, next) => {
  if (!hasAnyModuleAction(request.user, 'deliveries', ['workflow'])) {
    return response.status(403).json({ error: 'Tu rol no tiene permiso para gestionar el estado de las entregas.' })
  }
  try {
    const id = await changeDeliveryStatus(request.params.id, String(request.body?.status || ''), request.user)
    response.json({ id })
  } catch (error) {
    next(error)
  }
})

async function saveImageModuleRecord(moduleKey, request, displayId = null) {
  const settings = {
    categories: {
      valueField: 'image',
      publicIdField: 'imagePublicId',
      folder: 'lacombalpalo/categories',
      getPreviousPublicId: getCategoryImagePublicId,
    },
    orders: {
      valueField: 'receiptUrl',
      publicIdField: 'receiptPublicId',
      folder: 'lacombalpalo/order-receipts',
      getPreviousPublicId: getOrderReceiptPublicId,
    },
  }[moduleKey]
  if (!settings) return saveModuleRecord(moduleKey, request.body || {}, request.user, displayId)

  let uploaded = null
  let previousPublicId = null
  try {
    if (request.file) {
      request.body ||= {}
      if (displayId) previousPublicId = await settings.getPreviousPublicId(displayId)
      uploaded = await uploadImageBuffer(request.file.buffer, settings.folder)
      request.body[settings.valueField] = uploaded.url
      request.body[settings.publicIdField] = uploaded.publicId
    }
    const id = await saveModuleRecord(moduleKey, request.body || {}, request.user, displayId)
    if (previousPublicId && previousPublicId !== uploaded?.publicId && isCloudinaryConfigured()) {
      try {
        await deleteCloudinaryImage(previousPublicId)
      } catch (error) {
        console.error(`No se pudo eliminar la imagen anterior del módulo ${moduleKey}:`, error.message || error)
      }
    }
    return id
  } catch (error) {
    if (uploaded) {
      try {
        await deleteCloudinaryImage(uploaded.publicId)
      } catch (cleanupError) {
        console.error(`No se pudo limpiar una imagen sin guardar del módulo ${moduleKey}:`, cleanupError.message || cleanupError)
      }
    }
    throw error
  }
}

function createWithAudienceOrPermission(moduleKey, clientHandler, useImageSaver = false) {
  return async (request, response, next) => {
    try {
      if (request.user?.audience === 'client') {
        return await clientHandler(request, response)
      }
      if (!['admin', 'employee'].includes(request.user?.audience)) {
        return response.status(403).json({ error: 'No tienes permiso para esta acción.' })
      }
      return requirePermission(moduleKey, 'create')(request, response, async (permError) => {
        if (permError) return next(permError)
        try {
          const id = useImageSaver
            ? await saveImageModuleRecord(moduleKey, request)
            : await saveModuleRecord(moduleKey, request.body || {}, request.user)
          return response.status(201).json({ id })
        } catch (error) {
          return next(error)
        }
      })
    } catch (error) {
      return next(error)
    }
  }
}

router.post(
  '/orders',
  parseSingleImage('imageFile'),
  createWithAudienceOrPermission('orders', async (request, response) => (
    response.status(201).json(await createClientOrder(request.body || {}, request.user))
  ), true),
)

router.post(
  '/reviews',
  createWithAudienceOrPermission('reviews', async (request, response) => {
    const id = await saveModuleRecord('reviews', request.body || {}, request.user)
    return response.status(201).json({ id })
  }),
)

router.put('/clients/:id', requireAudience('admin', 'employee', 'client'), async (request, response, next) => {
  if (request.user.audience !== 'client' && !request.user.permissionCodes.includes('*') && !request.user.permissionCodes.includes('clients:update')) {
    return response.status(403).json({ error: 'Tu rol no tiene permiso para modificar clientes.' })
  }
  try {
    const id = await updateClientProfile(request.params.id, request.body || {}, request.user)
    response.json({ id })
  } catch (error) {
    next(error)
  }
})

router.patch('/orders/:id/status', requireAudience('admin', 'employee'), async (request, response, next) => {
  const status = String(request.body?.status || '')
  if (!hasAnyModuleAction(request.user, 'orders', ['workflow'])) {
    return response.status(403).json({ error: 'Tu rol no tiene permiso para cambiar el estado del pedido.' })
  }
  try {
    const id = await changeOrderStatus(request.params.id, status, request.user)
    response.json({ id })
  } catch (error) {
    next(error)
  }
})

async function saveProduct(request, response, next, displayId = null) {
  let uploadedImage = null
  let previousPublicId = null
  let id
  try {
    if (request.file) {
      if (displayId) previousPublicId = await getProductImagePublicId(displayId)
      uploadedImage = await uploadImageBuffer(request.file.buffer, 'lacombalpalo/products')
      request.body.image = uploadedImage.url
      request.body.imagePublicId = uploadedImage.publicId
    }
    id = await saveModuleRecord('products', request.body || {}, request.user, displayId)
  } catch (error) {
    if (uploadedImage) {
      try {
        await deleteCloudinaryImage(uploadedImage.publicId)
      } catch (cleanupError) {
        console.error('No se pudo limpiar una imagen de producto sin guardar:', cleanupError.message || cleanupError)
      }
    }
    return next(error)
  }

  if (previousPublicId && previousPublicId !== uploadedImage?.publicId && isCloudinaryConfigured()) {
    try {
      await deleteCloudinaryImage(previousPublicId)
    } catch (error) {
      console.error('No se pudo eliminar la imagen anterior del producto:', error.message || error)
    }
  }
  return response.status(displayId ? 200 : 201).json({ id })
}

router.post(
  '/products',
  requireAudience('admin', 'employee'),
  requirePermission('products', 'create'),
  parseSingleImage('imageFile'),
  (request, response, next) => saveProduct(request, response, next),
)

router.put(
  '/products/:id',
  requireAudience('admin', 'employee'),
  requirePermission('products', 'update'),
  parseSingleImage('imageFile'),
  (request, response, next) => saveProduct(request, response, next, request.params.id),
)

router.delete('/products/:id', requireAudience('admin', 'employee'), requirePermission('products', 'delete'), async (request, response, next) => {
  try {
    const publicId = await getProductImagePublicId(request.params.id)
    await removeModuleRecord('products', request.params.id)
    if (publicId && isCloudinaryConfigured()) {
      try {
        await deleteCloudinaryImage(publicId)
      } catch (error) {
        console.error('No se pudo eliminar la imagen del producto eliminado:', error.message || error)
      }
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/orders/:id', requireAudience('admin', 'employee'), requirePermission('orders', 'delete'), async (request, response, next) => {
  try {
    const publicIds = [
      await getOrderReceiptPublicId(request.params.id),
      await getOrderPaymentReceiptPublicId(request.params.id),
    ].filter(Boolean)
    await removeModuleRecord('orders', request.params.id)
    if (isCloudinaryConfigured()) {
      for (const publicId of new Set(publicIds)) {
        try {
          await deleteCloudinaryImage(publicId)
        } catch (error) {
          console.error('No se pudo eliminar una imagen del pedido eliminado:', error.message || error)
        }
      }
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/:moduleKey', requireAudience('admin', 'employee'), modulePermission('create'), parseSingleImage('imageFile'), async (request, response, next) => {
  try {
    const id = await saveImageModuleRecord(request.params.moduleKey, request)
    response.status(201).json({ id })
  } catch (error) {
    next(error)
  }
})

router.put('/:moduleKey/:id', requireAudience('admin', 'employee'), modulePermission('update'), parseSingleImage('imageFile'), async (request, response, next) => {
  try {
    const id = await saveImageModuleRecord(request.params.moduleKey, request, request.params.id)
    response.json({ id })
  } catch (error) {
    next(error)
  }
})

router.delete('/:moduleKey/:id', requireAudience('admin', 'employee'), modulePermission('delete'), async (request, response, next) => {
  try {
    const publicId = request.params.moduleKey === 'categories'
      ? await getCategoryImagePublicId(request.params.id)
      : null
    await removeModuleRecord(request.params.moduleKey, request.params.id)
    if (publicId && isCloudinaryConfigured()) {
      try {
        await deleteCloudinaryImage(publicId)
      } catch (error) {
        console.error('No se pudo eliminar la imagen de la categoría eliminada:', error.message || error)
      }
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/products/:id/catalog', requireAudience('admin', 'employee'), async (request, response, next) => {
  if (!hasAnyModuleAction(request.user, 'products', ['catalog', 'update'])) {
    return response.status(403).json({ error: 'Tu rol no tiene permiso para cambiar el catálogo.' })
  }
  try {
    await setCatalogStatus(request.params.id, request.body?.inCatalog)
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.patch('/:moduleKey/:id/status', requireAudience('admin', 'employee'), modulePermission('status'), async (request, response, next) => {
  try {
    await setModuleStatus(request.params.moduleKey, request.params.id, request.body?.status)
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

export async function getPublicProducts() {
  return listPublicProducts()
}

export async function getPublicCategories() {
  return listPublicCategories()
}

export default router
