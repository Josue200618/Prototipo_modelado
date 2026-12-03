import 'dotenv/config'
import { isIP } from 'node:net'
import { pool } from '../db.js'
import { deleteCloudinaryImage, isCloudinaryConfigured, uploadRemoteImage } from '../services/cloudinaryService.js'

const applyChanges = process.argv.includes('--apply')
const allowedHosts = new Set(
  (process.env.CLOUDINARY_MIGRATION_ALLOWED_HOSTS || 'images.unsplash.com')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean),
)

function parseMigrationUrl(value) {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase()
    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || hostname === 'localhost'
      || hostname.endsWith('.localhost')
      || hostname.endsWith('.local')
      || isIP(hostname)
      || !allowedHosts.has(hostname)
    ) return null
    return url
  } catch {
    return null
  }
}

async function main() {
  if (applyChanges && !isCloudinaryConfigured()) {
    throw new Error('Configura Cloudinary antes de ejecutar la migración con --apply.')
  }

  const { rows: images } = await pool.query(
    `SELECT id_image, image_url FROM product_images
     WHERE cloudinary_public_id IS NULL ORDER BY id_image`,
  )
  let migrated = 0
  let skipped = 0
  let failed = 0
  console.log(applyChanges
    ? `Migrando ${images.length} imágenes de productos a Cloudinary.`
    : `Vista previa: ${images.length} imágenes pendientes. Usa --apply para cargarlas.`)

  for (const image of images) {
    const source = parseMigrationUrl(image.image_url)
    if (!source) {
      skipped += 1
      console.warn(`Imagen ${image.id_image} omitida: la URL no es HTTPS en un dominio permitido.`)
      continue
    }
    if (!applyChanges) {
      console.log(`Imagen ${image.id_image}: lista (${source.hostname}).`)
      continue
    }

    let uploaded
    try {
      uploaded = await uploadRemoteImage(source.toString(), 'lacombalpalo/products')
      const result = await pool.query(
        `UPDATE product_images SET image_url = $1, cloudinary_public_id = $2
         WHERE id_image = $3 AND cloudinary_public_id IS NULL`,
        [uploaded.url, uploaded.publicId, image.id_image],
      )
      if (!result.rowCount) {
        await deleteCloudinaryImage(uploaded.publicId)
        skipped += 1
        console.log(`Imagen ${image.id_image} omitida: ya había sido actualizada.`)
        continue
      }
      migrated += 1
      console.log(`Imagen ${image.id_image}: migrada.`)
    } catch (error) {
      failed += 1
      if (uploaded) {
        try {
          await deleteCloudinaryImage(uploaded.publicId)
        } catch (cleanupError) {
          console.error(`No se pudo limpiar la imagen Cloudinary ${image.id_image}:`, cleanupError.message)
        }
      }
      console.error(`No se pudo migrar la imagen ${image.id_image}:`, error.message)
    }
  }

  console.log(`Resultado: ${migrated} migradas, ${skipped} omitidas, ${failed} fallidas.`)
  if (failed) process.exitCode = 1
}

main()
  .catch((error) => {
    console.error('Falló la migración de imágenes:', error.message)
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })
