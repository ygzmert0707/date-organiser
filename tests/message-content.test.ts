import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isSafeExternalUrl, MessageContent } from '../app/message-content';

function render(content: string) {
  return renderToStaticMarkup(React.createElement(MessageContent, { content }));
}

test('renders parenthesized Markdown links as clickable absolute HTTP(S) links', () => {
  const html = render('Try ([lvls.co.uk](https://www.lvls.co.uk/board-game-cafe)) this weekend.');

  assert.match(html, /<a href="https:\/\/www\.lvls\.co\.uk\/board-game-cafe" target="_blank" rel="noopener noreferrer">lvls\.co\.uk<\/a>/);
});

test('renders headings, inline emphasis, and multi-line Unicode and Markdown lists', () => {
  const html = render('### Ideas\n\n• Visit **LVLS** on Saturday.\n  Check the opening times first.\n- Get coffee\n- Play a game');

  assert.match(html, /<h3>Ideas<\/h3>/);
  assert.match(html, /<ul>\s*<li>Visit <strong>LVLS<\/strong> on Saturday\.\s+Check the opening times first\.<\/li>\s*<li>Get coffee<\/li>\s*<li>Play a game<\/li>\s*<\/ul>/);
});

test('keeps legacy standalone bold headings and bold prose readable', () => {
  const html = render('**A plan for Saturday**\n\n**LVLS** is good on **Saturday**.');

  assert.match(html, /<h3>A plan for Saturday<\/h3>/);
  assert.match(html, /<p><strong>LVLS<\/strong> is good on <strong>Saturday<\/strong>\.<\/p>/);
});

test('does not create links for unsafe schemes or render raw HTML and remote images', () => {
  const html = render('[unsafe](javascript:alert%281%29)\n\n<img src="https://example.com/image.png" />\n\n<script>alert(1)</script>');

  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /<img\b|<script\b/i);
  assert.doesNotMatch(html, /src="https:\/\/example\.com\/image\.png"/i);
  assert.match(html, /unsafe/);
});

test('accepts only absolute HTTP(S) URLs for assistant and saved source links', () => {
  assert.equal(isSafeExternalUrl('https://www.lvls.co.uk/board-game-cafe'), true);
  assert.equal(isSafeExternalUrl('http://example.com/path'), true);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
  assert.equal(isSafeExternalUrl('//example.com/path'), false);
  assert.equal(isSafeExternalUrl('/relative/path'), false);
});
