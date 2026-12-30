import { missingPageQuery } from '../lib/not-found';
import { GlobalSearchPanel } from './GlobalSearch';

export const MissingPageSearch = ({ baseUrl }: { baseUrl: string }): JSX.Element => {
  let channel = 'this website build';

  if (baseUrl === '/ExoJS/') {
    channel = 'latest stable';
  } else if (baseUrl === '/ExoJS/next/') {
    channel = 'Next';
  }

  return (
    <div>
      <p>Search {channel}, or choose another available version. Opening a result is an explicit navigation.</p>
      <GlobalSearchPanel baseUrl={baseUrl} initialQuery={missingPageQuery(window.location.pathname)} />
    </div>
  );
};
