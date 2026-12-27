import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LiveAgentSessionList } from './LiveAgentSessionList';

it.each([
  [true, true, true, /^Search commands for “Connect an agent”/],
  [true, true, false, /^Open a project, then search commands/],
  [false, true, true, /^Sign in and open a project/],
  [false, false, true, /needs an account, which this server does not offer/]
])(
  'says how to connect: signed in %s, sign-in offered %s, project open %s',
  (signedIn, signInAvailable, workspaceOpen, hint) => {
    // It sent everyone to a command that is only listed signed in with a
    // project open.
    render(
      <LiveAgentSessionList
        signedIn={signedIn}
        signInAvailable={signInAvailable}
        workspaceOpen={workspaceOpen}
      />
    );
    expect(screen.getByText(hint)).toBeVisible();
  }
);
