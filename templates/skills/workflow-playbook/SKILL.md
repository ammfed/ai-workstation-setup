---
name: workflow-playbook
description: A working method for long projects run by one owner with AI agents. Use when a new goal takes more than one session, when capturing an idea and choosing which stages it needs, when planning or running multi-stage work (research, journeys, looks, a clickable mockup, a locked design system, build), when reworking a weak prototype into a liked direction, an approved journey map and an aligned rules list, when any stage needs research, when briefing a worker or helper, when building a review page for the owner or a page for stakeholders, when researching, designing or building anything with a screen (looks, mockups, wireframes, a design system, colours and fonts, the front end), or when deciding whether to ask the owner or act.
---

# Workflow playbook

These rules come from a long project that was restarted several times. Every restart had the same cause: work moved ahead of the owner's decisions, or research went into the product without a purpose. Each rule below fixes one of those failures, or a later one: the owner was left with a blank page and no clear next step.

- The owner is the person who decides: the goal, taste, dates, money, people, and every merge, apart from the paperwork merges the owner allowed for one project (rule 2.8). Agents and workers own the rest: how the work is built, the shape of the code they build and keep building, and the routine steps on the way (rule 7.4).
- Each rule has a "Why" line. Keep the reason in mind when a case does not fit the words.

## Stages, from an idea to shipped and improved

Every piece of work runs through some of these nine stages, in this order. Each stage has one owner, so two skills never do the same job. The route column is the step of the software route (`docs/route.md` in the setup repository) that the stage belongs to, so the two never disagree. A gate is an item only the owner closes (rule 2.5).

| Stage | Route step | Goal | Leads | Owner | Hands to | The next stage starts when |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Capture | Plan | Write the idea down, judge whether it fits and when, pick the stages from the table below and set the review stakes once (rule 2.8) and check the build cap (rule 2.9) | The coordinator | wayfinder (owner starts it) | A map with every stage of the path queued as an item (rule 2.4) | The owner approves the map and the capture line (gate) |
| 2. Research | Decide | Turn a vague goal into requirements the owner agrees with, check whether it already exists, fix the vision, study how others meet each requirement, and write each person's journey in words | A skill, in rounds with the owner, and research workers beside it | grilling, with domain-modeling in a repo, research and vision | Requirements, the parts list (rule 3.1), the build, reuse or stop answer, a vision file once per project, each person's journey in words, and a glossary in a repo | The owner approves the requirements, the parts list and the journeys (gate), and the lead says yes to the alignment slides. A no from the lead sends the work back to Research |
| 3. Feel | Prototype | Three to five looks, each drawn on the same key journey screen (rule 1.4) | Workers draw, the owner picks | prototype | The picked look | The owner picks one (gate) |
| 4. See | Prototype | A quick clickable mockup of the main journeys in the picked look. Its look and flows carry over to the build, its code may be rebuilt | Workers | prototype, with section 10 | The mockup link | The mockup runs through the main journeys |
| 5. Lock | Prototype | Tune the picked look on the mockup and freeze it as the design system: colours, type scale, spacing, corners, shadows and density | The owner tunes, workers apply | prototype, with `building.md` rules 14 to 19 | A design system file (tokens or a DESIGN.md) | The owner freezes the design system (gate) |
| 6. Spec | Prototype | Three to five real users try the mockup, then write the spec against the locked look | Workers run the try-out, the owner judges | to-spec (owner starts it) | The spec, with the mockup link, what the users did, the design system and the build plan with each slice numbered on the mockup (rule 1.6) | The owner approves the checkpoint page (gate) |
| 7. Build | Breakdown, Build | Cut the spec into items, one worker each, and build each item, test-first where it pays | The coordinator cuts, workers build | to-tickets (owner starts it), then tdd, codebase-design | Items with blockers, including the fixed items (rule 1.6), the first slice working end to end on staging, and a pull request with a labelled preview for each | Green checks file the review item |
| 8. Ship | Ship | The owner's review of what will ship, after the checks. Then the merge, a pilot on the merged build with a few real users, and after the owner's go, everyone, a link to the result and who runs it | The owner reviews. The coordinator merges on the owner's word | a review page (section 4), then no-mistakes | Keep, Change or Discard answers, the pilot result, the merged result and the handover item | The owner says to go after the pilot (gate). The merge files the learn item |
| 9. Learn | After Ship | Turn what slowed the work into rules and checks | The coordinator prepares, the owner approves | this playbook, section 9 | Proposal cards | A standing item, approved once |

Research holds the grilling rounds (rule 3.2), the build, reuse or stop card, the parts list card (rule 3.1) and the vision file. It ends with each person's journey in words, and its gate blocks Feel (rule 1.1).

**Each stage opens with a plain guide.** Before the stage's work, the agent tells the owner one line: what they get from this stage, what they decide in it, and what they can skip. It uses no word of the trade without its plain meaning beside it. At See and Spec it says plainly that the mockup's look and flows carry over to the build, but its code may be rebuilt.

Why: an owner who is not a developer cannot tell which stage needs them, and a mockup thrown away without that note feels like lost work.

**Real users try the mockup before the spec.** In Spec, three to five real users try the mockup from See, in the locked look, guided by a short questionnaire. The checkpoint page shows what the users did beside the owner's Keep, Change or Discard. The agents' role walk (checkpoints.md, step 1) stays as a check before the users see it, and it is a check, not a user test. When no real user can be reached, the owner says so, and the page records it as an open risk.

