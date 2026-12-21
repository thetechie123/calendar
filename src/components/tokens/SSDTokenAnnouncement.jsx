import React from "react";
import { AlertTriangle, CalendarClock, Megaphone } from "lucide-react";
import { getTokenAnnouncementCopy } from "../../data/tokenAnnouncementData";

export function SSDTokenAnnouncementNotice({ lang = "en", isLight = false, className = "" }) {
  const copy = getTokenAnnouncementCopy(lang);

  return (
    <div
      data-testid="token-announcement-inline-notice"
      className={`flex gap-3 rounded-xl border p-3.5 ${
        isLight
          ? "bg-amber-50 border-amber-200 text-amber-950"
          : "bg-amber-500/10 border-amber-500/30 text-amber-100"
      } ${className}`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
      <div className="space-y-1 text-xs leading-relaxed">
        <p className={`font-extrabold ${isLight ? "text-slate-900" : "text-white"}`}>
          {copy.title}
        </p>
        <p>
          {copy.suspendedPrefix}
          {copy.suspendedDate}
          {copy.suspendedSuffix}
        </p>
        <p>
          {copy.nextPrefix}
          {copy.darshanDate}
          {copy.nextMiddle}
          {copy.issuanceDate}
          {copy.nextSuffix}
        </p>
      </div>
    </div>
  );
}

export default function SSDTokenAnnouncement({ lang = "en", isLight = false }) {
  const copy = getTokenAnnouncementCopy(lang);

  const containerClass = isLight
    ? "bg-amber-50 border-amber-300 shadow-sm"
    : "bg-gradient-to-br from-amber-500/15 via-[#171B24] to-orange-500/10 border-amber-400/50 shadow-lg shadow-amber-950/20";

  const iconBoxClass = isLight
    ? "bg-amber-100 text-amber-800 border-amber-300"
    : "bg-amber-500/20 text-amber-300 border-amber-400/40";

  const badgeClass = isLight
    ? "bg-orange-100 text-orange-900 border-orange-300"
    : "bg-[#FF5722]/20 text-orange-200 border-[#FF5722]/40";

  const headingClass = isLight ? "text-slate-900" : "text-white";
  const bodyClass = isLight ? "text-slate-800" : "text-slate-100/90";

  const dateCardClass = isLight
    ? "bg-white/90 border-amber-200"
    : "bg-[#0B0E14]/70 border-amber-400/25";

  const dateLabelClass = isLight ? "text-slate-600" : "text-amber-100/75";
  const dateValueClass = isLight ? "text-amber-950" : "text-amber-200";

  return (
    <section
      id="token-announcement"
      data-testid="token-announcement-banner"
      aria-labelledby="ssd-dd-announcement-title"
      className={`relative overflow-hidden rounded-2xl sm:rounded-3xl border-2 mb-5 tv-fade-up ${containerClass}`}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-[#FF5722] via-amber-500 to-[#D4AF37]"
      />

      <div className="p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-4">
          <div
            aria-hidden="true"
            className={`flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl border ${iconBoxClass}`}
          >
            <Megaphone className="h-5 w-5" />
          </div>

          <div className="min-w-0 flex-1">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider ${badgeClass}`}
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.badge}</span>
            </span>

            <h2
              id="ssd-dd-announcement-title"
              className={`mt-2 text-lg sm:text-xl font-black tracking-tight ${headingClass}`}
            >
              {copy.title}
            </h2>

            <div className={`mt-2.5 space-y-2 text-sm sm:text-[15px] leading-relaxed ${bodyClass}`}>
              <p>
                {copy.suspendedPrefix}
                {copy.suspendedDate}
                {copy.suspendedSuffix}
              </p>
              <p>
                {copy.nextPrefix}
                {copy.darshanDate}
                {copy.nextMiddle}
                {copy.issuanceDate}
                {copy.nextSuffix}
              </p>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className={`rounded-xl border px-3.5 py-2.5 ${dateCardClass}`}>
                <p className={`text-[11px] font-semibold uppercase tracking-wide ${dateLabelClass}`}>
                  {copy.suspendedLabel}
                </p>
                <p className={`mt-0.5 text-sm sm:text-base font-black ${dateValueClass}`}>
                  {copy.suspendedDate}
                </p>
              </div>

              <div className={`rounded-xl border px-3.5 py-2.5 ${dateCardClass}`}>
                <p className={`text-[11px] font-semibold uppercase tracking-wide ${dateLabelClass}`}>
                  {copy.nextLabel}
                </p>
                <p className={`mt-0.5 text-sm sm:text-base font-black ${dateValueClass}`}>
                  {copy.issuanceDate}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
