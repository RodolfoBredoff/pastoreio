import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';

// Proxy de desenvolvimento (opcional). O design não prevê um servidor local da API: em produção o
// CloudFront manda `/api/*` para o API Gateway na mesma origem. Para apontar o `npm run dev -w web`
// para uma API (local ou publicada), defina:
//   VISITANTES_API_PROXY=http://localhost:3000   destino de /api
//   VISITANTES_ORIGIN_VERIFY=<segredo>           opcional: cabeçalho X-Origin-Verify que o CloudFront poria
// A API também confere `Origin` nos métodos que alteram dados: rode-a com ALLOWED_ORIGIN=http://localhost:5173.
// Sem essas variáveis, chamadas a /api respondem 404 do próprio Vite.
const apiTarget = process.env['VISITANTES_API_PROXY'];
const originVerify = process.env['VISITANTES_ORIGIN_VERIFY'];

const proxy: Record<string, ProxyOptions> | undefined = apiTarget
  ? {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        ...(originVerify ? { headers: { 'x-origin-verify': originVerify } } : {}),
      },
    }
  : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: proxy ? { proxy } : {},
});
