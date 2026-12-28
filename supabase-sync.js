// supabase-sync.js
// Requiere cargar antes el SDK de Supabase en el <head> de index.html:
// <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>

const SUPABASE_CONFIG = {
  url: "https://vvbopnuaahpetmycxbgv.supabase.co", // <-- Reemplazá solo esto por tu https://xxxx.supabase.co
  anonKey: "sb_publishable_DjKpItH0BeFK-vHunGI8ag_iredS-0k",
  localStorageKey: "mi_2027_iara_v2",
  debounceMs: 650,
};

let supabaseClient = null;
let saveTimer = null;

/**
 * Inicializa la conexión con Supabase.
 */
export function initSupabaseSync() {
  if (!window.supabase) {
    console.warn(
      "No se encontró el SDK de Supabase. Revisá el <script> en index.html.",
    );
    return null;
  }
  if (!SUPABASE_CONFIG.url.startsWith("http")) {
    console.warn(
      "Falta reemplazar TU_PROJECT_URL_AQUI en supabase-sync.js; usando solo localStorage.",
    );
    return null;
  }
  supabaseClient = window.supabase.createClient(
    SUPABASE_CONFIG.url,
    SUPABASE_CONFIG.anonKey,
  );
  return supabaseClient;
}

/**
 * Devuelve la clave del día actual en hora de Mendoza, Argentina.
 * Ejemplo: "day:2026-12-28"
 */
export function getTodayKeyArgentina() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Mendoza",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;
  return `day:${y}-${m}-${d}`;
}

/**
 * Envía un link mágico al email para iniciar sesión (sin contraseña).
 */
export async function signInWithMagicLink(
  email,
  redirectTo = window.location.origin,
) {
  if (!supabaseClient) throw new Error("Supabase no inicializado.");
  const { error } = await supabaseClient.auth.signInWithOtp({
    email: email.trim(),
    options: { emailRedirectTo: redirectTo },
  });
  if (error) throw error;
}

/**
 * Cierra la sesión del usuario actual.
 */
export async function signOutUser() {
  if (!supabaseClient) return;
  const { error } = await supabaseClient.auth.signOut();
  if (error) throw error;
}

/**
 * Obtiene el usuario logueado actualmente (o null si no hay sesión).
 */
export async function getCurrentUser() {
  if (!supabaseClient) return null;
  const { data, error } = await supabaseClient.auth.getUser();
  if (error) return null;
  return data.user ?? null;
}

/**
 * Lee el estado guardado en localStorage.
 */
export function readLocalState() {
  try {
    const raw = localStorage.getItem(SUPABASE_CONFIG.localStorageKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Guarda el estado en localStorage.
 */
export function writeLocalState(stateObj) {
  localStorage.setItem(
    SUPABASE_CONFIG.localStorageKey,
    JSON.stringify(stateObj),
  );
}

/**
 * Carga el estado inicial:
 * 1) Toma lo local para abrir al instante.
 * 2) Si hay sesión en Supabase, descarga la nube y se queda con lo más reciente.
 */
export async function loadCloudState(baseState) {
  const localState = readLocalState();
  let merged = { ...structuredClone(baseState), ...(localState || {}) };

  if (!supabaseClient) return merged;
  const user = await getCurrentUser();
  if (!user) return merged;

  const { data, error } = await supabaseClient
    .from("planner_entries")
    .select("entry_key, payload, updated_at")
    .eq("user_id", user.id);

  if (error) {
    console.error("Error leyendo Supabase:", error.message);
    return merged;
  }

  for (const row of data || []) {
    if (
      row.entry_key === "global:state" &&
      row.payload &&
      typeof row.payload === "object"
    ) {
      const localUpdated = Date.parse(merged._updatedAt || 0) || 0;
      const cloudUpdated = Date.parse(row.updated_at || 0) || 0;
      merged =
        cloudUpdated >= localUpdated
          ? { ...merged, ...row.payload, _updatedAt: row.updated_at }
          : merged;
    } else if (row.entry_key.startsWith("day:")) {
      const dateIso = row.entry_key.replace("day:", "");
      merged.daysByDate = merged.daysByDate || {};
      merged.daysByDate[dateIso] = row.payload;
    }
  }

  writeLocalState(merged);
  return merged;
}

/**
 * Guarda (inserta o actualiza) una fila en la tabla planner_entries de Supabase.
 */
export async function saveEntryNow(entryKey, payload) {
  if (!supabaseClient) return { ok: false, reason: "no-client" };
  const user = await getCurrentUser();
  if (!user) return { ok: false, reason: "no-auth" };

  const { data, error } = await supabaseClient
    .from("planner_entries")
    .upsert(
      {
        user_id: user.id,
        entry_key: entryKey,
        payload,
      },
      { onConflict: "user_id,entry_key" },
    )
    .select("updated_at")
    .single();

  if (error) {
    console.error("Error guardando en Supabase:", error.message);
    return { ok: false, reason: error.message };
  }
  return { ok: true, updatedAt: data?.updated_at };
}

/**
 * Guarda al instante en localStorage y programa el guardado en Supabase
 * tras 650 ms sin cambios (para no saturar la base de datos al escribir).
 */
export function scheduleCloudSave(stateObj, onSyncStatus) {
  const stamped = { ...stateObj, _updatedAt: new Date().toISOString() };
  writeLocalState(stamped);

  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (onSyncStatus) onSyncStatus("syncing");
    const todayKey = getTodayKeyArgentina();
    const dateIso = todayKey.replace("day:", "");

    const resGlobal = await saveEntryNow("global:state", stamped);
    if (stamped.daysByDate && stamped.daysByDate[dateIso]) {
      await saveEntryNow(todayKey, stamped.daysByDate[dateIso]);
    }

    if (onSyncStatus) {
      onSyncStatus(resGlobal.ok ? "synced" : "local-only");
    }
  }, SUPABASE_CONFIG.debounceMs);
}
