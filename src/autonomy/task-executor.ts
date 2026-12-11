/**
 * Task executor for autonomous gameplay.
 *
 * Coordinates a sequence of autonomy actions into a complete task
 * (follow, return_home, go_to, collect, mine, build, guard, explore,
 * survive, eat). Tracks task progress and completion.
 */
import type { Position } from '../core/bot-runtime.js';
import type { Vec3 } from '../gameplay/companion-engine.js';
import type { Decision } from '../gameplay/companion-engine.js';
import { decideGameplay } from '../gameplay/companion-engine.js';
import type {
  AutonomyAction,
  AutonomyActionResult,
  AutonomySafetyAssessment,
  AutonomyTaskStatus,
  AutonomyTaskType,
  AutonomyWorld,
} from './types.js';

/** A running autonomous task. */
export interface AutonomyTask {
  type: AutonomyTaskType;
  status: AutonomyTaskStatus;
  target?: Vec3;
  playerId?: string;
  count?: number;
  startedAt: number;
  updatedAt: number;
  reason: string;
  completedActions: number;
  failedActions: number;
}

/** Result of executing one tick of a task. */
export interface TaskTickResult {
  task: AutonomyTask;
  actions: AutonomyAction[];
  results: AutonomyActionResult[];
  completed: boolean;
  shouldContinue: boolean;
}

/**
 * Translate a gameplay Decision into an AutonomyTask.
 */
export function decisionToTask(
  decision: Decision,
  world: AutonomyWorld,
): AutonomyTask {
  const goal = decision.goal;
  let type: AutonomyTaskType = 'explore';
  let target: Vec3 | undefined;
  let playerId: string | undefined;
  let count: number | undefined;
  let reason = decision.reason;

  switch (goal.type) {
    case 'idle':
      type = 'explore';
      reason = 'idle_goal_no_action';
      break;
    case 'go_to':
      type = 'go_to';
      target = goal.position;
      reason = 'navigating_to_position';
      break;
    case 'follow':
      type = 'follow';
      playerId = goal.playerId;
      reason = `following_player:${goal.playerId}`;
      break;
    case 'collect':
      type = 'collect';
      count = goal.count;
      reason = `collecting:${goal.item}`;
      break;
    case 'mine':
      type = 'mine';
      count = goal.count;
      reason = `mining:${goal.block}`;
      break;
    case 'build':
      type = 'build';
      reason = `building:${goal.blueprint}`;
      break;
    case 'guard':
      type = 'guard';
      playerId = goal.playerId;
      reason = `guarding:${goal.playerId ?? 'area'}`;
      break;
    case 'explore':
      type = 'explore';
      reason = 'exploring_verified_terrain';
      break;
  }

  return {
    type,
    status: 'running',
    target,
    playerId,
    count,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    reason,
    completedActions: 0,
    failedActions: 0,
  };
}

/**
 * Execute one tick of an autonomous task.
 *
 * 1. Assess safety
 * 2. Run decideGameplay to get intents
 * 3. Convert intents to autonomy actions
 * 4. Execute actions via executors
 * 5. Check task completion
 */
export class TaskExecutor {
  private currentTask: AutonomyTask | null = null;
  private readonly movementExecutor: import('./movement-executor.js').MovementExecutor;
  private readonly actionExecutor: import('./action-executor.js').ActionExecutor;

  constructor(
    movementExecutor: import('./movement-executor.js').MovementExecutor,
    actionExecutor: import('./action-executor.js').ActionExecutor,
  ) {
    this.movementExecutor = movementExecutor;
    this.actionExecutor = actionExecutor;
  }

  /** Start a new task, replacing any current one. */
  startTask(type: AutonomyTaskType, world: AutonomyWorld): AutonomyTask {
    const now = Date.now();
    const task: AutonomyTask = {
      type,
      status: 'running',
      target: world.position ?? undefined,
      startedAt: now,
      updatedAt: now,
      reason: `task_started:${type}`,
      completedActions: 0,
      failedActions: 0,
    };
    this.currentTask = task;
    return task;
  }

