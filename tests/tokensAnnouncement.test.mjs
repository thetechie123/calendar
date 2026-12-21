import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  getTokenAnnouncementCopy,
  isTokenIssuanceSuspended,
} from "../src/data/tokenAnnouncementData.js";

const tokensPageSource = readFileSync(
  new URL("../src/components/SSDTokens.jsx", import.meta.url),
  "utf8"
);

const announcementSource = readFileSync(
  new URL("../src/components/tokens/SSDTokenAnnouncement.jsx", import.meta.url),
  "utf8"
);

const liveStatusSource = readFileSync(
  new URL("../src/components/tokens/SSDTokenLiveStatus.jsx", import.meta.url),
  "utf8"
);

const activitySource = readFileSync(
  new URL("../src/components/tokens/SSDTokenActivity.jsx", import.meta.url),
  "utf8"
);

test("English announcement matches the exact required wording and dates", () => {
  const copy = getTokenAnnouncementCopy("en");
  assert.equal(copy.title, "Important Announcement – SSD and DD Tokens");
  assert.equal(
    `${copy.suspendedPrefix}${copy.suspendedDate}${copy.suspendedSuffix}`,
    "Due to Vaikunta Dwara Darshanam, SSD and DD token issuance will remain suspended until 31 December 2026."
  );
  assert.equal(
    `${copy.nextPrefix}${copy.darshanDate}${copy.nextMiddle}${copy.issuanceDate}${copy.nextSuffix}`,
    "Tokens for 2 January 2027 darshan will be issued on 1 January 2027."
  );
});

test("Telugu announcement preserves exact dates and consistent meaning", () => {
  const copy = getTokenAnnouncementCopy("te");
  assert.equal(copy.title, "ముఖ్య ప్రకటన – SSD మరియు DD టోకెన్లు");
  assert.equal(
    `${copy.suspendedPrefix}${copy.suspendedDate}${copy.suspendedSuffix}`,
    "వైకుంఠ ద్వార దర్శనం కారణంగా, SSD మరియు DD టోకెన్ల జారీ 31 డిసెంబర్ 2026 వరకు నిలిపివేయబడుతుంది."
  );
  assert.equal(
    `${copy.nextPrefix}${copy.darshanDate}${copy.nextMiddle}${copy.issuanceDate}${copy.nextSuffix}`,
    "2 జనవరి 2027 దర్శనం కోసం టోకెన్లు 1 జనవరి 2027న జారీ చేయబడతాయి."
  );
  assert.equal(copy.suspendedDate, "31 డిసెంబర్ 2026");
  assert.equal(copy.darshanDate, "2 జనవరి 2027");
  assert.equal(copy.issuanceDate, "1 జనవరి 2027");
});

test("Announcement is rendered near the top of /tokens before existing token sections", () => {
  const announcementIndex = tokensPageSource.indexOf("<SSDTokenAnnouncement");
  const heroIndex = tokensPageSource.indexOf("Free Darshan · Offline · TTD");
  const liveStatusIndex = tokensPageSource.indexOf("<SSDTokenLiveStatus");

  assert.ok(announcementIndex > 0, "SSDTokenAnnouncement must be rendered in SSDTokens.jsx");
  assert.ok(heroIndex > announcementIndex, "Announcement must appear before the token hero heading");
  assert.ok(liveStatusIndex > announcementIndex, "Announcement must appear before live token status");
});

test("Inline dates are not highlighted and notice also appears in Live Token Status and Today's Token Activity", () => {
  assert.ok(!announcementSource.includes("dateHighlightClass"), "Inline date highlight pill styling must be removed");
  assert.ok(!announcementSource.includes("bg-amber-200/80"), "Yellow inline date highlight must be removed");
  assert.ok(liveStatusSource.includes("<SSDTokenAnnouncementNotice"), "Live Token Status must include the announcement notice");
  assert.ok(liveStatusSource.includes('state === "suspended"'), "Live Token Status cards must show Suspended instead of Awaiting Issuance");
  assert.ok(activitySource.includes("<SSDTokenAnnouncementNotice"), "Today's Token Activity must include the announcement notice");
  assert.ok(activitySource.includes('tone="suspended"'), "Today's Token Activity must show Token Issuance Suspended when empty");
  assert.equal(isTokenIssuanceSuspended("2026-12-21"), true);
  assert.equal(isTokenIssuanceSuspended("2026-12-31"), true);
  assert.equal(isTokenIssuanceSuspended("2027-01-01"), false);
  assert.equal(isTokenIssuanceSuspended(null), false);
});

test("Announcement supports accessible markup, light/dark themes, and preserves existing page imports", () => {
  assert.ok(announcementSource.includes('aria-labelledby="ssd-dd-announcement-title"'));
  assert.ok(announcementSource.includes('id="ssd-dd-announcement-title"'));
  assert.ok(announcementSource.includes("isLight"));
  assert.ok(announcementSource.includes("bg-amber-50"));
  assert.ok(announcementSource.includes("from-amber-500/15"));

  for (const existingComponent of [
    "<SSDTokenLiveStatus",
    "<SSDTokenActivity",
    "<SSDTokenImportantInfo",
    "<SSDTokenLocations",
    "<SSDVsDDComparison",
    "<SSDTokenHowItWorks",
    "<SSDTokenRequirements",
    "<SSDTokenFAQ",
    "<SSDTokenHistory",
  ]) {
    assert.ok(tokensPageSource.includes(existingComponent), `Missing ${existingComponent}`);
  }
});
