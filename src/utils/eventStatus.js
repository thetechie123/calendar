import { VAIKUNTHA_2026_FESTIVAL } from '../data/vaikunthaDarshan2026.js';
import { getConfirmedStartTime, getISTNowComponents, parseTimeToMinutes } from './indiaTime.js';

/**
 * DATA CLASSIFICATION & TIME WINDOW DOCUMENTATION:
 * - `getEventStatus` calculates time-aware live event status in Indian Standard Time (IST / Asia-Kolkata).
 * - Qualitative time windows used for status calculation:
 *     * Morning:   06:00 - 12:00 IST
 *     * Afternoon: 12:00 - 17:00 IST
 *     * Evening:   17:00 - 21:00 IST
 *     * Night:     21:00 - 24:00 IST
 *   Note: These qualitative windows are internal website status-calculation guidance windows, NOT official TTD timings.
 */

export function parseTimeWindow(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const str = timeStr.trim();
  if (!str) return null;

  const lower = str.toLowerCase();

  // Qualitative windows (internal website guidance windows)
  if (lower.includes('morning') || lower.includes('ఉదయం')) {
    return { startMins: 6 * 60, endMins: 12 * 60 }; // 06:00 - 12:00 IST
  }
  if (lower.includes('afternoon') || lower.includes('మధ్యాహ్నం')) {
    return { startMins: 12 * 60, endMins: 17 * 60 }; // 12:00 - 17:00 IST
  }
  if (lower.includes('evening') || lower.includes('సాయంత్రం')) {
    return { startMins: 17 * 60, endMins: 21 * 60 }; // 17:00 - 21:00 IST
  }
  if (lower.includes('night') || lower.includes('రాత్రి')) {
    return { startMins: 21 * 60, endMins: 24 * 60 }; // 21:00 - 24:00 IST
  }

  // Parse individual time string (e.g. '06:21 PM', '4 PM', '12:00 AM')
  function parseSingleTime(tStr, isEndPos = false, startMinsRef = null) {
    const clean = tStr.trim().toUpperCase();
    const match = clean.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/);
    if (!match) return null;

    let hours = parseInt(match[1], 10);
    const minutes = match[2] ? parseInt(match[2], 10) : 0;
    const ampm = match[3];

    // Special midnight end handling (e.g. '06:30 PM - 12:00 AM' or '12 AM' at range end)
    if (isEndPos && hours === 12 && (ampm === 'AM' || (!ampm && startMinsRef !== null && startMinsRef >= 12 * 60))) {
      return 24 * 60; // 1440m (Midnight / 24:00 IST)
    }

    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    return hours * 60 + minutes;
  }

  // Range match (e.g., '06:21 PM - 06:35 PM' or '06:30 PM - 12:00 AM')
  const rangeMatch = str.split(/[-–—]|(?:\bTO\b)/i);
  if (rangeMatch.length >= 2) {
    const startMins = parseSingleTime(rangeMatch[0]);
    const endMins = parseSingleTime(rangeMatch[1], true, startMins);
    if (startMins !== null && endMins !== null) {
      return { startMins, endMins: endMins < startMins ? endMins + 24 * 60 : endMins };
    }
  }

  // Single time (e.g., '04:00 PM', '7:30 AM')
  const singleMins = parseSingleTime(str);
  if (singleMins !== null) {
    // Single exact time without explicit end: LIVE NOW from start time through remainder of event date (24:00 / 1440m IST)
    return { startMins: singleMins, endMins: 24 * 60 };
  }

  return null;
}

