# PokeFinder Walmart draw automation

**Startup can publish to members.** Check DEPLOY.md and destination flags before running.
For offline checks use `npm ci --ignore-scripts` and `node --test --test-concurrency=1 test/*.test.js` without service credentials.

### Discord scheduler rollout

The scheduler claims a due post for 90 seconds, fences the send on that claim, and records what
happened. `schema.sql` adds three columns to both post tables (`claim_id`, `claim_until`,
`attempted_at`). They are added on start by the bot's own migration, as every schema change here is.

Rollout: stop the old bot before the new one starts. An old bot does not know about claims and can
send a post the new bot has already claimed. On Railway that means a deploy with no overlap.

What each state means:

| State of a row | Meaning | What happens next |
| --- | --- | --- |
| `claim_until` in the future, `attempted_at` empty | A bot has claimed it and not yet sent | That bot sends it, or the claim runs out and another bot takes it |
| `attempted_at` set, `posted_at` empty | The send began and no answer was recorded | Held. After 45 seconds the bot reads the channel: if its own message with the same text is there the row is recorded as posted, if not it is released and sent |
| `posted_at` set | Discord answered with a message id | Done |
| `attempts` is 5 | Discord refused five times | Stops retrying and stays visible in the table |

A send Discord refuses outright (400, 401, 403, 404, 429) is retried. A send with no answer is never
sent again until the channel has been checked. A picture that cannot be fetched, or that Discord
refuses for lack of the Attach Files permission, costs the picture and not the post.

A held post due more than 30 minutes ago is left for a person. Find them with:

```sql
select 'walmart' as queue, id, run_id, slot, due_at, attempted_at, error from discord_posts
 where posted_at is null and attempted_at is not null
union all
select 'target', id, run_id, slot, due_at, attempted_at, error from target_discord_posts
 where posted_at is null and attempted_at is not null;
```

### Sam's Club draws

Code: `src/sams.js` (what an embed says and what each post reads), with the commands in `src/index.js`.

A Sam's Club draw is already open when the monitor posts it, and the embed has no close time. So:

1. An embed whose author is **Samsclub Draws** adds its product to the draw being collected. The bot
   says so in the alert channel and asks for the close time.
2. The monitor posts the same listing again every few minutes. A product already in a draw that has
   not closed is a repeat and says nothing.
3. `!samsdraw 10pm` posts the draw. `!samsdrawpreview 10pm` shows the posts and sends nothing.

| Where | Post | When |
| --- | --- | --- |
| X, both accounts | Announcement | Now |
| X, both accounts | 30 Minutes Left | 30 minutes before the close |
| X, both accounts | Draw over | At the close |
| Member Discord | Announcement | Now |
| Member Discord | 10 Minutes Left | 10 minutes before the close |
| Alert channel | Reddit title and body, to paste | Now |

A reminder with no room before the close is left out. Every post uses the one draw link
(`SAMS_DRAW_LINK`, default the Mavely draw page link).

| Variable | Effect |
| --- | --- |
| `SAMS_ENABLED` | `true` reads the monitor's embeds. Off, `!samsdraw` still works with items typed under the time. |
| `SAMS_CHANNEL_ID` | Only read embeds in this channel. Unset, they are read wherever the bot sees them. |
| `SAMS_LIVE` | `true` publishes the announcement, schedules the reminders and posts to the member Discord. Off, the tweets are Buffer drafts and the Discord posts are printed in the alert channel to paste. |
| `SAMS_DRAW_LINK` | The draw page link on every post. |

A bare time is today in Eastern, or tomorrow once that has passed. For a draw the monitor missed,
put one item per line under the time: `30th Celebration 4 Mini Tins Bundle $39.98 max 2`.

Not built: Sam's Club wins posts, and reading the close time from Sam's Club's own page.

### Original Walmart parser notes

## What it does

1. Listens to Discord channel `1366430736877355098` over the gateway, so
   detections are pushed in real time rather than polled.
2. Keeps only embeds whose author is **Walmart Draws**. The restock monitor
   (`Walmart US V2`) and the older `PokeFinder Monitors` format both post to the
   same channel and are ignored, so nothing needs switching off on their side.
3. Reads Title, PID, Price, Time and the thumbnail from each draw embed.
4. Converts the Pacific window to Eastern and infers the year as the nearest
   occurrence, so a January draw announced in December does not land in the past.
5. Holds items for a five minute quiet period, capped at twenty minutes from the
   first item, then fires once per draw date.
6. Writes the run and its items to Postgres and posts a summary to the alert
   channel.

## Setup

```bash
npm install
cp .env.example .env     # fill in DISCORD_TOKEN and ALERT_CHANNEL_ID
npm run migrate          # applies schema.sql, safe to re-run
npm start
```

The Discord bot needs the **Message Content** privileged intent, which is
toggled on the bot page of the Discord developer portal. Without it the embeds
arrive empty.

`DATABASE_URL` is injected by Railway. Everything else is in `.env.example`.

## Tests

```bash
npm test
```

Sixteen tests, no network or database needed. They run against the two real
embeds from the channel plus a replay of the five item draw from 21 October.

## Things that are deliberate

**A draw date that has already fired never opens a second run.** A repost of an
item the run already held is dropped as noise. A genuinely new item is reported
as a late arrival, because it means the image and the scheduled posts are now
wrong. That is the amend case and stage five will automate it.

**An unreadable window is an error, not a guess.** If the Time field cannot be
parsed, or the window lands more than sixty days out, the item is flagged to the
alert channel rather than scheduled. A wrong time is worse than a missed one.

**Non Pokemon and repack items are separated, not dropped silently.** They are
counted in the run summary so you can see what was skipped and why.

