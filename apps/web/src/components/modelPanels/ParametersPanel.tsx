import type { ComponentType } from 'react';
import type {
  DerivedBodyRepresentation,
  ParameterNode
} from '@openzcad/shared';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import type { ModelPanelSource } from './modelPanelProps';
import {
  AddParameterRow,
  ParameterRow,
  parameterTable,
  type ParameterRowFrameProps
} from '../ParameterRows';
import { PrintClearanceRow } from '../PrintClearanceRow';
import { ConfigurationTable } from '../ConfigurationTable';

export type ParametersPanelProps = Pick<
  ModelPanelSource,
  | 'parameters'
  | 'parameterValues'
  | 'parameterMinimums'
  | 'onSetParameter'
  | 'onParameterAddRefused'
  | 'onSetParameterQuantity'
  | 'parameterQuantitySuggestions'
  | 'parametersInUnits'
  | 'onViewActivityLog'
  | 'refusalReproductionFor'
  | 'onPreviewParameter'
  | 'onDeleteParameter'
  | 'onRenameParameter'
  | 'onExposeParameter'
  | 'onDescribeParameter'
  | 'exposedParameterNames'
  | 'onConfigureToggle'
  | 'printClearance'
  | 'onSetPrintClearance'
  | 'configurationTable'
> &
  Partial<Pick<ModelPanelSource, 'units'>> & {
    /**
     * Every live body, for a toggle parameter's body picker. The Objects name
     * search never narrows it.
     */
    bodies: DerivedBodyRepresentation[];
    /** The compact sheet's touch frame for each row (`ParameterRow.frame`). */
    rowFrame?: ComponentType<ParameterRowFrameProps>;
  };

/** The Parameters header count. The panel always shows, empty or not. */
export function parameterCount(parameters: readonly ParameterNode[]): number {
  return parameters.length;
}

export function ParametersPanel({
  parameters,
  parameterValues,
  parameterMinimums,
  onSetParameter,
  onParameterAddRefused,
  onSetParameterQuantity,
  parameterQuantitySuggestions,
  parametersInUnits,
  onViewActivityLog,
  refusalReproductionFor,
  onPreviewParameter,
  onDeleteParameter,
  onRenameParameter,
  onExposeParameter,
  onDescribeParameter,
  exposedParameterNames,
  onConfigureToggle,
  printClearance,
  onSetPrintClearance,
  units = 'mm',
  bodies,
  configurationTable,
  rowFrame
}: ParametersPanelProps) {
  const table = parameterTable(parameters);
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const names = parameters.map((parameter) => parameter.name);
  return (
    <>
      {parameters.length === 0 && (
        <p className="muted sidebar-hint param-empty-hint">
          Name a value (<span className="mono">w = 30</span>) and use it in any
          feature field.
        </p>
      )}
      <div className="param-list">
        {parameters.map((parameter) => (
          <ParameterRow
            readableName
            key={parameter.parameterId}
            parameter={parameter}
            value={parameterValues[parameter.name]}
            minimum={parameterMinimums?.[parameter.name]}
            units={units}
            onSet={onSetParameter}
            {...(onSetParameterQuantity
              ? { onSetQuantity: onSetParameterQuantity }
              : {})}
            suggestedQuantity={
              parameterQuantitySuggestions?.[parameter.name] ?? null
            }
            measuresLength={parametersInUnits?.has(parameter.name) ?? false}
            onViewDetails={onViewActivityLog}
            {...(refusalReproductionFor
              ? {
                  reproductionFor: (message: string) =>
                    refusalReproductionFor(parameter.name, message)
                }
              : {})}
            onPreview={onPreviewParameter}
            onDelete={onDeleteParameter}
            onRename={onRenameParameter}
            onExpose={onExposeParameter}
            exposedInTweak={exposedParameterNames.has(parameter.name)}
            onDescribe={onDescribeParameter}
            bodies={bodies}
            onConfigureToggle={onConfigureToggle}
            table={table}
            names={names}
            {...(rowFrame ? { frame: rowFrame } : {})}
            actionsMenu={coarsePointer}
          />
        ))}
        <AddParameterRow
          existingNames={names}
          onSet={onSetParameter}
          {...(onParameterAddRefused
            ? { onRefused: onParameterAddRefused }
            : {})}
          onConfigureToggle={onConfigureToggle}
          bodies={bodies}
        />
      </div>
      {printClearance && (
        <PrintClearanceRow
          clearance={printClearance}
          units={units}
          {...(onSetPrintClearance ? { onSet: onSetPrintClearance } : {})}
        />
      )}
      {configurationTable && (
        <ConfigurationTable
          {...configurationTable}
          parameters={parameters}
          bodies={bodies}
        />
      )}
    </>
  );
}
