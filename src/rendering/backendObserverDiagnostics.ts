import { logger } from '#core/Logger';

/** A lifecycle observer cannot veto native recovery or other observers. @internal */
export const reportBackendObserverFailure = (error: unknown): void => {
  logger.error('Render backend lifecycle observer failed.', {
    source: 'rendering',
    error: error instanceof Error ? error : new Error('Backend observer threw a non-Error value.', { cause: error }),
  });
};
