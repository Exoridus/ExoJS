import { api } from './extension.ts';
import { channel, validCommand } from './protocol.ts';

// Only an extension-owned panel can address a tab. No inspected-page data can choose a destination.
api.runtime.onConnect.addListener(panel => {
  const tab = Number(panel.name);

  if (panel.sender?.url !== api.runtime.getURL('panel.html') || !Number.isSafeInteger(tab) || tab <= 0) {
    panel.disconnect();

    return;
  }

  const page = api.tabs.connect(tab, { name: channel, frameId: 0 });
  panel.onMessage.addListener(cmd => {
    if (validCommand(cmd)) {
      page.postMessage(cmd);
    }
  });
  page.onMessage.addListener(raw => {
    if (typeof raw === 'string' && raw.length <= 600000) {
      panel.postMessage(raw);
    }
  });
  panel.onDisconnect.addListener(() => page.disconnect());
  page.onDisconnect.addListener(() => {
    void api.runtime.lastError;
    panel.disconnect();
  });
});
