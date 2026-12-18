## MODIFIED Requirements

### Requirement: The navbar offers a menu leading to the agent-facing surface

The site SHALL offer, from the top navbar on every documentation page, a menu gathering the means by which a reader points an AI agent at this documentation. The menu MUST be reachable without knowing any URL.

The menu SHALL hold, in this order:

- the site's resolver index,
- the site's full corpus,
- the page explaining how an agent picks the documentation matching a release.

#### Scenario: The menu is on every page

- **WHEN** any documentation page is rendered
- **THEN** its navbar carries the menu, with the same entries in the same order

#### Scenario: The menu gathers the three entry points

- **WHEN** the menu is opened
- **THEN** it offers the resolver index, the full corpus, and the page on using the documentation with agents

#### Scenario: The menu offers no MCP server

- **WHEN** the menu is opened
- **THEN** no entry names or copies an MCP server address

### Requirement: The menu is gated in the two places it can be seen

The menu's entries do not reach the built site: they are rendered into a popover that mounts when a reader opens it, so a built page carries the menu's trigger and nothing more. The menu SHALL therefore be gated in two places, each holding what it can see, and MUST NOT be left ungated on the grounds that neither can hold all of it.

Its entries SHALL be declared as data in one module, and their shape MUST be asserted against that declaration: the entries present, their order, every entry carrying a URL, and the page entry carrying the same constant every agent artifact cites.

Its presence SHALL be asserted against the built pages, alongside the navbar's other assertions and in the same place, so one gate covers the navbar rather than two disagreeing about what it holds. That check MUST verify that every rendering of the navbar on every page it samples offers the menu, and that each trigger is a control that opens rather than a link that navigates.

Whether each entry's URL resolves is already held by the check that resolves every URL the site publishes, since the menu names only addresses that check already covers.

#### Scenario: A menu that lost an entry fails

- **WHEN** the declared entries differ from the entries the menu requires, in content or in order
- **THEN** the assertion on the declaration fails

#### Scenario: An entry without a URL fails

- **WHEN** an entry is declared without a URL
- **THEN** the assertion fails, because every entry the menu offers is a place to go

#### Scenario: A page entry drifting from the artifacts fails

- **WHEN** the page entry names an address other than the constant the agent artifacts cite
- **THEN** the assertion fails

#### Scenario: A build without the menu fails

- **WHEN** a built page offers no trigger for the menu
- **THEN** the check fails and names the page

#### Scenario: A trigger turned into a link fails

- **WHEN** any rendering of the trigger on a built page is a link rather than a control
- **THEN** the check fails and says what it became

## REMOVED Requirements

### Requirement: The MCP address is given as something to paste, not to open

**Reason**: The site no longer offers an MCP server. The one it advertised was hosted by Inkeep, whose contract is not renewed, and it could not scope answers to a documentation line.

**Migration**: Agents use the resolver index at `/llms.txt`, the corpora, and the Markdown twin of every page, all reachable from the For AI menu and explained on *Docs for AI agents*. Readers who configured the Inkeep endpoint remove it from their agent's configuration.
