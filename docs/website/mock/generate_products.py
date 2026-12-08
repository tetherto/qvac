#!/usr/bin/env python3.12
"""MOCK: generate the dummy product collections Compose, Agents, and Harness.

Each product gets three lines (v0.3 current, v0.2, v0.1). Older lines drop
the pages marked with a `since` version, so the switcher shows lines that
really differ. Throwaway: the mock is discarded after the presentation.
"""
import json
import shutil
from pathlib import Path

WEBSITE = Path(__file__).resolve().parent.parent
CONTENT = WEBSITE / "content" / "docs"
LINES = ["v0.3", "v0.2", "v0.1"]


def page(title, description, body, since="v0.1", icon=None):
    return {"title": title, "description": description, "body": body.strip() + "\n", "since": since, "icon": icon}


def steps(*items):
    return "\n".join(f"{i}. {item}" for i, item in enumerate(items, 1))


def code(text, lang="ts"):
    return f"```{lang}\n{text.strip()}\n```"


def index_page(pkg, name, overview, how, models, limitations, prereqs, quickstart, output, depends='`@qvac/sdk` 0.25 or later', status='POC', layer=''):
    return page(
        name,
        overview.split('.')[0].replace('`', '') + '.',
        f"""
| Package | Registry | Kind | Layer | Status |
| --- | --- | --- | --- | --- |
| `{pkg}` | npm | product | {layer} | {status} |

## Overview

{overview}

## How it works

{how}

## Requirements

| Requirement | Value |
| --- | --- |
| Runtime | Bare 1.24 or later, Node.js 22.17 or later |
| Platforms | Linux, macOS, Windows, Android, iOS |
| Depends on | {depends} |

{models}

## Limitations

{limitations}

## Installation

### Prerequisites

{prereqs}

### Install

{code(f"npm install {pkg}", "bash")}

### Uninstall and clean up

{code(f"npm uninstall {pkg}", "bash")}

## Quickstart

{code(quickstart)}

Expected output:

{code(output, "text")}
""",
        icon="House",
    )


def api_index(pkg, symbols):
    rows = "\n".join(f"| [`{name}`](./{slug}) | {kind} | {summary} |" for slug, name, kind, summary, *_ in symbols)
    return page(
        "API reference",
        f"Every public function and object of {pkg}, generated from its types.",
        f"""
<Callout type="info">Generated from the public types of `{pkg}`. Only symbols with their own page are listed.</Callout>

| Symbol | Kind | Summary |
| --- | --- | --- |
{rows}
""",
    )


def api_symbol(pkg, name, kind, summary, signature, params, returns):
    rows = "\n".join(f"| `{p}` | `{t}` | {r} | {d} |" for p, t, r, d in params)
    return page(
        name,
        summary,
        f"""
<Callout type="info">Generated from the public types of `{pkg}`.</Callout>

## Signature

{code(signature)}

## Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
{rows}

## Returns

{returns}

## Errors

| Code | When |
| --- | --- |
| `INVALID_ARGUMENT` | A parameter fails validation. |
| `NOT_READY` | The runtime is not initialized. |
""",
    )


# --------------------------------------------------------------------------
# Agents
# --------------------------------------------------------------------------

AGENTS_SYMBOLS = [
    ("create-agent", "createAgent", "Function", "Create an agent from a model, instructions, and tools.",
     "function createAgent(options: AgentOptions): Promise<Agent>;",
     [("options.model", "ModelRef", "Yes", "The model the agent reasons with."),
      ("options.instructions", "string", "Yes", "The system instructions."),
      ("options.tools", "Tool[]", "No", "The tools the agent can call."),
      ("options.memory", "MemoryStore", "No", "Where the agent keeps memory.")],
     "A `Promise` resolving to an [`Agent`](./agent)."),
    ("define-tool", "defineTool", "Function", "Declare a tool the agent can call.",
     "function defineTool<I, O>(spec: ToolSpec<I, O>): Tool<I, O>;",
     [("spec.name", "string", "Yes", "The name the model calls the tool by."),
      ("spec.input", "JSONSchema", "Yes", "The schema of the tool input."),
      ("spec.run", "(input: I) => Promise<O>", "Yes", "The function that runs the tool.")],
     "A `Tool` you pass to `createAgent()`."),
    ("agent", "Agent", "Object", "A running agent: run it, stream it, stop it.",
     "interface Agent {\n  run(input: string, options?: RunOptions): Promise<RunResult>;\n  stream(input: string, options?: RunOptions): AsyncIterable<AgentEvent>;\n  close(): Promise<void>;\n}",
     [("input", "string", "Yes", "The user message."),
      ("options.maxSteps", "number", "No", "The maximum number of reasoning steps. Default: 8.")],
     "`run()` resolves to a `RunResult`. `stream()` yields `AgentEvent` values."),
    ("load-skill", "loadSkill", "Function", "Load a skill bundle from a folder or a registry.",
     "function loadSkill(source: string | URL): Promise<Skill>;",
     [("source", "string | URL", "Yes", "A folder holding `SKILL.md`, or a registry URL.")],
     "A `Promise` resolving to a `Skill`."),
]

