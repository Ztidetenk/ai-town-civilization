import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// A Convex backend running on this machine (e.g. `CONVEX_AGENT_MODE=anonymous npx convex dev`).
const isLoopback = (url: string | undefined) =>
  !!url && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url);

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const convexUrl = env.VITE_CONVEX_URL;
  return {
    base: '/ai-town',
    plugins: [react()],
    server: {
      allowedHosts: ['ai-town-your-app-name.fly.dev', 'localhost', '127.0.0.1'],
      // With a local backend, serve its API from the page's own origin. Some browser
      // extensions block pages from opening WebSockets to 127.0.0.1, which leaves the game
      // blank; a same-origin connection isn't affected. See ConvexClientProvider.
      proxy: isLoopback(convexUrl)
        ? { '/api': { target: convexUrl, changeOrigin: true, ws: true } }
        : undefined,
    },
  };
});
