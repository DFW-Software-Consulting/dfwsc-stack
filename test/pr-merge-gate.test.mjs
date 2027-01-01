import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { installProject } from '../scripts/install.mjs'
import { handle } from '../templates/.dfwsc/hooks/dfwsc-hook.mjs'
import { inspectCommand as shared } from '../templates/.dfwsc/hooks/lib/gates/command-rules.mjs'
import { inspectCommand as mirror } from '../templates/.opencode/plugins/dfwsc-safety/lib/gates/command-rules.mjs'
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js'

const graphql = (name) => `mutation { ${name}(input: {pullRequestId: "x"}) { clientMutationId } }`
const api = 'https://api.github.com'
const rest = `${api}/repos/o/r/pulls/12/merge`

const denied = [
  // gh pr merge
  'gh pr merge',
  'gh pr merge 12',
  'gh pr merge 12 --squash --delete-branch',
  'gh pr merge 12 --auto --squash',
  'gh pr merge 12 --admin',
  'gh pr merge https://github.com/o/r/pull/12',
  'gh -R o/r pr merge 12',
  'gh --repo=o/r pr merge 12',
  'gh pr -R o/r merge 12',
  'gh pr --repo o/r merge 12',
  '/usr/bin/gh pr merge 12',
  'env GH_TOKEN=x gh pr merge 12',
  'GH_TOKEN=x gh pr merge 12',
  'timeout 60 gh pr merge 12',
  'cd /tmp && gh pr merge 12',
  'gh pr checks 12 && gh pr merge 12',
  'echo "$(gh pr merge 12)"',
  'bash -c "gh pr merge 12"',
  'bash -c "gh pr merge $N"',
  'eval "gh pr merge $N"',
  "echo 'gh pr merge 12' | sh",
  "bash <<'EOF'\ngh pr merge 12\nEOF",
  'echo 12 | xargs gh pr merge',
  'xargs -I{} gh -R o/r pr merge {}',
  'ssh host gh pr merge 12',
  "ssh host 'gh pr merge 12'",
  "watch 'gh pr merge 12'",
  "parallel 'gh pr merge {}' ::: 12",
  "flock /tmp/l -c 'gh pr merge 12'",
  // --help and --disable-auto only count as real options
  'gh pr merge 12 --body "--help"',
  'gh pr merge 12 -b --help',
  'gh pr merge 12 --subject --disable-auto',
  'gh pr merge 12 -t --help',
  'gh pr merge 12 -b -h',
  'gh pr merge 12 --subject -h',
  'gh pr merge 12 -st --help',
  'gh pr merge 12 --disable-auto=false',
  // gh api, merge endpoint
  'gh api -X PUT repos/o/r/pulls/12/merge',
  'gh api --method PUT repos/o/r/pulls/12/merge',
  'gh api --method=PUT /repos/o/r/pulls/12/merge',
  'gh api -XPUT repos/o/r/pulls/12/merge',
  'gh api repos/o/r/pulls/12/merge -X DELETE',
  'gh api repos/o/r/pulls/12/merge -f merge_method=squash',
  'gh api repos/o/r/pulls/12/merge -F merge_method=squash',
  'gh api repos/o/r/pulls/12/merge --field=merge_method=squash',
  'gh api repos/o/r/pulls/12/merge --raw-field merge_method=squash',
  'gh api repos/o/r/pulls/12/merge --input body.json',
  `gh api ${rest} -X PUT`,
  'gh api repos/{owner}/{repo}/pulls/12/merge -X PUT',
  'gh api "repos/o/r/pulls/$PR/merge" -X PUT',
  'gh api -H "Accept: application/vnd.github+json" -X PUT repos/o/r/pulls/12/merge',
  'bash -c "gh api -X PUT repos/o/r/pulls/$N/merge"',
  'echo 12 | xargs -I{} gh api -X PUT repos/o/r/pulls/{}/merge',
  // branch merge API
  'gh api repos/o/r/merges -f base=main -f head=feat',
  'gh api -X POST repos/o/r/merges',
  'gh api -X POST "repos/${SLUG}/merges"',
  // GraphQL
  ...['mergePullRequest', 'enablePullRequestAutoMerge', 'enqueuePullRequest', 'mergeBranch']
    .map((name) => `gh api graphql -f query='${graphql(name)}'`),
  `gh api graphql -F query='${graphql('mergePullRequest')}'`,
  `gh api graphql --raw-field=query='${graphql('mergePullRequest')}'`,
  `gh api graphql -F query=@- <<'EOF'\n${graphql('mergePullRequest')}\nEOF`,
  `gh api graphql --input - <<'EOF'\n${JSON.stringify({ query: graphql('mergePullRequest') })}\nEOF`,
  `gh api graphql -f query="$(cat <<'EOF'\n${graphql('mergePullRequest')}\nEOF\n)"`,
  // curl and wget against the GitHub API
  `curl -X PUT ${rest}`,
  `curl -XPUT ${rest}`,
  `curl -sS --request PUT ${rest}`,
  `curl --request=PUT ${rest}`,
  `curl -d '{}' ${rest}`,
  `curl --json '{}' ${rest}`,
  `curl -H "Authorization: Bearer $TOKEN" -X PUT ${rest}`,
  'curl -X PUT https://github.example.com/api/v3/repos/o/r/pulls/12/merge',
  `curl -X POST ${api}/repos/o/r/merges -d '{"base":"main","head":"feat"}'`,
  `curl ${api}/graphql -d '${JSON.stringify({ query: graphql('mergePullRequest') })}'`,
  `curl ${api}/graphql -d @- <<'EOF'\n${JSON.stringify({ query: graphql('enqueuePullRequest') })}\nEOF`,
  `wget --method=PUT ${rest}`,
  `wget --method PUT ${rest}`,
  `wget --post-data=x ${rest}`,
]

