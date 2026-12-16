import { renderToStaticMarkup } from 'react-dom/server';
import { TriangleAlert } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { NoteCard } from '../components/moth/note-card';

describe('NoteCard', () => {
  // An error can carry a 66-character address with no break point. As a flex
  // child that cannot shrink or wrap, it pushed the card past the panel.
  it('lets a long unbroken string wrap inside the card', () => {
    const html = renderToStaticMarkup(
      <NoteCard variant="error" icon={TriangleAlert}>
        {`generating DUST to ${'73'.repeat(33)}.`}
      </NoteCard>,
    );
    const text = html.match(/<p class="([^"]*)"/)![1]!.split(' ');
    expect(text).toContain('min-w-0');
    expect(text).toContain('[overflow-wrap:anywhere]');
  });
});