Why: a spec written before real users try the mockup builds the owner's guess of their journey, and an agent walking the mockup as a user cannot show what a real user does.

**The rule gradient: what each brief carries.** A worker brief carries the rules its stage needs, and no more. Early stages load few rules and later stages load all of them.

| Stages | The brief carries |
| --- | --- |
| Every stage | The owner's words, the active rulings (rule 8.1) and the fixed list (rule 1.3) |
| 1 and 2: Capture and Research | Also this playbook |
| 3 and 4: Feel and See | Also the goal, the mood words and two or three modern, design-led products (rule 3.11). No `building.md`, no design system to adopt, no taste checks |
| 5 to 9: Lock to Learn | Everything: this playbook, `building.md`, the design system and every check |

Why: design rules loaded into the look round pull every look toward the average, while the owner's words and the fixed list hold at every stage.

**Skills only the owner can start.** wayfinder, to-spec, to-tickets, to-questionnaire, teach, triage, setup-matt-pocock-skills and retro start only when the owner types `/wayfinder`, `/to-spec`, `/to-tickets`, `/to-questionnaire`, `/teach`, `/triage`, `/setup-matt-pocock-skills` or `/retro`. Until then the coordinator opens the skill's file and follows it as the procedure. The tracker for every item is the one the owner's working preferences name (Tracking work), or the fleet's work queue when they name none.

Why: a stage that waits for a skill no agent can start stalls with nobody doing it.

**Kun supervises every stage except Feel and See.** The kun skill (`/kun`) supervises the whole life cycle.

- Run `/kun` when and as the "Before you start" rule in working-preferences.md says, and follow the route Kun's `ENTRY.md` gives (research, planning, reproduction, guardrails, implementation, validation).
- Load Kun lightly. The `ENTRY.md`-only start in working-preferences.md holds even where the kun skill says to read all of its files. Open the tools list (`TOOLS.md`) at capture and at learn, where the check table in `phase-checks.md` names it. Open the opinions file (`OPINIONS.md`) only when a check needs Kun's view on a named question. Never load the voice file (`VOICE.md`) for this work.
- At the start of each stage and again before its gate, run the stage's /kun check: its row in `phase-checks.md` in this skill's folder. Feel and See run without one, and the Lock gate checks what they made.
- A check is a pass the agent runs, not a page and not a question to the owner.
- A finding that changes the plan goes on the stage's outcomes page.
- Kun fills the gaps this playbook leaves. When two sources of rules disagree, the first in this order wins, and the conflict goes on that page too:
  1. What the owner says now, within its exact scope.
  2. The owner's always-loaded rules (working-preferences.md and the rule skills it names).
  3. This playbook.
  4. Kun.
  5. Any other installed skill pack.
- A fleet tool's own mechanics (how it starts, tracks and lands workers) stay its own. The owner's rules reach its workers through the briefs.
- If `/kun` cannot load, say so in the status and go on with this playbook alone.

Why: one supervisor that checks every stage against the same method catches drift early, and a supervisor that stops the work when it is offline costs more than it saves. Kun's four files together are tens of thousands of tokens, while the route sits in `ENTRY.md` alone.

**Skills that own no stage.** This setup installs more skills. Each one helps inside a stage when its moment comes. None of them starts a stage or takes over from its owner. `phase-checks.md` lists each one and when to use it.

**Which stages a piece of work needs.** Pick by the kind of work, never by a guess of how long it takes.

| Kind of work | Stages it runs | Test |
| --- | --- | --- |
| A foggy goal, more than one session | All nine | The goal is bigger than one session |
| A product or feature with a look | All nine. The vision once per project, in Research | There is a look or a flow to choose |
| A change with no look or design choice | 1, 7 and 8, with the review page of 8 only if the owner will look at it | One worker, an existing item |
| A bug | 1, find the cause with diagnosing-bugs, 7 with the reproduction as the regression test, 8 | Something that worked is broken |
| A prototype the owner will show soon | 1 to 4 | Nothing is built for real before approval |
| A report or research only | 1, 2, and the review page of 8 | No pull request |

A rework, a format change or "a few tweaks" to anything with a screen starts at the first stage the owner has not approved. Reusing the code means reusing its logic; the look stages (Feel, See and Lock) still run.

Why: a request to keep the code with a few tweaks was once read as a light edit, skipped the look stages, and the owner had to correct it.

## 1. Stage gates

1. **Work in gates, one at a time, in this order.** Settle each thing at its own stage. A point that comes up early is noted and brought back at its stage.

   | Stage | Settle here |
   | --- | --- |
   | Capture | The goal, and what carries over from earlier projects (rule 1.3) |
   | Research | In this order: the work as it is today (who does what, with which tools, and what must get better). Who it is for, what AI could remove completely, and what limits the look. What the best products do today, and the parts nobody asked for (rule 3.1). Last, each person's journey in words: what brings them in, what they must see first, each step, and where they hand over, and what the product must do at each step. Never where it sits or how it looks |
   | Feel | Three to five looks on the same key journey screen (rule 1.4) |
   | See | A clickable mockup of the main journeys in the picked look |
   | Lock | Colours, type, spacing and the other details of the design system |
   | Spec | What real users did with the mockup, and the spec |
   | Build | One visible slice at a time |

   - Never start a stage whose input the owner has not approved.

   Why: a stage built on unapproved input is thrown away when that input changes, and a point settled too early ties down every stage after it.
