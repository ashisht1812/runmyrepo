/**
 * App and scan settings.
 */

export interface ScanRoot {
  path: string;
  enabled: boolean;
  maxDepth: number;
  addedAt: string;
  /** Set when a scan that included this root completes */
  lastScannedAt?: string;
}

export type DefaultEditor = 'vscode' | 'cursor' | 'auto';

export interface AppSettings {
  scanRoots: ScanRoot[];
  excludePatterns: string[];
  defaultMaxDepth: number;
  openInSystemBrowser: boolean;
  autoOpenUrlOnLaunch: boolean;
  theme: 'system' | 'light' | 'dark';
  defaultEditor: DefaultEditor;
  /** Last folder user chose for cloning; pre-fill next time but require confirmation. */
  lastCloneDestination?: string;
  /** Windows: folder with cargo.exe (or full path to cargo.exe) when discovery fails. */
  rustCargoBinDir?: string | null;
}