AGENTS = {
    "title": "Agents",
    "description": "Build local AI agents with tools, memory, and skills",
    "pkg": "@qvac/agents",
    "meta": ["---Getting started---", "index", "---Agents---", "define-an-agent", "run-an-agent",
             "plan-multi-step-tasks", "---Tools---", "...tools", "---Memory---", "...memory",
             "---Skills---", "...skills", "---Reference---", "api", "troubleshooting"],
    "folders": {"tools": ["define-a-tool", "call-mcp-tools"], "memory": ["conversation-memory", "long-term-memory"],
                "skills": ["load-a-skill", "write-a-skill"]},
    "pages": {
        "index": index_page(
            "@qvac/agents", "Agents",
            "`@qvac/agents` provides the transport-free primitives of an agent: the agent loop, tools, memory, and skills. An agent reasons with a local model, calls tools, keeps memory, and loads skills. It knows nothing about processes, networks, or storage: the harness supplies them.",
            "An agent runs a loop: it reads the input, asks the model for the next step, runs the tool the model chose, and feeds the result back. The loop ends when the model answers or when the agent reaches `maxSteps`.\n\n`@qvac/agents` sits in the execution layer, under Compose and above the providers. It reaches a model through the `CompletionPort` and durable state through the `DurableStatePort`; it never imports a provider. Run it inside `@qvac/harness` to get those ports wired, or pass your own implementations for tests.",
            "## Models\n\nAn agent needs a model that supports tool calling. Use a model from the SDK model registry with the `tools` capability, such as `QWEN3_4B_INST_Q4_K_M`.",
            "- An agent runs one loop at a time. Create one agent per concurrent conversation.\n- Tool calls run in the agent's process. Use a harness to isolate them.",
            steps("Install the SDK. See the SDK installation.", "Download a model with the `tools` capability."),
            """import { createAgent, defineTool } from '@qvac/agents'

const clock = defineTool({
  name: 'clock',
  input: { type: 'object', properties: {} },
  run: async () => new Date().toISOString(),
})

const agent = await createAgent({
  model: 'QWEN3_4B_INST_Q4_K_M',
  instructions: 'You answer questions about time.',
  tools: [clock],
})

const result = await agent.run('What time is it?')
console.log(result.text)
await agent.close()""",
            "It is 14:32 UTC.",
            depends="`@qvac/skills` 0.4 or later, a `CompletionPort` provider", layer="Execution"),
        "define-an-agent": page("Define an agent", "Give an agent a model, instructions, and tools.", f"""
## Before you begin

{steps("Install `@qvac/agents`.", "Download a model with the `tools` capability.")}

## Choose the model

Pass a model constant or a model path in `model`. The agent loads the model through the SDK the first time it runs.

## Write the instructions

Write the instructions as orders. State the task, the limits, and the format of the answer.

{code('''const agent = await createAgent({
  model: 'QWEN3_4B_INST_Q4_K_M',
  instructions: 'You summarize support tickets. Answer in three bullets.',
})''')}

## Add tools

Pass every tool in `tools`. See [Define a tool](./tools/define-a-tool).
"""),
        "run-an-agent": page("Run an agent", "Run an agent to completion or stream its steps.", f"""
## Run to completion

Call `run()` to wait for the final answer.

{code("const result = await agent.run('Summarize ticket 4521')\nconsole.log(result.text)")}

## Stream the steps

Call `stream()` to read every step as it happens: model tokens, tool calls, and tool results.

{code('''for await (const event of agent.stream('Summarize ticket 4521')) {
  if (event.type === 'token') process.stdout.write(event.text)
  if (event.type === 'tool-call') console.log('calling', event.tool)
}''')}

## Stop a run

Pass an `AbortSignal` in `signal`. The agent stops after the current step.
"""),
        "plan-multi-step-tasks": page("Plan multi-step tasks", "Let an agent plan and execute a task in steps.", f"""
## Enable planning

Set `planning: true`. The agent writes a plan before it acts and revises it after each tool result.

{code("const agent = await createAgent({ model, instructions, tools, planning: true })")}

## Limit the steps

Set `maxSteps`. The agent stops and returns the partial result when it reaches the limit.

## Read the plan

Read `result.plan` after the run. Each entry holds the step, the tool, and the outcome.
""", since="v0.2"),
        "tools/define-a-tool": page("Define a tool", "Declare a tool with a JSON schema and a function.", f"""
## Declare the tool

{code('''const weather = defineTool({
  name: 'weather',
  description: 'Current weather for a city',
  input: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  run: async ({ city }) => fetchWeather(city),
})''')}

## Validate the input

The agent validates the model's input against `input` before it calls `run`. An invalid input returns an error to the model, which retries.

## Return the result

Return a string or a JSON-serializable value. The agent passes it back to the model.
"""),
        "tools/call-mcp-tools": page("Call MCP tools", "Expose the tools of an MCP server to an agent.", f"""
## Connect the server

{code('''import { mcpTools } from '@qvac/agents/mcp'

const tools = await mcpTools({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', './data'] })
const agent = await createAgent({ model, instructions, tools })''')}

## Filter the tools

Pass `include` to expose only some tools of the server.

## Close the server

Call `agent.close()`. The agent closes every MCP server it started.
""", since="v0.2"),
        "memory/conversation-memory": page("Conversation memory", "Keep the turns of a conversation across runs.", f"""
## Enable conversation memory

{code("const agent = await createAgent({ model, instructions, memory: { conversation: true } })")}

## Limit the window

Set `memory.window` to the number of turns the agent keeps in context. Older turns are summarized.

## Clear the memory

Call `agent.memory.clear()`.
"""),
        "memory/long-term-memory": page("Long-term memory", "Store facts an agent recalls across sessions.", f"""
## Create a store

{code('''import { createSync } from '@qvac/sync'

// @qvac/sync implements the DurableStatePort on personal devices.
const store = await createSync({ dir: './memory' })
const agent = await createAgent({ model, instructions, memory: { store } })''')}

## Recall

The agent embeds each input and recalls the closest facts before it calls the model.

## Forget

Call `store.forget(id)` to delete one fact.
""", since="v0.2"),
        "skills/load-a-skill": page("Load a skill", "Give an agent a packaged skill.", f"""
## Load from a folder

{code('''import { loadSkill } from '@qvac/skills'

const skill = await loadSkill('./skills/invoice-reader')
const agent = await createAgent({ model, instructions, skills: [skill] })''')}

## Load from a registry

Pass a registry URL instead of a folder. The agent verifies the skill's signature before it loads it.
""", since="v0.3"),
        "skills/write-a-skill": page("Write a skill", "Package instructions and tools as a reusable skill.", f"""
## Create the bundle

A skill is a folder with a `SKILL.md` file and optional tools.

{code('''invoice-reader/
  SKILL.md
  tools/
    parse-invoice.js''', "text")}

## Write SKILL.md

State when the agent uses the skill and the steps it follows.

## Test the skill

Run the skill in a harness. See the Harness evaluation pages.
""", since="v0.3"),
        "troubleshooting": page("Troubleshooting", "Fix the problems agents most often meet.", f"""
## Tools: the model never calls a tool

### Situation

The agent answers without calling any tool.

### Cause

The model does not support tool calling.

### Solution

Use a model with the `tools` capability.

## Runs: the run stops early

### Situation

`result.stopReason` is `max-steps`.

### Cause

The task needs more steps than `maxSteps`.

### Solution

Raise `maxSteps`, or split the task.
"""),
    },
    "symbols": AGENTS_SYMBOLS,
}

# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

HARNESS = {
    "title": "Harness",
    "description": "Run, observe, and evaluate agents in a controlled harness",
    "pkg": "@qvac/harness",
    "meta": ["---Getting started---", "index", "---Sessions---", "...sessions", "---Sandbox---", "...sandbox",
             "permissions", "connect-providers", "---Observability---", "...observability", "---Evaluation---", "...evaluation",
             "---Reference---", "api", "troubleshooting"],
    "folders": {"sessions": ["start-a-session", "resume-a-session"], "sandbox": ["filesystem-access", "network-policy"],
                "observability": ["traces", "metrics"], "evaluation": ["write-an-eval", "run-evals-in-ci"]},
    "pages": {
        "index": index_page(
            "@qvac/harness", "Harness",
            "`@qvac/harness` is ready-to-run execution for agents. A harness gives each agent a session, a sandbox, and a permission policy, wires its ports to providers, records every step, and evaluates the results. The consumer stack and the team stack share the same harness, unchanged.",
            "A harness wraps an agent. It starts a session, routes every tool call through the sandbox and the permission policy, and writes each step to a trace. The agent does not change; the harness decides what the agent can reach.\n\nThe harness connects the agent to the providers layer through three ports:\n\n| Port | Consumer stack | Team stack |\n| --- | --- | --- |\n| `DurableStatePort` | `@qvac/sync` | Records and blobs (planned) |\n| `CompletionPort` | Inference provider (SDK) | Inference provider (SDK) |\n| `CapabilityProviderPort` | `@qvac/rag` 2.0 | Qdrant provider |\n\nA supervisor owns the process lifecycle. Use an external one, or the QVAC one.",
            "",
            "- The sandbox isolates the file system and the network, not the CPU or memory.\n- One harness runs on one device. Use Compose to span devices.",
            steps("Install `@qvac/agents`.", "Define an agent. See the Agents collection."),
            """import { createHarness } from '@qvac/harness'

const harness = await createHarness({
  sandbox: { files: ['./workspace'], network: 'deny' },
  permissions: { ask: ['shell'] },
})

const session = await harness.start(agent)
const result = await session.run('Clean the CSV files in ./workspace')
console.log(result.text, session.trace.length)""",
            "Cleaned 3 files. 12",
            depends="`@qvac/agents` 0.3 or later", layer="Execution"),
        "sessions/start-a-session": page("Start a session", "Run an agent inside a harness session.", f"""
## Start the session

{code("const session = await harness.start(agent, { id: 'ticket-4521' })")}

## Run inside it

Call `session.run()` or `session.stream()`. Every step is recorded.

## End the session

Call `session.end()`. The harness writes the trace and releases the sandbox.
"""),
        "sessions/resume-a-session": page("Resume a session", "Continue a session after a restart.", f"""
## Persist sessions

Pass `store` to `createHarness()`. The harness saves each session after every step.

## Resume

{code("const session = await harness.resume('ticket-4521')")}
""", since="v0.2"),
        "sandbox/filesystem-access": page("File system access", "Limit the files an agent can read and write.", f"""
## Grant folders

List the folders in `sandbox.files`. Every other path is denied.

{code("sandbox: { files: ['./workspace', { path: './docs', mode: 'read' }] }")}

## Read the denials

Each denied access is a `sandbox.denied` event in the trace.
"""),
        "sandbox/network-policy": page("Network policy", "Allow or deny network access per host.", f"""
## Deny by default

Set `network: 'deny'`. Then allow hosts one by one.

{code("sandbox: { network: { allow: ['api.example.com'] } }")}
""", since="v0.2"),
        "permissions": page("Permissions", "Ask a person before an agent runs a sensitive tool.", f"""
## Declare the policy

{code("permissions: { allow: ['read-file'], ask: ['shell', 'send-email'], deny: ['delete-file'] }")}

## Answer a request

Handle the `permission` event. Call `approve()` or `deny()`.

{code('''session.on('permission', (request) => {
  request.tool === 'shell' ? request.approve() : request.deny()
})''')}
"""),
        "connect-providers": page("Connect providers", "Wire the harness ports to the providers of your stack.", f"""
## Choose the stack

Pick the providers of the stack you deploy to. The harness code does not change.

| Port | Consumer stack | Team stack |
| --- | --- | --- |
| `DurableStatePort` | `@qvac/sync` | Records and blobs |
| `CompletionPort` | `@qvac/inference-provider` | `@qvac/inference-provider` |
| `CapabilityProviderPort` | `@qvac/rag` 2.0 | `@qvac/qdrant-provider` |

## Wire the ports

{code('''import { createHarness } from '@qvac/harness'
import { createSync } from '@qvac/sync'
import { createInferenceProvider } from '@qvac/inference-provider'

const harness = await createHarness({
  ports: {
    state: await createSync({ dir: './state' }),
    completion: await createInferenceProvider({ model: 'QWEN3_4B_INST_Q4_K_M' }),
  },
})''')}

## Replace a provider in tests

Pass an object that implements the port. The harness checks the shape when it starts.
""", since="v0.2"),
        "observability/traces": page("Traces", "Record and read every step of a session.", f"""
## Read the trace

{code("for (const step of session.trace) console.log(step.type, step.durationMs)")}

## Export the trace

Call `session.exportTrace()` to write OpenTelemetry spans.
"""),
        "observability/metrics": page("Metrics", "Measure tokens, latency, and tool calls.", f"""
## Read the metrics

{code("const { tokens, toolCalls, latencyMs } = session.metrics()")}
""", since="v0.3"),
        "evaluation/write-an-eval": page("Write an eval", "Score an agent against a dataset.", f"""
## Declare the eval

{code('''import { defineEval } from '@qvac/harness/eval'

export default defineEval({
  dataset: './cases.jsonl',
  grader: 'exact-match',
})''')}

## Run it

{code("npx qvac-harness eval ./evals/summaries.eval.ts", "bash")}
""", since="v0.2"),
        "evaluation/run-evals-in-ci": page("Run evals in CI", "Block a merge when an agent regresses.", f"""
## Add the step

{code('''- run: npx qvac-harness eval ./evals --min-score 0.9''', "yaml")}

## Read the scorecard

The command writes `scorecard.json` and exits non-zero below the minimum score.
""", since="v0.3"),
        "troubleshooting": page("Troubleshooting", "Fix the problems harnesses most often meet.", f"""
## Sandbox: a tool fails with EACCES

### Situation

A tool that reads a file fails with `EACCES`.

### Cause

The path is outside `sandbox.files`.

### Solution

Add the folder to `sandbox.files`.
"""),
    },
    "symbols": [
        ("create-harness", "createHarness", "Function", "Create a harness with a sandbox and a permission policy.",
         "function createHarness(options?: HarnessOptions): Promise<Harness>;",
         [("options.sandbox", "SandboxPolicy", "No", "Files and network the agent can reach."),
          ("options.permissions", "PermissionPolicy", "No", "Which tools need approval."),
          ("options.store", "SessionStore", "No", "Where sessions persist.")],
         "A `Promise` resolving to a [`Harness`](./harness)."),
        ("harness", "Harness", "Object", "A harness: start and resume sessions.",
         "interface Harness {\n  start(agent: Agent, options?: SessionOptions): Promise<Session>;\n  resume(id: string): Promise<Session>;\n  close(): Promise<void>;\n}",
         [("agent", "Agent", "Yes", "The agent to run."), ("options.id", "string", "No", "The session id.")],
         "`start()` and `resume()` resolve to a [`Session`](./session)."),
        ("session", "Session", "Object", "One recorded run of an agent inside a harness.",
         "interface Session {\n  run(input: string): Promise<RunResult>;\n  stream(input: string): AsyncIterable<SessionEvent>;\n  trace: TraceStep[];\n  end(): Promise<void>;\n}",
         [("input", "string", "Yes", "The user message.")],
         "`run()` resolves to a `RunResult`."),
    ],
}

