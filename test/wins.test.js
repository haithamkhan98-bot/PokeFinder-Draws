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
