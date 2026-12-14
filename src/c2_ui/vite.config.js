import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// `npm run dev` proxies the API (and the fleet websocket) to a running c2_ui on :3010.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api': { target: 'http://localhost:3010', changeOrigin: false, ws: true },
    },
  },
  optimizeDeps: {
    include: ['roslib'],
  },
})
