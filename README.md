# Karaoke Cover Studio

Makes covers of your own recordings with ACE Music and turns them into karaoke videos. One song at a time, or a spreadsheet of hundreds.

ACE Music first sings the cover. The studio then takes the singer out, times every word on that singer, and puts the words over the music that is left. Both come from the same take, so they always fit.

There are two ways to make the covers:

- **With your plans (no extra bill):** Claude makes them, using the ACE Music connector and your ACE Music plan's credits, and delivers them to the studio. The studio can [start Claude by itself](#let-claude-start-by-itself), or you ask in a chat. Needs a paid ACE Music plan, because downloads do.
- **With the ACE Music API (pay per use, about $0.31 a song):** the studio orders them by itself.

And there are two places to run it:

- **On a server**, such as [Railway](#install-on-railway) or [your own](#install-with-docker): a web app, a background worker and PostgreSQL. It works while your computer is off and makes whole lists.
- **[Inside Claude](#run-it-inside-claude)**, as an artifact: nothing to host and no account to make. Your browser does the work, so the page has to stay open.

How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Install on Railway

This uses one service, a PostgreSQL database and a storage bucket. Your computer can be off.

1. In Railway, create a project with **Deploy from GitHub repo** and choose this repository. The first deploy fails because it has no settings yet.
2. In the same project, add a **PostgreSQL** database and a **Bucket**.
3. Open the service, go to **Settings > Networking** and generate a domain. Use port `8080`.
4. Open **Variables > Raw Editor** and paste this. Replace the `APP_SECRET` value with at least 32 random characters, for example from a password manager. If your database or bucket has another name, change `Postgres` or `Bucket` to match.

   ```
   APP_SECRET=replace-with-a-long-random-value
   PAID_APIS=off
   PORT=8080
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   S3_BUCKET=${{Bucket.BUCKET}}
   S3_ENDPOINT=${{Bucket.ENDPOINT}}
   S3_REGION=${{Bucket.REGION}}
   S3_ACCESS_KEY_ID=${{Bucket.ACCESS_KEY_ID}}
   S3_SECRET_ACCESS_KEY=${{Bucket.SECRET_ACCESS_KEY}}
   RENDER_PROCESSES=2
   ```
5. Deploy, open the domain and **create your account straight away**. The first account owns the studio, and then registration closes.
6. In the studio, open **Settings** and follow the steps under **Claude**, then those under **Claude by itself**.

Taking the singer out of one version needs up to 3 GB of memory and about 20 minutes of one processor core, spread over several. At Railway's prices of January 2027 that is a cent or two. Give the service 8 GB or more as its memory limit. `VOICE_THREADS` sets how many cores it may use at once (4 if nothing is set).

Keep a copy of `APP_SECRET`. `PAID_APIS=off` is a lock: API keys are ignored, so the studio cannot run up an ACE Music or Claude API bill. Railway itself bills usage above what your plan includes, mostly memory and, while videos render, CPU. Set a usage limit in your Railway workspace if you want a hard stop. `scripts/backup.sh` is for Docker installs; on Railway, use its database backups and download finished songs from the studio.

## Make covers with Claude

Settings shows the addresses to copy. In Claude, add two custom connectors, **ACE Music** (`https://acemusic.ai/mcp`) and **Karaoke Cover Studio** (`https://your-studio/mcp`). Then:

1. In the studio, add songs with their recordings and confirm your rights. They stop at **Ready for Claude**. A recording is an audio file, or a video (MP4, MOV, WebM) of which only the sound is kept. A YouTube or Spotify link only tells the studio which song it is: the sound cannot be taken from there. Your own YouTube video is in YouTube Studio under **Content**, in the menu of the video, as **Download**.
2. In a Claude chat with both connectors on, ask: *Make the covers that are waiting in my Karaoke Cover Studio.*
3. Claude gives ACE Music your recording, has it sung as a cover with the same melody, words and order of parts, and hands both versions in. That costs 4 credits a song.
4. Back in the studio, listen with the singer and without, approve, read through the words, and render.

Claude gets a link to your recording that works for two hours. It cannot confirm rights, approve covers or publish. You can also make a cover on acemusic.ai yourself and add the file on the song's page. An MP3 from ACE Music brings the words along.

### Let Claude start by itself

Nobody has to ask in a chat. The studio can start a task in your own Claude account whenever there is something to do. This runs on your Claude plan and needs no paid API key. You set it up once, and **Settings > Claude by itself** shows each step: make a scheduled task in Claude with the prompt shown there, give it the two connectors and the **API** trigger, and put its address and token into the studio. The studio tries them out at once and says whether Claude reported in.

- A song that is ready has the button **Have Claude make it**, and the pencil next to its title opens **Have Claude look it up**.
- Switch on **Make every song that is ready**, and Claude does not even need the click: it looks the song up, has the cover made and hands it in. It makes at most as many songs a day as you choose, for about 4 credits each. The switch is off until you agree to that.
- If Claude cannot go on, for example because the credits are used up, nothing more is started. The studio tells you why and waits until you say **Go on**. A song whose cover failed is not tried again without you.

Listening, approving, reading the words and publishing stay with you. Starting a task from outside is a research preview at Anthropic, so the steps there may change.

### How loud the music is

Without its singer, music is softer: part of the loudness leaves with the voice. The studio therefore raises every instrumental to about the loudness of the version with the singer, by 6 dB at most, and holds back single peaks so that nothing is distorted. The times of the words stay as they are. The technical checks on the Cover tab say by how much it was raised. An instrumental that you hand in on its own, without a sung version or a singer's file next to it, stays as it is.

### If you still hear the singer

The studio takes the singer out with a free model on your own server. For a cleaner result, have the song split elsewhere and add the files under **Still hear the singer?** on the Cover tab. They take the place of the instrumental, and your words, timing and design stay. The instrumental file alone is enough.

- **ACE Music** splits its own songs: in your Library, open the song's menu, choose **Get stems**, then **Vocal and Instrumental** (5 credits), and download all as a ZIP.
- **[Stem Fission](https://huggingface.co/spaces/mrfakename/stem-fission)** is free: upload the version with the singer and pick "Vocals and instrumental".

### Titles, details and markers

The pencil next to the song's title changes the title, the singer and all other details, and file names follow. **Look it up** fills in what is missing from Apple Music and MusicBrainz. The title screen and the closing card have a tab of their own in the video design. Under **Lyrics and timing** you can add, rename and remove markers such as *Intro*, *Interlude* or *Guitar solo*, which the video shows while nobody sings.

You can run several chats at once. Each one takes its own songs, so none is made or paid for twice. If you close a chat half-way, its song is free again after 30 minutes, or at once with **Claude has stopped** on the song's page.

## Run it inside Claude

The studio also exists as a Claude artifact: a page that opens in Claude. It uses your ACE Music and Claude plans and nothing else, so there is no extra bill.

1. Add a recording you may use, as audio or as a video, and confirm your rights. The page finds its tempo, key and chords, and writes the style of the cover.
2. On [acemusic.ai](https://acemusic.ai), have that recording sung as a cover in this style. The page shows each step. Download the version you like as MP3.
3. In its **⋯** menu there, choose **Get stems**, then **Vocal and Instrumental** (5 credits), and download all as a ZIP.
4. Drop both files on the song's page. They are checked and put in place, and the MP3 brings its words along.
5. Listen and approve, read the words while you listen, choose a design and render the MP4.

To time the words on the singer, the page needs one free file of 95 MB, once on each device. It tells you where to get it and where to add it. Claude does not let a page bring such a file along. Without it, the times are an estimate, and the page says so.

| | On a server | Inside Claude |
|---|---|---|
| Keeps working when everything is closed | Yes | No, keep the page open |
| Covers | Claude orders and delivers them, or the ACE Music API | You make them on acemusic.ai and carry the files across |
| Taking the singer out | By itself | With ACE Music's **Get stems**, or the free page of Stem Fission |
| Many songs | Lists of hundreds | A few at a time |
| Drive, Dropbox, OneDrive, YouTube, Facebook | Yes | No, you download the files |
| Where songs are kept | Your server and bucket | This browser, and a copy of the words, timing and design in your Claude account |

Recordings, covers and videos stay in that one browser, and they are gone if its data is cleared. Use **Settings > Save a backup** for anything you want to keep.

An artifact is private until its owner shares it, and everyone who opens it has their own songs. To put your own copy in Claude, run `npm run build:artifact` and ask Claude Code to publish the folder `dist-artifact` as an artifact that may use `sample`, `downloads`, `db` and `user`.

## Install with Docker

You need Docker with Compose. Plan for at least 4 CPU cores and 6 GB of memory. Rendering and taking out the singer use every core you give them. The image is about 2 GB, and 0.8 GB of that is the two models.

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

With nginx, also set `client_max_body_size 210m;`, and `proxy_buffering off;` so live updates arrive. Set `SIGNUPS=closed` once everyone has an account, or `SIGNUPS=first` from the start if only you will use it.

## Connect the services

All of these are optional if Claude makes the covers. Settings shows what is set up. After changing `.env`, run `docker compose up -d`.

| Service | What it adds | Where to get it | Variables |
|---|---|---|---|
| ACE Music API | The studio orders covers itself | API key from the [ACE Music](https://acemusic.ai) developer console | `ACE_API_KEY`, or each user adds their own in Settings |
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
npm run build:artifact                      # the version for Claude, in dist-artifact
export TEST_DATABASE_URL=postgres://user:pass@localhost/postgres
npm test                                    # rules, API, worker, both video makers
npm run test:web                            # the server version in a real browser, after npm run build
npm run test:artifact                       # the version for Claude in a real browser, after npm run build:artifact
```

The tests start the real API and worker on throwaway databases. They replace the outside services with stand-ins from `tests/support`, which the application never loads, so a test run costs nothing and proves nothing about the live services. The two browser checks need Playwright with Chromium, which is not one of this project's packages. They measure the finished videos: size, sound, colours, and whether the right word is lit at the right time.

## Rights

The app records how you hold the rights to each recording, and asks again before publishing. A new arrangement does not clear the composition: publishing a cover usually needs a licence, and a lyric video usually needs a synchronization licence as well. It does not download from streaming services or copy lyrics from websites. The words are those that ACE Music hears in your own recording, or those you give it.

The models that come with the server are free to use under the Apache 2.0 licence: [Mel-Band RoFormer "Duality"](https://huggingface.co/musetric/aname-mel-band-roformer-duality-onnx) takes the singer out, and [omniASR CTC 300M](https://huggingface.co/SajayR/omniasr-ctc-300m-forced-aligner) times the words. The file you add to the version inside Claude is [wav2vec2-base-960h](https://huggingface.co/Xenova/wav2vec2-base-960h), under the same licence.
