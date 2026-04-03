import { useState, useEffect, useCallback } from 'react';
import type {
  SetupPlan,
  PrerequisiteStep,
  DependencyStep,
  EnvConfigStep,
  BlockerStep,
  SetupChecklistItem,
  EnvVarInfo,
  ServiceRequirement,
} from '@devlauncher/shared';
import { getLaunchBlockedReason } from '@devlauncher/shared';
import { getPrerequisiteInstruction } from '@devlauncher/shared/data/prerequisite-instructions';

interface SetupPanelProps {
  projectId: string;
  projectPath: string;
  onRecheck: () => void;
  onRunClick: () => void;
}

function StatusIcon({ status }: { status: string }) {
  if (status === 'pass') {
    return (
      <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-success))]" aria-hidden>
        <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-danger))]" aria-hidden>
        <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-warning))]" aria-hidden>
        <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 0 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
      </span>
    );
  }
  return (
    <span className="flex h-5 w-5 items-center justify-center text-[rgb(var(--color-text-tertiary))]" aria-hidden>
      <span className="h-2 w-2 rounded-full bg-current" />
    </span>
  );
}

const CATEGORY_LABELS: Record<string, string> = {
  ai: 'AI / ML',
  payment: 'Payment',
  database: 'Database',
  email: 'Email',
  auth: 'Auth',
  storage: 'Storage',
  monitoring: 'Monitoring',
  messaging: 'Messaging',
  search: 'Search',
  other: 'Other',
};

function isPrerequisite(s: SetupChecklistItem): s is PrerequisiteStep {
  return s.kind === 'prerequisite';
}

function isEnvVarConfigured(envStep: EnvConfigStep | undefined, envVarName: string): boolean {
  if (!envStep) return false;
  const v = envStep.variables.find((x) => x.key === envVarName);
  return !!v && v.value !== '' && v.status !== 'missing';
}

