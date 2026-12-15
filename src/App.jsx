import { pullGlossaryFromCloud, saveGlossaryTermToCloud, deleteGlossaryTermFromCloud} from "./utils/glossaryCloud";
import useEvents from "./hooks/useEvents";
import useAdmin from "./hooks/useAdmin";
import useTheme from "./hooks/useTheme";
import useLocalStorage from "./hooks/usePersistentState";
import useCurrentIST from "./hooks/useCurrentIST";
import { projectVaikunthaDay } from "./utils/calendarMonthUtils";
import { RemindersContext, useEventReminderScheduler, usePersonalReminders } from "./hooks/useRemindMe";
import { eventNotificationPath, findDailyAlertEvent, isCalendarDate } from "./utils/eventNotifications";
import useNotificationHistory from './hooks/useNotificationHistory';
import useNotificationSettings from './hooks/useNotificationSettings';
import NotificationCenter from './components/layout/NotificationCenter';
import { recordNotification } from './utils/notificationHistory.js';
import { getNotificationEventTitle } from './utils/notificationCopy.js';
import { isAnnouncementId } from './utils/announcementLinks.js';
import { toast } from './utils/toast.js';
import { STORAGE_KEYS } from "./config/storageKeys";
import { APP_CONFIG } from "./config/appConfig";
import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import Header from './components/Header';
import { loadStoredFeedback, saveStoredFeedback } from './utils/feedbackStorage';
import AdminTopRibbon from './components/layout/AdminTopRibbon';
import TtdLiveStreamModal from './components/layout/TtdLiveStreamModal';
import LogoLightboxModal from './components/layout/LogoLightboxModal';
import AppFooter from './components/layout/AppFooter';
import ToastContainer from './components/common/ToastContainer';
import { supabase } from './utils/supabaseClient';
import { updateRouteMetadata } from './utils/seoMetadata';
import { updateRouteStructuredData } from './utils/structuredData';

const CalendarView = lazy(() => import('./components/CalendarView'));
const DailySchedule = lazy(() => import('./components/DailySchedule'));
const CommunityFeedback = lazy(() => import('./components/CommunityFeedback'));
const UtsavamGlossary = lazy(() => import('./components/UtsavamGlossary'));
const SSDTokens = lazy(() => import('./components/SSDTokens'));
const AdminPortalModal = lazy(() => import('./components/AdminPortalModal'));
const EventDetailModal = lazy(() => import('./components/EventDetailModal'));
const FestivalTopicPage = lazy(() => import('./components/FestivalTopicPage'));
const NotFoundPage = lazy(() => import('./components/NotFoundPage'));
const AboutPage = lazy(() => import('./components/AboutPage'));
// Local development components (kept on disk for ongoing work):
// const TempleList = lazy(() => import('./components/TempleList'));
// const PilgrimGuide = lazy(() => import('./components/PilgrimGuide'));
// const HeritageGuidesDirectory = lazy(() => import('./components/HeritageGuidesDirectory'));
const loadInitialEvents = () =>
  import('./data/initialEvents').then(module => module.INITIAL_EVENTS);
import { getFestivalTopic } from './data/festivalTopics';

const ROUTE_MAP = {
  '/': 'calendar-page',
  '/calendar': 'calendar-page',
  '/calendar-page': 'calendar-page',
  '/glossary': 'glossary',
  '/sevas': 'sevas',
  '/tokens': 'tokens',
  '/feedback': 'feedback',
  '/overview': 'calendar-page',
  '/temples': 'calendar-page',
  '/pilgrim-guide': 'calendar-page',
  '/pilgrim': 'calendar-page',
  '/about': 'about',
  '/faqs': 'calendar-page',
  '/guides': 'calendar-page',
  '/festivals': 'calendar-page',
  '/heritage': 'calendar-page',
};

