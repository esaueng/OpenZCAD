import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const PLACEHOLDER = /<YOUR_[A-Z0-9_]+>/;
const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const D1_DATABASE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACCOUNT_ID = /^[0-9a-f]{32}$/i;
export const UPLOAD_CLEANUP_CRON = '17 * * * *';

const STABLE_TURNSTILE_SECRET = 'TURNSTILE_STABLE_SECRET_KEY';

export const REQUIRED_SECRETS = [
  'AUTH_OTP_PEPPER',
  'TURNSTILE_SECRET_KEY',
  'SETTINGS_ENCRYPTION_KEY',
  'AI_IDENTITY_PEPPER'
];

/** wrangler.jsonc's build step: refuses an unverified or +local web build. */
export const RELEASE_BUILD_CHECK = 'pnpm -w run check:release-build';
export const OFFICIAL = Object.freeze({
  repository: 'esaueng/OpenZCAD',
  workerName: 'openzcad-beta',
  databaseBinding: 'DB',
  databaseName: 'openzcad-beta',
  databaseId: '7263c6f1-8781-40d1-a0fa-ea03ce874ef2',
  bucketBinding: 'ARTIFACTS',
  bucketName: 'openzcad-beta-artifacts',
  emailBinding: 'EMAIL',
  durableObjectBinding: 'PROJECT_ROOM',
  assetBinding: 'ASSETS',
  turnstileSiteKey: '0x4AAAAAAD_j6Y7NvXKtcxNX',
  publicOrigin: 'https://beta.zcad.app',
  sender: 'noreply@beta.zcad.app'
});

/**
 * The stable (production) channel, wrangler.stable.jsonc: its own Worker,
 * database, bucket and Turnstile widget, deployed from the `stable` branch.
 * It serves zcad.app (and stable.zcad.app); beta serves beta.zcad.app
 * (docs/release-channels.md).
 */
/** The sender both channels used before each got its own domain. */
const LEGACY_SENDER = 'noreply@zcad.esau.app';

export const OFFICIAL_STABLE = Object.freeze({
  workerName: 'openzcad-stable',
  databaseName: 'openzcad-stable',
  databaseId: '3b5fb65e-0af0-46a8-a50c-b7b5bd69c56b',
  bucketName: 'openzcad-stable-artifacts',
  turnstileSiteKey: '0x4AAAAAAGYAMdFmjaU1xrTh',
  sender: 'noreply@zcad.app',
  // The one origin stable's invitation links may use, and every address it
  // serves: Previews, dev and self-host configs must not send links to any.
  publicOrigins: Object.freeze(['https://zcad.app']),
  servedOrigins: Object.freeze(['https://zcad.app', 'https://stable.zcad.app']),
  branch: 'stable'
});

// End-to-end encryption flags (ADR-024), each with the flag the Worker also
// requires before it opens anything (packages/cloudflare-adapters:
// isE2eeProjectsEnabled, isE2eeMigrationEnabled, isE2eeReverseEnabled). A flag
// whose prerequisite is off is inert or half-on, so the preflight refuses it.
export const E2EE_FLAGS = Object.freeze([
  'E2EE_KEYS_ENABLED',
  'E2EE_PROJECTS_ENABLED',
  'E2EE_MIGRATION_ENABLED',
  'E2EE_REVERSE_ENABLED',
  'E2EE_DEFAULT_ON',
  'E2EE_PLAINTEXT_FROZEN',
  'E2EE_PQ_SWITCH_ENABLED'
]);
export const E2EE_FLAG_PREREQUISITES = Object.freeze([
  ['E2EE_PROJECTS_ENABLED', 'E2EE_KEYS_ENABLED'],
  ['E2EE_MIGRATION_ENABLED', 'E2EE_PROJECTS_ENABLED'],
  ['E2EE_REVERSE_ENABLED', 'E2EE_MIGRATION_ENABLED'],
  ['E2EE_DEFAULT_ON', 'E2EE_MIGRATION_ENABLED'],
  ['E2EE_PLAINTEXT_FROZEN', 'E2EE_DEFAULT_ON'],
  ['E2EE_PLAINTEXT_FROZEN', 'E2EE_KEYS_ENABLED'],
  ['E2EE_PQ_SWITCH_ENABLED', 'E2EE_KEYS_ENABLED']
]);
// Planned Phase 8 flags (ADR-024) this release does not read. They are accepted
// only while off, so a config prepared ahead of the release that reads them
// passes, and one that expects them to do something now fails. The slice that
// implements a flag moves it into E2EE_FLAGS.
export const E2EE_PLANNED_FLAGS = Object.freeze([]);
// The Worker's ENABLED_BOOLEAN_ENV_VALUES; any other string reads as off.
const ENABLED_FLAG_VALUES = new Set(['1', 'true', 'yes', 'on']);
const DISABLED_FLAG_VALUES = new Set(['0', 'false', 'no', 'off']);

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function closestE2eeName(name) {
  let best;
  for (const candidate of [
    ...E2EE_FLAGS,
    ...E2EE_PLANNED_FLAGS,
    'E2EE_CANARY_EMAILS',
    'E2EE_PQ_SWITCH_CANARY_EMAILS'
  ]) {
    const distance = editDistance(name, candidate);
    if (!best || distance < best.distance) best = { candidate, distance };
  }
  return best.candidate;
}

