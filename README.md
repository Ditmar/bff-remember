# bff-remember

API of **Recuerda**: people save what they want to remember in their own words, and find it later by asking. It returns the original words, never a generated answer.

Fastify, Prisma 7, and Postgres 17 with pgvector.

## Run it

You need Node 24 and Docker.

```bash
npm install
cp .env.example .env     # then set CODE_SECRET: openssl rand -hex 32
npm run db:up            # starts Postgres in Docker
npm run db:deploy        # creates the tables
npm run dev              # http://localhost:3333
```

Interactive documentation: <http://localhost:3333/docs>. In development, login codes are printed in the terminal.

| Command | What it does |
| --- | --- |
| `npm test` | Runs the tests on an embedded Postgres; Docker is not needed |
| `npm run typecheck` | Checks the types |
| `npx tsx tests/local-api.ts` | Starts the API with suggestions and households on and an embedded Postgres, to try the app without Docker or keys. Everything is lost on closing it |
| `npm run db:migrate -- --name change` | Creates a migration after editing `prisma/schema.prisma` |
| `npm run db:studio` | Browses the data |
| `npm run flags` | Lists the feature flags, or changes one |
| `npm run db:down` | Stops the database and keeps the data |

To run the tests on Docker, set `TEST_DATABASE_URL` to a separate database that can be filled with test data.

## Routes

