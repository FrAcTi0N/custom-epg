'use strict'

// TMDB (themoviedb.org) lookup by title: localized descriptions, episodes, credits, images.
// Every failure here is non-fatal, the EPG is generated without TMDB data.
// This product uses the TMDB API but is not endorsed or certified by TMDB.

const axios = require('axios')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const DEFAULTS = {
    enabled: false,
    apiKey: '',
    language: 'cs-CZ',
    updateInfo: true,
    replaceDescription: true,
    poster: 'always',
    imageShape: 'landscape',
    episodeImage: 'backdrop',
    backdropSize: 'w780',
    posterSize: 'w500',
    channelLogoFallback: true,
    maxDirectors: 3,
    maxActors: 5,
    directorsLabel: 'Directed by: ',
    creatorsLabel: 'Created by: ',
    actorsLabel: 'Actors: ',
    requireYear: true,
    minDurationMinutes: 20,
    skipChannels: [],
    skipGenres: [],
    skipTitles: [],
    cacheDays: 14,
    missCacheDays: 3,
    cacheDir: './cache-tmdb',
    requestDelayMs: 50,
    timeoutMs: 10000,
    maxFailures: 5,
    endpoint: 'https://api.themoviedb.org/3',
    imageEndpoint: 'https://image.tmdb.org/t/p/'
}

// TMDB genre id -> category names already used in genres.json (understood by tvheadend)
const KODI_GENRES = {
    16: 'Cartoons/Puppets',
    99: 'Documentary',
    35: 'Comedy',
    10749: 'Romance',
    28: 'Adventure / Western / War',
    12: 'Adventure / Western / War',
    37: 'Adventure / Western / War',
    10752: 'Adventure / Western / War',
    10759: 'Adventure / Western / War',
    10751: "Children's/Youth programmes",
    10762: "Children's/Youth programmes",
    10402: 'Music/Ballet/Dance',
    10764: 'Show/game show',
    10767: 'Show/game show',
    10763: 'News/current affairs'
}

function normalize(text) {
    return String(text || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
}

/**
 * Cuts text to a maximum size in UTF-8 bytes (Czech characters take 2 bytes),
 * preferably at the end of a sentence or a word.
 */
function limitText(text, maxBytes) {
    text = String(text || '')
    if (!maxBytes || Buffer.byteLength(text) <= maxBytes) return text
    const ellipsis = '...'
    let cut = ''
    let size = ellipsis.length
    for (const char of text) { // iterates whole code points
        size += Buffer.byteLength(char)
        if (size > maxBytes) break
        cut += char
    }
    const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
    if (sentence > cut.length * 0.6) return cut.slice(0, sentence + 1)
    const word = cut.lastIndexOf(' ')
    if (word > cut.length * 0.6) cut = cut.slice(0, word)
    return maxBytes < ellipsis.length ? '' : cut.replace(/[\s,;:\-–]+$/, '') + ellipsis
}

/** first line + body + credit lines within the limit, the body is shortened first */
function buildDescription(head, body, tail, maxBytes) {
    const fixed = [head, ...tail].filter(Boolean)
    const used = fixed.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)
    if (body && maxBytes) {
        const available = maxBytes - used
        body = available > 20 ? limitText(body, available) : ''
    }
    return limitText([head, body, ...tail].filter(Boolean).join('\n'), maxBytes)
}

/**
 * Builds search variants from an EPG title.
 * seriesOnly variants are shortened titles, those may only match a series -
 * otherwise "Rocky II" would happily match "Rocky".
 */
function titleVariants(rawTitle) {
    const variants = []
    const add = (title, seriesOnly) => {
        title = title.replace(/\s+/g, ' ').replace(/[\s:,.\-–]+$/, '').trim()
        if (title.length > 1 && !variants.some(v => normalize(v.title) === normalize(title))) {
            variants.push({ title, seriesOnly })
        }
    }

    let episodeMarker = false
    let clean = String(rawTitle || '')
        .replace(/\s*\(\s*\d+\s*%\s*\)/g, '') // rating
        .replace(/\s*\((?:repríza|premiéra|P|R)\)/gi, '')
    clean = clean.replace(/\s*(?:\(\s*\d{1,4}(?:\s*[\/,+\-]\s*\d{1,4})*\s*\)|\bS\d{1,2}\s?E\d{1,4}\b)/gi, () => {
        episodeMarker = true
        return ''
    })
    add(clean, false)

    const withoutSeason = clean.replace(/\s+(?:[IVX]{1,5}|\d{1,2})\.?$/, '')
    if (withoutSeason !== clean) add(withoutSeason, true)

    const prefix = clean.split(/:\s+|\s+[-–]\s+/)[0]
    if (prefix !== clean) {
        add(prefix, true)
        add(prefix.replace(/\s+(?:[IVX]{1,5}|\d{1,2})\.?$/, ''), true)
    }

    return { variants, episodeMarker }
}

const yearOf = date => parseInt(String(date || '').slice(0, 4), 10) || null

