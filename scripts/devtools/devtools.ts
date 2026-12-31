import { api, createPanel } from './extension.ts';
import { channel } from './protocol.ts';

createPanel(panel => {
  const bus = new BroadcastChannel(channel + api.devtools.inspectedWindow.tabId);
  let visible = false;
  panel.onShown.addListener(() => {
    visible = true;
    bus.postMessage(true);
  });
  panel.onHidden.addListener(() => {
    visible = false;
    bus.postMessage(false);
  });
  bus.onmessage = () => bus.postMessage(visible);
});
