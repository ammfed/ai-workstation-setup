# Stage checks and helper skills

A companion to the workflow playbook (`SKILL.md` in this folder). It holds two reference tables the playbook points to. The rules about them stay in `SKILL.md` ("Kun supervises every stage except Feel and See" and "Skills that own no stage").

## The /kun check at each stage

| Stage | The /kun check |
| --- | --- |
| 1. Capture | Name the kind of work (an idea, a feature, a bug, a refactor or an explainer) and take Kun's route for it. Check Kun's tools list for a tool that already does the job |
| 2. Research | Each requirements round rests on research in the real project. Its cards show the key directions, and only the owner's questions stay open. The "does it already exist" study shows how others solved it, the proven playbooks and the common pitfalls. The vision file meets what Kun's vision skill asks for: each principle cites real evidence from the project, and the file says what the work will not become |
| 3. Feel | No check. The looks run light, and the Lock gate checks them |
| 4. See | No check. The mockup is throwaway, and the Lock gate checks it |
| 5. Lock | Before the gate: the picked look and the mockup serve the journeys from Research, and the design system meets the fixed list (rule 1.3). When a prototype shows the choice better than words, it sits on the checkpoint page. The page keeps only what is decided now |
| 6. Spec | The spec rests on what the real users did with the mockup, and the checkpoint page keeps only what is decided now |
| 7. Build | A bug starts with a reproduction item in a clean setup, which becomes the regression test. A refactor starts with a guardrails item that adds the missing tests first. Each change is the simplest one that meets the requirements. Features and behaviour the brief did not ask for are cut. Structure work in code the worker owns (merged repeated code, tests, docs its change made wrong) stays, and the pull request lists it |
| 8. Ship | The preview page shows what validation caught and fixed, next to the outcome. Validation is the step Kun names: it runs through no-mistakes when the repository has it. Without it, offer to set it up, or use a fresh adversarial reviewer. The merge waits for the owner's word |
| 9. Learn | Check Kun's tools list for one that turns repeated corrections into checks. Bring each proposal as a card |

## Skills that own no stage

| Skill | Use it when |
| --- | --- |
| create-system-design (when installed) | The system design item (rule 1.6) needs a one-page system design: what it does, who uses it, the architecture, data in and out, and security |
| find-docs | A plan or code names a library, framework or service: fetch its current docs first, never work from memory (stages 2, 6 and 7) |
| to-questionnaire (owner starts it) | A gap only someone else can fill, such as a colleague, a vendor or real users: turn it into a short questionnaire for that person, including the real-user try-out (stage 6) |
| teach (owner starts it) | The owner asks to learn a new skill or concept |
| composio-cli | The work needs an outside app the owner has connected, such as email, a calendar or a tracker |
| motion-designer | A video plan or review that needs motion decisions: timing, easing, staging and follow-through, used beside the video tool (video.md, stage 1, rule 4) |
| setup-matt-pocock-skills (owner starts it) | Once per repo, before the first issue: set up its issue tracker, issue labels and domain docs |
| triage (owner starts it) | An issue needs its next state: needs-triage, needs-info, ready-for-agent, ready-for-human or wontfix |
| diagnosing-bugs | A bug or a slowdown whose cause is unknown: find and prove the cause before the fix (the bug row of "Which stages a piece of work needs" in SKILL.md) |
| retro (owner starts it) | After a session that went badly or slowly: look back at it and change the agent's environment (signposts, automated checks, rules). It reads writing-for-agents first |
| shot-prompts | Writing or repairing a prompt for an AI video model (film.md, stage 5) |
| writing-for-agents | Writing or editing a skill, an `AGENTS.md` or a `CLAUDE.md` |
| stow | Before compacting or a long break: save what the session learned into the files where it belongs (rule 9.3) |
