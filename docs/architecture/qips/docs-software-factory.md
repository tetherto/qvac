# QIP: A software factory for docs

## Goal

**Automate the production of QVAC's user docs, from source code to published website.**

A software factory for docs takes source code as input and delivers published docs as output. Scripts and AI agents do the work. People review the result in the PR, as they do for code.

Today this work is manual. A pull request can change a public API and leave its documentation wrong, and no check fails. Correct documentation depends on a person who notices. That does not scale to more than 30 packages that release on different schedules.

The cost is higher now that developers build with AI agents. An agent acts on what the documentation says. It does not suspect a wrong parameter.

## Scope

The factory serves every package in the QVAC monorepo that has users: products, such as the SDK and the CLI, and platform packages, such as the addons.

This QIP delivers the factory and puts three packages through it: the SDK, the CLI, and one pilot addon, `llm-llamacpp`. RAG also gets a generated API reference. Every other package joins later through the same process, with no change to the factory.

Two foundations come from earlier work:

- **Location.** Each package keeps its user documentation in `packages/<pkg>/docs/users/`, beside its code. Merged in [#6057](https://github.com/tetherto/qvac/pull/6057).
- **Deployment.** The website builds each documentation version once, instead of rebuilding all of them on every deploy. In review in [#6223](https://github.com/tetherto/qvac/pull/6223).

Out of scope:

- The home page and the introduction of the documentation website.
- Documentation for contributors, in `docs/contributors/`.
- Versions of the documentation that are already published. The one exception is the CLI, whose older versions are removed (PR 3b).
- Shipping the documentation inside npm packages. The factory only keeps it possible.

## Requirements

What the factory delivers:

1. **Correct.** Every statement is true for the version it documents.
2. **Complete.** Every supported public symbol and use case has its place.
3. **Made for agents and people.** Each fact is written once and serves both. When a choice is needed, the agent comes first.

How the factory works:

4. **Facts are generated.** No person and no language model writes a signature, a type, or a default.
5. **Nothing goes stale in silence.** When code changes, the text that describes it is reviewed, and the review is recorded.
6. **One factory for every package.** No script, skill, or workflow names a package. Differences between packages are declared as data.
7. **No new merge conflicts.** Teams work on the same package in parallel. The factory adds no central file that every pull request edits.
8. **Same checks everywhere.** A developer's machine runs the same checks as CI.
9. **Package teams own their documentation.** The documentation owner maintains the factory, and is not a required reviewer of feature pull requests.
10. **One review to publish.** Publishing documentation never takes more human approvals than publishing the package.

## Lifecycle

This chapter explains how the factory works, step by step. It follows one change from the moment an agent writes code until the website serves its documentation.

The factory runs one cycle for each version of each package. Packages release independently, so many cycles run at the same time.

### The whole cycle

```mermaid
flowchart TD
    subgraph dev["On the developer's machine"]
        A["1. Code changes"] --> B["2. Documentation is updated"]
    end
    subgraph gh["On GitHub"]
        C["3. Pull request is checked and reviewed"] --> D["4. Merge to main"]
        D -->|"version is ready"| E["5. Release branch is cut from main,<br/>and the package is released"]
        E --> F["6. Documentation version is previewed<br/>and reviewed"]
    end
    subgraph web["On the website"]
        G["7. New version is published"]
    end
    B --> C
    C -->|"something was not reviewed"| B
    D -->|"more changes for the same version"| A
    E -->|"main continues with the next version"| A
    F --> G
```

Steps 1 to 4 repeat for every pull request. A version usually collects many of them. Steps 5 to 7 happen once for each release.

The next version begins in step 5, when the release branch is cut from `main`. It does not wait for the website. From that moment, `main` holds the code and the documentation of the next version, while steps 5 to 7 finish the current one on the release branch.

The steps below follow one example: a developer adds a `formality` option to the SDK function `translate()`. The option is invented for this document.

### Step 1. Code changes

A developer asks an agent for the new option. The agent changes the source code on a branch. The documentation in `packages/sdk/docs/users/` is now behind the code.

### Step 2. Documentation is updated

Before the pull request opens, the agent runs the `qv-docs-update` skill. The skill does not search for what is out of date. A script tells it which sections to review.

In this document, a **section** is a piece of prose: a heading and the free text under it, written by an agent or a person. Content generated from the code, such as the API reference and the parameter tables, is not a section.

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant Agent
    participant Script as Factory scripts
    participant Docs as Package docs
    Dev->>Agent: Add the formality option
    Agent->>Agent: Change the source code
    Agent->>Script: What does this change affect?
    Script->>Script: Compare the public surface before and after
    Script-->>Agent: Two sections, and what changed for each
    Agent->>Docs: Update the first section
    Agent->>Docs: Record why the second is still true
    Agent->>Script: Run the same checks as CI
    Script-->>Agent: All sections reviewed
    Agent-->>Dev: Code and documentation are ready
```

The script knows what is affected because each section declares the code it describes:

```mermaid
flowchart LR
    S["translate()<br/>new option: formality"] --> R["API reference<br/>and parameter tables"]
    S --> T1["Translation page<br/>section: Input"]
    T1 -.->|"same topic"| T2["Translation page<br/>section: Languages"]
    S ~~~ T3["Transcription page"]
    R --> RR["Generated again.<br/>No review needed"]
    T1 --> TR1["Review: changed"]
    T2 --> TR2["Review: no-change,<br/>with a reason"]
    T3 --> TR3["Not affected"]
```

There are three outcomes:

- **Generated content** is rebuilt from the code. Nobody writes it, so nobody reviews it.
- **Prose** must be reviewed when it can be out of date. This means the sections that describe the code that changed, and the sections on the same topic as a section that was rewritten.
- **All other prose** is left alone.

A section is always in one of two states:

```mermaid
stateDiagram-v2
    direction LR
    state "Up to date" as Ok
    state "Needs review" as Review
    [*] --> Ok: written
    Ok --> Review: something changed
    Review --> Ok: review recorded
```

- It **needs review** when the code it describes changes, or when a related section is rewritten.
- It is **up to date** again when the review is recorded: `changed` if the text was updated, or `no-change` with the reason why the text is still true.

A pull request cannot merge while one of its sections needs review.

### Step 3. The pull request is checked and reviewed

The pull request carries the code and its documentation together. CI runs the same checks the agent ran.

```mermaid
flowchart TD
    PR["Pull request opens"] --> Build["Generate the reference<br/>and render a preview"]
    Build --> Check{"Is every affected<br/>section reviewed?"}
    Check -->|"no"| Fail["CI fails and lists the sections"]
    Fail --> Fix["The agent corrects<br/>the documentation"]
    Fix --> Check
    Check -->|"yes"| Sum["CI lists every no-change<br/>and its reason"]
    Sum --> Human{"Does a person<br/>approve?"}
    Human -->|"asks for changes"| Fix
    Human -->|"yes"| Merge["Merge to main"]
```

The two checks answer different questions. CI proves that nothing was forgotten. A person judges whether the text is good. The reviewers are the ones the package already has.

### Step 4. Merge to `main`

After the merge, `main` holds the new option and its documentation. Many pull requests merge this way before a release. The documentation on `main` is always the documentation of the next version, and it is ready to release at any time.

```mermaid
gitGraph
    commit id: "last release"
    branch formality
    commit id: "code + docs"
    checkout main
    branch other-fix
    commit id: "fix + docs"
    checkout main
    merge formality
    merge other-fix
    branch release
    commit id: "version bump" tag: "docs version"
    checkout main
    commit id: "next version"
```

### Steps 5 to 7. Release, documentation version, and publication

The release branch is cut from `main`, with the code and its documentation together. A maintainer then releases the package from that branch. No one writes documentation at this point, because the branch already contains it.

```mermaid
sequenceDiagram
    actor M as Maintainer
    participant R as Release branch
    participant N as npm
    participant W as Docs workflow
    actor H as Two reviewers
    participant S as Website
    M->>R: 5. Merge the release pull request
    par Package
        R->>N: Publish the package
    and Documentation
        R->>W: 6. Start on the release commit
        W->>W: Run the same checks
        W->>S: Deploy a preview of the whole website
        W->>S: Check the preview
        W->>H: Open the version pull request,<br/>with the preview link and the check results
    end
    H->>S: Browse the preview
    H->>W: Approve and merge
    Note over N,W: Wait until npm serves the version
    W->>S: 7. Publish what was reviewed
    W->>S: Check the published website
```

The documentation version is fixed to the release commit. It describes exactly the code that was published. If a check fails in step 6, the documentation version waits for a correction. The npm package does not.

**The version pull request is the only review that publishing needs.** A bot opens it, and it never merges on its own. The documentation owner and a lead of the QVAC SDK approve it.

This review does not judge the content again. The content was reviewed in the pull requests that wrote it, and checked again on the release commit. This review answers one question: **does the assembled website work, with the new version in it?**

- **CI checks that nothing broke.** The website builds, every page of every version answers, and links and redirects work.
- **Reviewers browse the preview**, with the help of an agent. The new version is there, it is the current one, and the rest of the website looks as before.

The pull request names the versions it adds or updates, and links to the preview. It also lists any other website change already merged to `main` that will be published with it. It has no report of the content. An error in the content is corrected in the package, not here.

After the merge, publication is automatic. If the website to publish is not the one that was previewed, the workflow stops and asks for a new review.

Today the same result takes more steps: approve and merge the pull request, check staging, start the promotion, and approve the promotion. The factory moves the staging check into the pull request, before the merge. The protection is the same, and an error is found before it reaches `main`.

These steps extend the existing [release flow](../../gitflow.md#release-flow-new-version-xyz). The release of the package does not change.

The cycle ends here for this version. The website now serves the `formality` option. The cycle of the next version is already running on `main`, since the release branch was cut.

### The life of a documentation version

```mermaid
stateDiagram-v2
    state "In progress" as InProgress
    [*] --> InProgress: previous release branch is cut
    InProgress --> Current: release published
    Current --> Current: patch release or correction
    Current --> Older: next minor published
    Older --> Retired: no longer supported
    Retired --> [*]: its links redirect to the current version
```

The website keeps one documentation version for each minor. A patch release updates the version of its minor.

### Other ways to enter the cycle

```mermaid
flowchart LR
    N["Package with no documentation"] --> S["qv-docs-scaffold writes the first version<br/>from the code, README, and examples"]
    S --> P["Step 3<br/>Pull request"]
    C["Correction or new page,<br/>with no code change"] --> E["Edit the documentation"]
    E --> P
    X["Code change"] --> U["Step 2<br/>qv-docs-update"]
    U --> P
```

Every path meets at the pull request, so every change passes the same checks.

### Who does what

| Step | Scripts and CI | Agent | Person |
| --- | --- | --- | --- |
| 1. Code changes | — | Writes the code | Directs the agent |
| 2. Documentation is updated | List what is affected, generate the reference | Writes the prose and records the reviews | — |
| 3. Pull request | Check that nothing was forgotten | Fixes what CI reports | Approves |
| 4. Merge | — | — | Merges |
| 5. Release | Publish the package | — | Approves the release |
| 6. Documentation version | Check the release commit, deploy and check the preview, open the pull request | Helps the reviewers browse the preview | Two reviewers confirm that the website works, approve, and merge |
| 7. Publication | Publish what was reviewed, and check the website | — | — |

## The docs contract

The factory works because one set of rules states what correct documentation is, and every part of the factory obeys it. That set of rules is the **docs contract**.

This chapter names its components. The detailed design of each one belongs to the OpenSpec change of the pull request that delivers it.

```mermaid
flowchart LR
    Code["Source code"] --> Surface["Public surface"]
    Surface --> Gen["Generated content"]
    Surface --> Bind["Bindings and reviews"]
    Rules["Collection rules"] --> Skills
    Bind --> Skills
    Skills --> Prose["Prose"]
    Bind --> Checks
    Rules --> Checks
    Gen --> Site["Documentation version"]
    Prose --> Checks
    Checks --> Site
```

| Component | What it is | What it guarantees | Requirements |
| --- | --- | --- | --- |
| **Collection rules** | What the documentation of a package must have, given what the package is. A **collection** is the group of pages that documents one package. The rules define what a collection, a page, and a section declare, the types of page, and the sections each type needs. Also the writing guidelines | Every package is documented with the same structure. A rule can become stricter later, without moving pages | 3, 6 |
| **Public surface** | What a package exposes: functions, parameters, types, defaults, commands, and endpoints. A script extracts it in one format for every language | The factory sees every package in the same way, and notices every change to its public API | 4, 6 |
| **Generated content** | The references of the API, the CLI, and the HTTP server, and the parameter tables, built from the public surface with the website. Never committed | Facts always match the code | 1, 2, 4, 7 |
| **Bindings** | The declaration, in each section of prose, of the code it describes: part of the public surface, an example, or a source folder | A change points to the sections it affects, and only to them | 1, 5 |
| **Reviews** | The record, in the page itself, that a section was reviewed after a change: `changed` or `no-change: <reason>` | Nothing goes stale in silence. Two pull requests conflict only if they edit the same section | 5, 7 |
| **Coverage** | The rule that every public symbol of a product is explained by a use case or marked as reference-only | Nothing public is left out by accident | 2 |
| **Related sections** | Links between sections of the same package on the same topic | Two pages do not contradict each other | 1 |
| **Skills** | `qv-docs-scaffold` creates the documentation of a package. `qv-docs-update` updates what a change affects | Agents decide how to write, not what to update | 3, 5, 6 |
| **Checks** | The same commands on the developer's machine, on pull requests, at release, and at deploy | The rules hold without depending on a person who notices | 5, 8, 9 |
| **Version pull request** | The pull request that adds a documentation version to the website, with a preview of the assembled website | People confirm once, before the merge, that the website works with the new version | 10 |

### Decisions to approve

- **The checks block.** After a trial period, a pull request cannot merge while an affected section is not reviewed. A noisy check is narrowed, not turned into a warning.
- **The mechanism first, the content second.** The factory is complete before existing documentation is rewritten to meet the new rules. Until then, a rule that current pages do not meet does not block.
- **Measure before blocking.** A check starts as advisory. It blocks only after it runs on the SDK and on the pilot addon, and after a replay over past pull requests shows that it rarely asks for unnecessary reviews.
- **Package teams own their documentation.** Each documented package needs an owning pod in `.github/teams/`. The pod files are agreed with the leads before the checks block.
- **One human review publishes a version.** The version pull request always needs two people. After they merge it, no other approval is needed.
- **Published versions are not checked again.** The contract applies to new versions only.

### Trade-offs

- **Pull requests that change a public API take more work.** The skill does most of it. A change that affects neither the public surface nor a described behavior needs no action.
- **Some reviews turn out to be unnecessary.** Narrow bindings keep them few.
- **CI proves that a review was recorded, not that it was good.** Reasons are visible in the pull request, and breaking changes marked `no-change` are highlighted.

### Alternatives considered

- **An update skill with no blocking check.** This is what exists today. Finding what is stale depends on the model, so documentation can still drift unnoticed.
- **Binding whole pages to whole functions.** [#5797](https://github.com/tetherto/qvac/pull/5797) tried it. Replayed over 89 past SDK changes, that check would have failed 74 of them.
- **Linking only prose to prose.** It finds texts that contradict each other, but it does not detect a change in the code. The factory includes it as an added layer.

## Implementation

The work has two phases. **Phase 1** builds the factory. **Phase 2** updates the documentation that exists today, to meet the rules that it does not meet yet.

The factory is delivered in twelve pull requests. Each one has a single theme, links to this QIP, and leaves `main` working. Each one has its own OpenSpec change, which holds the detailed design.

```mermaid
flowchart TD
    Q["This QIP"] --> P1["PR 1<br/>Collection rules"]
    Q --> P2["PR 2<br/>Public surface"]
    P2 --> P3["PR 3<br/>Generated reference"]
    P2 --> P4["PR 4<br/>Bindings and reviews"]
    P3 --> P3b["PR 3b<br/>CLI reference"]
    P3b --> P3c["PR 3c<br/>HTTP API reference"]
    P4 --> P5["PR 5<br/>SDK and CLI adoption"]
    P3c --> P5
    P1 --> P6["PR 6<br/>Skills and pilot"]
    P3 --> P6
    P4 --> P6
    P1 --> P8["PR 8<br/>Related sections"]
    P5 --> P8
    P5 --> P7["PR 7<br/>Blocking checks"]
    P6 --> P7
    P7 --> P9["PR 9<br/>Release and deploy"]
    D["#6223"] --> P9
    P9 --> P10["PR 10<br/>One review to publish"]
```

- **Merge order.** This QIP merges first. Development can start while it is in review.
- **Parallel work.** PRs 1 and 2 can run in parallel. So can PRs 3 and 4.
- **If the schedule slips.** Move these out first, in this order: the trial skill build (PR 6), then PR 8. No language leaves the factory: every language that the SDK offers is documented.

### PR 1. Collection rules

**Scope.** The first version of the collection rules and writing guidelines, in `docs/website/contract/`, and a check that compares documentation with them. Each package declares what it is: how developers use it, in which languages, and whether they choose an AI model to run.

**Not included.** Correcting what the check finds, which is phase 2.

**Needs.** Nothing.

Accepted when:

- The check runs in CI on the SDK and CLI documentation. It names the page and the part of the page where each problem is, and does not block.
- The same command gives the same result on a developer's machine.
- A page type or a required section can be added by editing data, with no code change.
- The rules are readable without reading code: every field, its meaning, and its accepted values are in the contract.

### PR 2. Public surface

**Scope.** Extraction of the public surface of the SDK in its four languages (TypeScript, Python, Kotlin, and Swift), of the commands and the HTTP API of the CLI, and of RAG. The same function is linked across the languages. CI decides which packages to check from what each package declares.

**Not included.** Any change to the published documentation.

**Needs.** Nothing.

Accepted when:

- The same code extracts the surface of the SDK, the CLI, and RAG. It also reads an addon, `llm-llamacpp`, and an internal library, as a test. No script names a package.
- Each function of a Python, Kotlin, or Swift client is linked to the TypeScript function that does the same. A function with no link is reported, and never guessed.
- `loadModel` and OCR have every option described in the four languages.
- Types are resolved down to primitive types. Whatever cannot be resolved is counted and reported.
- The same commit always gives the same output, and the output is not committed.
- A change to a parameter, type, default, or description changes the output. A change inside a function body does not.

### PR 3. Generated API reference

**Scope.** The generated API reference of the SDK and of RAG, generated parameter tables, and a check that new public symbols have a description. The reference has two forms, one for each reader:

- **For people:** an index, and one page for each function or object. In the SDK, a selector changes the language: TypeScript, Python, Kotlin, or Swift.
- **For agents:** one Markdown file for each function and language, called a **card**. A card is complete: the agent does not need the source code or another card, except for a type that many functions share, or a part that was split because the card was too long. For example, `loadModel` has one card for the configuration of each type of model.

The README of the npm package of the SDK links to the `llms.txt` of its version, so that an agent inside a project finds the reference.

**Not included.** The references of the CLI and of the HTTP API, which are PRs 3b and 3c. Examples: they stay in the use-case pages, as code that runs. The versions already published, which keep their single page.

**Needs.** PR 2.

Accepted when:

- Every public function and object of the SDK and of RAG has its page, and its card in each language that offers it.
- The index lists every function, with the languages that have it.
- No SDK page contains a parameter table written by hand.
- A new public symbol with no description is reported.
- An agent completes the same set of API tasks with fewer tokens than with today's reference, and with no loss of correctness.
- The links to today's API pages still work.
- If the reference of a version cannot be generated, that version is not published until a person fixes the cause. A missing description does not stop it.
- The website build stays within its memory limit. This PR adds many pages, so measure the build before merging it ahead of #6223.

### PR 3b. Generated CLI reference

**Scope.** Two parts, in this order:

1. One documentation collection for each published product package. The documentation of `@qvac/sdk-tools`, which is at `/cli` today, moves to `/sdk-tools`. `/cli` becomes a short page about `@qvac/cli`, which only forwards commands to `@qvac/sdk-tools`. `llms.txt` gains a map from each command, endpoint, and package version to the collection that documents it.
2. Generated reference of the commands of the CLI: arguments, options, defaults, and allowed values. It has an index, and one page for each top-level command, with its subcommands inside.

The older versions of the CLI documentation are removed, not moved. Their addresses redirect to the current version of `sdk-tools`.

**Not included.** Changes to the behavior of the CLI. The prose that explains how to use a command.

**Needs.** PR 3.

Accepted when:

- `@qvac/sdk-tools` and `@qvac/cli` each have a collection, with the name and the version of the package.
- An agent that starts from `llms.txt` with a command finds the page that documents it.
- Every public command and option of the CLI is in the generated reference, in HTML and in Markdown.
- No CLI page contains a table of commands or options written by hand.
- A new command or option with no description is reported.
- The links to today's CLI documentation lead to the new place. `/cli` itself cannot redirect, so its page links to `sdk-tools`.

### PR 3c. Generated HTTP API reference

**Scope.** Generated reference of the endpoints of the HTTP server, for the QVAC API and for the OpenAI-compatible API. It has an index, one page for each group of endpoints, and one Markdown file for each endpoint.

**Not included.** Changes to the behavior of the server. The guides on how to run, configure, and integrate it.

**Needs.** PR 3b.

Accepted when:

- Every public endpoint of both APIs is in the generated reference, in HTML and in Markdown, with its request, its response, and its errors.
- No page describes the fields of an endpoint by hand.
- Endpoints and fields with no description, and endpoints with no response format, are counted and reported.
- The links to today's HTTP server page still work.
- The website build stays within its memory limit.

### PR 4. Bindings and reviews

**Scope.** Bindings to the public surface and to examples, review records, the command that lists what a change affects, and the coverage check. The Markdown of a use case ends with links to the cards of the functions that it uses. All of it is shown on a sample of SDK pages.

**Not included.** Binding every page.

**Needs.** PR 2.

Accepted when:

- A change to one parameter of `translate()` lists only the sections bound to it.
- The check reports a section until its review is recorded, and then passes. A `no-change` with no reason is rejected.
- A binding to a symbol that does not exist is reported.
- A public symbol with no use case and no reference-only mark is reported.
- An agent that reads a use case reaches the card of each of its functions in one step.
- Two pull requests that change different sections merge without conflict.

### PR 5. SDK and CLI adoption

**Scope.** Bindings and review records for every SDK and CLI page. Large and mechanical. Long sections are split so that each one covers a single topic.

**Not included.** New content.

**Needs.** PRs 3c and 4.

Accepted when:

- Every section of prose in the SDK and CLI documentation is bound, or declares that it describes no code.
- The checks report no pending review on `main`.
- Every page keeps its address.

### PR 6. Skills and pilot addon

**Scope.** `qv-docs-update` and `qv-docs-scaffold`, the documentation of `llm-llamacpp`, and a trial build of the documentation as an agent skill.

**Not included.** Other addons. Publishing the trial build.

**Needs.** PRs 1, 3, and 4.

Accepted when:

- `qv-docs-update` takes a real SDK change from code to passing checks, and edits only the affected sections.
- `qv-docs-scaffold` creates the documentation of `llm-llamacpp`. Facts it cannot confirm stay as visible placeholders until a person resolves them.
- The team that owns `llm-llamacpp` approves the result.
- Adding `llm-llamacpp` needs no package-specific code in the skills, scripts, or workflows.
- The trial build produces a valid skill for the SDK and for `llm-llamacpp`.

### PR 7. Blocking checks

**Scope.** Replay over past pull requests, bindings to source folders, and the change from advisory to blocking on pull requests. Ownership check and report of unnecessary reviews.

**Not included.** Checks at release and deploy.

**Needs.** PRs 5 and 6.

Accepted when:

- The replay covers about 100 past SDK pull requests. Its results are in the pull request, with the limits of unnecessary reviews that the reviewers accept.
- A pull request that leaves an affected section without review cannot merge, for the SDK, the CLI, and `llm-llamacpp`.
- The same checks run on pull requests into release branches, so a correction made there is also reviewed.
- A pull request that changes nothing documented passes with no action from the developer.
- CI lists every `no-change` with its reason, and highlights the breaking changes among them.
- A documented package with no owning pod is reported as an error.
- A collection rule that current pages do not meet stays as a warning until phase 2.
- The contributor guide explains what to do when a check fails.

### PR 8. Related sections

**Scope.** A shared list of topics, topic labels on the SDK sections, and reviews of related sections.

**Not included.** Blocking a pull request because of another package's documentation.

**Needs.** PRs 1 and 5.

Accepted when:

- Rewriting a section asks for a review of the sections directly related to it, and stops there.
- A related section in another package is reported and does not block.
- A label outside the shared list is reported.
- The check starts as advisory, and blocks after the same measurement as in PR 7.

### PR 9. Release and deploy

**Scope.** The same checks on the release commit, and a check that every published version is reachable.

**Not included.** Checking versions that are already published against the contract.

**Needs.** PR 7 and #6223.

Accepted when:

- A release commit with a pending review does not produce a documentation version. The npm release is not affected.
- Each new version records the version of the contract it was checked against.
- A deploy fails if a published version is unreachable or a link between versions is broken.

### PR 10. One review to publish

**Scope.** A preview of the whole website for each version pull request, automatic checks of that preview, a checklist for the reviewers and their agents, and automatic publication after the merge.

**Not included.** Reviewing the content again. Merging the version pull request automatically. Changes to the release of the packages. Website changes that come with no new version: their promotion stays manual.

**Needs.** PR 9.

Accepted when:

- Each version pull request has a link to a working preview of the website as it will be after the merge. Reviewers do not start any workflow to get it.
- The automatic checks run on the preview, and their result is in the pull request: every page of every version answers, links and redirects work, and the new version is the current one.
- The pull request names the versions it adds or updates, and lists the other website changes that will be published with it. A script writes this text.
- An agent can follow the checklist on the preview and report what it finds.
- The merge publishes the version with no other human action, and only after npm serves the package.
- If the website to publish differs from the preview that was approved, nothing is published and the reviewers are told.
- A published version can be reverted with a pull request that goes through the same review.
- The manual promotion still works, for emergencies.

### Phase 2. Existing content

Some rules ask for more than today's pages have. For example, a page can lack a section that its type now needs. These pages are updated in pull requests of their own:

- They contain only content, with one pull request for each package.
- They start after PR 9, and do not depend on PR 10.
- The documentation owner decides which ones exist and what each one changes.
- When the pages of a rule are updated, the rule starts to block.

The factory works and can be presented before this phase.

### When the project is complete

- A real SDK change goes through the whole lifecycle, from branch to production. No person writes documentation by hand, and people act twice: they review the content in the pull request that changes the code, and confirm that the website works in the version pull request.
- A second addon joins the factory with no change to its scripts, skills, or workflows.

### Later, in Q1 2027

These items need no redesign:

- Checks for writing style and terminology.
- Generated tables of supported models.
- Upgrade pages that cover several versions at once.
- A complete `llms.txt` for each version of a platform package.

A pull request that changes a decision in this document updates the document too.

## Why generate an API reference

An agent can already read the source code of an installed package, and the source code is always right. This section explains why the factory generates an API reference anyway.

**The reference saves about 10% of the cost of the whole session in which an agent builds a feature with the QVAC SDK.** This is an estimate. It is the reason to build the reference, and it sets how much effort the reference deserves.

### Where the saving comes from

To use a function, an agent needs its parameters down to primitive types, its limits and defaults, what it returns, and its errors. In an installed package, these facts are spread over type declarations, validation schemas, and error classes, sometimes in more than one package. The reference puts them in one place, as a declaration in the language of the developer, with no implementation.

We measured both paths for three functions. The reference entries were written by hand, with the same facts:

| Function | Reading the installed package | Reading a reference entry | Ratio |
| --- | --- | --- | --- |
| `transcribe` (SDK) | 6,578 tokens | 1,073 tokens | 6.1 |
| `textToSpeech` (SDK) | 9,930 tokens | 1,854 tokens | 5.4 |
| `rag.search` (RAG) | 2,352 tokens | 399 tokens | 5.9 |

The package column counts only the reads that held the answer. Searching for them costs more.

### What it means for a whole session

The reference is a small part of a session, so a ratio of 5 does not make a session 5 times cheaper. We simulated a session in which an agent builds a transcription app with the SDK, from the home page of the documentation to working code:

| Session | Saving in cost |
| --- | --- |
| Short, 90 model calls | 14% |
| Typical, 180 model calls | 11% |
| Long, 350 model calls | 8% |

The saving is larger than the size of the reference suggests, for two reasons:

- **What an agent reads stays in its context.** Every later model call processes it again.
- **The agent makes fewer calls.** One read replaces several searches, and each call processes the whole conversation again.

A developer who pays by token pays less. A developer with a subscription does more work before reaching the usage limit. The saving repeats in every session that needs the reference.

### What it requires from the reference

- **One address for each function or object.** The current API page of the SDK has about 26,000 tokens. An agent that reads all of it to learn one function loses the saving.
- **Complete entries.** If a fact is missing, the agent goes back to the source code.
- **Shared types described once.** A type that many functions use has its own entry, and the functions link to it. Any other type is described inside the entry of the function.

### Limits of the estimate

- The token counts come from a public tokenizer, with one attempt for each function. Other tokenizers and agents give other totals.
- The session is a simulation. Its size comes from 73 real coding sessions in this repository, and its prices from the public price list of one model. The number of reads, and the size of most reference entries, are assumptions. Other assumptions gave savings from 7% to 17%.
- It assumes that the agent reads the full definition of each function in both cases. An agent that copies an example and corrects it from compiler errors spends its tokens differently.

PR 3 tests the reference with agents, against the reference that exists today. It does not repeat the comparison with the source code.

### Next: the cost of reading the prose

In the same simulation, the agent reads 12 pages of prose before it writes code, about 43,000 tokens. That is more than the source code it reads, and about 8 times the reference entries.

A future project will reduce the tokens that an agent spends to navigate the website and read its prose. It is out of scope for this QIP.
