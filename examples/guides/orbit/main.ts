// #region guide:main
import { mountOrbit } from './orbit';

const canvas = document.createElement('canvas');
document.body.append(canvas);
const settings = { radius: 166, speed: 45 };
const app = await mountOrbit(canvas, 'guide-art/dusk.svg', 'vendor/exojs-assets/media/images/kenney-satellite-c.png', settings);
// #endregion guide:main
