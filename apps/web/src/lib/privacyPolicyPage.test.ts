import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  E2EE_VERSION_LOG_RETAINED_HEADS,
  MAX_PROJECT_REVISIONS,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  TRASH_RETENTION_DAYS
} from '@openzcad/shared';
import { SESSION_COOKIE_NAME } from '../../worker/sessionCredentials';
import { ASSISTANT_CONSENT_ITEMS } from './assistant/consentCopy';
import { INTERACTION_DIAGNOSTICS_MAX_ENTRIES } from './interactionDiagnostics';
import { PRIVACY_POLICY_PATH } from './privacyPolicy';

/**
 * The privacy policy page (ADR-024, Delivery phases row 0) is a static file
 * in `public/`, served beside the app without the Worker and without
 * signing in. These tests render it as a browser would and tie the figures
 * it states to the code that sets them, so a change to either shows up here.
 */
const WEB_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(WEB_ROOT, '../..');
const html = readFileSync(resolve(WEB_ROOT, 'public/privacy.html'), 'utf8');

function renderPolicy(): Document {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.title = parsed.title;
  document.body.innerHTML = parsed.body.innerHTML;
  return parsed;
}

/** The page's visible text, whitespace folded, as one line. */
function pageText(): string {
  return (document.body.textContent ?? '').replace(/\s+/g, ' ');
}

function sectionText(id: string): string {
  const heading = document.getElementById(id);
  if (!heading) throw new Error(`No section #${id}`);
  const parts: string[] = [];
  for (
    let node = heading.nextElementSibling;
    node && node.tagName !== 'H2';
    node = node.nextElementSibling
  ) {
    parts.push(node.textContent ?? '');
  }
  return parts.join(' ').replace(/\s+/g, ' ');
}

interface WranglerConfig {
  assets: {
    html_handling?: string;
    not_found_handling?: string;
    run_worker_first?: string[];
  };
  vars: Record<string, string>;
}

/** `wrangler.jsonc` without its comments, parsed. */
function wranglerConfig(path: string): WranglerConfig {
  const text = readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.replace(/^\s*\/\/.*$/, ''))
    .join('\n');
  return JSON.parse(text) as WranglerConfig;
}

/**
 * A numeric constant's value read from source, for modules a happy-dom test
 * cannot import (Worker and Durable Object code). Only literal products such
 * as `7 * 24 * 60 * 60` are accepted.
 */
