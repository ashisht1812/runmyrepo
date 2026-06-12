import type { DependencyStep, PrerequisiteStep, SetupPlan } from '@devlauncher/shared';
import type { PrerequisiteInstruction } from '@devlauncher/shared/data/prerequisite-instructions';

/** Resolve whyTemplate with placeholders from plan (e.g. {N} = package count). */
export function resolveWhyTemplate(
  template: string,
  stepId: string,
  plan: SetupPlan,
): string {
  const depNode = plan.steps.find(
    (s) => s.kind === 'dependency' && s.id === 'dep_node',
  ) as DependencyStep | undefined;
  const depPython = plan.steps.find(
    (s) => s.kind === 'dependency' && s.id === 'dep_python',
  ) as DependencyStep | undefined;
  let out = template;
  out = out.replace(
    /\{N\}/g,
    String(stepId === 'prereq_node' ? depNode?.packageCount ?? '' : depPython?.packageCount ?? ''),
  );
  out = out.replace(
    /\{manifest\}/g,
    plan.steps.some((s) => s.kind === 'dependency' && s.id === 'dep_python')
      ? 'requirements.txt'
      : 'pyproject.toml',
  );
  return out;
}

interface PrerequisiteInstructionPanelProps {
  step: PrerequisiteStep;
  instruction: PrerequisiteInstruction;
  plan: SetupPlan;
  rechecking: boolean;
  recheckError: string | null;
  onRecheck: () => void;
  onOpenUrl: (url: string) => void;
}

export function PrerequisiteInstructionPanel({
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
    void navigator.clipboard.writeText(instruction.verifyCommand);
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
