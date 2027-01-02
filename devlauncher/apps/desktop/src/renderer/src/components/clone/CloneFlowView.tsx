import { useState, useEffect, useCallback, useRef } from 'react';
import type {
  CloneProgress,
  ClonePreview,
  ClonePreflight,
  GitHubRepoRef,
  GitHubRepoMeta,
  SetupPlan,
  PrerequisiteStep,
  DependencyStep,
  EnvConfigStep,
} from '@devlauncher/shared';
import {
  enrichPreviewOrMetaFailure,
  enrichSetupInstallFailure,
  ensureUserFacingError,
  explainDotnetRestoreFailure,
  RUNMYREPO_NOT_AT_FAULT,
  simplifyErrorForDisplay,
} from '@devlauncher/shared';
import { getPrerequisiteInstruction } from '@devlauncher/shared/data/prerequisite-instructions';
import { showLaunchError } from '../../lib/launch-error-toast';
import { getPlainEnglishExplanation } from '../../lib/plain-english-explanation';
import { PrerequisiteInstructionPanel } from '../setup/PrerequisiteInstructionPanel';
import { RustCargoMissingActions } from '../setup/RustCargoMissingActions';

/** Setup outcome and checklist from ClonePreview — outcome language, not passive confidence. */
function getSetupConfidence(preview: ClonePreview): {
  confidencePercent: number;
  outcomeStatement: string;
  okCount: number;
  warnCount: number;
  thingsNeededLabel: string | null;
  checklist: { label: string; status: 'ok' | 'warn' }[];
  estimatedTimeLabel: string;
  readyInLabel: string;
} {
  let confidence = 100;
  const checklist: { label: string; status: 'ok' | 'warn' }[] = [];

  const hasBlockers = preview.blockers.length > 0;
  const hasEnvVars = preview.envVarCount > 0;
  const hasPaidServices = preview.paidServices.length > 0;
  const needsApiKey = preview.costTier !== 'free' && hasEnvVars;

  if (!hasBlockers) {
    checklist.push({ label: 'Dependencies auto-installable', status: 'ok' });
  } else {
    confidence -= Math.min(60, preview.blockers.length * 25);
    preview.blockers.forEach((b) => {
      if (/database|postgres|mysql|mongo|redis/i.test(b)) {
        checklist.push({ label: 'No database required', status: 'warn' });
      } else {
        checklist.push({ label: b, status: 'warn' });
      }
    });
  }
  if (!hasBlockers || preview.blockers.every((b) => !/database|postgres|mysql|mongo|redis/i.test(b))) {
    checklist.push({ label: 'No system-level setup needed', status: hasBlockers ? 'warn' : 'ok' });
  }
  if (needsApiKey || (hasEnvVars && hasPaidServices)) {
    confidence -= 10;
    const serviceNames = preview.paidServices.map((s) => s.name).join(', ');
    checklist.push({
      label: hasPaidServices ? `Requires ${serviceNames} API key` : 'Requires env configuration',
      status: 'warn',
    });
  } else if (hasEnvVars) {
    checklist.push({ label: 'Env variables present', status: 'ok' });
  }
  if (preview.estimatedSetupComplexity === 'simple' && checklist.every((c) => c.status === 'ok')) {
    checklist.push({ label: 'No database required', status: 'ok' });
  }

  const confidencePercent = Math.max(0, Math.min(100, Math.round(confidence)));
  const okCount = checklist.filter((c) => c.status === 'ok').length;
  const warnCount = checklist.filter((c) => c.status === 'warn').length;
  const outcomeStatement = 'This project is ready to run';
  const thingsNeededLabel =
    warnCount === 0
      ? null
      : warnCount === 1
        ? checklist.find((c) => c.status === 'warn')?.label ?? '1 thing needed'
        : `${warnCount} things needed`;
  const estimatedTimeLabel =
    preview.estimatedSetupComplexity === 'simple'
      ? '1–2 min'
      : preview.estimatedSetupComplexity === 'moderate'
        ? '2–4 min'
        : '4–8 min';
  const readyInLabel =
    preview.estimatedSetupComplexity === 'simple'
      ? '~2'
      : preview.estimatedSetupComplexity === 'moderate'
        ? '~3'
        : '~5';

  return {
    confidencePercent,
    outcomeStatement,
    okCount,
    warnCount,
    thingsNeededLabel,
    checklist,
    estimatedTimeLabel,
    readyInLabel: `Ready in ${readyInLabel} minutes`,
  };
}

interface CloneFlowViewProps {
  repoRef: GitHubRepoRef;
  repoMeta: GitHubRepoMeta | null;
  option: 'full_setup' | 'clone_only' | 'preview';
  onClose: () => void;
  onSelectProject: (id: string) => void;
  onRunProject?: (projectId: string) => void;
}

function CheckIcon() {
  return (
    <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-success))]">
      <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20">
        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
      </svg>
    </span>
  );
}

function SpinnerIcon() {
  return (
    <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-primary))]">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
    </span>
  );
}

function PendingIcon() {
  return (
    <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-text-tertiary))]">
      <span className="h-2 w-2 rounded-full bg-current" />
    </span>
  );
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
    </svg>
  );
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

/** Format repo size from GitHub API (size in KB) for display. */
function formatRepoSize(sizeKB: number): string {
  if (sizeKB <= 0) return '—';
  if (sizeKB >= 1024 * 1024) return `${(sizeKB / (1024 * 1024)).toFixed(1)} GB`;
  if (sizeKB >= 1024) return `${(sizeKB / 1024).toFixed(1)} MB`;
  return `${sizeKB} KB`;
}

const LARGE_REPO_SIZE_KB = 500 * 1024; // 500 MB – show “large repo” notice

const CLOUD_SYNC_PATTERNS = /onedrive|dropbox|google drive|icloud/i;
function isCloudSyncedPath(dirPath: string): boolean {
  return CLOUD_SYNC_PATTERNS.test(dirPath);
}

function formatRelativeTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = Date.now();
    const diff = now - d.getTime();
    if (diff < 60 * 1000) return 'just now';
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)}h ago`;
    if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)}d ago`;
    return d.toLocaleDateString();
  } catch {
    return '';
  }
}

/** Format prerequisite step list for display: "Node.js v20.19.3 · Docker Desktop · Git LFS 3.6.1". Strips platform details from versions. */
function formatPrereqDetail(steps: PrerequisiteStep[]): string {
  return steps
    .map((s) => {
      const title = s.title ?? '';
      let ver = (s.installedVersion ?? '').trim();
      ver = ver.replace(/\s*\([^)]*\).*$/g, '').trim();
      ver = ver.replace(/\s*;\s*go\s+[\d.]+\s*;.*$/i, '').trim();
      ver = ver.replace(/\s+git\s+[a-f0-9]+\s*$/i, '').trim();
      if (ver.includes('/')) {
        const afterSlash = ver.split('/').pop() ?? ver;
        if (/^[\d.]+/.test(afterSlash)) ver = afterSlash;
      }
      if (ver && !/^v?[\d.]/.test(ver)) {
        const numMatch = ver.match(/([\d.]+)/);
        ver = numMatch ? numMatch[1] : ver.slice(0, 15);
      }
      ver = ver.trim();
      if (ver && !/^v\d/.test(ver) && /^\d/.test(ver)) ver = `v${ver}`;
      return ver ? `${title} ${ver}`.trim() : title;
    })
    .filter(Boolean)
    .join(' · ');
}

/** Default install line for the dependency step (no `cd`). Prefer the plan’s `installCommand` when set. */
function defaultDependencyInstallCommand(
  pm: string,
  installCommand?: string,
): string {
  const ic = installCommand?.trim();
  if (ic) return ic;
  switch (pm) {
    case 'uv':
      return 'uv sync';
    case 'poetry':
      return 'poetry install';
    case 'pip':
      return 'python -m pip install -r requirements.txt';
    case 'bundler':
      return 'bundle install';
    case 'composer':
      return 'composer install';
    case 'dotnet':
    case 'nuget':
      return 'dotnet restore';
    case 'go':
      return 'go mod download';
    case 'cargo':
      return 'cargo fetch';
    case 'bun':
      return 'bun install';
    case 'pnpm':
      return 'pnpm install';
    case 'yarn':
      return 'yarn install';
    case 'npm':
    default:
      return 'npm install';
  }
}

function manualInstallCommandLine(
  projectPath: string,
  pm: string,
  installCommand?: string,
): string {
  return `cd "${projectPath}" && ${defaultDependencyInstallCommand(pm, installCommand)}`;
}