function sourceConstant(file: string, name: string): number {
  const source = readFileSync(resolve(REPO_ROOT, file), 'utf8');
  const match = new RegExp(`\\b${name} = ([0-9_ *]+);`).exec(source);
  if (!match) throw new Error(`No literal ${name} in ${file}`);
  return match[1]!
    .split('*')
    .map((factor) => Number(factor.trim().replaceAll('_', '')))
    .reduce((product, factor) => product * factor, 1);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('privacy policy page', () => {
  it('renders signed out as a self-contained page', () => {
    const parsed = renderPolicy();
    expect(parsed.title).toBe('Privacy policy · OpenZCAD');
    expect(document.querySelector('h1')?.textContent?.trim()).toBe(
      'Privacy policy'
    );
    expect(pageText()).toContain('Effective January 2, 2027');
    // The security policy refuses analytics the edge could inject, and the
    // page says so instead of saying it allows them.
    expect(pageText()).toContain('blocks every other third-party script');
    expect(pageText()).not.toContain('Web Analytics');
    // No script means no sign-in, no app boot and nothing for the entry
    // budget; nothing is fetched from another origin either.
    expect(parsed.querySelectorAll('script')).toHaveLength(0);
    for (const element of parsed.querySelectorAll('[src], link[href]')) {
      const url = element.getAttribute('src') ?? element.getAttribute('href');
      expect(url, element.outerHTML).toMatch(/^\/(?!\/)/);
    }
    expect(document.querySelector('a[href="/"]')?.textContent).toContain(
      'Back to OpenZCAD'
    );
  });

  it('covers every topic the encryption claim depends on', () => {
    renderPolicy();
    const sections = [
      'who-we-are',
      'without-an-account',
      'account',
      'projects',
      'encrypted-projects',
      'keys',
      'sharing',
      'collaboration',
      'assistant',
      'analytics',
      'cookies',
      'email',
      'payments',
      'processors',
      'retention',
      'deletion',
      'desktop',
      'security',
      'self-hosted',
      'transfers',
      'children',
      'changes',
      'contact'
    ];
    for (const id of sections) {
      expect(document.getElementById(id), id).not.toBeNull();
      expect(
        document.querySelector(`nav a[href="#${id}"]`),
        `contents link to #${id}`
      ).not.toBeNull();
    }
    // Every in-page link lands on something.
    for (const link of document.querySelectorAll('a[href^="#"]')) {
      const target = link.getAttribute('href')!.slice(1);
      expect(document.getElementById(target), target).not.toBeNull();
    }
  });

  it('never claims more encryption than the beta delivers', () => {
    renderPolicy();
    const text = pageText();
    expect(text).toContain('opt-in per account');
    expect(text).toContain('available to every signed-in account');
    expect(text).not.toMatch(
      /may not yet be available|made available gradually/
    );
    expect(text).toContain(
      'Cloud projects are stored in readable form unless they are end-to-end encrypted.'
    );
    expect(text).toContain('There is no server-held recovery key.');
    // ADR-024 "Plaintext metadata": what the server still sees is listed.
    const metadata = sectionText('encrypted-projects');
    for (const item of [
      'email addresses and display names',
      'members of a project, their roles',
      'the size of each stored item, timestamps, version numbers',
      'which account and which device signed each saved version',
      'presence (active or idle)',
      'device labels, their public keys'
    ]) {
      expect(metadata).toContain(item);
    }
    expect(text).not.toMatch(
      /all (your )?(cloud )?projects are (end-to-end )?encrypted/i
    );
    expect(text).not.toMatch(/zero[- ]knowledge|military[- ]grade/i);
  });

  it('describes the monthly marker and anonymous cost totals retained after deletion', () => {
    renderPolicy();
    expect(sectionText('retention')).toContain(
      "After profile or account deletion, we keep only this month's"
    );
    expect(sectionText('retention')).toContain(
      'We retain anonymous monthly cost totals.'
    );
    expect(sectionText('retention')).toContain('expires at the monthly reset');
  });

  it('states the figures the code sets', () => {
    renderPolicy();
    expect(pageText()).toContain(SESSION_COOKIE_NAME);
    const loginCodeSeconds = sourceConstant(
      'apps/web/worker/auth.ts',
      'LOGIN_CODE_TTL_SECONDS'
    );
    expect(sectionText('account')).toContain(
      `expires after ${loginCodeSeconds / 60} minutes`
    );
    const roomHistory = sourceConstant(
      'packages/cloudflare-adapters/src/index.ts',
      'MAX_ROOM_HISTORY'
    );
    expect(sectionText('collaboration')).toContain(
      `up to ${roomHistory} earlier snapshots`
    );
    const invitationSeconds = sourceConstant(
      'apps/web/worker/sharing.ts',
      'PROJECT_INVITATION_TTL_SECONDS'
    );
    expect(sectionText('without-an-account')).toContain(
      `newest ${INTERACTION_DIAGNOSTICS_MAX_ENTRIES} entries`
    );
    const sharing = sectionText('sharing');
    expect(sharing).toContain(
      `expire after ${invitationSeconds / 86_400} days`
    );
    expect(sharing).toContain(
      `for ${PROJECT_SHARE_LINK_TTL_SECONDS / 86_400} days after the link is created`
    );
    const retention = sectionText('retention');
    expect(retention).toContain(`after ${TRASH_RETENTION_DAYS} days`);
    expect(retention).toContain(
      `The newest ${MAX_PROJECT_REVISIONS} per project`
    );
    expect(retention).toContain(
      `latest ${E2EE_VERSION_LOG_RETAINED_HEADS.toLocaleString('en-US')} versions`
    );
    // The assistant's own consent copy and the policy agree on the history.
    const history = ASSISTANT_CONSENT_ITEMS.find((item) =>
      item.fields.includes('history')
    );
    expect(history?.detail).toContain('Up to 12 earlier turns');
    expect(sectionText('assistant')).toContain('up to 12 earlier turns');
  });

  it('covers both hosted channels and the native apps', () => {
    renderPolicy();
    const scope = sectionText('who-we-are');
    for (const covered of ['zcad.app', 'beta.zcad.app', 'macOS', 'iPhone'])
      expect(scope).toContain(covered);
    // Nothing deletes an App Attest key record, and the policy says so. When
    // that changes, update sections 15 and 17 with it.
    const auth = readFileSync(
      resolve(REPO_ROOT, 'apps/web/worker/auth.ts'),
      'utf8'
    );
    const deletion = readFileSync(
      resolve(REPO_ROOT, 'apps/web/worker/accountDeletion.ts'),
      'utf8'
    );
    expect(auth).toContain('INSERT INTO ios_app_attest_keys');
    expect(auth + deletion).not.toMatch(/DELETE FROM ios_app_attest_keys/);
    expect(sectionText('desktop')).toContain(
      'We keep this record without a set expiry'
    );
    expect(sectionText('retention')).toContain('App Attest key records');
  });

  it('names every cookie the server sets and how long it lasts', () => {
    renderPolicy();
    const cookies = sectionText('cookies');
    const worker = ['auth.ts', 'sessionCredentials.ts']
      .map((file) =>
        readFileSync(resolve(REPO_ROOT, 'apps/web/worker', file), 'utf8')
      )
      .join('\n');
    const names = new Set(worker.match(/__Host-\w+/g));
    // Testers on beta only: set for whoever holds a secret token
    // (docs/qa/temporary-turnstile-capability.md), never by signing in.
    expect(names.delete('__Host-openzcad_qa_turnstile')).toBe(true);
    expect(names).toContain(SESSION_COOKIE_NAME);
    expect(names.size).toBe(2);
    for (const name of names) expect(cookies).toContain(name);
    const knownDeviceSeconds = sourceConstant(
      'apps/web/worker/auth.ts',
      'KNOWN_DEVICE_MAX_AGE_SECONDS'
    );
    expect(cookies).toContain(
      `lasts ${knownDeviceSeconds / 86_400} days and stays after you sign out or delete your account`
    );
  });

  it('covers comments, connected agents and device use', () => {
    renderPolicy();
    expect(sectionText('projects')).toContain('measurements, comments');
    const encrypted = sectionText('encrypted-projects');
    expect(encrypted).toContain('measurements, comments');
    expect(encrypted).toContain('first and last day each device was recorded');
    expect(sectionText('sharing')).toContain(
      'without an account, under a name'
    );
    expect(sectionText('assistant')).toContain('Your own AI agent');
    // Deleting only the profile keeps the account's comments.
    expect(sectionText('deletion')).toContain('Comments you wrote stay');
    // `project_comments.parent_id` cascades, whoever wrote the reply.
    expect(sectionText('deletion')).toContain(
      'A thread you started goes with every reply in it'
    );
    // Migration 0087 clears the resolver with the account.
    expect(sectionText('deletion')).toContain(
      'threads you marked resolved stay resolved, without your name'
    );
    // `AgentRelayAccount.erase`, for both the profile and all data.
    expect(sectionText('assistant')).toContain(
      'or when you delete your cloud profile or all cloud data'
    );
  });

  it('matches the official deployment configuration', () => {
    renderPolicy();
    const official = wranglerConfig(resolve(REPO_ROOT, 'wrangler.jsonc'));
    expect(official.vars.E2EE_KEYS_ENABLED).toBe('true');
    expect(official.vars.E2EE_DEFAULT_ON).toBe('false');
    expect(sectionText('encrypted-projects')).toContain(
      'available to every signed-in account in Settings → Encryption'
    );
    expect(official.vars.AUTH_SESSION_DAYS).toBe('30');
    expect(sectionText('account')).toContain('A session lasts 30 days');
    expect(sectionText('account')).toContain(
      'never beyond 90 days after you signed in'
    );
    // Every plan's built-in requests take the zero-data-retention route;
    // the policy says so, says what it covers, and asks first.
    for (const config of ['wrangler.jsonc', 'wrangler.stable.jsonc']) {
      const { vars } = wranglerConfig(resolve(REPO_ROOT, config));
      expect(vars.AI_PROVIDER, config).toBe('openrouter');
      expect(vars.AI_ZDR_MODEL, config).toBeTruthy();
      expect(vars.AI_ZDR_PROVIDER_ORDER, config).toBeTruthy();
      expect(vars.AI_ENCRYPTED_FREE_TRAINING_ENABLED, config).toBeUndefined();
    }
    const assistant = sectionText('assistant');
    expect(assistant).toContain('for Free and Premium alike');
    expect(assistant).toContain(
      'the host does not store your request or the reply, and does not train on them'
    );
    expect(assistant).toContain('OpenRouter processes each request in transit');
    expect(assistant).toContain('until you allow it, once, for your account');
    expect(assistant).not.toMatch(/may keep this data, or use it for training/);
    // Review round 1, findings 4 and 5: both policies name the backup host
    // and say the built-in assistant needs an account, as the Worker does.
    const draft = readFileSync(
      resolve(REPO_ROOT, 'docs/legal/privacy-policy-draft.md'),
      'utf8'
    ).replace(/\s+/g, ' ');
    for (const [label, text] of [
      ['privacy.html', assistant.replace(/\s+/g, ' ')],
      ['privacy-policy-draft.md', draft]
    ] as const) {
      expect(text, label).toContain(
        'a request from a standard project may be retried once on a pinned backup host that is also under zero data retention'
      );
      expect(text, label).toMatch(
        /encrypted project[’']s requests stay on the primary host/
      );
      expect(text, label).toContain(
        'No request is ever sent to a host without zero data retention'
      );
      expect(text, label).not.toContain('rather than sent to another host');
      expect(text, label).toContain('needs an account');
      expect(text, label).not.toMatch(
        /works while you are signed out|available while signed out|even while you are signed out/
      );
    }
    const deletion = sectionText('deletion');
    expect(deletion).toContain(
      'Sharing on retained unencrypted projects is revoked: collaborators lose access, and the projects’ share links and invitations stop working.'
    );
    expect(deletion).toContain(
      'Collaborator access to retained end-to-end encrypted projects stays in place'
    );
    // The owner confirmed the account's "ZDR only" privacy settings on
    // 2026-11-30, so the policy states it without a pending marker.
    expect(assistant.replace(/\s+/g, ' ')).toContain(
      'Our OpenRouter account is set to allow only zero-data-retention hosts'
    );
    expect(draft).not.toContain('[OWNER: confirm the OpenRouter account');
    expect(official.vars.GLIMPSE_BASIC_ENABLED).toBe('true');
    expect(sectionText('analytics')).toContain('Count visits');
    expect(sectionText('analytics').replace(/\s+/g, ' ')).toContain(
      'The code is deleted in the first hour of the next UTC day'
    );
    expect(pageText()).toContain('25 months');
    expect(sectionText('analytics')).toContain(
      'always on for the hosted service'
    );
  });

  // Paid plans are not on sale yet (docs/plans/welcome-and-plans.md). The
  // policy names Stripe as their payment processor ahead of launch, in the
  // future tense; when checkout ships, rewrite section 13 in the present tense.
  it('says what buying a printed part sends, where the button links', () => {
    renderPolicy();
    const heading = document.getElementById('printed-parts')!;
    const said = heading.nextElementSibling!.textContent.replace(/\s+/g, ' ');
    expect(said).toContain('STEP file, its name and its dimensions');
    expect(said).toContain(
      'order on esaulabs.com, and pay on a page run by Stripe'
    );
    const customizer = readFileSync(
      resolve(WEB_ROOT, 'src/components/models/ModelCustomizer.tsx'),
      'utf8'
    );
    expect(customizer).toContain('/privacy#printed-parts');
    // The policy quotes the button.
    const label = /“(Buy this print[^”]+)”/.exec(said)![1]!;
    expect(customizer).toContain(label);
  });

  it('names Stripe as the payment processor for paid plans', () => {
    renderPolicy();
    const payments = sectionText('payments').replace(/\s+/g, ' ');
    expect(payments).toContain('Premium, our paid plan, is not on sale yet');
    expect(payments).toContain('payments will be processed by Stripe');
    expect(payments).toContain(
      'we will not receive or store your full card number'
    );
    // The link to Stripe's own policy sits in section 13, before the next
    // heading, not anywhere later on the page.
    const sectionLinks: string[] = [];
    for (
      let node = document.getElementById('payments')?.nextElementSibling;
      node && node.tagName !== 'H2';
      node = node.nextElementSibling
    ) {
      for (const link of node.querySelectorAll('a[href]')) {
        sectionLinks.push(link.getAttribute('href') ?? '');
      }
    }
    expect(sectionLinks).toContain('https://stripe.com/privacy');
    const processors = sectionText('processors');
    expect(processors).toContain('Stripe');
    expect(sectionText('retention')).toContain('Billing records');
    expect(sectionText('transfers')).toContain('Stripe');
  });

  it.each(['wrangler.jsonc', 'apps/web/wrangler.jsonc'])(
    'is served at %s’s /privacy as a static asset',
    (config) => {
      const { assets } = wranglerConfig(resolve(REPO_ROOT, config));
      expect(PRIVACY_POLICY_PATH).toBe('/privacy');
      // Cloudflare maps /privacy to privacy.html only with the default
      // auto-trailing-slash HTML handling, and only when the request does
      // not go to the Worker first.
      expect(assets.html_handling ?? 'auto-trailing-slash').toBe(
        'auto-trailing-slash'
      );
      for (const pattern of assets.run_worker_first ?? []) {
        expect(pattern === '/*' || pattern.startsWith('/privacy')).toBe(false);
      }
    }
  );
});
