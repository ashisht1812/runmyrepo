import type { ProjectType } from '@devlauncher/shared';
import type { Detector, SuggestedLaunchProfile } from '@devlauncher/shared';

export const rubyDetector: Detector = async ({ folderPath, signature, readFile }) => {
  if (!signature.hasGemfile) return null;

  const gemfile = await readFile('Gemfile');
  if (!gemfile) return null;

  const type: ProjectType = 'ruby_web_app';
  let framework: string | null = null;
  const deps = gemfile.toLowerCase();

  const hasRoutes = (await readFile('config/routes.rb')) !== null;
  const hasRailsGem = deps.includes("'rails'") || deps.includes('"rails"');

  if (hasRailsGem || hasRoutes) {
    framework = 'Rails';
  } else if (deps.includes("'sinatra'") || deps.includes('"sinatra"')) {
    framework = 'Sinatra';
  } else if (deps.includes("'hanami'") || deps.includes('"hanami"')) {
    framework = 'Hanami';
  }

  const projectName = folderPath.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? folderPath;

  const port = 3000;
  const profiles: SuggestedLaunchProfile[] = [];

  if (framework === 'Rails') {
    profiles.push({
      name: 'server',
      kind: 'command',
      command: 'bundle',
      args: ['exec', 'rails', 'server', '-p', String(port)],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  } else if (framework === 'Sinatra') {
    profiles.push({
      name: 'run',
      kind: 'command',
      command: 'bundle',
      args: ['exec', 'ruby', 'app.rb'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [4567],
      expectedUrls: ['http://localhost:4567'],
      isDefault: true,
    });
  } else {
    profiles.push({
      name: 'run',
      kind: 'command',
      command: 'bundle',
      args: ['exec', 'ruby', 'app.rb'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [3000, 4567, 9292],
      expectedUrls: ['http://localhost:3000', 'http://localhost:4567', 'http://localhost:9292'],
      isDefault: true,
    });
  }

  return {
    type,
    framework,
    language: 'Ruby',
    confidence: framework ? 0.95 : 0.7,
    suggestedLaunchProfiles: profiles,
    metadata: { projectName },
  };
};