function getInstallErrorGuidance(
  errorMessage: string,
  packageManager: string | undefined,
  projectPath: string,
  retryCount: number,
  installCommandFromStep?: string,
): { headline: string; detail: string; manualCommand: string; showManual: boolean } {
  const pm = packageManager || 'npm';
  const installCmdLine = manualInstallCommandLine(
    projectPath,
    pm,
    installCommandFromStep,
  );
  const e = errorMessage.toLowerCase();

  /** Windows cmd: 'uv' is not recognized as an internal or external command */
  const uvMissingOnPath =
    pm === 'uv' &&
    (e.includes('not recognized') ||
      e.includes('not found') ||
      e.includes('cannot find') ||
      e.includes('is not recognized'));
  if (uvMissingOnPath) {
    return {
      headline: 'uv is not installed or not on your PATH',
      detail:
        'This project uses Astral uv (uv.lock). Install uv: https://docs.astral.sh/uv/getting-started/installation/ — on Windows try: PowerShell `irm https://astral.sh/uv/install.ps1 | iex`, or `pip install uv`, or `winget install astral-sh.uv`. Open a new terminal, then run the command below in the project folder.',
      manualCommand: installCmdLine,
      showManual: true,
    };
  }

  if (pm === 'dotnet') {
    const core = errorMessage
      .split(RUNMYREPO_NOT_AT_FAULT)[0]
      .split(/\n\nWhat to do:/)[0]
      .trim();
    const fromLog = explainDotnetRestoreFailure(core);
    if (fromLog) {
      return {
        headline: fromLog.headline,
        detail: fromLog.detail,
        manualCommand: `cd "${projectPath}" && dotnet restore`,
        showManual: true,
      };
    }
    const paras = core.split(/\n\n+/).filter(Boolean);
    if (paras.length >= 2 && /dotnet\.microsoft\.com\/download/i.test(core)) {
      return {
        headline: paras[0].trim(),
        detail: paras.slice(1).join('\n\n').trim(),
        manualCommand: `cd "${projectPath}" && dotnet restore`,
        showManual: true,
      };
    }
  }

  if (retryCount < 1) {
    // Keep the first failure calm: short headline, technical rest in detail.
    const simple = simplifyErrorForDisplay(
      errorMessage.split(RUNMYREPO_NOT_AT_FAULT)[0].trim(),
    );
    return {
      headline: simple.headline,
      detail: simple.details,
      manualCommand: installCmdLine,
      showManual: false,
    };
  }

  if (e.includes('waiting for') && e.includes('to be installed')) {
    const pmName = e.includes('pnpm') ? 'pnpm' : e.includes('yarn') ? 'yarn' : pm;
    if (pmName === 'dotnet' || e.includes('.net sdk')) {
      return {
        headline: '.NET SDK is required before setup can continue',
        detail:
          'Install the SDK version required by this repository from https://dotnet.microsoft.com/download, then run the command below to verify and click Retry.',
        manualCommand: 'dotnet --list-sdks',
        showManual: true,
      };
    }
    if (pmName !== 'pnpm' && pmName !== 'yarn') {
      return {
        headline: `${pmName} prerequisite is required before install can continue`,
        detail: `Install ${pmName} on this machine, then run the command below to verify and click Retry.`,
        manualCommand: `${pmName} --version`,
        showManual: true,
      };
    }
    return {
      headline: `${pmName} is required but could not be auto-installed`,
      detail: `Open a terminal and run the command below (Node ships with Corepack), or use npm install -g ${pmName}, then click Retry.`,
      manualCommand: 'corepack enable && corepack install',
      showManual: true,
    };
  }

  if (e.includes('no write permission for')) {
    return {
      headline: 'Permission denied during install',
      detail: 'The project folder is not writable. Move it to a writable directory or run the install command in an elevated terminal.',
      manualCommand: installCmdLine,
      showManual: true,
    };
  }

  if (
    e.includes('.net sdk') ||
    e.includes('netsdk') ||
    e.includes('dotnet.microsoft.com/download')
  ) {
    return {
      headline: 'Install required .NET SDK',
      detail:
        'This repository needs a newer .NET SDK than what is installed. Install the required SDK from https://dotnet.microsoft.com/download, verify with `dotnet --list-sdks`, then click Retry.',
      manualCommand: 'dotnet --list-sdks',
      showManual: true,
    };
  }

  if (
    e.includes('eunsupportedprotocol') ||
    e.includes('unsupported url type') ||
    (e.includes('workspace:') && e.includes('unsupported'))
  ) {
    return {
      headline: 'This monorepo uses workspace: dependencies — use pnpm or Yarn',
      detail:
        'npm cannot install `workspace:*` links. From the project folder run `corepack enable && corepack install` then `pnpm install` (most monorepos), or use Yarn if the repo uses Yarn Berry.',
      manualCommand: `cd "${projectPath}" && corepack enable && corepack install && pnpm install`,
      showManual: true,
    };
  }

  const looksLikeNetworkFailure =
    e.includes('enotfound') ||
    e.includes('etimedout') ||
    e.includes('econnrefused') ||
    e.includes('econnreset') ||
    e.includes('getaddrinfo') ||
    e.includes('fetch failed') ||
    e.includes('socket hang up');
  if (looksLikeNetworkFailure) {
    const netDetail =
      pm === 'npm' || pm === 'pnpm' || pm === 'yarn'
        ? 'Check your internet connection, then click Retry. If behind a proxy, configure npm/pnpm proxy settings.'
        : 'Check your internet connection and proxy settings, then click Retry.';
    return {
      headline: 'Network error during install',
      detail: netDetail,
      manualCommand: installCmdLine,
      showManual: false,
    };
  }

  if (e.includes('timed out') || e.includes('stuck')) {
    return {
      headline: 'Install timed out',
      detail: 'The package manager may be waiting for input or a download is stuck. Open a terminal in the project folder and run the install manually.',
      manualCommand: installCmdLine,
      showManual: true,
    };
  }

  return {
    headline: 'Automatic install failed',
    detail: `Reason: ${errorMessage.trim().slice(0, 160)} — fix this, or run the install command below in a terminal. Then click Retry.`,
    manualCommand: installCmdLine,
    showManual: true,
  };
}

function getCloneErrorSummary(raw: string | undefined): { summary: string } {
  const r = (raw ?? '').toLowerCase();
  if (r.includes('git is required to download repositories') || r.includes('git is not installed')) {
    return {
      summary: 'Git is not installed locally. Install Git for Windows, restart runmyrepo, then retry.',
    };
  }
  if (r.includes('only github repository urls are supported right now')) {
    return {
      summary: 'This flow only supports GitHub repository URLs right now.',
    };
  }
  if (r.includes('private, missing, or inaccessible') || r.includes('github preview could not verify this repository')) {
    return {
      summary: 'This repository may be private or inaccessible. Public repos need no GitHub account; private repos require GitHub access plus local Git credentials.',
    };
  }
  if (r.includes('project could not be detected after clone')) {
    return {
      summary:
        `Repo cloned, but runmyrepo couldn’t auto-detect a runnable project. This repo may be documentation-only (no package.json / requirements.txt / pyproject.toml / etc.). Try “Clone only”, or add a manual launch configuration.`,
    };
  }
  if (r.includes('filename too long') || r.includes('enametoolong')) return { summary: 'Path or filename too long. Try a shorter destination (e.g. C:\\Dev\\Repo).' };
  if (r.includes('git restore') || r.includes('checkout')) return { summary: 'This repository may be too large or have an unusual structure. Try cloning with full history (uncheck shallow clone) or use a shorter path.' };
  if (r.includes('repository not found')) return { summary: 'Repository not found or not accessible. Check the URL and permissions.' };
  if (r.includes('authentication')) return { summary: 'Authentication required. Use a personal access token or SSH for private repos.' };
  if (r.includes('already exists')) return { summary: 'Destination folder already exists. Choose a different path or remove the existing folder.' };
  return { summary: 'Clone failed. Try a shorter destination path or clone with full history enabled.' };
}

function getCloneErrorTitle(raw: string | undefined): string {
  const r = (raw ?? '').toLowerCase();
  if (r.includes('git is required to download repositories') || r.includes('git is not installed')) return 'Git required';
  if (r.includes('only github repository urls are supported right now')) return 'Unsupported URL';
  if (r.includes('private, missing, or inaccessible') || r.includes('github preview could not verify this repository')) return 'Repository access required';
  if (r.includes('project could not be detected after clone')) return 'Project not detected';
  return 'Clone failed';
}

