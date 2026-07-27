const fs = require('fs')
const https = require('https')
const path = require('path')

const ASSET_DIR = path.resolve(__dirname, '../src/assets/poe')
const REQUEST_HEADERS = {
  Accept: 'application/json',
  Referer: 'https://pathofexile.tw/trade',
  'User-Agent': 'Mozilla/5.0 rchin-poe-trade-data-updater/1.0'
}

async function fetchJson(url) {
  let lastError
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await new Promise((resolve, reject) => {
        const request = https.get(url, { headers: REQUEST_HEADERS }, response => {
          const chunks = []
          response.on('data', chunk => chunks.push(chunk))
          response.on('end', () => {
            const contentType = response.headers['content-type'] || ''
            if (
              response.statusCode < 200 ||
              response.statusCode >= 300 ||
              !contentType.includes('application/json')
            ) {
              reject(new Error(
                `${url} returned HTTP ${response.statusCode} ` +
                `(${contentType || 'unknown type'})`
              ))
              return
            }
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            } catch (error) {
              reject(error)
            }
          })
        })
        request.setTimeout(30000, () => {
          request.destroy(new Error(`${url} timed out`))
        })
        request.on('error', reject)
      })
    } catch (error) {
      lastError = error
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, attempt * 1500))
      }
    }
  }
  throw lastError
}

function writeJson(filename, data) {
  const target = path.join(ASSET_DIR, filename)
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const json = JSON.stringify(data, null, 4).replace(/\n/g, eol)
  fs.writeFileSync(target, `${json}${eol}`, 'utf8')
}

function createDuplicateStats(stats) {
  const explicit = stats.result.find(group => group.id === 'explicit')
  if (!explicit) {
    throw new Error('The stats response does not contain an explicit group')
  }

  const idsByText = new Map()
  const result = []
  const allIds = []

  for (const entry of explicit.entries) {
    const ids = idsByText.get(entry.text) || new Set()
    ids.add(entry.id)
    idsByText.set(entry.text, ids)

    // Keep the historical file format consumed by Home.vue.
    if (ids.size > 1) {
      result.push({
        ids: Array.from(ids),
        text: entry.text,
        count: ids.size
      })
      allIds.push(...ids)
    }
  }

  return { result, allIds }
}

function createPoedbTranslations(globalItems, twItems, previousTranslations) {
  const twGroups = new Map(twItems.result.map(group => [group.id, group]))
  const translations = new Map()

  function add(type, us, lang) {
    if (!us || !lang || us === lang) return
    translations.set(`${type}\0${us}`, { type, us, lang })
  }

  // The trade API does not expose item-filter class names, so retain PoEDB's
  // existing records as fallbacks and refresh safely aligned API groups.
  for (const entry of previousTranslations.data) {
    add(entry.type, entry.us, entry.lang)
  }

  for (const globalGroup of globalItems.result) {
    const twGroup = twGroups.get(globalGroup.id)
    if (!twGroup) {
      throw new Error(`Taiwan item data is missing group "${globalGroup.id}"`)
    }
    if (globalGroup.entries.length !== twGroup.entries.length) {
      console.warn(
        `Skipping translation alignment for "${globalGroup.id}": ` +
        `${globalGroup.entries.length} global entries vs ` +
        `${twGroup.entries.length} TW entries`
      )
      continue
    }

    globalGroup.entries.forEach((entry, index) => {
      const twEntry = twGroup.entries[index]
      const baseType = globalGroup.id === 'monster' ? 'Monster' : 'BaseType'
      add(baseType, entry.type, twEntry.type)
      if (entry.name || twEntry.name) add('Unique', entry.name, twEntry.name)
    })
  }

  const data = Array.from(translations.values())
  return {
    thanks: '非常感謝 poedb 提供翻譯表；3.29 搜尋項目由官方交易 API 同步',
    code: 200,
    size: data.length,
    data
  }
}

async function main() {
  const [twItems, twStats, globalItems] = await Promise.all([
    fetchJson('https://pathofexile.tw/api/trade/data/items'),
    fetchJson('https://pathofexile.tw/api/trade/data/stats'),
    fetchJson('https://www.pathofexile.com/api/trade/data/items')
  ])

  const previousTranslations = JSON.parse(
    fs.readFileSync(path.join(ASSET_DIR, 'poedb-tw.json'), 'utf8')
  )
  const poedbTranslations = createPoedbTranslations(
    globalItems,
    twItems,
    previousTranslations
  )

  writeJson('items.json', twItems)
  writeJson('stats.json', twStats)
  writeJson('poedb-tw.json', poedbTranslations)
  writeJson('duplicateStats.json', createDuplicateStats(twStats))

  const countEntries = data =>
    data.result.reduce((sum, group) => sum + group.entries.length, 0)

  console.log(`items.json: ${countEntries(twItems)} entries`)
  console.log(`stats.json: ${countEntries(twStats)} entries`)
  console.log(`poedb-tw.json: ${poedbTranslations.size} translations`)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
