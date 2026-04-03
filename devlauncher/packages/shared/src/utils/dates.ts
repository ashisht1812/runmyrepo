/**
 * ISO datetime strings for persistence.
 */

export function nowISO(): string {
  return new Date().toISOString();
}

export function parseISO(s: string | null): Date | null {
  if (s == null || s === '') return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
