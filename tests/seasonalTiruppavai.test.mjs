import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  TIRUPPAVAI_END_DATE_IST,
  TIRUPPAVAI_START_DATE_IST,
  getSeasonalDailyScheduleItem,
  isTiruppavaiPeriod,
} from '../src/utils/seasonalSevas.js';
import { UTSAVA_GLOSSARY_TERMS } from '../src/data/utsavaGlossary.js';

const dailyScheduleSource = readFileSync(
  new URL('../src/components/DailySchedule.jsx', import.meta.url),
  'utf8'
);

const suprabhatamRow = {
  time: '03:00 - 03:30 hrs',
  seva: 'Suprabhatam',
  desc: 'Awakening ritual with sacred hymns',
};

const ekantaRow = {
  time: '01:30 hrs',
  seva: 'Ekanta Seva',
  desc: 'Lullaby and night slumber',
};

const ekantaPrepRow = {
  time: '01:00 - 01:30 hrs',
  seva: 'Suddi and preparations for Ekanta Seva',
  desc: 'Final repose preparations',
};

const thomalaRow = {
  time: '03:30 - 04:00 hrs',
  seva: 'Thomala Seva (Ekantam)',
  desc: 'Garland decoration ritual',
};

test('Seasonal Tiruppavai window matches 17 Dec 2026 through 14 Jan 2027 inclusive in IST', () => {
  assert.equal(TIRUPPAVAI_START_DATE_IST, '2026-12-17');
  assert.equal(TIRUPPAVAI_END_DATE_IST, '2027-01-14');

  assert.equal(isTiruppavaiPeriod('2026-12-16'), false);
  assert.equal(isTiruppavaiPeriod('2026-12-17'), true);
  assert.equal(isTiruppavaiPeriod('2026-12-31'), true);
  assert.equal(isTiruppavaiPeriod('2027-01-01'), true);
  assert.equal(isTiruppavaiPeriod('2027-01-14'), true);
  assert.equal(isTiruppavaiPeriod('2027-01-15'), false);

  // Exact UTC instants around IST midnight (UTC+05:30)
  assert.equal(isTiruppavaiPeriod(new Date('2026-12-16T18:29:59Z')), false); // 2026-12-16 23:59:59 IST
  assert.equal(isTiruppavaiPeriod(new Date('2026-12-16T18:30:00Z')), true);  // 2026-12-17 00:00:00 IST
  assert.equal(isTiruppavaiPeriod(new Date('2027-01-14T18:29:59Z')), true);  // 2027-01-14 23:59:59 IST
  assert.equal(isTiruppavaiPeriod(new Date('2027-01-14T18:30:00Z')), false); // 2027-01-15 00:00:00 IST
});

test('Daily Seva Schedule replaces Suprabhatam and clarifies Ekanta Seva in EN and TE during window only', () => {
  // Outside window: before start and after end
  for (const date of ['2026-12-16', '2027-01-15']) {
    for (const lang of ['en', 'te']) {
      assert.deepEqual(
        getSeasonalDailyScheduleItem(suprabhatamRow, { lang, indiaDate: date }),
        suprabhatamRow
      );
      assert.deepEqual(
        getSeasonalDailyScheduleItem(ekantaRow, { lang, indiaDate: date }),
        ekantaRow
      );
    }
  }

  // Inside window: all key dates
  for (const date of ['2026-12-17', '2026-12-31', '2027-01-01', '2027-01-14']) {
    const enSup = getSeasonalDailyScheduleItem(suprabhatamRow, { lang: 'en', indiaDate: date });
    const teSup = getSeasonalDailyScheduleItem(suprabhatamRow, { lang: 'te', indiaDate: date });
    assert.equal(enSup.seva, 'Tiruppavai');
    assert.equal(enSup.time, suprabhatamRow.time);
    assert.equal(teSup.seva, 'తిరుప్పావై');
    assert.equal(teSup.time, suprabhatamRow.time);

    const enEkanta = getSeasonalDailyScheduleItem(ekantaRow, { lang: 'en', indiaDate: date });
    const teEkanta = getSeasonalDailyScheduleItem(ekantaRow, { lang: 'te', indiaDate: date });
    assert.equal(
      enEkanta.seva,
      'Ekanta Seva (generally performed to Sri Krishna Swamy instead of Bhoga Srinivasa Murthy)'
    );
    assert.equal(
      teEkanta.seva,
      'ఏకాంతసేవ (సాధారణంగా భోగశ్రీనివాసమూర్తికి బదులుగా శ్రీకృష్ణస్వామివారికి నిర్వహిస్తారు)'
    );

    // Other rows stay unchanged, including Ekanta Seva preparation row
    assert.deepEqual(
      getSeasonalDailyScheduleItem(ekantaPrepRow, { lang: 'en', indiaDate: date }),
      ekantaPrepRow
    );
    assert.deepEqual(
      getSeasonalDailyScheduleItem(thomalaRow, { lang: 'te', indiaDate: date }),
      thomalaRow
    );
  }
});

