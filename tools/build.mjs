// Builds index.html: the HTML parts plus the browser-lab simulator bundle.
import { readFileSync, writeFileSync } from 'node:fs';
import { simBundle } from './lib.mjs';
const root = new URL('..', import.meta.url).pathname;
const part = (f) => readFileSync(root + 'src/' + f, 'utf8');
const html = ['a-shell.html', 'b-modules.html', 'c-exams1.html', 'd-exams2.html', 'e-templates.html'].map(part).join('');
const sim = `<script>\n${simBundle()}\n${part('sim/90-ui.js')}\n</script>\n`;
let out = html + sim + part('f-app.html');
out = out.replace('<title>', '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="description" content="Hands-on RHCSA (EX200) practice: six graded mock exams on your own RHEL VMs or in a browser lab with nothing to install.">\n<title>');
writeFileSync(root + 'index.html', out.replace('<div class="toast"', '<div class="toast"'));
console.log('index.html', (out.length / 1024).toFixed(0) + ' KiB');
