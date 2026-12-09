// Di produksi backend berjalan di belakang Nginx (deploy/nginx/explore-solo.conf). Nginx menerima HTTPS,
// lalu meneruskan permintaan ke Node lewat HTTP biasa di 127.0.0.1 dengan header X-Forwarded-Proto dan
// X-Forwarded-For. Tes ini memastikan cookie sesi tetap bertanda Secure, batas percobaan login dihitung
// per klien asli (bukan per Nginx), dan header itu hanya dipercaya dari loopback. Tidak butuh database.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'production'
process.env.SESSION_SECRET = 'rahasia-uji-proksi'
delete process.env.HOST
delete process.env.TRUST_PROXY

// Config dibaca saat modul dimuat, jadi aplikasi di-import setelah variabel di atas terpasang.
const { default: session } = await import('express-session')
const { createApp } = await import('../src/app.js')
const { config, parseTrustProxy } = await import('../src/config/index.js')
const { pool } = await import('../src/db/pool.js')
const { default: request } = await import('supertest')

/** Penyimpanan sesi di memori. MemoryStore bawaan mencetak peringatan bila NODE_ENV=production. */
class TestStore extends session.Store {
  sessions = new Map()
  get(sid, cb) {
    const s = this.sessions.get(sid)
    cb(null, s ? JSON.parse(s) : null)
  }
  set(sid, sess, cb) {
    this.sessions.set(sid, JSON.stringify(sess))
    cb?.(null)
  }
  destroy(sid, cb) {
    this.sessions.delete(sid)
    cb?.(null)
  }
}

const app = createApp({ sessionStore: new TestStore(), requestLog: false })
after(() => pool.end())

const sessionCookie = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('es.sid='))

/** Seperti Nginx: klien datang lewat HTTPS, alamat aslinya ditambahkan ke X-Forwarded-For. */
const viaNginx = (req, forwardedFor = '203.0.113.10') =>
  req.set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', forwardedFor)

/** Sesi anonim dengan token CSRF, diambil lewat Nginx. Cookie dikirim ulang manual: supertest hanya
 * mengirim cookie Secure ke URL https, sedangkan server uji ini HTTP (seperti Node di belakang Nginx). */
async function csrfSession() {
  const res = await viaNginx(request(app).get('/api/auth/csrf'))
  return { cookie: sessionCookie(res).split(';')[0], csrf: res.body.csrfToken }
}

describe('Di belakang Nginx (produksi)', () => {
  test('cookie sesi bertanda Secure, HttpOnly, dan SameSite=Lax bila Nginx meneruskan HTTPS', async () => {
    const res = await viaNginx(request(app).get('/api/auth/csrf'))
    assert.equal(res.status, 200)
    const cookie = sessionCookie(res)
    assert.ok(cookie, 'cookie sesi harus dikirim')
    assert.match(cookie, /;\s*Secure/i)
    assert.match(cookie, /;\s*HttpOnly/i)
    assert.match(cookie, /;\s*SameSite=Lax/i)
  })

  test('permintaan HTTP biasa (tanpa X-Forwarded-Proto: https) tidak mendapat cookie sesi', async () => {
    const res = await request(app).get('/api/auth/csrf')
    assert.equal(res.status, 200)
    assert.equal(sessionCookie(res), undefined)
  })

  test('sesi dari cookie Secure terbaca lagi di permintaan berikutnya (token CSRF diterima)', async () => {
    const { cookie, csrf } = await csrfSession()
    const res = await viaNginx(request(app).post('/api/auth/logout'))
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
    assert.equal(res.status, 204)
  })

  test('batas percobaan login dihitung per IP klien asli, bukan per Nginx, dan tidak bisa dipalsukan', async () => {
    const { cookie, csrf } = await csrfSession()
    const attempt = (forwardedFor) =>
      viaNginx(request(app).post('/api/auth/login'), forwardedFor).set('Cookie', cookie).set('X-CSRF-Token', csrf).send({})

    // Klien 198.51.100.7 mengganti-ganti alamat palsu di depan; Nginx tetap menambahkan alamat aslinya di belakang.
    for (let i = 0; i < 20; i++) assert.equal((await attempt(`10.0.0.${i}, 198.51.100.7`)).status, 422, `percobaan ${i + 1}`)
    const blocked = await attempt('10.9.9.9, 198.51.100.7')
    assert.equal(blocked.status, 429)
    assert.match(blocked.body.message, /Terlalu banyak percobaan/)

    // Pengguna lain di belakang Nginx yang sama tidak ikut terblokir.
    assert.equal((await attempt('198.51.100.8')).status, 422)
  })

  test('X-Forwarded-* hanya dipercaya dari loopback, yaitu Nginx di mesin yang sama', () => {
    assert.equal(config.trustProxy, 'loopback')
    const trusted = app.get('trust proxy fn')
    for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(trusted(addr, 0), true, addr)
    for (const addr of ['203.0.113.5', '10.0.0.2', '192.168.1.20']) assert.equal(trusted(addr, 0), false, addr)
  })

  test('Node hanya mendengarkan 127.0.0.1, jadi port 4000 tidak bisa diakses langsung dari luar', () => {
    assert.equal(config.host, '127.0.0.1')
  })
})

describe('TRUST_PROXY', () => {
  test('menerima jumlah hop, false, dan daftar alamat; menolak true', () => {
    assert.equal(parseTrustProxy(undefined), 'loopback')
    assert.equal(parseTrustProxy(' '), 'loopback')
    assert.equal(parseTrustProxy('1'), 1)
    assert.equal(parseTrustProxy('false'), false)
    assert.deepEqual(parseTrustProxy('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8'])
    assert.throws(() => parseTrustProxy('true'), /tidak aman/)
  })
})