export function getEventStatus(eventOrStartDate, endDateParam, timeParam, customIST) {
  let startDate, endDate, startTimeStr, endTimeStr, timeStr, istOverride;

  if (typeof eventOrStartDate === 'object' && eventOrStartDate !== null) {
    startDate = eventOrStartDate.calendarDate || eventOrStartDate.startDate;
    endDate = eventOrStartDate.calendarDate || eventOrStartDate.endDate || eventOrStartDate.startDate;
    startTimeStr = getConfirmedStartTime(eventOrStartDate);
    endTimeStr = eventOrStartDate.endTime;
    timeStr = eventOrStartDate.startTime == null && eventOrStartDate.timingSource !== 'unknown' ? eventOrStartDate.time : null;
    istOverride = endDateParam;
  } else {
    startDate = eventOrStartDate;
    endDate = endDateParam || startDate;
    timeStr = timeParam;
    istOverride = customIST;
  }

  // Canonical IST date and time components
  let currentIST;
  if (istOverride && typeof istOverride === 'object') {
    currentIST = {
      dateStr: istOverride.dateStr || istOverride.todayIST || istOverride.date,
      totalMinutes: typeof istOverride.totalMinutes === 'number'
        ? istOverride.totalMinutes
        : (typeof istOverride.nowMinutesIST === 'number'
            ? istOverride.nowMinutesIST
            : (typeof istOverride.minutesSinceMidnight === 'number'
                ? istOverride.minutesSinceMidnight
                : 0))
    };
  } else if (istOverride) {
    currentIST = getISTNowComponents(istOverride);
  } else {
    currentIST = getISTNowComponents();
  }

  const isFestivalSeries = eventOrStartDate?.id === VAIKUNTHA_2026_FESTIVAL.id;
  const isQuotaRelease = eventOrStartDate?.category === 'quota-release';
  const liveObj = {
    status: 'LIVE',
    statusEn: isFestivalSeries ? 'Festival in progress' : isQuotaRelease ? 'Scheduled time reached' : 'LIVE',
    statusTe: isFestivalSeries ? 'ఉత్సవం కొనసాగుతోంది' : isQuotaRelease ? 'షెడ్యూల్ సమయం వచ్చింది' : '🔴 ప్రత్యక్ష సేవ / ప్రసారం',
    colorClass: isQuotaRelease || isFestivalSeries
      ? 'bg-amber-100 text-amber-950 font-extrabold'
      : 'bg-red-600 text-white font-extrabold animate-pulse shadow-lg ring-2 ring-red-400',
    bgCardBorder: 'border-red-500/80 shadow-[0_0_20px_rgba(239,68,68,0.3)]',
  };

  const upcomingObj = {
    status: 'UPCOMING',
    statusTe: 'రాబోయే ఉత్సవం',
    colorClass: 'bg-[#FF5722] text-white',
    bgCardBorder: 'border-[#D4AF37]/30',
  };

  const completedObj = {
    status: 'COMPLETED',
    statusEn: isQuotaRelease ? 'Scheduled date passed' : 'COMPLETED',
    statusTe: isQuotaRelease ? 'షెడ్యూల్ తేదీ ముగిసింది' : 'పూర్తయినది',
    colorClass: 'bg-[#94A3B8]/30 text-[#94A3B8]',
    bgCardBorder: 'border-white/10',
  };

  // Rule A & C: Canonical calendar date string comparison
  // 1. Completely before startDate
  if (currentIST.dateStr < startDate) {
    return upcomingObj;
  }

  // 2. Completely after endDate
  if (currentIST.dateStr > endDate) {
    return completedObj;
  }

  if (isFestivalSeries) return liveObj;

  // 3. Resolve start & end times in minutes past midnight
  let startMins = null;
  let endMins = null;

  if (startTimeStr) {
    startMins = parseTimeToMinutes(startTimeStr);
  }
  if (endTimeStr) {
    endMins = parseTimeToMinutes(endTimeStr);
  }

  // If machine-readable startTime wasn't set, try parsing legacy human-readable time string
  if (startMins === null && timeStr) {
    const timeWin = parseTimeWindow(timeStr);
    if (timeWin) {
      startMins = timeWin.startMins;
      // Only set endMins if the legacy window actually had a range and wasn't single-time
      // Note: parseTimeWindow sets endMins = 24*60 for single times, but single time has no explicit end
      if (timeWin.endMins !== 24 * 60) {
        endMins = timeWin.endMins;
      }
    }
  }

  const nowMinutes = currentIST.totalMinutes;
  if (startMins === null) {
    if (currentIST.dateStr === endDate && endMins !== null && nowMinutes > endMins) return completedObj;
    return { ...upcomingObj, status: 'SCHEDULED', statusEn: 'Scheduled', statusTe: 'షెడ్యూల్ చేయబడింది' };
  }

  // Single-day event
  if (startDate === endDate) {
    if (nowMinutes < startMins) {
      return upcomingObj;
    }
    if (endMins !== null) {
      if (nowMinutes <= endMins) {
        return liveObj;
      }
      return completedObj;
    }
    // No end time: remains LIVE until end of calendar day
    return liveObj;
  }

  // Multi-day event: start applies to first day, end applies to final day
  if (currentIST.dateStr === startDate) {
    if (nowMinutes < startMins) {
      return upcomingObj;
    }
    return liveObj;
  }

  if (currentIST.dateStr === endDate) {
    if (endMins !== null) {
      if (nowMinutes <= endMins) {
        return liveObj;
      }
      return completedObj;
    }
    return liveObj;
  }

  // Intermediate days of multi-day event: always LIVE
  return liveObj;
}

