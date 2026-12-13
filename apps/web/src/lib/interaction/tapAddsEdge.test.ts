import { describe, expect, it } from 'vitest';
import type { BodyId, TopologySelection } from '@openzcad/shared';
import { tapAddsEdge } from './tapAddsEdge';

const body = 'body_a' as BodyId;
const other = 'body_b' as BodyId;
const edge = (bodyId: BodyId, topologyId = 'e2'): TopologySelection => ({
  bodyId,
  kind: 'edge',
  topologyId,
  hash: 2
});
const holding = { mode: 'edges', edges: [{ bodyId: body }] };

describe('tapAddsEdge', () => {
  it('adds a tapped edge of the held body on touch and pen', () => {
    expect(tapAddsEdge(edge(body), 'touch', holding)).toBe(true);
    expect(tapAddsEdge(edge(body), 'pen', holding)).toBe(true);
  });

  it('leaves a mouse click to Shift', () => {
    expect(tapAddsEdge(edge(body), 'mouse', holding)).toBe(false);
    expect(tapAddsEdge(edge(body), undefined, holding)).toBe(false);
  });

  it('replaces as before with nothing held, off edges, or on another body', () => {
    expect(tapAddsEdge(edge(body), 'touch', { mode: 'idle' })).toBe(false);
    expect(tapAddsEdge(edge(body), 'touch', { mode: 'edges', edges: [] })).toBe(
      false
    );
    expect(
      tapAddsEdge({ bodyId: body, kind: 'face', hash: 1 }, 'touch', holding)
    ).toBe(false);
    expect(tapAddsEdge(null, 'touch', holding)).toBe(false);
    expect(tapAddsEdge(edge(other), 'touch', holding)).toBe(false);
  });
});
