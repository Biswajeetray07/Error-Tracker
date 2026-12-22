import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [react(), tailwindcss()],
  // "@/components/..." = "src/components/..." (shadcn/ui uses this; same in tsconfig)
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    // Same port as DASHBOARD_URL in backend/.env (alert links point here)
    port: 5173,
    strictPort: true,
    // The dashboard calls /api/...; Vite forwards it to the backend. To the
    // browser it is all one origin (localhost:5173), so the login cookie is
    // sent automatically and no CORS is needed for the dashboard API.
    proxy: {
      '/api': 'http://localhost:4000',
    },
  },
})
