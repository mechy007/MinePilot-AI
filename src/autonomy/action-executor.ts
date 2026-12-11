/**
 * Action executor for autonomous gameplay.
 *
 * Translates request_action intents (eat, collect, mine, build, guard,
 * explore, escape_water) into real Bedrock packets through the Minecraft
 * adapter. Each action is tracked for server acknowledgment.
 */
import type { BedrockClientLike } from '../connection/prismarine-world-client.js';
import type { Position } from '../core/bot-runtime.js';
import type { Vec3 } from '../gameplay/companion-engine.js';
import type {
  AutonomyAction,
  AutonomyActionResult,
} from './types.js';

/** Client interface required for sending item/block/combat packets. */
export interface ActionPacketClient extends BedrockClientLike {
  queue(packet: string, payload: Record<string, unknown>): void;
}

/** Result of attempting a single game action. */
export type ActionAttempt =
  | { status: 'accepted'; requestId: string }
  | { status: 'rejected'; reason: string }
  | { status: 'unsupported'; reason: string };

/**
 * Executes non-movement game actions: eat, collect, mine, build, guard,
 * explore, escape_water.
 */
export class ActionExecutor {
  private readonly enableEating: boolean;
  private readonly enableMining: boolean;
  private readonly enableBuilding: boolean;
  private readonly requestCounter: { value: number };

  constructor(options: {
    enableEating?: boolean;
    enableMining?: boolean;
    enableBuilding?: boolean;
  } = {}) {
    this.enableEating = options.enableEating ?? true;
    this.enableMining = options.enableMining ?? false;
    this.enableBuilding = options.enableBuilding ?? false;
    this.requestCounter = { value: 0 };
  }

  private nextRequestId(): string {
    return `action_${++this.requestCounter.value}_${Date.now()}`;
  }

  /**
   * Execute an autonomy action. Returns an AutonomyActionResult.
   * The caller must verify server acknowledgment on the next tick.
   */
  execute(
    client: BedrockClientLike,
    action: AutonomyAction,
    currentPosition: Position,
    signal: AbortSignal,
  ): AutonomyActionResult {
    const startedAt = Date.now();

    if (signal.aborted) {
      return {
        action: action.type,
        status: 'cancelled',
        reason: 'action_cancelled',
        elapsedMs: Date.now() - startedAt,
      };
    }

    const sender = client as Partial<ActionPacketClient>;
    if (typeof sender.queue !== 'function') {
      return {
        action: action.type,
        status: 'rejected',
        reason: 'bedrock_client_has_no_packet_queue',
        elapsedMs: Date.now() - startedAt,
      };
    }

    switch (action.type) {
      case 'eat': {
        if (!this.enableEating) {
          return {
            action: 'eat',
            status: 'unsupported',
            reason: 'autonomous_eating_disabled',
            elapsedMs: Date.now() - startedAt,
          };
        }
        const requestId = this.nextRequestId();
        sender.queue('use_item', {
          request_id: requestId,
          slot: 0, // caller should resolve the food slot
          position: { ...currentPosition },
        });
        return {
          action: 'eat',
          status: 'dispatched',
          reason: 'food_use_dispatched_awaiting_server',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'collect': {
        const requestId = this.nextRequestId();
        sender.queue('take_item_entity', {
          request_id: requestId,
          target: action.target ?? 'unknown',
          position: { ...currentPosition },
        });
        return {
          action: 'collect',
          status: 'dispatched',
          reason: 'item_collection_dispatched_awaiting_server',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'mine': {
        if (!this.enableMining) {
          return {
            action: 'mine',
            status: 'unsupported',
            reason: 'autonomous_mining_disabled',
            elapsedMs: Date.now() - startedAt,
          };
        }
        const requestId = this.nextRequestId();
        sender.queue('block_break', {
          request_id: requestId,
          position: action.target as Vec3 ?? { ...currentPosition },
          count: action.count ?? 1,
        });
        return {
          action: 'mine',
          status: 'dispatched',
          reason: 'block_break_dispatched_awaiting_server',
          serverPosition: action.target as Vec3 ?? { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'build': {
        if (!this.enableBuilding) {
          return {
            action: 'build',
            status: 'unsupported',
            reason: 'autonomous_building_disabled',
            elapsedMs: Date.now() - startedAt,
          };
        }
        const requestId = this.nextRequestId();
        sender.queue('block_place', {
          request_id: requestId,
          position: action.target as Vec3 ?? { ...currentPosition },
          block: String(action.target),
        });
        return {
          action: 'build',
          status: 'dispatched',
          reason: 'block_place_dispatched_awaiting_server',
          serverPosition: action.target as Vec3 ?? { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'guard': {
        // Guarding is observational: position near the target player.
        return {
          action: 'guard',
          status: 'accepted',
          reason: 'guard_position_observational_no_packet',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'explore': {
        // Exploration delegates to movement; no separate packet.
        return {
          action: 'explore',
          status: 'accepted',
          reason: 'exploration_delegated_to_movement',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'escape_water': {
        // Escape water by moving upward/outward; delegated to movement.
        return {
          action: 'escape_water',
          status: 'accepted',
          reason: 'water_escape_delegated_to_movement',
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'await_world': {
        return {
          action: 'await_world',
          status: 'accepted',
          reason: action.reason,
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'stop': {
        return {
          action: 'stop',
          status: 'accepted',
          reason: action.reason,
          serverPosition: { ...currentPosition },
          elapsedMs: Date.now() - startedAt,
        };
      }

      case 'move':
      case 'look': {
        // These are handled by MovementExecutor, not here.
        return {
          action: action.type,
          status: 'rejected',
          reason: 'use_movement_executor_for_move_or_look',
          elapsedMs: Date.now() - startedAt,
        };
      }

      default: {
        return {
          action: action.type,
          status: 'rejected',
          reason: `unknown_action_type:${String(action.type)}`,
          elapsedMs: Date.now() - startedAt,
        };
      }
    }
  }
}

/**
 * Check whether a pending dispatched action was acknowledged by the server.
 * This inspects the client for any pending action acknowledgements.
 */
export function checkServerAcknowledgement(
  client: BedrockClientLike | null,
  requestId: string,
): { acknowledged: boolean; success: boolean } {
  // In a real implementation this would inspect pending packet responses.
  // For now, return not-acknowledged so the executor re-evaluates next tick.
  return { acknowledged: false, success: false };
}
