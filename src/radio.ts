export interface RadioMessage {
  readonly sender: string;
  readonly text: string;
  readonly untilMs: number;
}

export interface RadioState {
  current: RadioMessage | null;
  cooldowns: Map<string, number>;
}

export function createRadioState(): RadioState {
  return {
    current: null,
    cooldowns: new Map(),
  };
}

export function resetRadio(radio: RadioState): void {
  radio.current = null;
  radio.cooldowns.clear();
}

/**
 * Posts a procedural ATC/LSO/AWACS callout when category cooldown allows.
 * Returns true if the callout was accepted (so audio can play a VHF squelch).
 */
export function pushRadioCall(
  radio: RadioState,
  category: string,
  sender: string,
  text: string,
  nowMs: number,
  cooldownMs = 8000,
  durationMs = 4200,
): boolean {
  const readyAt = radio.cooldowns.get(category) ?? 0;
  if (nowMs < readyAt) return false;

  radio.cooldowns.set(category, nowMs + cooldownMs);
  radio.current = { sender, text, untilMs: nowMs + durationMs };
  return true;
}

export function getActiveRadioLine(radio: RadioState, nowMs: number): string | null {
  if (!radio.current || nowMs >= radio.current.untilMs) return null;
  return `${radio.current.sender}: ${radio.current.text}`;
}
