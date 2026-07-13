import { useEffect, useState, useCallback, useRef } from 'react';
import type { AppSettings, ScanRoot } from '@devlauncher/shared';
import { BUILT_IN_EXCLUSIONS } from '@devlauncher/shared';
import type { ScanRootWithMetadata } from '../lib/api';
import { relativeTime } from '../lib/utils';

const MAX_SCAN_ROOTS = 10;
/** Shown in Exclusions tab; extends shared defaults with common path segments users try to add. */
const BUILTIN_EXCLUSIONS = [
  ...BUILT_IN_EXCLUSIONS,
  'Android SDK',
  'AppData',
  'Windows',
];

const CONFIRM_CLEAR_CATALOG = 'CLEAR CATALOG';
const CONFIRM_RESET_ALL = 'RESET ALL';

const REPO_URL = 'https://github.com/ashisht1812/runmyrepo';
const AUTHOR_NAME = 'Ashish Thorat';
const AUTHOR_GITHUB_URL = 'https://github.com/ashisht1812';
// The LinkedIn link is hidden if this is empty.
const AUTHOR_LINKEDIN_URL = 'https://www.linkedin.com/in/ashishthorat';

type SettingsTab = 'scan-roots' | 'preferences' | 'exclusions' | 'advanced' | 'supported' | 'about';

/** One-click run support, per verified detect → launch-command testing. */
const SUPPORTED_STACKS: { stack: string; examples: string; command: string; verified?: boolean }[] = [
  { stack: 'Node', examples: 'Next.js, Remix, Nuxt, Vite, SvelteKit, Astro', command: 'pnpm / npm / yarn run dev', verified: true },
  { stack: 'Python web', examples: 'Django', command: 'python manage.py runserver' },
  { stack: 'Python web', examples: 'Flask', command: 'python -m flask … run', verified: true },
  { stack: 'Go', examples: 'net/http, etc.', command: 'go run .' },
  { stack: 'Rust', examples: 'CLI / web', command: 'cargo run' },
  { stack: 'Java', examples: 'Maven, Spring Boot', command: 'mvn spring-boot:run' },
  { stack: 'Ruby', examples: 'Rails', command: 'bundle exec rails server' },
  { stack: 'PHP', examples: 'Laravel', command: 'php artisan serve' },
  { stack: 'Flutter', examples: 'Dart/Flutter app', command: 'flutter run' },
  { stack: 'Docker', examples: 'docker-compose', command: 'docker compose up' },
  { stack: '.NET', examples: 'WPF/WinForms, web', command: 'dotnet run --project …' },
];
type DestructiveStep = null | 'intro' | 'confirm';
type ScanState = 'idle' | 'scanning' | 'complete' | 'cancelled';

interface SettingsPageProps {
  onBack: () => void;
}

