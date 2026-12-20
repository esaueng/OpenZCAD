import { describe, expect, it } from 'vitest';
import type { BodyId, TopologySelection } from '@openzcad/shared';
import { pickAddsEdge } from './pickAddsEdge';

const body = 'body_a' as BodyId;
const other = 'body_b' as BodyId;
const edge = (bodyId: BodyId, topologyId = 'e2'): TopologySelection => ({
  bodyId,
  kind: 'edge',
  topologyId,
  hash: 2
});
const holding = { mode: 'edges', edges: [{ bodyId: body }] };

describe('pickAddsEdge', () => {
  it('adds a picked edge of the held body by touch, pen, or mouse', () => {
    expect(pickAddsEdge(edge(body), { pointerType: 'touch' }, holding)).toBe(
      true
    );
    expect(pickAddsEdge(edge(body), { pointerType: 'pen' }, holding)).toBe(
      true
    );
    expect(pickAddsEdge(edge(body), { pointerType: 'mouse' }, holding)).toBe(
      true
    );
  });

  it('replaces on a repeat click that steps to the edge behind', () => {
    // E2E: "select other" at one spot must still swap the held edge for the
    // one behind it, not add it.
    expect(
      pickAddsEdge(
        edge(body),
        { pointerType: 'mouse', selectsOther: true },
        holding
      )
    ).toBe(false);
  });

  it('leaves a pick with no pointer (keyboard, script) as it was', () => {
    expect(pickAddsEdge(edge(body), undefined, holding)).toBe(false);
    expect(pickAddsEdge(edge(body), {}, holding)).toBe(false);
    expect(pickAddsEdge(edge(body), { pointerType: '' }, holding)).toBe(false);
  });

  it('replaces as before with nothing held, off edges, or on another body', () => {
    for (const pointer of ['touch', 'mouse']) {
      expect(
        pickAddsEdge(edge(body), { pointerType: pointer }, { mode: 'idle' })
      ).toBe(false);
      expect(
        pickAddsEdge(
          edge(body),
          { pointerType: pointer },
          { mode: 'edges', edges: [] }
        )
      ).toBe(false);
      expect(
        pickAddsEdge(
          { bodyId: body, kind: 'face', hash: 1 },
          { pointerType: pointer },
          holding
        )
      ).toBe(false);
      expect(pickAddsEdge(null, { pointerType: pointer }, holding)).toBe(false);
      expect(pickAddsEdge(edge(other), { pointerType: pointer }, holding)).toBe(
        false
      );
    }
  });
});
