import fs from 'node:fs';
import path from 'node:path';
import { Skip } from '../../lib/context.mjs';
import { claudeDir } from '../../lib/claude.mjs';

// The Home Repo (https://www.aihero.dev/the-home-repo-pattern): one private repo whose AGENTS.md
// points to every other repo and whose issues hold the work that has no code repo of its own.
// Only missing files are added; a file already there is left as it is.

// The five triage states the triage skill uses, plus the type and priority labels.
export const LABELS = [
  ['needs-triage', 'ededed', 'Needs evaluation'],
  ['needs-info', 'fbca04', 'Waiting for more information'],
  ['ready-for-agent', '0e8a16', 'Fully specified, an agent can take it'],
  ['ready-for-human', '1d76db', 'Needs a person to do it'],
  ['wontfix', 'ffffff', 'Will not be done'],
  ['bug', 'd73a4a', 'Something is broken'],
  ['enhancement', 'a2eeef', 'New feature or change'],
  ['priority:high', 'b60205', 'Do first'],
  ['priority:medium', 'fbca04', 'Do soon'],
  ['priority:low', 'c5def5', 'Do when there is time'],
];

// docs/agents/<file> from the seed of the same role in the upstream setup-matt-pocock-skills skill,
// read from its installed copy at install time, never kept in this repo.
const SEEDS = [
  ['issue-tracker-github.md', 'issue-tracker.md'],
  ['triage-labels.md', 'triage-labels.md'],
  ['domain.md', 'domain.md'],
];

/** owner/name of a GitHub remote URL, or null. */
export function githubRepo(url) {
  return String(url ?? '').match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/)?.[1] ?? null;
}

/** One pointer line in the Home Repo pattern's form. */
export function pointerLine({ name, what, dir, remote }) {
  return `- ${name} (${what}): ${dir}.${remote ? ` Clone from ${remote} if missing.` : ''}`;
}

/** The Home Repo's AGENTS.md. */
export function renderHomeAgents(pointers) {
  const others = pointers.length
    ? pointers.map(pointerLine).join('\n')
    : '- None yet. Add one line per repo: `<name> (<what it is>): <path>. Clone from <remote> if missing.`';
  return `# Home Repo

This private repo is the home of my work. Its issues hold every piece of work that has no code
repo of its own. Read this file first, then go to the repo the task is about.

## Other Repos

${others}

## Where issues go

- A change to a code repo: an issue in that repo.
- Everything else: an issue here, with a \`project:<name>\` label.
- My items from a team repo: an issue here with a link to the team item, never in the team repo.

## Agent skills

### Issue tracker

GitHub Issues in this repo. See \`docs/agents/issue-tracker.md\`.

### Triage labels

The five default triage labels. See \`docs/agents/triage-labels.md\`.

### Domain docs

Single-context. See \`docs/agents/domain.md\`.
`;
}

const GLOSSARY = `# Glossary

The words this work uses, one entry each: the term, what it means, and where it came from.

## Terms

## How the parties relate

## Open questions
`;

// A repo the person listed: its folder name, its GitHub description when gh can read it, its remote.
function describe(ctx, dir) {
  const remote = ctx.capture(`git -C "${dir}" remote get-url origin`);
  const slug = githubRepo(remote);
  const what = (slug && ctx.capture(`gh repo view ${slug} --json description --jq .description`)) || 'a code repo';
  return { name: path.basename(dir), what, dir, remote };
}

/** Set up the Home Repo at `dir`: files that are missing, and on yes, the GitHub repo and labels. */
export async function setupHomeRepo(ctx, { dir, others, github }) {
  const gitDir = fs.existsSync(path.join(dir, '.git'));
  await ctx.step('home repo folder', () => {
    if (gitDir) return ctx.ok(`${dir} is a git repo`);
    if (!github) throw new Skip(`${dir} is not a git repo, and GitHub writes are off (PREFS_HOME_REPO_GITHUB); create or clone it, then rerun`);
    ctx.run(`git init "${dir}"`);
  });
  if (!gitDir && !github) return;

  const pointers = others.filter((o) => path.resolve(o) !== path.resolve(dir)).map((o) => describe(ctx, o));
  const write = (rel, text) => ctx.step(`home repo ${rel}`, () => ctx.writeFile(path.join(dir, rel), text, { onConflict: 'keep' }));
  await write('AGENTS.md', renderHomeAgents(pointers));
  await write('CLAUDE.md', '@AGENTS.md\n');
  await write('GLOSSARY.md', GLOSSARY);
  const seeds = path.join(claudeDir(ctx), 'skills', 'setup-matt-pocock-skills');
  for (const [from, to] of SEEDS) {
    await ctx.step(`home repo docs/agents/${to}`, () => {
      const seed = path.join(seeds, from);
      if (!fs.existsSync(seed)) {
        if (ctx.dryRun) return ctx.info(`would copy ${to} from the installed setup-matt-pocock-skills skill`);
        throw new Skip(`the setup-matt-pocock-skills skill is not installed; run /setup-matt-pocock-skills in ${dir}`);
      }
      return ctx.writeFile(path.join(dir, 'docs', 'agents', to), fs.readFileSync(seed, 'utf8'), { onConflict: 'keep' });
    });
  }

  if (!github) return;
  const labels = (slug) => LABELS.map(([name, color, about]) => `gh label create "${name}" --force --color ${color} --description "${about}" -R ${slug}`);
  await ctx.step('home repo on GitHub', () => {
    if (!ctx.has('gh') && !ctx.dryRun) throw new Skip('gh is not installed; install the GitHub CLI, sign in, then rerun');
    if (!ctx.dryRun && ctx.capture('gh auth status') === null) {
      ctx.todo('sign in to GitHub with `gh auth login` in a terminal, then rerun `./install.sh --modules preferences`');
      throw new Skip('gh is not signed in');
    }
    let slug = githubRepo(ctx.capture(`git -C "${dir}" remote get-url origin`));
    if (!slug) {
      ctx.run(`gh repo create ${path.basename(dir)} --private --source "${dir}" --remote origin`);
      slug = githubRepo(ctx.capture(`git -C "${dir}" remote get-url origin`)) ?? `<you>/${path.basename(dir)}`;
    }
    for (const cmd of labels(slug)) ctx.run(cmd);
  });
  ctx.todo(`review, commit and push the new files in ${dir}`);
}
