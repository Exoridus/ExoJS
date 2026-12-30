/** Facts gathered, each under its own short timeout, after a harness-level smoke failure. */
export interface HarnessFacts {
  /** Harness phase that threw, e.g. `screenshot` or `mount`. */
  phase: string;
  phaseElapsedMs: number;
  /** Examples running at once in this process when the failure was observed. */
  activeExamples: number;
  pageCrashed: boolean;
  pageClosed: boolean;
  /** `null` when the probe itself timed out or threw. */
  shell: { responsive: boolean; frames: number | null; readyState: string | null; iframeExists: boolean | null };
  preview: { reachable: boolean; responsive: boolean; frames: number | null; readyState: string | null; canvasExists: boolean | null };
  console: string[];
  pageErrors: string[];
}

/** Compact verdict that separates the causes a bare Playwright timeout cannot. */
export const classifyHarnessFailure = (facts: HarnessFacts): string => {
  if (facts.pageCrashed || facts.pageClosed) {
    return 'page crashed';
  }

  if (!facts.shell.responsive) {
    return 'shell main thread blocked';
  }

  if (facts.shell.iframeExists === false) {
    return 'iframe never attached';
  }

  if (!facts.preview.reachable) {
    return 'preview frame unreachable';
  }

  if (!facts.preview.responsive) {
    return 'preview main thread blocked';
  }

  if (facts.preview.canvasExists === false) {
    return 'preview has no canvas';
  }

  if (facts.preview.frames === 0) {
    return 'no frames presented';
  }

  return 'page responsive and presenting frames; harness step stalled';
};

export const formatHarnessDiagnostics = (facts: HarnessFacts): string => {
  const { shell, preview } = facts;

  return (
    `diagnosis: ${classifyHarnessFailure(facts)} | phase ${facts.phase} after ${Math.round(facts.phaseElapsedMs)} ms, ` +
    `${facts.activeExamples} example(s) running | shell: ${shell.responsive ? 'responsive' : 'unresponsive'}, ${String(shell.frames)} rAF/500ms, ` +
    `${String(shell.readyState)}, iframe ${String(shell.iframeExists)} | preview: ${preview.reachable ? (preview.responsive ? 'responsive' : 'unresponsive') : 'unreachable'}, ` +
    `${String(preview.frames)} rAF/500ms, ${String(preview.readyState)}, canvas ${String(preview.canvasExists)} | ` +
    `${facts.pageErrors.length} page error(s), ${facts.console.length} console warning(s)/error(s)`
  );
};
