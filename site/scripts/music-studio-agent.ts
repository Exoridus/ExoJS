import type { Page } from 'playwright';

import type { Command } from '../src/music/commands';

interface Context {
  getTools(): Promise<Array<{ name: string }>>;
  executeTool(tool: { name: string }, input: string): Promise<string>;
}

const url = 'http://127.0.0.1:4321/ExoJS/tools/music-studio/?audition';

export const connectStudio = async (page: Page) => {
  if (page.url() === 'about:blank') {
    await page.goto(url);
  }

  if (page.url() !== url) {
    throw Error('Choose a blank page or the local Studio audition page');
  }

  await page.locator('.play').waitFor();
  const session = await page.evaluateHandle(expected => {
    const api = (document as Document & { modelContext?: Context }).modelContext;

    if (!api || location.href !== expected) {
      throw Error('Expected local Studio with WebMCP');
    }

    interface Connection {
      take(id: string): Uint8Array;
      pulse(): void;
      disconnect(): void;
      session(): string;
    }
    let connection: Connection | undefined;
    window.dispatchEvent(
      new CustomEvent('studio-audition', {
        detail(value: Connection) {
          connection = value;
        },
      }),
    );

    if (!connection) {
      throw Error('Studio audition unavailable');
    }

    return { api, connection: connection as Connection };
  }, url);

  const heartbeat = setInterval(() => {
    void session.evaluate(({ connection }) => connection.pulse()).catch(() => clearInterval(heartbeat));
  }, 4000);
  heartbeat.unref();

  const disconnect = async () => {
    clearInterval(heartbeat);
    await session.evaluate(({ connection }) => connection.disconnect());
    await session.dispose();
  };

  page.once('close', () => clearInterval(heartbeat));
  const call = ({ name, ...args }: Command) =>
    session.evaluate(
      async ({ api, connection }, request) => {
        const tool = (await api.getTools()).find(t => t.name === request.name);

        if (!tool || location.href !== request.url) {
          throw Error('Studio tool unavailable');
        }

        const result = JSON.parse(
          await api.executeTool(
            tool,
            JSON.stringify(
              ['capture_audio', 'edit_score', 'select_revision'].includes(request.name)
                ? { ...request.args, session: connection.session() }
                : request.args,
            ),
          ),
        );

        if (result.error) {
          throw Error(result.error);
        }

        return result;
      },
      { name, args, url },
    );

  const audio = async (handle: string) => {
    const data = await session.evaluate(
      ({ connection }, request) => {
        if (location.href !== request.url) {
          throw Error('Studio session changed');
        }

        return (connection.take(request.handle) as Uint8Array & { toBase64(): string }).toBase64();
      },
      { handle, url },
    );

    return { type: 'audio' as const, mimeType: 'audio/wav', data };
  };

  return { call, audio, disconnect };
};
