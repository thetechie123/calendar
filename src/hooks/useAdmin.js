import { useEffect, useRef, useState } from "react";

const getSupabase = () => import("../utils/supabaseClient").then(module => module.supabase);

function sessionAccess(session) {
  try {
    const token = session.access_token;
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { aal, exp } = JSON.parse(atob(payload));
    const expiresAt = Math.min(exp, session.expires_at ?? exp) * 1000;
    if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
      return { token, aal, expiresAt };
    }
  } catch {
    // A malformed session cannot admit an administrator.
  }
  return null;
}

export default function useAdmin() {
  const [status, setStatus] = useState("signed_out");
  const currentAccess = useRef(null);
  const signedOutLocally = useRef(false);

  function clearAccess(nextStatus) {
    clearTimeout(currentAccess.current?.expiryTimer);
    currentAccess.current = null;
    setStatus(nextStatus);
  }

  function observeSession(session) {
    if (!session || signedOutLocally.current) {
      clearAccess("signed_out");
      return null;
    }
    const access = sessionAccess(session);
    if (!access) {
      clearAccess("denied");
      return null;
    }
    const current = currentAccess.current;
    if (current?.token === access.token && current.expiresAt === access.expiresAt) return current;

    clearTimeout(current?.expiryTimer);
    currentAccess.current = access;
    setStatus("checking");
    access.expiryTimer = setTimeout(() => {
      if (currentAccess.current === access) clearAccess("denied");
    }, access.expiresAt - Date.now());
    return access;
  }

  async function checkAccess(client, access) {
    if (!access || currentAccess.current !== access || access.expiresAt <= Date.now()) return false;
    if (access.pending) return access.pending;

    access.pending = (async () => {
      let nextStatus = "denied";
      try {
        // Verify the same token that will control admission, even if Auth changes in flight.
        const { data, error } = await client.rpc("admin_mfa_status")
          .setHeader("Authorization", `Bearer ${access.token}`);
        if (!error && data === "verified" && access.aal === "aal2") nextStatus = "verified";
        if (!error && data === "challenge") nextStatus = "challenge";
      } catch {
        // A failed verification leaves the portal locked.
      } finally {
        access.pending = null;
      }
      if (currentAccess.current !== access || access.expiresAt <= Date.now()) return false;
      setStatus(nextStatus);
      return nextStatus === "verified";
    })();
    return access.pending;
  }

  useEffect(() => {
    let active = true;
    let listener;
    function checkExpiry() {
      if (currentAccess.current?.expiresAt <= Date.now()) clearAccess("denied");
    }
    document.addEventListener("visibilitychange", checkExpiry);
    getSupabase().then(client => {
      if (!client || !active) return;
      const watched = client.auth.onAuthStateChange((_event, session) => {
        if (!active) return;
        const access = observeSession(session);
        // Invalidate old access immediately, but defer the RPC until Auth releases its lock.
        if (access) setTimeout(() => { if (active) void checkAccess(client, access); }, 0);
      });
      listener = watched.data.subscription;
    }).catch(() => {});
    return () => {
      active = false;
      clearTimeout(currentAccess.current?.expiryTimer);
      currentAccess.current = null;
      document.removeEventListener("visibilitychange", checkExpiry);
      listener?.unsubscribe();
    };
  }, []);

  async function login(email, password) {
    const client = await getSupabase();
    if (!client) throw new Error("Sign-in is unavailable.");
    signedOutLocally.current = false;
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return checkAccess(client, observeSession(data.session));
  }

  async function completeMfa() {
    const before = currentAccess.current;
    const client = await getSupabase();
    if (!client) return false;
    const { data, error } = await client.auth.getSession();
    if (error) {
      if (currentAccess.current === before) clearAccess("denied");
      return false;
    }
    if (currentAccess.current !== before && currentAccess.current?.token !== data.session?.access_token) return false;
    return checkAccess(client, observeSession(data.session));
  }

  async function logout() {
    signedOutLocally.current = true;
    clearAccess("signed_out");
    const client = await getSupabase();
    if (!client) return;
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw error;
  }

  const isAdminLoggedIn = status === "verified" && currentAccess.current?.expiresAt > Date.now();
  return { isAdminLoggedIn, adminMfaStatus: status, completeMfa, login, logout };
}
