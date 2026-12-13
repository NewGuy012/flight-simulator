interface RadioMessage {
  readonly sender: string;
  readonly text: string;
  readonly untilMs: number;
}

interface RadioState {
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

export function pushRadioCall(
  radio: RadioState,
  category: string,
  sender: string,
  text: string,
  nowMs: number,
  cooldownMs = 8000,
  durationMs = 4200,
  lowPriority = false,
): boolean {
  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(cooldownMs) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return false;
  }
  if (lowPriority && radio.current && nowMs < radio.current.untilMs) return false;
  const readyAt = radio.cooldowns.get(category) ?? -Infinity;
  if (nowMs < readyAt) return false;

  radio.cooldowns.set(category, nowMs + cooldownMs);
  radio.current = { sender, text, untilMs: nowMs + durationMs };
  return true;
}

export function getActiveRadioLine(radio: RadioState, nowMs: number): string | null {
  if (!radio.current || nowMs >= radio.current.untilMs) return null;
  return `${radio.current.sender}: ${radio.current.text}`;
}
