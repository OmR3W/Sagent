import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_LINK, LOCAL_URL, linkBare } from './links.ts';

test('PANEL_LINK accepts local targets', () => {
  for (const u of [
    'C:\\a\\b.html',
    'C:/a/b.html',
    '/home/x.html',
    'file:///C:/a.html',
    'sagent-preview://local/C:/a.html',
    'http://localhost:5173',
    'http://127.0.0.1:8080/x',
    'http://[::1]:3000',
  ])
    assert.ok(PANEL_LINK.test(u), u);
});
test('PANEL_LINK rejects remote and look-alike hosts', () => {
  for (const u of ['https://example.com', 'http://localhost.evil.com', 'javascript:alert(1)', 'mailto:a@b.c']) assert.ok(!PANEL_LINK.test(u), u);
});
test('linkBare wraps bare local URLs and trims trailing punctuation', () => {
  assert.equal(linkBare('Aç: file:///C:/x/a.html.'), 'Aç: <file:///C:/x/a.html>.');
  assert.equal(linkBare('http://localhost:5173 çalışıyor'), '<http://localhost:5173> çalışıyor');
});
test('linkBare leaves fenced code and remote URLs alone', () => {
  const md = '```\nfile:///C:/a.html\n```\nhttps://example.com';
  assert.equal(linkBare(md), md);
});
test('LOCAL_URL matches only a whole local URL', () => {
  assert.ok(LOCAL_URL.test('http://localhost:3000/a'));
  assert.ok(!LOCAL_URL.test('see http://localhost:3000'));
});
