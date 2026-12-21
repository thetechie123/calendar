import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_EVENTS } from '../src/data/initialEvents.js';
import {
  TTD_BOOKING_PORTAL, VAIKUNTHA_2026_BOOKING_IDS, VAIKUNTHA_2026_FESTIVAL, VAIKUNTHA_2026_RELEASES, VAIKUNTHA_2026_SOURCE
} from '../src/data/vaikunthaDarshan2026.js';
import { filterCalendarEvents } from '../src/utils/calendarSearch.js';
import {
  ADHYAYANOTSAVAM_ID, buildEventDeepLinkUrl, expandFestivalCalendarEvents, getEventModalCloseAction,
  getEventsForDate, projectAdhyayanotsavamDay, projectVaikunthaDay, resolveEventFromSearch,
  resolvePopStateEvent, resolveSelectedEvent
} from '../src/utils/calendarMonthUtils.js';
import { mergeEvents } from '../src/utils/eventMerge.js';
import { getEventStatus, openGoogleCalendar, shareToPlatform } from '../src/utils/eventStatus.js';
import { evaluateEventNotificationDue, getISTNowComponents } from '../processEventNotifications.mjs';

test('October Garuda search keeps matches in English and Telugu without spreading overviews across dates', () => {
  const overview = {
    id: 'overview',
    templeId: 'tirumala-main',
    title: 'Navaratri Brahmotsavam',
    startDate: '2026-10-10',
    endDate: '2026-10-18',
    vahanam: 'Garuda Vahanam (Oct 14)',
    description: 'Garuda Vahana Seva is one of the nine days.'
  };
  const matching = INITIAL_EVENTS.find(event =>
    event.startDate.startsWith('2026-10') && /garuda vahana/i.test(event.title)
  );
  assert.ok(matching, 'Expected an actual October Garuda event');
  const events = [overview, matching, { ...matching, id: 'other-shrine', templeId: 'tiruchanur' }];
  for (const query of ['Garuda Vahanam', ' GARUDA  Vahana Seva ', 'గరుడ వాహనం', 'గరుడ వాహన సేవ']) {
    const filtered = filterCalendarEvents(events, { query, templeId: matching.templeId });
    assert.deepEqual(filtered.map(event => event.id), [matching.id]);
    assert.deepEqual(getEventsForDate(filtered, matching.startDate).map(event => event.id), [matching.id]);
    assert.deepEqual(getEventsForDate(filtered, '2026-10-01'), []);
  }
  assert.deepEqual(filterCalendarEvents(events, { query: '', templeId: matching.templeId }).map(event => event.id), [overview.id, matching.id]);
  assert.deepEqual(filterCalendarEvents(events, { query: 'Garuda Vahana Seva', templeId: 'tiruchanur' }).map(event => event.id), ['other-shrine']);
});

test('the retired window cannot return from fallback, cache, or Supabase', () => {
  const legacy = {
    id: 'ttd-2026-12-vaikunta-ekadasi-spells',
    title: 'Tirumala Vaikunta Ekadasi 5-Spell Seva & Darshan Window (Dec 16 – 30)',
    startDate: '2026-12-16', endDate: '2026-12-30'
  };
  const firstDays = INITIAL_EVENTS.find(event => event.id === 'ttd-2026-12-20');
  const oldCloud = {
    ...firstDays, title: 'Old title', endDate: '2026-12-21', startTime: '01:30:00',
    notificationEligible: true, descriptionTe: 'Old Telugu text', images: ['existing.jpg']
  };
  const obsoleteContinuation = { ...firstDays, id: 'ttd-2026-12-vaikuntha-dwara-dec22-29', startDate: '2026-12-22' };
  const current = mergeEvents([legacy, oldCloud, obsoleteContinuation], [
    { ...legacy, id: 'legacy-clone', title: legacy.title + ' (Day 15)' },
    ...INITIAL_EVENTS
  ], new Set(), { preferInitial: true });
  assert.ok(!current.some(event => event.id === legacy.id || event.id === 'legacy-clone'));
  assert.ok(!mergeEvents([legacy], [], new Set()).length);
  for (let day = 16; day <= 30; day++) {
    assert.ok(!getEventsForDate(current, `2026-12-${day}`).some(event => event.id === legacy.id));
  }
  assert.deepEqual(evaluateEventNotificationDue({
    ...legacy, temple_id: 'tirumala-main', start_date: legacy.startDate, notification_eligible: true
  }, getISTNowComponents('2026-12-16T07:00:00+05:30')), {
    isDue: false, reason: 'retired_event'
  });
  const corrected = current.find(event => event.id === firstDays.id);
  assert.equal(corrected.title, firstDays.title);
  assert.equal(corrected.descriptionTe, firstDays.descriptionTe);
  assert.deepEqual(corrected.images, ['existing.jpg']);
  assert.equal(corrected.endDate, '2026-12-29');
  assert.equal(corrected.startTime, null);
  assert.equal(corrected.notificationEligible, false);
  assert.ok(!current.some(event => event.id === obsoleteContinuation.id));
  assert.ok(current.some(event => event.id === 'ttd-quota-2026-12-vaikunta-ekadasi-slots'));
});

