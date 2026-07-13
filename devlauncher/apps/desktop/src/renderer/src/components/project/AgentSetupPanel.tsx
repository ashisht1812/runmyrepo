import { useEffect, useState } from "react";
import type {
  AgentHostStatus,
  AgentInstallable,
  AgentReadiness,
  AgentRepoPreview,
  AgentRiskFlag,
  AgentRiskSeverity,
  AgentSetupSummary,
  AgentVerificationResult,
  TrustLevel,
} from "@devlauncher/shared";
import { planAgentApply } from "@devlauncher/shared";

const TRUST_STYLES: Record<TrustLevel, string> = {
  safe: "bg-[rgb(var(--color-success))]/15 text-[rgb(var(--color-success))]",
  review: "bg-[#f59e0b]/15 text-[#f59e0b]",
  elevated: "bg-[#f59e0b]/20 text-[#f59e0b]",
  blocked:
    "bg-[rgb(var(--color-danger))]/15 text-[rgb(var(--color-danger))]",
};

const TRUST_ORDER: TrustLevel[] = ["safe", "review", "elevated", "blocked"];

const READINESS_BADGE: Record<
  AgentReadiness,
  { label: string; className: string }
> = {
  ready: {
    label: "Ready",
    className:
      "bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]",
  },
  "needs-review": {
    label: "Needs review",
    className: "bg-[#f59e0b]/15 text-[#f59e0b]",
  },
  blocked: {
    label: "Blocked",
    className:
      "bg-[rgb(var(--color-danger))]/15 text-[rgb(var(--color-danger))]",
  },
};

const HOST_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  copilot: "Copilot",
  gemini: "Gemini",
  opencode: "OpenCode",
  unknown: "Shared",
};

const KIND_LABELS: Record<string, string> = {
  skill: "Skill",
  agent: "Agent",
  command: "Command",
  hook: "Hook",
  mcp: "MCP",
  rules: "Rules",
  doc: "Instructions",
  config: "Config",
};

const RISK_STYLES: Record<AgentRiskSeverity, string> = {
  info: "border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] text-[rgb(var(--color-text-secondary))]",
  caution:
    "border-[#f59e0b]/40 bg-[#f59e0b]/10 text-[#f59e0b]",
  high: "border-[rgb(var(--color-danger))]/40 bg-[rgb(var(--color-danger))]/10 text-[rgb(var(--color-danger))]",
};

function riskCounts(flags: AgentRiskFlag[]) {
  return {
    high: flags.filter((f) => f.severity === "high").length,
    caution: flags.filter((f) => f.severity === "caution").length,
    info: flags.filter((f) => f.severity === "info").length,
  };
}

function categorizedInstallables(installables: AgentInstallable[]) {
  return [
    {
      id: "passive",
      title: "Passive docs and instructions",
      description: "Context files the agent can read without installing code.",
      items: installables.filter((i) => i.kind === "doc" || i.kind === "rules"),
    },
    {
      id: "installable",
      title: "Installable skills and commands",
      description: "Assets that can be copied or linked into an agent host.",
      items: installables.filter(
        (i) => i.kind === "skill" || i.kind === "command" || i.kind === "agent",
      ),
    },
    {
      id: "active",
      title: "Active capabilities",
      description: "MCP configs and hooks can run tools, commands, or servers.",
      items: installables.filter((i) => i.kind === "mcp" || i.kind === "hook"),
    },
    {
      id: "config",
      title: "Agent config",
      description: "Project-level manifests and host settings.",
      items: installables.filter((i) => i.kind === "config"),
    },
  ].filter((category) => category.items.length > 0);
}