## Stage two: images

When a run fires, each product photo is downloaded from the Walmart CDN,
trimmed to its content, and stored. The run summary lists a URL per item.

**Why the trim.** Retailers pad product shots with a wide white margin. Scale
that into a grid slot and you scale the padding, so the product looks small and
the image reads as sparse. Cropping to the content first means the slot is
filled by the product. The threshold matches the browser side trim that
produced the hand built draw images, so output is consistent with what came
before.

**Why the images live in Postgres.** Railway gives the container a fresh
filesystem on every deploy. Buffer fetches an image when the post SENDS, not
when it is scheduled, which can be days later, so an image that disappears on
redeploy would break a queued post exactly the way the Canva links did. Keeping
them in the database also avoids setting up a volume.

**Why the URL is a content hash.** The same bytes always produce the same URL,
and a URL can never quietly start pointing at a different picture. It also means
the files can be cached forever.

## Drawing graphics (as the code stands, 2026-12-11)

This section describes what the source does today. The stages above were
written as the service was built and are not all current.

| | Target draws | Walmart draws |
| --- | --- | --- |
| Default picture | `src/grid.js`: product photos on the cream draw canvas, drawn with sharp | `src/draw-image.js`: a Canva design per item count (1 to 8, ids in `TEMPLATES`), filled through the Canva Connect API and exported as PNG |
| Other styles, each behind a variable | `DRAW_GRAPHIC_STYLE=showcase` (`src/showcase.js`) or `premium` (`src/showcase-premium.js`) | `WALMART_GRAPHIC_STYLE=premium` (`src/showcase-premium.js`, no Canva call) |
| Product photos | Fetched from the store's listing and trimmed of their white margin (`src/image.js` `fetchAndTrim`) | The same, then padded to the template's frame (`prepareForSlot`) |
| Background removal | None in `grid` and `showcase`. In `premium`: `cutout` | None in Canva. In `premium`: `cutout` |
| Storage | `storeImage` in this service's database, served from this service's own address, so a link given to Buffer or Discord does not expire | The same. The Canva export link is only used to download the PNG once |
| Size | `fitBytes` keeps it under 3.5 MB for the app's news mirror | As exported (as drawn and `fitBytes` in `premium`) |
| Late listings | Reach the reminders (`src/target-raffle.js`); the picture is rebuilt when the lineup changes | Not handled |

### The premium design

`src/showcase-premium.js`. One design in three frames (`FORMATS`: 16:9, 1:1, 4:5).

- What is written on the picture is the draw and nothing else: the store's
  logo, the day, the headline and the products. There is no PokeFinder name,
  no line about the store and no product count (owner, 2026-12-11).
- The store's logo is the file in `assets/logos` (`target.webp`, `walmart.png`),
  supplied by the owner. It is trimmed of empty space, scaled in proportion and
  placed whole, with the same thin white outline as the products and no plate
  behind it (owner, 2026-12-11). Gaps the mark encloses, such as the ring of
  the bullseye, are white, as they are when it is printed on white. Its shapes
  and colours are never redrawn, recoloured or stretched. A store with no file
  is named in words.
- A product is cut out of its white photo background. Only background that
  reaches the edge of the photo is removed, so white inside the packaging
  stays. A shallow bite out of a white edge is put back.
- Every product gets the same thin white outline (5 px at 1920 wide) and a soft
  shadow. No product sits on a white tile.
- When the packaging is white where it meets the background (more than 35% of
  the edge pale, or more than 3% of the product put back) there is no edge to
  follow. The product is given a closed shape instead: everything between its
  own pixels along each row and column is kept and the edge is smoothed. That
  can keep a sliver of the photo's white; it never removes packaging. The
  outline covers the join. Nothing is generated or repainted.
- A photo with no white background is used whole, corners rounded, with the
  same outline.
- Products keep their proportions and get about equal area, in up to four
  rows. Past 12 the picture says "+N more in this drawing".
- The title carries the day the draw opened. Walmart adds its opening time and
  a price under each product.
- Same inputs, same bytes. `TEMPLATE_VERSION` names the design.

### What was drawn, kept for reuse

`src/graphics.js`, table `draw_graphics` (in `schema.sql`, applied at start like the rest).
Each run records every frame drawn for it, the design and version that drew it
(`premium-4`, `showcase-1`, `grid-1`, `canva-1`) and the lineup it was drawn from.

- The premium design is drawn in all three frames (16:9, 1:1, 4:5) from the same
  photos when a run announces. The older styles have the one picture.
- When a run's lineup changes and its picture is redrawn, the run's rows are
  replaced together, so a frame from the older lineup is never left beside a
  newer one.
- `GET /graphics/post/<discord message id>.json` returns the record for the run
  that message belongs to: `{ source, run, template, lineup, lineupCount,
  generatedAt, formats: { wide, square, portrait } }`, each format with `url`,
  `width`, `height`. 404 when the message is not ours or nothing was recorded.
  Public and read only. The app's backend reads it; this service calls nobody.
- Recording is tried after the picture exists. If it fails the post still has
  its picture and a line is logged.

**Nothing uses it until a variable says so.** `!showcase premium` in Discord
draws it for each open Target draw and replies with the link; it edits no post
and changes no draw. The owner approves the look before either variable is set.

## Not done yet

Stage three is Canva: five brand templates, one per item count, filled by
autofill rather than by forking a previous design. Stage four is the agent that
writes and posts. Stage five is switching from drafts to publishing.

The rule that must survive all of them: no Buffer post may ever carry a URL
that can expire. That means the image comes from this service, never from a
Canva export link.