function flagEnabled(value) {
  return (
    typeof value === 'string' &&
    ENABLED_FLAG_VALUES.has(value.trim().toLowerCase())
  );
}

/**
 * Refuses E2EE flag values the Worker would misread, names it does not read
 * (a misspelled flag would otherwise stay silently off), and combinations it
 * would never open. A JSON boolean (`true` without quotes) reaches the Worker as a
 * boolean, which it reads as off. With `canaryAllowed` (the official
 * deployment), encrypted projects may be on while E2EE_KEYS_ENABLED is off:
 * the Worker then opens them only to accounts on the E2EE_CANARY_EMAILS
 * secret, which this offline check cannot see.
 */
function validateE2eeFlags(config, { canaryAllowed }) {
  const errors = [];
  const vars = config.vars ?? {};
  for (const name of Object.keys(vars)) {
    if (!name.startsWith('E2EE_') || E2EE_FLAGS.includes(name)) continue;
    if (name === 'E2EE_CANARY_EMAILS') continue;
    if (name === 'E2EE_PQ_SWITCH_CANARY_EMAILS') continue;
    if (E2EE_PLANNED_FLAGS.includes(name)) {
      const value = vars[name];
      const normalized =
        typeof value === 'string' ? value.trim().toLowerCase() : '';
      if (!DISABLED_FLAG_VALUES.has(normalized)) {
        errors.push(
          `vars.${name} is planned and not read by this release; set it to "false" or remove it`
        );
      }
      continue;
    }
    errors.push(
      `vars.${name} is not an end-to-end encryption flag this release reads; did you mean ${closestE2eeName(name)}?`
    );
  }
  for (const flag of E2EE_FLAGS) {
    if (!Object.hasOwn(vars, flag)) continue;
    const value = vars[flag];
    const normalized =
      typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (
      !ENABLED_FLAG_VALUES.has(normalized) &&
      !DISABLED_FLAG_VALUES.has(normalized)
    ) {
      errors.push(`vars.${flag} must be the string "true" or "false"`);
    }
  }
  for (const [flag, prerequisite] of E2EE_FLAG_PREREQUISITES) {
    if (!flagEnabled(vars[flag]) || flagEnabled(vars[prerequisite])) continue;
    if (
      canaryAllowed &&
      prerequisite === 'E2EE_KEYS_ENABLED' &&
      flag !== 'E2EE_PLAINTEXT_FROZEN'
    )
      continue;
    errors.push(`vars.${flag} requires vars.${prerequisite} to be "true"`);
  }
  if (
    flagEnabled(vars.E2EE_DEFAULT_ON) &&
    flagEnabled(vars.E2EE_REVERSE_ENABLED)
  ) {
    errors.push(
      'vars.E2EE_REVERSE_ENABLED must be "false" while vars.E2EE_DEFAULT_ON is "true"'
    );
  }
  if (Object.hasOwn(vars, 'E2EE_CANARY_EMAILS')) {
    errors.push(
      'vars.E2EE_CANARY_EMAILS must not list accounts in the config; set it with wrangler secret put'
    );
  }
  // The post-quantum switch's canary list names accounts too; only its
  // every-account form `*` carries no identifier and may live in the config.
  if (
    Object.hasOwn(vars, 'E2EE_PQ_SWITCH_CANARY_EMAILS') &&
    !(
      typeof vars.E2EE_PQ_SWITCH_CANARY_EMAILS === 'string' &&
      vars.E2EE_PQ_SWITCH_CANARY_EMAILS.trim() === '*'
    )
  ) {
    errors.push(
      'vars.E2EE_PQ_SWITCH_CANARY_EMAILS may only be "*" in the config; set an account list with wrangler secret put'
    );
  }
  return errors;
}

