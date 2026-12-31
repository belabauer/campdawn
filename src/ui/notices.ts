/** The progress and error lines at the top of the panel. */
import { $ } from './dom.ts';

export function showProgress(msg: string | null): void {
  const el = $('progress');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}

export function showError(msg: string | null): void {
  const el = $('error');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}
