import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

function createBackendProxyConfig() {
  return {
    '/api': {
      target: 'http://127.0.0.1:8000',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('error', (_err, _req, res) => {
          if (res && !res.headersSent) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                detail: 'Backend API server (port 8000) is offline or unreachable.',
                code: 'BACKEND_UNREACHABLE',
              })
            );
          }
        });
      },
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: createBackendProxyConfig(),
  },
  preview: {
    proxy: createBackendProxyConfig(),
  },
})