// Open Google Calendar Event Creation URL directly
function projectedCalendarDates(event) {
  if (!event.calendarDate) return [];
  const nextDay = new Date(Date.parse(event.calendarDate + 'T00:00:00Z') + 86_400_000);
  return [event.calendarDate.replace(/-/g, ''), nextDay.toISOString().slice(0, 10).replace(/-/g, '')];
}

export function openGoogleCalendar(event) {
  const title = encodeURIComponent(event.title || 'Tirumala Temple Event');
  const description = encodeURIComponent((event.description || '') + (event.location ? `\n\nLocation: ${event.location}` : ''));
  const location = encodeURIComponent(event.location || 'Tirumala Tirupati Devasthanams');
  
  const [dayStart, dayEnd] = projectedCalendarDates(event);
  const start = dayStart || (event.startDate || '').replace(/-/g, '');
  let end = dayEnd || (event.endDate || event.startDate || '').replace(/-/g, '');
  
 if (start === end) {
  const [year, month, day] = event.startDate.split('-').map(Number);
  const sDate = new Date(Date.UTC(year, month - 1, day + 1));

  end = sDate.toISOString().split('T')[0].replace(/-/g, '');
}

  const googleUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${start}/${end}&details=${description}&location=${location}`;
  window.open(googleUrl, '_blank');
}

// Open Apple Calendar (.ics data URL / webcal handler)
export function openAppleCalendar(event) {
  const title = event.title || 'Tirumala Temple Event';
  const description = event.description || 'Tirumala Utsavam Event';
  const [dayStart, dayEnd] = projectedCalendarDates(event);
  const startDateStr = dayStart || (event.startDate || '').replace(/-/g, '');
  const endDateStr = dayEnd || (event.endDate || event.startDate || '').replace(/-/g, '');

  const icsData = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Tirumala Utsavam Portal//NONSGML v1.0//EN
CALSCALE:GREGORIAN
BEGIN:VEVENT
UID:${event.id || Date.now()}@tirumala-utsavam
DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').split('.')[0]}Z
DTSTART;VALUE=DATE:${startDateStr}
DTEND;VALUE=DATE:${endDateStr}
SUMMARY:${title}
DESCRIPTION:${description}
LOCATION:Tirumala Tirupati Devasthanams
END:VEVENT
END:VCALENDAR`;

  const isAppleDevice = /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(navigator.userAgent);
  
  if (isAppleDevice) {
    // Directly launches native Apple Calendar app on iOS/macOS without downloading file
    const encoded = encodeURIComponent(icsData);
    window.location.href = `data:text/calendar;charset=utf8,${encoded}`;
  } else {
    // Directs to Apple iCloud Calendar on web browsers
    window.open('https://www.icloud.com/calendar', '_blank');
  }
}

