import type { CommandDefinition } from '@openzcad/command-system';
import { revolveSketch, type RevolveInput } from '@openzcad/document-core';

/**
 * A revolve command as it was recorded before schema v175, without the axis
 * corner layout every new one gives.
 */
export function recordedBeforeV175(
  command: CommandDefinition<RevolveInput>
): CommandDefinition<RevolveInput> {
  const { axisCorners: _axisCorners, ...payload } = command.payload;
  return {
    ...command,
    payload,
    apply: (document) => revolveSketch(document, payload).document,
    serialize: () => {
      const recorded = command.serialize();
      const { axisCorners: _recorded, ...rest } = recorded.payload;
      return { ...recorded, payload: rest };
    }
  };
}
