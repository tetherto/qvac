## MODIFIED Requirements

### Requirement: The navbar offers a menu leading to the agent-facing surface

The site SHALL offer, from the top navbar on every documentation page, a menu gathering the means by which a reader points an AI agent at this documentation. The menu MUST be reachable without knowing any URL, and MUST sit beside the AI assistant, which answers questions here where the menu hands the documentation elsewhere.

The menu SHALL hold, in this order:

- the address of the MCP server,
- the site's resolver index,
- the page explaining how an agent picks the documentation matching a release.

#### Scenario: The menu is on every page

- **WHEN** any documentation page is rendered
- **THEN** its navbar carries the menu, with the same entries in the same order

#### Scenario: The menu gathers the three entry points

- **WHEN** the menu is opened
- **THEN** it offers the MCP server, the resolver index, and the page on using the documentation with agents

### Requirement: The menu offers the site-wide artifacts, not one per line

The menu SHALL name the resolver index published at the site root, and MUST NOT name a collection's or a documentation line's own artifacts. The root index resolves downward to every collection's and line's corpus, so one entry point is offered rather than a list that lengthens with every line published.

The menu MUST NOT vary with the reader's position. A reader inside a past documentation line is offered the same entries as any other, because choosing a line for an agent is what the protocol page and the resolver index exist to do properly.

#### Scenario: The root index is what is offered

- **WHEN** the menu is opened anywhere on the site
- **THEN** its artifact entry addresses the site root's resolver index, and no corpus

#### Scenario: The menu does not follow the reader's line

- **WHEN** the menu is opened on a page of a past documentation line
- **THEN** its entries are the same as on any other page
