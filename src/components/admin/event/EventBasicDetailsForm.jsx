import React from 'react';
import { TEMPLES } from '../../../data/templeEvents';
import { Clock } from 'lucide-react';
import { getConfirmedStartTime } from '../../../utils/indiaTime';

export default function EventBasicDetailsForm({ eventForm, setEventForm }) {
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Event Title (English) *
          </label>

          <input
            type="text"
            value={eventForm.title}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                title: e.target.value
              }))
            }
            placeholder="e.g. Srivari Brahmotsavam"
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
            required
          />
        </div>

        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Event Title (Telugu)
          </label>

          <input
            type="text"
            value={eventForm.titleTe}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                titleTe: e.target.value
              }))
            }
            placeholder="ఉత్సవం పేరు"
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Temple Shrine
          </label>

          <select
            value={eventForm.templeId}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                templeId: e.target.value
              }))
            }
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-[#FFD700] text-xs font-bold"
          >
            {TEMPLES.map(temple => (
              <option key={temple.id} value={temple.id}>
                {temple.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Start Date *
          </label>

          <input
            type="date"
            value={eventForm.startDate}
            onChange={e => {
              const newStartDate = e.target.value;
              setEventForm(prev => {
                const shouldSyncEnd = !prev.endDate || prev.endDate < newStartDate || prev.endDate === prev.startDate;
                return {
                  ...prev,
                  startDate: newStartDate,
                  endDate: shouldSyncEnd ? newStartDate : prev.endDate
                };
              });
            }}
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs font-mono"
            required
          />
        </div>

        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            End Date *
          </label>

          <input
            type="date"
            value={eventForm.endDate}
            min={eventForm.startDate}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                endDate: e.target.value
              }))
            }
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs font-mono"
            required
          />
        </div>
      </div>

      {/* EVENT TIMINGS (IST Asia/Kolkata) */}
      <div className="p-3 rounded-xl bg-[#141923]/80 border border-[#D4AF37]/40 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#FFD700]">
            <Clock className="w-3.5 h-3.5 text-[#FF5722]" />
            <span>Event Timings (Indian Standard Time - IST)</span>
          </div>

          <span className="text-xs text-slate-300">
            {getConfirmedStartTime(eventForm) ? 'Confirmed start time' : 'Start time unknown'}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="event-start-time" className="text-xs font-bold text-white">Start time (optional)</label>
            <input id="event-start-time" type="time" step="1" value={eventForm.startTime}
              onChange={e => {
                const startTime = e.target.value;
                setEventForm(prev => ({ ...prev, startTime, timingSource: startTime ? 'admin' : 'unknown' }));
              }}
              className="block w-full px-3 py-2 rounded-xl bg-[#0B0E14] border border-[#D4AF37]/50 text-white text-xs" />
            {eventForm.startTime && (
              <button type="button" className="text-xs text-amber-300 underline"
                onClick={() => setEventForm(prev => ({ ...prev, startTime: '', timingSource: 'unknown' }))}>
                Clear start time
              </button>
            )}
          </div>
          <div>
            <label htmlFor="event-end-time" className="text-xs font-bold text-white">End time (optional)</label>
            <input id="event-end-time" type="time" step="1" value={eventForm.endTime}
              onChange={e => {
                const endTime = e.target.value;
                setEventForm(prev => ({ ...prev, endTime }));
              }}
              className="block w-full px-3 py-2 rounded-xl bg-[#0B0E14] border border-[#D4AF37]/50 text-white text-xs" />
            {eventForm.endTime && (
              <button type="button" className="text-xs text-amber-300 underline"
                onClick={() => setEventForm(prev => ({ ...prev, endTime: '' }))}>
                Clear end time
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Category
          </label>

          <input
            type="text"
            value={eventForm.category}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                category: e.target.value
              }))
            }
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
          />
        </div>

        <div>
          <label className="text-xs font-bold text-[#FFD700] block mb-1">
            Vahanam
          </label>

          <input
            type="text"
            value={eventForm.vahanam}
            onChange={e =>
              setEventForm(prev => ({
                ...prev,
                vahanam: e.target.value
              }))
            }
            className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
          />
        </div>
      </div>

      <div>
        <label className="text-xs font-bold text-[#FFD700] block mb-1">
          Description
        </label>

        <textarea
          rows={3}
          value={eventForm.description}
          onChange={e =>
            setEventForm(prev => ({
              ...prev,
              description: e.target.value
            }))
          }
          className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
        />
      </div>

      <div>
        <label className="text-xs font-bold text-[#FFD700] block mb-1">
          Description (Telugu)
        </label>

        <textarea
          rows={3}
          value={eventForm.descriptionTe}
          onChange={e =>
            setEventForm(prev => ({
              ...prev,
              descriptionTe: e.target.value
            }))
          }
          className="w-full px-3 py-2 rounded-xl bg-[#141923] border border-[#D4AF37]/50 text-white text-xs"
        />
      </div>
    </>
  );
}
