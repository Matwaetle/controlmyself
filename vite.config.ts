import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createApiHandler } from './server/api.ts';

// 개발 서버에 /api 를 그대로 붙여서 `npm run dev` 하나로 화면과 저장이 모두 동작하게 한다.
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'lifeos-api',
      configureServer(server) {
        const handler = createApiHandler();
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/api/')) handler(req, res);
          else next();
        });
      },
    },
  ],
  server: { port: 5180, host: '127.0.0.1' },
});
