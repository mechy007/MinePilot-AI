/**
 * Autonomous gameplay engine.
 *
 * Main loop: observe world state → assess safety → run decideGameplay →
 * execute actions → verify server acknowledgement → repeat.
 *
 * All execution is bounded by safety conditions. Critical health, stale
 * position, missing chunks, or session closure halt all actions.
 */
import type { BedrockClientLike } from '../connection/prismarine-world-client.js';
import type { BotObservation, Position } from '../core/bot-runtime.js';
import type { Decision, Vec3 } from '../gameplay/companion-engine.js';
import { decideGameplay } from '../gameplay/companion-engine.js';
import type {
  AutonomyAction,
  AutonomyActionResult,
  AutonomyCapabilityReport,
  AutonomyConfig,
  AutonomySnapshot,
  AutonomyTaskStatus,
  AutonomyTaskType,
  AutonomyWorld,
} from './types.js';
import { DEFAULT_AUTONOMY_CONFIG, DEFAULT_CAPABILITY_REPORT } from './types.js';
import { SafetyMonitor } from './safety-monitor.js';
import { MovementExecutor } from './movement-executor.js';
import { ActionExecutor } from './action-executor.js';
import { TaskExecutor } from './task-executor.js';

/** Phase of the autonomy engine lifecycle. */
export type AutonomyPhase =
  | 'idle' | 'arming' | 'observing' | 'deciding' | 'executing'
  | 'verifying' | 'paused' | 'stopped' | 'failed';

/** Options for starting autonomy. */
export interface AutonomyStartOptions {
  goal?: AutonomyTaskType;
  confirmed?: boolean;
}

/** The autonomous engine. Wraps safety, movement, action, and task executors. */
export class AutonomyEngine {
  private readonly config: AutonomyConfig;
  private readonly safetyMonitor: SafetyMonitor;
  private movementExecutor: MovementExecutor;
  private actionExecutor: ActionExecutor;
  private taskExecutor: TaskExecutor;

  private phase: AutonomyPhase = 'idle';
  private reason = 'disabled';
  private active = false;
  private startTime = 0;
  private lastTickTime = 0;
  private stepCount = 0;
  private verifiedStepCount = 0;
  private failureCount = 0;
  private lastAction?: AutonomyActionResult;
  private lastDecision?: Decision;
  private controller: AbortController | null = null;
  private capabilityReport: AutonomyCapabilityReport = { ...DEFAULT_CAPABILITY_REPORT };
  private client: BedrockClientLike | null = null;
  private currentPosition: Position = { x: 0, y: 0, z: 0 };

  constructor(options: {
    config?: Partial<AutonomyConfig>;
    client?: BedrockClientLike | null;
    capabilityReport?: AutonomyCapabilityReport;
  } = {}) {
    this.config = { ...DEFAULT_AUTONOMY_CONFIG, ...options.config };
    this.capabilityReport = options.capabilityReport ?? { ...DEFAULT_CAPABILITY_REPORT };
    this.client = options.client ?? null;

    this.safetyMonitor = new SafetyMonitor(this.config);
    this.movementExecutor = new MovementExecutor({
      maxStep: 0.25,
      legacyMovePlayerAllowed: this.capabilityReport.movement_packets === true,
    });
    this.actionExecutor = new ActionExecutor({
      enableEating: this.config.enableEating,
      enableMining: this.config.enableMining,
      enableBuilding: this.config.enableBuilding,
    });
    this.taskExecutor = new TaskExecutor(this.movementExecutor, this.actionExecutor);
  }

  /** Whether the engine is currently active. */
  get isActive(): boolean {
    return this.active;
  }

  /** Current phase. */
  get currentPhase(): AutonomyPhase {
    return this.phase;
  }

  /** Current capability report. */
  get capabilities(): AutonomyCapabilityReport {
    return { ...this.capabilityReport };
  }

  /** Set the Bedrock client for packet execution. */
  setClient(client: BedrockClientLike | null): void {
    this.client = client;
  }

