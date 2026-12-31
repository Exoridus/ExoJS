import { api } from './extension.ts';
import { channel } from './protocol.ts';
import { mount } from './ui.ts';

const id = api.devtools.inspectedWindow.tabId;
const bus = new BroadcastChannel(channel + id);
const session = mount((receive, disconnect) => {
  const port = api.runtime.connect({ name: String(id) });
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(() => {
    void api.runtime.lastError;
    disconnect();
  });

  return { send: cmd => port.postMessage(cmd), close: () => port.disconnect() };
});
bus.onmessage = ({ data }) => session(data === true);
bus.postMessage('ready');
window.addEventListener('pagehide', () => {
  session(false);
  bus.close();
});
