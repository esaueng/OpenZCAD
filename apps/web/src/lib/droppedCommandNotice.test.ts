import { describe, expect, it, vi } from 'vitest';
import { droppedCommandNotice } from './droppedCommandNotice';

function notice(
  state: { canEdit?: boolean; sketching?: boolean; resumes?: boolean } = {},
  picks = 2
) {
  const host = {
    canEdit: vi.fn(() => state.canEdit ?? true),
    sketching: () => state.sketching ?? false,
    resume: vi.fn(() => state.resumes ?? true),
    refuse: vi.fn()
  };
  const [message, action] = droppedCommandNotice(
    { title: 'Loft', picks },
    host
  );
  return { host, message, action };
}

describe('the notice for a dropped command', () => {
  it('says what was dropped, and brings it back', () => {
    const { host, message, action } = notice();
    expect(message).toBe('Loft canceled · 2 picks dropped');
    expect(notice({}, 1).message).toBe(
      'Loft canceled · its values were dropped'
    );
    expect(action.label).toBe('Undo');
    action.run();
    expect(host.resume).toHaveBeenCalledOnce();
    expect(host.refuse).not.toHaveBeenCalled();
    expect(action.gone).toBeUndefined();
  });

  it('says when it is no longer offered, for what was kept for it', () => {
    const gone = vi.fn();
    const [, action] = droppedCommandNotice(
      { title: 'Image', picks: 1 },
      {
        canEdit: () => true,
        sketching: () => false,
        resume: () => true,
        refuse: vi.fn(),
        gone
      }
    );
    action.run();
    expect(gone).not.toHaveBeenCalled();
    action.gone?.();
    expect(gone).toHaveBeenCalledOnce();
  });

  it('starts nothing in a workspace that cannot edit the model', () => {
    const { host, action } = notice({ canEdit: false });
    action.run();
    expect(host.canEdit).toHaveBeenCalledWith('go back to Loft');
    expect(host.resume).not.toHaveBeenCalled();
    // The edit guard has said why.
    expect(host.refuse).not.toHaveBeenCalled();
  });

  it('waits for an open sketch, and for the model it was started on', () => {
    const sketching = notice({ sketching: true });
    sketching.action.run();
    expect(sketching.host.resume).not.toHaveBeenCalled();
    expect(sketching.host.refuse).toHaveBeenCalledWith(
      'Finish the sketch before going back to Loft.'
    );
    const changed = notice({ resumes: false });
    changed.action.run();
    expect(changed.host.refuse).toHaveBeenCalledWith(
      'Loft can’t be brought back: the model has changed since.'
    );
  });
});
