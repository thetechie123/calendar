export const TOKEN_SUSPENSION_END_DATE_IST = "2026-12-31";

export function isTokenIssuanceSuspended(indiaDateStr) {
  return (
    typeof indiaDateStr === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(indiaDateStr) &&
    indiaDateStr <= TOKEN_SUSPENSION_END_DATE_IST
  );
}

export const TOKEN_ANNOUNCEMENT_COPY = {
  en: {
    badge: "Temporary Update",
    title: "Important Announcement – SSD and DD Tokens",
    suspendedBadge: "Suspended",
    suspendedHeading: "Token Issuance Suspended",
    suspendedUntilShort: "Until 31 December 2026",
    suspendedPrefix:
      "Due to Vaikunta Dwara Darshanam, SSD and DD token issuance will remain suspended until ",
    suspendedDate: "31 December 2026",
    suspendedSuffix: ".",
    nextPrefix: "Tokens for ",
    darshanDate: "2 January 2027",
    nextMiddle: " darshan will be issued on ",
    issuanceDate: "1 January 2027",
    nextSuffix: ".",
    suspendedLabel: "Token issuance suspended until",
    nextLabel: "Tokens for 2 January 2027 darshan issued on",
  },
  te: {
    badge: "తాత్కాలిక ప్రకటన",
    title: "ముఖ్య ప్రకటన – SSD మరియు DD టోకెన్లు",
    suspendedBadge: "నిలిపివేత",
    suspendedHeading: "టోకెన్ల జారీ నిలిపివేయబడింది",
    suspendedUntilShort: "31 డిసెంబర్ 2026 వరకు",
    suspendedPrefix:
      "వైకుంఠ ద్వార దర్శనం కారణంగా, SSD మరియు DD టోకెన్ల జారీ ",
    suspendedDate: "31 డిసెంబర్ 2026",
    suspendedSuffix: " వరకు నిలిపివేయబడుతుంది.",
    nextPrefix: "",
    darshanDate: "2 జనవరి 2027",
    nextMiddle: " దర్శనం కోసం టోకెన్లు ",
    issuanceDate: "1 జనవరి 2027",
    nextSuffix: "న జారీ చేయబడతాయి.",
    suspendedLabel: "టోకెన్ల జారీ నిలిపివేత గడువు",
    nextLabel: "2 జనవరి 2027 దర్శనం టోకెన్ల జారీ తేదీ",
  },
};

export function getTokenAnnouncementCopy(lang = "en") {
  return lang === "te" ? TOKEN_ANNOUNCEMENT_COPY.te : TOKEN_ANNOUNCEMENT_COPY.en;
}
