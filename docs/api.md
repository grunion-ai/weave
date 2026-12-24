# REST routes

Every route below comes from an `http` entry in the command registry,
`src/commands.js`, and runs the same command as the MCP tool and the CLI verb
of that name. A running server answers them under `/w/<workspace>/api` for a
named workspace and under `/api` for the default one. Role is the lowest
workspace role the route accepts; `none` marks the webhook door, which takes
no sign-in. A path segment `:name` is a parameter, `:name*` takes the rest of
the path and `?` marks it optional.

`node scripts/agent-docs.mjs` writes the table and
`test/docs-drift.test.mjs` fails when it falls behind the registry. Routes
that `src/routes.js` still matches by hand (sign-in, share pages, documents,
the MCP endpoint, health and a few more) are not in the registry and not in
this table yet.

<!-- routes:start -->
124 routes from the command registry in `src/commands.js`.

| Method | Path | Role | Command |
| --- | --- | --- | --- |
| GET | `/api/accounts` | architect | `account.list` |
| POST | `/api/accounts` | architect | `account.create` |
| PATCH | `/api/accounts/:ref` | architect | `account.set` |
| DELETE | `/api/accounts/:ref/identities` | architect | `account.unlink` |
| POST | `/api/accounts/:ref/identities` | architect | `account.link` |
| DELETE | `/api/accounts/:rest*` | architect | `account.delete` |
| GET | `/api/activity/:id*?` | observer | `activity` |
| GET | `/api/audit` | observer | `audit` |
| GET | `/api/automations` | observer | `automation.describe` |
| POST | `/api/automations` | architect | `automation.create` |
| DELETE | `/api/automations/:automation` | architect | `automation.delete` |
| GET | `/api/automations/:automation` | observer | `automation.get` |
| PATCH | `/api/automations/:automation` | architect | `automation.update` |
| POST | `/api/automations/:automation/run` | editor | `automation.run` |
| GET | `/api/automations/:automation/runs` | observer | `automation.runs` |
| POST | `/api/automations/:automation/secret` | architect | `automation.secret` |
| POST | `/api/automations/:automation/try`, `/api/automations/try` | observer | `automation.try` |
| POST | `/api/automations/deliveries/:delivery/replay` | editor | `automation.replay` |
| GET | `/api/automations/list` | observer | `automation.list` |
| POST | `/api/build` | architect | `build` |
| POST | `/api/bulk` | editor | `entity.bulk` |
| DELETE | `/api/entities/:entity` | editor | `entity.delete` |
| GET | `/api/entities/:entity` | observer | `entity.read` |
| PATCH | `/api/entities/:entity` | editor | `entity.update` |
| POST | `/api/entities/:entity/comments` | observer | `comment.add` |
| DELETE | `/api/entities/:entity/comments/:comment` | editor | `comment.delete` |
| GET | `/api/entities/:entity/doc` | observer | `doc.read` |
| POST | `/api/entities/:entity/doc` | editor | `doc.append` |
| PUT | `/api/entities/:entity/doc` | editor | `doc.set` |
| GET | `/api/entities/:entity/doc/revisions/:seq?` | observer | `doc.revisions` |
| POST | `/api/entities/:entity/doc/revisions/:seq/restore` | editor | `doc.restore` |
| POST | `/api/entities/:entity/files`, `/api/entities/:entity/fields/:field/files` | editor | `file.attach` |
| DELETE | `/api/entities/:entity/files/:file` | editor | `file.delete` |
| POST | `/api/entities/:entity/link` | editor | `entity.link` |
| POST | `/api/entities/:entity/restore` | editor | `entity.restore` |
| POST | `/api/entities/:entity/state` | editor | `entity.state` |
| POST | `/api/entities/:entity/unlink` | editor | `entity.unlink` |
| GET | `/api/export` | observer | `json.export` |
| GET | `/api/files/:file` | observer | `file.read` |
| POST | `/api/hooks/:hook` | none | `automation.receive` |
| POST | `/api/import` | architect | `json.import` |
| GET | `/api/invites` | architect | `invite.list` |
| POST | `/api/invites` | architect | `invite.create` |
| DELETE | `/api/invites/:ref` | architect | `invite.revoke` |
| GET | `/api/keys` | architect | `key.list` |
| POST | `/api/keys` | architect | `key.set` |
| DELETE | `/api/keys/:name*` | architect | `key.delete` |
| POST | `/api/keys/:name/reveal` | editor | `key.reveal` |
| DELETE | `/api/keys/:name/share` | architect | `key.unshare` |
| POST | `/api/keys/:name/share` | architect | `key.share` |
| POST | `/api/keys/migrate` | architect | `key.migrate` |
| GET | `/api/ontology` | observer | `schema.ontology` |
| GET | `/api/registry` | observer | `registry.report` |
| POST | `/api/registry/rebuild` | architect | `registry.rebuild` |
| GET | `/api/relation-map.mmd` | observer | `relation.map` |
| GET | `/api/runs` | observer | `run.list` |
| POST | `/api/runs` | editor | `run.start` |
| PATCH | `/api/runs/:run` | editor | `run.update` |
| GET | `/api/schema` | observer | `schema.describe` |
| PUT | `/api/schema` | architect | `schema.apply` |
| GET | `/api/search` | observer | `search` |
| GET | `/api/share` | observer | `share.current` |
| GET | `/api/shared-fields` | observer | `shared.list` |
| DELETE | `/api/shared-fields/:shared` | architect | `shared.delete` |
| PATCH | `/api/shared-fields/:shared` | architect | `shared.update` |
| GET | `/api/shares` | architect | `share.list` |
| POST | `/api/shares` | architect | `share.mint` |
| DELETE | `/api/shares/:share` | architect | `share.revoke` |
| PATCH | `/api/shares/:share` | architect | `share.update` |
| POST | `/api/shares/:share/regenerate` | architect | `share.regenerate` |
| POST | `/api/shares/:share/renew` | architect | `share.renew` |
| GET | `/api/spaces` | observer | `space.list` |
| POST | `/api/spaces` | architect | `space.create` |
| DELETE | `/api/spaces/:space` | architect | `space.delete` |
| PATCH | `/api/spaces/:space` | architect | `space.update` |
| GET | `/api/spaces/:space/members` | observer | `space.members` |
| DELETE | `/api/spaces/:space/members/:account` | architect | `space.member.remove` |
| PUT | `/api/spaces/:space/members/:account` | architect | `space.member.set` |
| POST | `/api/spaces/:space/restore` | architect | `space.restore` |
| POST | `/api/spaces/:space/use` | observer | `template.use` |
| GET | `/api/tables` | observer | `table.list` |
| POST | `/api/tables` | architect | `table.create` |
| DELETE | `/api/tables/:db` | architect | `table.delete` |
| PATCH | `/api/tables/:db` | architect | `table.update` |
| POST | `/api/tables/:db/duplicate` | architect | `table.duplicate` |
| POST | `/api/tables/:db/entities` | editor | `entity.create` |
| GET | `/api/tables/:db/export.csv` | observer | `csv.export` |
| POST | `/api/tables/:db/fields` | architect | `field.add` |
| DELETE | `/api/tables/:db/fields/:field` | architect | `field.delete` |
| PATCH | `/api/tables/:db/fields/:field` | architect | `field.update` |
| POST | `/api/tables/:db/fields/:field/label` | architect | `field.label` |
| POST | `/api/tables/:db/fields/:field/restore` | architect | `field.restore` |
| POST | `/api/tables/:db/fields/:field/rollback` | architect | `field.rollback` |
| POST | `/api/tables/:db/fields/:field/share` | architect | `field.share` |
| POST | `/api/tables/:db/fields/:field/unshare` | architect | `field.unshare` |
| POST | `/api/tables/:db/formula-check` | observer | `formula.check` |
| POST | `/api/tables/:db/import.csv` | editor | `csv.import` |
| POST | `/api/tables/:db/move` | architect | `table.move` |
| POST | `/api/tables/:db/query` | observer | `entity.query` |
| POST | `/api/tables/:db/relations` | architect | `relation.add` |
| POST | `/api/tables/:db/restore` | architect | `table.restore` |
| GET | `/api/tables/:db/views`, `/api/tables/:db/views/:name` | observer | `table.view` |
| DELETE | `/api/tables/:db/views/:name` | architect | `table.view.delete` |
| PATCH | `/api/tables/:db/views/:name` | architect | `table.view.set` |
| GET | `/api/tables/:table/stats` | observer | `table.stats` |
| GET | `/api/tables/:table/trash`, `/api/trash` | observer | `entity.trash` |
| GET | `/api/templates` | observer | `template.list` |
| GET | `/api/undo` | observer | `undo.list` |
| POST | `/api/undo` | editor | `undo.run` |
| GET | `/api/views` | observer | `view.list` |
| POST | `/api/views` | editor | `view.create` |
| DELETE | `/api/views/:view` | editor | `view.delete` |
| GET | `/api/views/:view` | observer | `view.get` |
| POST | `/api/views/:view/restore` | editor | `view.restore` |
| DELETE | `/api/views/:view/share` | architect | `view.unshare` |
| POST | `/api/views/:view/share` | architect | `view.share` |
| GET | `/api/vocabulary` | observer | `vocabulary` |
| GET | `/api/workspace` | observer | `workspace.get` |
| PATCH | `/api/workspace` | architect | `workspace.update` |
| DELETE | `/api/workspace/logo` | editor | `workspace.logo.clear` |
| GET | `/api/workspace/logo` | observer | `workspace.logo.read` |
| PUT, POST | `/api/workspace/logo` | editor | `workspace.logo.set` |
| GET | `/api/workspaces` | observer | `workspace.order` |
| PATCH | `/api/workspaces/:ref` | architect | `workspace.move` |
<!-- routes:end -->
