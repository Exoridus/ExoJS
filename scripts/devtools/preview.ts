import { channel } from './protocol.ts';
import { mount } from './ui.ts';

const session = mount(receive => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => receive(data);
  window.postMessage(channel, location.origin, [port2]);

  return { send: cmd => port1.postMessage(cmd), close: () => port1.close() };
});
session(true);
document.addEventListener('visibilitychange', () => session(!document.hidden));
window.addEventListener('pagehide', () => session(false));
