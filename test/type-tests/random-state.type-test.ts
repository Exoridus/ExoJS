import { Random, type RandomState, RandomStateError } from '@codexo/exojs/math';

const random = new Random(42);
const snapshot: RandomState = random.captureState();
const algorithm: 'xoshiro128**' = snapshot.algorithm;
const version: 1 = snapshot.version;
const first: number = snapshot.words[0];
const roundtrip: unknown = JSON.parse(JSON.stringify(snapshot));
const restored: Random = random.restoreState(roundtrip);
const error: Error = new RandomStateError('Unsupported save');

// @ts-expect-error - a captured state exposes readonly words
snapshot.words[0] = 4;
// @ts-expect-error - a captured state exposes a readonly seed
snapshot.seed = 7;
// @ts-expect-error - state formats cannot silently select another algorithm
const badAlgorithm: RandomState = { ...snapshot, algorithm: 'other' };
// @ts-expect-error - a snapshot has exactly four words
const shortState: RandomState = { ...snapshot, words: [1, 2, 3] };
// @ts-expect-error - snapshot versions are literal, not arbitrary numbers
const newer: RandomState = { ...snapshot, version: 2 };

void [algorithm, version, first, restored, error, badAlgorithm, shortState, newer];
