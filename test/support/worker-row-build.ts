import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  wholeRowRequest,
  type BuildRowGeometry
} from '../../apps/web/src/lib/configurationRowGeometry';

/**
 * #2552: a configuration row as App asks the worker for it, over `adapter`:
 * the one row build (`drawConfigurationRow`) with every body kept, which
 * Assemble, View and the row's health read.
 */
export function workerRowBuild(
  adapter: Pick<ExactKernelAdapter, 'drawConfigurationRow'>
): BuildRowGeometry {
  return (document, rowId) =>
    adapter.drawConfigurationRow(document, rowId, wholeRowRequest());
}
