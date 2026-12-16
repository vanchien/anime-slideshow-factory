/**
 * Rewrite ASS with larger font / no markdown, delete scene videos so next Tạo video re-encodes.
 *   node scripts/refresh-subs-and-force-rerender.mjs
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const userData = join(process.env.APPDATA || '', 'Anime Slideshow Factory')
const library = join(userData, 'library')

function sanitize(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s{0,3}#{1,6}\s+/, '').trim())
    .filter(Boolean)
    .join('\\N')
}

function rewriteAss(path) {
  const raw = readFileSync(path, 'utf8')
  const font =
    existsSync(join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'YuGothB.ttc')) ||
    existsSync(join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'YuGothM.ttc'))
      ? 'Yu Gothic'
      : existsSync(join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'NotoSansJP-Regular.otf'))
        ? 'Noto Sans JP'
        : 'MS Gothic'
  const style = `Style: Default,${font},72,&H00FFFFFF,&H004AD5FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,6,3,2,80,80,110,1`
  const lines = raw.split(/\r?\n/)
  const out = []
  for (const line of lines) {
    if (line.startsWith('Style: Default,')) {
      out.push(style)
      continue
    }
    if (line.startsWith('Dialogue:')) {
      const idx = line.indexOf(',,0,0,0,,')
      if (idx >= 0) {
        const head = line.slice(0, idx + ',,0,0,0,,'.length)
        const text = sanitize(line.slice(idx + ',,0,0,0,,'.length).replace(/\\N/g, '\n'))
        out.push(`${head}${text}`)
        continue
      }
    }
    out.push(line)
  }
  writeFileSync(path, `${out.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
}

function walk(dir, visit) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name)
    if (name.isDirectory()) walk(full, visit)
    else visit(full)
  }
}

let ass = 0
let removed = 0
walk(library, (file) => {
  if (file.endsWith('subtitle_ja.ass')) {
    rewriteAss(file)
    ass += 1
  }
  if (/(scene|chapter|episode)(\.part)?\.mp4$/i.test(file.replace(/\\/g, '/'))) {
    rmSync(file, { force: true })
    removed += 1
  }
})
console.log(JSON.stringify({ assUpdated: ass, videosRemoved: removed }, null, 2))