function yearMatches(type, item, year) {
    const start = yearOf(type === 'movie' ? item.release_date : item.first_air_date)
    if (!start || !year) return false
    if (type === 'movie') return Math.abs(start - year) <= 1
    // search results do not tell when a series ended, details do
    const end = item.in_production === false ? yearOf(item.last_air_date) || start : new Date().getFullYear()
    return year >= start - 1 && (item.in_production === undefined || year <= end + 1)
}

const unique = list => [...new Set(list.filter(Boolean))]
const directorsOf = crew => unique((crew || []).filter(p => p.job === 'Director').map(p => p.name))

class Tmdb {
    constructor(options = {}, http = axios) {
        this.options = { ...DEFAULTS, ...options }
        this.options.apiKey = this.options.apiKey || process.env.TMDB_API_KEY || ''
        this.http = http
        this.failures = 0
        this.disabled = false
        this.lastRequest = 0
        this.memory = new Map()
        this.stats = { matched: 0, episodes: 0, notFound: 0, errors: 0, skipped: 0 }
        this.lastError = null
        if (this.options.enabled) {
            fs.mkdirSync(this.options.cacheDir, { recursive: true })
            if (!this.options.apiKey) {
                this.disabled = true
                this.lastError = 'TMDB apiKey is not set (config/local.toml or TMDB_API_KEY)'
            }
        }
    }

    shouldSkip({ title, channelId, channelName, genres, durationMinutes }) {
        const o = this.options
        if (!title) return true
        const skipChannels = o.skipChannels.map(normalize)
        if ([channelId, channelName].some(c => c && skipChannels.includes(normalize(c)))) return true
        if (durationMinutes && durationMinutes < o.minDurationMinutes) return true
        const skipGenres = o.skipGenres.map(normalize)
        if ((genres || []).some(g => skipGenres.includes(normalize(g)))) return true
        const t = normalize(title)
        return o.skipTitles.some(s => t.includes(normalize(s)))
    }

    /**
     * @param {Object} query
     * @param {string} query.title EPG title
     * @param {number|string} [query.year]
     * @param {string[]} [query.altTitles] original / foreign titles
     * @param {string[]} [query.directors] used to confirm a match
     * @param {boolean} [query.isSeries]
     * @param {number|string} [query.season]
     * @param {number|string} [query.episode]
     * @returns {Promise<Object|null>} null if not found or TMDB is unavailable
     */
    async lookup(query) {
        if (!this.options.enabled || this.disabled) return null
        if (this.shouldSkip(query)) {
            this.stats.skipped++
            return null
        }
        const year = parseInt(query.year, 10) || null
        const directors = (query.directors || []).map(normalize).filter(Boolean)
        if (!year && !directors.length && this.options.requireYear) {
            this.stats.skipped++
            return null
        }

        const key = JSON.stringify(['match', this.options.language, normalize(query.title), year,
            directors, (query.altTitles || []).map(normalize), !!query.isSeries, this.options.requireYear])
        try {
            let entry = this._readCache(key)
            if (!entry) {
                const match = await this._find(query, year, directors)
                entry = this._writeCache(key, { match }, match ? this.options.cacheDays : this.options.missCacheDays)
            }
            const detail = entry.match && await this._details(entry.match.type, entry.match.id)
            if (!detail) {
                this.stats.notFound++
                return null
            }
            const episode = entry.match.type === 'tv' ? await this._episode(detail, query, year) : null
            this.stats.matched++
            if (episode) this.stats.episodes++
            return this._toResult(entry.match.type, detail, episode)
        } catch (e) {
            this.stats.errors++
            this.lastError = e.message
            return null
        }
    }

    async _find(query, year, directors) {
        const { variants, episodeMarker } = titleVariants(query.title)
        const isSeries = !!query.isSeries || episodeMarker
        for (const alt of query.altTitles || []) {
            for (const v of titleVariants(alt).variants) {
                if (!variants.some(x => normalize(x.title) === normalize(v.title))) variants.push(v)
            }
        }

        for (const variant of variants.slice(0, 6)) {
            for (const type of isSeries ? ['tv', 'movie'] : ['movie', 'tv']) {
                if (variant.seriesOnly && type !== 'tv') continue
                const data = await this._request(`/search/${type}`, { query: variant.title, include_adult: false })
                const wanted = normalize(variant.title)
                const titles = c => [c.title, c.name, c.original_title, c.original_name].map(normalize)
                // exact titles first, the rest may still match by an alternative title
                const candidates = (data?.results || [])
                    .map((c, rank) => ({ ...c, rank, exact: titles(c).includes(wanted) }))
                    .filter(c => !year || directors.length || yearMatches(type, c, year))
                    .sort((a, b) => b.exact - a.exact || a.rank - b.rank)
                    .slice(0, 5)

                let best = null
                for (const c of candidates) {
                    const detail = await this._details(type, c.id)
                    if (!detail) continue
                    const alternatives = detail.alternative_titles?.titles || detail.alternative_titles?.results || []
                    const known = [...titles(detail), ...alternatives.map(a => normalize(a.title))]
                    if (!c.exact && !known.includes(wanted)) continue

                    const people = [...directorsOf(detail.credits?.crew), ...(detail.created_by || []).map(p => p.name)]
                    const directorOk = people.some(n => directors.includes(normalize(n)))
                    const yearOk = yearMatches(type, detail, year)
                    if (!directorOk && !yearOk && (year || this.options.requireYear)) continue

                    const startYear = yearOf(detail.release_date || detail.first_air_date)
                    const score = (directorOk ? 100 : 0) + (yearOk ? 20 : 0) + (startYear === year ? 10 : 0) +
                        (c.exact ? 5 : 0) - c.rank / 10
                    if (!best || score > best.score) best = { type, id: c.id, score }
                }
                if (best) return { type: best.type, id: best.id }
            }
        }
        return null
    }

