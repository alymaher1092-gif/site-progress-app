// Supabase project for the site progress app (Project Settings > API).
// The anon key is meant to be public: it only allows what the database security rules allow.
window.APP_CONFIG = {
  SUPABASE_URL: 'https://tpsrflefhezcryggplwc.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRwc3JmbGVmaGV6Y3J5Z2dwbHdjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyOTQ0NjAsImV4cCI6MjExMTg3MDQ2MH0.5tnpnaUJ4_2_U1XR5rZ0boYEEdDveSevOw9IlfHn8Ec',
  // Satellite background on the site map: ArcGIS Location Platform API key (free account), limited to
  // this app's web address and to basemaps. Empty = the Satellite button is not shown.
  ARCGIS_API_KEY: '',
  // Automatic sync runs when the app is opened or brought back to the screen
  // and the last successful sync is older than this many hours.
  AUTO_SYNC_HOURS: 24,
};
