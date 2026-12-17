import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isLocalMode } from '@/lib/local-db/mode';
import { createLocalClient } from '@/lib/local-db/client';
import { browserOwner, browserTransport } from '@/lib/local-db/browser-transport';

// Placeholder used only during Vercel build when env vars aren't set yet
const PLACEHOLDER_URL = 'https://placeholder.supabase.co';
const PLACEHOLDER_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';

function getSupabaseKey(): string {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    PLACEHOLDER_KEY
  );
}

let local: SupabaseClient | null = null;

export function createClient(): SupabaseClient {
  // No online database configured: the same calls go to the local folder (see lib/local-db).
  if (isLocalMode()) return (local ??= createLocalClient(browserTransport(), browserOwner));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || PLACEHOLDER_URL;
  const key = getSupabaseKey();
  return createBrowserClient(url, key);
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    getSupabaseKey() !== PLACEHOLDER_KEY &&
    process.env.NEXT_PUBLIC_SUPABASE_URL !== PLACEHOLDER_URL,
  );
}
