# A route for software projects

Six steps take a software idea from a first mention to a merged change. Each step has a
skill that does most of the work. The skills come from the `skills` module, which
installs all of them by default.

The route is for building or changing an app, a tool or a codebase. Documents, review
pages, research and one-off tasks do not need it.

For a long project of any kind (research, concepts, review pages and a build, over many
sessions), the workflow-playbook skill provides the working method. The skills module
downloads it from the public [infinitary-workflow](https://github.com/ammfed/infinitary-workflow)
repository, where its rules and companion files live and change. It covers the phases
from an idea to shipped and improved, owner gates, a map that always shows the next step,
evidence and research at every stage, review points with checks that run before any page
reaches you, and a standing improve step after every merge. The skills module follows the
repository's 3.x to 6.x releases and stops with a note if a later major version appears. A
playbook from before 3.0 is replaced once, after a backup, when you agree (`PLAYBOOK_MIGRATE`). While a
review page waits for your answer, the agent stands by quietly and does not prepare the next
stage, unless you chose that with `PREFS_PAGE_PREPARE_NEXT`. The playbook's `principles/checks.md`
lists the design and writing checks every screen and page meets. This setup adds the checker
for its script rows: `node principles/bin/principle-check.mjs <files or folder>` runs them on
`.html`, `.md` and `.txt` files and exits 1 on a failure; add `--phone` for anything built for
other people. The rows a reviewer can judge from the code (button wording, labels, empty
states, chart types, AI flags) also run in the Ship step: the agent-clis module adds them to
no-mistakes' review rules (`NO_MISTAKES_PRINCIPLES`).

The playbook's table of stages or phases (in `SKILL.md` of the workflow repository) says what
happens at each and which ones each kind of work needs. The skill for each step:

1. **Plan**: wayfinder.
2. **Decide**: grilling, with domain-modeling for `GLOSSARY.md` and `docs/adr/`.
3. **Prototype**: to-spec, prototype, wayfinder.
4. **Breakdown**: to-tickets.
5. **Build**: tdd, codebase-design.
6. **Ship**: no-mistakes.

Some of these skills are published for a person to start. The skills module turns that off on
every skill it installs, so the agent can start any of them when the work calls for it, and you
can still type `/wayfinder`, `/to-spec` or `/to-tickets` yourself. A run of the module turns it
off again after an update. The tracker is your GitHub Issues when Tracking work is on
(`PREFS_ISSUES`), otherwise the fleet's work queue.

## Short paths

- **A small, clear change**: Plan, Build, Ship.
- **A bug**: Plan, find the cause with diagnosing-bugs, then Build with the reproduction as the
  regression test, then Ship.
- **A foggy effort over several sessions**: at Plan, the agent starts the map without being
  asked and shows it. The agent may start wayfinder to track the map as tickets. The map replaces Decide
  until the way forward is clear.

## The engineering skill pack

Most route skills come from [mattpocock/skills](https://github.com/mattpocock/skills).
Install them with the `skills` module, one skill at a time, not with the pack's Claude Code
plugin: the plugin adds every skill at once, so the same skill loads twice and the extra
skills start on their own. Never turn a plugin on inside another tool's own clone, because
that changes a file the tool tracks.

The pack's handoff skill is not needed beside stow (see the next section).

Pack skills this setup leaves out, and what would bring each one back:

| Skill | Comes back when |
| --- | --- |
| implement-spec | A spec is built outside a fleet tool that starts workers |
| setup-ts-deep-modules | A TypeScript repository with several packages |
| software-factory (unfinished) | You design an agent factory beyond your fleet tool |

The pack's setup skill (`setup-matt-pocock-skills`) writes an issue tracker file and a
domain file into a repository. Run it only in a repository that has a tracker in use,
agents working in it, and code the engineering skills apply to. With a fleet tool and Tracking
work off, its work queue is the tracker, so skip the setup skill and any step in another skill
that points to it.

## Skills the 6.0 playbooks add

Workflow playbooks 6.0.a and 6.0.b each map skills to their phases. The playbook says when a
skill runs; this setup only installs them. `workflow-playbook` is 6.0.a, and
`workflow-playbook-6-0-b` is the nine-phase version beside it. Use one of the two per project.

The packs below are pinned to a reviewed commit, so they change only when this setup moves the
pin. A rerun keeps a skill already at its pin, local edits included. When the pin moves, the
files are replaced and the old ones are kept in the backups folder.

**Matt Pocock**, from [mattpocock/skills](https://github.com/mattpocock/skills), one choice each:
ask-matt, matt-code-review, improve-codebase-architecture, implement, pr, wizard. `matt-code-review` is his `code-review`, renamed because Claude Code has its own
`/code-review`.

**Emil Kowalski**, from [emilkowalski/skills](https://github.com/emilkowalski/skills), the
`emil-skills` choice: ask-emil, ui-research, emil-prototype, emil-design-eng, apple-design, mobile-native, animation-vocabulary, pick-ui-library, animate, choreograph, gestures, animate-expo, break-ui, interrupt-ui, fix-layout-shift, review-animations, animation-performance, learn-taste, remove-animations, improve-animations, find-animation-opportunities, write-swift, ask-sonner. `emil-prototype` is his `prototype`; Matt Pocock's keeps the
plain name.

**pstack**, from [cursor/plugins](https://github.com/cursor/plugins/tree/main/pstack) in the copy
upstream generates for Claude Code, the `pstack-skills` choice:

- poteto-help, poteto-mode, how, why, architect, arena, interrogate, blast-radius, benchmark-checklist, create-verification-skill, maintain-verification-skill, correct, reflect, no-prose, no-comments, in-your-own-words, reframe.
- Run by poteto-mode or poteto-help: unslop, technical-writing, typescript-best-practices, figure-it-out, show-me-your-work, swarm, pstack-tdd, pstack-teach. `pstack-tdd` and `pstack-teach` are its
  `tdd` and `teach`; Matt Pocock's keep the plain names.
- Principles: principle-attack-the-premise, principle-boundary-discipline, principle-build-the-lever, principle-encode-lessons-in-structure, principle-exhaust-the-design-space, principle-experience-first, principle-explain-the-number, principle-fix-root-causes, principle-foundational-thinking, principle-guard-the-context-window, principle-laziness-protocol, principle-make-operations-idempotent, principle-migrate-callers-then-delete-legacy-apis, principle-minimize-reader-load, principle-model-the-domain, principle-never-block-on-the-human, principle-outcome-oriented-execution, principle-prove-it-works, principle-redesign-from-first-principles, principle-separate-before-serializing-shared-state, principle-sequence-verifiable-units, principle-subtract-before-you-add, principle-test-behavior-not-implementation, principle-type-system-discipline.

The pstack choice also writes its docs to `~/.claude/pstack/` and its two agents,
`poteto-agent` and `comment-sicko`, to `~/.claude/agents/`. Left out: setup-pstack, sharpen,
recall, ketchup, ketchup-video, bro, automate-me, make-bot-ui, statechart and the two formal
verification skills, so a few links in pstack's help and docs lead nowhere.
It also writes `~/.claude/rules/pstack-models.md`, which has pstack's helpers run on the
session's model. A file of your own there is kept.
`typescript-best-practices` loads only when a TypeScript file is in play.

## Stow, retro and backpass

Three tools improve how agents work, each at a different point.

- **stow** saves what the current conversation learned (preferences, facts, decisions, next
  steps) into the files where it belongs. Run `/stow` before a compaction or a long break.
- **retro** looks back at a coding session you name and suggests changes to the agent's
  environment: signposts to files, automated checks, coding standards, the size of `AGENTS.md`,
  expensive tool use, instructions that change nothing, and missing information. Only you can
  start it, by typing `/retro`. It reads writing-for-agents first, which the skills module
  installs with it. Run it after a session that went badly or slowly.
- **backpass** is the optional, privacy-gated tool in the `backpass` module. It reads past
  sessions of the projects on your allowlist and proposes evidence-backed edits to `AGENTS.md`,
  `CLAUDE.md` and project skills. It never applies them. Use it for a pattern across many sessions.

They hand off in this order. stow saves the lessons while the session is fresh. retro turns one
session's trouble into changes to the environment, which you approve. backpass finds what repeats
across many sessions and leaves its proposals for you to review with `backpass apply`.

## Build rules that go with it

The `preferences` module offers these as optional rules (see
[working preferences](working-preferences.md#building)):

- `PREFS_ROUTE`: follow this route for software projects, each step with its skill.
- `PREFS_TEST_FIRST`: build product code test-first at the seams the spec names.
  Prototypes, docs and config are not test-first.
- `PREFS_GLOSSARY_ADR`: every project and every onboarding has a `GLOSSARY.md` from its
  first day, with how the parties relate, open questions and the source of each fact. A
  decision that is hard to reverse, surprising and a real trade-off goes in `docs/adr/`
  beside it.
- `PREFS_PROTOTYPE_CHECK`: before you see a prototype, the agent opens it at your target
  screen size first, then at laptop width, and at phone width (390 px) when `PREFS_PAGE_PHONE`
  is yes. It checks that font sizes and column positions stay the same on every tab, and fixes
  broken layout, unclear labels and dead ends.
