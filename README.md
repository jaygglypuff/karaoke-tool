# Karaoke Cover Studio

Makes instrumental karaoke covers with ACE Music and turns them into synchronized lyric videos. One song at a time, or a spreadsheet of hundreds.

It runs on your own server: a web app, a background worker and PostgreSQL. How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Install with Docker

You need Docker with Compose. Plan for at least 2 CPU cores and 4 GB of memory. Rendering uses every core you give it.

```sh
cp .env.example .env
openssl rand -hex 32     # paste as APP_SECRET
openssl rand -hex 24     # paste as POSTGRES_PASSWORD
docker compose up -d --build
```

Open http://localhost:8080 and create an account. The database is set up on first start.

**Keep a copy of `APP_SECRET` outside the server.** It encrypts stored keys and cloud connections, and backups do not contain it.

### On a public address

Put a reverse proxy with HTTPS in front of port 8080, then set `APP_URL=https://your.domain` and `TRUST_PROXY=true`. With Caddy this is the whole configuration:

```
your.domain {
    reverse_proxy localhost:8080
}
```

With nginx, also set `client_max_body_size 210m;`, and `proxy_buffering off;` so live updates arrive. Set `SIGNUPS=closed` once everyone has an account: any registered user can spend the server's ACE Music credit.

## Connect the services

Only ACE Music is required. Everything else can be added later. Settings shows what is set up. After changing `.env`, run `docker compose up -d`.

| Service | What it adds | Where to get it | Variables |
|---|---|---|---|
| **ACE Music** | Generates the covers | API key from the [ACE Music](https://acemusic.ai) developer console | `ACE_API_KEY`, or each user adds their own in Settings |
| Claude | Arrangements written for each song, and the assistant | [Claude Console](https://platform.claude.com) | `ANTHROPIC_API_KEY` |
| Google | Drive, YouTube and Google sign-in | Google Cloud console: enable the Drive API and YouTube Data API v3, create a *Web application* OAuth client | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Dropbox | Cloud copies | Dropbox App Console, scopes `account_info.read`, `files.metadata.read`, `files.content.read`, `files.content.write` | `DROPBOX_CLIENT_ID`, `DROPBOX_CLIENT_SECRET` |
| OneDrive | Cloud copies | Microsoft Entra app registration, permissions `User.Read`, `Files.ReadWrite.AppFolder`, `offline_access` | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` |
| Facebook | Page videos | Meta app with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` | `META_CLIENT_ID`, `META_CLIENT_SECRET` |
| Spotify | Artist and length for Spotify links | Spotify developer dashboard | `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` |
| Email | Password resets | Any SMTP account | `SMTP_URL`, `MAIL_FROM` |
| S3 | Keeps media in a bucket instead of on disk | Any S3-compatible provider | `S3_*` |

Redirect address for each OAuth app: `{APP_URL}/api/oauth/google/callback`, and the same with `dropbox`, `microsoft` and `meta`.

Things the providers decide, not this app:

- **YouTube** keeps videos private when they come from an API project Google has not audited. Apply for the audit before relying on public uploads.
- **Google and Meta** limit an unreviewed app to its test users.
- **Claude**: the default model needs 30-day data retention on the account. Under zero data retention, set `CLAUDE_MODEL` to one that allows it. The assistant allows Claude's server-side fallback, so another Claude model may answer a request the first one declines.
- **ACE Music** runs two covers at a time per account, so a large batch takes a while. Its API has no balance, so the app counts spending at list price.

## Run and maintain

```sh
docker compose logs -f api worker           # one JSON line per request or job
curl localhost:8080/healthz                 # database state and number of live workers
docker compose up -d --scale worker=3       # more workers
scripts/backup.sh                           # database and media to backups/<date>, then checked
scripts/restore.sh backups/<date>           # asks before replacing the database
git pull && scripts/backup.sh && docker compose up -d --build     # update; migrations run by themselves
```

`/healthz` answers 503 when the database is down. Alert on `workers: 0` too: it means nothing is being produced. With media in S3, back the bucket up with your provider, since `backup.sh` covers the local disk only.

Jobs survive restarts. A worker that dies mid-render is noticed within a minute and the work is picked up again. A cover already sent to ACE Music is collected, not bought twice.

## Develop

Needs Node 22.12+, PostgreSQL 16 and FFmpeg.

```sh
npm install && cp .env.example .env         # set DATABASE_URL and APP_SECRET
npm run dev                                 # app on http://localhost:5173
npm run build                               # type check and production build
TEST_DATABASE_URL=postgres://user:pass@localhost/postgres npm test
```

The tests start the real API and worker on throwaway databases. They replace the outside services with stand-ins from `tests/support`, which the application never loads, so a test run costs nothing and proves nothing about the live services.

## Rights

The app records how you hold the rights to each recording, and asks again before publishing. A new arrangement does not clear the composition: publishing a cover usually needs a licence, and a lyric video usually needs a synchronization licence as well. It does not download from streaming services or look up lyrics.
