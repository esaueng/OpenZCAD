import type { E2eeProjectEnvelopeRecord } from '@openzcad/shared';
import type { ProjectInfoBody } from '@openzcad/crypto';
import { isRateLimitError } from '../rateLimit';
import {
  createEncryptedProjectStore,
  type EncryptedProjectContext
} from './encryptedProjectStore';
import {
  ProjectGroupApiError,
  type ProjectGroupsApi,
  type ProjectMemberLists
} from './projectGroups';
import { SHELF_PAGE, type ShelfItem } from './shelfProtocol';

/**
 * A page answers every current read of a card or none of them, so a card
 * that ends up read individually never pays for the same read twice.
 */
function complete(item: ShelfItem): boolean {
  return (
    !!item.group?.group &&
    !!item.authority?.authority &&
    Array.isArray(item.leaves?.leaves) &&
    !!item.keys?.wraps?.length &&
    !!item.archives?.archives?.length
  );
}

/** Each pass belongs to one open account view. Start a page only when a
 * verification slot reaches it. The first four visible cards needn't wait
 * for the rest of the page, and a rate limit stops subsequent pages. */
export function shelfVerifier(
  records: readonly E2eeProjectEnvelopeRecord[],
  ctx: EncryptedProjectContext,
  members: (api: ProjectGroupsApi) => ProjectMemberLists,
  requireCurrent: () => void,
  /** The account view's own verifier, over the individual routes. */
  individually: (record: E2eeProjectEnvelopeRecord) => Promise<ProjectInfoBody>
) {
  const { groups } = ctx;
  const fresh = groups.api;
  let supported = true;
  const pages = new Map<
    E2eeProjectEnvelopeRecord,
    () => Promise<ShelfItem[]>
  >();
  for (let start = 0; start < records.length;) {
    const page = records.slice(start, start + (start === 0 ? 4 : SHELF_PAGE));
    start += page.length;
    let pending: Promise<ShelfItem[]> | undefined;
    const load = async () => {
      if (!supported || !fresh.shelf) return [];
      try {
        const response = await fresh.shelf(page);
        if (
          response.userId !== groups.account.userId ||
          !Array.isArray(response.items)
        )
          return [];
        return response.items;
      } catch (error) {
        if (isRateLimitError(error)) throw error;
        if (
          error instanceof ProjectGroupApiError &&
          [404, 405, 501, 502].includes(error.status)
        )
          supported = false;
        return [];
      }
    };
    for (const record of page) pages.set(record, () => (pending ??= load()));
  }

  return async (record: E2eeProjectEnvelopeRecord) => {
    requireCurrent();
    const load = pages.get(record);
    pages.delete(record);
    const items = await load?.();
    requireCurrent();
    const { projectId, keyEpoch } = record;
    const item = items?.find(
      (entry) => entry?.projectId === projectId && entry.keyEpoch === keyEpoch
    );
    if (!item || !complete(item)) return individually(record);
    // Only this info envelope's exact reads. Historical pages, another
    // epoch, and key recovery always use the ordinary transport.
    const api: ProjectGroupsApi = {
      ...fresh,
      leaves: async (id) => {
        requireCurrent();
        return id === projectId ? item.leaves : fresh.leaves(id);
      },
      group: async (id) => {
        requireCurrent();
        return id === projectId ? item.group : fresh.group(id);
      },
      authority: async (id) => {
        requireCurrent();
        return id === projectId ? item.authority : fresh.authority!(id);
      },
      keys: async (id, q) => {
        requireCurrent();
        return id === projectId &&
          q?.keyEpoch === keyEpoch &&
          q.purpose === 'project-key' &&
          q.after === undefined
          ? item.keys
          : fresh.keys(id, q);
      },
      archives: async (id, q) => {
        requireCurrent();
        return id === projectId &&
          q?.keyEpoch === keyEpoch &&
          q.after === undefined
          ? item.archives
          : fresh.archives(id, q);
      }
    };
    const store = createEncryptedProjectStore({
      ...ctx,
      groups: { ...groups, api, members: members(api), recoveryContext: groups }
    });
    let verified: ProjectInfoBody;
    try {
      verified = await store.info.verify(record);
    } catch (error) {
      requireCurrent();
      if (isRateLimitError(error)) throw error;
      // A page can be malformed, or older than a change made meanwhile. Only
      // fresh individual reads decide that a card stays unverified.
      return individually(record);
    }
    requireCurrent();
    return verified;
  };
}
