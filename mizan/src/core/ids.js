// Unique id generation. Ids look like "tx_lq3k9a01x7f2" (prefix + time + counter + random).

let counter = 0;

export function uid(prefix = 'id') {
  counter = (counter + 1) % 1296;
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${prefix}_${time}${counter.toString(36).padStart(2, '0')}${rand}`;
}

/** Deterministic id factory for tests and demo data: makeSeqUid('t') -> t_1, t_2 ... */
export function makeSeqUid(seed = '') {
  let n = 0;
  return (prefix = 'id') => {
    n += 1;
    return `${prefix}_${seed}${n}`;
  };
}
