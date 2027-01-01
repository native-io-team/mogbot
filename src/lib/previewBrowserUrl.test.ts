/** The address "Open in browser" hands the user's browser: only one the app really has. */
import { describe, expect, it } from 'vitest';
import { previewBrowserUrl } from './previewUrl';

describe('previewBrowserUrl', () => {
  it('is the dev server’s own origin and the page on show', () => {
    expect(previewBrowserUrl('http://localhost:4210', '/pricing?plan=pro#faq')).toBe(
      'http://localhost:4210/pricing?plan=pro#faq'
    );
    expect(previewBrowserUrl('http://localhost:4210/old', '/')).toBe('http://localhost:4210');
  });

  it('is nothing when the app has no address, or one a browser can’t open', () => {
    expect(previewBrowserUrl(undefined, '/')).toBeNull();
    expect(previewBrowserUrl('', '/pricing')).toBeNull();
    expect(previewBrowserUrl('not a url', '/')).toBeNull();
    expect(previewBrowserUrl('asset://localhost/site/index.html', '/')).toBeNull();
  });

  it('never follows a location off the site', () => {
    expect(previewBrowserUrl('http://localhost:4210', '//evil.example/x')).toBe(
      'http://localhost:4210'
    );
    expect(previewBrowserUrl('http://localhost:4210', 'https://evil.example')).toBe(
      'http://localhost:4210'
    );
  });
});