export function SettingsPage({ onBack }: SettingsPageProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [roots, setRoots] = useState<ScanRootWithMetadata[]>([]);
  const [activeTab, setActiveTab] = useState<SettingsTab>('scan-roots');
  const [loading, setLoading] = useState(true);
  const [addError, setAddError] = useState<string | null>(null);
  const [removeConfirmPath, setRemoveConfirmPath] = useState<string | null>(null);
  const [depthConfirmRoot, setDepthConfirmRoot] = useState<{ path: string; depth: number } | null>(null);
  const [scanState, setScanState] = useState<ScanState>('idle');
  const [scanProgress, setScanProgress] = useState<{ foldersScanned: number; projectsDetected: number; currentPath?: string } | null>(null);
  const [scanCompleteMessage, setScanCompleteMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [appInfo, setAppInfo] = useState<{ version: string; electron: string; node: string; sqlite: string; os: string; dbPath: string; configPath: string } | null>(null);
  const [newExclusion, setNewExclusion] = useState('');
  const [addExclusionVisible, setAddExclusionVisible] = useState(false);
  const [exclusionError, setExclusionError] = useState<string | null>(null);
  const [catalogDestructiveStep, setCatalogDestructiveStep] = useState<DestructiveStep>(null);
  const [catalogConfirmPhrase, setCatalogConfirmPhrase] = useState('');
  const [resetDestructiveStep, setResetDestructiveStep] = useState<DestructiveStep>(null);
  const [resetConfirmPhrase, setResetConfirmPhrase] = useState('');
  const [catalogClearing, setCatalogClearing] = useState(false);
  const [resetAllRunning, setResetAllRunning] = useState(false);
  const [pendingBareDrivePath, setPendingBareDrivePath] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState<{ total: number; byType: Record<string, number> } | null>(null);
  const [cargoProbe, setCargoProbe] = useState<{
    cargoExe: string | null;
    source: string;
  } | null>(null);
  const [cacheClearing, setCacheClearing] = useState(false);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const loadSettings = useCallback(async () => {
    const s = await window.devlauncher.settings.get();
    setSettings(s);
  }, []);

  const loadRoots = useCallback(async () => {
    const list = await window.devlauncher.scanRoots.list();
    setRoots(list);
  }, []);

  const loadCacheStats = useCallback(async () => {
    const stats = await window.devlauncher.cache.stats();
    setCacheStats(stats);
  }, []);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      await loadSettings();
      await loadRoots();
      const info = await window.devlauncher.app.getInfo();
      setAppInfo(info);
      await loadCacheStats();
      setLoading(false);
    })();
  }, [loadSettings, loadRoots, loadCacheStats]);

  useEffect(() => {
    if (!settings) return;
    void window.devlauncher.app.resolveCargoExe().then((r) =>
      setCargoProbe({ cargoExe: r.cargoExe, source: r.source }),
    );
  }, [settings]);

  useEffect(() => {
    if (!scanState || scanState !== 'scanning') return;
    const unProgress = window.devlauncher.scan.onProgress((data) => {
      setScanProgress(data);
    });
    const unComplete = window.devlauncher.scan.onComplete((data) => {
      setScanState('complete');
      setScanCompleteMessage(`Found ${data.projectsDetected} projects across ${roots.length} roots.`);
      void loadRoots();
      void loadSettings();
      setTimeout(() => {
        setScanState('idle');
        setScanCompleteMessage(null);
      }, 5000);
    });
    return () => {
      unProgress();
      unComplete();
    };
  }, [scanState, loadRoots, loadSettings, roots.length]);

  const showToast = useCallback((message: string) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast(message);
    toastTimeoutRef.current = setTimeout(() => {
      setToast(null);
      toastTimeoutRef.current = null;
    }, 1500);
  }, []);

  const scrollToSection = (tab: SettingsTab) => {
    setActiveTab(tab);
    const el = sectionRefs.current[tab];
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  const isBareDriveRoot = (p: string): boolean => {
    const norm = p.replace(/[/\\]+$/, '').trim();
    return /^[A-Z]:$/i.test(norm) || norm.length <= 3;
  };
  const isSystemDriveBare = (p: string): boolean => {
    const norm = p.replace(/[/\\]+$/, '').trim().toUpperCase();
    return (norm === 'C' || norm === 'C:') && isBareDriveRoot(p);
  };

  const doAddRoot = useCallback(
    async (pathToAdd: string) => {
      if (!settings) return;
      if (settings.scanRoots.length >= MAX_SCAN_ROOTS) {
        setAddError('Maximum 10 scan roots allowed.');
        return;
      }
      if (settings.scanRoots.some((r) => r.path === pathToAdd)) {
        setAddError('This folder is already a scan root.');
        return;
      }
      const isCloudPath = /OneDrive|Dropbox|Google Drive|iCloud/i.test(pathToAdd);
      try {
        const newRoot: ScanRoot = {
          path: pathToAdd,
          enabled: true,
          maxDepth: settings.defaultMaxDepth,
          addedAt: new Date().toISOString(),
        };
        const next = { ...settings, scanRoots: [...settings.scanRoots, newRoot] };
        const result = await window.devlauncher.settings.save(next);
        if (result && typeof result === 'object' && 'error' in result && typeof (result as { error: string }).error === 'string') {
          setAddError((result as { error: string }).error);
          return;
        }
        const saved = Array.isArray((result as AppSettings)?.scanRoots) ? (result as AppSettings) : next;
        setSettings(saved);
        await loadRoots();
        setAddError(null);
        setPendingBareDrivePath(null);
        if ((result as { warnings?: string[] })?.warnings?.length) {
          (result as { warnings: string[] }).warnings.forEach((w) => showToast(w));
        }
        if (isCloudPath) {
          showToast('This folder is synced by OneDrive or similar. Consider using a local folder like E:\\Projects for better performance.');
        }
        void window.devlauncher.scan.start();
        setScanState('scanning');
        setScanProgress({ foldersScanned: 0, projectsDetected: 0 });
      } catch {
        setAddError('Folder not found. Check the path and try again.');
      }
    },
    [settings, loadRoots, showToast]
  );

  const handleAddFolder = async () => {
    setAddError(null);
    setPendingBareDrivePath(null);
    const result = await window.devlauncher.dialog.showOpenDirectory();
    if (result.cancelled || !settings) return;
    const path = result.path.replace(/\//g, '\\');
    if (isSystemDriveBare(path)) {
      setAddError('Scanning the system drive (C:\\) is not allowed. It contains Windows, Program Files, and AppData. Use a specific folder on another drive (e.g. E:\\Projects).');
      return;
    }
    if (isBareDriveRoot(path)) {
      setPendingBareDrivePath(path);
      return;
    }
    await doAddRoot(path);
  };

  const handleRemoveRoot = async (rootPath: string) => {
    await window.devlauncher.scanRoots.remove(rootPath);
    const s = await window.devlauncher.settings.get();
    setSettings(s);
    setRemoveConfirmPath(null);
    await loadRoots();
  };

  const handleDepthChange = (rootPath: string, depth: number) => {
    setDepthConfirmRoot({ path: rootPath, depth });
  };

  const confirmDepthChange = async () => {
    if (!settings || !depthConfirmRoot) return;
    const next = {
      ...settings,
      scanRoots: settings.scanRoots.map((r) =>
        r.path === depthConfirmRoot.path ? { ...r, maxDepth: depthConfirmRoot.depth } : r
      ),
    };
    const result = await window.devlauncher.settings.save(next);
    if (result && typeof result === 'object' && 'error' in result && typeof (result as { error: string }).error === 'string') {
      showToast((result as { error: string }).error);
      return;
    }
    setSettings(Array.isArray((result as AppSettings)?.scanRoots) ? (result as AppSettings) : next);
    setDepthConfirmRoot(null);
    await loadRoots();
  };

  const handleStartScan = async () => {
    setScanState('scanning');
    setScanProgress({ foldersScanned: 0, projectsDetected: 0 });
    await window.devlauncher.scan.start();
  };

  const handleCancelScan = () => {
    void window.devlauncher.scan.cancel();
    setScanState('cancelled');
    setTimeout(() => setScanState('idle'), 2000);
  };

  const saveSetting = useCallback(
    async <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
      if (!settings) return;
      try {
        const next = { ...settings, [key]: value };
        const result = await window.devlauncher.settings.save(next);
        if (result && typeof result === 'object' && 'error' in result && typeof (result as { error: string }).error === 'string') {
          showToast((result as { error: string }).error);
          return;
        }
        setSettings(Array.isArray((result as AppSettings)?.scanRoots) || (result as AppSettings)?.excludePatterns ? (result as AppSettings) : next);
        showToast('Saved');
      } catch {
        showToast("Couldn't save setting. Try again.");
      }
    },
    [settings, showToast]
  );

  const addExclusion = () => {
    const pattern = newExclusion.trim();
    setExclusionError(null);
    if (!pattern) {
      setExclusionError('Pattern cannot be empty');
      return;
    }
    if (/[/\\]/.test(pattern)) {
      setExclusionError('Pattern cannot contain path separators');
      return;
    }
    const all = [...BUILTIN_EXCLUSIONS, ...(settings?.excludePatterns ?? [])];
    if (all.some((p) => p.toLowerCase() === pattern.toLowerCase())) {
      setExclusionError('This pattern is already excluded');
      return;
    }
    if (!settings) return;
    const next = { ...settings, excludePatterns: [...settings.excludePatterns, pattern] };
    void window.devlauncher.settings.save(next).then((result: unknown) => {
      if (result && typeof result === 'object' && 'error' in result && typeof (result as { error: string }).error === 'string') {
        setExclusionError((result as { error: string }).error);
        return;
      }
      setSettings(Array.isArray((result as AppSettings)?.excludePatterns) ? (result as AppSettings) : next);
      setNewExclusion('');
      setAddExclusionVisible(false);
      setExclusionError(null);
    });
  };

  const removeExclusion = (pattern: string) => {
    if (!settings) return;
    const next = { ...settings, excludePatterns: settings.excludePatterns.filter((p) => p !== pattern) };
    void window.devlauncher.settings.save(next).then((result: unknown) => {
      if (result && typeof result === 'object' && 'error' in result) return;
      setSettings(Array.isArray((result as AppSettings)?.excludePatterns) ? (result as AppSettings) : next);
    });
  };

  if (loading || !settings) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <p className="text-[15px] text-[rgb(var(--color-text-tertiary))]">Loading settings…</p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-md)] bg-[rgb(var(--color-accent))]/20 text-[rgb(var(--color-accent))]">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </div>
          <h1 className="text-[18px] font-semibold tracking-tight text-[rgb(var(--color-text))]">Settings</h1>
        </div>
        <div className="mt-4 flex gap-1 border-b border-[rgb(var(--color-border))]">
          {(['scan-roots', 'preferences', 'exclusions', 'advanced', 'supported', 'about'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => scrollToSection(tab)}
              className={`px-4 py-2.5 text-[12px] font-medium capitalize transition-colors ${
                activeTab === tab
                  ? 'text-[rgb(var(--color-accent))] border-b-2 border-[rgb(var(--color-accent))] -mb-px'
                  : 'text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text-secondary))]'
              }`}
            >
              {tab === 'scan-roots' ? 'Scan roots' : tab === 'supported' ? 'Supported' : tab}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-[640px] px-4 py-6 pb-24 sm:px-6">
          {/* Scan roots */}
          <section ref={(el) => { sectionRefs.current['scan-roots'] = el; }} className="scroll-mt-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Scan roots</h2>
              <button
                type="button"
                onClick={handleAddFolder}
                disabled={roots.length >= MAX_SCAN_ROOTS}
                className="flex items-center gap-1.5 text-[12px] font-medium text-[rgb(var(--color-accent))] hover:underline disabled:opacity-50 disabled:no-underline"
              >
                <span className="text-[14px]">+</span> Add folder
              </button>
            </div>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              Folders runmyrepo watches for projects. Use specific folders, not entire drives.
            </p>
            {addError && (
              <p className="mt-2 text-[12px] text-[rgb(var(--color-danger))]">{addError}</p>
            )}
            {pendingBareDrivePath && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-4 py-3">
                <p className="text-[13px] text-[rgb(var(--color-text))]">
                  Scanning an entire drive may be slow and include unwanted projects. Consider using specific folders like {pendingBareDrivePath.replace(/[/\\]+$/, '')}\\Projects instead. Continue anyway?
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => pendingBareDrivePath && doAddRoot(pendingBareDrivePath)}
                    className="rounded-[var(--radius-md)] bg-[rgb(var(--color-accent))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90"
                  >
                    Add anyway
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingBareDrivePath(null)}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {roots.length === 0 ? (
              <div className="mt-6 flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] py-12 px-6 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/5 text-[rgb(var(--color-text-tertiary))]">
                  <svg className="h-8 w-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
                </div>
                <p className="mt-3 text-[13px] font-medium text-[rgb(var(--color-text))]">No scan roots yet</p>
                <p className="mt-1 text-[12px] text-[rgb(var(--color-text-tertiary))]">Add a folder to start discovering your projects</p>
                <button
                  type="button"
                  onClick={handleAddFolder}
                  className="mt-4 rounded-[var(--radius-md)] bg-[rgb(var(--color-accent))] px-5 py-2.5 text-[13px] font-medium text-white hover:opacity-90"
                >
                  Add folder
                </button>
              </div>
            ) : (
            <div className="mt-3 space-y-1.5">
              {roots.map((root) => (
                <div
                  key={root.path}
                  className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 hover:border-[rgb(var(--color-border))]/80"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/5 text-[rgb(var(--color-text-tertiary))]">
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[12px] text-[rgb(var(--color-text))] truncate" title={root.path}>{root.path}</p>
                    <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                      {root.projectCount} projects found · last scanned {root.lastScannedAt ? relativeTime(root.lastScannedAt) : 'not yet scanned'}
                    </p>
                    {(/^[a-z]:\\?$/i.test(root.path) || root.path === '\\\\') && (
                      <p className="mt-1 text-[11px] text-amber-500" role="alert">
                        This scan root covers an entire drive. Consider changing it to a specific folder.
                      </p>
                    )}
                    {/OneDrive|Dropbox|Google Drive|iCloud/i.test(root.path) && (
                      <p className="mt-1 text-[11px] text-amber-500" role="alert">
                        This folder is synced by OneDrive or similar. Cloning and running projects here may cause sync conflicts. Consider using a local folder like E:\Projects.
                      </p>
                    )}
                  </div>
                  {depthConfirmRoot?.path === root.path ? (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[rgb(var(--color-text-secondary))]">Rescan at depth {depthConfirmRoot.depth}?</span>
                      <button type="button" onClick={confirmDepthChange} className="text-[11px] font-medium text-[rgb(var(--color-primary))] hover:underline">Rescan</button>
                      <button type="button" onClick={() => setDepthConfirmRoot(null)} className="text-[11px] text-[rgb(var(--color-text-tertiary))] hover:underline">Cancel</button>
                    </div>
                  ) : (
                    <label className="flex items-center gap-1.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                      Depth:
                      <select
                        value={root.maxDepth}
                        onChange={(e) => handleDepthChange(root.path, Number(e.target.value))}
                        className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2 py-1 text-[11px] text-[rgb(var(--color-text))]"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {removeConfirmPath === root.path ? (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[rgb(var(--color-text-secondary))]">Remove? This won&apos;t delete any files.</span>
                      <button type="button" onClick={() => handleRemoveRoot(root.path)} className="text-[11px] font-medium text-[rgb(var(--color-danger))] hover:underline">Confirm</button>
                      <button type="button" onClick={() => setRemoveConfirmPath(null)} className="text-[11px] text-[rgb(var(--color-text-tertiary))] hover:underline">Cancel</button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setRemoveConfirmPath(root.path)} className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-danger))]">Remove</button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={handleAddFolder}
                disabled={roots.length >= MAX_SCAN_ROOTS}
                className="flex w-full items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[rgb(var(--color-border))] py-4 text-[12px] font-medium text-[rgb(var(--color-text-tertiary))] hover:border-[rgb(var(--color-accent))]/50 hover:text-[rgb(var(--color-accent))] disabled:opacity-50"
              >
                + Add scan root
              </button>
            </div>
            )}
          </section>

          {/* Scan — hidden when no roots */}
          {roots.length > 0 && (
          <section ref={(el) => { sectionRefs.current['scan'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Scan</h2>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              Discover new projects across all roots. The file watcher keeps things synced between scans.
            </p>
            <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
              {scanState === 'scanning' && scanProgress && (
                <>
                  <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Scanning in progress...</p>
                  <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                    Checking {scanProgress.currentPath ?? '…'} · {scanProgress.foldersScanned} of ~{scanProgress.foldersScanned + 20} folders
                  </p>
                  <button type="button" onClick={handleCancelScan} className="mt-3 rounded border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5">Cancel</button>
                  <div className="mt-3 h-0.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-[rgb(var(--color-accent))] transition-all duration-300"
                      style={{
                        width: `${scanProgress.currentPath === undefined && scanProgress.foldersScanned > 0
                          ? 100
                          : Math.min(95, (scanProgress.foldersScanned / Math.max(1, scanProgress.foldersScanned + 20)) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[rgb(var(--color-accent))]" />
                      Found projects…
                    </span>
                    <span>{scanProgress.projectsDetected} projects found</span>
                  </div>
                </>
              )}
              {scanState === 'complete' && scanCompleteMessage && (
                <>
                  <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Scan complete</p>
                  <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">{scanCompleteMessage}</p>
                  <button type="button" onClick={handleStartScan} className="mt-3 rounded bg-[rgb(var(--color-accent))] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90">Scan again</button>
                </>
              )}
              {scanState === 'cancelled' && (
                <p className="text-[12px] text-[rgb(var(--color-text-secondary))]">Scan cancelled.</p>
              )}
              {scanState === 'idle' && (
                <>
                  <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">Ready to scan</p>
                  <p className="mt-1 text-[12px] text-[rgb(var(--color-text-tertiary))]">
                    Last full scan: {(() => {
                      const latest = roots.reduce<string | null>((acc, r) => (!r.lastScannedAt ? acc : (!acc || r.lastScannedAt > acc ? r.lastScannedAt : acc)), null);
                      return latest ? relativeTime(latest) : '—';
                    })()} · {roots.reduce((a, r) => a + r.projectCount, 0)} projects in catalog
                  </p>
                  <button
                    type="button"
                    onClick={handleStartScan}
                    disabled={roots.length === 0}
                    className="mt-3 rounded-[var(--radius-md)] bg-[rgb(var(--color-accent))] px-4 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    Start scan
                  </button>
                </>
              )}
            </div>
          </section>
          )}

          {/* Preferences */}
          <section ref={(el) => { sectionRefs.current['preferences'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Preferences</h2>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              Adjust how runmyrepo behaves when launching and managing projects.
            </p>
            <div className="mt-3 divide-y divide-[rgb(var(--color-border))]/50 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] overflow-hidden">
              <div className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Open in system browser</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">Open web projects in your default browser after launch</p>
                </div>
                <div className="flex w-9 shrink-0 items-center justify-end self-center">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.openInSystemBrowser}
                    onClick={() => saveSetting('openInSystemBrowser', !settings.openInSystemBrowser)}
                    className={`relative box-border m-0 inline-flex h-[18px] w-9 shrink-0 cursor-pointer rounded-full border-0 p-0 transition-colors [-webkit-tap-highlight-color:transparent] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgb(var(--color-accent))] ${settings.openInSystemBrowser ? 'bg-[rgb(var(--color-accent))]' : 'bg-white/10'}`}
                  >
                    <span
                      aria-hidden
                      className={`pointer-events-none absolute top-1/2 left-1 h-4 w-4 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0_/_0.12)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${settings.openInSystemBrowser ? 'translate-x-3' : 'translate-x-0'}`}
                    />
                  </button>
                </div>
              </div>
              <div className={`flex items-center gap-4 px-4 py-3 ${!settings.openInSystemBrowser ? 'opacity-50' : ''}`}>
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Auto-open URL on launch</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    {!settings.openInSystemBrowser ? "Requires 'Open in system browser' to be enabled" : 'Automatically open localhost when the port is detected'}
                  </p>
                </div>
                <div className="flex w-9 shrink-0 items-center justify-end self-center">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoOpenUrlOnLaunch}
                    disabled={!settings.openInSystemBrowser}
                    onClick={() => saveSetting('autoOpenUrlOnLaunch', !settings.autoOpenUrlOnLaunch)}
                    className={`relative box-border m-0 inline-flex h-[18px] w-9 shrink-0 cursor-pointer rounded-full border-0 p-0 transition-colors [-webkit-tap-highlight-color:transparent] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgb(var(--color-accent))] disabled:cursor-not-allowed ${settings.autoOpenUrlOnLaunch ? 'bg-[rgb(var(--color-accent))]' : 'bg-white/10'}`}
                  >
                    <span
                      aria-hidden
                      className={`pointer-events-none absolute top-1/2 left-1 h-4 w-4 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0_/_0.12)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${settings.autoOpenUrlOnLaunch ? 'translate-x-3' : 'translate-x-0'}`}
                    />
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Default editor</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">Preferred editor for &apos;Open in editor&apos; action</p>
                </div>
                <div className="flex shrink-0 items-center self-center">
                  <select
                    value={settings.defaultEditor ?? 'auto'}
                    onChange={(e) => saveSetting('defaultEditor', e.target.value as AppSettings['defaultEditor'])}
                    className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2 text-[12px] text-[rgb(var(--color-text))]"
                  >
                    <option value="auto">Auto-detect</option>
                    <option value="vscode">VS Code</option>
                    <option value="cursor">Cursor</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Theme</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">App appearance</p>
                </div>
                <div className="flex shrink-0 items-center self-center">
                  <select
                    value={settings.theme}
                    onChange={(e) => saveSetting('theme', e.target.value as AppSettings['theme'])}
                    className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2 text-[12px] text-[rgb(var(--color-text))]"
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                    <option value="system">System</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Default scan depth</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">Applied to new scan roots unless overridden</p>
                </div>
                <div className="flex shrink-0 items-center self-center">
                  <select
                    value={settings.defaultMaxDepth}
                    onChange={(e) => saveSetting('defaultMaxDepth', Number(e.target.value))}
                    className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2 text-[12px] text-[rgb(var(--color-text))]"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              </div>
              {(appInfo?.os === 'win32' || (cargoProbe && !cargoProbe.cargoExe)) && (
                <div className="border-t border-[rgb(var(--color-border))]/50 px-4 py-3">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Rust toolchain (Windows)</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    If npm install fails with &quot;cargo&quot; not recognized, set the folder that contains <code className="text-[10px]">cargo.exe</code> (e.g. <code className="text-[10px]">%USERPROFILE%\.cargo\bin</code>).
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={settings.rustCargoBinDir ?? ''}
                      onChange={(e) => setSettings({ ...settings, rustCargoBinDir: e.target.value || null })}
                      onBlur={async () => {
                        await saveSetting('rustCargoBinDir', settings.rustCargoBinDir ?? null);
                      }}
                      placeholder="Path to folder with cargo.exe, or full path to cargo.exe"
                      className="min-w-[200px] flex-1 rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2 py-1.5 font-mono text-[11px] text-[rgb(var(--color-text))]"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (!settings) return;
                        const result = await window.devlauncher.dialog.showOpenDirectory();
                        if (result.cancelled) return;
                        const next = { ...settings, rustCargoBinDir: result.path };
                        setSettings(next);
                        const saved = await window.devlauncher.settings.save(next);
                        if (saved && typeof saved === 'object' && !('error' in saved && (saved as { error?: string }).error)) {
                          setSettings(saved as AppSettings);
                          showToast('Saved');
                        }
                        void window.devlauncher.app.resolveCargoExe().then((r) =>
                          setCargoProbe({ cargoExe: r.cargoExe, source: r.source }),
                        );
                      }}
                      className="rounded border border-[rgb(var(--color-border))] px-2.5 py-1.5 text-[11px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                    >
                      Browse…
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await saveSetting('rustCargoBinDir', null);
                        void window.devlauncher.app.resolveCargoExe().then((r) =>
                          setCargoProbe({ cargoExe: r.cargoExe, source: r.source }),
                        );
                      }}
                      className="rounded border border-[rgb(var(--color-border))] px-2.5 py-1.5 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] hover:bg-white/5"
                    >
                      Clear
                    </button>
                  </div>
                  {cargoProbe && (
                    <p className="mt-2 text-[10px] text-[rgb(var(--color-text-secondary))]">
                      Detected:{' '}
                      {cargoProbe.cargoExe ? (
                        <span className="font-mono text-[rgb(var(--color-success))]">{cargoProbe.cargoExe}</span>
                      ) : (
                        <span className="text-[rgb(var(--color-warning))]">cargo not found — install Rust or set path above</span>
                      )}{' '}
                      <span className="text-[rgb(var(--color-text-tertiary))]">({cargoProbe.source})</span>
                    </p>
                  )}
                </div>
              )}
              <div className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Cache</p>
                  <p className="mt-0.5 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    runmyrepo caches version checks and project analysis to speed up startup.
                  </p>
                    {cacheStats && (
                    <p className="mt-1 text-[11px] text-[rgb(var(--color-text-secondary))]">
                      {cacheStats.total} cached entries
                      {Object.keys(cacheStats.byType).length > 0 &&
                        ` (${Object.entries(cacheStats.byType)
                          .map(([t, n]) => `${t}: ${n}`)
                          .join(', ')})`}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center self-center">
                  <button
                    type="button"
                    disabled={cacheClearing || (cacheStats?.total ?? 0) === 0}
                    onClick={async () => {
                      setCacheClearing(true);
                      await window.devlauncher.cache.clear();
                      await loadCacheStats();
                      setCacheClearing(false);
                      showToast('Cache cleared');
                    }}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {cacheClearing ? 'Clearing…' : 'Clear cache'}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Exclusions */}
          <section ref={(el) => { sectionRefs.current['exclusions'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Path exclusions</h2>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              Folders matching these patterns are skipped during scans. Built-in exclusions can&apos;t be removed.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {BUILTIN_EXCLUSIONS.map((p) => (
                <span key={p} className="rounded-md border border-[rgb(var(--color-border))] bg-white/5 px-2.5 py-1 text-[11px] font-mono text-[rgb(var(--color-text-tertiary))]">
                  {p}
                </span>
              ))}
              {settings.excludePatterns.map((p) => (
                <span key={p} className="flex items-center gap-1 rounded-md border border-[rgb(var(--color-border))] bg-white/5 pl-2.5 pr-1 py-1 text-[11px] font-mono text-[rgb(var(--color-text-secondary))]">
                  {p}
                  <button type="button" onClick={() => removeExclusion(p)} className="rounded p-0.5 hover:bg-white/10" aria-label={`Remove ${p}`}>×</button>
                </span>
              ))}
              {addExclusionVisible ? (
                <span className="flex items-center gap-1 rounded-md border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] pl-2 pr-1 py-1">
                  <input
                    type="text"
                    value={newExclusion}
                    onChange={(e) => setNewExclusion(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') addExclusion(); if (e.key === 'Escape') { setNewExclusion(''); setAddExclusionVisible(false); setExclusionError(null); } }}
                    placeholder="Pattern"
                    className="w-24 bg-transparent text-[11px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:outline-none"
                    autoFocus
                  />
                  <button type="button" onClick={addExclusion} className="text-[11px] text-[rgb(var(--color-accent))] hover:underline">Add</button>
                  <button type="button" onClick={() => { setNewExclusion(''); setAddExclusionVisible(false); setExclusionError(null); }} className="text-[11px] text-[rgb(var(--color-text-tertiary))] hover:underline">×</button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddExclusionVisible(true)}
                  className="rounded-md border border-dashed border-[rgb(var(--color-border))] px-2.5 py-1 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] hover:border-[rgb(var(--color-accent))]/50 hover:text-[rgb(var(--color-accent))]"
                >
                  + Add pattern
                </button>
              )}
            </div>
            {exclusionError && <p className="mt-2 text-[11px] text-[rgb(var(--color-danger))]">{exclusionError}</p>}
          </section>

          {/* Advanced — destructive catalog / full reset */}
          <section ref={(el) => { sectionRefs.current['advanced'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Advanced</h2>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              Irreversible actions for power users. Your project files on disk are never deleted.
            </p>

            <div className="mt-4 space-y-4 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
              <div>
                <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">Clear project catalog</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-secondary))]">
                  Removes every project, launch profile, run history, and setup progress from runmyrepo. Scan roots, preferences, and path exclusions stay as they are. Analysis cache is cleared. Afterward, a new scan will find projects again under those folders on disk — that is normal, not incomplete cleaning.
                </p>
                {catalogDestructiveStep === null && (
                  <button
                    type="button"
                    onClick={() => {
                      setCatalogDestructiveStep('intro');
                      setCatalogConfirmPhrase('');
                      setResetDestructiveStep(null);
                      setResetConfirmPhrase('');
                    }}
                    className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-[rgb(var(--color-warning))]/10"
                  >
                    Clear catalog…
                  </button>
                )}
                {catalogDestructiveStep === 'intro' && (
                  <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/40 bg-[rgb(var(--color-warning))]/08 px-3 py-3">
                    <p className="text-[12px] text-[rgb(var(--color-text))]">
                      This cannot be undone. Any running dev servers started from runmyrepo will be stopped first.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCatalogDestructiveStep('confirm');
                          setCatalogConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] bg-[rgb(var(--color-warning))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-bg))] hover:opacity-90"
                      >
                        Continue
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCatalogDestructiveStep(null);
                          setCatalogConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {catalogDestructiveStep === 'confirm' && (
                  <div className="mt-3 space-y-2">
                    <label className="block text-[11px] font-medium text-[rgb(var(--color-text-secondary))]">
                      Type <span className="font-mono text-[rgb(var(--color-text))]">{CONFIRM_CLEAR_CATALOG}</span> to confirm
                    </label>
                    <input
                      type="text"
                      value={catalogConfirmPhrase}
                      onChange={(e) => setCatalogConfirmPhrase(e.target.value)}
                      autoComplete="off"
                      className="w-full rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2 font-mono text-[12px] text-[rgb(var(--color-text))]"
                      placeholder={CONFIRM_CLEAR_CATALOG}
                    />
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={
                          catalogClearing ||
                          catalogConfirmPhrase.trim().toUpperCase() !== CONFIRM_CLEAR_CATALOG
                        }
                        onClick={async () => {
                          setCatalogClearing(true);
                          try {
                            await window.devlauncher.app.clearProjectCatalog();
                            setCatalogDestructiveStep(null);
                            setCatalogConfirmPhrase('');
                            showToast('Catalog cleared');
                            window.location.reload();
                          } catch {
                            showToast('Could not clear catalog');
                          } finally {
                            setCatalogClearing(false);
                          }
                        }}
                        className="rounded-[var(--radius-md)] bg-[rgb(var(--color-danger))] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {catalogClearing ? 'Clearing…' : 'Clear catalog'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCatalogDestructiveStep(null);
                          setCatalogConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-[rgb(var(--color-border))]/60 pt-4">
                <p className="text-[12px] font-medium text-[rgb(var(--color-danger))]">Reset all app data</p>
                <p className="mt-1 text-[11px] text-[rgb(var(--color-text-secondary))]">
                  Removes scan roots, projects, preferences (back to defaults), and cache — a full factory reset for runmyrepo only.
                </p>
                {resetDestructiveStep === null && (
                  <button
                    type="button"
                    onClick={() => {
                      setResetDestructiveStep('intro');
                      setResetConfirmPhrase('');
                      setCatalogDestructiveStep(null);
                      setCatalogConfirmPhrase('');
                    }}
                    className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-danger))]/50 px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-danger))] hover:bg-[rgb(var(--color-danger))]/10"
                  >
                    Reset all data…
                  </button>
                )}
                {resetDestructiveStep === 'intro' && (
                  <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-danger))]/40 bg-[rgb(var(--color-danger))]/08 px-3 py-3">
                    <p className="text-[12px] text-[rgb(var(--color-text))]">
                      This cannot be undone. Running dev servers will be stopped. You will need to add scan roots and configure preferences again.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setResetDestructiveStep('confirm');
                          setResetConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] bg-[rgb(var(--color-danger))] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90"
                      >
                        Continue
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetDestructiveStep(null);
                          setResetConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {resetDestructiveStep === 'confirm' && (
                  <div className="mt-3 space-y-2">
                    <label className="block text-[11px] font-medium text-[rgb(var(--color-text-secondary))]">
                      Type <span className="font-mono text-[rgb(var(--color-text))]">{CONFIRM_RESET_ALL}</span> to confirm
                    </label>
                    <input
                      type="text"
                      value={resetConfirmPhrase}
                      onChange={(e) => setResetConfirmPhrase(e.target.value)}
                      autoComplete="off"
                      className="w-full rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2 font-mono text-[12px] text-[rgb(var(--color-text))]"
                      placeholder={CONFIRM_RESET_ALL}
                    />
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={
                          resetAllRunning ||
                          resetConfirmPhrase.trim().toUpperCase() !== CONFIRM_RESET_ALL
                        }
                        onClick={async () => {
                          setResetAllRunning(true);
                          try {
                            await window.devlauncher.app.resetAll();
                            setResetDestructiveStep(null);
                            setResetConfirmPhrase('');
                            showToast('App data reset');
                            window.location.reload();
                          } catch {
                            showToast('Could not reset');
                          } finally {
                            setResetAllRunning(false);
                          }
                        }}
                        className="rounded-[var(--radius-md)] bg-[rgb(var(--color-danger))] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {resetAllRunning ? 'Resetting…' : 'Reset all data'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetDestructiveStep(null);
                          setResetConfirmPhrase('');
                        }}
                        className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* About */}
          <section ref={(el) => { sectionRefs.current['supported'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">Supported stacks (one-click run)</h2>
            <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
              These stacks are auto-detected and get a launch command with no manual config.
              10 ecosystems supported. ✓ = end-to-end verified live (clone → install → dev server → HTTP 200).
            </p>
            <div className="mt-3 overflow-hidden rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-[rgb(var(--color-border))] text-left text-[rgb(var(--color-text-tertiary))]">
                    <th className="px-3 py-2 font-medium">Stack</th>
                    <th className="px-3 py-2 font-medium">Examples</th>
                    <th className="px-3 py-2 font-medium">Run command</th>
                  </tr>
                </thead>
                <tbody>
                  {SUPPORTED_STACKS.map((s, i) => (
                    <tr key={`${s.stack}-${i}`} className="border-b border-[rgb(var(--color-border))]/50 last:border-0">
                      <td className="px-3 py-2 font-medium text-[rgb(var(--color-text))] whitespace-nowrap">
                        {s.stack}{s.verified && <span className="ml-1 text-[rgb(var(--color-success))]" title="Verified live (HTTP 200)">✓</span>}
                      </td>
                      <td className="px-3 py-2 text-[rgb(var(--color-text-secondary))]">{s.examples}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-[rgb(var(--color-text-secondary))]">{s.command}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[rgb(var(--color-text-secondary))]">
              <li>• <span className="font-medium text-[rgb(var(--color-text))]">One-click ≠ zero prerequisites.</span> The app detects and issues the run command, but the matching toolchain must be installed (e.g. <span className="font-mono text-[10px]">mvn</span>, <span className="font-mono text-[10px]">ruby/bundler</span>, <span className="font-mono text-[10px]">php/composer</span>, <span className="font-mono text-[10px]">go</span>, <span className="font-mono text-[10px]">docker</span>). Missing tools are surfaced in setup guidance, not installed.</li>
              <li>• <span className="font-medium text-[rgb(var(--color-text))]">Web apps</span> (port-binding) get the full launch + browser-ready experience. <span className="font-medium text-[rgb(var(--color-text))]">CLI/desktop</span> stacks (Rust CLI, .NET desktop, Flutter) run the command but have no HTTP port to probe.</li>
              <li>• <span className="font-medium text-[rgb(var(--color-text))]">Static sites are not one-click</span> — they’re identified but not auto-launched.</li>
            </ul>
          </section>

          <section ref={(el) => { sectionRefs.current['about'] = el; }} className="mt-10 scroll-mt-4">
            <h2 className="text-[13px] font-semibold text-[rgb(var(--color-text))]">About runmyrepo</h2>
            <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 space-y-3">
              <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">runmyrepo</p>
              <dl className="text-[11px] text-[rgb(var(--color-text-secondary))] space-y-1">
                <div><dt className="inline font-medium text-[rgb(var(--color-text-tertiary))]">Version: </dt><dd className="inline">{appInfo?.version ?? '—'}</dd></div>
                <div><dt className="inline font-medium text-[rgb(var(--color-text-tertiary))]">Electron: </dt><dd className="inline">{appInfo?.electron ?? '—'}</dd></div>
                <div><dt className="inline font-medium text-[rgb(var(--color-text-tertiary))]">Node: </dt><dd className="inline">{appInfo?.node ?? '—'}</dd></div>
              </dl>
              <p className="text-[11px] text-[rgb(var(--color-text-secondary))]">A personal project inventory with launch intelligence</p>
              <p className="text-[11px] text-[rgb(var(--color-text-secondary))]">
                Created by{' '}
                <button
                  type="button"
                  onClick={() => window.devlauncher.launch.openUrl(AUTHOR_GITHUB_URL)}
                  className="font-medium text-[rgb(var(--color-accent))] hover:underline"
                >
                  {AUTHOR_NAME}
                </button>
                {AUTHOR_LINKEDIN_URL && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      onClick={() => window.devlauncher.launch.openUrl(AUTHOR_LINKEDIN_URL)}
                      className="font-medium text-[rgb(var(--color-accent))] hover:underline"
                    >
                      LinkedIn
                    </button>
                  </>
                )}
                {' · Open source under the MIT License'}
              </p>
            </div>
            <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-3">
              <p className="text-[11px] font-semibold text-[rgb(var(--color-text-tertiary))] mb-2">Keyboard shortcuts</p>
              <ul className="text-[11px] text-[rgb(var(--color-text-secondary))] space-y-1">
                <li><kbd className="rounded bg-white/10 px-1 font-mono">Ctrl+K</kbd> Command palette</li>
                <li><kbd className="rounded bg-white/10 px-1 font-mono">Ctrl+Enter</kbd> Run / Stop selected project</li>
                <li><kbd className="rounded bg-white/10 px-1 font-mono">Ctrl+,</kbd> Open settings</li>
                <li><kbd className="rounded bg-white/10 px-1 font-mono">Escape</kbd> Close palette / Back to dashboard</li>
              </ul>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  const r = await window.devlauncher.app.checkUpdates();
                  if (r.latest !== r.current && r.downloadUrl) {
                    void window.devlauncher.launch.openUrl(r.downloadUrl);
                  } else {
                    showToast('You’re on the latest version');
                  }
                }}
                className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Check for updates
              </button>
              <button type="button" onClick={() => window.devlauncher.launch.openUrl(REPO_URL)} className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5">GitHub</button>
              <button type="button" onClick={() => window.devlauncher.launch.openUrl(`${REPO_URL}/issues`)} className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5">Report a bug</button>
              <button type="button" onClick={() => window.devlauncher.app.openDataFolder()} className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5">Open data folder</button>
            </div>
          </section>
        </div>
      </div>

      {/* Version footer */}
      <div className="shrink-0 border-t border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-2 text-[10px] text-[rgb(var(--color-text-tertiary))] sm:px-6">
        runmyrepo v{appInfo?.version ?? '—'} · Electron {appInfo?.electron ?? '—'} · Node {appInfo?.node ?? '—'} · SQLite
      </div>

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 rounded-[var(--radius-md)] bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] shadow-lg animate-in fade-in duration-150">
          {toast}
        </div>
      )}
    </div>
  );
}
