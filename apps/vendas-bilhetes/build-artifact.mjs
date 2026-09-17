/* Monta a versão de arquivo único do app (artefato claude.ai) a partir
   dos mesmos styles.css e app.js usados pela versão instalável.
   Uso: node build-artifact.mjs  ->  dist/bilhete-premiado.html */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(base, 'styles.css'), 'utf8');
const js = readFileSync(join(base, 'app.js'), 'utf8');

const html = `<title>Bilhete Premiado</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@600;700&family=Karla:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500&display=swap">
<style>
html, body { height: 100%; }
${css}</style>
<div id="root"></div>
<script>
${js}</script>
`;

mkdirSync(join(base, 'dist'), { recursive: true });
writeFileSync(join(base, 'dist', 'bilhete-premiado.html'), html);
console.log('dist/bilhete-premiado.html  ' + (html.length / 1024).toFixed(1) + ' KB');
