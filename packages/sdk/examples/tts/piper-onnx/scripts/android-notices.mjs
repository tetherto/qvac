// Preserve the notices of modules actually present in the generated Bare bundle.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import Bundle from 'bare-bundle'

const [bundlePath, out] = process.argv.slice(2)
const bundle = Bundle.from(await readFile(bundlePath))
const roots = new Set()
for (const name of Object.keys(bundle.files)) {
  const parts = name.split('/')
  const i = parts.lastIndexOf('node_modules')
  if (i < 0) continue
  roots.add(parts.slice(1, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join('/'))
}
const notices = []
const noticeFile = /^(licen[sc]e|copying|notice|copyright|third[-_ ]?party)/i
async function collect(dir, root) {
  for (const file of await readdir(dir, { withFileTypes: true })) {
    if (file.name === 'node_modules' || file.name === '.git') continue
    const name = path.join(dir, file.name)
    if (file.isDirectory()) await collect(name, root)
    if (
      file.isFile() &&
      noticeFile.test(file.name) &&
      !/\.(js|ts|json|map|cc|h|so|bare)$/.test(file.name)
    ) {
      notices.push(path.relative(root, name), await readFile(name, 'utf8'))
    }
  }
}
for (const dir of Array.from(roots).sort()) {
  const pkg = JSON.parse(await readFile(path.join(dir, 'package.json')))
  notices.push(
    `\n${pkg.name}@${pkg.version} — ${pkg.license}`,
    typeof pkg.author === 'string' ? pkg.author : (pkg.author?.name ?? '')
  )
  const start = notices.length
  await collect(dir, dir)
  if (start === notices.length) {
    // These locked package archives give their license in metadata or the README.
    // The upstream QVAC NOTICE includes the text of each applicable license.
    if (!['corestore', 'noise-curve-ed', 'varint'].includes(pkg.name)) {
      throw Error(`Review notices for ${pkg.name}`)
    }
    const readme = (await readdir(dir)).find((s) => /^readme/i.test(s))
    if (readme) {
      const text = await readFile(path.join(dir, readme), 'utf8')
      const section = text.match(/^#+\s+licen[sc]e\b[^]*$/im)
      if (section) notices.push(section[0])
    }
  }
}
await writeFile(out, notices.join('\n\n'))
