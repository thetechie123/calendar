import { useEffect, useState } from "react";
import { supabase } from "../../utils/supabaseClient";

export default function AdminTotp({ allowAdditional, canContinue, onVerified, onCancel, themeMode }) {
  const [factors, setFactors] = useState(null);
  const [unfinishedFactors, setUnfinishedFactors] = useState([]);
  const [factorId, setFactorId] = useState("");
  const [qr, setQr] = useState("");
  const [label, setLabel] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isLight = themeMode === "light";
  const fieldColors = isLight ? "bg-stone-50 text-stone-900" : "bg-gray-900 text-white";

  useEffect(() => {
    let active = true;
    supabase.auth.mfa.listFactors().then(({ data, error }) => {
      if (!active) return;
      if (error) { setError("Could not load authenticator factors."); return; }
      setFactors(data.totp);
      if (allowAdditional) {
        setUnfinishedFactors(data.all.filter(factor => factor.factor_type === "totp" && factor.status === "unverified"));
      }
      setFactorId(allowAdditional ? "" : data.totp[0]?.id || "");
    }).catch(() => { if (active) setError("Could not load authenticator factors."); });
    return () => { active = false; };
  }, [allowAdditional]);

  async function enroll() {
    setBusy(true);
    setError("");
    try {
      const friendlyName = allowAdditional ? label.trim() : "Primary authenticator";
      if (!friendlyName) return;
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName });
      if (error) throw error;
      if (!data.totp.qr_code.startsWith("data:image/svg+xml")) throw new Error("Unexpected QR image");
      setFactorId(data.id);
      setQr(data.totp.qr_code);
    } catch {
      setError("Enrollment could not start. Use the approved factor recovery procedure if this persists.");
    } finally { setBusy(false); }
  }

  async function verify(event) {
    event.preventDefault();
    if (!/^[0-9]{6}$/.test(code) || !factorId) return;
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (error || !await onVerified()) throw new Error("Verification failed");
    } catch {
      setError("Verification failed. Enter a fresh authenticator code and try again.");
    } finally {
      setCode("");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={verify} className="mx-auto max-w-sm space-y-4 py-4">
      <h3 className="font-serif text-xl font-bold">Administrator authenticator</h3>
      {error && <p role="alert" className={`text-sm ${isLight ? "text-red-700" : "text-red-400"}`}>{error}</p>}
      {allowAdditional && unfinishedFactors.length > 0 && !factorId && (
        <ul className="space-y-2">
          {unfinishedFactors.map(factor => (
            <li key={factor.id}>
              <button type="button" className="rounded p-2 underline" disabled={busy}
                onClick={() => setFactorId(factor.id)}>
                Enter code for {factor.friendly_name || "unfinished authenticator"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {allowAdditional && factors && !factorId && (
        <label className="block text-sm">
          New authenticator name
          <input className={`ml-2 rounded border border-stone-500 px-2 ${fieldColors}`} maxLength={32}
            value={label} onChange={event => setLabel(event.target.value)} />
        </label>
      )}
      {factors && !factorId && (allowAdditional || factors.length === 0) && (
        <button type="button" disabled={busy || (allowAdditional && !label.trim())}
          onClick={enroll} className="rounded p-2 underline">
          {allowAdditional ? "Add another authenticator" : "Set up an authenticator"}
        </button>
      )}
      {qr && (
        <div className="space-y-2">
          <p className="text-sm">Scan this code in your authenticator app, then enter its six-digit code.</p>
          <img alt="Authenticator enrollment QR code" src={qr} className="w-48 rounded bg-white p-2" />
        </div>
      )}
      {!allowAdditional && !qr && factors?.length > 1 && (
        <label className="block text-sm">Authenticator
          <select disabled={busy} value={factorId} onChange={event => setFactorId(event.target.value)}
            className={`ml-2 rounded border border-stone-500 ${fieldColors}`}>
            {factors.map((factor, index) => <option key={factor.id} value={factor.id}>{factor.friendly_name || "Authenticator " + (index + 1)}</option>)}
          </select>
        </label>
      )}
      {factorId && (
        <label className="block text-sm">Six-digit code
          <input value={code} onChange={event => setCode(event.target.value)} required
            inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}"
            className={`ml-2 w-32 rounded border border-stone-500 p-2 ${fieldColors}`} />
        </label>
      )}
      <div className="flex gap-4">
        {factorId && <button disabled={busy || code.length !== 6} type="submit" className="rounded bg-amber-400 p-2 text-stone-950">Verify</button>}
        <button type="button" onClick={onCancel} disabled={busy} className="p-2 underline">
          {canContinue ? "Continue with password" : "Cancel"}
        </button>
      </div>
    </form>
  );
}