// Multi-Platform Social Sharing Utility (WhatsApp, X, Reddit, Facebook, Copy Link)
export function shareToPlatform(platform, event, lang = 'en') {
  const title = lang === 'te' && event.titleTe ? event.titleTe : event.title;
  const date = event.calendarDate || (event.startDate === event.endDate ? event.startDate : `${event.startDate} to ${event.endDate}`);
  const time = event.time ? `\n⏰ Time: ${event.time}` : '';
  const location = event.location ? `\n🛕 Location: ${event.location}` : '';
  const vahanam = (event.vahanam && event.category !== 'quota-release' && !event.id?.startsWith('ttd-quota-')) ? `\n🐎 Vahanam: ${event.vahanam}` : '';
  const origin = window.location.origin || `${window.location.protocol}//${window.location.host}`;
  const dayParam = event?.calendarDate ? '&eventDay=' + encodeURIComponent(event.calendarDate) : '';
  const eventUrl = event && event.id ? `${origin}/?event=${encodeURIComponent(event.id)}` + dayParam : window.location.href;

  const shareText = `🙏 *Tirumala Temple Event Update* 🙏\n\n✨ *${title}*\n📅 Date: ${date}${time}${location}${vahanam}\n\n📖 Read full schedule on The Tirumala Verse:\n${eventUrl}`;

  switch (platform) {
    case 'whatsapp': {
      const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`;
      window.open(url, '_blank');
      break;
    }
    case 'x': {
      const tweet = `🙏 Tirumala Temple Event: ${title} (${date}) 🛕\n\nRead more on The Tirumala Verse: ${eventUrl}`;
      const url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(tweet)}`;
      window.open(url, '_blank');
      break;
    }
    case 'facebook': {
      const url = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(eventUrl)}&quote=${encodeURIComponent(shareText)}`;
      window.open(url, '_blank');
      break;
    }
    case 'reddit': {
      const url = `https://www.reddit.com/submit?url=${encodeURIComponent(eventUrl)}&title=${encodeURIComponent(`Tirumala Utsavam: ${title}`)}`;
      window.open(url, '_blank');
      break;
    }
    case 'instagram': {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(`${shareText}`);
        toast.info(lang === 'te' ? 'ఉత్సవ సమాచారం కాపీ చేయబడింది! ఇన్‌స్టాగ్రామ్ ఓపెన్ అవుతోంది...' : 'Event details copied! Opening Instagram...');
      }
      window.open('https://www.instagram.com', '_blank');
      break;
    }
    case 'telegram': {
  const url = `https://t.me/share/url?url=${encodeURIComponent(eventUrl)}&text=${encodeURIComponent(shareText)}`;
  window.open(url, '_blank');
  break;
}
    case 'copy': {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(eventUrl);
        toast.success(lang === 'te' ? 'ఈవెంట్ లింక్ కాపీ చేయబడింది!' : 'Event link copied to clipboard!');
      } else {
        toast.info(lang === 'te' ? 'కాపీ చేయబడింది: ' + eventUrl : 'Copied link: ' + eventUrl);
      }
      break;
    }
    default:
      break;
  }
}

// 1-Click WhatsApp Share compatibility
export function shareToWhatsApp(event, lang = 'en') {
  shareToPlatform('whatsapp', event, lang);
}

// Apple / iCal Download compatibility
export function downloadIcsCalendarFile(event) {
  openAppleCalendar(event);
}

// Automatically convert Wikimedia file page links & Drive links to direct image URLs
export function normalizeImageUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let cleanUrl = url.trim();

  if (cleanUrl.startsWith('event-photos/')) {
    return `https://rjdltvopbejhvbheindb.supabase.co/storage/v1/object/public/${cleanUrl}`;
  }

  if (cleanUrl.includes('commons.wikimedia.org/wiki/File:')) {
    const filename = cleanUrl.split('File:')[1].split('#')[0].split('?')[0];
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${filename}`;
  }

  if (cleanUrl.includes('drive.google.com/file/d/')) {
    const fileId = cleanUrl.split('/d/')[1].split('/')[0];
    return `https://lh3.googleusercontent.com/d/${fileId}=s1600`;
  }

  // Convert standalone Imgur image page links to direct image URLs
  const imgurMatch = cleanUrl.match(/^https?:\/\/(?:i\.)?imgur\.com\/([a-zA-Z0-9]+)(?:\.[a-zA-Z]+)?$/i);
  if (imgurMatch && !cleanUrl.includes('/a/') && !cleanUrl.includes('/gallery/')) {
    return `https://i.imgur.com/${imgurMatch[1]}.jpg`;
  }

  return cleanUrl;
}

