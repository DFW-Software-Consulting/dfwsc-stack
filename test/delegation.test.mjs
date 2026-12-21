import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs'
import {
  delegationIssues,
  HOST_REVIEWER_MODELS,
  delegationNotice,
  isAllowedModel,
  migrateDelegationConfig,
  normalizeModel,
  normalizeRole,
  resolveDelegation,
  resolveConfigDelegation,
} from '../templates/.dfwsc/hooks/lib/delegation.mjs'

test('delegation resolves approved pools, aliases, overrides, and fallback', () => {
  assert.equal(normalizeRole('dfwscReviewer'), 'reviewer')
  assert.equal(normalizeRole('my-role'), 'myRole')
  assert.equal(normalizeRole(normalizeRole('my-role')), 'myRole')
  assert.deepEqual(resolveDelegation({ preset: 'fast', model: 'not-approved', fallback: ['high'] }), {
    role: null, tier: 'small', preset: 'small', override: null, fallback: ['high'], model: 'opencode-go/subq-savant-1.4-free',
  })
  assert.equal(resolveDelegation({ tier: 'high', model: 'Fable' }).model, 'Fable')
  assert.equal(resolveDelegation({ model: 'astra' }).model, 'Astra')
  assert.equal(resolveConfigDelegation({ delegation: { presets: { careful: { tier: 'high' } }, preset: 'careful' } }).tier, 'high')
  assert.equal(delegationNotice(resolveDelegation({ role: 'reviewer' })), 'Delegating: reviewer → openai-codex/gpt-5.6-sol (standard)')
  assert.equal(resolveConfigDelegation({ delegation: { overrides: { reviewer: 'Fable' } } }, { role: 'reviewer', model: 'gpt-4' }).valid, false)
})

test('delegation migration preserves unrelated keys and is idempotent/hash checked', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-delegation-'))
  const path = join(root, 'config.json')
  const initial = JSON.stringify({ unrelated: { keep: true }, delegation: { role: 'reviewer', model: 'unsafe', fallback: ['small', 'bogus'] } }, null, 2) + '\n'
  writeFileSync(path, initial)
  const first = migrateDelegationConfig({ path })
  assert.equal(first.ok, true)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).unrelated.keep, true)
  const second = migrateDelegationConfig({ path })
  assert.equal(second.changed, false)
  assert.equal(migrateDelegationConfig({ path, expectedHash: 'bad' }).ok, false)
  writeFileSync(path, '{malformed')
  assert.equal(migrateDelegationConfig({ path }).ok, false)
})

test('configured role override wins tier and requested aliases normalize before lookup', () => {
  const config = {
    safety: {
      delegation: {
        roles: { dfwscReviewer: { tier: 'small' } },
        overrides: { REVIEW: 'Fable' },
      },
    },
  }
  const resolved = resolveConfigDelegation(config, { subagent_type: 'DFWSCREVIEWER', model: 'haiku' })
  assert.equal(resolved.valid, true)
  assert.equal(resolved.compatible, false)
  assert.equal(resolved.model, 'Fable')
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'review', model: 'Fable' }).model, 'Fable')
  assert.equal(normalizeRole(normalizeRole('DFWSC_REVIEWER')), 'reviewer')
})

test('agent takes deterministic precedence over subagent_type', () => {
  const resolved = resolveConfigDelegation(
    { delegation: { roles: { agentRole: { tier: 'small' }, reviewer: { tier: 'high' } } } },
    { agent: 'agent-role', subagent_type: 'reviewer' },
  )
  assert.equal(resolved.role, 'agentRole')
  assert.equal(resolved.tier, 'small')
})

