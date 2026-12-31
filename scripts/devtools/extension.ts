interface EventHook<T> {
  addListener(handler: (value: T) => void): void;
}
export interface Port {
  name: string;
  sender?: { url?: string; tab?: { id?: number } };
  postMessage(data: unknown): void;
  disconnect(): void;
  onMessage: EventHook<unknown>;
  onDisconnect: EventHook<Port>;
}
interface DevPanel {
  onHidden: EventHook<void>;
  onShown: EventHook<Window>;
}
interface Api<T> {
  devtools: { inspectedWindow: { tabId: number }; panels: { create: T } };
  tabs: { connect(tab: number, options: { frameId: number; name: string }): Port };
  runtime: {
    connect(options: { name: string }): Port;
    onConnect: EventHook<Port>;
    getURL(path: string): string;
    lastError?: { message: string };
  };
}
declare const browser: Api<(title: string, icon: string, url: string) => Promise<DevPanel>> | undefined;
declare const chrome: Api<(title: string, icon: string, url: string, ready: (panel: DevPanel) => void) => void>;
export const api = typeof browser === 'undefined' ? chrome : browser;

export const createPanel = (ready: (panel: DevPanel) => void) => {
  const args = ['ExoJS', 'mark.svg', 'panel.html'] as const;

  if (typeof browser === 'undefined') {
    chrome.devtools.panels.create(...args, ready);
  } else {
    void browser.devtools.panels.create(...args).then(ready);
  }
};