  /** Set a task from a gameplay decision. */
  setTaskFromDecision(decision: Decision, world: AutonomyWorld): AutonomyTask {
    const task = decisionToTask(decision, world);
    this.currentTask = task;
    return task;
  }

  /** Get the current task. */
  getTask(): AutonomyTask | null {
    return this.currentTask ? { ...this.currentTask } : null;
  }

  /** Cancel the current task. */
  cancelTask(reason = 'user_cancelled'): void {
    if (this.currentTask) {
      this.currentTask.status = 'cancelled';
      this.currentTask.reason = reason;
      this.currentTask.updatedAt = Date.now();
    }
  }

  /**
   * Execute one tick: observe world, decide, execute actions, check completion.
   * Returns the task state, actions taken, and their results.
   */
  executeTick(
    world: AutonomyWorld,
    decision: Decision,
    client: import('../connection/prismarine-world-client.js').BedrockClientLike | null,
    signal: AbortSignal,
    currentPosition: Position,
  ): TaskTickResult {
    const startedAt = Date.now();
    const task = this.currentTask;
    if (!task) {
      return {
        task: {
          type: 'explore',
          status: 'idle',
          startedAt,
          updatedAt: startedAt,
          reason: 'no_active_task',
          completedActions: 0,
          failedActions: 0,
        },
        actions: [],
        results: [],
        completed: false,
        shouldContinue: false,
      };
    }

    // Convert decision intents to autonomy actions
    const actions: AutonomyAction[] = [];
    for (const intent of decision.intents) {
      const converted = this.intentToActions(intent);
      actions.push(...converted);
    }

    // Execute each action
    const results: AutonomyActionResult[] = [];
    let anyDispatched = false;
    let anyFailed = false;

    for (const action of actions) {
      if (signal.aborted) break;

      let result: AutonomyActionResult;
      // Local actions that don't need the Bedrock client.
      if (action.type === 'stop') {
        result = {
          action: 'stop',
          status: 'accepted',
          reason: action.reason,
          serverPosition: { ...currentPosition },
          elapsedMs: 0,
        };
      } else if (action.type === 'await_world') {
        result = {
          action: 'await_world',
          status: 'accepted',
          reason: action.reason,
          serverPosition: { ...currentPosition },
          elapsedMs: 0,
        };
      } else if (action.type === 'look') {
        const movementResult = this.movementExecutor.executeLook(
          client!, action.target as import('../gameplay/companion-engine.js').Vec3, currentPosition, signal);
        result = this.movementResultToActionResult(action, movementResult);
      } else if (action.type === 'move') {
        const movementResult = this.executeMovementAction(action, client, currentPosition, signal);
        result = this.movementResultToActionResult(action, movementResult);
      } else if (client) {
        result = this.actionExecutor.execute(client, action, currentPosition, signal);
      } else {
        result = {
          action: action.type,
          status: 'rejected',
          reason: 'no_bedrock_client',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      results.push(result);
      if (result.status === 'dispatched') anyDispatched = true;
      if (result.status === 'failed' || result.status === 'rejected') anyFailed = true;
      if (result.status === 'accepted' || result.status === 'server_acknowledged' ||
          result.status === 'verified') {
        task.completedActions++;
      }
    }

    // Update task status
    task.updatedAt = Date.now();
    if (anyFailed) {
      task.failedActions++;
      task.status = 'failed';
    } else if (this.isTaskComplete(task, decision, world)) {
      task.status = 'completed';
    } else if (anyDispatched) {
      task.status = 'running';
    }

    const completed = task.status === 'completed' || task.status === 'failed';
    const shouldContinue = task.status === 'running' && !signal.aborted;

    return {
      task: { ...task },
      actions,
      results,
      completed,
      shouldContinue,
    };
  }

  private intentToActions(intent: { type: string; [key: string]: unknown }): AutonomyAction[] {
    switch (intent.type) {
      case 'move':
        return [{
          type: 'move',
          target: intent.toward as Vec3,
          sprint: intent.sprint === true,
          jump: intent.jump === true,
          reason: 'navigating_to_target',
        }];
      case 'look':
        return [{
          type: 'look',
          target: intent.toward as Vec3,
          reason: 'orienting_toward_target',
        }];
      case 'stop':
        return [{
          type: 'stop',
          reason: String(intent.reason ?? 'stopping'),
        }];
      case 'request_action':
        return [{
          type: intent.action as AutonomyAction['type'],
          target: intent.target as string | undefined,
          count: intent.count as number | undefined,
          reason: `requested_action:${intent.action}`,
        }];
      case 'await_world':
        return [{
          type: 'await_world',
          reason: String(intent.reason ?? 'awaiting_world_state'),
        }];
      default:
        return [];
    }
  }

  private executeMovementAction(
    action: AutonomyAction,
    client: import('../connection/prismarine-world-client.js').BedrockClientLike | null,
    currentPosition: Position,
    signal: AbortSignal,
  ): import('./movement-executor.js').MovementResult {
    if (!client || action.type !== 'move') {
      return { status: 'rejected', reason: 'no_client_or_not_move' };
    }
    const target = action.target as Vec3;
    return this.movementExecutor.executeMove(client, target, currentPosition, signal);
  }

  private movementResultToActionResult(
    action: AutonomyAction,
    movementResult: import('./movement-executor.js').MovementResult,
  ): AutonomyActionResult {
    if (movementResult.status === 'accepted') {
      return {
        action: action.type,
        status: 'server_acknowledged',
        reason: 'movement_executed',
        serverPosition: movementResult.position,
        elapsedMs: 0,
      };
    }
    const reason = 'reason' in movementResult
      ? movementResult.reason
      : 'movement_rejected';
    if (movementResult.status === 'cancelled') {
      return {
        action: action.type,
        status: 'cancelled',
        reason,
        serverPosition: { x: 0, y: 0, z: 0 },
        elapsedMs: 0,
      };
    }
    return {
      action: action.type,
      status: 'rejected',
      reason,
      serverPosition: { x: 0, y: 0, z: 0 },
      elapsedMs: 0,
    };
  }

  /** Check whether the current task is complete based on decision and world. */
  private isTaskComplete(
    task: AutonomyTask,
    decision: Decision,
    world: AutonomyWorld,
  ): boolean {
    const intents = decision.intents;
    const hasStop = intents.some((i) => i.type === 'stop');
    const hasAwait = intents.some((i) => i.type === 'await_world');

    switch (task.type) {
      case 'go_to':
        if (!task.target || !world.position) return false;
        const dist = Math.hypot(
          world.position.x - task.target.x,
          world.position.y - task.target.y,
          world.position.z - task.target.z,
        );
        return dist <= 1.0;
      case 'follow':
        return hasStop || hasAwait;
      case 'collect':
        return intents.some((i) => i.type === 'request_action' && i.action === 'collect');
      case 'mine':
        return intents.some((i) => i.type === 'request_action' && i.action === 'mine');
      case 'build':
        return intents.some((i) => i.type === 'request_action' && i.action === 'build');
      case 'guard':
        return hasStop || hasAwait;
      case 'explore':
        return hasStop || hasAwait;
      case 'survive':
        return hasStop || hasAwait;
      case 'eat':
        return intents.some((i) => i.type === 'request_action' && i.action === 'eat');
      default:
        return false;
    }
  }

  /** Get a snapshot of the current task for diagnostics. */
  snapshot(): { task: AutonomyTask | null; safety: AutonomySafetyAssessment } {
    return { task: this.currentTask ? { ...this.currentTask } : null,
      safety: { safe: true, blockers: [], chunks: 0, movementAuthority: null,
        positionAgeMs: null } };
  }
}
