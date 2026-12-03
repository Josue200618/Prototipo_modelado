import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSupportedImage } from '../middleware/imageUpload.js'

test('accepts JPG, PNG and WebP image signatures', () => {
  assert.equal(isSupportedImage('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00])), true)
  assert.equal(isSupportedImage('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true)
  assert.equal(isSupportedImage('image/webp', Buffer.from('RIFF0000WEBP')), true)
})

test('rejects unsupported image signatures and fake MIME types', () => {
  assert.equal(isSupportedImage('image/png', Buffer.from('not an image')), false)
  assert.equal(isSupportedImage('application/pdf', Buffer.from([0xff, 0xd8, 0xff])), false)
})
