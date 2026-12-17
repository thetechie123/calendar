const FEED_COLUMNS = 'id,title,body,event_id,event_date,published_at';
const PAGE_SIZE = 100;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function isPublished(row) {
  return row && UUID.test(row.id) && TIMESTAMP.test(row.published_at) &&
    Number.isFinite(Date.parse(row.published_at)) &&
    typeof row.title === 'string' && row.title.trim() &&
    typeof row.body === 'string' && row.body.trim();
}

export async function fetchPublicNotifications(client, signal) {
  const notices = [];
  let cursor;
  do {
    let query = client.from('public_notifications')
      .select(FEED_COLUMNS)
      .not('published_at', 'is', null)
      .order('published_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(PAGE_SIZE);

    if (cursor) {
      const { id, published_at: time } = cursor;
      query = query.or(`published_at.lt.${time},and(published_at.eq.${time},id.lt.${id})`);
    }
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Invalid announcement feed');
    for (const row of data.filter(isPublished)) {
      notices.push({
        id: `announcement:${row.id}`, kind: 'announcement', title: row.title,
        body: row.body, timestamp: Date.parse(row.published_at),
        eventId: row.event_id, eventDate: row.event_date,
      });
    }
    const next = data.length === PAGE_SIZE ? data.at(-1) : null;
    if (next && (!isPublished(next) || next.id === cursor?.id)) throw new Error('Invalid feed cursor');
    cursor = next;
  } while (cursor);
  return notices.sort((a, b) => b.timestamp - a.timestamp);
}
