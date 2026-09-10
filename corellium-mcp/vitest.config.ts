import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Scope discovery to src/, matching the allow-list in biome.jsonc.
    //
    // Without this, vitest's default include globs the whole repository and
    // picks up the compiled CJS copies of these same tests under
    // debian/corellium-mcp/ (debhelper staging residue left by
    // `npm run build:deb`, gitignored but present on developer machines).
    // Those copies `require('vitest')`, which vitest rejects, so `npm test`
    // fails locally even though every real test passes.
    include: ['src/**/*.test.ts'],
  },
});