  /** Update capability report (call after connection/negotiation). */
  setCapabilities(report: AutonomyCapabilityReport): void {
    this.capabilityReport = { ...report };
    this.movementExecutor = new MovementExecutor({
      maxStep: 0.25,
      legacyMovePlayerAllowed: report.movement_packets === true,
    });
    this.actionExecutor = new ActionExecutor({
      enableEating: this.config.enableEating,
      enableMining: report.block_break_packets === true,
      enableBuilding: report.block_place_packets === true,
    });
    this.taskExecutor = new TaskExecutor(this.movementExecutor, this.actionExecutor);
  }

  /** Update the current position from observation. */
  updatePosition(position: Position): void {
    this.currentPosition = { ...position };
  }

  /**
   * Start autonomous execution.
   * Requires confirmed: true and all capabilities present.
   */
  start(options: AutonomyStartOptions = {}): { status: 'accepted' | 'rejected'; reason: string } {
    if (this.active) {
      return { status: 'rejected', reason: 'autonomy_already_active' };
    }
    if (options.confirmed !== true) {
      return { status: 'rejected', reason: 'confirmation_required' };
    }

    const missing = this.missingCapabilities();
    if (missing.length > 0) {
      return { status: 'rejected', reason: 'missing_capabilities:' + missing.join(',') };
    }
    if (!this.client) {
      return { status: 'rejected', reason: 'no_bedrock_client' };
    }

    this.active = true;
    this.phase = 'arming';
    this.reason = 'autonomy_arming';
    this.startTime = Date.now();
    this.lastTickTime = this.startTime;
    this.stepCount = 0;
    this.verifiedStepCount = 0;
    this.failureCount = 0;
    this.lastAction = undefined;
    this.controller = new AbortController();

    const goal = options.goal ?? 'explore';
    this.taskExecutor.startTask(goal, this.worldSnapshot());

    this.phase = 'observing';
    this.reason = `autonomy_started:goal=${goal}`;
    return { status: 'accepted', reason: this.reason };
  }

  /** Stop autonomous execution. */
  stop(reason = 'user_stopped'): { status: 'ok'; reason: string } {
    const wasActive = this.active;
    this.active = false;
    this.phase = 'stopped';
    this.reason = reason;
    this.controller?.abort();
    this.controller = null;
    this.taskExecutor.cancelTask(reason);
    return { status: 'ok', reason: wasActive ? 'autonomy_stopped' : 'autonomy_was_not_active' };
  }

  /** Pause autonomous execution (keeps state, halts actions). */
  pause(reason = 'paused'): void {
    if (!this.active) return;
    this.phase = 'paused';
    this.reason = reason;
    this.controller?.abort();
    this.controller = null;
  }

  /** Resume after pause. */
  resume(): { status: 'accepted' | 'rejected'; reason: string } {
    if (!this.active) {
      return { status: 'rejected', reason: 'autonomy_not_active' };
    }
    if (this.phase !== 'paused') {
      return { status: 'rejected', reason: 'autonomy_not_paused' };
    }
    this.controller = new AbortController();
    this.phase = 'observing';
    this.reason = 'autonomy_resumed';
    return { status: 'accepted', reason: this.reason };
  }