test('the six Vaikuntha calendar milestones use official IST dates and bilingual text', () => {
  assert.deepEqual(VAIKUNTHA_2026_RELEASES.map(event => [event.startDate, event.startTime]), [
    ['2026-11-28', '10:00:00'],
    ['2026-11-30', '10:00:00'],
    ['2026-12-01', '10:00:00'],
    ['2026-12-05', '17:00:00'],
    ['2026-12-07', '15:00:00'],
    ['2026-12-08', '10:00:00']
  ]);
  for (const event of VAIKUNTHA_2026_RELEASES) {
    assert.equal(INITIAL_EVENTS.filter(item => item.id === event.id).length, 1);
    assert.equal(event.notificationEligible, false);
    assert.match(event.titleTe + event.descriptionTe, /[\u0c00-\u0c7f]/);
  }
  assert.match(VAIKUNTHA_2026_RELEASES[0].descriptionTe, /మహాలఘు దర్శనం/);
  const quota = VAIKUNTHA_2026_RELEASES[0];
  assert.equal(getEventStatus(quota, getISTNowComponents('2026-11-28T10:15:00+05:30')).statusEn, 'Scheduled time reached');
  assert.equal(getEventStatus(quota, getISTNowComponents('2026-11-29T10:15:00+05:30')).statusEn, 'Scheduled date passed');
  assert.equal(VAIKUNTHA_2026_BOOKING_IDS.size, 6);
  assert.equal(VAIKUNTHA_2026_BOOKING_IDS.has(VAIKUNTHA_2026_FESTIVAL.id), false);
  assert.match(VAIKUNTHA_2026_RELEASES[2].description, /registration runs from December 1/i);
  assert.equal(new URL(TTD_BOOKING_PORTAL).hostname, 'ttdevasthanams.ap.gov.in');
  assert.equal(new URL(VAIKUNTHA_2026_SOURCE).hostname, 'news.tirumala.org');
});