function parseConfig(path) {
  let source;
  try {
    source = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }

  const parsed = ts.parseConfigFileTextToJson(path, source);
  if (parsed.error) {
    const message = ts.flattenDiagnosticMessageText(
      parsed.error.messageText,
      '\n'
    );
    throw new Error(`Cannot parse ${path}: ${message}`);
  }
  return parsed.config;
}

function findBindingEntries(config) {
  const entries = [];
  const add = (kind, binding) => {
    if (typeof binding === 'string' && binding.trim()) {
      entries.push({ kind, binding });
    }
  };

  add('assets', config.assets?.binding);
  for (const item of config.d1_databases ?? []) add('D1', item.binding);
  for (const item of config.r2_buckets ?? []) add('R2', item.binding);
  for (const item of config.kv_namespaces ?? []) add('KV', item.binding);
  for (const item of config.queues?.producers ?? []) {
    add('Queue producer', item.binding);
  }
  for (const item of config.services ?? []) add('service', item.binding);
  for (const item of config.vectorize ?? []) add('Vectorize', item.binding);
  for (const item of config.hyperdrive ?? []) add('Hyperdrive', item.binding);
  for (const item of config.analytics_engine_datasets ?? []) {
    add('Analytics Engine', item.binding);
  }
  for (const item of config.send_email ?? []) add('email', item.name);
  for (const item of config.durable_objects?.bindings ?? []) {
    add('Durable Object', item.name);
  }
  if (config.ai) add('Workers AI', config.ai.binding);
  return entries;
}

function duplicateBindings(config) {
  const byName = new Map();
  for (const entry of findBindingEntries(config)) {
    const existing = byName.get(entry.binding) ?? [];
    existing.push(entry.kind);
    byName.set(entry.binding, existing);
  }
  return [...byName].filter(([, kinds]) => kinds.length > 1);
}

function binding(config, collection, name, key = 'binding') {
  return (config[collection] ?? []).find((item) => item?.[key] === name);
}