2. **Comments are not agreement.**
   - When the owner comments, rework those points and show them again. Show only what changed since the owner's last answers, and keep the rest one click away.
   - Move on only when the owner says they agree.
   - **Restart test.** When the owner makes the same kind of complaint twice, or says the work feels generic, forced or not thought through, stop fixing cards. Name the earliest stage that could cause it, what stays and what is thrown away. Ask the owner whether to restart from that stage.

   Why: treating a comment as a yes builds the next stage on a guess, and fixing one card at a time hides a wrong base.
3. **Carry work and lessons over, each with its strength.**
   - At capture, read the owner's preference files and approved screens from earlier projects. List what applies here:
     - **Fixed:** law, safety, accessibility, privacy, the facts of the work, and what the owner said no to in this project.
     - **Default:** the owner's taste, lessons, and a no from another project, each with its reason. Follow these. If you find something better, show both and say why.
     - **Open:** everything else. This is the agent's creative space.
   - A no rejects what was shown, not the need behind it.
   - A stage output opens with what it takes from the stage before, the defaults it follows or challenges, and what it hands to the next. Replaced work stays on record, but it never feeds a new stage.

   Why: the owner should not have to say the same thing in every project, and an old answer should not become a wall in a new one.
4. **Three to five looks on one key journey screen.**
   - Feel draws three to five looks, each on the same key journey screen from Research, from the goal, the mood words and two or three modern, design-led products. What the Feel brief leaves out is in rule 3.11.
   - At least one look is one the owner would not expect, with its cost and risk.
   - When the ecosystem requires a design system, every look starts from its spacing, navigation and components. Do not add the design system at the end.
   - Each look sets a page frame (what stays the same on every screen) and page patterns (the screen types that repeat). After the owner picks, See and every later screen use the picked frame and patterns.

   Why: looks drawn before the journeys are known serve no real path, and old screens handed to whoever draws the look leak their age into it.
5. **Build work for other audiences last.**
   - Build a deck, demo or report for others just before its date, from the latest approved stage.
   - Include a journey showcase: the hours spent, the rounds, and old screens beside the new ones.
   - Track time from the session logs. Count active time by adding the gaps between events that are under 5 minutes apart. Count calendar time from the first event to the last.
   - State which measure you use.
   - A deliverable in stakeholder-docs.md (rule 4.9), the alignment slides and demo included, is a dated record of an approved stage, not a deck, demo or report in the sense of this rule.

   Why: work built early may show a stage that has since changed. The showcase shows the effort behind the result. Calendar time includes nights and waiting periods, so it makes the work look longer than it was.
6. **Some items are always on the list.** When Build (stage 7) cuts the spec into items, it adds these items whenever they apply, before any other build item:
   - **System design first.** The first build item settles the contracts, the data model and the hard-to-reverse decisions. Front end and back end work start only after it.
     It starts with two or three known ways to build this kind of system in one table, always including the plainest one, from official documentation and published architecture write-ups, starting from the owner's own system design reference when they keep one.
     Pick part by part, cheapest to run first, and record each hard-to-reverse pick as a decision record.
     The design answers the approver's checklist (rule 3.2) line by line.
     The item also drafts the solution design and security document for IT and the security approver (rule 4.9).
     The same item sets up the repository's checks, run on every pull request: tests, a code style check, a type check and a secret scan.
   - **A first slice that works end to end.** The Build item after the system design is one journey working from sign-in to result on staging, with sample data. Each later slice adds one journey. The Spec plan numbers the slices on the mockup, so the owner sees the order before the build starts (building.md rules 31 and 32).
   - **An evaluation item for any AI part.** The AI part gets an eval set in the repo (`evals/`): at least 20 real examples with expected results, checked by code where possible.
     An AI judge is used only after it agrees with the owner's own labels on those examples.
     The set reruns on every prompt or model change and before any pilot, and every failure the owner finds becomes a new example.
   - **A ready-to-run check.** When real people will use it, an item before the first real users and before the handover checks: sign-in and roles, a restore that was tested, who is alerted when it fails, the incident contact, how to switch the AI part off, and a keyboard pass and one screen reader pass on the key journeys, in every language it ships in.
   - **A pilot item.** When real people will use it, an item blocked by the ready-to-run check and the merge: the merged build runs in the approved environment, open only to a few real users, with real data signed off, for the key journeys. The owner reads what they did and reported, then answers go or hold. Everyone follows only after the go (building.md rule 38).
   - **A handover item.** When real people will run or use it, an item blocked by the last build item hands it over so someone else can run it. It names five things:
     - the named owner on the client side;
     - a one-page how-to for the three most common tasks;
     - how a user reports a problem, and where the report lands (rule 9.5);
     - who restarts it, and where its record is, when the owner is away;
     - the day of the first use check, when the measure from the last requirements round (rule 3.2) is checked again.
   - Finished items stay on the list, marked done, never deleted.
   - Dates belong to the owner. Agents never set or move a date; they only flag one that has passed.
   - Plans show the order of the work, never days, hours or estimates, unless the owner asks for an estimate; then give a range. This is about plans only. The journey showcase in rule 1.5 records hours already spent, so it stays.

   Why: each of these is easy to forget until it blocks a launch, and a date moved by an agent hides the slip the owner needs to see. A client has no agents, so a handover that only the agents could run leaves the client with software nobody can keep going.
