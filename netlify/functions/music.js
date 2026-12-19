// Netlify Serverless Function: AuraMusic Online Search & Audio Stream
// Hỗ trợ tìm kiếm & phát full bài hát qua Piped / Invidious (YouTube) + dự phòng Audius
// Không cần cài thêm thư viện npm (chạy trực tiếp bằng fetch gốc của Node 18+)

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

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8'
};

async function fetchJsonWithTimeout(url, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AuraMusic/1.0 (+https://netlify.app)',
        'Accept': 'application/json'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractVideoId(urlOrId) {
  if (!urlOrId) return '';
  const match = String(urlOrId).match(/(?:v=|\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(urlOrId)) return urlOrId;
  return '';
}

async function searchPiped(query) {
  for (const base of PIPED_INSTANCES) {
    try {
      const url = `${base}/search?q=${encodeURIComponent(query)}&filter=music_songs`;
      const data = await fetchJsonWithTimeout(url, 5000);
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

      if (items.length > 0) return { provider: 'piped', instance: base, items };
    } catch (err) {
      // Thử instance tiếp theo
    }
  }
  return null;
}

async function searchInvidious(query) {
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const url = `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video`;
      const data = await fetchJsonWithTimeout(url, 5000);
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

      if (items.length > 0) return { provider: 'invidious', instance: base, items };
    } catch (err) {
      // Thử instance tiếp theo
    }
  }
  return null;
}

async function searchAudius(query) {
  try {
    const url = `${AUDIUS_DISCOVERY}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=AuraMusic`;
    const data = await fetchJsonWithTimeout(url, 6000);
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
  } catch (err) {}
  return null;
}

async function getStreamFromPiped(videoId) {
  for (const base of PIPED_INSTANCES) {
    try {
      const data = await fetchJsonWithTimeout(`${base}/streams/${encodeURIComponent(videoId)}`, 5500);
      const audioStreams = (data && Array.isArray(data.audioStreams) ? data.audioStreams : []).filter((s) => s && s.url);
      if (!audioStreams.length) continue;

      // Ưu tiên M4A / MP4 (tương thích 100% với iPhone Safari & Android Chrome)
      const mp4Streams = audioStreams
        .filter((s) => /mp4|m4a/i.test(s.mimeType || s.format || ''))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

      const chosen = mp4Streams[0] || audioStreams.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      if (chosen && chosen.url) {
        return {
          url: chosen.url,
          mimeType: chosen.mimeType || 'audio/mp4',
          title: data.title || '',
          artist: data.uploader || '',
          duration: Number(data.duration) || 0,
          thumbnail: data.thumbnailUrl || '',
          provider: 'piped'
        };
      }
    } catch (err) {}
  }
  return null;
}

async function getStreamFromInvidious(videoId) {
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const data = await fetchJsonWithTimeout(`${base}/api/v1/videos/${encodeURIComponent(videoId)}`, 5500);
      const formats = (data && Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [])
        .filter((f) => f && f.url && String(f.type || '').startsWith('audio/'));
      if (!formats.length) continue;

      const mp4Formats = formats
        .filter((f) => /mp4|m4a/i.test(f.type || ''))
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));

      const chosen = mp4Formats[0] || formats.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];
      if (chosen && chosen.url) {
        return {
          url: chosen.url,
          mimeType: chosen.type || 'audio/mp4',
          title: data.title || '',
          artist: data.author || '',
          duration: Number(data.lengthSeconds) || 0,
          thumbnail: (data.videoThumbnails && data.videoThumbnails[0] && data.videoThumbnails[0].url) || '',
          provider: 'invidious'
        };
      }
    } catch (err) {}
  }
  return null;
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
        return {
          statusCode: 400,
          headers: CORS_HEADERS,
          body: JSON.stringify({ error: 'Thiếu từ khóa tìm kiếm (q).' })
        };
      }

      let result = null;
      if (source === 'audius') {
        result = await searchAudius(q);
      } else if (source === 'youtube') {
        result = (await searchPiped(q)) || (await searchInvidious(q));
      } else {
        // Chế độ tự động: Ưu tiên YouTube (nhiều nhạc Việt) -> dự phòng Audius
        result = (await searchPiped(q)) || (await searchInvidious(q)) || (await searchAudius(q));
      }

      if (!result) {
        return {
          statusCode: 502,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            error: 'Các máy chủ tìm nhạc tạm thời bận. Hãy thử lại sau vài giây hoặc chuyển nguồn sang Audius.',
            items: []
          })
        };
      }

      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify(result)
      };
    }

    if (action === 'stream') {
      const id = (params.id || '').trim();
      const provider = (params.provider || 'piped').toLowerCase();

      if (!id) {
        return {
          statusCode: 400,
          headers: CORS_HEADERS,
          body: JSON.stringify({ error: 'Thiếu mã bài hát (id).' })
        };
      }

      if (provider === 'audius') {
        return {
          statusCode: 200,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            url: `${AUDIUS_DISCOVERY}/v1/tracks/${encodeURIComponent(id)}/stream?app_name=AuraMusic`,
            mimeType: 'audio/mpeg',
            provider: 'audius'
          })
        };
      }

      const streamData =
        provider === 'invidious'
          ? (await getStreamFromInvidious(id)) || (await getStreamFromPiped(id))
          : (await getStreamFromPiped(id)) || (await getStreamFromInvidious(id));

      if (!streamData) {
        return {
          statusCode: 502,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            error: 'Không lấy được luồng âm thanh lúc này. Hãy thử bài khác hoặc bấm phát lại.'
          })
        };
      }

      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify(streamData)
      };
    }

    return {
      statusCode: 400,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Action không hợp lệ.' })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: err.message || 'Lỗi máy chủ.' })
    };
  }
};
