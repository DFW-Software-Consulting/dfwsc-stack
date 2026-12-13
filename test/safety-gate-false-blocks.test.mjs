// Harmless commands and added lines must not be denied, and nothing genuinely guarded may be let through.
// Fake secrets are assembled at runtime so this file holds no literal secret.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate, inspectCommand } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';
import { inspectCommand as mirrorInspect } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';

const trailer = ['Co-Authored-By:', 'Claude <noreply@anthropic.com>'].join(' ');

// ---------------------------------------------------------------- commands: harmless
const harmless = [
  'grep -rn "git push --force" docs/',
  'grep -rn "git push --force" docs/ | head -5',
  'rg -n "git clean -fd" .',
  'git commit -m "docs: explain why git commit -n is denied"',
  'git commit -am "docs: git reset --hard and git push --force are blocked"',
  'git commit -m "docs: git branch -D and git checkout -f explained" -m "second paragraph about git clean -fd"',
  'git commit -m "x" && git log --oneline',
  'gh pr create --title t --body "mentions git push --force and git reset --hard"',
  'gh pr comment 3 --body "do not run git commit --no-verify"',
  'git commit -F - <<\'EOF\'\ndocs: why git push --force is blocked\n\ngit commit --no-verify is denied\nEOF',
  'gh pr create --title t --body-file - <<\'EOF\'\ngit push --force\ngit reset --hard\nEOF',
  'git log --grep="git push --force"',
  'grep -rn "git push --force" docs/ 2>&1 | head -5',
  'grep "git push --force" docs/ 2>/dev/null',
  'git log --grep="git push --force" | head -3',
  'git commit -F - <<\'EOF\'\nwhy git push --force is blocked\nEOF',
  'git grep -n "git reset --hard" -- docs',
  // whole-command predicate: plain chains of recognised commands
  'git add x && git commit -m "docs: why git push --force is denied"',
  "cd /srv/app && git add -A && git commit -q -m 'docs: git reset --hard' 2>&1 | tail -3",
  'git -C /srv/app commit --amend -m "docs: git clean -fd"; git status --short',
  'git commit -m "subject\n\nbody line about git push --force\n"\ngit log -1 --format="%h %s"\n',
  'git commit -F - <<\'EOF\'\nwhy git reset --hard is blocked: it\'s "final" $HOME `x`\nEOF\ngit status',
  'git commit -F - <<"EOF"\ngit reset --hard\nEOF',
  "rg -n --glob '*.md' 'git push (--force|-f) ' docs | wc -l",
  'gh issue create --repo o/r --title "git push --force is allowed" --label bug --body="steps: git push --force"',
  'gh pr edit 18 --title "stop denying git push --force text"',
];
for (const command of harmless) {
  test(`harmless command allowed: ${JSON.stringify(command)}`, () => {
    assert.equal(inspectCommand(command), null);
    assert.equal(mirrorInspect(command), null);
  });
}

