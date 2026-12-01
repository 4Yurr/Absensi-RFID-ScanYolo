import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

export let supabase = null;
export let supabaseConfigError = "";

if (!url || !anonKey) {
  supabaseConfigError =
    "Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY di file .env.local.";
} else {
  try {
    const parsedUrl = new URL(url);
    const isHttps = parsedUrl.protocol === "https:";
    const isLocalHttp =
      parsedUrl.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(parsedUrl.hostname);
    if (!isHttps && !isLocalHttp) {
      throw new Error("URL Supabase harus menggunakan HTTPS.");
    }
    supabase = createClient(url, anonKey);
  } catch (error) {
    supabaseConfigError = `Konfigurasi Supabase tidak valid: ${error.message}`;
  }
}