const allowed = [
  'gh pr view 12',
  'gh pr view 12 --json mergeable,mergedAt',
  'gh pr create --title x --body y',
  'gh pr checks 12 --watch',
  'gh pr list --state merged',
  'git merge origin/main',
  'git fetch origin && git merge --no-ff origin/main',
  'gh pr merge --help',
  'gh pr merge -h',
  'gh pr merge 12 -h',
  'xargs -a files.txt grep -n "gh pr merge"',
  'find . -name "*.md" -exec grep -n "gh pr merge" {} +',
  "watch 'gh pr checks 12'",
  'gh pr merge 12 --disable-auto',
  'gh pr merge --disable-auto 12 -R o/r',
  // reads of the merge endpoint and other API writes
  'gh api repos/o/r/pulls/12/merge',
  'gh api -X GET repos/o/r/pulls/12/merge -f x=y',
  'gh api --method HEAD repos/o/r/pulls/12/merge',
  'gh api repos/o/r/pulls/12',
  "gh api repos/o/r/issues/12/comments -f body='gh pr merge 12'",
  'gh api repos/o/r/contents/docs/merges -X PUT -f message=x',
  `gh api graphql -f query='${graphql('disablePullRequestAutoMerge')}'`,
  `gh api graphql -f query='${graphql('dequeuePullRequest')}'`,
  "gh api graphql -f query='query { repository(owner: \"o\", name: \"r\") { pullRequest(number: 1) { mergeable } } }'",
  `gh api graphql -f query='mutation { addComment(input: {subjectId: "x", body: "mergePullRequest(now)"}) { clientMutationId } }'`,
  `curl ${rest}`,
  `curl -I ${rest}`,
  `curl -G -d per_page=1 ${rest}`,
  'curl -X PUT https://example.com/repos/o/r/pulls/12/merge',
  `curl -H "Referer: ${rest}" -d x https://example.com/hook`,
  `wget -qO- ${rest}`,
  // text that only mentions the command
  "echo 'gh pr merge 12'",
  'echo "then run: gh pr merge 12"',
  "grep -rn 'gh pr merge' .",
  'git commit -m "docs: never run gh pr merge"',
  'gh pr create --title t --body "a person runs gh pr merge 12"',
  "gh pr comment 12 --body 'run: gh pr merge 12 --repo o/r'",
  "cat > notes.md <<'EOF'\ngh pr merge 12\nEOF",
  "gh pr create --title t --body \"$(cat <<'EOF'\nRun gh pr merge 12 yourself.\nEOF\n)\"",
  "git commit -F - <<'EOF'\nfeat: note\n\ngh pr merge 12\nEOF",
  "sed -i 's/gh pr merge/x/' notes.md",
  'node notify.js "run gh pr merge 12"',
]

