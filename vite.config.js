import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: ['index.html', 'table.html'] } },
  base: '/hp-counter/', // Must match your repo name
})
