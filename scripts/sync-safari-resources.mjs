import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const distDir = path.join(rootDir, '.output', 'safari-mv3')
const xcodeResourcesDir = path.join(rootDir, 'apple', 'PolyBLE', 'Shared (Extension)', 'Resources')
const xcprojPath = path.join(rootDir, 'apple', 'PolyBLE', 'PolyBLE.xcodeproj', 'project.xcproj')
const pkgPath = path.join(rootDir, 'package.json')

const requiredFiles = [
  'manifest.json',
  'background.js',
  'popup.html',
  'content-scripts/polyfill.js',
  'content-scripts/bridge.js',
]

if (!existsSync(distDir)) {
  console.error(`[sync-safari] Missing build output at ${distDir}. Run "pnpm build" first.`)
  process.exit(1)
}

for (const rel of requiredFiles) {
  const full = path.join(distDir, rel)
  if (!existsSync(full)) {
    console.error(`[sync-safari] Expected built file missing: ${full}`)
    process.exit(1)
  }
}

// Replace built web extension resources cleanly so stale hashed chunks never linger
rmSync(xcodeResourcesDir, { recursive: true, force: true })
mkdirSync(xcodeResourcesDir, { recursive: true })
cpSync(distDir, xcodeResourcesDir, { recursive: true })

// Keep MARKETING_VERSION in project.xcproj in sync with package.json
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
if (typeof pkg.version === 'string' && existsSync(xcprojPath)) {
  const xcproj = readFileSync(xcprojPath, 'utf8')
  const updated = xcproj.replace(
    /"MARKETING_VERSION":\s*"[^"]*"/g,
    `"MARKETING_VERSION": "${pkg.version}"`,
  )
  if (updated !== xcproj) {
    writeFileSync(xcprojPath, updated)
  }
}

console.log(`[sync-safari] Synced ${distDir} -> ${xcodeResourcesDir} (v${pkg.version})`)
