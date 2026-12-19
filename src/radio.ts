interface RadioMessage {
  readonly sender: string;
  readonly text: string;
  readonly untilMs: number;
}

interface QueuedRadioLine {
  readonly sender: string;
  readonly text: string;
  readonly atMs: number;
  readonly durationMs: number;
}

interface RadioState {
  current: RadioMessage | null;
  cooldowns: Map<string, number>;
  queue: QueuedRadioLine[];
  commsLost: boolean;
}

export function createRadioState(): RadioState {
  return {
    current: null,
    cooldowns: new Map(),
    queue: [],
    commsLost: false,
  };
}

export function resetRadio(radio: RadioState): void {
  radio.current = null;
  radio.cooldowns.clear();
  radio.queue.length = 0;
  radio.commsLost = false;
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
  if (!Number.isFinite(nowMs) || !Number.isFinite(cooldownMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return false;
  }
  if (lowPriority && radio.current && nowMs < radio.current.untilMs) return false;
  const readyAt = radio.cooldowns.get(category) ?? -Infinity;
  if (nowMs < readyAt) return false;

  radio.cooldowns.set(category, nowMs + cooldownMs);
  radio.current = { sender, text, untilMs: nowMs + durationMs };
  return true;
}

export function queueRadioSequence(
  radio: RadioState,
  category: string,
  lines: readonly {
    readonly sender: string;
    readonly text: string;
    readonly delayMs: number;
    readonly durationMs?: number;
  }[],
  nowMs: number,
  cooldownMs = 25000,
): boolean {
  if (!Number.isFinite(nowMs) || !Number.isFinite(cooldownMs) || lines.length === 0) return false;
  const readyAt = radio.cooldowns.get(category) ?? -Infinity;
  if (nowMs < readyAt) return false;

  radio.cooldowns.set(category, nowMs + cooldownMs);
  for (const line of lines) {
    const delay = Number.isFinite(line.delayMs) && line.delayMs > 0 ? line.delayMs : 0;
    const dur =
      line.durationMs !== undefined && Number.isFinite(line.durationMs) && line.durationMs > 0 ? line.durationMs : 4200;
    radio.queue.push({
      sender: line.sender,
      text: line.text,
      atMs: nowMs + delay,
      durationMs: dur,
    });
  }
  radio.queue.sort((a, b) => a.atMs - b.atMs);
  if (radio.queue.length > 32) radio.queue.length = 32;
  return true;
}

export function stepRadioQueue(radio: RadioState, nowMs: number): RadioMessage | null {
  if (!Number.isFinite(nowMs) || radio.queue.length === 0) return null;
  let played: RadioMessage | null = null;
  while (radio.queue.length > 0 && radio.queue[0].atMs <= nowMs) {
    const next = radio.queue.shift()!;
    played = { sender: next.sender, text: next.text, untilMs: nowMs + next.durationMs };
    radio.current = played;
  }
  return played;
}

export function getActiveRadioLine(radio: RadioState, nowMs: number): string | null {
  if (!radio.current || !Number.isFinite(nowMs) || nowMs >= radio.current.untilMs) {
    return radio.commsLost ? 'NORDO: *kssshhh* (SQK 7600 — watch VLY Tower Aldis lamp)' : null;
  }
  if (radio.commsLost && radio.current.sender !== 'SQUAWK' && radio.current.sender !== 'WARN') {
    return 'STATIC: *kssshhh* (SQK 7600 LOST COMMS — watch Tower light gun)';
  }
  return `${radio.current.sender}: ${radio.current.text}`;
}