test('normalization preserves model-keyed overrides, canonicalizes lowercase models, and is idempotent', () => {
  const input = {
    roles: { reviewer: { model: 'sonnet' } },
    presets: { careful: { model: 'SONNET' } },
    overrides: { 'openai-codex/gpt-5.6-sol': 'Fable' },
  }
  const normalized = resolveConfigDelegation({ delegation: input }, { model: 'openai-codex/gpt-5.6-sol' })
  assert.equal(normalized.model, 'Fable')
  assert.equal(normalized.valid, true)
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-delegation-model-'))
  const path = join(root, 'config.json')
  writeFileSync(path, JSON.stringify({ delegation: input }, null, 2) + '\n')
  const migrated = migrateDelegationConfig({ path })
  assert.equal(migrated.ok, true)
  const afterFirst = readFileSync(path, 'utf8')
  assert.equal(JSON.parse(afterFirst).delegation.overrides['openai-codex/gpt-5.6-sol'], 'Fable')
  assert.equal(JSON.parse(afterFirst).delegation.roles.reviewer.model, 'Sonnet')
  assert.equal(JSON.parse(afterFirst).delegation.presets.careful.model, 'Sonnet')
  const second = migrateDelegationConfig({ path })
  assert.equal(second.changed, false)
  assert.equal(readFileSync(path, 'utf8'), afterFirst)
})

test('unrequested custom presets cannot match a null requested preset', () => {
  const resolved = resolveConfigDelegation({
    delegation: { presets: { fast: { override: 'Fable' } } },
  }, {})
  assert.equal(resolved.model, 'openai-codex/gpt-5.6-sol')
})

test('unsupported requests are invalid and disabled delegation emits no resolution', () => {
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'small' } }, { model: 'gpt-4' }).valid, false)
  assert.equal(resolveConfigDelegation({ delegation: { enabled: false } }, { model: 'Haiku' }), null)
  assert.equal(resolveConfigDelegation({ safety: { delegation: { enabled: true } } }, { model: 'Haiku' }), null)
  assert.equal(resolveConfigDelegation({}, { model: 'Haiku' }), null)
})

test('a present non-string model is invalid; absent, null and blank models stay model-less', () => {
  const config = { delegation: { tier: 'small' } }
  for (const model of [7, false, {}, ['Haiku']]) assert.equal(resolveConfigDelegation(config, { model }).valid, false)
  for (const model of [undefined, null, '', '  ']) assert.equal(resolveConfigDelegation(config, { model }).valid, true)
})

test('role-less requests do not inherit reviewer configuration', () => {
  const config = { delegation: { roles: { reviewer: { tier: 'small' } }, overrides: { reviewer: 'Fable' } } }
  const roleless = resolveConfigDelegation(config, {})
  assert.equal(roleless.role, null)
  assert.equal(roleless.model, 'openai-codex/gpt-5.6-sol')
  assert.equal(roleless.tier, 'standard')
  assert.equal(delegationNotice(roleless), 'Delegating: unspecified → openai-codex/gpt-5.6-sol (standard)')
  assert.equal(resolveConfigDelegation(config, { role: 'reviewer' }).model, 'Fable')
  assert.equal(resolveConfigDelegation(config, { agent: 'review' }).model, 'Fable')
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'general' }).model, 'openai-codex/gpt-5.6-sol')
  assert.equal(resolveDelegation({}).role, null)
})

test('configured tier and preset constrain requested models, tiers, and presets', () => {
  const high = { delegation: { tier: 'high' } }
  assert.equal(resolveConfigDelegation(high, { model: 'Haiku' }).compatible, false)
  assert.equal(resolveConfigDelegation(high, { tier: 'small' }).compatible, false)
  assert.equal(resolveConfigDelegation(high, { preset: 'fast' }).compatible, false)
  const inside = resolveConfigDelegation(high, { model: 'Fable' })
  assert.equal(inside.compatible, true)
  assert.equal(inside.model, 'Fable')
  assert.equal(resolveConfigDelegation(high, {}).model, 'Astra')
  const role = { delegation: { tier: 'high', roles: { worker: { tier: 'small' } } } }
  assert.equal(resolveConfigDelegation(role, { role: 'worker', model: 'Fable' }).compatible, false)
  assert.equal(resolveConfigDelegation(role, { role: 'worker', model: 'Haiku' }).compatible, true)
  const preset = { delegation: { preset: 'small' } }
  assert.equal(resolveConfigDelegation(preset, { model: 'Sonnet' }).compatible, false)
  assert.equal(resolveConfigDelegation(preset, { model: 'Haiku' }).compatible, true)
})

