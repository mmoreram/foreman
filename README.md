<div align="center">

# Foreman

**A team of Claude Code agents that split the work among themselves.<br>You make the calls; they hand each other tickets.**

[What it is](#what-it-is) · [Features](#features) · [Install](#install) · [How it works](#how-it-works) · [Safety](#safety-and-limits)

</div>

![The Foreman board: tickets in Backlog, Doing, Blocked, Waiting for you and Done](docs/screenshots/board.png)

> The interface and the agents' messages are in Spanish for now, so the screenshots are too.

---

## What it is

If you use Claude Code on a real project, you probably end up with several terminals open: one for the frontend, one for the backend, one reviewing… and **you in the middle, copying and pasting** what one says into the other.

Foreman takes that messenger job off your hands. You define a team of agents (each one is Claude Code with its own role and folders), and **they ask each other for work through tickets**:

- The frontend needs an endpoint → it opens a ticket for the backend and waits.
- The backend finishes → the result goes straight back to the frontend, which picks up where it left off.
- Someone needs a decision from you → the ticket moves to **Waiting for you**, with options to choose from.

You see it all in a web panel, **Foreman Board**: who is working on what, every step each agent takes, live, and what is waiting for you.

> **It runs locally, on your Claude subscription.** No API key needed: the agents are the `claude` CLI, logged in with your account. They use your plan's quota, and Foreman shows you how much is left and pauses before it runs out.

### Who it's for

- People who already work with Claude Code and want **several coordinated agents** instead of one giant session.
- Projects with clear parts (web, API, docs, infra) where each agent owns its folders.
- Leaving work moving **while you're not looking**, with brakes the AI can't override.

---

## Features

### 🗂️ Ticket board

Every ticket says what is asked, for whom, why and **when it counts as done**. The columns are the usual ones plus two that matter: **Blocked** (waiting on another ticket, using nothing) and **Waiting for you**. Each card explains in one line **why it isn't moving**: "queued, Frontend is working on #9", "waiting for its subticket", "waiting for you for 2 min".

### ❓ Questions, options and forms

When an agent needs something, it asks you with one-click options, or with a form if it needs several pieces of information. You answer and it carries on in the same session, without losing context.

| A question with options | A form |
|---|---|
| ![An agent asks how to fix the share button in Safari, offering three options](docs/screenshots/ticket-question.png) | ![An agent asks for an email, a tone and social links to write a page](docs/screenshots/form.png) |

### 👀 Every step, live

You see what each agent does as it does it: which files it reads and edits, which commands it runs, which tests fail. You also get the whole **ticket chain**, from your request down to the last subticket. And if you don't want to read all of it, **"Explain this ticket"** sums it up in plain words.

![Ticket detail: the ticket chain and the run, step by step](docs/screenshots/run.png)

### 💬 Chat with the orchestrator

Tell your lead agent what you want, as in any chat. It reads the code, proposes a plan and **opens the tickets for you**. You can have several conversations at once, each with its own memory. And if you'd rather talk than type, there's **🎤 Dictate**.

![The Chat: the person asks for recipe search by ingredients and the lead splits the work](docs/screenshots/chat.png)

### ✅ My tasks: what only you can do

Some things an agent can't do: log in to a console, create a key, pay for something. For those, it leaves you a **task** with the reason, the steps and the exact commands (with a copy button). You mark it done, ask for more information or say you can't, and the agent carries on.

![A task for the person: enable Cloud Messaging in Firebase, with steps and a command](docs/screenshots/tasks.png)

### 📋 Reports

When everything done for one of your requests is finished, you get a **report**: what each agent did, how it checked it, which files it touched and, at the top, **what's left for you** (what failed or is still pending).

![A report: what Backend and Frontend did to fix accent-insensitive search](docs/screenshots/reports.png)

### 🔁 Loop: progress on its own, within a budget

Give it a standing brief ("work through TODO.md in order") with a **quota cap** (say, 60% of the 5-hour window). **The code decides when work may happen** (budget, weekly pace, nothing half-done), without using any quota; **the agent decides what to do** and logs it in a journal with its reasoning. It stops on its own if things go wrong, and it never deploys.

![The Loop: a brief in progress, both usage windows against their caps, and the decision journal](docs/screenshots/loop.png)

### 📅 Autopilot: scheduled tickets

"Every Monday at 9, review last week's production errors." "Every morning, change the recipe of the day." Ask the Chat, and Foreman opens those tickets on its own, on time. View them as a list or a calendar.

![Autopilot: daily and weekly schedules with their next occurrence](docs/screenshots/autopilot.png)

### ♟ Advisors: think before you build

Agents **outside the board** for thinking things through with you: a business person, a product and UX person… They read the code, search the web, push back on your ideas and **write down what was decided** in a spec. They don't touch the code: whatever needs building, you hand to the Chat afterwards.

![A business advisor answers whether to charge for a feature and writes a spec alongside](docs/screenshots/advisor.png)

### 🤖 Agents: each one's model and autonomy

For each agent, pick the **model** (Opus, Sonnet or Haiku) and **how much it decides on its own**: *always ask*, *decide unless it's irreversible* (the default) or *always decide*. What's forbidden (`git push`, deploying without you…) stays forbidden in all three.

![The agents view: each one with its model, its decision mode and its tickets](docs/screenshots/agents.png)

### And also

- **Several projects in one panel**, each with its own team and database, plus a home page with everything waiting for you across all of them.
- **New project from the panel**: type a folder, and an assistant looks at the code (or asks what you want to build) and **proposes the team**. You adjust it by talking, and it writes the configuration.
- **Plan usage always in sight**: the 5-hour and weekly windows, with an automatic pause before you run out.
- **Deploys with confirmation**: the *Deploy* button shows what would be published, and nobody deploys without your "yes". If it fails because of the code, a ticket to fix it opens on its own.
- **Machines over SSH**: an *operator* agent works on your server in a terminal you can watch and take over at any time. By default it asks your permission before any command that changes something.
- **Built-in subagents**: a verifier that runs the tests before closing, a reviewer that checks your tasks make sense, a code explorer and a web researcher.
- **Images**: attach screenshots to a ticket (paste with Ctrl+V works too), and agents show you theirs for approval.
- **TODO.md as the source of truth**: request a task with one click, and it gets ticked off when it's done.
- **Your MCP servers**: import the ones you already use in Claude Code with one click, and decide which agent gets each.
- **Restart without losing anything**: if Foreman stops, every agent resumes its session where it was when it comes back.

| All your projects | Creating a project |
|---|---|
| ![The home page with every project and what's waiting for you](docs/screenshots/overview.png) | ![The new-project assistant](docs/screenshots/new.png) |

---

## How it works

```mermaid
flowchart LR
    T([You]) -- "Chat or «New ticket»" --> L[Lead]
    L -- ticket --> A[Backend]
    L -- "ticket (waits for Backend)" --> W[Frontend]
    A -- "result" --> L
    W -- "question" --> T
    T -- "answer" --> W
    W -- "result" --> L
    L -- report --> T
```

1. **You open a ticket**, or ask the Chat and the lead agent opens it.
2. **The dispatcher picks it up** and launches `claude -p` with that agent's role, in its folder.
3. **The agent works** and talks to the others only through Foreman's MCP tools: `create_ticket`, `complete`, `ask_human`, `task_for_human`…
4. **When something new arrives** (your answer, a subticket's result), Foreman wakes the agent **in the same session**: no repeated work, no lost thread.
5. **If an agent stops without closing or asking**, or fails, the ticket comes back to you with the reason. Nothing gets stuck without you seeing it.

Everything lives on your machine: one Node process, one SQLite database per project and the panel on `localhost`.

---

## Install

**You need:**

- **Node 22.18 or later.** If yours is older, `nvm install 22`: the launcher finds it on its own.
- **Claude Code**, logged in with your account in the terminal. Check with `claude auth status`: it must say `"loggedIn": true`.

```bash
git clone https://github.com/mmoreram/foreman.git
cd foreman
bin/foreman setup     # checks Node and claude, installs dependencies and builds the panel
bin/foreman serve     # starts the panel and the agents
```

Open **http://localhost:4477**. The first time, it takes you to **New project**: type your project's folder, chat with the assistant for a bit, and you'll have your team.

### A minimal `foreman.json`

If you'd rather write it by hand, at the root of your project:

```json
{
  "name": "My app",
  "root": ".",
  "planners": ["lead"],
  "agents": [
    { "id": "lead", "name": "Lead", "description": "Plans and splits the work.", "cwd": ".", "prompt": "You coordinate the team." },
    { "id": "web",  "name": "Frontend", "description": "The website.", "cwd": ".", "owns": ["web/**"], "prompt": "You build the website." },
    { "id": "api",  "name": "Backend",  "description": "The API.", "cwd": ".", "owns": ["api/**"], "prompt": "You build the API.", "model": "sonnet" }
  ]
}
```

Then register it with `bin/foreman projects add ./foreman.json`.

---

## Safety and limits

Foreman lets agents work while you're not watching, so it ships with brakes:

- **Nothing irreversible without you:** `git push`, `npm publish` and deploys are blocked for every agent. Deploys only happen when you confirm them in the panel.
- **Loop guards:** caps on ticket depth, subtickets per ticket, runs per ticket, reassignments and time per run. When one is hit, the ticket comes back to you.
- **Quota under control:** automatic pause at whatever percentage of your plan you choose.
- **One task at a time by default**, so two agents never edit the repo at once (you can raise it to 2 or 3).
- **The panel only listens on `127.0.0.1`**, with protection against DNS rebinding and CSRF.
- **Machine passwords never reach the agent:** Foreman types them on its behalf, only when `sudo` asks.

**What it doesn't guarantee:** all agents run as your system user. Foreman's blocks stop mistakes and slips, but they aren't a security boundary against an agent that really tries. If that matters to you, run the agents as a separate system user.

---

## Project status

Foreman started as a personal tool and is used daily on real projects. Keep in mind:

- **The interface and the agents' messages are in Spanish.**
- It's **local and single-user**: no accounts, no remote access.

## Documentation

These are in Spanish:

- [Technical guide](docs/guia.md): every option, view, command and limit, in detail.
- [Agent contract](docs/contract.md): the tools, a ticket's states and the rules the agents follow.
- [Specs](specs/): the design of the loop, autopilot, SSH operators and project creation.

## Development

```bash
bin/foreman test             # tests, with a simulated claude
npx tsc -p tsconfig.json     # type check
```

The server is TypeScript run directly by Node (no build step); the panel is Preact, bundled with esbuild.

## License

[MIT](LICENSE)
