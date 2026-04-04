import type { ProjectType } from '@devlauncher/shared';
import type { Detector, SuggestedLaunchProfile } from '@devlauncher/shared';

function parseTOMLValue(content: string, section: string, key: string): string | null {
  const sectionRe = new RegExp(`\\[${section}\\]`);
  const sectionIdx = content.search(sectionRe);
  if (sectionIdx < 0) return null;
  const afterSection = content.slice(sectionIdx);
  const nextSection = afterSection.indexOf('\n[', 1);
  const block = nextSection > 0 ? afterSection.slice(0, nextSection) : afterSection;
  const keyRe = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm');
  const m = block.match(keyRe);
  return m?.[1]?.trim() ?? null;
}

export const rustDetector: Detector = async ({ signature, readFile }) => {
  if (!signature.hasCargoToml) return null;

  const cargo = await readFile('Cargo.toml');
  if (!cargo) return null;

  const projectName = parseTOMLValue(cargo, 'package', 'name');

  let type: ProjectType = 'rust_cli';
  let framework: string | null = null;

  const deps = cargo.toLowerCase();
  if (deps.includes('actix-web')) {
    framework = 'Actix Web';
    type = 'rust_web_app';
  } else if (deps.includes('axum')) {
    framework = 'Axum';
    type = 'rust_web_app';
  } else if (deps.includes('rocket')) {
    framework = 'Rocket';
    type = 'rust_web_app';
  } else if (deps.includes('warp')) {
    framework = 'Warp';
    type = 'rust_web_app';
  } else if (deps.includes('tauri')) {
    framework = 'Tauri';
    type = 'generic_desktop_app';
  }

  const port = type === 'rust_web_app' ? 8080 : 0;
  const profiles: SuggestedLaunchProfile[] = [
    {
      name: 'run',
      kind: 'command',
      command: 'cargo',
      args: ['run'],
      exePath: null,
      workingDirectory: '.',
      env: {},
      expectedPorts: port ? [port] : [],
      expectedUrls: port ? [`http://localhost:${port}`] : [],
      isDefault: true,
    },
  ];

  return {
    type,
    framework,
    language: 'Rust',
    confidence: framework ? 0.95 : 0.8,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