function CloneErrorBlock({
  rawError,
  onRetry,
  onBack,
}: {
  rawError: string | undefined;
  onRetry: () => void;
  onBack: () => void;
}) {
  const { summary } = getCloneErrorSummary(rawError);
  return (
    <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-danger))]/50 bg-[rgb(var(--color-danger))]/10 p-4">
      <p className="text-[13px] font-medium text-[rgb(var(--color-danger))]">{getCloneErrorTitle(rawError)}</p>
      <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">{summary}</p>
      {rawError && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text-secondary))]">
            Show technical details
          </summary>
          <pre className="mt-1 overflow-auto rounded bg-black/20 px-2 py-1.5 text-[10px] text-[rgb(var(--color-text-tertiary))] whitespace-pre-wrap break-words max-h-24">
            {rawError}
          </pre>
        </details>
      )}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={onRetry} className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90">
          Retry
        </button>
        <button type="button" onClick={onBack} className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5">
          Back to dashboard
        </button>
      </div>
    </div>
  );
}

export function CloneFlowView({
  repoRef,
  repoMeta,
  option,
  onClose,
  onSelectProject,
  onRunProject,
}: CloneFlowViewProps) {
  const [destination, setDestination] = useState<string>('');
  const [cloneProgress, setCloneProgress] = useState<CloneProgress | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [cloneResult, setCloneResult] = useState<
    | {
        success: boolean;
        projectId?: string;
        error?: string;
        setupTriggered?: boolean;
      }
    | null
  >(null);
  const [preview, setPreview] = useState<ClonePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(option === 'preview' || option === 'full_setup');
  const [fullSetupIntroConfirmed, setFullSetupIntroConfirmed] = useState(false);
  const [setupPlan, setSetupPlan] = useState<SetupPlan | null>(null);
  const [pipelineStep, setPipelineStep] = useState<'analyze' | 'prereq' | 'venv' | 'deps' | 'deps_error' | 'env' | 'ready' | null>(null);
  const [installingStepId, setInstallingStepId] = useState<string | null>(null);
  const [stepProgressMsg, setStepProgressMsg] = useState<string>('');
  const [stepProgressCount, setStepProgressCount] = useState<number | null>(null);
  const [stepProgressTotal, setStepProgressTotal] = useState<number | null>(null);
  const [depsRetryCount, setDepsRetryCount] = useState(0);
  const [depsErrorMessage, setDepsErrorMessage] = useState<string>('');
  /** Unenriched installer message — must not include our "What to do" footer or guidance mis-classifies (e.g. false "network error"). */
  const [depsErrorRawForGuidance, setDepsErrorRawForGuidance] = useState<string>('');
  /** Which dependency step failed (e.g. dep_dotnet)—required so guidance uses the right package manager, not the first dep in the plan. */
  const [depsFailedStepId, setDepsFailedStepId] = useState<string | null>(null);
  const [depsErrorCode, setDepsErrorCode] = useState<string | null>(null);
  const [cloneDotnetRechecking, setCloneDotnetRechecking] = useState(false);
  const [cloneDotnetRecheckError, setCloneDotnetRecheckError] = useState<string | null>(null);
  const [envStepBlocking, setEnvStepBlocking] = useState(false);
  const [runEnabled, setRunEnabled] = useState(false);
  const [existingRepo, setExistingRepo] = useState<{ projectId: string; path: string } | null>(null);
  const [lowDiskWarning, setLowDiskWarning] = useState<{
    freeBytes: number;
    requiredBytes: number;
    drive: string;
    effectiveOption: 'full_setup' | 'clone_only';
  } | null>(null);
  const [destinationExists, setDestinationExists] = useState<boolean>(false);
  const [lowDiskInline, setLowDiskInline] = useState<{ freeBytes: number; requiredBytes: number } | null>(null);
  const [preflight, setPreflight] = useState<ClonePreflight | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const startRequestedRef = useRef(false);
  const depsInstallInFlightRef = useRef(false);
  const installingStepIdRef = useRef<string | null>(null);
  const pipelineStartedAtRef = useRef<number | null>(null);
  const installStepStartedAtRef = useRef<number | null>(null);
  const [pipelineElapsedSeconds, setPipelineElapsedSeconds] = useState(0);
  const [installElapsedSeconds, setInstallElapsedSeconds] = useState(0);

  const projectId = cloneResult?.projectId;
  const cloned = cloneResult?.success === true;

  installingStepIdRef.current = installingStepId;

  useEffect(() => {
    const detail = { projectId: projectId ?? null } as { projectId: string | null };
    window.dispatchEvent(new CustomEvent('devlauncher:setup-logs-focus', { detail }));
    return () => {
      window.dispatchEvent(new CustomEvent('devlauncher:setup-logs-focus', { detail: { projectId: null } }));
    };
  }, [projectId]);

  if (projectId && setupPlan && cloned && pipelineStartedAtRef.current == null) {
    pipelineStartedAtRef.current = Date.now();
  }
  if (installingStepId && installStepStartedAtRef.current == null) {
    installStepStartedAtRef.current = Date.now();
  }
  if (!installingStepId) {
    installStepStartedAtRef.current = null;
  }

  useEffect(() => {
    if (!pipelineStartedAtRef.current && !installingStepId) return;
    const interval = setInterval(() => {
      if (pipelineStartedAtRef.current) {
        setPipelineElapsedSeconds(Math.floor((Date.now() - pipelineStartedAtRef.current) / 1000));
      }
      if (installingStepId && installStepStartedAtRef.current) {
        setInstallElapsedSeconds(Math.floor((Date.now() - installStepStartedAtRef.current) / 1000));
      } else {
        setInstallElapsedSeconds(0);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [installingStepId]);

  const handleCloneDotnetRecheck = useCallback(async () => {
    if (!projectId) return;
    setCloneDotnetRechecking(true);
    setCloneDotnetRecheckError(null);
    try {
      const p = await window.devlauncher.setup.recheckPrerequisites(projectId);
      const nextPlan = p ?? (await window.devlauncher.setup.getPlan(projectId));
      if (nextPlan) setSetupPlan(nextPlan);
      const step = nextPlan?.steps.find((s) => s.id === 'prereq_dotnet');
      if (step?.status === 'fail' || step?.status === 'warning') {
        const instr = getPrerequisiteInstruction('prereq_dotnet');
        setCloneDotnetRecheckError(
          `Still not detected. Make sure ${instr?.title ?? '.NET SDK'} is installed and restart your terminal.`,
        );
      }
    } catch {
      setCloneDotnetRecheckError('Re-check failed. Try again.');
    } finally {
      setCloneDotnetRechecking(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!cloneDotnetRecheckError) return;
    const t = setTimeout(() => setCloneDotnetRecheckError(null), 5000);
    return () => clearTimeout(t);
  }, [cloneDotnetRecheckError]);

  const installProjectDependencies = useCallback(async (plan: SetupPlan) => {
    if (!projectId) return;
    if (depsInstallInFlightRef.current) return;
    depsInstallInFlightRef.current = true;
    setDepsFailedStepId(null);
    setDepsErrorCode(null);
    setDepsErrorMessage('');
    setDepsErrorRawForGuidance('');
    setCloneDotnetRecheckError(null);
    try {
      let currentPlan = plan;
      const depSteps = currentPlan.steps.filter((s) => s.kind === 'dependency') as DependencyStep[];
      for (const dep of depSteps) {
        if (dep.status === 'pass') continue;
        setInstallingStepId(dep.id);
        setStepProgressMsg(dep.progressMessage ?? `${dep.packageCount ?? 0} packages`);
        const result = await window.devlauncher.setup.runAutomatedStep(projectId, dep.id);
        const updated = await window.devlauncher.setup.getPlan(projectId);
        currentPlan = updated ?? currentPlan;
        setSetupPlan(currentPlan);
        if (!result.success) {
          setInstallingStepId(null);
          setStepProgressCount(null);
          setStepProgressTotal(null);
          setDepsFailedStepId(dep.id);
          setDepsErrorCode(result.errorCode ?? null);
          const errMsg = enrichSetupInstallFailure(
            result.errorMessage ?? 'Install failed',
          );
          setStepProgressMsg(errMsg);
          setDepsErrorMessage(errMsg);
          setDepsRetryCount((c) => c + 1);
          setPipelineStep('deps_error');
          return;
        }
      }
      setInstallingStepId(null);
      setStepProgressCount(null);
      setStepProgressTotal(null);
      const finalPlan = (await window.devlauncher.setup.getPlan(projectId)) ?? currentPlan;
      setSetupPlan(finalPlan);
      const envStep = finalPlan.steps.find((s) => s.kind === 'env') as EnvConfigStep | undefined;
      const hasManualEnvVars = envStep && envStep.variables.some((v) => v.status === 'missing' && !v.canAutoGenerate);
      if (hasManualEnvVars) {
        setEnvStepBlocking(true);
        setPipelineStep('env');
      } else {
        setPipelineStep('ready');
        setRunEnabled(true);
        setTimeout(() => {
          if (projectId) {
            onRunProject?.(projectId);
            onSelectProject(projectId);
            onClose();
          }
        }, 800);
      }
    } finally {
      depsInstallInFlightRef.current = false;
    }
  }, [projectId, onRunProject, onSelectProject, onClose]);

  function formatBytesMB(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return mb >= 1 ? `${Math.round(mb)} MB` : `${(mb * 1024).toFixed(0)} KB`;
  }

  useEffect(() => {
    let cancelled = false;
    void window.devlauncher.settings.get().then((settings) => {
      if (cancelled) return;
      const last = settings.lastCloneDestination?.trim();
      if (last) {
        void window.devlauncher.clone.resolveDestination(repoRef.repo, last).then((resolved) => {
          if (!cancelled) setDestination(resolved);
        });
      } else {
        setDestination('');
      }
    });
    return () => { cancelled = true; };
  }, [repoRef.repo]);

  useEffect(() => {
    void window.devlauncher.clone.checkExisting(repoRef.url).then((r) => {
      if (r.exists && r.projectId && r.path) setExistingRepo({ projectId: r.projectId, path: r.path });
    });
  }, [repoRef.url]);

  useEffect(() => {
    if (option !== 'preview' && option !== 'full_setup') return;
    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    window.devlauncher.clone
      .preview(
        repoRef.owner,
        repoRef.repo,
        repoRef.branch ?? undefined,
        repoRef.subdirectory ?? undefined,
      )
      .then((p) => {
        if (!cancelled) {
          setPreview(p);
          setPreviewError(null);
        }
      })
      .catch((e) => {
        if (!cancelled)
          setPreviewError(enrichPreviewOrMetaFailure((e as Error).message));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [option, repoRef.owner, repoRef.repo, repoRef.branch, repoRef.subdirectory]);

  useEffect(() => {
    if (option === 'preview') return;
    window.devlauncher.clone.onProgress(({ sessionId: sid, progress }) => {
      setSessionId(sid);
      setCloneProgress(progress);
    });
    return () => {
      window.devlauncher.clone.offProgress?.();
    };
  }, [option]);

  useEffect(() => {
    if (!destination) {
      setDestinationExists(false);
      setLowDiskInline(null);
      return;
    }
    void window.devlauncher.clone.destinationExists(destination).then((r) => setDestinationExists(r.exists));
    const sizeKB = repoMeta?.sizeKB ?? 0;
    const requiredBytes = sizeKB * 1024 * 2;
    if (requiredBytes > 0) {
      void window.devlauncher.clone.getFreeDiskSpace(destination).then(({ freeBytes }) => {
        if (requiredBytes > 0.8 * freeBytes) setLowDiskInline({ freeBytes, requiredBytes });
        else setLowDiskInline(null);
      });
    } else {
      setLowDiskInline(null);
    }
  }, [destination, repoMeta?.sizeKB]);

  const saveLastCloneDestination = useCallback((basePath: string) => {
    void window.devlauncher.settings.get().then((s) => {
      void window.devlauncher.settings.save({ ...s, lastCloneDestination: basePath });
    });
  }, []);

  const handleChooseDestination = useCallback(async () => {
    const result = await window.devlauncher.dialog.showOpenDirectory();
    if (result.cancelled) return;
    const base = (result as { path: string }).path;
    const resolved = await window.devlauncher.clone.resolveDestination(repoRef.repo, base);
    setDestination(resolved);
    saveLastCloneDestination(base);
  }, [repoRef.repo, saveLastCloneDestination]);

  const handleChangeDestination = useCallback(async () => {
    const result = await window.devlauncher.dialog.showOpenDirectory();
    if (result.cancelled) return;
    const base = (result as { path: string }).path;
    const resolved = await window.devlauncher.clone.resolveDestination(repoRef.repo, base);
    setDestination(resolved);
    saveLastCloneDestination(base);
  }, [repoRef.repo, saveLastCloneDestination]);

  const doClone = useCallback(
    async (effectiveOption: 'full_setup' | 'clone_only') => {
      setCloneProgress({
        status: 'cloning',
        phase: null,
        percent: 0,
        receivedBytes: 0,
        totalBytes: 0,
        elapsedSeconds: 0,
        error: null,
      });
      try {
        const result = await window.devlauncher.clone.start({
          url: repoRef.cloneUrl,
          destination: destination!,
          shallow: true,
          branch: repoRef.branch ?? undefined,
          option: effectiveOption,
          sourceUrl: repoRef.url,
        });
        setCloneResult({
          success: result.success,
          projectId: result.projectId,
          error:
            result.success || !result.error
              ? result.error
              : ensureUserFacingError(result.error),
          setupTriggered: result.setupTriggered,
        });
        if (result.success && result.projectId && effectiveOption === 'full_setup' && result.setupTriggered) {
          const plan = await window.devlauncher.setup.getPlan(result.projectId);
          setSetupPlan(plan ?? null);
          setPipelineStep('analyze');
        }
        // After clone: project is already added to the catalog automatically.
      } catch (e) {
        setCloneResult({
          success: false,
          error: ensureUserFacingError((e as Error).message),
          setupTriggered: false,
        });
      } finally {
        startRequestedRef.current = false;
      }
    },
    [destination, repoRef.cloneUrl, repoRef.branch, repoRef.url]
  );

  const startClone = useCallback(
    async (overrideOption?: 'full_setup' | 'clone_only') => {
      if (!destination || startRequestedRef.current || isCloudSyncedPath(destination)) return;
      const effectiveOption = overrideOption ?? (option === 'preview' ? 'full_setup' : option);
      setPreflightLoading(true);
      const preflightResult = await window.devlauncher.clone.preflight(repoRef.url);
      setPreflight(preflightResult);
      setPreflightLoading(false);
      if (!preflightResult.canProceed) {
        setCloneResult({
          success: false,
          error: preflightResult.error ?? 'Clone cannot start yet.',
          setupTriggered: false,
        });
        return;
      }
      const sizeKB = repoMeta?.sizeKB ?? 0;
      const requiredBytes = sizeKB * 1024 * 2;
      if (requiredBytes > 0) {
        const { freeBytes } = await window.devlauncher.clone.getFreeDiskSpace(destination);
        if (requiredBytes > 0.8 * freeBytes) {
          const drive =
            destination.replace(/\//g, '\\').split(/[/\\]/).filter(Boolean)[0] ?? destination.slice(0, 2) ?? 'C:';
          setLowDiskWarning({ freeBytes, requiredBytes, drive, effectiveOption });
          return;
        }
      }
      startRequestedRef.current = true;
      await doClone(effectiveOption);
    },
    [destination, repoMeta?.sizeKB, option, doClone, repoRef.url]
  );

  // No auto-start: user must choose folder and then click Start clone / Run this project.

  useEffect(() => {
    if (option !== 'full_setup' || !projectId || !setupPlan || pipelineStep !== 'analyze') return;
    setPipelineStep('prereq');
  }, [option, projectId, setupPlan, pipelineStep]);

  useEffect(() => {
    if (option !== 'full_setup' || !projectId || pipelineStep !== 'prereq') return;
    let cancelled = false;
    void (async () => {
      try {
        let plan = await window.devlauncher.setup.getPlan(projectId);
        if (cancelled) return;
        if (!plan) {
          if (!cancelled) {
            setDepsErrorMessage('Could not load setup plan after prerequisites.');
            setDepsRetryCount((c) => c + 1);
            setPipelineStep('deps_error');
          }
          return;
        }
        const autoPrereqs = plan.steps.filter(
          (s): s is PrerequisiteStep =>
            s.kind === 'prerequisite' &&
            s.status !== 'pass' &&
            Boolean(s.installCommand)
        );
        for (const pre of autoPrereqs) {
          await window.devlauncher.setup.runPrerequisiteInstall(projectId, pre.id);
          if (cancelled) return;
        }
        if (!cancelled) {
          plan = await window.devlauncher.setup.getPlan(projectId);
          if (cancelled) return;
          const resolved = plan;
          setSetupPlan(resolved ?? null);
          setPipelineStep('deps');
          if (resolved) void installProjectDependencies(resolved);
        }
      } catch {
        if (!cancelled) {
          try {
            const p = await window.devlauncher.setup.getPlan(projectId);
            if (cancelled) return;
            setSetupPlan(p ?? null);
            setPipelineStep('deps');
            if (p) void installProjectDependencies(p);
          } catch {
            if (!cancelled) setPipelineStep('deps');
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [option, projectId, pipelineStep, installProjectDependencies]);

  useEffect(() => {
    if (!projectId) return;
    const unsub = window.devlauncher.setup.onStepProgress(({ projectId: id, stepId, message, count, total }) => {
      if (id !== projectId) return;
      if (installingStepIdRef.current && stepId === installingStepIdRef.current) {
        setStepProgressMsg(message);
        if (count !== undefined) setStepProgressCount(count);
        if (total !== undefined) setStepProgressTotal(total === null ? null : total);
      }
    });
    return unsub;
  }, [projectId]);

  const handleEnvContinue = useCallback(async () => {
    setEnvStepBlocking(false);
    setPipelineStep('ready');
    setRunEnabled(true);
  }, []);

  const handleRun = useCallback(() => {
    if (!projectId) {
      showLaunchError(
        'Project ID is missing on this screen. Use “Back to dashboard”, open the project from the list, and run it from there.',
      );
      return;
    }
    onRunProject?.(projectId);
    onSelectProject(projectId);
    onClose();
  }, [projectId, onRunProject, onSelectProject, onClose]);

  const handleCancelClone = useCallback(() => {
    if (sessionId) void window.devlauncher.clone.cancel(sessionId);
  }, [sessionId]);

  const meta = repoMeta;
  const isPreview = option === 'preview';
  const isCloneOnly = option === 'clone_only';
  const isFullSetup = option === 'full_setup';
  const cloning = cloneProgress?.status === 'cloning' && !cloneResult;
  const cloneError = cloneResult && !cloneResult.success;
  const setupTriggered = cloneResult?.setupTriggered === true;
  const cancelled = cloneProgress?.status === 'cancelled';

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-auto bg-[rgb(var(--color-bg))]">
      {lowDiskWarning && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
          role="dialog"
          aria-labelledby="low-disk-title"
        >
          <div className="mx-4 max-w-md rounded-xl border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-surface))] p-5 shadow-xl">
            <h3 id="low-disk-title" className="text-[15px] font-semibold text-[rgb(var(--color-text))]">
              Low disk space
            </h3>
            <p className="mt-2 text-[13px] text-[rgb(var(--color-text-secondary))]">
              This repo is approximately {formatBytesMB(lowDiskWarning.requiredBytes)} and you have{' '}
              {formatBytesMB(lowDiskWarning.freeBytes)} free on {lowDiskWarning.drive}. The clone may fail or leave
              the folder incomplete.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLowDiskWarning(null)}
                className="rounded border border-[rgb(var(--color-border))] px-3 py-1.5 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const opt = lowDiskWarning.effectiveOption;
                  setLowDiskWarning(null);
                  startRequestedRef.current = true;
                  void doClone(opt);
                }}
                className="rounded bg-[rgb(var(--color-accent))] px-3 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
              >
                Continue anyway
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="p-6 space-y-6 max-w-3xl mx-auto">
        {/* Section 1: URL and repo info */}
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text-tertiary))]">
            <GitHubIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[18px] font-medium text-[rgb(var(--color-text))]">
              {repoRef.owner} / {repoRef.repo}
            </h1>
            {meta && (
              <>
                <p className="mt-0.5 text-[12px] text-[rgb(var(--color-text-secondary))] line-clamp-2">
                  {meta.description ?? 'No description'}
                </p>
                {(() => {
                  const plain = getPlainEnglishExplanation({
                    description: meta.description,
                    stack: preview?.detectedStack,
                    frameworks: preview?.detectedFrameworks,
                    topics: meta.topics,
                  });
                  return plain ? (
                    <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))]/60 bg-[rgb(var(--color-surface))] px-3 py-2">
                      <p className="text-[10px] font-semibold text-[rgb(var(--color-text-tertiary))] mb-0.5">
                        What is this?
                      </p>
                      <p className="text-[12px] text-[rgb(var(--color-text-secondary))] leading-snug">
                        {plain}
                      </p>
                    </div>
                  ) : null;
                })()}
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  <span>{meta.stars.toLocaleString()} ★</span>
                  {meta.primaryLanguage && <span>{meta.primaryLanguage}</span>}
                  {meta.languages.length > 1 && <span>{meta.languages.slice(0, 3).join(', ')}</span>}
                  {meta.sizeKB > 0 && <span>Repository: {formatRepoSize(meta.sizeKB)}</span>}
                  {meta.license && <span>{meta.license}</span>}
                  <span>{formatRelativeTime(meta.updatedAt)}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Re-clone dialog when repo already exists */}
        {existingRepo && !cloneResult && !cloning && (
          <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 p-4">
            <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">This repository is already cloned</p>
            <p className="mt-1 font-mono text-[11px] text-[rgb(var(--color-text-tertiary))] truncate" title={existingRepo.path}>
              Found at {existingRepo.path}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => { onSelectProject(existingRepo.projectId); onClose(); }}
                className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Open existing
              </button>
              <button
                type="button"
                onClick={async () => {
                  const r = await window.devlauncher.clone.pullLatest(existingRepo.projectId);
                  if (r.success) {
                    onSelectProject(existingRepo.projectId);
                    onClose();
                  }
                }}
                className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Pull latest
              </button>
              <button
                type="button"
                onClick={() => setExistingRepo(null)}
                className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90"
              >
                Clone fresh copy
              </button>
            </div>
          </div>
        )}

        {/* Section 2: Clone destination — always first; require folder selection before any setup pipeline or clone */}
        {!existingRepo && (
          <>
            {!destination ? (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-5">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))] mb-1">
                  Where should we save this project?
                </p>
                <p className="text-[12px] text-[rgb(var(--color-text-secondary))] mb-4">
                  Select a folder on your computer. We recommend a local drive like E:\Projects, not a cloud-synced folder.
                </p>
                <button
                  type="button"
                  onClick={handleChooseDestination}
                  className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2.5 text-[13px] font-medium text-white hover:opacity-90"
                >
                  Choose folder
                </button>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-[rgb(var(--color-text-secondary))]">Saving to</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[13px] px-3 py-2 rounded-lg bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] border border-[rgb(var(--color-border))] break-all" title={destination}>
                      {destination}
                    </span>
                    <button
                      type="button"
                      onClick={handleChangeDestination}
                      className={
                        isCloudSyncedPath(destination)
                          ? 'rounded-[var(--radius-md)] border border-[rgb(var(--color-danger))] bg-[rgb(var(--color-danger))]/15 px-3 py-1.5 text-[11px] font-medium text-[rgb(var(--color-danger))] hover:bg-[rgb(var(--color-danger))]/25'
                          : 'rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium hover:bg-white/5'
                      }
                    >
                      Change folder
                    </button>
                  </div>
                  {/-\d+$/.test(destination.replace(/[/\\]/g, '/').split('/').pop() ?? '') && (
                    <p className="text-[11px] text-[rgb(var(--color-warning))]">
                      A project with this name already exists. This clone will be saved as{' '}
                      <span className="font-mono font-medium">{destination.replace(/[/\\]/g, '/').split('/').pop() ?? destination}</span>.
                    </p>
                  )}
                </div>
                {isCloudSyncedPath(destination) && (
                  <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-danger))]/50 bg-[rgb(var(--color-danger))]/10 px-3 py-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                    Cannot clone into a cloud-synced folder. Git and OneDrive will conflict. Choose a local folder.
                  </div>
                )}
                {destination && !isCloudSyncedPath(destination) && /^[cC]:[\\/]/.test(destination.replace(/\//g, '\\')) && (
                  <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-3 py-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                    Cloning to the system drive (C:\) can be slow. Consider a local drive like E:\Projects for better performance.
                  </div>
                )}
                {destinationExists && (
                  <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-3 py-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                    This folder already exists. Cloning will create {destination.replace(/[/\\]/g, '/').split('/').pop() ?? 'repo'}-2.
                  </div>
                )}
                {lowDiskInline && (
                  <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-3 py-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                    Low disk space: need ~{formatBytesMB(lowDiskInline.requiredBytes)}, only {formatBytesMB(lowDiskInline.freeBytes)} free. Clone may fail or leave the folder incomplete.
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* Full setup intro: confidence + CTA — only after folder is chosen */}
        {isFullSetup && destination && !fullSetupIntroConfirmed && !existingRepo && !cloneResult && !cloning && (
          <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-6 space-y-5">
            {previewLoading && (
              <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">Loading setup preview…</p>
            )}
            {!previewLoading && previewError && (
              <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-3 py-2.5 text-[13px] text-[rgb(var(--color-text))]">
                {previewError}
              </div>
            )}
            {!previewLoading && (preview || previewError) && (
              <>
                {preview && (() => {
                  const {
                    confidencePercent,
                    outcomeStatement,
                    okCount,
                    warnCount,
                    thingsNeededLabel,
                    checklist,
                    readyInLabel,
                    estimatedTimeLabel,
                  } = getSetupConfidence(preview);
                  return (
                    <>
                      <p className="flex items-center gap-2 text-[14px] font-medium text-[rgb(var(--color-success))]">
                        <span className="h-2 w-2 rounded-full bg-[rgb(var(--color-success))]" aria-hidden />
                        {outcomeStatement}
                      </p>
                      <ul className="space-y-1.5">
                        {okCount > 0 && (
                          <li className="flex items-center gap-2 text-[12px] text-[rgb(var(--color-text-secondary))]">
                            <span className="text-[rgb(var(--color-success))]">✔</span>
                            Most setup is automatic
                          </li>
                        )}
                        {warnCount > 0 && thingsNeededLabel && (
                          <li className="flex items-center gap-2 text-[12px] text-[rgb(var(--color-text))]">
                            <span className="text-[rgb(var(--color-warning))]">⚠</span>
                            {warnCount === 1 ? `1 thing needed: ${checklist.find((c) => c.status === 'warn')?.label ?? thingsNeededLabel}` : thingsNeededLabel}
                          </li>
                        )}
                        <li className="flex items-center gap-2 text-[12px] text-[rgb(var(--color-text-secondary))]">
                          <span className="text-[rgb(var(--color-text-tertiary))]" aria-hidden>⏱</span>
                          {readyInLabel}
                        </li>
                      </ul>
                      <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">
                        {confidencePercent}% confidence · setup time {estimatedTimeLabel}
                      </p>
                    </>
                  );
                })()}
                <p className="text-[12px] text-[rgb(var(--color-text-secondary))]">
                  We will: clone the repo · install dependencies · configure environment · start the app
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setFullSetupIntroConfirmed(true)}
                    className="rounded-[var(--radius-md)] bg-[rgb(var(--color-success))] px-4 py-2.5 text-[13px] font-medium text-white hover:opacity-90"
                  >
                    {previewError ? 'Continue without preview' : 'Run this project'}
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5"
                  >
                    Back
                  </button>
                </div>
                <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  We set everything up and fix issues automatically.
                </p>
              </>
            )}
          </div>
        )}

        {/* Preview mode: setup preview card — after folder is chosen */}
        {isPreview && destination && (
          <>
            {previewLoading && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-6">
                <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">Loading setup preview…</p>
              </div>
            )}
            {!previewLoading && previewError && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-6">
                <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-danger))]/50 bg-[rgb(var(--color-danger))]/10 px-3 py-2.5 text-[13px] text-[rgb(var(--color-text))]">
                  {previewError}
                </div>
              </div>
            )}
            {!previewLoading && preview && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-6 space-y-4">
                <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Setup preview</h2>
                {(() => {
                  const {
                    confidencePercent,
                    outcomeStatement,
                    okCount,
                    warnCount,
                    thingsNeededLabel,
                    checklist,
                    readyInLabel,
                    estimatedTimeLabel,
                  } = getSetupConfidence(preview);
                  return (
                    <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-3 space-y-2">
                      <p className="flex items-center gap-2 text-[12px] font-medium text-[rgb(var(--color-success))]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[rgb(var(--color-success))]" aria-hidden />
                        {outcomeStatement}
                      </p>
                      <ul className="space-y-1">
                        {okCount > 0 && (
                          <li className="flex items-center gap-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                            <span className="text-[rgb(var(--color-success))]">✔</span>
                            Most setup is automatic
                          </li>
                        )}
                        {warnCount > 0 && thingsNeededLabel && (
                          <li className="flex items-center gap-2 text-[11px] text-[rgb(var(--color-text))]">
                            <span className="text-[rgb(var(--color-warning))]">⚠</span>
                            {warnCount === 1 ? `1 thing needed: ${checklist.find((c) => c.status === 'warn')?.label ?? thingsNeededLabel}` : thingsNeededLabel}
                          </li>
                        )}
                        <li className="flex items-center gap-2 text-[11px] text-[rgb(var(--color-text-secondary))]">
                          <span className="text-[rgb(var(--color-text-tertiary))]" aria-hidden>⏱</span>
                          {readyInLabel}
                        </li>
                      </ul>
                      <p className="text-[9px] text-[rgb(var(--color-text-tertiary))]">
                        {confidencePercent}% confidence · {estimatedTimeLabel}
                      </p>
                    </div>
                  );
                })()}
                {meta && meta.sizeKB > 0 && (
                  <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2">
                    <p className="text-[12px] text-[rgb(var(--color-text-secondary))]">
                      <span className="font-medium text-[rgb(var(--color-text))]">Repository size: {formatRepoSize(meta.sizeKB)}</span>
                      {' — you’ll download about '}{formatSize(meta.sizeKB * 1024)}.
                    </p>
                    {meta.sizeKB >= LARGE_REPO_SIZE_KB && (
                      <p className="mt-1 text-[11px] text-[rgb(var(--color-warning))]">
                        Large repo — clone may take several minutes or more. Use a local folder (e.g. E:\Projects) for best performance.
                      </p>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {preview.detectedStack.map((s) => (
                    <span
                      key={s}
                      className="rounded-md bg-[rgb(var(--color-primary))]/20 px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--color-primary))]"
                    >
                      {s}
                    </span>
                  ))}
                </div>
                <div>
                  <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1">Prerequisites</p>
                  <ul className="text-[11px] text-[rgb(var(--color-text-secondary))] space-y-0.5">
                    {preview.prerequisites.map((p) => (
                      <li key={p.name}>{p.name} {p.required ? '(required)' : '(optional)'}</li>
                    ))}
                  </ul>
                </div>
                {preview.envVarCount > 0 && (
                  <p className="text-[11px] text-[rgb(var(--color-text-secondary))]">
                    {preview.envVarCount} env variables{preview.hasEnvExample ? ', .env.example present' : ''}
                  </p>
                )}
                {preview.blockers.length > 0 && (
                  <div className="rounded-md bg-[rgb(var(--color-danger))]/10 border border-[rgb(var(--color-danger))]/30 px-3 py-2">
                    <p className="text-[11px] font-medium text-[rgb(var(--color-danger))]">Blockers</p>
                    <ul className="text-[11px] text-[rgb(var(--color-text-secondary))] mt-0.5 list-disc list-inside">
                      {preview.blockers.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {/* Clone action is in Section 2 (destination) — choose folder first, then "Clone and set up" */}
              </div>
            )}
          </>
        )}

        {/* Clone progress / result — only when destination is set */}
        {(isPreview || fullSetupIntroConfirmed || option !== 'full_setup') && destination && (
          <>
            {!cloneResult && !cloning && destination && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Ready to clone</p>
                {meta && meta.sizeKB > 0 && (
                  <p className="mt-1.5 text-[12px] text-[rgb(var(--color-text-secondary))]">
                    <span className="font-medium text-[rgb(var(--color-text))]">Repository size: {formatRepoSize(meta.sizeKB)}</span>
                    {' — '}
                    {formatSize(meta.sizeKB * 1024)} estimated download
                  </p>
                )}
                {meta && meta.sizeKB >= LARGE_REPO_SIZE_KB && (
                  <p className="mt-1.5 text-[11px] text-[rgb(var(--color-warning))]">
                    Large repo — cloning may take several minutes or longer. Consider a local folder (e.g. E:\Projects) for best performance.
                  </p>
                )}
                {preflight?.error && preflight.canProceed && (
                  <div className="mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-3 py-2 text-[11px] text-[rgb(var(--color-text-secondary))] whitespace-pre-wrap">
                    {preflight.error}
                  </div>
                )}
                {preflight && (
                  <div className="mt-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    Git: {preflight.gitInstalled ? (preflight.gitVersion ?? 'installed') : 'not installed'}
                  </div>
                )}
                {!meta?.sizeKB && <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">Size unavailable</p>}
                <button
                  type="button"
                  onClick={() => startClone(isPreview ? 'full_setup' : undefined)}
                  disabled={isCloudSyncedPath(destination) || preflightLoading}
                  className={`mt-3 rounded-[var(--radius-md)] px-4 py-2 text-[12px] font-medium text-white ${
                    isCloudSyncedPath(destination) || preflightLoading
                      ? 'opacity-50 cursor-not-allowed bg-[rgb(var(--color-border))]'
                      : 'bg-[rgb(var(--color-primary))] hover:opacity-90'
                  }`}
                >
                  {preflightLoading ? 'Checking requirements…' : isPreview ? 'Clone and set up' : 'Start clone'}
                </button>
              </div>
            )}

            {cloning && cloneProgress && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Cloning repository…</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  {cloneProgress.phase ?? `${cloneProgress.percent}%`}
                </p>
                {(cloneProgress.phase?.toLowerCase().includes('resolving') ?? false) && (
                  <p className="mt-1 text-[11px] text-[rgb(var(--color-text-secondary))]">
                    Resolving deltas can take 1–2 minutes for large repos. Still working…
                  </p>
                )}
                {destination && isCloudSyncedPath(destination) && (
                  <p className="mt-1.5 text-[11px] text-[rgb(var(--color-danger))]">
                    Cloning to a cloud-synced folder can cause the clone to hang. Cancel and choose a local folder (e.g. E:\Projects).
                  </p>
                )}
                <div className="mt-2 h-[3px] w-full rounded-full bg-[rgb(var(--color-border))] overflow-hidden">
                  {cloneProgress.percent === 0 ? (
                    <div className="h-full w-1/3 min-w-[40px] rounded-full bg-[rgb(var(--color-accent))] animate-pulse" />
                  ) : (
                    <div
                      className="h-full min-w-[2px] rounded-full bg-[rgb(var(--color-accent))] transition-all duration-300"
                      style={{ width: `${Math.max(0, Math.min(100, cloneProgress.percent))}%` }}
                    />
                  )}
                </div>
                <div className="mt-2 flex justify-between text-[10px] text-[rgb(var(--color-text-tertiary))]">
                  <span>{Math.round(cloneProgress.elapsedSeconds)}s elapsed</span>
                  {cloneProgress.receivedBytes > 0 && (
                    <span>{formatSize(cloneProgress.receivedBytes)} received</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleCancelClone}
                  className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                >
                  Cancel
                </button>
              </div>
            )}

            {cloned && isCloneOnly && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10 p-4">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Clone complete</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">Saved to {destination}</p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => projectId && onSelectProject(projectId)}
                    className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90"
                  >
                    Open project
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5"
                  >
                    Back to dashboard
                  </button>
                </div>
              </div>
            )}

            {cloned && isFullSetup && !setupTriggered && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10 p-4">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Clone complete</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">Saved to {destination}. No runnable project was detected, but the repo was added for viewing.</p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => projectId && onSelectProject(projectId)}
                    className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90"
                  >
                    Open project
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5"
                  >
                    Back to dashboard
                  </button>
                </div>
              </div>
            )}

            {cloneError && (
              <CloneErrorBlock
                rawError={cloneResult?.error}
                onRetry={() => { setCloneResult(null); void startClone(); }}
                onBack={onClose}
              />
            )}

            {cancelled && (
              <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Clone cancelled</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">Partial files have been cleaned up.</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => setCloneProgress(null)} className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5">
                    Try again
                  </button>
                  <button type="button" onClick={onClose} className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium hover:bg-white/5">
                    Back to dashboard
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Full setup: pipeline after clone */}
        {isFullSetup && cloned && setupPlan && (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Setup pipeline</h2>
              {pipelineStartedAtRef.current != null && (
                <span className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  Setup started {pipelineElapsedSeconds}s ago
                </span>
              )}
            </div>
            {pipelineStep && (
              <>
                <PipelineStepRow
                  title="Analyze project"
                  status={pipelineStep !== 'analyze' ? 'done' : 'active'}
                  detail={setupPlan ? `${setupPlan.steps.filter((s) => s.kind === 'dependency').length} dependency steps, ${setupPlan.steps.filter((s) => s.kind === 'prerequisite').length} prerequisites` : ''}
                />
                <PipelineStepRow
                  title="Check prerequisites"
                  status={pipelineStep === 'prereq' ? 'active' : pipelineStep !== 'analyze' ? 'done' : 'pending'}
                  detail={formatPrereqDetail(setupPlan?.steps.filter((s) => s.kind === 'prerequisite') as PrerequisiteStep[] ?? [])}
                />
                {pipelineStep === 'deps_error' ? (() => {
                  const failedDep = depsFailedStepId
                    ? (setupPlan?.steps.find((s) => s.id === depsFailedStepId) as DependencyStep | undefined)
                    : undefined;
                  const depStep =
                    failedDep ?? (setupPlan?.steps.find((s) => s.kind === 'dependency') as DependencyStep | undefined);
                  const guidanceSource =
                    depsErrorRawForGuidance.trim() ||
                    depsErrorMessage.split(/\n\nWhat to do:/)[0]?.trim() ||
                    depsErrorMessage;
                  const guidance = getInstallErrorGuidance(
                    guidanceSource,
                    depStep?.packageManager,
                    destination,
                    depsRetryCount,
                    depStep?.installCommand,
                  );
                  const showDotnetSetupHelp =
                    Boolean(setupPlan) &&
                    (failedDep?.packageManager === 'dotnet' || failedDep?.id === 'dep_dotnet');
                  const showRustCargoHelp = depsErrorCode === 'rust_cargo_missing';
                  const dotnetInstruction = showDotnetSetupHelp ? getPrerequisiteInstruction('prereq_dotnet') : null;
                  const dotnetPrereqStep =
                    showDotnetSetupHelp && setupPlan
                      ? (setupPlan.steps.find(
                          (s): s is PrerequisiteStep => s.kind === 'prerequisite' && s.id === 'prereq_dotnet',
                        ) ?? ({
                          id: 'prereq_dotnet',
                          kind: 'prerequisite' as const,
                          title: '.NET SDK',
                          status: 'fail' as const,
                          actionType: 'guide' as const,
                        } satisfies PrerequisiteStep))
                      : null;
                  return (
                    <div className="rounded-md border border-[rgb(var(--color-danger))]/40 bg-[rgb(var(--color-danger))]/5 px-3 py-2.5">
                      <div className="flex items-start gap-3">
                        <span className="shrink-0 mt-0.5 text-[rgb(var(--color-danger))]">✕</span>
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">
                              {showRustCargoHelp
                                ? 'Install blocked — Rust / cargo not found'
                                : showDotnetSetupHelp
                                  ? '.NET dependencies (NuGet restore)'
                                  : 'Install dependencies'}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                void (async () => {
                                  if (!projectId) return;
                                  setStepProgressMsg('');
                                  setDepsErrorMessage('');
                                  setDepsErrorRawForGuidance('');
                                  setDepsErrorCode(null);
                                  setDepsFailedStepId(null);
                                  setInstallingStepId(null);
                                  depsInstallInFlightRef.current = false;
                                  setPipelineStep('deps');
                                  await window.devlauncher.setup.recheckPrerequisites(projectId);
                                  const plan = await window.devlauncher.setup.getPlan(projectId);
                                  if (!plan) {
                                    setDepsErrorMessage(
                                      'Could not reload the setup plan. Close this screen, open the project from the sidebar, and run setup from there.'
                                    );
                                    setDepsRetryCount((c) => c + 1);
                                    setPipelineStep('deps_error');
                                    return;
                                  }
                                  setSetupPlan(plan);
                                  await installProjectDependencies(plan);
                                })();
                              }}
                              className="shrink-0 text-[10px] font-medium text-[rgb(var(--color-accent))] hover:underline"
                            >
                              Retry
                            </button>
                          </div>
                          <p className="text-[12px] font-medium text-[rgb(var(--color-danger))]">
                            {guidance.headline}
                          </p>
                          {guidance.detail && guidance.detail.length <= 280 && (
                            <p className="text-[11px] text-[rgb(var(--color-text-secondary))]">
                              {guidance.detail}
                            </p>
                          )}
                          {guidance.detail && guidance.detail.length > 280 && (
                            <details>
                              <summary className="cursor-pointer text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                                Show technical details
                              </summary>
                              <p className="mt-1 max-h-52 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-[rgb(var(--color-text-secondary))]">
                                {guidance.detail}
                              </p>
                            </details>
                          )}
                          {showDotnetSetupHelp && dotnetInstruction && dotnetPrereqStep && setupPlan && (
                            <div className="pt-1">
                              <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-[rgb(var(--color-text-tertiary))]">
                                Setup help (same as project settings)
                              </p>
                              <PrerequisiteInstructionPanel
                                step={dotnetPrereqStep}
                                instruction={dotnetInstruction}
                                plan={setupPlan}
                                rechecking={cloneDotnetRechecking}
                                recheckError={cloneDotnetRecheckError}
                                onRecheck={() => void handleCloneDotnetRecheck()}
                                onOpenUrl={(url) => void window.devlauncher.launch.openUrl(url)}
                              />
                            </div>
                          )}
                          {showRustCargoHelp && <RustCargoMissingActions />}
                          {guidance.showManual && (
                            <div className="space-y-2 pt-1">
                              <div className="flex items-center gap-2">
                                <code className="flex-1 rounded bg-black/30 px-2.5 py-1.5 text-[11px] font-mono text-[rgb(var(--color-text-secondary))] select-all break-all">
                                  {guidance.manualCommand}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => navigator.clipboard.writeText(guidance.manualCommand)}
                                  className="shrink-0 rounded border border-[rgb(var(--color-border))] px-2 py-1 text-[10px] font-medium text-[rgb(var(--color-text-tertiary))] hover:bg-white/5"
                                  title="Copy command"
                                >
                                  Copy
                                </button>
                              </div>
                              <button
                                type="button"
                                onClick={() => window.devlauncher.launch.openInTerminal(destination)}
                                className="text-[11px] font-medium text-[rgb(var(--color-accent))] hover:underline"
                              >
                                Open project folder in terminal →
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })() : (
                  <PipelineStepRow
                    title="Install dependencies"
                    status={installingStepId ? 'active' : pipelineStep === 'env' || pipelineStep === 'ready' ? 'done' : pipelineStep === 'deps' ? 'active' : 'pending'}
                    detail={
                      installingStepId
                        ? stepProgressMsg || (setupPlan ? `${setupPlan.steps.filter((s) => s.kind === 'dependency').reduce((sum, s) => sum + ((s as DependencyStep).packageCount ?? 0), 0)} packages…` : 'Installing…')
                        : stepProgressMsg || (setupPlan ? `${setupPlan.steps.filter((s) => s.kind === 'dependency').reduce((sum, s) => sum + ((s as DependencyStep).packageCount ?? 0), 0)} packages to install` : '')
                    }
                    detailSub={
                      installingStepId && stepProgressCount != null && stepProgressTotal != null
                        ? `${stepProgressCount}/${stepProgressTotal} packages · ${installElapsedSeconds}s elapsed`
                        : undefined
                    }
                    progressCount={stepProgressCount ?? undefined}
                    progressTotal={stepProgressTotal ?? undefined}
                    detailLive={Boolean(installingStepId)}
                    showProgressBar={Boolean(installingStepId)}
                    onCancel={
                      projectId && installingStepId === 'dep_node'
                        ? () => {
                            void window.devlauncher.setup.cancelStep(projectId, 'dep_node');
                            setInstallingStepId(null);
                            setStepProgressMsg('');
                            setStepProgressCount(null);
                            setStepProgressTotal(null);
                          }
                        : undefined
                    }
                  />
                )}
                <PipelineStepRow
                  title="Configure environment"
                  status={envStepBlocking ? 'active' : pipelineStep === 'ready' ? 'done' : 'pending'}
                  detail={
                    pipelineStep === 'ready'
                      ? 'Variables set'
                      : envStepBlocking
                        ? 'Add API keys to continue'
                        : 'Waiting for dependencies…'
                  }
                />
                <PipelineStepRow
                  title="Ready to launch"
                  status={pipelineStep === 'ready' ? 'done' : 'pending'}
                  detail={runEnabled ? 'All set' : 'Will start after setup completes'}
                />
              </>
            )}
            {envStepBlocking && projectId && (
              <EnvBlockingPanel projectId={projectId} setupPlan={setupPlan} onContinue={handleEnvContinue} />
            )}
            <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">
                  {runEnabled ? 'Ready to launch' : 'Setting up…'}
                </p>
                <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  {runEnabled ? 'Click Run to start the project' : 'Complete the steps above'}
                </p>
              </div>
              <button
                type="button"
                disabled={!runEnabled}
                onClick={handleRun}
                className={`shrink-0 rounded-[var(--radius-md)] px-4 py-2 text-[13px] font-medium min-w-[120px] ${
                  runEnabled
                    ? 'bg-[rgb(var(--color-success))] text-white hover:opacity-90 cursor-pointer'
                    : 'bg-[rgb(var(--color-border))]/60 text-[rgb(var(--color-text-tertiary))] cursor-not-allowed'
                }`}
              >
                {runEnabled ? 'Run this project' : 'Setting up…'}
              </button>
            </div>
          </div>
        )}

        {/* Back / close */}
        <div>
          <button
            type="button"
            onClick={onClose}
            className="text-[12px] font-medium text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
          >
            ← Back to dashboard
          </button>
        </div>
      </div>
    </div>
  );
}

function PipelineStepRow({
  title,
  status,
  detail,
  detailSub,
  progressCount,
  progressTotal,
  detailLive = false,
  showProgressBar = false,
  onCancel,
  onRetry,
}: {
  title: string;
  status: 'pending' | 'active' | 'done' | 'error';
  detail: string;
  detailSub?: string;
  progressCount?: number;
  progressTotal?: number;
  detailLive?: boolean;
  showProgressBar?: boolean;
  onCancel?: () => void;
  onRetry?: () => void;
}) {
  const hasDeterminate = progressCount != null && progressTotal != null && progressTotal > 0;
  const progressPercent = hasDeterminate ? Math.min(100, (progressCount / progressTotal) * 100) : 0;
  return (
    <div className="flex items-start gap-3 rounded-md border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-3 py-2.5">
      <div className="shrink-0 mt-0.5">
        {status === 'done' && <CheckIcon />}
        {status === 'active' && <SpinnerIcon />}
        {status === 'error' && <span className="text-[rgb(var(--color-danger))]">✕</span>}
        {status === 'pending' && <PendingIcon />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">{title}</p>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="shrink-0 text-[10px] font-medium text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-danger))] hover:underline"
            >
              Cancel
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 text-[10px] font-medium text-[rgb(var(--color-accent))] hover:underline"
            >
              Retry
            </button>
          )}
        </div>
        {detail && (
          <p className={`text-[12px] text-[rgb(var(--color-text-secondary))] mt-0.5 ${detailLive ? 'break-words' : 'truncate'}`}>
            {detail}
          </p>
        )}
        {detailSub && (
          <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] mt-0.5">
            {detailSub}
          </p>
        )}
        {showProgressBar && status === 'active' && (
          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/10">
            {hasDeterminate ? (
              <div
                className="h-full rounded-full bg-[rgb(var(--color-accent))] transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            ) : (
              <div className="h-full w-1/3 rounded-full bg-[rgb(var(--color-accent))] animate-pulse" style={{ animationDuration: '1.2s' }} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function EnvBlockingPanel({
  projectId,
  setupPlan,
  onContinue,
}: {
  projectId: string;
  setupPlan: SetupPlan;
  onContinue: () => void;
}) {
  const envStep = setupPlan.steps.find((s) => s.kind === 'env') as EnvConfigStep | undefined;
  const [values, setValues] = useState<Record<string, string>>({});
  if (!envStep) return null;
  const missing = envStep.variables.filter((v) => v.status === 'missing' || !v.value.trim());
  const handleSave = async () => {
    for (const [key, val] of Object.entries(values)) {
      if (val.trim()) await window.devlauncher.setup.updateEnvVar(projectId, key, val.trim());
    }
    onContinue();
  };
  return (
    <div className="rounded-lg border border-[rgb(var(--color-warning))]/40 bg-[rgb(var(--color-warning))]/5 p-4">
      <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Add API keys to continue</p>
      <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">Set required environment variables.</p>
      <div className="mt-3 space-y-2">
        {missing.slice(0, 5).map((v) => (
          <div key={v.key} className="flex items-center gap-2">
            <label className="w-28 shrink-0 text-[11px] font-mono text-[rgb(var(--color-text-secondary))]">{v.key}</label>
            <input
              type="password"
              value={values[v.key] ?? ''}
              onChange={(e) => setValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
              placeholder={v.comment ?? 'value'}
              className="flex-1 min-w-0 rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2 py-1.5 text-[11px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))]"
            />
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={handleSave}
        className="mt-3 rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90"
      >
        Continue
      </button>
    </div>
  );
}
