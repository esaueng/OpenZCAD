import { useEffect, useRef } from 'react';
import { useCompactTray, type CompactMeasure } from './compactSlots';
import { TrayPage } from './CompactTray';

/**
 * Measure's page follows Measure: switched on (the tray, M, the command
 * bar) its page opens with the workbench; switched off, the page goes; and
 * leaving the page (Back, another page) switches Measure off, as closing
 * the workbench does on the regular stage. Pinned results stay either way.
 */
export function useMeasurePage(measure: CompactMeasure) {
  const tray = useCompactTray();
  const page = tray?.page ?? null;
  const onRef = useRef(measure.on);
  onRef.current = measure.on;
  const toggleRef = useRef(measure.toggle);
  toggleRef.current = measure.toggle;
  const trayRef = useRef(tray);
  trayRef.current = tray;
  const lastOn = useRef(false);
  useEffect(() => {
    const was = lastOn.current;
    lastOn.current = measure.on;
    const current = trayRef.current;
    if (!current) return;
    if (measure.on && !was && current.page !== 'measure') {
      current.openPage('measure', 'Measure');
    } else if (!measure.on && was && current.page === 'measure') {
      current.closePage();
    }
  }, [measure.on]);
  const lastPage = useRef(page);
  useEffect(() => {
    const was = lastPage.current;
    lastPage.current = page;
    if (was === 'measure' && page !== 'measure' && onRef.current) {
      toggleRef.current(false);
    }
  }, [page]);
}

/**
 * Measure in Build: the page the other modes' trays open, so it reads and
 * closes the same way in every mode. It stood under Build's tools there,
 * with a second head of its own (the iPhone and iPad reviews).
 */
export function BuildMeasurePage({
  measure = OFF,
  onStageCovered
}: {
  measure?: CompactMeasure;
  onStageCovered?(options?: { since?: number }): void;
}) {
  useMeasurePage(measure);
  return (
    <TrayPage page="measure" onStageCovered={onStageCovered}>
      {measure.dock}
    </TrayPage>
  );
}

const OFF: CompactMeasure = { on: false, toggle: () => undefined, dock: null };
