import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Saat pengembangan, /api dan /uploads diteruskan ke backend Express sehingga cookie sesi
// berada di origin yang sama dengan halaman.
const backend = process.env.VITE_BACKEND_URL || 'http://localhost:4000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // jsqr hanya di-import oleh worker pemindai QR. Tanpa ini, Vite dev baru menemukannya saat
  // pemindai pertama kali dibuka, lalu me-reload halaman di tengah pemindaian.
  optimizeDeps: { include: ['jsqr'] },
  server: {
    proxy: {
      '/api': backend,
      '/uploads': backend,
    },
  },
})
