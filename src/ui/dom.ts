/** Small page helpers shared by the shell and the modes. */

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function readPref(k: string, d: string): string {
  try { return localStorage.getItem(`campdawn:${k}`) ?? d; } catch { return d; }
}

export function writePref(k: string, v: string): void {
  try { localStorage.setItem(`campdawn:${k}`, v); } catch { /* storage unavailable */ }
}
