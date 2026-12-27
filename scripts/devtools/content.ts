import { api } from './extension.ts';
import { channel, validCommand } from './protocol.ts';

api.runtime.onConnect.addListener(port => {
  if (port.name !== channel || window !== window.top) {
    return;
  }

  const { port1, port2 } = new MessageChannel();
  let credits = 0;
  port.onMessage.addListener(cmd => {
    if (!validCommand(cmd)) {
      return;
    }

    if (cmd === 'poll' || cmd === 'capture') {
      credits = Math.min(2, credits + 1);
    }

    port1.postMessage(cmd);
  });

  port1.onmessage = ({ data }) => {
    if (credits && typeof data === 'string' && data.length <= 600000) {
      credits--;
      port.postMessage(data);
    }
  };

  port.onDisconnect.addListener(() => {
    port1.postMessage('stop');
    port1.close();
  });
  window.postMessage(channel, location.origin, [port2]);
});
