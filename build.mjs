import { build } from 'esbuild'
import { zipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const root = 'modules/town-fish/'
const pkg = JSON.parse(readFileSync(root + 'package.json'))
const tag = `aurabot-plugin-town-fish-v${pkg.version}`
await build({
  entryPoints: ['panel.jsx'],
  format: 'iife',
  globalName: 'Panel',
  bundle: true,
  outfile: root + 'dist/panel.js',
  charset: 'utf8',
  target: 'es2022',
  footer: { js: 'return Panel.default;' },
})
const files = {}
for (const path of [
  'package.json',
  'lib/index.js',
  'lib/town.js',
  'dist/panel.js',
  'README.md',
  'LICENSE',
]) {
  const text = readFileSync(['README.md', 'LICENSE'].includes(path) ? path : root + path, 'utf8')
  files[path] = Buffer.from(text.replaceAll('\r\n', '\n'))
}
const bytes = zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) })
mkdirSync('dist', { recursive: true })
writeFileSync(`dist/${tag}.zip`, bytes)
const artifact = {
  url: `https://github.com/accomplish07zrh-eng/dsh-aurabot-town/releases/download/${tag}/${tag}.zip`,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
}
const ledger = JSON.stringify({ [pkg.name]: { version: pkg.version, artifact } }, null, 2) + '\n'
writeFileSync('dist/versions.json', ledger)
console.log(tag, artifact.sha256, bytes.length)
