import { v2 as cloudinary } from 'cloudinary'

export function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME
    && process.env.CLOUDINARY_API_KEY
    && process.env.CLOUDINARY_API_SECRET,
  )
}

function getCloudinary() {
  if (!isCloudinaryConfigured()) {
    throw Object.assign(
      new Error('Configura CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY y CLOUDINARY_API_SECRET en el backend.'),
      { status: 503 },
    )
  }
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  })
  return cloudinary
}

export async function uploadImageBuffer(buffer, folder) {
  const client = getCloudinary()
  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      { folder, resource_type: 'image', allowed_formats: ['jpg', 'png', 'webp'] },
      (error, result) => {
        if (error) {
          console.error('Falló la carga de una imagen a Cloudinary:', error.message || error)
          reject(Object.assign(new Error('Cloudinary no pudo guardar la imagen. Inténtalo nuevamente.'), { status: 502 }))
          return
        }
        if (!result?.secure_url || !result?.public_id) {
          reject(Object.assign(new Error('Cloudinary no devolvió los datos de la imagen guardada.'), { status: 502 }))
          return
        }
        resolve({ url: result.secure_url, publicId: result.public_id })
      },
    )
    stream.end(buffer)
  })
}

export async function uploadRemoteImage(url, folder) {
  const client = getCloudinary()
  try {
    const result = await client.uploader.upload(url, {
      folder,
      resource_type: 'image',
      allowed_formats: ['jpg', 'png', 'webp'],
    })
    if (!result?.secure_url || !result?.public_id) {
      throw new Error('Cloudinary no devolvió los datos de la imagen guardada.')
    }
    return { url: result.secure_url, publicId: result.public_id }
  } catch (error) {
    console.error('Falló la migración de una imagen a Cloudinary:', error.message || error)
    throw Object.assign(new Error('Cloudinary no pudo migrar la imagen. Verifica que la URL siga disponible y sea compatible.'), { status: 502 })
  }
}

export async function deleteCloudinaryImage(publicId) {
  if (!publicId) return
  const client = getCloudinary()
  const result = await client.uploader.destroy(publicId, { resource_type: 'image', invalidate: true })
  if (!['ok', 'not found'].includes(result?.result)) {
    throw Object.assign(new Error('Cloudinary no confirmó la eliminación de la imagen.'), { status: 502 })
  }
}
