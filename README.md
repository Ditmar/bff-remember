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
| `GET`, `POST /v1/memories` | List or save. Filters: `status=pending` for to-dos; `dueFrom` and `dueTo` for the to-dos of some days; `person`, `place`, `item` |
| `GET`, `PATCH`, `DELETE /v1/memories/:id` | Read, edit or delete |
| `POST /v1/memories/:id/complete` and `/reopen` | Complete or reopen a to-do |
| `PUT`, `DELETE /v1/memories/:id/photos/:photoId` | Add or remove a photo |
| `POST /v1/search` | Find memories by asking |

Errors look like `{ "error": { "code", "message", "fields"? } }`.

What the app needs to know:

- `POST /auth/codes` returns a `codeId`, needed to sign in along with the code.
- Access tokens last 15 minutes. Run one refresh at a time.
- Create the `id` of each new memory in the app, so that retrying never duplicates it.
- To ask what there is on a day, send its start and the start of the next one in the time zone of the phone: `dueFrom=2026-12-28T00:00:00-04:00&dueTo=2026-12-29T00:00:00-04:00`. It brings the to-dos of that day, done or not, by time. `person`, `place` and `item` find the same detail without minding capitals: `carlos` finds `Carlos`, not `Carlos Pérez`.
- When editing, send the `updatedAt` you last received. A 409 means it changed on another device: load it again.
- Photos are sent one at a time, as the raw image (`Content-Type: image/jpeg`, `png` or `webp`), with an `id` made in the app too. Each memory returns them in `photos`, oldest first, each with a `url` that works for an hour.

## Architecture

```
src/domain        Rules, with no dependencies
src/application   Use cases, and the ports they need (ports.ts)
src/adapters      Prisma, Voyage, email and HTTP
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

## Photos

They are kept in a bucket that speaks the S3 API: Cloudflare R2, whose downloads cost nothing. To set it up in Cloudflare:

1. **R2 → Create bucket**, for example `recuerda-photos`. Leave it private: the API gives the app links signed for an hour.
2. **R2 → Manage API tokens → Create API token**, with *Object Read & Write* on that bucket only. Copy the access key and the secret: the secret is shown once.
3. Set `PHOTOS_ENDPOINT` to `https://<account id>.r2.cloudflarestorage.com`, along with `PHOTOS_BUCKET`, `PHOTOS_ACCESS_KEY_ID` and `PHOTOS_SECRET_ACCESS_KEY`.

Each memory takes up to 4 photos of up to 5 MB. The API checks that the bytes are an image, whatever the `Content-Type` says. A photo sent again with the same `id` is not stored twice.

Deleting a photo, a memory or the account deletes its files in the background: the database keeps a list, so a file is not lost if the bucket is down; it is tried again later.

## Search

Each search combines meaning (vectors) with keywords. Vectors are computed in the background, so saving never waits, and keywords still work if the provider is down.

Keywords are read in the language of each memory: the app sends it as `language` (`es`, `en`…) when it saves a memory or changes its text. With it, "llave" finds "llaves", and words like "la" or "the" match nothing. Memories saved without one use `SEARCH_LANGUAGE`. Languages that Postgres has no rules for are compared word by word.

`EMBEDDINGS=local` only compares similar words. To search by meaning, use `EMBEDDINGS=voyage` with a `VOYAGE_API_KEY`; memories are then sent to Voyage. `VOYAGE_MIN_SIMILARITY` is an initial value: adjust it with real questions. Switching models indexes everything again by itself.

Use Prisma 7: `prisma@latest` on npm is currently a release candidate of version 8 without `migrate dev`.