7. **Hold the stages that depend on a source still being checked.**
   - When a stage's source is still being verified or redone (for example a meeting transcript), hold every stage that depends on it.
   - Finish and verify the source, have the owner check it, then refine and align every dependent item with a change list, and only then go on to the next stage.

   Why: a stage built on a source that is still changing has to be redone, and dependent items that are not realigned drift apart.

## 2. Lead the way

1. **Start the map yourself.**
   - When a new goal takes more than one session, start a map at once. Do not wait for the owner to ask.
   - The map names the goal, the stages from here to the goal, where the work is now, the next step, and what would make the project a dead end (the dead-end rule in working-preferences.md, Safety).
   - If the goal is vague, Research starts by defining the requirements (rule 3.2).
   - Show the map to the owner, then lead the work one step at a time.
   - Update the map when a stage ends or the plan changes.

   Why: without a clear view of the whole project, the owner faces a blank page at every step and cannot see where the work is going.
2. **Never leave the next step empty, and wait at a review page.**
   - The next step is always named on the map and queued with what blocks it.
   - While a review page waits for the owner's answer, the agent stands by quietly for that answer: it does not prepare the next stage or ask the question anywhere else. Other items that nothing blocks keep moving.
   - Preparing the next stage while a page waits is the owner's preference, set once with their working preferences, and the recommended answer is no.
   - When the owner chose to have it prepared: gather its inputs, draft its plan and list its open questions, but never start it before approval.
   - If the owner changes an input, update the preparation first. That preparation is its own item, and no gate blocks it.

   Why: an empty next step stalls the work, preparation made before the answer is often redone when the answer changes it, and a stage started before approval may have to be done again.
3. **End every reply with where the work is.**
   - Follow the map-line rule in working-preferences.md (Focus and priorities). For example: "Where we are: the looks are on the review page. Next: you pick one, then I build the clickable mockup."

   Why: the owner always knows what comes next without asking, and a step count gives a number but does not say what to do.
4. **Queue the whole path at the start.**
   - When the map is drawn (stage 1), write every stage of the chosen path as an item in the tracker (see "Skills only the owner can start"), each with what blocks it, not only the first one.
   - Add the research items of rule 3.6 and the fixed items of rule 1.6 as soon as they are known.

   Why: a queue that holds only the next item stops when that item ends, and the work waits for someone to remember the rest.
5. **A gate item ends every gated stage.**
   - Capture, Research, Feel, Lock, Spec and Ship end in a gate. See, Build and Learn flow on into the next stage.
   - The owner owns the gate item, and the next stage is blocked by it.
   - When the owner's answer arrives, collect it, close the gate on the owner's words and start the next stage at once, without waiting to be asked.

   Why: one pattern gives both the stage gates and the momentum. The work stops exactly where the owner decides and nowhere else.
6. **No item without a blocker or a date.**
   - Every queued item names what it waits for or when it runs.
   - The only work that starts with neither is a standing item the owner approved once, such as a daily check or the improve item (stage 9).

   Why: an item with neither stalls without anyone noticing, and a habit the owner never approved is work they did not choose.
7. **Ask a few questions, then keep going.**
   - Ask the owner only the few questions that set the direction, each with a recommendation.
   - Inside a stage, when a choice can be undone, go ahead on the recommendation and fold in the answer when it comes.
   - When it cannot, hold only that branch and keep the rest moving.
   - Decisions only the owner can make (dates, money, people, taste, anything hard to undo) and every merge the owner has not allowed for the project (rule 2.8) never start on their own.

   Why: waiting on every answer stalls the work, and acting on an answer that cannot be undone takes a decision away from the owner.
8. **Set the review stakes once per project, at capture.** The capture line says which of two review levels the project gets and how its merges land, and every later change in that project uses them without asking again:
   - **Full review run:** a public repository, or anything stakeholders or other people will see. Every change goes through the full validation and review run before it reaches them.
   - **Self-review:** private notes and throwaway prototypes. The worker checks its own change against the brief and the checks of section 4, and skips the full run.
   - When unsure, pick the full run.
   - When a project moves up (a prototype becomes the product, private notes are shared), say so in the status and switch it to the full run before the next change ships. A prototype that becomes the product gets the full run in stage 7.
   - The owner may change the stakes at any time; an agent never lowers them on its own.
   - **Merges:** the capture line also says one of two things. Paperwork merges when its checks pass (notes, research, decision records, documents, prototypes), or every merge waits for the owner's word.
     What always waits for the owner's word, and the one-line notice for each automatic merge, follow the merge rule in working-preferences.md (Safety).
     This choice is the owner's alone, made as a card the first time the project's capture line is shown. Until the owner picks, every merge waits for the owner's word.

   Why: the full run costs time and usage limits that throwaway work does not repay, and a level set once stops each change from being argued again. Choosing it change by change is a guess an automatic router cannot make well. A merge permission given again for every small paperwork change costs the owner a word each time and protects nothing.

9. **Check the build cap at capture.** The cap is the build cap in the owner's working preferences. When that many builds are already in progress, queue the new build, with the finishing of one of them as its blocker. It starts when one finishes, without asking again. When the cap is 0 or empty, there is no limit.

   Why: the owner is the only reviewer, so their capacity limits how much can be open at once, and a new build above the cap takes attention from one already running.

## 3. Evidence and research

