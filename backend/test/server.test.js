// server.js dijalankan systemd (deploy/explore-solo.service). Bila port sudah dipakai, proses harus berhenti
// dengan kode 1 agar kegagalannya terlihat di systemctl/journalctl dan Restart=on-failure bekerja. Express 5
// memanggil callback listen dengan galat, jadi tanpa penanganan server mencetak "berjalan" lalu tetap hidup
// tanpa melayani apa pun. Butuh database seperti tes API, karena server menjalankan migrasi sebelum listen.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const backendDir = fileURLToPath(new URL('..', import.meta.url))

function startServer(env) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: backendDir,
    env: { ...process.env, HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const collect = (d) => (output += d)
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  /** Tunggu sampai keluaran cocok dengan pola; gagal bila proses keluar lebih dulu. */
  const waitFor = (pattern) =>
    new Promise((resolve, reject) => {
      const check = () => {
        if (!pattern.test(output)) return
        child.stdout.off('data', check)
        child.off('exit', onExit)
        resolve()
      }
      const onExit = (code) => reject(new Error(`server keluar (kode ${code}) sebelum ${pattern}:\n${output}`))
      child.stdout.on('data', check)
      child.once('exit', onExit)
      check()
    })
  return { child, output: () => output, waitFor }
}

async function occupiedPort() {
  const blocker = createServer().listen(0, '127.0.0.1')
  await once(blocker, 'listening')
  return blocker
}

describe('server.js di bawah systemd', () => {
  test('keluar dengan kode 1 bila port sudah dipakai, bukan hidup tanpa melayani', { timeout: 30_000 }, async (t) => {
    const blocker = await occupiedPort()
    t.after(() => blocker.close())
    const server = startServer({ PORT: String(blocker.address().port) })
    t.after(() => server.child.kill('SIGKILL'))

    const [code] = await once(server.child, 'exit')
    assert.equal(code, 1, server.output())
    assert.match(server.output(), /EADDRINUSE/)
    assert.doesNotMatch(server.output(), /berjalan di/)
  })

  test(
    'berhenti rapi dengan kode 0 saat menerima SIGTERM (systemctl stop/restart)',
    {
      timeout: 30_000,
      skip: process.platform === 'win32' && 'di Windows SIGTERM selalu mematikan proses secara paksa',
    },
    async (t) => {
      const blocker = await occupiedPort()
      const port = blocker.address().port
      await new Promise((resolve) => blocker.close(resolve))
      const server = startServer({ PORT: String(port) })
      t.after(() => server.child.kill('SIGKILL'))

      await server.waitFor(/berjalan di http:\/\/127\.0\.0\.1:\d+/)
      const res = await fetch(`http://127.0.0.1:${port}/api/health`)
      assert.equal(res.status, 200)

      server.child.kill('SIGTERM')
      const [code] = await once(server.child, 'exit')
      assert.equal(code, 0, server.output())
    },
  )
})
