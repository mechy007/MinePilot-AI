export interface MinecraftAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  observe(): Promise<{ position: { x: number; y: number; z: number }; health: number; hunger: number }>;
  moveToward(target: { x: number; y: number; z: number }, signal: AbortSignal): Promise<void>;
  breakBlock(position: { x: number; y: number; z: number }, signal: AbortSignal): Promise<void>;
  placeBlock(position: { x: number; y: number; z: number }, block: string, signal: AbortSignal): Promise<void>;
  useItem(slot: number, signal: AbortSignal): Promise<void>;
  collectItem(target: string, signal: AbortSignal): Promise<void>;
  attack(target: string, signal: AbortSignal): Promise<void>;
  dropItem(slot: number, count: number, signal: AbortSignal): Promise<void>;
  selectHotbarSlot(slot: number, signal: AbortSignal): Promise<void>;
}
// The real Bedrock implementation is intentionally deferred until protocol 2225,
// NetherNet and same-phone world joining are validated on a physical device.
