/**
 * Autonomy system types.
 *
 * All autonomous execution is bounded by safety conditions. Every action is
 * reconciled against server-observed state. No action is taken when vitals
 * are critical, position is stale, or chunks are unavailable.
 */
import type { Vec3 } from '../gameplay/companion-engine.js';
import type { Intent } from '../gameplay/companion-engine.js';

/** Every autonomous task must declare what it intends to do. */
export type AutonomyTaskType =
  | 'follow' | 'return_home' | 'go_to' | 'collect' | 'mine'
  | 'build' | 'guard' | 'explore' | 'survive' | 'eat' | 'escape_water';

export type AutonomyTaskStatus =
  | 'idle' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export type AutonomyActionType =
  | 'move' | 'look' | 'stop' | 'eat' | 'collect' | 'mine'
  | 'build' | 'guard' | 'explore' | 'escape_water' | 'await_world';

export type AutonomyActionStatus =
  | 'pending' | 'dispatched' | 'server_acknowledged' | 'verified' | 'failed'
  | 'cancelled' | 'rejected' | 'unsupported' | 'accepted';

export interface AutonomyAction {
  type: AutonomyActionType;
  target?: Vec3 | string;
  count?: number;
  sprint?: boolean;
  jump?: boolean;
  reason: string;
}

/** Result of executing a single autonomous action. */
export interface AutonomyActionResult {
  action: AutonomyActionType;
  status: AutonomyActionStatus;
  reason: string;
  serverPosition?: Vec3;
  elapsedMs: number;
}

/** Safety assessment before executing any autonomous action. */
export interface AutonomySafetyAssessment {
  safe: boolean;
  blockers: string[];
  health?: number;
  hunger?: number;
  positionAgeMs: number | null;
  chunks: number;
  movementAuthority: number | null;
}

/** Configuration for the autonomy engine. */
export interface AutonomyConfig {
  tickIntervalMs: number;
  maxRunMs: number;
  maxSteps: number;
  minProgressBlocks: number;
  positionStaleMs: number;
  criticalHealth: number;
  lowHunger: number;
  enableCombat: boolean;
  enableMining: boolean;
  enableBuilding: boolean;
  enableEating: boolean;
  emergencyStopOnHostile: boolean;
}

/** Default safe configuration. */
export const DEFAULT_AUTONOMY_CONFIG: AutonomyConfig = {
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

/** Observable world state consumed by the autonomy engine. */
export interface AutonomyWorld {
  spawned: boolean;
  position: Vec3 | null;
  dimension: number | null;
  chunks: number;
  health?: number;
  maxHealth?: number;
  hunger?: number;
  air?: number;
  timeOfDay?: number | null;
  isNight?: boolean | null;
  movementAuthority: number | null;
  positionAgeMs: number | null;
  positionUsable: boolean;
  safetyHold: boolean;
  sessionClosed: boolean;
  nearbyPlayers?: Array<{ id: string; name: string; position: Vec3 }>;
  nearbyBlocks?: Array<{ position: Vec3; kind: string; solid?: boolean; hazard?: string }>;
}

/** Snapshot of autonomy engine state for diagnostics/UI. */
export interface AutonomySnapshot {
  active: boolean;
  phase: string;
  reason: string;
  task: AutonomyTaskType | null;
  taskStatus: AutonomyTaskStatus;
  attemptedSteps: number;
  serverVerifiedSteps: number;
  failures: number;
  safety: AutonomySafetyAssessment;
  lastAction?: AutonomyActionResult;
  currentAction?: AutonomyAction;
  maxSteps: number;
  maxRunMs: number;
}

/** Capabilities required for autonomous execution. */
export type AutonomyCapability =
  | 'movement_packets' | 'item_use_packets' | 'block_break_packets'
  | 'block_place_packets' | 'inventory_packets' | 'combat_packets'
  | 'position_verification' | 'chunk_verification';

export interface AutonomyCapabilityReport extends Record<AutonomyCapability, boolean> {
  movement_packets: boolean;
  item_use_packets: boolean;
  block_break_packets: boolean;
  block_place_packets: boolean;
  inventory_packets: boolean;
  combat_packets: boolean;
  position_verification: boolean;
  chunk_verification: boolean;
}

export const DEFAULT_CAPABILITY_REPORT: AutonomyCapabilityReport = {
  movement_packets: false,
  item_use_packets: false,
  block_break_packets: false,
  block_place_packets: false,
  inventory_packets: false,
  combat_packets: false,
  position_verification: false,
  chunk_verification: false,
};

export function missingAutonomyCapabilities(
  report: AutonomyCapabilityReport,
): readonly AutonomyCapability[] {
  return Object.keys(DEFAULT_CAPABILITY_REPORT).filter(
    (cap) => report[cap as AutonomyCapability] !== true,
  ) as AutonomyCapability[];
}

export function assertAutonomySupported(report: AutonomyCapabilityReport): void {
  const missing = missingAutonomyCapabilities(report);
  if (missing.length > 0) {
    throw new Error('Autonomy not supported: ' + missing.join(', '));
  }
}
