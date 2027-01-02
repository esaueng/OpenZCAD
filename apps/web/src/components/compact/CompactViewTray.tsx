import type { ProjectDocument } from '@openzcad/shared';
import type { WatchHandler } from '../../lib/watchInspection';
import { MenuList } from './CompactMenuList';
import { Layers3, Ruler, SquareSplitVertical, Watch } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { AxisTriadIcon, DisplayModeIcon } from '../ViewerRailIcons';
import { PartsList } from '../ViewModeRail';
import { AssemblyPlayer } from '../assembly/AssemblyPlayer';
import { useCompactTray, type CompactMeasure } from './compactSlots';
import { useMeasurePage } from './CompactMeasurePage';
import {
  TrayPage,
  TrayRow,
  useTrayPagesLeaveWithTray,
  type TrayItem
} from './CompactTray';
import {
  DisplayPage,
  SectionPage,
  ViewsPage,
  type CompactDisplayControls,
  type CompactSectionControls,
  type CompactViewsControls
} from './inspectPages';

export interface CompactViewTrayProps {
  inspection?: {
    document: ProjectDocument;
    ready: boolean;
    current(): boolean;
  } | null;
  measure: CompactMeasure;
  section: CompactSectionControls;
  display: CompactDisplayControls;
  views: CompactViewsControls;
  parts: ComponentProps<typeof PartsList>;
  /** The open project's assembly, for its motion player. */
  player?: { projectId: string } & ComponentProps<typeof AssemblyPlayer>;
}

type ViewPage = 'measure' | 'section' | 'display' | 'views' | 'parts';

const PAGE_TITLES: Record<ViewPage, string> = {
  measure: 'Measure',
  section: 'Section',
  display: 'Display',
  views: 'Views',
  parts: 'Parts'
};

/**
 * While a section pick is armed the stage is the control: the Section page
 * goes down to the tray, a one-line prompt with Cancel stands above it, and
 * the page comes back once the pick lands or is cancelled. The inspection
 * palette says the prompt where it stands (every 3D mode), so the tray
 * says it only without one.
 */
function useSectionPickSheet(
  section: CompactViewTrayProps['section']
): ReactNode {
  const tray = useCompactTray();
  const picking = section.picking === true;
  const trayRef = useRef(tray);
  trayRef.current = tray;
  const reopen = useRef(false);
  useEffect(() => {
    const current = trayRef.current;
    if (!current) return;
    if (picking) {
      if (current.page === 'section') {
        reopen.current = true;
        current.closePage();
      }
    } else if (reopen.current) {
      reopen.current = false;
      current.openPage('section', PAGE_TITLES.section);
    }
  }, [picking]);
  if (!picking || !tray?.stageHost || !section.onPick || tray.inspectPalette) {
    return null;
  }
  return createPortal(
    <div className="compact-section-pick" role="status">
      <span>Tap a face or a plane to cut on</span>
      <button type="button" onClick={section.onPick}>
        Cancel
      </button>
    </div>,
    tray.stageHost
  );
}

/**
 * View in the compact workspace (U12 slice 7): Measure, Section, Display,
 * Views and Parts in the tray, each page in the sheet. Every control runs
 * the handler View's bar and rail run on the regular stage.
 */
export function CompactViewTray(props: CompactViewTrayProps) {
  const { measure, section, display, views, parts, player } = props;
  const tray = useCompactTray();
  const page = tray?.page ?? null;
  useMeasurePage(measure);
  useTrayPagesLeaveWithTray();
  const sectionPickPrompt = useSectionPickSheet(section);
  const open = (key: ViewPage) => {
    if (page === key) tray?.closePage();
    else tray?.openPage(key, PAGE_TITLES[key]);
  };
  const items: TrayItem[] = [
    {
      key: 'measure',
      label: 'Measure',
      icon: <Ruler size={22} aria-hidden="true" />,
      pressed: measure.on,
      onPress: () =>
        measure.on && page !== 'measure'
          ? tray?.openPage('measure', PAGE_TITLES.measure)
          : measure.toggle(!measure.on)
    },
    {
      key: 'section',
      label: 'Section view',
      icon: <SquareSplitVertical size={22} aria-hidden="true" />,
      on: section.current !== null,
      onPress: () => open('section')
    },
    {
      key: 'display',
      label: 'Display mode',
      icon: <DisplayModeIcon mode={display.settings.displayMode} size={22} />,
      onPress: () => open('display')
    },
    {
      key: 'views',
      label: 'Standard views',
      icon: <AxisTriadIcon size={22} />,
      onPress: () => open('views')
    },
    {
      key: 'parts',
      label: 'Parts',
      icon: <Layers3 size={22} aria-hidden="true" />,
      on: parts.hiddenBodyIds.size > 0,
      onPress: () => open('parts')
    }
  ];
  return (
    <>
      <TrayRow label="View tools" items={items} page={page} />
      {sectionPickPrompt}
      {/* On the stage over the undo pair, in the row the shell keeps clear of
          its tray and the inspect palette. At the desktop's foot it lay under
          the iPad's tray and across the iPhone's scale bar. */}
      {player && tray?.stageHost
        ? createPortal(
            <AssemblyPlayer
              key={player.projectId}
              assembly={player.assembly}
            />,
            tray.stageHost
          )
        : null}
      <TrayPage page="measure">{measure.dock}</TrayPage>
      <TrayPage page="section">
        <SectionPage section={section} />
      </TrayPage>
      <TrayPage page="display">
        <DisplayPage display={display} />
      </TrayPage>
      <TrayPage page="views">
        <ViewsPage views={views} onChosen={() => tray?.closePage()} />
      </TrayPage>
      <TrayPage page="parts">
        {props.inspection && <WatchExport {...props.inspection} />}
        <PartsList {...parts} />
      </TrayPage>
    </>
  );
}

function WatchExport({
  document,
  ready,
  current
}: NonNullable<CompactViewTrayProps['inspection']>) {
  const handler = (
    globalThis as {
      webkit?: { messageHandlers?: { openzcadWatch?: WatchHandler } };
    }
  ).webkit?.messageHandlers?.openzcadWatch;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const valid = useRef(false);
  useEffect(() => {
    valid.current = ready;
    setStatus('');
    return () => {
      valid.current = false;
    };
  }, [document, ready]);
  if (!handler) return null;
  async function send(bridge: WatchHandler) {
    setBusy(true);
    setStatus('Preparing views…');
    try {
      const { sendInspection } = await import('../../lib/watchInspection');
      const result = await sendInspection(
        document,
        bridge,
        () => valid.current && current()
      );
      setStatus(result);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : 'Could not send this part.'
      );
    } finally {
      setBusy(false);
    }
  }
  const reason = ready
    ? null
    : 'Requires one saved, rebuilt part in its active configuration.';
  return (
    <>
      <MenuList
        label="Apple Watch"
        rows={[
          {
            id: 'send-watch',
            label: 'Send to Watch',
            icon: <Watch size={20} />,
            disabledReason: busy ? 'Preparing views…' : reason,
            run: () => void send(handler)
          }
        ]}
      />
      {(reason || status) && <p role="status">{reason || status}</p>}
    </>
  );
}
