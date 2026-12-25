import js from '@eslint/js';
import globals from 'globals';

// The recommended rules, plus the style this code already has. Sixteen of the nineteen style
// rules had nothing to report the day they were switched on; that is what makes this a
// baseline rather than a reformat. .editorconfig says the same for editors.
export default [
  {
    // Not harness code: gate reports and scratch runs; scenario and workspace files; the
    // agent workspaces that examples/codex-agent-host.mjs materialises into the checkout.
    ignores: ['var/**', 'scenarios/**', 'stubs/**', 'agentws/**'],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      quotes: ['error', 'single', { avoidEscape: true }],
      semi: ['error', 'always'],
      'no-trailing-spaces': 'error',
      'eol-last': ['error', 'always'],
      'comma-dangle': ['error', 'always-multiline'],
      'object-curly-spacing': ['error', 'always'],
      'array-bracket-spacing': ['error', 'never'],
      'arrow-parens': ['error', 'always'],
      'arrow-spacing': 'error',
      'block-spacing': ['error', 'always'],
      'keyword-spacing': 'error',
      'space-before-blocks': ['error', 'always'],
      'space-infix-ops': 'error',
      'no-mixed-operators': 'error',
      'operator-linebreak': ['error', 'after', { overrides: { '?': 'before', ':': 'before', '|>': 'before' } }],
      'key-spacing': ['error', { beforeColon: false, afterColon: true }],
      'comma-spacing': ['error', { before: false, after: true }],
      'no-multiple-empty-lines': ['error', { max: 1 }],
      indent: ['error', 2, { MemberExpression: 'off', SwitchCase: 1 }],
    },
  },
];