test('explicit overrides supply an omitted model; conflicting or unsupported models stay denied', () => {
  const config = { delegation: { roles: { worker: {} }, overrides: { worker: 'Fable' } } }
  const omitted = resolveConfigDelegation(config, { role: 'worker' })
  assert.equal(omitted.valid, true)
  assert.equal(omitted.compatible, true)
  assert.equal(omitted.model, 'Fable')
  assert.equal(omitted.enforceable, false)
  assert.equal(resolveConfigDelegation(config, { role: 'worker', model: 'Fable' }).enforceable, true)
  assert.equal(resolveConfigDelegation(config, { role: 'worker', model: 'Haiku' }).compatible, false)
  assert.equal(resolveConfigDelegation(config, { role: 'worker', model: 'gpt-4' }).valid, false)
})

test('misspelled configured delegation values are reported, never silently accepted', () => {
  const delegation = {
    tier: 'standrad',
    preset: 'fastt',
    model: 'Sonet',
    fallback: ['small', 'bogus'],
    override: 'gpt-4',
    roles: { reviewer: { tier: 'hgh', model: 'Haiku', fallback: 'small' } },
    presets: { careful: { override: 'Fabel' } },
    overrides: { reviewer: 'Fabel' },
  }
  const issues = delegationIssues(delegation)
  for (const path of ['tier', 'preset', 'model', 'fallback[1]', 'override', 'roles.reviewer.tier', 'roles.reviewer.fallback', 'presets.careful.override', 'overrides.reviewer']) {
    assert.ok(issues.some(issue => issue.startsWith(`delegation.${path}:`)), path)
  }
  assert.equal(issues.some(issue => issue.includes('roles.reviewer.model')), false)
  const validated = validateConfig({ safety: { delegation } })
  assert.equal(validated.valid, false)
  assert.ok(validated.errors.some(error => error.startsWith('safety.delegation.tier:')))
  assert.deepEqual(delegationIssues({ tier: 'Standard', preset: 'fast', model: 'sonnet', fallback: ['SMALL'] }), [])
  assert.equal(validateConfig({ delegation: { tier: 'standard', override: 'Fable' } }).valid, true)
})

test('resolver fails closed when configuration holds an invalid value', () => {
  for (const delegation of [{ tier: 'standrad' }, { roles: { reviewer: { override: 'Fabel' } } }, { overrides: { reviewer: 'nope' } }, { fallback: ['smal'] }]) {
    const resolved = resolveConfigDelegation({ delegation }, { role: 'reviewer' })
    assert.equal(resolved.valid, false)
    assert.equal(resolved.compatible, false)
    assert.match(resolved.reason, /^Invalid delegation configuration: /)
  }
})

test('migration keeps invalid configured values verbatim and warns', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-delegation-invalid-'))
  const path = join(root, 'config.json')
  const delegation = { role: 'review', model: 'unsafe', override: 'Fabel', fallback: ['SMALL', 'bogus'], roles: { reviewer: { model: 'nope', tier: 'hgh' } }, overrides: { reviewer: 'bad' } }
  writeFileSync(path, JSON.stringify({ delegation }, null, 2) + '\n')
  const result = migrateDelegationConfig({ path })
  assert.equal(result.ok, true)
  assert.ok(result.warnings.some(warning => warning.includes('delegation.model') && warning.includes('"unsafe"')))
  assert.ok(result.warnings.some(warning => warning.includes('delegation.fallback[1]')))
  const after = JSON.parse(readFileSync(path, 'utf8')).delegation
  assert.equal(after.role, 'reviewer')
  assert.equal(after.model, 'unsafe')
  assert.equal(after.override, 'Fabel')
  assert.deepEqual(after.fallback, ['small', 'bogus'])
  assert.deepEqual(after.roles.reviewer, { model: 'nope', tier: 'hgh' })
  assert.deepEqual(after.overrides, { reviewer: 'bad' })
  assert.equal(migrateDelegationConfig({ path }).changed, false)
})