test('Base WEEKLY_MAIN_TEMPLE_SEVAS remains intact and Tiruppavai links to glossary', () => {
  assert.ok(dailyScheduleSource.includes("seva: 'Suprabhatam'"));
  assert.ok(dailyScheduleSource.includes("seva: 'Ekanta Seva'"));
  assert.ok(dailyScheduleSource.includes('getSeasonalDailyScheduleItem(rawItem'));
  assert.ok(dailyScheduleSource.includes("id: 'tiruppavai'"));
  assert.ok(dailyScheduleSource.includes('getIndiaDateString()'));
});

test('Dedicated Tiruppavai glossary entry exists, is searchable, and leaves other entries intact', () => {
  const entry = UTSAVA_GLOSSARY_TERMS.find((t) => t.id === 'tiruppavai');
  assert.ok(entry, 'tiruppavai glossary entry must exist');
  assert.equal(entry.term, 'Tiruppavai');
  assert.equal(entry.termTe, 'తిరుప్పావై');
  assert.equal(entry.category, 'sevas');
  assert.equal(entry.hideDefaultSource, true);
  assert.equal(entry.sourceAttribution, undefined);
  assert.ok(entry.shortDesc && entry.shortDescTe);
  assert.ok(entry.detailedMeaning && entry.detailedMeaningTe);

  // Check content covers all required details
  for (const snippet of ['Andal', 'Godadevi', 'Nachiyar', 'twelve Alwars', 'thirty', 'pasuram', 'Sri Krishna Swamy', 'Bhoga Srinivasa Murthy']) {
    assert.ok(entry.detailedMeaning.includes(snippet), `Missing EN detail: ${snippet}`);
  }
  for (const snippet of ['ఆండాళ్', 'గోదాదేవి', 'నాచియార్', 'ఆళ్వార్లలో', 'పాశురాలను', 'శ్రీకృష్ణస్వామివారికి', 'భోగశ్రీనివాసమూర్తికి']) {
    assert.ok(entry.detailedMeaningTe.includes(snippet), `Missing TE detail: ${snippet}`);
  }

  // Matches UtsavamGlossary search logic (term, termTe, shortDesc, shortDescTe, detailedMeaning, detailedMeaningTe)
  const matchesQuery = (item, query) => {
    const q = query.trim().toLowerCase();
    return [item.term, item.termTe, item.shortDesc, item.shortDescTe, item.detailedMeaning, item.detailedMeaningTe]
      .some((field) => (field || '').toLowerCase().includes(q));
  };
  for (const query of ['Tiruppavai', 'tiruppavai', 'తిరుప్పావై', 'Andal', 'Godadevi', 'Nachiyar', 'pasuram']) {
    assert.equal(matchesQuery(entry, query), true, `Expected glossary search to match "${query}"`);
  }

  // Existing entries preserved
  const suprabhatam = UTSAVA_GLOSSARY_TERMS.find((t) => t.id === 'suprabhatam');
  const margazhi = UTSAVA_GLOSSARY_TERMS.find((t) => t.id === 'margazhi-dhanurmasam-celebrations');
  assert.ok(suprabhatam, 'suprabhatam glossary entry must remain intact');
  assert.ok(margazhi, 'margazhi-dhanurmasam-celebrations glossary entry must remain intact');
});
