import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Serves & copies root ./packs/ and offline Stockfish worker without breaking
 * the repo-root packs/ path used by GitHub raw catalog & export_sacrifices.py.
 */
function sacAppAssetsPlugin() {
  const rootDir = process.cwd();
  const packsDir = path.resolve(rootDir, 'packs');
  const stockfishSrc = path.resolve(rootDir, 'node_modules/stockfish.js/stockfish.js');

  return {
    name: 'sacapp-static-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl === '/stockfish/stockfish.js' && fs.existsSync(stockfishSrc)) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          fs.createReadStream(stockfishSrc).pipe(res);
          return;
        }
        if (cleanUrl.startsWith('/packs/')) {
          const rel = cleanUrl.slice('/packs/'.length);
          const target = path.resolve(packsDir, rel);
          if (target.startsWith(packsDir + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            fs.createReadStream(target).pipe(res);
            return;
          }
        }
        next();
      });
    },
    closeBundle() {
      const distDir = path.resolve(rootDir, 'dist');
      if (fs.existsSync(packsDir)) {
        const distPacks = path.join(distDir, 'packs');
        fs.mkdirSync(distPacks, { recursive: true });
        for (const entry of fs.readdirSync(packsDir)) {
          if (entry.endsWith('.json')) {
            fs.copyFileSync(path.join(packsDir, entry), path.join(distPacks, entry));
          }
        }
      }
      if (fs.existsSync(stockfishSrc)) {
        const distSf = path.join(distDir, 'stockfish');
        fs.mkdirSync(distSf, { recursive: true });
        fs.copyFileSync(stockfishSrc, path.join(distSf, 'stockfish.js'));
      }
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [sacAppAssetsPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