# --------------------------------------------------------------------------
# Compose
# --------------------------------------------------------------------------

COMPOSE = {
    "title": "Compose",
    "description": "Compose agents, harnesses, and peers into one system",
    "pkg": "@qvac/compose",
    "meta": ["---Getting started---", "index", "---Systems---", "...systems", "---Peers---", "...peers",
             "---Messaging---", "...messaging", "share-skills", "---Deploy---", "...deploy",
             "---Reference---", "api", "troubleshooting"],
    "folders": {"systems": ["declare-a-system", "run-a-system"], "peers": ["discover-peers", "connect-over-p2p"],
                "messaging": ["agent-to-agent", "broadcast"], "deploy": ["desktop", "mobile"]},
    "pages": {
        "index": index_page(
            "@qvac/compose", "Compose",
            "`@qvac/compose` is the composition root of a QVAC app: one lifecycle and one facade over agents, harnesses, providers, and peers. A system declares its agents, how they talk, and which devices they run on. Agents on different devices talk peer to peer; no server sits between them.",
            "A system is a graph. Each node is an agent inside a harness; each edge is a channel. Compose starts every node in one lifecycle, wires the providers of the consumer stack, connects the channels over the P2P mesh of `@qvac/sync`, and routes messages and skills between them.\n\nCompose is the consumer-stack composition root. On servers, the team stack uses the Gateway instead, which exposes the same core behind one API.",
            "",
            "- A system spans devices on the same swarm topic only.\n- Messages are not persisted. Use a harness store to keep sessions.",
            steps("Install `@qvac/agents` and `@qvac/harness`.", "Define the agents of the system."),
            """import { defineSystem } from '@qvac/compose'

const system = defineSystem({
  agents: { researcher, writer },
  channels: [['researcher', 'writer']],
})

const running = await system.start({ topic: 'newsroom' })
const answer = await running.ask('writer', 'Write a brief on local AI')
console.log(answer.text)""",
            "Local AI runs models on the device that holds the data...",
            depends="`@qvac/agents` 0.3, `@qvac/harness` 0.3, `@qvac/sync` 0.2", layer="Composition"),
        "systems/declare-a-system": page("Declare a system", "Name the agents of a system and the channels between them.", f"""
## Declare the agents

Pass every agent in `agents`, keyed by name.

## Declare the channels

Each channel is a pair of agent names. Messages flow both ways.

{code('''defineSystem({
  agents: { planner, coder, reviewer },
  channels: [['planner', 'coder'], ['coder', 'reviewer']],
})''')}
"""),
        "systems/run-a-system": page("Run a system", "Start a system and send it work.", f"""
## Start

{code("const running = await system.start({ topic: 'build-team' })")}

## Ask an agent

Call `running.ask(name, input)`. The agent can delegate over its channels.

## Stop

Call `running.stop()`. Compose ends every harness session.
"""),
        "peers/discover-peers": page("Discover peers", "Find the devices that run the same system.", f"""
## Join a topic

Every device that starts the system with the same `topic` joins the swarm.

## List the peers

{code("for (const peer of running.peers) console.log(peer.id, peer.agents)")}
""", since="v0.2"),
        "peers/connect-over-p2p": page("Connect over P2P", "Run agents of one system on different devices.", f"""
## Place the agents

Set `placement` to pin an agent to a device role.

{code("system.start({ topic, placement: { coder: 'desktop', reviewer: 'mobile' } })")}

## Encrypt the channels

Channels are end-to-end encrypted by the transport. No setting is needed.
""", since="v0.2"),
        "messaging/agent-to-agent": page("Agent-to-agent messages", "Let one agent ask another.", f"""
## Delegate

An agent delegates with the built-in `ask` tool. Compose adds it for every channel.

## Read the exchange

Each message is a `message` event on `running`.
"""),
        "messaging/broadcast": page("Broadcast", "Send one message to every agent.", f"""
## Broadcast

{code("await running.broadcast('Stop and report your status')")}
""", since="v0.3"),
        "share-skills": page("Share skills", "Make a skill one agent loaded available to the others.", f"""
## Share

Set `share: true` when you load the skill. Compose sends it to every peer that runs the system.

## Verify

Peers verify the skill's signature before they load it.
""", since="v0.3"),
        "deploy/desktop": page("Deploy on desktop", "Ship a system in an Electron or Pear app.", f"""
## Bundle

{code("npx qvac bundle sdk --with @qvac/compose", "bash")}

## Start on launch

Call `system.start()` in the main process.
"""),
        "deploy/mobile": page("Deploy on mobile", "Ship a system in an Expo app.", f"""
## Add the plugin

Add `@qvac/compose/expo` to the Expo plugins.

## Start in the worklet

Start the system inside the Bare worklet, not in the React Native thread.
""", since="v0.2"),
        "troubleshooting": page("Troubleshooting", "Fix the problems systems most often meet.", f"""
## Peers: no peer is found

### Situation

`running.peers` stays empty.

### Cause

The devices joined different topics, or a firewall blocks UDP.

### Solution

Use the same `topic` on every device. Allow UDP.
"""),
    },
    "symbols": [
        ("define-system", "defineSystem", "Function", "Declare the agents and channels of a system.",
         "function defineSystem(spec: SystemSpec): System;",
         [("spec.agents", "Record<string, Agent>", "Yes", "The agents, by name."),
          ("spec.channels", "[string, string][]", "No", "The channels between agents.")],
         "A [`System`](./system)."),
        ("system", "System", "Object", "A declared system: start it on a topic.",
         "interface System {\n  start(options: StartOptions): Promise<RunningSystem>;\n}",
         [("options.topic", "string", "Yes", "The swarm topic."), ("options.placement", "Placement", "No", "Which device runs which agent.")],
         "A `Promise` resolving to a [`RunningSystem`](./running-system)."),
        ("running-system", "RunningSystem", "Object", "A started system: ask, broadcast, stop.",
         "interface RunningSystem {\n  ask(agent: string, input: string): Promise<RunResult>;\n  broadcast(input: string): Promise<void>;\n  peers: Peer[];\n  stop(): Promise<void>;\n}",
         [("agent", "string", "Yes", "The agent to ask."), ("input", "string", "Yes", "The message.")],
         "`ask()` resolves to a `RunResult`."),
    ],
}

