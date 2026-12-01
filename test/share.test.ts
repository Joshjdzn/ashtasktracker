// What another app shares arrives in many shapes (Android's share sheet, a
// browser, a notes app): the first real words become the title, everything
// else, the link included, goes in the notes, and nothing is repeated.
import { describe, expect, it } from 'vitest';
import { sharedText } from '../client/src/share';

describe('shared text', () => {
  it.each([
    ['a title and a link', ['Great article', null, 'https://example.com/a'], { line: 'Great article', notes: 'https://example.com/a' }],
    ['the link inside the text', [null, 'Great article https://example.com/a', null], { line: 'Great article', notes: 'https://example.com/a' }],
    ['only a link', [null, 'https://example.com/a', null], { line: 'https://example.com/a', notes: '' }],
    ['several lines', [null, 'Buy the drill\nThe 18V one\nhttps://shop.example/x', null], { line: 'Buy the drill', notes: 'The 18V one\nhttps://shop.example/x' }],
    ['the title repeated in the text', ['Recipe', 'Recipe\nhttps://food.example/r', ''], { line: 'Recipe', notes: 'https://food.example/r' }],
    ['spaces and line breaks in a title', ['  Call   the\nplumber ', null, null], { line: 'Call the plumber', notes: '' }],
    ['nothing at all', [null, null, null], { line: '', notes: '' }],
  ] as const)('%s', (_, [title, text, url], want) => {
    expect(sharedText(title, text, url)).toEqual(want);
  });
  it('keeps a long title to 200 characters', () => {
    expect(sharedText('x'.repeat(500), null, null).line).toHaveLength(200);
  });
});
