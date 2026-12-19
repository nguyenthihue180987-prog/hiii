// Netlify Serverless Function: AuraMusic Online Search & Audio Stream (Turbo + NhacCuaTui)
// Tối ưu tốc độ: chạy song song Promise.any() + hỗ trợ NhacCuaTui.com, YouTube (Piped/Invidious) & Audius

const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.r4fo.com',
  'https://pipedapi.darkness.services'
];

const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.f5.si'
];

const AUDIUS_DISCOVERY = 'https://discoveryprovider.audius.co';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8'
};

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .trim();
}

async function fetchWithTimeout(url, timeoutMs = 3500, parentSignal = null, extraHeaders = {}) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        ...extraHeaders
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 3500, parentSignal = null) {
  const res = await fetchWithTimeout(url, timeoutMs, parentSignal, {
    Accept: 'application/json'
  });
  return await res.json();
}

async function fetchTextWithTimeout(url, timeoutMs = 4000, parentSignal = null, extraHeaders = {}) {
  const res = await fetchWithTimeout(url, timeoutMs, parentSignal, {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    ...extraHeaders
  });
  return await res.text();
}

function extractVideoId(urlOrId) {
  if (!urlOrId) return '';
  const match = String(urlOrId).match(/(?:v=|\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(urlOrId)) return urlOrId;
  return '';
}

async function raceTasks(tasksFnList) {
  const groupController = new AbortController();
  try {
    const result = await Promise.any(
      tasksFnList.map((fn) => fn(groupController.signal))
    );
    groupController.abort();
    return result;
  } catch {
    groupController.abort();
    return null;
  }
}

// =========================================================================
// 1. NHACCUATUI.COM (TÌM KIẾM & LẤY LINK MP3 TRỰC TIẾP)
// =========================================================================
async function searchNhacCuaTui(query, signal = null) {
  const searchUrl = `https://www.nhaccuatui.com/tim-kiem/bai-hat?q=${encodeURIComponent(query)}&b=keyword&l=tat-ca&s=default`;
  const html = await fetchTextWithTimeout(searchUrl, 4500, signal, {
    Referer: 'https://www.nhaccuatui.com/'
  });

  const items = [];
  const seen = new Set();

  // Trích xuất từng khối bài hát trong danh sách kết quả tìm kiếm của NhacCuaTui
  const songLinkRegex = /<a[^>]+href="(https:\/\/www\.nhaccuatui\.com\/bai-hat\/([^"]+)\.html)"[^>]*title="([^"]+)"[^>]*>/gi;
  let match;
  while ((match = songLinkRegex.exec(html)) !== null && items.length < 20) {
    const fullUrl = match[1];
    const slug = match[2];
    const rawTitle = decodeHtmlEntities(match[3]);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    // Tách tên bài hát và ca sĩ (NCT thường để dạng "Tên bài hát - Ca sĩ")
    let title = rawTitle;
    let artist = 'NhacCuaTui';
    if (rawTitle.includes(' - ')) {
      const parts = rawTitle.split(' - ');
      title = parts[0].trim();
      artist = parts.slice(1).join(' - ').trim() || artist;
    }

    items.push({
      id: slug,
      title,
      artist,
      duration: 0,
      thumbnail: '',
      provider: 'nct',
      pageUrl: fullUrl
    });
  }

  if (!items.length) throw new Error('NCT empty');
  return { provider: 'nct', items };
}

async function getNhacCuaTuiStream(slugOrId, signal = null) {
  const pageUrl = slugOrId.startsWith('http')
    ? slugOrId
    : `https://www.nhaccuatui.com/bai-hat/${slugOrId}.html`;

  const html = await fetchTextWithTimeout(pageUrl, 4500, signal, {
    Referer: 'https://www.nhaccuatui.com/'
  });

  const xmlMatch = html.match(/player\.peConfig\.xmlURL\s*=\s*["']([^"']+)["']/i);
  if (!xmlMatch || !xmlMatch[1]) {
    throw new Error('Không tìm thấy cấu hình nhạc trên NhacCuaTui');
  }

  const xmlUrl = xmlMatch[1].replace(/\\u0026/g, '&');
  const xmlText = await fetchTextWithTimeout(xmlUrl, 4500, signal, {
    Referer: pageUrl
  });

  const locMatch =
    xmlText.match(/<location><!\[CDATA\[([^\]]+)\]\]><\/location>/i) ||
    xmlText.match(/<location>([^<]+)<\/location>/i);
  const mp3Url = locMatch && locMatch[1] ? locMatch[1].trim() : '';

  if (!mp3Url || !mp3Url.startsWith('http')) {
    throw new Error('Bài hát này trên NhacCuaTui yêu cầu VIP hoặc bị giới hạn bản quyền.');
  }

  const thumbMatch = xmlText.match(/<avatar><!\[CDATA\[([^\]]+)\]\]><\/avatar>/i);
  return {
    url: mp3Url,
    mimeType: 'audio/mpeg',
    thumbnail: thumbMatch ? thumbMatch[1].trim() : '',
    provider: 'nct'
  };
}

