# Repeating records

A table can let its records repeat. You set a repeat once on one record, and each date after that gets a record of its own, with its own due date, notes and history. Records you miss wait in one line with a count.

Repeats are off for every table until an Architect turns them on.

## Turn repeats on for a table

Open the table's **⋮** menu and choose **Repeating tasks…**. The row takes the table's own word for a record, so on an Issue table it reads **Repeating issues…**. It shows on a table that has a date field and a status with a done state.

| Setting | What it decides |
| --- | --- |
| **Due date** | The date field each new record is dated by |
| **Status** | The workflow field that says which records are open and which are finished |
| **Time of day** | When a record appears on its day, 7:00 AM unless you change it |
| **Time zone** | Whose day and whose clock count |

Turning repeats on changes that table's settings and no record. Turning them off stops every repeat on the table and keeps the records they made. If you turn them on again, the days in between are not filled in.

The first table that turns repeats on adds **Repeats** to the System group in the sidebar. It lists every repeat with its rule, its next date and its health. You read it there and change a repeat from its record.

## Repeat a record

Open the record. Under its due date is a **Repeat** line. Click it, choose the days and press **Repeat**.

| Choice | What it does |
| --- | --- |
| **Fixed dates** | Follows the calendar, whether or not you finish the last one |
| **After I finish** | Waits until the open one is finished, then counts the days, weeks, months or years from that day |
| **Every** | Once, or every so many days, weeks, months or years. Weeks take their days. Months take a day of the month, or a weekday such as the first Monday or the last Friday |
| **First date** | Where the dates start. A date in the past fills in every date since, and the panel says how many. It can go back 366 days |
| **Show it early** | How many days before its due date a record appears |
| **When I miss one** | **Stack them** keeps every missed date open. **Only the latest** keeps the newest date that has come and marks older ones canceled |

The panel lists the next five dates before you save. A date late in the month uses the last day of a shorter month, so the 31st falls on February 28.

Each new record starts with the pattern record's name, fields and documents. It leaves out the status, files, credentials, dates that fill themselves in, and links that only one record can hold, so subtasks stay with their parent. To change what new records start with, edit any record of the repeat, open its Repeat line and turn on **Use this task's notes from now on**.

**Stop repeating** ends future dates. Every record already made stays as an ordinary record.

If weave was off for a while, it fills in every missed date when it is back, up to 200 records a minute.

## Work through a pile

Open dates of one repeat fold into one line, with the newest on top and a button that says how many more there are. Click **3 more** to see the older dates below it. **Skip older** marks every open date but the newest as canceled, and the toast's **Undo** puts them back. **Fold** closes the pile.

A pile counts the records that match the view, so a filter or a search changes its number. Finished records never fold. Group headers and totals count every record, folded or not. The phone list, the Board layout and the `/t` page fold the same way.

The View pane's **Display** section has a **Repeats** setting for each view: **Newest on top**, **Oldest on top** or **Every date**, which shows each open date on its own line.

## Rules, for agents and scripts

`weave_repeats` sets, lists, updates, stops and skips. The command line has `weave repeat set <record> --rule <rule>` with `list`, `update`, `stop` and `skip` beside it, and HTTP has `POST /api/repeats`. An Architect turns a table on with `weave_update_table` and `repeats`. Setting a repeat takes an Editor of the table's space.

A rule is a part of RRULE:

| You want | Rule |
| --- | --- |
| Mondays and Thursdays | `FREQ=WEEKLY;BYDAY=MO,TH` |
| Every 2 weeks on Friday | `FREQ=WEEKLY;INTERVAL=2;BYDAY=FR` |
| The first Monday of the month | `FREQ=MONTHLY;BYDAY=1MO` |
| The 31st, or the last day of a shorter month | `FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1` |
| Once, a set number of days early | `FREQ=DAILY;COUNT=1` with `lead` |
| Until the end of 2027 | `FREQ=DAILY;UNTIL=20271231` |

weave refuses a part it does not support and names it. `anchor` is `date` or `done`, and `missed` is `stack` or `latest`.

`weave_query` answers every record. Send `piles: "newest"` to get one row for each repeat: `total` then counts lines and `rowTotal` counts records.

## When a repeat stops working

A repeat that cannot make its next date shows **Failed** in `System/Repeats` with the reason, and its Repeat line turns red. The usual reasons are a deleted date or status field, or a field that became required and has no value in the pattern. Fix the cause and the missing dates are filled in on the next minute. Other repeats go on in the meantime.
