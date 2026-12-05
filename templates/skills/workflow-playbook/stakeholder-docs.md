# Stakeholder documents

Playbook rule 4.9 points here. This file lists the one-page documents an agent drafts for the people outside the work, the moment each one is drafted, and their format. The owner decides whether to send each one.

## The set

"The lead" is the lead of the team or department the work is for.

| Phase | Document | Reader | The agent drafts it when | Built from |
| --- | --- | --- | --- | --- |
| 2. Requirements | Project brief | The lead | The owner agrees to the last requirements round (the gate) | The fixed cards of the first and last requirements rounds (rule 3.2). The build, reuse or stop answer (phase 3) and the vision (phase 4) as one line each |
| 5. Prototype | Try-out note | The users who tried the prototype | The owner approves the checkpoint page | What the users did, as the checkpoint page shows it |
| 5. Prototype | Scope note | The lead | The spec is written | The spec's problem, solution and out-of-scope sections, and what the try-out changed |
| 6. Breakdown | System and security page | IT and the security approver | The system design item (rule 1.6) is done | The system design, and the approver's checklist (rule 3.2) |
| 8. Review | Progress note | The lead | The owner answers Keep on a preview page | The preview page |
| 9. Ship and hand over | Handover page | The owner on the client side, and the users | The handover item (rule 1.6) | That item's five parts |
| 10. Improve | Results note | The lead, and the people the lead reports to | The day of the first use check (rule 1.6) | The measure at the start and now, and what users reported (rule 9.5) |

Capture, "does it already exist" and vision get no document of their own. The results note also feeds the owner's own progress report, when the owner writes one.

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

### Try-out note

```markdown
# <Project>: what we learned from your try-out, <date>

Thank you for trying <prototype>.

- **What we saw:**
- **What changes:**
- **What stays, and why:**
```

### Scope note

```markdown
# <Project>: scope note, <date>

- **The problem:**
- **What we will build:**
- **What we will not build:**
- **What the try-out changed:**

Your yes on this page lets the build start: ______
```

### System and security page

```markdown
# <Project>: system and security, <date>

<A context picture: the system in the middle, the people who use it and the systems it talks to around it.>

- **Where it runs:**
- **Where the data goes, and in what form:**

| Approver's checklist line | Answer |
| --- | --- |
| | |
```

### Progress note

```markdown
# <Project>: progress, <date>

- **Done:**
- **Next:**
- **Waiting on you:**

<The preview link, only when the preview may be shown.>
```

### Results note

```markdown
# <Project>: results, <date>

- **<The measure>:** <value at the start>, now <value now>
- **What users reported:**
- **What comes next:**
```