test('malformed shapes and unknown keys fail closed with explicit diagnostics', () => {
  const cases = [
    [{ roles: 'x' }, 'delegation.roles: expected an object'],
    [{ presets: [] }, 'delegation.presets: expected an object'],
    [{ overrides: 'Fable' }, 'delegation.overrides: expected an object'],
    [{ enabled: 'false' }, 'delegation.enabled: expected a boolean'],
    [{ teir: 'high' }, 'delegation.teir: unknown delegation key'],
    [{ roles: { reviewer: { modle: 'Fable' } } }, 'delegation.roles.reviewer.modle: unknown delegation key'],
    [{ roles: { reviewer: { roles: {} } } }, 'delegation.roles.reviewer.roles: unknown delegation key'],
    [{ roles: { reviewer: 'Fable' } }, 'delegation.roles.reviewer: expected an object'],
    [{ presets: { fastt: { tier: 'small' } } }, 'delegation.presets.fastt: unknown preset'],
    [{ overrides: { reviewr: 'Fable' } }, 'delegation.overrides.reviewr: unknown override key'],
    [{ roles: { review: {}, reviewer: {} } }, 'duplicates roles.review after normalization'],
    [{ overrides: { review: 'Fable', reviewer: 'Haiku' } }, 'duplicates overrides.review after normalization'],
    ['x', 'delegation: expected an object or boolean'],
  ]
  for (const [delegation, expected] of cases) {
    const issues = delegationIssues(delegation)
    assert.ok(issues.some(issue => issue.includes(expected)), JSON.stringify(delegation) + ' -> ' + issues.join('|'))
    const validated = validateConfig({ delegation })
    assert.equal(validated.valid, false, JSON.stringify(delegation))
    assert.ok(validated.errors.some(error => error.includes(expected)))
    const resolved = resolveConfigDelegation({ delegation }, { role: 'reviewer' })
    assert.equal(resolved.valid, false)
    assert.equal(resolved.compatible, false)
  }
  assert.deepEqual(delegationIssues({ enabled: false, roles: { worker: { tier: 'small' } }, overrides: { worker: 'Haiku', high: 'Fable', Sonnet: 'Sonnet' } }), [])
})

test('an invalid safety.delegation block is not bypassed by a valid top-level block (and vice versa)', () => {
  const good = { tier: 'high' }
  for (const config of [{ delegation: good, safety: { delegation: { tier: 'standrad' } } }, { delegation: { teir: 'high' }, safety: { delegation: good } }, { delegation: 'x', safety: { delegation: good } }]) {
    const resolved = resolveConfigDelegation(config, { role: 'reviewer' })
    assert.equal(resolved.valid, false)
    assert.match(resolved.reason, /^Invalid delegation configuration: /)
  }
  assert.equal(resolveConfigDelegation({ delegation: good, safety: { delegation: { tier: 'small' } } }, {}).valid, true)
  const validated = validateConfig({ delegation: good, safety: { delegation: { teir: 'x' } } })
  assert.ok(validated.errors.some(error => error.startsWith('safety.delegation.teir:')))
})

test('migration keeps malformed shapes and colliding aliases verbatim', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-delegation-shape-'))
  const path = join(root, 'config.json')
  const delegation = { role: 'review', teir: 'high', roles: 'x', overrides: { review: 'Fable', reviewer: 'Haiku', reviewr: 'Sonnet' } }
  writeFileSync(path, JSON.stringify({ delegation }, null, 2) + '\n')
  const result = migrateDelegationConfig({ path })
  assert.equal(result.ok, true)
  for (const part of ['delegation.teir', 'delegation.roles', 'delegation.overrides.reviewr', 'duplicates overrides.review']) assert.ok(result.warnings.some(w => w.includes(part)), part)
  const after = JSON.parse(readFileSync(path, 'utf8')).delegation
  assert.equal(after.teir, 'high')
  assert.equal(after.roles, 'x')
  assert.deepEqual(after.overrides, { review: 'Fable', reviewer: 'Haiku', reviewr: 'Sonnet' })
  assert.equal(migrateDelegationConfig({ path }).changed, false)
})