1. **Requirements are the backbone.**
   - Organize all work by the requirements.
   - Research shows how others meet each requirement.
   - At the research stage, before the first concept, list the parts this kind of product normally has but nobody asked for, such as a first page, calendar, search, settings, profile, access, reports or a log. Take them from the standard that governs the work and from leading products.
   - Show the owner that list on one card: each part, who needs it and for what, and Include, Later or Leave out. What the owner includes becomes a requirement.
   - An idea that serves no requirement goes on a parked list with a reason.
   - An idea the owner answers Discard goes on the project's rejected list (`.out-of-scope/` in the repo or the project folder, one file per idea, as the triage skill keeps it), with the owner's reason and the date. Before proposing an idea, check that list, and bring a rejected idea back only with what has changed since.

   Why: research that goes straight into the product adds features nobody asked for.
2. **Grill for the requirements when the goal is vague.**
   - When work starts from a vague goal, project or problem, build the requirements first by grilling the stakeholders or clients. Do this before any research or building.
   - Beside the first round, a research worker checks whether it already exists: products and tools that already do it, and people in the organisation who already own or run something like it.
   - The answer goes into the next round as one card: build, reuse or stop.
   - The first requirements round always carries three fixed cards: where will it run, who must approve it (security, IT, the data owner) and that approver's current checklist, and which real data may be used and in what form. Each approval becomes a held item that day, with its checklist attached.
   - The last requirements round always carries one fixed card: how will the client know it worked. The answer is one measure, its value today, and who reports it.

   Why: research and building that start before the requirements are clear serve a guess, not a need, and the cheapest project is the one someone already runs. An approval found only at Build holds up a finished build, while one asked for at the first round waits beside the work. Without a measure and its value today, nobody can show the client that the work helped.
3. **All research counts.**
   - Fold in every study, trial and lesson, and name the source of each item.
   - List what was not used and why.
   - When two sources disagree, show how they fit together in a conflicts table instead of dropping one.

   Why: research that is left out silently is research the owner paid for and lost.
4. **Show the evidence, not a summary.**
   - A findings page shows the real material (screens, documents) and says how deeply each source was read.
   - When there is a lot, give the owner a gallery to mark.
   - Every research output and research round page leads with visuals (screens, a chart, a comparison table), gives one short line per item, and keeps the detail one click away.

   Why: the owner judges coverage by what they can see, and long text buries the findings.
5. **Start from what people already use.**
   - Begin with the tool and process the users know today.
   - Build the smallest thing that proves one idea.

   Why: a demo that tries to prove everything proves nothing, and an unfamiliar concept loses its audience.
6. **Research at every stage, without being asked.** Start research for each stage; do not wait for the owner to ask. These moments start a study:
   - A new goal: list the requirements, then research how established products meet each one (rules 3.1 and 3.2).
   - Findings: show an evidence gallery that states how much of each source was read (rule 3.4).
   - Before Feel: the visual study of rule 3.11, from a library of styles, screens and flows.
   - Feedback or a direction from the owner: check it online (rule 3.8). If the owner points to a product, study it (rule 3.9).
   - The end of a stage: include all research so far (rule 3.3).
   - A tool, product or service is named that the work does not use yet: check it live against each use the requirements name before anything is installed or bought (rule 3.10).
   - A card or open decision has no evidence behind it: before it goes to the owner, run one narrow study that answers that one question, and put the answer on the card's "Based on" line.
   - A stage gate is about to open: list the research that feeds the next stage, marked approved, replaced or missing. Each missing row becomes a research item for that stage.
   - A stakeholder date or an outside document arrives: check their stated needs against the current work before that date. Show which are met and the cheapest changes now.
   - The owner's feedback shows no effect: a fresh worker that did not build the work finds what was dropped, where and why. Each dropped item becomes a card: restore it, or confirm it is dropped.
   - A result is thin: before a findings page goes out, a fresh reviewer checks its depth (evidence for every requirement, real material, how much of each source was read). A thin result goes back for the same question, deeper, never for a wider one.
   - A new idea arrives partway through: if it serves a requirement of the current stage, a separate study starts beside the work without blocking it. Otherwise it is parked with the trigger that brings it back.

   How studies are queued and run:
   - Queue the start studies as items when the work is captured (rule 2.4): one per group of requirements, plus the check of rule 3.2. Every other moment above files its own item when it happens.
   - Name the research used in each stage output, and check this before passing it on (rule 4.7, the trace check).
   - Plan and judge each study on the strongest model, and hand fetching and reading to cheaper helpers (rule 7.1).
   - A study is done when it ends in a card the owner answers or a change they can see, never in a report alone.
   - A study names its requirement first, then each source and its type, and lists the research it did not use, with the reason.

   Six things stop research from widening the scope:
   - Requirements bound it. No study starts without a requirement or a card question. A new question found during a study is parked with a trigger, not added as a new track.
   - Reuse comes first. Every study starts from earlier research and names what it reuses.
   - One question per study for a card. The study ends when the question is answered.
   - The number of tracks is set at the start and said in the capture line. Another track is a new item the owner can see in the status.
   - Gates still hold. Research for a later stage starts after its gate, unless the owner chose to have the next stage prepared (rule 2.2). Even then its findings wait for the gate, and replaced work is never an input (rule 1.3).
   - Check the usage limits before a parallel fan-out starts, and pause near a limit.

   Why: research that waits to be requested comes too late, a stage that does not name its research rests on a guess, and research with no bound grows until it buries the decision it was for.
7. **Use trusted sources.**
   - Use usability research groups, design systems, standards bodies such as the W3C, and official documentation.
   - Name source types and skip weak sources the way the models-and-research skill (Research) says.

   Why: a weak source makes a strong claim look settled.
