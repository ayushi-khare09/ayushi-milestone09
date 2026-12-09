function providerError(name, status) {
  return Object.assign(new Error(`${name} request failed (HTTP ${status}).`), { status: 502 })
}

async function fetchProvider(name, url, options, fetchImpl) {
  let response
  try {
    response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15000) })
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw Object.assign(new Error(`${name} request timed out. Please try again.`), { status: 502 })
    }
    throw Object.assign(new Error(`${name} is temporarily unavailable. Please try again.`), { status: 502 })
  }
  if (!response.ok) throw providerError(name, response.status)
  try {
    return await response.json()
  } catch {
    throw Object.assign(new Error(`${name} returned an invalid response.`), { status: 502 })
  }
}

export async function searchYouTubeVideos(query, apiKey, fetchImpl = fetch) {
  const providerUrl = new URL('https://www.googleapis.com/youtube/v3/search')
  providerUrl.search = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    maxResults: '6',
    q: query.trim().slice(0, 120),
    key: apiKey,
  }).toString()
  const payload = await fetchProvider('YouTube', providerUrl, {}, fetchImpl)
  if (!Array.isArray(payload?.items)) throw Object.assign(new Error('YouTube returned an invalid response.'), { status: 502 })
  return payload.items.map(item => {
    const id = item?.id?.videoId
    const snippet = item?.snippet
    if (typeof id !== 'string' || !snippet || typeof snippet.title !== 'string') return null
    return {
      id,
      title: snippet.title,
      channelTitle: typeof snippet.channelTitle === 'string' ? snippet.channelTitle : 'YouTube',
      description: typeof snippet.description === 'string' ? snippet.description : '',
      thumbnail: snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.default?.url,
      publishedAt: snippet.publishedAt,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
    }
  }).filter(Boolean)
}

export async function searchUnsplashImages(query, accessKey, fetchImpl = fetch) {
  const providerUrl = new URL('https://api.unsplash.com/search/photos')
  providerUrl.search = new URLSearchParams({
    per_page: '6',
    orientation: 'landscape',
    query: query.trim().slice(0, 120),
  }).toString()
  const payload = await fetchProvider('Unsplash', providerUrl, {
    headers: { Authorization: `Client-ID ${accessKey}` },
  }, fetchImpl)
  if (!Array.isArray(payload?.results)) throw Object.assign(new Error('Unsplash returned an invalid response.'), { status: 502 })
  return payload.results.map(image => {
    const url = image?.urls?.regular
    if (typeof image?.id !== 'string' || typeof url !== 'string') return null
    return {
      id: image.id,
      url,
      thumb: image.urls?.small,
      alt: image.alt_description || image.description || query,
      source: 'Unsplash',
      sourceUrl: image.links?.html,
      photographer: image.user?.name,
      photographerUrl: image.user?.links?.html,
    }
  }).filter(Boolean)
}
