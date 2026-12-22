export type Lang = 'python' | 'javascript' | 'typescript' | 'java' | 'cpp' | 'c';

/** k: n number, s string/char, b boolean, 0 null-ish, f opaque */
export type Prim = { k: 'n' | 's' | 'b' | '0' | 'f'; v: string };
export type Ref = { r: string };
export type Val = Prim | Ref;

export type HeapObj =
  | { kind: 'obj'; type: string; items: [string, Val][]; plain?: boolean; size?: number }
  | { kind: 'list' | 'set'; type: string; items: Val[]; size?: number }
  | { kind: 'map'; type: string; items: [Val, Val][]; size?: number };

export type Frame = { name: string; line: number; vars: [string, Val][]; id: string };
export type StepEvent = 'line' | 'call' | 'return' | 'exception';
export type Step = {
  line: number;
  event: StepEvent;
  frames: Frame[];
  heap: Record<string, HeapObj>;
  /** Text printed since the previous step. */
  out: string;
  ret?: Val;
};
export type TraceError = { kind: 'compile' | 'runtime' | 'setup'; message: string; line?: number | null };
export type Trace = {
  steps: Step[];
  error: TraceError | null;
  truncated: 'steps' | 'time' | null;
  /** Output printed after the last recorded step. */
  tail: string;
  ms?: number;
};

export const isRef = (v: Val | undefined): v is Ref => !!v && 'r' in v;
