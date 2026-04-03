/**
 * Launch profile: how to run a project.
 */

export type LaunchProfileKind = 'command' | 'exe';
export type LaunchProfileSource =
  | 'detected'
  | 'manual'
  | 'devlauncher_json'
  | 'readme';

export interface LaunchProfile {
  id: string;
  projectId: string;

  name: string;
  kind: LaunchProfileKind;

  command: string | null;
  args: string[];
  exePath: string | null;
  workingDirectory: string;
  env: Record<string, string>;

  expectedPorts: number[];
  expectedUrls: string[];

  isDefault: boolean;
  source: LaunchProfileSource;
}