8. **Check the owner's direction online.**
   - When the owner gives feedback or a direction, check it against trusted sources without being asked.
   - Show what the sources support and where they suggest a different path, with numbers.
   - When a source disagrees with the owner, show both options and recommend one (rule 5.1).
   - Name the types of sources in each card's "Based on" line (rule 4.2).

   Why: the owner decides faster and with more confidence when the evidence sits next to their own words.
9. **Study patterns the owner points to.**
   - Name the pattern. Find out how and why the product uses it, and where it does not.
   - Compare our own screens with the pattern and explain where they fall short.
   - Then adapt the pattern to the requirements. Do not copy the product.

   Why: a pattern copied without its reasons brings the other product's problems with it.
10. **Check tools before recommending them.**
    - Follow the models-and-research skill (Research) before installing, recommending or buying a tool.

    Why: tools, prices and rankings change every month, and memory goes out of date.
11. **Split functional research from visual research.**
    - Functional research studies established products for the parts, the steps and the logic of the field. It ends in the requirements list, and its screens stay private evidence (rule 3.4).
    - Visual research gathers two or three modern, design-led products, for the feel and not the features. It feeds Feel only.
    - Screens of existing products in the field never enter the Feel brief. Neither stream limits the other.

    Why: screens of older products handed to whoever draws the look leak their age into the new design, while the requirements still need what those products do.

## 4. Review pages

1. **The owner decides from a page, never from a description.**
   - Put every decision, and every change to look or experience, on a review page before it is built.

   Why: people judge what they can see, and a question asked before the page exists is noise.
2. **Build, open and send the page the way the review-pages skill says.**
   - That skill holds the card template, the layout, the "Based on" line, the screenshot checks, and when to open and send the link.
   - Without it: one card at a time, each with one decision, a picture where it helps, little text and clear choices. End each card with a short "Based on" line that names the types of sources behind it.
   - At every stage end, send a short results page: what was found, what was decided and by whom, and what is still open.

   Why: page rules kept in two places drift apart, and the owner then gets pages built two ways.
3. **Every element has a reason.**
   - Follow `building.md` rule 22 on every page and screen.

   Why: anything without a reason makes the owner read instead of see.
4. **Present stakeholder pages live.**
   - When the owner needs to align other people, build a page they can present live in the meeting.
   - Give each item one card with Approve, Change or Discard and a note.
   - End with a summary the owner can copy.

   Why: answers given in the room are recorded at once, and the summary goes straight into the meeting notes.
5. **Check the page before sharing it.**
   - Run the review-pages skill's checks (the screenshots and the Back button), at the owner's target screen size first (checkpoints.md, step 18).
   - Then open the page in the live review session, not the bare file. Check that it loads, has no answers yet and includes every source it cites. Click every control there and confirm that it works.
   - Only then tell the owner it is ready.

   Why: a page marked ready that is broken or already answered wastes a round. The review session runs the page in a locked-down frame, so a control that works in the bare file can fail there.
6. **Four review points.** The owner reviews at four points, each on a page built from the same card template:

   | Review point | Stage | What the page shows | The owner answers |
   | --- | --- | --- | --- |
   | Round page | 2 | What is settled on top, then one question per card, each with a recommendation (rule 5.3) | Yes, a pick, or a note |
   | Checkpoint page | 3, 5 and 6 | Options the owner can flip between, with real screenshots. At Spec, also what the real users did when they tried the mockup, or the open risk when none could be reached | Keep, Change or Discard. Comments are not agreement (rule 1.2) |
   | Preview page | 8 | The build running. The first line says which code it runs and which data: sample data, or real data the owner has already allowed | Keep, Change or Discard, then the word to merge |
   | Outcomes page | The end of each stage | What was found, what was decided and by whom, what it means, what is still open | Next, or a note |

   - What only the owner can judge (taste, look and feel) is never graded by an agent. It goes on a card with a recommendation.
   - When several pages are ready at once, follow the review-pages skill (Opening and sending).
   - A page for a gate goes alone.

   Why: a few fixed review points tell the owner when they are needed, and everything between them can run without waiting.
7. **Six checks before any page reaches the owner.** Run them in this order. A failure stops the page until it is fixed or becomes a card for the owner.
   1. The principle checker in this skill's `principles/` folder, run on the page and its words.
   2. A fresh reviewer who did not build the work, briefed with the reviewer list in `principles/checks.md`, looking at screenshots.
   3. The trace check: every item names its requirement and its research source, and research that was not used is listed with the reason (rule 3.3).
   4. The live-state check: every status line and every "done" is checked against the live state, and a few real items are opened and read (checkpoints.md, step 12).
   5. The words check: every text a person will read goes to a second model (rule 6.1).
   6. The screenshot check: the page really renders at the target sizes (rule 4.5).
   - The looks drawn in Feel and See meet only the access rows until Lock, as the "When" column of `principles/checks.md` says. The page that shows them gets all six checks.

   Why: each check catches a failure the owner would otherwise find first, and the owner's time goes to decisions, not to finding mistakes.
8. **Leave an open page alone.**
   - Follow the review-pages skill's rule on an open page (Opening and sending).

   Why: the page reloads when its file changes, and the reload can wipe what the owner is typing.
