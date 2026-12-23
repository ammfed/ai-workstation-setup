# Review pages

A review page is an HTML page an agent serves with
[lavish-axi](https://www.npmjs.com/package/lavish-axi) so you can look at a proposal and
answer it in the browser, instead of reading a long chat reply. The `preferences` module
installs a decision-card template for this (`decision-cards.html`) when you pick
`PREFS_DECISIONS=both` (the default) or `cards`; with `PREFS_PAGES_ALL_CARDS` every review
page starts from it, not only decisions. Next to it the module writes a hide tray script
(`hide-kit.js`), so you can mark parts of a page for removal. This page is the loop an agent
follows with them.

The review-page rules live in the `review-pages` skill that the module writes to
`~/.claude/skills/review-pages/SKILL.md`, so they load when a page or prototype is in play
rather than in every session. The core rules file keeps only the decision rules: how questions
reach you, yes-or-no questions included.
[Working preferences](working-preferences.md#where-the-rules-live) lists every rule and where
it lives.

## The loop

1. **Build the page.** Copy the template next to the work, replace `CARDS` (and `DECIDED`,
   what is already settled), and give every option a preview. Keep text to a title, one
   question and short option labels.
2. **Serve it without opening a tab.** Creating the page never opens a tab, and the agent never
   re-runs the open command just to refresh the page.

   ```sh
   LAVISH_AXI_NO_OPEN=1 lavish-axi review.html --no-open
   ```

   The `agent-clis` module can set `LAVISH_AXI_NO_OPEN=1` for your user (`LAVISH_NO_OPEN`).
3. **Check the page by screenshot, then hand it over.** With `workflow-playbook-6-0-b` installed, the
   agent first runs its principle checker on the page
   (`node ~/.claude/skills/workflow-playbook-6-0-b/principles/bin/principle-check.mjs review.html`); a
   fail line stops the hand-over until it is fixed. Then it opens the page in its own browser and
   confirms the content shows. A page can load and still be stuck or blank. Then the agent opens
   it once in your browser and gives the link in chat, because a page that is only linked is
   easily missed. While you are away it opens nothing, and the link waits for your return.
4. **Wait for answers.** `lavish-axi poll review.html` waits until you press send. Leave it
   running; if it is interrupted, run it again. Answers stay queued until they are collected.
   While you have the page open and have not sent or ended it, the agent keeps its file as it
   is and queues any change for afterwards: Lavish reloads the page when its file changes. The
   card template saves your picks and notes as you go and brings them back after a reload, and
   Send clears that saved draft. Every card but the first, and the recap, has a Back button
   that returns to the previous card with its pick and note filled in.
5. **Check the real state before saying anything about it.** Before an agent tells you a page
   is still open or a question is unanswered, it runs the answered-pages check that the
   `preferences` module writes next to the card template:

   ```sh
   node ~/.config/ai-workstation-setup/review-pages.mjs            # every page that is not closed
   node ~/.config/ai-workstation-setup/review-pages.mjs --days 14  # only pages changed lately
   node ~/.config/ai-workstation-setup/review-pages.mjs --under ~/some/folder --json
   ```

   It reads Lavish's own state file and marks each page `answered` (your answer is waiting to
   be collected), `answered-collected` (the agent that made the page already took it) or
   `waiting`. It only reads, so a page that a worker or second mate made keeps its answer for
   that agent. `lavish-axi` on its own is not enough: its list leaves out ended pages, so an
   answer sent with Send & End does not show, and a page whose answer was collected looks the
   same as a page nobody touched. An agent polls only the pages it made, because a poll takes
   the answer away from the agent that made the page. Each Claude Code session starts with the
   check's one count line (`--count`), not with lavish-axi's list of every open page.
   With `PREFS_PAGE_PICKUP` on, you do not have to tell anyone that you answered: see
   [Automatic pickup](#automatic-pickup).
6. **Record and link.** Each answer is recorded where your decisions live (see
   `PREFS_DECISIONS_LOG`), and the finished result is linked.
7. **Respect an ended page.** If you end the session from the browser, the agent does not
   reopen it unless you ask for another review. A page that reads "ended" does not mean the
   answers were lost: the agent runs the answered-pages check, and collects the answers of a
   page it made, before saying a page is open, answered or unanswered.

## Automatic pickup

An answer waits in Lavish until the agent that made the page collects it. If that agent is busy
or asleep, nobody hears about the answer until you say so. With `PREFS_PAGE_PICKUP=yes` (off by
default, needs Firstmate) the `preferences` module adds a small check that does it for you:

- **What runs.** `~/.config/ai-workstation-setup/page-pickup.mjs`, every 5 minutes, from a
  systemd user timer (a launchd agent on macOS, a crontab line when there is no systemd). It
  survives a reboot. It reads the pages through the answered-pages check above, so it sees the
  same states.
- **Who it wakes.** The Firstmate home that made the page, found from where the page's file is:
  inside a task's worktree or its `data/<task>` folder, that task's home, and the note names the
  task; inside a second-mate home, that home; anywhere else, your main home, marked "owner not
  recorded". It writes one note per home with Firstmate's own inbox command
  (`fm-inbox.sh note`), which wakes that home's agent. That agent routes the answer, and the
  agent that made the page collects it with `lavish-axi poll`.
- **What the note holds.** For each page: its id, its title, its file and the task that made
  it. Never the answer itself, and nothing goes to an outside service.
- **Once per answer.** It keeps a small record of what it announced
  (`~/.config/ai-workstation-setup/page-pickup/notified.json`). A page is announced once for each
  new answer, not on every run, and drops out of the record once it is collected. A note that
  fails is sent again on the next run, and Firstmate's request id makes a repeat land once.
- **Only recent pages.** It looks at pages changed in the last 14 days (`days` in
  `~/.config/ai-workstation-setup/page-pickup/config.json`), so turning it on does not wake every
  home about months-old pages.

Try it without sending anything:

```sh
node ~/.config/ai-workstation-setup/page-pickup.mjs --dry-run
```

Turn it off with `systemctl --user disable --now page-pickup.timer` (the installer prints the
macOS and cron equivalents).

## Card fields

| Field | Use |
| --- | --- |
| `id`, `title`, `question` | What the card asks |
| `options` | `[[value, label], ...]` |
| `rec` | The recommended option's value |
| `previews` | One visual per option; the canvas lets you flip between all of them |
| `headline` | Optional `{ num, cap }`: the one number that matters, shown first |
| `evidence` | Optional one sentence shown above "Why" |
| `why` | Short detail, closed by default |
| `based` | Optional one short line naming the types of sources behind the card, shown last as "Based on: ..." |
| `label` | Optional small label above the question, such as `D-1`; "1 of N" is added to it |

A card with no `options` is a content card (a report, plan or explainer step) and gets a
Next button instead of options. `WAITING` lists things you only have to press (a merge, a
sign-in); they show in a strip under the intro, apart from the real decisions. Below 720px
the card and its picture stack, and a picture opens full size on tap.

The page is light by default and does not follow the browser's dark setting. A small "Dark"
button at the top right switches it to dark (and back to "Light"). The choice is remembered per
page in the browser's local storage and applied before the page first paints; if storage is
blocked, the page simply stays light.

The comment block at the top of the template lists the visual rules (bars on one scale,
"3 of 10" before percentages, never colour alone, and so on).

## Hiding parts of a page

The hide tray lets you show the agent what to clean up by hiding it, instead of describing it.
It works on prototypes, slides and docs as well as card pages.

1. **Hide a part.** Press **Pick** in the tray and click the part, or hover it and press **H**.
   Click the page once first so it has keyboard focus. A hidden part stays where it was, faint
   with a dashed outline, so you can still see what you took out. Press **Escape** to stop
   picking.
2. **Change your mind.** Press **H** on a faint part, or **Unhide** next to it in the tray.
   **Unhide all** clears the list.
3. **Send the list.** **Send to agent** queues one "remove these" message in Lavish's
   Conversation panel; send it from there as usual. The agent removes the parts from the
   page and says what it removed. Without Lavish, the button copies the list instead.

The list survives the agent's edits and a reload. On a card page the tray sits under the
canvas, works on the picture there, and keeps a separate list for each card and option.

**For agents.** The card template already carries the tray. Every other Lavish page carries it
too: paste `~/.config/ai-workstation-setup/hide-kit.js` into a script at the end of the page
body (Lavish serves only the page's own folder), then call `HideKit.attach(document.body)`.
`HideKit.attach(root, { mode: 'vanish' })` takes hidden parts out of the page instead of
leaving them faint. The tray cannot add a button to Lavish's own top bar, and an exported or
shared copy of the page does not keep what was hidden.

## Pages for invited colleagues

Lavish pages run on your own machine, so only you can answer them. When a page is meant for a
few colleagues, the agent uses a second template instead: `comment-cards.html`, which the
`preferences` module writes next to `decision-cards.html`. Lavish stays the default for your
own review pages.

The comment-card page keeps the card look, but it is built for comments, not answers:

- every card is on one page, so a colleague can read and comment in any order;
- there are no answer buttons and no Lavish send controls, and each card ends with a line that
  asks for a comment on that card (the card's `ask` field, or a default);
- each card renders as `<section id="card-<id>">`, so a comment thread stays on its card when
  the page is published again; keep card ids stable between versions;
- it needs no Lavish runtime and loads nothing but Google Fonts, so it renders on its own.

The card fields are the ones above, plus `ask`. `WAITING` and the hide tray are left out,
because they are for you, not for colleagues.

The agent shares such a page as a private
[Claude artifact](https://code.claude.com/docs/en/artifacts), under these rules:

1. **Nothing is published or shared until you confirm** that your organisation allows pages to
   be hosted by Anthropic. After that, each share still needs your word for that page and those
   people.
2. **Invited people only.** The agent publishes the page, shares it with "Only people
   invited", and adds each colleague you named as a Commenter. It never uses "Anyone with the
   link". Invited people sign in to Claude with the invited email.
3. **Comments come back.** The agent reads and answers the threads with the ArtifactComments
   tool, folds each answer into the record the page serves, the same way as one of your answers,
   and tells you what came in.