function validateCommon(config, { allowPlaceholders }) {
  const errors = [];
  const serialized = JSON.stringify(config);

  if (!allowPlaceholders && PLACEHOLDER.test(serialized)) {
    errors.push('replace every <YOUR_...> placeholder');
  }
  if (!config.name || (!allowPlaceholders && !WORKER_NAME.test(config.name))) {
    errors.push(
      'name must be a 1-63 character lowercase Worker name using letters, numbers, and hyphens'
    );
  }
  if (!config.main) errors.push('main is required');
  if (!config.assets?.binding) errors.push('assets.binding is required');
  if (
    !Array.isArray(config.assets?.run_worker_first) ||
    !config.assets.run_worker_first.includes('/api/*') ||
    !config.assets.run_worker_first.includes('/healthz')
  ) {
    errors.push('assets.run_worker_first must protect /api/* and /healthz');
  }
  // The asset layer's SPA fallback answers a missing chunk with the shell,
  // which `_headers` then marks immutable. The Worker owns misses instead.
  if (config.assets?.not_found_handling === 'single-page-application') {
    errors.push(
      'assets.not_found_handling must be "none" so the Worker answers missing chunks'
    );
  }

  const db = binding(config, 'd1_databases', 'DB');
  if (!db?.database_name || !db?.database_id || !db?.migrations_dir) {
    errors.push(
      'D1 binding DB requires database_name, database_id, and migrations_dir'
    );
  }
  if (
    db?.database_id &&
    !allowPlaceholders &&
    !D1_DATABASE_ID.test(db.database_id)
  ) {
    errors.push('D1 binding DB has an invalid database_id');
  }
  const bucket = binding(config, 'r2_buckets', 'ARTIFACTS');
  if (!bucket?.bucket_name) {
    errors.push('R2 binding ARTIFACTS requires bucket_name');
  }
  const room = (config.durable_objects?.bindings ?? []).find(
    (item) => item?.name === 'PROJECT_ROOM'
  );
  if (room?.class_name !== 'ProjectCollaborationRoom') {
    errors.push(
      'Durable Object binding PROJECT_ROOM must use ProjectCollaborationRoom'
    );
  }
  const email = binding(config, 'send_email', 'EMAIL', 'name');
  if (!Array.isArray(email?.allowed_sender_addresses)) {
    errors.push('email binding EMAIL requires allowed_sender_addresses');
  }

  for (const key of [
    'ENVIRONMENT',
    'AUTH_MODE',
    'PRODUCTION_GUARD',
    'AUTH_EMAIL_FROM',
    'PROJECT_INVITATION_EMAIL_FROM',
    'PUBLIC_APP_ORIGIN',
    'TURNSTILE_SITE_KEY'
  ]) {
    if (!config.vars?.[key]) errors.push(`vars.${key} is required`);
  }
  if (config.vars?.ENVIRONMENT !== 'beta') {
    errors.push('vars.ENVIRONMENT must be beta for a hosted deployment');
  }
  if (config.vars?.AUTH_MODE !== 'email-code') {
    errors.push('vars.AUTH_MODE must be email-code for a hosted deployment');
  }
  if (config.vars?.PRODUCTION_GUARD !== 'enabled') {
    errors.push('vars.PRODUCTION_GUARD must be enabled');
  }

  for (const secret of [...REQUIRED_SECRETS, STABLE_TURNSTILE_SECRET]) {
    if (Object.hasOwn(config.vars ?? {}, secret)) {
      errors.push(
        `vars.${secret} must not contain a secret; set it with wrangler secret put`
      );
    }
  }

  for (const [name, kinds] of duplicateBindings(config)) {
    errors.push(`binding ${name} is duplicated across ${kinds.join(', ')}`);
  }

  for (const route of config.routes ?? []) {
    const pattern = typeof route === 'string' ? route : route?.pattern;
    if (typeof pattern !== 'string' || !pattern.trim()) {
      errors.push('every route requires a non-empty pattern');
    } else if (pattern.includes('://')) {
      errors.push(`route ${pattern} must not include a URL scheme`);
    }
  }
  for (const cron of config.triggers?.crons ?? []) {
    if (typeof cron !== 'string' || cron.trim().split(/\s+/).length !== 5) {
      errors.push(`cron ${String(cron)} must contain five fields`);
    }
  }
  if (
    config.triggers?.crons?.length !== 1 ||
    config.triggers.crons[0] !== UPLOAD_CLEANUP_CRON
  ) {
    errors.push(
      `triggers.crons must contain only the upload cleanup schedule ${UPLOAD_CLEANUP_CRON}`
    );
  }

  return errors;
}

function sameOrigin(value, origin) {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value.trim()).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/**
 * Worker Previews (`previews` in wrangler.jsonc) inherit no bindings or vars,
 * so the official config must declare them, and they must never reach
 * production data, analytics or rate-limit budgets. Preview vars may differ
 * from production's on purpose (a flag tried in a Preview first), so only the
 * safety-relevant ones are pinned.
 */
