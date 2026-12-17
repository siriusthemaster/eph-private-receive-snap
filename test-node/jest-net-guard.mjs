// Jest side of the network guard (setupFilesAfterEnv). Does nothing unless
// test-node/net-guard.mjs was preloaded, which `npm run test:offline` does.
// The snap swallows RPC errors, so a refused request alone would not fail a test:
// this hook fails the test during which an outside connection was attempted.
import net from 'node:net';
import { afterAll, afterEach } from '@jest/globals';

const guard = net.__ephNetGuard;

if (guard) {
  // Attempts made before the first test (module scope, beforeAll) count against it.
  const check = () => {
    const fresh = guard.blocked.slice(guard.reportedCount);
    guard.reportedCount = guard.blocked.length;
    if (fresh.length > 0) {
      throw new Error(
        `net-guard: outside connection attempted (${fresh.join(', ')}). ` +
          'Mock the RPC method (for example with snap.mockJsonRpc) so test:offline stays offline.',
      );
    }
  };
  afterEach(check);
  afterAll(check);
}
