# weave documentation

[weave](https://github.com/grunion-ai/weave) is a portable work system you own,
developed in the open. Connected records, documents and automations share one
model, with a browser interface and native MCP, REST and CLI access for the
agent you already use. Start at the [project README](https://github.com/grunion-ai/weave#readme)
for setup, the feature comparison matrix, deployment choices and limits.
The [product principles](https://github.com/grunion-ai/weave/blob/main/PRODUCT.md)
explain its design and continuous-improvement commitment.

## In this directory

| Document | What it covers |
| --- | --- |
| [Ontology & glossary](ONTOLOGY.md) | The one core kind — workspaces, spaces, tables and rows are all entities — how the levels nest, and the glossary; plus why an entity type is not a field type |
| [Architecture map](architecture/) | Interactive map of the runtime: adapters, request core, engine, stores, renderers, agent surfaces; every node links to its code at a pinned commit |
| [Feature parity matrix](PARITY.md) | Historical feature checklist and its arithmetic score; not a current compatibility or quality rating |
| [weave vs Airtable](comparison/airtable.md) | Concept mapping, field types, what wins where, how to migrate |
| [weave vs Fibery](comparison/fibery.md) | Dated capability comparison, operating tradeoffs and migration checks |
| [Open-source alternatives compared](comparison/alternatives.md) | weave against NocoDB, Baserow, Grist, and Teable |
| [Screenshots](screenshots/) | Table, board, phone, entity documents, docked entity, relation map, search. Regenerate with `node scripts/screenshots.mjs` |
| [REST routes](api.md) | Every route in the command registry with its method, path, role and command, generated from `src/commands.js` |
| [Persistence](persistence.md) | How a write reaches the `.db`, and its tables and columns |
| [Read model](architecture/read-model.md) | What the engine keeps in memory to answer a read, what each cache key holds and what drops it |
| [The grid](grid.md) | Which function owns each visible grid behaviour, which pure core holds its logic, and where a change goes |
| [Region index](regions.md) | `public/app.js` and `src/engine.js` cut into regions of at most 200 lines, with each grid behaviour placed by line at the commit the architecture map pins |

## Elsewhere in the repo

| Document | What it covers |
| --- | --- |
| [AGENTS.md](https://github.com/grunion-ai/weave/blob/main/AGENTS.md) | Agent-facing map: repo layout, the 68 MCP tools, entity-ref forms, rules for changing the repo |
| [CONTRIBUTING.md](https://github.com/grunion-ai/weave/blob/main/CONTRIBUTING.md) | Setup, the zero-dependency and no-build-step rules, PR expectations |
| [SECURITY.md](https://github.com/grunion-ai/weave/blob/main/SECURITY.md) | Threat model, what is in scope, private reporting |
| [llms.txt](https://github.com/grunion-ai/weave/blob/main/llms.txt) | Machine-readable index of this documentation |

## The live docs

Every running instance provisions a self-documenting **weave** docs workspace at
`/w/weave/`: a Handbook, a Wiki and the Showcase examples. It is queryable
through the same REST API as any other workspace, so the tool documents itself
in its own data model. weave's own roadmap, issue tracker and the Quality space
mirroring the test suite live only in the weave docs workspace on weave cloud,
https://weave.grunion.ai/w/weave.