    async _details(type, id) {
        return this._cached(['detail', this.options.language, type, id],
            () => this._request(`/${type}/${id}`, { append_to_response: 'credits,alternative_titles' }))
    }

    /** details of one episode, null if we cannot tell for sure which one it is */
    async _episode(detail, query, year) {
        const number = parseInt(query.episode, 10)
        let season = parseInt(query.season, 10)
        // without a season number we only know the episode in series with a single season
        if (!season && detail.number_of_seasons === 1) season = 1
        if (!number || !season) return null
        const episode = await this._cached(['episode', this.options.language, detail.id, season, number],
            () => this._request(`/tv/${detail.id}/season/${season}/episode/${number}`))
        // a different air year means the TV numbering does not follow TMDB
        const aired = yearOf(episode?.air_date)
        if (year && aired && Math.abs(aired - year) > 1) return null
        return episode
    }

    _toResult(type, d, episode) {
        const o = this.options
        const url = (file, size) => file ? `${o.imageEndpoint}${size}${file}` : null
        const backdrop = url(d.backdrop_path, o.backdropSize)
        const still = url(episode?.still_path, o.backdropSize)
        const poster = url(d.poster_path, o.posterSize)
        const wide = o.episodeImage === 'still' ? still || backdrop : backdrop || still
        const isSeries = type === 'tv'
        return {
            id: d.id,
            type,
            isSeries,
            title: d.title || d.name || null,
            year: yearOf(isSeries ? episode?.air_date || d.first_air_date : d.release_date),
            // TMDB returns an empty overview when there is no translation to our language
            overview: d.overview?.trim() || null,
            episodeOverview: episode?.overview?.trim() || null,
            genreIds: (d.genres || []).map(g => g.id),
            directors: directorsOf(isSeries ? episode?.crew : d.credits?.crew),
            creators: unique((d.created_by || []).map(p => p.name)),
            actors: unique((d.credits?.cast || []).map(p => p.name)),
            image: o.imageShape === 'poster' ? poster || wide : wide || poster
        }
    }

    kodiGenres(genreIds) {
        if (!genreIds?.length) return []
        return [genreIds.map(id => KODI_GENRES[id]).find(Boolean) || 'Movie/Drama']
    }

    async _cached(parts, load) {
        const key = JSON.stringify(parts)
        let entry = this._readCache(key)
        if (!entry) {
            const data = await load()
            entry = this._writeCache(key, { data }, data ? this.options.cacheDays : this.options.missCacheDays)
        }
        return entry.data
    }

    /** @returns response body, null for "not found" */
    async _request(url, params = {}, retry = true) {
        if (this.disabled) throw new Error(this.lastError || 'TMDB lookups disabled after repeated errors')
        const wait = this.lastRequest + this.options.requestDelayMs - Date.now()
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
        this.lastRequest = Date.now()

        const key = this.options.apiKey
        const isToken = key.startsWith('eyJ') // "API Read Access Token", otherwise the short "API Key"
        try {
            const resp = await this.http.get(this.options.endpoint + url, {
                timeout: this.options.timeoutMs,
                params: { language: this.options.language, ...params, ...(isToken ? {} : { api_key: key }) },
                headers: isToken ? { authorization: `Bearer ${key}` } : {}
            })
            this.failures = 0
            return resp.data
        } catch (e) {
            const status = e.response?.status
            if (status === 404) return null
            if (status === 429 && retry) {
                await new Promise(resolve => setTimeout(resolve, 2000))
                return this._request(url, params, false)
            }
            if (status === 401 || ++this.failures >= this.options.maxFailures) this.disabled = true
            throw new Error(e.response?.data?.status_message || e.message)
        }
    }

    _cacheFile(key) {
        return path.join(this.options.cacheDir, crypto.createHash('sha1').update(key).digest('hex') + '.json')
    }

    _readCache(key) {
        let entry = this.memory.get(key)
        if (!entry) {
            try {
                entry = JSON.parse(fs.readFileSync(this._cacheFile(key), 'utf8'))
            } catch (e) {
                return null
            }
        }
        if (entry.expires < Date.now()) return null
        this.memory.set(key, entry)
        return entry
    }

    _writeCache(key, value, days) {
        const entry = { ...value, expires: Date.now() + days * 86400000 }
        this.memory.set(key, entry)
        fs.writeFileSync(this._cacheFile(key), JSON.stringify(entry))
        return entry
    }
}

module.exports = { Tmdb, titleVariants, normalize, limitText, buildDescription, DEFAULTS }