// =========================================================================
// 2. YOUTUBE (PIPED & INVIDIOUS) + AUDIUS
// =========================================================================
function makePipedSearchTasks(query) {
  return PIPED_INSTANCES.map((base) => async (signal) => {
    const url = `${base}/search?q=${encodeURIComponent(query)}&filter=music_songs`;
    const data = await fetchJsonWithTimeout(url, 3200, signal);
    const items = (data && Array.isArray(data.items) ? data.items : [])
      .filter((it) => it && it.url && it.duration > 30)
      .slice(0, 20)
      .map((it) => ({
        id: extractVideoId(it.url),
        title: it.title || 'Không rõ tên bài hát',
        artist: it.uploaderName || 'YouTube Music',
        duration: Number(it.duration) || 0,
        thumbnail: it.thumbnail || '',
        provider: 'piped'
      }))
      .filter((it) => it.id);
    if (!items.length) throw new Error('Empty');
    return { provider: 'piped', instance: base, items };
  });
}

function makeInvidiousSearchTasks(query) {
  return INVIDIOUS_INSTANCES.map((base) => async (signal) => {
    const url = `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video`;
    const data = await fetchJsonWithTimeout(url, 3200, signal);
    const items = (Array.isArray(data) ? data : [])
      .filter((it) => it && it.videoId && it.lengthSeconds > 30)
      .slice(0, 20)
      .map((it) => ({
        id: it.videoId,
        title: it.title || 'Không rõ tên bài hát',
        artist: it.author || 'YouTube',
        duration: Number(it.lengthSeconds) || 0,
        thumbnail: (it.videoThumbnails && it.videoThumbnails[0] && it.videoThumbnails[0].url) || '',
        provider: 'invidious'
      }));
    if (!items.length) throw new Error('Empty');
    return { provider: 'invidious', instance: base, items };
  });
}

async function searchAudius(query, signal = null) {
  try {
    const url = `${AUDIUS_DISCOVERY}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=AuraMusic`;
    const data = await fetchJsonWithTimeout(url, 3500, signal);
    const items = (data && Array.isArray(data.data) ? data.data : [])
      .slice(0, 20)
      .map((it) => ({
        id: String(it.id),
        title: it.title || 'Không rõ tên bài hát',
        artist: (it.user && it.user.name) || 'Audius Artist',
        duration: Number(it.duration) || 0,
        thumbnail: (it.artwork && (it.artwork['480x480'] || it.artwork['150x150'])) || '',
        provider: 'audius',
        directUrl: `${AUDIUS_DISCOVERY}/v1/tracks/${encodeURIComponent(it.id)}/stream?app_name=AuraMusic`
      }));
    if (items.length > 0) return { provider: 'audius', items };
  } catch {}
  return null;
}

function makePipedStreamTasks(videoId) {
  return PIPED_INSTANCES.map((base) => async (signal) => {
    const data = await fetchJsonWithTimeout(`${base}/streams/${encodeURIComponent(videoId)}`, 3500, signal);
    const audioStreams = (data && Array.isArray(data.audioStreams) ? data.audioStreams : []).filter((s) => s && s.url);
    if (!audioStreams.length) throw new Error('No audio');
    const mp4Streams = audioStreams
      .filter((s) => /mp4|m4a/i.test(s.mimeType || s.format || ''))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    const chosen = mp4Streams[0] || audioStreams.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    if (!chosen || !chosen.url) throw new Error('No URL');
    return {
      url: chosen.url,
      mimeType: chosen.mimeType || 'audio/mp4',
      title: data.title || '',
      artist: data.uploader || '',
      duration: Number(data.duration) || 0,
      thumbnail: data.thumbnailUrl || '',
      provider: 'piped'
    };
  });
}

