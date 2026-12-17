module.exports = {
  preset: '@metamask/snaps-jest',
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '^.+\\.m?js$': ['babel-jest', { presets: [['@babel/preset-env', { targets: { node: 'current' } }]] }],
  },
  // Some @metamask and @noble packages ship ESM only. Let Jest transform them.
  transformIgnorePatterns: ['/node_modules/(?!(@ephmoney|@metamask|@noble|@scure|@ethereumjs|uuid|nanoid|lodash-es)/)'],
  moduleNameMapper: {
    '^lodash-es$': 'lodash',
    // The SDK ships ESM with an import-only exports map: point Jest at the file (webpack in mm-snap resolves it natively).
    '^@ephmoney/stealth-receive/pq$': '<rootDir>/node_modules/@ephmoney/stealth-receive/dist/pq/index.js',
    '^@ephmoney/stealth-receive$': '<rootDir>/node_modules/@ephmoney/stealth-receive/dist/index.js',
  },
  testTimeout: 60000,
  // No-op unless test:offline preloads test-node/net-guard.mjs; then an outside connection fails the test.
  setupFilesAfterEnv: ['<rootDir>/test-node/jest-net-guard.mjs'],
};
