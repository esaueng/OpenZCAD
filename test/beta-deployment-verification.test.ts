import { describe, expect, it } from 'vitest';
import {
  REQUIRED_BETA_HEALTH,
  betaDeploymentErrors,
  verifyBetaDeployment
} from '../scripts/verify-beta-deployment.mjs';
import {
  OFFICIAL,
  OFFICIAL_STABLE
} from '../scripts/validate-deployment-config.mjs';

const COMMIT = '086d2f3c9a5c1b3bcdf1143035e296ebd104a46e';

describe('beta deployment verification', () => {
  it('accepts the expected commit only when every production gate is ready', () => {
    expect(
      betaDeploymentErrors({
        health: { ...REQUIRED_BETA_HEALTH },
        metadata: {
          format: 'openzcad-build-metadata',
          commit: COMMIT
        },
        expectedCommit: COMMIT
      })
    ).toEqual([]);
  });

  it('rejects schema drift and a stale deployed commit together', () => {
    const errors = betaDeploymentErrors({
      health: {
        ...REQUIRED_BETA_HEALTH,
        artifactUploadAccountingReady: false,
        projectMeasurementStorageReady: false,
        accountErasureReady: false,
        projectErasureReady: false,
        assistantCreditStorageReady: false,
        projectMeasurementSyncEnabled: false
      },
      metadata: {
        format: 'openzcad-build-metadata',
        commit: '0000000000000000000000000000000000000000'
      },
      expectedCommit: COMMIT
    });

    expect(errors).toEqual(
      expect.arrayContaining([
        'health.artifactUploadAccountingReady must be true',
        'health.projectMeasurementStorageReady must be true',
        'health.accountErasureReady must be true',
        'health.assistantCreditStorageReady must be true',
        'health.projectErasureReady must be true',
        'health.projectMeasurementSyncEnabled must be true',
        'build metadata commit 0000000000000000000000000000000000000000 does not match 086d2f3c9a5c1b3bcdf1143035e296ebd104a46e'
      ])
    );
  });
});

describe('stable deployment email-code verification', () => {
  const ready = {
    mode: 'email-code',
    emailCodeEnabled: true,
    turnstileSiteKey: OFFICIAL_STABLE.turnstileSiteKey
  };

  async function verify(aliasResponse: Response, origin = 'https://zcad.app') {
    const authOrigins = new Set<string>();
    await verifyBetaDeployment({
      origin,
      expectedCommit: COMMIT,
      attempts: 1,
      logger: { log() {}, warn() {} },
      fetchImpl: async (url) => {
        if (!(url instanceof URL))
          throw new Error('Expected a verification URL');
        switch (url.pathname) {
          case '/api/health':
            return Response.json(REQUIRED_BETA_HEALTH);
          case '/build-meta.json':
            return Response.json({
              format: 'openzcad-build-metadata',
              commit: COMMIT
            });
          case '/api/auth/config':
            authOrigins.add(url.origin);
            return url.hostname === 'stable.zcad.app'
              ? aliasResponse
              : Response.json(ready);
          default:
            throw new Error(`Unexpected verification URL ${url}`);
        }
      }
    });
    return authOrigins;
  }

  it('checks the widget advertised by both stable hostnames', async () => {
    expect(await verify(Response.json(ready))).toEqual(
      new Set(OFFICIAL_STABLE.servedOrigins)
    );
  });

  it('checks stable auth when the supplied hostname is uppercase', async () => {
    await expect(
      verify(Response.json({}, { status: 503 }), 'https://ZCAD.APP')
    ).rejects.toThrow(
      'https://stable.zcad.app/api/auth/config returned HTTP 503'
    );
  });

  it.each([
    [
      Response.json({}, { status: 503 }),
      'https://stable.zcad.app/api/auth/config returned HTTP 503'
    ],
    [
      Response.json({ ...ready, emailCodeEnabled: false }),
      'https://stable.zcad.app email-code sign-in is unavailable'
    ],
    [
      Response.json({ ...ready, turnstileSiteKey: OFFICIAL.turnstileSiteKey }),
      'https://stable.zcad.app is not serving the stable Turnstile site key'
    ]
  ])(
    'rejects unready email sign-in on the stable alias with healthy build metadata',
    async (response, error) => {
      await expect(verify(response)).rejects.toThrow(error);
    }
  );
});
