# Table views

A table can be read several ways. Each **view** keeps which columns show, their order and widths, frozen columns, filters and sorting. Open the button bearing the current view's name to choose another. The **first** view in the menu opens with the table, and its row says **Opens first**. A new table's first view is named **Standard**; views you add are offered **View 2**, **View 3** and so on. A table always keeps at least one view.

## The toolbar

The header has two rows. Row 1 is the breadcrumb and **Copy permalink**. Row 2 starts with the table's icon, its title and the description toggle, and ends with the controls: **Search → View → Share → Table actions (⋮) → New**. The three-dot menu is the table menu, the same one the table's sidebar row opens from its ⋮ or a right-click: **Add description…** when the table has no description, and on a phone **Add icon…** when it has no icon; **Move to space…**, **Duplicate** and **Open trash**; **New share page…**, **Forms…** and **Copy create link**; an **Export** section with **CSV**; then **Move to trash**. Rename the table by editing its title, or by double-clicking its sidebar row. **New**, named for the table's record (**New bug**), adds a record: in Table layout it adds a row to the grid, as **+ New bug** under the grid does, and in Board layout it opens the new-record tray.

| Control | What it does |
| --- | --- |
| **Search** | Narrows this table by name, public id or text. Click the visible search box or press **/** when not editing. When the header runs short of room, beside a docked record for example, the box folds to its magnifier; click the magnifier to open the box again. A box that holds a query stays open. It searches all pages, combines with filters and preserves sorting. **Escape** clears the search. **⌘K / Ctrl+K** remains workspace search. |
| **View** | Opens the View pane beside the table, and closes it again. Its badge counts the active filters, deleted records included. Closing the pane gives the table the full width. Pressed while a record is open, in a window with no room for all three, it opens the pane over the record and the table keeps its width; `Esc` in the pane closes it. **Share** does the same. |
| **New** | Adds a record to this table. On a phone the round **+** button at the foot of the screen does the same. |

## The View pane

The pane holds the view picker at the top, then five sections. One section is open at a time. Each header shows its current value, and turns blue when the view differs from the system default. A link that waits as a **New link** does not count as a difference. **Reset view** and **Clear all** sit at the foot. Every change saves into the current view at once.

| Section | What it does |
| --- | --- |
| **Filters** | Narrows records by workflow states, toggle labels and single-select or multi-select options, and holds the **Include deleted** switch. Deleted records show struck through and never count toward a total. |
| **Sort** | Up to three levels: primary, secondary and tertiary. Each level has a field, a direction worded by type, move up, move down and remove. Records that tie on every level fall back to **#**. Empty values sort last in both directions. |
| **Group** | Up to five nested levels, in Table and Board layouts. Each level has a field, an order, move up, move down and remove. **Collapse all** and **Expand all** fold every group. Empty values gather under **No value**, listed last. A record with several values in a multi-select appears under each one, and every total above that level counts it once. In Board layout the section also holds **Completed by**, and an unfiltered view shows every option of the group field, empty or not; **Hide empty groups** leaves out the groups with no records. |
| **Fields** | Shows, hides and reorders columns, with a **Group n** or **Sort n** tag on a field in use; opens the field tray to add a field. |
| **Display** | **Layout** (Table or Board layout), **Density** (Compact, Comfortable or Spacious; table records are 32, 44 or 72 pixels), the **Σ Rollups** switch, **Subtotals** (Every level, Top level, None; shown once the view has a group) and the aggregation for each column. Turning Σ Rollups on over a table with no total yet ticks **count of records** under Name, so the Σ row shows the record count at once. Group headers keep their count and breakdown with rollups on. |

A field sits in Sort or Group, never both: grouping by a sorted field takes it out of Sort, and the Sort section says so. Groups order the records first; the sort levels order the records inside each innermost group. A collapsed group keeps its header and its subtotal, so collapsing every group turns the table into a summary. Hiding a grouped field keeps its group headers. A nested group header shows the groups above it, muted, before its own field and value, and the top-level header stays pinned under the column headers while its rows scroll. With **Σ Rollups** off, each header also shows a short breakdown of the first single-select or workflow field not grouped at or above it; with rollups on, the subtotal rows carry the numbers. Collapsed groups belong to the grouping: every view of the table with the same group fields, in the same order and directions, opens with the same groups collapsed. Changing the group levels (reversing one, adding, removing or reordering them) keeps every folded group that still exists under the new levels and opens the rest, unless another view already uses that grouping, whose folds the view takes.

A subtotal row shows the group's live record count and, for each column, the aggregations picked in Display. The server computes them; an agent reads the same numbers from `weave_query` with the view, in its `groups` and `groupTotal`.

On a phone the sliders button keeps the table menu: View, Density, Fields, Filters, Group and Sort, with the same sort and group levels.

Search is temporary: it is not saved into a view or shared with other people, and leaving the table clears it.

## Board layout

The Board layout displays each record as a card. Groups can sit side by side as columns or stack vertically as a gallery. In the Display section, **Start from** offers two presets: **Columns** sets side-by-side groups with no picture, and **Gallery** stacks the groups under their cover pictures. Both keep the view's sorting, and the footer's **Manual** button turns hand ordering on. Collapse a group with its chevron: a column becomes a narrow rail with its label and count; a stacked group keeps its header. The view remembers these folds. Two grouping levels in a side-by-side layout produce columns and collapsible swimlanes. A stacked layout nests them instead: each level gets its own header and count, and the cards sit in the innermost group.

A card shows its name and the first five fields that hold a value, in the view's field order. A checkbox or toggle counts only while it is ticked. The field that groups the cards stays off them where the heading gives its exact value. It stays on the card where the heading says less: a date grouped by week or month, a date with a time, a field that holds several values, and the **Completed** group. Hide any field in the view and its cards show every field you left on, empty ones and the group field included. A link that another table added arrives hidden and does not count as hiding a field.

Density changes the padding and spacing inside cards, and Compact also shortens the card: it keeps the name and the first three of the card's fields, drawn as chips on one wrapped row. Picture size remains a separate setting. Fit, Card shape and Uneven cards each shape the card picture, so the Display section offers them only while the cards carry one. Hover or focus a card to pick it for comparison; the checkbox has its own space beside the title. Drag a card into a group to change its grouped value, then use Undo to restore it.

**Completed by** names a checkbox or toggle field. Ticked cards leave their group for **Completed · N**, folded until you open it. Each column draws its first 40 cards and ends with **Show 40 more**, which adds the next 40 in place.

A relation block uses the Board layout when the linked table's first view selects it. It shows only linked records, honors the relation's field and filter settings, and keeps New, Link existing and Unlink actions. Its collapsed groups stay local to that entity in the current browser tab. Group changes edit the linked record without leaving the entity; hand ordering remains in the full table view.

## Managing views

| You do in the view picker | What happens |
| --- | --- |
| Select a view | Opens its saved layout, filters and sorting, and closes the list. |
| Drag a view by its handle | Reorders the list; a dashed placeholder opens where it lands. Drop it first to make it open with the table, which **Open first** also does in one click. With a finger, press and hold the handle to pick it up. |
| **Alt+↑** / **Alt+↓** on a focused view | Moves it one place. |
| Hover or focus a view | Shows its **Rename**, **Duplicate**, **Open first** and **Delete** buttons. The view that is open shows them at rest, so the row reads the same without a pointer. There is no right-click menu. |
| **Rename** | Edits the name in place. **Enter** or clicking away saves; **Escape** cancels. |
| **Duplicate** | Adds a record under the view with its name focused (`Open bugs 2`). **Enter** creates the copy and opens it. Clicking away creates it only when you changed the name; otherwise, like **Escape**, it drops the row. |
| **Open first** | Moves the view to the top of the list, so it opens with the table. The view already at the top carries **Opens first** instead of the button. |
| **Delete** | Hold the button until it fills; a click on it says to hold it instead of going quiet. The toast that follows offers **Undo**, which puts the view back in its own place with its columns, filters and sorting. A table's only view keeps a disabled button, whose tooltip says why. |
| **+ Add view** | Adds a record with its name focused, offered as the next free **View N**. **Enter** creates the view from the system default that **Reset view** restores, and opens it. Clicking away creates it only when you changed the name; otherwise, like **Escape**, it drops the row. The pane stays open throughout. |
| **Reset view** | Returns the view to the system default: a Table with no grouping, every regular field in schema order with the table's default system columns, no filters, sorting, search, custom widths or frozen columns, no deleted records, no Σ rollup row, and Comfortable density. **+ Add view** starts from the same default. The view keeps its name. |
| **Clear all** | Removes filters, deleted records, search, sorting and grouping while keeping the column layout and density. |

A view's link is `#/table/<table>/view/<view id>`. An old `…/view/blank` link still opens the raw table, read-only. Choose **+ Add view** to make an editable view.

## Fields

Click a field's visibility control to show or hide its column. **Show all** and **Hide all** apply to the whole list, except that **Hide all** keeps the name field. The Fields line in the View pane reads **X of N**: X columns on screen out of the N fields and system columns the list offers. Drag the grip at a field's right edge to move it; a dashed placeholder opens where it will land and the other fields slide aside. With the grip focused, **↑ / ↓** moves it one place. System columns such as Created At use the same controls. To hide one column without opening the list, choose **Hide field** in its header's ⋮ menu or right-click menu; the list shows it again.

These changes save into the current view. Hiding a column does not delete its data. **New field** opens the same field tray as the **+** at the end of the grid's field headers. Deleted records moved to the **Include deleted** switch in Filters, and the Σ row to **Σ Rollups** in Display; each saves into the current view, so another view keeps its own. A hidden column that still has totals stays in Display's **Per column** list under **Hidden**, so you can untick them.

When another table links to this one, the field that link adds waits in the Fields list, switched off, with a **New link** tag. The saved views keep the columns they had. The tag goes once any view shows the field. A record shows the fields the opening view shows, so the link is off the record's page too until you switch it on.

In the view that opens with the table, columns that hold nothing in any of the view's records fold behind one header at the end, such as **6 empty**. Press it to bring them back in their own places, and press **Hide 6 empty** to fold them again. Your browser remembers the choice for that view, and nothing is saved into the view. Folding starts at ten records and two empty columns. The name, state fields, checkboxes and switches never fold. Neither do the fields the view sorts, filters or groups by, fields with a total in the Σ row, and fields you added or switched on in this browser in the last day. A search narrows the records and leaves the fold as it is. The Board layout, the phone list and linked tables inside a record keep every column.

## Filters

Open **Filters** in the View pane and tick options under a workflow, toggle, single-select or multi-select field. Each tick applies at once and saves into the current view; the pane stays open as results update. Untick an option to remove it. Several options in one field include any of them, and filters on different fields must all match. A multi-select record matches when it has any ticked option. A field with nothing ticked adds no restriction. The footer counts what is left as **X of N**, in the table's own word for its records (`7 of 413 bugs`): X after the filters and the search, N every record that is not deleted.

A record you change so that it stops matching keeps its row, dimmed, until you open another record. A notice says where it went, such as **#413 moved to Review and left this view**, and **Undo** puts the old value back. In Board layout the card goes at once and the notice is the same.

**Clear all** removes all filters from the view while keeping search, sorting and column layout. If the table has no workflow, toggle or select fields, the popover offers **New field**, opening the usual field tray.

## For agents

One tool, `weave_table_view`, addressed by name. `{view: "Issue"}` lists the views in order, and the first view opens with the table (a new table's first view is `Standard`); `position: 0` makes a view the default (`default: true` is the older spelling of the same move). `{view: "Issue/Open bugs", fields: ["Name", "Status"]}` defines a view, where the list is the visible columns in order and anything left out is hidden. `show`, `hide` and `move` edit one field at a time, so a wide table is never resent. `search` is the table search box's text for the view (`''` or `null` clears it); pass it to `weave_query` as `search` to read the records the grid shows. `emptyFields` on `weave_query` takes a list of fields and answers which of them are empty in every matching record. `widths` sets column widths by name (`{Name: 240}`, merged; `null` clears one) and `frozen` says how many leading fields stay frozen beside # (0, the default, freezes only #); `density` is `compact`, `comfortable` (the default) or `spacious`; `deleted: true` shows the trashed records in place, and `rollups` is `true` or `false` for the Σ row (`null` follows the table); a read carries each only when it is set. `layout` is `table` or `board`; a read carries it once someone has chosen one, and `null` clears the choice. A view takes `group` (up to five levels, each a field name or `{field, heading: "chip", order: "az", grain: "week"}`; a read leaves out the defaults), `completedBy` (a checkbox, on the Board layout), `collapsed` (group paths such as `"Japan › P1"` and `"Completed"`), shared by every view of the table with the same group levels, `hideEmpty` (`true` leaves out groups with no records) and `order` (the manual order as record #ids); `null` clears any of them. The same verb is `weave table view` on the CLI and `/api/tables/:table/views/:view` over REST, and every view is a record in **System/Views**, where editing `Fields`, `Filter`, `Sort` or `Search` runs the same checks.