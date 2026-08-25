/**
 * Smoke test: serve the repo, render each example page in headless Chrome, and
 * assert every widget rendered LIVE DATA from its upstream source.
 *
 * Run with `npm test`. It hits the real USGS and Open-Meteo APIs, so it needs
 * network access and it can legitimately fail if a gauge is offline.
 *
 * Note the assertion. The naive check (`shadowRoot.textContent`) passes on a
 * completely empty card, because the injected <style> block is most of that
 * string. So this reads the rendered elements with <style> excluded and requires
 * a digit, since every real reading has one: cfs, ft, wave height, a date.
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' }

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(req.url.split('?')[0])
    const buf = await readFile(join(ROOT, path))
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'text/plain' })
    res.end(buf)
  } catch {
    res.writeHead(404).end('not found')
  }
})
await new Promise((r) => server.listen(4599, r))

const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] })
let failures = 0

for (const [file, selector] of [
  ['/examples/river-gauge.html', '.goh-river-gauge'],
  ['/examples/surf-forecast.html', '.goh-surf-forecast'],
]) {
  const page = await browser.newPage()
  const errors = []
  const notFound = []
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)))
  page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text().slice(0, 120)))
  page.on('response', (r) => r.status() === 404 && notFound.push(r.url()))

  await page.goto('http://127.0.0.1:4599' + file, { waitUntil: 'networkidle2', timeout: 45000 })
  await new Promise((r) => setTimeout(r, 7000))

  const report = await page.evaluate((sel) => {
    return [...document.querySelectorAll(sel)].map((el) => {
      const root = el.shadowRoot
      let text = null
      if (root) {
        // Clone, drop <style>, then read. This is the difference between
        // "a shadow root exists" and "the visitor sees a reading".
        const clone = document.createElement('div')
        for (const child of root.children) {
          if (child.tagName !== 'STYLE') clone.appendChild(child.cloneNode(true))
        }
        text = clone.textContent.replace(/\s+/g, ' ').trim()
      }
      return {
        name: el.getAttribute('data-name'),
        variant: el.getAttribute('data-variant') || 'default',
        shadow: !!root,
        text,
      }
    })
  }, selector)

  console.log(`\n${file}`)
  for (const r of report) {
    const hasData = !!r.text && /\d/.test(r.text) && r.text.length > 10
    if (!hasData) failures++
    console.log(`  ${hasData ? 'OK  ' : 'FAIL'} ${r.name} [${r.variant}] :: ${(r.text || '(empty)').slice(0, 100)}`)
  }
  if (notFound.length) console.log('  404s: ' + [...new Set(notFound)].join(', '))
  if (errors.length) for (const e of [...new Set(errors)].slice(0, 4)) console.log('  err: ' + e)
  await page.close()
}

await browser.close()
server.close()
console.log(failures ? `\n${failures} FAILURE(S)` : '\nall widgets rendered live data')
process.exit(failures ? 1 : 0)
