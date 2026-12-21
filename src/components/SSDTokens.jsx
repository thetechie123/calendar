import React, { useEffect, useState } from "react";
import { Zap } from "lucide-react";
import SSDTokenActivity from "./tokens/SSDTokenActivity";
import SSDTokenAnnouncement from "./tokens/SSDTokenAnnouncement";
import SSDTokenHistory from "./tokens/SSDTokenHistory";
import SSDTokenHowItWorks from "./tokens/SSDTokenHowItWorks";
import SSDTokenImportantInfo from "./tokens/SSDTokenImportantInfo";
import SSDTokenLiveStatus from "./tokens/SSDTokenLiveStatus";
import SSDTokenLocations from "./tokens/SSDTokenLocations";
import SSDTokenRequirements from "./tokens/SSDTokenRequirements";
import SSDTokenFAQ from "./tokens/SSDTokenFAQ";
import SSDVsDDComparison from "./tokens/SSDVsDDComparison";
import {
  getRecentTokenHistory,
  getTodayTokenData,
} from "../utils/tokenCloud";
import { getIndiaDateString, isIndiaWednesday } from "../utils/indiaTime";
import { isTokenIssuanceSuspended } from "../data/tokenAnnouncementData";
import {
  buildTokenActivityEvents,
  getLatestObservation,
} from "../utils/tokenUtils";
import { TOKEN_FAQS } from "../data/tokenFaqData";
import { pullTokenFaqsFromCloud } from "../utils/tokenFaqCloud";
import { updateTokenFaqStructuredData } from "../utils/structuredData";

