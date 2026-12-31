import { channel, type Command, validCommand } from './protocol.ts';

export interface Observer {
  request(cmd: Command, reply: (raw: string) => void): void;
  detach(): void;
}

/** Explicit loopback development opt-in. The page and all its scripts share one trust boundary. */
export const inspect = (observer: Observer, authorize: () => boolean) => {
  let link: MessagePort | undefined;
  let timer: number | undefined;

  const close = () => {
    clearTimeout(timer);
    link?.close();
    link = undefined;
    observer.detach();
  };

  const attach = (event: MessageEvent) => {
    if (
      window !== window.top ||
      !['localhost', '127.0.0.1'].includes(location.hostname) ||
      location.protocol !== 'http:' ||
      event.source !== window ||
      event.origin !== location.origin ||
      event.data !== channel ||
      event.ports.length !== 1 ||
      !authorize()
    ) {
      return;
    }

    close();
    const port = event.ports[0]!;
    link = port;
    let last = -Infinity;
    let control = -Infinity;
    let capture = -Infinity;

    const renew = () => {
      clearTimeout(timer);
      timer = window.setTimeout(close, 6000);
    };

    renew();

    port.onmessage = ({ data }) => {
      if (port !== link || !validCommand(data)) {
        return;
      }

      if (data === 'stop') {
        close();

        return;
      }

      if (data === 'poll' || data === 'capture') {
        const now = performance.now();

        if (now - last < 60 && data === 'poll') {
          return;
        }

        if (data === 'capture') {
          if (now - capture < 90) {
            return;
          }

          capture = now;
        }

        last = now;
        renew();
      } else {
        const now = performance.now();

        if (now - control < 25) {
          return;
        }

        control = now;
      }

      observer.request(data, raw => {
        if (port === link && raw.length <= 600000) {
          port.postMessage(raw);
        }
      });
    };
  };

  window.addEventListener('message', attach);

  return () => {
    window.removeEventListener('message', attach);
    close();
  };
};
