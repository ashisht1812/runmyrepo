import type { ProjectType } from '@devlauncher/shared';
import type { Detector, DetectorResult, SuggestedLaunchProfile } from '@devlauncher/shared';

export const flutterDetector: Detector = async ({ signature, readFile }) => {
  if (!signature.hasPubspecYaml) return null;

  const raw = await readFile('pubspec.yaml');
  if (!raw?.trim()) return null;

  const nameMatch = raw.match(/^name:\s*['"]?([^'"\s#]+)['"]?/m);
  const projectName = nameMatch?.[1]?.trim() ?? null;

  const profiles: SuggestedLaunchProfile[] = [
    {
      name: 'run',
      kind: 'command',
      command: 'flutter',
      args: ['run'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [],
      expectedUrls: [],
      isDefault: true,
    },
  ];

  const result: DetectorResult = {
    type: 'flutter_app' as ProjectType,
    framework: 'Flutter',
    language: 'Dart',
    confidence: 0.92,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
  return result;
};
