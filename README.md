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
| `npm run db:migrate -- --name change` | Creates a migration after editing `prisma/schema.prisma` |
| `npm run db:studio` | Browses the data |
| `npm run db:down` | Stops the database and keeps the data |

To run the tests on Docker, set `TEST_DATABASE_URL` to a separate database that can be filled with test data.

## Routes

| Route | Purpose |
| --- | --- |
| `POST /v1/auth/codes` | Email a login code |
| `POST /v1/auth/sessions` | Sign in with the code |
| `POST /v1/auth/sessions/refresh` | Renew the tokens |
| `DELETE /v1/auth/sessions/current` | Sign out |
| `GET`, `DELETE /v1/me` | See or delete the account |
| `GET`, `POST /v1/memories` | List (`?status=pending` for to-dos) or save |
| `GET`, `PATCH`, `DELETE /v1/memories/:id` | Read, edit or delete |
| `POST /v1/memories/:id/complete` and `/reopen` | Complete or reopen a to-do |
| `POST /v1/search` | Find memories by asking |

Errors look like `{ "error": { "code", "message", "fields"? } }`.

What the app needs to know:

- `POST /auth/codes` returns a `codeId`, needed to sign in along with the code.
- Access tokens last 15 minutes. Run one refresh at a time.
- Create the `id` of each new memory in the app, so that retrying never duplicates it.
- When editing, send the `updatedAt` you last received. A 409 means it changed on another device: load it again.

## Architecture

```
src/domain        Rules, with no dependencies
src/application   Use cases, and the ports they need (ports.ts)
src/adapters      Prisma, Voyage, email and HTTP
src/composition.ts  Chooses the adapter for each port
```

To replace the database or the identity provider (Supabase, for example), write an adapter for `MemoryRepository`, `IndexQueue`, `IdentityRepository` or `IdentityProvider`, and select it in `composition.ts`.

## Search

Each search combines meaning (vectors) with keywords. Vectors are computed in the background, so saving never waits, and keywords still work if the provider is down.

Keywords are read in the language of each memory: the app sends it as `language` (`es`, `en`…) when it saves a memory or changes its text. With it, "llave" finds "llaves", and words like "la" or "the" match nothing. Memories saved without one use `SEARCH_LANGUAGE`. Languages that Postgres has no rules for are compared word by word.

`EMBEDDINGS=local` only compares similar words. To search by meaning, use `EMBEDDINGS=voyage` with a `VOYAGE_API_KEY`; memories are then sent to Voyage. `VOYAGE_MIN_SIMILARITY` is an initial value: adjust it with real questions. Switching models indexes everything again by itself.

Use Prisma 7: `prisma@latest` on npm is currently a release candidate of version 8 without `migrate dev`.
