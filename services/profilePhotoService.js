import { withTransaction } from '../db.js'
import { deleteCloudinaryImage, uploadImageBuffer } from './cloudinaryService.js'

function profilePhotoError(message, status) {
  return Object.assign(new Error(message), { status })
}

export async function saveProfilePhoto(user, file) {
  if (!file?.buffer?.length) {
    throw profilePhotoError('Selecciona una imagen de perfil.', 400)
  }
  if (!['client', 'admin', 'employee'].includes(user.audience)) {
    throw profilePhotoError('Este tipo de cuenta no puede guardar una foto de perfil.', 403)
  }

  const uploaded = await uploadImageBuffer(file.buffer, 'lacombalpalo/profile-photos')
  let previousPublicId = null
  try {
    previousPublicId = await withTransaction(async (connection) => {
      const table = user.audience === 'client' ? 'clients' : 'users'
      const idColumn = user.audience === 'client' ? 'id_client' : 'id_user'
      const { rows } = await connection.query(
        `SELECT profile_image_public_id FROM ${table} WHERE ${idColumn} = $1 FOR UPDATE`,
        [user.id],
      )
      if (!rows.length) {
        throw profilePhotoError('No se encontró la cuenta para guardar la foto.', 404)
      }
      await connection.query(
        `UPDATE ${table}
         SET profile_image_url = $1, profile_image_public_id = $2
         WHERE ${idColumn} = $3`,
        [uploaded.url, uploaded.publicId, user.id],
      )
      return rows[0].profile_image_public_id || null
    })
  } catch (error) {
    try {
      await deleteCloudinaryImage(uploaded.publicId)
    } catch (cleanupError) {
      console.error('No se pudo limpiar una foto de perfil sin guardar:', cleanupError.message || cleanupError)
    }
    throw error
  }

  if (previousPublicId && previousPublicId !== uploaded.publicId) {
    try {
      await deleteCloudinaryImage(previousPublicId)
    } catch (error) {
      console.error('No se pudo eliminar la foto de perfil anterior:', error.message || error)
    }
  }
  return { profileImageUrl: uploaded.url }
}
