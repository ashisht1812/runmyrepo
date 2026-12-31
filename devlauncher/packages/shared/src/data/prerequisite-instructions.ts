/**
 * Static instruction content for prerequisite tools (Node, Python, Docker, etc.).
 * Used by the expandable "View instructions" panel in SetupPanel.
 */

export interface PrerequisiteInstruction {
  title: string;
  description: string;
  whyTemplate: string;
  downloadUrl: string;
  downloadNote: string;
  verifyCommand: string;
  extraNotes?: string[];
  /** Shown when installed but wrong version */
  wrongVersionNote?: string;
}

const instructions: Record<string, PrerequisiteInstruction> = {
  node: {
    title: 'Node.js',
    description:
      'Node.js is a JavaScript runtime required to run this project\'s frontend and build tools.',
    whyTemplate: 'This project has a package.json with {N} dependencies that require Node.js to install and run.',
    downloadUrl: 'https://nodejs.org/en/download/',
    downloadNote: 'Download the LTS version (recommended).',
    verifyCommand: 'node --version',
    wrongVersionNote: 'Installed: v{current}. Required: v{required}+. Download the latest LTS version to upgrade.',
  },
  python: {
    title: 'Python',
    description: 'Python is a programming language runtime required by this project\'s backend.',
    whyTemplate: 'This project has a {manifest} with {N} Python packages.',
    downloadUrl: 'https://www.python.org/downloads/',
    downloadNote: 'Download Python 3.12 or later. During install, check "Add Python to PATH".',
    verifyCommand: 'python --version',
    extraNotes: ['On some systems, use `python3 --version` instead.'],
  },
  uv: {
    title: 'uv',
    description: 'uv installs Python packages and creates the project environment.',
    whyTemplate: 'This project has a uv.lock file, which only uv can install from.',
    downloadUrl: 'https://docs.astral.sh/uv/getting-started/installation/',
    downloadNote: 'Run `python -m pip install uv`, or use the installer on the uv website.',
    verifyCommand: 'uv --version',
    extraNotes: [],
  },
  docker: {
    title: 'Docker Desktop',
    description:
      'Docker Desktop runs containers, which are isolated environments for databases and services.',
    whyTemplate: 'This project uses docker-compose.yml to run services.',
    downloadUrl: 'https://www.docker.com/products/docker-desktop/',
    downloadNote:
      'Install and start Docker Desktop. It must be running (not just installed) for this project to work.',
    verifyCommand: 'docker --version',
    extraNotes: [
      'Docker Desktop requires Windows 10/11 with WSL 2 enabled. The installer will guide you through WSL setup if needed.',
    ],
  },
  git: {
    title: 'Git',
    description: 'Git is a version control system used to download and manage code repositories.',
    whyTemplate: 'Git is required to clone repositories and is used by many project tools.',
    downloadUrl: 'https://git-scm.com/download/win',
    downloadNote: 'Use the default installation settings.',
    verifyCommand: 'git --version',
  },
  'git-lfs': {
    title: 'Git LFS',
    description: 'Git Large File Storage handles large binary files like model weights and datasets.',
    whyTemplate:
      'This project likely contains large files tracked by Git LFS. Without it, you may get placeholder files instead of actual data.',
    downloadUrl: 'https://git-lfs.com/',
    downloadNote: 'Install, then run `git lfs install` once.',
    verifyCommand: 'git lfs version',
  },
  yarn: {
    title: 'Yarn',
    description:
      'Yarn is a fast, reliable package manager for Node.js projects. This project uses Yarn instead of npm.',
    whyTemplate:
      'This project has a yarn.lock file, which means it was built with Yarn. Using a different package manager may cause dependency resolution issues.',
    downloadUrl: 'https://yarnpkg.com/getting-started/install',
    downloadNote: 'Run `npm install -g yarn` in any terminal, or `corepack enable` if using Node 16.10+.',
    verifyCommand: 'yarn --version',
    extraNotes: [
      'This project may use Yarn Berry (modern Yarn). After installing, run `corepack enable` and Yarn will auto-configure from the project\'s .yarnrc.yml.',
    ],
  },
  pnpm: {
    title: 'pnpm',
    description: 'pnpm is a fast, disk-space-efficient package manager. This project uses pnpm instead of npm.',
    whyTemplate:
      'This project has a pnpm-lock.yaml file. Using a different package manager will produce a different dependency tree.',
    downloadUrl: 'https://pnpm.io/installation',
    downloadNote: 'Run `npm install -g pnpm` in any terminal, or `corepack enable` if using Node 16.10+.',
    verifyCommand: 'pnpm --version',
  },
  bun: {
    title: 'Bun',
    description: 'Bun is a fast JavaScript runtime and package manager. This project uses Bun for dependency installation and scripts.',
    whyTemplate:
      'This project declares Bun in packageManager or lockfiles. Using npm/yarn/pnpm can fail or produce an incompatible dependency tree.',
    downloadUrl: 'https://bun.sh/docs/installation',
    downloadNote: 'Install Bun, then open a new terminal so PATH refreshes.',
    verifyCommand: 'bun --version',
    extraNotes: ['On Windows, restart your terminal (or app) after installation so `bun` is available on PATH.'],
  },
  postgresql: {
    title: 'PostgreSQL',
    description: 'PostgreSQL is a database server this project uses to store data.',
    whyTemplate: 'This project\'s configuration references a PostgreSQL database.',
    downloadUrl: 'https://www.postgresql.org/download/windows/',
    downloadNote:
      'Alternatively, if Docker is installed, this project can run PostgreSQL via Docker automatically.',
    verifyCommand: 'psql --version',
  },
  redis: {
    title: 'Redis',
    description: 'Redis is an in-memory data store used for caching and background jobs.',
    whyTemplate: 'This project\'s configuration references a Redis server.',
    downloadUrl: '',
    downloadNote:
      'Redis doesn\'t have a native Windows installer. Use Docker: `docker run -d -p 6379:6379 redis` or install via WSL.',
    verifyCommand: 'redis-cli ping',
    extraNotes: ['Should return PONG when Redis is running.'],
  },
  java: {
    title: 'Java (JDK)',
    description: 'Java Development Kit is required to compile and run this project.',
    whyTemplate: 'This project uses a Java build tool which requires a JDK to compile Java/Kotlin source code.',
    downloadUrl: 'https://adoptium.net/',
    downloadNote:
      'Download Eclipse Temurin (recommended). Choose JDK, not JRE. Make sure JAVA_HOME is set after install.',
    verifyCommand: 'java --version',
    extraNotes: [
      'If you have multiple Java versions, set JAVA_HOME to point to the correct one.',
      'On Windows, the installer usually sets JAVA_HOME automatically.',
    ],
  },
  dotnet: {
    title: '.NET SDK',
    description: '.NET SDK is required to restore NuGet packages and run this project.',
    whyTemplate:
      'This repository contains .NET project files (`.csproj`/`.sln`). Runmyrepo must detect a compatible .NET SDK before restore and launch.',
    downloadUrl: 'https://dotnet.microsoft.com/download',
    downloadNote:
      'Install the SDK version required by the repository (not just the runtime), then restart your terminal.',
    verifyCommand: 'dotnet --list-sdks',
    extraNotes: [
      'If setup says .NET 9+ is required, install the .NET 9 SDK specifically.',
      'If `dotnet --list-sdks` is empty, only runtime is installed; add the SDK and retry.',
    ],
  },
  maven: {
    title: 'Maven',
    description: 'Maven is a build tool for Java projects that manages dependencies and compilation.',
    whyTemplate: 'This project has a pom.xml which requires Maven to resolve dependencies and build.',
    downloadUrl: 'https://maven.apache.org/download.cgi',
    downloadNote: 'Download the binary zip, extract it, and add the bin folder to your PATH.',
    verifyCommand: 'mvn --version',
    extraNotes: ["Many projects include a Maven wrapper (mvnw) so you don't need Maven installed globally."],
  },
  go: {
    title: 'Go',
    description: 'Go is a programming language runtime required to compile and run this project.',
    whyTemplate: 'This project has a go.mod file which requires Go to resolve dependencies and build.',
    downloadUrl: 'https://go.dev/dl/',
    downloadNote: 'Download the Windows installer (.msi). Go will be added to PATH automatically.',
    verifyCommand: 'go version',
    extraNotes: ['Go downloads dependencies automatically on first build. No separate install step needed.'],
  },
  rust: {
    title: 'Rust',
    description: 'Rust is a systems programming language. This project requires the Rust toolchain to compile.',
    whyTemplate: 'This project has a Cargo.toml which requires Rust (rustc + cargo) to build and run.',
    downloadUrl: 'https://rustup.rs/',
    downloadNote: 'Run the rustup installer. It installs rustc, cargo, and rustup. Restart your terminal after install.',
    verifyCommand: 'cargo --version',
    extraNotes: [
      "Cargo (Rust's package manager) downloads and compiles dependencies automatically on first build.",
      'First build may take several minutes as it compiles all dependencies from source.',
    ],
  },
  ruby: {
    title: 'Ruby',
    description: 'Ruby is a programming language runtime required to run this project.',
    whyTemplate: 'This project has a Gemfile which requires Ruby and Bundler to install gems and run.',
    downloadUrl: 'https://rubyinstaller.org/',
    downloadNote: 'Download the Ruby+Devkit installer. Run the ridk install step when prompted to install MSYS2.',
    verifyCommand: 'ruby --version',
    extraNotes: ['After installing Ruby, run `gem install bundler` to install Bundler.'],
  },
  bundler: {
    title: 'Bundler',
    description: 'Bundler manages Ruby gem dependencies for this project.',
    whyTemplate: 'This project has a Gemfile which requires Bundler to install and lock dependencies.',
    downloadUrl: 'https://bundler.io/',
    downloadNote: 'Run `gem install bundler` in your terminal after Ruby is installed.',
    verifyCommand: 'bundle --version',
    extraNotes: [],
  },
  php: {
    title: 'PHP',
    description: 'PHP is a programming language runtime required to run this project.',
    whyTemplate: 'This project has a composer.json which requires PHP to run.',
    downloadUrl: 'https://windows.php.net/download/',
    downloadNote: 'Download the latest thread-safe ZIP. Extract and add the PHP directory to your PATH.',
    verifyCommand: 'php --version',
    extraNotes: [],
  },
  composer: {
    title: 'Composer',
    description: 'Composer is the dependency manager for PHP projects.',
    whyTemplate: 'This project has a composer.json which requires Composer to install dependencies.',
    downloadUrl: 'https://getcomposer.org/download/',
    downloadNote: 'Download the Windows installer (Composer-Setup.exe) and follow the wizard.',
    verifyCommand: 'composer --version',
    extraNotes: [],
  },
  flutter: {
    title: 'Flutter SDK',
    description:
      'Flutter is Google\'s UI toolkit for building natively compiled apps for mobile, web, and desktop from a single codebase.',
    whyTemplate: 'This project has a pubspec.yaml, which means it uses Dart and the Flutter tooling.',
    downloadUrl: 'https://docs.flutter.dev/get-started/install/windows',
    downloadNote:
      'Install the Flutter SDK, run `flutter doctor`, and add the `flutter` binary directory to your PATH.',
    verifyCommand: 'flutter --version',
    extraNotes: [
      'Android Studio / VS Code + Flutter extensions are optional but recommended for mobile targets.',
    ],
  },
};

/** Map setup step id (e.g. prereq_node) to instruction key. */
export function getPrerequisiteInstructionKey(stepId: string): string {
  if (stepId === 'prereq_node') return 'node';
  if (stepId === 'prereq_python') return 'python';
  if (stepId === 'prereq_docker') return 'docker';
  if (stepId === 'prereq_git_lfs') return 'git-lfs';
  if (stepId === 'prereq_git') return 'git';
  if (stepId === 'prereq_yarn') return 'yarn';
  if (stepId === 'prereq_pnpm') return 'pnpm';
  if (stepId === 'prereq_bun') return 'bun';
  if (stepId === 'prereq_flutter') return 'flutter';
  if (stepId === 'prereq_postgresql') return 'postgresql';
  if (stepId === 'prereq_redis') return 'redis';
  return stepId.replace(/^prereq_/, '');
}

export function getPrerequisiteInstruction(stepId: string): PrerequisiteInstruction | null {
  const key = getPrerequisiteInstructionKey(stepId);
  return instructions[key] ?? null;
}