| Route | Purpose |
| --- | --- |
| `POST /v1/auth/codes` | Email a login code |
| `POST /v1/auth/sessions` | Sign in with the code |
| `POST /v1/auth/sessions/without-code` | Sign in with just the email, while the `emailVerification` flag is off |
| `POST /v1/auth/sessions/refresh` | Renew the tokens |
| `DELETE /v1/auth/sessions/current` | Sign out |
| `GET /v1/flags` | Which features are on, for the app |
| `GET`, `DELETE /v1/me` | See or delete the account |
| `POST /v1/memories/:id/facts/:factId/confirm` · `/reject` | Say whether something read in a memory is right |
| `PUT/DELETE /v1/memories/:id/documents/:fileId` | Add or remove a PDF or an audio |
| `GET /v1/memories/:id/files/:fileId/text` | What is written or said in a photo or a document |
| `POST /v1/memories/:id/files/:fileId/read` | Read it again, if it could not be read |
| `GET /v1/loans` | What is lent and borrowed, and what has to be asked |
| `GET/POST /v1/aliases`, `DELETE /v1/aliases/:id` | Other names that a person uses for someone or something |
| `GET`, `POST /v1/spaces` | The spaces of the person: the personal one, households and organizations. Create a household or an organization |
| `GET`, `PATCH /v1/spaces/:id` | Who is in it, and change its name |
| `PATCH`, `DELETE /v1/spaces/:id/members/:userId` | Change what someone can do or what they are called; take them out, or leave |
| `POST /v1/spaces/:id/invitations`, `DELETE …/:invitationId` | Invite an email, or change your mind |
| `GET /v1/invitations`, `POST /v1/invitations/:id/accept` and `/decline` | The invitations that the person got |
| `POST /v1/memories/:id/move` | To another space, or for other people |
| `POST /v1/memories/:id/facts` | Something that a person knows of a thing, such as when it was bought |
| `GET`, `PATCH /v1/spaces/:id/company` | How a company works: settings, permissions and departments |
| `GET`, `POST`, `DELETE /v1/chat/messages` | Talk with the assistant. See [Channels](#channels) |
| `/v1/spaces/:id/customers/:customerId/simulator` | Try a conversation with a customer. Only for tests |
| `/v1/actions`, `/:id/confirm`, `/:id/cancel` | What an AI asked to write. See [Tools and MCP](#tools-and-mcp) |
| `/v1/spaces/:id/departments`, `/products`, `/customers`, `/customers/:id/messages`, `/deals` | What it has. See [Companies](#companies) |
| `GET /v1/spaces/:id/follow-ups`, `/report` | What needs attention, and what was sold |
| `GET /v1/things` | The things of a space, with their warranty and all their memories |
| `GET`, `POST /v1/memories` | List or save. Filters: `status=pending` for to-dos; `dueFrom` and `dueTo` for the to-dos of some days; `dateFrom` and `dateTo` for everything of some days; `person`, `place`, `item` |
| `GET`, `PATCH`, `DELETE /v1/memories/:id` | Read, edit or delete |
| `POST /v1/memories/:id/complete` and `/reopen` | Complete or reopen a to-do |
| `POST /v1/memories/:id/checklist/:itemId/complete` and `/reopen` | Check off or reopen one item of the list |
| `PUT`, `DELETE /v1/memories/:id/photos/:photoId` | Add or remove a photo |
| `POST /v1/search` | Find memories by asking |

Errors look like `{ "error": { "code", "message", "fields"? } }`.

What the app needs to know:

- `POST /auth/codes` returns a `codeId`, needed to sign in along with the code.
- Access tokens last 15 minutes. Run one refresh at a time.
- Create the `id` of each new memory in the app, so that retrying never duplicates it.
- To ask what there is on a day, send its start and the start of the next one in the time zone of the phone: `dateFrom=2026-12-28T00:00:00-04:00&dateTo=2026-12-29T00:00:00-04:00`. It brings the to-dos of that day, done or not, and the memories whose words mention it, by time. `dueFrom` and `dueTo` only bring the to-dos. See [The date in the words](#the-date-in-the-words). `person`, `place` and `item` find the same detail without minding capitals: `carlos` finds `Carlos`, not `Carlos Pérez`.
- When saving, send the `region` of the phone (`BO`), so its numbers can be read. Any value is accepted: one that is not known counts as missing. It is not stored.
- When editing, send the `updatedAt` you last received. A 409 means it changed on another device: load it again.
- A memory can have a list (`checklist`), and a to-do can have a date without a time (`task.hasTime: false`). See [Lists and dates without a time](#lists-and-dates-without-a-time).
- Photos are sent one at a time, as the raw image (`Content-Type: image/jpeg`, `png` or `webp`), with an `id` made in the app too. Each memory returns them in `photos`, oldest first, each with a `url` that works for an hour.

## Spaces

Each memory is in one space: the personal one of someone, a household or an organization. `POST /memories`, `GET /memories` and `POST /search` take a `spaceId`, and use the personal one without it, so apps from before spaces work as always. A space that the person is not in is the same as one that does not exist: 404.

- The personal space has the id of the person. The database creates it with the account, and nobody else can enter it.
- In a household or an organization, `audience` says who sees a memory: everyone, some members or nobody else, and until when. Only who wrote it can change it. Being the owner of the space does not let anyone read what is private.
- What each role can do is in one table, `src/domain/permissions.ts`. The use cases ask it to answer 403, and every query asks it again (`src/adapters/persistence/access.ts`), so that leaving a space or losing a role works at once. A test fails if a query of memories does not.
- Sharing needs a verified email. The database checks it.
- Households are made and joined only from the app, while the `households` flag is on. An invitation is for an email, lasts 7 days, and is not sent by the API: the person sees it on signing in.
- A household always has an owner. Whoever leaves takes what they had not shared with everyone: it goes to their personal space. The rest stays. The last one takes everything of theirs, and the household is deleted.
- The things of a space have no table: they are its memories, put together by item, product and aliases, as the person who asks can see them. One is listed when some memory of it has a document or says when it was bought, its warranty, brand, model or serial number, so a note about where the keys are is not a thing of the house. Who can see the end of a warranty is warned once, 30 days before.
- A server from before spaces works with the migrated database. To undo the migration anyway, see `prisma/rollback`.

## Companies

An organization is a space with customers, products and orders, while the `companies` flag is on. There is one program for all trades: what changes from one to another is in its settings (`src/domain/company.ts`): currency, time zone, what it writes down of each order (up to 8 `fields`, such as the plate of a car) and after how long something needs attention.

- **Permissions**: `see_all`, `sell`, `confirm`, `products`, `reports` and `delete`. Each company can change them for each role, except for the owners and administrators. Without `see_all`, a person only knows of the customers they look after; `customersOf` in `access.ts` is in every query. They are read in each request, so a change works at once. What everyone can see but is about a customer is also hidden from who can't see that customer: the database keeps it in `memberships.sees_all`.
- **Customers are never members.** `fromCustomer` says who said something, and `recordedBy` which employee wrote it down.
- **A request, a quote and an order are one deal** that goes on: `request` → `quoted` → `agreed` → `delivered`, or `lost`. To be agreed, someone has to say how the customer confirmed it, or choose their message. After that its lines don't change. `deal_events` keeps all that happened, and nothing edits it.
- **Amounts are text**, such as `"1250.50"`, worked out with whole numbers (`src/domain/money.ts`). Currencies are never added together.
- **Reading an order** (`src/domain/order-reader.ts`) uses rules, in Spanish and English, and creates nothing: a person decides.
- **Follow-ups** are worked out each time from what the person can see. Nothing is ever sent to a customer.
- A memory can have a `customerId`: that is how a company keeps commitments, with their dates, warnings and documents.

## Facts and jobs

The words of a memory are what the person said, and nothing changes them. What someone reads in them, or in a photo or a document, is a fact (`src/domain/fact.ts`), with where it was read, how sure it is and its status: `extracted` and `inferred` are proposals, and only a person makes one `confirmed` or `rejected`. Reading again replaces the proposals of that source and never what a person decided; what was read in words that have changed is refused. `conflicts` names the kinds with several values when only one can be right.

Work for later goes in the `jobs` table, written in the same statement as what causes it (`Memories.create(…, jobs)`). To add a kind, give it a handler with `jobs.on(kind, handler)` in `composition.ts`:

- It can run more than once, so twice has to be the same as once.
- If it works for a person (`userId`), it checks again what they can do when it runs, with `memories.getTo`.
- Its payload has ids, never words of people. Only the type of an error is kept.
- It is tried 8 times, each later than the one before. Then `failed_at` is set and it stays in the table; asking for the same `key` again starts it over.

Indexing keeps its own queue in the columns of `memories`, because its work is the memory itself.

### Reading notes

With the `factReading` flag on, each note is read in the background. First with rules (`src/domain/loans.ts`), that know the usual ways of saying a loan and need nobody. What they don't understand goes to the AI, if there is a key: only the text of that note and its day. Its answer is not trusted: every datum needs an exact quote of the note, and what the quote doesn't back is dropped.

What is still lent is worked out each time, from the notes that the person can see. So deleting or correcting a note is enough, and nobody learns of a private one. A name that can be of two people is asked, never chosen.

`application/` only knows the `AiProvider` port. To add an AI, write its adapter in `src/adapters/ai` and choose it in `composition.ts`. All the calls go through `Ai`, which keeps the most that each can cost aside before making it, so the budget is never passed, and writes in `ai_calls` what it cost, without any words.

`npx tsx evaluation/reading/measure.ts --spend` measures it with the real AI. It costs a part of a cent and stops at 5 USD in all.

### Reading files

With the `documents` flag on, a memory can have PDF and audio, in the same private storage as the photos. They are opened in a thread apart (`src/adapters/files`), with a limit of time and memory, because anyone can make a file. With `factReading` on, photos and documents are read in the background, in two steps:

1. What is written or said. A PDF with text needs no AI. Photos and scanned PDF are copied by the AI, and audio by the transcriber. It is kept in `file_readings`, so it is never paid for twice.
2. The data in it, as in a note: only with an exact quote, and with its page. An audio is read as a note that was said.

A blurry photo is `illegible`: it is asked for again, never guessed. What was read goes with the file, except what a person confirmed. Limits: `DOCUMENT_MAX_MB`, `DOCUMENT_MAX_PAGES`, `DOCUMENT_MAX_SECONDS`.

### Warning the phones

A phone schedules the reminders of what is only its owner's, also without a connection. The server only warns of what is in shared spaces, so nobody is warned twice. It needs `PUSH=expo` and the `serverNotifications` flag, that is off by default.

- `PUT /v1/devices/current` registers the phone of the session: `token`, `platform`, `timeZone`, `language` and `showsContent`. `DELETE` forgets it, and so does the end of the session.
- In a household, whoever can see the memory is warned. In an organization, its author and the people it was shared with.
- Without a time, at nine in the morning of each person. More than two hours late, it isn't sent.
- A locked phone shows none of the words, unless its owner asks for them (`showsContent`).
- Whether it still has to be sent is checked right before: something done, deleted or no longer shared warns nobody.
- Expo may get the same one twice if its answer is lost. `collapseId` and `tag` make the phone show only one.

### Changing the search model

Each vector has the name of its model, and only those of the model in use are compared. So, to change it: measure the new one with `evaluation/search` and set its `VOYAGE_MIN_SIMILARITY`; then change `VOYAGE_MODEL` and restart. Everything is indexed again by itself; meanwhile, what is not ready is found by its words. Going back is the same, and indexes everything again. A model with a size other than 1024 needs a migration of the column first.

## Architecture

```
src/domain        Rules, with no dependencies
src/application   Use cases, and the ports they need (ports.ts)
src/adapters      Prisma, Voyage, email, phone numbers, intents and HTTP
src/composition.ts  Chooses the adapter for each port
```

To replace the database or the identity provider (Supabase, for example), write an adapter for `MemoryRepository`, `IndexQueue`, `IdentityRepository` or `IdentityProvider`, and select it in `composition.ts`.

## Feature flags

Features that can be turned on and off. They are defined in `src/domain/flags.ts`, each with its default. The value of each one is the first of these:

1. **Its environment variable**, `on` or `off`: `FLAG_EMAIL_VERIFICATION=off` for `emailVerification`. It is read when the server starts.
2. **The database**, which only keeps the ones that were changed. Every server notices a change within 15 seconds, without deploying.
3. **The default.**

To change the database:

```bash
npm run flags                             # lists them
npm run flags -- off emailVerification
npm run flags -- reset emailVerification  # back to the default
```

After `npm run build`, `node dist/flags.js` does the same without the development tools: use it on the server.

To add one:

1. Write it in `flagDefinitions`, with a safe default and a description.
2. Ask where it matters: `await flags.isOn('yourFlag')`. The API must check it too, not only the app: anyone can call the API.
3. If the app needs it, set `sentToApp: true` and add it to `src/flags/flags.ts` of the app. Those flags are public.

### `emailVerification`

On by default: signing in needs the code sent by email. With `EMAIL=none`, for servers that cannot send email, it has to be off: `FLAG_EMAIL_VERIFICATION=off`.

**While it is off, whoever writes an email gets into its account**, and can read and delete its memories. Use it for tests, not with real people. Two things limit the damage:

- An account whose email was verified once always needs a code.
- The first time someone signs in with a code, the sessions opened without one are closed. The memories saved in them stay.

Turning it on again does not close the sessions already open.

### `photos`

On by default, but only when photos can be stored (`PHOTOS_BUCKET`). Without storage it is always off, and `FLAG_PHOTOS=on` stops the server from starting.

### `mentionedDates`

On by default. While it is on, the app sends the date that the words of a memory mention, and asks about a day with `dateFrom` and `dateTo`. The API takes both in any case, because an app can have an old value of the flag. See [The date in the words](#the-date-in-the-words).

### `suggestions`

Off by default. While it is on, `POST /v1/memories` also says what can be done with the note. See [Suggestions](#suggestions).

### `assistedSave`

Off by default, and always off without an AI (`AI_PROVIDER_API_KEY`). While it is on, the app asks `POST /v1/memories/context` before saving a new memory. See [Saving with an AI](#saving-with-an-ai).

### `series`

Off by default. While it is on, reminders that repeat on some days of the week can be made: by the assistant, by `assistedSave` and by hand. Those already made go on while it is off. See [Series](#series-1).

## Series

"Debo ejercitar Duolingo de lunes a viernes a las 7 pm" is one memory with a rule, and not sixty:

```json
"task": {
  "dueAt": "2027-01-04T23:00:00.000Z", "hasTime": true, "completedAt": null,
  "repeat": { "days": ["monday", "tuesday", "wednesday", "thursday", "friday"], "until": "2027-04-03", "timeZone": "America/La_Paz", "upcoming": ["2027-01-04T23:00:00.000Z", "…"] }
}
```

- `dueAt` is always the next one. A series that is asked for on a Saturday starts on Monday. The time is the one of the clocks of `timeZone`, also when they change.
- To make one, `task.repeat` takes `days`, `timeZone` and, optionally, `until`. **Without `until` it lasts three months** (`USUAL_LENGTH` in `src/domain/repeat.ts`). In an edit, a missing `repeat` leaves it as it was, and `null` makes it happen only once.
- `upcoming` has the next 30, for the phone to warn of them without a connection. It is only there in a series.
- `POST /v1/memories/{id}/complete` does the next one and moves `dueAt` to the one after it; those that were missed are left behind. With `{ "dueAt": … }`, the date that the person saw, trying again never does two. `reopen` undoes the last one. After the last one, the memory is done.
- `dateFrom`, `dueFrom` and the assistant find it on each of its days, once.
- It repeats by days of the week only, not by month or by year.

An API from before it answers 400 to the field. Before going back to one, turn `series` off and run `prisma/rollback/20270103000000_series.sql`: the memories stay, each with its next date only.

## Saving with an AI

With the `assistedSave` flag on, `POST /v1/memories/context` reads a text that is about to be saved and says what it is about:

```json
{ "text": "Mañana a las 3 llevo la lavadora al taller de Carlos", "timeZone": "America/La_Paz" }
```

```json
{ "context": { "person": "Carlos", "place": "taller de Carlos", "item": "lavadora", "task": { "dueAt": "2027-01-01T19:00:00.000Z", "hasTime": true }, "mentionedDate": null } }
```

- It stores nothing. The app fills in only what the person left empty and saves as always, so retries and conflicts work the same with it and without it.
- It is one call to the AI, without tools (`src/application/context-reader.ts`), and not the agent of the chat, that can ask questions and makes several.
- What the AI answers is checked against the text: a name, a place or a thing that is not written there is dropped, and so is a date without the words that say it, or an hour that nobody wrote.
- `task` is for what is still to be done. A date that has passed, or that is only a fact, goes in `mentionedDate`.
- `context` is `null` if the AI failed, took more than 8 seconds or has no budget left. The memory is then saved as it was written.

## Suggestions

"número de Charly 75732654" can become a contact. With the `suggestions` flag on, the answer to `POST /v1/memories` has one more field, also when a retry gets a memory that was already saved:

```json
"suggestions": {
  "intent": "CREATE_CONTACT",
  "score": null,
  "entities": [
    { "type": "person", "text": "Charly", "start": 10, "end": 16 },
    { "type": "phone", "text": "75732654", "start": 17, "end": 25 }
  ],
  "actions": [{
    "id": "96261a61-6d36-55e8-b7e0-142ca771b804",
    "type": "CREATE_CONTACT",
    "requiresConfirmation": true,
    "data": { "name": "Charly", "phone": "75732654", "phoneE164": "+59175732654" }
  }]
}
```

- The API only proposes. It doesn't touch the contacts of the phone nor fill in `person`, and it stores nothing of this.
- They come from rules in Spanish and English (`src/domain/intents`), not from a model: no network, no vector and no Voyage. When in doubt, `intent` is `null` and there are no actions.
- `phoneE164` needs a number that is valid in the `region` that was sent, or written with `+`. The language never decides the country.
- `id` is always the same for the same memory, so a retry doesn't offer it twice.
- "Comprar pan, leche y huevos" gets a `CREATE_CHECKLIST` action, with `"data": { "items": [{ "id": "…", "text": "pan" }, …] }`. The app sends those `id` back in `checklist` when the person confirms, so trying again never makes a second list. It has no date: only the phone knows its time zone.
- An item keeps its amount ("dos kilos de azúcar"). If it isn't clear where each one ends, there is no proposal. `npx tsx evaluation/lists.ts` measures it.
- `suggestions` is missing when the flag is off, when something failed, or when the text sent in a retry isn't the saved one. The memory is saved anyway. Editing, listing and searching never have it.
- Logs only have the type of an error, never words of the note, phone numbers or the region.

## Lists and dates without a time

They need no flag here, because an app can have an old value of it: the app decides when to offer them.

**`checklist`** comes with every memory, `[]` when it has none:

```json
"checklist": [{ "id": "636416e5-ca23-5e12-a409-6a896d2415e6", "text": "milk", "completedAt": null }]
```

- Send it when saving or editing as `{ "id", "text", "completed" }`, with an `id` made in the app. It is the whole list, in order: an item that is missing is removed. Without `checklist`, an edit leaves it as it was.
- Up to 50 items of 1 to 120 characters. An `id` is unique within its memory.
- Checking one off doesn't need `updatedAt` and can be repeated, but it changes the `updatedAt` of the memory. It doesn't complete the to-do, nor the other way round.
- Items are not searched, so changing them never calls Voyage. They are deleted with their memory.

**`task.hasTime`** is `false` when only the day matters. Then `dueAt` is the last millisecond of that day on the phone, so it isn't overdue before and `dueFrom` and `dueTo` find it. The API doesn't know the time zone: it doesn't check it.

Apps from before these fields keep working. If `hasTime` is missing, the date has a time, unless an edit sends the same `dueAt` again: then it stays as it was. An API from before them answers 400, so update the API first.

## The date in the words

"Pasado mañana tengo que ir al doctor", saved on the 28th, is about the 30th. That day is not in the words, so no search can find it by asking on the 29th about "mañana". The app works it out, because only the phone knows its time zone, and sends it:

```json
"mentionedDate": { "at": "2026-12-31T03:59:59.999Z", "hasTime": false }
```

- It is only for finding the memory: it makes no to-do, sends no reminder and isn't in `status=pending` nor in `dueFrom` and `dueTo`.
- With `hasTime: false`, `at` is the last millisecond of that day on the phone, as in a to-do.
- `dateFrom` and `dateTo` look at the date of the to-do or, when it has none, at `mentionedDate`. A memory comes once, even if it has both.
- An edit without `mentionedDate` leaves it as it was, unless the text changes: then it is removed, because it was the date of other words. Apps from before this field do that.
- One that isn't valid counts as missing: it never stops a memory from being saved.
- Memories saved before this have `null`.

An API from before it answers 400 to the field and to the filters. Before going back to one, turn `mentionedDates` off, wait for the apps to notice, and remove `FLAG_MENTIONED_DATES`: that API doesn't start with it.

## Photos

They are kept in a bucket that speaks the S3 API: Cloudflare R2, whose downloads cost nothing. To set it up in Cloudflare:

1. **R2 → Create bucket**, for example `recuerda-photos`. Leave it private: the API gives the app links signed for an hour.
2. **R2 → Manage API tokens → Create API token**, with *Object Read & Write* on that bucket only. Copy the access key and the secret: the secret is shown once.
3. Set `PHOTOS_ENDPOINT` to `https://<account id>.r2.cloudflarestorage.com`, along with `PHOTOS_BUCKET`, `PHOTOS_ACCESS_KEY_ID` and `PHOTOS_SECRET_ACCESS_KEY`.

Each memory takes up to 4 photos of up to 5 MB. The API checks that the bytes are an image, whatever the `Content-Type` says. A photo sent again with the same `id` is not stored twice.

Deleting a photo, a memory or the account deletes its files in the background: the database keeps a list, so a file is not lost if the bucket is down; it is tried again later.

## Tools and MCP

What an AI can do is a catalogue in `src/application/tools`: it uses the same services as the API and knows neither MCP nor any AI. `Toolbox.call(principal, name, args)` is the only way in. Each time it enters the space again, so whoever left stops seeing at once, and refuses the arguments that the tool doesn't declare. Who asks and in which space come from the session, never from the arguments. A tool is written once and appears everywhere.

Those that write (`save_memory`, `create_reminder`, `update_memory`) go through `Actions`. Each request is written down in the table `actions` before it is done, with a key from whoever asks: the same key is the same request, done once, also with several servers or after one stops halfway. What others will see, or what replaces something, waits up to ten minutes for the person, who says yes in `POST /v1/actions/:id/confirm` with the `fingerprint` of what they saw. No tool can do that. When an action is over, its words are deleted and the record stays.

`src/adapters/mcp` only translates the catalogue to the Model Context Protocol, in `/v1/mcp` (with `?spaceId=` for a household or an organization), while the `mcp` flag is on. It needs the access token of a person, keeps nothing between requests and is private: opening it to others needs its own sign-in.

A test fails if `src/domain` or `src/application` import anything but `zod` and Node.

## The assistant

While the `agent` flag is on, `Assistant.answer` (`src/application/agent`) answers what a person writes. `routeOf` (`src/domain/assistant/route.ts`) sends what is clear to the tools, without an AI: saving something, a list, a contact, a reminder with a date that the phone read, what is pending, and a question with only one match. The rest goes to `Agent`, that works with the tools within the `AGENT_` limits. If there is no AI, no budget or it falls, questions are searched and nothing is written.

It can't say that something was saved unless a tool did it: `written` has what really happened. `ai_calls` keeps what each step cost, with the id of the message in `task_id`.

One message can't make more than three changes, and a question isn't answered without having looked. `npx tsx evaluation/agent/run.ts` compares the rules, the AI and both with 200 invented cases; `--spend` lets it call the real AI (about 0.02 USD each time, 5 USD in all). Tune only with the `tuning` half: `--set final` shows only totals.

`Conversations` (`src/application/conversations.ts`) keeps what is said, apart for each person, space and channel. With a new message go the latest ones (`CHAT_CONTEXT_MESSAGES`, `CHAT_CONTEXT_MINUTES`) and the memories that they were about, read again: there is no summary. What was said of a memory that is deleted, or that they can't see any more, is erased or hidden, and never goes to the AI. All is deleted after `CHAT_RETENTION_DAYS`. `npx tsx evaluation/agent/talk.ts --spend` holds a few conversations with the real AI.

**To add an AI**, write an `AiProvider` in `src/adapters/ai`, choose it in `chooseAi` (`src/composition.ts`), add its price, and add it to `dialects` in `tests/ai-adapters.test.ts`: all of them pass the same tests. OpenAI and Claude are there.

## Channels

A channel is how a message comes in and goes out. `src/domain/channel.ts` has what all of them share: the content (text, a button or a file), the buttons, and how far a message got. The assistant and the companies don't know which one it is.

- **With the assistant**: an adapter turns what arrives into `Incoming` and calls `Chat.receive`. The one there is, `src/adapters/http/chat-routes.ts`, is the chat of the app. The same `id` is answered once; while it is being answered, 202 `busy`. Only text and buttons are answered today: to a file, the assistant says that it can't open it yet.
- **With the customers of a company**: `CustomerChannel` in `ports.ts` sends, and has its limits (`src/domain/channel-limits.ts`). `CustomerChat` keeps what arrives once and in the order in which it was written, refuses what the channel would refuse, and never lets a delivery go back. An answer is only proposed: a person sends it.

The only `CustomerChannel` is `SimulatedChannel`, that sends nothing. It is behind the `companySimulator` flag, off by default and only for tests, with the limits that WhatsApp had on 2026-12-31. What is written there has `channel: "simulator"`, and `DELETE` takes it all away.

`ReplyProposer` writes the proposal. The AI has no tools there and only gets that customer, their orders, the conversation and the prices. If it writes a number that is not in them, the one of the rules is used.

To try everything without WhatsApp, `npx tsx tests/local-api.ts` turns it all on with a database that is thrown away. With `--ai` it also uses the AI of `.env`, up to 0.25 USD each time.

## Search

Each search combines meaning (vectors) with keywords. Vectors are computed in the background, so saving never waits, and keywords still work if the provider is down.

Only what has to do with the question comes back:

- **By meaning**, what reaches `VOYAGE_MIN_SIMILARITY` and also 0.8 times the similarity of the best one. A question with a clear answer doesn't bring what only looks a bit like it.
- **By words**, the memories that have all the words that matter. If they have no vector yet, one of the words is enough: a memory can be found as soon as it is saved. If the provider is down, those that match the most words.

Keywords are read in the language of each memory: the app sends it as `language` (`es`, `en`…) when it saves a memory or changes its text. With it, "llave" finds "llaves", and words like "la" or "the" match nothing. Memories saved without one use `SEARCH_LANGUAGE`. Languages that Postgres has no rules for are compared word by word.

`EMBEDDINGS=local` only compares similar words. To search by meaning, use `EMBEDDINGS=voyage` with a `VOYAGE_API_KEY`; memories are then sent to Voyage. `VOYAGE_MIN_SIMILARITY` is 0.38 by default, measured with `voyage-4`. Switching models indexes everything again by itself.

Use Prisma 7: `prisma@latest` on npm is currently a release candidate of version 8 without `migrate dev`.

To measure the real search with 65 notes and 42 questions, on an embedded Postgres and without calling Voyage:

```bash
npx tsx evaluation/search/measure.ts             # the questions used to choose the limits
npx tsx evaluation/search/measure.ts --held-out  # the others: only totals, so as not to adjust to them
```

It needs the vectors in `evaluation/.cache`, which is not in git. Without them it stops and says so.
