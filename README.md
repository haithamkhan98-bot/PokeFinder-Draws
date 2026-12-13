# PokeFinder Walmart draw automation

**Startup can publish to members.** Check DEPLOY.md and destination flags before running.
For offline checks use `npm ci --ignore-scripts` and `node --test --test-concurrency=1 test/*.test.js` without service credentials.

### Discord scheduler rollout
Stop old schedulers before switching versions. Apply the additive schema.sql using the existing migration procedure, then start the new scheduler. Never run a legacy scheduler against held attempts.
A claim that never started expires after 90 seconds. A started attempt is held until confirmed or explicitly refused. Inspect discord_posts and target_discord_posts for attempted_at older than five minutes with posted_at null. Compare channel, run, slot and time against Discord. Record verified message ID and posted time if found. Only after proving absence and stopping the old sender may an operator clear attempted_at and claim fields for that one row. Leave uncertain rows held. Five refused attempts require review. Before rollback pause dispatch and reconcile held rows. Keep additive columns.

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
