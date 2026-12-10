// Shared results within one derive pass (SPEC §6.13). derive() opens a scope for its state object while one of its
// getters computes; inside that scope a pure ledger or domain function called again with the SAME state object and
// the same arguments returns the result it computed first (net worth, liquidity, zakat, the portfolio and the goals
// all read the same balances and positions, and liquidity reads the same zakat, debts and purification as the
// dashboard), instead of computing it again. Outside a scope, or for any other state object (a filtered copy, the
// state of another derive), every call computes as before. A scope lives only while a getter runs, and each derive
// object has its own memo, so a later derive of the same state (after an in-place change, in tests) starts fresh.
// The cached values are the functions' own results: callers read them and never change them.

let active = null; // the memo of the derive pass whose getter is computing now, else null

/** A fresh memo for one derive pass of `state`. */
export function createMemo(state) {
  return { state, values: new Map() };
}

/** Runs compute() with `memo` as the active scope (nested scopes restore the outer one, also after an error). */
export function withMemo(memo, compute) {
  const outer = active;
  active = memo;
  try {
    return compute();
  } finally {
    active = outer;
  }
}

/** True while a derive pass of this very state object is computing (its results can be shared). */
export function inMemo(state) {
  return active !== null && active.state === state;
}

/**
 * compute() once per key while a scope of this very state object is active (the key must name the function and
 * every argument besides the state); a plain compute() otherwise.
 */
export function memoized(state, key, compute) {
  const memo = active;
  if (memo === null || memo.state !== state) return compute();
  if (memo.values.has(key)) return memo.values.get(key);
  const value = compute();
  memo.values.set(key, value);
  return value;
}
