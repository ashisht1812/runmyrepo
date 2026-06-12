// @ts-check
import tseslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';

export default tseslint.config(
  // Global ignores
  {
    ignores: [
      '**/node_modules/**',
      '**/out/**',
      '**/release/**',
      '**/dist/**',
      // Local-only test workspaces full of cloned third-party repos
      'tests/validation/.repos/**',
      'tests/validation/.userdata/**',
      'tests/e2e-real/repos/**',
      'tests/e2e/.e2e-work/**',
      'tests/performance/.perf-work/**',
      // Tool config files live outside the tsconfig project graph
      '**/vitest.config.ts',
    ],
  },

  // TypeScript base for all source files
  ...tseslint.configs.recommended,

  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // Catch common bugs
      '@typescript-eslint/no-explicit-any': 'warn',
      // TODO(launch debt): re-elevate the two rules below to 'error' once the
      // pre-existing violations are cleaned up (tracked in the issue list).
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-floating-promises': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error', 'info', 'debug'] }],

      // Security
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Test harnesses live outside the tsconfig project graph — lint untyped
  {
    files: ['tests/**/*.ts', 'tests/**/*.mts', 'tests/**/*.tsx'],
    ...tseslint.configs.disableTypeChecked,
  },

  // React rules for renderer files only
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      ...reactPlugin.configs.recommended.rules,
      ...reactHooksPlugin.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',      // React 17+ JSX transform
      'react/prop-types': 'off',              // TypeScript handles prop types
      'react/no-unescaped-entities': 'off',   // plain apostrophes in JSX text are fine
    },
  },

  // Main process — no console (use logger)
  {
    files: ['apps/desktop/src/main/**/*.ts'],
    rules: {
      'no-console': 'error',
    },
  },

  // CLI harnesses — console output is their interface
  {
    files: ['apps/desktop/src/main/auto-test.ts', 'apps/desktop/src/main/e2e-runner.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // Plain-JS Node scripts — CommonJS require() is expected
  {
    files: ['scripts/**/*.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  }
);
