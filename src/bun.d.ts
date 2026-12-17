declare module 'bun:test' {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;

  interface Matchers<T> {
    readonly not: Matchers<T>;
    toBe(expected: T): void;
    toBeCloseTo(expected: number, numDigits?: number): void;
    toBeDefined(): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toBeNull(): void;
    toContain(expected: T extends readonly (infer U)[] ? U : T extends string ? string : unknown): void;
    toEqual(expected: T): void;
  }

  export function expect<T>(actual: T): Matchers<T>;
}

declare namespace Bun {
  export function file(path: string): { text(): Promise<string> };
  export class Glob {
    constructor(pattern: string);
    scanSync(root?: string): Iterable<string>;
  }
  export function build(opts: { entrypoints: string[]; minify?: boolean }): Promise<{
    success: boolean;
    outputs: { path: string }[];
  }>;
}

interface ImportMeta {
  hot?: { dispose(cb: () => void): void };
}
