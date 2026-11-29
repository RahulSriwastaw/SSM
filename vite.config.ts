import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {

    return {
      server: {
        port: 3001,
        host: '0.0.0.0',
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.social-data/**'] },
      },
      plugins: [
        react(),
        tailwindcss(),
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
