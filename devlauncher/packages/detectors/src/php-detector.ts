import type { ProjectType } from '@devlauncher/shared';
import type { Detector, SuggestedLaunchProfile } from '@devlauncher/shared';

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const phpDetector: Detector = async ({ signature, readFile }) => {
  if (!signature.hasComposerJson) return null;

  const raw = await readFile('composer.json');
  const composer = parseJson<{
    name?: string;
    require?: Record<string, string>;
    'require-dev'?: Record<string, string>;
  }>(raw);
  if (!composer) return null;

  let framework: string | null = null;
  const type: ProjectType = 'php_web_app';
  const allDeps = { ...composer.require, ...composer['require-dev'] };
  const depKeys = Object.keys(allDeps).map((k) => k.toLowerCase());

  if (
    depKeys.some((k) => k.includes('laravel/framework')) ||
    signature.hasArtisan
  ) {
    framework = 'Laravel';
  } else if (
    depKeys.some(
      (k) =>
        k.includes('symfony/framework-bundle') || k.includes('symfony/symfony')
    )
  ) {
    framework = 'Symfony';
  } else if (depKeys.some((k) => k.includes('slim/slim'))) {
    framework = 'Slim';
  } else if (depKeys.some((k) => k.includes('cakephp/cakephp'))) {
    framework = 'CakePHP';
  }

  const projectName = composer.name?.split('/')?.pop() ?? null;

  const port = 8000;
  const profiles: SuggestedLaunchProfile[] = [];

  if (framework === 'Laravel') {
    profiles.push({
      name: 'serve',
      kind: 'command',
      command: 'php',
      args: ['artisan', 'serve', '--port', String(port)],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  } else if (framework === 'Symfony') {
    profiles.push({
      name: 'server:start',
      kind: 'command',
      command: 'php',
      args: ['bin/console', 'server:start', `127.0.0.1:${port}`],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  } else {
    profiles.push({
      name: 'serve',
      kind: 'command',
      command: 'php',
      args: ['-S', `localhost:${port}`, '-t', 'public'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  }

  return {
    type,
    framework,
    language: 'PHP',
    confidence: framework ? 0.95 : 0.7,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
