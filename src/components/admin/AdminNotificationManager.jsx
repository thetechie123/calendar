import React, { useEffect, useState } from 'react';
import { supabase } from '../../utils/supabaseClient';
import AdminAnnouncementForm from './AdminAnnouncementForm';

const legacyStatus = { pending: 'Queued', dispatching: 'Sending', completed: 'Processed', failed: 'Failed' };

export default function AdminNotificationManager({ events }) {
  const [legacy, setLegacy] = useState([]);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      const { data, error } = await supabase.from('admin_custom_notifications')
        .select('id,title,status,success_count').is('announcement_id', null)
        .order('created_at', { ascending: false }).limit(20).abortSignal(controller.signal);
      if (!error && !controller.signal.aborted) setLegacy(data || []);
    }
    void refresh();
    const interval = setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); clearInterval(interval); };
  }, []);

  return (
    <div lang="en" className="space-y-4">
      <AdminAnnouncementForm events={events} />
      {legacy.length > 0 && (
        <details className="glass-card p-4 text-sm">
          <summary className="cursor-pointer font-semibold">Earlier push broadcasts</summary>
          <ul className="mt-2 space-y-2">
            {legacy.map(item => (
              <li key={item.id}>{item.title} · {legacyStatus[item.status]} · {item.success_count ?? 0} accepted by the push service</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