function validateOfficialPreviews(config) {
  const previews = config.previews;
  if (!previews || typeof previews !== 'object') {
    return [
      'previews is required: without it Worker Previews run with no D1, R2 or Durable Object bindings'
    ];
  }
  const errors = [];
  const db = binding(previews, 'd1_databases', 'DB');
  if (!db?.database_name || !db?.database_id || !db?.migrations_dir) {
    errors.push(
      'previews D1 binding DB requires database_name, database_id, and migrations_dir'
    );
  } else if (!D1_DATABASE_ID.test(db.database_id)) {
    errors.push('previews D1 binding DB has an invalid database_id');
  }
  for (const item of previews.d1_databases ?? []) {
    if (
      item?.database_id === OFFICIAL.databaseId ||
      item?.database_name === OFFICIAL.databaseName
    ) {
      errors.push(
        `previews D1 binding ${item.binding} uses the production database`
      );
    }
  }
  if (!binding(previews, 'r2_buckets', 'ARTIFACTS')?.bucket_name) {
    errors.push('previews R2 binding ARTIFACTS requires bucket_name');
  }
  for (const item of previews.r2_buckets ?? []) {
    if (item?.bucket_name === OFFICIAL.bucketName) {
      errors.push(
        `previews R2 binding ${item.binding} uses the production bucket`
      );
    }
  }
  const room = (previews.durable_objects?.bindings ?? []).find(
    (item) => item?.name === 'PROJECT_ROOM'
  );
  if (room?.class_name !== 'ProjectCollaborationRoom') {
    errors.push(
      'previews Durable Object binding PROJECT_ROOM must use ProjectCollaborationRoom'
    );
  }
  // A script_name points the binding at another Worker's objects (production's
  // own name included); only same-Worker classes get per-Preview isolation.
  for (const item of previews.durable_objects?.bindings ?? []) {
    if (item?.script_name) {
      errors.push(
        `previews Durable Object binding ${item.name} must not set script_name`
      );
    }
  }
  if (!binding(previews, 'send_email', 'EMAIL', 'name')) {
    errors.push('previews email binding EMAIL is required for sign-in codes');
  }
  // A Preview's service binding calls the bound Worker's production deployment.
  for (const item of previews.services ?? []) {
    errors.push(
      `previews service binding ${item?.binding} would call a production Worker`
    );
  }

  const vars = previews.vars ?? {};
  if (vars.ENVIRONMENT !== 'beta') {
    errors.push('previews.vars.ENVIRONMENT must be beta');
  }
  if (vars.AUTH_MODE !== 'email-code') {
    errors.push('previews.vars.AUTH_MODE must be email-code');
  }
  if (vars.PRODUCTION_GUARD !== 'enabled') {
    errors.push('previews.vars.PRODUCTION_GUARD must be enabled');
  }
  // Invitation links from a Preview must reach neither channel's users.
  if (
    [OFFICIAL.publicOrigin, ...OFFICIAL_STABLE.servedOrigins].some((origin) =>
      sameOrigin(vars.PUBLIC_APP_ORIGIN, origin)
    )
  ) {
    errors.push(
      'previews.vars.PUBLIC_APP_ORIGIN must not send invitation links to production'
    );
  }
  for (const flag of ['GLIMPSE_BASIC_ENABLED', 'GLIMPSE_USAGE_ENABLED']) {
    if (flagEnabled(vars[flag]) || vars[flag] === true) {
      errors.push(`previews.vars.${flag} must be off`);
    }
  }
  for (const secret of [...REQUIRED_SECRETS, STABLE_TURNSTILE_SECRET]) {
    if (Object.hasOwn(vars, secret)) {
      errors.push(
        `previews.vars.${secret} must not contain a secret; set it with wrangler preview base-config secret put`
      );
    }
  }
  if (Object.hasOwn(vars, 'TURNSTILE_USE_STABLE_SECRET')) {
    errors.push('previews.vars.TURNSTILE_USE_STABLE_SECRET belongs to stable');
  }
  errors.push(
    ...validateE2eeFlags({ vars }, { canaryAllowed: true }).map((error) =>
      error.replaceAll('vars.', 'previews.vars.')
    )
  );

  const productionNamespaces = new Set(
    (config.ratelimits ?? []).map((limit) => limit?.namespace_id)
  );
  for (const limit of previews.ratelimits ?? []) {
    if (productionNamespaces.has(limit?.namespace_id)) {
      errors.push(
        `previews rate limit ${limit.name} shares production namespace ${limit.namespace_id}`
      );
    }
  }
  return errors;
}

