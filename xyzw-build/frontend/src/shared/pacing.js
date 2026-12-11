export const SAFE_COMMAND_SPACING_MS = 1500;
export const CAUTIOUS_COMMAND_SPACING_MS = 2500;
export const MAX_ADAPTIVE_SPACING_MS = 30_000;

export function createCommandPacer({ mode = 'normal', initialSpacingMs = SAFE_COMMAND_SPACING_MS } = {}) {
  const state = {
    mode: mode === 'cautious' ? 'cautious' : 'normal',
    spacingMs: Math.max(SAFE_COMMAND_SPACING_MS, Number(initialSpacingMs) || SAFE_COMMAND_SPACING_MS),
    nextCommandAt: 0,
    rateLimitCount: 0,
  };
  return {
    state,
    waitMs(now = Date.now()) {
      return Math.max(0, state.nextCommandAt - now);
    },
    reserve(now = Date.now()) {
      state.nextCommandAt = now + state.spacingMs;
      return state.spacingMs;
    },
    onSuccess() {
      state.rateLimitCount = 0;
      const floor = state.mode === 'cautious' ? CAUTIOUS_COMMAND_SPACING_MS : SAFE_COMMAND_SPACING_MS;
      state.spacingMs = Math.max(floor, Math.floor(state.spacingMs * 0.85));
    },
    onRateLimit() {
      state.rateLimitCount += 1;
      state.spacingMs = Math.min(MAX_ADAPTIVE_SPACING_MS, Math.max(SAFE_COMMAND_SPACING_MS, state.spacingMs * 2));
      return state.spacingMs;
    },
    setMode(mode) {
      state.mode = mode === 'cautious' ? 'cautious' : 'normal';
      state.spacingMs = Math.max(state.spacingMs, state.mode === 'cautious' ? CAUTIOUS_COMMAND_SPACING_MS : SAFE_COMMAND_SPACING_MS);
    },
  };
}
