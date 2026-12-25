import react from '@vitejs/plugin-react';

export default {
  plugins: [react()],
  build: { chunkSizeWarningLimit: 700, assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:8080' } },
};