test('config loading: invalid delegation is reported but not malformed; any other invalid value still is', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadConfig } = await import('../templates/.dfwsc/hooks/lib/config.mjs');
  const load = value => {
    const root = mkdtempSync(join(tmpdir(), 'dfwsc-deleg-'));
    try {
      mkdirSync(join(root, '.dfwsc'));
      writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify(value));
      return loadConfig(root);
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const onlyDelegation = load({ delegation: { teir: 'high' } });
  assert.equal(onlyDelegation.malformed, undefined);
  assert.match(onlyDelegation.delegationErrors[0], /^delegation\.teir/);
  assert.equal(validateConfig({ delegation: { teir: 'high' } }).valid, false);
  assert.equal(load({ delegation: { teir: 'high' }, verification: 'x' }).malformed, true);
});

test('top-level delegation takes precedence over safety.delegation, and an invalid one in either denies', () => {
  const config = { delegation: { tier: 'high' }, safety: { delegation: { tier: 'small' } } };
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'reviewer' }).tier, 'high');
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'high' }, safety: { delegation: { tier: 'bogus' } } }, {}).valid, false);
});

test('fallback is a resolution fallback: first entry only when nothing else selects a tier', () => {
  assert.equal(resolveDelegation({ fallback: ['small', 'high'] }).tier, 'small')
  assert.equal(resolveDelegation({ fallback: ['small', 'high'] }).model, 'opencode-go/subq-savant-1.4-free')
  assert.equal(resolveDelegation({ tier: 'high', fallback: ['small'] }).tier, 'high')
  assert.equal(resolveDelegation({ model: 'Sonnet', fallback: ['small'] }).tier, 'standard')
  assert.deepEqual(resolveDelegation({ fallback: ['small', 'bogus', 'small', 'high'] }).fallback, ['small', 'high'])
})

test('model-less reviewer resolves the host-pinned model; explicit conflicts stay denied', () => {
  const config = { delegation: { tier: 'standard', fallback: ['small', 'high'] } }
  const claude = resolveConfigDelegation(config, { subagent_type: 'dfwsc-reviewer' }, { host: 'claude' })
  assert.equal(claude.model, 'Sonnet')
  assert.equal(claude.enforceable, true)
  assert.equal(delegationNotice(claude), 'Delegating: reviewer → Sonnet (standard)')
  const codex = resolveConfigDelegation(config, { subagent_type: 'dfwsc-reviewer' }, { host: 'codex' })
  assert.equal(codex.model, 'openai-codex/gpt-5.6-sol')
  assert.equal(codex.enforceable, true)
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'worker' }, { host: 'claude' }).enforceable, false)
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'dfwsc-reviewer' }).enforceable, false)
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'high' } }, { subagent_type: 'dfwsc-reviewer' }, { host: 'claude' }).enforceable, false)
  assert.equal(resolveConfigDelegation({ delegation: { overrides: { reviewer: 'Fable' } } }, { subagent_type: 'dfwsc-reviewer' }, { host: 'claude' }).enforceable, false)
  assert.equal(resolveConfigDelegation(config, { subagent_type: 'dfwsc-reviewer', model: 'Haiku' }, { host: 'claude' }).compatible, false)
  // An explicit model is enforceable only when it is the host's own; the other side of a pair carries the host's member as `pair`.
  const cross = (model, host) => resolveConfigDelegation({ delegation: { fallback: ['standard'] } }, { subagent_type: 'worker', model }, { host })
  assert.deepEqual([cross('Sonnet', 'claude').enforceable, cross('Sonnet', 'claude').pair], [true, undefined])
  assert.deepEqual([cross('gpt-5.6-sol', 'codex').enforceable, cross('openai-codex/gpt-5.6-sol', 'codex').pair], [true, undefined])
  assert.deepEqual([cross('openai-codex/gpt-5.6-sol', 'claude').enforceable, cross('openai-codex/gpt-5.6-sol', 'claude').pair], [false, 'Sonnet'])
  assert.deepEqual([cross('Sonnet', 'codex').enforceable, cross('Sonnet', 'codex').pair], [false, 'openai-codex/gpt-5.6-sol'])
  assert.equal(resolveConfigDelegation({}, { model: 'Fable' }, { host: 'codex' }), null)
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'high' } }, { model: 'Fable' }, { host: 'codex' }).pair, 'Astra')
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'high' } }, { model: 'Fable' }).enforceable, true)
})