  /**
   * Execute one tick of the autonomy loop.
   * Call this on a fixed interval (e.g. every 250ms).
   */
  async tick(world: AutonomyWorld): Promise<AutonomySnapshot> {
    const now = Date.now();
    if (!this.active) {
      return this.snapshot(world);
    }

    // Safety assessment first
    const safety = this.safetyMonitor.assess(world);
    if (!safety.safe) {
      this.phase = 'paused';
      this.reason = 'safety:' + safety.blockers.join(',');
      this.controller?.abort();
      this.controller = null;
      return this.snapshot(world, safety);
    }

    // Update position from world
    if (world.position) {
      this.updatePosition(world.position);
    }

    // Build goal from current task or default
    const currentTask = this.taskExecutor.getTask();
    let goal: { type: string; [key: string]: unknown };
    if (currentTask && currentTask.status === 'running') {
      goal = { type: currentTask.type, playerId: currentTask.playerId,
        position: currentTask.target, count: currentTask.count };
    } else {
      goal = { type: 'idle' };
    }

    // Decide gameplay
    this.phase = 'deciding';
    const decision = decideGameplay(
      {
        position: this.currentPosition,
        health: world.health,
        maxHealth: world.maxHealth,
        hunger: world.hunger,
        timeOfDay: world.timeOfDay ?? undefined,
        onGround: true,
        inWater: world.nearbyBlocks?.some((b) => b.hazard === 'water') === true,
        players: world.nearbyPlayers?.map((p) => ({ id: p.id, position: p.position })),
        blocks: world.nearbyBlocks?.map((b) => ({
          position: b.position,
          kind: b.kind,
          solid: b.solid,
          hazard: b.hazard as any,
        })),
      },
      goal as any,
    );
    this.lastDecision = decision;

    // Execute actions
    this.phase = 'executing';
    const tickResult = this.taskExecutor.executeTick(
      world,
      decision,
      this.client,
      this.controller!.signal,
      this.currentPosition,
    );

    // Track results
    for (const result of tickResult.results) {
      this.lastAction = result;
      if (result.status === 'server_acknowledged' || result.status === 'verified') {
        this.verifiedStepCount++;
      }
      if (result.status === 'failed' || result.status === 'rejected') {
        this.failureCount++;
      }
    }

    this.stepCount++;
    this.lastTickTime = now;

    // Check for emergency conditions mid-tick
    if (this.safetyMonitor.isCritical) {
      this.phase = 'paused';
      this.reason = 'critical_vitals_pause';
      this.controller?.abort();
      this.controller = null;
    } else if (tickResult.completed) {
      this.phase = 'observing';
      this.reason = 'task_completed';
    } else if (tickResult.shouldContinue) {
      this.phase = 'verifying';
      this.reason = 'awaiting_server_confirmation';
    } else {
      this.phase = 'observing';
      this.reason = tickResult.task.reason;
    }

    return this.snapshot(world, safety);
  }

  /** Get a diagnostic snapshot of engine state. */
  snapshot(world?: AutonomyWorld, safety?: ReturnType<typeof SafetyMonitor.prototype.assess>): AutonomySnapshot {
    const currentTask = this.taskExecutor.getTask();
    const assessment = safety ?? (world ? this.safetyMonitor.assess(world) : {
      safe: false, blockers: ['world_unavailable'],
      chunks: 0, movementAuthority: null,
      positionAgeMs: null,
    });

    return {
      active: this.active,
      phase: this.phase,
      reason: this.reason,
      task: currentTask?.type ?? null,
      taskStatus: currentTask?.status ?? 'idle',
      attemptedSteps: this.stepCount,
      serverVerifiedSteps: this.verifiedStepCount,
      failures: this.failureCount,
      safety: assessment,
      lastAction: this.lastAction ? { ...this.lastAction } : undefined,
      currentAction: this.lastAction ? {
        type: this.lastAction.action,
        target: undefined,
        reason: this.lastAction.reason,
      } : undefined,
      maxSteps: this.config.maxSteps,
      maxRunMs: this.config.maxRunMs,
    };
  }

  /** List capabilities still missing for autonomy. */
  missingCapabilities(): string[] {
    const missing: string[] = [];
    if (!this.capabilityReport.movement_packets) missing.push('movement_packets');
    if (!this.capabilityReport.position_verification) missing.push('position_verification');
    if (!this.capabilityReport.chunk_verification) missing.push('chunk_verification');
    if (this.config.enableEating && !this.capabilityReport.item_use_packets) {
      missing.push('item_use_packets');
    }
    if (this.config.enableMining && !this.capabilityReport.block_break_packets) {
      missing.push('block_break_packets');
    }
    if (this.config.enableBuilding && !this.capabilityReport.block_place_packets) {
      missing.push('block_place_packets');
    }
    return missing;
  }

  /** Get runtime budget remaining. */
  getBudgetRemaining(): { ms: number; steps: number } {
    if (!this.active) {
      return { ms: this.config.maxRunMs, steps: this.config.maxSteps };
    }
    const elapsed = Date.now() - this.startTime;
    return {
      ms: Math.max(0, this.config.maxRunMs - elapsed),
      steps: Math.max(0, this.config.maxSteps - this.stepCount),
    };
  }

  private worldSnapshot(): AutonomyWorld {
    return {
      spawned: false,
      position: { ...this.currentPosition },
      dimension: null,
      chunks: 0,
      movementAuthority: null,
      positionAgeMs: null,
      positionUsable: false,
      safetyHold: false,
      sessionClosed: false,
    };
  }
}
