# Stakeholder documents

Playbook rule 4.9 points here. This file lists the deliverables a client expects, under their usual business names, in three tiers. It gives the moment an agent drafts each one-page document, and its format. The owner decides whether to send each one.

## The set

"The lead" is the lead of the team or department the work is for. Busy clients want few things. Send the essential tier always, the second tier when it applies, and the extra tier only when the client asks.

### Essential: always

| Deliverable | Stage | Reader | Made when | Built from |
| --- | --- | --- | --- | --- |
| Alignment slides | 2. Research | The lead | The owner approves the Research gate, before Feel starts | The fixed cards of the first and last requirements rounds (rule 3.2), the build, reuse or stop answer, and the vision as one line each. Format: `slides.md` |
| Demo | 4. See, then 7. Build | The lead and the users | The mockup runs through the main journeys, and again for each slice (building.md rule 29) | The preview link, never a screenshot of it |
| Statement of work | 6. Spec | The lead | The spec is written | The spec's problem, solution and out-of-scope sections, and what the try-out changed |
| Final build (live) | 8. Ship | Everyone who uses it | The owner's go after the pilot (rule 1.6) | The reviewed, merged result running in the approved environment, open to everyone |
| Source code | 8. Ship | The client's team | The handover item (rule 1.6) | The repository, handed over with its README, the access to it and a named owner on the client side |
| Handover pack | 8. Ship | The owner on the client side, and the users | The handover item (rule 1.6) | That item's five parts, an access list and a sign-off line |

### Second priority: when it applies

| Deliverable | Stage | Reader | The agent drafts it when | Built from |
| --- | --- | --- | --- | --- |
| Project brief | 2. Research | The lead | The lead wants one page of the Research outcome, after the alignment slides | The same cards as the alignment slides |
| Status report | 8. Ship | The lead | The work runs long, and the owner answers Keep on a preview page | The preview page |
| Solution design and security | 7. Build | IT and the security approver | IT must approve it, and the system design item, the first Build item (rule 1.6), is done | The system design, and the approver's checklist (rule 3.2) |
| Test report | 7. Build | The lead, and IT | The ready-to-run check item (rule 1.6) is done | That item's results, and the CI run of the last pull request |
| Release notes | 8. Ship | The users | The merge that ships | The merged pull requests, in the users' words |
| Training video | 8. Ship | The users | The handover item (rule 1.6), when the users need it | The three most common tasks of the user guide, made with `video.md` |
| Closure report | 9. Learn | The lead, and the people the lead reports to | The day of the first use check (rule 1.6) | The measure at the start and now, and what users reported (rule 9.5) |

### Extra: only if the client asks

Business case, user research report, design files, brand assets, project plan, risk log, data migration plan and support plan. The owner says which one, and the agent drafts it from what the owner approved. Each has a condition:

- Business case, if funding needs a yes.
- User research report, after user tests. It comes from what the users did at the checkpoint page.
- Design files, if they extend the look. They come from the locked design system.
- Brand assets, if the brand is new. They come from the locked design system.
- Project plan, if the lead wants dates.
- Risk log, for large or risky work.
- Data migration plan, if old data moves.
- Support plan, if support continues.

Capture, Feel and Lock get no deliverable of their own. The closure report also feeds the owner's own progress report, when the owner writes one.

## Format

- One page, saved as a Markdown file in the project folder, with the date and the document in its name.
- Below the page, a short email draft that carries it, in the owner's voice.
- When the readers write in another language, that language comes first and English below.
- Write it as the owner, the way the writing-for-others skill says. Use only what the owner approved.
- No hosted page. Nothing is published or shared.

## Templates

Copy the block for the document, fill each line, and cut a line that has nothing to say.

### Project brief

```markdown
# <Project>: project brief, <date>

- **The problem, in your words:**
- **Who uses it:**
- **In:**
- **Out:**
- **How we will know it worked:** <the measure>, today <its value>, reported by <who>
- **Where it runs, and who approves it:**
- **Does it already exist:** <build, reuse or stop, in one line>
- **Where it is going:** <the vision, in one line>
- **What I need from you:**
```

### User research report

```markdown
# <Project>: user research report, <date>

For the lead.

- **Who tried <prototype>, and what they did:**
- **What we saw:**
- **What changes:**
- **What stays, and why:**
```

### Statement of work

```markdown
# <Project>: statement of work, <date>

- **The problem:**
- **What we will build:**
- **What we will not build:**
- **What the try-out changed:**

Your yes on this page lets the build start: ______
```

### Solution design and security

```markdown
# <Project>: solution design and security, <date>

<A context picture: the system in the middle, the people who use it and the systems it talks to around it.>

- **Where it runs:**
- **Where the data goes, and in what form:**

| Approver's checklist line | Answer |
| --- | --- |
| | |
```

### Status report

```markdown
# <Project>: status report, <date>

- **Done:**
- **Next:**
- **Waiting on you:**

<The preview link, only when the preview may be shown.>
```

### Closure report

```markdown
# <Project>: closure report, <date>

- **<The measure>:** <value at the start>, now <value now>
- **What users reported:**
- **What comes next:**
```

### Handover pack

```markdown
# <Project>: handover pack, <date>

- **Who owns it on your side:**
- **User guide, the three most common tasks:**
- **Admin guide, including who restarts it in the owner's absence:**
- **How to report a problem, and where the report lands:**
- **Access list:** <who has which access, and how to remove it>
- **The day of the first use check:**

Your yes on this page accepts the handover: ______
```