function ServicesList({
  services,
  envStep,
}: {
  services: ServiceRequirement[];
  envStep: EnvConfigStep | undefined;
}) {
  const free = services.filter((s) => s.costTier === 'free');
  const freeTier = services.filter((s) => s.costTier === 'free_tier');
  const paid = services.filter((s) => s.costTier === 'paid');
  const [freeCollapsed, setFreeCollapsed] = useState(true);

  const renderRow = (s: ServiceRequirement) => {
    const configured = isEnvVarConfigured(envStep, s.envVarName);
    return (
      <div
        key={s.id}
        className="flex items-start justify-between gap-3 py-2 border-b border-[rgb(var(--color-border))]/50 last:border-0"
      >
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">{s.name}</p>
          <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">{CATEGORY_LABELS[s.category] ?? s.category}</p>
        </div>
        <div className="shrink-0 text-right">
          {s.costTier === 'free' && <span className="text-[11px] text-[rgb(var(--color-success))]">Free</span>}
          {s.costTier === 'free_tier' && (
            <span className="text-[11px] text-[#f59e0b]">{s.freeTierDescription ?? 'Free tier'}</span>
          )}
          {s.costTier === 'paid' && (
            <span className="text-[11px] text-[rgb(var(--color-danger))]">{s.estimatedMonthlyCost ?? 'Paid'}</span>
          )}
          <div className="mt-0.5 font-mono text-[10px] text-[rgb(var(--color-text-tertiary))]">{s.envVarName}</div>
          {configured ? (
            <span className="inline-block mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]">
              Configured
            </span>
          ) : (
            <span className="inline-block mt-0.5 text-[10px] font-medium text-[#f59e0b]">Needs API key</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-2">
      {free.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setFreeCollapsed(!freeCollapsed)}
            className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
          >
            {freeCollapsed ? '▼' : '▲'} Free services ({free.length})
          </button>
          {!freeCollapsed && free.map(renderRow)}
        </div>
      )}
      {freeTier.map(renderRow)}
      {paid.map((s) => (
        <div key={s.id}>
          {renderRow(s)}
          <p className="mt-0.5 text-[10px] text-[rgb(var(--color-danger))]/80">
            This service requires a paid subscription. The project may not fully work without it.
          </p>
        </div>
      ))}
    </div>
  );
}
function isDependency(s: SetupChecklistItem): s is DependencyStep {
  return s.kind === 'dependency';
}
function isEnvStep(s: SetupChecklistItem): s is EnvConfigStep {
  return s.kind === 'env';
}
function isBlocker(s: SetupChecklistItem): s is BlockerStep {
  return s.kind === 'blocker';
}

/** Resolve whyTemplate with placeholders from plan (e.g. {N} = package count). */
function resolveWhyTemplate(
  template: string,
  stepId: string,
  plan: SetupPlan
): string {
  const depNode = plan.steps.find((s) => s.kind === 'dependency' && s.id === 'dep_node') as DependencyStep | undefined;
  const depPython = plan.steps.find((s) => s.kind === 'dependency' && s.id === 'dep_python') as DependencyStep | undefined;
  let out = template;
  out = out.replace(/\{N\}/g, String(stepId === 'prereq_node' ? depNode?.packageCount ?? '' : depPython?.packageCount ?? ''));
  out = out.replace(/\{manifest\}/g, plan.steps.some((s) => s.kind === 'dependency' && s.id === 'dep_python') ? 'requirements.txt' : 'pyproject.toml');
  return out;
}

interface PrerequisiteInstructionPanelProps {
  step: PrerequisiteStep;
  instruction: import('@devlauncher/shared').PrerequisiteInstruction;
  plan: SetupPlan;
  rechecking: boolean;
  recheckError: string | null;
  onRecheck: () => void;
  onOpenUrl: (url: string) => void;
}

function PrerequisiteInstructionPanel({
  step,
  instruction,
  plan,
  rechecking,
  recheckError,
  onRecheck,
  onOpenUrl,
}: PrerequisiteInstructionPanelProps) {
  const whyText = resolveWhyTemplate(instruction.whyTemplate, step.id, plan);
  const handleCopy = () => {
    navigator.clipboard.writeText(instruction.verifyCommand);
  };
  return (
    <div
      className="mt-1.5 ml-7 rounded-lg border border-white/[0.07] bg-[#1a1b23] p-3.5 pl-4 transition-[height] duration-200 ease-out"
      style={{ marginTop: 6 }}
    >
      <div className="space-y-3">
        <div>
          <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">{instruction.description}</p>
          <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">{whyText}</p>
        </div>
        {instruction.downloadUrl && (
          <div>
            <p className="text-[11px] text-[rgb(var(--color-text))]">
              Download {instruction.title} for Windows
            </p>
            <button
              type="button"
              onClick={() => onOpenUrl(instruction.downloadUrl)}
              className="mt-1 rounded border border-[rgb(var(--color-accent))] bg-transparent px-2.5 py-1 text-[10px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/10"
            >
              Download
            </button>
            <p className="mt-1 font-mono text-[10px] text-[rgb(var(--color-text-tertiary))] break-all">
              {instruction.downloadUrl}
            </p>
            {instruction.downloadNote && (
              <p className="mt-0.5 text-[10px] text-[rgb(var(--color-text-tertiary))]">{instruction.downloadNote}</p>
            )}
          </div>
        )}
        <div>
          <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">After installing, verify with:</p>
          <div className="mt-1 flex items-center gap-2 rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2.5 py-2">
            <code className="flex-1 font-mono text-[11px] text-[rgb(var(--color-text))]">
              {instruction.verifyCommand}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              className="shrink-0 rounded border border-[rgb(var(--color-border))] px-2 py-1 text-[10px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
            >
              Copy
            </button>
          </div>
        </div>
        {instruction.extraNotes?.map((note, i) => (
          <p key={i} className="text-[10px] text-[rgb(var(--color-text-tertiary))]">
            {note}
          </p>
        ))}
        <div>
          <button
            type="button"
            disabled={rechecking}
            onClick={onRecheck}
            className="rounded border border-[rgb(var(--color-accent))] bg-transparent px-3.5 py-1.5 text-[11px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/10 disabled:opacity-50"
          >
            {rechecking ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                Checking…
              </span>
            ) : (
              'Re-check'
            )}
          </button>
          {recheckError && (
            <p className="mt-1 text-[11px] text-[rgb(var(--color-danger))]">
              Still not detected. Make sure {instruction.title} is installed and restart your terminal.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function SetupPanel({ projectId, projectPath, onRecheck, onRunClick }: SetupPanelProps) {
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [installingStepId, setInstallingStepId] = useState<string | null>(null);
  const [installingPrereqId, setInstallingPrereqId] = useState<string | null>(null);
  const [stepProgress, setStepProgress] = useState<Record<string, string>>({});
  const [stepProgressCount, setStepProgressCount] = useState<Record<string, number>>({});
  const [stepProgressTotal, setStepProgressTotal] = useState<Record<string, number>>({});
  const [expandedPrereqId, setExpandedPrereqId] = useState<string | null>(null);
  const [recheckingPrereqId, setRecheckingPrereqId] = useState<string | null>(null);
  const [recheckError, setRecheckError] = useState<string | null>(null);

  const loadPlan = useCallback(async () => {
    const p = await window.devlauncher.setup.getPlan(projectId);
    setPlan(p);
    return p;
  }, [projectId]);

  useEffect(() => {
    loadPlan();
  }, [loadPlan]);

  useEffect(() => {
    const unsub = window.devlauncher.setup.onStepProgress(({ projectId: id, stepId, message, count, total }) => {
      if (id !== projectId) return;
      setStepProgress((prev) => ({ ...prev, [stepId]: message }));
      if (count !== undefined) setStepProgressCount((prev) => ({ ...prev, [stepId]: count }));
      if (total !== undefined) setStepProgressTotal((prev) => ({ ...prev, [stepId]: total }));
    });
    return unsub;
  }, [projectId]);

  const handleInstallStep = async (stepId: string) => {
    setInstallingStepId(stepId);
    setStepProgress((prev) => ({ ...prev, [stepId]: 'Installing…' }));
    setStepProgressCount((prev) => {
      const next = { ...prev };
      delete next[stepId];
      return next;
    });
    setStepProgressTotal((prev) => {
      const next = { ...prev };
      delete next[stepId];
      return next;
    });
    try {
      const result = await window.devlauncher.setup.runAutomatedStep(projectId, stepId);
      await loadPlan();
      if (result.success) {
        setStepProgress((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
        setStepProgressCount((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
        setStepProgressTotal((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
        window.dispatchEvent(new CustomEvent('setup-updated'));
      } else {
        setStepProgress((prev) => ({ ...prev, [stepId]: result.errorMessage ?? 'Failed' }));
      }
    } finally {
      setInstallingStepId(null);
    }
  };

  const handleInstallPrereq = useCallback(
    async (stepId: string) => {
      setInstallingPrereqId(stepId);
      setStepProgress((prev) => ({ ...prev, [stepId]: 'Installing…' }));
      try {
        const result = await window.devlauncher.setup.runPrerequisiteInstall(projectId, stepId);
        await loadPlan();
        window.dispatchEvent(new CustomEvent('setup-updated'));
        onRecheck();
        if (result.success) {
          setStepProgress((prev) => {
            const next = { ...prev };
            delete next[stepId];
            return next;
          });
        } else {
          setStepProgress((prev) => ({ ...prev, [stepId]: result.errorMessage ?? 'Failed' }));
        }
      } finally {
        setInstallingPrereqId(null);
      }
    },
    [projectId, loadPlan, onRecheck]
  );

  const handleRecheck = async () => {
    const p = await window.devlauncher.setup.recheckPrerequisites(projectId);
    setPlan(p ?? null);
    onRecheck();
  };

  const handleRecheckPrereq = useCallback(
    async (stepId: string) => {
      setRecheckingPrereqId(stepId);
      setRecheckError(null);
      try {
        const p = await window.devlauncher.setup.recheckPrerequisites(projectId);
        setPlan(p ?? null);
        onRecheck();
        window.dispatchEvent(new CustomEvent('setup-updated'));
        const step = p?.steps.find((s) => s.id === stepId);
        if (step?.status === 'pass') setExpandedPrereqId(null);
        else if (step?.status === 'fail' || step?.status === 'warning') {
          const instr = getPrerequisiteInstruction(stepId);
          setRecheckError(`Still not detected. Make sure ${instr?.title ?? 'it'} is installed and restart your terminal.`);
        }
      } catch {
        setRecheckError('Re-check failed. Try again.');
      } finally {
        setRecheckingPrereqId(null);
      }
    },
    [projectId, onRecheck]
  );

  useEffect(() => {
    if (recheckError) {
      const t = setTimeout(() => setRecheckError(null), 5000);
      return () => clearTimeout(t);
    }
  }, [recheckError]);

  const blockers = plan?.steps.filter(isBlocker) ?? [];
  const hasBlockers = blockers.length > 0;
  const nonBlockerSteps = plan?.steps.filter((s) => s.kind !== 'blocker') ?? [];
  const requiredFailing = nonBlockerSteps.filter(
    (s) => (s.status === 'fail' || s.status === 'pending') && (s.kind !== 'prerequisite' || !('optionalNote' in s && s.optionalNote))
  ).length;
  const allRequiredPass = !plan || getLaunchBlockedReason(plan) === null;

  if (!plan) {
    return (
      <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-6 text-center">
        <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">Analyzing setup…</p>
      </div>
    );
  }

  const prereqs = plan.steps.filter(isPrerequisite);
  const deps = plan.steps.filter(isDependency);
  const envStep = plan.steps.find(isEnvStep);

  return (
    <div className="space-y-4">
      {/* Setup banner */}
      <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/40 bg-[rgb(var(--color-warning))]/10 px-4 py-3 flex items-center justify-between gap-3">
        <p className="text-[13px] text-[rgb(var(--color-text))]">
          This project needs setup before it can run. runmyrepo read the README and detected{' '}
          <strong>{plan.totalSteps}</strong> setup steps. <strong>{plan.automatableCount}</strong> can be automated.
        </p>
      </div>

      {/* Services and costs */}
      {plan.serviceRequirements && plan.serviceRequirements.length > 0 && (
        <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
          <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-2">
            Services and costs
          </h3>
          {plan.costSummary && (
            <div
              className={`mb-3 rounded px-2 py-1.5 text-[12px] font-medium ${
                plan.costSummary.tier === 'free'
                  ? 'bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]'
                  : plan.costSummary.tier === 'free_tier'
                    ? 'bg-[#f59e0b]/20 text-[#f59e0b]'
                    : 'bg-[rgb(var(--color-danger))]/20 text-[rgb(var(--color-danger))]'
              }`}
            >
              {plan.costSummary.tier === 'free' && 'All services are free to run'}
              {plan.costSummary.tier === 'free_tier' &&
                `${plan.costSummary.freeTierCount} service${plan.costSummary.freeTierCount !== 1 ? 's' : ''} have free tiers available`}
              {plan.costSummary.tier === 'paid' &&
                `${plan.costSummary.paidCount} paid service${plan.costSummary.paidCount !== 1 ? 's' : ''} required — check costs below`}
            </div>
          )}
          <ServicesList
            services={plan.serviceRequirements}
            envStep={plan.steps.find((s) => s.kind === 'env') as EnvConfigStep | undefined}
          />
        </section>
      )}

      {/* System prerequisites */}
      <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
        <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-3">
          System prerequisites
        </h3>
        <ul className="space-y-2.5">
          {prereqs.map((s) => {
            const expanded = expandedPrereqId === s.id;
            const instruction = getPrerequisiteInstruction(s.id);
            const canAutoInstall = 'installCommand' in s && s.installCommand && s.status !== 'pass';
            const isInstallingPrereq = installingPrereqId === s.id;
            const progressMsg = stepProgress[s.id];
            const prereqDetail =
              s.status === 'pass'
                ? s.description || (s.installedVersion ? `${s.installedVersion}` : s.optionalNote ?? '')
                : progressMsg ||
                  s.description ||
                  (s.installedVersion ? `${s.installedVersion}` : s.optionalNote ?? (s.status === 'fail' ? 'Not found on this system' : ''));
            return (
              <li key={s.id} className="min-w-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    {isInstallingPrereq ? (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[rgb(var(--color-accent))]">
                        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      </span>
                    ) : (
                      <span className="shrink-0 pt-0.5">
                        <StatusIcon status={s.status} />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-[rgb(var(--color-text))]">{s.title}</div>
                      {prereqDetail ? (
                        <p className="mt-0.5 max-w-full text-[10px] leading-snug text-[rgb(var(--color-text-tertiary))] [overflow-wrap:anywhere] break-words">
                          {prereqDetail}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {s.status === 'pass' ? (
                    <span className="shrink-0 rounded px-2 py-1 text-[11px] font-medium bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]">
                      Installed
                    </span>
                  ) : (
                    <div className="shrink-0 flex items-center gap-1.5">
                      {canAutoInstall && (
                        <button
                          type="button"
                          disabled={isInstallingPrereq}
                          onClick={() => handleInstallPrereq(s.id)}
                          className="rounded bg-[rgb(var(--color-accent))] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                        >
                          {isInstallingPrereq ? 'Installing…' : 'Install automatically'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedPrereqId(expanded ? null : s.id)}
                        className="rounded border border-[rgb(var(--color-accent))] bg-transparent px-2.5 py-1 text-[11px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/10"
                      >
                        {expanded ? 'Hide instructions' : 'View instructions'}
                      </button>
                    </div>
                  )}
                </div>
                {expanded && instruction && (
                  <PrerequisiteInstructionPanel
                    step={s}
                    instruction={instruction}
                    plan={plan}
                    rechecking={recheckingPrereqId === s.id}
                    recheckError={recheckError}
                    onRecheck={() => handleRecheckPrereq(s.id)}
                    onOpenUrl={(url) => window.devlauncher.launch.openUrl(url)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Project dependencies */}
      <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
        <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-3">
          Project dependencies
        </h3>
        <ul className="space-y-2.5">
          {deps.map((s) => {
            const isInstalling = installingStepId === s.id;
            const progressMsg = stepProgress[s.id];
            const progressCount = stepProgressCount[s.id];
            const progressTotal = stepProgressTotal[s.id];
            const isWaiting = s.status === 'waiting';
            const hasDeterminate = isInstalling && progressCount != null && progressTotal != null && progressTotal > 0;
            const progressPercent = hasDeterminate ? Math.min(100, (progressCount / progressTotal) * 100) : 0;
            return (
              <li key={s.id} className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {isInstalling ? (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[rgb(var(--color-accent))]">
                      <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    </span>
                  ) : (
                    <StatusIcon status={s.status} />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="text-[12px] font-medium text-[rgb(var(--color-text))]">{s.label}</span>
                    {(() => {
                      const desc =
                        s.status === 'pass'
                          ? s.description &&
                            !s.description.includes('not recognized') &&
                            !s.description.includes('error') &&
                            !s.description.includes('failed')
                            ? s.description
                            : s.packageCount
                              ? `${s.packageCount} packages installed`
                              : `Installed via ${s.packageManager ?? 'npm'}`
                          : progressMsg
                            ? (progressMsg.match(/^\d+ packages/) ? progressMsg : `Installing ${progressMsg}…`)
                            : s.description;
                      return desc ? (
                        <p className="text-[12px] text-[rgb(var(--color-text-secondary))] mt-0.5">{desc}</p>
                      ) : null;
                    })()}
                    {hasDeterminate && (
                      <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] mt-0.5">
                        {progressCount}/{progressTotal} packages
                      </p>
                    )}
                    {isInstalling && (hasDeterminate || progressMsg) && (
                      <div className="mt-1.5 h-1 w-full max-w-[200px] overflow-hidden rounded-full bg-white/10">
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
                {s.status === 'pass' ? (
                  <span className="shrink-0 rounded px-2 py-1 text-[11px] font-medium bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]">
                    Installed
                  </span>
                ) : isWaiting ? (
                  <span className="shrink-0 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    Waiting
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={isInstalling}
                    onClick={() => handleInstallStep(s.id)}
                    className="shrink-0 rounded bg-[rgb(var(--color-accent))] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {isInstalling ? 'Installing…' : 'Install now'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Environment configuration */}
      {envStep && (
        <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
          <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-2">
            .env file detected from {envStep.sourceFile}
          </h3>
          <ul className="space-y-2">
            {envStep.variables.map((v) => (
              <EnvVarRow key={v.key} projectId={projectId} varInfo={v} onSaved={loadPlan} />
            ))}
          </ul>
        </section>
      )}

      {/* Blockers: warnings only (May be needed), below setup steps */}
      {blockers.length > 0 && (
        <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/40 bg-[rgb(var(--color-warning))]/10 px-4 py-3">
          <h3 className="text-[11px] font-medium text-[#b45309] mb-3">
            May be needed
          </h3>
          <ul className="space-y-2.5">
            {blockers.map((s) => (
              <li key={s.id} className="rounded-lg border border-[rgb(var(--color-warning))]/20 bg-[rgb(var(--color-warning))]/5 p-3">
                <div className="flex items-start gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[#b45309]" aria-hidden>
                    <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 0 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">{s.title}</p>
                    <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-secondary))]">{s.message}</p>
                    {s.explanation && (
                      <p className="mt-1.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">{s.explanation}</p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {s.downloadLink && (
                        <a
                          href={s.downloadLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            e.preventDefault();
                            window.devlauncher.launch.openUrl(s.downloadLink!);
                          }}
                          className="rounded border border-[#b45309] bg-transparent px-2.5 py-1 text-[11px] font-medium text-[#b45309] hover:bg-[rgb(var(--color-warning))]/10"
                        >
                          Install {s.title}
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={handleRecheck}
                        className="rounded border border-[rgb(var(--color-accent))] bg-transparent px-2.5 py-1 text-[11px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/10"
                      >
                        Re-scan project
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* README instructions */}
      {plan.readmeInstructions && (
        <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
          <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-2">
            Setup instructions extracted — {plan.readmeInstructions.sourceRef}
            {plan.readmeInstructions.lineRange && ` lines ${plan.readmeInstructions.lineRange}`}
          </h3>
          {plan.readmeInstructions.runCommand && (
            <p className="text-[12px] text-[rgb(var(--color-text-secondary))] mt-1">
              Run: <code className="rounded bg-[rgb(var(--color-bg))] px-1 py-0.5 font-mono text-[11px]">{plan.readmeInstructions.runCommand}</code>
            </p>
          )}
        </section>
      )}

      {/* Summary bar: Run enabled when prerequisites and dependencies pass; blockers are warnings only */}
      {(() => {
        const envMissing = envStep?.variables.some((v) => v.status === 'missing') ?? false;

        // Hard prerequisites: things that truly block running the launch command (Node, Python, JDK, etc.).
        const hardFailingPrereqs = prereqs.filter(
          (p) =>
            p.status !== 'pass' &&
            p.isRequired !== false &&
            p.id !== 'prereq_docker' &&
            p.id !== 'prereq_git_lfs' &&
            !('optionalNote' in p && p.optionalNote)
        );
        const firstHardFailingPrereq = hardFailingPrereqs[0];

        const failingDep = deps.find((d) => d.status !== 'pass' && d.status !== 'waiting');

        const nextAction = allRequiredPass
          ? 'Ready to launch'
          : firstHardFailingPrereq
            ? `Install ${firstHardFailingPrereq.title} to continue`
            : failingDep
              ? 'Install dependencies to continue'
              : envMissing
                ? 'Add API keys to .env'
                : `Almost ready — ${requiredFailing} item${requiredFailing !== 1 ? 's' : ''} remaining`;

        const primaryDetails: string[] = [];
        if (firstHardFailingPrereq) primaryDetails.push(firstHardFailingPrereq.title);
        if (failingDep) primaryDetails.push('install dependencies');
        if (envMissing) primaryDetails.push('add API keys to .env');

        const detailLine =
          !allRequiredPass && primaryDetails.length > 0
            ? primaryDetails.join(', ')
            : hasBlockers && allRequiredPass
              ? 'Some services (e.g. database) are not running. You can still run the project.'
              : null;
        return (
          <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">{nextAction}</p>
              {detailLine && (
                <p className="text-[11px] text-[rgb(var(--color-text-tertiary))] mt-0.5">{detailLine}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onRunClick}
              disabled={!allRequiredPass}
              className="flex min-h-[40px] items-center gap-2 rounded-[var(--radius-md)] bg-[rgb(var(--color-success))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
              Run
            </button>
          </div>
        );
      })()}
    </div>
  );
}

function EnvVarRow({
  projectId,
  varInfo,
  onSaved,
}: {
  projectId: string;
  varInfo: EnvVarInfo;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(varInfo.value);
  const [saving, setSaving] = useState(false);

  const handleBlur = async () => {
    if (value === varInfo.value) return;
    setSaving(true);
    try {
      await window.devlauncher.setup.updateEnvVar(projectId, varInfo.key, value);
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleGenerate = async () => {
    const secret = await window.devlauncher.setup.generateSecret();
    setValue(secret);
    setSaving(true);
    try {
      await window.devlauncher.setup.updateEnvVar(projectId, varInfo.key, secret);
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="flex items-center justify-between gap-2 py-1.5 border-b border-[rgb(var(--color-border))]/50 last:border-0">
      <div className="min-w-0 flex-1">
        <span className="font-mono text-[11px] text-[rgb(var(--color-accent))]">{varInfo.key}</span>
        <div className="flex items-center gap-2 mt-0.5">
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={handleBlur}
            placeholder={varInfo.comment}
            className="flex-1 min-w-0 rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2 py-1 font-mono text-[11px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:outline-none focus:ring-1 focus:ring-[rgb(var(--color-accent))]"
          />
          {varInfo.canAutoGenerate && (
            <button
              type="button"
              onClick={handleGenerate}
              className="shrink-0 text-[10px] font-medium text-[rgb(var(--color-accent))] hover:underline"
            >
              Regenerate
            </button>
          )}
        </div>
      </div>
      <span
        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
          varInfo.status === 'missing'
            ? 'bg-[rgb(var(--color-danger))]/20 text-[rgb(var(--color-danger))]'
            : varInfo.status === 'generated'
              ? 'bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]'
              : 'bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]'
        }`}
      >
        {varInfo.status === 'missing' ? 'Missing' : varInfo.status === 'generated' ? 'Generated' : 'Default OK'}
      </span>
    </li>
  );
}