export function AgentSetupPanel({
  agentSetup,
  projectId,
}: {
  agentSetup: AgentSetupSummary;
  projectId: string;
}) {
  const [hosts, setHosts] = useState<AgentHostStatus[]>([]);
  const [hostsOpen, setHostsOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [repoPreview, setRepoPreview] = useState<AgentRepoPreview | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [verification, setVerification] =
    useState<AgentVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedNote, setAppliedNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.devlauncher.agent.detectHosts().then((result) => {
      if (!cancelled) setHosts(result);
    });
    void window.devlauncher.agent.getTrust(projectId).then((pref) => {
      if (!cancelled) setTrusted(pref.trusted);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (!agentSetup.hasAgentSetup) return null;

  // What the apply flow would do for this repo given the current trust decision.
  const applyPlan = planAgentApply(
    agentSetup,
    trusted ? "trusted" : "safe",
    trusted,
  );

  const counts = riskCounts(agentSetup.riskFlags);
  const missingRequiredHosts = agentSetup.hosts
    .map((host) => hosts.find((h) => h.host === host))
    .filter((host): host is AgentHostStatus => Boolean(host) && !host.installed);
  const activeInstallables = agentSetup.installables.filter(
    (item) => item.activeCapability,
  );
  const visibleRisks = agentSetup.riskFlags
    .slice()
    .sort((a, b) => {
      const rank = { high: 0, caution: 1, info: 2 };
      return rank[a.severity] - rank[b.severity];
    })
    .slice(0, 5);

  return (
    <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[12px] font-semibold text-[rgb(var(--color-text))]">
            Agent Setup
          </h3>
          <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
            This repo includes AI-agent setup files. Review them before enabling
            skills, commands, hooks, or MCP tooling.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`rounded px-2 py-0.5 text-[11px] font-semibold ${READINESS_BADGE[agentSetup.readiness].className}`}
          >
            {READINESS_BADGE[agentSetup.readiness].label}
          </span>
          {(agentSetup.hosts.length > 0 ? agentSetup.hosts : ["unknown"]).map(
            (host) => (
              <span
                key={host}
                className="rounded px-2 py-0.5 text-[11px] font-medium bg-[rgb(var(--color-accent-bg))]/50 text-[rgb(var(--color-accent))]"
              >
                {HOST_LABELS[host] ?? host}
              </span>
            ),
          )}
        </div>
      </div>

      {missingRequiredHosts.length > 0 && (
        <div className="mt-3 rounded-[var(--radius-sm)] border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-3 py-2">
          <p className="text-[12px] font-medium text-[#f59e0b]">
            Local agent tool missing
          </p>
          <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-secondary))]">
            This repo targets{" "}
            {missingRequiredHosts.map((h) => h.label).join(", ")}, but the
            matching CLI was not detected on this machine.
          </p>
        </div>
      )}

      {activeInstallables.length > 0 && (
        <div className="mt-3 rounded-[var(--radius-sm)] border border-[rgb(var(--color-danger))]/30 bg-[rgb(var(--color-danger))]/10 px-3 py-2">
          <p className="text-[12px] font-medium text-[rgb(var(--color-danger))]">
            Active agent capabilities found
          </p>
          <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-secondary))]">
            MCP configs and hooks can run tools or persistent servers. Review
            them more carefully than passive instruction files.
          </p>
        </div>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <div className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2">
          <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
            Installables
          </p>
          <p className="mt-0.5 text-[18px] font-semibold text-[rgb(var(--color-text))]">
            {agentSetup.installables.length}
          </p>
        </div>
        <div className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2">
          <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
            Files scanned
          </p>
          <p className="mt-0.5 text-[18px] font-semibold text-[rgb(var(--color-text))]">
            {agentSetup.scannedFiles.length}
          </p>
        </div>
        <div
          className={`rounded-[var(--radius-sm)] border px-3 py-2 ${
            counts.high > 0
              ? RISK_STYLES.high
              : counts.caution > 0
                ? RISK_STYLES.caution
                : RISK_STYLES.info
          }`}
        >
          <p className="text-[11px] opacity-80">Risk flags</p>
          <p className="mt-0.5 text-[18px] font-semibold">
            {agentSetup.riskFlags.length}
          </p>
        </div>
      </div>

      <div className="mt-3">
        <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
          Setup plan by trust level
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {TRUST_ORDER.filter((t) => agentSetup.trustBreakdown[t] > 0).map(
            (t) => (
              <span
                key={t}
                className={`rounded px-2 py-0.5 text-[11px] font-medium ${TRUST_STYLES[t]}`}
              >
                {t}: {agentSetup.trustBreakdown[t]}
              </span>
            ),
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const next = !trusted;
              const pref = await window.devlauncher.agent.setTrust(
                projectId,
                next,
              );
              setTrusted(pref.trusted);
            }}
            className={`rounded-[var(--radius-sm)] border px-2.5 py-1 text-[11px] font-medium ${
              trusted
                ? "border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10 text-[rgb(var(--color-success))]"
                : "border-[rgb(var(--color-border))] text-[rgb(var(--color-text-secondary))]"
            }`}
          >
            {trusted ? "Repo trusted ✓" : "Mark repo trusted"}
          </button>
          <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">
            Apply copies skills/agents/commands into your local agent host
            (e.g. ~/.claude/skills). Trusting also includes review steps. MCP,
            hooks, and elevated/blocked are never auto-installed.
          </p>
        </div>
        <p className="mt-2 text-[10px] text-[rgb(var(--color-text-tertiary))]">
          {trusted ? "Trusted auto-setup" : "Safe auto-apply"}:{" "}
          {applyPlan.autoApplyIds.length} auto ·{" "}
          {applyPlan.requiresApprovalIds.length} need approval ·{" "}
          {applyPlan.stopIds.length} stop (elevated/blocked)
        </p>

        <div className="mt-2">
          <button
            type="button"
            disabled={verifying}
            onClick={async () => {
              setVerifying(true);
              try {
                setVerification(
                  await window.devlauncher.agent.verify(projectId),
                );
              } finally {
                setVerifying(false);
              }
            }}
            className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-2.5 py-1 text-[11px] font-medium text-[rgb(var(--color-text-secondary))] disabled:opacity-50"
          >
            {verifying ? "Verifying..." : "Verify setup"}
          </button>
          <button
            type="button"
            disabled={applying || applyPlan.autoApplyIds.length === 0}
            onClick={async () => {
              setApplying(true);
              setAppliedNote(null);
              try {
                const result = await window.devlauncher.agent.apply(
                  projectId,
                  trusted ? "trusted" : "safe",
                );
                setVerification(result.verification);
                setAppliedNote(
                  `Applied ${result.appliedIds.length} (${result.mode}) · ${result.stopIds.length} stopped${result.recorded ? " · recorded" : ""}`,
                );
              } finally {
                setApplying(false);
              }
            }}
            className="ml-2 rounded-[var(--radius-sm)] bg-[rgb(var(--color-primary))] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {applying
              ? "Applying..."
              : trusted
                ? "Run trusted auto-setup"
                : "Apply safe steps"}
          </button>
          {appliedNote && (
            <span className="ml-2 text-[10px] text-[rgb(var(--color-text-tertiary))]">
              {appliedNote}
            </span>
          )}
          {verification && (
            <div className="mt-2 space-y-1">
              {verification.checks.length === 0 && (
                <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  Nothing to verify.
                </p>
              )}
              {verification.checks.map((c) => (
                <div
                  key={c.id}
                  className="flex items-start gap-2 text-[11px]"
                >
                  <span
                    className={
                      c.status === "pass"
                        ? "text-[rgb(var(--color-success))]"
                        : c.status === "warn"
                          ? "text-[#f59e0b]"
                          : "text-[rgb(var(--color-danger))]"
                    }
                  >
                    {c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✕"}
                  </span>
                  <span className="text-[rgb(var(--color-text-secondary))]">
                    {c.label}
                    {c.detail ? ` — ${c.detail}` : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {categorizedInstallables(agentSetup.installables).map((category) => (
          <div key={category.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                {category.title} ({category.items.length})
              </p>
              <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">
                {category.description}
              </p>
            </div>
            <div className="mt-1 space-y-1">
              {category.items.slice(0, 6).map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))]/70 bg-[rgb(var(--color-bg))] px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-medium text-[rgb(var(--color-text))]">
                      {item.name}
                    </p>
                    <p
                      className="mt-0.5 truncate font-mono text-[10px] text-[rgb(var(--color-text-tertiary))]"
                      title={item.filePath}
                    >
                      {item.filePath}
                    </p>
                    {item.description && (
                      <p className="mt-1 text-[11px] text-[rgb(var(--color-text-secondary))]">
                        {item.description}
                      </p>
                    )}
                    {item.allowedTools && item.allowedTools.length > 0 && (
                      <p className="mt-1 text-[10px] text-[rgb(var(--color-text-tertiary))]">
                        <span className="font-medium">Allowed tools:</span>{" "}
                        {item.allowedTools.join(", ")}
                      </p>
                    )}
                    {item.license && (
                      <p className="mt-0.5 text-[10px] text-[rgb(var(--color-text-tertiary))]">
                        <span className="font-medium">License:</span>{" "}
                        {item.license}
                      </p>
                    )}
                    {item.resources && item.resources.length > 0 && (
                      <p className="mt-0.5 text-[10px] text-[rgb(var(--color-text-tertiary))]">
                        <span className="font-medium">Resources:</span>{" "}
                        {item.resources.join(", ")}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="mb-1 text-[10px] font-medium text-[rgb(var(--color-text-tertiary))]">
                      {KIND_LABELS[item.kind] ?? item.kind}
                    </p>
                    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgb(var(--color-border))]/30 text-[rgb(var(--color-text-secondary))]">
                      {HOST_LABELS[item.host] ?? item.host}
                    </span>
                    <span
                      className={`ml-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${TRUST_STYLES[item.trust]}`}
                    >
                      {item.trust}
                    </span>
                    <p className="mt-1 text-[10px] text-[rgb(var(--color-text-tertiary))]">
                      {item.scope} · {item.installabilityConfidence}
                    </p>
                    {item.activeCapability && (
                      <p className="mt-1 text-[10px] text-[rgb(var(--color-danger))]">
                        active
                      </p>
                    )}
                    {item.riskFlagIds.length > 0 && (
                      <p className="mt-1 text-[10px] text-[#f59e0b]">
                        {item.riskFlagIds.length} flag
                        {item.riskFlagIds.length === 1 ? "" : "s"}
                      </p>
                    )}
                  </div>
                </div>
              ))}
              {category.items.length > 6 && (
                <p className="text-[11px] text-[rgb(var(--color-text-tertiary))]">
                  {category.items.length - 6} more found
                </p>
              )}
            </div>
          </div>
        ))}
      </div>

      {visibleRisks.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
            Review before enabling
          </p>
          {visibleRisks.map((flag) => (
            <div
              key={flag.id}
              className={`rounded-[var(--radius-sm)] border px-3 py-2 ${RISK_STYLES[flag.severity]}`}
            >
              <p className="text-[12px] font-medium">{flag.title}</p>
              <p className="mt-0.5 text-[11px] opacity-90">
                {flag.description}
              </p>
              <p className="mt-1 font-mono text-[10px] opacity-80">
                {flag.filePath}
                {flag.line ? `:${flag.line}` : ""}
              </p>
              {flag.evidence && (
                <p className="mt-1 rounded bg-black/10 px-2 py-1 font-mono text-[10px] opacity-90 [overflow-wrap:anywhere]">
                  {flag.evidence}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 border-t border-[rgb(var(--color-border))] pt-3">
        <button
          type="button"
          onClick={() => setHostsOpen((v) => !v)}
          className="text-[12px] font-medium text-[rgb(var(--color-accent))] hover:underline"
        >
          {hostsOpen ? "Hide local agent hosts" : "Show local agent hosts"}
        </button>
        {hostsOpen && (
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {hosts.map((host) => (
              <div
                key={host.host}
                className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">
                    {host.label}
                  </p>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      host.installed
                        ? "bg-[rgb(var(--color-success))]/20 text-[rgb(var(--color-success))]"
                        : "bg-[rgb(var(--color-border))]/30 text-[rgb(var(--color-text-tertiary))]"
                    }`}
                  >
                    {host.installed ? "Detected" : "Missing"}
                  </span>
                </div>
                {host.version && (
                  <p className="mt-1 truncate font-mono text-[10px] text-[rgb(var(--color-text-tertiary))]">
                    {host.version}
                  </p>
                )}
                {host.userSkillPath && (
                  <p
                    className="mt-1 truncate font-mono text-[10px] text-[rgb(var(--color-text-tertiary))]"
                    title={host.userSkillPath}
                  >
                    {host.userSkillPath}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="mt-3 border-t border-[rgb(var(--color-border))] pt-3">
        <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
          Preview another agent repo
        </p>
        <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={previewUrl}
            onChange={(e) => setPreviewUrl(e.target.value)}
            placeholder="owner/repo or https://github.com/owner/repo"
            className="min-h-[36px] flex-1 rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-1.5 text-[12px] text-[rgb(var(--color-text))] outline-none focus:border-[rgb(var(--color-primary))]"
          />
          <button
            type="button"
            disabled={previewLoading || previewUrl.trim().length === 0}
            onClick={async () => {
              setPreviewLoading(true);
              setPreviewError(null);
              setRepoPreview(null);
              try {
                const result = await window.devlauncher.agent.previewRepo(
                  previewUrl,
                );
                setRepoPreview(result);
              } catch (e) {
                setPreviewError((e as Error).message || "Preview failed");
              } finally {
                setPreviewLoading(false);
              }
            }}
            className="min-h-[36px] rounded-[var(--radius-sm)] bg-[rgb(var(--color-primary))] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {previewLoading ? "Previewing..." : "Preview"}
          </button>
        </div>
        {previewError && (
          <p className="mt-2 text-[12px] text-[rgb(var(--color-danger))]">
            {previewError}
          </p>
        )}
        {repoPreview && (
          <div className="mt-2 rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">
                {repoPreview.owner}/{repoPreview.repo}
              </p>
              <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgb(var(--color-border))]/30 text-[rgb(var(--color-text-secondary))]">
                {repoPreview.ref}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
              {repoPreview.agentSetup.installables.length} installables,{" "}
              {repoPreview.agentSetup.riskFlags.length} risk flags found.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
