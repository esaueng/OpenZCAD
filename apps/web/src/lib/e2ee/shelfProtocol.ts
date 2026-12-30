import type {
  E2eeKeyArchivesResponse,
  E2eeProjectAuthorityResponse,
  E2eeProjectGroupResponse,
  E2eeProjectKeysResponse,
  E2eeProjectLeavesResponse
} from '@openzcad/shared';

export const SHELF_PATH = '/api/e2ee/projects/shelf';
export const SHELF_PAGE = 32;

export interface ShelfQuery {
  projectId: string;
  keyEpoch: number;
}

/** Transport only. Each field goes through its ordinary route's verifier. */
export interface ShelfItem extends ShelfQuery {
  authority: E2eeProjectAuthorityResponse;
  group: E2eeProjectGroupResponse;
  leaves: E2eeProjectLeavesResponse;
  keys: E2eeProjectKeysResponse;
  archives: E2eeKeyArchivesResponse;
}
