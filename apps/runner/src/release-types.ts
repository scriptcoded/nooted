import type { TrackedRequest } from './state.ts'

/**
 * What a release attempt came to. `release.ts` decides (gates, protected paths, tests, merge, push);
 * the orchestrator turns the outcome into Nooted side effects (comment, status) and teardown.
 */
export type ReleaseOutcome =
  /** Merged and pushed. */
  | { kind: 'released'; commit: string; message: string }
  /** Dry run: every step but merge/push ran. */
  | { kind: 'dry_run'; message: string }
  /** A gate or check failed before anything was merged. The request goes back to In progress / review. */
  | { kind: 'gate_failed'; message: string }
  /** The default branch conflicts with the change. Nothing in the worktree changed; a round has to resolve it. */
  | { kind: 'conflict'; message: string; paths: string[] }
  /** Something needs a person: rejected push, unexpected failure. Nothing more happens until they respond. */
  | { kind: 'needs_attention'; message: string }
  /** Merged locally but the push failed transiently; the next tick retries only the push. */
  | { kind: 'push_pending'; message: string }

export type ReleaseOptions = {
  dryRun: boolean
  /** True when state is `push_pending`: skip gates and merge, retry the push only. */
  resumePush?: boolean
  /** Told when the release reaches a step worth reporting (the manifest test, then merge and push). Must not throw. */
  onStage?: (stage: 'testing' | 'releasing') => void
  /** Called before dependencies are installed again after a merge; stops the request's dev server. */
  stopServer?: () => Promise<void>
}

export type ReleaseFn = (request: TrackedRequest, options: ReleaseOptions) => Promise<ReleaseOutcome>
