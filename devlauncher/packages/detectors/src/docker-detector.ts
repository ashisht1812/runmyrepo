import type { ProjectType } from '@devlauncher/shared';
import type { Detector, FileSignature, SuggestedLaunchProfile } from '@devlauncher/shared';

function hasOtherProjectIndicators(sig: FileSignature): boolean {
  return (
    sig.hasPackageJson ||
    sig.hasPubspecYaml ||
    sig.hasPyprojectToml ||
    sig.hasRequirementsTxt ||
    sig.hasPipfile ||
    sig.hasManagePy ||
    sig.hasSln ||
    sig.hasCsproj ||
    sig.hasCargoToml ||
    sig.hasGoMod ||
    sig.hasGemfile ||
    sig.hasComposerJson
  );
}

export const dockerDetector: Detector = async ({ signature }) => {
  if (!signature.hasDockerCompose) return null;
  if (hasOtherProjectIndicators(signature)) return null;

  const profiles: SuggestedLaunchProfile[] = [
    {
      name: 'up',
      kind: 'command',
      command: 'docker',
      args: ['compose', 'up'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [],
      expectedUrls: [],
      isDefault: true,
    },
  ];

  return {
    type: 'docker_compose' as ProjectType,
    framework: 'Docker Compose',
    language: null,
    confidence: 0.85,
    suggestedLaunchProfiles: profiles,
    metadata: {},
  };
};
