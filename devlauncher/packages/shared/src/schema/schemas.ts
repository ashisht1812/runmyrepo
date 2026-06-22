import { z } from 'zod';

/** Scan root schema */
export const scanRootSchema = z.object({
  path: z.string().min(1),
  enabled: z.boolean().default(true),
  maxDepth: z.number().int().min(1).max(10).default(3),
  addedAt: z.string().datetime(),
  lastScannedAt: z.string().datetime().optional(),
});

/** Built-in exclusion patterns (merged into excludePatterns when settings start empty). */
export const BUILT_IN_EXCLUSIONS = [
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  'coverage',
  'bin',
  'obj',
  '.turbo',
  '.nx',
  'out',
  '.output',
  'target',
  '.dart_tool',
  '.flutter-plugins',
  '.gradle',
  '__MACOSX',
  '$RECYCLE.BIN',
  'Thumbs.db',
  'Google Cloud SDK',
  'Program Files',
  'Program Files (x86)',
];

/** App settings schema */
export const appSettingsSchema = z.object({
  scanRoots: z.array(scanRootSchema).default([]),
  excludePatterns: z.array(z.string()).default([]),
  defaultMaxDepth: z.number().int().min(1).max(10).default(3),
  openInSystemBrowser: z.boolean().default(true),
  autoOpenUrlOnLaunch: z.boolean().default(false),
  theme: z.enum(['system', 'light', 'dark']).default('dark'),
  defaultEditor: z.enum(['vscode', 'cursor', 'auto']).default('auto'),
  /** Last folder user chose for cloning; pre-fill next time but require confirmation. */
  lastCloneDestination: z.string().optional(),
  /**
   * Optional directory containing `cargo.exe` (or path to `cargo.exe`) when auto-detection fails on Windows.
   */
  rustCargoBinDir: z.string().nullable().optional(),
});

export type AppSettingsInput = z.input<typeof appSettingsSchema>;
export type AppSettingsOutput = z.output<typeof appSettingsSchema>;

/** .runmyrepo.json / .devlauncher.json project config (read-only; never overwrite silently) */
export const runmyrepoJsonSchema = z.object({
  name: z.string().optional(),
  projectRoot: z.string().optional(),
  preferredSubdirectory: z.string().optional(),
  type: z.string().optional(),
  framework: z.string().optional(),
  launch: z
    .object({
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
      exePath: z.string().optional(),
      workingDirectory: z.string().optional(),
      env: z.record(z.string()).optional(),
      expectedPorts: z.array(z.number()).optional(),
      expectedUrls: z.array(z.string()).optional(),
    })
    .optional(),
  notes: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export const devlauncherJsonSchema = runmyrepoJsonSchema;

export type RunMyRepoJson = z.infer<typeof runmyrepoJsonSchema>;
export type DevLauncherJson = z.infer<typeof devlauncherJsonSchema>;
