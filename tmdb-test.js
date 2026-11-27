// Quick check of the TMDB lookup:  node tmdb-test.js "<title>" [year] [season] [episode]
const path = require('path')
const config = require('config')
const {Tmdb} = require('./packages/tmdb.js')

const [title, year, season, episode] = process.argv.slice(2)
if (!title) {
    console.log('Usage: node tmdb-test.js "<title>" [year] [season] [episode]')
    process.exit(1)
}

const options = JSON.parse(JSON.stringify(config.get('tmdb')))
const tmdb = new Tmdb({
    ...options,
    enabled: true,
    requireYear: Boolean(year),
    cacheDir: path.resolve(__dirname, options.cacheDir)
})

tmdb.lookup({ title, year, season, episode, isSeries: Boolean(episode) }).then(result => {
    if (result) console.log(result)
    else console.log(tmdb.lastError ? `Error: ${tmdb.lastError}` : 'Not found')
})