function officialOriginUrl(originUrl) {
  return /(?:github\.com[/:])esaueng\/OpenZCAD(?:\.git)?$/i.test(
    originUrl.trim()
  );
}

export function validateDeploymentConfig(
  config,
  {
    target,
    originUrl = '',
    environment = {},
    configOnly = false,
    betaConfig = undefined
  }
) {
  if (target === 'dev') {
    const errors = [];
    const officialValues = [
      OFFICIAL.workerName,
      OFFICIAL.databaseName,
      OFFICIAL.databaseId,
      OFFICIAL.bucketName,
      OFFICIAL_STABLE.workerName,
      OFFICIAL_STABLE.databaseName,
      OFFICIAL_STABLE.databaseId,
      OFFICIAL_STABLE.bucketName,
      OFFICIAL.publicOrigin,
      ...OFFICIAL_STABLE.servedOrigins,
      OFFICIAL.turnstileSiteKey,
      OFFICIAL_STABLE.turnstileSiteKey,
      OFFICIAL.sender,
      OFFICIAL_STABLE.sender,
      LEGACY_SENDER
    ];
    const values = [
      config.name,
      ...(config.d1_databases ?? []).flatMap((db) => [
        db.database_name,
        db.database_id
      ]),
      ...(config.r2_buckets ?? []).map((bucket) => bucket.bucket_name),
      ...Object.values(config.vars ?? {})
    ];
    if (values.some((value) => officialValues.includes(value)))
      errors.push('Development configuration references an official resource.');
    if (config.routes?.length || config.send_email?.length || config.account_id)
      errors.push(
        'Development configuration must not route or send mail on an account.'
      );
    return errors;
  }
  const allowPlaceholders = target === 'example';
  const errors = [
    ...validateCommon(config, { allowPlaceholders }),
    ...validateE2eeFlags(config, { canaryAllowed: target === 'official' })
  ];
  const db = binding(config, 'd1_databases', 'DB');
  const bucket = binding(config, 'r2_buckets', 'ARTIFACTS');
  const email = binding(config, 'send_email', 'EMAIL', 'name');
  const room = (config.durable_objects?.bindings ?? []).find(
    (item) => item?.name === 'PROJECT_ROOM'
  );
  if (
    target !== 'stable' &&
    Object.hasOwn(config.vars ?? {}, 'TURNSTILE_USE_STABLE_SECRET')
  ) {
    errors.push('vars.TURNSTILE_USE_STABLE_SECRET belongs to stable');
  }

  if (target === 'official' || target === 'stable') {
    const stable = target === 'stable';
    const resources = stable ? OFFICIAL_STABLE : OFFICIAL;
    const checks = [
      [config.name, resources.workerName, 'Worker name'],
      [config.assets?.binding, OFFICIAL.assetBinding, 'asset binding'],
      [config.build?.command, RELEASE_BUILD_CHECK, 'release build check'],
      [db?.binding, OFFICIAL.databaseBinding, 'D1 binding'],
      [db?.database_name, resources.databaseName, 'D1 database name'],
      [db?.database_id, resources.databaseId, 'D1 database ID'],
      [bucket?.binding, OFFICIAL.bucketBinding, 'R2 binding'],
      [bucket?.bucket_name, resources.bucketName, 'R2 bucket name'],
      [email?.name, OFFICIAL.emailBinding, 'email binding'],
      [room?.name, OFFICIAL.durableObjectBinding, 'Durable Object binding'],
      [
        config.vars?.TURNSTILE_SITE_KEY,
        resources.turnstileSiteKey,
        'Turnstile site key'
      ],
      ...(stable
        ? []
        : [
            [
              config.vars?.PUBLIC_APP_ORIGIN,
              OFFICIAL.publicOrigin,
              'public origin'
            ]
          ]),
      // Each channel mails from its own domain: noreply@beta.zcad.app for
      // beta, noreply@zcad.app for stable.
      [config.vars?.AUTH_EMAIL_FROM, resources.sender, 'authentication sender'],
      [
        config.vars?.PROJECT_INVITATION_EMAIL_FROM,
        resources.sender,
        'invitation sender'
      ],
      [
        JSON.stringify(email?.allowed_sender_addresses),
        JSON.stringify([resources.sender]),
        'allowed email sender'
      ]
    ];
    for (const [actual, expected, label] of checks) {
      if (actual !== expected) {
        errors.push(`${label} changed from the official deployment value`);
      }
    }
    const glimpse = binding(config, 'services', 'GLIMPSE');
    if (
      (glimpse ||
        ['GLIMPSE_BASIC_ENABLED', 'GLIMPSE_USAGE_ENABLED'].some(
          (flag) =>
            flagEnabled(config.vars?.[flag]) || config.vars?.[flag] === true
        )) &&
      (glimpse?.service !== 'glimpse' ||
        glimpse?.entrypoint !==
          (stable ? 'OpenZCADStableIngest' : 'OpenZCADIngest') ||
        glimpse?.environment !== undefined)
    ) {
      errors.push(
        `GLIMPSE must use the ${stable ? 'stable' : 'beta'} entrypoint`
      );
    }
    if (stable) {
      if (config.vars?.TURNSTILE_USE_STABLE_SECRET !== 'true') {
        errors.push('stable must enable vars.TURNSTILE_USE_STABLE_SECRET');
      }
      if (!config.secrets?.required?.includes(STABLE_TURNSTILE_SECRET)) {
        errors.push(
          `stable must declare ${STABLE_TURNSTILE_SECRET} as required`
        );
      }
      if (
        !OFFICIAL_STABLE.publicOrigins.includes(config.vars?.PUBLIC_APP_ORIGIN)
      ) {
        errors.push(
          `public origin must be one of ${OFFICIAL_STABLE.publicOrigins.join(', ')}`
        );
      }
      // Stable has its own resources and no Preview environment.
      if (config.previews !== undefined) {
        errors.push('stable must not define previews; Previews belong to beta');
      }
      const betaValues = [
        OFFICIAL.workerName,
        OFFICIAL.databaseName,
        OFFICIAL.databaseId,
        OFFICIAL.bucketName
      ];
      const values = [
        ...(config.d1_databases ?? []).flatMap((item) => [
          item?.database_name,
          item?.database_id
        ]),
        ...(config.r2_buckets ?? []).map((item) => item?.bucket_name),
        ...(config.durable_objects?.bindings ?? []).map(
          (item) => item?.script_name
        )
      ];
      if (values.some((value) => betaValues.includes(value))) {
        errors.push('stable references a beta resource');
      }
      for (const item of config.services ?? []) {
        if (item !== glimpse)
          errors.push(`unexpected stable service binding ${item?.binding}`);
      }
      // Rate-limit namespaces are account-wide budgets: one shared with beta
      // lets beta traffic spend stable's limit. They can only be compared
      // against beta's actual config.
      if (!betaConfig) {
        errors.push(
          'stable validation needs the beta config (wrangler.jsonc) to compare rate-limit namespaces'
        );
      } else {
        const betaNamespaces = new Set(
          [
            ...(betaConfig.ratelimits ?? []),
            ...(betaConfig.previews?.ratelimits ?? [])
          ].map((limit) => limit?.namespace_id)
        );
        for (const limit of config.ratelimits ?? []) {
          if (betaNamespaces.has(limit?.namespace_id)) {
            errors.push(
              `stable rate limit ${limit.name} shares beta namespace ${limit.namespace_id}`
            );
          }
        }
      }
    } else {
      errors.push(...validateOfficialPreviews(config));
    }
    if (originUrl && !officialOriginUrl(originUrl)) {
      errors.push(
        `official deployment requires an esaueng/OpenZCAD origin; found ${originUrl}`
      );
    }
    if (
      environment.GITHUB_ACTIONS === 'true' &&
      environment.GITHUB_REPOSITORY !== OFFICIAL.repository
    ) {
      errors.push(
        `official deployment is not allowed from GitHub repository ${environment.GITHUB_REPOSITORY || '(unknown)'}`
      );
    }
    if (
      !configOnly &&
      environment.GITHUB_ACTIONS === 'true' &&
      environment.GITHUB_REF !==
        `refs/heads/${stable ? OFFICIAL_STABLE.branch : 'main'}`
    ) {
      errors.push(
        `official deployment is not allowed from GitHub ref ${environment.GITHUB_REF || '(unknown)'}`
      );
    }
  } else if (target === 'selfhost') {
    if (!config.account_id || !ACCOUNT_ID.test(config.account_id)) {
      errors.push('self-hosting account_id must be a 32-character account ID');
    }
    const checks = [
      [config.name, OFFICIAL.workerName],
      [config.name, OFFICIAL_STABLE.workerName],
      [db?.database_name, OFFICIAL_STABLE.databaseName],
      [db?.database_id, OFFICIAL_STABLE.databaseId],
      [bucket?.bucket_name, OFFICIAL_STABLE.bucketName],
      [db?.database_name, OFFICIAL.databaseName],
      [db?.database_id, OFFICIAL.databaseId],
      [bucket?.bucket_name, OFFICIAL.bucketName],
      [config.vars?.TURNSTILE_SITE_KEY, OFFICIAL.turnstileSiteKey],
      [config.vars?.TURNSTILE_SITE_KEY, OFFICIAL_STABLE.turnstileSiteKey],
      [config.vars?.PUBLIC_APP_ORIGIN, OFFICIAL.publicOrigin],
      ...OFFICIAL_STABLE.servedOrigins.map((origin) => [
        config.vars?.PUBLIC_APP_ORIGIN,
        origin
      ]),
      ...[OFFICIAL.sender, OFFICIAL_STABLE.sender, LEGACY_SENDER].flatMap(
        (sender) => [
          [config.vars?.AUTH_EMAIL_FROM, sender],
          [config.vars?.PROJECT_INVITATION_EMAIL_FROM, sender]
        ]
      )
    ];
    for (const [actual, value] of checks) {
      if (actual === value) {
        errors.push(`self-hosting configuration still references ${value}`);
      }
    }
    for (const route of config.routes ?? []) {
      const pattern = typeof route === 'string' ? route : route?.pattern;
      if (/^(?:\*\.)?(?:zcad\.app|zcad\.esau\.app)(?:\/.*)?$/i.test(pattern)) {
        errors.push(`self-hosting configuration still references ${pattern}`);
      }
    }
  } else if (target === 'example') {
    if (!config.account_id) errors.push('example account_id is required');
  } else {
    errors.push(`unknown target ${target}`);
  }

  return errors;
}

