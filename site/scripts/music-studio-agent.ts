import type { Page } from 'playwright';

import type { Command } from '../src/music/commands';

interface Context {
  getTools(): Promise<Array<{ name: string }>>;
  executeTool(tool: { name: string }, input: string): Promise<string>;
}

const url = 'http://127.0.0.1:4321/ExoJS/tools/music-studio/?audition';

export const connectStudio = async (page: Page) => {
  await page.goto(url);
  await page.locator('.play').waitFor();
  const session = await page.evaluateHandle(expected => {
    const api = (document as Document & { modelContext?: Context }).modelContext;

    if (!api || location.href !== expected) {
      throw Error('Expected local Studio with WebMCP');
    }

    let take: ((id: string) => Uint8Array) | undefined;
    window.dispatchEvent(
      new CustomEvent('studio-audition', {
        detail(fn: typeof take) {
          take = fn;
        },
      }),
    );

    if (!take) {
      throw Error('Studio audition unavailable');
    }

    return { api, take };
  }, url);

  const call = ({ name, ...args }: Command) =>
    session.evaluate(
      async ({ api }, request) => {
        const tool = (await api.getTools()).find(t => t.name === request.name);

        if (!tool || location.href !== request.url) {
          throw Error('Studio tool unavailable');
        }

        return JSON.parse(await api.executeTool(tool, JSON.stringify(request.args)));
      },
      { name, args, url },
    );

  const audio = async (handle: string) => {
    const data = await session.evaluate(
      ({ take }, request) => {
        if (location.href !== request.url) {
          throw Error('Studio session changed');
        }

        return (take(request.handle) as Uint8Array & { toBase64(): string }).toBase64();
      },
      { handle, url },
    );

    return { type: 'audio' as const, mimeType: 'audio/wav', data };
  };

  return { call, audio };
};