const TAB_TO_PATH = {
  'home': '/',
  'calendar-page': '/calendar',
  'glossary': '/glossary',
  'sevas': '/sevas',
  'tokens': '/tokens',
  'feedback': '/feedback',
  'about': '/about',
  'overview': '/',
  'not-found': '/404',
};

function getFestivalSlugFromPath(pathname) {
  if (!pathname) return null;
  const cleanPath = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  const lowerPath = cleanPath.toLowerCase();
  if (lowerPath.startsWith('/festivals/')) {
    const slug = lowerPath.slice('/festivals/'.length);
    if (getFestivalTopic(slug)) {
      return slug;
    }
  }
  return null;
}

function isValidRoute(pathname) {
  if (!pathname) return false;
  const cleanPath = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  const lowerPath = cleanPath.toLowerCase();
  if (ROUTE_MAP[lowerPath]) return true;
  if (lowerPath.startsWith('/festivals/')) {
    const slug = lowerPath.slice('/festivals/'.length);
    return Boolean(getFestivalTopic(slug));
  }
  return false;
}

function getTabFromPathname(pathname) {
  if (!pathname) return 'calendar-page';
  const cleanPath = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  const lowerPath = cleanPath.toLowerCase();
  if (lowerPath.startsWith('/festivals/')) {
    const slug = lowerPath.slice('/festivals/'.length);
    if (getFestivalTopic(slug)) {
      return 'festival-topic';
    }
  }
  if (ROUTE_MAP[lowerPath]) {
    return ROUTE_MAP[lowerPath];
  }
  return 'not-found';
}

function getPathnameFromTab(tab) {
  return TAB_TO_PATH[tab] || '/';
}

