/**
 * RemindMeButton
 *
 * A self-contained "Remind Me" button for temple event cards.
 * Uses useRemindMe hook under the hood. Supports compact (icon-only)
 * and full (icon + text) display variants.
 *
 * Props:
 *  event   - event object { id, title, titleTe, startDate, startTime }
 *  compact - if true, renders icon-only style (for tight spaces)
 *  className - extra classes to merge
 */
import React, { useState } from 'react';
import { Bell, BellRing } from 'lucide-react';
import useRemindMe from '../../hooks/useRemindMe';

export default function RemindMeButton({ event, compact = false, className = '' }) {
  const { isReminded, toggleReminder, canRemind } = useRemindMe(event);
  const [animating, setAnimating] = useState(false);

  const handleClick = async (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (animating) return;
    setAnimating(true);
    await toggleReminder();
    setTimeout(() => setAnimating(false), 600);
  };

  if (!canRemind && !isReminded) return null;

  const label = isReminded ? 'Cancel Reminder' : 'Remind Me';

  if (compact) {
    return (
      <button
        type="button"
        onClick={handleClick}
        title={label}
        lang="en"
        className={`p-1.5 rounded-lg font-extrabold text-xs shadow transition-all active:scale-90 ${
          isReminded
            ? 'bg-amber-500 text-black hover:bg-amber-400'
            : 'bg-[#1A1A2E] border border-[#D4AF37]/50 text-[#FFD700] hover:bg-[#D4AF37]/20'
        } ${animating ? 'scale-110' : ''} ${className}`}
        aria-pressed={isReminded}
        aria-disabled={animating}
        aria-label={label}
      >
        {isReminded ? (
          <BellRing className={`w-3.5 h-3.5 ${animating ? 'animate-bounce' : ''}`} />
        ) : (
          <Bell className="w-3.5 h-3.5" />
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title={isReminded ? 'Click to cancel your reminder' : 'Get a notification before this event'}
      lang="en"
      className={`px-2.5 py-1.5 rounded-lg font-extrabold text-xs flex items-center gap-1 shadow transition-all active:scale-90 ${
        isReminded
          ? 'bg-amber-500 text-black hover:bg-amber-400 ring-1 ring-amber-300'
          : 'bg-[#1A1A2E] border border-[#D4AF37]/50 text-[#FFD700] hover:bg-[#D4AF37]/20 hover:border-[#FFD700]'
      } ${animating ? 'scale-105' : ''} ${className}`}
      aria-pressed={isReminded}
      aria-disabled={animating}
      aria-label={label}
    >
      {isReminded ? (
        <>
          <BellRing className={`w-3.5 h-3.5 ${animating ? 'animate-bounce' : ''}`} />
          <span>Reminder set</span>
        </>
      ) : (
        <>
          <Bell className="w-3.5 h-3.5" />
          <span>Remind Me</span>
        </>
      )}
    </button>
  );
}
