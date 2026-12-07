import { useEffect, useRef, useState } from "react";

const getSupabase = () => import("../utils/supabaseClient").then(module => module.supabase);
const requireTotp = import.meta.env.VITE_ADMIN_TOTP_MODE === "required";

export default function useAdmin() {
  const [status, setStatus] = useState("signed_out");
  const generation = useRef(0);
  const pending = useRef(null);
  const checkedToken = useRef(null);

  function checkAccess(client, session) {
    if (!session) {
      ++generation.current;
      pending.current = null;
      checkedToken.current = null;
      setStatus("signed_out");
      return Promise.resolve(false);
    }
    if (pending.current?.token === session.access_token) return pending.current.result;
    const version = ++generation.current;
    // Supabase can emit SIGNED_IN again when a tab becomes visible.
    if (checkedToken.current !== session.access_token) setStatus("checking");
    const result = (async () => {
      try {
        const { data, error } = await client.rpc("admin_mfa_status");
        const result = !error && ["verified", "challenge"].includes(data) ? data : "denied";
        if (version !== generation.current) return false;
        checkedToken.current = session.access_token;
        setStatus(result);
        return result === "verified";
      } catch {
        if (version === generation.current) {
          checkedToken.current = null;
          setStatus("denied");
        }
        return false;
      } finally {
        if (version === generation.current) pending.current = null;
      }
    })();
    pending.current = { token: session.access_token, result };
    return result;
  }

  useEffect(() => {
    let active = true;
    let listener;
    getSupabase().then(client => {
      if (!client || !active) return;
      const watched = client.auth.onAuthStateChange((_event, session) => {
        // Supabase Auth callbacks can run with its session lock held.
        setTimeout(() => { if (active) void checkAccess(client, session); }, 0);
      });
      listener = watched.data.subscription;
    }).catch(() => {});
    return () => {
      active = false;
      ++generation.current;
      pending.current = null;
      checkedToken.current = null;
      listener?.unsubscribe();
    };
  }, []);

  async function login(email, password) {
    const client = await getSupabase();
    if (!client) throw new Error("Sign-in is unavailable.");
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return checkAccess(client, data.session);
  }

  async function completeMfa() {
    const client = await getSupabase();
    if (!client) return false;
    const { data, error } = await client.auth.getSession();
    return !error && checkAccess(client, data.session);
  }

  async function logout() {
    const client = await getSupabase();
    if (!client) return;
    const { error } = await client.auth.signOut();
    if (error) throw error;
    await checkAccess(client, null);
  }

  const isAdminLoggedIn = status === "verified" || (!requireTotp && status === "challenge");
  return { isAdminLoggedIn, adminMfaStatus: status, completeMfa, login, logout };
}