test('one continuous Vaikunta festival numbers all ten days and has religious copy in both languages', () => {
  const festival = INITIAL_EVENTS.find(event => event.id === VAIKUNTHA_2026_FESTIVAL.id);
  assert.deepEqual([festival.startDate, festival.endDate], ['2026-12-20', '2026-12-29']);
  assert.equal(festival.startTime, null);
  assert.equal(festival.endTime, null);
  assert.equal(INITIAL_EVENTS.filter(event => event.id === festival.id).length, 1);
  assert.ok(!INITIAL_EVENTS.some(event => event.id === 'ttd-2026-12-vaikuntha-dwara-dec22-29'));
  const cards = expandFestivalCalendarEvents([festival]);
  const booking = /booking|quota|e[–-]?dip|srivani|\bvip\b|special entry|ticket|token|బుకింగ్|కోటా|ఈ[-–]డిప్|శ్రీవాణి|వీఐపీ|ప్రత్యేక ప్రవేశ|టికెట్|టోకెన్/i;
  assert.equal(cards.length, 10);
  for (let index = 0; index < 10; index++) {
    const date = `2026-12-${20 + index}`;
    const day = index + 1;
    const [grid] = getEventsForDate([festival], date);
    const title = index === 0 ? 'Vaikunta Ekadasi' : index === 1 ? 'Vaikunta Dwadasi' : 'Vaikunta Dwara Darshanam';
    const titleTe = index === 0 ? 'వైకుంఠ ఏకాదశి' : index === 1 ? 'వైకుంఠ ద్వాదశి' : 'వైకుంఠ ద్వార దర్శనం';
    assert.equal(grid.id, festival.id);
    assert.equal(grid.calendarDate, date);
    assert.equal(grid.dayNumber, day);
    assert.equal(grid.title, `${title} (Day ${day})`);
    assert.equal(grid.titleTe, `${titleTe} (${day}వ రోజు)`);
    assert.doesNotMatch(grid.description, booking);
    assert.doesNotMatch(grid.descriptionTe, booking);
    assert.deepEqual(cards[index], grid);
  }
  assert.match(cards[0].description, /Golden Chariot/);
  assert.match(cards[9].description, /Pedda Sattumora/);
  assert.ok(INITIAL_EVENTS.some(event => event.id === 'ttd-2026-12-29-tirumala-pedda-sattumora'));
  assert.deepEqual(getEventsForDate([festival], '2026-12-19'), []);
  assert.deepEqual(getEventsForDate([festival], '2026-12-30'), []);
  assert.equal(projectVaikunthaDay(festival, '2026-12-20-invalid'), festival);
  const openedUrls = [];
  globalThis.window = { open: url => openedUrls.push(new URL(url)) };
  try {
    openGoogleCalendar(cards[9]);
  } finally {
    delete globalThis.window;
  }
  assert.equal(openedUrls[0].searchParams.get('dates'), '20261229/20261230');
  assert.equal(evaluateEventNotificationDue({
    id: festival.id, temple_id: festival.templeId, start_date: festival.startDate,
    start_time: '01:30:00', notification_eligible: true
  }, getISTNowComponents('2026-12-20T01:00:00+05:30')).isDue, false);
});