function makeInvidiousStreamTasks(videoId) {
  return INVIDIOUS_INSTANCES.map((base) => async (signal) => {
    const data = await fetchJsonWithTimeout(`${base}/api/v1/videos/${encodeURIComponent(videoId)}`, 3500, signal);
    const formats = (data && Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [])
      .filter((f) => f && f.url && String(f.type || '').startsWith('audio/'));
    if (!formats.length) throw new Error('No audio');
    const mp4Formats = formats
      .filter((f) => /mp4|m4a/i.test(f.type || ''))
      .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
    const chosen = mp4Formats[0] || formats.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];
    if (!chosen || !chosen.url) throw new Error('No URL');
    return {
      url: chosen.url,
      mimeType: chosen.type || 'audio/mp4',
      title: data.title || '',
      artist: data.author || '',
      duration: Number(data.lengthSeconds) || 0,
      thumbnail: (data.videoThumbnails && data.videoThumbnails[0] && data.videoThumbnails[0].url) || '',
      provider: 'invidious'
    };
  });
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  const params = event.queryStringParameters || {};
  const action = params.action || 'search';

  try {
    if (action === 'search') {
      const q = (params.q || '').trim();
      const source = (params.source || 'auto').toLowerCase();
      if (!q) {
        return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Thiếu từ khóa tìm kiếm (q).' }) };
      }

      let result = null;
      if (source === 'nct') {
        try {
          result = await searchNhacCuaTui(q);
        } catch {
          result = null;
        }
      } else if (source === 'audius') {
        result = await searchAudius(q);
      } else if (source === 'youtube') {
        result = await raceTasks([
          ...makePipedSearchTasks(q),
          ...makeInvidiousSearchTasks(q)
        ]);
      } else {
        // Chế độ Tự động Siêu tốc: đua song song NhacCuaTui + Piped + Invidious
        result = await raceTasks([
          (signal) => searchNhacCuaTui(q, signal),
          ...makePipedSearchTasks(q),
          ...makeInvidiousSearchTasks(q)
        ]);
        if (!result) result = await searchAudius(q);
      }

      if (!result) {
        return {
          statusCode: 502,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            error: 'Không tìm thấy kết quả hoặc máy chủ đang bận. Hãy thử đổi nguồn (NhacCuaTui / Audius / YouTube).',
            items: []
          })
        };
      }

      return {
        statusCode: 200,
        headers: { ...CORS_HEADERS, 'Cache-Control': 'public, max-age=120' },
        body: JSON.stringify(result)
      };
    }

    if (action === 'stream') {
      const id = (params.id || '').trim();
      const provider = (params.provider || 'piped').toLowerCase();
      if (!id) {
        return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Thiếu mã bài hát (id).' }) };
      }

      if (provider === 'nct') {
        try {
          const nctStream = await getNhacCuaTuiStream(id);
          return {
            statusCode: 200,
            headers: { ...CORS_HEADERS, 'Cache-Control': 'public, max-age=300' },
            body: JSON.stringify(nctStream)
          };
        } catch (err) {
          return {
            statusCode: 502,
            headers: CORS_HEADERS,
            body: JSON.stringify({ error: err.message || 'Không lấy được link MP3 từ NhacCuaTui.' })
          };
        }
      }

      if (provider === 'audius') {
        return {
          statusCode: 200,
          headers: { ...CORS_HEADERS, 'Cache-Control': 'public, max-age=300' },
          body: JSON.stringify({
            url: `${AUDIUS_DISCOVERY}/v1/tracks/${encodeURIComponent(id)}/stream?app_name=AuraMusic`,
            mimeType: 'audio/mpeg',
            provider: 'audius'
          })
        };
      }

      const streamData = await raceTasks([
        ...makePipedStreamTasks(id),
        ...makeInvidiousStreamTasks(id)
      ]);

      if (!streamData) {
        return {
          statusCode: 502,
          headers: CORS_HEADERS,
          body: JSON.stringify({ error: 'Không lấy được luồng âm thanh lúc này. Hãy thử chuyển sang nguồn NhacCuaTui hoặc Audius.' })
        };
      }

      return {
        statusCode: 200,
        headers: { ...CORS_HEADERS, 'Cache-Control': 'public, max-age=300' },
        body: JSON.stringify(streamData)
      };
    }

    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Action không hợp lệ.' }) };
  } catch (err) {
    return { statusCode: 500, headers: CORS_HEADERS, body: JSON.stringify({ error: err.message || 'Lỗi máy chủ.' }) };
  }
};