function readOriginUrl() {
  try {
    return execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return '';
  }
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1]?.endsWith('validate-deployment-config.mjs')) {
  const configPath = argument('--config');
  const target = argument('--target');
  if (!configPath || !target) {
    console.error(
      'Usage: node scripts/validate-deployment-config.mjs --config <path> --target <official|stable|selfhost|example|dev> [--config-only]'
    );
    process.exit(2);
  }

  try {
    const config = parseConfig(configPath);
    // Stable is checked against the beta config beside it (wrangler.jsonc).
    const betaConfig =
      target === 'stable'
        ? parseConfig(join(dirname(configPath), 'wrangler.jsonc'))
        : undefined;
    const errors = validateDeploymentConfig(config, {
      target,
      betaConfig,
      originUrl: readOriginUrl(),
      environment: process.env,
      configOnly: process.argv.includes('--config-only')
    });
    if (errors.length) {
      for (const error of errors) console.error(`- ${error}`);
      process.exit(1);
    }
    console.log(`${configPath} is valid for ${target} deployment.`);
    const requiredSecrets = REQUIRED_SECRETS.map((name) =>
      target === 'stable' && name === 'TURNSTILE_SECRET_KEY'
        ? STABLE_TURNSTILE_SECRET
        : name
    );
    console.log(
      `Required Worker secrets: ${requiredSecrets.join(', ')}. Verify them with wrangler secret list before deployment.`
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
