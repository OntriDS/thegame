import { mergeConfig } from 'vitest/config';
import baseConfig from './vitest.config.mts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const testRoot = path.resolve(rootDir, '../pixelbrain/tests/thegame-middleware-edge');

export default mergeConfig(baseConfig, {
  resolve: {
    alias: {
      '@upstash/ratelimit': path.join(testRoot, 'mocks/ratelimit-mock.ts'),
      '@upstash/redis/cloudflare': path.join(testRoot, 'mocks/redis-cloudflare-mock.ts'),
    },
  },
});
