import { useId, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { AnyCommand } from '@openzcad/command-system';
import {
  screwOfCoupling,
  type AssemblyCoupling,
  type AssemblyJoint,
  type AssemblyScrewHand,
  type AssemblySet,
  type AssemblyUnsolvedReason,
  type UnitSystem
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  readTypedNumber
} from '../../lib/typedNumber';
import {
  couplingRatioFormOf,
  couplingMotions,
  couplingTargets,
  jointCouplingAddCommand,
  jointCouplingUpdateCommand,
  ratioUnitLabel,
  screwPartners,
  type CouplingMotion,
  type JointCouplingKind,
  type JointCouplingRefusal
} from '../../lib/assembly/jointCoupling';
import { assemblyLengthScale, unitSymbol } from '../../lib/assembly/assemblyUi';

/**
 * AS08: couple a joint by hand, under its details. Ratio ties one of its
 * motions to another joint's ("° per °", "mm per °", …); Screw ties a
 * revolute joint's turn to a slider's travel by a thread's lead and hand.
 * Editing a stored coupling keeps its joints and changes its ratio (or the
 * thread) about the current pose. Each Couple or Save is one undo step.
 */
export interface JointCouplingEditorProps {
  set: AssemblySet;
  unsolved: ReadonlyMap<string, AssemblyUnsolvedReason>;
  joint: AssemblyJoint;
  /** Edit this coupling; absent, a new one is made. */
  coupling?: AssemblyCoupling;
  lengthUnit: UnitSystem;
  /** Runs the command; true when it was applied. */
  onApply(command: AnyCommand, done: string): boolean;
  onCancel(): void;
}

const motionKey = (motion: { jointId: string; dof: number }) =>
  `${motion.jointId}/${motion.dof}`;

/** A lead the form starts from: 2 mm, or what reads naturally elsewhere. */
function defaultLead(lengthUnit: UnitSystem): number {
  return assemblyLengthScale(lengthUnit).limit / 50;
}

function parse(text: string): number {
  const typed = readTypedNumber(text);
  return typed.ok ? typed.value : Number.NaN;
}

const trim = (value: number) => String(Number(value.toPrecision(10)));

export function JointCouplingEditor({
  set,
  unsolved,
  joint,
  coupling,
  lengthUnit,
  onApply,
  onCancel
}: JointCouplingEditorProps) {
  const id = useId();
  // Edit: the stored ratio, and its thread when it was made as a screw. It
  // reopens as what it was made as (the stored kind), never as what its
  // joints could be.
  const editRatio = coupling ? couplingRatioFormOf(set, coupling) : null;
  const editScrew = coupling ? screwOfCoupling(set, coupling) : null;
  const own = couplingMotions(joint);
  const targets = couplingTargets(set, joint, unsolved);
  const partners = screwPartners(set, joint, unsolved);
  const [kind, setKind] = useState<JointCouplingKind>(
    editScrew ? 'screw' : 'ratio'
  );
  const [ownKey, setOwnKey] = useState(own[0] ? motionKey(own[0]) : '');
  const [targetKey, setTargetKey] = useState(
    targets[0] ? motionKey(targets[0]) : ''
  );
  const [partnerId, setPartnerId] = useState(partners[0]?.id ?? '');
  // The fields start from the stored values, shown rounded; a field left
  // as it opened saves the stored value exactly, never its rounding.
  const [initialRatioText] = useState(editRatio ? trim(editRatio.ratio) : '1');
  const [initialLeadText] = useState(
    trim(editScrew ? editScrew.lead : defaultLead(lengthUnit))
  );
  const [ratioText, setRatioText] = useState(initialRatioText);
  const [leadText, setLeadText] = useState(initialLeadText);
  const [hand, setHand] = useState<AssemblyScrewHand>(
    editScrew ? editScrew.hand : 'right'
  );
  const [refusal, setRefusal] = useState<Pick<
    JointCouplingRefusal,
    'message'
  > | null>(null);

  const ownMotion: CouplingMotion | undefined = own.find(
    (m) => motionKey(m) === ownKey
  );
  const target = targets.find((m) => motionKey(m) === targetKey);
  const name = (jointId: string) =>
    set.joints.find((j) => j.id === jointId)?.name ?? 'another joint';
  const length = unitSymbol('mm', lengthUnit);

  // Edit: the stored coupling's motions; new: the ones picked here.
  const ratioUnits = coupling
    ? (editRatio?.units ?? null)
    : ownMotion && target
      ? { driver: ownMotion.unit, driven: target.unit }
      : null;

  const submit = () => {
    setRefusal(null);
    const typed = readTypedNumber(kind === 'screw' ? leadText : ratioText);
    if (!typed.ok) {
      setRefusal({ message: typed.reason });
      return;
    }
    let planned:
      | { command: AnyCommand; name?: string }
      | { refusal: JointCouplingRefusal };
    if (coupling && editRatio) {
      const unchangedRatio = ratioText === initialRatioText;
      const unchangedScrew =
        editScrew !== null &&
        leadText === initialLeadText &&
        hand === editScrew.hand;
      planned = jointCouplingUpdateCommand(
        set,
        coupling,
        editScrew && !unchangedScrew
          ? { kind: 'screw', lead: parse(leadText), hand }
          : {
              kind: 'ratio',
              ratio:
                editScrew || unchangedRatio
                  ? editRatio.ratio
                  : parse(ratioText),
              units: editRatio.units
            }
      );
    } else if (kind === 'screw') {
      const partner = set.joints.find((j) => j.id === partnerId);
      if (!partner) return;
      const [driver, driven] =
        joint.kind === 'revolute' ? [joint, partner] : [partner, joint];
      planned = jointCouplingAddCommand(
        set,
        {
          kind: 'screw',
          driverJointId: driver.id,
          drivenJointId: driven.id,
          lead: parse(leadText),
          hand
        },
        unsolved
      );
    } else {
      if (!ownMotion || !target || !ratioUnits) return;
      planned = jointCouplingAddCommand(
        set,
        {
          kind: 'ratio',
          driver: { jointId: ownMotion.jointId, dof: ownMotion.dof },
          driven: { jointId: target.jointId, dof: target.dof },
          ratio: parse(ratioText),
          units: ratioUnits
        },
        unsolved
      );
    }
    if ('refusal' in planned) {
      setRefusal(planned.refusal);
      return;
    }
    const title = coupling?.name ?? planned.name ?? 'The coupling';
    const done = coupling
      ? `${title} updated.`
      : `${title} is in place: moving one joint moves the other.`;
    onApply(planned.command, done);
  };

  const canScrew = coupling ? editScrew !== null : partners.length > 0;
  const fieldId = (suffix: string) => `${id}-${suffix}`;

  return (
    <form
      className="assembly-coupling-editor"
      aria-label={coupling ? `Edit ${coupling.name}` : `Couple ${joint.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {coupling ? (
        <p className="assembly-muted">
          {name(coupling.driver.jointId)} drives {name(coupling.driven.jointId)}
          .
        </p>
      ) : null}
      {!coupling ? (
        <label className="assembly-coupling-field">
          <span>Couple as</span>
          <select
            className="assembly-select"
            aria-label="Coupling type"
            value={kind}
            onChange={(event) => {
              setKind(event.currentTarget.value as JointCouplingKind);
              setRefusal(null);
            }}
          >
            <option value="ratio">Ratio</option>
            <option value="screw" disabled={!canScrew}>
              Screw
            </option>
          </select>
        </label>
      ) : null}
      {!coupling && kind === 'screw' ? (
        <p className="assembly-muted">
          The screw’s turn drives the nut’s slide by the lead per turn.
        </p>
      ) : null}

      {!coupling && kind === 'ratio' ? (
        <>
          {own.length > 1 ? (
            <label className="assembly-coupling-field">
              <span>This motion</span>
              <select
                className="assembly-select"
                aria-label="Driving motion"
                value={ownKey}
                onChange={(event) => setOwnKey(event.currentTarget.value)}
              >
                {own.map((motion) => (
                  <option key={motionKey(motion)} value={motionKey(motion)}>
                    {motion.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="assembly-coupling-field">
            <span>Drives</span>
            <select
              className="assembly-select"
              aria-label="Driven motion"
              value={targetKey}
              onChange={(event) => setTargetKey(event.currentTarget.value)}
            >
              {targets.map((motion) => (
                <option key={motionKey(motion)} value={motionKey(motion)}>
                  {motion.label}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}

      {!coupling && kind === 'screw' ? (
        <label className="assembly-coupling-field">
          <span>
            {joint.kind === 'revolute' ? 'Nut slides on' : 'Screw turns on'}
          </span>
          <select
            className="assembly-select"
            aria-label={
              joint.kind === 'revolute' ? 'Slider joint' : 'Revolute joint'
            }
            value={partnerId}
            onChange={(event) => setPartnerId(event.currentTarget.value)}
          >
            {partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partner.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {kind === 'screw' ? (
        <>
          <label className="assembly-coupling-field" htmlFor={fieldId('lead')}>
            <span>Lead</span>
            <span className="assembly-number">
              <input
                id={fieldId('lead')}
                type="text"
                inputMode={numberKeyboard({ min: 0 })}
                {...EXPRESSION_FIELD_PROPS}
                aria-label="Lead"
                value={leadText}
                onChange={(event) => setLeadText(event.currentTarget.value)}
              />
              <span className="assembly-unit">{length} per turn</span>
            </span>
          </label>
          <label className="assembly-coupling-field">
            <span>Thread</span>
            <select
              className="assembly-select"
              aria-label="Thread hand"
              value={hand}
              onChange={(event) =>
                setHand(event.currentTarget.value as AssemblyScrewHand)
              }
            >
              <option value="right">Right-hand</option>
              <option value="left">Left-hand</option>
            </select>
          </label>
        </>
      ) : (
        <label className="assembly-coupling-field" htmlFor={fieldId('ratio')}>
          <span>Ratio</span>
          <span className="assembly-number">
            <input
              id={fieldId('ratio')}
              type="text"
              inputMode={numberKeyboard({})}
              {...EXPRESSION_FIELD_PROPS}
              aria-label="Ratio"
              value={ratioText}
              onChange={(event) => setRatioText(event.currentTarget.value)}
            />
            {ratioUnits ? (
              <span className="assembly-unit">
                {ratioUnitLabel(ratioUnits, lengthUnit)}
              </span>
            ) : null}
          </span>
        </label>
      )}

      {refusal ? (
        <p className="assembly-banner" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{refusal.message}</span>
        </p>
      ) : null}

      <div className="assembly-detail-actions">
        <button
          type="submit"
          className="primary"
          disabled={
            !coupling && (kind === 'screw' ? !partnerId : !target || !ownMotion)
          }
        >
          {coupling ? 'Save' : 'Couple'}
        </button>
        <button
          type="button"
          className="assembly-link-button"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
