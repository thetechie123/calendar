import { Cloud, RefreshCw } from "lucide-react";
export default function AdminCloudSync({
  isConfigured,
  isSyncing,
  syncStatusMsg,
  lastSyncTime,
  handleTriggerCloudSync,
}) {
  return (
    <div className="space-y-4">

      {/* 4. CLOUD DATABASE SYNC MODE */}
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#D4AF37]/30 pb-3">
              <div className="flex items-center gap-2">
                <Cloud className="w-5 h-5 text-[#FFD700]" />
                <h3 className="font-serif text-lg font-bold text-white">Cloud Database Sync Manager</h3>
              </div>

              <button
                onClick={handleTriggerCloudSync}
                disabled={isSyncing || !isConfigured}
                className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#FFD700] text-black font-extrabold text-xs flex items-center gap-1.5 shadow hover:brightness-110 active:scale-95 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
              </button>
            </div>

            {/* Sync Status Banner */}
            {syncStatusMsg && (
              <div className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between shadow ${
                syncStatusMsg.startsWith('❌')
                  ? 'bg-red-950/80 border-red-500 text-red-200'
                  : 'bg-[#141923] border-[#FFD700]/40 text-[#FFD700]'
              }`}>
                <span>{syncStatusMsg}</span>
                {lastSyncTime && (
                  <span className="text-[10px] text-[#94A3B8] font-mono shrink-0 ml-2">
                    Last: {new Date(lastSyncTime).toLocaleTimeString()}
                  </span>
                )}
              </div>
            )}

            {/* Cloud Database Connection Warning Notice */}
            {!isConfigured && (
              <div className="p-3.5 rounded-xl bg-amber-950/60 border border-amber-500/50 text-amber-200 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-extrabold text-[#FFD700]">
                  <Cloud className="w-4 h-4 text-[#FF5722]" />
                  <span>⚠️ Cloud Database Not Connected</span>
                </div>
                <p className="leading-relaxed text-[11px] text-amber-100">
                  Cloud synchronization uses the Supabase connection configured for this site build.
                </p>
              </div>
            )}

          </div>
    </div>
  );
}
