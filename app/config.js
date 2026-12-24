// Supabase project for the site progress app (Project Settings > API).
// The anon key is meant to be public: it only allows what the database security rules allow.
window.APP_CONFIG = {
  SUPABASE_URL: 'https://tpsrflefhezcryggplwc.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRwc3JmbGVmaGV6Y3J5Z2dwbHdjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyOTQ0NjAsImV4cCI6MjExMTg3MDQ2MH0.5tnpnaUJ4_2_U1XR5rZ0boYEEdDveSevOw9IlfHn8Ec',
  // Satellite background on the site map: ArcGIS Location Platform API key (free account), limited to
  // this app's web address and to basemaps. Empty = the Satellite button is not shown.
  ARCGIS_API_KEY: 'AAPTaPKZmLhh-G9xTicBqRSePjg..Wzs-MzCI2B8dzlRUdzt6Ql8m7cqfIZT1nRtcMQjk7XibQALgc5QWKYXdkB_nNp90HqY5AmBB6x13z2cQhTwWjAEZq2_xEgA4sfFshp8x-y4ZY7CTTHQYLkiek82m7pDmy5k-WGFyr90RpVt-2Cr9SfF-c-ql3uHA1_PY0wwpuU8YUh5wGYlbZBN5a0pIPlJTya-7bYO35pP2Bo-k1PMVDqQof3rucxpIWG5wfpr9CW5e3aiucwcM53uxAT1_kKztgTI9',
  // Automatic sync runs when the app is opened or brought back to the screen
  // and the last successful sync is older than this many hours.
  AUTO_SYNC_HOURS: 24,
  // First day of the week for the weekly round: 0 = Sunday, 1 = Monday ... 6 = Saturday.
  WEEK_START: 6,
};
