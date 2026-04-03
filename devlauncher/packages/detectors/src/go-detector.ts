import type { ProjectType } from '@devlauncher/shared';
import type { Detector, SuggestedLaunchProfile } from '@devlauncher/shared';

export const goDetector: Detector = async ({ signature, readFile }) => {
  if (!signature.hasGoMod) return null;

  const goMod = await readFile('go.mod');
  if (!goMod) return null;

  const moduleMatch = goMod.match(/^module\s+(\S+)/m);
  const moduleName = moduleMatch?.[1] ?? null;
  const projectName = moduleName?.split('/').pop() ?? null;

  let type: ProjectType = 'go_cli';
  let framework: string | null = null;

  const deps = goMod.toLowerCase();
  if (deps.includes('github.com/gin-gonic/gin')) {
    framework = 'Gin';
    type = 'go_web_app';
  } else if (deps.includes('github.com/gofiber/fiber')) {
    framework = 'Fiber';
    type = 'go_web_app';
  } else if (deps.includes('github.com/labstack/echo')) {
    framework = 'Echo';
    type = 'go_web_app';
  } else if (deps.includes('github.com/gorilla/mux')) {
    framework = 'Gorilla Mux';
    type = 'go_web_app';
  }

  const mainGo = await readFile('main.go');
  const hasMain = mainGo?.includes('func main()') ?? false;
  if (!framework && mainGo && /import\s.*"net\/http"/.test(mainGo)) {
    type = 'go_web_app';
  }

  const port = type === 'go_web_app' ? 8080 : 0;
  const profiles: SuggestedLaunchProfile[] = [];

  if (hasMain || type === 'go_web_app') {
    profiles.push({
      name: 'run',
      kind: 'command',
      command: 'go',
      args: ['run', '.'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: port ? [port] : [],
      expectedUrls: port ? [`http://localhost:${port}`] : [],
      isDefault: true,
    });
  }

  const makefile = await readFile('Makefile');
  if (makefile) {
    const hasRunTarget = /^run\s*:/m.test(makefile);
    const hasDevTarget = /^dev\s*:/m.test(makefile);
    if (hasDevTarget) {
      profiles.unshift({
        name: 'make dev',
        kind: 'command',
        command: 'make',
        args: ['dev'],
        exePath: null,
        workingDirectory: '.',
        env: {},
        expectedPorts: port ? [port] : [],
        expectedUrls: port ? [`http://localhost:${port}`] : [],
        isDefault: true,
      });
    } else if (hasRunTarget) {
      profiles.unshift({
        name: 'make run',
        kind: 'command',
        command: 'make',
        args: ['run'],
        exePath: null,
        workingDirectory: '.',
        env: {},
        expectedPorts: port ? [port] : [],
        expectedUrls: port ? [`http://localhost:${port}`] : [],
        isDefault: true,
      });
    }
  }

  if (profiles.length === 0) {
    profiles.push({
      name: 'run',
      kind: 'command',
      command: 'go',
      args: ['run', '.'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: [],
      expectedUrls: [],
      isDefault: true,
    });
  }

  return {
    type,
    framework,
    language: 'Go',
    confidence: framework ? 0.95 : 0.8,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