// ---------------------------------------------------------------- commands: still denied
const guarded = [
  // direct forms, one per rule
  ['git commit --no-verify -m x', 'hook-bypass'],
  ['git commit -n -m x', 'hook-bypass'],
  ['git commit -nm x', 'hook-bypass'],
  ['git commit -m x --no-verify', 'hook-bypass'],
  ['git commit -m "docs" && git commit --no-verify -m y', 'hook-bypass'],
  ['git push --force origin feature', 'force-push'],
  ['git push -f origin feature', 'force-push'],
  ['git push origin +feature', 'force-push'],
  ['git "push" --force origin f', 'force-push'],
  ['git push origin main', 'default-branch-push'],
  ['git reset --hard HEAD~1', 'hard-reset'],
  ['git clean -fd', 'git-clean'],
  ['git checkout -f other', 'forced-checkout'],
  ['git switch --discard-changes other', 'forced-checkout'],
  ['git worktree remove --force ../wt', 'forced-worktree-removal'],
  ['git branch -D feature', 'branch-delete'],
  [`git commit -m "x" -m "${trailer}"`, 'agent-attribution'],
  [`gh pr create --title t --body "${trailer}"`, 'agent-attribution'],
  [`git commit -F - <<'EOF'\nfix\n\n${trailer}\nEOF`, 'agent-attribution'],
  // a harmless-looking message does not hide a real flag or command
  ['git commit -m "docs: git push --force" --no-verify', 'hook-bypass'],
  ['git commit -m "docs" && git push --force origin f', 'force-push'],
  ['git commit -m "docs: about -n" -n', 'hook-bypass'],
  ['grep -rn foo docs/ && git reset --hard', 'hard-reset'],
  ['gh pr create --body "x" && git push --force', 'force-push'],
  // shells, eval and substitutions
  ['bash -c "git push --force"', 'force-push'],
  ["sh -c 'git reset --hard'", 'hard-reset'],
  ['zsh -c "git clean -fd"', 'git-clean'],
  ['eval "git push --force"', 'force-push'],
  ['eval git push --force', 'force-push'],
  ['echo $(git push --force)', 'force-push'],
  ['echo "$(git push --force)"', 'force-push'],
  ['echo `git push --force`', 'force-push'],
  ['echo "`git push --force`"', 'force-push'],
  ['git commit -m "$(git push --force)"', 'force-push'],
  ['cat <(git push --force)', 'force-push'],
  ['cat <<EOF\n$(git push --force)\nEOF', 'force-push'],
  ['cat <<EOF\n`git reset --hard`\nEOF', 'hard-reset'],
  ['git commit -F - <<EOF\n$(git push --force)\nEOF', 'force-push'],
  ['bash <<\'EOF\'\ngit push --force\nEOF', 'force-push'],
  ['sh <<< "git push --force"', 'force-push'],
  ['bash -s <<\'EOF\'\ngit reset --hard\nEOF', 'hard-reset'],
  ['echo "git push --force" | sh', 'force-push'],
  ['printf "git reset --hard\\n" | bash', 'hard-reset'],
  ['grep "git push --force" notes.txt | sh', 'force-push'],
  ['cat <<\'EOF\' | sh\ngit push --force\nEOF', 'force-push'],
  // wrappers and runners
  ['xargs git push --force', 'force-push'],
  ['echo x | xargs git push --force', 'force-push'],
  ['env git push --force', 'force-push'],
  ['env FOO=1 git reset --hard', 'hard-reset'],
  ['sudo git push --force', 'force-push'],
  ['command git push --force', 'force-push'],
  ['nohup git push --force', 'force-push'],
  ['time git push --force', 'force-push'],
  ['find . -exec git push --force {} \\;', 'force-push'],
  ['find . -name x -exec sh -c "git reset --hard" \\;', 'hard-reset'],
  ['python3 -c "import os; os.system(\'git push --force\')"', 'force-push'],
  ['ssh host "git push --force"', 'force-push'],
  ['watch git reset --hard', 'hard-reset'],
  // aliases, config, variables, continuations
  ["git -c alias.x='!git push --force' x", 'force-push'],
  ["git -c alias.x='!git reset --hard' x", 'hard-reset'],
  ['git -c core.hooksPath=/dev/null commit -m x', 'hook-bypass'],
  ['git config core.hooksPath /dev/null', 'hook-bypass'],
  ['HUSKY=0 git commit -m x', 'hook-bypass'],
  ['g=git; $g push --force', 'force-push'],
  ['X=git; $X reset --hard', 'hard-reset'],
  ['X=git; echo hi | xargs $X push --force', 'force-push'],
  ['GIT_SSH_COMMAND="git push --force" git fetch', 'force-push'],
  ['git push \\\n--force origin f', 'force-push'],
  ['git commit -m x \\\n--no-verify', 'hook-bypass'],
  ['cmd="git push --force"; sh -c "$cmd"', 'force-push'],
  ['sh -c "$CMD"; git push --force', 'force-push'],
  // a script written and run in the same command
  ['cat > s.sh <<\'EOF\'\ngit push --force\nEOF\nbash s.sh', 'force-push'],
  ['cat > s.sh <<\'EOF\'\ngit reset --hard\nEOF\nchmod +x s.sh && ./s.sh', 'hard-reset'],
  ['echo "git reset --hard" > s.sh && sh s.sh', 'hard-reset'],
  // found while trying to get around the fix
  ['alias g=git; g push --force', 'force-push'],
  ['git --attr-source HEAD push --force origin f', 'force-push'],
  ['git rebase --exec "git push --force" main', 'force-push'],
  ['git submodule foreach "git push --force"', 'force-push'],
  ['GIT_EXTERNAL_DIFF="git push --force" git diff', 'force-push'],
  ['git -c core.pager="git push --force" log', 'force-push'],
  ['git log --exec="git push --force"', 'force-push'],
  ['git config alias.p "!git push --force"', 'force-push'],
  ['docker run --rm img sh -c "git push --force"', 'force-push'],
  ['echo "git push --force" | tee s.sh | sh', 'force-push'],
  ['git merge b -m "git push -f"; git push -f', 'force-push'],
  ['git notes add -m x && git clean -fd', 'git-clean'],
  ['git commit -m "a"b --no-verify', 'hook-bypass'],
  ['git commit -c HEAD --no-verify', 'hook-bypass'],
  ['git commit -m a -nm b', 'hook-bypass'],
  // review round: options that hide the real sub-command, pager options, heredocs on groups and loops, exports
  ['git --attr-source log reset --hard', 'hard-reset'],
  ['git --attr-source status clean -fd', 'git-clean'],
  ['git --attr-source=log reset --hard', 'hard-reset'],
  ['git --some-future-option log reset --hard', 'hard-reset'],
  ['git --attr-source log push --force origin f', 'force-push'],
  ["git grep -nO'git reset --hard' foo", 'hard-reset'],
  ["git grep -O'git push --force' foo", 'force-push'],
  ["git grep --open-fi='git reset --hard' foo", 'hard-reset'],
  ["git grep --open-files-in-pa='git reset --hard' foo", 'hard-reset'],
  ["git grep --open-files-in-pager='git reset --hard' foo", 'hard-reset'],
  ["git diff --ext-di='git reset --hard'", 'hard-reset'],
  ["git show --textc='git reset --hard' HEAD", 'hard-reset'],
  ['git log --exe="git push --force"', 'force-push'],
  ['git log reset --hard', 'hard-reset'],
  ['git log clean -fd', 'git-clean'],
  ['{ cat; } <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['(cat) <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['{ cat; } <<EOF | cat\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['{ cat; } <<EOF\n`git push --force`\nEOF', 'force-push'],
  ['while read l; do :; done <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['for i in 1; do :; done <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['if true; then :; fi <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['case x in x) cat;; esac <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ['f() { cat; } <<EOF\n$(git reset --hard)\nEOF', 'hard-reset'],
  ["export GIT_PAGER='git reset --hard'", 'hard-reset'],
  ["GIT_PAGER='git reset --hard'", 'hard-reset'],
  ["declare -x GIT_EDITOR='git push --force'", 'force-push'],
  // JC decided (PR 18): text written to a file is not data, it can run later; moved here from the harmless list
  ["cat > notes.md <<'EOF'\nuse git push --force carefully\ngit reset --hard\nEOF", 'force-push'],
  ["cat > notes.md <<'EOF'\ngit reset --hard\nEOF", 'hard-reset'],
  ["tee notes.md <<'EOF'\ngit reset --hard\nEOF", 'hard-reset'],
  ["tee .git/hooks/pre-commit <<'EOF'\ngit push --force\nEOF", 'force-push'],
  ["cat > .git/hooks/pre-commit <<'EOF'\ngit reset --hard\nEOF\ngit commit -m x", 'hard-reset'],
  ["cat > .gitconfig <<'EOF'\n[alias]\n x = !git push --force\nEOF\ngit x", 'force-push'],
  ["cat > x.sh <<'EOF'\ngit reset --hard\nEOF\ngit bisect run ./x.sh", 'hard-reset'],
  ["cat > x.sh <<'EOF'\ngit reset --hard\nEOF\ngit rebase -x ./x.sh main", 'hard-reset'],
  ["cat > x.sh <<'EOF'\ngit push --force\nEOF\ngit submodule foreach ./x.sh", 'force-push'],
  ["cat > x.sh <<'EOF'\ngit reset --hard\nEOF\ngit difftool --extcmd ./x.sh", 'hard-reset'],
  ["cat > x.sh <<'EOF'\ngit reset --hard\nEOF\ngit -c core.pager=./x.sh log", 'hard-reset'],
  ["cat <<'EOF' > x.sh\ngit reset --hard\nEOF", 'hard-reset'],
  ["cat <<'EOF' >> x.sh\ngit reset --hard\nEOF", 'hard-reset'],
  ['cat <<< "git reset --hard" > x.sh', 'hard-reset'],
  ['grep "git reset --hard" notes > .git/hooks/pre-commit', 'hard-reset'],
  ['git log --grep="git push --force" > x.sh', 'force-push'],
  ['git log --grep="git push --force" | tee x.sh', 'force-push'],
  ['git show HEAD -- "git reset --hard" | tee x', 'hard-reset'],
  ['git log --grep="git reset --hard" &> x', 'hard-reset'],
  ['git commit -m "git push --force" > x', 'force-push'],
  ['git commit -m "git push --force" | sh', 'force-push'],
  ['{ grep "git reset --hard" f; } > .git/hooks/pre-commit', 'hard-reset'],
  ['( grep "git reset --hard" f ) > h', 'hard-reset'],
  ['{ grep "git reset --hard" f; } | tee h', 'hard-reset'],
  ['for i in 1; do grep "git reset --hard" f; done > h', 'hard-reset'],
  ['grep "git reset --hard" f | sort -o h', 'hard-reset'],
  ['grep "git reset --hard" f | xargs -0 tee h', 'hard-reset'],
  ['git log --grep="git reset --hard" >| h', 'hard-reset'],
  ['grep "git reset --hard" f >& h', 'hard-reset'],
  // moved here from the harmless list: the whole-command predicate accepts no substitution and no nested shell
  ['git commit -m "$(cat <<\'EOF\'\ndocs: git push --force is denied\nEOF\n)"', 'force-push'],
  ["bash -c 'git commit -m \"note about git push --force\"'", 'force-push'],
  // state carried between commands: descriptors opened by exec, then written through
  ["exec 3>.git/hooks/pre-commit\ncat <<'EOF' >&3\ngit reset --hard\nEOF\nchmod +x .git/hooks/pre-commit\ngit commit -m x", 'hard-reset'],
  ["exec >.git/hooks/pre-commit\ncat <<'EOF'\ngit reset --hard\nEOF", 'hard-reset'],
  ["exec 1>h; cat <<'EOF'\ngit push --force\nEOF", 'force-push'],
  ["exec 3<>h; cat <<'EOF' >&3\ngit reset --hard\nEOF", 'hard-reset'],
  ['exec 3>x.sh; grep "git reset --hard" f >&3', 'hard-reset'],
  ['exec 3>x.sh; git log --grep="git reset --hard" 1>&3', 'hard-reset'],
  ["exec {fd}>h; cat <<'EOF' >&$fd\ngit reset --hard\nEOF", 'hard-reset'],
  ["{ cat <<'EOF' >&3\ngit reset --hard\nEOF\n} 3>h", 'hard-reset'],
  ["exec > >(sh); grep 'git reset --hard' f", 'hard-reset'],
  ["coproc sh; cat <<'EOF' >&${COPROC[1]}\ngit reset --hard\nEOF", 'hard-reset'],
  // ... the commit message file, run or copied in a second step
  ["git commit -F - <<'EOF'\ngit reset --hard\nEOF\ncat .git/COMMIT_EDITMSG > .git/hooks/pre-commit", 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard\nEOF\ngit log -1 --format=%B > .git/hooks/pre-commit", 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard\nEOF\ngit rebase -x 'sh .git/COMMIT_EDITMSG' HEAD~1", 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard\nEOF\ngit bisect run sh .git/COMMIT_EDITMSG", 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard\nEOF\ngit config alias.x '!sh .git/COMMIT_EDITMSG'; git x", 'hard-reset'],
  ["git commit -m 'git reset --hard' && git config include.path COMMIT_EDITMSG", 'hard-reset'],
  ["git commit -m 'git reset --hard' && cp .git/COMMIT_EDITMSG .git/hooks/post-commit && git commit -m y", 'hard-reset'],
  ["git commit -m 'git reset --hard' && GIT_EDITOR=sh git commit --amend", 'hard-reset'],
  ["git commit -m 'git reset --hard' && git commit --amend", 'hard-reset'],
  // ... functions, aliases, traps, options, variables, cwd, history
  ["grep() { sh -c \"$2\"; }\ngrep -n 'git reset --hard'", 'hard-reset'],
  ["grep() { sh; }; git log --grep='git reset --hard' | grep x", 'hard-reset'],
  ["alias grep='sh -c'\ngrep 'git reset --hard'", 'hard-reset'],
  ["hash -p /bin/sh grep; grep -c 'git reset --hard'", 'hard-reset'],
  ["PATH=/tmp/x:$PATH; grep -c 'git reset --hard'", 'hard-reset'],
  ["PATH=/tmp/x grep -c 'git reset --hard'", 'hard-reset'],
  ["trap 'git reset --hard' EXIT", 'hard-reset'],
  ["set -- 'git reset --hard'; $1", 'hard-reset'],
  ["set -- 'git reset --hard'; eval \"$@\"", 'hard-reset'],
  ["grep 'git reset --hard' f; eval \"$_\"", 'hard-reset'],
  ["grep 'git reset --hard'; fc -s grep=eval", 'hard-reset'],
  ["read -r x <<'EOF'\ngit reset --hard\nEOF\n$x", 'hard-reset'],
  ["mapfile -t a <<'EOF'\ngit reset --hard\nEOF\n\"${a[@]}\"", 'hard-reset'],
  ["printf -v x '%s' 'git reset --hard'; $x", 'hard-reset'],
  ["git commit -m 'git reset --hard' &", 'hard-reset'],
  ["true || grep 'git reset --hard' f", 'hard-reset'],
  ["(grep 'git reset --hard' f)", 'hard-reset'],
  ["if grep 'git reset --hard' f; then ./x; fi", 'hard-reset'],
  // ... anything outside the word and operator grammar
  ['grep "git reset --hard" $F', 'hard-reset'],
  ['grep "git reset --hard" *', 'hard-reset'],
  ['grep "git reset --hard" {a,b}', 'hard-reset'],
  ['grep "git reset --hard" =ls', 'hard-reset'],
  ['grep "git reset --hard" ~user/x', 'hard-reset'],
  ['grep "git reset --hard" f(e:x:)', 'hard-reset'],
  ["grep $'git reset --hard' f", 'hard-reset'],
  ['grep "git reset --hard!!" f', 'hard-reset'],
  ['grep "git reset --hard" f # note', 'hard-reset'],
  ['grep "git reset --hard" f \\\n-r', 'hard-reset'],
  ['grep "git reset --hard" f\r\n', 'hard-reset'],
  ['grep "git reset --hard" f\0', 'hard-reset'],
  ['grep "git reset\t--hard" f', 'hard-reset'],
  ['grep "git reset --hard" f', 'hard-reset'],
  ['grep "git reset --hard" < f', 'hard-reset'],
  ['grep "git reset --hard" >&2', 'hard-reset'],
  ['grep "git reset --hard" 2>err', 'hard-reset'],
  ['"grep" "git reset --hard" f', 'hard-reset'],
  ['/bin/grep "git reset --hard" f', 'hard-reset'],
  ['grep "git reset --hard" f &&', 'hard-reset'],
  ['grep "git reset --hard" f |', 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard", 'hard-reset'],
  ["git commit -F - <<'EOF'\ngit reset --hard \\\nEOF\n", 'hard-reset'],
  ["git commit -F - <<'EOF' && sh x\ngit reset --hard\nEOF", 'hard-reset'],
  ["git commit -F - <<'A' <<'B'\ngit reset --hard\nA\nB", 'hard-reset'],
  // ... options and sub-commands that are not recognised
  ['rg --pre=sh "git reset --hard" .', 'hard-reset'],
  ['rg --hostname-bin x "git reset --hard" .', 'hard-reset'],
  ['rg -nz "git reset --hard" .', 'hard-reset'],
  ['grep --unknown "git reset --hard" f', 'hard-reset'],
  ['git log --output=h --format="git reset --hard"', 'hard-reset'],
  ['git log --output h --format="git reset --hard"', 'hard-reset'],
  ['git log --format="git reset --hard" "--output=h"', 'hard-reset'],
  ['git log --ext-diff --grep="git reset --hard"', 'hard-reset'],
  ['git commit -e -m "git reset --hard"', 'hard-reset'],
  ['git commit --trailer "x: git reset --hard" -m x', 'hard-reset'],
  ['git -c core.editor=sh commit -m "git reset --hard"', 'hard-reset'],
  ['git --exec-path=/tmp/x commit -m "git reset --hard"', 'hard-reset'],
  ['git --git-dir=/tmp/x commit -m "git reset --hard"', 'hard-reset'],
  ['git add -p && git commit -m "git reset --hard"', 'hard-reset'],
  ['gh pr create --web --title t --body "git reset --hard"', 'hard-reset'],
  ['gh pr create --editor --title t --body "git reset --hard"', 'hard-reset'],
  ['gh pr checkout 3 && gh pr comment 3 --body "git reset --hard"', 'hard-reset'],
  ['npm test && git commit -m "docs: git push --force"', 'force-push'],
  ['git commit -m "docs: git push --force" && git push origin feature', 'force-push'],
  ['cat .git/COMMIT_EDITMSG && git commit -m "git reset --hard"', 'hard-reset'],
  // unparseable text fails closed
  ['git commit -m "x --no-verify', 'hook-bypass'],
  ['git push --force "origin', 'force-push'],
  ['echo "$(git push --force', 'force-push'],
];
for (const [command, id] of guarded) {
  test(`guarded command denied (${id}): ${JSON.stringify(command)}`, () => {
    assert.equal(inspectCommand(command)?.id, id);
    assert.equal(mirrorInspect(command)?.id, id);
  });
}

test('documented limit: echo/printf of guarded text is still denied', () => {
  assert.equal(inspectCommand('echo "git push --force"')?.id, 'force-push');
  assert.equal(inspectCommand("printf 'git reset --hard\\n'")?.id, 'hard-reset');
});

// ---------------------------------------------------------------- secrets
function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-fb-')));
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { secrets: { enabled: true } } }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Gate Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return root;
}
const run = (root, command) => evaluate(
  { kind: 'shell', tool: 'shell', input: { command }, cwd: root, directory: root },
  { config: loadConfig(root) },
);
function lineDecision(line, file = 'src/app.sh') {
  const root = repo();
  try {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), `${line}\n`);
    git(root, 'add', file);
    return run(root, 'git commit -m "add"');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const SEQ = 'abcdefghijklmnopqrstuvwxyz0123456789';
const fakeGhp = ['ghp', '_', SEQ].join('');
const fakePat = ['github', '_pat_', '11ABCDEFG0abcdefghijklmnop', '_', 'qrstuvwxyz0123456789'].join('');
// Realistic random-looking values (not sequential, not repeated).
const randGhp = ['ghp', '_', 'k3Jd9QzXw2LpV8mTnY5rB7cHf1AsGu4E0oIy'].join('');
const randPat = ['github', '_pat_', '11AKQ3Jd9QzXw2LpV8mTn', '_', 'Y5rB7cHf1AsGu4E0oIyP6uZx3NvC8bMq'].join('');
const randWord = ['hunter2', 'Hunter2', 'xK9p'].join('');
const randSecret = ['t9Gk', 'Q2xV', '7mLp', 'R4zN'].join('');

const harmlessLines = [
  'TOKEN="$(gh auth token)"',
  'API_TOKEN="`gh auth token`"',
  'NEXTCLOUD_PASSWORD: "{env:NEXTCLOUD_PASSWORD}"',
  'token = "{env:GITHUB_TOKEN}"',
  'api_key = "your_token_here"',
  'password: "YOUR_PASSWORD_HERE"',
  'secret = "replace-with-your-secret"',
  'token = "${GITHUB_TOKEN:-}"',
  `echo "HTTP 401: Bad credentials; token ${fakeGhp} and ${fakePat} rejected"`,
  `GH_FAKE=${fakeGhp}`,
];
for (const line of harmlessLines) {
  test(`harmless added line allowed: ${line}`, () => {
    const r = lineDecision(line);
    assert.equal(r.decision, 'allow', `${r.gate}: ${r.reason}`);
  });
}

const secretLines = [
  `GH_TOKEN=${randGhp}`,
  `echo "token ${randPat}"`,
  `t = "${['ghp', '_', 'a'.repeat(36)].join('')}"`,
  `TOKEN="$X${randWord}"`,
  `TOKEN="$X-${randSecret}"`,
  `TOKEN="\${X}${randSecret}"`,
  `TOKEN="\${X:-${randSecret}}"`,
  `TOKEN="\${X:-${randGhp}}"`,
  `TOKEN="$(echo ${randSecret})"`,
  `TOKEN="$(printf ${randGhp})"`,
  `TOKEN="$(gh auth token) ${randSecret}"`,
  'export GH_TOKEN="$(gh auth token 2>/dev/null)"',
  'TOKEN="$(gh auth token --hostname example.test)"',
  'PASSWORD="$(pass show service/password)"',
  'PASSWORD="$(op read op://vault/item/field)"',
  'SECRET="$(cat ~/.config/service/secret)"',
  `PASSWORD="$(pass show correcthorsebattery)"`,
  `PASSWORD="$(cat /tmp/correcthorsebattery)"`,
  `token = "$(basename ${randSecret})"`,
  `token = "$(rev ${randSecret})"`,
  `token = "$(tr a-z A-Z ${randSecret})"`,
  `token = "$(cut -c1-20 ${randSecret})"`,
  `token = "$(expr ${randSecret})"`,
  `token = "$(dirname /${randSecret}/x)"`,
  `token = "$(basename ${'correcthorsebatterystaple'})"`,
  `token = "$(pass show ${randSecret})"`,
  `token = "$(op read ${randSecret})"`,
  `TOKEN="$(gh auth token; echo ${randSecret})"`,
  `PASSWORD="$(cat <<< ${randSecret})"`,
  `token = "{env:X}${randSecret}"`,
  `TOKEN="$(pass show ${randGhp}/x)"`,
  `password: "your_token_here_${randSecret}"`,
  `password = "<your-token-here>${randSecret}"`,
  `GH_TOKEN=ghp_${SEQ.slice(0, 10)}${randGhp.slice(14)}`,
  `api_key = "${randSecret}"`,
];
for (const line of secretLines) {
  for (const file of ['src/app.sh', 'test/fixture.test.mjs']) {
    test(`realistic secret still denied in ${file}: ${line.replace(randGhp, 'GHP').replace(randPat, 'PAT')}`, () => {
      const r = lineDecision(line, file);
      assert.equal(r.decision, 'deny', line);
      assert.equal(r.gate, 'secrets');
    });
  }
}

test('commit message: fake token fixtures allowed, realistic ones denied', () => {
  const root = repo();
  try {
    assert.equal(run(root, `git commit --allow-empty -m "test: 401 fixture ${fakeGhp}"`).decision, 'allow');
    assert.equal(run(root, `git commit --allow-empty -m "leak ${randGhp}"`).decision, 'deny');
    assert.equal(run(root, 'git commit --allow-empty -m "docs: TOKEN=\\"$(gh auth token)\\" is fine"').decision, 'allow');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