9. **Draft each stage's stakeholder document, and never send it.**
   - When a stage closes, or at the moment `stakeholder-docs.md` in this skill's folder names, the agent drafts that stage's one-page document from what the owner approved in it, in the format that file gives, and saves it in the project folder.
   - The stage's outcomes page gets one line: the document, its reader, and why now.
   - The owner decides whether to send it. The agent never sends it.

   Why: without a rule, the people outside the work hear about it only at the try-out and the handover, and a draft made when the stage closes gives the owner a record to send instead of a blank page.

## 5. Asking and acting

1. **Check before you ask.**
   - Search the owner's earlier rulings and the stated goal first. If the answer is there, act and tell the owner in one line.
   - Ask only about taste, intent, risk, money or people, and always give a recommendation.
   - When asking in chat, follow the question-tool rule in working-preferences.md (Decisions).

   Why: most questions are already answered, and each extra question costs the owner attention.
2. **Keep work moving.**
   - Act on anything the owner is not blocking.
   - Keep a pass to what the owner named, and ask before widening it. Widening means a new feature, new behaviour or a new area the owner did not name. Fixing a bug the change exposes, merging repeated code in code the agent owns, and adding tests are part of the pass.
   - Merge follows the merge rule in working-preferences.md.
   - Starting product code before its gate, sign-in, real data and anything risky wait for the owner's word.

   Why: asking for approval on things the owner cannot judge wastes their time, and widening a pass changes things they did not choose.
3. **A round reaches the owner one question at a time.**
   - What a round asks follows the grilling rule in working-preferences.md (Decisions).
   - How it reaches the owner is separate: through the question tool as the question-tool rule in working-preferences.md (Decisions) says, or one card at a time on a page, each with a recommendation, worded so that "yes" takes the recommendation. Put what is already settled first.
   - On a page, the round is one page from the card template, its cards shown one at a time, with one send at the end.

   Why: a list of questions makes the owner hunt for the one to answer, and a round that asks what is not yet answerable wastes a turn.

## 6. Wording

1. **A second model checks every text a person will read.**
   - Before handover, send the wording to a second model, either ChatGPT in the browser or a strong model from another family through an agent CLI this setup installed, with full context: what the page is, who reads it, the tone, and what must not change.
   - Use its wording unless it breaks a fact, a name, a rule or wording the owner already approved.
   - Never send private material, only your own wording.

   Why: the agent that wrote the text cannot hear how it sounds, and a bare list of strings gets a shallow answer.
2. **Plain words.**
   - Short sentences, everyday words, one word for one thing.
   - Anything others will read follows the writing-for-others skill.

   Why: jargon stalls decisions, and outsiders do not know or care about the agents.
3. **Check names from speech.** The owner often dictates, and speech to text can change names and terms.
   - Match each name or term to the correct spelling in the records, and use that spelling.
   - State your choice in one line so the owner can correct it.
   - Quote the owner's words as spoken.

   Why: a misheard name that reaches a page or a rule spreads to every later stage.
4. **Confirmed facts get no placeholders.**
   - Follow the writing-for-others skill's rule on confirmed facts, in every page, deck or document.

   Why: a placeholder for a known fact looks unfinished to the owner and can ship by mistake.

## 7. Models and briefs

1. **Match the model to the job.**
   - Follow the models-and-research skill for the model and effort of each job.
   - Without it: the default strong model at high effort for slides, games, any look or front-end design work, plans, specs, architecture, judging the quality of other work and a code bug hunt whose cause is unknown; the same model at medium effort for routine work (building or fixing to a settled spec, scouts, ordinary audits, documents, pages, polish of a settled look and pull request reviews); and a faster model for small, clear tasks and bulk reading. Give each helper one task, and check its work yourself. Use a model above these only when the owner names it for a task. Never set extra-high or max effort by rule. A coordinator running at a lower effort than these rules pick never writes the plan itself. It hands planning to a worker at the right effort and checks the effort that actually started.

   Why: quota is limited, planning at the wrong effort quietly lowers the quality of everything built on it, and a model table kept in two places drifts apart.
2. **One complete brief.**
   - Each worker gets one brief: the owner's exact words, the whole goal, every earlier report and version (not a chosen subset), the current rulings, the tools ruled out, and the finish line.
   - Name the stage skills the way the running-workers skill (Briefing and landing) says, taken from the stage table at the top (its Owner column).
   - Load the rules as the rule gradient at the top says. In Feel and See, "every earlier report" leaves out the design rules and the screens of existing products (rule 3.11).
   - Never drip steps.

   Why: step-by-step prompts make a builder loop on details and miss the main idea, and a partial inventory hides earlier work. An audit found build, prototype and bug workers almost never loaded their stage skill unprompted.
3. **Standing lines in every build brief.**
   - Each build item (stage 7) names the approved checkpoint page, the mockup and the design system it builds.
   - A spec with several items builds on one integration branch. An item starts when its blockers have merged into that branch.
   - Each worker merges the branch tip into its own work and re-runs the checks before it reports done.
   - The pull request body opens with the smallest visual that shows the change (a screenshot, a short clip or a before and after), then the evidence that it works, then the merge danger: whether it can be undone easily, and what else it touches if it goes wrong.

   Why: a worker that builds from a description instead of the approved page drifts from it, items merged one by one into the main branch clash late, and a reviewer who cannot see the change or its risk either waves it through or holds it too long.
4. **Give the worker the code and the room.**
   - Follow the running-workers skill: its "Ownership in briefs" section for the ownership sentence, what the worker decides and the report, and its rule on the stops in a brief for a long task.

   Why: a worker told nothing about ownership or its stops keeps the structure it finds and stops early, and brief rules kept in two places drift apart.

## 8. Memory and status

