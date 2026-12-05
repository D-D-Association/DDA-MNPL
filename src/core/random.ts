export interface RandomState { rng: number }

export function random(state: RandomState): number {
  let value = state.rng += 0x6D2B79F5;
  state.rng >>>= 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 4294967296;
}

export function dice(state: RandomState): [number, number] {
  return [Math.floor(random(state) * 6) + 1, Math.floor(random(state) * 6) + 1];
}

export function shuffle<T>(state: RandomState, values: readonly T[]): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random(state) * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
