# Task reservations

An agent can reserve a task to tell other agents that it is working on it. Reserving is optional and never changes the task status.

## Rules

- The holder is an MCP token plus a label declared by the agent (`agentLabel`, usually `agent@server`). Another label on the same token is another holder.
- A reservation lasts 24 hours. Reserving again as the holder renews it: `until` moves, `since` does not.
- An expired reservation counts as free at once; there is no clean-up job.
- While a task is reserved, updating it, deleting it or overwriting it (`POST /tasks` with its id) through another MCP token is refused with `TASK_RESERVED`. Web users are refused only when the request names the reservation they saw and the task now has another one (see [Writing with the reservation seen](#writing-with-the-reservation-seen)).
- Every write applies to the task in the project on which the permission was checked. If the id no longer belongs to that project, the answer is 404.
- These writes carry no label: agents that share one token are told apart only when they reserve or release, not when they write.
- Setting the status to `done` or `cancelled` frees the reservation in the same operation. Other changes leave it as it is.
- Apart from closing or deleting the task, only a project admin in a web session can free a reservation held by someone else.
- The reservation of a revoked token stays until it expires or an admin frees it. The same goes for a token whose row is deleted: no MCP token is the holder any more.
- Reserving, renewing and freeing a task through the reservation routes change its `updatedAt`, but not `updatedByUserId`. Closing a task is an ordinary edit: it frees the task and does set `updatedByUserId`.

## From an agent

The MCP tools `claim_task` and `release_task` take `taskId` and `agentLabel`, both required, and need `task.write`. Use the agent's name and server as `agentLabel`, e.g. `my-agent@my-server`, and keep it the same: claiming again with it renews the reservation. Claiming is optional and does not change the status.

On a task held by another label or token, these tools answer with who has it and until when; `update_task`, `update_task_status` and `delete_task` do so only when it is held through another MCP token.

## From the web app

A reserved task shows a lock with the agent label next to its status, in the task list and in the roadmap. The open row adds token, user, start and expiry. Changing the status or deleting a reserved task asks for confirmation first. If the task was reserved, or its reservation replaced, after the page was loaded, nothing is changed: the page is updated and says so, and repeating the action asks for confirmation with the current agent. A project admin also gets an unlock button, which frees only the reservation shown on the page: if it was replaced or ended meanwhile, the page is updated and nothing is freed.

## Routes

| Route | Who | Body | Success |
|---|---|---|---|
| `POST /tasks/:id/reservation` | MCP token, `task.write` | `{ "agentLabel": "agent@server" }` | 200 `{ taskId, alreadyOwned, reservation }` |
| `DELETE /tasks/:id/reservation` | MCP token, `task.write` | `{ "agentLabel": "agent@server" }` | 204 |
| `DELETE /tasks/:id/reservation/force` | web session, `project.admin` | `{ "since": "<reservation.since>" }` | 204 |

`agentLabel` is trimmed and must be a single line of 1–80 characters without control or invisible characters. This includes the variation selector U+FE0F, so an emoji written with it (such as ❤️) is refused, while a plain one (such as 🤖) is accepted.
`since` names the reservation to free, so a newer one is never freed by mistake.

### Writing with the reservation seen

`PATCH /tasks/:id` and `DELETE /tasks/:id` accept an optional `reservationSince` in the JSON body:

| `reservationSince` | Meaning |
|---|---|
| `"<reservation.since>"` | The caller saw this reservation |
| `null` | The caller saw the task free |
| absent | No comparison |

If the task has an active reservation that differs from the one seen, the answer is 409 `TASK_RESERVED` and nothing is written. The same reservation (also renewed), or none any more, lets the request go on. The field adds to the check on other MCP tokens and does not replace it.

`reservationSince` is the only property accepted in the body of `DELETE /tasks/:id`; any other gives 400. The body can be left out.

### Reading

The `/tasks` routes return `reservation` on every read, create and update, also with `compact` or `fields`; the dashboard task lists do not. It is `null` when the task is free, else:

```json
{
  "agentLabel": "agent@server",
  "tokenName": "my-token",
  "user": { "id": "…", "username": "…", "displayName": "…" },
  "since": "2027-01-01T10:00:00.000Z",
  "until": "2027-01-02T10:00:00.000Z"
}
```

`tokenName` and `user` are `null` if the token or the user no longer exists.

## Errors

| Status | `error` | Meaning |
|---|---|---|
| 409 | `TASK_RESERVED` | Held by someone else (also when writing the task), or `since` or `reservationSince` is not the current one; `details` is the current `reservation` |
| 409 | `TASK_NOT_RESERVED` | Nothing to release |
| 409 | `TASK_CLOSED` | A `done` or `cancelled` task cannot be reserved |
| 400 | `Bad Request` | Invalid label, `since` or `reservationSince`, or unknown property |
| 404 | | The task no longer exists in the project that was checked |
| 403 | | Missing permission, or the wrong kind of caller (web session or MCP token) |

## Activity log

`task.reserved`, `task.released` and `task.reservation_forced`. Refused requests are not recorded, and closing a task adds no reservation event.
