"use strict";
/* Google Drive storage, for people who sign in with Google.
   Each person's notes and files go to a hidden app folder in their own Google Drive ("appDataFolder"):
   only this app can open it, and nothing is kept on the app owner's storage.
   Google hands out keys that last one hour. The long-lasting key stays on the person's device; a small helper
   (supabase/functions/google-auth) swaps it for a fresh one-hour key. The helper keeps nothing.

   In the Drive: one file per note ("n_<id>.json", its text inside) and one file per attachment (its own name and bytes).
   Labels on each file (appProperties) say what it is: k = n or f, id, u = when the note last changed,
   note = which note a file belongs to, c = when the file was added. */

const DRIVE = (() => {
  const cfg = window.NOTES_CONFIG || {};
  const API = "https://www.googleapis.com/";
  const SCOPE = "openid email https://www.googleapis.com/auth/drive.appdata";
  const KEY = "notes-google";
  let tok = null;
  try { tok = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { tok = null; }
  const save = () => (tok ? localStorage.setItem(KEY, JSON.stringify(tok)) : localStorage.removeItem(KEY));
  const here = () => location.origin + location.pathname;
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const fail = (status, message, reason) => Object.assign(new Error(message), { status, reason });
  let onLost = () => {};                    // the app replaces this: the person must sign in again

  async function helper(body) {             // the small helper that talks to Google with the app's secret
    const r = await fetch(cfg.googleHelper, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status, "google " + (d.error || r.status), d.error);
    return d;
  }

  /* ---------- signing in ---------- */
  async function signIn() {                 // off to Google's own page; it comes back to this page with a one-time code
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
    sessionStorage.setItem("notes-google-try", JSON.stringify({ verifier, state }));
    location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
      client_id: cfg.google, redirect_uri: here(), response_type: "code", scope: SCOPE,
      access_type: "offline", prompt: "consent select_account", state, code_challenge: challenge, code_challenge_method: "S256",
    }));
  }
  // Back from Google: swap the one-time code for keys. Returns the person, null when this page did not come from Google,
  // or throws with a message to show.
  async function finish() {
    const p = new URLSearchParams(location.search);
    if (!p.has("code") && !p.has("error")) return null;
    const tried = JSON.parse(sessionStorage.getItem("notes-google-try") || "null");
    sessionStorage.removeItem("notes-google-try");
    history.replaceState(null, "", here());  // the code is used once; never leave it in the address bar
    if (!tried || p.get("state") !== tried.state) return null;   // not a sign-in this page started
    if (p.has("error")) throw fail(0, p.get("error") === "access_denied" ? "Google sign-in was cancelled." : "Google sign-in did not work. Try again.");
    let d;
    try { d = await helper({ code: p.get("code"), verifier: tried.verifier, redirect_uri: here() }); }
    catch { throw fail(0, "Google sign-in did not work. Check the internet, then try again."); }
    if (!d.refresh_token || !d.access_token || !d.id_token) throw fail(0, "Google sign-in did not work. Try again.");
    if (!String(d.scope || SCOPE).includes("drive.appdata"))
      throw fail(0, "Notes needs permission to keep its own folder in your Google Drive. Try again and tick that box.");
    const who = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(d.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
    tok = { refresh: d.refresh_token, access: d.access_token, exp: Date.now() + d.expires_in * 1000, sub: who.sub, email: who.email || "" };
    save();
    return user();
  }
  const user = () => (tok ? { id: "g-" + tok.sub, email: tok.email } : null);
  async function signOut() {                // this device forgets the keys, and Google cancels them
    const t = tok;
    tok = null; save();
    if (t) await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: t.refresh }) }).catch(() => {});
  }

  let fresh = null;                         // one key renewal at a time, shared by everyone waiting
  async function token() {
    if (!tok) throw fail(401, "signed out", "signedOut");
    if (tok.access && tok.exp - 120000 > Date.now()) return tok.access;
    return (fresh ||= (async () => {
      try {
        const d = await helper({ refresh_token: tok.refresh });
        tok = { ...tok, access: d.access_token, exp: Date.now() + d.expires_in * 1000 };
        save();
        return tok.access;
      } catch (e) {
        if (e.reason === "invalid_grant") {   // the person took the app's access away in their Google account
          tok = null; save();
          setTimeout(() => onLost(), 0);
          throw fail(401, "signed out", "signedOut");
        }
        throw e;                            // no internet, or the helper is down: tried again later
      } finally { fresh = null; }
    })());
  }

  /* ---------- talking to Google Drive ---------- */
  async function api(path, opts = {}, again = true) {
    const r = await fetch(API + path, { ...opts, headers: { ...(opts.headers || {}), authorization: "Bearer " + (await token()) } });
    if (r.status === 401 && again && tok) { tok.access = ""; return api(path, opts, false); }   // the key ran out early
    if (!r.ok) {
      let reason = "";
      try { reason = (await r.json()).error.errors[0].reason; } catch {}
      // a full Drive is reported like a file too big for the storage: the app then tells the person
      throw fail(reason === "storageQuotaExceeded" ? 413 : r.status, "drive " + r.status + " " + reason, reason);
    }
    return r;
  }
  const json = async (path, opts) => (await api(path, opts)).json();
  const FIELDS = "id,name,size,mimeType,appProperties";
  const safeId = (id) => { if (!/^[\w-]+$/.test(id)) throw fail(400, "bad id"); return id; };
  const newest = (a, b) => ((b.appProperties.u || "") > (a.appProperties.u || "") ? b : a);
  async function find(kind, id) {           // the Drive file of one note or attachment, asked fresh
    const q = `appProperties has { key='k' and value='${kind}' } and appProperties has { key='id' and value='${safeId(id)}' } and trashed=false`;
    const d = await json("drive/v3/files?" + new URLSearchParams({ spaces: "appDataFolder", q, fields: `files(${FIELDS})` }));
    return d.files.length ? d.files.reduce(newest) : null;   // ponytail: two devices creating the same note at once could make two files; the newest is used
  }
  async function listAll() {
    const out = [];
    let page = "";
    do {
      const d = await json("drive/v3/files?" + new URLSearchParams({ spaces: "appDataFolder", pageSize: "1000", q: "trashed=false",
        fields: `nextPageToken,files(${FIELDS})`, ...(page ? { pageToken: page } : {}) }));
      out.push(...d.files);
      page = d.nextPageToken;
    } while (page);
    return out;
  }
  const form = (meta, blob) => {
    const f = new FormData();
    f.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    f.append("file", blob);
    return f;
  };
  async function many(list, fn, at = 6) {   // a few downloads at a time
    const out = new Array(list.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(at, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } }));
    return out;
  }

  // The last full look at the Drive: note id -> its file, attachment id -> its file.
  let seenNotes = new Map(), seenFiles = new Map();
  const cloud = {
    async mark() {                          // one look at the whole folder; any change gives a different answer
      const all = await listAll();
      seenNotes = new Map(); seenFiles = new Map();
      for (const f of all) {
        const a = f.appProperties || {};
        const into = a.k === "n" ? seenNotes : a.k === "f" ? seenFiles : null;
        if (!into || !a.id) continue;
        const had = into.get(a.id);
        into.set(a.id, had ? newest(had, f) : f);
      }
      return [...seenNotes.values()].map((f) => f.appProperties.id + f.appProperties.u).sort().join() + "|" + [...seenFiles.keys()].sort().join();
    },
    async list(table, known) {              // known(id): this device's copy; only notes that changed are downloaded
      if (table === "attachments") return [...seenFiles.values()].map((f) => ({ id: f.appProperties.id, note_id: f.appProperties.note,
        name: f.name, mime: f.mimeType || "", size: Number(f.size || 0), path: f.id, created_at: f.appProperties.c }));
      return many([...seenNotes.values()], async (f) => {
        const mine = known(f.appProperties.id);
        if (mine && mine.updated_at === f.appProperties.u) return mine;
        return json(`drive/v3/files/${f.id}?alt=media`);
      });
    },
    async getNote(id) {
      const f = await find("n", id);
      return f ? json(`drive/v3/files/${f.id}?alt=media`) : null;
    },
    async putNote(n) {
      const f = await find("n", n.id), body = new Blob([JSON.stringify(n)], { type: "application/json" });
      const labels = { k: "n", id: n.id, u: n.updated_at };
      if (f) await api(`upload/drive/v3/files/${f.id}?uploadType=multipart&fields=id`, { method: "PATCH", body: form({ appProperties: labels }, body) });
      else await api("upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST",
        body: form({ name: `n_${n.id}.json`, parents: ["appDataFolder"], mimeType: "application/json", appProperties: labels }, body) });
    },
    async delNote(id) {
      const f = await find("n", id);
      if (f) await api(`drive/v3/files/${f.id}`, { method: "DELETE" }).catch((e) => { if (e.status !== 404) throw e; });
    },
    async putFile(row, blob) {              // a file never changes after it is added: upload it once
      if (!blob || (await find("f", row.id))) return;
      const mime = row.mime || "application/octet-stream";
      const start = await api("upload/drive/v3/files?uploadType=resumable", { method: "POST",
        headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": mime },
        body: JSON.stringify({ name: row.name, parents: ["appDataFolder"], mimeType: mime,
          appProperties: { k: "f", id: row.id, note: row.note_id, c: row.created_at } }) });
      const at = start.headers.get("location");
      if (!at) throw fail(500, "drive gave no upload address");
      const r = await fetch(at, { method: "PUT", headers: { "content-type": mime }, body: blob });
      if (!r.ok) throw fail(r.status, "drive upload " + r.status);
    },
    async delFile(j) {
      const f = await find("f", j.id);
      if (f) await api(`drive/v3/files/${f.id}`, { method: "DELETE" }).catch((e) => { if (e.status !== 404) throw e; });
    },
    async fileBlob(row) {
      const f = seenFiles.get(row.id) || (await find("f", row.id));
      if (!f) return null;
      const b = await (await api(`drive/v3/files/${f.id}?alt=media`)).blob();
      return row.mime && b.type !== row.mime ? new Blob([b], { type: row.mime }) : b;
    },
  };
  return { cloud, signIn, finish, signOut, user, set onLost(fn) { onLost = fn; } };
})();