export default function App() {
  // Custom URL Routing & Tab state: 'calendar-page', 'overview', 'temples', 'references', 'sevas', 'feedback', 'festival-topic'
  const [activeTab, setActiveTabState] = useState(() => getTabFromPathname(window.location.pathname));
  const [festivalSlug, setFestivalSlug] = useState(() => getFestivalSlugFromPath(window.location.pathname));
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);

  const setActiveTab = (tab, replace = false) => {
    setActiveTabState(tab);
    setFestivalSlug(null);
    const targetPath = getPathnameFromTab(tab);
    if (window.location.pathname !== targetPath) {
      if (replace) {
        window.history.replaceState({ tab }, '', targetPath);
      } else {
        window.history.pushState({ tab }, '', targetPath);
      }
    }
    setCurrentPath(targetPath);
  };

  const handleNavigateHome = () => {
    setActiveTabState('calendar-page');
    setFestivalSlug(null);
    if (window.location.pathname !== '/') {
      window.history.pushState({ tab: 'calendar-page' }, '', '/');
    }
    setCurrentPath('/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigateToCalendarSearch = (searchQuery) => {
    setActiveTabState('calendar-page');
    setFestivalSlug(null);
    const targetPath = `/calendar?search=${encodeURIComponent(searchQuery || '')}`;
    window.history.pushState({ tab: 'calendar-page' }, '', targetPath);
    setCurrentPath(targetPath);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigatePath = (path) => {
    const cleanPath = path.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
    const lowerPath = cleanPath.toLowerCase();
    const tab = getTabFromPathname(lowerPath);
    const slug = getFestivalSlugFromPath(lowerPath);
    setActiveTabState(tab);
    setFestivalSlug(slug);
    if (window.location.pathname !== path) {
      window.history.pushState({ tab }, '', path);
    }
    setCurrentPath(path);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Sync route-specific SEO metadata and structured data
  useEffect(() => {
    updateRouteMetadata(window.location.pathname);
    updateRouteStructuredData(window.location.pathname);
  }, [currentPath, activeTab]);

  const eventsListRef = useRef(null);

  useEffect(() => {
    const handlePopState = () => {
      const currentTab = getTabFromPathname(window.location.pathname);
      const slug = getFestivalSlugFromPath(window.location.pathname);
      setActiveTabState(currentTab);
      setFestivalSlug(slug);
      setCurrentPath(window.location.pathname + window.location.search);

      // Deep linking support when navigating browser history
      try {
        const searchParams = new URLSearchParams(window.location.search);
        const eventId = searchParams.get('event');
        if (eventId && Array.isArray(eventsListRef.current) && eventsListRef.current.length > 0) {
          const matched = eventsListRef.current.find(e => e && String(e.id) === String(eventId));
          if (matched) setSelectedEventModal(eventOnCalendarDay(matched, searchParams.get('eventDay')));
        } else if (!eventId) {
          setSelectedEventModal(null);
        }
      } catch (err) {
        console.warn('Popstate event link handling error:', err);
      }
    };

    window.addEventListener('popstate', handlePopState);

    const cleanPath = window.location.pathname.replace(/\/+$/, '') || '/';
    if (!isValidRoute(cleanPath)) {
      window.history.replaceState({ tab: 'calendar-page' }, '', '/' + window.location.search + window.location.hash);
      setCurrentPath('/');
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const [lang, setLang] = useState('en'); // 'en' | 'te'

  // Theme Mode state ('dark' | 'light') 
  const { themeMode, setThemeMode, toggleTheme } = useTheme();

  const [selectedTemple, setSelectedTemple] = useState('all');
  const [selectedEventModal, setSelectedEventModal] = useState(null);

  // Admin Modal States
  const [adminModalMode, setAdminModalMode] = useState(null); // null | 'login' | 'edit-event' | 'add-event' | 'feedback-inbox'
  const [targetEventToEdit, setTargetEventToEdit] = useState(null);
  const [isLogoModalOpen, setIsLogoModalOpen] = useState(false);

  // Admin Logged In State
  const { isAdminLoggedIn, adminMfaStatus, completeMfa, login, logout } = useAdmin();

  // Dynamic Events State Initializer with complete merge for edited default events & deleted tracking
  const [initialEvents, setInitialEvents] = useState(null);

  const {
    events: eventsList,
    addEvent,
    updateEvent,
    deleteEvent,
    eventsInitialized,
    eventsCloudReady,
  } = useEvents(initialEvents);

  eventsListRef.current = eventsList;

  // Deep linking: Automatically open event modal if ?event=<id> is present in URL on direct load
  const handledDeepLinkRef = useRef(false);

  useEffect(() => {
    if (handledDeepLinkRef.current) return;
    if (!eventsInitialized || !Array.isArray(eventsList) || eventsList.length === 0) return;

    try {
      const searchParams = new URLSearchParams(window.location.search);
      const eventId = searchParams.get('event');
      if (eventId) {
        const matched = eventsList.find(e => e && String(e.id) === String(eventId));
        if (matched) {
          setSelectedEventModal(eventOnCalendarDay(matched, searchParams.get('eventDay')));
        } else if (!eventsCloudReady) {
          return;
        }
      }
      handledDeepLinkRef.current = true;
    } catch (err) {
      console.warn('Failed to parse event deep link:', err);
    }
  }, [eventsCloudReady, eventsInitialized, eventsList]);

  useEffect(() => {
    let cancelled = false;

    loadInitialEvents()
      .then(loadedEvents => {
        if (!cancelled) {
          setInitialEvents(loadedEvents);
        }
      })
      .catch(err => {
        console.error('Failed to load initial events:', err);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Defensive Community Feedback Submissions State Initializer
  const [feedbackList, setFeedbackList] = useState(() => loadStoredFeedback());

  useEffect(() => {
    saveStoredFeedback(feedbackList);
  }, [feedbackList]);

  const [notificationOpen, setNotificationOpen] = useState(false);
  const [announcementTarget, setAnnouncementTarget] = useState(null);
  const desktopBellRef = useRef(null);
  const triggerRef = useRef(null);
  const notificationHistory = useNotificationHistory(notificationOpen, announcementTarget);
  const notificationSettings = useNotificationSettings(notificationOpen);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('announcement');
    const eventId = params.get('event');
    if (!isAnnouncementId(id)) {
      setAnnouncementTarget(null);
      return;
    }
    if (eventId && !eventsCloudReady) return;
    if (eventId && eventsList.some(event => String(event.id) === eventId)) {
      setAnnouncementTarget(null);
      setNotificationOpen(false);
      return;
    }
    setAnnouncementTarget(id);
    setNotificationOpen(true);
  }, [currentPath, eventsCloudReady, eventsList]);

  // TTD YouTube Live Stream State (Default to Official SVBC/TTD Live Link)
  const DEFAULT_TTD_LIVE_URL = 'https://www.youtube.com/live/Z6nHz5CU10I?si=s15-FIsreA6ltSQl';

  const [ttdLiveUrl, setTtdLiveUrl] = useState(() => {
    try {
      return localStorage.getItem('tirumala_ttd_live_url') || DEFAULT_TTD_LIVE_URL;
    } catch {
      return DEFAULT_TTD_LIVE_URL;
    }
  });
  const [isLiveStreamModalOpen, setIsLiveStreamModalOpen] = useState(false);

  const handleSaveTtdLiveUrl = (newUrl) => {
    setTtdLiveUrl(newUrl);
    try {
      localStorage.setItem('tirumala_ttd_live_url', newUrl);
    } catch (e) {
      console.error(e);
    }
  };

  // Admin Custom Glossary Edits State
  const [customGlossaryEdits, setCustomGlossaryEdits] = useState(() => {
    try {
      const stored = localStorage.getItem('tirumala_custom_glossary_edits');
      return stored ? JSON.parse(stored) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    let cancelled = false;

    async function syncGlossaryFromCloud() {
      const result = await pullGlossaryFromCloud();

      if (
        !result.success ||
        !Array.isArray(result.glossary)
      ) {
        return;
      }

      const edits = {};

      for (const term of result.glossary) {
        edits[term.id] = term;
      }

      if (cancelled) return;

      setCustomGlossaryEdits(prev => {
        const merged = {
          ...edits,
          ...prev
        };

        localStorage.setItem(
          "tirumala_custom_glossary_edits",
          JSON.stringify(merged)
        );

        return merged;
      });
    }

    syncGlossaryFromCloud();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveGlossaryEdit = async (termId, updatedData) => {
    const cleanedData = {
  ...updatedData,
  images: Array.isArray(updatedData.images)
    ? updatedData.images.filter(img => {
        if (typeof img === 'string') {
          return img.trim() !== '';
        }

        return (
          img &&
          typeof img.url === 'string' &&
          img.url.trim() !== ''
        );
      })
    : []
};
    setCustomGlossaryEdits(prev => {
      const next = {
        ...prev,
        [termId]: cleanedData
      };

      try {
        localStorage.setItem(
          "tirumala_custom_glossary_edits",
          JSON.stringify(next)
        );
      } catch (e) {
        console.error(e);
      }

      return next;
    });

    const result = await saveGlossaryTermToCloud({
      id: termId,
      ...cleanedData
    });

    if (!result.success) {
      console.warn("Glossary cloud sync failed:", result.message);
    } else {
      console.log("✅ Glossary synced to cloud");
    }
  };

  const handleDeleteGlossaryTerm = async (termId) => {
    if (!termId) return;

    const confirmed = window.confirm(
      "Are you sure you want to delete this glossary term?"
    );

    if (!confirmed) return;

    const result = await deleteGlossaryTermFromCloud(termId);

    if (!result.success) {
      console.warn(
        "Glossary cloud delete failed:",
        result.message
      );

      alert(
        `Glossary cloud delete failed: ${result.message}`
      );

      return;
    }

    // Remove from local custom glossary edits
    setCustomGlossaryEdits(prev => {
      const next = { ...prev };

      delete next[termId];

      try {
        localStorage.setItem(
          "tirumala_custom_glossary_edits",
          JSON.stringify(next)
        );
      } catch (e) {
        console.error(e);
      }

      return next;
    });

    // Clear the selected glossary term
    setTargetGlossaryTermId(null);
    setTargetGlossaryTermToEdit(null);

    // Close the admin editor
    setAdminModalMode(null);

    console.log("✅ Glossary term deleted from cloud");
  };

  // Direct Glossary Navigation State
  const [targetGlossaryTermId, setTargetGlossaryTermId] = useState(null);
  const [targetGlossaryTermToEdit, setTargetGlossaryTermToEdit] = useState(null);

  const handleNavigateToGlossary = (termId) => {
    setTargetGlossaryTermId(termId);
    setActiveTab('glossary');
  };

  const handleOpenAdminEditTerm = (term) => {
    setTargetGlossaryTermToEdit(term);
    setAdminModalMode('edit-glossary');
  };

  // Detect Today's Active Event for Rolling Ticker (Strict Rule A & I: IST canonical comparison)
  const currentIST = useCurrentIST();
  const todayStr = currentIST.dateStr;

  const safeEventsList = Array.isArray(eventsList) ? eventsList : [];
  const todayEvent = useMemo(() => {
    if (!Array.isArray(safeEventsList)) return null;
    return safeEventsList.find(e => {
      if (!e || typeof e !== 'object' || !e.startDate) return false;
      if (e.templeId && e.templeId !== 'tirumala-main') return false;
      const end = e.endDate || e.startDate;
      return e.startDate <= todayStr && todayStr <= end;
    });
  }, [safeEventsList, todayStr]);

  const latestSelectedEvent = selectedEventModal && safeEventsList.find(event => event.id === selectedEventModal.id);

  const personalReminders = usePersonalReminders(safeEventsList, notificationSettings, notificationOpen);
  useEventReminderScheduler(safeEventsList, eventsCloudReady, personalReminders.server);
  const dailyAlert = eventsCloudReady ? findDailyAlertEvent(safeEventsList) : null;
  const nativeDailyDate = useRef(null);
  const notificationDay = new URLSearchParams(window.location.search).get('eventDay');
  const calendarFocusDate = isCalendarDate(notificationDay) ? notificationDay : null;

  const dismissNotifications = () => {
    setNotificationOpen(false);
    if (announcementTarget) {
      const url = new URL(window.location.href);
      url.searchParams.delete('announcement');
      url.searchParams.delete('event');
      url.searchParams.delete('eventDay');
      window.history.replaceState(window.history.state, '', url);
      setAnnouncementTarget(null);
    }
    const trigger = triggerRef.current?.getBoundingClientRect().width ? triggerRef.current :
      [...document.querySelectorAll('[data-notification-bell]')].find(button => button.getBoundingClientRect().width);
    trigger?.focus();
  };

  const openNotificationEvent = (entry, path) => {
    setNotificationOpen(false);
    const event = safeEventsList.find(item => String(item.id) === (entry.eventId ?? entry.id));
    setSelectedTemple('all');
    handleNavigatePath(path);
    if (event) setSelectedEventModal(eventOnCalendarDay(event, entry.eventDate));
    else toast.info('The event is no longer available.');
  };

  useEffect(() => {
    // The scheduled morning push replaces the browser fallback for subscribed devices.
    const { subscription, hasSubscription } = notificationSettings;
    if (!dailyAlert || subscription === 'checking'
      || (hasSubscription && subscription !== 'inactive')) return;
    const entry = {
      id: `daily:${todayStr}`, kind: 'daily', title: getNotificationEventTitle(dailyAlert),
      body: 'Taking place today at Tirumala Temple.',
      eventId: String(dailyAlert.id), eventDate: todayStr, timestamp: Date.now(),
    };
    recordNotification(entry);

    if (!notificationSettings.dailyEnabled || !('serviceWorker' in navigator)
      || !('Notification' in window) || Notification.permission !== 'granted') return;

    let cancelled = false;
    const alreadyShown = () => {
      if (nativeDailyDate.current === todayStr) return true;
      try {
        return localStorage.getItem('tirumala_last_notified_date') === todayStr;
      } catch {
        return false;
      }
    };
    const showTodayNotification = async () => {
      if (alreadyShown()) return;
      const registration = await navigator.serviceWorker.ready;
      if (cancelled || alreadyShown()) return;
      nativeDailyDate.current = todayStr;
      try {
        await registration.showNotification('🌸 Today Tirumala Utsavam Alert!', {
          body: entry.title + ' is taking place today at Tirumala Temple. Tap to view details.',
          icon: '/logo-64.png',
          badge: '/logo-64.png',
          data: { url: new URL(eventNotificationPath(entry.eventId, todayStr), 'https://thetirumalaverse.in').href },
          tag: 'tirumala-daily-' + todayStr,
        });
      } catch (error) {
        if (nativeDailyDate.current === todayStr) nativeDailyDate.current = null;
        throw error;
      }
      try {
        localStorage.setItem('tirumala_last_notified_date', todayStr);
      } catch {
        // The in-memory date still prevents repeat displays in this tab.
      }
    };
    showTodayNotification().catch(error => console.warn('Could not show daily Utsavam notification:', error));
    return () => { cancelled = true; };
  }, [dailyAlert, notificationSettings.dailyEnabled, notificationSettings.subscription,
    notificationSettings.hasSubscription, todayStr]);

  // Feedback Handlers
  const handleAddFeedback = (newFeedback) => {
    setFeedbackList(prev => [newFeedback, ...prev]);
  };

  const handleUpdateFeedback = (updatedFeedback) => {
    setFeedbackList(prev => prev.map(f => f.id === updatedFeedback.id ? updatedFeedback : f));
  };

  const handleDeleteFeedback = (feedbackId) => {
    setFeedbackList(prev => prev.filter(f => f.id !== feedbackId));
  };

  // Admin CRUD operations for events
  const handleAddEvent = addEvent;
  const handleUpdateEvent = updateEvent;
  const handleDeleteEvent = deleteEvent;

  const handleOpenEditModalForEvent = (event) => {
    setTargetEventToEdit(safeEventsList.find(item => item.id === event.id) || event);
    setAdminModalMode('edit-event');
  };

  const handleOpenAddEventModal = () => {
    setTargetEventToEdit(null);
    setAdminModalMode('add-event');
  };

  const handleSelectTempleFromHeroOrList = (templeId) => {
    setSelectedTemple(templeId);
    setActiveTab('calendar-page');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const safeFeedbackList = Array.isArray(feedbackList) ? feedbackList : [];
  const newFeedbackCount = safeFeedbackList.filter(f => f.status === 'New').length;

  if (!eventsInitialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0B0E14]">
        <div className="text-[#FFD700] font-serif text-lg">
          Loading...
        </div>
      </div>
    );
  }

  return (
    <RemindersContext.Provider value={personalReminders}>
    <div className="min-h-screen flex flex-col transition-colors duration-300">
      
      {/* SEAMLESS ADMIN TOP BAR */}
      {isAdminLoggedIn && (
        <AdminTopRibbon
          onOpenAddEventModal={handleOpenAddEventModal}
          onOpenAdminModalMode={setAdminModalMode}
          feedbackCount={safeFeedbackList.length}
          newFeedbackCount={newFeedbackCount}
          onLogout={logout}
        />
      )}

      {/* Top Navigation Header */}
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onNavigateHome={handleNavigateHome}
        onNavigatePath={handleNavigatePath}
        festivalSlug={festivalSlug}
        lang={lang}
        setLang={setLang}
        themeMode={themeMode}
        setThemeMode={setThemeMode}
        isAdminLoggedIn={isAdminLoggedIn}
        onOpenAdmin={(requestedMode) => {
          const mode = typeof requestedMode === 'string' ? requestedMode : 'feedback-inbox';
          if (isAdminLoggedIn) {
            setAdminModalMode(mode);
          } else {
            setAdminModalMode('login');
          }
        }}
        onOpenLogoModal={() => setIsLogoModalOpen(true)}
        ttdLiveUrl={ttdLiveUrl}
        onOpenLiveStream={() => setIsLiveStreamModalOpen(true)}
        notificationBell={{
          unreadCount: notificationHistory.unreadCount,
          open: notificationOpen,
          desktopRef: desktopBellRef,
          onOpen: trigger => { triggerRef.current = trigger; setNotificationOpen(true); },
        }}
      />
      {notificationOpen && (
        <NotificationCenter history={notificationHistory} settings={notificationSettings}
          personalReminders={personalReminders} desktopBellRef={desktopBellRef}
          announcementId={announcementTarget}
          onDismiss={dismissNotifications} onEvent={openNotificationEvent}
        />
      )}

      {/* Main Content Area */}
      <main className="flex-grow container py-4">
        <Suspense
          fallback={
            <div className="min-h-[300px] flex items-center justify-center">
              <div className="text-[#FFD700] font-serif text-lg">
                Loading...
              </div>
            </div>
          }
        >
          {/* DEDICATED FULL-PAGE CALENDAR SECTION */}
          {activeTab === 'calendar-page' && (
            <div className="space-y-4">
              <CalendarView
                events={safeEventsList}
                lang={lang}
                selectedTemple={selectedTemple}
                setSelectedTemple={setSelectedTemple}
                onSelectEvent={setSelectedEventModal}
                isAdminLoggedIn={isAdminLoggedIn}
                onEditEvent={handleOpenEditModalForEvent}
                onDeleteEvent={handleDeleteEvent}
                onOpenAddEvent={handleOpenAddEventModal}
                onNavigate={handleNavigatePath}
                focusDate={calendarFocusDate}
              />
            </div>
          )}

          {/* UTSAVAM & FESTIVAL GLOSSARY SECTION */}
          {activeTab === 'glossary' && (
            <UtsavamGlossary
              lang={lang}
              targetTermId={targetGlossaryTermId}
              customGlossaryEdits={customGlossaryEdits}
              isAdminLoggedIn={isAdminLoggedIn}
              onOpenAdminEditTerm={handleOpenAdminEditTerm}
              onNavigate={handleNavigatePath}
            />
          )}

          {/* DAILY SEVAS & ANNA PRASADAM SECTION */}
          {activeTab === 'sevas' && (
            <DailySchedule
              lang={lang}
              themeMode={themeMode}
              onNavigateToGlossary={handleNavigateToGlossary}
              onNavigate={handleNavigatePath}
            />
          )}

          {/* SSD & DD TOKENS SECTION */}
          {activeTab === 'tokens' && (
            <SSDTokens
              lang={lang}
              themeMode={themeMode}
            />
          )}

          {/* COMMUNITY FEEDBACK SYSTEM SECTION */}
          {activeTab === 'feedback' && (
            <CommunityFeedback
              lang={lang}
              onSubmitFeedback={handleAddFeedback}
            />
          )}

          {/* FESTIVAL TOPIC PAGE SECTION */}
          {activeTab === 'festival-topic' && (
            <FestivalTopicPage
              slug={festivalSlug || 'garuda-vahanam'}
              events={safeEventsList}
              lang={lang}
              themeMode={themeMode}
              onNavigateToCalendarSearch={handleNavigateToCalendarSearch}
              onSelectEvent={setSelectedEventModal}
              onNavigatePath={handleNavigatePath}
            />
          )}

          {/* ABOUT US SECTION */}
          {activeTab === 'about' && (
            <AboutPage
              lang={lang}
              themeMode={themeMode}
              onNavigate={handleNavigatePath}
              onOpenFeedbackTab={() => {
                setActiveTab('feedback');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onOpenLogoModal={() => setIsLogoModalOpen(true)}
            />
          )}

          {/* 404 NOT FOUND SECTION */}
          {activeTab === 'not-found' && (
            <NotFoundPage
              lang={lang}
              onNavigate={handleNavigatePath}
              onNavigateHome={handleNavigateHome}
            />
          )}
        </Suspense>
      </main>

      {/* Event Detail Modal Popup */}
      {selectedEventModal && (
        <Suspense fallback={null}>
          <EventDetailModal
            event={eventOnCalendarDay(latestSelectedEvent || selectedEventModal, selectedEventModal.calendarDate)}
            onClose={() => {
              setSelectedEventModal(null);
              try {
                if (window.location.search.includes('event=')) {
                  const searchParams = new URLSearchParams(window.location.search);
                  searchParams.delete('event');
                  searchParams.delete('eventDay');
                  searchParams.delete('announcement');
                  const remaining = searchParams.toString();
                  const newUrl = window.location.pathname + (remaining ? `?${remaining}` : '') + window.location.hash;
                  window.history.replaceState(window.history.state, '', newUrl);
                }
              } catch (e) {
                console.warn('Failed to clean event parameter from URL:', e);
              }
            }}
            lang={lang}
            isAdminLoggedIn={isAdminLoggedIn}
            onEditEvent={handleOpenEditModalForEvent}
            onNavigateToGlossary={handleNavigateToGlossary}
          />
        </Suspense>
      )}

      {/* Admin Quick Action Modal */}
      {adminModalMode && (
        <Suspense fallback={null}>
          <AdminPortalModal
            key={isAdminLoggedIn ? "admitted" : "authentication"}
            mode={adminModalMode}
            onClose={() => setAdminModalMode(null)}
            lang={lang}
            themeMode={themeMode}
            events={safeEventsList}
            login={login}
            onAddEvent={handleAddEvent}
            onUpdateEvent={handleUpdateEvent}
            onDeleteEvent={handleDeleteEvent}
            isAdminLoggedIn={isAdminLoggedIn}
            adminMfaStatus={adminMfaStatus}
            completeMfa={completeMfa}
            logout={logout}
            targetEvent={targetEventToEdit}
            feedbackList={isAdminLoggedIn ? safeFeedbackList : undefined}
            onUpdateFeedback={handleUpdateFeedback}
            onDeleteFeedback={handleDeleteFeedback}
            targetGlossaryTerm={targetGlossaryTermToEdit}
            onSaveGlossaryEdit={handleSaveGlossaryEdit}
            onDeleteGlossaryTerm={handleDeleteGlossaryTerm}
            ttdLiveUrl={ttdLiveUrl}
            onSaveTtdLiveUrl={handleSaveTtdLiveUrl}
          />
        </Suspense>
      )}

      {/* TTD YOUTUBE LIVE STREAM EMBEDDED MODAL */}
      <TtdLiveStreamModal
        isOpen={isLiveStreamModalOpen}
        ttdLiveUrl={ttdLiveUrl}
        onClose={() => setIsLiveStreamModalOpen(false)}
      />

      {/* LOGO FULL-SIZE LIGHTBOX MODAL POPUP */}
      <LogoLightboxModal
        isOpen={isLogoModalOpen}
        onClose={() => setIsLogoModalOpen(false)}
      />

      {/* Footer with Disclaimer & Feedback Link */}
      <AppFooter
        lang={lang}
        onNavigate={handleNavigatePath}
        onOpenLogoModal={() => setIsLogoModalOpen(true)}
        onOpenFeedbackTab={() => {
          setActiveTab('feedback');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />

      {/* Global Toast Notifications Container */}
      <ToastContainer themeMode={themeMode} />
    </div>
    </RemindersContext.Provider>
  );
}

function eventOnCalendarDay(event, day) {
  if (!isCalendarDate(day) || day < event.startDate || day > (event.endDate || event.startDate)) {
    return projectVaikunthaDay(event);
  }
  return { ...projectVaikunthaDay(event, day), calendarDate: day };
}
