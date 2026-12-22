import { useEffect } from 'react';

export interface PageTitleInput {
  /** The open project's name, or null on the library. */
  projectName: string | null;
  /**
   * Whether that name is encrypted content. A title is kept in the browser's
   * history, and may sync with it, so an encrypted project's never goes there.
   */
  privateName: boolean;
  settingsOpen: boolean;
}

/** The tab's name: the project first, so several open tabs read apart. */
export function pageTitle({
  projectName,
  privateName,
  settingsOpen
}: PageTitleInput): string {
  if (projectName !== null) {
    return projectName && !privateName
      ? `${projectName} · OpenZCAD`
      : 'OpenZCAD';
  }
  return settingsOpen ? 'Settings · OpenZCAD' : 'OpenZCAD';
}

/** Names the page. Null while another page (a shared link) names itself. */
export function usePageTitle(title: string | null): void {
  useEffect(() => {
    if (title !== null) document.title = title;
  }, [title]);
}