test('model-less requests of every role resolve to the calling host\'s own model for the tier', () => {
  const expected = {
    claude: { high: 'Fable', standard: 'Sonnet', small: 'Haiku' },
    codex: { high: 'Astra', standard: 'openai-codex/gpt-5.6-sol', small: 'opencode-go/subq-savant-1.4-free' },
  }
  for (const [host, tiers] of Object.entries(expected)) {
    for (const [tier, model] of Object.entries(tiers)) {
      for (const subagent_type of ['worker', 'dfwsc-reviewer']) {
        const resolved = resolveConfigDelegation({ delegation: { tier } }, { subagent_type }, { host })
        assert.equal(resolved.model, model, `${host} ${tier} ${subagent_type}`)
        assert.equal(resolved.tier, tier)
        assert.equal(resolved.enforceable, subagent_type === 'dfwsc-reviewer' && model === HOST_REVIEWER_MODELS[host])
      }
    }
  }
  // A configured override still wins over the tier mapping (paired to the host's member); explicit requests are never replaced.
  assert.equal(resolveConfigDelegation({ delegation: { roles: { worker: {} }, overrides: { worker: 'Fable' } } }, { subagent_type: 'worker' }, { host: 'codex' }).model, 'Astra')
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'high' } }, { subagent_type: 'worker', model: 'Fable' }, { host: 'codex' }).model, 'Fable')
})

test('a configured model resolves through cross-host pairing without changing tier', () => {
  const resolve = (delegation, host, request = { subagent_type: 'worker' }) => resolveConfigDelegation({ delegation }, request, { host })
  // Other host's model maps to the calling host's pair in the same tier.
  for (const [host, configured, tier, model] of [
    ['codex', 'Fable', 'high', 'Astra'],
    ['codex', 'Sonnet', 'standard', 'openai-codex/gpt-5.6-sol'],
    ['codex', 'Haiku', 'small', 'opencode-go/subq-savant-1.4-free'],
    ['claude', 'Astra', 'high', 'Fable'],
    ['claude', 'openai-codex/gpt-5.6-sol', 'standard', 'Sonnet'],
    ['claude', 'opencode-go/subq-savant-1.4-free', 'small', 'Haiku'],
    ['opencode', 'Sonnet', 'standard', 'openai-codex/gpt-5.6-sol'],
    ['opencode', 'Haiku', 'small', 'opencode-go/subq-savant-1.4-free'],
    // The host's own model is honored as written.
    ['claude', 'Haiku', 'small', 'Haiku'],
    ['codex', 'gpt-5.6-sol', 'standard', 'openai-codex/gpt-5.6-sol'],
  ]) {
    for (const config of [{ model: configured }, { roles: { worker: { model: configured } } }]) {
      const resolved = resolve(config, host)
      assert.equal(resolved.model, model, `${host} ${configured}`)
      assert.equal(resolved.tier, tier, `${host} ${configured}`)
      assert.equal(resolved.compatible, true)
    }
  }
  // An unknown host keeps the configured model; an explicit request still wins over the configured model.
  assert.equal(resolve({ model: 'Fable' }, undefined).model, 'Fable')
  assert.equal(resolve({ model: 'Fable' }, 'codex', { subagent_type: 'worker', model: 'Fable' }).model, 'Fable')
})

