import multer from 'multer'

const signatures = {
  'image/jpeg': (buffer) => buffer.length >= 3
    && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  'image/png': (buffer) => buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (buffer) => buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP',
}

export function isSupportedImage(mimetype, buffer) {
  return Boolean(buffer && signatures[mimetype]?.(buffer))
}

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    if (!Object.prototype.hasOwnProperty.call(signatures, file.mimetype)) {
      callback(Object.assign(new Error('El archivo debe ser JPG, PNG o WebP.'), { status: 400 }))
      return
    }
    callback(null, true)
  },
})

export function parseSingleImage(fieldName) {
  return (request, response, next) => {
    parser.single(fieldName)(request, response, (error) => {
      if (error) {
        const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : (Number(error.status) || 400)
        const message = error.code === 'LIMIT_FILE_SIZE'
          ? 'La imagen no puede superar los 5 MB.'
          : error.message || 'No se pudo procesar la imagen.'
        return response.status(status).json({ error: message })
      }
      if (request.file && !isSupportedImage(request.file.mimetype, request.file.buffer)) {
        return response.status(400).json({ error: 'El contenido no corresponde a una imagen JPG, PNG o WebP válida.' })
      }
      return next()
    })
  }
}