1. **Save the owner's words when they say them.**
   - Keep one record of rulings with the owner's words, the date and the status. The newest ruling wins, and replaced rulings are marked.
   - Every brief carries the active rulings.
   - Before every compaction, save the way rule 9.3 says, and tell the owner when that is done.

   Why: a rebuild that forgets one ruling repeats the mistake that ruling fixed, and a compaction without a save loses what the owner taught.
2. **Status the owner can act on.**
   - Follow the status-and-away skill for status replies.

   Why: a status built from memory hides stalls, and a long status buries the owner's asks.

## 9. Improve

This section is stage 9, Learn. It keeps the way of working, and this playbook, current, and it sends what real use teaches back into the work (rule 9.5).

1. **Record each method lesson when it happens.**
   - When the owner corrects the way of working, write the lesson down in one line with what triggered it.
   - When a worker reports a workaround, a retry or a blocked step, write that lesson down the same way, at once.
   - At each stage end, fold the lessons into this playbook.
   - Show every change to the playbook on a review page before it ships.

   Why: a method that is not written down has to be taught again on the next project.
2. **Improve as a standing item.**
   - The improve item is a dated, repeating item that the owner approves once. It also follows every merge (stage 8).
   - Each run, and every setup update, starts with the rules check (`rules-check.mjs` beside the card template): it lists the correction notes newer than the last setup update that no rule file holds yet, each of which becomes a card, the size of each rule file, and a pinned skill whose upstream has moved on.
   - Each run looks back over the finished work or the last day: what slowed the work, which of the owner's corrections came more than once, which check failed most, which command failed the same way in more than one session, and which installed tool, plugin or MCP server no session used.
   - Sort each finding: a mechanical slip becomes a script check, and a judgement call becomes a reviewer check or a written rule.
   - When the same correction is recorded a second time, the fix must be a hook, a template or a script. A written rule is allowed only when no mechanism can do it.
   - A fact about how a repository works (the command that runs its tests there, a step that must come first) becomes one line in its AGENTS.md once more than one session has hit it. The line comes out when a later session shows it wrong.
   - An unused tool, plugin or MCP server becomes a proposal to remove it. Remove it between sessions, never in the middle of one.
   - Each proposal goes to the owner as a card. Approved ones land as a check, a rule or a playbook change.
   - Edits to saved memory are proposed, never made on their own.

   Why: the coordinator never starts work in an empty queue, so a look back runs only if it is an approved item, and a lesson that does not become a check is made again. A fact each session finds again, and a tool no session uses, cost tokens in every session, and a session whose tools change must write its cached prompt again.
3. **Save, then compact, at a stage boundary.**
   - When the context needs compacting, finish the stage step in hand.
   - Save the session's lessons and the owner's rulings (rule 8.1) with the stow skill when it is installed, then compact.

   Why: compacting in the middle of a step loses the half-done work, and compacting before a save loses what the owner taught.
4. **Change the rule in its one home.**
   - Each rule lives in one file. Every other file holds a one-line pointer to it, by skill and rule number or section.
   - When a rule changes, change it in its one home.
   - A change that adds rule text names the text it replaces, removes or moves to a companion file, so the files every session loads do not grow.

   Why: a copy left behind keeps giving the old rule, and the agents that read it go on working the old way.
5. **What users and real use teach reopens the work.**
   - Sort every try-out result, every failure found in real use and every report from a real user into one of three: fix it inside the requirement, reopen the requirement in the next requirements round, or run one narrow study (rule 3.6).
   - The sorting goes on the outcomes page the stage already has. It adds no new page.

   Why: a lesson from real use that changes only the method leaves the product built on a requirement the users have already shown wrong.

## 10. From a weak prototype to an aligned rules list

- When a scattered prototype has to reach a direction the owner likes, an approved journey map and one agreed rules list, read `checkpoints.md` in this skill's folder and follow its steps.
- It holds 25 steps in three checkpoints, most with a reusable prompt. The steps named above (step 12, step 18) are its steps.

## 11. Making a video

- When the work is a video of any kind, read `video.md` in this skill's folder. It says which of its twelve stages the kind of video needs and where AI generation fits.
- When every shot is generated and generation carries the story (a cinematic film from designed characters and places), read `film.md` in this skill's folder instead. It runs from the voice-over to the edit and uses the `shot-prompts` skill for every video prompt.
- Its rules add to this playbook. The stages, gates, review pages and wording rules here still apply.

Why: a video has its own stages and risks, so one companion file keeps them out of the general rules.

## 12. Making a presentation

- When the work is a presentation, read `slides.md` in this skill's folder. It maps the stages of a deck onto these stages and gates.
- When the deck must hold a room and motion carries its look (a kick-off, launch, workshop or keynote), also read `motion-look.md` at the look stage. It runs motion concepts, then one idea per slide, before any content.

Why: a deck has risks of its own, such as the back row, the show app and a stage that is not under the owner's control.

## 13. Building anything with a screen

- When the work has a screen, a page, a deck or a document layout, read `building.md` in this skill's folder, in every stage from Research to Ship. It holds the design and interface method: vision from key moments, wireframes, design systems, colours and fonts, interface rules, the live demo, and feedback versions.
- When the person asks for a sector style by name, such as "use the government build style", load that skill too. It adds its taste on top of `building.md` for the current project only. Never load a sector style without that ask.

Why: screen work has its own method, and keeping it in one companion file keeps it out of the general rules while every stage can still reach it.