test('a configured override maps to the calling host\'s pair in its tier, like a configured model', () => {
  const at = (delegation, host, request = { subagent_type: 'worker' }) => resolveConfigDelegation({ delegation }, request, { host });
  for (const [host, override, paired] of [['claude', 'Astra', 'Fable'], ['claude', 'Fable', 'Fable'], ['codex', 'Sonnet', 'openai-codex/gpt-5.6-sol'], ['opencode', 'Sonnet', 'openai-codex/gpt-5.6-sol'], ['opencode', 'Haiku', 'opencode-go/subq-savant-1.4-free']]) {
    for (const config of [{ override }, { roles: { worker: { override } } }, { presets: { standard: { override } }, preset: 'standard' }, { roles: { worker: {} }, overrides: { worker: override } }]) {
      const none = at(config, host);
      assert.equal(none.model, paired, `${host} ${override} ${JSON.stringify(config)}`);
      assert.equal(none.compatible, true);
      const own = at(config, host, { subagent_type: 'worker', model: paired });
      assert.deepEqual([own.compatible, own.model], [true, paired]);
    }
  }
  // The configured spelling from the other host is compatible but cross-host; a different model conflicts.
  const cross = at({ override: 'Astra' }, 'claude', { subagent_type: 'worker', model: 'Astra' });
  assert.deepEqual([cross.compatible, cross.enforceable, cross.pair], [true, false, 'Fable']);
  assert.equal(at({ override: 'Astra' }, 'claude', { subagent_type: 'worker', model: 'Sonnet' }).compatible, false);
  assert.equal(at({ override: 'Sonnet' }, 'codex', { subagent_type: 'worker', model: 'Fable' }).compatible, false);
  assert.equal(at({ override: 'Astra' }, undefined, { subagent_type: 'worker', model: 'Fable' }).compatible, false);
  // Codex: the prefixed spelling is not a runnable slug; the bare one is enforceable.
  assert.equal(at({ override: 'Sonnet' }, 'codex', { subagent_type: 'worker', model: 'gpt-5.6-sol' }).enforceable, true);
  assert.equal(at({ override: 'Sonnet' }, 'codex', { subagent_type: 'worker', model: 'openai-codex/gpt-5.6-sol' }).enforceable, false);
  assert.equal(at({ tier: 'standard' }, 'opencode', { subagent_type: 'worker', model: 'openai-codex/gpt-5.6-sol' }).enforceable, true);
})

test('a bare Codex model slug is accepted as its provider-prefixed pool member', () => {
  assert.equal(normalizeModel('gpt-5.6-sol'), 'openai-codex/gpt-5.6-sol')
  assert.equal(normalizeModel('GPT-5.6-SOL'), 'openai-codex/gpt-5.6-sol')
  assert.equal(resolveConfigDelegation({ delegation: { tier: 'standard' } }, { subagent_type: 'worker', model: 'gpt-5.6-sol' }, { host: 'codex' }).model, 'openai-codex/gpt-5.6-sol')
  assert.equal(isAllowedModel('other/gpt-5.6-sol'), false)
  assert.equal(isAllowedModel('gpt-5.6'), false)
})

test('shipped reviewer templates pin the model approved for their host and the same pool', async () => {
  const { readFileSync } = await import('node:fs')
  const { HOST_REVIEWER_MODELS, HOST_REVIEWER_PINS, isAllowedModel } = await import('../templates/.dfwsc/hooks/lib/delegation.mjs')
  const claude = readFileSync(new URL('../templates/.claude/agents/dfwsc-reviewer.md', import.meta.url), 'utf8')
  const codex = readFileSync(new URL('../templates/.codex/agents/dfwsc-reviewer.toml', import.meta.url), 'utf8')
  assert.match(claude, new RegExp(`^model: ${HOST_REVIEWER_MODELS.claude}$`, 'm'))
  assert.match(codex, /^model = "gpt-5\.6-sol"$/m)
  assert.equal(HOST_REVIEWER_PINS.codex, 'gpt-5.6-sol')
  assert.equal(HOST_REVIEWER_MODELS.codex, 'openai-codex/gpt-5.6-sol')
  for (const model of [...Object.values(HOST_REVIEWER_MODELS), ...Object.values(HOST_REVIEWER_PINS)]) assert.equal(isAllowedModel(model), true)
  assert.equal(normalizeModel(HOST_REVIEWER_PINS.codex), HOST_REVIEWER_MODELS.codex)
  const opencode = readFileSync(new URL('../templates/.opencode/agents/dfwsc-reviewer.md', import.meta.url), 'utf8')
  assert.doesNotMatch(opencode, /^(?:tier|preset|fallback):/m)
})
