/**
 * MinePilot bounded autonomy module.
 *
 * Provides automatic gameplay execution with safety boundaries:
 * observe → decide → execute → verify.
 *
 * All actions are gated on server-observed state and safety conditions.
 * Critical health, stale position, missing chunks, or session closure
 * halt all autonomous actions.
 */

export type {
  AutonomyTaskType,
  AutonomyTaskStatus,
  AutonomyActionType,
  AutonomyActionStatus,
  AutonomyAction,
  AutonomyActionResult,
  AutonomySafetyAssessment,
  AutonomyConfig,
  AutonomyWorld,
  AutonomySnapshot,
  AutonomyCapability,
  AutonomyCapabilityReport,
  DEFAULT_AUTONOMY_CONFIG,
  DEFAULT_CAPABILITY_REPORT,
  missingAutonomyCapabilities,
  assertAutonomySupported,
} from './types.js';

export { SafetyMonitor } from './safety-monitor.js';
export { MovementExecutor, intentToAutonomyActions, type MovementPacketClient } from './movement-executor.js';
export { ActionExecutor, type ActionPacketClient } from './action-executor.js';
export { TaskExecutor, decisionToTask, type AutonomyTask } from './task-executor.js';
export { AutonomyEngine, type AutonomyPhase, type AutonomyStartOptions } from './autonomy-engine.js';