export default function SSDDTokens({ lang = "en", themeMode = "dark" }) {
  const isLight = themeMode === "light";

  const [tokenFaqs, setTokenFaqs] = useState(TOKEN_FAQS);

  useEffect(() => {
    let cancelled = false;

    pullTokenFaqsFromCloud().then((result) => {
      if (!cancelled && result.success && Array.isArray(result.faqs) && result.faqs.length > 0) {
        setTokenFaqs(result.faqs);
        updateTokenFaqStructuredData(result.faqs);
      }
    });

    const handleFaqsUpdated = (e) => {
      if (e.detail && Array.isArray(e.detail) && e.detail.length > 0) {
        setTokenFaqs(e.detail);
        updateTokenFaqStructuredData(e.detail);
      }
    };

    window.addEventListener("token-faqs-updated", handleFaqsUpdated);

    return () => {
      cancelled = true;
      window.removeEventListener("token-faqs-updated", handleFaqsUpdated);
    };
  }, []);

  const [tokenData, setTokenData] = useState({
    tokenDay: null,
    observations: [],
    history: [],
  });

  const [historyLoading, setHistoryLoading] = useState(true);
  const [tokenLoading, setTokenLoading] = useState(true);
  const [tokenError, setTokenError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const loadTokenData = async () => {
      try {
        setTokenLoading(true);
        setTokenError(null);

        const [todayResult, historyResult] = await Promise.all([
          getTodayTokenData(),
          getRecentTokenHistory(),
        ]);

        if (!cancelled) {
          setTokenData({
            ...todayResult,
            history: historyResult,
          });
        }
      } catch (error) {
        console.error("Failed to load SSD/DD token data:", error);

        if (!cancelled) {
          setTokenError(error);
        }
      } finally {
        if (!cancelled) {
          setTokenLoading(false);
          setHistoryLoading(false);
        }
      }
    };

    loadTokenData();

    // Refresh every 10 minutes while this page is open.
    const intervalId = window.setInterval(loadTokenData, 10 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, []);

  const latestObservation = getLatestObservation(tokenData.observations);
  const tokenDay = tokenData.tokenDay;
  const isTodayWednesday = isIndiaWednesday();
  const isAnnouncementSuspended = isTokenIssuanceSuspended(getIndiaDateString());

const isNoIssuance =
  isTodayWednesday ||
  tokenDay?.issuance_status === "no_issuance";
  const hasObservation = Boolean(latestObservation);

  /*
   * Prefer the status stored on token_days because it represents
   * the current state of the entire issuance day.
   *
   * Fall back to the latest observation when necessary.
   */
  const ssdStatus =
    tokenDay?.ssd_status ?? latestObservation?.ssd_status ?? null;

  const ddStatus =
    tokenDay?.dd_status ?? latestObservation?.dd_status ?? null;

  const liveSource =
    latestObservation?.source_type === "telegram"
      ? "Telegram"
      : latestObservation?.source_type || null;

  const activityEvents = buildTokenActivityEvents({
    tokenDay,
    observations: tokenData.observations,
    lang,
  });

  const text = {
    title:
      lang === "te"
        ? "తిరుమల SSD & DD టోకెన్లు - వ్యత్యాసం, నియమాలు & లైవ్ స్టేటస్"
        : "Tirumala SSD & DD Tokens - Difference, Rules & Live Status",

    subtitle:
      lang === "te"
        ? "స్లాటెడ్ సర్వ దర్శనం (SSD) మరియు కాలినడక దివ్య దర్శనం (DD) ఉచిత ఆఫ్‌లైన్ టోకెన్ల సమగ్ర మార్గదర్శిని, కౌంటర్లు & రోజువారీ కోటా."
        : "Complete guide to Slotted Sarva Darshan (SSD) and Footpath Divya Darshan (DD) free offline tokens in Tirupati, key differences, counter locations & live quota.",

    liveStatus:
      lang === "te"
        ? "లైవ్ టోకెన్ స్థితి"
        : "Live Token Status",

    lastUpdated:
      lang === "te"
        ? "చివరిగా నవీకరించబడింది"
        : "Last updated",

    todayActivity:
      lang === "te"
        ? "ఈరోజు టోకెన్ కార్యకలాపాలు"
        : "Today's Token Activity",

    history:
      lang === "te"
        ? "ఇటీవలి టోకెన్ చరిత్ర"
        : "Recent Token History",

    where:
      lang === "te"
        ? "టోకెన్లు ఎక్కడ పొందాలి?"
        : "Where to Get Tokens",

    how:
      lang === "te"
        ? "ఎలా పనిచేస్తాయి?"
        : "How It Works",

    requirements: lang === "te" ? "అవసరాలు" : "Requirements",

    important:
      lang === "te"
        ? "ముఖ్యమైన సమాచారం"
        : "Important Information",

    noData:
      lang === "te"
        ? "ఇంకా ప్రారంభం కాలేదు"
        : "Awaiting Issuance",

    unavailable:
      lang === "te"
        ? "ప్రస్తుతం ప్రత్యక్ష టోకెన్ సమాచారం అందుబాటులో లేదు."
        : "Live token information is not available yet.",

    awaiting:
      lang === "te"
        ? "టోకెన్ సమాచారం స్వయంచాలకంగా నవీకరించబడుతుంది. ప్రత్యక్ష టోకెన్ వివరాల సేకరణ మూలం: Laxmi Telugu Tech Channel."
        : "Token information is updated automatically. Live data source: Laxmi Telugu Tech Channel.",

    source:
      lang === "te"
        ? "లైవ్ డేటా మూలం"
        : "Live Data Source",

    notAvailable:
      lang === "te"
        ? "ఇంకా సమాచారం లేదు"
        : "Information not available yet",

    noHistory:
      lang === "te"
        ? "ఇంకా చరిత్ర డేటా లేదు"
        : "No historical token data yet",

    noHistoryText:
      lang === "te"
        ? "లైవ్ డేటా మూలం అనుసంధానమైన తర్వాత రోజువారీ చరిత్ర ఇక్కడ స్వయంచాలకంగా రూపొందుతుంది."
        : "Daily token history will automatically build once the live data source is connected.",

    wednesdayNotice:
      lang === "te"
        ? "గురువారం దర్శనం కోసం బుధవారం టోకెన్లు జారీ చేయబడవు."
        : "No tokens are issued on Wednesdays for Thursday darshan.",

    genericNoIssuanceNotice:
      lang === "te"
        ? "ఈరోజు టోకెన్ల జారీ లేదు."
        : "No token issuance scheduled for today.",
  };

  const pageClass = isLight
    ? "bg-slate-50 text-slate-900"
    : "bg-[#0B0E14] text-white";

  const cardClass = isLight
    ? "bg-white border-slate-200 shadow-sm"
    : "bg-[#111722] border-white/10";

  const mutedClass = isLight ? "text-slate-600" : "text-white/65";
  const headingClass = isLight ? "text-slate-900" : "text-white";

  return (
    <main className={`min-h-[calc(100vh-120px)] ${pageClass}`}>
      <div className="max-w-6xl mx-auto px-3 sm:px-5 lg:px-8 py-5 sm:py-8">
        <SSDTokenAnnouncement lang={lang} isLight={isLight} />

        <section className={`rounded-3xl border p-6 sm:p-8 mb-4 ${isLight ? "bg-white border-slate-200" : "bg-gradient-to-br from-[#151A24] to-[#0E121A] border-[#D4AF37]/25"}`}>
          <span className="text-[#D4AF37] text-xs font-extrabold uppercase tracking-wider">Free Darshan · Offline · TTD</span>
          <h1 className={`mt-2 text-2xl sm:text-4xl font-black tracking-tight ${headingClass}`}>{text.title}</h1>
          <p className={`mt-2 text-sm sm:text-base max-w-3xl ${mutedClass}`}>{text.subtitle}</p>
        </section>

        <nav aria-label="On this page" className="flex gap-2 overflow-x-auto pb-4 [scrollbar-width:none]">
          {[["#live-status", lang === "te" ? "లైవ్" : "Live"], ["#activity", lang === "te" ? "కార్యకలాపాలు" : "Activity"],
            ["#where", lang === "te" ? "కౌంటర్లు" : "Counters"], ["#compare", "SSD vs DD"],
            ["#faq", "FAQ"], ["#history", lang === "te" ? "చరిత్ర" : "History"]].map(([href, label]) => (
            <a key={href} href={href} className={`shrink-0 rounded-full border px-3.5 py-2 text-xs font-bold ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-[#111722] border-white/10 text-white/80"}`}>{label}</a>
          ))}
        </nav>

        <SSDTokenLiveStatus
          isLight={isLight}
          cardClass={cardClass}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
          lang={lang}
          tokenDay={tokenDay}
          latestObservation={latestObservation}
          tokenLoading={tokenLoading}
          ssdStatus={ssdStatus}
          ddStatus={ddStatus}
          isNoIssuance={isNoIssuance}
          isTodayWednesday={isTodayWednesday}
          isAnnouncementSuspended={isAnnouncementSuspended}
          hasObservation={hasObservation}
          liveSource={liveSource}
        />

        <SSDTokenActivity
          isLight={isLight}
          cardClass={cardClass}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
          lang={lang}
          tokenLoading={tokenLoading}
          tokenError={tokenError}
          activityEvents={activityEvents}
          tokenDay={tokenDay}
          ssdStatus={ssdStatus}
          ddStatus={ddStatus}
          isNoIssuance={isNoIssuance}
          isTodayWednesday={isTodayWednesday}
          isAnnouncementSuspended={isAnnouncementSuspended}
        />

        <SSDTokenImportantInfo
          isLight={isLight}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
          lang={lang}
        />

        <div id="where" className="scroll-mt-24">
          <SSDTokenLocations
            cardClass={cardClass}
            headingClass={headingClass}
            mutedClass={mutedClass}
            text={text}
            isLight={isLight}
            lang={lang}
          />
        </div>

        <div id="compare" className="scroll-mt-24">
          <SSDVsDDComparison
            isLight={isLight}
            cardClass={cardClass}
            headingClass={headingClass}
            mutedClass={mutedClass}
            lang={lang}
          />
        </div>

        <SSDTokenHowItWorks
          isLight={isLight}
          cardClass={cardClass}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
        />

        <SSDTokenRequirements
          cardClass={cardClass}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
        />

        <div id="faq" className="scroll-mt-24">
          <SSDTokenFAQ
            faqs={tokenFaqs}
            isLight={isLight}
            cardClass={cardClass}
            headingClass={headingClass}
            mutedClass={mutedClass}
            lang={lang}
          />
        </div>

        <SSDTokenHistory
          lang={lang}
          isLight={isLight}
          cardClass={cardClass}
          headingClass={headingClass}
          mutedClass={mutedClass}
          text={text}
          history={tokenData.history}
          historyLoading={historyLoading}
        />
      </div>
    </main>
  );
}
