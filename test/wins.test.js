import test from 'node:test';
import assert from 'node:assert/strict';
import { discordWinsPost, WINS_LINK } from '../src/copy.js';

test('the member wins post reads as HK wrote it, role first, purchase history link last', () => {
  const post = discordWinsPost({ role: '<@&1364731731080384633>', link: 'https://howl.link/abc' });
  assert.equal(post, [
    '# Walmart Draw Wins Going Out Now',
    '',
    '<@&1364731731080384633> Keep an eye on your inboxes, wins are starting to go out now. '
    + 'Expect wins to continue going out over the next few hours. '
    + "You can also check your purchase history to see if you've won!",
    '',
    '## Check Purchase History: [Walmart Purchase History](https://howl.link/abc)',
  ].join('\n'));
});

test('with no Discord link set, it falls back to the wins tweet link', () => {
  assert.match(discordWinsPost({ role: '@PokeFinder+' }), new RegExp(WINS_LINK.replace(/[.?/]/g, '\\$&')));
});

test('no dashes in the copy', () => {
  const post = discordWinsPost({ role: '@PokeFinder+', link: 'https://x.y/z' });
  assert.doesNotMatch(post.replace(/\(https?:[^)]*\)/g, ''), /[-–—]/);
});

test('the Target wins post lists the most recent draw, new releases first, and pings the role', async () => {
  const { targetWinsPost } = await import('../src/target-copy.js');
  const text = targetWinsPost({
    role: '<@&1364731731080384633>',
    items: [
      { postName: '30th Celebration Mew Figure Collection', set: '30th Celebration', link: 'https://howl.link/mew', classification: 'pokemon' },
      { postName: 'Unova Heavy Hitters Premium Collection', link: 'https://howl.link/unova', classification: 'pokemon', newRelease: true },
    ],
  });
  assert.equal(text, [
    '# Target Raffle Wins Going Out!',
    '',
    '<@&1364731731080384633> Keep an eye on your emails, Target raffle wins are already starting to go out.',
    '',
    '- [Unova Heavy Hitters Premium Collection](https://howl.link/unova)',
    '- [30th Celebration Mew Figure Collection](https://howl.link/mew)',
  ].join('\n'));
  assert.doesNotMatch(targetWinsPost({ items: [] }), /\n- /, 'no list when no draw is known');
});

test('a list given with !targetwins keeps the order given, and needs no close time', async () => {
  const { targetWinsPost } = await import('../src/target-copy.js');
  const { parseDrawCommand } = await import('../src/target-manual.js');
  const parsed = parseDrawCommand('\n1013645543\n1010892074\n1012793603');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.items.map((i) => i.tcin), ['1013645543', '1010892074', '1012793603']);
  const text = targetWinsPost({
    keepOrder: true,
    items: [
      { postName: 'Mega Forces Tin Darkrai ex', link: 'a', classification: 'pokemon' },
      { postName: '30th Celebration Binder Collection', set: '30th Celebration', link: 'b', classification: 'pokemon' },
    ],
  });
  assert.match(text, /- \[Mega Forces Tin Darkrai ex\]\(a\)\n- \[30th Celebration Binder Collection\]\(b\)$/);
});
