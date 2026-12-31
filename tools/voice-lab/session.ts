import type { SessionSchema } from '@codexo/exojs-server';

// The dedicated welcome carries only this connection's voice keys. World commands
// and private ticket replies use its ordered NetworkConnection.
export const none = {
  encode: () => null,
  decode: (value: unknown) => {
    if (value !== null) throw new Error('Unsupported action');
    return null;
  },
};

export const schema: SessionSchema<null, null, string[]> = {
  version: 1,
  intent: none,
  sample: none,
  view: {
    encode: keys => keys,
    decode(value) {
      if (!Array.isArray(value) || !value.length || value.length > 3 || !value.every(key => typeof key === 'string' && key.length === 36))
        throw new Error('Invalid pilot assignment');
      return value;
    },
  },
};
