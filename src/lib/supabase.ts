import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseKey = (
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

export const SUPABASE_CONFIG_ERROR_MESSAGE =
  'Konfigurasi build Supabase tidak ditemukan. Pastikan VITE_SUPABASE_URL dan VITE_SUPABASE_PUBLISHABLE_KEY terpasang pada Build Variables (bukan hanya Runtime Variables) lalu lakukan build ulang.';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

if (!isSupabaseConfigured) {
  console.error(`[PaP Asist] ${SUPABASE_CONFIG_ERROR_MESSAGE}`);
}

const memoryAuthStorage: Record<string, string> = {};

if (typeof window !== 'undefined') {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith('sb-') || key.includes('pap-asist-pin')) {
        window.localStorage.removeItem(key);
      }
    }
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith('sb-') || key.includes('pap-asist-pin')) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storage: {
          getItem: (key: string) => memoryAuthStorage[key] ?? null,
          setItem: (key: string, value: string) => {
            memoryAuthStorage[key] = value;
          },
          removeItem: (key: string) => {
            delete memoryAuthStorage[key];
          },
        },
      },
    })
  : null;
