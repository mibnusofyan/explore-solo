// File unggahan (/uploads) dilayani express.static dengan fallthrough: false, jadi galat 4xx-nya
// (file tidak ada, path ditolak) diteruskan ke errorHandler. Galat itu harus dijawab dengan statusnya
// sendiri, bukan 500 dengan stack di log. Tes ini tidak butuh database.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const uploadDir = mkdtempSync(join(tmpdir(), 'explore-solo-uploads-'))
writeFileSync(join(uploadDir, 'foto.jpg'), 'isi-foto')
process.env.UPLOAD_DIR = uploadDir

// Config dibaca saat modul aplikasi dimuat, jadi app di-import setelah UPLOAD_DIR terpasang.
const { createApp } = await import('../src/app.js')
const { errorHandler } = await import('../src/middleware/error.js')
const { pool } = await import('../src/db/pool.js')
const { default: request } = await import('supertest')

const app = createApp()
after(async () => {
  await pool.end()
  rmSync(uploadDir, { recursive: true, force: true })
})

describe('File unggahan (/uploads)', () => {
  test('file yang ada tetap dilayani', async () => {
    const res = await request(app).get('/uploads/foto.jpg')
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /^image\/jpeg/)
  })

  test('file yang tidak ada dijawab 404 tanpa membocorkan path dan tanpa log galat', async (t) => {
    const logged = t.mock.method(console, 'error', () => {})
    const res = await request(app).get('/uploads/destinations/tidak-ada.jpg')
    assert.equal(res.status, 404)
    assert.match(res.headers['content-type'], /json/)
    assert.equal(res.body.message, 'File tidak ditemukan.')
    assert.doesNotMatch(res.text, /ENOENT|explore-solo-uploads/)
    assert.equal(logged.mock.callCount(), 0)
  })

  test('path yang keluar dari folder unggahan ditolak 403, bukan 500', async (t) => {
    const logged = t.mock.method(console, 'error', () => {})
    const res = await request(app).get('/uploads/..%2f..%2fpackage.json')
    assert.equal(res.status, 403)
    assert.equal(res.body.message, 'Permintaan tidak valid.')
    assert.equal(logged.mock.callCount(), 0)
  })
})

describe('errorHandler', () => {
  test('galat lain yang kebetulan membawa status 4xx tetap 500 dan tercatat', (t) => {
    const logged = t.mock.method(console, 'error', () => {})
    const res = {
      status(code) {
        this.statusCode = code
        return this
      },
      json(body) {
        this.body = body
        return this
      },
    }
    // Mis. galat SDK pihak ketiga: 401 dari layanan luar berarti kunci server salah, bukan salah klien.
    const err = Object.assign(new Error('Unauthorized dari layanan luar'), { status: 401 })
    errorHandler(err, { method: 'GET', originalUrl: '/api/contoh' }, res)
    assert.equal(res.statusCode, 500)
    assert.equal(logged.mock.callCount(), 1)
  })
})
