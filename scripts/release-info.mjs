// Writes dist/update.json, which tells installed copies of Rivulet that this version exists.
// Upload it to the website together with the installer.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const file = `Rivulet-Setup-${version}.exe`
const hash = createHash('sha256')
for await (const chunk of createReadStream(join(root, 'dist', file))) hash.update(chunk)
const notes = (await readFile(join(root, 'release-notes.txt'), 'utf8')).trim().replaceAll('\r\n', '\n')
await writeFile(join(root, 'dist', 'update.json'), `${JSON.stringify({ version, file, sha256: hash.digest('hex'), notes }, null, 2)}\n`)
console.log(`dist/update.json announces ${file}`)
