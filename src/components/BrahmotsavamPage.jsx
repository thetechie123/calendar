import React, { useState, useEffect } from 'react';
import {
  Scale,
  History,
  ArrowRight
} from 'lucide-react';
import useTheme from '../hooks/useTheme';
import BrahmotsavamHero from './brahmotsavam/BrahmotsavamHero';
import BrahmotsavamTheology from './brahmotsavam/BrahmotsavamTheology';
import BrahmotsavamHistory from './brahmotsavam/BrahmotsavamHistory';

export default function BrahmotsavamPage({
  events = [],
  lang = 'en',
  themeMode: propThemeMode,
  onNavigateToCalendarSearch,
  onSelectEvent,
  onNavigatePath
}) {
  const { themeMode: hookThemeMode } = useTheme();
  const themeMode = propThemeMode || hookThemeMode;
  const isLight = themeMode === 'light';
  const isEn = lang === 'en';

  const [activeTab, setActiveTab] = useState('why-two');

  // Auto-scroll to top on tab change
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [activeTab]);

  const tabs = [
    { id: 'why-two', labelEn: '⚡ Why 2 Brahmotsavams?', labelTe: '⚡ ద్వి-బ్రహ్మోత్సవ రహస్యం', icon: Scale },
    { id: 'history', labelEn: '📜 History & Inscriptions', labelTe: '📜 శాసనాలు & చరిత్ర', icon: History },
  ];

  const navBg = isLight
    ? 'bg-amber-50/95 backdrop-blur-md border-y border-amber-200'
    : 'bg-[#0B0E14]/90 backdrop-blur-md border-y border-[#D4AF37]/30';

  const tabActive = 'bg-gradient-to-r from-[#D4AF37] to-[#FFD700] text-black ring-2 ring-[#FFD700] scale-105 font-black';
  const tabInactiveLight = 'bg-white text-slate-700 border border-slate-300 hover:border-amber-400 hover:text-amber-800';
  const tabInactiveDark = 'bg-[#141923] text-[#CBD5E1] border border-white/10 hover:border-[#D4AF37]/50 hover:bg-white/5';

  const pageBg = isLight ? 'bg-amber-50/50' : '';
  const divider = isLight ? 'border-amber-200' : 'border-[#D4AF37]/30';
  const cardBg = isLight ? 'bg-white border-slate-200 hover:border-amber-400' : 'bg-[#141923] border-white/10 hover:border-[#FFD700]';
  const cardLabel = isLight ? 'text-amber-700' : 'text-[#FFD700]';
  const cardTitle = isLight ? 'text-slate-800 group-hover:text-amber-700' : 'text-white group-hover:text-[#FFD700]';
  const arrowColor = isLight ? 'text-amber-500' : 'text-[#FFD700]';

  return (
    <div className={`container py-4 sm:py-8 space-y-8 max-w-6xl mx-auto animate-fade-in ${pageBg}`}>

      {/* 1. HERO */}
      <BrahmotsavamHero lang={lang} isLight={isLight} />

      {/* 2. SUBPAGE NAVIGATION */}
      <div className={`sticky top-14 z-30 py-2 -mx-2 px-2 ${navBg}`}>
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-extrabold shrink-0 transition-all cursor-pointer flex items-center gap-1.5 shadow-sm ${
                  isActive
                    ? tabActive
                    : isLight
                    ? tabInactiveLight
                    : tabInactiveDark
                }`}
              >
                <span>{isEn ? tab.labelEn : tab.labelTe}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. ACTIVE SUBPAGE CONTENT */}
      <div className="min-h-[400px]">
        {activeTab === 'why-two' && (
          <BrahmotsavamTheology
            lang={lang}
            isLight={isLight}
          />
        )}

        {activeTab === 'history' && (
          <BrahmotsavamHistory
            lang={lang}
            isLight={isLight}
          />
        )}
      </div>

      {/* 4. CROSS-LINKING FOOTER CARDS */}
      <div className={`pt-6 border-t ${divider} grid grid-cols-1 sm:grid-cols-3 gap-4`}>
        {[
          { href: '/calendar', label: isEn ? 'Interactive View' : 'ఇంటరాక్టివ్ వ్యూ', title: isEn ? 'Festival Calendar' : 'ఉత్సవ క్యాలెండర్', onClick: () => onNavigatePath && onNavigatePath('/calendar') },
          { href: '/festivals/garuda-vahanam', label: isEn ? 'Pinnacle Seva' : 'పరమోత్కృష్ట సేవ', title: isEn ? 'Garuda Vahanam Guide' : 'గరుడ వాహనం దర్శిని', onClick: () => onNavigatePath && onNavigatePath('/festivals/garuda-vahanam') },
          { href: '/glossary', label: isEn ? 'Sacred Terminology' : 'పవిత్ర పదకోశం', title: isEn ? 'Utsavam Glossary' : 'ఉత్సవ నిఘంటువు', onClick: () => onNavigatePath && onNavigatePath('/glossary') }
        ].map(({ href, label, title, onClick }) => (
          <a
            key={href}
            href={href}
            onClick={(e) => { if (onClick) { e.preventDefault(); onClick(); } }}
            className={`p-4 rounded-xl border transition-all flex items-center justify-between group cursor-pointer ${cardBg}`}
          >
            <div>
              <span className={`text-[10px] uppercase font-bold ${cardLabel}`}>{label}</span>
              <h4 className={`text-sm font-bold transition-colors ${cardTitle}`}>{title}</h4>
            </div>
            <ArrowRight className={`w-4 h-4 ${arrowColor} group-hover:translate-x-1 transition-transform`} />
          </a>
        ))}
      </div>
    </div>
  );
}
