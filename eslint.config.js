// Lint: npm run lint. The recommended rules of ESLint, for the server (Node), the page
// (a browser, with socket.io's io from its script) and the tests (Node, and browser code
// that puppeteer runs in the page).
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'uploads/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module' },
    rules: {
      // Callback arguments and caught errors are often unused on purpose
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }]
    }
  },
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: { globals: globals.node }
  },
  {
    files: ['client/**/*.js'],
    languageOptions: { globals: { ...globals.browser, io: 'readonly' } }
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } }
  }
];
