import { Application } from '@codexo/exojs';

const app = new Application();

const offlineBanner = document.createElement('p');
offlineBanner.textContent = 'Offline';
const downloadButton = document.createElement('button');
downloadButton.textContent = 'Download';
document.body.append(offlineBanner, downloadButton);

// #region guide:connectivity-ui
app.connectivity.onStateChange.add(state => {
  offlineBanner.hidden = state !== 'offline';
});

app.connectivity.onModeChange.add(mode => {
  downloadButton.disabled = mode === 'offline';
});
// #endregion guide:connectivity-ui
