/**
 * Movement executor for autonomous gameplay.
 *
 * Translates move/look/stop intents into real Bedrock move_player packets
 * through the Minecraft adapter. Each movement is bounded to a single step
 * and reconciled against server position confirmation.
 */
import type { BedrockClientLike } from '../connection/prismarine-world-client.js';
import type { Position } from '../core/bot-runtime.js';
import type { Vec3 } from '../gameplay/companion-engine.js';
import type { AutonomyAction, AutonomyActionResult } from './types.js';

/** Client interface required for sending movement packets. */
export interface MovementPacketClient extends BedrockClientLike {
  queue(packet: string, payload: Record<string, unknown>): void;
}

/** Result of attempting a movement action. */
export type MovementResult =
  | { status: 'accepted'; position: Position }
  | { status: 'rejected'; reason: string }
  | { status: 'cancelled'; reason: string };

/**
 * Executes a single bounded movement step toward a target.
 *
 * Sends a move_player packet at most maxStep blocks toward the target.
 * The caller must verify server position progress on the next tick.
 */
export class MovementExecutor {
  private readonly maxStep: number;
  private readonly legacyMovePlayerAllowed: boolean;

  constructor(options: { maxStep?: number; legacyMovePlayerAllowed?: boolean } = {}) {
    this.maxStep = options.maxStep ?? 0.25;
    this.legacyMovePlayerAllowed = options.legacyMovePlayerAllowed ?? false;
    if (!Number.isFinite(this.maxStep) || this.maxStep <= 0 || this.maxStep > 0.5) {
      throw new RangeError('Unsafe movement step');
    }
  }

  /**
   * Execute a move intent. Returns the queued intermediate position or a
   * rejection reason. The adapter's observe() must be called next to confirm
   * server position.
   */
  executeMove(
    client: BedrockClientLike,
    target: Vec3,
    currentPosition: Position,
    signal: AbortSignal,
  ): MovementResult {
    if (signal.aborted) {
      return { status: 'cancelled', reason: 'movement_cancelled' };
    }

    if (!this.legacyMovePlayerAllowed) {
      return {
        status: 'rejected',
        reason: 'movement_mode_unverified: server_authoritative_player_auth_input_required',
      };
    }

    const sender = client as Partial<MovementPacketClient>;
    if (typeof sender.queue !== 'function') {
      return { status: 'rejected', reason: 'bedrock_client_has_no_packet_queue' };
    }

    const [tx, ty, tz] = [target.x, target.y, target.z];
    const [cx, cy, cz] = [currentPosition.x, currentPosition.y, currentPosition.z];
    if (![tx, ty, tz, cx, cy, cz].every(Number.isFinite)) {
      return { status: 'rejected', reason: 'invalid_movement_coordinates' };
    }

    const dx = tx - cx;
    const dy = ty - cy;
    const dz = tz - cz;
    const distance = Math.hypot(dx, dy, dz);
    if (distance === 0) {
      return { status: 'accepted', position: { ...currentPosition } };
    }
    if (distance < this.maxStep) {
      return { status: 'accepted', position: { ...target } };
    }

    const ratio = this.maxStep / distance;
    const position: Position = {
      x: cx + dx * ratio,
      y: cy + dy * ratio,
      z: cz + dz * ratio,
    };

    const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
    if (signal.aborted) {
      return { status: 'cancelled', reason: 'movement_cancelled' };
    }

    sender.queue('move_player', {
      runtime_id: 0, // filled by adapter from entity observation
      position,
      pitch: 0,
      yaw,
      head_yaw: yaw,
      mode: 'normal',
      on_ground: false,
      ridden_runtime_id: 0,
      teleport: null,
      tick: 0n, // filled by adapter
    });

    return { status: 'accepted', position };
  }

  /** Execute a look intent (rotation only, no position change). */
  executeLook(
    client: BedrockClientLike,
    target: Vec3,
    currentPosition: Position,
    signal: AbortSignal,
  ): MovementResult {
    if (signal.aborted) {
      return { status: 'cancelled', reason: 'look_cancelled' };
    }

    const sender = client as Partial<MovementPacketClient>;
    if (typeof sender.queue !== 'function') {
      return { status: 'rejected', reason: 'bedrock_client_has_no_packet_queue' };
    }

    const dx = target.x - currentPosition.x;
    const dz = target.z - currentPosition.z;
    const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;

    if (signal.aborted) {
      return { status: 'cancelled', reason: 'look_cancelled' };
    }

    sender.queue('move_player', {
      runtime_id: 0,
      position: { ...currentPosition },
      pitch: 0,
      yaw,
      head_yaw: yaw,
      mode: 'normal',
      on_ground: false,
      ridden_runtime_id: 0,
      teleport: null,
      tick: 0n,
    });

    return { status: 'accepted', position: { ...currentPosition } };
  }

  /** Execute a stop intent (halt all movement). */
  executeStop(signal: AbortSignal): MovementResult {
    if (signal.aborted) {
      return { status: 'cancelled', reason: 'stop_cancelled' };
    }
    return { status: 'accepted', position: { x: 0, y: 0, z: 0 } };
  }
}

/**
 * Convert a gameplay Intent into AutonomyAction objects for the executor.
 */
export function intentToAutonomyActions(
  intent: { type: string; [key: string]: unknown },
): AutonomyAction[] {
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

/** Convert an AutonomyActionResult into a MovementResult-compatible shape. */
export function actionResultToMovementResult(
  result: AutonomyActionResult,
): MovementResult {
  if (result.status === 'server_acknowledged' || result.status === 'verified') {
    return { status: 'accepted', position: result.serverPosition ?? { x: 0, y: 0, z: 0 } };
  }
  if (result.status === 'cancelled') {
    return { status: 'cancelled', reason: result.reason };
  }
  return { status: 'rejected', reason: result.reason };
}
