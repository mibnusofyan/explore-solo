// Build React dilayani server yang sama (app.js), termasuk bila folder build berada di bawah folder
// bertitik, mis. repo di worktree .claude/worktrees/. Express 5 (send) menolak segmen bertitik pada
// path absolut, jadi index.html harus dikirim relatif terhadap root. Tes ini tidak butuh database.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'explore-solo-spa-'))
const dist = join(tmp, '.folder-bertitik', 'frontend', 'dist')
mkdirSync(join(dist, 'assets'), { recursive: true })
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Explore Solo</title><div id="root"></div>')
writeFileSync(join(dist, 'assets', 'app.js'), 'console.log("ok")')
process.env.FRONTEND_DIST = dist

// Config dibaca saat modul aplikasi dimuat, jadi app di-import setelah FRONTEND_DIST terpasang.
const { createApp } = await import('../src/app.js')
const { pool } = await import('../src/db/pool.js')
const { default: request } = await import('supertest')

const app = createApp()
after(async () => {
  await pool.end()
  rmSync(tmp, { recursive: true, force: true })
})

describe('Build frontend dari server yang sama', () => {
  test('rute halaman dijawab index.html walau path build memuat folder bertitik', async () => {
    for (const path of ['/', '/destinasi/keraton-surakarta', '/pengelola/check-in']) {
      const res = await request(app).get(path)
      assert.equal(res.status, 200, path)
      assert.match(res.headers['content-type'], /^text\/html/, path)
      assert.match(res.text, /<title>Explore Solo<\/title>/, path)
    }
  })

  test('aset statis tetap dilayani, dan /api tidak tertelan fallback', async () => {
    const asset = await request(app).get('/assets/app.js')
    assert.equal(asset.status, 200)
    assert.match(asset.headers['content-type'], /javascript/)

    const api = await request(app).get('/api/tidak-ada')
    assert.equal(api.status, 404)
    assert.match(api.headers['content-type'], /json/)
  })
})
