/**
 * Plain-English "What is this?" explanation from description, stack, and keywords.
 * Heuristics-based for non-developer clarity; no LLM required.
 */

export interface PlainEnglishInput {
  /** GitHub or README description */
  description?: string | null;
  /** Detected stack: Node, Python, Docker, etc. */
  stack?: string[];
  /** Detected frameworks: React, Next.js, FastAPI, etc. */
  frameworks?: string[];
  /** GitHub topics (lowercase) */
  topics?: string[];
}

const LOWER = (s: string) => s.toLowerCase();

/** Returns a short, human-readable explanation of what the project is. */
export function getPlainEnglishExplanation(input: PlainEnglishInput): string | null {
  const desc = (input.description ?? '').trim();
  const stack = input.stack ?? [];
  const frameworks = input.frameworks ?? [];
  const topics = (input.topics ?? []).map(LOWER);
  const combined = LOWER([desc, ...frameworks, ...topics].join(' '));

  // Chat / AI / LLM → ChatGPT-like
  if (
    /\b(chat|chatbot|llm|openai|gpt|claude|ai\s+assistant|conversation)\b/i.test(combined) ||
    topics.some((t) => ['chatbot', 'llm', 'openai', 'gpt', 'ai'].includes(t))
  ) {
    return 'This is a ChatGPT-like app you can run locally. You can chat with AI models in your browser or from the command line.';
  }

  // Dashboard / admin
  if (
    /\b(dashboard|admin\s+panel|admin\s+ui)\b/i.test(combined) ||
    topics.some((t) => ['dashboard', 'admin'].includes(t))
  ) {
    return 'This is a dashboard or admin panel you can run locally to manage data and settings.';
  }

  // API / backend
  if (
    /\b(api\s+server|rest\s+api|backend\s+service)\b/i.test(combined) ||
    (stack.includes('Node') && frameworks.some((f) => /express|fastify|hono/i.test(f))) ||
    (stack.includes('Python') && frameworks.some((f) => /fastapi|flask|django/i.test(f)))
  ) {
    return 'This is a backend API service. Run it locally to power a frontend or test endpoints.';
  }

  // Full-stack app (frontend + backend)
  if (
    frameworks.some((f) => /next|remix|nuxt/i.test(f)) &&
    (stack.length > 1 || /\b(api|backend)\b/i.test(combined))
  ) {
    return 'This is a full-stack web app. Run it to get both the frontend and backend on your machine.';
  }

  // Frontend / UI
  if (
    /\b(frontend|web\s+app|spa|single\s+page)\b/i.test(combined) ||
    frameworks.some((f) => /react|vue|svelte|angular/i.test(f))
  ) {
    return 'This is a web app you can run in your browser. Great for trying a demo or developing the UI.';
  }

  // CLI / tool
  if (/\b(cli|command\s+line|terminal\s+tool)\b/i.test(combined) || topics.some((t) => t === 'cli')) {
    return 'This is a command-line tool. Run it from the terminal to automate tasks or run scripts.';
  }

  // Research / paper / Jupyter (e.g. NeurIPS, arXiv) — Python + notebooks
  if (
    (stack.includes('Python') && (/\bjupyter|notebook|\.ipynb\b/i.test(combined) || frameworks.some((f) => /jupyter|notebook/i.test(f)))) ||
    /\b(neurips|arxiv|paper|conference|spotlight|research)\b/i.test(combined) ||
    topics.some((t) => ['jupyter', 'research', 'paper', 'machine-learning', 'deep-learning'].includes(t))
  ) {
    return 'This is a Python research project with Jupyter notebooks. You can run the notebooks locally to reproduce the paper\'s results.';
  }

  // Skip URL-like descriptions (e.g. "URL: https://lovable.")
  const isUrlLikeDesc =
    (desc.includes('://') && desc.length < 100) || /^URL\s*:\s*/i.test(desc.trim());
  if (isUrlLikeDesc) return null;

  // Fallback: use first sentence of description if it's short and not technical
  if (desc.length > 0 && desc.length < 160 && !/^(npm|yarn|pnpm|pip|docker|git)\b/i.test(desc)) {
    const first = desc.split(/[.!?\n]/)[0]?.trim();
    if (first && first.length >= 20) return `${first}.`;
  }

  return null;
}
