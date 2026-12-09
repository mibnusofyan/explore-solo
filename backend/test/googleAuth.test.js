import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import request from 'supertest'

const clientId = 'explore-solo-test.apps.googleusercontent.com'
process.env.GOOGLE_CLIENT_ID = clientId
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'
const { ACCOUNTS, app, pool, resetDatabase } = await import('./helpers.js')
const { config } = await import('../src/config/index.js')
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })

before(resetDatabase)
after(() => pool.end())

function idToken(claims) {
  const now = Math.floor(Date.now() / 1000)
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const content = `${encode({ alg: 'RS256', kid: 'test' })}.${encode({
    iss: 'https://accounts.google.com', aud: clientId, iat: now, exp: now + 300,
    sub: '123456789', email: 'google-wisatawan@gmail.com', email_verified: true, name: 'Wisatawan Google', ...claims,
  })}`
  return `${content}.${sign('sha256', Buffer.from(content), privateKey).toString('base64url')}`
}

async function begin(client, next = '') {
  const res = await client.get('/api/auth/google').query({ next }).expect(302)
  const url = new URL(res.headers.location)
  assert.equal(url.origin, 'https://accounts.google.com')
  assert.equal(url.searchParams.get('client_id'), clientId)
  assert.equal(url.searchParams.get('redirect_uri'), `${config.appUrl}/api/auth/google/callback`)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  return url.searchParams
}

function mockGoogle(t, authorization, claims) {
  t.mock.method(OAuth2Client.prototype, 'getFederatedSignonCertsAsync', async () => ({
    certs: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
  }))
  return t.mock.method(OAuth2Client.prototype, 'getToken', async ({ code, codeVerifier }) => {
    assert.equal(code, 'test-code')
    assert.equal(createHash('sha256').update(codeVerifier).digest('base64url'), authorization.get('code_challenge'))
    return { tokens: { id_token: idToken({ nonce: authorization.get('nonce'), ...claims }) } }
  })
}

function callback(client, state) {
  return client.get('/api/auth/google/callback').query({ code: 'test-code', state }).expect(302)
}

test('Google membuat akun wisatawan, mengganti sesi, dan mengenali akun kembali lewat sub', async (t) => {
  const client = request.agent(app)
  const authorization = await begin(client, '/pesan/keraton?jumlah=2')
  const exchange = mockGoogle(t, authorization)
  const { headers } = await callback(client, authorization.get('state'))
  assert.equal(headers.location, `${config.appUrl}/pesan/keraton?jumlah=2`)
  assert.ok(headers['set-cookie']?.[0].startsWith('es.sid='))

  const { body } = await client.get('/api/auth/me').expect(200)
  assert.equal(body.googleEnabled, true)
  assert.equal(body.user.role, 'wisatawan')
  assert.equal(body.user.email, 'google-wisatawan@gmail.com')
  assert.equal(body.user.emailVerified, true)
  assert.equal(body.user.hasPassword, false)
  await client.post('/api/auth/logout').set('X-CSRF-Token', body.csrfToken).expect(204)

  const again = await begin(client, '//example.org/keluar')
  exchange.mock.restore()
  mockGoogle(t, again, { email: 'google-wisatawan-baru@gmail.com' })
  const done = await callback(client, again.get('state'))
  assert.equal(done.headers.location, `${config.appUrl}/`)
  assert.equal((await client.get('/api/auth/me')).body.user.id, body.user.id)
})

test('Google memerlukan state yang sama dan token dengan audiens yang benar', async (t) => {
  const client = request.agent(app)
  const authorization = await begin(client)
  const exchange = mockGoogle(t, authorization, { aud: 'client-lain.apps.googleusercontent.com' })
  assert.match((await callback(client, 'state-lain')).headers.location, /google=expired/)
  assert.equal(exchange.mock.callCount(), 0)
  assert.match((await callback(client, authorization.get('state'))).headers.location, /google=failed/)
  assert.match((await callback(client, authorization.get('state'))).headers.location, /google=expired/)
  assert.equal((await client.get('/api/auth/me')).body.user, null)
})

test('Email yang sudah terdaftar perlu dibuktikan dengan password sebelum tautan Google dibuat', async (t) => {
  const client = request.agent(app)
  const [email, password] = ACCOUNTS.wisatawan
  const authorization = await begin(client)
  const exchange = mockGoogle(t, authorization, { email, sub: '987654321' })
  assert.match((await callback(client, authorization.get('state'))).headers.location, /google=link/)
  const { body } = await client.get('/api/auth/me').expect(200)
  assert.equal(body.user, null)
  assert.equal(body.googleLinkEmail, email)

  const login = (candidate) => client.post('/api/auth/login').set('X-CSRF-Token', body.csrfToken)
    .send({ email, password: candidate, linkGoogle: true })
  await login('salah').expect(401)
  const linked = await login(password).expect(200)
  assert.equal(linked.body.user.hasPassword, true)
  await client.post('/api/auth/logout').set('X-CSRF-Token', linked.body.csrfToken).expect(204)

  const again = await begin(client)
  exchange.mock.restore()
  mockGoogle(t, again, { email, sub: '987654321' })
  assert.equal((await callback(client, again.get('state'))).headers.location, `${config.appUrl}/`)
  assert.equal((await client.get('/api/auth/me')).body.user.id, linked.body.user.id)
})
