# The trace format

A walkthrough is one file, `trace.json`: the processes a request runs through, the stores it touches, and the events
of one concrete scenario in the order they happen. `engine/trace-model.js` is the one reading of this format: the
page, `check`, `build` and `diff` all go through it. Change this file and the model together.

## The top level

```jsonc
{
  "title": "How an order is placed",                      // the page's title; the folder is its slug
  "question": "What happens when a customer checks out?",  // what the reader asked, shown on the page
  "commit": "1a2b3c4d5",                                    // the commit the trace was read from; set by `new`
  "scenario": {"who": "A signed-in customer with one item in the cart", "input": "Clicks Place order, paying by card"},
  "processes": [...], "stores": [...], "tables": [...], "channels": [...], "events": [...]
}
```

`scenario.input` is the exact request followed. One input, one path: a branch is decided by the input, and where it
is decided by something the code cannot know ahead (the model choosing a tool), the event says so in its `note`.

## What the request runs through

| List | Item | Drawn as |
|---|---|---|
| `processes` | `{id, kind, label, runtime}`; `kind` is `browser`, `phone`, `jvm`, `node`, `microvm`, `lambda` or `python` | A glass chimney on a plinth, as tall as its deepest stack, in the order the processes first take part |
| `stores` | `{id, kind, label}`; `kind` is `postgres`, `redis` or `external` | Postgres is the floor; an outside service (a model provider, Plaid, Stripe) is a disc at the back |
| `tables` | `{id, store, columns, fks}`; `id` is the real table name, `columns` the ones the flow uses, `fks` other tables in this list | A slab on the floor with its name and columns painted on top, near the processes that use it |
| `channels` | `{id, store, kind, name}`; `kind` is `pubsub` or `queue`; `name` the real channel or key | A pipe lying on its side, floating above the chimneys and spanning the processes that use it |

Only what the flow touches. A table the flow never reads or writes is not in `tables`, however related it is.

A queue is drawn where it really lives: a job queue that is a Postgres table (`job_queue`) is a table
with `insert` and `update` events, and the Redis notification beside it is a channel with a `publish`.

## Events

Every event has `op`, and may have `note` and `ref` (`path/from/repo/root.kt:LINE`). A `note` is shown along the top of
the page in place of the sentence the page writes itself, and playback holds on the step long enough to read it: write
a note where the reader needs an explanation, and leave it off where the picture already says what happens.

| `op` | Fields | Means |
|---|---|---|
| `call` | `proc, class, method, signature, visibility, layer, ref` | A frame is pushed on `proc`'s stack. `ref` is the line the method is declared on. `layer` is `ui`, `controller`, `service`, `repository`, `tool`, `client`, `worker`, `engine` or `framework`, and sets the frame's colour. `visibility` `private` draws a thinner frame. `repeat: n` for a call made in a loop |
| `return` | `proc, value` | The top frame of `proc` is popped; `value` says in a few words what comes back |
| `send` | `from, to, kind, label` | A message from one process to another; `kind` is `http`, `sse`, `invoke`, `spawn`, `stdio` or `websocket`; `label` is the route or message (`POST /api/orders`). The next `call` on `to` is where it lands |
| `publish` / `consume` | `proc, channel, label` | A message onto or off a channel |
| `tx` | `proc, id, action, owner, store` | A transaction `begin`s, `commit`s or `rollback`s; `owner` names what opened it (`@Transactional OrderService.placeOrder`) |
| `sql` | `proc, table, kind, columns, tx, rows, repeat, ref` | A `select`, `insert`, `update` or `delete` on one table, inside transaction `tx` if it has one. `columns`: the columns an `insert` writes or an `update` sets (its SET clause, not its WHERE), each in the table's `columns`; the page names them on the label and lights those rows on the table. `repeat: n` when the same statement runs n times (a loop) |
| `external` | `proc, store, label, kind` | A call to an outside service and its answer, as one event |
| `branch` | `proc, condition, taken, notTaken` | A decision in the top frame of `proc`: `condition` as the code writes it, `taken` what this path does, `notTaken: [{label, ref}]` the other paths, drawn as faint frames beside the stack |
| `finding` | `proc, kind, text, ref` | Something the researcher saw in the code worth a second look, pinned to the top frame of `proc`; `kind` is `pass-through`, `signature`, `long-transaction`, `n-plus-one`, `deep-stack` or `other` |

## The rules `check` holds a trace to

- Every `call` has its `return` on the same process by the end, and every `return` has a frame to pop.
- Every transaction that begins ends, and a `sql` with a `tx` runs while that transaction is open.
- A `sql` event's `columns` are all in its table's `columns`; an `insert` or `update` without `columns` is a warning.
- Every id an event names (a process, a table, a channel, a store) is in its list.
- Every `ref` file exists and its line is in the file; a `call`'s method is on its line, or within 15 lines (a
  warning that prints the line it moved to), or the trace is wrong (an error).
- Every Postgres table is created by a migration (see `--migrations` in the README); a column no migration creates is
  a warning. With no migrations found, tables are not checked and `check` says so.

A walkthrough of a design that is not built yet marks what does not exist: `"proposed": true` on a `call` whose
method the code does not have (its `ref` is today's nearest code and is checked as a line only), and on a table no
migration creates yet (its columns are not checked). Everything else is held to the code as usual.

`check` run on an old trace is how a walkthrough shows its age: refs that moved are warnings, methods that are gone
are errors.

## The events are one order

The events are a single order that respects cause and effect: a message is sent before it lands, a job is published
before a worker takes it. Two processes that run at the same time are interleaved in the order that reads best. The
page plays them one at a time, and stepping back replays the trace from the start to the step before, so every
position shows the same picture however you got there.