// Asynchronously resolve social media webpage links (Twitter/X posts, photos, and articles) to direct image URLs
export async function resolveSocialImageUrl(url) {
  if (!url || typeof url !== 'string') return url;
  const cleanUrl = url.trim();

  // If already a direct Twitter CDN image URL, return immediately
  if (cleanUrl.includes('pbs.twimg.com/media/')) {
    return cleanUrl;
  }

  // Check for Twitter / X status (tweet photo)
  const statusMatch = cleanUrl.match(
    /(?:x|twitter)\.com\/(?:#!\/)?(\w+)\/status\/(\d+)(?:\/photo\/(\d+))?/i
  );
  if (statusMatch) {
    const [, username, statusId, photoNum] = statusMatch;
    try {
      const res = await fetch(`https://api.fxtwitter.com/${username}/status/${statusId}`);
      if (res.ok) {
        const data = await res.json();
        const photos =
          data.tweet?.media?.photos ||
          data.tweet?.media?.all?.filter(m => m.type === 'photo');
        if (photos && photos.length > 0) {
          const idx = photoNum ? Math.max(0, parseInt(photoNum, 10) - 1) : 0;
          const chosen = photos[idx] || photos[0];
          if (chosen?.url) {
            return chosen.url;
          }
        }
      }
    } catch (err) {
      console.warn('Failed to resolve Twitter/X status photo URL:', err);
    }
  }

  // Check for Twitter / X article media or cover image
  const articleMatch = cleanUrl.match(
    /(?:x|twitter)\.com\/(?:#!\/)?(?:(\w+)\/)?article\/(\d+)(?:\/media\/(\d+))?/i
  );
  if (articleMatch) {
    const [, , articleId, mediaId] = articleMatch;
    try {
      const res = await fetch(`https://api.fxtwitter.com/i/status/${articleId}`);
      if (res.ok) {
        const data = await res.json();
        const article = data.tweet?.article;
        if (article) {
          if (mediaId && Array.isArray(article.media_entities)) {
            const matchEntity = article.media_entities.find(
              e => e.media_id === mediaId || e.media_key?.includes(mediaId)
            );
            if (matchEntity?.media_info?.original_img_url) {
              return matchEntity.media_info.original_img_url;
            }
          }
          if (article.cover_media?.media_info?.original_img_url) {
            return article.cover_media.media_info.original_img_url;
          }
          if (article.media_entities?.[0]?.media_info?.original_img_url) {
            return article.media_entities[0].media_info.original_img_url;
          }
        }
      }
    } catch (err) {
      console.warn('Failed to resolve Twitter/X article media URL:', err);
    }
  }

  return normalizeImageUrl(cleanUrl);
}

// Compress & Resize PC uploaded image files to prevent localStorage / Supabase payload quota overflow
export function compressImageFile(file, maxWidth = 1200, maxHeight = 1200, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Selected file is not an image.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = (err) => reject(err);
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = (err) => reject(err);
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth || height > maxHeight) {
          if (width > height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// Defensive normalization of all event images into array of { url, caption } objects
export function normalizeEventImages(event) {
  const allImages = [];
  if (!event) return allImages;

  if (event.images) {
    let rawImages = event.images;
    if (typeof rawImages === 'string') {
      try {
        rawImages = JSON.parse(rawImages);
      } catch {
        rawImages = [rawImages];
      }
    }
    if (Array.isArray(rawImages)) {
      rawImages.forEach(img => {
        if (typeof img === 'string' && img.trim() !== '') {
          allImages.push({ url: normalizeImageUrl(img.trim()), caption: event.title || '' });
        } else if (img && typeof img === 'object' && img.url && String(img.url).trim() !== '') {
          allImages.push({ url: normalizeImageUrl(String(img.url).trim()), caption: img.caption || '' });
        }
      });
    }
  }
  if (allImages.length === 0 && event.imageUrl && String(event.imageUrl).trim() !== '') {
    allImages.push({ url: normalizeImageUrl(String(event.imageUrl).trim()), caption: event.title || '' });
  }

  return allImages;
}