# --------------------------------------------------------------------------
# Gateway
# --------------------------------------------------------------------------

DOCKER_RUN = """docker run -d -p 8443:8443 \\
  -v ./gateway.config.ts:/app/gateway.config.ts \\
  -v qvac-models:/models \\
  ghcr.io/tetherto/qvac-gateway:0.3"""

MODELS_CONFIG = """export default {
  models: [
    { id: 'QWEN3_4B_INST_Q4_K_M', roles: ['member'] },
    { id: 'GPT_OSS_20B_Q4_K_M', roles: ['admin'] },
  ],
}"""

GATEWAY = {
    "title": "Gateway",
    "description": "Serve the QVAC core to a team behind one API",
    "pkg": "@qvac/gateway",
    "meta": ["---Getting started---", "index", "---Deploy---", "...deploy", "---Models and knowledge---",
             "...knowledge", "---Access---", "...access", "admin-console", "connect-qv-ac",
             "---Operate---", "...operate", "---Reference---", "api", "troubleshooting"],
    "folders": {"deploy": ["run-with-docker", "run-as-a-library", "scale-out"],
                "knowledge": ["serve-models", "connect-qdrant", "ingest-documents"],
                "access": ["users-and-roles", "single-sign-on"],
                "operate": ["audit-log", "upgrade"]},
    "pages": {
        "index": index_page(
            "@qvac/gateway", "Gateway",
            "`@qvac/gateway` serves the QVAC core to a team. It runs the same agents and harness as a personal device, on a server, behind one API. QV.AC connects to it in team mode, and administrators manage it from the admin console.",
            "The gateway is the team-stack composition root, the counterpart of Compose on personal devices. It loads the core as a library, wires the team providers to the harness ports, and exposes one HTTP API.\n\n| Port | Team provider |\n| --- | --- |\n| `DurableStatePort` | Records and blobs: Postgres and S3 (planned) |\n| `CompletionPort` | Inference provider (SDK) |\n| `CapabilityProviderPort` | Qdrant provider |\n\nEvery request is authenticated, checked against the user's role, run in a harness session, and written to the audit log.",
            "## Models\n\nThe gateway serves any model the SDK runs. Declare the models in `gateway.config.ts`; the gateway downloads them at start. See [Serve models](/gateway/v0.3/knowledge/serve-models).",
            "- One gateway serves one organization. Run one gateway per tenant.\n- GPU scheduling is per process. Run more instances to add GPUs.",
            steps("Provision a Linux server with 16 GB RAM or more.", "Install Docker 24 or later, or Node.js 22.17 or later.", "Create an OIDC application in your identity provider."),
            """import { createGateway } from '@qvac/gateway'

const gateway = await createGateway({
  port: 8443,
  models: ['QWEN3_4B_INST_Q4_K_M'],
  auth: { oidc: { issuer: process.env.OIDC_ISSUER, clientId: process.env.OIDC_CLIENT_ID } },
})

await gateway.listen()
console.log('gateway ready on', gateway.url)""",
            "gateway ready on https://localhost:8443",
            depends="`@qvac/harness` 0.3, `@qvac/agents` 0.3, `@qvac/qdrant-provider` 0.1", layer="Composition"),
        "deploy/run-with-docker": page("Run with Docker", "Run the gateway from the official image.", f"""
## Pull the image

{code("docker pull ghcr.io/tetherto/qvac-gateway:0.3", "bash")}

## Run

{code(DOCKER_RUN, "bash")}

## Check the health

{code("curl https://localhost:8443/health", "bash")}
"""),
        "deploy/run-as-a-library": page("Run as a library", "Embed the gateway in your own Node.js server.", f"""
## Create the gateway

Call `createGateway()` in your server. See the Quickstart on the Overview page.

## Mount it on your server

{code("app.use('/qvac', gateway.handler())")}

## Stop it

Call `gateway.close()`. The gateway ends every session and unloads the models.
"""),
        "deploy/scale-out": page("Scale out", "Run several gateway instances behind a load balancer.", """
## Share the state

Point every instance at the same records store and the same Qdrant cluster.

## Pin models to GPUs

Set `models[].device` per instance. Each instance loads only its models.

## Balance the load

Route by session id. A session stays on the instance that started it.
""", since="v0.3"),
        "knowledge/serve-models": page("Serve models", "Choose the models the gateway serves.", f"""
## Declare the models

{code(MODELS_CONFIG)}

## Restrict by role

`roles` lists who can use a model. A user without the role does not see it in QV.AC.
"""),
        "knowledge/connect-qdrant": page("Connect Qdrant", "Store the team's knowledge in Qdrant.", f"""
## Configure the provider

{code("knowledge: { provider: 'qdrant', url: process.env.QDRANT_URL, apiKey: process.env.QDRANT_API_KEY }")}

## Check the connection

Open the admin console. **Knowledge** shows the collection count.
"""),
        "knowledge/ingest-documents": page("Ingest documents", "Add documents to the team knowledge.", f"""
## Upload

{code("curl -F file=@handbook.pdf https://gateway.example.com/v1/knowledge/documents", "bash")}

## Sync a folder

Set `knowledge.sources` to a folder, an S3 bucket, or a Git repository. The gateway ingests changes every hour.
""", since="v0.2"),
        "access/users-and-roles": page("Users and roles", "Decide who can use what.", """
## Built-in roles

| Role | Can |
| --- | --- |
| `member` | Chat, use the shared knowledge, use the models of their role |
| `admin` | Everything a member can, plus manage users, models, and knowledge |

## Assign a role

Open the admin console, **Users**, and select the role.
"""),
        "access/single-sign-on": page("Single sign-on", "Sign users in with your identity provider.", f"""
## Configure OIDC

{code("auth: { oidc: { issuer: 'https://login.example.com', clientId: 'qvac-gateway' } }")}

## Map groups to roles

Set `auth.roles` to map identity-provider groups to gateway roles.
""", since="v0.2"),
        "admin-console": page("Admin console", "Manage the gateway from the browser.", """
## Open the console

Open `https://<gateway>/admin` and sign in as an `admin`.

## What you manage

| Section | What it holds |
| --- | --- |
| Users | Users, roles, and sessions |
| Models | Served models and their roles |
| Knowledge | Sources, documents, and ingestion status |
| Audit | Every request, by user and by session |

<Callout type="info">The admin console is for administrators only. Members use QV.AC.</Callout>
""", since="v0.2"),
        "connect-qv-ac": page("Connect QV.AC", "Point the QV.AC app at your gateway.", """
## Share the address

Give users the gateway address, such as `https://qvac.example.com`.

## Users connect

Each user opens QV.AC, **Settings, Workspace**, enters the address, and signs in. See [QV.AC](/apps/qvac#connect-to-a-team-gateway).
"""),
        "operate/audit-log": page("Audit log", "Record who did what, and when.", f"""
## Read the log

{code("curl 'https://gateway.example.com/v1/audit?user=ana@example.com'", "bash")}

## Export the log

Set `audit.sink` to a file, S3, or an OpenTelemetry collector.
""", since="v0.3"),
        "operate/upgrade": page("Upgrade", "Move the gateway to a new line.", f"""
## Read the release notes

Read the release notes of every line between yours and the target.

## Upgrade

{code("docker pull ghcr.io/tetherto/qvac-gateway:0.3 && docker compose up -d", "bash")}

The gateway migrates its records at start. Sessions in progress end.
"""),
        "troubleshooting": page("Troubleshooting", "Fix the problems gateways most often meet.", """
## Auth: users get 401 after sign-in

### Situation

Users sign in, then every request returns `401`.

### Cause

The gateway clock and the identity provider clock differ.

### Solution

Enable NTP on the gateway server.

## Models: a model never becomes ready

### Situation

The admin console shows the model as `loading` for minutes.

### Cause

The server does not have enough memory for the model.

### Solution

Serve a smaller quantization, or add memory.
"""),
    },
    "symbols": [
        ("create-gateway", "createGateway", "Function", "Create a gateway with its models, providers, and auth.",
         "function createGateway(options: GatewayOptions): Promise<Gateway>;",
         [("options.port", "number", "No", "The port to listen on. Default: 8443."),
          ("options.models", "ModelSpec[]", "Yes", "The models to serve."),
          ("options.auth", "AuthOptions", "Yes", "How users sign in."),
          ("options.knowledge", "KnowledgeOptions", "No", "Where the team knowledge lives.")],
         "A `Promise` resolving to a [`Gateway`](./gateway)."),
        ("gateway", "Gateway", "Object", "A running gateway: listen, mount, close.",
         "interface Gateway {\n  listen(): Promise<void>;\n  handler(): RequestHandler;\n  url: string;\n  close(): Promise<void>;\n}",
         [("—", "—", "—", "The methods take no parameters.")],
         "`listen()` resolves when the gateway accepts requests."),
    ],
}


