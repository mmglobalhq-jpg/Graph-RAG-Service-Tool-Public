import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl) throw new Error("Missing env var: SUPABASE_URL");
if (!supabaseKey) throw new Error("Missing env var: SUPABASE_SERVICE_KEY");

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false },
});
