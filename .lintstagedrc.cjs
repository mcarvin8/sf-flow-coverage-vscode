module.exports = {
  '**/*.{ts,js,mjs,cjs,json,yml}': ['npx @biomejs/biome check --error-on-warnings --no-errors-on-unmatched --write'],
};
