import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Detector, FileSignature } from './index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runmyrepo-detect-'));
  tempDirs.push(dir);
  return dir;
}

function buildSignature(overrides: Partial<FileSignature> = {}): FileSignature {
  return {
    hasPackageJson: false,
    hasPnpmLock: false,
    hasYarnLock: false,
    hasPackageLock: false,
    hasBunLock: false,
    hasPyprojectToml: false,
    hasRequirementsTxt: false,
    hasPipfile: false,
    hasManagePy: false,
    hasPubspecYaml: false,
    hasSln: false,
    hasCsproj: false,
    hasGit: false,
    hasPomXml: false,
    hasBuildGradle: false,
    hasBuildGradleKts: false,
    hasGradlew: false,
    hasGoMod: false,
    hasCargoToml: false,
    hasGemfile: false,
    hasRakefile: false,
    hasComposerJson: false,
    hasArtisan: false,
    hasDockerCompose: false,
    hasRoutesRb: false,
    keyFiles: [],
    ...overrides,
  };
}

async function loadModule<T>(relativePathFromRepoRoot: string): Promise<T> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const moduleUrl = pathToFileURL(
    path.resolve(here, '..', '..', '..', relativePathFromRepoRoot)
  ).href;
  return import(moduleUrl) as Promise<T>;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('desktop/generic detector support', () => {
  it('detects Electron package.json projects as generic_desktop_app', async () => {
    const { nodeDetector } = await loadModule<{ nodeDetector: Detector }>(
      'packages/detectors/src/node-detector.js'
    );
    const folderPath = makeTempDir();
    const packageJson = JSON.stringify({
      name: 'desktop-app',
      dependencies: { electron: '^33.0.0', react: '^18.0.0' },
      scripts: { dev: 'electron-vite dev' },
    });

    const result = await nodeDetector({
      folderPath,
      signature: buildSignature({ hasPackageJson: true, keyFiles: ['package.json'] }),
      readFile: async (relativePath: string) =>
        relativePath === 'package.json' ? packageJson : null,
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('generic_desktop_app');
    expect(result?.framework).toBe('Electron');
  });

  it('detects Tauri Cargo projects as generic_desktop_app', async () => {
    const { rustDetector } = await loadModule<{ rustDetector: Detector }>(
      'packages/detectors/src/rust-detector.js'
    );
    const cargoToml = `
[package]
name = "tauri-app"

[dependencies]
tauri = "2"
    `.trim();

    const result = await rustDetector({
      folderPath: makeTempDir(),
      signature: buildSignature({ hasCargoToml: true, keyFiles: ['Cargo.toml'] }),
      readFile: async (relativePath: string) =>
        relativePath === 'Cargo.toml' ? cargoToml : null,
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('generic_desktop_app');
    expect(result?.framework).toBe('Tauri');
  });
});

describe('unknown fallback detection', () => {
  it('returns unknown for strong-root repos with no matching detector', async () => {
    const { detect } = await loadModule<{
      detect: (folderPath: string) => Promise<{ type: string; suggestedLaunchProfiles: unknown[] } | null>;
    }>('apps/desktop/src/main/services/detector-service.js');
    const repoRoot = makeTempDir();
    fs.writeFileSync(
      path.join(repoRoot, 'package.json'),
      '{"name":"broken-json",',
      'utf8'
    );

    const result = await detect(repoRoot);

    expect(result).not.toBeNull();
    expect(result?.type).toBe('unknown');
    expect(result?.suggestedLaunchProfiles).toEqual([]);
  });
});

describe('web profile hints for partial types', () => {
  it('adds HTTP hints for Java Ktor profiles', async () => {
    const { javaDetector } = await loadModule<{ javaDetector: Detector }>(
      'packages/detectors/src/java-detector.js'
    );
    const buildGradle = `
plugins {
  id("application")
}
dependencies {
  implementation("io.ktor:ktor-server-core:2.3.0")
}
    `.trim();

    const result = await javaDetector({
      folderPath: makeTempDir(),
      signature: buildSignature({ hasBuildGradle: true, keyFiles: ['build.gradle'] }),
      readFile: async (relativePath: string) =>
        relativePath === 'build.gradle' ? buildGradle : null,
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('java_api');
    expect(result?.framework).toBe('Ktor');
    expect(result?.suggestedLaunchProfiles[0]?.expectedPorts).toEqual([8080]);
    expect(result?.suggestedLaunchProfiles[0]?.expectedUrls).toEqual(['http://localhost:8080']);
  });

  it('uses common Ruby web ports for generic fallback profile', async () => {
    const { rubyDetector } = await loadModule<{ rubyDetector: Detector }>(
      'packages/detectors/src/ruby-detector.js'
    );
    const gemfile = `
source "https://rubygems.org"
gem "puma"
    `.trim();

    const result = await rubyDetector({
      folderPath: makeTempDir(),
      signature: buildSignature({ hasGemfile: true, keyFiles: ['Gemfile'] }),
      readFile: async (relativePath: string) =>
        relativePath === 'Gemfile' ? gemfile : null,
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('ruby_web_app');
    expect(result?.framework).toBeNull();
    expect(result?.suggestedLaunchProfiles[0]?.expectedPorts).toEqual([3000, 4567, 9292]);
  });
});
