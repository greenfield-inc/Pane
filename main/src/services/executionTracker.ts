import { EventEmitter } from 'events';
import type { Logger } from '../utils/logger';
import { GitDiffManager, type GitDiffResult } from './gitDiffManager';
import type { CreateExecutionDiffData, ExecutionDiff } from '../database/models';

interface ExecutionContext {
  sessionId: string;
  worktreePath: string;
  promptMarkerId?: number;
  beforeCommitHash: string;
  executionSequence: number;
  prompt?: string;
}

export class ExecutionTracker extends EventEmitter {
  private activeExecutions: Map<string, ExecutionContext> = new Map();

  constructor(
    private sessionManager: import('./sessionManager').SessionManager,
    private gitDiffManager: GitDiffManager,
    private logger?: Logger
  ) {
    super();
  }

  async startExecution(sessionId: string, worktreePath: string, promptMarkerId?: number, prompt?: string): Promise<void> {
    try {
      console.log(`[ExecutionTracker] Starting execution tracking for session ${sessionId}`);
      this.logger?.verbose(`Starting execution tracking for session ${sessionId}`);

      const executionSequence = await this.sessionManager.getNextExecutionSequence(sessionId);

      // Capture the current commit hash as the starting point
      const ctx = this.sessionManager.getProjectContext(sessionId);
      if (!ctx) {
        throw new Error(`No project context found for session ${sessionId}`);
      }
      const beforeCommitHash = await this.gitDiffManager.getCurrentCommitHash(worktreePath, ctx.commandRunner);
      console.log(`[ExecutionTracker] Starting from commit: ${beforeCommitHash}, sequence: ${executionSequence}`);
      this.logger?.verbose(`Starting from commit: ${beforeCommitHash}`);
      
      const context: ExecutionContext = {
        sessionId,
        worktreePath,
        promptMarkerId,
        beforeCommitHash,
        executionSequence,
        prompt
      };
      
      this.activeExecutions.set(sessionId, context);
      this.emit('execution-started', { sessionId, executionSequence });
      
    } catch (error) {
      this.logger?.error(`Failed to start execution tracking for session ${sessionId}:`, error instanceof Error ? error : undefined);
      throw error;
    }
  }

  /**
   * End execution tracking and capture final diff
   */
  async endExecution(sessionId: string): Promise<void> {
    try {
      console.log(`[ExecutionTracker] Ending execution tracking for session ${sessionId}`);
      const context = this.activeExecutions.get(sessionId);
      if (!context) {
        console.log(`[ExecutionTracker] No active execution found for session ${sessionId}`);
        this.logger?.warn(`No active execution found for session ${sessionId}`);
        return;
      }

      this.logger?.verbose(`Ending execution tracking for session ${sessionId}`);

      const ctx = this.sessionManager.getProjectContext(sessionId);
      if (!ctx) {
        throw new Error(`No project context found for session ${sessionId}`);
      }
      const afterCommitHash = await this.gitDiffManager.getCurrentCommitHash(context.worktreePath, ctx.commandRunner);

      let executionDiff: GitDiffResult;

      // No new commit: capture the working directory diff. Otherwise diff the two commits.
      if (afterCommitHash === context.beforeCommitHash) {
        executionDiff = await this.gitDiffManager.captureWorkingDirectoryDiff(context.worktreePath, ctx.commandRunner);
        this.logger?.verbose(`No changes made during execution`);
      } else {
        executionDiff = await this.gitDiffManager.captureCommitDiff(
          context.worktreePath,
          context.beforeCommitHash,
          afterCommitHash,
          ctx.commandRunner
        );
        this.logger?.verbose(`Captured diff between commits ${context.beforeCommitHash} and ${afterCommitHash}`);
      }

      let commitMessage = '';
      if (afterCommitHash !== context.beforeCommitHash && afterCommitHash !== 'UNCOMMITTED') {
        try {
          commitMessage = (await ctx.commandRunner.execFile('git', ['log', '-1', '--format=%s', '--end-of-options', afterCommitHash], context.worktreePath)).stdout.trim();
          this.logger?.verbose(`Retrieved commit message: ${commitMessage}`);
        } catch (error) {
          this.logger?.warn(`Failed to get commit message: ${error}`);
        }
      }

      // Always create execution diff record
      const diffData: CreateExecutionDiffData = {
        session_id: sessionId,
        prompt_marker_id: context.promptMarkerId,
        execution_sequence: context.executionSequence,
        git_diff: executionDiff.diff,
        files_changed: executionDiff.changedFiles,
        stats_additions: executionDiff.stats.additions,
        stats_deletions: executionDiff.stats.deletions,
        stats_files_changed: executionDiff.stats.filesChanged,
        before_commit_hash: executionDiff.beforeHash,
        after_commit_hash: executionDiff.afterHash,
        commit_message: commitMessage || undefined
      };

      const createdDiff = await this.sessionManager.createExecutionDiff(diffData);

      console.log(`[ExecutionTracker] Created execution diff for session ${sessionId}:`, {
        id: createdDiff.id,
        execution_sequence: createdDiff.execution_sequence,
        files_changed: createdDiff.stats_files_changed,
        commit_message: createdDiff.commit_message,
        after_commit_hash: createdDiff.after_commit_hash
      });

      if (executionDiff.stats.filesChanged > 0) {
        this.logger?.verbose(`Created execution diff ${createdDiff.id}: ${createdDiff.stats_files_changed} files, +${createdDiff.stats_additions} -${createdDiff.stats_deletions}`);
      } else {
        this.logger?.verbose(`Created execution diff ${createdDiff.id} with no changes for execution ${context.executionSequence} in session ${sessionId}`);
      }

      this.emit('execution-completed', {
        sessionId,
        executionSequence: context.executionSequence,
        diffId: createdDiff.id,
        stats: executionDiff.stats
      });

      this.activeExecutions.delete(sessionId);

    } catch (error) {
      this.logger?.error(`Failed to end execution tracking for session ${sessionId}:`, error instanceof Error ? error : undefined);
      this.activeExecutions.delete(sessionId);
      throw error;
    }
  }

  /**
   * Cancel execution tracking (e.g., if Claude Code process fails)
   */
  cancelExecution(sessionId: string): void {
    const context = this.activeExecutions.get(sessionId);
    if (context) {
      this.logger?.verbose(`Cancelling execution tracking for session ${sessionId}`);
      this.activeExecutions.delete(sessionId);
      this.emit('execution-cancelled', { sessionId, executionSequence: context.executionSequence });
    }
  }

  isTracking(sessionId: string): boolean {
    return this.activeExecutions.has(sessionId);
  }

  getExecutionContext(sessionId: string): ExecutionContext | undefined {
    return this.activeExecutions.get(sessionId);
  }
  async getExecutionDiffs(sessionId: string): Promise<ExecutionDiff[]> {
    const diffs = await this.sessionManager.getExecutionDiffs(sessionId);
    return diffs;
  }
}