for (const [label, inspect] of [['shared lib', shared], ['OpenCode mirror', mirror]]) {
  test(`${label}: every pull request merge form is denied and says a person must merge`, () => {
    const missed = denied.filter((command) => inspect(command)?.id !== 'pr-merge')
    assert.deepEqual(missed, [])
    for (const command of denied) assert.match(inspect(command).message, /^A person must merge\./, command)
  })

  test(`${label}: reads, local merges and mentions stay allowed`, () => {
    const blocked = allowed.filter((command) => inspect(command) !== null)
    assert.deepEqual(blocked, [])
  })

  test(`${label}: the message gives the command for the user to run`, () => {
    const lead = 'A person must merge. Give the user this command to run in their own terminal: '
    assert.equal(inspect('gh pr merge 12 --auto -R o/r').message, `${lead}gh pr merge 12 --repo o/r`)
    assert.equal(inspect('gh pr merge https://github.com/o/r/pull/7 --admin').message, `${lead}gh pr merge 7 --repo o/r`)
    assert.equal(inspect('gh api -X PUT repos/o/r/pulls/9/merge').message, `${lead}gh pr merge 9 --repo o/r`)
    assert.equal(inspect('gh pr merge "$N" --repo "$REPO"').message, `${lead}gh pr merge <number> --repo <owner>/<repo>`)
  })

  test(`${label}: the message only ever fills in literal values`, () => {
    const lead = 'A person must merge. Give the user this command to run in their own terminal: '
    const unknownRepo = `${lead}gh pr merge 12 --repo <owner>/<repo>`
    const url = 'https://api.github.com/repos'
    for (const path of [
      '${OWNER}/${REPO}', '$(echo o)/$(echo r)', '`echo o`/`echo r`', '$OWNER/$REPO', 'o/${REPO}', '${OWNER}/r', '${SLUG}',
    ]) {
      // A single variable holding owner/repo is one path segment.
      if (path !== '${SLUG}') {
        assert.equal(inspect(`gh api -X PUT "repos/${path}/pulls/12/merge"`).message, unknownRepo, path)
        assert.equal(inspect(`curl -X PUT "${url}/${path}/pulls/12/merge"`).message, unknownRepo, path)
      }
    }
    for (const number of ['${PR}', '$(cat n)', '`cat n`', '$PR']) {
      assert.equal(inspect(`gh api -X PUT "repos/o/r/pulls/${number}/merge"`).message, `${lead}gh pr merge <number> --repo o/r`, number)
    }
    assert.equal(inspect('gh pr merge "https://github.com/o/r/pull/1$N"').message, `${lead}gh pr merge <number> --repo <owner>/<repo>`)
  })
}

function project(config) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-merge-'))
  if (config !== undefined) {
    mkdirSync(join(root, '.dfwsc'))
    writeFileSync(join(root, '.dfwsc/config.json'), typeof config === 'string' ? config : JSON.stringify(config))
  }
  return root
}

const allOff = {
  schemaVersion: 1,
  safety: {
    verificationBeforePush: false, requireLinkedWorktree: false,
    secrets: { enabled: false }, pr: { enabled: false }, completion: { enabled: false },
    publicText: { enabled: false }, sharedDatabase: { enabled: false },
    subagents: { enabled: false }, readLimits: { enabled: false },
  },
}

async function hookDecision(host, root, command) {
  const result = await handle(host, JSON.stringify({
    cwd: root, tool_name: 'Bash', tool_input: { command }, hook_event_name: 'PreToolUse', session_id: 's1',
  }))
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null
}

for (const host of ['claude', 'codex']) {
  test(`${host}: the merge rule is on with no config, every safety flag off and a malformed config`, async () => {
    for (const config of [undefined, allOff, '{ not json']) {
      const root = project(config)
      try {
        const out = await hookDecision(host, root, 'gh pr merge 12')
        assert.equal(out?.permissionDecision, 'deny', String(JSON.stringify(config)))
        assert.match(out.permissionDecisionReason, /^\[dfwsc-safety:pr-merge\] A person must merge\./)
        const localMerge = await hookDecision(host, root, 'git merge origin/main')
        // A malformed config already blocks every mutating git command; that block is not this rule's.
        if (typeof config === 'string') assert.match(localMerge.permissionDecisionReason, /^\[dfwsc-safety:config\]/)
        else assert.equal(localMerge, null)
      } finally { rmSync(root, { recursive: true, force: true }) }
    }
  })
}

test('OpenCode plugin denies a pull request merge and allows a pull request view', async () => {
  const root = project(allOff)
  try {
    const hooks = []
    await plugin.setup({
      location: { directory: root },
      tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} } } },
      session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
    })
    const run = async (command) => {
      for (const [name, cb] of hooks) if (name === 'execute.before') await cb({ tool: 'shell', input: { command } })
    }
    await assert.rejects(run('gh pr merge 12'), /dfwsc-safety:pr-merge.*A person must merge/)
    await run('gh pr view 12')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('OMP extension blocks a pull request merge and allows a pull request view', async () => {
  const root = project(allOff)
  try {
    installProject(root)
    const handlers = []
    const extension = await import(join(root, '.omp/extensions/dfwsc-safety.js'))
    await extension.default({ on: (name, handler) => { if (name === 'tool_call') handlers.push(handler) } })
    const call = (command) => handlers[0]({ toolName: 'bash', input: { command } }, { cwd: root })
    assert.match((await call('gh pr merge 12'))?.reason ?? '', /A person must merge/)
    assert.equal(await call('gh pr view 12'), undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
