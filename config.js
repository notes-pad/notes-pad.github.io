// Supabase project address and public key. Both are safe to publish:
// the database row rules in schema.sql are what keep the notes private.
window.NOTES_CONFIG = {
  // "Continue with Google": the app's public Google ID (Google Cloud project notes-app-518008)
  // and the helper that renews Google keys (supabase/functions/google-auth). Both are safe to publish; the secret stays in Supabase.
  google: "964873527205-cksk0q6qddhdfaifhpqdghvqibps1cr0.apps.googleusercontent.com",
  googleHelper: "https://zfoixlgobgkwavdmaqcf.supabase.co/functions/v1/google-auth",
  url: "https://zfoixlgobgkwavdmaqcf.supabase.co",
  key: "sb_publishable_pqtOZI_wbhaIH26SyHr_eg_akD2MLaf",
  // Reminders: the public half of the key that signs notifications (select vapid_public from public.push_secret).
  // With this line present the app shows reminders, and saves every note with its reminder time.
  vapid: "BL0krz-ubUn30d8boIjPJZFwRb9Sa17id7n7gtGHTCF1vbJalrz8pzltTwsqSZbT9fT1oSVTUo8x81RIkLnF8rk",
};
