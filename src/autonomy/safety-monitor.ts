/**
 * Safety monitor for autonomous execution.
 *
 * Evaluates vitals, position freshness, chunk availability, and hostile
 * presence before every autonomous action. Critical conditions block all
 * actions except emergency stop.
 */
import type {
  AutonomySafetyAssessment,
  AutonomyConfig,
  AutonomyWorld,
} from './types.js';

const DEFAULT_CONFIG: AutonomyConfig = {
  tickIntervalMs: 250,
  maxRunMs: 120000,
  maxSteps: 40,
  minProgressBlocks: 0.08,
  positionStaleMs: 7000,
  criticalHealth: 6,
  lowHunger: 6,
  enableCombat: false,
  enableMining: false,
  enableBuilding: false,
  enableEating: true,
  emergencyStopOnHostile: true,
};

/** Result of evaluating whether autonomous action is safe. */
export type SafetyVerdict =
  | { allowed: true; reason: 'safe' }
  | { allowed: false; reason: 'critical_health' | 'low_hunger_no_food' | 'low_air'
      | 'stale_position' | 'no_chunks' | 'session_closed' | 'safety_hold'
      | 'hostile_nearby' | 'world_not_spawned' | 'movement_unavailable' };

export class SafetyMonitor {
  private readonly config: AutonomyConfig;
  private wasCritical = false;

  constructor(config: Partial<AutonomyConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Evaluate whether autonomous action is safe right now.
   * Returns blockers when not allowed.
   */
  assess(world: AutonomyWorld): AutonomySafetyAssessment {
    const blockers: string[] = [];

    if (world.sessionClosed) {
      blockers.push('session_closed');
    }
    if (!world.spawned) {
      blockers.push('world_not_spawned');
    }
    if (world.position === null) {
      blockers.push('position_unknown');
    }
    if (world.chunks < 1) {
      blockers.push('no_chunks');
    }
    if (world.movementAuthority === null || world.movementAuthority === 0) {
      blockers.push('movement_unavailable');
    }
    if (world.safetyHold) {
      blockers.push('safety_hold');
    }

    const positionAge = world.positionAgeMs;
    const positionStale =
      positionAge === null ||
      !Number.isFinite(positionAge) ||
      positionAge > this.config.positionStaleMs ||
      world.positionUsable !== true;
    if (positionStale) {
      blockers.push('stale_position');
    }

    const health = world.health;
    const hunger = world.hunger;
    const air = world.air;

    let critical = false;
    if (health !== undefined && health <= this.config.criticalHealth) {
      critical = true;
      blockers.push('critical_health');
    }
    if (air !== undefined && air <= 4) {
      critical = true;
      blockers.push('low_air');
    }
    if (health !== undefined && world.maxHealth !== undefined &&
        world.maxHealth > 0 && health / world.maxHealth <= 0.35) {
      critical = true;
      blockers.push('low_health_ratio');
    }

    const becameCritical = critical && !this.wasCritical;
    const recovered = !critical && this.wasCritical;
    this.wasCritical = critical;

    const hostileNearby = this.config.emergencyStopOnHostile &&
      world.nearbyBlocks?.some((b) => b.hazard === 'lava' || b.hazard === 'void') === true;
    if (hostileNearby) {
      blockers.push('hostile_nearby');
    }

    return {
      safe: blockers.length === 0,
      blockers,
      health,
      hunger,
      positionAgeMs: positionAge,
      chunks: world.chunks,
      movementAuthority: world.movementAuthority,
    };
  }

  /** Whether the bot is in a critical survival state. */
  get isCritical(): boolean {
    return this.wasCritical;
  }

  /** Whether eating is currently recommended (low hunger, food allowed). */
  needsFood(world: AutonomyWorld): boolean {
    if (!this.config.enableEating) return false;
    const hunger = world.hunger;
    return hunger !== undefined && hunger <= this.config.lowHunger;
  }

  /** Whether air is critically low. */
  needsAir(world: AutonomyWorld): boolean {
    const air = world.air;
    return air !== undefined && air <= 4;
  }

  reset(): void {
    this.wasCritical = false;
  }
}