def available(entry, line):
    return LINES.index(line) <= LINES.index(entry["since"])


def write(path: Path, entry: dict, line: str, current: str, slug: str, collection: str = ""):
    if slug == "api/index":
        entry = {**entry, "body": entry["body"].replace("](./", f"](/{collection}/{line}/api/")}
    banner = "" if line == current else f'<Callout type="warn">You are reading {line}. The current line is {current}.</Callout>\n\n'
    front = [f"title: {json.dumps(entry['title'])}", f"description: {json.dumps(entry['description'])}"]
    if slug == "index":
        front.append("sidebarTitle: Overview")
    if entry.get("icon"):
        front.append(f"icon: {entry['icon']}")
    if slug.startswith("api/") and slug != "api/index":
        front.append("titleStyle: code")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("---\n" + "\n".join(front) + "\n---\n\n" + banner + entry["body"])


def build(collection: str, spec: dict):
    root = CONTENT / collection
    if root.exists():
        shutil.rmtree(root)
    pages = dict(spec["pages"])
    pages["api/index"] = api_index(spec["pkg"], spec["symbols"])
    for slug, name, kind, summary, signature, params, returns in spec["symbols"]:
        pages[f"api/{slug}"] = api_symbol(spec["pkg"], name, kind, summary, signature, params, returns)
    for line in LINES:
        base = root / line
        for slug, entry in pages.items():
            if available(entry, line):
                write(base / f"{slug}.mdx", entry, line, LINES[0], slug, collection)
        meta = [m for m in spec["meta"] if m.startswith(("---", "...")) or m == "api" or available(pages[m], line)]
        (base / "meta.json").write_text(json.dumps({"title": spec["title"], "description": spec["description"], "root": True, "pages": meta}, indent=2) + "\n")
        for folder, children in spec["folders"].items():
            kept = [c for c in children if available(pages[f"{folder}/{c}"], line)]
            if kept:
                (base / folder / "meta.json").write_text(json.dumps({"title": folder.capitalize(), "pages": kept}, indent=2) + "\n")
            else:
                meta.remove(f"...{folder}")
        meta = [m for i, m in enumerate(meta) if not (m.startswith("---") and (i + 1 == len(meta) or meta[i + 1].startswith("---")))]
        (base / "meta.json").write_text(json.dumps({"title": spec["title"], "description": spec["description"], "root": True, "pages": meta}, indent=2) + "\n")
        (base / "api" / "meta.json").write_text(json.dumps({"title": "API reference", "pages": [*[s[0] for s in spec["symbols"]]]}, indent=2) + "\n")


if __name__ == "__main__":
    for name, spec in (("agents", AGENTS), ("harness", HARNESS), ("compose", COMPOSE), ("gateway", GATEWAY)):
        build(name, spec)
    print("products written")
