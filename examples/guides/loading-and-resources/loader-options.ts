import { Application } from '@codexo/exojs';
import { IndexedDbStore, type LoaderOptions } from '@codexo/exojs/assets';

// #region guide:loader-options
const loader: LoaderOptions = {
  basePath: '/assets/',
  cache: new IndexedDbStore('my-game'),
};

const app = new Application({ loader });
// #endregion guide:loader-options
