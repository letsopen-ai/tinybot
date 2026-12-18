# Agents and machines

**Chen Nie · [PRD](../../design/prd.md) and prototype review · 13 December 2026**

> overall looks good. now let's clarify the agent and machine relationship. each agent should be allowed to access any number of machines (all allow by default).

This addendum makes the default explicit in the existing v7 design. The locked design, its storage model and the [three cloud model connections](MODEL-CONNECTIONS.md) remain unchanged.

## Decision

Agents (bots) and machines (paired computers) have a many-to-many relationship. Each agent can use any number of computers. Each computer can be shared by any number of agents. By default, every agent can use every paired computer.

| Value of `machines.bots` | Who can use the computer | When an agent is created |
| --- | --- | --- |
| `NULL` (default) | All agents | The new agent has access immediately. |
| Explicit list of bot IDs | Only the listed agents | The owner can add the new agent. |
| Empty list `[]` | No agents, even though the computer is paired | The owner can allow an agent later. |

**Interpretation of “all allow by default.”** A new agent can use every paired computer that still allows all agents. Creating an agent preserves every explicit restriction. Never append its ID to a restricted list automatically.

On approval, start with every existing agent checked. Store `NULL` when the owner accepts the default. If the owner unchecks an agent, save the remaining IDs for this computer only. The owner can later remove or restore access in **Manage agent access**. Selecting everyone and saving restores the default, including future agents.

## Chat targets and local tools

Under the [chat pin decision](CHAT-PIN-AND-MACHINE-NOTES.md), chats start without a selected computer. Each agent chooses per task. A user can pin one preferred computer per chat without changing access. Sunny and Pip may work on MacBook Pro together. A usage mark only reports who is working or paused, and it does not block another agent.

Machine access alone enables no tools. **Screen**, **Folders**, **Commands** and **Local agent CLI** all start off. Only the tinyBot desktop app on that computer can change them. Connections shows a read-only report. An allowed computer can still be offline or missing the tool a task needs. Another agent using it does not make it busy.

## Prototype copy

| Screen or state | Copy |
| --- | --- |
| [Approve computer](../app/index.html#pair/approve) | Every agent can use this computer by default. Uncheck an agent to remove its access. |
| Some agents selected | Only selected agents can use this computer. You can allow new agents later. |
| No agents selected | No agent can use this computer until you allow one. |
| [Connections](../app/index.html#connections) for Sunny | Every agent can use all paired computers by default. Sunny chooses per task. Sunny prefers the pinned computer in this chat and may use another allowed computer when the task needs it. |
| Sunny excluded | Unavailable to Sunny |
| Computer details | Manage agent access · All agents (default) · Sunny, Pip |

## Open question

How should the full product handle a desktop action already in progress when the owner removes access? The demo stops the affected simulated task and explains any resulting pin removal. V7 treats cancellation of an in-flight desktop action as best effort.
