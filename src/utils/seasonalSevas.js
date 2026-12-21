import { getIndiaDateString } from './indiaTime.js';

export const TIRUPPAVAI_START_DATE_IST = '2026-12-17';
export const TIRUPPAVAI_END_DATE_IST = '2027-01-14';

export const TIRUPPAVAI_SCHEDULE_COPY = {
  en: {
    name: 'Tiruppavai',
    desc: 'Sacred recitation of Andal’s 30 pasurams in place of Suprabhatam (17 Dec 2026 – 14 Jan 2027)',
    ekantaTitle:
      'Ekanta Seva (generally performed to Sri Krishna Swamy instead of Bhoga Srinivasa Murthy)',
  },
  te: {
    name: 'తిరుప్పావై',
    desc: 'సుప్రభాతం స్థానంలో ఆండాళ్ రచించిన 30 పాశురాల పారాయణం (17 డిసెంబర్ 2026 – 14 జనవరి 2027)',
    ekantaTitle:
      'ఏకాంతసేవ (సాధారణంగా భోగశ్రీనివాసమూర్తికి బదులుగా శ్రీకృష్ణస్వామివారికి నిర్వహిస్తారు)',
  },
};

export function isTiruppavaiPeriod(dateOrIndiaDateStr = new Date()) {
  const dateStr =
    typeof dateOrIndiaDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrIndiaDateStr)
      ? dateOrIndiaDateStr
      : getIndiaDateString(
          dateOrIndiaDateStr instanceof Date ? dateOrIndiaDateStr : new Date(dateOrIndiaDateStr)
        );
  return dateStr >= TIRUPPAVAI_START_DATE_IST && dateStr <= TIRUPPAVAI_END_DATE_IST;
}

export function getSeasonalDailyScheduleItem(
  item,
  { lang = 'en', indiaDate = getIndiaDateString() } = {}
) {
  if (!item || !isTiruppavaiPeriod(indiaDate)) {
    return item;
  }

  const copy = lang === 'te' ? TIRUPPAVAI_SCHEDULE_COPY.te : TIRUPPAVAI_SCHEDULE_COPY.en;

  if (item.seva === 'Suprabhatam') {
    return {
      ...item,
      seva: copy.name,
      desc: copy.desc,
      seasonalReplacement: 'tiruppavai',
    };
  }

  if (item.seva === 'Ekanta Seva') {
    return {
      ...item,
      seva: copy.ekantaTitle,
      seasonalNote: 'ekanta-krishna-swamy',
    };
  }

  return item;
}
