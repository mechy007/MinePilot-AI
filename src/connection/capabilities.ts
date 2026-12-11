export type TransportCapability = 'microsoft_auth' | 'xbox_friend_discovery' | 'bedrock_join' | 'spawn_confirmation';
export const REQUIRED_CONNECTION_CAPABILITIES: readonly TransportCapability[] = Object.freeze([
  'microsoft_auth', 'xbox_friend_discovery', 'bedrock_join', 'spawn_confirmation'
]);
export type TransportCapabilityReport = Readonly<Record<TransportCapability, boolean>>;
export const UNIMPLEMENTED_TRANSPORT_CAPABILITIES: TransportCapabilityReport = Object.freeze({
  microsoft_auth: false,
  xbox_friend_discovery: false,
  bedrock_join: false,
  spawn_confirmation: false
});
export function missingConnectionCapabilities(report: TransportCapabilityReport): readonly TransportCapability[] {
  return REQUIRED_CONNECTION_CAPABILITIES.filter(capability => report[capability] !== true);
}
export function assertLiveConnectionSupported(report: TransportCapabilityReport): void {
  const missing = missingConnectionCapabilities(report);
  if (missing.length > 0) throw new Error('Live Bedrock connection unavailable: ' + missing.join(', '));
}

/** Capabilities required for autonomous gameplay execution. */
export type AutonomyCapability =
  | 'movement_packets' | 'item_use_packets' | 'block_break_packets'
  | 'block_place_packets' | 'inventory_packets' | 'combat_packets'
  | 'position_verification' | 'chunk_verification';

export const REQUIRED_AUTONOMY_CAPABILITIES: readonly AutonomyCapability[] = Object.freeze([
  'movement_packets', 'position_verification', 'chunk_verification'
]);

export type AutonomyCapabilityReport = Readonly<Record<AutonomyCapability, boolean>>;

export const DEFAULT_AUTONOMY_CAPABILITIES: AutonomyCapabilityReport = Object.freeze({
  movement_packets: false,
  item_use_packets: false,
  block_break_packets: false,
  block_place_packets: false,
  inventory_packets: false,
  combat_packets: false,
  position_verification: false,
  chunk_verification: false,
});

export function missingAutonomyCapabilities(report: AutonomyCapabilityReport): readonly AutonomyCapability[] {
  return REQUIRED_AUTONOMY_CAPABILITIES.filter(capability => report[capability] !== true);
}

export function assertAutonomySupported(report: AutonomyCapabilityReport): void {
  const missing = missingAutonomyCapabilities(report);
  if (missing.length > 0) {
    throw new Error('Autonomy not supported: ' + Array.from(missing).join(', '));
  }
}

export function autonomyCapabilitySummary(report: AutonomyCapabilityReport): {
  supported: number; total: number; missing: string[];
} {
  const allCapabilities = Object.keys(DEFAULT_AUTONOMY_CAPABILITIES) as AutonomyCapability[];
  const missing = allCapabilities.filter(capability => report[capability] !== true);
  const supported = Object.values(report).filter(Boolean).length;
  return { supported, total: allCapabilities.length, missing };
}