test('Batch 1.3 Adhyayanotsavam projected-day selection, modal metadata, and deep-link resolution remain consistent', () => {
  const parent = INITIAL_EVENTS.find((event) => event.id === ADHYAYANOTSAVAM_ID);
  assert.ok(parent, 'Adhyayanotsavam parent event must exist in INITIAL_EVENTS');
  assert.equal(parent.startDate, '2026-12-09');
  assert.equal(parent.endDate, '2027-01-02');
  assert.equal(parent.dailyRecitations, undefined);

  // 1 & 2. Day 1 and Day 25 projection (EN & TE neutral labels)
  const day1 = projectAdhyayanotsavamDay(parent, '2026-12-09');
  assert.equal(day1.dayNumber, 1);
  assert.equal(day1.calendarDate, '2026-12-09');
  assert.equal(day1.title, 'Tirumala Srivari Adhyayanotsavam (Day 1)');
  assert.equal(day1.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (1వ రోజు)');
  assert.equal(day1.description, parent.description);
  assert.equal(day1.descriptionTe, parent.descriptionTe);

  const day25 = projectAdhyayanotsavamDay(parent, '2027-01-02');
  assert.equal(day25.dayNumber, 25);
  assert.equal(day25.calendarDate, '2027-01-02');
  assert.equal(day25.title, 'Tirumala Srivari Adhyayanotsavam (Day 25)');
  assert.equal(day25.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (25వ రోజు)');

  // 3 & 4. Intermediate day selection from calendar + modal live-event sync keeps Day 12 identity
  const day12CalendarEvents = getEventsForDate(INITIAL_EVENTS, '2026-12-20');
  const selectedDay12 = day12CalendarEvents.find((event) => event.id === ADHYAYANOTSAVAM_ID);
  assert.ok(selectedDay12, 'Day 12 (2026-12-20) must be present in calendar events');
  assert.equal(selectedDay12.dayNumber, 12);
  assert.equal(selectedDay12.calendarDate, '2026-12-20');
  assert.equal(selectedDay12.title, 'Tirumala Srivari Adhyayanotsavam (Day 12)');
  assert.equal(selectedDay12.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (12వ రోజు)');

  const mergedWithCloud = mergeEvents(INITIAL_EVENTS, [{
    ...parent,
    location: 'Srivari Temple, Tirumala (Cloud Updated)'
  }], new Set());
  const latestParent = mergedWithCloud.find((event) => event.id === ADHYAYANOTSAVAM_ID);
  const modalResolved = resolveSelectedEvent(latestParent, selectedDay12.calendarDate);
  assert.equal(modalResolved.title, 'Tirumala Srivari Adhyayanotsavam (Day 12)');
  assert.equal(modalResolved.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (12వ రోజు)');
  assert.equal(modalResolved.calendarDate, '2026-12-20');
  assert.equal(modalResolved.location, 'Srivari Temple, Tirumala (Cloud Updated)');
  assert.equal(modalResolved.description, parent.description);
  assert.equal(modalResolved.descriptionTe, parent.descriptionTe);

  // Share link preserves projected day query parameter
  const sharedTwitterUrls = [];
  globalThis.window = {
    location: { origin: 'https://thetirumalaverse.com', protocol: 'https:', host: 'thetirumalaverse.com', href: 'https://thetirumalaverse.com/calendar' },
    open: (url) => sharedTwitterUrls.push(new URL(url))
  };
  try {
    shareToPlatform('x', modalResolved, 'en');
  } finally {
    delete globalThis.window;
  }
  const sharedText = sharedTwitterUrls[0].searchParams.get('text') || '';
  assert.ok(sharedText.includes(`?event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20`));

  // 5 & 6. Deep-link URL building, simulated browser refresh, and closing modal navigation
  const pushedUrl = buildEventDeepLinkUrl('/calendar?search=Adhyayanotsavam#top', selectedDay12);
  assert.equal(pushedUrl, `/calendar?search=Adhyayanotsavam&event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20#top`);

  const refreshedEvent = resolveEventFromSearch(mergedWithCloud, pushedUrl.slice(pushedUrl.indexOf('?'), pushedUrl.indexOf('#')));
  assert.equal(refreshedEvent?.title, 'Tirumala Srivari Adhyayanotsavam (Day 12)');
  assert.equal(refreshedEvent?.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (12వ రోజు)');
  assert.equal(refreshedEvent?.calendarDate, '2026-12-20');

  const closedUrl = buildEventDeepLinkUrl(pushedUrl, null);
  assert.equal(closedUrl, '/calendar?search=Adhyayanotsavam#top');

  // 7. Parent-event deep link (no eventDay) and regular event deep link compatibility
  const resolvedParent = resolveEventFromSearch(INITIAL_EVENTS, `?event=${ADHYAYANOTSAVAM_ID}`);
  assert.equal(resolvedParent?.id, ADHYAYANOTSAVAM_ID);
  assert.equal(resolvedParent?.title, 'Tirumala Srivari Adhyayanotsavam');
  assert.equal(resolvedParent?.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం');
  assert.equal(resolvedParent?.calendarDate, undefined);

  const regularEvent = resolveEventFromSearch(INITIAL_EVENTS, '?event=ttd-2026-01-02');
  assert.equal(regularEvent?.id, 'ttd-2026-01-02');
  assert.equal(regularEvent?.calendarDate, undefined);

  // Out-of-range, invalid calendar dates, and incomplete parent objects fall back cleanly without Day NaN
  for (const invalidDay of ['2026-12-08', '2026-12-32', '2027-01-03', 'invalid-date']) {
    const fallback = resolveEventFromSearch(INITIAL_EVENTS, `?event=${ADHYAYANOTSAVAM_ID}&eventDay=${invalidDay}`);
    assert.equal(fallback?.id, ADHYAYANOTSAVAM_ID);
    assert.equal(fallback?.calendarDate, undefined);
    assert.ok(!String(fallback?.title || '').includes('NaN'));
  }
  const incompleteFallback = projectAdhyayanotsavamDay({ id: ADHYAYANOTSAVAM_ID, title: parent.title }, '2026-12-20');
  assert.equal(incompleteFallback.title, parent.title);
  assert.equal(incompleteFallback.calendarDate, undefined);

  // 8 & 9. All 25 projected days keep neutral labels and zero unverified daily recitation text
  const expanded = expandFestivalCalendarEvents([parent]).filter((event) => event.id === ADHYAYANOTSAVAM_ID);
  assert.equal(expanded.length, 25);
  expanded.forEach((entry, index) => {
    const dayNum = index + 1;
    assert.equal(entry.dayNumber, dayNum);
    assert.equal(entry.title, `Tirumala Srivari Adhyayanotsavam (Day ${dayNum})`);
    assert.equal(entry.titleTe, `తిరుమల శ్రీవారి అధ్యయనోత్సవం (${dayNum}వ రోజు)`);
    assert.equal(entry.dailyRecitations, undefined);
    assert.ok(!/Pagal\s*Paththu|Rapattu\s*[-—]|recitation\s+schedule/i.test(`${entry.title} ${entry.description}`));
    assert.ok(!/పగల్\s*పత్తు|రాపత్తు\s*[-—]/.test(`${entry.titleTe} ${entry.descriptionTe}`));
  });

  // 10. Vaikuntha Ekadasi and Brahmotsavam handling remain unaffected
  const vaikunthaParent = resolveEventFromSearch(INITIAL_EVENTS, `?event=${VAIKUNTHA_2026_FESTIVAL.id}`);
  assert.equal(vaikunthaParent?.id, VAIKUNTHA_2026_FESTIVAL.id);
  assert.equal(vaikunthaParent?.dayNumber, 1);
  assert.equal(vaikunthaParent?.calendarDate, VAIKUNTHA_2026_FESTIVAL.startDate);

  const vaikunthaDay6 = resolveEventFromSearch(INITIAL_EVENTS, `?event=${VAIKUNTHA_2026_FESTIVAL.id}&eventDay=2026-12-25`);
  assert.equal(vaikunthaDay6?.id, VAIKUNTHA_2026_FESTIVAL.id);
  assert.equal(vaikunthaDay6?.dayNumber, 6);
  assert.equal(vaikunthaDay6?.calendarDate, '2026-12-25');

  const brahmotsavamParent = INITIAL_EVENTS.find(
    (event) => /brahmotsavam/i.test(event.title || '') && event.startDate && event.endDate && event.startDate !== event.endDate
  );
  assert.ok(brahmotsavamParent, 'Brahmotsavam multi-day event must still exist');
  const garudaOverlap = getEventsForDate([
    brahmotsavamParent,
    {
      id: 'brahmotsavam-single-day-test',
      title: 'Tirumala Garuda Seva',
      startDate: brahmotsavamParent.startDate,
      endDate: brahmotsavamParent.startDate,
      category: 'brahmotsavam'
    }
  ], brahmotsavamParent.startDate);
  assert.deepEqual(garudaOverlap.map((event) => event.id), ['brahmotsavam-single-day-test']);
});

test('Batch 1.3a deep-link popstate edge cases and history close actions', () => {
  // 1. Unknown event ID in popstate clears modal state
  assert.deepEqual(
    resolvePopStateEvent(INITIAL_EVENTS, '?event=nonexistent-event-id'),
    { shouldUpdate: true, event: null }
  );
  // Valid projected-day link resolves in popstate
  const popProjected = resolvePopStateEvent(
    INITIAL_EVENTS,
    `?event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20`
  );
  assert.equal(popProjected.shouldUpdate, true);
  assert.equal(popProjected.event?.calendarDate, '2026-12-20');
  assert.equal(popProjected.event?.title, 'Tirumala Srivari Adhyayanotsavam (Day 12)');
  // URL without event parameter closes modal
  assert.deepEqual(
    resolvePopStateEvent(INITIAL_EVENTS, '?search=Adhyayanotsavam'),
    { shouldUpdate: true, event: null }
  );
  // Empty/uninitialized events list defers update
  assert.deepEqual(
    resolvePopStateEvent([], `?event=${ADHYAYANOTSAVAM_ID}`),
    { shouldUpdate: false, event: null }
  );

  // 2. Null event selection returns null
  assert.equal(resolveSelectedEvent(null, '2026-12-20'), null);

  // 3. Empty or missing event query returns null
  assert.equal(resolveEventFromSearch(INITIAL_EVENTS, ''), null);
  assert.equal(resolveEventFromSearch(INITIAL_EVENTS, '?search=Adhyayanotsavam'), null);

  // 4. Regular event deep link removes stale eventDay while preserving search and hash
  const regularEvent = INITIAL_EVENTS.find((event) => event.id === 'ttd-2026-01-02');
  assert.ok(regularEvent);
  assert.equal(
    buildEventDeepLinkUrl(
      `/calendar?search=Utsavam&event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20#top`,
      regularEvent
    ),
    '/calendar?search=Utsavam&event=ttd-2026-01-02#top'
  );

  // 5. History close action avoids redundant Back entry for in-app modal pushes
  assert.deepEqual(
    getEventModalCloseAction(
      { tab: 'calendar-page', eventModal: true },
      `/calendar?search=Utsavam&event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20#top`
    ),
    { type: 'back', url: null }
  );
  // Direct deep-link load (no eventModal flag) strips event params with replaceState
  assert.deepEqual(
    getEventModalCloseAction(
      { tab: 'calendar-page' },
      `/calendar?search=Utsavam&event=${ADHYAYANOTSAVAM_ID}&eventDay=2026-12-20#top`
    ),
    { type: 'replace', url: '/calendar?search=Utsavam#top' }
  );
  // No event params present requires no history mutation
  assert.deepEqual(
    getEventModalCloseAction(null, '/calendar?search=Utsavam#top'),
    { type: 'none', url: '/calendar?search=Utsavam#top' }
  );
});

test('projectAdhyayanotsavamDay is idempotent across repeated and changed-day projections', () => {
  const parent = INITIAL_EVENTS.find((event) => event.id === ADHYAYANOTSAVAM_ID);
  assert.ok(parent, 'Adhyayanotsavam parent event must exist in INITIAL_EVENTS');

  const first = projectAdhyayanotsavamDay(parent, '2026-12-20');
  const second = projectAdhyayanotsavamDay(first, '2026-12-20');

  assert.equal(second.title, first.title);
  assert.equal(second.titleTe, first.titleTe);
  assert.equal(second.title, 'Tirumala Srivari Adhyayanotsavam (Day 12)');
  assert.equal(second.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (12వ రోజు)');
  assert.equal((second.title.match(/\(Day \d+\)/g) || []).length, 1);
  assert.equal((second.titleTe.match(/\(\d+వ రోజు\)/g) || []).length, 1);
  assert.equal(second.id, parent.id);
  assert.equal(second.calendarDate, '2026-12-20');
  assert.equal(second.dayNumber, 12);
  assert.equal(second.startDate, parent.startDate);
  assert.equal(second.endDate, parent.endDate);

  // Projecting an already-projected event for a different day replaces the previous suffix
  const reprojected = projectAdhyayanotsavamDay(first, '2026-12-25');
  assert.equal(reprojected.title, 'Tirumala Srivari Adhyayanotsavam (Day 17)');
  assert.equal(reprojected.titleTe, 'తిరుమల శ్రీవారి అధ్యయనోత్సవం (17వ రోజు)');
  assert.equal((reprojected.title.match(/\(Day \d+\)/g) || []).length, 1);
  assert.equal((reprojected.titleTe.match(/\(\d+వ రోజు\)/g) || []).length, 1);
  assert.equal(reprojected.id, parent.id);
  assert.equal(reprojected.calendarDate, '2026-12-25');
  assert.equal(reprojected.dayNumber, 17);
  assert.equal(reprojected.startDate, parent.startDate);
  assert.equal(reprojected.endDate, parent.endDate);
});
